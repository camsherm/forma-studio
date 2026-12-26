import { currentDuoFoldAngle, computeDuoDisplayState } from './duo-motion';
import type { StudioConfig, StudioView, DuoManualTransition } from './types';

const TAU = Math.PI * 2;
const finite = (n: unknown, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? n : fallback;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
export const wrapAngle = (n: number) => ((((n + Math.PI) % TAU) + TAU) % TAU) - Math.PI;

/** Old project files have no view. Keep them compatible; reject nonfinite camera values. */
export function normalizeView(value?: Partial<StudioView> | null): StudioView {
  return {
    x: clamp(finite(value?.x, 0), -1.5, 1.5),
    y: wrapAngle(finite(value?.y, 0)),
    z: wrapAngle(finite(value?.z, 0)),
    zoom: clamp(finite(value?.zoom, 1), 0.45, 2.1),
    elevation: clamp(finite(value?.elevation, 0), -0.5, 0.5),
  };
}

/** The front screen gets more viewing time; the rear passes more quickly.
 * Inverting theta + a*sin(theta) gives monotone motion with matching loop
 * velocity, and works from any saved camera angle. */
export function spinAngle(phase: number, frontOffset = 0) {
  const a = 0.48,
    base = wrapAngle(frontOffset);
  const target = phase + base + a * Math.sin(base);
  const turns = Math.floor(target / TAU),
    wrapped = target - turns * TAU;
  let theta = wrapped;
  for (let i = 0; i < 10; i++)
    theta -= (theta + a * Math.sin(theta) - wrapped) / (1 + a * Math.cos(theta));
  return theta + turns * TAU - base;
}

export function motionPose(
  config: Pick<StudioConfig, 'motion' | 'duration'> &
    Partial<Pick<StudioConfig, 'rotateY' | 'view'>>,
  time: number,
) {
  const duration = Math.max(config.duration, 1);
  const phase = ((((finite(time, 0) % duration) + duration) % duration) / duration) * TAU;
  let x = 0,
    y = 0,
    z = 0,
    elevation = 0;
  if (config.motion === 'spin')
    y = spinAngle(
      phase,
      (finite(config.rotateY, 0) * Math.PI) / 180 + normalizeView(config.view).y,
    );
  // The fold rig owns its hinge and framing. Extra whole-device yaw/bobbing
  // made the stationary display drift during the opening demonstration.
  if (config.motion === 'focus') {
    x = Math.sin(phase) * 0.026;
    y = Math.sin(phase) * 0.19;
    elevation = Math.sin(phase) * 0.025;
  }
  if (config.motion === 'float') {
    x = (1 - Math.cos(phase)) * 0.01;
    y = Math.sin(phase) * 0.052;
    z = Math.sin(phase) * 0.006;
    elevation = Math.sin(phase) * 0.065;
  }
  if (config.motion === 'orbit') {
    y = Math.sin(phase) * 0.72;
    x = Math.sin(phase * 2) * 0.025;
    z = Math.sin(phase) * 0.004;
  }
  return { x, y, z, elevation };
}

/** Freeze the visible physical pose, including the active hinge and orbit, without snapping. */
export function stillConfig(
  config: StudioConfig,
  time: number,
  manual?: DuoManualTransition | null,
): StudioConfig {
  const pose = motionPose(config, time),
    view = normalizeView(config.view);
  return {
    ...config,
    motion: 'still',
    foldAngle: currentDuoFoldAngle(config, time),
    duoDisplaySnapshot:
      config.device === 'duo' ? computeDuoDisplayState(config, time, manual) : undefined,
    view: normalizeView({
      ...view,
      x: view.x + pose.x,
      y: view.y + pose.y,
      z: view.z + pose.z,
      elevation: view.elevation + pose.elevation,
    }),
  };
}
