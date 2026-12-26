import assert from 'node:assert/strict';
const { roundGeometry } = await import(process.env.FORMA_ENGINE_MODULE);

// Actual thin parts and half panes need to fit their requested envelope. A
// bevel wider than the part used to build negative-width shape paths here.
const cases = [
  { name: 'thin side rail', size: [0.018, 0.6, 0.039], radius: 0.009 },
  { name: 'short antenna rail', size: [0.014, 0.11, 0.075], radius: 0.006 },
  { name: 'button', size: [0.027, 0.29, 0.09], radius: 0.012 },
  { name: 'microphone slot', size: [0.48, 0.018, 0.008], radius: 0.008 },
  { name: 'large bezel radius on a tiny part', size: [0.01, 0.04, 0.2], radius: 0.001 },
  { name: 'left folding pane', size: [2.76, 3.95, 0.174], radius: 0.5, outerSide: 'left' },
  { name: 'right folding pane', size: [2.76, 3.95, 0.174], radius: 0.5, outerSide: 'right' },
  { name: 'thin cover glass', size: [2.6, 3.75, 0.018], radius: 0.4, outerSide: 'right' },
];
for (const { name, size, radius, outerSide } of cases) {
  const geometry = roundGeometry(...size, radius, 0.025, outerSide);
  try {
    const position = geometry.getAttribute('position'),
      normal = geometry.getAttribute('normal');
    assert.ok(position.count > 12 && normal.count === position.count, `${name}: complete geometry`);
    for (const attribute of [position, normal])
      for (const component of attribute.array)
        assert.ok(Number.isFinite(component), `${name}: finite vertices and normals`);
    geometry.computeBoundingBox();
    const minimum = geometry.boundingBox.min,
      maximum = geometry.boundingBox.max;
    for (const [i, axis] of ['x', 'y', 'z'].entries()) {
      const extent = maximum[axis] - minimum[axis],
        tolerance = Math.max(1e-6, size[i] * 1e-5);
      assert.ok(extent > 0, `${name}: positive ${axis} extent`);
      assert.ok(
        minimum[axis] >= -size[i] / 2 - tolerance && maximum[axis] <= size[i] / 2 + tolerance,
        `${name}: bevel must stay inside the requested ${axis} envelope (${minimum[axis]}…${maximum[axis]})`,
      );
      assert.ok(
        extent >= size[i] * 0.98,
        `${name}: geometry must fill the requested ${axis} envelope`,
      );
    }
  } finally {
    geometry.dispose();
  }
}
console.log(
  'Hardware geometry: thin rails/buttons and asymmetric folding panes retain finite surfaces and bounded physical envelopes.',
);
