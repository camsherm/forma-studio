import { writeProject, restoreMediaBlobs } from './storage';
import type { DeviceType, FinishType, CinemaPoint } from './types';
import { deviceFinish } from './device-catalog';

export type VideoTemplate = 'launch' | 'tour' | 'minimal' | 'cinematic' | 'hardware';
export type VideoAspect = 'landscape' | 'portrait' | 'square';
export type VideoMotion = 'glide' | 'turn' | 'still';
export interface VideoCameraKeyframe {
  progress: number;
  yaw: number;
  tilt: number;
  roll: number;
  zoom: number;
  elevation: number;
  offsetX: number;
  offsetY: number;
}
export interface VideoCameraOptics {
  focalLength: number;
  target: CinemaPoint;
  focus?: CinemaPoint;
  distanceStart?: number;
  distanceEnd?: number;
  truckStart: CinemaPoint;
  truckEnd: CinemaPoint;
  depthOfField: number;
}
export interface VideoOpticsKeyframe {
  progress: number;
  focalLength: number;
  distance: number;
  target: CinemaPoint;
  focus: CinemaPoint;
  truck: CinemaPoint;
  depthSoftness: number;
}
export interface VideoScene {
  id: string;
  title: string;
  subtitle: string;
  device: DeviceType;
  duration: number;
  motion: VideoMotion;
  fit: 'cover' | 'contain';
  mediaId?: string;
  composition?: 'split' | 'hero' | 'detail' | 'title' | 'outro' | 'device';
  background?: string;
  mediaStart?: number;
  mediaSpeed?: number;
  mediaFrozen?: boolean;
  screenCrop?: { x: number; y: number; width: number; height: number };
  deviceScale?: number;
  cameraYaw?: number;
  cameraTilt?: number;
  cameraRoll?: number;
  zoomStart?: number;
  zoomEnd?: number;
  yawEnd?: number;
  tiltEnd?: number;
  rollEnd?: number;
  elevationStart?: number;
  elevationEnd?: number;
  lighting?: 'studio' | 'cinema';
  finish?: FinishType;
  transition?: 'cut' | 'dissolve';
  transitionDuration?: number;
  cameraOffsetXStart?: number;
  cameraOffsetXEnd?: number;
  cameraOffsetYStart?: number;
  cameraOffsetYEnd?: number;
  cameraPath?: VideoCameraKeyframe[];
  cameraInterpolation?: 'flow' | 'rest';
  opticsPath?: VideoOpticsKeyframe[];
  motionBlur?: boolean;
  cameraOptics?: VideoCameraOptics;
  lightMode?: 'sweep' | 'directed';
  lightStart?: number;
  lightEnd?: number;
  lightAngleStart?: number;
  lightAngleEnd?: number;
}
export interface VideoProject {
  version: 1;
  name: string;
  template: VideoTemplate;
  aspect: VideoAspect;
  background: string;
  accent: string;
  scenes: VideoScene[];
}
export interface VideoAsset {
  id: string;
  name: string;
  blob: Blob;
  width: number;
  height: number;
  type: 'image' | 'video';
  url: string;
  media: HTMLImageElement | HTMLVideoElement;
  duration?: number;
}
export interface VideoSoundtrack {
  name: string;
  blob: Blob;
  volume: number;
}
export interface VideoProjectData {
  project: VideoProject;
  assets: VideoAsset[];
  soundtrack?: VideoSoundtrack;
}
export const MAX_VIDEO_SCENES = 12;
export const MAX_VIDEO_ASSETS = 12;
export const MAX_VIDEO_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_VIDEO_ASSET_BYTES = 180 * 1024 * 1024;
export const MAX_VIDEO_RECORDING_BYTES = 48 * 1024 * 1024;
export const MAX_VIDEO_RECORDING_DURATION = 300;
export const MAX_VIDEO_SOUNDTRACK_BYTES = 32 * 1024 * 1024;
export const VIDEO_ASPECTS: Record<VideoAspect, number> = {
  landscape: 16 / 9,
  portrait: 9 / 16,
  square: 1,
};
export const VIDEO_TEMPLATES: { id: VideoTemplate; name: string; description: string }[] = [
  {
    id: 'hardware',
    name: 'Product film',
    description: 'Rotate a 3D device and set the light for each shot.',
  },
  {
    id: 'cinematic',
    name: 'Cinematic',
    description: 'Alternate between title cards, full devices and screen details.',
  },
  {
    id: 'launch',
    name: 'Product launch',
    description: 'Pair a headline with each screen on a dark background.',
  },
  { id: 'tour', name: 'Feature tour', description: 'Walk through a task one screen at a time.' },
  { id: 'minimal', name: 'Minimal', description: 'Use a light backdrop and short captions.' },
];
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
const recordingTypes = new Set(['video/mp4', 'video/webm']);
const audioTypes = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/aac',
  'audio/ogg',
  'audio/webm',
  'audio/flac',
  'audio/x-flac',
]);
const devices = new Set(['iphone', 'duo', 'ipad', 'mac', 'watch']);
const motions = new Set(['glide', 'turn', 'still']);
const finishes = new Set(['titanium', 'silver', 'midnight', 'gold', 'glacier', 'burgundy']);
const id = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `scene-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const clean = (value: unknown, fallback: string, max: number) =>
  typeof value === 'string'
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max)
    : fallback;
const clamp = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
const color = (value: unknown, fallback: string) =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
/** Expand partial imported beats against the scene's endpoint fields. Existing
 * projects without a path keep their original endpoint-only camera behavior. */
export function normalizeCameraPath(
  value: unknown,
  scene: Partial<VideoScene>,
): VideoCameraKeyframe[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const start = {
    yaw: clamp(scene.cameraYaw, -12, -180, 180),
    tilt: clamp(scene.cameraTilt, 0, -40, 40),
    roll: clamp(scene.cameraRoll, 0, -40, 40),
    zoom: clamp(scene.zoomStart, 1, 0.45, 2.1),
    elevation: clamp(scene.elevationStart, 0, -0.5, 0.5),
    offsetX: clamp(scene.cameraOffsetXStart, 0, -0.75, 0.75),
    offsetY: clamp(scene.cameraOffsetYStart, 0, -0.75, 0.75),
  };
  const end = {
    yaw: clamp(scene.yawEnd, start.yaw, -180, 180),
    tilt: clamp(scene.tiltEnd, start.tilt, -40, 40),
    roll: clamp(scene.rollEnd, start.roll, -40, 40),
    zoom: clamp(scene.zoomEnd, start.zoom, 0.45, 2.1),
    elevation: clamp(scene.elevationEnd, start.elevation, -0.5, 0.5),
    offsetX: clamp(scene.cameraOffsetXEnd, start.offsetX, -0.75, 0.75),
    offsetY: clamp(scene.cameraOffsetYEnd, start.offsetY, -0.75, 0.75),
  };
  const points = new Map<number, VideoCameraKeyframe>();
  for (const raw of value.slice(0, 64)) {
    if (!raw || typeof raw !== 'object') continue;
    const beat = raw as Partial<VideoCameraKeyframe>;
    if (typeof beat.progress !== 'number' || !Number.isFinite(beat.progress)) continue;
    const progress = Math.round(Math.max(0, Math.min(1, beat.progress)) * 1_000_000) / 1_000_000;
    const at = (key: keyof typeof start) => start[key] + (end[key] - start[key]) * progress;
    points.set(progress, {
      progress,
      yaw: clamp(beat.yaw, at('yaw'), -180, 180),
      tilt: clamp(beat.tilt, at('tilt'), -40, 40),
      roll: clamp(beat.roll, at('roll'), -40, 40),
      zoom: clamp(beat.zoom, at('zoom'), 0.45, 2.1),
      elevation: clamp(beat.elevation, at('elevation'), -0.5, 0.5),
      offsetX: clamp(beat.offsetX, at('offsetX'), -0.75, 0.75),
      offsetY: clamp(beat.offsetY, at('offsetY'), -0.75, 0.75),
    });
  }
  if (!points.size) return undefined;
  const middle = [...points.values()]
    .filter((point) => point.progress > 0 && point.progress < 1)
    .sort((a, b) => a.progress - b.progress)
    .slice(0, 6);
  return [
    points.get(0) ?? { progress: 0, ...start },
    ...middle,
    points.get(1) ?? { progress: 1, ...end },
  ];
}
/** Physical lens shots are optional, so older files keep their original camera. */
export function normalizeCameraOptics(value: unknown): VideoCameraOptics | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Partial<VideoCameraOptics>;
  const point = (v: unknown, fallback: CinemaPoint = { x: 0, y: 0, z: 0 }): CinemaPoint => {
    const p = (v && typeof v === 'object' ? v : {}) as Partial<CinemaPoint>;
    return {
      x: clamp(p.x, fallback.x, -8, 8),
      y: clamp(p.y, fallback.y, -8, 8),
      z: clamp(p.z, fallback.z, -8, 8),
    };
  };
  const target = point(raw.target),
    truckStart = point(raw.truckStart);
  const start =
    typeof raw.distanceStart === 'number' && Number.isFinite(raw.distanceStart)
      ? clamp(raw.distanceStart, 4, 1, 100)
      : undefined;
  const end =
    typeof raw.distanceEnd === 'number' && Number.isFinite(raw.distanceEnd)
      ? clamp(raw.distanceEnd, 4, 1, 100)
      : start;
  return {
    focalLength: clamp(raw.focalLength, 85, 35, 135),
    target,
    truckStart,
    truckEnd: point(raw.truckEnd, truckStart),
    depthOfField: clamp(raw.depthOfField, 0, 0, 0.6),
    ...(raw.focus ? { focus: point(raw.focus, target) } : {}),
    ...(start !== undefined || end !== undefined
      ? { distanceStart: start ?? end, distanceEnd: end ?? start }
      : {}),
  };
}
/** Independent physical-camera beats. Omitted endpoints hold the nearest
 * authored view; absent paths leave every existing camera mode unchanged. */
export function normalizeOpticsPath(value: unknown): VideoOpticsKeyframe[] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const point = (v: unknown, fallback: CinemaPoint = { x: 0, y: 0, z: 0 }): CinemaPoint => {
    const p = (v && typeof v === 'object' ? v : {}) as Partial<CinemaPoint>;
    return {
      x: clamp(p.x, fallback.x, -8, 8),
      y: clamp(p.y, fallback.y, -8, 8),
      z: clamp(p.z, fallback.z, -8, 8),
    };
  };
  const points = new Map<number, VideoOpticsKeyframe>();
  for (const raw of value.slice(0, 96)) {
    if (!raw || typeof raw !== 'object') continue;
    const beat = raw as Partial<VideoOpticsKeyframe>;
    if (typeof beat.progress !== 'number' || !Number.isFinite(beat.progress)) continue;
    const progress = Math.round(clamp(beat.progress, 0, 0, 1) * 1_000_000) / 1_000_000,
      target = point(beat.target);
    points.set(progress, {
      progress,
      focalLength: clamp(beat.focalLength, 85, 35, 135),
      distance: clamp(beat.distance, 30, 1, 100),
      target,
      focus: point(beat.focus, target),
      truck: point(beat.truck),
      depthSoftness: clamp(beat.depthSoftness, 0, 0, 0.6),
    });
  }
  const sorted = [...points.values()].sort((a, b) => a.progress - b.progress);
  if (!sorted.length) return undefined;
  const copy = (beat: VideoOpticsKeyframe, progress = beat.progress): VideoOpticsKeyframe => ({
    ...beat,
    progress,
    target: { ...beat.target },
    focus: { ...beat.focus },
    truck: { ...beat.truck },
  });
  return [
    copy(points.get(0) ?? sorted[0], 0),
    ...sorted
      .filter((beat) => beat.progress > 0 && beat.progress < 1)
      .slice(0, 10)
      .map((beat) => copy(beat)),
    copy(points.get(1) ?? sorted[sorted.length - 1], 1),
  ];
}
export function defaultVideoProject(template: VideoTemplate = 'launch'): VideoProject {
  if (template === 'hardware') {
    // These are camera directions. Captions stay blank until the editor adds them.
    const shots = [
      {
        title: '',
        duration: 3,
        cameraYaw: 152,
        yawEnd: 180,
        cameraTilt: -6,
        tiltEnd: 0,
        zoomStart: 1.48,
        zoomEnd: 0.92,
        elevationStart: 0.13,
        elevationEnd: 0,
        lightStart: 0.83,
        lightEnd: 0.78,
        lightAngleStart: -30,
        lightAngleEnd: -2,
      },
      {
        title: '',
        duration: 5,
        cameraYaw: 180,
        yawEnd: 0,
        cameraTilt: 0,
        tiltEnd: 0,
        zoomStart: 0.92,
        zoomEnd: 0.92,
        elevationStart: 0,
        elevationEnd: 0,
        lightStart: 0.78,
        lightEnd: 1,
        lightAngleStart: -2,
        lightAngleEnd: 8,
      },
      {
        title: '',
        duration: 8,
        cameraYaw: 0,
        yawEnd: 0,
        cameraTilt: 0,
        tiltEnd: 0,
        zoomStart: 0.92,
        zoomEnd: 0.96,
        elevationStart: 0,
        elevationEnd: 0,
        lightStart: 1,
        lightEnd: 0.95,
        lightAngleStart: 8,
        lightAngleEnd: 12,
      },
      {
        title: '',
        duration: 5,
        cameraYaw: 0,
        yawEnd: -18,
        cameraTilt: 0,
        tiltEnd: 6,
        zoomStart: 0.96,
        zoomEnd: 1.64,
        elevationStart: 0,
        elevationEnd: 0.12,
        lightStart: 0.95,
        lightEnd: 1,
        lightAngleStart: 12,
        lightAngleEnd: -8,
      },
      {
        title: '',
        duration: 5,
        cameraYaw: -18,
        yawEnd: 28,
        cameraTilt: 6,
        tiltEnd: 0,
        zoomStart: 1.64,
        zoomEnd: 1.07,
        elevationStart: 0.12,
        elevationEnd: 0,
        lightStart: 1,
        lightEnd: 1.05,
        lightAngleStart: -8,
        lightAngleEnd: 5,
      },
      {
        title: '',
        duration: 4,
        cameraYaw: 28,
        yawEnd: 0,
        cameraTilt: 0,
        tiltEnd: 0,
        zoomStart: 1.07,
        zoomEnd: 0.86,
        elevationStart: 0,
        elevationEnd: 0,
        lightStart: 1.05,
        lightEnd: 0.9,
        lightAngleStart: 5,
        lightAngleEnd: 0,
      },
    ];
    return {
      version: 1,
      name: 'Untitled product film',
      template,
      aspect: 'landscape',
      background: '#101216',
      accent: '#a9c8ff',
      scenes: shots.map((shot, index) => ({
        id: id(),
        ...shot,
        subtitle: '',
        device: 'iphone',
        motion: 'glide',
        fit: 'contain',
        composition: 'device',
        mediaStart: 0,
        mediaSpeed: 1,
        screenCrop: { x: 0, y: 0, width: 1, height: 1 },
        deviceScale: 1,
        cameraRoll: 0,
        rollEnd: 0,
        lighting: 'cinema',
        lightMode: 'directed',
        finish: 'silver',
        transition: 'cut',
        cameraOffsetXStart: 0,
        cameraOffsetXEnd: 0,
        cameraOffsetYStart: index === 0 ? -0.29 : 0,
        cameraOffsetYEnd: 0,
        cameraPath:
          index === 1
            ? [0, 0.1, 0.76, 1].map((progress) => ({
                progress,
                yaw: progress <= 0.1 ? 180 : 0,
                tilt: 0,
                roll: 0,
                zoom: 0.92,
                elevation: 0,
                offsetX: 0,
                offsetY: 0,
              }))
            : normalizeCameraPath([{ progress: 0 }, { progress: 1 }], {
                ...shot,
                cameraOffsetYStart: index === 0 ? -0.29 : 0,
                cameraOffsetYEnd: 0,
              }),
      })),
    };
  }
  if (template === 'cinematic') {
    const compositions = ['title', 'hero', 'detail', 'detail', 'hero', 'outro'] as const;
    const titles = [
      'Forma',
      'Select a device',
      'Add a screenshot',
      'Set the angle',
      'Play the film',
      'Export',
    ];
    const subtitles = ['Studio', 'Choose a phone, tablet, watch or Mac.', '', '', '', ''];
    return {
      version: 1,
      name: 'Untitled film',
      template,
      aspect: 'landscape',
      background: '#f4f5f7',
      accent: '#007aff',
      scenes: titles.map((title, i) => ({
        id: id(),
        title,
        subtitle: subtitles[i],
        device: 'iphone',
        duration: [3, 5, 7, 5, 6, 4][i],
        motion: 'glide',
        fit: 'contain',
        composition: compositions[i],
        mediaStart: 0,
        mediaSpeed: 1,
        screenCrop: { x: 0, y: 0, width: 1, height: 1 },
        deviceScale: 1,
        cameraYaw: -12,
      })),
    };
  }
  const minimal = template === 'minimal',
    tour = template === 'tour';
  const titles = tour
    ? ['Choose a device', 'Add your screen', 'Export the scene']
    : minimal
      ? ['Forma', 'Studio', 'Video Builder']
      : ['Forma', 'Your first scene', 'Your first film'];
  const subtitles = tour
    ? [
        'Start with a phone, tablet, watch or Mac.',
        'Drop a screenshot onto the display.',
        'Save a still or a short film.',
      ]
    : ['', '', ''];
  return {
    version: 1,
    name: 'Untitled film',
    template,
    aspect: 'landscape',
    background: minimal ? '#f1efe9' : '#202020',
    accent: minimal ? '#817b65' : '#c7daa4',
    scenes: titles.map((title, i) => ({
      id: id(),
      title,
      subtitle: subtitles[i],
      device: 'iphone',
      duration: 5,
      motion: i === 1 ? 'turn' : 'glide',
      fit: 'contain',
    })),
  };
}
/** Normalize only known fields. Imported strings are drawn as text, never HTML. */
export function normalizeVideoProject(value: unknown): VideoProject {
  const p = (value && typeof value === 'object' ? value : {}) as Partial<VideoProject>;
  const template: VideoTemplate =
    p.template === 'tour' ||
    p.template === 'minimal' ||
    p.template === 'cinematic' ||
    p.template === 'hardware'
      ? p.template
      : 'launch';
  const defaults = defaultVideoProject(template);
  const scenes =
    Array.isArray(p.scenes) && p.scenes.length
      ? p.scenes.slice(0, MAX_VIDEO_SCENES)
      : defaults.scenes;
  const used = new Set<string>();
  return {
    version: 1,
    name: clean(p.name, defaults.name, 80),
    template,
    aspect: p.aspect === 'portrait' || p.aspect === 'square' ? p.aspect : 'landscape',
    background: color(p.background, defaults.background),
    accent: color(p.accent, defaults.accent),
    scenes: scenes.map((raw) => {
      const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<VideoScene>;
      let sceneId = clean(s.id, '', 100);
      if (!sceneId || used.has(sceneId)) sceneId = id();
      used.add(sceneId);
      const crop =
        s.screenCrop && typeof s.screenCrop === 'object'
          ? s.screenCrop
          : { x: 0, y: 0, width: 1, height: 1 };
      const x = clamp(crop.x, 0, 0, 0.98),
        y = clamp(crop.y, 0, 0, 0.98);
      const composition = ['split', 'hero', 'detail', 'title', 'outro', 'device'].includes(
        s.composition!,
      )
        ? s.composition!
        : template === 'hardware'
          ? 'device'
          : 'split';
      const device: DeviceType = devices.has(s.device!) ? s.device! : 'iphone';
      const yaw = clamp(s.cameraYaw, -12, -180, 180),
        tilt = clamp(s.cameraTilt, 0, -40, 40),
        roll = clamp(s.cameraRoll, 0, -40, 40),
        zoom = clamp(s.zoomStart, 1, 0.45, 2.1),
        elevation = clamp(s.elevationStart, 0, -0.5, 0.5),
        offsetX = clamp(s.cameraOffsetXStart, 0, -0.75, 0.75),
        offsetY = clamp(s.cameraOffsetYStart, 0, -0.75, 0.75);
      const cameraPath = normalizeCameraPath(s.cameraPath, s),
        opticsPath = normalizeOpticsPath(s.opticsPath);
      return {
        composition,
        ...(cameraPath ? { cameraPath } : {}),
        ...(opticsPath ? { opticsPath } : {}),
        ...(s.cameraInterpolation === 'flow' || s.cameraInterpolation === 'rest'
          ? { cameraInterpolation: s.cameraInterpolation }
          : {}),
        ...(typeof s.transitionDuration === 'number' && Number.isFinite(s.transitionDuration)
          ? { transitionDuration: clamp(s.transitionDuration, 0.2, 0.08, 1.2) }
          : {}),
        ...(s.motionBlur === true ? { motionBlur: true } : {}),
        ...(s.mediaFrozen === true ? { mediaFrozen: true } : {}),
        ...(normalizeCameraOptics(s.cameraOptics)
          ? { cameraOptics: normalizeCameraOptics(s.cameraOptics) }
          : {}),
        lightMode: s.lightMode === 'directed' ? 'directed' : 'sweep',
        lightStart: clamp(s.lightStart, 1, 0, 1.5),
        lightEnd: clamp(s.lightEnd, clamp(s.lightStart, 1, 0, 1.5), 0, 1.5),
        lightAngleStart: clamp(s.lightAngleStart, 0, -180, 180),
        lightAngleEnd: clamp(s.lightAngleEnd, clamp(s.lightAngleStart, 0, -180, 180), -180, 180),
        cameraTilt: tilt,
        cameraRoll: roll,
        zoomStart: zoom,
        zoomEnd: clamp(s.zoomEnd, zoom, 0.45, 2.1),
        yawEnd: clamp(s.yawEnd, yaw, -180, 180),
        tiltEnd: clamp(s.tiltEnd, tilt, -40, 40),
        rollEnd: clamp(s.rollEnd, roll, -40, 40),
        elevationStart: elevation,
        elevationEnd: clamp(s.elevationEnd, elevation, -0.5, 0.5),
        cameraOffsetXStart: offsetX,
        cameraOffsetXEnd: clamp(s.cameraOffsetXEnd, offsetX, -0.75, 0.75),
        cameraOffsetYStart: offsetY,
        cameraOffsetYEnd: clamp(s.cameraOffsetYEnd, offsetY, -0.75, 0.75),
        lighting: s.lighting === 'cinema' ? 'cinema' : 'studio',
        finish: deviceFinish(device, finishes.has(s.finish!) ? s.finish! : 'silver'),
        transition:
          s.transition === 'cut' || s.transition === 'dissolve'
            ? s.transition
            : template === 'hardware'
              ? 'cut'
              : 'dissolve',
        ...(typeof s.background === 'string' && /^#[0-9a-f]{6}$/i.test(s.background)
          ? { background: s.background }
          : {}),
        mediaStart: clamp(s.mediaStart, 0, 0, 600),
        mediaSpeed: clamp(s.mediaSpeed, 1, 0.25, 3),
        screenCrop: {
          x,
          y,
          width: clamp(crop.width, 1 - x, 0.02, 1 - x),
          height: clamp(crop.height, 1 - y, 0.02, 1 - y),
        },
        deviceScale: clamp(s.deviceScale, 1, 0.6, 1.6),
        cameraYaw: yaw,
        id: sceneId,
        title: clean(s.title, '', 100),
        subtitle: clean(s.subtitle, '', 180),
        device,
        duration: Math.round(clamp(s.duration, 5, 2, 12) * 10) / 10,
        motion: motions.has(s.motion!) ? s.motion! : 'glide',
        fit: s.fit === 'cover' ? 'cover' : 'contain',
        ...(typeof s.mediaId === 'string' && s.mediaId.length <= 100 ? { mediaId: s.mediaId } : {}),
      };
    }),
  };
}
export function totalDuration(project: VideoProject): number {
  return project.scenes.reduce((sum, s) => sum + s.duration, 0);
}
/** At a boundary the next scene owns the frame; the end holds the last scene. */
// An untouched starter was autosaved even if the visitor only opened the editor.
// Keep all authored projects, including any change to timing, titles or camera beats.
export function refreshStarter(data: VideoProjectData): VideoProject {
  const old = data.project;
  if (
    data.assets.length ||
    data.soundtrack ||
    old.template !== 'hardware' ||
    old.scenes.length !== 6 ||
    old.scenes[0].title !== 'A new perspective.'
  )
    return old;
  const fresh = defaultVideoProject('hardware');
  const original = [
    {
      title: 'A new perspective.',
      lightStart: 0.02,
      lightEnd: 0.58,
      lightAngleStart: -18,
      cameraTilt: 2,
      zoomStart: 1.05,
      zoomEnd: 1.05,
      elevationStart: 0,
      cameraOffsetYStart: 0,
      cameraYaw: 165,
    },
    { title: 'Made to feel effortless.', lightStart: 0.58, zoomStart: 1.05, zoomEnd: 1.05 },
    { title: 'Every detail.', zoomStart: 1.05, zoomEnd: 1.1 },
    {
      title: 'A little more possibility.',
      zoomStart: 1.1,
      zoomEnd: 1.3,
      yawEnd: -8,
      tiltEnd: 2,
      elevationEnd: 0,
    },
    {
      title: 'Beautiful from every angle.',
      cameraTilt: 2,
      zoomStart: 1.3,
      zoomEnd: 1.12,
      yawEnd: 8,
      elevationStart: 0,
      cameraYaw: -8,
    },
    { title: 'Make it yours.', zoomStart: 1.12, zoomEnd: 1, cameraYaw: 8 },
  ];
  const expected = normalizeVideoProject({
    ...fresh,
    scenes: fresh.scenes.map((scene, i) => {
      const shot = { ...scene, ...original[i], id: old.scenes[i].id };
      return {
        ...shot,
        cameraPath:
          i === 1
            ? scene.cameraPath?.map((beat) => ({ ...beat, zoom: 1.05 }))
            : normalizeCameraPath([{ progress: 0 }, { progress: 1 }], shot),
      };
    }),
  });
  return JSON.stringify(old) === JSON.stringify(expected) ? fresh : old;
}
export function sceneAt(
  project: VideoProject,
  time: number,
): { scene: VideoScene; index: number; localTime: number; progress: number; start: number } {
  const duration = totalDuration(project),
    t = Math.min(Math.max(0, Number.isFinite(time) ? time : 0), duration);
  let start = 0;
  for (let index = 0; index < project.scenes.length; index++) {
    const scene = project.scenes[index];
    if (t < start + scene.duration || index === project.scenes.length - 1) {
      const localTime = Math.max(0, Math.min(scene.duration, t - start));
      return { scene, index, localTime, progress: localTime / scene.duration, start };
    }
    start += scene.duration;
  }
  throw new Error('Add a scene before previewing your film.');
}
export function disposeVideoAssets(assets: readonly VideoAsset[]): void {
  for (const asset of assets) {
    if (asset.type === 'video') {
      const video = asset.media as HTMLVideoElement;
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    URL.revokeObjectURL(asset.url);
  }
}
function checkMediaBlob(blob: Blob): 'image' | 'video' {
  const video = recordingTypes.has(blob.type);
  if (!video && !imageTypes.has(blob.type))
    throw new Error('Choose a PNG, JPG, WebP, MP4, or WebM file.');
  if (!blob.size || blob.size > (video ? MAX_VIDEO_RECORDING_BYTES : MAX_VIDEO_IMAGE_BYTES))
    throw new Error(
      video
        ? 'Each screen recording must be between 1 byte and 48 MB.'
        : 'Each screenshot must be between 1 byte and 32 MB.',
    );
  return video ? 'video' : 'image';
}
export async function loadVideoAsset(
  file: Blob & { name?: string },
  assetId = id(),
  assetName = file.name,
): Promise<VideoAsset> {
  const type = checkMediaBlob(file),
    url = URL.createObjectURL(file);
  let media: HTMLImageElement | HTMLVideoElement | undefined;
  try {
    if (type === 'video') {
      const video = document.createElement('video');
      media = video;
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.loop = false;
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timeout);
          video.removeEventListener('loadeddata', ready);
          video.removeEventListener('error', failed);
        };
        const ready = () => {
          cleanup();
          resolve();
        };
        const failed = () => {
          cleanup();
          reject(
            new Error(
              'This recording cannot be decoded in this browser. Try an H.264 MP4 or supported WebM.',
            ),
          );
        };
        const timeout = setTimeout(() => {
          cleanup();
          reject(new Error('This recording took too long to open. Try a shorter H.264 MP4.'));
        }, 25_000);
        video.addEventListener('loadeddata', ready, { once: true });
        video.addEventListener('error', failed, { once: true });
        video.src = url;
        video.load();
        if (video.readyState >= 2) ready();
      });
      if (!Number.isFinite(video.duration) || video.duration <= 0)
        throw new Error(
          'This recording has no readable duration. Convert it to H.264 MP4 and try again.',
        );
      if (video.duration > MAX_VIDEO_RECORDING_DURATION)
        throw new Error('Choose a screen recording shorter than 5 minutes.');
      if (
        !video.videoWidth ||
        !video.videoHeight ||
        video.videoWidth * video.videoHeight > 64_000_000
      )
        throw new Error('This recording has unsupported dimensions. Try a 1080p recording.');
      return {
        id: assetId,
        name: clean(assetName, 'Screen recording', 120),
        blob: file,
        width: video.videoWidth,
        height: video.videoHeight,
        type,
        url,
        media: video,
        duration: video.duration,
      };
    }
    const image = new Image();
    media = image;
    image.src = url;
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error('This image took too long to open. Try a smaller screenshot.')),
        15000,
      );
      image.decode().then(
        () => {
          clearTimeout(timeout);
          resolve();
        },
        () => {
          clearTimeout(timeout);
          reject(
            new Error('This screenshot could not be opened. Choose another PNG, JPG, or WebP.'),
          );
        },
      );
    });
    if (
      !image.naturalWidth ||
      !image.naturalHeight ||
      image.naturalWidth * image.naturalHeight > 64_000_000
    )
      throw new Error('Choose a screenshot smaller than 64 megapixels.');
    return {
      id: assetId,
      name: clean(assetName, 'Screenshot', 120),
      blob: file,
      width: image.naturalWidth,
      height: image.naturalHeight,
      type,
      url,
      media: image,
    };
  } catch (error) {
    if (type === 'video' && media) {
      const video = media as HTMLVideoElement;
      video.pause();
      video.removeAttribute('src');
      video.load();
    }
    URL.revokeObjectURL(url);
    throw error;
  }
}
/** Seek a recording before rendering its deterministic output frame. The final
 * decoded frame holds when the scene outlasts its source; source audio is muted. */
export async function seekVideoAsset(
  asset: VideoAsset,
  time: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
  if (asset.type !== 'video') return;
  const video = asset.media as HTMLVideoElement;
  if (!Number.isFinite(video.duration) || video.duration <= 0)
    throw new Error('This recording has no readable duration. Choose another recording.');
  const target = Math.max(
    0,
    Math.min(Number.isFinite(time) ? time : 0, Math.max(0, video.duration - 1 / 120)),
  );
  video.pause();
  if (!video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - target) < 1 / 240)
    return;
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      video.removeEventListener('seeked', ready);
      video.removeEventListener('loadeddata', ready);
      video.removeEventListener('error', failed);
      signal?.removeEventListener('abort', cancelled);
      error ? reject(error) : resolve();
    };
    const ready = () => {
      if (!video.seeking && video.readyState >= 2) finish();
    };
    const failed = () =>
      finish(new Error('This recording could not seek to the next frame. Try an H.264 MP4.'));
    const cancelled = () => finish(new DOMException('Export cancelled.', 'AbortError'));
    const timeout = setTimeout(
      () => finish(new Error('The recording decoder took too long. Try a shorter H.264 MP4.')),
      8000,
    );
    video.addEventListener('seeked', ready);
    video.addEventListener('loadeddata', ready);
    video.addEventListener('error', failed, { once: true });
    signal?.addEventListener('abort', cancelled, { once: true });
    try {
      video.currentTime = target;
    } catch {
      failed();
    }
  });
}
type StoredAsset = Pick<
  VideoAsset,
  'id' | 'name' | 'blob' | 'width' | 'height' | 'type' | 'duration'
>;
function storedAssets(assets: readonly VideoAsset[]): StoredAsset[] {
  return assets.map(({ id, name, blob, width, height, type, duration }) => ({
    id,
    name,
    blob,
    width,
    height,
    type,
    ...(duration !== undefined ? { duration } : {}),
  }));
}
function checkAssets(assets: readonly { blob: Blob; id: string }[]): void {
  if (assets.some((a) => !a || !(a.blob instanceof Blob) || typeof a.id !== 'string' || !a.id))
    throw new Error('The project contains an unreadable media file.');
  if (assets.length > MAX_VIDEO_ASSETS) throw new Error('A film can contain up to 12 media files.');
  for (const asset of assets) checkMediaBlob(asset.blob);
  if (assets.reduce((sum, a) => sum + a.blob.size, 0) > MAX_VIDEO_ASSET_BYTES)
    throw new Error('Keep the total media size under 180 MB.');
  if (new Set(assets.map((a) => a.id)).size !== assets.length)
    throw new Error('The project contains duplicate media identifiers.');
}
function checkMediaReferences(project: VideoProject, assets: readonly { id: string }[]): void {
  const ids = new Set(assets.map((asset) => asset.id));
  if (project.scenes.some((scene) => scene.mediaId && !ids.has(scene.mediaId)))
    throw new Error('This project is missing a screenshot.');
}
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(
        new Error(
          'This browser cannot save projects locally. Download your project file to keep a copy.',
        ),
      );
      return;
    }
    const request = indexedDB.open('forma-video-builder', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('projects');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(new Error('Local saving is unavailable. Download your project file to keep a copy.'));
    request.onblocked = () =>
      reject(new Error('Close other Forma Video Builder tabs and try saving again.'));
  });
}
/** Keep only supported audio blobs; browser decoding remains the UI's boundary. */
export function validateVideoSoundtrack(value: unknown): VideoSoundtrack | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object') throw new Error('This project contains an unreadable soundtrack.');
  const track = value as Partial<VideoSoundtrack>;
  if (!(track.blob instanceof Blob) || !audioTypes.has(track.blob.type))
    throw new Error('Choose an MP3, WAV, M4A, AAC, OGG, WebM, or FLAC audio file.');
  if (!track.blob.size || track.blob.size > MAX_VIDEO_SOUNDTRACK_BYTES)
    throw new Error('The soundtrack must be smaller than 32 MB.');
  if (
    typeof track.volume !== 'number' ||
    !Number.isFinite(track.volume) ||
    track.volume < 0 ||
    track.volume > 1
  )
    throw new Error('The soundtrack volume must be between 0 and 100%.');
  return { name: clean(track.name, 'Soundtrack', 120), blob: track.blob, volume: track.volume };
}
export async function saveVideoProject(
  project: VideoProject,
  assets: readonly VideoAsset[],
  soundtrack?: VideoSoundtrack | null,
): Promise<void> {
  checkAssets(assets);
  const normalized = normalizeVideoProject(project);
  checkMediaReferences(normalized, assets);
  const track = validateVideoSoundtrack(soundtrack),
    db = await openDB();
  try {
    await writeProject(db, {
      project: normalized,
      assets: storedAssets(assets),
      ...(track ? { soundtrack: track } : {}),
    });
  } finally {
    db.close();
  }
}
export async function loadVideoProject(): Promise<VideoProjectData | null> {
  const db = await openDB();
  let data: { project: unknown; assets: StoredAsset[]; soundtrack?: unknown } | undefined;
  try {
    data = await new Promise((resolve, reject) => {
      const request = db.transaction('projects', 'readonly').objectStore('projects').get('current');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(
          new Error('Your saved film could not be opened. Open a downloaded project file instead.'),
        );
    });
  } finally {
    db.close();
  }
  if (!data) return null;
  if (!Array.isArray(data.assets))
    throw new Error('Your saved film is damaged. Open a downloaded project file instead.');
  restoreMediaBlobs(data);
  checkAssets(data.assets);
  const project = normalizeVideoProject(data.project);
  checkMediaReferences(project, data.assets);
  const soundtrack = validateVideoSoundtrack(data.soundtrack),
    assets: VideoAsset[] = [];
  try {
    for (const a of data.assets) assets.push(await loadVideoAsset(a.blob, a.id, a.name));
    return { project, assets, ...(soundtrack ? { soundtrack } : {}) };
  } catch (error) {
    disposeVideoAssets(assets);
    throw error;
  }
}
const blobDataURL = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () =>
      reject(new Error('This media file could not be added to your project file.'));
    reader.readAsDataURL(blob);
  });
export async function createVideoProjectFile(
  project: VideoProject,
  assets: readonly VideoAsset[],
  soundtrack?: VideoSoundtrack | null,
): Promise<Blob> {
  checkAssets(assets);
  const normalized = normalizeVideoProject(project);
  checkMediaReferences(normalized, assets);
  const track = validateVideoSoundtrack(soundtrack),
    exported = [];
  for (const asset of assets)
    exported.push({
      id: asset.id,
      name: asset.name,
      type: asset.type,
      data: await blobDataURL(asset.blob),
    });
  const audio = track
    ? { name: track.name, volume: track.volume, data: await blobDataURL(track.blob) }
    : undefined;
  return new Blob(
    [
      JSON.stringify({
        kind: 'forma-video-project',
        version: 1,
        project: normalized,
        assets: exported,
        ...(audio ? { soundtrack: audio } : {}),
      }),
    ],
    { type: 'application/json' },
  );
}
type SerializedSoundtrack = { name: string; volume: number; data: string };
export function validateVideoProjectFile(value: unknown): {
  project: VideoProject;
  assets: { id: string; name: string; type: 'image' | 'video'; data: string }[];
  soundtrack?: SerializedSoundtrack;
} {
  if (!value || typeof value !== 'object') throw new Error('Choose a Forma Video project file.');
  const file = value as {
    kind?: unknown;
    version?: unknown;
    project?: unknown;
    assets?: unknown;
    soundtrack?: unknown;
  };
  if (
    file.kind !== 'forma-video-project' ||
    file.version !== 1 ||
    !file.project ||
    typeof file.project !== 'object' ||
    !Array.isArray((file.project as VideoProject).scenes) ||
    !(file.project as VideoProject).scenes.length ||
    !Array.isArray(file.assets)
  )
    throw new Error('This is not a supported Forma Video project.');
  if (
    (file.project as VideoProject).scenes.length > MAX_VIDEO_SCENES ||
    file.assets.length > MAX_VIDEO_ASSETS
  )
    throw new Error('A film can contain up to 12 scenes and 12 screenshots.');
  const assets = file.assets.map((raw) => {
    if (!raw || typeof raw !== 'object')
      throw new Error('This project contains an unreadable media file.');
    const a = raw as { id?: unknown; name?: unknown; type?: unknown; data?: unknown };
    const match =
      typeof a.data === 'string'
        ? /^data:((?:image\/(?:png|jpeg|webp))|(?:video\/(?:mp4|webm)));base64,([A-Za-z0-9+/]+={0,2})$/.exec(
            a.data,
          )
        : null;
    if (typeof a.id !== 'string' || !a.id || a.id.length > 100 || !match)
      throw new Error('This project contains an unsupported media file.');
    const type: 'image' | 'video' = recordingTypes.has(match[1]) ? 'video' : 'image';
    if (a.type !== undefined && a.type !== type)
      throw new Error('This project has inconsistent media metadata.');
    const length = match[2].length,
      size = length * 0.75 - (match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0);
    if (size > (type === 'video' ? MAX_VIDEO_RECORDING_BYTES : MAX_VIDEO_IMAGE_BYTES))
      throw new Error(
        type === 'video'
          ? 'A recording in this project exceeds 48 MB.'
          : 'A screenshot in this project exceeds 32 MB.',
      );
    return {
      id: a.id,
      name: clean(a.name, type === 'video' ? 'Screen recording' : 'Screenshot', 120),
      type,
      data: match.input,
    };
  });
  if (new Set(assets.map((a) => a.id)).size !== assets.length)
    throw new Error('This project contains duplicate media identifiers.');
  if (
    assets.reduce((sum, a) => {
      const payload = a.data.slice(a.data.indexOf(',') + 1);
      return (
        sum + payload.length * 0.75 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0)
      );
    }, 0) > MAX_VIDEO_ASSET_BYTES
  )
    throw new Error('The project exceeds the 180 MB media limit.');
  const project = normalizeVideoProject(file.project);
  checkMediaReferences(project, assets);
  let soundtrack: SerializedSoundtrack | undefined;
  if (file.soundtrack !== undefined && file.soundtrack !== null) {
    if (typeof file.soundtrack !== 'object')
      throw new Error('This project contains an unreadable soundtrack.');
    const track = file.soundtrack as Partial<SerializedSoundtrack>;
    const match =
      typeof track.data === 'string'
        ? /^data:(audio\/[a-z0-9-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(track.data)
        : null;
    if (!match || !audioTypes.has(match[1]))
      throw new Error('This project contains an unsupported soundtrack.');
    if (match[2].length > Math.ceil(MAX_VIDEO_SOUNDTRACK_BYTES / 3) * 4)
      throw new Error('The soundtrack in this project exceeds 32 MB.');
    if (
      typeof track.volume !== 'number' ||
      !Number.isFinite(track.volume) ||
      track.volume < 0 ||
      track.volume > 1
    )
      throw new Error('The soundtrack volume must be between 0 and 100%.');
    soundtrack = {
      name: clean(track.name, 'Soundtrack', 120),
      volume: track.volume,
      data: track.data!,
    };
  }
  return { project, assets, ...(soundtrack ? { soundtrack } : {}) };
}
function dataURLBlob(data: string, label: string): Blob {
  const [header, payload] = data.split(',');
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  } catch {
    throw new Error(`This project contains a damaged ${label}.`);
  }
  return new Blob([bytes as BlobPart], { type: header.slice(5, header.indexOf(';')) });
}
export async function readVideoProjectFile(file: Blob): Promise<VideoProjectData> {
  if (file.size > 300 * 1024 * 1024) throw new Error('Choose a project file smaller than 300 MB.');
  let raw: unknown;
  try {
    raw = JSON.parse(await file.text());
  } catch {
    throw new Error('This project file could not be read. Choose a .forma-video file.');
  }
  const validated = validateVideoProjectFile(raw),
    assets: VideoAsset[] = [];
  try {
    for (const a of validated.assets)
      assets.push(await loadVideoAsset(dataURLBlob(a.data, 'media file'), a.id, a.name));
    const soundtrack = validated.soundtrack
      ? validateVideoSoundtrack({
          name: validated.soundtrack.name,
          volume: validated.soundtrack.volume,
          blob: dataURLBlob(validated.soundtrack.data, 'soundtrack'),
        })
      : undefined;
    return { project: validated.project, assets, ...(soundtrack ? { soundtrack } : {}) };
  } catch (error) {
    disposeVideoAssets(assets);
    throw error;
  }
}
