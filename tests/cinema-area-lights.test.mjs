import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as THREE from 'three';

const temporary = await mkdtemp(join(tmpdir(), 'forma-area-lights-'));
try {
  await Promise.all(
    ['cinema-area-lights', 'hardware-cinema', 'lighting', 'engine'].map((name) =>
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
  const { CinemaAreaLights } = await import(
    pathToFileURL(join(temporary, 'cinema-area-lights.mjs')).href
  );
  const { hardwareCinemaRig, createHardwareCinemaRoom, HARDWARE_CINEMA_FIXTURES } = await import(
    pathToFileURL(join(temporary, 'hardware-cinema.mjs')).href
  );
  const { lightingRig } = await import(pathToFileURL(join(temporary, 'lighting.mjs')).href);
  const { StudioEngine } = await import(pathToFileURL(join(temporary, 'engine.mjs')).href);
  const scene = new THREE.Scene(),
    first = new CinemaAreaLights(scene),
    second = new CinemaAreaLights(scene);
  const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-9, `${label}: ${a} vs ${b}`);
  assert.equal(first.group.visible, false);
  assert.equal(first.group.children.length, 3);
  assert.ok(
    first.group.children.every((light) => light.isRectAreaLight && !light.isMesh),
    'cinema contains actual finite rectangle lights, without painted helper geometry',
  );
  assert.equal(first.ltcTextures.length, 4);
  first.ltcTextures.forEach((texture, index) => {
    assert.equal(
      texture,
      second.ltcTextures[index],
      'multiple engines share one LTC table allocation',
    );
    assert.equal(texture.isDataTexture, true);
    assert.equal(texture.image.width, 64);
    assert.equal(texture.image.height, 64);
  });
  const room = createHardwareCinemaRoom(),
    panels = room.children.filter((mesh) => mesh.isMesh && mesh.material.map);
  const corners = (object) =>
    [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([x, y]) =>
      object.localToWorld(
        new THREE.Vector3(
          (x * (object.width ?? object.geometry.parameters.width)) / 2,
          (y * (object.height ?? object.geometry.parameters.height)) / 2,
          0,
        ),
      ),
    );
  const snapshot = () => {
    scene.updateMatrixWorld(true);
    return Object.values(first.lights).map((light) => ({
      position: light.getWorldPosition(new THREE.Vector3()).toArray(),
      quaternion: light.getWorldQuaternion(new THREE.Quaternion()).toArray(),
      width: light.width,
      height: light.height,
      intensity: light.intensity,
      color: light.color.toArray(),
    }));
  };
  for (const angle of [-90, 0, 67]) {
    const rig = hardwareCinemaRig('dark', 4, 8, 0, { angle });
    first.update(rig);
    scene.updateMatrixWorld(true);
    for (const fixture of HARDWARE_CINEMA_FIXTURES.filter((value) => value.area)) {
      const light = first.lights[fixture.area],
        panel = panels.find((mesh) => mesh.name === fixture.name);
      assert.equal(light.width, fixture.width);
      assert.equal(light.height, fixture.height);
      panel.updateMatrixWorld(true);
      const expected = corners(panel).map((point) =>
          point.applyAxisAngle(new THREE.Vector3(0, 1, 0), (angle * Math.PI) / 180),
        ),
        actual = corners(light);
      for (const point of actual)
        assert.ok(
          expected.some((candidate) => candidate.distanceTo(point) < 1e-8),
          'area-light world corners match the photographed fixture, including roll and rotation',
        );
      const direction = light.getWorldDirection(new THREE.Vector3()).negate(),
        inward = light.getWorldPosition(new THREE.Vector3()).negate().normalize();
      assert.ok(direction.dot(inward) > 0.999999, 'one-sided rectangle emission faces the product');
    }
  }
  // A local emitter changes its angular extent with object depth. This is the
  // spatial behavior an infinite PMREM card/directional light cannot provide.
  first.update(hardwareCinemaRig('dark', 4, 8));
  scene.updateMatrixWorld(true);
  const key = first.lights.key,
    quad = corners(key),
    axis = key.getWorldPosition(new THREE.Vector3()).normalize();
  const solidAngle = (point) => {
    const vectors = quad.map((corner) => corner.clone().sub(point));
    const triangle = (a, b, c) =>
      2 *
      Math.atan2(
        Math.abs(a.dot(new THREE.Vector3().crossVectors(b, c))),
        a.length() * b.length() * c.length() +
          a.dot(b) * c.length() +
          b.dot(c) * a.length() +
          c.dot(a) * b.length(),
      );
    return (
      triangle(vectors[0], vectors[1], vectors[2]) + triangle(vectors[0], vectors[2], vectors[3])
    );
  };
  assert.ok(
    solidAngle(axis.clone().multiplyScalar(2)) > solidAngle(axis.clone().multiplyScalar(-2)) * 1.5,
    'finite area illumination and highlight extent respond to real depth',
  );
  const centerState = snapshot(),
    objects = Object.values(first.lights),
    tables = first.ltcTextures.slice();
  first.update(hardwareCinemaRig('softbox', 1, 8, 120, { intensity: 0.2 }));
  first.update(hardwareCinemaRig('dark', 4, 8));
  assert.deepEqual(snapshot(), centerState, 'arbitrary light scrubbing is deterministic');
  for (let frame = 0; frame < 360; frame++)
    first.update(hardwareCinemaRig('dark', frame / 60, 6, 0, { intensity: 0.8 }));
  assert.deepEqual(Object.values(first.lights), objects, 'frames reuse all light objects');
  assert.deepEqual(first.ltcTextures, tables, 'frames reuse LTC tables');
  const baseRoom = createHardwareCinemaRoom(false),
    baseNames = baseRoom.children
      .filter((mesh) => mesh.isMesh && mesh.material.map)
      .map((mesh) => mesh.name);
  assert.deepEqual(
    baseNames,
    ['overhead silk', 'optical return', 'low bounce'],
    'PMREM keeps room fill but excludes bright cards now represented by finite lights',
  );
  const versions = first.ltcTextures.map((texture) => texture.version);
  first.restore();
  first.ltcTextures.forEach((texture, index) =>
    assert.ok(
      texture.version > versions[index],
      'context restoration requests LTC texture reupload',
    ),
  );
  let disposed = 0;
  tables.forEach((texture) => texture.addEventListener('dispose', () => disposed++));
  first.dispose();
  first.dispose();
  assert.equal(first.group.parent, null);
  assert.equal(first.group.children.length, 0);
  assert.equal(
    disposed,
    0,
    'closing one engine cannot invalidate another engine’s shared LTC data',
  );
  second.dispose();
  assert.equal(disposed, 4, 'last area rig disposes every shared LTC table once');
  const third = new CinemaAreaLights(scene);
  assert.notEqual(third.ltcTextures[0], tables[0], 'later viewers recreate released LTC tables');
  third.dispose();

  // Exercise real engine mode switching with real lights, bypassing only GPU
  // construction. All ordinary studio fields and the native sampler survive.
  const engine = Object.create(StudioEngine.prototype),
    engineScene = new THREE.Scene(),
    lights = {
      hemi: new THREE.HemisphereLight(),
      key: new THREE.DirectionalLight(),
      fill: new THREE.DirectionalLight(),
      rim: new THREE.DirectionalLight(),
    },
    normal = { texture: { normal: true } },
    cinema = { texture: { cinema: true } },
    native = {
      material: {
        uniforms: {
          map: { value: { pixels: 'native' } },
          decodeVideo: { value: true },
          reflectionStrength: { value: 0 },
        },
      },
    };
  lights.fill.visible = false;
  Object.assign(engine, {
    scene: engineScene,
    studioLights: lights,
    renderer: {},
    config: {
      device: 'iphone',
      lightingStyle: 'studio',
      lightingDirection: 0,
      cinemaLighting: 'dark',
      duration: 8,
    },
    cinemaEnvironmentTarget: cinema,
    environmentTarget: normal,
    screens: [native],
  });
  const nativeBefore = structuredClone(native);
  engine.applyLighting();
  assert.ok(
    Object.values(lights)
      .filter((light) => light.isDirectionalLight)
      .every((light) => !light.visible && light.intensity === 0),
    'cinema removes every old point-like directional contribution',
  );
  assert.equal(engine.cinemaAreaLights.group.visible, true);
  const cached = engine.cinemaAreaLights;
  engine.config.cinemaLightAngle = 58;
  engine.config.cinemaIntensity = 0.3;
  engine.applyCinemaLighting(2);
  assert.equal(engine.cinemaAreaLights, cached, 'engine reuses the finite rig across frames');
  assert.deepEqual(native, nativeBefore, 'local area lighting never touches native UI samplers');
  assert.equal(engine.renderer.toneMappingExposure, 1.04);
  engine.config = { device: 'iphone', lightingStyle: 'softbox', lightingDirection: 45 };
  engine.applyLighting();
  const standard = lightingRig('iphone', 'softbox', 45);
  assert.equal(cached.group.visible, false);
  assert.equal(lights.key.visible, true);
  assert.equal(lights.fill.visible, false);
  assert.equal(lights.rim.visible, true, 'normal mode restores each original light visibility');
  close(lights.hemi.intensity, standard.hemi.intensity, 'studio hemisphere restoration');
  for (const name of ['key', 'fill', 'rim']) {
    close(lights[name].intensity, standard[name].intensity, 'normal intensity');
    assert.deepEqual(lights[name].position.toArray(), standard[name].position);
    assert.equal(
      lights[name].color.getHexString(),
      new THREE.Color(standard[name].color).getHexString(),
      'normal color restoration',
    );
  }
  assert.equal(engineScene.environment, normal.texture);
  close(engineScene.environmentRotation.y, 0, 'normal environment rotation');
  close(engine.renderer.toneMappingExposure, standard.exposure, 'normal exposure');
  assert.deepEqual(native, nativeBefore);
  cached.dispose();
  for (const reflectionRoom of [room, baseRoom]) {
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
  console.log(
    'Cinema area lights: real LTC rectangles, exact fixture corners/roll, depth-dependent angular extent, shared/ref-counted GPU tables, deterministic reuse, context recovery, duplicate-card exclusion, native sampler isolation and exact studio restoration passed.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
