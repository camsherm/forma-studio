import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const temporary = await mkdtemp(join(tmpdir(), 'forma-screen-guidance-'));

function svgDimensions(data) {
  const match = data.toString().match(/^<svg[^>]*width="(\d+)" height="(\d+)"/);
  assert.ok(match, 'bundled SVG declares intrinsic pixel dimensions');
  return { width: Number(match[1]), height: Number(match[2]) };
}

try {
  const output = join(temporary, 'guidance.mjs');
  await build({
    entryPoints: ['src/screen-guidance.tsx'],
    outfile: output,
    bundle: true,
    platform: 'node',
    format: 'esm',
    jsx: 'automatic',
    logLevel: 'silent',
    mainFields: ['module', 'main'],
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'shared-react',
        setup(build) {
          build.onResolve({ filter: /^react(?:\/.*)?$/ }, (args) => ({
            path: require.resolve(args.path),
            external: true,
          }));
        },
      },
    ],
  });
  const { getScreenGuidance, ScreenGuidance } = await import(pathToFileURL(output).href);
  for (const [device, target] of [
    ['iphone', 'primary'],
    ['duo', 'primary'],
    ['duo', 'cover'],
    ['duo', 'secondary'],
    ['ipad', 'primary'],
    ['mac', 'primary'],
    ['watch', 'primary'],
  ]) {
    const guide = getScreenGuidance(device, target);
    const source = await readFile(join('public', guide.sourceAsset));
    const actual = svgDimensions(source);
    assert.deepEqual(
      actual,
      { width: guide.sourceWidth, height: guide.sourceHeight },
      `${device}/${target}: advertised source example matches the bundled image`,
    );
    assert.equal(guide.height, actual.height);
    assert.equal(guide.width, target === 'secondary' ? actual.width / 2 : actual.width);
    const markup = renderToStaticMarkup(createElement(ScreenGuidance, { device, target }));
    assert.match(markup, /^<details class="screen-guidance">/);
    assert.doesNotMatch(markup, /<details[^>]*\sopen(?:=|\s|>)/, 'guide is collapsed by default');
    assert.match(markup, /<summary>/, 'native summary is keyboard accessible');
    assert.match(markup, /Screen guide/);
    assert.match(markup, new RegExp(`${guide.width} × ${guide.height}`));
    assert.ok(markup.includes(guide.title));
    assert.match(markup, /Example canvas/);
    assert.match(markup, /not a required export size/);
    assert.match(markup, /Fill screen/);
    assert.match(markup, /Fit inside/);
  }
  const inside = getScreenGuidance('duo', 'primary');
  const cover = getScreenGuidance('duo', 'cover');
  const half = getScreenGuidance('duo', 'secondary');
  assert.notEqual(
    inside.sourceAsset,
    cover.sourceAsset,
    'inside and cover have distinct verified example assets',
  );
  assert.equal(
    inside.width,
    half.width * 2,
    'separate inner half is derived from the continuous inside canvas',
  );
  assert.match(inside.framing, /each design at 800 × 1125/);
  assert.match(cover.preparation, /outside display/);
  assert.match(cover.framing, /inside design stays separate/);
  assert.match(half.preparation, /independent/);
  for (const device of ['iphone', 'ipad', 'mac', 'watch']) {
    assert.equal(getScreenGuidance(device, 'cover').target, 'primary');
    assert.equal(getScreenGuidance(device, 'secondary').target, 'primary');
  }
  const ipad = getScreenGuidance('ipad');
  assert.deepEqual(ipad.alternate, { width: ipad.height, height: ipad.width });
  assert.match(ipad.preparation, /turns to follow your uploaded image/);
  assert.match(
    renderToStaticMarkup(createElement(ScreenGuidance, { device: 'ipad' })),
    /Landscape example: 2752 × 2064/,
  );
  console.log(
    'Screen guidance: all bundled example dimensions, separate Duo displays, iPad orientations and collapsed accessible guide passed.',
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
