import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_CONFIG, type StudioConfig, type StudioEngineAPI } from './types';
import { currentDuoFoldAngle } from './duo-motion';

const SOURCE_WIDTH = 1280,
  SOURCE_HEIGHT = 800,
  HOST_WIDTH = 920;
const CANVAS_WIDTH = SOURCE_WIDTH / HOST_WIDTH;
const LEFT = (1 - CANVAS_WIDTH) * 50;
/** Center both leaves using their projected bounds at the camera distance.
 * The left leaf swings toward the camera. Include its perspective expansion.
 */
export function landingDuoCenter(angle: number): readonly [number, number] {
  const fold =
    Math.PI * (1 - Math.max(0, Math.min(180, Number.isFinite(angle) ? angle : 180)) / 180);
  const w = 2.76;
  const edge = (-w * Math.cos(fold) * 13.4) / (13.4 - w * Math.sin(fold));
  return [(Math.min(0, edge) + Math.max(w, edge)) / 2, 0];
}
const heroConfig = (): StudioConfig => ({
  ...structuredClone(DEFAULT_CONFIG),
  device: 'duo',
  motion: 'unfold',
  duration: 8.6,
  foldAngle: 180,
  foldDirection: 'left',
  finish: 'silver',
  duoTheme: 'wallpaper',
  depthOfField: false,
  shadow: 0,
  reflection: 0,
  scale: 1,
  rotateX: 0,
  rotateY: 0,
  view: { x: 0, y: 0, z: 0, zoom: 1, elevation: 0 },
});

type RenderState = 'loading' | 'ready' | 'fallback';
/** The actual, alpha-composited Duo renderer. A baked movie background never
 * participates in page color. Native page scrolling passes through the graphic. */
export default function LandingDuo({ posterUrl }: { posterUrl?: string }) {
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<RenderState>('loading');
  useEffect(() => {
    const element = host.current,
      surface = canvas.current;
    if (!element || !surface) return;
    let active = true,
      visible = false,
      pageActive = true,
      booting = false,
      failed = false,
      contextLost = false,
      hardwareReady = false,
      revealed = false;
    let engine: StudioEngineAPI | null = null,
      frame = 0,
      elapsed = 0,
      lastTick: number | null = null,
      lastPaint = -Infinity;
    let width = SOURCE_WIDTH,
      height = SOURCE_HEIGHT,
      watchdog: ReturnType<typeof setTimeout> | undefined;
    const config = heroConfig(),
      preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const displayable = () =>
      active && visible && pageActive && document.visibilityState === 'visible' && !contextLost;
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      lastTick = null;
    };
    const center = (time: number) => {
      const [x, y] = landingDuoCenter(currentDuoFoldAngle(config, time));
      const pixelsPerUnit = Math.min(width / 8.4, height / 5.7);
      surface.style.transform = `translate3d(${-x * pixelsPerUnit}px,${y * pixelsPerUnit}px,0)`;
    };
    const paint = (time: number) => {
      if (!engine || !hardwareReady || !displayable()) return;
      try {
        center(time);
        engine.render(time);
        if (!revealed) {
          revealed = true;
          setState('ready');
        }
      } catch {
        fallback();
      }
    };
    const tick = (now: number) => {
      frame = 0;
      if (!hardwareReady || !displayable() || preference.matches) {
        lastTick = null;
        return;
      }
      if (lastTick !== null) elapsed += Math.min(0.1, Math.max(0, (now - lastTick) / 1000));
      lastTick = now;
      if (now - lastPaint >= 1000 / 30 - 1) {
        paint(elapsed);
        lastPaint = now;
      }
      if (hardwareReady && displayable() && !preference.matches)
        frame = requestAnimationFrame(tick);
    };
    const update = () => {
      stop();
      if (!hardwareReady || !displayable()) return;
      paint(preference.matches ? 0 : elapsed);
      if (hardwareReady && displayable() && !preference.matches)
        frame = requestAnimationFrame(tick);
    };
    const resize = () => {
      const hostWidth = element.clientWidth,
        hostHeight = element.clientHeight;
      if (hostWidth <= 0 || hostHeight <= 0) return;
      width = hostWidth * CANVAS_WIDTH;
      height = hostHeight;
      const ratio = Math.min(window.devicePixelRatio || 1, 2, 1800 / width);
      engine?.resize(width, height, ratio);
      if (hardwareReady && displayable()) paint(preference.matches ? 0 : elapsed);
    };
    const fallback = () => {
      if (!active) return;
      failed = true;
      hardwareReady = false;
      stop();
      engine?.dispose();
      engine = null;
      setState('fallback');
      if (watchdog !== undefined) clearTimeout(watchdog);
    };
    const boot = () => {
      if (!active || failed || engine || booting) return;
      booting = true;
      watchdog = setTimeout(fallback, 30000);
      void import('./engine')
        .then(async (module) => {
          if (!active || failed) return;
          const created = new module.StudioEngine(surface, config);
          engine = created;
          created.setTransparent(true);
          // The studio is interactive; this decorative instance must not capture
          // wheel, drag, pinch, or touch input intended for the surrounding page.
          surface.style.cursor = 'default';
          surface.style.touchAction = 'pan-y';
          resize();
          await created.whenReady();
          if (!active || failed || engine !== created) return;
          hardwareReady = true;
          if (watchdog !== undefined) clearTimeout(watchdog);
          update();
        })
        .catch(fallback)
        .finally(() => {
          booting = false;
        });
    };
    const reduced = () => {
      if (preference.matches) elapsed = 0;
      update();
    };
    const lost = () => {
      contextLost = true;
      revealed = false;
      stop();
      if (active) setState('fallback');
    };
    const restored = () => {
      contextLost = false;
      if (!active || !engine || failed) return;
      // This continuation runs after all restoration listeners, including the
      // engine's synchronous environment-map and texture restoration handler.
      void engine
        .whenReady()
        .then(() => {
          if (active) {
            hardwareReady = true;
            resize();
            update();
          }
        })
        .catch(fallback);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? false;
        if (visible) boot();
        update();
      },
      { threshold: 0.01 },
    );
    const sizeObserver = new ResizeObserver(resize);
    const pageHide = () => {
      pageActive = false;
      stop();
    };
    const pageShow = () => {
      pageActive = true;
      update();
    };
    observer.observe(element);
    sizeObserver.observe(element);
    preference.addEventListener('change', reduced);
    document.addEventListener('visibilitychange', update);
    window.addEventListener('resize', resize);
    window.addEventListener('pagehide', pageHide);
    window.addEventListener('pageshow', pageShow);
    // Pause promptly. Engine's own handlers rebuild GPU state before the
    // restoration continuation schedules another frame.
    surface.addEventListener('webglcontextlost', lost);
    surface.addEventListener('webglcontextrestored', restored);
    return () => {
      active = false;
      stop();
      if (watchdog !== undefined) clearTimeout(watchdog);
      observer.disconnect();
      sizeObserver.disconnect();
      preference.removeEventListener('change', reduced);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('resize', resize);
      window.removeEventListener('pagehide', pageHide);
      window.removeEventListener('pageshow', pageShow);
      surface.removeEventListener('webglcontextlost', lost);
      surface.removeEventListener('webglcontextrestored', restored);
      engine?.dispose();
      engine = null;
    };
  }, []);
  const imageStyle: React.CSSProperties = {
    position: 'absolute',
    top: 0,
    left: `${LEFT}%`,
    width: `${CANVAS_WIDTH * 100}%`,
    maxWidth: 'none',
    height: '100%',
    display: 'block',
    pointerEvents: 'none',
    objectFit: 'contain',
    transition: 'opacity .2s ease',
  };
  return (
    <div
      ref={host}
      className="fl-live-duo"
      data-renderer-state={state}
      aria-busy={state === 'loading'}
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '23 / 20',
        overflow: 'hidden',
        pointerEvents: 'none',
      }}
    >
      {posterUrl && (
        <img
          className="fl-live-duo-poster"
          src={posterUrl}
          width={1280}
          height={800}
          alt="Duo, unfolded"
          aria-hidden={state === 'ready'}
          decoding="async"
          fetchPriority="high"
          style={{ ...imageStyle, opacity: state === 'ready' ? 0 : 1 }}
        />
      )}
      <canvas
        ref={canvas}
        role="img"
        aria-label="Duo opening and closing"
        aria-hidden={state !== 'ready'}
        style={{ ...imageStyle, opacity: state === 'ready' ? 1 : 0 }}
      />
    </div>
  );
}
