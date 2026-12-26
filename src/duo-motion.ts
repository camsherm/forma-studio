import type { FoldDirection, StudioConfig } from './types';

const radians = Math.PI / 180;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** Reference loop: open hold 1.2s, close 3.1s, closed hold 1.2s,
 * open 3.1s. The configured duration scales the complete 8.6-second shot.
 * All sampling is pure so scrubbing and offline rendering use the same curve. */
export const DUO_REFERENCE_DURATION = 8.6;
export const DUO_PRESET_DURATION = 1.4;

/** Reference pose buttons use a symmetric smoothstep over 1.4 seconds. */
export function foldRevealProgress(progress: number) {
  const t = clamp(Number.isFinite(progress) ? progress : 0, 0, 1);
  return t * t * (3 - 2 * t);
}

const safeDuration = (duration: number) =>
  Math.max(Number.isFinite(duration) ? duration : DUO_REFERENCE_DURATION, 1);
const safeAngle = (angle: number) => clamp(Number.isFinite(angle) ? angle : 180, 0, 180);

export function currentDuoFoldAngle(
  config: Pick<StudioConfig, 'motion' | 'duration' | 'foldAngle'>,
  time: number,
) {
  if (config.motion !== 'unfold') return safeAngle(config.foldAngle);
  const duration = safeDuration(config.duration),
    clock = Number.isFinite(time) ? time : 0;
  const phase = ((((clock % duration) + duration) % duration) / duration) * DUO_REFERENCE_DURATION;
  if (phase < 1.2) return 180;
  if (phase < 4.3) return 90 * (1 + Math.cos(((phase - 1.2) / 3.1) * Math.PI));
  if (phase < 5.5) return 0;
  return 90 * (1 - Math.cos(((phase - 5.5) / 3.1) * Math.PI));
}

/** Resume the reference loop's closing leg at the visible hinge angle. */
export function duoLoopTimeForAngle(angle: number, duration = DUO_REFERENCE_DURATION) {
  const phase = 1.2 + (Math.acos(clamp((2 * safeAngle(angle)) / 180 - 1, -1, 1)) / Math.PI) * 3.1;
  return (phase / DUO_REFERENCE_DURATION) * safeDuration(duration);
}

/** One physical hinge: the cover leaf rotates around the inner glass plane.
 * The hinge and stationary display stay anchored. Camera/body composition is a
 * separate user choice; direction rotates the same hardware, never swaps it. */
export function duoPose(direction: FoldDirection, openness: number) {
  const closed = (180 - clamp(openness, 0, 180)) * radians;
  const horizontal = direction === 'up' || direction === 'down';
  const movingSide = -1;
  const hingeSurfaceZ = 0.099;
  return {
    fold: closed / 2,
    horizontal,
    movingSide,
    coverSign: movingSide,
    orientationZ: { left: 0, right: Math.PI, up: -Math.PI / 2, down: Math.PI / 2 }[direction],
    movingRotationY: -movingSide * closed,
    hingeSurfaceZ,
    centerX: 0,
    centerZ: 0,
  };
}

/** Quarter turns used to keep screen content upright as the hardware rotates. */
export function screenRotation(direction: FoldDirection): 0 | 1 | 2 | 3 {
  return { left: 0, right: 2, up: 3, down: 1 }[direction] as 0 | 1 | 2 | 3;
}

/** Region is in the upright logical display, before crop/fit is applied. */
export function screenMediaRegion(
  rotation: boolean | number,
  aspect: number,
  start: number,
  span: number,
  separate: boolean,
) {
  const turns =
    typeof rotation === 'boolean'
      ? rotation
        ? 1
        : 0
      : ((Math.round(Number.isFinite(rotation) ? rotation : 0) % 4) + 4) % 4;
  const offset = separate ? 0 : start,
    extent = separate ? 1 : span;
  const localAspect = separate ? aspect / 2 : aspect;
  const reversed = turns === 2 || turns === 3;
  const origin = reversed ? 1 - offset - extent : offset;
  return {
    aspect: turns % 2 ? 1 / localAspect : localAspect,
    region: turns % 2 ? ([0, origin, 1, extent] as const) : ([origin, 0, extent, 1] as const),
  };
}

/** Smooth motion envelope used for manual pose easing. */
export function foldBlurEnvelope(progress: number) {
  if (!Number.isFinite(progress) || progress <= 0 || progress >= 1) return 0;
  return Math.sin(Math.PI * progress) ** 2;
}

export interface DuoDisplayState {
  innerBlur: number;
  innerOpacity: number;
  coverBlur: number;
  coverOpacity: number;
  /** Legacy field retained for renderer/project compatibility; reference is continuous. */
  innerReveal: number;
}

export interface DuoManualTransition {
  fromAngle: number;
  toAngle: number;
  /** Legacy native-study owner; retained only for project/API compatibility. */
  fromInside?: boolean;
  /** Seconds since a manual pose started; the reference optics use its angle. */
  elapsed: number;
  /** Seconds of physical motion. Zero represents a direct slider change. */
  duration: number;
}
export type ManualFoldTransition = DuoManualTransition;

type DuoDisplayConfig = Pick<
  StudioConfig,
  'device' | 'foldBlur' | 'motion' | 'duration' | 'foldAngle'
> & {
  duoDisplaySnapshot?: DuoDisplayState;
};

/** Deprecated native-study band retained while migrating old project state.
 * The reference rendering does not gate displays or blur using these values. */
export const DUO_DISPLAY_THRESHOLDS = { open: 55, close: 35 } as const;
const sharpDisplay = (inside: boolean): DuoDisplayState => ({
  innerBlur: 0,
  innerOpacity: inside ? 1 : 0,
  coverBlur: 0,
  coverOpacity: inside ? 0 : 1,
  innerReveal: inside ? 1 : 0,
});

export function normalizeDuoDisplayState(value: Partial<DuoDisplayState>): DuoDisplayState {
  const fallback = sharpDisplay(true);
  const unit = (key: keyof DuoDisplayState) =>
    clamp(Number.isFinite(value[key]) ? value[key]! : fallback[key], 0, 1);
  return {
    innerBlur: unit('innerBlur'),
    innerOpacity: unit('innerOpacity'),
    coverBlur: unit('coverBlur'),
    coverOpacity: unit('coverOpacity'),
    innerReveal: unit('innerReveal'),
  };
}

/** Angle-derived presentation used by the requested web reference.
 * The engine applies each scalar spatially from the hinge to the far edge,
 * using projection, a 72-source-pixel blur and a 1.35-power edge ramp. This
 * scalar is not a whole-screen blur and must not fade away during a hold.
 * Retained manual/event/snapshot arguments remain accepted for old projects,
 * but the visible physical angle is now the only source of display optics.
 */
export function computeDuoDisplayState(
  config: DuoDisplayConfig,
  time: number,
  _manual: DuoManualTransition | null = null,
): DuoDisplayState {
  if (config.device !== 'duo') return sharpDisplay(true);
  const angle = currentDuoFoldAngle(config, time);
  const inner = foldRevealProgress((180 - angle) / 90);
  const cover = foldRevealProgress(angle / 90);
  return {
    innerBlur: config.foldBlur ? inner : 0,
    innerOpacity: 1,
    coverBlur: config.foldBlur ? cover : 0,
    coverOpacity: angle >= 180 ? 0 : 1,
    innerReveal: 1,
  };
}

/** Legacy callers use the same visible-angle presentation. */
export function duoDisplayTransition(angle: number) {
  const open = safeAngle(angle);
  return {
    blur: foldRevealProgress((180 - open) / 90),
    handoff: 1,
    projection: foldRevealProgress((180 - open) / 90),
  };
}
export function currentDuoBlur(
  config: DuoDisplayConfig,
  time: number,
  manual: DuoManualTransition | number | null = null,
) {
  return computeDuoDisplayState(config, time, typeof manual === 'object' ? manual : null).innerBlur;
}
