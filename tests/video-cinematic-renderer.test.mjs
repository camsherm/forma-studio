import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const temporary = await mkdtemp(join(tmpdir(), 'forma-cinematic-tests-'));
try {
  const output = join(temporary, 'renderer.mjs');
  await build({
    entryPoints: ['src/video-renderer.ts'],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
    plugins: [
      {
        name: 'controlled-device-renderer',
        setup(build) {
          build.onResolve({ filter: /^\.\/engine$/ }, () => ({
            path: 'test-engine',
            namespace: 'test',
          }));
          build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
            loader: 'js',
            contents: `export class StudioEngine {
   constructor(canvas,config){this.canvas=canvas;this.config=config;this.renders=[];globalThis.cinematicEngine=this;}
   update(config){this.config=config;} setMedia(media){this.media=media;} setTransparent(){} resize(width,height,pixelRatio){this.size={width,height,pixelRatio};this.canvas.width=width;this.canvas.height=height;} resetView(){} dispose(){}
   whenReady(){return Promise.resolve();}
   render(time){this.renders.push(time);this.canvas.frame={device:this.config.device,time,sourceTime:this.media?.currentTime??null,sensor:this.config.screenSensor,camera:structuredClone(this.config.cinemaCamera??null),depthOfField:this.config.depthOfField,blurStrength:this.config.blurStrength};}
  }`,
          }));
        },
      },
    ],
  });
  class Context {
    constructor(canvas) {
      this.canvas = canvas;
      this.calls = [];
      this.stack = [];
      this.globalAlpha = 1;
      this.font = '10px sans-serif';
      this.fillStyle = '#000';
    }
    save() {
      this.stack.push({ alpha: this.globalAlpha, font: this.font, fill: this.fillStyle });
    }
    restore() {
      const state = this.stack.pop();
      if (state) {
        this.globalAlpha = state.alpha;
        this.font = state.font;
        this.fillStyle = state.fill;
      }
    }
    fillRect(x, y, w, h) {
      if (x === 0 && y === 0 && w === this.canvas.width && h === this.canvas.height)
        this.calls = [];
      this.calls.push({
        op: 'fill',
        color: typeof this.fillStyle === 'string' ? this.fillStyle : 'gradient',
        x,
        y,
        w,
        h,
      });
    }
    clearRect() {
      this.calls = [];
    }
    drawImage(source, ...args) {
      const frame =
        source instanceof Canvas
          ? {
              kind: 'canvas',
              width: source.width,
              height: source.height,
              frame: source.frame ?? structuredClone(source.context.calls),
            }
          : { kind: source.kind ?? 'image', id: source.id, time: source.currentTime ?? null };
      this.calls.push({ op: 'draw', source: frame, args, alpha: this.globalAlpha });
    }
    fillText(text, x, y) {
      this.calls.push({ op: 'text', text, x, y, font: this.font, alpha: this.globalAlpha });
    }
    measureText(text) {
      const size = Number(/([0-9.]+)px/.exec(this.font)?.[1] ?? 10);
      return { width: text.length * size * 0.5 };
    }
    translate() {}
    beginPath() {}
    roundRect() {}
    fill() {}
    clip() {}
    stroke() {}
    createRadialGradient() {
      return { addColorStop() {} };
    }
  }
  class Canvas {
    constructor() {
      this._width = 960;
      this._height = 540;
      this.clientWidth = 960;
      this.clientHeight = 540;
      this.context = new Context(this);
    }
    set width(value) {
      this._width = value;
      if (this.context) this.context.calls = [];
    }
    get width() {
      return this._width;
    }
    set height(value) {
      this._height = value;
      if (this.context) this.context.calls = [];
    }
    get height() {
      return this._height;
    }
    getContext() {
      return this.context;
    }
  }
  class SourceVideo extends EventTarget {
    kind = 'video';
    id = 'recording';
    duration = 8;
    readyState = 2;
    seeking = false;
    time = 0;
    seekCount = 0;
    pause() {}
    set currentTime(value) {
      this.seekCount++;
      this.time = value;
      this.seeking = true;
      queueMicrotask(() => {
        this.seeking = false;
        this.dispatchEvent(new Event('seeked'));
      });
    }
    get currentTime() {
      return this.time;
    }
  }
  const fontLoads = [];
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.document = {
    createElement: (name) => {
      assert.equal(name, 'canvas');
      return new Canvas();
    },
    fonts: {
      ready: Promise.resolve(),
      load: (font) => {
        fontLoads.push(font);
        return Promise.resolve([]);
      },
    },
  };
  const { VideoRenderer } = await import(pathToFileURL(output).href);
  const video = new SourceVideo();
  const assets = [
    {
      id: 'clip',
      name: 'Recording',
      type: 'video',
      url: 'blob:clip',
      blob: new Blob(['video'], { type: 'video/mp4' }),
      media: video,
      width: 1206,
      height: 2622,
      duration: 8,
    },
    {
      id: 'logo',
      name: 'Logo',
      type: 'image',
      url: 'blob:logo',
      blob: new Blob(['image'], { type: 'image/png' }),
      media: { kind: 'image', id: 'logo' },
      width: 512,
      height: 512,
    },
  ];
  const scene = (id, composition, mediaId, extra = {}) => ({
    id,
    composition,
    mediaId,
    title: `Title ${id}`,
    subtitle: 'Supporting text',
    duration: 5,
    motion: 'glide',
    fit: 'contain',
    device: 'iphone',
    ...extra,
  });
  const project = {
    version: 1,
    name: 'Cinematic test',
    template: 'cinematic',
    aspect: 'landscape',
    background: '#f4f5f7',
    accent: '#007aff',
    scenes: [
      scene('hero', 'hero', 'clip', { mediaStart: 1, mediaSpeed: 1.5 }),
      scene('detail', 'detail', 'clip', {
        mediaStart: 2,
        mediaSpeed: 0.5,
        screenCrop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
      }),
      scene('title', 'title', 'logo'),
      scene('outro', 'outro', 'logo'),
      scene('sample', 'split', undefined),
    ],
  };
  const canvas = new Canvas(),
    renderer = new VideoRenderer(canvas, project, assets),
    engine = globalThis.cinematicEngine;
  const frame = async (time) => {
    await renderer.prepareFrame(time);
    renderer.render(time);
    return structuredClone(canvas.context.calls);
  };
  await frame(2);
  assert.equal(
    video.currentTime,
    4,
    'scene source offset and playback speed drive actual decoded frame',
  );
  assert.equal(
    engine.config.screenSensor,
    'source',
    'native screenshot/recording owns its sensor silhouette',
  );
  assert.ok(
    fontLoads.some((font) => font.includes('500 72px "Forma Sans"')),
    'caption font is explicitly loaded before rendering',
  );
  const detail = await frame(5.2);
  assert.ok(Math.abs(video.currentTime - 2.1) < 1e-9);
  const sourceDraw = detail.find((call) => call.op === 'draw' && call.source.kind === 'video');
  assert.ok(sourceDraw, 'detail composition draws source pixels directly');
  assert.deepEqual(
    sourceDraw.args.slice(0, 4),
    [120.60000000000001, 524.4, 603, 1048.8],
    'detail uses the configured source crop',
  );
  const blend = detail.at(-1);
  assert.equal(blend.op, 'draw');
  assert.equal(blend.source.kind, 'canvas');
  assert.ok(
    blend.alpha > 0 && blend.alpha < 1,
    'scene boundary blends outgoing snapshot over current scene',
  );
  const deviceFrame = (value) => {
    if (value && typeof value === 'object') {
      if ('sourceTime' in value) return value;
      for (const child of Object.values(value)) {
        const found = deviceFrame(child);
        if (found) return found;
      }
    }
  };
  assert.equal(
    deviceFrame(blend.source.frame).sourceTime,
    8 - 1 / 120,
    'outgoing recording holds its final available source frame',
  );
  const boundary = await frame(5);
  assert.equal(
    boundary.at(-1).alpha,
    1,
    'boundary begins with previous scene, never a blank frame',
  );
  await frame(9.9);
  await frame(1.2);
  const outOfOrder = await frame(5.2);
  assert.deepEqual(
    outOfOrder,
    detail,
    'scrubbing out of order yields the same source times and dissolve commands as sequential export',
  );
  const afterBlend = await frame(5.6);
  assert.equal(
    afterBlend.filter((call) => call.op === 'draw' && call.source.kind === 'canvas').length,
    0,
    'detail settles to its own complete frame after dissolve',
  );
  const renders = engine.renders.length;
  const title = await frame(10.8);
  assert.equal(engine.renders.length, renders, 'title card omits decorative device rendering');
  assert.ok(title.some((call) => call.op === 'text' && call.text === 'Title title'));
  assert.ok(title.some((call) => call.op === 'draw' && call.source.id === 'logo'));
  const outro = await frame(15.8);
  assert.ok(outro.some((call) => call.op === 'text' && call.text === 'Title outro'));
  await frame(20.8);
  assert.equal(
    engine.config.screenSensor,
    'hardware',
    'sample screens restore physical sensor rendering',
  );
  renderer.resize(1920, 1080, 1);
  const fullHD = await frame(5.2);
  assert.equal(fullHD.at(-1).source.width, 1920);
  assert.equal(
    fullHD.at(-1).source.height,
    1080,
    'export preparation rebuilds dissolve at exact output dimensions',
  );
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(
    () => renderer.prepareFrame(1, abort.signal),
    (error) => error.name === 'AbortError',
  );
  renderer.dispose();
  // Product films keep video pixels on the physical hardware and drive one
  // deterministic camera view across the entire output, including macro shots.
  const hardwareShot = scene('physical', 'device', 'clip', {
    duration: 5,
    transition: 'cut',
    cameraYaw: -120,
    yawEnd: 60,
    cameraTilt: -10,
    tiltEnd: 20,
    cameraRoll: -8,
    rollEnd: 12,
    zoomStart: 0.7,
    zoomEnd: 1.9,
    elevationStart: -0.1,
    elevationEnd: 0.3,
    cameraOffsetXStart: -0.2,
    cameraOffsetXEnd: 0.3,
    cameraOffsetYStart: 0.15,
    cameraOffsetYEnd: -0.25,
    mediaStart: 1,
    mediaSpeed: 1.5,
    finish: 'burgundy',
    lighting: 'cinema',
  });
  const hardwareProject = { ...project, template: 'hardware', scenes: [hardwareShot] };
  const hardwareCanvas = new Canvas(),
    hardwareRenderer = new VideoRenderer(hardwareCanvas, hardwareProject, assets),
    hardwareEngine = globalThis.cinematicEngine;
  const hardwareFrame = async (time) => {
    await hardwareRenderer.prepareFrame(time);
    hardwareRenderer.render(time);
    return structuredClone(hardwareCanvas.context.calls);
  };
  const close = (actual, expected, label) =>
    assert.ok(Math.abs(actual - expected) < 1e-10, `${label}: ${actual} vs ${expected}`);
  const firstHardware = await hardwareFrame(0);
  assert.deepEqual(hardwareEngine.size, { width: 960, height: 540, pixelRatio: 1 });
  const fullDevice = firstHardware.filter((call) => call.op === 'draw');
  assert.equal(fullDevice.length, 1, 'hardware shot is one physical render, not a screenshot card');
  assert.equal(fullDevice[0].source.kind, 'canvas');
  assert.deepEqual(fullDevice[0].args, [0, 0, 960, 540]);
  assert.equal(fullDevice[0].alpha, 1);
  let pose = hardwareEngine.config;
  close(pose.rotateY, -120, 'start orbit');
  close(pose.rotateX, -10, 'start tilt');
  close(pose.view.z, (-8 * Math.PI) / 180, 'start roll uses radians');
  close(pose.view.zoom, 0.7, 'start zoom');
  close(pose.view.elevation, -0.1, 'start elevation');
  assert.deepEqual(pose.cameraOffset, { x: -0.2, y: 0.15 });
  assert.equal(pose.finish, 'burgundy');
  assert.equal(pose.cinemaLighting, 'dark');
  assert.equal(pose.screenSensor, 'source');
  assert.equal(video.currentTime, 1);
  await hardwareFrame(1.25);
  pose = hardwareEngine.config;
  assert.ok(
    pose.rotateY > -120 && pose.rotateY < -75,
    'camera eases into travel rather than moving at a constant initial rate',
  );
  close(pose.rotateY, -120 + 180 * 0.103515625, 'quarter-time eased orbit');
  assert.equal(video.currentTime, 2.875, 'recording advances on source clock while camera moves');
  await hardwareFrame(2.5);
  pose = hardwareEngine.config;
  close(pose.rotateY, -30, 'midpoint orbit');
  close(pose.rotateX, 5, 'midpoint tilt');
  close(pose.view.z, (2 * Math.PI) / 180, 'midpoint roll');
  close(pose.view.zoom, 1.3, 'midpoint zoom');
  close(pose.view.elevation, 0.1, 'midpoint elevation');
  close(pose.cameraOffset.x, 0.05, 'midpoint horizontal pan');
  close(pose.cameraOffset.y, -0.05, 'midpoint vertical pan');
  const endHardware = await hardwareFrame(5);
  pose = hardwareEngine.config;
  close(pose.rotateY, 60, 'end orbit');
  close(pose.rotateX, 20, 'end tilt');
  close(pose.view.z, (12 * Math.PI) / 180, 'end roll');
  close(pose.view.zoom, 1.9, 'end zoom');
  close(pose.view.elevation, 0.3, 'end elevation');
  assert.deepEqual(pose.cameraOffset, { x: 0.3, y: -0.25 });
  assert.equal(
    video.currentTime,
    8 - 1 / 120,
    'macro shot holds final source frame when clip is shorter',
  );
  await hardwareFrame(0.8);
  const repeatedEnd = await hardwareFrame(5);
  assert.deepEqual(
    repeatedEnd,
    endHardware,
    'camera pose and source frame are independent of scrub order',
  );
  hardwareRenderer.setProject(
    { ...hardwareProject, scenes: [{ ...hardwareShot, motion: 'still' }] },
    assets,
  );
  await hardwareFrame(2.5);
  close(hardwareEngine.config.rotateY, -120, 'Still freezes the camera');
  assert.equal(video.currentTime, 4.75, 'Still does not freeze the app recording');
  hardwareRenderer.setProject(
    { ...hardwareProject, scenes: [{ ...hardwareShot, mediaFrozen: true, mediaStart: 1.25 }] },
    assets,
  );
  await hardwareFrame(2.5);
  assert.equal(
    video.currentTime,
    1.25,
    'explicit recording hold retains the selected native source frame while the camera moves',
  );
  await hardwareFrame(4.8);
  assert.equal(video.currentTime, 1.25, 'recording hold has no hidden source advancement');
  const nextShot = {
    ...hardwareShot,
    id: 'next',
    composition: 'detail',
    mediaStart: 0,
    mediaSpeed: 1,
    transition: 'cut',
  };
  hardwareRenderer.setProject({ ...hardwareProject, scenes: [hardwareShot, nextShot] }, assets);
  const cleanCut = await hardwareFrame(5);
  assert.equal(
    cleanCut.filter((call) => call.op === 'draw').length,
    1,
    'clean cut has one incoming hardware frame and no outgoing ghost',
  );
  assert.equal(cleanCut.find((call) => call.op === 'draw').source.frame.sourceTime, 0);
  assert.ok(
    !cleanCut.some((call) => call.op === 'draw' && call.source.kind === 'video'),
    'even a detail-labelled shot stays on 3D hardware in Product film',
  );
  hardwareRenderer.setProject(
    { ...hardwareProject, scenes: [hardwareShot, { ...nextShot, transition: 'dissolve' }] },
    assets,
  );
  const chosenDissolve = await hardwareFrame(5.2);
  assert.equal(
    chosenDissolve.filter((call) => call.op === 'draw').length,
    2,
    'optional dissolve remains available when explicitly selected',
  );
  hardwareRenderer.setProject(
    {
      ...hardwareProject,
      scenes: [hardwareShot, { ...nextShot, transition: 'dissolve', transitionDuration: 0.2 }],
    },
    assets,
  );
  const shortBlend = await hardwareFrame(5.1);
  close(shortBlend.at(-1).alpha, 0.5, 'short content blend uses its selected duration');
  const settledBlend = await hardwareFrame(5.21);
  assert.equal(
    settledBlend.filter((call) => call.op === 'draw').length,
    1,
    'short handoff settles before the next native action',
  );
  hardwareRenderer.setProject({ ...hardwareProject, scenes: [hardwareShot, nextShot] }, assets);
  const cutAfterDissolve = await hardwareFrame(5.2);
  assert.equal(
    cutAfterDissolve.filter((call) => call.op === 'draw').length,
    1,
    'switching back to cut cannot reuse a cached dissolve',
  );
  hardwareRenderer.setProject(
    { ...hardwareProject, scenes: [{ ...hardwareShot, mediaId: undefined, lighting: 'studio' }] },
    assets,
  );
  await hardwareFrame(1);
  assert.equal(
    hardwareEngine.config.screenSensor,
    'hardware',
    'sample screen uses the retained native cutout',
  );
  assert.equal(hardwareEngine.config.cinemaLighting, 'softbox');
  hardwareRenderer.resize(1080, 1920, 1);
  const portraitHardware = await hardwareFrame(1);
  assert.deepEqual(
    portraitHardware.find((call) => call.op === 'draw').args,
    [0, 0, 1080, 1920],
    'portrait export also uses a full physical camera view',
  );
  // A staged physical flip must reach the renderer as keyframed transforms,
  // even when its old two-endpoint controls describe a different shot.
  const beat = (progress, yaw, tilt, roll, zoom, elevation, offsetX, offsetY) => ({
    progress,
    yaw,
    tilt,
    roll,
    zoom,
    elevation,
    offsetX,
    offsetY,
  });
  const stagedFlip = {
    ...hardwareShot,
    mediaStart: 0,
    mediaSpeed: 1,
    lightMode: 'directed',
    lightStart: 0.3,
    lightEnd: 0.9,
    lightAngleStart: -180,
    lightAngleEnd: -180,
    cameraPath: [
      beat(0, 180, -10, -6, 1.4, -0.1, -0.2, -0.1),
      beat(0.2, 180, -10, -6, 1, -0.1, -0.2, -0.1),
      beat(0.8, 0, 0, 0, 1.1, 0.1, 0.2, 0.1),
      beat(1, 0, 0, 0, 1.1, 0.1, 0.2, 0.1),
    ],
  };
  hardwareRenderer.setProject({ ...hardwareProject, scenes: [stagedFlip] }, assets);
  await hardwareFrame(0.5);
  close(
    hardwareEngine.config.rotateY,
    180,
    'renderer retains rear-view orientation during opening dolly',
  );
  await hardwareFrame(2.5);
  pose = hardwareEngine.config;
  close(pose.rotateY, 90, 'renderer reaches physical edge halfway through flip');
  close(pose.rotateX, -5, 'keyframed tilt reaches engine');
  close(pose.view.z, (-3 * Math.PI) / 180, 'keyframed roll reaches engine');
  close(pose.view.zoom, 1.05, 'keyframed zoom reaches engine');
  close(pose.view.elevation, 0, 'keyframed elevation reaches engine');
  close(pose.cameraOffset.x, 0, 'keyframed horizontal framing reaches engine');
  close(pose.cameraOffset.y, 0, 'keyframed vertical framing reaches engine');
  close(pose.cinemaIntensity, 0.6, 'light intensity reaches engine');
  close(
    Math.cos((pose.cinemaLightAngle * Math.PI) / 180),
    -1,
    'directed light reaches engine at selected physical direction',
  );
  const edgeConfig = structuredClone(pose);
  await hardwareFrame(4.5);
  close(hardwareEngine.config.rotateY, 0, 'renderer holds readable front after full flip');
  assert.equal(video.currentTime, 4.5, 'recorded app keeps playing during front hold');
  await hardwareFrame(0);
  await hardwareFrame(2.5);
  assert.deepEqual(
    hardwareEngine.config,
    edgeConfig,
    'keyframe and directed-light engine inputs are independent of scrub order',
  );
  // Natural blur integrates real short-exposure camera views during the flip,
  // never CSS-blurs the app recording or smears a stationary reading hold.
  hardwareRenderer.setProject(
    { ...hardwareProject, scenes: [{ ...stagedFlip, motionBlur: true }] },
    assets,
  );
  const beforeExposure = hardwareEngine.renders.length,
    blurred = await hardwareFrame(2.5);
  assert.equal(
    hardwareEngine.renders.length - beforeExposure,
    3,
    'fast flip uses three physical camera samples',
  );
  const exposure = blurred.find((call) => call.op === 'draw').source.frame;
  assert.equal(exposure.length, 3);
  close(
    exposure.reduce((sum, call) => sum + call.alpha, 0),
    1,
    'exposure sample weights preserve brightness',
  );
  assert.ok(
    exposure.every((call) => call.source.frame.sourceTime === 2.5),
    'all exposure samples retain one decoded native app frame',
  );
  close(hardwareEngine.config.rotateY, 90, 'engine control state returns to output-frame center');
  const beforeHold = hardwareEngine.renders.length;
  await hardwareFrame(4.5);
  assert.equal(
    hardwareEngine.renders.length - beforeHold,
    1,
    'reading hold stays sharp and avoids extra rendering',
  );
  await hardwareFrame(0);
  const repeatedExposure = await hardwareFrame(2.5);
  assert.deepEqual(
    repeatedExposure,
    blurred,
    'subframe exposure is deterministic under out-of-order scrubbing',
  );
  // Isolate physical camera tracking from object rotation: the old pose holds
  // perfectly still, so these views can differ only through actual optics.
  const stillPose = [beat(0, 0, 0, 0, 1, 0, 0, 0), beat(1, 0, 0, 0, 1, 0, 0, 0)];
  const optics = {
    focalLength: 100,
    target: { x: 0.1325, y: 1.9725, z: -0.358 },
    focus: { x: 0.2, y: 2.02, z: -0.35 },
    distanceStart: 4,
    distanceEnd: 6,
    truckStart: { x: -1, y: -0.2, z: 0.3 },
    truckEnd: { x: 1, y: 0.2, z: -0.3 },
    depthOfField: 0.35,
  };
  const opticalShot = {
    ...stagedFlip,
    cameraPath: stillPose,
    cameraOptics: optics,
    motionBlur: false,
    mediaStart: 1,
    mediaSpeed: 0.5,
  };
  hardwareRenderer.setProject({ ...hardwareProject, scenes: [opticalShot] }, assets);
  await hardwareFrame(0);
  let lens = hardwareEngine.config.cinemaCamera;
  assert.equal(lens.focalLength, 100);
  assert.equal(lens.distance, 4);
  assert.deepEqual(lens.target, optics.target);
  assert.deepEqual(lens.focus, optics.focus);
  assert.deepEqual(lens.positionOffset, optics.truckStart);
  assert.equal(hardwareEngine.config.depthOfField, true);
  assert.equal(
    hardwareEngine.config.blurStrength,
    0.35,
    'explicit macro focus strength reaches the engine',
  );
  await hardwareFrame(1.25);
  lens = hardwareEngine.config.cinemaCamera;
  assert.ok(
    lens.distance > 4 && lens.distance < 4.5,
    'physical dolly eases gently away from its start',
  );
  assert.ok(
    lens.positionOffset.x > -1 && lens.positionOffset.x < -0.5,
    'truck follows the same intentional easing',
  );
  await hardwareFrame(2.5);
  lens = hardwareEngine.config.cinemaCamera;
  close(lens.distance, 5, 'midpoint working distance');
  for (const axis of ['x', 'y', 'z'])
    close(lens.positionOffset[axis], 0, `midpoint physical ${axis} tracking`);
  assert.equal(
    video.currentTime,
    2.25,
    'physical lens and focus do not change source recording time',
  );
  const opticalMid = structuredClone(hardwareEngine.config);
  await hardwareFrame(5);
  lens = hardwareEngine.config.cinemaCamera;
  assert.equal(lens.distance, 6);
  assert.deepEqual(lens.positionOffset, optics.truckEnd);
  assert.deepEqual(
    lens.focus,
    optics.focus,
    'local retained focus stays fixed throughout camera travel',
  );
  await hardwareFrame(0.3);
  await hardwareFrame(2.5);
  assert.deepEqual(
    hardwareEngine.config,
    opticalMid,
    'physical camera configuration is stable under out-of-order seeks',
  );
  hardwareRenderer.setProject(
    { ...hardwareProject, scenes: [{ ...opticalShot, motionBlur: true }] },
    assets,
  );
  await hardwareRenderer.prepareFrame(2.5);
  const sourceSeeks = video.seekCount,
    priorOpticalDraws = hardwareEngine.renders.length;
  hardwareRenderer.render(2.5);
  const trackedExposure = structuredClone(hardwareCanvas.context.calls),
    physicalSamples = trackedExposure.find((call) => call.op === 'draw').source.frame;
  assert.equal(
    hardwareEngine.renders.length - priorOpticalDraws,
    3,
    'physical tracking alone receives three short camera exposures',
  );
  assert.equal(
    video.seekCount,
    sourceSeeks,
    'camera exposure integration never seeks or decodes a different native UI frame',
  );
  assert.ok(
    physicalSamples.every(
      (sample) =>
        sample.source.frame.sourceTime === 2.25 && sample.source.frame.camera.focalLength === 100,
    ),
  );
  assert.ok(
    physicalSamples[0].source.frame.camera.distance <
      physicalSamples[1].source.frame.camera.distance &&
      physicalSamples[1].source.frame.camera.distance <
        physicalSamples[2].source.frame.camera.distance,
    'samples contain different true dolly positions',
  );
  assert.ok(
    physicalSamples[0].source.frame.camera.positionOffset.x <
      physicalSamples[2].source.frame.camera.positionOffset.x,
    'samples contain different physical truck views',
  );
  assert.ok(
    physicalSamples.every(
      (sample) =>
        JSON.stringify(sample.source.frame.camera.target) === JSON.stringify(optics.target) &&
        JSON.stringify(sample.source.frame.camera.focus) === JSON.stringify(optics.focus),
    ),
    'subframes keep one exact retained-hardware aim/focus',
  );
  close(
    hardwareEngine.config.cinemaCamera.distance,
    5,
    'post-exposure camera state returns to the frame center',
  );
  const readingOptics = {
    ...optics,
    distanceStart: 5,
    distanceEnd: 5,
    truckStart: { x: 0, y: 0, z: 0 },
    truckEnd: { x: 0, y: 0, z: 0 },
    depthOfField: 0,
  };
  hardwareRenderer.setProject(
    {
      ...hardwareProject,
      scenes: [{ ...opticalShot, cameraOptics: readingOptics, motionBlur: true }],
    },
    assets,
  );
  const beforeOpticalHold = hardwareEngine.renders.length;
  await hardwareFrame(2.5);
  assert.equal(
    hardwareEngine.renders.length - beforeOpticalHold,
    1,
    'physical-lens app hold remains one sharp render',
  );
  assert.equal(hardwareEngine.config.depthOfField, false);
  assert.equal(hardwareEngine.config.blurStrength, 0, 'reading hold clears macro softness');
  assert.equal(video.currentTime, 2.25, 'the real app recording still plays through a sharp hold');
  hardwareRenderer.setProject(
    { ...hardwareProject, scenes: [{ ...opticalShot, motion: 'still', motionBlur: true }] },
    assets,
  );
  const beforeStillOptics = hardwareEngine.renders.length;
  await hardwareFrame(2.5);
  assert.equal(hardwareEngine.renders.length - beforeStillOptics, 1);
  assert.equal(hardwareEngine.config.cinemaCamera.distance, 4);
  assert.deepEqual(
    hardwareEngine.config.cinemaCamera.positionOffset,
    optics.truckStart,
    'Still freezes physical optics at their opening pose',
  );
  assert.equal(video.currentTime, 2.25, 'Still camera never freezes decoded app use');
  hardwareRenderer.setProject(
    { ...hardwareProject, scenes: [{ ...stagedFlip, cameraPath: stillPose }] },
    assets,
  );
  await hardwareFrame(2.5);
  assert.equal(
    hardwareEngine.config.cinemaCamera,
    undefined,
    'returning to old film scenes clears physical lens state',
  );
  hardwareRenderer.dispose();
  console.log(
    'Cinematic renderer checks passed: source offset/speed/final hold, cropped detail, device/title/outro compositions, font readiness, source sensor policy, deterministic nonblank dissolve across scrubbing and export sizes; full-frame hardware camera endpoints/easing and staged rear/edge/front paths, roll/zoom/pan, directed light, still-camera video playback, clean cuts and cutout policy.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
