import type { DeviceType, FinishType } from './types';
const silver = { id: 'silver', label: 'Silver', color: '#e5e5e3' } as const;
const black = { id: 'midnight', label: 'Space Black', color: '#303237' } as const;
export const DEVICE_FINISHES: Record<
  DeviceType,
  readonly { id: FinishType; label: string; color: string }[]
> = {
  iphone: [
    { ...black, label: 'Black' },
    silver,
    { id: 'glacier', label: 'Glacier', color: '#b3cad5' },
    { id: 'burgundy', label: 'Burgundy', color: '#67404a' },
  ],
  duo: [
    { ...silver, label: 'Star White' },
    { ...black, label: 'Night Sky' },
  ],
  ipad: [silver, black],
  mac: [silver, black],
  watch: [
    { id: 'titanium', label: 'Natural titanium', color: '#aaa397' },
    silver,
    { ...black, label: 'Jet Black' },
    { id: 'gold', label: 'Gold', color: '#d6bea2' },
  ],
};
export const DEVICE_DETAILS: Record<DeviceType, string> = {
  iphone: 'Portrait display',
  duo: 'Folding display',
  ipad: 'Rotating display',
  mac: 'Wide display',
  watch: 'Sport band',
};
export function deviceFinish(device: DeviceType, finish: FinishType): FinishType {
  return DEVICE_FINISHES[device].some((f) => f.id === finish) ? finish : 'silver';
}
