import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const manifest = JSON.parse(readFileSync('public/fonts/font-manifest.json', 'utf8'));
for (const family of Object.values(manifest)) {
  for (const { path, sha256 } of family.files) {
    const bytes = readFileSync('public/fonts/' + path);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, path);
  }
}
const local = readdirSync('public', { recursive: true });
for (const path of local) {
  if (path.endsWith('.svg')) {
    const markup = readFileSync('public/' + path, 'utf8');
    assert.doesNotMatch(markup, /<(?:script|foreignObject|image)\b|\b(?:href|src|onload|onerror)\s*=/i, path);
  }
}
for (const family of ['Geist', 'GeistMono', 'Newsreader']) {
  assert.match(readFileSync('public/fonts/' + family + '-OFL.txt', 'utf8'), /OPEN FONT LICENSE/i);
}
for (const name of ['iphone', 'ipad', 'mac', 'watch', 'duo-live-poster', 'product-still']) {
  const image = readFileSync('public/showcase/' + name + '.webp');
  assert.equal(image.toString('ascii', 8, 12), 'WEBP');
}
console.log('Checked font digests and licenses, local vector artwork and showcase images.');
