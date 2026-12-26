import assert from 'node:assert/strict';
const {
  validatedConfig,
  deepClone,
  interruptManualTransition,
  configForAutosave,
  resetDefaultScreenFraming,
  configForDeviceLaunch,
  urlForDevice,
} = await import(process.env.FORMA_PROJECT_MODULE);
const { stillConfig } = await import(process.env.FORMA_SCENE_MODULE);
const { computeDuoDisplayState } = await import(process.env.FORMA_MOTION_MODULE);
const legacy = {
  device: 'duo',
  motion: 'still',
  aspect: 'square',
  crop: { x: 17, y: 80, zoom: 1.6 },
  fit: 'contain',
  foldAngle: 128,
};
const migrated = validatedConfig(legacy);
assert.equal(migrated.duration, 8.6, 'missing legacy timing uses the reference loop duration');
assert.equal(migrated.duoTheme, 'wallpaper', 'missing legacy themes use reference Wallpaper');
assert.equal(migrated.aspect, 'square');
assert.equal(migrated.fit, 'contain');
assert.deepEqual(migrated.crop, legacy.crop);
assert.deepEqual(migrated.coverCrop, { x: 50, y: 50, zoom: 1 });
assert.deepEqual(migrated.secondaryCrop, legacy.crop);
assert.equal(migrated.secondaryFit, 'contain');
const split = validatedConfig({
  ...legacy,
  coverFit: 'contain',
  coverCrop: { x: 20, y: 30, zoom: 2 },
  secondaryCrop: { x: 80, y: 40, zoom: 1.2 },
});
const roundtrip = validatedConfig(JSON.parse(JSON.stringify(split)));
assert.deepEqual(roundtrip, split);
const copy = deepClone(split);
copy.coverCrop.x = 99;
copy.secondaryCrop.zoom = 3;
copy.crop.y = 0;
assert.equal(split.coverCrop.x, 20);
assert.equal(split.secondaryCrop.zoom, 1.2);
assert.equal(split.crop.y, 80);
const malformed = validatedConfig({
  coverCrop: { x: Infinity, y: -10, zoom: NaN },
  secondaryCrop: { x: 1000, y: 'bad', zoom: 999 },
  coverFit: 'bad',
});
assert.deepEqual(malformed.coverCrop, { x: 50, y: 0, zoom: 1 });
assert.deepEqual(malformed.secondaryCrop, { x: 100, y: 50, zoom: 3 });
assert.equal(malformed.coverFit, 'cover');
const moving = { ...split, motion: 'unfold' };
for (const time of [0.5, 0.6, 1, 3.4, 5.2, 5.9]) {
  const frozen = stillConfig(moving, time);
  assert.deepEqual(
    computeDuoDisplayState(frozen, 20),
    computeDuoDisplayState(moving, time),
    'Still and portable restore preserve the exact optical frame',
  );
  assert.deepEqual(validatedConfig(JSON.parse(JSON.stringify(frozen))), frozen);
}
const manual = { fromAngle: 0, toAngle: 128, duration: 0, elapsed: 0.2 };
const frozen = stillConfig(split, 0, manual);
assert.deepEqual(computeDuoDisplayState(frozen, 3), computeDuoDisplayState(split, 0, manual));

// The supplied web reference supersedes the native event/ownership model.
// Saves and interruptions preserve the visible angle; history can never fire
// a future display event or apply a stale native optical snapshot.
const pending = { fromAngle: 0, toAngle: 180, duration: 1.4, elapsed: 0.01 };
const cancelled = interruptManualTransition(20, pending);
assert.equal(cancelled.toAngle, 20);
assert.equal(cancelled.duration, 0);
assert.equal(pending.toAngle, 180, 'interrupt metadata does not mutate history');
for (const angle of [0, 20, 40, 50, 90, 128, 180]) {
  const config = { ...split, foldAngle: angle };
  const expected = computeDuoDisplayState(config, 0);
  for (const event of [
    pending,
    { fromAngle: 180, toAngle: 0, duration: 1.4, elapsed: 0.5 },
    { fromAngle: 0, toAngle: 50, duration: 0, elapsed: 3, fromInside: false },
  ]) {
    const interrupted = interruptManualTransition(angle, event);
    assert.deepEqual(
      computeDuoDisplayState(config, 0, { ...interrupted, elapsed: 20 }),
      expected,
      'held angle has no pending timer effect',
    );
    const saved = configForAutosave(config, 0, event),
      restored = validatedConfig(JSON.parse(JSON.stringify(saved)));
    assert.equal(restored.foldAngle, angle);
    assert.deepEqual(
      computeDuoDisplayState(restored, 50),
      expected,
      'autosave and history retain reference optics at the visible angle',
    );
  }
  const oldNative = {
    ...config,
    duoDisplaySnapshot: {
      innerBlur: 0.8,
      innerOpacity: 0,
      coverBlur: 0.2,
      coverOpacity: 1,
      innerReveal: 0,
    },
  };
  const restored = validatedConfig(JSON.parse(JSON.stringify(oldNative)));
  assert.deepEqual(
    computeDuoDisplayState(restored, 50),
    expected,
    'legacy native optical snapshots cannot override current reference posture',
  );
}
const retainedTiming = validatedConfig({ ...legacy, duration: 6 });
assert.equal(retainedTiming.duration, 6, 'explicit old composition timing is preserved');
for (const duoTheme of ['wallpaper', 'launcher']) {
  const themed = validatedConfig({ ...legacy, duoTheme, duration: 8.6 });
  assert.equal(themed.duoTheme, duoTheme);
  assert.equal(themed.duration, 8.6);
  assert.deepEqual(
    validatedConfig(JSON.parse(JSON.stringify(themed))),
    themed,
    'screen style and fractional reference duration survive portable saves',
  );
}
assert.equal(
  validatedConfig({ ...legacy, duoTheme: 'untrusted-custom-value' }).duoTheme,
  'wallpaper',
  'unknown reference themes are rejected',
);
for (const duration of [NaN, Infinity, 'bad'])
  assert.equal(validatedConfig({ ...legacy, duration }).duration, 8.6);
assert.equal(validatedConfig({ ...legacy, duration: 0 }).duration, 2);
assert.equal(validatedConfig({ ...legacy, duration: 100 }).duration, 20);

// Restoring a native display must not retain the uploaded screenshot's zoom or
// window-border crop. Each display is independent, except the continuous inner
// screen deliberately resets both halves when the secondary source is cleared.
const cropped = validatedConfig({
  ...split,
  fit: 'contain',
  crop: { x: 5, y: 90, zoom: 3 },
  secondaryFit: 'contain',
  secondaryCrop: { x: 95, y: 10, zoom: 2.5 },
  coverFit: 'contain',
  coverCrop: { x: 15, y: 85, zoom: 2 },
});
const beforeReset = deepClone(cropped),
  nativeCrop = { x: 50, y: 50, zoom: 1 };
const primaryDefault = resetDefaultScreenFraming(cropped, 'primary');
assert.deepEqual(primaryDefault.crop, nativeCrop);
assert.equal(primaryDefault.fit, 'cover');
assert.deepEqual(primaryDefault.secondaryCrop, nativeCrop);
assert.equal(primaryDefault.secondaryFit, 'cover');
assert.deepEqual(primaryDefault.coverCrop, cropped.coverCrop);
assert.equal(primaryDefault.coverFit, cropped.coverFit);
for (const target of ['secondary', 'cover']) {
  const restored = resetDefaultScreenFraming(cropped, target);
  assert.deepEqual(restored[`${target}Crop`], nativeCrop);
  assert.equal(restored[`${target}Fit`], 'cover');
  assert.deepEqual(restored.crop, cropped.crop);
  assert.equal(restored.fit, cropped.fit);
  const other = target === 'cover' ? 'secondary' : 'cover';
  assert.deepEqual(restored[`${other}Crop`], cropped[`${other}Crop`]);
  assert.equal(restored[`${other}Fit`], cropped[`${other}Fit`]);
  assert.deepEqual(
    validatedConfig(JSON.parse(JSON.stringify(restored))),
    restored,
    'native framing survives a project save and reopen',
  );
}
assert.deepEqual(cropped, beforeReset, 'restore keeps undo and saved input immutable');
assert.deepEqual(
  resetDefaultScreenFraming(primaryDefault, 'primary'),
  primaryDefault,
  'restoring again is stable',
);
for (const key of ['device', 'finish', 'motion', 'aspect', 'view', 'foldAngle'])
  assert.deepEqual(
    primaryDefault[key],
    cropped[key],
    'restoring a screen preserves the composition',
  );

// A homepage deep link may choose a device initially. Once the user selects a
// different device or opens a project, the synchronized URL must not force the
// old device back on reload or discard that scene's camera/composition.
const sourceUrl = 'https://example.org/forma/studio/?device=duo&ref=gallery%20card#screen';
const macScene = validatedConfig({
  ...split,
  device: 'mac',
  motion: 'still',
  aspect: 'square',
  view: { x: 0.1, y: 0.7, z: 0, zoom: 1.2, elevation: 0.1 },
});
assert.equal(
  configForDeviceLaunch(macScene, new URL(sourceUrl).searchParams.get('device')).device,
  'duo',
  'initial incoming device choice is respected',
);
for (const selected of [
  macScene,
  validatedConfig({ ...macScene, device: 'ipad', aspect: 'portrait' }),
]) {
  const synchronized = new URL(urlForDevice(sourceUrl, selected.device));
  assert.equal(synchronized.searchParams.get('device'), selected.device);
  assert.equal(synchronized.searchParams.get('ref'), 'gallery card');
  assert.equal(synchronized.hash, '#screen');
  assert.equal(synchronized.pathname, '/forma/studio/');
  assert.deepEqual(
    configForDeviceLaunch(
      JSON.parse(JSON.stringify(selected)),
      synchronized.searchParams.get('device'),
    ),
    selected,
    'refresh restores the selected device and its full composition',
  );
  assert.equal(
    urlForDevice(synchronized.href, selected.device),
    synchronized.href,
    'synchronization does not create repeated URL changes',
  );
}
assert.deepEqual(configForDeviceLaunch(macScene, 'invalid-device'), macScene);
assert.deepEqual(configForDeviceLaunch(macScene, null), macScene);
console.log(
  'Project state: legacy compatibility, native screen framing reset, device-link refresh continuity, independent media crops, undo copies and angle-derived save/interruption invariance passed.',
);

for (const environment of [
  'chalk',
  'travertine',
  'titanium',
  'biscayne',
  'shoji',
  'glacier',
  'cirrus',
]) {
  const next = validatedConfig({ ...legacy, environment });
  assert.equal(
    validatedConfig(JSON.parse(JSON.stringify(deepClone(next)))).environment,
    environment,
  );
}
for (const environment of ['../poster', 'https://example.com', 42, '', '__proto__', null]) {
  assert.equal(validatedConfig({ ...legacy, environment }).environment, undefined);
}
assert.equal(migrated.environment, undefined);
