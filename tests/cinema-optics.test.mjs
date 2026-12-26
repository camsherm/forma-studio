import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';

const temporary = await mkdtemp(join(tmpdir(), 'forma-cinema-optics-'));
try {
  await Promise.all(
    ['cinema-optics', 'engine', 'types'].map((name) =>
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
  const { cinemaCameraRig, normalizeCinemaCamera, cinemaFocusDepth } = await import(
    pathToFileURL(join(temporary, 'cinema-optics.mjs')).href
  );
  const { StudioEngine } = await import(pathToFileURL(join(temporary, 'engine.mjs')).href);
  const { DEFAULT_CONFIG } = await import(pathToFileURL(join(temporary, 'types.mjs')).href);
  const close = (a, b, label, tolerance = 1e-9) =>
    assert.ok(Math.abs(a - b) < tolerance, `${label}: ${a} vs ${b}`);
  const vectorClose = (a, b, label) =>
    a.toArray().forEach((value, index) => close(value, b.toArray()[index], `${label} ${index}`));
  const identity = new THREE.Matrix4(),
    frame = {
      aspect: 16 / 9,
      dimensions: { width: 3.5, height: 5.8 },
      scale: 1.16,
      zoom: 1,
      modelMatrix: identity,
    };
  const cameraFor = (rig) => {
    const camera = new THREE.PerspectiveCamera();
    camera.aspect = frame.aspect;
    camera.filmGauge = rig.filmGauge;
    camera.near = rig.near;
    camera.far = rig.far;
    camera.setFocalLength(rig.focalLength);
    camera.position.copy(rig.position);
    camera.lookAt(rig.target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
    return camera;
  };
  assert.deepEqual(normalizeCinemaCamera(), {
    focalLength: 85,
    target: { x: 0, y: 0, z: 0 },
    positionOffset: { x: 0, y: 0, z: 0 },
  });
  const invalid = normalizeCinemaCamera({
    focalLength: Infinity,
    distance: NaN,
    target: { x: NaN, y: Infinity, z: -Infinity },
    positionOffset: { x: 999, y: -999, z: NaN },
    focus: { x: 99, y: -99, z: NaN },
  });
  assert.equal(invalid.focalLength, 85);
  assert.equal(invalid.distance, undefined);
  assert.deepEqual(invalid.target, { x: 0, y: 0, z: 0 });
  assert.deepEqual(invalid.positionOffset, { x: 100, y: -100, z: 0 });
  assert.deepEqual(invalid.focus, { x: 20, y: -20, z: 0 });
  assert.equal(normalizeCinemaCamera({ focalLength: 1, distance: -1 }).focalLength, 35);
  assert.equal(normalizeCinemaCamera({ focalLength: 999, distance: 999 }).distance, 250);

  // Use actual lens-window coordinates in the retained hardware. Its pivot,
  // rotation and enclosure scale must all affect look-at/focus coordinates.
  const modelMatrix = new THREE.Matrix4().compose(
    new THREE.Vector3(0.3, 0.12, -0.1),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.1, Math.PI * 0.9, -0.08)),
    new THREE.Vector3(1.16, 1.16, 1.16),
  );
  const localTarget = { x: 0.1325, y: 1.9725, z: -0.358 },
    localFocus = { x: 0.21, y: 2.02, z: -0.35 },
    controls = {
      focalLength: 100,
      distance: 4,
      target: localTarget,
      focus: localFocus,
      positionOffset: { x: -0.35, y: 0.15, z: 0 },
    };
  const macro = cinemaCameraRig(controls, { ...frame, modelMatrix }),
    expectedTarget = new THREE.Vector3(...Object.values(localTarget)).applyMatrix4(modelMatrix),
    expectedFocus = new THREE.Vector3(...Object.values(localFocus)).applyMatrix4(modelMatrix);
  vectorClose(macro.target, expectedTarget, 'retained lens look-at follows the physical transform');
  vectorClose(macro.focus, expectedFocus, 'focus follows the same physical transform');
  vectorClose(
    macro.position,
    expectedTarget.clone().add(new THREE.Vector3(-0.35, 0.15, 4)),
    'distance and truck are target-relative with no hidden camera height',
  );
  vectorClose(
    cinemaCameraRig(controls, { ...frame, modelMatrix, zoom: 2 }).position,
    macro.position,
    'explicit working distance overrides old scale zoom',
  );
  const macroCamera = cameraFor(macro);
  close(macroCamera.getFocalLength(), 100, 'real photographic focal length');
  close(
    macroCamera.fov,
    (2 * Math.atan(20.25 / 200) * 180) / Math.PI,
    'full-frame gate drives vertical angle of view',
  );
  close(
    new THREE.Vector3().copy(macro.target).project(macroCamera).x,
    0,
    'target stays on the optical axis',
  );
  close(
    new THREE.Vector3().copy(macro.target).project(macroCamera).y,
    0,
    'no implicit camera height offsets macro framing',
  );
  close(
    cinemaFocusDepth(macro.focus, macroCamera),
    -expectedFocus.clone().applyMatrix4(macroCamera.matrixWorldInverse).z,
    'macro depth uses exact 3D focus position',
  );

  // Auto framing matches across aspect ratios and focal lengths; a longer lens
  // reaches the same field size from farther away, with less near/far distortion.
  for (const aspect of [9 / 16, 1, 16 / 9])
    for (const focalLength of [35, 85, 135]) {
      const rig = cinemaCameraRig({ focalLength }, { ...frame, aspect }),
        camera = cameraFor(rig);
      camera.aspect = aspect;
      camera.setFocalLength(focalLength);
      camera.updateProjectionMatrix();
      for (const point of [
        new THREE.Vector3(1.75 * frame.scale, 0, 0),
        new THREE.Vector3(0, 2.9 * frame.scale, 0),
      ]) {
        const projected = point.project(camera);
        assert.ok(
          Math.max(Math.abs(projected.x), Math.abs(projected.y)) <= 1 / 1.28 + 1e-10,
          'auto fit preserves full-device headroom with a real lens',
        );
      }
    }
  const standard = cinemaCameraRig({ focalLength: 35 }, frame),
    telephoto = cinemaCameraRig({ focalLength: 100 }, frame);
  assert.ok(
    telephoto.distance > standard.distance * 2.8,
    'telephoto working distance increases for matching field size',
  );
  const perspective = (rig) => {
    const camera = cameraFor(rig);
    return (
      new THREE.Vector3(1, 0, 0.35).project(camera).x /
      new THREE.Vector3(1, 0, -0.35).project(camera).x
    );
  };
  assert.ok(
    perspective(telephoto) < perspective(standard),
    'longer working distance reduces relative near/far magnification',
  );
  const centered = cinemaCameraRig({ focalLength: 100, distance: 5 }, frame),
    trucked = cinemaCameraRig(
      { focalLength: 100, distance: 5, positionOffset: { x: 0.8, y: 0, z: 0 } },
      frame,
    );
  const centeredCamera = cameraFor(centered),
    truckedCamera = cameraFor(trucked);
  close(
    new THREE.Vector3(0, 0, 0.3).project(centeredCamera).x,
    0,
    'centered view has no sideways perspective displacement',
  );
  const near = new THREE.Vector3(0, 0, 0.3).project(truckedCamera).x,
    far = new THREE.Vector3(0, 0, -0.3).project(truckedCamera).x;
  assert.ok(
    near * far < 0 && Math.abs(near - far) > 0.02,
    'real camera truck separates near and far details through parallax',
  );
  const dolly = cinemaCameraRig({ focalLength: 85 }, { ...frame, zoom: 2 });
  close(
    dolly.distance,
    cinemaCameraRig({ focalLength: 85 }, frame).distance / 2,
    'auto zoom moves the camera to half its distance',
  );

  // Exercise real engine transforms with a counting renderer. Product size and
  // source screen sampling cannot change when the virtual camera dollies.
  globalThis.HTMLVideoElement = class {};
  const engine = Object.create(StudioEngine.prototype),
    stage = new THREE.Group(),
    model = new THREE.Group(),
    scene = new THREE.Scene(),
    camera = new THREE.PerspectiveCamera(33, 16 / 9, 0.1, 100),
    shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
  stage.add(model);
  scene.add(stage);
  let focusArgument,
    draws = 0;
  const config = {
    ...structuredClone(DEFAULT_CONFIG),
    device: 'iphone',
    motion: 'still',
    scale: 1.16,
    cinemaLighting: 'dark',
    cinemaCamera: { focalLength: 100, target: localTarget, focus: localFocus },
    depthOfField: true,
    blurStrength: 0.1,
  };
  Object.assign(engine, {
    config,
    orbit: { ...config.view },
    dimensions: frame.dimensions,
    width: 1920,
    height: 1080,
    stage,
    model,
    scene,
    camera,
    shadow,
    screens: [],
    media: null,
    secondary: null,
    cover: null,
    disposed: false,
    contextLost: false,
    dirty: true,
    lastFrame: [],
    applyCinemaLighting() {},
    applyMedia() {},
    renderer: {
      render() {
        draws++;
      },
    },
    cinematic: {
      render(...args) {
        focusArgument = args[7].clone();
      },
    },
  });
  engine.render(0);
  const distanceOne = camera.position.distanceTo(
      new THREE.Vector3().copy(localTarget).applyMatrix4(model.matrixWorld),
    ),
    physicalScale = stage.scale.x;
  close(physicalScale, 1.16, 'physical camera leaves model dimensions fixed');
  vectorClose(
    focusArgument,
    new THREE.Vector3().copy(localFocus).applyMatrix4(model.matrixWorld),
    'engine sends exact transformed focus into DOF',
  );
  engine.update({ ...config, view: { ...config.view, zoom: 2 } });
  engine.render(0);
  close(stage.scale.x, physicalScale, 'dolly does not enlarge hardware or its optical coating');
  close(
    camera.position.distanceTo(
      new THREE.Vector3().copy(localTarget).applyMatrix4(model.matrixWorld),
    ),
    distanceOne / 2,
    'engine view.zoom changes actual working distance',
  );
  assert.equal(draws, 2);
  const legacyConfig = {
    ...config,
    cinemaLighting: undefined,
    cinemaCamera: undefined,
    depthOfField: false,
    blurStrength: 0,
    view: { ...config.view, zoom: 1 },
  };
  engine.update(legacyConfig);
  engine.render(0);
  close(camera.fov, 33, 'clearing optics restores legacy lens');
  close(camera.near, 0.1, 'clearing optics restores old near clip');
  close(camera.far, 100, 'clearing optics restores old far clip');
  close(camera.filmGauge, 35, 'clearing optics restores original film gate');
  close(stage.scale.x, 1.16, 'legacy neutral view retains its original scale');
  const legacyProjection = camera.projectionMatrix.elements.slice(),
    legacyPosition = camera.position.clone();
  engine.update({ ...legacyConfig, cinemaCamera: { focalLength: 135, distance: 2 } });
  engine.render(0);
  assert.deepEqual(
    camera.projectionMatrix.elements,
    legacyProjection,
    'ordinary studio ignores inactive optional product optics',
  );
  vectorClose(
    camera.position,
    legacyPosition,
    'cinema optics are confined to hardware-film lighting mode',
  );
  console.log(
    'Cinema optics: real full-frame focal lengths, target-relative macro/truck, exact retained focus, telephoto perspective, near/far parallax, constant-size dolly, aspect fitting, source-independent DOF and exact legacy camera restoration passed.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
