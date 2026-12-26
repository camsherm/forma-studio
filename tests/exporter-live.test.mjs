import assert from 'node:assert/strict';
const moduleUrl = process.env.FORMA_EXPORTER_MODULE;
if (!moduleUrl) throw new Error('Run these checks with npm test.');
const { exportVideo } = await import(moduleUrl);

let now = 0;
let nextTimer = 0;
const timers = new Map();
const timer = (callback, delay = 0) => {
  const id = ++nextTimer;
  timers.set(id, { callback, at: now + Math.max(0, delay) });
  return id;
};
globalThis.window = { setTimeout: timer };
globalThis.clearTimeout = (id) => timers.delete(id);
Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true });

async function settle(promise) {
  let result;
  let failure;
  let done = false;
  promise.then(
    (value) => {
      result = value;
      done = true;
    },
    (error) => {
      failure = error;
      done = true;
    },
  );
  for (let attempts = 0; !done && attempts < 10000; attempts++) {
    for (let microtasks = 0; microtasks < 12; microtasks++) await Promise.resolve();
    if (done) break;
    const pending = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (pending) {
      timers.delete(pending[0]);
      now = Math.max(now, pending[1].at);
      pending[1].callback();
    }
  }
  assert.ok(done, 'export promise must settle');
  if (failure) throw failure;
  return result;
}

function resetClock() {
  now = 0;
  timers.clear();
}
let openFrames = 0;
let maxOpenFrames = 0;
let encoderClosed = 0;
let encoded = [];
let encoderMode = 'normal';
let warmFrames = [];
let coldEncodeCost = 0;
let configurations = [];

class Frame {
  constructor(source, init) {
    this.timestamp = init.timestamp;
    this.duration = init.duration;
    this.source = source;
    openFrames++;
    maxOpenFrames = Math.max(maxOpenFrames, openFrames);
  }
  close() {
    assert.ok(!this.closed);
    this.closed = true;
    openFrames--;
  }
}
class Chunk {
  constructor(frame, keyFrame) {
    this.timestamp = frame.timestamp;
    this.duration = frame.duration;
    this.type = keyFrame ? 'key' : 'delta';
    this.byteLength = 5;
  }
  copyTo(bytes) {
    bytes.set([0, 0, 0, 1, 1]);
  }
}
class Encoder {
  static async isConfigSupported(config) {
    if (encoderMode === 'support-stall') await new Promise(() => {});
    return { supported: true, config };
  }
  constructor(callbacks) {
    this.callbacks = callbacks;
    this.state = 'unconfigured';
    this.encodeQueueSize = 0;
    this.firstInput = true;
    this.sentMetadata = false;
  }
  configure(config) {
    assert.equal(config.latencyMode, 'quality');
    this.config = config;
    configurations.push(config);
    if (encoderMode === 'all-configure-fail')
      throw new DOMException('The encoder could not start.', 'NotSupportedError');
    this.state = 'configured';
    this.inputCount = 0;
  }
  encode(frame, options) {
    this.inputCount++;
    if (this.firstInput) {
      now += coldEncodeCost;
      this.firstInput = false;
    }
    const entry = {
      timestamp: frame.timestamp,
      duration: frame.duration,
      repeated: frame.source instanceof Frame,
      keyFrame: options.keyFrame,
    };
    const warm = frame.timestamp < 1_000_000;
    (warm ? warmFrames : encoded).push(entry);
    if (!warm && encoderMode === 'stall') {
      this.encodeQueueSize++;
      return;
    }
    if (!warm && encoderMode === 'drop' && encoded.length === 20) return;
    if (
      encoderMode === 'offline-drop-hardware' &&
      this.config.hardwareAcceleration === 'prefer-hardware' &&
      this.inputCount === 20
    )
      return;
    const metadata = !this.sentMetadata
      ? {
          decoderConfig: {
            codec: 'avc1.640034',
            codedWidth: 1920,
            codedHeight: 1200,
            description: new Uint8Array([1, 100, 0, 52, 255, 225, 0, 0, 1, 0, 0]).buffer,
          },
        }
      : undefined;
    this.sentMetadata = true;
    this.callbacks.output(new Chunk(frame, options.keyFrame), metadata);
  }
  async flush() {
    if (encoderMode === 'warm-stall' || encoderMode === 'flush-stall') await new Promise(() => {});
  }
  close() {
    this.state = 'closed';
    encoderClosed++;
  }
}
globalThis.VideoFrame = Frame;
globalThis.EncodedVideoChunk = Chunk;
globalThis.VideoEncoder = Encoder;

let recordersCreated = 0;
let recorderMimes = [];
let rejectMp4 = false;
class Recorder {
  static isTypeSupported(mime) {
    return mime === 'video/mp4' || mime === 'video/webm';
  }
  constructor(_stream, options) {
    recorderMimes.push(options.mimeType);
    if (rejectMp4 && options.mimeType === 'video/mp4')
      throw new Error('Unsupported encoder dimensions');
    this.mimeType = options.mimeType ?? 'video/webm';
    this.state = 'inactive';
    recordersCreated++;
  }
  start() {
    this.state = 'recording';
    queueMicrotask(() => this.onstart?.());
  }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['movie'], { type: this.mimeType }) });
      this.onstop?.();
    });
  }
}
globalThis.MediaRecorder = Recorder;

const originalSize = { width: 600, height: 400, pixelRatio: 2 };
function engine({ renderCost = 0, manual = true } = {}) {
  let size = { ...originalSize };
  let transparent = false;
  const state = { renders: [], captureRates: [], requests: 0, stops: 0 };
  return {
    state,
    canvas: {
      captureStream(rate) {
        state.captureRates.push(rate);
        const track = {
          stop() {
            state.stops++;
          },
          ...(manual
            ? {
                requestFrame() {
                  state.requests++;
                },
              }
            : {}),
        };
        return { getTracks: () => [track], getVideoTracks: () => [track] };
      },
    },
    whenReady: async () => {},
    getSize: () => ({ ...size }),
    getTransparent: () => transparent,
    resize(width, height, pixelRatio) {
      size = { width, height, pixelRatio };
    },
    setTransparent(value) {
      transparent = value;
    },
    render(time) {
      state.renders.push(time);
      now += renderCost;
    },
  };
}
const options = {
  width: 1920,
  height: 1200,
  duration: 1,
  fps: 60,
  quality: 'high',
  realtime: true,
  onProgress() {},
};

// Live H.264 now uses exact output timestamps while sampling on the wall clock.
{
  resetClock();
  encoded = [];
  encoderMode = 'normal';
  const source = engine();
  const reports = [];
  const result = await settle(
    exportVideo(source, { ...options, onCaptureStats: (value) => reports.push(value) }),
  );
  assert.equal(result.extension, 'mp4');
  assert.equal(encoded.length, 60);
  encoded.forEach((frame, index) => {
    assert.equal(frame.timestamp - 1_000_000, Math.round((index * 1_000_000) / 60));
    assert.equal(
      frame.timestamp + frame.duration - 1_000_000,
      Math.round(((index + 1) * 1_000_000) / 60),
    );
  });
  assert.equal(warmFrames.length, 3);
  assert.equal(encoded[0].keyFrame, true);
  const mp4 = Buffer.from(await result.blob.arrayBuffer());
  assert.ok(
    mp4.includes(Buffer.from('avcC')),
    'first retained keyframe must retain warmup codec metadata',
  );
  const sampleSizeBox = mp4.indexOf(Buffer.from('stsz'));
  assert.ok(sampleSizeBox > 0);
  assert.equal(
    mp4.readUInt32BE(sampleSizeBox + 12),
    60,
    'muxed file must contain 60 kept samples, not 63 including pre-roll',
  );
  assert.equal(result.captureStats.encodedFrames, 60);
  assert.equal(result.captureStats.renderedFrames, 60);
  assert.equal(result.captureStats.repeatedFrames, 0);
  assert.equal(result.captureStats.deliveredFps, 60);
  assert.equal(result.captureStats.elapsedSeconds, 1);
  assert.ok(reports.length >= 4);
  assert.equal(openFrames, 0);
  assert.ok(maxOpenFrames <= 2);
  assert.deepEqual(source.getSize(), originalSize);
  assert.equal(
    source.state.captureRates.length,
    0,
    'WebCodecs path needs no MediaRecorder canvas stream',
  );
}

// A 350ms first-encode startup belongs to discarded pre-roll, not the movie.
{
  resetClock();
  encoded = [];
  warmFrames = [];
  coldEncodeCost = 350;
  const source = engine();
  const result = await settle(exportVideo(source, options));
  assert.equal(result.captureStats.encodedFrames, 60);
  assert.equal(result.captureStats.repeatedFrames, 0);
  assert.equal(result.captureStats.elapsedSeconds, 1);
  assert.equal(now, 1350);
  assert.equal(warmFrames.length, 3);
  assert.equal(encoded.length, 60);
  assert.equal(openFrames, 0);
  coldEncodeCost = 0;
}

// Cancellation remains prompt during a stalled warmup flush, before any
// interaction is included in the output or any capture clock has started.
{
  resetClock();
  encoded = [];
  warmFrames = [];
  encoderMode = 'warm-stall';
  const source = engine();
  const controller = new AbortController();
  timer(() => controller.abort(), 100);
  await assert.rejects(
    settle(exportVideo(source, { ...options, signal: controller.signal })),
    (error) => error.name === 'AbortError',
  );
  assert.equal(encoded.length, 0);
  assert.equal(warmFrames.length, 3);
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
  encoderMode = 'normal';
}

// Slow renders fill skipped time slots with the previous image, preserving
// exact duration and revealing repeats rather than speeding the live source up.
{
  resetClock();
  encoded = [];
  const source = engine({ renderCost: 65 });
  const result = await settle(exportVideo(source, options));
  assert.equal(encoded.length, 60);
  assert.ok(result.captureStats.repeatedFrames > 0);
  assert.equal(result.captureStats.renderedFrames + result.captureStats.repeatedFrames, 60);
  assert.equal(
    encoded.filter((frame) => frame.repeated).length,
    result.captureStats.repeatedFrames,
  );
  assert.ok(result.captureStats.deliveredFps < 30);
  assert.ok(result.captureStats.maxFrameGapMs >= 65);
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
}

// Cancel during paced capture releases the retained frame and encoder, without
// creating a second recording of an interaction that cannot be replayed.
{
  resetClock();
  encoded = [];
  const source = engine();
  const controller = new AbortController();
  timer(() => controller.abort(), 200);
  await assert.rejects(
    settle(exportVideo(source, { ...options, signal: controller.signal })),
    (error) => error.name === 'AbortError',
  );
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
}

// A stalled hardware queue fails with a useful error, rather than waiting
// forever or silently restarting a live interaction with another recorder.
{
  resetClock();
  encoded = [];
  encoderMode = 'stall';
  const source = engine();
  const before = recordersCreated;
  await assert.rejects(settle(exportVideo(source, options)), /encoder stalled/);
  assert.equal(recordersCreated, before);
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
  encoderMode = 'normal';
}

// Browser capability probing is cancellable too, including a driver query
// that never settles, before any encoder or recorder has been created.
{
  resetClock();
  encoderMode = 'support-stall';
  configurations = [];
  const source = engine(),
    controller = new AbortController(),
    before = recordersCreated;
  timer(() => controller.abort(), 100);
  await assert.rejects(
    settle(exportVideo(source, { ...options, realtime: false, signal: controller.signal })),
    (error) => error.name === 'AbortError',
  );
  assert.equal(now, 100);
  assert.equal(configurations.length, 0);
  assert.equal(recordersCreated, before);
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
  encoderMode = 'normal';
}

// Capability probes can succeed while a hardware encoder silently omits a
// frame. An offline export retries software from frame zero, producing one
// complete exact-clock file rather than accepting a variable recorder output.
{
  resetClock();
  encoded = [];
  warmFrames = [];
  configurations = [];
  encoderMode = 'offline-drop-hardware';
  const source = engine(),
    seeks = [],
    before = recordersCreated,
    warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);
  let result;
  try {
    result = await settle(
      exportVideo(source, {
        ...options,
        realtime: false,
        prepareFrame: async (time) => seeks.push(time),
      }),
    );
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(
    configurations.map((c) => c.hardwareAcceleration),
    ['prefer-hardware', 'prefer-software'],
  );
  assert.equal(
    recordersCreated,
    before,
    'a working software encoder preserves deterministic output',
  );
  assert.equal(result.captureStats.encoderAttempts, 2);
  assert.equal(result.captureStats.timing, 'fixed');
  assert.equal(result.captureStats.encodedFrames, 60);
  assert.equal(result.captureStats.outputFps, 60);
  assert.equal(result.captureStats.outputDurationSeconds, 1);
  assert.equal(result.captureStats.renderedFrames, 60);
  assert.equal(result.captureStats.repeatedFrames, 0);
  assert.equal(seeks.length, 120);
  assert.equal(seeks[0], 0);
  assert.equal(seeks[60], 0, 'retry restarts the uploaded recording');
  const mp4 = Buffer.from(await result.blob.arrayBuffer()),
    sampleSizeBox = mp4.indexOf(Buffer.from('stsz'));
  assert.equal(
    mp4.readUInt32BE(sampleSizeBox + 12),
    60,
    'failed-attempt samples never enter the successful file',
  );
  assert.equal(warnings[0][1].reason, 'frame-count');
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
  encoderMode = 'normal';
}

// If all supported AVC implementations fail, the compatibility recorder is
// explicitly variable-clock and its actual encoded frame rate remains unknown.
{
  resetClock();
  configurations = [];
  encoderMode = 'all-configure-fail';
  const source = engine(),
    before = recordersCreated,
    originalWarn = console.warn;
  console.warn = () => {};
  let result;
  try {
    result = await settle(exportVideo(source, { ...options, realtime: false }));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(configurations.length, 12);
  assert.equal(recordersCreated, before + 1);
  assert.equal(result.captureStats.method, 'mediarecorder');
  assert.equal(result.captureStats.timing, 'variable');
  assert.equal(result.captureStats.outputFps, null);
  assert.equal(result.captureStats.outputDurationSeconds, null);
  assert.equal(result.captureStats.encodedFrames, null);
  assert.equal(result.captureStats.encoderAttempts, 12);
  assert.equal(result.captureStats.fallbackReason, 'encoders-rejected');
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
  encoderMode = 'normal';
}

// A flush that never resolves is bounded. Skip other profiles backed by the
// same stalled implementation, then retain a usable, honestly labelled fallback.
{
  resetClock();
  configurations = [];
  encoderMode = 'flush-stall';
  const source = engine(),
    originalWarn = console.warn;
  console.warn = () => {};
  let result;
  try {
    result = await settle(exportVideo(source, { ...options, realtime: false }));
  } finally {
    console.warn = originalWarn;
  }
  assert.deepEqual(
    configurations.map((c) => c.hardwareAcceleration),
    ['prefer-hardware', 'prefer-software', 'no-preference'],
  );
  assert.equal(result.captureStats.method, 'mediarecorder');
  assert.equal(result.captureStats.encoderAttempts, 3);
  assert.ok(
    now < 47_000,
    'three stalled acceleration implementations do not retry all twelve profiles',
  );
  assert.equal(timers.size, 0);
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
  encoderMode = 'normal';
}

// Older browsers use manual track captures at requested cadence, preserve the
// final sampled pose, and do not pretend their encoded frame count is known.
{
  resetClock();
  encoded = [];
  encoderMode = 'drop';
  const source = engine();
  const before = recordersCreated;
  await assert.rejects(settle(exportVideo(source, options)), /encoder omitted video frames/);
  assert.equal(recordersCreated, before);
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
  encoderMode = 'normal';
}

// A browser playback promise must not make cancellation wait for its timeout.
{
  resetClock();
  encoded = [];
  const source = engine();
  const controller = new AbortController();
  let rejectPlayback;
  const playback = new Promise((_resolve, reject) => {
    rejectPlayback = reject;
  });
  timer(() => controller.abort(), 100);
  await assert.rejects(
    settle(
      exportVideo(source, {
        ...options,
        beforeRealtime: () => playback,
        signal: controller.signal,
      }),
    ),
    (error) => error.name === 'AbortError',
  );
  assert.equal(now, 100);
  rejectPlayback(new Error('Late playback rejection'));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(openFrames, 0);
  assert.deepEqual(source.getSize(), originalSize);
}

{
  resetClock();
  globalThis.VideoEncoder = undefined;
  rejectMp4 = true;
  recorderMimes = [];
  const source = engine();
  const result = await settle(exportVideo(source, { ...options, fps: 30 }));
  assert.equal(result.extension, 'webm');
  assert.deepEqual(recorderMimes, ['video/mp4', 'video/webm']);
  assert.deepEqual(source.state.captureRates, [0]);
  assert.equal(source.state.requests, 30);
  assert.equal(source.state.stops, 1);
  assert.equal(result.captureStats.renderedFrames, 30);
  assert.equal(result.captureStats.encodedFrames, null);
  assert.equal(result.captureStats.repeatedFrames, null);
  assert.equal(result.captureStats.outputFps, null);
  assert.equal(result.captureStats.outputDurationSeconds, null);
  assert.equal(result.captureStats.timing, 'variable');
  assert.equal(result.captureStats.fallbackReason, 'webcodecs-unavailable');
  assert.ok(
    !source.state.renders.includes(1),
    'stop must not wrap animation to time zero via render(duration)',
  );
  assert.deepEqual(source.getSize(), originalSize);
}

// Browsers without requestFrame are still usable and stop both the unused
// manual stream and the actual automatic stream.
{
  resetClock();
  const source = engine({ manual: false });
  assert.equal((await settle(exportVideo(source, { ...options, fps: 30 }))).extension, 'webm');
  assert.deepEqual(source.state.captureRates, [0, 30]);
  assert.equal(source.state.stops, 2);
}

assert.ok(encoderClosed >= 4);
assert.equal(timers.size, 0);
console.log(
  'PASS: exact 60fps live MP4 clock, bounded retained frames, counted deadline repeats, cancellation, stalled queue cleanup, manual 30fps MediaRecorder pacing, software/profile retry, bounded flush recovery, honest variable-clock fallback, final-pose hold, stream cleanup and honest cadence stats.',
);

// A regular-speed run keeps the short deadline. Software rendering gets a
// bounded allowance for readback and final encoder drain.
const { offlineEncoderDeadline } = await import(process.env.FORMA_EXPORTER_MODULE);
assert.equal(offlineEncoderDeadline(1_000, 30), 15_000);
assert.equal(offlineEncoderDeadline(120_000, 60), 32_000);
assert.equal(offlineEncoderDeadline(900_000, 60), 60_000);
