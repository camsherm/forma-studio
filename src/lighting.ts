import type { DeviceType, LightingStyle } from './types';

export const LIGHTING_STYLES: readonly { id: LightingStyle; label: string }[] = [
  { id: 'studio', label: 'Studio' },
  { id: 'softbox', label: 'Softbox' },
  { id: 'rim', label: 'Rim' },
];
export const normalizeLightingStyle = (value: unknown): LightingStyle =>
  value === 'softbox' || value === 'rim' ? value : 'studio';
export const normalizeLightingDirection = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(-180, Math.min(180, value)) : 0;

type Position = [number, number, number];
interface DirectionalSource {
  color: string;
  intensity: number;
  position: Position;
}
export interface LightingRig {
  exposure: number;
  environmentIntensity: number;
  hemi: { sky: string; ground: string; intensity: number };
  key: DirectionalSource;
  fill: DirectionalSource;
  rim: DirectionalSource;
}

/** The neutral preset retains the original device-specific rig. Presets only
 * affect physical surfaces: screen samplers and exposure remain unchanged. */
export function lightingRig(
  device: DeviceType,
  style: unknown = 'studio',
  direction: unknown = 0,
): LightingRig {
  const duo = device === 'duo',
    preset = normalizeLightingStyle(style);
  const rig: LightingRig = {
    exposure: duo ? 1.18 : 1.04,
    environmentIntensity: duo ? 1.35 : 0.76,
    hemi: { sky: '#ffffff', ground: duo ? '#b5baa8' : '#b8b3ad', intensity: duo ? 1.8 : 1.2 },
    key: { color: '#fffaf4', intensity: duo ? 2.6 : 3.2, position: [-5, duo ? 8.38 : 8, 10] },
    fill: { color: '#e6ecff', intensity: duo ? 0 : 1.4, position: [6, 2, 5] },
    rim: {
      color: duo ? '#e8edf5' : '#ffffff',
      intensity: duo ? 2 : 2.4,
      position: [duo ? 5 : 2, duo ? 1.68 : 4, duo ? -5 : -7],
    },
  };
  if (preset === 'softbox') {
    rig.environmentIntensity = duo ? 1.45 : 1.1;
    rig.hemi.intensity = duo ? 2.15 : 1.65;
    rig.key = { color: '#fffaf4', intensity: duo ? 2.1 : 2.5, position: [-4, 7.5, 9] };
    rig.fill = { color: '#edf1ff', intensity: duo ? 0.95 : 1.7, position: [5, 4.5, 7] };
    rig.rim = { color: '#ffffff', intensity: duo ? 1.2 : 1.6, position: [3, 3, -6] };
  } else if (preset === 'rim') {
    rig.environmentIntensity = duo ? 1.05 : 0.56;
    rig.hemi.intensity = duo ? 1.25 : 0.85;
    rig.key = { color: '#fffaf4', intensity: duo ? 1.9 : 2.25, position: [-5, 6, 7] };
    rig.fill = { color: '#e6ecff', intensity: duo ? 0.25 : 0.7, position: [5, 2, 4] };
    rig.rim = { color: '#f3f5ff', intensity: duo ? 4.1 : 4.8, position: [4, 5, -7] };
  }
  const angle = (normalizeLightingDirection(direction) * Math.PI) / 180;
  // Avoid even rounding changes to the accepted default lighting.
  if (angle !== 0) {
    const cosine = Math.cos(angle),
      sine = Math.sin(angle);
    for (const source of [rig.key, rig.fill, rig.rim]) {
      const [x, y, z] = source.position;
      source.position = [x * cosine + z * sine, y, z * cosine - x * sine];
    }
  }
  return rig;
}
