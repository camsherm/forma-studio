import { build } from 'esbuild';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temporary = await mkdtemp(join(tmpdir(), 'forma-studio-tests-'));

try {
  const exporter = join(temporary, 'exporter.mjs');
  await build({
    entryPoints: [join(root, 'src', 'exporter.ts')],
    outfile: exporter,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const motion = join(temporary, 'duo-motion.mjs');
  await build({
    entryPoints: [join(root, 'src', 'duo-motion.ts')],
    outfile: motion,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const scene = join(temporary, 'scene-motion.mjs');
  await build({
    entryPoints: [join(root, 'src', 'scene-motion.ts')],
    outfile: scene,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const project = join(temporary, 'project-state.mjs');
  await build({
    entryPoints: [join(root, 'src', 'project-state.ts')],
    outfile: project,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const screenBlur = join(temporary, 'screen-blur.mjs');
  await build({
    entryPoints: [join(root, 'src', 'screen-blur.ts')],
    outfile: screenBlur,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const engine = join(temporary, 'engine.mjs');
  await build({
    entryPoints: [join(root, 'src', 'engine.ts')],
    outfile: engine,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
  });
  const tests = (await readdir(join(root, 'tests')))
    .filter((file) => file.endsWith('.test.mjs'))
    .sort();
  for (const test of tests) {
    const result = spawnSync(
      process.execPath,
      ['--unhandled-rejections=strict', join(root, 'tests', test)],
      {
        cwd: root,
        env: {
          ...process.env,
          FORMA_PROJECT_MODULE: pathToFileURL(project).href,
          FORMA_EXPORTER_MODULE: pathToFileURL(exporter).href,
          FORMA_MOTION_MODULE: pathToFileURL(motion).href,
          FORMA_SCENE_MODULE: pathToFileURL(scene).href,
          FORMA_ENGINE_MODULE: pathToFileURL(engine).href,
          FORMA_SCREEN_BLUR_MODULE: pathToFileURL(screenBlur).href,
        },
        stdio: 'inherit',
        timeout: 30_000,
      },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${test} failed (${result.signal ?? result.status}).`);
  }
  console.log('Passed all ' + tests.length + ' regression suites.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await rm(temporary, { recursive: true, force: true });
}
