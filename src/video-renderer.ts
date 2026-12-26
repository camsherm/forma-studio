import { StudioEngine } from './engine';
import { DEFAULT_CONFIG, type MediaSource, type StudioConfig, type StudioEngineAPI } from './types';
import {
  normalizeVideoProject,
  sceneAt,
  totalDuration,
  seekVideoAsset,
  type VideoProject,
  type VideoAsset,
  type VideoScene,
} from './video-project';
import {
  hardwareCameraAt,
  hardwareLightAt,
  hardwareExposureSamples,
  hardwareOpticsAt,
} from './video-camera';

const ease = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};
const luminance = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) * 0.2126 + ((n >> 8) & 255) * 0.7152 + (n & 255) * 0.0722) / 255;
};
function checkAbort(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
}
function awaitAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  checkAbort(signal);
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(new DOMException('Export cancelled.', 'AbortError'));
    };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}
function readinessDeadline<T>(
  promise: Promise<T>,
  milliseconds: number,
  message: string,
  signal: AbortSignal,
): Promise<T> {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      complete();
    };
    const aborted = () =>
      finish(() => reject(new DOMException('Film preview closed.', 'AbortError')));
    const timer = setTimeout(() => finish(() => reject(new Error(message))), milliseconds);
    signal.addEventListener('abort', aborted, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}
/** One renderer for the editor, image exports and every final video frame.
 * Only the detached device canvas owns a WebGL context. Captions stay crisp at
 * the requested output resolution, and do not inherit the editor's UI. */
export class VideoRenderer implements StudioEngineAPI {
  readonly canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D;
  private deviceCanvas: HTMLCanvasElement;
  private engine: StudioEngine;
  private project: VideoProject;
  private assets: readonly VideoAsset[];
  private width = 960;
  private height = 540;
  private pixelRatio = 1;
  private disposed = false;
  private transparent = false;
  private floatingShadow = false;
  private lifetime = new AbortController();
  private activeKey = '';
  private preparedDevices = new Set<string>();
  private preload: Promise<void> | null = null;
  private generation = 0;
  private fontsReady = false;
  private rect = { x: 0, y: 0, width: 1, height: 1 };
  private transitionCanvas = document.createElement('canvas');
  private transitionKey = '';
  private transitionIndex = -1;
  private exposureCanvas = document.createElement('canvas');

  constructor(
    canvas: HTMLCanvasElement,
    project: VideoProject,
    assets: readonly VideoAsset[] = [],
  ) {
    this.canvas = canvas;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('This browser could not start the film canvas.');
    this.context = context;
    this.project = normalizeVideoProject(project);
    this.assets = assets;
    this.deviceCanvas = document.createElement('canvas');
    this.engine = new StudioEngine(this.deviceCanvas, this.configFor(this.project.scenes[0]));
    this.engine.setTransparent(true);
    this.resize(
      canvas.clientWidth || 960,
      canvas.clientHeight || 540,
      Math.min(window.devicePixelRatio || 1, 2),
    );
  }
  setProject(project: VideoProject, assets: readonly VideoAsset[] = []): void {
    if (this.disposed) return;
    this.project = normalizeVideoProject(project);
    this.assets = assets;
    this.generation++;
    this.activeKey = '';
    this.transitionKey = '';
    this.layout();
  }
  private configFor(scene: VideoScene): StudioConfig {
    const hardware = this.project.template === 'hardware',
      cinematic = this.project.template === 'cinematic' || hardware;
    const macro = hardware && Math.abs(scene.cameraYaw ?? 0) > 90 && (scene.zoomStart ?? 1) > 1.25;
    return {
      ...structuredClone(DEFAULT_CONFIG),
      device: scene.device,
      finish: hardware ? (scene.finish ?? 'silver') : 'silver',
      screenSensor: cinematic && scene.mediaId && scene.device === 'iphone' ? 'source' : 'hardware',
      background: scene.background ?? this.project.background,
      backgroundStyle: 'solid',
      duration: scene.duration,
      motion: cinematic
        ? 'still'
        : scene.motion === 'still'
          ? 'still'
          : scene.motion === 'turn'
            ? 'orbit'
            : 'float',
      foldAngle: 180,
      foldDirection: 'left',
      depthOfField: macro,
      blurStrength: macro ? 0.12 : 0,
      focusPoint: { x: 0.46, y: 0.3 },
      fit: scene.fit,
      aspect: this.project.aspect,
      scale: (scene.device === 'duo' ? 1.05 : 1.16) * (scene.deviceScale ?? 1),
      rotateX: hardware ? (scene.cameraTilt ?? 0) : cinematic ? 0 : scene.device === 'mac' ? 0 : -3,
      rotateY: scene.cameraYaw ?? (scene.device === 'mac' ? -7 : -12),
      shadow: cinematic ? 0.12 : 0.18,
      reflection: hardware ? 0.65 : 0,
      lightingStyle: hardware ? 'rim' : 'studio',
      ...(hardware
        ? {
            cinemaLighting: scene.lighting === 'cinema' ? ('dark' as const) : ('softbox' as const),
            cameraOffset: { x: scene.cameraOffsetXStart ?? 0, y: scene.cameraOffsetYStart ?? 0 },
          }
        : {}),
      view: {
        x: 0,
        y: 0,
        z: hardware
          ? ((scene.cameraRoll ?? 0) * Math.PI) / 180
          : cinematic
            ? 0
            : scene.device === 'iphone'
              ? 0.035
              : 0,
        zoom: hardware ? (scene.zoomStart ?? 1) : 1,
        elevation: hardware ? (scene.elevationStart ?? 0) : 0,
      },
    };
  }
  private configure(scene: VideoScene): void {
    const asset = scene.mediaId ? this.assets.find((a) => a.id === scene.mediaId) : undefined;
    if (scene.mediaId && !asset)
      throw new Error('Scene media is missing. Choose a screen or restore the sample.');
    const key = JSON.stringify([
      scene,
      this.project.background,
      this.project.aspect,
      asset?.id,
      asset?.url,
    ]);
    if (key === this.activeKey) return;
    this.layout(scene);
    this.engine.update(this.configFor(scene));
    this.engine.setMedia(asset?.media ?? null, null, asset?.media ?? null);
    this.engine.setTransparent(true);
    this.activeKey = key;
  }
  private async preloadDevices(): Promise<void> {
    const generation = this.generation;
    for (const scene of this.project.scenes) {
      if (this.disposed) return;
      if (this.preparedDevices.has(scene.device)) continue;
      this.configure(scene);
      await this.waitForEngine();
      this.preparedDevices.add(scene.device);
    }
    if (typeof document.fonts !== 'undefined') {
      const fonts =
        typeof document.fonts.load === 'function'
          ? Promise.all(
              ['400 32px "Forma Sans"', '500 72px "Forma Sans"', '400 72px "Forma Display"'].map(
                (font) => document.fonts.load(font),
              ),
            ).then(() => document.fonts.ready)
          : document.fonts.ready;
      await readinessDeadline(
        fonts,
        15_000,
        'The film fonts took too long to load. Check your connection and retry.',
        this.lifetime.signal,
      );
    }
    this.fontsReady = true;
    this.activeKey = '';
    if (generation !== this.generation) return this.preloadDevices();
  }
  private waitForEngine(): Promise<void> {
    return readinessDeadline(
      this.engine.whenReady(),
      45_000,
      'The device preview took too long to load. Check your connection and retry.',
      this.lifetime.signal,
    );
  }
  async whenReady(): Promise<void> {
    if (this.disposed) throw new Error('This film preview has been closed.');
    if (
      this.fontsReady &&
      this.project.scenes.every((scene) => this.preparedDevices.has(scene.device)) &&
      !this.preload
    ) {
      await this.waitForEngine();
      return;
    }
    if (!this.preload)
      this.preload = this.preloadDevices().finally(() => {
        this.preload = null;
      });
    await this.preload;
  }
  async prepareFrame(time: number, signal?: AbortSignal): Promise<void> {
    checkAbort(signal);
    await awaitAbort(this.whenReady(), signal);
    checkAbort(signal);
    const { scene, index, localTime } = sceneAt(this.project, time);
    const blendDuration = scene.transitionDuration ?? 0.55;
    // Build the outgoing image at an exact source time. Scrubbing and offline
    // export therefore produce the same dissolve, independent of frame order.
    if (
      (this.project.template === 'cinematic' || this.project.template === 'hardware') &&
      scene.transition !== 'cut' &&
      index > 0 &&
      localTime < blendDuration
    ) {
      const key = `${this.generation}:${this.canvas.width}:${this.canvas.height}:${index}`;
      if (this.transitionKey !== key) {
        const previous = this.project.scenes[index - 1],
          end = Math.max(0, previous.duration - 1 / 30);
        this.configure(previous);
        await this.seekScene(previous, end, signal);
        await awaitAbort(this.waitForEngine(), signal);
        this.drawFrame(previous, index - 1, end);
        this.transitionCanvas.width = this.canvas.width;
        this.transitionCanvas.height = this.canvas.height;
        this.transitionCanvas.getContext('2d')!.drawImage(this.canvas, 0, 0);
        this.transitionKey = key;
        this.transitionIndex = index;
      }
    }
    this.configure(scene);
    await this.seekScene(scene, localTime, signal);
    await awaitAbort(this.waitForEngine(), signal);
    checkAbort(signal);
  }
  private async seekScene(scene: VideoScene, time: number, signal?: AbortSignal): Promise<void> {
    const asset = this.assets.find((a) => a.id === scene.mediaId);
    if (asset)
      await seekVideoAsset(
        asset,
        (scene.mediaStart ?? 0) + (scene.mediaFrozen ? 0 : time * (scene.mediaSpeed ?? 1)),
        signal,
      );
  }
  private layout(scene = this.project.scenes[0]): void {
    const w = this.width * this.pixelRatio,
      h = this.height * this.pixelRatio;
    const cinematic = this.project.template === 'cinematic',
      reverse = this.project.scenes.indexOf(scene) % 2 === 0;
    if (this.project.template === 'hardware') this.rect = { x: 0, y: 0, width: w, height: h };
    else if (cinematic && this.project.aspect === 'landscape')
      this.rect = {
        x: w * (reverse ? 0.015 : 0.445),
        y: h * 0.025,
        width: w * 0.54,
        height: h * 0.95,
      };
    else if (this.project.aspect === 'landscape')
      this.rect = { x: w * 0.455, y: h * 0.015, width: w * 0.54, height: h * 0.97 };
    else if (this.project.aspect === 'portrait')
      this.rect = { x: w * 0.04, y: h * 0.295, width: w * 0.92, height: h * 0.67 };
    else this.rect = { x: w * 0.14, y: h * 0.29, width: w * 0.72, height: h * 0.7 };
    this.engine.resize(
      Math.max(2, Math.round(this.rect.width)),
      Math.max(2, Math.round(this.rect.height)),
      1,
    );
  }
  resize(width: number, height: number, pixelRatio = 1): void {
    if (this.disposed) return;
    this.width = Math.max(2, Math.round(width));
    this.height = Math.max(2, Math.round(height));
    this.pixelRatio = Math.max(0.25, Math.min(4, pixelRatio));
    this.canvas.width = Math.round(this.width * this.pixelRatio);
    this.canvas.height = Math.round(this.height * this.pixelRatio);
    this.activeKey = '';
    this.transitionKey = '';
    this.transitionIndex = -1;
    this.layout();
  }
  private lines(text: string, width: number): string[] {
    const result: string[] = [];
    for (const paragraph of text.split('\n')) {
      const words = paragraph.split(/\s+/).filter(Boolean);
      let current = '';
      for (const word of words) {
        if (this.context.measureText(word).width > width) {
          if (current) {
            result.push(current);
            current = '';
          }
          let chunk = '';
          for (const char of word) {
            if (chunk && this.context.measureText(chunk + char).width > width) {
              result.push(chunk);
              chunk = char;
            } else chunk += char;
          }
          current = chunk;
          continue;
        }
        const candidate = current ? `${current} ${word}` : word;
        if (current && this.context.measureText(candidate).width > width) {
          result.push(current);
          current = word;
        } else current = candidate;
      }
      result.push(current);
    }
    return result;
  }
  private text(scene: VideoScene, localTime: number, alpha: number): void {
    const c = this.context,
      w = this.canvas.width,
      h = this.canvas.height,
      landscape = this.project.aspect === 'landscape',
      portrait = this.project.aspect === 'portrait',
      light = luminance(this.project.background) > 0.58;
    const maxWidth = landscape ? w * 0.365 : w * 0.83,
      cx = landscape ? w * 0.075 : w * 0.5;
    let fontSize = landscape ? h * 0.102 : portrait ? w * 0.086 : w * 0.073;
    const serif = this.project.template === 'minimal';
    let titleLines: string[] = [];
    for (let i = 0; i < 14; i++) {
      c.font = `${serif ? '400' : '500'} ${fontSize}px "${serif ? 'Forma Display' : 'Forma Sans'}", ${serif ? 'Georgia' : 'Arial'}, ${serif ? 'serif' : 'sans-serif'}`;
      titleLines = this.lines(scene.title, maxWidth);
      if (titleLines.length <= (landscape ? 4 : 3)) break;
      fontSize *= 0.93;
    }
    let subtitleSize = landscape ? h * 0.029 : portrait ? w * 0.031 : w * 0.027;
    let subtitleLines: string[] = [],
      titleHeight = 0,
      subHeight = 0,
      gap = 0,
      blockHeight = 0;
    for (let i = 0; i < 20; i++) {
      c.font = `${serif ? '400' : '500'} ${fontSize}px "${serif ? 'Forma Display' : 'Forma Sans'}", ${serif ? 'Georgia' : 'Arial'}, ${serif ? 'serif' : 'sans-serif'}`;
      titleLines = this.lines(scene.title, maxWidth);
      c.font = `400 ${subtitleSize}px "Forma Sans", Arial, sans-serif`;
      subtitleLines = scene.subtitle ? this.lines(scene.subtitle, maxWidth) : [];
      titleHeight = titleLines.length * fontSize * 1.08;
      subHeight = subtitleLines.length * subtitleSize * 1.5;
      gap = subtitleLines.length ? fontSize * 0.36 : 0;
      blockHeight = titleHeight + subHeight + gap;
      if (blockHeight <= (landscape ? h * 0.78 : h * 0.205)) break;
      fontSize *= 0.93;
      subtitleSize *= 0.93;
    }
    const baseY = landscape ? h * 0.49 - blockHeight / 2 : portrait ? h * 0.075 : h * 0.065;
    const entrance = ease(localTime / 0.7),
      offset = (1 - entrance) * h * 0.025;
    c.save();
    c.globalAlpha = alpha;
    c.translate(0, offset);
    c.textAlign = landscape ? 'left' : 'center';
    c.textBaseline = 'top';
    // A quiet accent acts as a scene marker, not a second competing headline.
    c.fillStyle = this.project.accent;
    if (this.project.template === 'tour') {
      c.font = `500 ${h * 0.019}px "Forma Sans", Arial, sans-serif`;
      c.fillText(
        `FEATURE ${String(this.project.scenes.indexOf(scene) + 1).padStart(2, '0')}`,
        cx,
        baseY - fontSize * 0.52,
      );
    } else
      c.fillRect(
        landscape ? cx : cx - w * 0.022,
        baseY - fontSize * 0.4,
        landscape ? w * 0.045 : w * 0.044,
        Math.max(2, h * 0.003),
      );
    c.fillStyle = light ? '#202020' : '#f4f2ee';
    c.font = `${serif ? '400' : '500'} ${fontSize}px "${serif ? 'Forma Display' : 'Forma Sans'}", ${serif ? 'Georgia' : 'Arial'}, ${serif ? 'serif' : 'sans-serif'}`;
    titleLines.forEach((line, i) => c.fillText(line, cx, baseY + i * fontSize * 1.08));
    c.fillStyle = light ? '#62615c' : '#b4b5ae';
    c.font = `400 ${subtitleSize}px "Forma Sans", Arial, sans-serif`;
    subtitleLines.forEach((line, i) =>
      c.fillText(line, cx, baseY + titleHeight + gap + i * subtitleSize * 1.5),
    );
    c.restore();
  }
  private cinematicText(scene: VideoScene, index: number, time: number): void {
    const c = this.context,
      w = this.canvas.width,
      h = this.canvas.height,
      landscape = this.project.aspect === 'landscape';
    const reverse = index % 2 === 0,
      light = luminance(scene.background ?? this.project.background) > 0.58;
    const x = landscape ? (reverse ? w * 0.6 : w * 0.085) : w * 0.5,
      maxWidth = landscape ? w * 0.32 : w * 0.82;
    let size = landscape ? h * 0.07 : w * 0.085,
      lines: string[] = [];
    for (let i = 0; i < 18; i++) {
      c.font = `500 ${size}px "Forma Sans", Arial, sans-serif`;
      lines = this.lines(scene.title, maxWidth);
      if (lines.length <= (landscape ? 3 : 2)) break;
      size *= 0.94;
    }
    const subSize = landscape ? h * 0.024 : w * 0.03;
    c.font = `400 ${subSize}px "Forma Sans", Arial, sans-serif`;
    const subs = this.lines(scene.subtitle, maxWidth);
    const height =
        lines.length * size * 1.13 +
        (scene.subtitle ? size * 0.38 + subs.length * subSize * 1.5 : 0),
      y = landscape ? h * 0.48 - height / 2 : h * 0.065;
    c.save();
    c.translate(0, (1 - ease(time / 0.9)) * h * 0.012);
    c.textAlign = landscape ? 'left' : 'center';
    c.textBaseline = 'top';
    c.fillStyle = light ? '#171a21' : '#f7f8fb';
    c.font = `500 ${size}px "Forma Sans", Arial, sans-serif`;
    lines.forEach((line, i) => c.fillText(line, x, y + i * size * 1.13));
    c.font = `400 ${subSize}px "Forma Sans", Arial, sans-serif`;
    c.fillStyle = light ? '#666d79' : '#aeb6c6';
    if (scene.subtitle)
      subs.forEach((line, i) =>
        c.fillText(line, x, y + lines.length * size * 1.13 + size * 0.38 + i * subSize * 1.5),
      );
    c.restore();
  }
  private brand(scene: VideoScene, time: number): void {
    const c = this.context,
      w = this.canvas.width,
      h = this.canvas.height,
      portrait = this.project.aspect === 'portrait',
      light = luminance(scene.background ?? this.project.background) > 0.58,
      asset = this.assets.find((a) => a.id === scene.mediaId);
    const unit = portrait ? w : h,
      icon = unit * 0.145,
      center = h * 0.47;
    let titleSize = unit * 0.088,
      subSize = unit * 0.025;
    const rise = (1 - ease(time / 1.1)) * unit * 0.014;
    c.save();
    c.translate(0, rise);
    c.textAlign = 'center';
    c.textBaseline = 'top';
    if (asset) {
      c.save();
      const x = (w - icon) / 2,
        y = center - unit * 0.195;
      c.shadowColor = '#09244818';
      c.shadowBlur = unit * 0.034;
      c.shadowOffsetY = unit * 0.012;
      c.fillStyle = '#fff';
      c.beginPath();
      c.roundRect(x, y, icon, icon, icon * 0.235);
      c.fill();
      c.shadowColor = 'transparent';
      c.clip();
      c.drawImage(asset.media, x, y, icon, icon);
      c.restore();
    }
    let titleLines: string[] = [];
    for (let i = 0; i < 30; i++) {
      c.font = `500 ${titleSize}px "Forma Sans", Arial, sans-serif`;
      titleLines = this.lines(scene.title, w * 0.78);
      if (titleLines.length <= 2 && titleLines.length * titleSize < unit * 0.2) break;
      titleSize *= 0.93;
    }
    c.fillStyle = light ? '#171a21' : '#f7f8fb';
    c.font = `500 ${titleSize}px "Forma Sans", Arial, sans-serif`;
    titleLines.forEach((line, i) =>
      c.fillText(line, w / 2, center + unit * 0.005 + i * titleSize * 1.1),
    );
    c.font = `400 ${subSize}px "Forma Sans", Arial, sans-serif`;
    c.fillStyle = light ? '#6a707c' : '#b3bac7';
    let lines = this.lines(scene.subtitle, w * 0.8);
    while (lines.length * subSize > unit * 0.17 && subSize > unit * 0.014) {
      subSize *= 0.93;
      c.font = `400 ${subSize}px "Forma Sans", Arial, sans-serif`;
      lines = this.lines(scene.subtitle, w * 0.8);
    }
    lines.forEach((line, i) => {
      const isAddress =
        scene.composition === 'outro' &&
        /^(?:https?:\/\/)?[\w.-]+\.[a-z]{2,}(?:\/.*)?$/i.test(line.trim());
      c.font = `${isAddress ? '500' : '400'} ${isAddress ? subSize * 1.2 : subSize}px "Forma Sans", Arial, sans-serif`;
      c.fillText(
        line,
        w / 2,
        center + unit * 0.005 + titleLines.length * titleSize * 1.28 + i * subSize * 1.65,
      );
    });
    c.restore();
  }
  private detail(scene: VideoScene, index: number, time: number): void {
    const asset = this.assets.find((a) => a.id === scene.mediaId);
    if (!asset) {
      this.engine.render(time);
      this.context.drawImage(
        this.deviceCanvas,
        this.rect.x,
        this.rect.y,
        this.rect.width,
        this.rect.height,
      );
      return;
    }
    const c = this.context,
      w = this.canvas.width,
      h = this.canvas.height,
      landscape = this.project.aspect === 'landscape',
      reverse = index % 2 === 0,
      crop = scene.screenCrop ?? { x: 0, y: 0, width: 1, height: 1 };
    const sw = asset.width * crop.width,
      sh = asset.height * crop.height;
    const box = landscape
      ? { x: w * (reverse ? 0.065 : 0.47), y: h * 0.12, w: w * 0.46, h: h * 0.76 }
      : { x: w * 0.08, y: h * 0.31, w: w * 0.84, h: h * 0.61 };
    const scale =
      Math.min(box.w / sw, box.h / sh) *
      (1 + (scene.motion === 'still' ? 0 : ease(time / scene.duration) * 0.022));
    const dw = sw * scale,
      dh = sh * scale,
      x = box.x + (box.w - dw) / 2,
      y = box.y + (box.h - dh) / 2,
      r = Math.min(dw, dh) * 0.035;
    c.save();
    c.shadowColor = '#10294a1c';
    c.shadowBlur = h * 0.045;
    c.shadowOffsetY = h * 0.018;
    c.fillStyle = '#fff';
    c.beginPath();
    c.roundRect(x, y, dw, dh, r);
    c.fill();
    c.shadowColor = 'transparent';
    c.clip();
    c.drawImage(asset.media, asset.width * crop.x, asset.height * crop.y, sw, sh, x, y, dw, dh);
    c.restore();
    c.save();
    c.strokeStyle = '#15345d0c';
    c.lineWidth = Math.max(1, h / 1080);
    c.beginPath();
    c.roundRect(x, y, dw, dh, r);
    c.stroke();
    c.restore();
  }
  private drawFrame(scene: VideoScene, index: number, localTime: number): void {
    const c = this.context,
      w = this.canvas.width,
      h = this.canvas.height;
    c.save();
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    c.fillStyle = scene.background ?? this.project.background;
    c.fillRect(0, 0, w, h);
    if (this.project.template === 'hardware') {
      // The entire frame is a single physical camera view. UI recordings stay
      // mapped to the retained display through zoom, perspective and lighting.
      const config = this.configFor(scene),
        radial = c.createRadialGradient(w * 0.5, h * 0.46, 0, w * 0.5, h * 0.46, w * 0.54);
      radial.addColorStop(
        0,
        luminance(scene.background ?? this.project.background) > 0.58 ? '#ffffff20' : '#778aa312',
      );
      radial.addColorStop(1, '#00000000');
      c.fillStyle = radial;
      c.fillRect(0, 0, w, h);
      const at = (time: number): StudioConfig => {
        const pose = hardwareCameraAt(scene, time),
          light = hardwareLightAt(scene, time),
          optics = hardwareOpticsAt(scene, time);
        const macroStrength =
          optics?.depthOfField ??
          (Math.abs(pose.yaw) > 90
            ? Math.min(0.12, Math.max(0, (pose.zoom - 1.2) / 0.35) * 0.12)
            : 0);
        return {
          ...config,
          rotateX: pose.tilt,
          rotateY: pose.yaw,
          depthOfField: macroStrength > 0.0001,
          blurStrength: macroStrength,
          cinemaCamera: optics?.camera,
          cinemaIntensity: light.intensity,
          cinemaLightAngle: light.angle,
          cameraOffset: { x: pose.offsetX, y: pose.offsetY },
          view: {
            ...config.view,
            z: (pose.roll * Math.PI) / 180,
            zoom: pose.zoom,
            elevation: pose.elevation,
          },
        };
      };
      const samples = hardwareExposureSamples(scene, localTime);
      if (samples.length === 1) {
        this.engine.update(at(localTime));
        this.engine.render(localTime);
        c.drawImage(this.deviceCanvas, 0, 0, w, h);
      } else {
        const exposure = this.exposureCanvas;
        if (exposure.width !== w || exposure.height !== h) {
          exposure.width = w;
          exposure.height = h;
        }
        const accumulated = exposure.getContext('2d')!;
        accumulated.clearRect(0, 0, w, h);
        accumulated.save();
        accumulated.globalCompositeOperation = 'lighter';
        for (const sample of samples) {
          this.engine.update(at(sample.time));
          this.engine.render(sample.time);
          accumulated.globalAlpha = sample.weight;
          accumulated.drawImage(this.deviceCanvas, 0, 0, w, h);
        }
        accumulated.restore();
        this.engine.update(at(localTime));
        c.drawImage(exposure, 0, 0, w, h);
      }
      this.hardwareCaption(scene, index, localTime);
      c.restore();
      return;
    }
    if (this.project.template === 'cinematic') {
      if (scene.composition === 'title' || scene.composition === 'outro')
        this.brand(scene, localTime);
      else {
        if (scene.composition === 'detail') this.detail(scene, index, localTime);
        else {
          const config = this.configFor(scene),
            p = ease(localTime / scene.duration),
            moving = scene.motion !== 'still';
          this.engine.update({
            ...config,
            rotateY:
              (scene.cameraYaw ?? -5) +
              (moving ? (p - 0.5) * (scene.motion === 'turn' ? 9 : 3) : 0),
          });
          this.engine.render(localTime);
          const scale = moving ? 1.025 - 0.025 * p : 1,
            r = this.rect;
          c.drawImage(
            this.deviceCanvas,
            r.x - (r.width * (scale - 1)) / 2,
            r.y - (r.height * (scale - 1)) / 2,
            r.width * scale,
            r.height * scale,
          );
        }
        this.cinematicText(scene, index, localTime);
      }
      c.restore();
      return;
    }
    // Soft, low-contrast light behind the hardware gives physical depth without
    // obscuring a screenshot or baking editor chrome into a film.
    if (this.project.template !== 'minimal') {
      const r = this.rect,
        g = c.createRadialGradient(
          r.x + r.width * 0.5,
          r.y + r.height * 0.5,
          0,
          r.x + r.width * 0.5,
          r.y + r.height * 0.5,
          r.height * 0.63,
        );
      g.addColorStop(0, '#ffffff0c');
      g.addColorStop(1, '#ffffff00');
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
    }
    const incoming = index > 0 ? ease(localTime / 0.28) : 1;
    const outgoing =
      index < this.project.scenes.length - 1 ? ease((scene.duration - localTime) / 0.28) : 1;
    const alpha = Math.min(incoming, outgoing);
    this.engine.render(localTime);
    c.globalAlpha = alpha;
    const lift = (1 - ease(localTime / 0.7)) * h * 0.024;
    c.drawImage(
      this.deviceCanvas,
      this.rect.x,
      this.rect.y + lift,
      this.rect.width,
      this.rect.height,
    );
    c.globalAlpha = 1;
    this.text(scene, localTime, alpha);
    c.restore();
  }
  private hardwareCaption(scene: VideoScene, index: number, time: number): void {
    if (!scene.title && !scene.subtitle) return;
    const c = this.context,
      w = this.canvas.width,
      h = this.canvas.height,
      landscape = this.project.aspect === 'landscape',
      light = luminance(scene.background ?? this.project.background) > 0.58,
      last = index === this.project.scenes.length - 1;
    const unit = landscape ? h : w,
      maxWidth = landscape ? w * (last ? 0.28 : 0.24) : w * 0.78,
      x = landscape ? w * (last ? 0.115 : 0.072) : w * 0.5,
      y = landscape ? h * (last ? 0.43 : 0.83) : h * 0.86;
    const start = last ? 0.15 : 0.6,
      alpha = ease((time - start) / 0.7) * (last ? 1 : ease((scene.duration - time) / 0.25));
    if (alpha <= 0) return;
    let size = unit * (last ? 0.054 : 0.022);
    c.save();
    c.globalAlpha = alpha;
    c.textAlign = landscape ? 'left' : 'center';
    c.textBaseline = 'top';
    let lines: string[] = [];
    for (let i = 0; i < 22; i++) {
      c.font = `500 ${size}px "Forma Sans", Arial, sans-serif`;
      lines = this.lines(scene.title, maxWidth);
      if (lines.length <= (last ? 2 : 3)) break;
      size *= 0.94;
    }
    c.fillStyle = light ? '#151a23' : '#f4f7fc';
    lines.forEach((line, i) => c.fillText(line, x, y + i * size * 1.2));
    if (scene.subtitle) {
      const sub = unit * (last ? 0.024 : 0.0175);
      c.font = `400 ${sub}px "Forma Sans", Arial, sans-serif`;
      c.fillStyle = light ? '#606975' : '#a9b5c5';
      this.lines(scene.subtitle, maxWidth).forEach((line, i) =>
        c.fillText(line, x, y + lines.length * size * 1.2 + unit * 0.014 + i * sub * 1.5),
      );
    }
    c.restore();
  }
  render(time: number): void {
    if (this.disposed) return;
    const { scene, index, localTime } = sceneAt(this.project, time);
    const blendDuration = scene.transitionDuration ?? 0.55;
    this.configure(scene);
    this.drawFrame(scene, index, localTime);
    if (
      (this.project.template === 'cinematic' || this.project.template === 'hardware') &&
      scene.transition !== 'cut' &&
      this.transitionIndex === index &&
      localTime < blendDuration
    ) {
      const c = this.context;
      c.save();
      c.globalAlpha = 1 - ease(localTime / blendDuration);
      c.drawImage(this.transitionCanvas, 0, 0);
      c.restore();
    }
  }
  update(_config: StudioConfig): void {
    /* Scene state belongs to the film project. */
  }
  setMedia(
    _source: MediaSource | null,
    _secondary?: MediaSource | null,
    _cover?: MediaSource | null,
  ): void {
    /* Screens are assigned per scene. */
  }
  resetView(): void {
    this.engine.resetView();
    this.activeKey = '';
  }
  getSize() {
    return { width: this.width, height: this.height, pixelRatio: this.pixelRatio };
  }
  setTransparent(transparent: boolean, floatingShadow = false): void {
    this.transparent = transparent;
    this.floatingShadow = floatingShadow;
  }
  getTransparent() {
    return this.transparent;
  }
  getFloatingShadow() {
    return this.floatingShadow;
  }
  getDuration() {
    return totalDuration(this.project);
  }
  dispose(releaseContext = true): void {
    if (this.disposed) return;
    this.disposed = true;
    this.lifetime.abort();
    this.engine.dispose(releaseContext);
    this.canvas.width = 2;
    this.canvas.height = 2;
  }
}
