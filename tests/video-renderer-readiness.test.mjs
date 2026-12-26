import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const temporary = await mkdtemp(join(tmpdir(), 'forma-renderer-tests-'));
const actualTimeout = globalThis.setTimeout;
try {
  const file = join(temporary, 'renderer.mjs');
  await build({
    entryPoints: ['src/video-renderer.ts'],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
    plugins: [
      {
        name: 'controlled-engine',
        setup(build) {
          build.onResolve({ filter: /^\.\/engine$/ }, () => ({
            path: 'controlled-engine',
            namespace: 'test',
          }));
          build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
            contents: `
 export class StudioEngine {
 constructor(canvas,config){this.canvas=canvas;this.device=config.device;this.selected=[];this.readyCalls=0;this.block=null;globalThis.testEngine=this;}
 update(config){this.device=config.device;this.selected.push(config.device);}
 setTransparent(){} setMedia(){} resize(){} resetView(){} render(){} dispose(){this.disposed=true;}
 whenReady(){this.readyCalls++;return this.block??Promise.resolve();}
 }`,
            loader: 'js',
          }));
        },
      },
    ],
  });
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.document = {
    createElement: () => ({ width: 1, height: 1 }),
    fonts: { ready: Promise.resolve() },
  };
  const { VideoRenderer } = await import(pathToFileURL(file).href);
  const canvas = () => ({
    width: 960,
    height: 540,
    clientWidth: 960,
    clientHeight: 540,
    getContext: () => ({}),
  });
  const scene = (id, device) => ({
    id,
    device,
    title: 'A title',
    subtitle: 'Supporting text',
    duration: 5,
    motion: 'glide',
    fit: 'contain',
  });
  const project = {
    version: 1,
    name: 'Test',
    template: 'launch',
    aspect: 'landscape',
    background: '#202020',
    accent: '#c7daa4',
    scenes: [scene('a', 'iphone'), scene('b', 'ipad'), scene('c', 'iphone')],
  };
  const renderer = new VideoRenderer(canvas(), project);
  const engine = globalThis.testEngine;
  let release;
  engine.block = new Promise((resolve) => (release = resolve));
  const a = renderer.prepareFrame(0),
    b = renderer.prepareFrame(6);
  // Both frame requests share a single active device prewarm.
  assert.equal(engine.readyCalls, 1);
  release();
  engine.block = null;
  await Promise.all([a, b]);
  assert.ok(engine.selected.includes('iphone'));
  assert.ok(engine.selected.includes('ipad'));
  assert.equal(engine.device, 'ipad');
  renderer.setProject({ ...project, scenes: [scene('watch', 'watch')] });
  await renderer.prepareFrame(0);
  assert.equal(engine.device, 'watch');
  renderer.dispose();
  assert.equal(engine.disposed, true);
  // Disposing must settle pending startup without retaining its 45-second timer.
  const closing = new VideoRenderer(canvas(), project);
  const closingEngine = globalThis.testEngine;
  closingEngine.block = new Promise(() => {});
  const pending = closing.whenReady();
  closing.dispose();
  await assert.rejects(
    () => pending,
    (error) => error.name === 'AbortError',
  );
  // A network/model callback that never settles becomes an actionable error.
  globalThis.setTimeout = (fn, milliseconds, ...args) =>
    actualTimeout(fn, milliseconds > 10000 ? 2 : milliseconds, ...args);
  const stalled = new VideoRenderer(canvas(), project);
  globalThis.testEngine.block = new Promise(() => {});
  await assert.rejects(() => stalled.whenReady(), /device preview took too long/);
  stalled.dispose();
  // Fonts use a separate deadline and do not hang a loaded model indefinitely.
  document.fonts.ready = new Promise(() => {});
  const stalledFonts = new VideoRenderer(canvas(), project);
  await assert.rejects(() => stalledFonts.whenReady(), /film fonts took too long/);
  stalledFonts.dispose();
  console.log(
    'Video renderer checks passed: shared prewarm, multiple devices, project changes, disposal cancellation, stalled model and font deadlines.',
  );
} finally {
  globalThis.setTimeout = actualTimeout;
  await rm(temporary, { recursive: true, force: true });
}
