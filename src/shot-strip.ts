import { useEffect, useRef, type RefObject } from 'react';
import { VideoRenderer } from './video-renderer';
import {
  loadVideoAsset,
  disposeVideoAssets,
  VIDEO_ASPECTS,
  type VideoAsset,
  type VideoProject,
  type VideoScene,
} from './video-project';
import { DEVICE_NAMES } from './types';

export function shotName(scene: VideoScene, project: VideoProject) {
  if (scene.title.trim()) return scene.title;
  if (project.template !== 'hardware') return DEVICE_NAMES[scene.device];
  const yaw = scene.cameraYaw ?? 0,
    end = scene.yawEnd ?? yaw;
  if (Math.abs(yaw - end) > 110) return 'Turnaround';
  if (Math.abs(yaw) > 100) return 'Rear detail';
  if ((scene.zoomEnd ?? 1) > 1.32) return 'Close-up';
  if (Math.abs(yaw - end) > 36) return 'Side angle';
  if ((scene.zoomStart ?? 1) - (scene.zoomEnd ?? 1) > 0.13) return 'Pull back';
  return DEVICE_NAMES[scene.device].split(' ')[0] + ' screen';
}

// Build just the dirty shots in sequence. A small independent renderer keeps
// film playback, scrubbing and exported frames isolated from thumbnail seeks.
export function useShotStrip(
  rail: RefObject<HTMLDivElement | null>,
  project: VideoProject,
  assets: VideoAsset[],
  paused: boolean,
) {
  const renderer = useRef<VideoRenderer | null>(null);
  const cache = useRef(new WeakMap<HTMLCanvasElement, string>());
  useEffect(
    () => () => {
      renderer.current?.dispose();
      renderer.current = null;
    },
    [],
  );
  useEffect(() => {
    if (paused) return;
    const controller = new AbortController(),
      signal = controller.signal;
    const timer = window.setTimeout(() => {
      void draw();
    }, 220);
    async function draw() {
      const canvases = rail.current?.querySelectorAll<HTMLCanvasElement>('.vb-shot');
      if (!canvases) return;
      const ratio = VIDEO_ASPECTS[project.aspect],
        w = Math.round(320 * Math.min(1, ratio)),
        h = Math.round(w / ratio);
      const startTimes: number[] = [];
      let next = 0;
      for (const scene of project.scenes) {
        startTimes.push(next);
        next += scene.duration;
      }
      for (const [i, scene] of project.scenes.entries()) {
        const tile = canvases[i],
          asset = assets.find((item) => item.id === scene.mediaId);
        if (!tile || signal.aborted) return;
        const key = JSON.stringify([
          project.aspect,
          project.template,
          project.background,
          project.accent,
          project.scenes.length,
          i,
          scene,
          asset?.url,
        ]);
        if (cache.current.get(tile) === key) continue;
        delete tile.dataset.ready;
        let clip: VideoAsset | undefined;
        try {
          // Clone only the clip being sampled so its playback position stays intact.
          if (asset?.type === 'video')
            clip = await loadVideoAsset(asset.blob, asset.id, asset.name);
          if (signal.aborted) return;
          const sources = clip ? assets.map((a) => (a === asset ? clip! : a)) : assets;
          const r = (renderer.current ??= new VideoRenderer(
            document.createElement('canvas'),
            project,
            sources,
          ));
          r.setProject(project, sources);
          r.resize(w, h, 1);
          const fraction =
            project.template !== 'hardware'
              ? 0.55
              : Math.abs((scene.cameraYaw ?? 0) - (scene.yawEnd ?? 0)) > 110
                ? 0.49
                : (scene.zoomEnd ?? 1) > 1.32
                  ? 0.82
                  : i === 0
                    ? 0.22
                    : 0.45;
          const t = startTimes[i] + scene.duration * fraction;
          await r.prepareFrame(t, signal);
          if (signal.aborted) return;
          r.render(t);
          tile.width = w;
          tile.height = h;
          tile.getContext('2d')!.drawImage(r.canvas, 0, 0, w, h);
          cache.current.set(tile, key);
          tile.dataset.ready = 'true';
        } catch {
          // The media poster and shot label stay usable if WebGL is unavailable.
          if (signal.aborted) return;
        } finally {
          if (clip) disposeVideoAssets([clip]);
        }
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    }
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [rail, project, assets, paused]);
}
