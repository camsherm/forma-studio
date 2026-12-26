import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const temporary = await mkdtemp(join(tmpdir(), 'forma-video-tests-'));
try {
  const file = join(temporary, 'project.mjs');
  await build({
    entryPoints: ['src/video-project.ts'],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const {
    defaultVideoProject,
    totalDuration,
    sceneAt,
    normalizeVideoProject,
    validateVideoProjectFile,
    readVideoProjectFile,
    validateVideoSoundtrack,
    createVideoProjectFile,
    saveVideoProject,
    loadVideoAsset,
    seekVideoAsset,
    disposeVideoAssets,
    MAX_VIDEO_RECORDING_BYTES,
    normalizeCameraPath,
    normalizeCameraOptics,
    normalizeOpticsPath,
  } = await import(pathToFileURL(file).href);
  for (const template of ['launch', 'tour', 'minimal']) {
    const project = defaultVideoProject(template);
    assert.equal(project.template, template);
    assert.equal(project.scenes.length, 3);
    assert.equal(totalDuration(project), 15);
    assert.equal(new Set(project.scenes.map((s) => s.id)).size, 3);
  }
  const project = defaultVideoProject();
  assert.equal(sceneAt(project, 0).index, 0);
  assert.equal(sceneAt(project, 4.999).index, 0);
  assert.equal(sceneAt(project, 5).index, 1);
  assert.equal(sceneAt(project, 10).index, 2);
  assert.equal(sceneAt(project, 15).localTime, 5);
  assert.equal(sceneAt(project, 150).index, 2);
  assert.equal(sceneAt(project, -5).localTime, 0);
  assert.equal(sceneAt(project, NaN).index, 0);
  assert.equal(sceneAt(project, 7).progress, 0.4);
  assert.equal(sceneAt(project, 7).start, 5);
  const dirty = {
    version: 99,
    name: '<script>alert(1)</script>',
    template: 'untrusted',
    aspect: 'bogus',
    background: 'url(x)',
    accent: '#123456',
    scenes: [
      {
        id: 'same',
        device: 'not-a-device',
        duration: Infinity,
        title: 'x'.repeat(150),
        subtitle: 'y'.repeat(300),
        motion: 'spin',
      },
      { id: 'same', device: 'ipad', duration: 0 },
      { id: 'long', duration: 999, fit: 'cover' },
    ],
  };
  const clean = normalizeVideoProject(dirty);
  assert.equal(clean.version, 1);
  assert.equal(clean.template, 'launch');
  assert.equal(clean.aspect, 'landscape');
  assert.equal(clean.background, '#202020');
  assert.equal(clean.accent, '#123456');
  assert.equal(clean.scenes[0].device, 'iphone');
  assert.equal(clean.scenes[0].duration, 5);
  assert.equal(clean.scenes[0].motion, 'glide');
  assert.equal(clean.scenes[0].title.length, 100);
  assert.equal(clean.scenes[0].subtitle.length, 180);
  assert.notEqual(clean.scenes[0].id, clean.scenes[1].id);
  assert.equal(clean.scenes[1].duration, 2);
  assert.equal(clean.scenes[2].duration, 12);
  assert.equal(clean.scenes[2].fit, 'cover');
  assert.equal(clean.name, dirty.name);
  assert.equal(normalizeVideoProject({ scenes: [] }).scenes.length, 3);
  const wrap = (assets) => ({ kind: 'forma-video-project', version: 1, project, assets });
  assert.equal(validateVideoProjectFile(wrap([])).project.scenes.length, 3);
  for (const bad of [
    null,
    {},
    'string',
    { kind: 'forma', version: 1, project, assets: [] },
    { ...wrap([]), version: 2 },
    { ...wrap([]), project: { scenes: [] } },
    wrap([{ id: 'bad', data: 'data:image/svg+xml;base64,PHN2Zz4=' }]),
    wrap([{ id: 'bad', data: 'https://example.com/image.png' }]),
    wrap([{ id: 'bad', data: 'data:image/png;base64,a!' }]),
    wrap([
      { id: 'same', data: 'data:image/png;base64,YQ==' },
      { id: 'same', data: 'data:image/png;base64,YQ==' },
    ]),
  ])
    assert.throws(() => validateVideoProjectFile(bad));
  const missing = structuredClone(project);
  missing.scenes[0].mediaId = 'not-in-file';
  assert.throws(
    () => validateVideoProjectFile({ ...wrap([]), project: missing }),
    /missing a screenshot/,
  );
  await assert.rejects(() => createVideoProjectFile(missing, []), /missing a screenshot/);
  await assert.rejects(() => saveVideoProject(missing, []), /missing a screenshot/);
  const tooMany = structuredClone(project);
  tooMany.scenes = Array.from({ length: 13 }, () => ({ ...project.scenes[0] }));
  assert.throws(() => validateVideoProjectFile({ ...wrap([]), project: tooMany }), /12 scenes/);
  const noMedia = await readVideoProjectFile(new Blob([JSON.stringify(wrap([]))]));
  assert.equal(noMedia.project.scenes.length, 3);
  assert.deepEqual(noMedia.assets, []);
  await assert.rejects(() => readVideoProjectFile(new Blob(['not json'])), /could not be read/);
  // Portable audio is embedded, typed, volume-preserving and backward compatible.
  const validAudio = {
    name: 'My soundtrack.mp3',
    volume: 0.45,
    data: 'data:audio/mpeg;base64,bXVzaWM=',
  };
  assert.equal(
    validateVideoProjectFile({ ...wrap([]), soundtrack: validAudio }).soundtrack.volume,
    0.45,
  );
  for (const badAudio of [
    'bad',
    {},
    { ...validAudio, data: 'data:application/javascript;base64,YQ==' },
    { ...validAudio, data: 'https://example.com/music.mp3' },
    { ...validAudio, volume: 2 },
    { ...validAudio, volume: NaN },
    { ...validAudio, data: 'data:audio/mpeg;base64,a!' },
  ])
    assert.throws(() => validateVideoProjectFile({ ...wrap([]), soundtrack: badAudio }));
  assert.equal(validateVideoSoundtrack(undefined), undefined);
  assert.equal(validateVideoSoundtrack(null), undefined);
  for (const badTrack of [
    { name: 'a', volume: 0.5, blob: new Blob(['bad'], { type: 'text/html' }) },
    { name: 'a', volume: 1.5, blob: new Blob(['music'], { type: 'audio/mpeg' }) },
    { name: 'a', volume: 0.5, blob: new Blob([], { type: 'audio/mpeg' }) },
  ])
    assert.throws(() => validateVideoSoundtrack(badTrack));
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      blob.arrayBuffer().then(
        (buffer) => {
          this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString('base64')}`;
          this.onload?.();
        },
        () => this.onerror?.(),
      );
    }
  };
  const audioFile = await createVideoProjectFile(project, [], {
    name: 'My soundtrack.mp3',
    volume: 0.45,
    blob: new Blob(['music'], { type: 'audio/mpeg' }),
  });
  const importedAudio = await readVideoProjectFile(audioFile);
  assert.equal(importedAudio.soundtrack.name, 'My soundtrack.mp3');
  assert.equal(importedAudio.soundtrack.volume, 0.45);
  assert.equal(importedAudio.soundtrack.blob.type, 'audio/mpeg');
  assert.equal(await importedAudio.soundtrack.blob.text(), 'music');
  const cinematic = defaultVideoProject('cinematic');
  assert.equal(totalDuration(cinematic), 30);
  assert.deepEqual(
    cinematic.scenes.map((s) => s.composition),
    ['title', 'hero', 'detail', 'detail', 'hero', 'outro'],
  );
  const transformed = normalizeVideoProject({
    ...project,
    template: 'cinematic',
    scenes: [
      {
        ...project.scenes[0],
        composition: 'detail',
        background: '#ff1234',
        mediaStart: 999,
        mediaSpeed: 0,
        screenCrop: { x: 0.9, y: 0.8, width: NaN, height: 99 },
        deviceScale: 4,
        cameraYaw: -90,
      },
    ],
  });
  const transform = transformed.scenes[0];
  assert.equal(transformed.template, 'cinematic');
  assert.equal(transform.composition, 'detail');
  assert.equal(transform.background, '#ff1234');
  assert.equal(transform.mediaStart, 600);
  assert.equal(transform.mediaSpeed, 0.25);
  assert.equal(transform.deviceScale, 1.6);
  assert.equal(transform.cameraYaw, -90);
  assert.ok(transform.screenCrop.x + transform.screenCrop.width <= 1);
  assert.ok(transform.screenCrop.y + transform.screenCrop.height <= 1);
  const hardware = defaultVideoProject('hardware');
  assert.equal(totalDuration(hardware), 30);
  assert.deepEqual(
    hardware.scenes.map((scene) => scene.duration),
    [3, 5, 8, 5, 5, 4],
  );
  assert.ok(
    hardware.scenes.every((scene) => scene.composition === 'device' && scene.transition === 'cut'),
  );
  const hardwareRanges = normalizeVideoProject({
    ...hardware,
    scenes: [
      {
        ...hardware.scenes[0],
        device: 'watch',
        finish: 'gold',
        cameraYaw: -999,
        yawEnd: 999,
        cameraTilt: -999,
        tiltEnd: 999,
        cameraRoll: 999,
        rollEnd: -999,
        zoomStart: 0,
        zoomEnd: 99,
        elevationStart: -8,
        elevationEnd: 8,
        cameraOffsetXStart: -8,
        cameraOffsetXEnd: 8,
        cameraOffsetYStart: -8,
        cameraOffsetYEnd: 8,
        lighting: 'cinema',
      },
    ],
  });
  const shot = hardwareRanges.scenes[0];
  assert.equal(shot.cameraYaw, -180);
  assert.equal(shot.yawEnd, 180);
  assert.equal(shot.cameraTilt, -40);
  assert.equal(shot.tiltEnd, 40);
  assert.equal(shot.cameraRoll, 40);
  assert.equal(shot.rollEnd, -40);
  assert.equal(shot.zoomStart, 0.45);
  assert.equal(shot.zoomEnd, 2.1);
  assert.equal(shot.elevationStart, -0.5);
  assert.equal(shot.elevationEnd, 0.5);
  assert.equal(shot.cameraOffsetXStart, -0.75);
  assert.equal(shot.cameraOffsetXEnd, 0.75);
  assert.equal(shot.cameraOffsetYStart, -0.75);
  assert.equal(shot.cameraOffsetYEnd, 0.75);
  assert.equal(shot.finish, 'gold');
  assert.equal(shot.lighting, 'cinema');
  const hardwareRoundTrip = await readVideoProjectFile(
    await createVideoProjectFile(hardwareRanges, []),
  );
  assert.deepEqual(
    hardwareRoundTrip.project,
    hardwareRanges,
    'all hardware camera/light fields survive a portable project round trip',
  );
  const inherited = normalizeVideoProject({
    ...hardware,
    scenes: [
      {
        id: 'old-hardware',
        cameraYaw: 42,
        cameraTilt: 7,
        cameraRoll: -4,
        zoomStart: 1.3,
        elevationStart: 0.2,
        cameraOffsetXStart: 0.1,
        cameraOffsetYStart: -0.1,
      },
    ],
  });
  const inheritedShot = inherited.scenes[0];
  assert.equal(inheritedShot.yawEnd, 42);
  assert.equal(inheritedShot.tiltEnd, 7);
  assert.equal(inheritedShot.rollEnd, -4);
  assert.equal(inheritedShot.zoomEnd, 1.3);
  assert.equal(inheritedShot.elevationEnd, 0.2);
  assert.equal(inheritedShot.cameraOffsetXEnd, 0.1);
  assert.equal(inheritedShot.cameraOffsetYEnd, -0.1);
  assert.equal(inheritedShot.composition, 'device');
  assert.equal(inheritedShot.transition, 'cut');
  const oldStyle = normalizeVideoProject(project);
  assert.equal(oldStyle.scenes[0].cameraYaw, -12);
  assert.equal(oldStyle.scenes[0].transition, 'dissolve');
  assert.equal(oldStyle.scenes[0].composition, 'split');
  assert.equal(
    normalizeVideoProject({
      ...hardware,
      scenes: [
        {
          id: 'invalid-finish',
          device: 'iphone',
          finish: 'gold',
          lighting: 'bad',
          cameraTilt: NaN,
        },
      ],
    }).scenes[0].finish,
    'silver',
  );
  const pathBase = {
    cameraYaw: -120,
    yawEnd: 60,
    cameraTilt: 5,
    tiltEnd: 15,
    cameraRoll: -10,
    rollEnd: 10,
    zoomStart: 0.8,
    zoomEnd: 1.4,
    elevationStart: -0.1,
    elevationEnd: 0.2,
    cameraOffsetXStart: -0.2,
    cameraOffsetXEnd: 0.2,
    cameraOffsetYStart: 0,
    cameraOffsetYEnd: 0.1,
  };
  assert.equal(
    normalizeCameraPath(undefined, pathBase),
    undefined,
    'legacy scenes retain endpoint motion without a new path',
  );
  const expanded = normalizeCameraPath(
    [
      { progress: 0.5, yaw: 25 },
      { progress: 0.2 },
      { progress: 0.5, yaw: 30 },
      { progress: NaN },
      null,
    ],
    pathBase,
  );
  assert.deepEqual(
    expanded.map((point) => point.progress),
    [0, 0.2, 0.5, 1],
  );
  assert.equal(expanded[2].yaw, 30, 'last same-time beat wins deterministically');
  assert.equal(expanded[2].zoom, 1.1, 'missing beat fields inherit endpoint interpolation');
  assert.equal(expanded[0].yaw, -120);
  assert.equal(expanded.at(-1).yaw, 60);
  const capped = normalizeCameraPath(
    Array.from({ length: 20 }, (_, index) => ({
      progress: index / 19,
      yaw: 999,
      tilt: -999,
      roll: 999,
      zoom: 99,
      elevation: 99,
      offsetX: -99,
      offsetY: 99,
    })),
    pathBase,
  );
  assert.equal(capped.length, 8);
  assert.equal(capped[0].progress, 0);
  assert.equal(capped.at(-1).progress, 1);
  assert.equal(new Set(capped.map((point) => point.progress)).size, 8);
  assert.ok(capped.every((point, index) => !index || point.progress > capped[index - 1].progress));
  assert.ok(
    capped.every(
      (point) =>
        point.yaw === 180 &&
        point.tilt === -40 &&
        point.roll === 40 &&
        point.zoom === 2.1 &&
        point.elevation === 0.5 &&
        point.offsetX === -0.75 &&
        point.offsetY === 0.75,
    ),
  );
  const pathProject = normalizeVideoProject({
    ...hardware,
    scenes: [
      {
        ...hardware.scenes[1],
        cameraPath: [
          { progress: 0, yaw: 180 },
          { progress: 0.1, yaw: 180 },
          { progress: 0.76, yaw: 0 },
          { progress: 1, yaw: 0 },
        ],
        lightMode: 'directed',
        lightStart: -10,
        lightEnd: 10,
        lightAngleStart: -999,
        lightAngleEnd: 999,
      },
    ],
  });
  assert.equal(pathProject.scenes[0].lightStart, 0);
  assert.equal(pathProject.scenes[0].lightEnd, 1.5);
  assert.equal(pathProject.scenes[0].lightAngleStart, -180);
  assert.equal(pathProject.scenes[0].lightAngleEnd, 180);
  assert.equal(pathProject.scenes[0].lightMode, 'directed');
  assert.deepEqual(
    (await readVideoProjectFile(await createVideoProjectFile(pathProject, []))).project,
    pathProject,
    'camera beats and light controls survive portable export',
  );
  assert.equal(
    normalizeVideoProject(project).scenes[0].lightMode,
    'sweep',
    'legacy film lighting keeps its automatic sweep',
  );
  // Optics are optional and bounded at the same project/import boundary as
  // camera beats. A file can carry a real lens shot without changing old films.
  for (const absent of [undefined, null, false, 85, '100mm', []])
    assert.equal(normalizeCameraOptics(absent), undefined);
  assert.ok(
    normalizeVideoProject(project).scenes.every((scene) => !Object.hasOwn(scene, 'cameraOptics')),
    'legacy project normalization does not enable physical optics',
  );
  assert.ok(
    noMedia.project.scenes.every((scene) => !Object.hasOwn(scene, 'cameraOptics')),
    'old portable files import without optics',
  );
  assert.deepEqual(
    normalizeCameraOptics({}),
    {
      focalLength: 85,
      target: { x: 0, y: 0, z: 0 },
      truckStart: { x: 0, y: 0, z: 0 },
      truckEnd: { x: 0, y: 0, z: 0 },
      depthOfField: 0,
    },
    'enabling a lens defaults to a sharp auto-framed product shot',
  );
  const boundedOptics = normalizeCameraOptics({
    focalLength: 999,
    target: { x: Infinity, y: -99, z: 99 },
    focus: { x: NaN, y: 99, z: -99 },
    distanceStart: -9,
    distanceEnd: 999,
    truckStart: { x: -99, y: 99, z: NaN },
    truckEnd: { x: 99, y: -99, z: 99 },
    depthOfField: 99,
  });
  assert.deepEqual(boundedOptics, {
    focalLength: 135,
    target: { x: 0, y: -8, z: 8 },
    focus: { x: 0, y: 8, z: -8 },
    distanceStart: 1,
    distanceEnd: 100,
    truckStart: { x: -8, y: 8, z: 0 },
    truckEnd: { x: 8, y: -8, z: 8 },
    depthOfField: 0.6,
  });
  const malformedOptics = normalizeCameraOptics({
    focalLength: '100',
    distanceStart: NaN,
    distanceEnd: Infinity,
    target: { x: '1', y: NaN, z: null },
    truckStart: { x: Infinity },
    truckEnd: false,
    depthOfField: NaN,
  });
  assert.deepEqual(
    malformedOptics,
    normalizeCameraOptics({}),
    'malformed numeric fields cannot enter camera math',
  );
  assert.equal(normalizeCameraOptics({ focalLength: -1, depthOfField: -1 }).focalLength, 35);
  assert.equal(normalizeCameraOptics({ depthOfField: -1 }).depthOfField, 0);
  const inheritedOptics = normalizeCameraOptics({
    target: { x: 0.1325, y: 1.9725, z: -0.358 },
    focus: { y: 2 },
    distanceStart: 4,
    truckStart: { x: -0.12, y: 0.03, z: 0.1 },
    truckEnd: { x: 0.12 },
  });
  assert.equal(inheritedOptics.distanceEnd, 4);
  assert.deepEqual(inheritedOptics.truckEnd, { x: 0.12, y: 0.03, z: 0.1 });
  assert.deepEqual(inheritedOptics.focus, { x: 0.1325, y: 2, z: -0.358 });
  const endOnly = normalizeCameraOptics({ distanceEnd: 6 });
  assert.equal(endOnly.distanceStart, 6);
  assert.equal(endOnly.distanceEnd, 6, 'one-sided physical distances become a stable hold');
  const rawOptics = { ...inheritedOptics, focalLength: 100, distanceEnd: 4.4, depthOfField: 0.3 };
  const opticsProject = normalizeVideoProject({
    ...hardware,
    scenes: [{ ...hardware.scenes[0], cameraOptics: rawOptics }],
  });
  assert.notEqual(opticsProject.scenes[0].cameraOptics, rawOptics);
  assert.notEqual(
    opticsProject.scenes[0].cameraOptics.target,
    rawOptics.target,
    'normalization owns its nested aim coordinates',
  );
  const importedOptics = validateVideoProjectFile({
    ...wrap([]),
    project: { ...hardware, scenes: [{ ...hardware.scenes[0], cameraOptics: boundedOptics }] },
  });
  assert.deepEqual(
    importedOptics.project.scenes[0].cameraOptics,
    boundedOptics,
    'project-file validation preserves bounded physical optics',
  );
  const opticsFile = await createVideoProjectFile(opticsProject, []),
    portableOptics = JSON.parse(await opticsFile.text());
  assert.deepEqual(
    portableOptics.project.scenes[0].cameraOptics,
    opticsProject.scenes[0].cameraOptics,
    'portable JSON includes focal length, macro aim/focus, dolly, truck and softness',
  );
  assert.deepEqual(
    (await readVideoProjectFile(opticsFile)).project,
    opticsProject,
    'all physical shot controls survive a portable round trip',
  );
  for (const absent of [undefined, null, {}, false, [], [null, { progress: NaN }]])
    assert.equal(
      normalizeOpticsPath(absent),
      undefined,
      'invalid or absent optics paths preserve old shot behavior',
    );
  const partialPath = normalizeOpticsPath([
    { progress: 0.6, distance: 35, target: { x: 1, y: 2, z: -0.3 } },
    { progress: 0.2, distance: 4 },
    { progress: 0.2, distance: 5, focalLength: 100 },
    { progress: Infinity },
  ]);
  assert.deepEqual(
    partialPath.map((beat) => beat.progress),
    [0, 0.2, 0.6, 1],
  );
  assert.equal(
    partialPath[0].distance,
    5,
    'missing starting endpoint holds the nearest authored view',
  );
  assert.equal(
    partialPath.at(-1).distance,
    35,
    'missing closing endpoint holds the last authored view',
  );
  assert.equal(partialPath[1].focalLength, 100, 'last duplicate-time optics beat wins');
  assert.deepEqual(
    partialPath[2].focus,
    partialPath[2].target,
    'missing focus follows that beat’s moving local target',
  );
  assert.notEqual(
    partialPath[0].target,
    partialPath[1].target,
    'synthesized endpoint coordinates do not alias editable beats',
  );
  const pathLimits = normalizeOpticsPath([
    {
      progress: -2,
      focalLength: 999,
      distance: 0,
      target: { x: NaN, y: 99, z: -99 },
      focus: { x: 99 },
      truck: { x: 99, y: Infinity, z: -99 },
      depthSoftness: 99,
    },
    { progress: 2, focalLength: 0, distance: Infinity, depthSoftness: -1 },
  ]);
  assert.equal(pathLimits[0].progress, 0);
  assert.equal(pathLimits[1].progress, 1);
  assert.equal(pathLimits[0].distance, 1);
  assert.equal(pathLimits[1].distance, 30);
  assert.equal(pathLimits[0].focalLength, 135);
  assert.equal(pathLimits[1].focalLength, 35);
  assert.deepEqual(pathLimits[0].target, { x: 0, y: 8, z: -8 });
  assert.deepEqual(pathLimits[0].focus, { x: 8, y: 8, z: -8 });
  assert.deepEqual(pathLimits[0].truck, { x: 8, y: 0, z: -8 });
  assert.equal(pathLimits[0].depthSoftness, 0.6);
  assert.equal(pathLimits[1].depthSoftness, 0);
  const limitedPath = normalizeOpticsPath(
    Array.from({ length: 30 }, (_, index) => ({ progress: index / 29, distance: 4 + index })),
  );
  assert.equal(limitedPath.length, 12);
  assert.equal(limitedPath[0].progress, 0);
  assert.equal(limitedPath.at(-1).progress, 1);
  assert.equal(new Set(limitedPath.map((beat) => beat.progress)).size, 12);
  assert.ok(
    limitedPath.every((beat, index) => !index || beat.progress > limitedPath[index - 1].progress),
  );
  const flowProject = normalizeVideoProject({
    ...hardware,
    scenes: [
      {
        ...hardware.scenes[0],
        duration: 10,
        opticsPath: partialPath,
        cameraInterpolation: 'flow',
        transitionDuration: 0.2,
      },
    ],
  });
  assert.equal(flowProject.scenes[0].cameraInterpolation, 'flow');
  assert.deepEqual(flowProject.scenes[0].opticsPath, partialPath);
  assert.deepEqual(
    (await readVideoProjectFile(await createVideoProjectFile(flowProject, []))).project,
    flowProject,
    'continuous optics, interpolation mode and transition duration survive portable export',
  );
  for (const key of ['opticsPath', 'cameraInterpolation', 'transitionDuration'])
    assert.ok(
      normalizeVideoProject(project).scenes.every((scene) => !Object.hasOwn(scene, key)),
      `${key} remains absent in old projects`,
    );
  const normalizedTransitions = normalizeVideoProject({
    ...hardware,
    scenes: [
      { id: 'short', transitionDuration: -1 },
      { id: 'long', transitionDuration: 20 },
      { id: 'bad', transitionDuration: NaN, cameraInterpolation: 'linear' },
      { id: 'rest', cameraInterpolation: 'rest' },
    ],
  }).scenes;
  assert.equal(normalizedTransitions[0].transitionDuration, 0.08);
  assert.equal(normalizedTransitions[1].transitionDuration, 1.2);
  assert.equal(normalizedTransitions[2].transitionDuration, undefined);
  assert.equal(normalizedTransitions[2].cameraInterpolation, undefined);
  assert.equal(normalizedTransitions[3].cameraInterpolation, 'rest');
  assert.equal(
    normalizeVideoProject(project).scenes[0].motionBlur,
    undefined,
    'legacy projects keep crisp camera rendering',
  );
  const withBlur = structuredClone(project);
  withBlur.scenes[0].motionBlur = true;
  assert.equal(
    normalizeVideoProject(withBlur).scenes[0].motionBlur,
    true,
    'natural motion setting survives project normalization',
  );
  withBlur.scenes[0].motionBlur = 'true';
  assert.equal(
    normalizeVideoProject(withBlur).scenes[0].motionBlur,
    undefined,
    'imported blur setting accepts only an explicit boolean',
  );
  const frozenProject = normalizeVideoProject({
    ...hardware,
    scenes: [
      { ...hardware.scenes[0], mediaFrozen: true, mediaStart: 1.25 },
      { ...hardware.scenes[1], motion: 'still' },
    ],
  });
  assert.equal(frozenProject.scenes[0].mediaFrozen, true);
  assert.equal(frozenProject.scenes[0].mediaStart, 1.25);
  assert.ok(
    !Object.hasOwn(frozenProject.scenes[1], 'mediaFrozen'),
    'Still does not implicitly freeze a recording',
  );
  for (const value of [false, undefined, null, 'true', 'false', 1, 0, {}, []]) {
    const scene = normalizeVideoProject({
      ...hardware,
      scenes: [{ ...hardware.scenes[0], mediaFrozen: value }],
    }).scenes[0];
    assert.ok(
      !Object.hasOwn(scene, 'mediaFrozen'),
      'recording hold accepts only exact boolean true',
    );
  }
  const portableFrozen = await readVideoProjectFile(
    await createVideoProjectFile(frozenProject, []),
  );
  assert.equal(portableFrozen.project.scenes[0].mediaFrozen, true);
  assert.equal(portableFrozen.project.scenes[0].mediaStart, 1.25);
  assert.ok(
    !Object.hasOwn(portableFrozen.project.scenes[1], 'mediaFrozen'),
    'portable projects retain explicit frame holds and legacy absence independently',
  );
  assert.ok(
    normalizeVideoProject(project).scenes.every((scene) => !Object.hasOwn(scene, 'mediaFrozen')),
    'old projects continue advancing their source recordings',
  );
  const storyboard = normalizeVideoProject(hardware);
  assert.ok(storyboard.scenes.every((scene) => scene.lightMode === 'directed'));
  for (let index = 0; index < storyboard.scenes.length - 1; index++) {
    const a = storyboard.scenes[index],
      b = storyboard.scenes[index + 1];
    for (const key of ['yaw', 'tilt', 'roll', 'zoom', 'elevation', 'offsetX', 'offsetY'])
      assert.equal(
        a.cameraPath.at(-1)[key],
        b.cameraPath[0][key],
        `default camera ${key} is continuous at shot ${index + 1}`,
      );
    assert.equal(a.lightEnd, b.lightStart);
    assert.equal(a.lightAngleEnd, b.lightAngleStart);
  }
  assert.equal(storyboard.scenes[1].cameraPath[0].yaw, 180);
  assert.equal(storyboard.scenes[1].cameraPath[1].yaw, 180);
  assert.equal(storyboard.scenes[1].cameraPath.at(-2).yaw, 0);
  assert.equal(
    storyboard.scenes[1].cameraPath.at(-1).yaw,
    0,
    'flip holds the front view for reading',
  );
  // A controlled HTMLVideoElement exercises load/seek/abort contracts without
  // pretending to verify browser codec support; native decoding is browser QA.
  let nextDuration = 10;
  class TestVideo extends EventTarget {
    readyState = 0;
    duration = nextDuration;
    videoWidth = 1206;
    videoHeight = 2622;
    seeking = false;
    src = '';
    time = 0;
    hangSeeks = false;
    paused = true;
    pause() {
      this.paused = true;
    }
    load() {
      if (this.src)
        queueMicrotask(() => {
          this.readyState = 2;
          this.dispatchEvent(new Event('loadeddata'));
        });
    }
    removeAttribute(name) {
      if (name === 'src') this.src = '';
    }
    set currentTime(value) {
      this.time = value;
      this.seeking = true;
      if (!this.hangSeeks)
        queueMicrotask(() => {
          this.seeking = false;
          this.dispatchEvent(new Event('seeked'));
        });
    }
    get currentTime() {
      return this.time;
    }
  }
  globalThis.document = {
    createElement: (name) => {
      assert.equal(name, 'video');
      return new TestVideo();
    },
  };
  const recording = await loadVideoAsset(
    Object.assign(new Blob(['recording-bytes'], { type: 'video/mp4' }), { name: 'Screen.mp4' }),
    'recording',
  );
  assert.equal(recording.type, 'video');
  assert.equal(recording.duration, 10);
  assert.equal(recording.media.muted, true);
  assert.equal(recording.width, 1206);
  await seekVideoAsset(recording, 3.25);
  assert.equal(recording.media.currentTime, 3.25);
  await seekVideoAsset(recording, 100);
  assert.equal(recording.media.currentTime, 10 - 1 / 120);
  await seekVideoAsset(recording, -20);
  assert.equal(recording.media.currentTime, 0);
  const interrupted = new AbortController();
  recording.media.hangSeeks = true;
  const seeking = seekVideoAsset(recording, 2, interrupted.signal);
  interrupted.abort();
  await assert.rejects(
    () => seeking,
    (error) => error.name === 'AbortError',
  );
  recording.media.hangSeeks = false;
  const videoProject = structuredClone(project);
  videoProject.scenes[0].mediaId = recording.id;
  const videoFile = await createVideoProjectFile(videoProject, [recording]);
  const restoredVideo = await readVideoProjectFile(videoFile);
  assert.equal(restoredVideo.assets[0].type, 'video');
  assert.equal(restoredVideo.assets[0].duration, 10);
  assert.equal(await restoredVideo.assets[0].blob.text(), 'recording-bytes');
  assert.equal(restoredVideo.assets[0].blob.type, 'video/mp4');
  const webmRaw = {
    ...wrap([
      { id: 'clip', type: 'video', name: 'Clip.webm', data: 'data:video/webm;base64,d2VibQ==' },
    ]),
  };
  assert.equal(validateVideoProjectFile(webmRaw).assets[0].type, 'video');
  assert.throws(
    () =>
      validateVideoProjectFile(
        wrap([{ id: 'clip', type: 'image', data: 'data:video/mp4;base64,YQ==' }]),
      ),
    /inconsistent media metadata/,
  );
  assert.throws(
    () =>
      validateVideoProjectFile(wrap([{ id: 'clip', data: 'data:video/quicktime;base64,YQ==' }])),
    /unsupported media/,
  );
  nextDuration = Infinity;
  await assert.rejects(
    () => loadVideoAsset(new Blob(['x'], { type: 'video/webm' })),
    /no readable duration/,
  );
  nextDuration = 301;
  await assert.rejects(
    () => loadVideoAsset(new Blob(['x'], { type: 'video/mp4' })),
    /shorter than 5 minutes/,
  );
  nextDuration = 10;
  const tooLarge = new Blob(['x'], { type: 'video/mp4' });
  Object.defineProperty(tooLarge, 'size', { value: MAX_VIDEO_RECORDING_BYTES + 1 });
  await assert.rejects(() => loadVideoAsset(tooLarge), /48 MB/);
  disposeVideoAssets([recording, ...restoredVideo.assets]);
  assert.equal(recording.media.src, '');
  console.log(
    'Video project checks passed: scene boundaries, duration clamps, unique IDs, text limits, strict file formats, unsafe asset rejection, missing assets project round-trip, soundtrack validation and embedded-audio round-trip, recording decode/seek/abort contracts, portable-video bytes and cinematic scene transforms, hardware camera ranges/inheritance and portable hardware storyboard, optional lens/macro/dolly/truck validation and portable round trip, bounded motion beats and continuous directed light.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
