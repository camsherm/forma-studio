// Project files store a stable preset ID. Never resolve user-supplied URLs.
export const environments = [
  ['chalk', 'Chalk'],
  ['travertine', 'Travertine'],
  ['titanium', 'Titanium'],
  ['biscayne', 'Biscayne'],
  ['shoji', 'Shoji'],
  ['glacier', 'Glacier'],
  ['cirrus', 'Cirrus'],
] as const;
export type Environment = (typeof environments)[number][0];
export function isEnvironment(value: unknown): value is Environment {
  return environments.some(([id]) => id === value);
}
export function environmentURL(id: Environment, _thumbnail = false) {
  const base = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  return base + 'environments/' + id + '.svg';
}
// The gradients are square. Keep the center and crop the longer source axis.
export function environmentCrop(width: number, height: number) {
  const u = Math.min(1, width / height),
    v = Math.min(1, height / width);
  return { u, v, x: (1 - u) / 2, y: (1 - v) / 2 };
}
