import type { DeviceType } from './types';

export type DefaultScreenKey = DeviceType | 'duo-cover' | 'duo-wallpaper' | 'duo-cover-wallpaper';

/** Local artwork for demo mode. */
export const DEFAULT_SCREEN_ASSETS: Record<DefaultScreenKey, string> = {
  iphone: 'defaults/phone.svg',
  duo: 'defaults/duo.svg',
  'duo-cover': 'defaults/cover.svg',
  'duo-wallpaper': 'defaults/duo-wallpaper.svg',
  'duo-cover-wallpaper': 'defaults/cover-wallpaper.svg',
  ipad: 'defaults/tablet.svg',
  mac: 'defaults/laptop.svg',
  watch: 'defaults/watch.svg',
};

async function decodeImage(path: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.decoding = 'async';
  const baseUrl =
    (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
  image.src = baseUrl + path;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      image.decode(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error('Image decoding timed out after 30 seconds.')),
          30_000,
        );
      }),
    ]);
  } catch (cause) {
    image.removeAttribute('src');
    throw new Error(`The default screen image could not be loaded: ${path}`, { cause });
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
  if (!image.naturalWidth || !image.naturalHeight) {
    throw new Error(`The default screen image is empty: ${path}`);
  }
  return image;
}

let cached: Promise<Record<DefaultScreenKey, HTMLImageElement>> | undefined;

/** Resolves only after every default screen can be uploaded to a WebGL texture. */
export function loadDefaultScreens(): Promise<Record<DefaultScreenKey, HTMLImageElement>> {
  if (!cached) {
    cached = Promise.all(
      Object.entries(DEFAULT_SCREEN_ASSETS).map(
        async ([key, path]) => [key, await decodeImage(path)] as const,
      ),
    )
      .then((entries) => Object.fromEntries(entries) as Record<DefaultScreenKey, HTMLImageElement>)
      .catch((error) => {
        cached = undefined;
        throw error;
      });
  }
  return cached;
}
