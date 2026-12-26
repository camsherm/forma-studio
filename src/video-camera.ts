import type { VideoScene, VideoCameraKeyframe } from './video-project';
import type { CinemaCamera } from './types';
const clamp = (value: number) => Math.max(0, Math.min(1, value));
export const cameraEase = (value: number) => {
  const t = clamp(value);
  return t * t * t * (t * (t * 6 - 15) + 10);
};
const cubic = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const keys = ['yaw', 'tilt', 'roll', 'zoom', 'elevation', 'offsetX', 'offsetY'] as const;
export type VideoCameraPose = Omit<VideoCameraKeyframe, 'progress'>;
/** Monotone quintic Bezier segments share velocity and zero acceleration at
 * nonuniform route knots. Their ordered control polygons prevent overshoot;
 * equal adjacent values create exact holds without an acceleration snap. */
function pathScalar<T extends { progress: number }>(
  path: readonly T[],
  progress: number,
  read: (point: T) => number,
  flow: boolean,
  logarithmic = false,
): number {
  const last = path.length - 1;
  if (progress <= path[0].progress) return read(path[0]);
  if (progress >= path[last].progress) return read(path[last]);
  let index = 0;
  while (index < last - 1 && progress > path[index + 1].progress) index++;
  if (read(path[index]) === read(path[index + 1])) return read(path[index]);
  const value = (i: number) =>
    logarithmic ? Math.log(Math.max(0.0001, read(path[i]))) : read(path[i]);
  const width = path[index + 1].progress - path[index].progress,
    u = clamp((progress - path[index].progress) / Math.max(0.000001, width));
  if (u === 0) return read(path[index]);
  if (u === 1) return read(path[index + 1]);
  const left = value(index),
    right = value(index + 1);
  let result: number;
  if (!flow) result = mix(left, right, cameraEase(u));
  else {
    const tangent = (i: number) => {
      if (i === 0 || i === last) return 0;
      const h0 = path[i].progress - path[i - 1].progress,
        h1 = path[i + 1].progress - path[i].progress;
      const d0 = (value(i) - value(i - 1)) / h0,
        d1 = (value(i + 1) - value(i)) / h1;
      if (d0 === 0 || d1 === 0 || Math.sign(d0) !== Math.sign(d1)) return 0;
      const w0 = 2 * h1 + h0,
        w1 = h1 + 2 * h0,
        shared = (w0 + w1) / (w0 / d0 + w1 / d1);
      // With zero endpoint acceleration, a quintic has controls at 1/5 and
      // 2/5 of each velocity handle. This bound keeps both central controls
      // ordered even when neighboring segments have very different speeds.
      return (
        Math.sign(shared) * Math.min(Math.abs(shared), 1.25 * Math.min(Math.abs(d0), Math.abs(d1)))
      );
    };
    const v0 = width * tangent(index),
      v1 = width * tangent(index + 1);
    const controls = [
      left,
      left + v0 / 5,
      left + (2 * v0) / 5,
      right - (2 * v1) / 5,
      right - v1 / 5,
      right,
    ];
    // De Casteljau preserves the convex hull and is stable near a reading hold.
    for (let count = 5; count > 0; count--)
      for (let i = 0; i < count; i++) controls[i] = mix(controls[i], controls[i + 1], u);
    result = controls[0];
  }
  const bounded = Math.max(Math.min(left, right), Math.min(Math.max(left, right), result));
  return logarithmic ? Math.exp(bounded) : bounded;
}
export function sceneCameraEndpoints(
  scene: VideoScene,
): [VideoCameraKeyframe, VideoCameraKeyframe] {
  const first = {
    progress: 0,
    yaw: scene.cameraYaw ?? 0,
    tilt: scene.cameraTilt ?? 0,
    roll: scene.cameraRoll ?? 0,
    zoom: scene.zoomStart ?? 1,
    elevation: scene.elevationStart ?? 0,
    offsetX: scene.cameraOffsetXStart ?? 0,
    offsetY: scene.cameraOffsetYStart ?? 0,
  };
  return [
    first,
    {
      progress: 1,
      yaw: scene.yawEnd ?? first.yaw,
      tilt: scene.tiltEnd ?? first.tilt,
      roll: scene.rollEnd ?? first.roll,
      zoom: scene.zoomEnd ?? first.zoom,
      elevation: scene.elevationEnd ?? first.elevation,
      offsetX: scene.cameraOffsetXEnd ?? first.offsetX,
      offsetY: scene.cameraOffsetYEnd ?? first.offsetY,
    },
  ];
}
/** Rest mode settles at each authored view. Flow mode shares velocity and
 * acceleration through the route; matching adjacent values create exact holds. */
export function hardwareCameraAt(scene: VideoScene, time: number): VideoCameraPose {
  const progress = scene.motion === 'still' ? 0 : clamp(time / Math.max(0.001, scene.duration)),
    path = scene.cameraPath?.length ? scene.cameraPath : sceneCameraEndpoints(scene);
  if (scene.cameraInterpolation === 'flow') {
    const pose = {} as VideoCameraPose;
    for (const key of keys) pose[key] = pathScalar(path, progress, (point) => point[key], true);
    return pose;
  }
  let left = path[0],
    right = path[path.length - 1];
  for (let i = 1; i < path.length; i++)
    if (progress <= path[i].progress) {
      left = path[i - 1];
      right = path[i];
      break;
    }
  const t = cameraEase(
      (progress - left.progress) / Math.max(0.00001, right.progress - left.progress),
    ),
    pose = {} as VideoCameraPose;
  for (const key of keys) pose[key] = mix(left[key], right[key], t);
  return pose;
}
export function hardwareOpticsAt(
  scene: VideoScene,
  time: number,
): { camera: CinemaCamera; depthOfField: number } | undefined {
  const path = scene.opticsPath;
  if (path?.length) {
    const progress = scene.motion === 'still' ? 0 : clamp(time / Math.max(0.001, scene.duration)),
      flow = scene.cameraInterpolation === 'flow';
    const point = (key: 'target' | 'focus' | 'truck') => ({
      x: pathScalar(path, progress, (beat) => beat[key].x, flow),
      y: pathScalar(path, progress, (beat) => beat[key].y, flow),
      z: pathScalar(path, progress, (beat) => beat[key].z, flow),
    });
    return {
      camera: {
        focalLength: pathScalar(path, progress, (beat) => beat.focalLength, flow),
        distance: pathScalar(path, progress, (beat) => beat.distance, flow, true),
        target: point('target'),
        focus: point('focus'),
        positionOffset: point('truck'),
      },
      depthOfField: pathScalar(path, progress, (beat) => beat.depthSoftness, flow),
    };
  }
  const optics = scene.cameraOptics;
  if (!optics) return;
  const t = scene.motion === 'still' ? 0 : cameraEase(time / Math.max(0.001, scene.duration));
  const positionOffset = {
    x: mix(optics.truckStart.x, optics.truckEnd.x, t),
    y: mix(optics.truckStart.y, optics.truckEnd.y, t),
    z: mix(optics.truckStart.z, optics.truckEnd.z, t),
  };
  const distance =
    optics.distanceStart !== undefined
      ? mix(optics.distanceStart, optics.distanceEnd ?? optics.distanceStart, t)
      : undefined;
  return {
    camera: {
      focalLength: optics.focalLength,
      target: { ...optics.target },
      focus: { ...(optics.focus ?? optics.target) },
      positionOffset,
      ...(distance !== undefined ? { distance } : {}),
    },
    depthOfField: optics.depthOfField,
  };
}
/** Integrate a short, fixed exposure from actual 3D camera views. Source video
 * is decoded once for the output frame; only fast hardware movement is sampled.
 * Slow reading holds remain a single sharp render, even with the option on. */
export function hardwareExposureSamples(
  scene: VideoScene,
  time: number,
): { time: number; weight: number }[] {
  const center = Math.max(0, Math.min(scene.duration, time));
  const sharp = [{ time: center, weight: 1 }];
  if (!scene.motionBlur || scene.motion === 'still') return sharp;
  const half = 1 / 240,
    left = Math.max(0, center - half),
    right = Math.min(scene.duration, center + half);
  if (right - left < 1e-6) return sharp;
  const a = hardwareCameraAt(scene, left),
    b = hardwareCameraAt(scene, right),
    dt = right - left;
  const angularSpeed = Math.hypot(b.yaw - a.yaw, b.tilt - a.tilt, b.roll - a.roll) / dt;
  const zoomSpeed = Math.abs(b.zoom - a.zoom) / dt,
    panSpeed = Math.hypot(b.offsetX - a.offsetX, b.offsetY - a.offsetY) / dt;
  const oa = hardwareOpticsAt(scene, left)?.camera,
    ob = hardwareOpticsAt(scene, right)?.camera;
  const travel =
    oa && ob
      ? (Math.hypot(
          (ob.positionOffset?.x ?? 0) - (oa.positionOffset?.x ?? 0),
          (ob.positionOffset?.y ?? 0) - (oa.positionOffset?.y ?? 0),
          (ob.positionOffset?.z ?? 0) - (oa.positionOffset?.z ?? 0),
        ) +
          Math.hypot(
            (ob.target?.x ?? 0) - (oa.target?.x ?? 0),
            (ob.target?.y ?? 0) - (oa.target?.y ?? 0),
            (ob.target?.z ?? 0) - (oa.target?.z ?? 0),
          )) /
        dt
      : 0;
  const projectedTravel = (travel * (oa?.focalLength ?? 85)) / 36 / Math.max(1, oa?.distance ?? 20);
  const dollySpeed =
    oa?.distance && ob?.distance
      ? Math.abs(ob.distance - oa.distance) / dt / Math.max(1, oa.distance)
      : 0;
  const lensSpeed =
    oa?.focalLength && ob?.focalLength
      ? Math.abs(ob.focalLength - oa.focalLength) / dt / oa.focalLength
      : 0;
  if (
    angularSpeed < 12 &&
    zoomSpeed < 0.16 &&
    panSpeed < 0.09 &&
    projectedTravel < 0.1 &&
    dollySpeed < 0.1 &&
    lensSpeed < 0.1
  )
    return sharp;
  return [
    { time: left, weight: 1 / 3 },
    { time: center, weight: 1 / 3 },
    { time: right, weight: 1 / 3 },
  ];
}
export function hardwareLightAt(
  scene: VideoScene,
  time: number,
): { intensity: number; angle: number } {
  const progress = clamp(time / Math.max(0.001, scene.duration)),
    t = cameraEase(progress);
  const intensity = mix(scene.lightStart ?? 1, scene.lightEnd ?? scene.lightStart ?? 1, t);
  let angle = mix(scene.lightAngleStart ?? 0, scene.lightAngleEnd ?? scene.lightAngleStart ?? 0, t);
  // Directed light describes the final physical softbox angle. Cancel only the
  // legacy automatic sweep, so matched camera/light endpoints do not flash.
  if (scene.lightMode === 'directed') {
    angle -= ((cubic(progress) - 0.5) * 0.34 * 180) / Math.PI;
    angle = ((((angle + 180) % 360) + 360) % 360) - 180;
  }
  return { intensity, angle };
}
