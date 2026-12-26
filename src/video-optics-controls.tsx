import { useEffect, useState } from 'react';
import type { VideoScene, VideoCameraOptics, VideoOpticsKeyframe } from './video-project';
import { normalizeCameraOptics, normalizeCameraPath, normalizeOpticsPath } from './video-project';
import { hardwareOpticsAt } from './video-camera';
import type { CinemaPoint } from './types';
const zero = { x: 0, y: 0, z: 0 };
const defaults = () =>
  normalizeCameraOptics({ focalLength: 85, target: zero, truckStart: zero, truckEnd: zero })!;
export function VideoOpticsControls({
  scene,
  onChange,
  onSeek,
}: {
  scene: VideoScene;
  onChange: (patch: Partial<VideoScene>) => void;
  onSeek?: (progress: number) => void;
}) {
  const [routeIndex, setRouteIndex] = useState(0);
  useEffect(() => setRouteIndex(0), [scene.id]);
  const path = scene.opticsPath ?? [],
    activeIndex = Math.min(routeIndex, Math.max(0, path.length - 1)),
    point = path[activeIndex];
  const optics: VideoCameraOptics | undefined = point
    ? {
        focalLength: point.focalLength,
        target: point.target,
        focus: point.focus,
        distanceStart: point.distance,
        distanceEnd: point.distance,
        truckStart: point.truck,
        truckEnd: point.truck,
        depthOfField: point.depthSoftness,
      }
    : scene.cameraOptics;
  const setPath = (next: VideoOpticsKeyframe[]) =>
    onChange({ opticsPath: normalizeOpticsPath(next) });
  const edit = (patch: Partial<VideoCameraOptics>) => {
    const next = normalizeCameraOptics({ ...defaults(), ...optics, ...patch })!;
    if (point) {
      const value = {
        ...point,
        focalLength: next.focalLength,
        target: next.target,
        focus: next.focus ?? next.target,
        distance: patch.distanceEnd ?? patch.distanceStart ?? point.distance,
        truck: patch.truckEnd ?? patch.truckStart ?? point.truck,
        depthSoftness: next.depthOfField,
      };
      setPath(path.map((p, i) => (i === activeIndex ? value : p)));
    } else onChange({ cameraOptics: next });
  };
  const selectPoint = (index: number) => {
    setRouteIndex(index);
    onSeek?.(path[index].progress);
  };
  const addPoint = () => {
    if (!path.length || path.length >= 12) return;
    let left = 0;
    for (let i = 1; i < path.length - 1; i++)
      if (path[i + 1].progress - path[i].progress > path[left + 1].progress - path[left].progress)
        left = i;
    const progress = (path[left].progress + path[left + 1].progress) / 2,
      sample = hardwareOpticsAt(scene, progress * scene.duration);
    if (!sample) return;
    const value: VideoOpticsKeyframe = {
      progress,
      focalLength: sample.camera.focalLength ?? 85,
      distance: sample.camera.distance ?? 30,
      target: sample.camera.target ?? zero,
      focus: sample.camera.focus ?? sample.camera.target ?? zero,
      truck: sample.camera.positionOffset ?? zero,
      depthSoftness: sample.depthOfField,
    };
    const next = normalizeOpticsPath([...path, value])!;
    onChange({ opticsPath: next });
    setRouteIndex(next.findIndex((p) => Math.abs(p.progress - progress) < 1e-6));
    onSeek?.(progress);
  };
  const preset = (value: string) => {
    if (value === 'custom') return;
    const camera = value === 'camera',
      rail = value === 'rail';
    const target = camera
      ? { x: 0.1325, y: 1.9725, z: -0.358 }
      : rail
        ? { x: 1.25, y: 0.75, z: 0 }
        : zero;
    const fields = {
      cameraYaw: camera ? 176 : rail ? -84 : -6,
      yawEnd: camera ? 180 : rail ? -88 : -6,
      cameraTilt: camera ? 3 : 0,
      tiltEnd: camera ? 3 : 0,
      cameraRoll: 0,
      rollEnd: 0,
      zoomStart: 1,
      zoomEnd: 1,
      cameraOffsetXStart: 0,
      cameraOffsetXEnd: 0,
      cameraOffsetYStart: 0,
      cameraOffsetYEnd: 0,
    };
    onChange({
      ...fields,
      opticsPath: undefined,
      cameraPath: normalizeCameraPath([{ progress: 0 }, { progress: 1 }], fields),
      cameraOptics: normalizeCameraOptics({
        focalLength: camera || rail ? 100 : 85,
        target,
        focus: rail ? { x: 1.40542, y: 0.752925, z: 0.00000294 } : target,
        truckStart: camera ? { x: -0.13, y: 0.02, z: 0 } : rail ? { x: 0, y: -0.2, z: 0 } : zero,
        truckEnd: camera ? { x: 0.13, y: 0.02, z: 0 } : rail ? { x: 0, y: 0.2, z: 0 } : zero,
        ...(camera
          ? { distanceStart: 4, distanceEnd: 4.2 }
          : rail
            ? { distanceStart: 5, distanceEnd: 5.2 }
            : {}),
        depthOfField: camera ? 0.35 : rail ? 0.25 : 0,
      }),
    });
  };
  const framing = !optics
    ? 'device'
    : Math.abs(optics.target.y - 1.9725) < 0.01
      ? 'camera'
      : Math.abs(optics.target.x - 1.25) < 0.01
        ? 'rail'
        : Math.abs(optics.target.x) + Math.abs(optics.target.y) + Math.abs(optics.target.z) < 0.001
          ? 'device'
          : 'custom';
  const number = (
    label: string,
    value: number,
    min: number,
    max: number,
    step: number,
    set: (value: number) => void,
  ) => (
    <label className="vb-label" key={label}>
      {label}
      <input
        aria-label={label}
        type="number"
        value={Math.round(value * 1000) / 1000}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          const v = e.currentTarget.valueAsNumber;
          if (Number.isFinite(v)) set(Math.max(min, Math.min(max, v)));
        }}
      />
    </label>
  );
  const truck = (axis: keyof CinemaPoint, end: boolean, value: number) => {
    const key = end ? 'truckEnd' : 'truckStart';
    edit({ [key]: { ...(optics?.[key] ?? zero), [axis]: value } });
  };
  return (
    <details className="vb-camera-advanced">
      <summary>Lens & focus</summary>
      <label className="vb-label">
        Camera perspective
        <select
          aria-label="Camera perspective"
          value={optics ? 'physical' : 'standard'}
          onChange={(e) =>
            onChange({
              opticsPath: undefined,
              cameraOptics: e.target.value === 'physical' ? defaults() : undefined,
            })
          }
        >
          <option value="standard">Studio view</option>
          <option value="physical">Product lens</option>
        </select>
      </label>
      {optics && (
        <>
          <label className="vb-label">
            Movement timing
            <select
              aria-label="Camera movement timing"
              value={scene.cameraInterpolation ?? 'rest'}
              onChange={(e) => onChange({ cameraInterpolation: e.target.value as 'flow' | 'rest' })}
            >
              <option value="rest">Pause at each view</option>
              <option value="flow">Flow through views</option>
            </select>
          </label>
          {path.length > 0 && (
            <div className="vb-motion-beats">
              <label className="vb-label">
                Camera route
                <select
                  aria-label="Physical camera route point"
                  value={activeIndex}
                  onChange={(e) => selectPoint(Number(e.target.value))}
                >
                  {path.map((p, i) => (
                    <option key={i} value={i}>
                      {i === 0
                        ? 'Start'
                        : i === path.length - 1
                          ? 'End'
                          : `${Math.round(p.progress * 100)}%`}{' '}
                      · {p.distance.toFixed(1)} distance
                    </option>
                  ))}
                </select>
              </label>
              <p className="vb-hint">
                Each view controls the real camera position and focus. Selecting a view moves the
                preview there.
              </p>
              {activeIndex > 0 &&
                activeIndex < path.length - 1 &&
                number(
                  'View time · %',
                  point.progress * 100,
                  (path[activeIndex - 1].progress + 0.001) * 100,
                  (path[activeIndex + 1].progress - 0.001) * 100,
                  1,
                  (v) => {
                    const progress = v / 100;
                    const next = normalizeOpticsPath(
                      path.map((p, i) => (i === activeIndex ? { ...p, progress } : p)),
                    )!;
                    onChange({ opticsPath: next });
                    setRouteIndex(next.findIndex((p) => Math.abs(p.progress - progress) < 1e-6));
                    onSeek?.(progress);
                  },
                )}
              <div className="vb-beat-actions">
                <button disabled={path.length >= 12} onClick={addPoint}>
                  Add view
                </button>
                <button
                  disabled={activeIndex === 0 || activeIndex === path.length - 1}
                  onClick={() => {
                    setPath(path.filter((_, i) => i !== activeIndex));
                    setRouteIndex(Math.max(0, activeIndex - 1));
                  }}
                >
                  Remove view
                </button>
                <button onClick={() => onChange({ opticsPath: undefined, cameraOptics: optics })}>
                  Use simple lens
                </button>
              </div>
            </div>
          )}
          <div className="vb-fields">
            {number('Lens · mm', optics.focalLength, 35, 135, 5, (v) => edit({ focalLength: v }))}
            <label className="vb-label">
              Shot framing
              <select
                aria-label="Lens shot framing"
                value={framing}
                onChange={(e) => preset(e.target.value)}
              >
                <option value="device">Whole device</option>
                <option value="camera" disabled={scene.device !== 'iphone'}>
                  Rear camera detail
                </option>
                <option value="rail" disabled={scene.device !== 'iphone'}>
                  Metal edge detail
                </option>
                <option value="custom">Custom aim</option>
              </select>
            </label>
          </div>
          <p className="vb-hint">
            A longer lens with more camera distance gives a quieter product perspective. Zoom moves
            the camera when distance is automatic.
          </p>
          {number('Focus softness · %', optics.depthOfField * 100, 0, 60, 1, (v) =>
            edit({ depthOfField: v / 100 }),
          )}
          <details className="vb-camera-advanced">
            <summary>Dolly & tracking</summary>
            <p className="vb-hint">
              Small tracking moves reveal the hardware from a changing viewpoint.
              {!point && ' Leave distance at 0 for automatic framing.'}
            </p>
            <div className="vb-fields">
              {point ? (
                <>
                  {number('Camera distance', point.distance, 1, 100, 0.1, (v) =>
                    edit({ distanceStart: v }),
                  )}
                  {number('Track across', point.truck.x, -8, 8, 0.05, (v) => truck('x', false, v))}
                  {number('Track height', point.truck.y, -8, 8, 0.05, (v) => truck('y', false, v))}
                </>
              ) : (
                <>
                  {number('Camera distance start', optics.distanceStart ?? 0, 0, 100, 0.1, (v) =>
                    edit({
                      distanceStart: v > 0 ? v : undefined,
                      distanceEnd: v > 0 ? (optics.distanceEnd ?? v) : undefined,
                    }),
                  )}
                  {number('Camera distance end', optics.distanceEnd ?? 0, 0, 100, 0.1, (v) =>
                    edit({
                      distanceEnd: v > 0 ? v : undefined,
                      distanceStart: v > 0 ? (optics.distanceStart ?? v) : undefined,
                    }),
                  )}
                  {number('Track across start', optics.truckStart.x, -8, 8, 0.05, (v) =>
                    truck('x', false, v),
                  )}
                  {number('Track across end', optics.truckEnd.x, -8, 8, 0.05, (v) =>
                    truck('x', true, v),
                  )}
                  {number('Track height start', optics.truckStart.y, -8, 8, 0.05, (v) =>
                    truck('y', false, v),
                  )}
                  {number('Track height end', optics.truckEnd.y, -8, 8, 0.05, (v) =>
                    truck('y', true, v),
                  )}
                </>
              )}
            </div>
          </details>
          <details className="vb-camera-advanced">
            <summary>Precise aiming</summary>
            <div className="vb-fields">
              {(['x', 'y', 'z'] as const).map((axis) =>
                number(`Aim ${axis}`, optics.target[axis], -8, 8, 0.05, (v) =>
                  edit({
                    target: { ...optics.target, [axis]: v },
                    focus: { ...optics.target, [axis]: v },
                  }),
                ),
              )}
            </div>
          </details>
        </>
      )}
    </details>
  );
}
