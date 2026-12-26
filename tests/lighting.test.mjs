import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const temporary = await mkdtemp(join(tmpdir(), 'forma-lighting-tests-'));
try {
  const modules = {};
  for (const name of ['lighting', 'types', 'project-state', 'engine']) {
    const output = join(temporary, `${name}.mjs`);
    await build({
      entryPoints: [new URL(`../src/${name}.ts`, import.meta.url).pathname],
      outfile: output,
      bundle: true,
      platform: 'node',
      format: 'esm',
      logLevel: 'warning',
    });
    modules[name] = await import(pathToFileURL(output).href);
  }
  const { lightingRig, normalizeLightingStyle, normalizeLightingDirection } = modules.lighting;
  const { DEFAULT_CONFIG } = modules.types,
    { validatedConfig, deepClone, configForAutosave } = modules['project-state'],
    { StudioEngine } = modules.engine;
  const devices = ['iphone', 'duo', 'ipad', 'mac', 'watch'],
    styles = ['studio', 'softbox', 'rim'];
  const expectedBase = {
    exposure: 1.04,
    environmentIntensity: 0.76,
    hemi: { sky: '#ffffff', ground: '#b8b3ad', intensity: 1.2 },
    key: { color: '#fffaf4', intensity: 3.2, position: [-5, 8, 10] },
    fill: { color: '#e6ecff', intensity: 1.4, position: [6, 2, 5] },
    rim: { color: '#ffffff', intensity: 2.4, position: [2, 4, -7] },
  };
  for (const device of devices.filter((d) => d !== 'duo'))
    assert.deepEqual(
      lightingRig(device, 'studio', 0),
      expectedBase,
      'Studio retains the complete original non-Duo light rig',
    );
  assert.deepEqual(
    lightingRig('duo', 'studio', 0),
    {
      ...expectedBase,
      exposure: 1.18,
      environmentIntensity: 1.35,
      hemi: { sky: '#ffffff', ground: '#b5baa8', intensity: 1.8 },
      key: { color: '#fffaf4', intensity: 2.6, position: [-5, 8.38, 10] },
      fill: { color: '#e6ecff', intensity: 0, position: [6, 2, 5] },
      rim: { color: '#e8edf5', intensity: 2, position: [5, 1.68, -5] },
    },
    'Duo keeps its accepted reference lighting',
  );
  for (const device of devices)
    for (const style of styles)
      for (const direction of [-180, -90, 0, 45, 90, 180]) {
        const rig = lightingRig(device, style, direction),
          neutral = lightingRig(device, style, 0);
        assert.equal(
          rig.exposure,
          lightingRig(device).exposure,
          'lighting never changes screen exposure',
        );
        for (const value of [rig.exposure, rig.environmentIntensity, rig.hemi.intensity])
          assert.ok(Number.isFinite(value) && value > 0 && value < 5);
        for (const source of ['key', 'fill', 'rim']) {
          assert.ok(rig[source].position.every(Number.isFinite));
          assert.ok(rig[source].intensity >= 0 && rig[source].intensity < 5);
          assert.ok(
            Math.abs(
              Math.hypot(...rig[source].position) - Math.hypot(...neutral[source].position),
            ) < 1e-10,
            'direction rotates lights without changing distance',
          );
          assert.equal(rig[source].position[1], neutral[source].position[1]);
          if (direction !== 0) assert.notDeepEqual(rig[source].position, neutral[source].position);
        }
        if (style !== 'studio')
          assert.notDeepEqual(
            rig,
            lightingRig(device, 'studio', direction),
            'every physical model receives a distinct preset',
          );
      }
  assert.deepEqual(
    lightingRig('iphone', 'studio', 90).key.position.map((n) => Math.round(n * 1e10) / 1e10),
    [10, 8, 5],
    'positive direction moves key clockwise about the device',
  );
  for (const malformed of [undefined, null, NaN, Infinity, -Infinity, '90', {}, []])
    assert.equal(normalizeLightingDirection(malformed), 0);
  assert.equal(normalizeLightingDirection(999), 180);
  assert.equal(normalizeLightingDirection(-999), -180);
  for (const malformed of [undefined, null, 'unknown', {}, true])
    assert.equal(normalizeLightingStyle(malformed), 'studio');
  const altered = lightingRig('duo');
  altered.key.position[0] = 999;
  assert.equal(lightingRig('duo').key.position[0], -5, 'preset values are independent copies');

  for (const legacy of [{}, null, { device: 'mac', view: { y: 0.5, zoom: 1.2 } }]) {
    const restored = validatedConfig(legacy);
    assert.equal(restored.lightingStyle, 'studio');
    assert.equal(restored.lightingDirection, 0);
  }
  for (const lightingStyle of styles)
    for (const lightingDirection of [-180, -45, 0, 130, 180]) {
      const config = validatedConfig({
        ...DEFAULT_CONFIG,
        lightingStyle,
        lightingDirection,
        crop: { x: 12, y: 83, zoom: 1.4 },
        view: { x: 0.2, y: 0.8, z: 0, zoom: 1.25, elevation: 0.1 },
      });
      assert.equal(config.lightingStyle, lightingStyle);
      assert.equal(config.lightingDirection, lightingDirection);
      assert.deepEqual(
        validatedConfig(JSON.parse(JSON.stringify(config))),
        config,
        'lighting survives portable save and restore',
      );
      assert.deepEqual(configForAutosave(config, 2, null).lightingStyle, lightingStyle);
      const copy = deepClone(config);
      copy.lightingDirection = 5;
      copy.crop.x = 99;
      assert.equal(config.lightingDirection, lightingDirection);
      assert.equal(config.crop.x, 12);
    }
  for (const lightingDirection of [NaN, Infinity, '180', null])
    assert.equal(validatedConfig({ lightingDirection }).lightingDirection, 0);
  assert.equal(
    validatedConfig({ lightingDirection: 1000, lightingStyle: 'invalid' }).lightingDirection,
    180,
  );
  assert.equal(
    validatedConfig({ lightingDirection: -1000, lightingStyle: 'invalid' }).lightingStyle,
    'studio',
  );
  assert.equal(validatedConfig({ lightingDirection: -1000 }).lightingDirection, -180);

  const color = () => ({
      value: null,
      set(value) {
        this.value = value;
      },
    }),
    light = () => ({
      color: color(),
      intensity: 0,
      position: {
        value: [],
        set(...value) {
          this.value = value;
        },
      },
    });
  const engine = Object.create(StudioEngine.prototype),
    lights = {
      hemi: { color: color(), groundColor: color(), intensity: 0 },
      key: light(),
      fill: light(),
      rim: light(),
    };
  const screen = {
    material: {
      uniforms: {
        map: { value: { nativePixels: 'unchanged' } },
        reflectionStrength: { value: 0.17 },
      },
    },
  };
  Object.assign(engine, {
    disposed: false,
    config: deepClone(DEFAULT_CONFIG),
    studioLights: lights,
    renderer: {},
    scene: {},
    screens: [screen],
    applyMedia() {},
  });
  const pixels = structuredClone(screen);
  for (const device of devices)
    for (const style of [...styles, 'studio']) {
      const config = {
        ...engine.config,
        device,
        lightingStyle: style,
        lightingDirection: style === 'studio' ? 0 : 75,
      };
      engine.config = config;
      engine.applyLighting();
      const rig = lightingRig(device, style, config.lightingDirection);
      assert.equal(engine.renderer.toneMappingExposure, rig.exposure);
      assert.equal(engine.scene.environmentIntensity, rig.environmentIntensity);
      assert.equal(lights.hemi.color.value, rig.hemi.sky);
      assert.equal(lights.hemi.groundColor.value, rig.hemi.ground);
      assert.equal(lights.hemi.intensity, rig.hemi.intensity);
      for (const source of ['key', 'fill', 'rim']) {
        assert.deepEqual(lights[source].position.value, rig[source].position);
        assert.equal(lights[source].color.value, rig[source].color);
        assert.equal(lights[source].intensity, rig[source].intensity);
      }
      assert.deepEqual(
        screen,
        pixels,
        'physical lighting does not mutate screenshot shader uniforms',
      );
    }
  engine.update({ ...engine.config, lightingStyle: 'rim', lightingDirection: -110 });
  assert.deepEqual(
    lights.rim.position.value,
    lightingRig(engine.config.device, 'rim', -110).rim.position,
    'lighting updates immediately without rebuilding geometry',
  );
  Object.create(StudioEngine.prototype).applyLighting();

  // Exercise the real renderer's alpha and floor-shadow branches, including an
  // unchanged timestamp: export toggles must invalidate cached still frames.
  globalThis.HTMLVideoElement = class {};
  let draws = 0;
  Object.assign(engine, {
    contextLost: false,
    dirty: true,
    lastFrame: [],
    config: { ...deepClone(DEFAULT_CONFIG), device: 'iphone', motion: 'still' },
    orbit: { x: 0, y: 0, z: 0, zoom: 1, elevation: 0 },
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
    shadow: { material: {}, scale: { set() {} }, position: {} },
    screens: [],
    renderer: {
      render() {
        draws++;
      },
    },
    backgroundTexture: { original: true },
    media: null,
    secondary: null,
    cover: null,
  });
  engine.setTransparent(true);
  engine.render(0);
  assert.equal(engine.shadow.visible, false);
  assert.equal(engine.scene.background, null);
  assert.equal(engine.getTransparent(), true);
  assert.equal(engine.getFloatingShadow(), false);
  engine.setTransparent(true, true);
  engine.render(0);
  assert.equal(engine.shadow.visible, true);
  assert.ok(engine.shadow.material.opacity > 0);
  assert.equal(engine.scene.background, null);
  assert.equal(engine.getFloatingShadow(), true);
  engine.update({ ...engine.config, shadow: 0 });
  engine.render(0);
  assert.equal(
    engine.shadow.visible,
    false,
    'zero shadow remains a deliberate transparent export choice',
  );
  engine.update({ ...engine.config, shadow: 0.25 });
  engine.setTransparent(false, true);
  engine.render(0);
  assert.equal(engine.shadow.visible, true);
  assert.equal(engine.scene.background, engine.backgroundTexture);
  assert.equal(engine.getTransparent(), false);
  assert.equal(
    engine.getFloatingShadow(),
    false,
    'opaque restoration clears the export-only override',
  );
  engine.setTransparent(true);
  engine.render(0);
  assert.equal(
    engine.shadow.visible,
    false,
    'a later one-argument hero call cannot inherit an export shadow',
  );
  assert.equal(draws, 5);
  console.log(
    'Lighting: original rig parity, 90 preset/direction combinations, legacy validation, save/undo persistence, screen-color isolation, live updates and transparent shadow rendering passed.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
