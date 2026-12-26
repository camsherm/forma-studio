import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const temp = await mkdtemp(join(tmpdir(), 'forma-video-audio-tests-'));
try {
  const outfile = join(temp, 'audio.mjs');
  await build({
    entryPoints: ['src/video-audio.ts'],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    plugins: [
      {
        name: 'test-muxer',
        setup(builder) {
          builder.onResolve({ filter: /^mp4-muxer$/ }, () => ({
            path: 'muxer',
            namespace: 'test',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
            contents: `
   export class ArrayBufferTarget {buffer=new ArrayBuffer(4)}
   export class Muxer {
    constructor(options){this.options=options;globalThis.testMux=this;this.video=[];this.audio=[]}
    addVideoChunk(chunk){this.video.push(chunk)}
    addAudioChunk(chunk){this.audio.push(chunk)}
    finalize(){if(!this.video.length||!this.audio.length)throw Error('Missing track');this.finalized=true}
   }`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  const { supportsAudioExport, soundtrackPCM, exportVideoWithAudio } = await import(
    pathToFileURL(outfile).href
  );
  const source = new Float32Array(4800).fill(0.8);
  const mono = {
    sampleRate: 48000,
    length: source.length,
    numberOfChannels: 1,
    getChannelData: () => source,
  };
  const pcm = soundtrackPCM(mono, 0, 48000, 48000, 0.5);
  assert.equal(pcm.length, 96000);
  assert.equal(pcm[0], 0);
  assert.equal(pcm[47999], 0);
  assert.deepEqual(pcm.subarray(0, 48000), pcm.subarray(48000));
  assert.ok(pcm.every(Number.isFinite));
  assert.ok(Math.max(...pcm) <= 0.401);
  assert.ok(soundtrackPCM(mono, 0, 1000, 1000, NaN).every((x) => x === 0));
  const stereo = {
    ...mono,
    numberOfChannels: 2,
    getChannelData: (channel) => new Float32Array(4800).fill(channel ? 0.4 : 0.8),
  };
  const mid = soundtrackPCM(stereo, 24000, 100, 48000, 1);
  assert.ok(Math.abs(mid[0] - mid[100] * 2) < 1e-6);
  // Browser feature failures never pretend the movie includes audio.
  assert.equal(await supportsAudioExport(), false);
  const events = [];
  function engine() {
    let size = { width: 640, height: 400, pixelRatio: 2 },
      alpha = true,
      shadow = true;
    return {
      canvas: {},
      whenReady: async () => {
        events.push('ready');
      },
      getSize: () => ({ ...size }),
      resize: (width, height, pixelRatio) => {
        size = { width, height, pixelRatio };
      },
      getTransparent: () => alpha,
      getFloatingShadow: () => shadow,
      setTransparent: (value, float = false) => {
        alpha = value;
        shadow = float;
      },
      render: (t) => events.push(['render', t]),
    };
  }
  const options = {
    width: 1280,
    height: 720,
    duration: 0.2,
    fps: 30,
    quality: 'standard',
    onProgress: () => {},
    prepareFrame: async (t) => events.push(['prepare', t]),
  };
  await assert.rejects(exportVideoWithAudio(engine(), options, mono), /needs a browser/);
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    exportVideoWithAudio(engine(), { ...options, signal: abort.signal }, mono),
    (error) => error.name === 'AbortError',
  );
  class Encoder {
    state = 'unconfigured';
    encodeQueueSize = 0;
    static async isConfigSupported(config) {
      return { supported: true, config };
    }
    constructor(callbacks) {
      this.callbacks = callbacks;
    }
    configure(config) {
      this.config = config;
      this.state = 'configured';
    }
    encode(frame) {
      this.callbacks.output(
        {
          timestamp: frame.timestamp,
          duration:
            frame.duration ?? Math.round((frame.numberOfFrames / frame.sampleRate) * 1_000_000),
        },
        { decoderConfig: {} },
      );
    }
    async flush() {}
    close() {
      this.state = 'closed';
    }
  }
  globalThis.VideoEncoder = Encoder;
  globalThis.AudioEncoder = Encoder;
  globalThis.VideoFrame = class {
    constructor(_canvas, config) {
      Object.assign(this, config);
    }
    close() {}
  };
  globalThis.AudioData = class {
    constructor(config) {
      Object.assign(this, config);
    }
    close() {}
  };
  assert.equal(await supportsAudioExport(), true);
  const instance = engine();
  const movie = await exportVideoWithAudio(instance, options, mono);
  assert.equal(movie.extension, 'mp4');
  assert.equal(movie.mimeType, 'video/mp4');
  assert.ok(movie.blob.size);
  assert.equal(globalThis.testMux.video.length, 6);
  assert.ok(globalThis.testMux.audio.length > 0);
  assert.equal(globalThis.testMux.video[0].timestamp, 0);
  assert.equal(globalThis.testMux.audio[0].timestamp, 0);
  assert.ok(globalThis.testMux.finalized);
  assert.equal(movie.captureStats.encodedFrames, 6);
  assert.deepEqual(instance.getSize(), { width: 640, height: 400, pixelRatio: 2 });
  assert.equal(instance.getTransparent(), true);
  assert.equal(instance.getFloatingShadow(), true);
  for (let i = 0; i < 6; i++)
    assert.ok(
      events.findIndex((e) => Array.isArray(e) && e[0] === 'prepare' && e[1] === i / 30) <
        events.findIndex((e) => Array.isArray(e) && e[0] === 'render' && e[1] === i / 30),
    );
  // Cancellation mid-export restores the existing composition and rejects.
  const stop = new AbortController(),
    cancelEngine = engine();
  await assert.rejects(
    exportVideoWithAudio(
      cancelEngine,
      { ...options, signal: stop.signal, prepareFrame: async () => stop.abort() },
      mono,
    ),
    (error) => error.name === 'AbortError',
  );
  assert.deepEqual(cancelEngine.getSize(), { width: 640, height: 400, pixelRatio: 2 });
  assert.equal(cancelEngine.getTransparent(), true);
  assert.equal(cancelEngine.getFloatingShadow(), true);
  // A healthy, expensive 4K60 render can legitimately outlive 160 seconds.
  // Advance a virtual wall clock while preserving exact frame timestamps; this
  // reproduces the physical-light export that hit the old duration-only cap.
  const performanceDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  let clock = 0;
  Object.defineProperty(globalThis, 'performance', {
    configurable: true,
    value: { now: () => clock },
  });
  try {
    const slow = engine(),
      render = slow.render;
    slow.render = (t) => {
      clock += 85;
      render(t);
    };
    const large = await exportVideoWithAudio(
      slow,
      { ...options, width: 3840, height: 2160, duration: 40, fps: 60 },
      mono,
    );
    assert.equal(large.captureStats.encodedFrames, 2400);
    assert.equal(large.captureStats.outputDurationSeconds, 40);
    assert.ok(
      large.captureStats.elapsedSeconds > 160,
      'healthy offline render exceeds old wall-clock cap',
    );
    assert.deepEqual(slow.getSize(), { width: 640, height: 400, pixelRatio: 2 });
    assert.equal(slow.getTransparent(), true);
    clock = 0;
    const expired = engine();
    expired.render = () => {
      clock += 650000;
    };
    await assert.rejects(
      exportVideoWithAudio(
        expired,
        { ...options, width: 3840, height: 2160, duration: 40, fps: 60 },
        mono,
      ),
      /Rendering took too long/,
      'total render allowance remains bounded',
    );
    assert.deepEqual(expired.getSize(), { width: 640, height: 400, pixelRatio: 2 });
    assert.equal(expired.getTransparent(), true);
  } finally {
    if (performanceDescriptor)
      Object.defineProperty(globalThis, 'performance', performanceDescriptor);
  }
  console.log(
    'Soundtrack PCM, codec failure, exact AV frame count, cancellation and renderer restoration checks passed.',
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
