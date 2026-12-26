import assert from 'node:assert/strict';
const { ScreenBlur } = await import(process.env.FORMA_SCREEN_BLUR_MODULE);
const filter = new ScreenBlur(),
  original = { name: 'original output' },
  source = { name: 'source' };
let target = original;
const passes = [];
const renderer = {
  getRenderTarget: () => target,
  setRenderTarget: (value) => {
    target = value;
  },
  render(scene) {
    const u = scene.children[0].material.uniforms;
    passes.push({
      target,
      decode: u.decodeVideo.value,
      direction: [u.direction.value.x, u.direction.value.y],
    });
  },
};
const texture = filter.texture(renderer, source, 1.5, 1, true);
assert.equal(passes.length, 3);
assert.equal(target, original, 'render target must be restored for scene/export rendering');
assert.deepEqual(
  passes.map((p) => p.decode),
  [true, false, false],
  'video is decoded exactly once before linear-light filtering',
);
assert.equal(passes[0].target.width, 384);
assert.equal(passes[0].target.height, 256);
assert.equal(
  filter.texture(renderer, source, 1.5, 0.5, true),
  texture,
  'reuse render targets across animation frames',
);
assert.equal(filter.targets.size, 1);
renderer.render = () => {
  throw new Error('GPU unavailable');
};
assert.throws(() => filter.texture(renderer, source, 1.5, 0.5, false), /GPU unavailable/);
assert.equal(target, original, 'failed blur must also restore the output target');
let disposed = 0;
for (const entry of filter.targets.values())
  for (const rt of Object.values(entry)) rt.addEventListener('dispose', () => disposed++);
filter.dispose();
assert.equal(disposed, 3);
assert.equal(filter.targets.size, 0);
console.log(
  'Screen blur: linear-light passes, bounded target reuse, failure restoration and disposal passed.',
);
