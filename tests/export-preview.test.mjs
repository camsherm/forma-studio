import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

const temporary = await mkdtemp(join(tmpdir(), 'forma-export-preview-'));
try {
  const bundle = join(temporary, 'preview.mjs');
  await build({
    entryPoints: [resolve('src/export-preview-controller.ts')],
    outfile: bundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const { ExportPreviewController, exportPreviewConfig } = await import(pathToFileURL(bundle).href);
  const engineBundle = join(temporary, 'engine.mjs');
  await build({
    entryPoints: [resolve('src/engine.ts')],
    outfile: engineBundle,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const { StudioEngine } = await import(pathToFileURL(engineBundle).href);
  const config = {
    device: 'duo',
    background: '#202020',
    backgroundStyle: 'gradient',
    shadow: 0.13,
    crop: { x: 50, y: 50, zoom: 1 },
    view: { x: 0, y: 0, z: 0, zoom: 1, elevation: 0 },
  };
  const options = {
    config,
    source: null,
    secondarySource: null,
    coverSource: null,
    time: 3.25,
    background: 'scene',
    floatingShadow: true,
  };
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  };
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const frames = new Map();
  let nextFrame = 1;
  globalThis.requestAnimationFrame = (callback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => frames.delete(id);
  const paint = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(0));
  };
  const observers = [];
  globalThis.ResizeObserver = class {
    disconnected = false;
    constructor(callback) {
      this.callback = callback;
      observers.push(this);
    }
    observe(host) {
      this.host = host;
    }
    disconnect() {
      this.disconnected = true;
    }
    resize() {
      if (!this.disconnected) this.callback();
    }
  };
  const canvas = () => Object.assign(new EventTarget(), { style: {} });
  const host = () => ({ clientWidth: 1000, clientHeight: 625 });
  function factory(readiness = () => Promise.resolve()) {
    const engines = [];
    class StudioEngine {
      constructor(canvas, config) {
        this.canvas = canvas;
        this.config = config;
        this.calls = [];
        this.disposals = 0;
        engines.push(this);
      }
      update(config) {
        this.config = config;
        this.calls.push(['update', config]);
      }
      setMedia(...sources) {
        this.sources = sources;
        this.calls.push(['media', ...sources]);
      }
      setTransparent(...values) {
        this.alpha = values;
      }
      resize(...size) {
        this.size = size;
      }
      whenReady() {
        return readiness();
      }
      render(time) {
        this.calls.push(['render', time]);
      }
      dispose(releaseContext) {
        this.disposals++;
        this.releasedContext = releaseContext;
      }
    }
    return { engines, module: { StudioEngine } };
  }
  const renders = (engine) => engine.calls.filter((call) => call[0] === 'render');

  // Execute the actual export-start handler up to main-engine configuration.
  // Cleanup must be synchronous and ordered before any capture GPU work,
  // rather than waiting for React's eventual passive busy-effect cleanup.
  {
    const studio = await readFile('src/studio.tsx', 'utf8');
    const ast = ts.createSourceFile(
      'studio.tsx',
      studio,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    let handler;
    const find = (node) => {
      if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'runExport')
        handler = node.initializer;
      ts.forEachChild(node, find);
    };
    find(ast);
    assert.ok(handler);
    for (const disposalFails of [false, true]) {
      const calls = [],
        stop = new Error('Startup failed.'),
        savedConfig = { motion: 'unfold' };
      const context = vm.createContext({
        engine: {
          current: {
            update(config) {
              calls.push(config.capture ? 'main-update' : 'main-restore');
              if (config.capture) throw stop;
            },
          },
        },
        exporting: { current: false },
        loadedRef: { current: true },
        liveBusy: false,
        poseTransitioning: false,
        ready: true,
        mediaBusyRef: { current: false },
        setBusy(value) {
          calls.push(value ? 'busy' : 'idle');
        },
        setProgress() {},
        setCaptureStats() {},
        setRecordedSource() {},
        setCountdown() {},
        setResult() {},
        result: null,
        live: null,
        abort: { current: null },
        AbortController,
        outputSize: () => ({ width: 2560, height: 1600 }),
        assets: [],
        exportPreviewRef: {
          current: {
            dispose() {
              calls.push('preview-disposed');
              if (disposalFails) throw stop;
            },
          },
        },
        config: savedConfig,
        configRef: { current: savedConfig },
        exportTime: 1,
        exportBackground: 'scene',
        floatingShadow: true,
        exportPreviewConfig: (config) => ({ ...config, capture: true }),
        tell() {
          calls.push('report-error');
        },
        sizeScene() {
          calls.push('resize');
        },
      });
      vm.runInContext(
        ts.transpileModule(`globalThis.startExport=${handler.getText(ast)};`, {
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText,
        context,
      );
      await context.startExport();
      assert.deepEqual(
        calls,
        disposalFails
          ? ['busy', 'preview-disposed', 'report-error', 'idle', 'main-restore', 'resize']
          : [
              'busy',
              'preview-disposed',
              'main-update',
              'report-error',
              'idle',
              'main-restore',
              'resize',
            ],
      );
      assert.equal(context.exporting.current, false);
      assert.equal(context.abort.current, null);
    }
  }

  // The real engine only releases a context when explicitly asked, after its
  // listeners and GPU objects are retired; default studio disposal is intact.
  for (const releaseContext of [false, true]) {
    const calls = [],
      resource = (label) => ({
        dispose() {
          calls.push(label);
        },
      });
    const engine = Object.create(StudioEngine.prototype);
    Object.assign(engine, {
      disposed: false,
      canvas: {
        removeEventListener() {
          calls.push('remove-listener');
        },
      },
      mediaWait: null,
      cinematic: null,
      clearModel() {
        calls.push('model');
      },
      mediaTexture: null,
      secondaryTexture: null,
      coverTexture: null,
      demos: new Map(),
      environmentTarget: resource('environment'),
      backgroundTexture: resource('background'),
      shadow: {
        material: { ...resource('shadow-material'), map: resource('shadow-map') },
        geometry: resource('shadow-geometry'),
      },
      renderer: {
        dispose() {
          calls.push('renderer');
        },
        forceContextLoss() {
          calls.push('release-context');
        },
      },
      scene: {
        clear() {
          calls.push('scene');
        },
      },
    });
    engine.dispose(releaseContext);
    engine.dispose(releaseContext);
    assert.equal(calls.filter((call) => call === 'renderer').length, 1);
    assert.equal(calls.filter((call) => call === 'release-context').length, releaseContext ? 1 : 0);
    if (releaseContext) {
      assert.equal(calls.at(-1), 'release-context');
      assert.ok(calls.indexOf('renderer') > calls.lastIndexOf('remove-listener'));
    }
  }

  // Background and shadow mapping is shared, complete, and does not mutate a
  // saved project, crop, or the live studio configuration.
  {
    const photo = { ...config, environment: 'biscayne' };
    for (const choice of ['light', 'dark', 'transparent'])
      assert.equal(exportPreviewConfig(photo, choice).environment, undefined);
    assert.equal(exportPreviewConfig(photo, 'scene').environment, 'biscayne');
    assert.equal(photo.environment, 'biscayne');
    const light = exportPreviewConfig(config, 'light', true);
    assert.equal(light.background, '#f4f2ee');
    assert.equal(light.backgroundStyle, 'solid');
    assert.equal(light.shadow, 0.25);
    const dark = exportPreviewConfig(config, 'dark', false);
    assert.equal(dark.background, '#111111');
    assert.equal(dark.shadow, 0);
    const scene = exportPreviewConfig(config, 'scene');
    assert.deepEqual(scene, config);
    assert.notEqual(scene.crop, config.crop);
    const alpha = exportPreviewConfig(config, 'transparent');
    assert.deepEqual(alpha, config);
    assert.equal(config.backgroundStyle, 'gradient');
    assert.equal(config.shadow, 0.13);
    assert.equal(exportPreviewConfig({ ...config, shadow: 0.7 }, 'scene', true).shadow, 0.7);
  }

  // Closing while the lazy engine chunk downloads never constructs a hidden
  // GPU renderer or delivers a state update after the component unmounts.
  {
    const pending = deferred(),
      fake = factory(),
      states = [],
      surface = canvas();
    const controller = new ExportPreviewController(host(), surface, (state) => states.push(state), {
      loadEngine: () => pending.promise,
    });
    controller.update(options);
    controller.dispose();
    controller.dispose();
    pending.resolve(fake.module);
    await settle();
    paint();
    assert.equal(fake.engines.length, 0);
    assert.deepEqual(states, [{ status: 'loading' }]);
    assert.equal(observers.at(-1).disconnected, true);
    surface.dispatchEvent(new Event('webglcontextrestored'));
    await settle();
    assert.equal(fake.engines.length, 0);
  }

  // An updated composition during lazy loading creates one renderer, uses the
  // newest sources/time, and never invokes shared video playback or seeking.
  {
    const pending = deferred(),
      fake = factory(),
      states = [],
      surface = canvas();
    let mediaMutations = 0;
    const video = {
      play() {
        mediaMutations++;
      },
      pause() {
        mediaMutations++;
      },
      get currentTime() {
        return 12.5;
      },
      set currentTime(_value) {
        mediaMutations++;
      },
    };
    const controller = new ExportPreviewController(host(), surface, (state) => states.push(state), {
      loadEngine: () => pending.promise,
    });
    controller.update(options);
    controller.update({
      ...options,
      time: 5,
      source: video,
      background: 'transparent',
      floatingShadow: false,
    });
    pending.resolve(fake.module);
    await settle();
    paint();
    assert.equal(fake.engines.length, 1);
    const engine = fake.engines[0];
    assert.equal(engine.sources[0], video);
    assert.deepEqual(engine.alpha, [true, false]);
    assert.equal(engine.config.shadow, 0);
    assert.deepEqual(renders(engine), [['render', 5]]);
    assert.deepEqual(engine.size, [900, 563, 1]);
    assert.equal(states.at(-1).status, 'ready');
    assert.equal(video.currentTime, 12.5);
    assert.equal(mediaMutations, 0);
    controller.dispose();
    assert.equal(engine.disposals, 1);
    assert.equal(engine.releasedContext, true);
  }

  // Stale hardware/media readiness cannot overwrite a more recent background
  // selection. Resizing repaints just the frozen frame with bounded dimensions.
  {
    const first = deferred(),
      second = deferred(),
      queue = [first.promise, second.promise];
    const fake = factory(() => queue.shift() ?? Promise.resolve()),
      states = [],
      element = host();
    const controller = new ExportPreviewController(
      element,
      canvas(),
      (state) => states.push(state),
      { loadEngine: async () => fake.module },
    );
    controller.update(options);
    await settle();
    controller.update({ ...options, time: 7, background: 'dark' });
    await settle();
    first.resolve();
    await settle();
    paint();
    assert.deepEqual(renders(fake.engines[0]), []);
    second.resolve();
    await settle();
    paint();
    const engine = fake.engines[0];
    assert.deepEqual(renders(engine), [['render', 7]]);
    assert.equal(engine.config.background, '#111111');
    element.clientWidth = 4000;
    element.clientHeight = 4000;
    observers.at(-1).resize();
    paint();
    assert.deepEqual(engine.size, [720, 720, 1]);
    assert.deepEqual(renders(engine).at(-1), ['render', 7]);
    element.clientWidth = 0;
    observers.at(-1).resize();
    paint();
    assert.deepEqual(engine.size, [720, 720, 1]);
    controller.dispose();
    observers.at(-1).resize();
    paint();
    assert.equal(engine.disposals, 1);
    assert.equal(engine.releasedContext, true);
  }

  // A late rejection after replacement/unmount is observed without reporting
  // an error for the new composition or resurrecting a disposed renderer.
  {
    const first = deferred(),
      second = deferred(),
      queue = [first.promise, second.promise];
    const fake = factory(() => queue.shift() ?? Promise.resolve()),
      states = [];
    const controller = new ExportPreviewController(
      host(),
      canvas(),
      (state) => states.push(state),
      { loadEngine: async () => fake.module },
    );
    controller.update(options);
    await settle();
    controller.update({ ...options, time: 9 });
    await settle();
    first.reject(new Error('Old source failed.'));
    await settle();
    assert.equal(states.at(-1).status, 'loading');
    controller.dispose();
    const count = states.length;
    second.reject(new Error('Source failed after closing.'));
    await settle();
    paint();
    assert.equal(states.length, count);
    assert.equal(fake.engines[0].disposals, 1);
  }

  // A failed import can be retried; a readiness deadline reports a usable retry
  // and ignores its eventual stale success.
  {
    const waiting = deferred(),
      fake = factory(() => waiting.promise),
      states = [];
    let attempts = 0;
    const controller = new ExportPreviewController(
      host(),
      canvas(),
      (state) => states.push(state),
      {
        readinessTimeout: 10,
        loadEngine: async () => {
          if (++attempts === 1) throw new Error('Offline.');
          return fake.module;
        },
      },
    );
    controller.update(options);
    await settle();
    assert.equal(states.at(-1).message, 'Offline.');
    controller.retry();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match(states.at(-1).message, /too long/);
    waiting.resolve();
    await settle();
    paint();
    assert.equal(states.at(-1).status, 'error');
    controller.retry();
    await settle();
    paint();
    assert.equal(states.at(-1).status, 'ready');
    controller.dispose();
  }

  // Context restoration rechecks readiness on the existing engine. A lost
  // context cannot render, and closed viewers stop all listeners/frames.
  {
    const fake = factory(),
      states = [],
      surface = canvas();
    const controller = new ExportPreviewController(host(), surface, (state) => states.push(state), {
      loadEngine: async () => fake.module,
    });
    controller.update(options);
    await settle();
    paint();
    const engine = fake.engines[0];
    surface.dispatchEvent(new Event('webglcontextlost'));
    controller.update({ ...options, time: 4 });
    await settle();
    paint();
    assert.equal(renders(engine).length, 1);
    assert.equal(states.at(-1).status, 'loading');
    surface.dispatchEvent(new Event('webglcontextrestored'));
    await settle();
    paint();
    assert.deepEqual(renders(engine).at(-1), ['render', 4]);
    assert.equal(states.at(-1).status, 'ready');
    controller.update({ ...options, time: 6 });
    await settle();
    controller.dispose();
    paint();
    assert.equal(renders(engine).length, 2);
    assert.equal(engine.disposals, 1);
  }
  console.log(
    'PASS: isolated export preview background/shadow mapping, lazy cancellation, latest-state readiness, media clock preservation, bounded resize, failed import/deadline retry, context recovery, and disposal.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
