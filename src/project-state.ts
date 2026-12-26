import { isEnvironment } from './environments';
import { DEFAULT_CONFIG, type StudioConfig, type DuoManualTransition } from './types';
import { normalizeView } from './scene-motion';
import { deviceFinish } from './device-catalog';
import { computeDuoDisplayState } from './duo-motion';
import { normalizeLightingDirection, normalizeLightingStyle } from './lighting';

/** Manual metadata is retained for version-one file compatibility. Optics now
 * derive from the visible hinge angle, so interrupted motion has no future event. */
export function interruptManualTransition(
  angle: number,
  manual: DuoManualTransition,
): DuoManualTransition {
  return { ...manual, toAngle: angle, duration: 0 };
}
export function configForAutosave(
  config: StudioConfig,
  time: number,
  _manual: DuoManualTransition | null,
): StudioConfig {
  return config.motion === 'still'
    ? { ...config, duoDisplaySnapshot: computeDuoDisplayState(config, time) }
    : config;
}
export const deepClone = (c: StudioConfig): StudioConfig => ({
  ...c,
  crop: { ...c.crop },
  coverCrop: { ...c.coverCrop },
  secondaryCrop: { ...c.secondaryCrop },
  ...(c.duoDisplaySnapshot ? { duoDisplaySnapshot: { ...c.duoDisplaySnapshot } } : {}),
  focusPoint: { ...c.focusPoint },
  view: { ...c.view },
});
/** Clearing an imported screen also restores that display's native framing.
 * The primary display owns the continuous Duo screen, so it clears both halves. */
export function resetDefaultScreenFraming(
  config: StudioConfig,
  target: 'primary' | 'secondary' | 'cover',
): StudioConfig {
  const next = deepClone(config),
    crop = () => ({ x: 50, y: 50, zoom: 1 });
  if (target === 'cover') {
    next.coverFit = 'cover';
    next.coverCrop = crop();
  } else if (target === 'secondary') {
    next.secondaryFit = 'cover';
    next.secondaryCrop = crop();
  } else {
    next.fit = 'cover';
    next.crop = crop();
    next.secondaryFit = 'cover';
    next.secondaryCrop = crop();
  }
  return next;
}
/** A homepage device link is applied once while the saved scene is restored. */
export function configForDeviceLaunch(value: unknown, device: string | null): StudioConfig {
  const config = validatedConfig(value);
  if (!['iphone', 'duo', 'ipad', 'mac', 'watch'].includes(device ?? '') || config.device === device)
    return config;
  const next = device as StudioConfig['device'];
  return {
    ...config,
    device: next,
    finish: deviceFinish(next, config.finish),
    aspect:
      next === 'iphone' || next === 'ipad' ? 'portrait' : next === 'watch' ? 'square' : 'landscape',
    view: normalizeView(),
    motion: next === 'duo' ? 'unfold' : 'spin',
    foldAngle: 180,
    duoDisplaySnapshot: undefined,
  };
}
/** Keep refreshes on the current device while preserving unrelated URL state. */
export function urlForDevice(href: string, device: StudioConfig['device']): string {
  const url = new URL(href);
  url.searchParams.set('device', device);
  return url.href;
}
export function validatedConfig(value: unknown): StudioConfig {
  const c = (value && typeof value === 'object' ? value : {}) as Partial<StudioConfig>;
  const out = deepClone(DEFAULT_CONFIG);
  if (['iphone', 'duo', 'ipad', 'mac', 'watch'].includes(c.device!)) out.device = c.device!;
  if (['titanium', 'silver', 'midnight', 'gold', 'glacier', 'burgundy'].includes(c.finish!))
    out.finish = c.finish!;
  if (['spin', 'unfold', 'focus', 'still'].includes(c.motion!)) out.motion = c.motion!;
  if (c.motion === 'float' || c.motion === 'orbit') out.motion = 'spin';
  if (out.device !== 'duo' && out.motion === 'unfold') out.motion = 'spin';
  if (['left', 'right', 'up', 'down'].includes(c.foldDirection!))
    out.foldDirection = c.foldDirection!;
  if (c.duoTheme === 'launcher' || c.duoTheme === 'wallpaper') out.duoTheme = c.duoTheme;
  if (typeof c.foldBlur === 'boolean') out.foldBlur = c.foldBlur;
  if (typeof c.depthOfField === 'boolean') out.depthOfField = c.depthOfField;
  if (out.motion === 'focus') out.depthOfField = true;
  if (['landscape', 'square', 'portrait'].includes(c.aspect!)) out.aspect = c.aspect!;
  if (isEnvironment(c.environment)) out.environment = c.environment;
  if (['gradient', 'solid'].includes(c.backgroundStyle!)) out.backgroundStyle = c.backgroundStyle!;
  out.lightingStyle = normalizeLightingStyle(c.lightingStyle);
  out.lightingDirection = normalizeLightingDirection(c.lightingDirection);
  if (['cover', 'contain'].includes(c.fit!)) out.fit = c.fit!;
  if (typeof c.background === 'string' && /^#[0-9a-f]{6}$/i.test(c.background))
    out.background = c.background;
  const clamp = (n: unknown, f: number, min: number, max: number) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : f;
  out.duration = clamp(c.duration, DEFAULT_CONFIG.duration, 2, 20);
  out.foldAngle = clamp(c.foldAngle, 145, 0, 180);
  out.scale = clamp(c.scale, 1, 0.55, 1.6);
  out.rotateX = clamp(c.rotateX, DEFAULT_CONFIG.rotateX, -45, 45);
  out.rotateY = clamp(c.rotateY, DEFAULT_CONFIG.rotateY, -65, 65);
  out.shadow = clamp(c.shadow, DEFAULT_CONFIG.shadow, 0, 1);
  out.reflection = clamp(c.reflection, DEFAULT_CONFIG.reflection, 0, 1);
  out.blurStrength = clamp(c.blurStrength, 0.35, 0, 1);
  out.focusPoint = { x: clamp(c.focusPoint?.x, 0.5, 0, 1), y: clamp(c.focusPoint?.y, 0.5, 0, 1) };
  out.view = normalizeView(c.view);
  out.crop = {
    x: clamp(c.crop?.x, 50, 0, 100),
    y: clamp(c.crop?.y, 50, 0, 100),
    zoom: clamp(c.crop?.zoom, 1, 1, 3),
  };
  for (const slot of ['cover', 'secondary'] as const) {
    const fit = `${slot}Fit` as const,
      crop = `${slot}Crop` as const;
    out[fit] = c[fit] === 'contain' ? 'contain' : 'cover';
    out[crop] = {
      x: clamp(c[crop]?.x, 50, 0, 100),
      y: clamp(c[crop]?.y, 50, 0, 100),
      zoom: clamp(c[crop]?.zoom, 1, 1, 3),
    };
  }
  if (c.duoDisplaySnapshot && out.motion === 'still') {
    const d = c.duoDisplaySnapshot;
    out.duoDisplaySnapshot = {
      innerBlur: clamp(d.innerBlur, 0, 0, 1),
      innerOpacity: clamp(d.innerOpacity, 1, 0, 1),
      coverBlur: clamp(d.coverBlur, 0, 0, 1),
      coverOpacity: clamp(d.coverOpacity, 0, 0, 1),
      innerReveal: clamp(d.innerReveal, 1, 0, 1),
    };
  }
  if (!c.secondaryFit) out.secondaryFit = out.fit;
  if (!c.secondaryCrop) out.secondaryCrop = { ...out.crop };
  out.finish = deviceFinish(out.device, out.finish);
  return out;
}
