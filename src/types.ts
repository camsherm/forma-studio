export type DeviceType = 'iphone' | 'duo' | 'ipad' | 'mac' | 'watch';
export type MotionType = 'spin' | 'float' | 'orbit' | 'unfold' | 'focus' | 'still';
export type FoldDirection = 'left' | 'right' | 'up' | 'down';
export type FinishType = 'titanium' | 'silver' | 'midnight' | 'gold' | 'glacier' | 'burgundy';
export type LightingStyle = 'studio' | 'softbox' | 'rim';
export type CinemaLighting = 'softbox' | 'dark';
export type MediaSource = HTMLImageElement | HTMLVideoElement;
export interface CinemaPoint {
  x: number;
  y: number;
  z: number;
}
export interface CinemaCamera {
  /** Millimeters on a 36mm long-axis film gate; bounded to35–135mm. */
  focalLength?: number;
  /** Physical distance from the transformed target, in model world units.
   * When omitted, fit the device and interpret view.zoom as a camera dolly. */
  distance?: number;
  /** Look-at point in the retained hardware's local coordinates. */
  target?: CinemaPoint;
  /** World-space truck/pedestal offset added to target+(0,0,distance). */
  positionOffset?: CinemaPoint;
  /** Local hardware focus point; defaults to target and never samples UI pixels. */
  focus?: CinemaPoint;
}
export interface StudioView {
  x: number;
  y: number;
  z: number;
  zoom: number;
  elevation: number;
}
export interface DuoDisplaySnapshot {
  innerBlur: number;
  innerOpacity: number;
  coverBlur: number;
  coverOpacity: number;
  innerReveal: number;
}
export interface DuoManualTransition {
  fromAngle: number;
  toAngle: number;
  elapsed: number;
  duration: number;
  fromInside?: boolean;
}
export interface StudioConfig {
  device: DeviceType;
  finish: FinishType;
  background: string;
  environment?: import('./environments').Environment;
  backgroundStyle: 'gradient' | 'solid';
  motion: MotionType;
  duration: number;
  foldAngle: number;
  foldDirection: FoldDirection;
  foldBlur: boolean;
  duoTheme: 'wallpaper' | 'launcher';
  depthOfField: boolean;
  blurStrength: number;
  focusPoint: { x: number; y: number };
  scale: number;
  rotateX: number;
  rotateY: number;
  shadow: number;
  reflection: number;
  lightingStyle: LightingStyle;
  lightingDirection: number;
  /** Optional hardware-film rig. Omitted values retain the accepted studio lighting. */
  cinemaLighting?: CinemaLighting;
  /** Physical-light gain only, bounded to0–1.5. Default1 retains the original cinema rig. */
  cinemaIntensity?: number;
  /** Additive rotation of the cinematic light rig in degrees, bounded to±180. */
  cinemaLightAngle?: number;
  /** Optional physical product camera. Active only with cinemaLighting;
   * omitted values preserve the ordinary studio camera and model-scale zoom. */
  cinemaCamera?: CinemaCamera;
  /** Off-axis camera window in frame fractions. Positive x looks right (device left),
   * positive y looks down (device up). Each component is bounded to ±.75. */
  cameraOffset?: { x: number; y: number };
  fit: 'cover' | 'contain';
  crop: { x: number; y: number; zoom: number };
  coverFit: 'cover' | 'contain';
  coverCrop: { x: number; y: number; zoom: number };
  secondaryFit: 'cover' | 'contain';
  secondaryCrop: { x: number; y: number; zoom: number };
  duoDisplaySnapshot?: DuoDisplaySnapshot;
  /** Native phone captures already include the sensor silhouette. */
  screenSensor?: 'hardware' | 'source';
  aspect: 'landscape' | 'square' | 'portrait';
  view: StudioView;
}
export interface StudioEngineAPI {
  readonly canvas: HTMLCanvasElement;
  whenReady(): Promise<void>;
  update(config: StudioConfig): void;
  setMedia(
    source: MediaSource | null,
    secondary?: MediaSource | null,
    cover?: MediaSource | null,
  ): void;
  render(time: number, foldTransition?: DuoManualTransition | number): void;
  resize(width: number, height: number, pixelRatio?: number): void;
  resetView(): void;
  /** Release an ephemeral viewer's owned WebGL context as well as its assets. */
  dispose(releaseContext?: boolean): void;
  getSize(): { width: number; height: number; pixelRatio: number };
  setTransparent(transparent: boolean, floatingShadow?: boolean): void;
  getTransparent(): boolean;
  getFloatingShadow(): boolean;
}
export const DEFAULT_CONFIG: StudioConfig = {
  device: 'duo',
  finish: 'silver',
  background: '#202020',
  backgroundStyle: 'solid',
  motion: 'unfold',
  duration: 8.6,
  foldAngle: 180,
  foldDirection: 'left',
  foldBlur: true,
  duoTheme: 'wallpaper',
  depthOfField: false,
  blurStrength: 0.35,
  focusPoint: { x: 0.5, y: 0.5 },
  scale: 1,
  rotateX: 0,
  rotateY: 0,
  shadow: 0.25,
  reflection: 0,
  lightingStyle: 'studio',
  lightingDirection: 0,
  fit: 'cover',
  crop: { x: 50, y: 50, zoom: 1 },
  coverFit: 'cover',
  coverCrop: { x: 50, y: 50, zoom: 1 },
  secondaryFit: 'cover',
  secondaryCrop: { x: 50, y: 50, zoom: 1 },
  aspect: 'landscape',
  view: { x: 0, y: 0, z: 0, zoom: 1, elevation: 0 },
};
export const DEVICE_NAMES: Record<DeviceType, string> = {
  iphone: 'Phone',
  duo: 'Duo',
  ipad: 'Tablet',
  mac: 'Laptop',
  watch: 'Watch',
};
export const ASPECTS = { landscape: 16 / 10, square: 1, portrait: 9 / 16 };
