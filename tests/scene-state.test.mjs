import assert from 'node:assert/strict';
const { normalizeView, motionPose, stillConfig, wrapAngle, spinAngle } = await import(
  process.env.FORMA_SCENE_MODULE
);
const { StudioEngine } = await import(process.env.FORMA_ENGINE_MODULE);
const { currentDuoFoldAngle, computeDuoDisplayState } = await import(
  process.env.FORMA_MOTION_MODULE
);
const defaultView = { x: 0, y: 0, z: 0, zoom: 1, elevation: 0 };
assert.deepEqual(normalizeView(), defaultView, 'old projects retain a neutral view');
assert.deepEqual(
  normalizeView({ x: NaN, y: Infinity, z: -Infinity, zoom: NaN, elevation: NaN }),
  defaultView,
);
const dragged = { x: 0.42, y: 1.73, z: 0, zoom: 1.34, elevation: 0 };
assert.deepEqual(
  normalizeView(JSON.parse(JSON.stringify(dragged))),
  normalizeView(dragged),
  'dragged composition survives a portable project round trip',
);
const base = {
  device: 'duo',
  duration: 6,
  foldAngle: 145,
  foldBlur: true,
  view: dragged,
  rotateX: -6,
  rotateY: -15,
  scale: 1,
  shadow: 0.5,
  depthOfField: false,
  blurStrength: 0.35,
};
for (const motion of ['spin', 'unfold', 'focus', 'float', 'orbit', 'still']) {
  for (let f = 0; f < 360; f++) {
    const t = f / 60,
      c = { ...base, motion },
      before = motionPose(c, t),
      still = stillConfig(c, t),
      after = motionPose(still, 0);
    assert.equal(still.motion, 'still');
    for (const axis of ['x', 'y', 'z'])
      assert.ok(
        Math.abs(wrapAngle(c.view[axis] + before[axis] - still.view[axis] - after[axis])) < 1e-10,
        `${motion} ${axis} must not jump when made still`,
      );
    assert.ok(
      Math.abs(c.view.elevation + before.elevation - still.view.elevation - after.elevation) <
        1e-10,
    );
    assert.equal(still.foldAngle, currentDuoFoldAngle(c, t));
    assert.equal(still.view.zoom, dragged.zoom);
    assert.deepEqual(
      computeDuoDisplayState(still, 20),
      computeDuoDisplayState(c, t),
      'freezing the hinge also freezes its angle-derived optical appearance',
    );
    assert.deepEqual(
      stillConfig(still, 3),
      still,
      'choosing Still twice must not accumulate a transform',
    );
  }
}

// Exercise the real render method using a counting renderer, without requiring a GPU.
globalThis.HTMLVideoElement = class {
  currentTime = 0;
  readyState = 2;
};
function harness() {
  const engine = Object.create(StudioEngine.prototype);
  let draws = 0;
  Object.assign(engine, {
    disposed: false,
    contextLost: false,
    dirty: true,
    lastFrame: [],
    config: { ...base, motion: 'still' },
    orbit: defaultView,
    stage: {
      rotation: {
        y: 0,
        set(x, y, z) {
          Object.assign(this, { x, y, z });
        },
      },
      position: {},
      scale: { setScalar() {} },
    },
    scene: {},
    shadow: { material: {}, scale: { set() {} }, position: {} },
    screens: [],
    renderer: {
      render() {
        draws++;
      },
    },
    applyMedia() {},
    media: null,
    secondary: null,
  });
  return { engine, draws: () => draws };
}
const { engine, draws } = harness();
engine.render(0);
for (let i = 0; i < 120; i++) engine.render(i / 60);
assert.equal(draws(), 1, 'a static scene should not repeatedly redraw its identical GPU frame');
for (const elapsed of [0.1, 0.3, 0.6, 5])
  engine.render(2, { fromAngle: 0, toAngle: 145, duration: 1.4, elapsed });
assert.equal(draws(), 1, 'legacy manual clocks cannot redraw an identical held reference pose');
for (const foldAngle of [128, 90, 0]) {
  engine.update({ ...engine.config, foldAngle });
  engine.render(2);
}
assert.equal(
  draws(),
  4,
  'changes to the physical hinge invalidate the spatial reference appearance',
);
engine.setTransparent(true);
engine.render(2);
assert.equal(draws(), 5, 'alpha changes invalidate a still frame');
engine.config.motion = 'spin';
engine.render(2);
engine.render(2.1);
assert.equal(draws(), 7, 'playing motion continues to render');
engine.render(2.1);
assert.equal(draws(), 7, 'paused motion reuses its last frame');
engine.media = new HTMLVideoElement();
engine.render(2.1);
engine.media.currentTime = 0.1;
engine.render(2.1);
assert.equal(draws(), 9, 'live and uploaded video frames advance even with a paused device');
engine.media.currentTime = 0;
engine.render(2.1);
assert.equal(draws(), 10, 'backward video seeks redraw for export');
engine.contextLost = true;
engine.dirty = true;
engine.render(3);
assert.equal(draws(), 10, 'lost GPU context does not render');
engine.contextLost = false;
engine.render(3);
assert.equal(draws(), 11, 'restoration redraws the current pose');
console.log(
  'Scene state: 2,160 freeze poses, view persistence, legacy defaults, idle renders, angle-derived optics, video seeks and context recovery passed.',
);

// Screen-facing motion receives more reading time with no loop seam or reversal.
for (const offset of [-Math.PI, -0.4, 0, 1.8]) {
  assert.ok(Math.abs(spinAngle(0, offset)) < 1e-10);
  assert.ok(Math.abs(spinAngle(Math.PI * 2, offset) - Math.PI * 2) < 1e-10);
  let previous = spinAngle(0, offset);
  for (let i = 1; i <= 360; i++) {
    const current = spinAngle((i / 360) * Math.PI * 2, offset);
    assert.ok(current > previous);
    previous = current;
  }
  const h = 1e-5,
    start = (spinAngle(h, offset) - spinAngle(0, offset)) / h,
    end = (spinAngle(Math.PI * 2, offset) - spinAngle(Math.PI * 2 - h, offset)) / h;
  assert.ok(Math.abs(start - end) < 1e-4, 'spin loop angular velocity is continuous');
}
const step = 1e-4;
assert.ok(
  (spinAngle(step) - spinAngle(0)) / step <
    (spinAngle(Math.PI + step) - spinAngle(Math.PI - step)) / (2 * step),
  'front slows and rear passes faster',
);
console.log(
  'Spin: monotone full rotation, front-facing dwell, arbitrary view offsets and smooth loop velocity passed.',
);
