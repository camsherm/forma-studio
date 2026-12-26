import assert from 'node:assert/strict';
const {
  currentDuoFoldAngle,
  currentDuoBlur,
  foldBlurEnvelope,
  duoPose,
  duoDisplayTransition,
  foldRevealProgress,
  computeDuoDisplayState,
  normalizeDuoDisplayState,
  screenRotation,
  screenMediaRegion,
  DUO_REFERENCE_DURATION,
  DUO_PRESET_DURATION,
  duoLoopTimeForAngle,
} = await import(process.env.FORMA_MOTION_MODULE);
const near = (a, b, message, tolerance = 1e-9) =>
  assert.ok(Math.abs(a - b) <= tolerance, `${message}: ${a} vs ${b}`);
const c = { device: 'duo', foldBlur: true, motion: 'unfold', duration: 8.6, foldAngle: 90 };
const still = { ...c, motion: 'still', foldAngle: 128 };
const manual = (fromAngle, toAngle, elapsed, duration = 0) => ({
  fromAngle,
  toAngle,
  elapsed,
  duration,
});
const units = (state) => {
  assert.deepEqual(Object.keys(state).sort(), [
    'coverBlur',
    'coverOpacity',
    'innerBlur',
    'innerOpacity',
    'innerReveal',
  ]);
  for (const value of Object.values(state))
    assert.ok(
      Number.isFinite(value) && value >= 0 && value <= 1,
      'optical state remains finite and normalized',
    );
};
assert.equal(DUO_REFERENCE_DURATION, 8.6);
assert.equal(DUO_PRESET_DURATION, 1.4);

// The new user-supplied reference begins open, holds each endpoint for1.2s,
// and moves each leg for3.1s on a cosine. Duration scales that complete shot.
for (const duration of [1, 3, 6, 8.6, 10]) {
  const config = { ...c, duration },
    at = (phase) => currentDuoFoldAngle(config, (phase / 8.6) * duration);
  for (const phase of [0, 0.2, 0.8, 1.2, 8.6]) near(at(phase), 180, 'open hold');
  for (const phase of [4.3, 4.8, 5.2, 5.5]) near(at(phase), 0, 'closed hold');
  near(at(2.75), 90, 'closing midpoint');
  near(at(7.05), 90, 'opening midpoint');
  let previous = 180;
  for (let i = 0; i <= 500; i++) {
    const phase = 1.2 + (3.1 * i) / 500,
      value = at(phase);
    assert.ok(value <= previous + 1e-9, 'closing is monotone with no overshoot');
    previous = value;
    near(value, 90 * (1 + Math.cos((i / 500) * Math.PI)), 'closing reference samples');
    near(at(5.5 + (3.1 * i) / 500), 180 - value, 'opening mirrors the closing travel');
  }
  for (let i = 0; i <= 600; i++) {
    const time = (i / 600) * duration,
      angle = currentDuoFoldAngle(config, time);
    near(currentDuoFoldAngle(config, time + duration), angle, 'periodic offline seek');
    const state = computeDuoDisplayState(config, time);
    units(state);
    const again = computeDuoDisplayState(config, time);
    assert.deepEqual(again, state, 'no hidden clock history');
    for (const key of Object.keys(state))
      near(
        computeDuoDisplayState(config, time + duration)[key],
        state[key],
        'periodic optical state',
      );
  }
  const h = 1e-5;
  for (const phase of [1.2, 4.3, 5.5, 8.6])
    assert.ok(
      Math.abs(at(phase + h) - at(phase - h)) < 1e-5,
      'endpoint holds join the travel without a velocity step',
    );
}

// Reference presets are symmetric smoothstep rather than the earlier weighted
// opening. Both directions have exactly zero endpoint velocity.
for (let i = 0; i <= 1000; i++) {
  const p = i / 1000,
    value = foldRevealProgress(p);
  near(value, p * p * (3 - 2 * p), 'preset easing');
  near(value, 1 - foldRevealProgress(1 - p), 'preset reverse symmetry');
  if (i) assert.ok(value >= foldRevealProgress((i - 1) / 1000));
}
assert.equal(foldRevealProgress(0), 0);
assert.equal(foldRevealProgress(1), 1);
assert.ok(foldRevealProgress(1e-5) / 1e-5 < 0.001, 'preset starts at rest');
assert.ok((1 - foldRevealProgress(1 - 1e-5)) / 1e-5 < 0.001, 'preset ends at rest');
for (const angle of [0, 10, 35, 40, 55, 90, 128, 165, 180])
  for (const duration of [3, 6, 8.6, 10]) {
    const time = duoLoopTimeForAngle(angle, duration);
    near(
      currentDuoFoldAngle({ ...c, duration }, time),
      angle,
      'playing from a held angle does not snap',
    );
    assert.ok(
      time >= (duration * 1.2) / 8.6 && time <= duration * 0.5,
      'resuming follows the closing leg',
    );
  }

// Optics are determined by physical angle. Manual timer, legacy display-owner
// history and saved native-study snapshots must not override the new reference.
for (const angle of [0, 20, 40, 55, 90, 128, 165, 172, 180]) {
  const config = { ...still, foldAngle: angle },
    state = computeDuoDisplayState(config, 0);
  units(state);
  const expectedInner = foldRevealProgress((180 - angle) / 90),
    expectedCover = foldRevealProgress(angle / 90);
  near(state.innerBlur, expectedInner, 'inner spatial-blur scalar');
  near(state.coverBlur, expectedCover, 'cover spatial-blur scalar');
  assert.equal(state.innerOpacity, 1);
  assert.equal(state.innerReveal, 1);
  assert.equal(state.coverOpacity, angle === 180 ? 0 : 1);
  assert.equal(currentDuoBlur(config, 0), state.innerBlur);
  assert.equal(duoDisplayTransition(angle).blur, state.innerBlur);
  for (const elapsed of [0, 0.1, 0.5, 2, 20]) {
    assert.deepEqual(
      computeDuoDisplayState(config, elapsed, manual(0, 180, elapsed, 1.4)),
      state,
      'a held fold keeps its spatial optical appearance',
    );
    assert.deepEqual(
      computeDuoDisplayState(config, elapsed, {
        ...manual(180, 0, elapsed, 1.4),
        fromInside: false,
      }),
      state,
      'old hysteresis state cannot switch either physical display',
    );
  }
  const stale = {
    ...config,
    duoDisplaySnapshot: {
      innerBlur: 0.91,
      innerOpacity: 0.2,
      coverBlur: 0.44,
      coverOpacity: 0.7,
      innerReveal: 0.3,
    },
  };
  assert.deepEqual(
    computeDuoDisplayState(stale, 30),
    state,
    'old native snapshots migrate to physical-angle optics',
  );
  const disabled = computeDuoDisplayState({ ...config, foldBlur: false }, 0);
  assert.equal(disabled.innerBlur, 0);
  assert.equal(disabled.coverBlur, 0);
  assert.equal(disabled.innerOpacity, 1);
  assert.equal(disabled.coverOpacity, state.coverOpacity);
}
assert.ok(
  computeDuoDisplayState(still, 0).innerBlur > 0.5,
  '128-degree reference pose stays spatially blurred',
);
assert.equal(
  computeDuoDisplayState({ ...still, foldAngle: 180 }, 0).innerBlur,
  0,
  'fully open inner screen is sharp',
);
assert.equal(
  computeDuoDisplayState({ ...still, foldAngle: 0 }, 0).coverBlur,
  0,
  'fully closed cover screen is sharp',
);
for (const device of ['iphone', 'ipad', 'mac', 'watch'])
  assert.deepEqual(computeDuoDisplayState({ ...c, device }, 0.6), {
    innerBlur: 0,
    innerOpacity: 1,
    coverBlur: 0,
    coverOpacity: 0,
    innerReveal: 1,
  });
for (const time of [-20, -3, NaN, Infinity]) {
  assert.ok(Number.isFinite(currentDuoFoldAngle(c, time)));
  units(computeDuoDisplayState(c, time));
}
for (const duration of [NaN, Infinity, -1]) {
  units(computeDuoDisplayState({ ...c, duration }, 0.3));
  assert.ok(Number.isFinite(duoLoopTimeForAngle(90, duration)));
}
for (const angle of [NaN, Infinity, -Infinity]) {
  units(computeDuoDisplayState({ ...still, foldAngle: angle }, 0));
  assert.ok(Number.isFinite(duoLoopTimeForAngle(angle)));
}
assert.deepEqual(
  normalizeDuoDisplayState({
    innerBlur: NaN,
    innerOpacity: -4,
    coverBlur: 2,
    coverOpacity: Infinity,
    innerReveal: 0.2,
  }),
  { innerBlur: 0, innerOpacity: 0, coverBlur: 1, coverOpacity: 0, innerReveal: 0.2 },
);
for (const progress of [-1, 0, 1, 2, NaN, Infinity]) assert.equal(foldBlurEnvelope(progress), 0);

// The same cover leaf and camera leaf survive every direction. The whole phone
// rotates; it never rebuilds mirrored hardware or moves its stationary panel.
const width = 2.76,
  thickness = (width * 5.2) / 82.3;
const rectangle = (x0, x1, z0, z1) => [
  [x0, z0],
  [x1, z0],
  [x1, z1],
  [x0, z1],
];
function separated(a, b) {
  for (const poly of [a, b])
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i],
        q = poly[(i + 1) % poly.length],
        axis = [q[1] - p[1], p[0] - q[0]];
      const project = (points) => points.map((v) => v[0] * axis[0] + v[1] * axis[1]);
      const pa = project(a),
        pb = project(b);
      if (Math.max(...pa) <= Math.min(...pb) + 1e-9 || Math.max(...pb) <= Math.min(...pa) + 1e-9)
        return true;
    }
  return false;
}
const rotations = { left: 0, right: Math.PI, up: -Math.PI / 2, down: Math.PI / 2 };
const turns = { left: 0, right: 2, up: 3, down: 1 };
for (const direction of Object.keys(rotations)) {
  assert.equal(screenRotation(direction), turns[direction]);
  for (let angle = 0; angle <= 180; angle++) {
    const pose = duoPose(direction, angle),
      sign = pose.movingSide,
      pivot = pose.hingeSurfaceZ;
    assert.equal(sign, -1, 'the physical left cover leaf always owns the moving hinge');
    assert.equal(pose.coverSign, -1, 'the cover never swaps to the camera leaf');
    assert.equal(pose.orientationZ, rotations[direction]);
    for (const key of ['movingRotationY', 'centerX', 'centerZ', 'hingeSurfaceZ'])
      assert.ok(Number.isFinite(pose[key]));
    assert.equal(pose.centerX, 0);
    assert.equal(pose.centerZ, 0);
    const stationaryWorld = [
      (Math.cos(pose.orientationZ) * width) / 2,
      (Math.sin(pose.orientationZ) * width) / 2,
      0,
    ];
    const anchor = duoPose(direction, 180);
    assert.deepEqual(
      stationaryWorld,
      [(Math.cos(anchor.orientationZ) * width) / 2, (Math.sin(anchor.orientationZ) * width) / 2, 0],
      'stationary panel world transform remains fixed throughout folding',
    );
    const stationary = rectangle(0, width, -thickness / 2, thickness / 2);
    const moving = rectangle(-width, 0, -thickness / 2, thickness / 2).map(([x, z]) => [
      Math.cos(pose.movingRotationY) * x + Math.sin(pose.movingRotationY) * (z - pivot),
      -Math.sin(pose.movingRotationY) * x + Math.cos(pose.movingRotationY) * (z - pivot) + pivot,
    ]);
    assert.ok(
      separated(stationary, moving),
      `${direction} ${angle}: folded bodies must not intersect`,
    );
  }
  const closed = duoPose(direction, 0),
    gap = 2 * closed.hingeSurfaceZ - thickness;
  assert.ok(gap > 0 && gap < thickness * 0.25, 'closed panels retain a small physical clearance');
  const closedDepth = thickness + 2 * closed.hingeSurfaceZ,
    referenceDepth = (width * 11.3) / 82.3;
  assert.ok(
    Math.abs(closedDepth / referenceDepth - 1) < 0.03,
    'closed stack retains measured physical thickness',
  );
}
const expectedLeft = [
  [0, 0, 0.5, 1],
  [0, 0, 1, 0.5],
  [0.5, 0, 0.5, 1],
  [0, 0.5, 1, 0.5],
];
for (let turn = 0; turn < 4; turn++) {
  const left = screenMediaRegion(turn, 2670 / 1878, 0, 0.5, false),
    right = screenMediaRegion(turn, 2670 / 1878, 0.5, 0.5, false);
  assert.deepEqual(
    left.region,
    expectedLeft[turn],
    'rotated left panel takes the correct logical half',
  );
  assert.notDeepEqual(
    left.region,
    right.region,
    'continuous halves never show the same source interval',
  );
  near(left.aspect, turn % 2 ? 1878 / 2670 : 2670 / 1878, 'odd turns invert logical aspect');
  assert.deepEqual(
    screenMediaRegion(turn, 2670 / 1878, 0, 0.5, true).region,
    [0, 0, 1, 1],
    'separate screenshots retain their full source extent',
  );
  assert.deepEqual(
    screenMediaRegion(turn, 1398 / 2034, 0, 1, false).region,
    [0, 0, 1, 1],
    'cover remains one complete logical screen',
  );
}
assert.deepEqual(
  screenMediaRegion(true, 2, 0, 0.5, false),
  screenMediaRegion(1, 2, 0, 0.5, false),
  'legacy boolean quarter turn remains compatible',
);
assert.deepEqual(
  screenMediaRegion(false, 2, 0, 0.5, false),
  screenMediaRegion(0, 2, 0, 0.5, false),
);
assert.deepEqual(screenMediaRegion(-1, 2, 0, 0.5, false), screenMediaRegion(3, 2, 0, 0.5, false));
console.log(
  'Duo: reference cosine loop and symmetric presets, angle-derived spatial optics, deterministic seeks and resume, canonical hardware, upright UV regions and nonintersecting anchored hinge passed.',
);
