// Project files are user-supplied. Never resolve their contents as network URLs.
const allowed = new Set(['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']);
export function isSupportedScreenType(value: string) {
  return allowed.has(value);
}
export function isScreenDataURL(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const prefix = /^data:([a-z]+\/[a-z0-9]+);base64,/.exec(value);
  if (!prefix || !allowed.has(prefix[1])) return false;
  const data = value.slice(prefix[0].length);
  return data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(data);
}
export function decodeScreenData(value: string) {
  if (!isScreenDataURL(value)) throw new Error('Unsupported media in project.');
  const bytes = atob(value.slice(value.indexOf(',') + 1));
  const buffer = new Uint8Array(bytes.length);
  for (let i = 0; i < buffer.length; i++) buffer[i] = bytes.charCodeAt(i);
  return new Blob([buffer], { type: value.slice(5, value.indexOf(';')) });
}
