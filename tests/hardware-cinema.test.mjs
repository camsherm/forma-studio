import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';

const temporary = await mkdtemp(join(tmpdir(), 'forma-hardware-cinema-'));
try {
  const helper = join(temporary, 'cinema.mjs'),
    engineModule = join(temporary, 'engine.mjs');
  await Promise.all([
    build({
      entryPoints: ['src/hardware-cinema.ts'],
      outfile: helper,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'warning',
    }),
    build({
      entryPoints: ['src/engine.ts'],
      outfile: engineModule,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'warning',
    }),
  ]);
  const {
    hardwareCinemaRig,
    createHardwareCinemaRoom,
    normalizeCameraOffset,
    normalizeCinemaIntensity,
    normalizeCinemaLightAngle,
  } = await import(pathToFileURL(helper).href);
  const { StudioEngine } = await import(pathToFileURL(engineModule).href);
  for (const mode of ['dark', 'softbox'])
    for (const time of [0, 0.5, 2, 4, 8, NaN, Infinity]) {
      const first = hardwareCinemaRig(mode, time, 8),
        second = hardwareCinemaRig(mode, time, 8);
      assert.deepEqual(first, second, 'cinematic lighting has no wall-clock/random dependency');
      assert.equal(first.exposure, 1.04, 'native-screen exposure remains accepted neutral value');
      assert.ok(Number.isFinite(first.environmentRotation));
      for (const name of ['key', 'fill', 'rim']) {
        assert.ok(first[name].position.every(Number.isFinite));
        assert.ok(first[name].intensity >= 0 && first[name].intensity < 5);
        const neutral = hardwareCinemaRig(mode, 0, 8);
        assert.ok(
          Math.abs(Math.hypot(...first[name].position) - Math.hypot(...neutral[name].position)) <
            1e-10,
          'light travel rotates the rig rather than crossing through the device',
        );
      }
    }
  assert.notEqual(
    hardwareCinemaRig('dark', 0, 8).environmentRotation,
    hardwareCinemaRig('dark', 8, 8).environmentRotation,
    'still hardware can receive a deterministic highlight sweep',
  );
  assert.deepEqual(normalizeCameraOffset({ x: Infinity, y: NaN }), { x: 0, y: 0 });
  assert.deepEqual(normalizeCameraOffset({ x: 99, y: -99 }), { x: 0.75, y: -0.75 });
  assert.deepEqual(normalizeCameraOffset(), { x: 0, y: 0 });
  for (const mode of ['dark', 'softbox'])
    for (const time of [0, 1.5, 5, 8]) {
      const original = hardwareCinemaRig(mode, time, 8, 30);
      assert.deepEqual(
        hardwareCinemaRig(mode, time, 8, 30, { intensity: 1, angle: 0 }),
        original,
        'unset controls retain the calibrated cinema rig',
      );
      assert.deepEqual(
        hardwareCinemaRig(mode, time, 8, 30, { intensity: NaN, angle: Infinity }),
        original,
        'nonfinite controls safely retain default lighting',
      );
      const dark = hardwareCinemaRig(mode, time, 8, 30, { intensity: 0 });
      assert.equal(dark.exposure, original.exposure);
      assert.equal(dark.environmentIntensity, 0);
      assert.equal(dark.key.intensity, 0);
      assert.equal(dark.fill.intensity, 0);
      assert.equal(dark.hemi.intensity, 0);
      assert.equal(dark.rim.intensity, original.rim.intensity * 0.1);
      for (const intensity of [0, 0.02, 0.12, 0.5, 1, 1.5]) {
        const rig = hardwareCinemaRig(mode, time, 8, 30, { intensity, angle: 45 });
        assert.equal(
          rig.exposure,
          original.exposure,
          'a physical light reveal does not drive screen exposure',
        );
        assert.ok(
          [
            rig.environmentIntensity,
            rig.hemi.intensity,
            rig.key.intensity,
            rig.fill.intensity,
            rig.rim.intensity,
          ].every(Number.isFinite),
        );
        for (const name of ['key', 'fill', 'rim'])
          assert.ok(
            Math.abs(Math.hypot(...rig[name].position) - Math.hypot(...original[name].position)) <
              1e-10,
            'angle changes light direction, never its distance',
          );
      }
    }
  assert.equal(normalizeCinemaIntensity(-1), 0);
  assert.equal(normalizeCinemaIntensity(99), 1.5);
  for (const value of [undefined, NaN, Infinity, -Infinity])
    assert.equal(normalizeCinemaIntensity(value), 1);
  assert.equal(normalizeCinemaLightAngle(-999), -180);
  assert.equal(normalizeCinemaLightAngle(999), 180);
  for (const value of [undefined, NaN, Infinity, -Infinity])
    assert.equal(normalizeCinemaLightAngle(value), 0);

  // Check the actual photographic reflection room without substituting painted
  // highlights on hardware or requiring a GPU for this structural contract.
  const room = createHardwareCinemaRoom(),
    again = createHardwareCinemaRoom();
  const fixtures = room.children.filter((object) => object.isMesh && object.material.map),
    fixtureSnapshots = (value) =>
      value.children
        .filter((object) => object.isMesh && object.material.map)
        .map((mesh) => ({
          name: mesh.name,
          size: [mesh.geometry.parameters.width, mesh.geometry.parameters.height],
          position: mesh.position.toArray(),
          rotation: mesh.quaternion.toArray(),
          radiance: mesh.material.color.toArray(),
        }));
  assert.equal(fixtures.length, 6);
  assert.deepEqual(
    fixtureSnapshots(room),
    fixtureSnapshots(again),
    'reflection fixtures are deterministic and independent of frame time',
  );
  assert.deepEqual(
    fixtures[0].material.map.image.data,
    again.children.find((object) => object.isMesh && object.material.map).material.map.image.data,
    'cached diffusion pixels are deterministic',
  );
  assert.equal(
    new Set(
      fixtures.map((mesh) => mesh.geometry.parameters.width / mesh.geometry.parameters.height),
    ).size,
    6,
    'unequal physical strip widths avoid repeated mirrored cards',
  );
  assert.equal(
    new Set(fixtures.map((mesh) => mesh.material.map)).size,
    1,
    'one reusable diffusion map serves the PMREM fixtures',
  );
  for (const mesh of fixtures) {
    const normal = mesh.getWorldDirection(new THREE.Vector3()),
      toward = new THREE.Vector3().copy(mesh.position).negate().normalize();
    assert.ok(normal.dot(toward) > 0.999999, 'each softbox faces the product');
    assert.equal(
      mesh.material.map.colorSpace,
      THREE.NoColorSpace,
      'diffusion values remain linear radiance',
    );
    assert.equal(mesh.material.toneMapped, false);
    const map = mesh.material.map.image,
      values = map.data,
      center = values[(Math.floor(map.height / 2) * map.width + Math.floor(map.width / 2)) * 4];
    assert.ok(
      center > 150 && values[0] < center * 0.1,
      'physical diffusion has a broad core and soft edges',
    );
    assert.ok(
      mesh.material.color.toArray().every((value) => Number.isFinite(value) && value > 0),
      'all fixtures have finite positive radiance',
    );
  }
  const diffuser = fixtures[0].material.map.image;
  assert.ok(
    diffuser.width >= 128 && diffuser.height >= 256,
    'physical diffusion resolves smooth macro reflection gradients',
  );
  let biggestStep = 0;
  for (let x = 1; x < diffuser.width; x++) {
    const row = Math.floor(diffuser.height / 2) * diffuser.width;
    biggestStep = Math.max(
      biggestStep,
      Math.abs(diffuser.data[(row + x) * 4] - diffuser.data[(row + x - 1) * 4]),
    );
  }
  assert.ok(biggestStep < 28, 'diffusion has a gradual shoulder without coarse brightness steps');
  for (const [lightName, panelName] of [
    ['key', 'key diffusion'],
    ['fill', 'right strip'],
    ['rim', 'rear edge'],
  ])
    for (const angle of [-90, 0, 75]) {
      const rig = hardwareCinemaRig('dark', 4, 8, 0, { angle }),
        fixture = fixtures.find((mesh) => mesh.name === panelName),
        expected = fixture.position
          .clone()
          .applyAxisAngle(new THREE.Vector3(0, 1, 0), (angle * Math.PI) / 180);
      rig[lightName].position.forEach((value, index) =>
        assert.ok(
          Math.abs(value - expected.toArray()[index]) < 1e-10,
          'direct light travels with its own physical reflected softbox',
        ),
      );
    }
  for (const reflectionRoom of [room, again]) {
    const textures = new Set();
    reflectionRoom.traverse((mesh) => {
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        if (mesh.material.map) textures.add(mesh.material.map);
        mesh.material.dispose();
      }
    });
    textures.forEach((texture) => texture.dispose());
    reflectionRoom.clear();
  }

  const engine = Object.create(StudioEngine.prototype),
    camera = new THREE.PerspectiveCamera(33, 16 / 9, 0.1, 100);
  camera.position.z = 10;
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  const original = camera.projectionMatrix.elements.slice();
  Object.assign(engine, {
    camera,
    width: 1600,
    height: 900,
    config: { cameraOffset: { x: 0.2, y: 0.1 } },
  });
  engine.applyCameraOffset();
  const center = new THREE.Vector3(0, 0, 0).project(camera);
  assert.ok(
    Math.abs(center.x + 0.4) < 1e-10,
    'positive x offset moves hardware left by that fraction of the frame',
  );
  assert.ok(
    Math.abs(center.y - 0.2) < 1e-10,
    'positive y offset moves hardware up by that fraction of the frame',
  );
  engine.config.cameraOffset = undefined;
  engine.applyCameraOffset();
  assert.equal(camera.view.enabled, false);
  assert.deepEqual(
    camera.projectionMatrix.elements,
    original,
    'clearing a cinema offset restores the exact normal projection',
  );

  const color = () => ({ set() {} }),
    light = () => ({
      color: color(),
      position: {
        set(...p) {
          this.value = p;
        },
      },
    });
  const environment = { texture: { cached: true } },
    normal = { texture: { normal: true } },
    scene = new THREE.Scene();
  Object.assign(scene, {
    environment: normal.texture,
    environmentRotation: {
      set(...p) {
        this.value = p;
      },
    },
  });

  Object.assign(engine, {
    cinemaEnvironmentTarget: environment,
    environmentTarget: normal,
    scene,
    renderer: {},
    config: { cinemaLighting: 'dark', duration: 8, lightingDirection: 0 },
    studioLights: {
      hemi: { color: color(), groundColor: color() },
      key: light(),
      fill: light(),
      rim: light(),
    },
  });
  engine.applyLighting();
  assert.equal(
    scene.environment,
    environment.texture,
    'cinema lighting activates environment reflections',
  );
  engine.applyCinemaLighting(1);
  const orientation = scene.environmentRotation.value.slice();
  engine.applyCinemaLighting(5);
  assert.equal(engine.cinemaEnvironmentTarget, environment, 'frame updates reuse the PMREM cache');
  assert.equal(scene.environment, environment.texture);
  assert.notDeepEqual(scene.environmentRotation.value, orientation);
  const nativeScreen = {
    material: {
      uniforms: {
        map: { value: { nativePixels: 'unchanged' } },
        reflectionStrength: { value: 0.12 },
        decodeVideo: { value: true },
      },
    },
  };
  engine.screens = [nativeScreen];
  const screenBefore = structuredClone(nativeScreen);
  for (const intensity of [0.02, 0.12, 0.6, 1, 1.5]) {
    engine.config.cinemaIntensity = intensity;
    engine.config.cinemaLightAngle = -55 + 70 * intensity;
    engine.applyCinemaLighting(2);
    assert.equal(
      engine.cinemaEnvironmentTarget,
      environment,
      'keyframed reveal controls reuse the cached PMREM',
    );
    assert.equal(engine.scene.environment, environment.texture);
    assert.deepEqual(
      nativeScreen,
      screenBefore,
      'physical reveals leave screenshot/video samplers untouched',
    );
    assert.equal(engine.renderer.toneMappingExposure, 1.04);
  }
  engine.config = { device: 'iphone', lightingStyle: 'studio', lightingDirection: 0 };
  engine.applyLighting();
  assert.equal(
    scene.environment,
    normal.texture,
    'returning to studio restores its original environment',
  );
  assert.equal(
    engine.cinemaAreaLights.group.visible,
    false,
    'normal studio restores directional lights',
  );
  // A restored GPU context invalidates its old PMREM, even if rebuilding the
  // normal environment fails. Subsequent light application retains config.
  let oldCacheDisposed = 0;
  const preservedConfig = structuredClone(engine.config);
  Object.assign(engine, {
    cinemaEnvironmentTarget: {
      dispose() {
        oldCacheDisposed++;
      },
    },
    cinemaEnvironmentFailed: true,
  });
  engine.invalidateCinemaEnvironment();
  assert.equal(oldCacheDisposed, 1);
  assert.equal(engine.cinemaEnvironmentTarget, null);
  assert.equal(engine.cinemaEnvironmentFailed, false);
  assert.deepEqual(engine.config, preservedConfig);
  engine.cinemaAreaLights?.dispose();
  console.log(
    'Hardware cinema: deterministic asymmetric diffusion fixtures and rigs, reversible environment activation, intensity/angle clamps, cached reveal controls, native screen isolation, context recovery and reversible off-axis projection checks passed.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
