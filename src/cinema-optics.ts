import * as THREE from 'three';
import type { CinemaCamera, CinemaPoint } from './types';

const finite = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;
const clamp = (value: unknown, fallback: number, min: number, max: number) =>
  THREE.MathUtils.clamp(finite(value, fallback), min, max);
const point = (value: CinemaPoint | undefined, bound: number): CinemaPoint => ({
  x: clamp(value?.x, 0, -bound, bound),
  y: clamp(value?.y, 0, -bound, bound),
  z: clamp(value?.z, 0, -bound, bound),
});

export function normalizeCinemaCamera(value: CinemaCamera = {}) {
  return {
    focalLength: clamp(value.focalLength, 85, 35, 135),
    ...(typeof value.distance === 'number' && Number.isFinite(value.distance)
      ? { distance: clamp(value.distance, 1, 0.4, 250) }
      : {}),
    target: point(value.target, 20),
    positionOffset: point(value.positionOffset, 100),
    ...(value.focus ? { focus: point(value.focus, 20) } : {}),
  };
}

export interface CinemaCameraFrame {
  aspect: number;
  dimensions: { width: number; height: number };
  scale: number;
  zoom: number;
  modelMatrix: THREE.Matrix4;
}

/** Resolve a real photographic camera without scaling the retained hardware.
 * Focal length controls angle of view; camera distance changes perspective.
 * Look-at/focus coordinates follow the actual transformed device, while camera
 * truck/pedestal offsets stay in world space and create physical parallax. */
export function cinemaCameraRig(value: CinemaCamera, frame: CinemaCameraFrame) {
  const controls = normalizeCinemaCamera(value),
    aspect = clamp(frame.aspect, 16 / 9, 0.1, 10),
    scale = clamp(frame.scale, 1, 0.05, 10);
  const filmGauge = 36,
    filmHeight = filmGauge / Math.max(aspect, 1),
    slope = filmHeight / (2 * controls.focalLength);
  const width = clamp(frame.dimensions.width, 3.5, 0.01, 30) * scale,
    height = clamp(frame.dimensions.height, 5.8, 0.01, 30) * scale;
  const fitDistance = Math.max(height / (2 * slope), width / (2 * slope * aspect)) * 1.28;
  const distance = controls.distance ?? fitDistance / clamp(frame.zoom, 1, 0.1, 12);
  const target = new THREE.Vector3(
    controls.target.x,
    controls.target.y,
    controls.target.z,
  ).applyMatrix4(frame.modelMatrix);
  const focus = controls.focus
    ? new THREE.Vector3(controls.focus.x, controls.focus.y, controls.focus.z).applyMatrix4(
        frame.modelMatrix,
      )
    : target.clone();
  const position = target
    .clone()
    .add(
      new THREE.Vector3(
        controls.positionOffset.x,
        controls.positionOffset.y,
        distance + controls.positionOffset.z,
      ),
    );
  if (position.distanceToSquared(target) < 0.0625) position.z = target.z + 0.25;
  return {
    focalLength: controls.focalLength,
    filmGauge,
    distance,
    position,
    target,
    focus,
    near: THREE.MathUtils.clamp(position.distanceTo(target) / 500, 0.01, 0.1),
    far: Math.max(100, position.distanceTo(target) + Math.hypot(width, height) * 10),
  };
}

/** Camera-space focus depth for an exact retained-hardware point. This does not
 * raycast through a sampled video or change its original color treatment. */
export function cinemaFocusDepth(
  position: THREE.Vector3,
  camera: THREE.PerspectiveCamera,
  sweep = 0,
): number {
  const depth = -position.clone().applyMatrix4(camera.matrixWorldInverse).z + finite(sweep, 0);
  return THREE.MathUtils.clamp(
    finite(depth, camera.near + 0.01),
    camera.near + 0.01,
    camera.far - 0.01,
  );
}
