import * as THREE from 'three';

/** Continuous superellipse loft gives a pebble-like case instead of stacked slabs. */
export function superellipseLoft(
  width: number,
  height: number,
  profile: readonly { z: number; scale: number }[],
  exponent = 4.4,
  segments = 96,
) {
  const positions: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  for (let ring = 0; ring < profile.length; ring++)
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2,
        c = Math.cos(a),
        s = Math.sin(a),
        p = profile[ring];
      positions.push(
        ((Math.sign(c) * Math.pow(Math.abs(c), 2 / exponent) * width) / 2) * p.scale,
        ((Math.sign(s) * Math.pow(Math.abs(s), 2 / exponent) * height) / 2) * p.scale,
        p.z,
      );
      uvs.push(i / segments, ring / (profile.length - 1));
    }
  for (let ring = 0; ring < profile.length - 1; ring++)
    for (let i = 0; i < segments; i++) {
      const a = ring * segments + i,
        b = ring * segments + ((i + 1) % segments),
        c = b + segments,
        d = a + segments;
      indices.push(a, b, d, b, c, d);
    }
  for (const [ring, flip] of [
    [0, true],
    [profile.length - 1, false],
  ] as const) {
    const center = positions.length / 3;
    positions.push(0, 0, profile[ring].z);
    uvs.push(0.5, 0.5);
    for (let i = 0; i < segments; i++) {
      const a = ring * segments + i,
        b = ring * segments + ((i + 1) % segments);
      if (flip) indices.push(center, b, a);
      else indices.push(center, a, b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function curvedWatchDisplay(width: number, height: number, curve = 0.055, exponent = 4.6) {
  const segments = 96,
    rings = 16,
    positions: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  for (let ring = 0; ring <= rings; ring++)
    for (let i = 0; i < segments; i++) {
      const r = ring / rings,
        a = (i / segments) * Math.PI * 2,
        c = Math.cos(a),
        s = Math.sin(a);
      const x = ((Math.sign(c) * Math.pow(Math.abs(c), 2 / exponent) * width) / 2) * r,
        y = ((Math.sign(s) * Math.pow(Math.abs(s), 2 / exponent) * height) / 2) * r;
      positions.push(x, y, curve * (1 - Math.pow(r, 8)));
      uvs.push(x / width + 0.5, y / height + 0.5);
    }
  for (let ring = 0; ring < rings; ring++)
    for (let i = 0; i < segments; i++) {
      const a = ring * segments + i,
        b = ring * segments + ((i + 1) % segments),
        c = b + segments,
        d = a + segments;
      indices.push(a, d, b, b, d, c);
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** A continuous oval sport band, with rounded cross-section and an open front at the case. */
export function sportBandGeometry(width = 1.82, thickness = 0.15) {
  const segments = 144,
    cross = 16,
    positions: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = 0.65 + ((Math.PI * 2 - 1.3) * i) / segments;
    const centerY = 2.72 * Math.sin(a),
      centerZ = -1.13 + 1.13 * Math.cos(a);
    const normal = new THREE.Vector2(1.13 * Math.sin(a), 2.72 * Math.cos(a)).normalize();
    const taper = 1 - 0.045 * Math.pow(Math.sin(a), 2);
    for (let j = 0; j < cross; j++) {
      const b = (j / cross) * Math.PI * 2,
        c = Math.cos(b),
        s = Math.sin(b);
      const x = (width / 2) * taper * Math.sign(c) * Math.pow(Math.abs(c), 1 / 3),
        offset = (thickness / 2) * Math.sign(s) * Math.pow(Math.abs(s), 1 / 3);
      positions.push(x, centerY + normal.x * offset, centerZ + normal.y * offset);
      uvs.push(j / cross, i / segments);
    }
  }
  for (let i = 0; i < segments; i++)
    for (let j = 0; j < cross; j++) {
      const a = i * cross + j,
        b = i * cross + ((j + 1) % cross),
        c = b + cross,
        d = a + cross;
      indices.push(a, d, b, b, d, c);
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export function knurledCrownGeometry(radius = 0.19, length = 0.16, teeth = 48) {
  const segments = teeth * 4,
    positions: number[] = [],
    indices: number[] = [],
    uvs: number[] = [];
  for (const x of [-length / 2, length / 2])
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2,
        r = radius * (1 + 0.035 * Math.cos(a * teeth));
      positions.push(x, r * Math.cos(a), r * Math.sin(a));
      uvs.push(i / segments, x < 0 ? 0 : 1);
    }
  for (let i = 0; i < segments; i++) {
    const a = i,
      b = (i + 1) % segments,
      c = b + segments,
      d = a + segments;
    indices.push(a, b, d, b, c, d);
  }
  for (const [ring, flip] of [
    [0, true],
    [1, false],
  ] as const) {
    const center = positions.length / 3;
    positions.push(ring === 0 ? -length / 2 : length / 2, 0, 0);
    uvs.push(0.5, 0.5);
    for (let i = 0; i < segments; i++) {
      const a = ring * segments + i,
        b = ring * segments + ((i + 1) % segments);
      if (flip) indices.push(center, b, a);
      else indices.push(center, a, b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export interface KeyboardKey {
  x: number;
  y: number;
  width: number;
  height: number;
  legend: string;
  round?: boolean;
}
export function macKeyboardLayout(): KeyboardKey[] {
  const rows: readonly (readonly [string, number])[][] = [
    [
      ['esc', 1],
      ['F1', 1],
      ['F2', 1],
      ['F3', 1],
      ['F4', 1],
      ['F5', 1],
      ['F6', 1],
      ['F7', 1],
      ['F8', 1],
      ['F9', 1],
      ['F10', 1],
      ['F11', 1],
      ['F12', 1],
      ['◉', 2],
    ],
    [
      ['`', 1],
      ['1', 1],
      ['2', 1],
      ['3', 1],
      ['4', 1],
      ['5', 1],
      ['6', 1],
      ['7', 1],
      ['8', 1],
      ['9', 1],
      ['0', 1],
      ['−', 1],
      ['=', 1],
      ['delete', 2],
    ],
    [
      ['tab', 1.5],
      ['Q', 1],
      ['W', 1],
      ['E', 1],
      ['R', 1],
      ['T', 1],
      ['Y', 1],
      ['U', 1],
      ['I', 1],
      ['O', 1],
      ['P', 1],
      ['[', 1],
      [']', 1],
      ['\\', 1.5],
    ],
    [
      ['caps', 1.75],
      ['A', 1],
      ['S', 1],
      ['D', 1],
      ['F', 1],
      ['G', 1],
      ['H', 1],
      ['J', 1],
      ['K', 1],
      ['L', 1],
      [';', 1],
      ["'", 1],
      ['return', 2.25],
    ],
    [
      ['shift', 2.25],
      ['Z', 1],
      ['X', 1],
      ['C', 1],
      ['V', 1],
      ['B', 1],
      ['N', 1],
      ['M', 1],
      [',', 1],
      ['.', 1],
      ['/', 1],
      ['shift', 2.75],
    ],
    [
      ['fn', 1],
      ['⌃', 1],
      ['⌥', 1],
      ['⌘', 1.5],
      ['', 5],
      ['⌘', 1.5],
      ['⌥', 1],
      ['←', 1],
      ['↑', 1],
      ['→', 1],
    ],
  ];
  const unit = 0.405,
    gap = 0.035,
    keys: KeyboardKey[] = [];
  rows.forEach((row, r) => {
    let cursor = (-15 * unit) / 2;
    for (const [legend, units] of row) {
      keys.push({
        x: cursor + (units * unit) / 2,
        y: 1.76 - r * 0.355,
        width: units * unit - gap,
        height: r === 0 ? 0.275 : 0.31,
        legend,
        round: legend === '◉',
      });
      cursor += units * unit;
    }
  });
  const up = keys.find((key) => key.legend === '↑')!;
  up.height = 0.135;
  up.y += 0.085;
  keys.push({ ...up, y: up.y - 0.17, legend: '↓' });
  for (const key of keys)
    if (key.legend === '←' || key.legend === '→') {
      key.height = 0.135;
      key.y -= 0.085;
    }
  return keys;
}

export function ipadSourceOrientation(
  width: number,
  height: number,
  landscape: { width: number; height: number },
) {
  const portrait =
    Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 && width < height;
  return {
    portrait,
    screenRotation: (portrait ? 3 : 0) as 0 | 3,
    rotationZ: portrait ? -Math.PI / 2 : 0,
    dimensions: portrait ? { width: landscape.height, height: landscape.width } : { ...landscape },
  };
}
