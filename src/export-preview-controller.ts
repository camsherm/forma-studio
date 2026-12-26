import type { MediaSource, StudioConfig, StudioEngineAPI } from './types';

export type ExportBackground = 'scene' | 'light' | 'dark' | 'transparent';
export type ExportPreviewState = { status: 'loading' | 'ready' | 'error'; message?: string };
export interface ExportPreviewOptions {
  config: StudioConfig;
  source: MediaSource | null;
  secondarySource: MediaSource | null;
  coverSource: MediaSource | null;
  /** A captured studio clock value. This viewer never advances a media clock. */
  time: number;
  background: ExportBackground;
  floatingShadow: boolean;
}

/** Shared by the preview and final export so the displayed composition agrees. */
export function exportPreviewConfig(
  config: StudioConfig,
  background: ExportBackground,
  floatingShadow?: boolean,
): StudioConfig {
  const result = structuredClone(config);
  if (background !== 'scene') delete result.environment;
  if (background === 'light') {
    result.background = '#f4f2ee';
    result.backgroundStyle = 'solid';
  }
  if (background === 'dark') {
    result.background = '#111111';
    result.backgroundStyle = 'solid';
  }
  if (floatingShadow !== undefined)
    result.shadow = floatingShadow ? Math.max(config.shadow, 0.25) : 0;
  return result;
}

type EngineModule = {
  StudioEngine: new (canvas: HTMLCanvasElement, config: StudioConfig) => StudioEngineAPI;
};
interface PreviewDependencies {
  loadEngine?: () => Promise<EngineModule>;
  readinessTimeout?: number;
}

/** An isolated, single-frame renderer. It owns its GPU resources, never the
 * supplied media, and has no animation or playback loop. */
export class ExportPreviewController {
  private engine: StudioEngineAPI | null = null;
  private boot: Promise<StudioEngineAPI> | null = null;
  private options: ExportPreviewOptions | null = null;
  private revision = 0;
  private disposed = false;
  private ready = false;
  private contextLost = false;
  private frame = 0;
  private watchdog: ReturnType<typeof setTimeout> | undefined;
  private observer: ResizeObserver;
  private loadEngine: () => Promise<EngineModule>;
  private readinessTimeout: number;

  constructor(
    private host: HTMLElement,
    private canvas: HTMLCanvasElement,
    private onState: (state: ExportPreviewState) => void,
    dependencies: PreviewDependencies = {},
  ) {
    this.loadEngine = dependencies.loadEngine ?? (() => import('./engine'));
    this.readinessTimeout = dependencies.readinessTimeout ?? 30000;
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(host);
    canvas.addEventListener('webglcontextlost', this.lost);
    canvas.addEventListener('webglcontextrestored', this.restored);
  }

  update(options: ExportPreviewOptions): void {
    if (this.disposed) return;
    // Snapshot configuration rather than retaining a caller's mutable object.
    // Images/videos are intentionally only borrowed; no play, pause or seek.
    this.options = { ...options, config: structuredClone(options.config) };
    const revision = ++this.revision;
    this.ready = false;
    this.cancelPaint();
    this.clearWatchdog();
    this.onState({ status: 'loading' });
    if (this.contextLost) return;
    this.watchdog = setTimeout(() => {
      if (!this.current(revision)) return;
      ++this.revision;
      this.ready = false;
      this.onState({ status: 'error', message: 'The preview is taking too long. Try again.' });
    }, this.readinessTimeout);
    void this.prepare(revision);
  }

  retry(): void {
    if (this.options) this.update(this.options);
  }

  private current(revision: number): boolean {
    return !this.disposed && !this.contextLost && revision === this.revision;
  }

  private async ensureEngine(): Promise<StudioEngineAPI> {
    if (this.engine) return this.engine;
    if (!this.boot) {
      this.boot = this.loadEngine().then((module) => {
        if (this.disposed || !this.options) throw new Error('Preview closed.');
        const engine = new module.StudioEngine(
          this.canvas,
          exportPreviewConfig(
            this.options.config,
            this.options.background,
            this.options.floatingShadow,
          ),
        );
        this.engine = engine;
        this.canvas.style.cursor = 'default';
        this.canvas.style.touchAction = 'auto';
        return engine;
      });
    }
    try {
      return await this.boot;
    } catch (error) {
      this.boot = null;
      throw error;
    }
  }

  private async prepare(revision: number): Promise<void> {
    try {
      const engine = await this.ensureEngine();
      if (!this.current(revision) || !this.options) return;
      const options = this.options;
      engine.update(
        exportPreviewConfig(options.config, options.background, options.floatingShadow),
      );
      engine.setMedia(options.source, options.secondarySource, options.coverSource);
      engine.setTransparent(options.background === 'transparent', options.floatingShadow);
      this.resize();
      await engine.whenReady();
      if (!this.current(revision) || this.engine !== engine) return;
      this.clearWatchdog();
      this.ready = true;
      this.schedulePaint();
    } catch (error) {
      if (!this.current(revision)) return;
      this.clearWatchdog();
      this.ready = false;
      this.onState({
        status: 'error',
        message: error instanceof Error ? error.message : 'The preview could not load. Try again.',
      });
    }
  }

  private resize = (): void => {
    if (this.disposed || !this.engine) return;
    const width = this.host.clientWidth,
      height = this.host.clientHeight;
    if (width <= 0 || height <= 0) return;
    // A modal needs a crisp composition, not a second export-sized framebuffer.
    const scale = Math.min(1, 900 / width, 720 / height);
    this.engine.resize(
      Math.max(2, Math.round(width * scale)),
      Math.max(2, Math.round(height * scale)),
      1,
    );
    if (this.ready) this.schedulePaint();
  };

  private schedulePaint(): void {
    if (this.frame || !this.ready || this.disposed || this.contextLost) return;
    const revision = this.revision;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.current(revision) || !this.ready || !this.engine || !this.options) return;
      if (this.host.clientWidth <= 0 || this.host.clientHeight <= 0) return;
      try {
        this.engine.render(Number.isFinite(this.options.time) ? this.options.time : 0);
        this.onState({ status: 'ready' });
      } catch (error) {
        this.ready = false;
        this.onState({
          status: 'error',
          message:
            error instanceof Error ? error.message : 'The preview could not render. Try again.',
        });
      }
    });
  }

  private lost = (): void => {
    if (this.disposed) return;
    this.contextLost = true;
    ++this.revision;
    this.ready = false;
    this.clearWatchdog();
    this.cancelPaint();
    this.onState({ status: 'loading' });
  };
  private restored = (): void => {
    // The engine's restoration listener also runs on this event. Awaiting its
    // readiness in prepare lets all synchronous GPU restoration finish first.
    if (this.disposed) return;
    this.contextLost = false;
    this.retry();
  };
  private clearWatchdog(): void {
    if (this.watchdog !== undefined) {
      clearTimeout(this.watchdog);
      this.watchdog = undefined;
    }
  }
  private cancelPaint(): void {
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ++this.revision;
    this.ready = false;
    this.clearWatchdog();
    this.cancelPaint();
    this.observer.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.canvas.removeEventListener('webglcontextrestored', this.restored);
    this.engine?.dispose(true);
    this.engine = null;
    this.options = null;
    this.boot = null;
  }
}
