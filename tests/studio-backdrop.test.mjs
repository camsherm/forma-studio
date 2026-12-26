import assert from 'node:assert/strict';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: ['src/studio-backdrop.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  logLevel: 'warning',
});
const { studioBackdrop } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString('base64')}`
);

// An independent WCAG sRGB calculation validates the displayed CSS colors,
// including rounded gradient stops, rather than the helper's internal colors.
const luminance = (hex) => {
  const values = hex
    .slice(1)
    .match(/../g)
    .map((value) => parseInt(value, 16) / 255)
    .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
};
const contrast = (foreground, background) => {
  const a = luminance(foreground),
    b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};
const colors = [
  '#202020',
  '#f0f0f2',
  '#e9e5df',
  '#dce5e9',
  '#dce3da',
  '#e2dfee',
  '#7c7c7c',
  '#c5c5c5',
  '#ff0000',
  '#00ff00',
  '#0000ff',
  '#ff00ff',
];
for (let gray = 0; gray <= 255; gray++)
  colors.push('#' + gray.toString(16).padStart(2, '0').repeat(3));
for (let red = 0; red <= 255; red += 17)
  for (let green = 0; green <= 255; green += 17)
    for (let blue = 0; blue <= 255; blue += 17)
      colors.push(
        '#' + [red, green, blue].map((value) => value.toString(16).padStart(2, '0')).join(''),
      );
for (const background of colors) {
  const solid = studioBackdrop({ background, backgroundStyle: 'solid' });
  assert.equal(solid.background, background);
  assert.equal(solid.caption, solid.content);
  assert.equal(solid.hint, solid.content);
  for (const foreground of [solid.caption, solid.content, solid.hint])
    assert.ok(
      contrast(foreground, background) >= 4.5,
      `${foreground} over ${background} must retain small-text contrast`,
    );
  const gradient = studioBackdrop({ background, backgroundStyle: 'gradient' });
  const stops = gradient.background.match(/#[\da-f]{6}/gi);
  assert.equal(stops.length, 3);
  assert.equal(stops[1], background);
  assert.ok(contrast(gradient.caption, stops[0]) >= 4.5, `top caption over ${background} gradient`);
  assert.ok(
    contrast(gradient.content, stops[1]) >= 4.5,
    `center content over ${background} gradient`,
  );
  assert.ok(contrast(gradient.hint, stops[2]) >= 4.5, `bottom hint over ${background} gradient`);
  assert.equal(
    gradient.content,
    solid.content,
    'centered loading/error text follows the base, not the brighter top',
  );
}
assert.equal(
  studioBackdrop({ background: '#202020', backgroundStyle: 'solid' }).caption,
  '#aaa9a2',
  'accepted neutral palette remains muted',
);
assert.equal(
  studioBackdrop({ background: '#f0f0f2', backgroundStyle: 'solid' }).caption,
  '#555650',
  'accepted light palette remains muted',
);
console.log(
  'Studio backdrop: solid/gradient text contrast, rounded CSS stops, centered overlay color and preserved neutral palette passed.',
);
