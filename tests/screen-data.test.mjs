import assert from 'node:assert/strict';
import { build } from 'esbuild';
const result = await build({
  entryPoints: ['src/screen-data.ts'],
  bundle: true,
  format: 'esm',
  write: false,
});
const { isScreenDataURL, decodeScreenData } = await import(
  'data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64')
);
for (const type of ['image/jpeg', 'image/png', 'image/webp', 'video/webm', 'video/mp4']) {
  const blob = decodeScreenData('data:' + type + ';base64,AQID');
  assert.equal(blob.type, type);
  assert.equal(blob.size, 3);
}
for (const value of [
  'https://example.org/a.png',
  'file:///tmp/photo',
  'data:image/svg+xml;base64,AQID',
  'data:image/png;base64,x',
  'data:text/html;base64,AQID',
  'data:image/png;base64,!!==',
]) {
  assert.equal(isScreenDataURL(value), false);
  assert.throws(() => decodeScreenData(value));
}
console.log('Project media parser accepts only inline raster images and video.');
