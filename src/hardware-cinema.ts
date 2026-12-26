import * as THREE from 'three';
import type { CinemaLighting } from './types';
import type { LightingRig } from './lighting';

const finite = (value: number, fallback = 0) => (Number.isFinite(value) ? value : fallback);
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function normalizeCameraOffset(value?: { x: number; y: number }): { x: number; y: number } {
  return {
    x: clamp(finite(value?.x ?? 0), -0.75, 0.75),
    y: clamp(finite(value?.y ?? 0), -0.75, 0.75),
  };
}
export const normalizeCinemaIntensity = (value?: number): number =>
  clamp(finite(value ?? 1, 1), 0, 1.5);
export const normalizeCinemaLightAngle = (value?: number): number =>
  clamp(finite(value ?? 0), -180, 180);

export interface HardwareCinemaFixture {
  name: string;
  width: number;
  height: number;
  position: readonly [number, number, number];
  radiance: readonly [number, number, number];
  roll: number;
  area?: 'key' | 'fill' | 'rim';
}
/** One physical layout feeds both the photographic room and finite LTC lights. */
export const HARDWARE_CINEMA_FIXTURES: readonly HardwareCinemaFixture[] = [
  {
    name: 'key diffusion',
    width: 3.5,
    height: 8.4,
    position: [-6.4, 3.1, 7.4],
    radiance: [12.8, 12.4, 11.8],
    roll: -0.12,
    area: 'key',
  },
  {
    name: 'right strip',
    width: 0.48,
    height: 9.2,
    position: [6.8, 0.8, 3.6],
    radiance: [7.2, 7.6, 8.4],
    roll: 0.08,
    area: 'fill',
  },
  {
    name: 'overhead silk',
    width: 5.8,
    height: 2.6,
    position: [-1.8, 8.2, -0.8],
    radiance: [7.5, 7.7, 8],
    roll: 0.22,
  },
  {
    name: 'rear edge',
    width: 1.5,
    height: 7.2,
    position: [-4.8, 1.6, -7.2],
    radiance: [12, 12.5, 13.3],
    roll: -0.09,
    area: 'rim',
  },
  {
    name: 'optical return',
    width: 1.15,
    height: 2.8,
    position: [4.8, -1.4, -6.4],
    radiance: [3, 2.8, 2.6],
    roll: 0.31,
  },
  {
    name: 'low bounce',
    width: 4.2,
    height: 0.8,
    position: [0.8, -6.2, 4.8],
    radiance: [0.9, 0.94, 1],
    roll: 0,
  },
];

/** The static environment is generated once. Time moves only its orientation and
 * ordinary scene lights, so preview scrubbing and offline exports agree exactly. */
export function hardwareCinemaRig(
  mode: CinemaLighting,
  time: number,
  duration: number,
  direction = 0,
  controls: { intensity?: number; angle?: number } = {},
): LightingRig & { environmentRotation: number } {
  const dark = mode === 'dark',
    progress = clamp(finite(time) / Math.max(1, finite(duration, 1)), 0, 1);
  const ease = progress * progress * (3 - 2 * progress);
  const angle =
    ((clamp(finite(direction), -180, 180) + normalizeCinemaLightAngle(controls.angle)) * Math.PI) /
      180 +
    (ease - 0.5) * 0.34;
  const intensity = normalizeCinemaIntensity(controls.intensity);
  const rig: LightingRig & { environmentRotation: number } = {
    exposure: 1.04,
    environmentIntensity: dark ? 0.78 : 1,
    environmentRotation: angle,
    hemi: { sky: '#f3f5f8', ground: '#15181d', intensity: dark ? 0.12 : 0.55 },
    // Direct light and its photographed reflection occupy the same direction.
    // Broad PMREM fixtures carry the metal highlights; lower direct gains avoid
    // an additional point-like glitter lobe on each tiny normal-map sample.
    key: { color: '#fffaf4', intensity: dark ? 1.45 : 1.65, position: [-6.4, 3.1, 7.4] },
    fill: { color: '#eaf0ff', intensity: dark ? 0.18 : 0.75, position: [6.8, 0.8, 3.6] },
    rim: { color: '#edf3ff', intensity: dark ? 2.3 : 1.9, position: [-4.8, 1.6, -7.2] },
  };
  // Dark reveals affect physical radiance, never exposure or native screen pixels.
  // Keep a faint rim at zero so the metal silhouette remains photographable.
  rig.environmentIntensity *= intensity;
  rig.hemi.intensity *= intensity;
  rig.key.intensity *= intensity;
  rig.fill.intensity *= intensity;
  rig.rim.intensity *= 0.1 + 0.9 * intensity;
  const cosine = Math.cos(angle),
    sine = Math.sin(angle);
  for (const source of [rig.key, rig.fill, rig.rim]) {
    const [x, y, z] = source.position;
    source.position = [x * cosine + z * sine, y, z * cosine - x * sine];
  }
  return rig;
}

/** The diffusion cloth belongs to a light in the reflection room, never to the
 * hardware. Its linear falloff makes metal retain a bright core and a broad
 * shoulder instead of reflecting an unnaturally uniform white rectangle. */
function diffusionTexture(): THREE.DataTexture {
  const width = 128,
    height = 256,
    data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width,
        v = (y + 0.5) / height;
      const edge = Math.min(u, 1 - u, v, 1 - v),
        feather = THREE.MathUtils.smoothstep(edge, 0, 0.13);
      const shoulder = 0.28 + 0.72 * Math.exp(-Math.pow((u - 0.4) / 0.42, 2));
      const value = Math.round(255 * feather * shoulder * (0.88 + 0.12 * v)),
        index = (y * width + x) * 4;
      data[index] = data[index + 1] = data[index + 2] = value;
      data[index + 3] = 255;
    }
  const texture = new THREE.DataTexture(
    data,
    width,
    height,
    THREE.RGBAFormat,
    THREE.UnsignedByteType,
  );
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** A compact photographic room. Unequal, off-axis fixtures give the retained
 * chassis and lens geometry different reflections as the physical camera moves. */
export function createHardwareCinemaRoom(includeAreaEmitters = true): THREE.Scene {
  const room = new THREE.Scene();
  room.background = new THREE.Color(0.003, 0.004, 0.006);
  const shell = new THREE.Mesh(
    new THREE.BoxGeometry(30, 26, 30),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.008, 0.009, 0.012),
      side: THREE.BackSide,
    }),
  );
  room.add(shell);
  const diffusion = diffusionTexture();
  const panel = (
    name: string,
    width: number,
    height: number,
    position: readonly [number, number, number],
    radiance: readonly [number, number, number],
    roll = 0,
  ) => {
    const material = new THREE.MeshBasicMaterial({
      color: new THREE.Color(...radiance),
      map: diffusion,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    mesh.name = name;
    mesh.position.set(...position);
    mesh.lookAt(0, 0, 0);
    mesh.rotateZ(roll);
    room.add(mesh);
  };
  for (const fixture of HARDWARE_CINEMA_FIXTURES)
    if (includeAreaEmitters || !fixture.area)
      panel(
        fixture.name,
        fixture.width,
        fixture.height,
        fixture.position,
        fixture.radiance,
        fixture.roll,
      );
  return room;
}

/** Emissive fixtures produce real PMREM reflections, cached once by the engine.
 * The room is never drawn into the product background or native display. */
export function createHardwareCinemaEnvironment(
  renderer: THREE.WebGLRenderer,
): THREE.WebGLRenderTarget {
  // Primary emitters are now finite LTC sources. Keeping their bright cards in
  // the infinite environment would add a second white reflection at each angle.
  const room = createHardwareCinemaRoom(false);
  const generator = new THREE.PMREMGenerator(renderer);
  try {
    return generator.fromScene(room, 0.025, 0.1, 60);
  } finally {
    const textures = new Set<THREE.Texture>();
    room.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => {
          if ((material as THREE.MeshBasicMaterial).map)
            textures.add((material as THREE.MeshBasicMaterial).map!);
          material.dispose();
        });
      }
    });
    textures.forEach((texture) => texture.dispose());
    room.clear();
    generator.dispose();
  }
}
