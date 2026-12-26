import assert from 'node:assert/strict';
const moduleUrl = process.env.FORMA_EXPORTER_MODULE;
if (!moduleUrl) throw new Error('Run these checks with npm test.');
const { exportImage, exportVideo } = await import(moduleUrl);

globalThis.window = globalThis;
globalThis.VideoEncoder = undefined;
globalThis.VideoFrame = undefined;
globalThis.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 1);
globalThis.cancelAnimationFrame = clearTimeout;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function makeEngine(readiness, events = []) {
  let size = { width: 640, height: 400, pixelRatio: 2 };
  let transparent = false;
  let floatingShadow = false;
  return {
    canvas: {
      toBlob(callback, mimeType) {
        events.push('capture-image');
        callback(new Blob(['image'], { type: mimeType }));
      },
      captureStream() {
        events.push('capture-stream');
        return {
          getTracks: () => [
            {
              stop() {
                events.push('stop-track');
              },
            },
          ],
        };
      },
    },
    whenReady() {
      events.push('wait-ready');
      return readiness();
    },
    getSize() {
      return { ...size };
    },
    getTransparent() {
      return transparent;
    },
    getFloatingShadow() {
      return floatingShadow;
    },
    resize(width, height, pixelRatio) {
      size = { width, height, pixelRatio };
    },
    setTransparent(value, shadow = false) {
      transparent = value;
      floatingShadow = shadow;
    },
    render(time) {
      events.push(['render', time]);
    },
  };
}

const imageOptions = { width: 1920, height: 1200, format: 'png', transparent: true, time: 1.25 };
const originalSize = { width: 640, height: 400, pixelRatio: 2 };
const pause = () => new Promise((resolve) => setTimeout(resolve, 0));

// A transparent preview/export may keep a floating shadow. Restore the exact
// prior alpha/shadow flags after capture and readiness failure, including a
// caller whose viewport was already transparent before export.
{
  const ready = deferred();
  const engine = makeEngine(() => ready.promise);
  engine.setTransparent(true, false);
  const pending = exportImage(engine, { ...imageOptions, floatingShadow: true });
  assert.equal(engine.getTransparent(), true);
  assert.equal(engine.getFloatingShadow(), true);
  ready.resolve();
  await pending;
  assert.equal(engine.getTransparent(), true);
  assert.equal(engine.getFloatingShadow(), false);
  engine.setTransparent(false, true);
  await assert.rejects(
    exportImage(
      {
        ...engine,
        whenReady: async () => {
          throw new Error('Missing screen.');
        },
      },
      { ...imageOptions, floatingShadow: false },
    ),
    /Missing screen/,
  );
  assert.equal(engine.getTransparent(), false);
  assert.equal(engine.getFloatingShadow(), true);
}

// Images must neither render nor read back the placeholder before decoding.
{
  const ready = deferred();
  const events = [];
  const engine = makeEngine(() => ready.promise, events);
  const pending = exportImage(engine, imageOptions);
  await pause();
  assert.deepEqual(events, ['wait-ready']);
  assert.deepEqual(engine.getSize(), { width: 1920, height: 1200, pixelRatio: 1 });
  await assert.rejects(exportImage(engine, imageOptions), /already in progress/);
  ready.resolve();
  const blob = await pending;
  assert.equal(blob.type, 'image/png');
  assert.deepEqual(events, ['wait-ready', ['render', 1.25], 'capture-image', ['render', 0]]);
  assert.deepEqual(engine.getSize(), originalSize);
  assert.equal(engine.getTransparent(), false);
}

// Film posters must seek media and rebuild transition snapshots at the final
// output resolution, rather than reusing a smaller editor dissolve image.
{
  const events = [],
    prepared = deferred(),
    engine = makeEngine(() => Promise.resolve(), events);
  const pending = exportImage(engine, {
    ...imageOptions,
    prepareFrame: async (time) => {
      assert.deepEqual(engine.getSize(), { width: 1920, height: 1200, pixelRatio: 1 });
      events.push(['prepare-frame', time]);
      await prepared.promise;
    },
  });
  await pause();
  assert.deepEqual(
    events,
    ['wait-ready', ['prepare-frame', 1.25]],
    'image capture waits for final-size preparation',
  );
  prepared.resolve();
  await pending;
  assert.deepEqual(events, [
    'wait-ready',
    ['prepare-frame', 1.25],
    ['render', 1.25],
    'capture-image',
    ['render', 0],
  ]);
  assert.deepEqual(
    engine.getSize(),
    originalSize,
    'poster preparation restores the editor viewport',
  );
  await assert.rejects(
    exportImage(engine, {
      ...imageOptions,
      prepareFrame: async () => {
        throw new Error('Recording seek failed.');
      },
    }),
    /Recording seek failed/,
  );
  assert.deepEqual(engine.getSize(), originalSize);
  assert.equal(
    (await exportImage(engine, imageOptions)).type,
    'image/png',
    'failed poster preparation releases export lock',
  );
}

// Both asynchronous and synchronous asset failures restore state and release
// the engine lock, so the user can retry after a failed default asset load.
for (const synchronous of [false, true]) {
  const failure = new Error('Default screenshot failed to decode.');
  let fail = true;
  const engine = makeEngine(() => {
    if (!fail) return Promise.resolve();
    if (synchronous) throw failure;
    return Promise.reject(failure);
  });
  await assert.rejects(exportImage(engine, imageOptions), (error) => error === failure);
  assert.deepEqual(engine.getSize(), originalSize);
  assert.equal(engine.getTransparent(), false);
  fail = false;
  assert.equal((await exportImage(engine, imageOptions)).type, 'image/png');
}

class Recorder {
  static isTypeSupported(mimeType) {
    return mimeType === 'video/webm';
  }
  constructor(_stream, options) {
    this.mimeType = options.mimeType;
    this.state = 'inactive';
  }
  start() {
    this.state = 'recording';
    queueMicrotask(() => this.onstart?.());
  }
  stop() {
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(['video'], { type: this.mimeType }) });
      this.onstop?.();
    });
  }
}
globalThis.MediaRecorder = Recorder;
const videoOptions = {
  width: 1920,
  height: 1200,
  duration: 0.01,
  fps: 30,
  quality: 'standard',
  realtime: true,
  onProgress() {},
};

// Cancelling during readiness must return promptly without starting recording,
// even if the underlying shared image promise later rejects.
{
  const ready = deferred();
  const events = [];
  const controller = new AbortController();
  const engine = makeEngine(() => ready.promise, events);
  const unhandled = [];
  const onUnhandled = (error) => unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);
  const pending = exportVideo(engine, { ...videoOptions, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error.name === 'AbortError');
  assert.deepEqual(engine.getSize(), originalSize);
  assert.equal(engine.getTransparent(), false);
  assert.deepEqual(events, ['wait-ready', ['render', 0]]);
  ready.reject(new Error('Late shared asset failure.'));
  await pause();
  await pause();
  assert.deepEqual(unhandled, []);
  process.off('unhandledRejection', onUnhandled);
}

// Playback callbacks and the first recorded frame follow readiness, rather
// than consuming clip duration while default screenshots are decoding.
{
  const ready = deferred();
  const events = [];
  const engine = makeEngine(() => ready.promise, events);
  const pending = exportVideo(engine, {
    ...videoOptions,
    prepareFrame: async (time) => events.push(['seek', time]),
    beforeRealtime: async () => events.push('play'),
  });
  await pause();
  assert.deepEqual(events, ['wait-ready']);
  ready.resolve();
  const result = await pending;
  assert.equal(result.extension, 'webm');
  assert.deepEqual(events.slice(0, 5), [
    'wait-ready',
    ['seek', 0],
    'play',
    ['render', 0],
    'capture-stream',
  ]);
  assert.ok(events.includes('stop-track'));
  assert.deepEqual(engine.getSize(), originalSize);
}

// The offline path must also await assets before querying/configuring codecs;
// force unsupported AVC profiles to exercise its ordinary recorder fallback.
{
  const ready = deferred();
  const events = [];
  globalThis.VideoFrame = class {};
  globalThis.VideoEncoder = class {
    static async isConfigSupported() {
      events.push('probe-codec');
      return { supported: false };
    }
  };
  const engine = makeEngine(() => ready.promise, events);
  const pending = exportVideo(engine, { ...videoOptions, realtime: false });
  await pause();
  assert.deepEqual(events, ['wait-ready']);
  ready.resolve();
  assert.equal((await pending).extension, 'webm');
  assert.deepEqual(events.slice(0, 5), [
    'wait-ready',
    'probe-codec',
    'probe-codec',
    'probe-codec',
    'probe-codec',
  ]);
  assert.deepEqual(engine.getSize(), originalSize);
}

console.log(
  'PASS: image/video asset readiness, original viewport/alpha restoration, concurrent lock, rejected readiness retry, prompt video cancellation, handled late asset failure, and playback/capture sequencing.',
);
