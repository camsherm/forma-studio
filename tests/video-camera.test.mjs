import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import * as THREE from 'three';
const temporary = await mkdtemp(join(tmpdir(), 'forma-directed-camera-'));
try {
  const files = ['video-camera', 'video-project', 'hardware-cinema', 'cinema-optics'];
  await Promise.all(
    files.map((name) =>
      build({
        entryPoints: [`src/${name}.ts`],
        outfile: join(temporary, `${name}.mjs`),
        bundle: true,
        platform: 'node',
        format: 'esm',
        logLevel: 'warning',
      }),
    ),
  );
  const { hardwareCameraAt, hardwareLightAt, hardwareExposureSamples, hardwareOpticsAt } =
    await import(pathToFileURL(join(temporary, 'video-camera.mjs')).href);
  const { defaultVideoProject, normalizeVideoProject } = await import(
    pathToFileURL(join(temporary, 'video-project.mjs')).href
  );
  const { hardwareCinemaRig } = await import(
    pathToFileURL(join(temporary, 'hardware-cinema.mjs')).href
  );
  const { cinemaCameraRig } = await import(
    pathToFileURL(join(temporary, 'cinema-optics.mjs')).href
  );
  // Inspect the frozen reviewed film camera/light data. The production fixture
  // contains no DOM, network, asset import or export harness.
  const qa = await readFile('tests/fixtures/directed-film-v4.ts', 'utf8'),
    source = ts.createSourceFile('run.ts', qa, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const declarations = new Map();
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
      declarations.set(node.name.text, node.initializer);
    ts.forEachChild(node, visit);
  }
  visit(source);
  assert.ok(
    declarations.has('beat') && declarations.has('patch'),
    'actual film camera plan is available',
  );
  const pure = ts.transpileModule(
    `const beat=${declarations.get('beat').getText(source)};globalThis.patch=${declarations.get('patch').getText(source)};`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
  ).outputText;
  const context = vm.createContext({});
  vm.runInContext(pure, context, { timeout: 1000 });
  const defaults = defaultVideoProject('hardware');
  const project = normalizeVideoProject({
    ...defaults,
    scenes: defaults.scenes.map((scene, index) => ({
      ...scene,
      ...context.patch[index],
      lightMode: 'directed',
      lighting: 'cinema',
    })),
  });
  assert.deepEqual(
    project.scenes.map((scene) => scene.duration),
    [3, 5, 8, 5, 5, 4],
  );
  const [rear, flip, reading] = project.scenes;
  const close = (a, b, label, tolerance = 1e-9) =>
    assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} versus ${b}`);
  const poseClose = (a, b, label, tolerance = 1e-9) => {
    for (const key of ['yaw', 'tilt', 'roll', 'zoom', 'elevation', 'offsetX', 'offsetY'])
      close(a[key], b[key], `${label} ${key}`, tolerance);
  };
  const facing = (pose) =>
    new THREE.Vector3(0, 0, 1).applyEuler(
      new THREE.Euler(
        (pose.tilt * Math.PI) / 180,
        (pose.yaw * Math.PI) / 180,
        (pose.roll * Math.PI) / 180,
      ),
    ).z;
  const rearView = hardwareCameraAt(flip, 0.2),
    edgeView = hardwareCameraAt(flip, 2.4),
    frontView = hardwareCameraAt(flip, 4.3);
  assert.ok(facing(rearView) < -0.8, 'flip begins with the real rear surface facing the camera');
  assert.ok(Math.abs(facing(edgeView)) < 0.25, 'flip passes an edge-on physical view');
  assert.ok(facing(frontView) > 0.97, 'flip ends on an almost straight readable front');
  close(
    hardwareCameraAt(flip, 0).yaw,
    hardwareCameraAt(flip, 0.8).yaw,
    'rear orientation holds during the initial dolly',
  );
  poseClose(hardwareCameraAt(flip, 4.1), hardwareCameraAt(flip, 4.9), 'front reading hold');
  let prior = hardwareCameraAt(flip, 0.9).yaw;
  for (let time = 0.9 + 1 / 60; time <= 3.9; time += 1 / 60) {
    const current = hardwareCameraAt(flip, time).yaw;
    assert.ok(current >= prior - 1e-9, 'full flip turns in one intentional direction');
    assert.ok(current - prior < 2, '60fps full flip has no angular jump');
    prior = current;
  }
  for (const time of [0.9, 3.9]) {
    const h = 0.0001,
      a = hardwareCameraAt(flip, time - h),
      b = hardwareCameraAt(flip, time + h);
    for (const key of ['yaw', 'tilt', 'roll', 'zoom', 'elevation', 'offsetX', 'offsetY'])
      assert.ok(
        Math.abs((b[key] - a[key]) / (2 * h)) < 0.001,
        `${key} rests at the motion/hold boundary`,
      );
  }
  for (const [left, right, globalTime] of [
    [rear, flip, 3],
    [flip, reading, 8],
  ]) {
    poseClose(
      hardwareCameraAt(left, left.duration),
      hardwareCameraAt(right, 0),
      `exact pose at ${globalTime}s cut`,
    );
    poseClose(
      hardwareCameraAt(left, left.duration - 0.0001),
      hardwareCameraAt(right, 0.0001),
      `neighboring frames at ${globalTime}s cut`,
      1e-7,
    );
    const endLight = hardwareLightAt(left, left.duration),
      startLight = hardwareLightAt(right, 0);
    const endRig = hardwareCinemaRig('dark', left.duration, left.duration, 0, endLight),
      startRig = hardwareCinemaRig('dark', 0, right.duration, 0, startLight);
    close(endLight.intensity, startLight.intensity, `${globalTime}s light intensity`);
    close(
      Math.cos(endRig.environmentRotation),
      Math.cos(startRig.environmentRotation),
      `${globalTime}s physical softbox cosine`,
    );
    close(
      Math.sin(endRig.environmentRotation),
      Math.sin(startRig.environmentRotation),
      `${globalTime}s physical softbox sine`,
    );
    for (const name of ['key', 'fill', 'rim']) {
      endRig[name].position.forEach((value, index) =>
        close(value, startRig[name].position[index], `${globalTime}s ${name} position`),
      );
      close(endRig[name].intensity, startRig[name].intensity, `${globalTime}s ${name} intensity`);
    }
  }
  const heldAt = reading.duration * 0.5;
  poseClose(
    hardwareCameraAt(reading, heldAt - 0.4),
    hardwareCameraAt(reading, heldAt + 0.4),
    'app-reading camera hold',
  );
  const order = [0, 0.8, 2.4, 4.3, 5],
    forward = order.map((time) => hardwareCameraAt(flip, time));
  for (const index of [4, 1, 3, 0, 2])
    poseClose(
      hardwareCameraAt(flip, order[index]),
      forward[index],
      'out-of-order seek is deterministic',
    );
  // Final physical direction must honor the whole UI range, including wrapped
  // compensation at ±180°, rather than being clipped by downstream controls.
  for (const angle of [-180, -90, 0, 90, 180])
    for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
      const scene = {
        ...flip,
        lightMode: 'directed',
        lightStart: 0.5,
        lightEnd: 0.5,
        lightAngleStart: angle,
        lightAngleEnd: angle,
      };
      const light = hardwareLightAt(scene, scene.duration * progress),
        rig = hardwareCinemaRig('dark', scene.duration * progress, scene.duration, 0, light);
      close(
        Math.cos(rig.environmentRotation),
        Math.cos((angle * Math.PI) / 180),
        'directed cosine honors selected angle',
      );
      close(
        Math.sin(rig.environmentRotation),
        Math.sin((angle * Math.PI) / 180),
        'directed sine honors selected angle',
      );
    }
  const legacy = {
    ...flip,
    lightMode: undefined,
    lightStart: undefined,
    lightEnd: undefined,
    lightAngleStart: undefined,
    lightAngleEnd: undefined,
  };
  for (const mode of ['dark', 'softbox'])
    for (const time of [0, 1.25, 2.5, 5])
      assert.deepEqual(
        hardwareCinemaRig(mode, time, legacy.duration, 0, hardwareLightAt(legacy, time)),
        hardwareCinemaRig(mode, time, legacy.duration),
        'old V3 automatic sweep remains byte-for-byte equivalent',
      );
  // Physical exposure samples may soften a moving chassis, while reading holds
  // and the default crisp mode keep one exact camera view and native UI frame.
  assert.deepEqual(
    hardwareExposureSamples(flip, 2.4),
    [{ time: 2.4, weight: 1 }],
    'existing films stay crisp unless natural exposure is requested',
  );
  const natural = { ...flip, motionBlur: true },
    exposure = hardwareExposureSamples(natural, 2.4);
  assert.equal(exposure.length, 3, 'fast physical flip receives short exposure samples');
  close(
    exposure.reduce((sum, sample) => sum + sample.weight, 0),
    1,
    'exposure conserves frame energy',
  );
  close(exposure[1].time, 2.4, 'exposure is centered on the exact output clock');
  assert.ok(exposure[0].time < 2.4 && exposure[2].time > 2.4);
  assert.ok(
    exposure[2].time - exposure[0].time < 1 / 100,
    'camera exposure stays short enough to preserve product detail',
  );
  for (const time of [0, 4.2, 4.9, 5])
    assert.deepEqual(
      hardwareExposureSamples(natural, time),
      [{ time, weight: 1 }],
      'rear/front hold boundaries remain one sharp view',
    );
  assert.deepEqual(
    hardwareExposureSamples({ ...reading, motionBlur: true }, heldAt),
    [{ time: heldAt, weight: 1 }],
    'app-reading hold never accumulates blurry views',
  );
  assert.deepEqual(
    hardwareExposureSamples({ ...natural, motion: 'still' }, 2.4),
    [{ time: 2.4, weight: 1 }],
    'Still explicitly disables camera exposure integration',
  );
  const gentle = {
    ...natural,
    cameraPath: undefined,
    cameraYaw: 0,
    yawEnd: 1,
    cameraTilt: 0,
    tiltEnd: 0,
    cameraRoll: 0,
    rollEnd: 0,
    zoomStart: 1,
    zoomEnd: 1.03,
    cameraOffsetXStart: 0,
    cameraOffsetXEnd: 0,
    cameraOffsetYStart: 0,
    cameraOffsetYEnd: 0,
  };
  assert.deepEqual(
    hardwareExposureSamples(gentle, 2.4),
    [{ time: 2.4, weight: 1 }],
    'slow intentional dolly remains sharp',
  );
  hardwareExposureSamples(natural, 4.5);
  hardwareExposureSamples(natural, 0.2);
  assert.deepEqual(
    hardwareExposureSamples(natural, 2.4),
    exposure,
    'natural exposure is deterministic when scrubbing backwards',
  );
  const zero = { x: 0, y: 0, z: 0 },
    fixedPath = [0, 1].map((progress) => ({
      progress,
      yaw: 0,
      tilt: 0,
      roll: 0,
      zoom: 1,
      elevation: 0,
      offsetX: 0,
      offsetY: 0,
    }));
  const tracking = {
    ...flip,
    cameraPath: fixedPath,
    motion: 'glide',
    motionBlur: true,
    cameraOptics: {
      focalLength: 100,
      target: { x: 0.1325, y: 1.9725, z: -0.358 },
      focus: { x: 0.2, y: 2, z: -0.35 },
      distanceStart: 4,
      distanceEnd: 6,
      truckStart: { x: -1, y: -0.2, z: 0.3 },
      truckEnd: { x: 1, y: 0.2, z: -0.3 },
      depthOfField: 0.35,
    },
  };
  assert.equal(
    hardwareOpticsAt(flip, 2),
    undefined,
    'legacy camera scenes do not acquire physical lens state',
  );
  const opening = hardwareOpticsAt(tracking, 0),
    middle = hardwareOpticsAt(tracking, 2.5),
    closing = hardwareOpticsAt(tracking, 5);
  assert.equal(opening.camera.distance, 4);
  assert.equal(closing.camera.distance, 6);
  close(middle.camera.distance, 5, 'physical dolly midpoint');
  assert.deepEqual(middle.camera.positionOffset, zero);
  assert.equal(middle.camera.focalLength, 100);
  assert.deepEqual(middle.camera.target, tracking.cameraOptics.target);
  assert.deepEqual(middle.camera.focus, tracking.cameraOptics.focus);
  assert.equal(middle.depthOfField, 0.35);
  assert.deepEqual(hardwareOpticsAt(tracking, -1), opening);
  assert.deepEqual(
    hardwareOpticsAt(tracking, 99),
    closing,
    'lens travel clamps at its final working distance',
  );
  assert.deepEqual(
    hardwareOpticsAt({ ...tracking, motion: 'still' }, 4.5),
    opening,
    'Still freezes dolly/truck without modifying the source clock',
  );
  const defaultFocus = hardwareOpticsAt(
    {
      ...tracking,
      cameraOptics: {
        ...tracking.cameraOptics,
        focus: undefined,
        distanceStart: undefined,
        distanceEnd: undefined,
      },
    },
    2.5,
  );
  assert.equal(
    defaultFocus.camera.distance,
    undefined,
    'automatic camera framing remains available',
  );
  assert.deepEqual(
    defaultFocus.camera.focus,
    tracking.cameraOptics.target,
    'macro focus defaults to the precise local look-at point',
  );
  middle.camera.target.x = 99;
  middle.camera.focus.y = 99;
  assert.deepEqual(
    hardwareOpticsAt(tracking, 2.5).camera.target,
    tracking.cameraOptics.target,
    'returned optics cannot mutate the saved storyboard',
  );
  const holdOptics = {
    ...tracking,
    cameraOptics: {
      ...tracking.cameraOptics,
      distanceStart: 5,
      distanceEnd: 5,
      truckStart: zero,
      truckEnd: zero,
      depthOfField: 0,
    },
  };
  assert.equal(
    hardwareExposureSamples(tracking, 2.5).length,
    3,
    'actual camera tracking is sampled even when the hardware pose stays fixed',
  );
  assert.deepEqual(
    hardwareExposureSamples(holdOptics, 2.5),
    [{ time: 2.5, weight: 1 }],
    'physical-lens reading hold remains crisp',
  );
  const dollyOnly = {
    ...tracking,
    cameraOptics: {
      ...tracking.cameraOptics,
      distanceStart: 8,
      distanceEnd: 4,
      truckStart: zero,
      truckEnd: zero,
    },
  };
  assert.equal(
    hardwareExposureSamples(dollyOnly, 2.5).length,
    3,
    'fast true dolly receives a short physical exposure',
  );
  const once = hardwareOpticsAt(tracking, 1.3);
  hardwareOpticsAt(tracking, 4.8);
  hardwareOpticsAt(tracking, 0.1);
  assert.deepEqual(
    hardwareOpticsAt(tracking, 1.3),
    once,
    'physical optics are deterministic under arbitrary scrubbing',
  );
  // A single macro-to-device move crosses nonuniform route knots with shared
  // velocity, rather than re-starting a separate ease at each composition.
  const knots = [0, 0.2, 0.42, 0.6, 0.86, 1],
    yaw = [170, 150, 110, 45, 0, 0],
    tilt = [-6, -4, -2, 0, 0, 0],
    roll = [-8, -5, -2, 0, 0, 0],
    distance = [4, 5, 12, 22, 35, 35],
    lens = [100, 100, 100, 90, 85, 85],
    aim = [
      { x: 0.1325, y: 1.9725, z: -0.358 },
      { x: 0.8, y: 1.5, z: -0.2 },
      { x: 1.36, y: 0.8, z: -0.05 },
      { x: 0.8, y: 0.3, z: 0 },
      zero,
      zero,
    ],
    trucks = [
      { x: -0.1, y: 0.02, z: 0 },
      { x: 0.05, y: 0.05, z: 0 },
      { x: 0.15, y: 0.04, z: 0 },
      { x: 0.08, y: 0.02, z: 0 },
      zero,
      zero,
    ];
  const flowScene = normalizeVideoProject({
    ...project,
    scenes: [
      {
        ...rear,
        id: 'continuous-macro',
        duration: 10,
        motion: 'glide',
        cameraInterpolation: 'flow',
        cameraOptics: tracking.cameraOptics,
        cameraPath: knots.map((progress, index) => ({
          progress,
          yaw: yaw[index],
          tilt: tilt[index],
          roll: roll[index],
          zoom: 1,
          elevation: 0,
          offsetX: 0,
          offsetY: 0,
        })),
        opticsPath: knots.map((progress, index) => ({
          progress,
          focalLength: lens[index],
          distance: distance[index],
          target: aim[index],
          focus: aim[index],
          truck: trucks[index],
          depthSoftness: [0.3, 0.25, 0.12, 0.03, 0, 0][index],
        })),
      },
    ],
  }).scenes[0];
  const values = (time) => {
    const pose = hardwareCameraAt(flowScene, time),
      optics = hardwareOpticsAt(flowScene, time);
    return [
      ...Object.values(pose),
      optics.camera.focalLength,
      Math.log(optics.camera.distance),
      ...Object.values(optics.camera.target),
      ...Object.values(optics.camera.focus),
      ...Object.values(optics.camera.positionOffset),
      optics.depthOfField,
    ];
  };
  for (let segment = 0; segment < knots.length - 1; segment++) {
    const start = knots[segment] * 10,
      end = knots[segment + 1] * 10,
      a = values(start),
      b = values(end);
    for (let sample = 0; sample <= 80; sample++) {
      const point = values(start + ((end - start) * sample) / 80);
      point.forEach((value, index) => {
        assert.ok(Number.isFinite(value));
        assert.ok(
          value >= Math.min(a[index], b[index]) - 1e-9 &&
            value <= Math.max(a[index], b[index]) + 1e-9,
          'flow stays within each authored scalar range without overshoot',
        );
      });
    }
  }
  const derivative = (sample, time, left) => {
    const h = 1e-5,
      a = sample(left ? time - h : time),
      b = sample(left ? time : time + h);
    return a.map((value, index) => (b[index] - value) / h);
  };
  for (const time of [2, 4.2, 6, 8.6]) {
    const left = derivative(values, time, true),
      right = derivative(values, time, false);
    left.forEach((value, index) =>
      close(value, right[index], `shared flow velocity at ${time}s component ${index}`, 0.002),
    );
  }
  for (const time of [2, 4.2, 6]) {
    const h = 1e-4,
      speed =
        (hardwareCameraAt(flowScene, time + h).yaw - hardwareCameraAt(flowScene, time - h).yaw) /
        (2 * h);
    assert.ok(
      Math.abs(speed) > 1,
      'intentional turn continues through interior route knots instead of stopping',
    );
  }
  const endpointSpeed = (time, end) => {
    const h = 1e-5,
      a = values(end ? time - h : time),
      b = values(end ? time : time + h);
    return a.map((value, index) => (b[index] - value) / h);
  };
  assert.ok(endpointSpeed(0, false).every((value) => Math.abs(value) < 0.002));
  assert.ok(
    endpointSpeed(10, true).every((value) => Math.abs(value) < 0.002),
    'flow endpoints come to rest',
  );
  assert.deepEqual(
    values(9),
    values(10),
    'matching route beats create an exact whole-camera reading hold',
  );
  assert.equal(
    hardwareOpticsAt(flowScene, 10).camera.distance,
    35,
    'optics path takes precedence over legacy cameraOptics',
  );
  assert.equal(
    hardwareOpticsAt(flowScene, 10).depthOfField,
    0,
    'macro focus softness ends cleanly before app reading',
  );
  assert.deepEqual(
    hardwareExposureSamples({ ...flowScene, motionBlur: true }, 9),
    [{ time: 9, weight: 1 }],
    'final reading hold remains one sharp native frame',
  );
  const sampleRig = (time) => {
    const pose = hardwareCameraAt(flowScene, time),
      optics = hardwareOpticsAt(flowScene, time),
      modelMatrix = new THREE.Matrix4().compose(
        new THREE.Vector3(0, 0.12 + pose.elevation, 0),
        new THREE.Quaternion().setFromEuler(
          new THREE.Euler(
            (pose.tilt * Math.PI) / 180,
            (pose.yaw * Math.PI) / 180,
            (pose.roll * Math.PI) / 180,
          ),
        ),
        new THREE.Vector3(1.16, 1.16, 1.16),
      ),
      rig = cinemaCameraRig(optics.camera, {
        aspect: 16 / 9,
        dimensions: { width: 3.5, height: 5.8 },
        scale: 1.16,
        zoom: pose.zoom,
        modelMatrix,
      });
    return [
      ...rig.position.toArray(),
      ...rig.target.toArray(),
      ...rig.focus.toArray(),
      rig.focalLength,
    ];
  };
  for (const time of [2, 4.2, 6, 8.6]) {
    const a = derivative(sampleRig, time, true),
      b = derivative(sampleRig, time, false);
    a.forEach((value, index) =>
      close(
        value,
        b[index],
        `real camera/focus velocity across ${time}s route knot ${index}`,
        0.002,
      ),
    );
  }
  // A camera can share velocity and still visibly kick at every keyframe.
  // Compare one-sided accelerations in both authored coordinates and the real
  // transformed camera rig: flow must be C2 through turns and into exact holds.
  const acceleration = (sample, time, left) => {
    const h = 2e-4,
      a = sample(left ? time - 2 * h : time),
      b = sample(left ? time - h : time + h),
      c = sample(left ? time : time + 2 * h);
    return a.map((value, index) => (c[index] - 2 * b[index] + value) / (h * h));
  };
  for (const time of [2, 4.2, 6, 8.6])
    for (const [sample, label] of [
      [values, 'route'],
      [sampleRig, 'physical camera'],
    ]) {
      const left = acceleration(sample, time, true),
        right = acceleration(sample, time, false);
      left.forEach((value, index) =>
        close(
          value,
          right[index],
          `continuous ${label} acceleration at ${time}s component ${index}`,
          0.08,
        ),
      );
    }
  // Unequal neighboring speeds must not create a tiny reverse move between
  // frames, including a negative travel direction and a transition to a hold.
  const unequal = {
    ...flowScene,
    duration: 10,
    cameraPath: [0, 0.07, 0.63, 0.81, 1].map((progress, index) => ({
      ...flowScene.cameraPath[0],
      progress,
      yaw: [170, 169, 70, -7, -7][index],
    })),
  };
  let unequalPrevious = hardwareCameraAt(unequal, 0).yaw;
  for (let tick = 1; tick <= 2400; tick++) {
    const value = hardwareCameraAt(unequal, (10 * tick) / 2400).yaw;
    assert.ok(
      value <= unequalPrevious + 1e-10 && value >= -7 - 1e-10,
      'quintic flow stays monotone under uneven timing',
    );
    unequalPrevious = value;
  }
  const ordered = [0, 0.8, 2, 3.7, 4.2, 6, 8.6, 9.6, 10],
    resolved = ordered.map((time) => ({
      camera: hardwareCameraAt(flowScene, time),
      optics: hardwareOpticsAt(flowScene, time),
      rig: sampleRig(time),
    }));
  for (const index of [8, 2, 6, 0, 5, 3, 7, 1, 4])
    assert.deepEqual(
      {
        camera: hardwareCameraAt(flowScene, ordered[index]),
        optics: hardwareOpticsAt(flowScene, ordered[index]),
        rig: sampleRig(ordered[index]),
      },
      resolved[index],
      'arbitrary forward/backward scrubbing resolves the identical physical camera route',
    );
  assert.deepEqual(
    hardwareOpticsAt({ ...flowScene, motion: 'still' }, 7),
    hardwareOpticsAt(flowScene, 0),
    'Still freezes the entire continuous physical route',
  );
  assert.deepEqual(
    hardwareCameraAt({ ...flowScene, motion: 'still' }, 7),
    hardwareCameraAt(flowScene, 0),
  );
  const twoPoint = {
    ...flowScene,
    cameraInterpolation: 'rest',
    opticsPath: [
      { ...flowScene.opticsPath[0], progress: 0, distance: 4 },
      { ...flowScene.opticsPath.at(-1), progress: 1, distance: 36 },
    ],
  };
  close(
    hardwareOpticsAt(twoPoint, 5).camera.distance,
    12,
    'log-distance pullback reaches the geometric midpoint instead of an abrupt perceived-scale change',
  );
  for (let time = 0; time <= 5; time += 0.125) {
    assert.deepEqual(
      hardwareCameraAt({ ...flip, cameraInterpolation: 'rest' }, time),
      hardwareCameraAt(flip, time),
      'explicit rest mode preserves legacy pose interpolation exactly',
    );
    assert.deepEqual(
      hardwareOpticsAt({ ...tracking, cameraInterpolation: 'rest' }, time),
      hardwareOpticsAt(tracking, time),
      'legacy optics keep the exact original distance/easing math',
    );
  }
  const targetOnly = {
    ...flowScene,
    cameraPath: fixedPath,
    opticsPath: [
      {
        ...flowScene.opticsPath[0],
        progress: 0,
        distance: 4,
        focalLength: 100,
        target: { x: -1, y: 0, z: 0 },
        truck: zero,
      },
      {
        ...flowScene.opticsPath[0],
        progress: 1,
        distance: 4,
        focalLength: 100,
        target: { x: 1, y: 0, z: 0 },
        truck: zero,
      },
    ],
    motionBlur: true,
  };
  assert.equal(
    hardwareExposureSamples(targetOnly, 5).length,
    3,
    'physical exposure notices a moving look-at target even without dolly/truck changes',
  );
  console.log(
    'Directed camera: actual-film rear/edge/front and reading holds, zero-speed joins, 3s/8s camera/light continuity, deterministic scrubbing, bounded physical exposure samples with sharp holds, ±180° physical light directions and legacy sweep passed.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
