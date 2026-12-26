import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import { build } from 'esbuild';

// Exercise the actual Studio handlers without WebGL or a simulated phone.
// React's batched config commit is explicit so the queue must run after it.
const text = await readFile('src/studio.tsx', 'utf8');
const source = ts.createSourceFile(
  'studio.tsx',
  text,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const declarations = new Map();
let effect, secondHalfAction, deviceTabsDisabled;
function visit(node) {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer)
    declarations.set(node.name.text, node.initializer);
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(source) === 'useEffect' &&
    node.arguments[0]
      ?.getText(source)
      .replace(/\s/g, '')
      .includes('consttarget=requestedScreenPose.current')
  )
    effect = node;
  if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
    const attributes = node.attributes.properties;
    const className = attributes.find(
      (a) => ts.isJsxAttribute(a) && a.name.getText(source) === 'className',
    );
    const click = attributes.find(
      (a) => ts.isJsxAttribute(a) && a.name.getText(source) === 'onClick',
    );
    if (className?.initializer?.getText(source) === '"second-screen"')
      secondHalfAction = click?.initializer.expression;
    if (click?.initializer?.getText(source).replace(/\s/g, '') === '{()=>selectDevice(d)}')
      deviceTabsDisabled = attributes
        .find((a) => ts.isJsxAttribute(a) && a.name.getText(source) === 'disabled')
        ?.initializer?.getText(source);
  }
  ts.forEachChild(node, visit);
}
visit(source);
assert.ok(effect && secondHalfAction, 'actual queue effect and second-half action are present');
assert.match(
  effect.arguments[1].getText(source),
  /screenPoseRequest/,
  'same-ID requests must trigger the queue effect',
);
assert.equal(deviceTabsDisabled, '{mediaBusy}', 'device tabs expose the decoding guard');

const temporary = await mkdtemp(join(tmpdir(), 'forma-screen-pose-'));
try {
  const output = join(temporary, 'project.mjs');
  await build({
    entryPoints: ['src/project-state.ts'],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent',
  });
  const { validatedConfig, resetDefaultScreenFraming } = await import(pathToFileURL(output).href);
  const baseline = validatedConfig({
    device: 'duo',
    motion: 'still',
    foldAngle: 92,
    fit: 'contain',
    crop: { x: 10, y: 20, zoom: 2 },
    coverFit: 'contain',
    coverCrop: { x: 20, y: 30, zoom: 2 },
    secondaryFit: 'contain',
    secondaryCrop: { x: 30, y: 40, zoom: 2 },
  });
  const poses = [],
    messages = [],
    uploads = [];
  let pendingConfig = null,
    observedVersion = 0;
  const history = { past: ['existing history'], future: ['existing redo'] };
  const state = {
    primary: 'first',
    secondary: 'second',
    cover: 'outside',
    target: 'primary',
    version: 0,
    assets: [],
    mediaBusy: false,
  };
  const context = vm.createContext({
    isSupportedScreenType: (mime) => mime === 'image/png',
    console,
    crypto: { randomUUID },
    useCallback: (fn) => fn,
    configRef: { current: structuredClone(baseline) },
    config: structuredClone(baseline),
    loadedRef: { current: true },
    loaded: true,
    exporting: { current: false },
    mediaBusyRef: { current: false },
    pendingAssets: { current: 0 },
    assetsRef: { current: [] },
    liveRef: { current: null },
    requestedScreenPose: { current: null },
    history: { current: history },
    activeTarget: 'primary',
    resetDefaultScreenFraming,
    MAX_ASSETS: 12,
    MAX_MEDIA_BYTES: 180 * 1024 * 1024,
    setScreenPoseRequest: (fn) => {
      state.version = fn(state.version);
    },
    setScreenTarget: (value) => {
      state.target = value;
    },
    setPrimary: (value) => {
      state.primary = value;
    },
    setSecondary: (value) => {
      state.secondary = value;
    },
    setCover: (value) => {
      state.cover = value;
    },
    setAssets: (value) => {
      state.assets = value;
    },
    setMediaBusy: (value) => {
      state.mediaBusy = value;
    },
    setTab: () => {},
    setPanelOpen: () => {},
    setModal: () => {},
    setPlaying: () => {},
    tell: (message) => messages.push(message),
    disposeAsset: () => {},
    loadAsset: async (stored) => stored,
    stopLive: () => {
      context.liveRef.current = null;
    },
    setLive: (value) => {
      context.liveRef.current = value;
    },
    setLiveBusy: () => {},
    setLiveError: () => {},
    liveBusy: false,
    liveAttempt: { current: 0 },
    patch: (changes) => {
      pendingConfig = { ...(pendingConfig ?? context.configRef.current), ...changes };
    },
    moveFold: (angle) => {
      poses.push({ angle, config: structuredClone(context.configRef.current) });
      context.configRef.current = {
        ...context.configRef.current,
        motion: 'still',
        foldAngle: angle,
      };
    },
    upload: (target) => uploads.push(target),
  });
  const install = (name, node) => {
    const code = ts.transpileModule(`globalThis.${name} = ${node.getText(source)};`, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText;
    vm.runInContext(code, context);
  };
  for (const name of [
    'requestScreenPose',
    'selectScreenTarget',
    'selectDevice',
    'assignScreen',
    'restoreDemo',
    'addFiles',
    'connectLive',
  ])
    install(name, declarations.get(name));
  install('consumePose', effect.arguments[0]);
  install('addSecondHalf', secondHalfAction);
  const commit = () => {
    if (pendingConfig) {
      context.configRef.current = pendingConfig;
      context.config = pendingConfig;
      pendingConfig = null;
    }
    if (state.version !== observedVersion) {
      observedVersion = state.version;
      context.consumePose();
    }
  };

  // Cover restoration during a fold must reset framing before retargeting.
  context.activeTarget = 'cover';
  context.restoreDemo('cover', 'launcher');
  assert.equal(poses.length, 0, 'pose waits until source/framing commit');
  commit();
  assert.equal(poses.at(-1).angle, 0);
  assert.equal(poses.at(-1).config.coverFit, 'cover');
  assert.deepEqual(poses.at(-1).config.coverCrop, { x: 50, y: 50, zoom: 1 });
  assert.equal(poses.at(-1).config.duoTheme, 'launcher');
  assert.equal(state.cover, null);
  assert.equal(state.primary, 'first');
  assert.equal(state.secondary, 'second');
  context.configRef.current.foldAngle = 70;
  context.restoreDemo('cover');
  commit();
  assert.equal(poses.at(-1).angle, 0, 'restoring an already-default source still retargets');

  // Reusing the selected library image still reveals the edited display.
  context.assignScreen('outside');
  commit();
  context.configRef.current.foldAngle = 180;
  const beforeSame = state.version;
  context.assignScreen('outside');
  commit();
  assert.ok(state.version > beforeSame);
  assert.equal(poses.at(-1).angle, 0);
  assert.equal(state.primary, 'first');
  assert.equal(state.secondary, 'second');

  // Rapid target changes collapse to the most recent endpoint; media stays put.
  const count = poses.length;
  context.selectScreenTarget('cover');
  context.selectScreenTarget('primary');
  commit();
  assert.equal(poses.length, count + 1);
  assert.equal(poses.at(-1).angle, 180);
  assert.equal(state.target, 'primary');
  assert.equal(context.requestedScreenPose.current, null);
  assert.equal(state.cover, 'outside');
  assert.equal(state.primary, 'first');
  assert.equal(state.secondary, 'second');

  // Cancelling the file picker still leaves the second half visible for editing.
  context.configRef.current.foldAngle = 0;
  context.addSecondHalf();
  commit();
  assert.equal(uploads.at(-1), 'secondary');
  assert.equal(state.target, 'secondary');
  assert.equal(poses.at(-1).angle, 180);

  // During async decoding, switching devices cannot redirect a Cover import.
  let finishDecode;
  context.loadAsset = (stored) =>
    new Promise((resolve) => {
      finishDecode = () => resolve({ ...stored, width: 774, height: 1125, media: {} });
    });
  const importing = context.addFiles(
    [{ name: 'cover.png', type: 'image/png', size: 100 }],
    'cover',
  );
  assert.equal(context.mediaBusyRef.current, true);
  assert.equal(state.mediaBusy, true);
  context.selectDevice('iphone');
  assert.equal(context.configRef.current.device, 'duo');
  assert.equal(pendingConfig, null);
  finishDecode();
  await importing;
  commit();
  assert.equal(state.target, 'cover');
  assert.equal(poses.at(-1).angle, 0);
  assert.equal(state.cover, state.assets[0].id);
  assert.equal(state.primary, 'first');
  assert.equal(state.secondary, 'second');
  assert.equal(context.mediaBusyRef.current, false);
  assert.equal(state.mediaBusy, false);

  // A stale target from a project/undo transition is safely visible on non-Duo.
  context.configRef.current.device = 'iphone';
  context.loadAsset = async (stored) => ({ ...stored, width: 1206, height: 2622, media: {} });
  const previousCover = state.cover;
  await context.addFiles([{ name: 'portrait.png', type: 'image/png', size: 100 }], 'cover');
  commit();
  assert.equal(state.target, 'primary');
  assert.equal(state.primary, state.assets.at(-1).id);
  assert.equal(state.cover, previousCover);

  // A successful live connection selects the inside after its source commits.
  context.configRef.current.device = 'duo';
  context.configRef.current.foldAngle = 0;
  const track = { label: 'Test source', addEventListener: () => {}, stop: () => {} };
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const video = {
    muted: false,
    playsInline: false,
    srcObject: null,
    videoWidth: 1206,
    videoHeight: 2622,
    play: async () => {},
  };
  context.navigator = { mediaDevices: { getDisplayMedia: async () => stream } };
  context.document = { createElement: () => video };
  context.timed = (promise) => promise;
  await context.connectLive();
  commit();
  assert.equal(state.target, 'primary');
  assert.equal(poses.at(-1).angle, 180);
  assert.equal(context.liveRef.current.video, video);
  assert.equal(state.cover, previousCover);
  assert.deepEqual(
    history,
    { past: ['existing history'], future: ['existing redo'] },
    'source routing never clears existing undo/redo',
  );
  console.log(
    'Screen pose: repeated default/library requests, batched and rapid selection, cancelled second-half picker, decode guard, stale targets and live routing passed.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
