import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownToLine,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileUp,
  Film,
  FolderOpen,
  ImagePlus,
  LoaderCircle,
  Music2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  Undo2,
  Redo2,
  Volume2,
  X,
} from 'lucide-react';
import { BrandLockup } from './brand';
import { DEVICE_NAMES, type DeviceType } from './types';
import { DEVICE_FINISHES, deviceFinish } from './device-catalog';
import { exportImage, exportVideo } from './exporter';
import { VideoRenderer } from './video-renderer';
import { VideoOpticsControls } from './video-optics-controls';
import {
  defaultVideoProject,
  totalDuration,
  sceneAt,
  loadVideoAsset,
  disposeVideoAssets,
  saveVideoProject,
  loadVideoProject,
  createVideoProjectFile,
  readVideoProjectFile,
  MAX_VIDEO_ASSETS,
  MAX_VIDEO_ASSET_BYTES,
  normalizeCameraPath,
  type VideoCameraKeyframe,
  type VideoProject,
  type VideoScene,
  type VideoAsset,
} from './video-project';
import { decodeSoundtrack, supportsAudioExport, exportVideoWithAudio } from './video-audio';
import { useShotStrip, shotName } from './shot-strip';
import {
  normalizeVideoProject,
  refreshStarter,
  VIDEO_TEMPLATES as templates,
} from './video-project';
import './video-builder.css';
const base = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
const formats = [
  { id: 'landscape', label: '16:9', name: 'Landscape', ratio: 16 / 9 },
  { id: 'portrait', label: '9:16', name: 'Portrait', ratio: 9 / 16 },
  { id: 'square', label: '1:1', name: 'Square', ratio: 1 },
] as const;
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
const filename = (name: string) =>
  name
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim()
    .slice(0, 60) || 'Forma film';
const stamp = (time: number) =>
  `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`;
const hardwareCameraFields = [
  'cameraYaw',
  'yawEnd',
  'cameraTilt',
  'tiltEnd',
  'cameraRoll',
  'rollEnd',
  'zoomStart',
  'zoomEnd',
  'elevationStart',
  'elevationEnd',
  'cameraOffsetXStart',
  'cameraOffsetXEnd',
  'cameraOffsetYStart',
  'cameraOffsetYEnd',
  'lightStart',
  'lightEnd',
  'lightAngleStart',
  'lightAngleEnd',
] as const;
const hardwarePresetFields = [
  ...hardwareCameraFields,
  'cameraPath',
  'lightMode',
  'cameraOptics',
  'opticsPath',
  'cameraInterpolation',
] as const;
const startBeatFields = {
  cameraYaw: 'yaw',
  cameraTilt: 'tilt',
  cameraRoll: 'roll',
  zoomStart: 'zoom',
  elevationStart: 'elevation',
  cameraOffsetXStart: 'offsetX',
  cameraOffsetYStart: 'offsetY',
} as const;
const endBeatFields = {
  yawEnd: 'yaw',
  tiltEnd: 'tilt',
  rollEnd: 'roll',
  zoomEnd: 'zoom',
  elevationEnd: 'elevation',
  cameraOffsetXEnd: 'offsetX',
  cameraOffsetYEnd: 'offsetY',
} as const;
type HardwareCameraField = (typeof hardwareCameraFields)[number];
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Please try again.';
export default function VideoBuilder() {
  const [project, setProject] = useState<VideoProject>(() => defaultVideoProject('hardware'));
  const [assets, setAssets] = useState<VideoAsset[]>([]),
    [selected, setSelected] = useState(0),
    [hydrated, setHydrated] = useState(false);
  const [inspector, setInspector] = useState<'scene' | 'film'>('scene');
  const strip = useRef<HTMLDivElement>(null);
  const [retry, setRetry] = useState(0);
  const [beatIndex, setBeatIndex] = useState(0);
  const [previewSize, setPreviewSize] = useState({ width: 640, height: 360 });
  const [ready, setReady] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [saveStatus, setSaveStatus] = useState('Opening project…');
  const [time, setTime] = useState(0),
    [playing, setPlaying] = useState(false),
    [busy, setBusy] = useState(false),
    [progress, setProgress] = useState(0),
    [exportOpen, setExportOpen] = useState(false),
    [quality, setQuality] = useState(1080),
    [result, setResult] = useState<{ blob: Blob; extension: string } | null>(null);
  const [fps, setFps] = useState<30 | 60>(30);
  const [restoreError, setRestoreError] = useState(false);
  const [soundtrack, setSoundtrack] = useState<{
      name: string;
      buffer: AudioBuffer;
      blob: Blob;
    } | null>(null),
    [volume, setVolume] = useState(0.6),
    [audioSupported, setAudioSupported] = useState(false),
    [mediaBusy, setMediaBusy] = useState(false),
    [templateInfo, setTemplateInfo] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  void historyVersion;
  const history = useRef<{ past: VideoProject[]; future: VideoProject[] }>({
    past: [],
    future: [],
  });
  const canvas = useRef<HTMLCanvasElement>(null),
    preview = useRef<HTMLDivElement>(null),
    renderer = useRef<VideoRenderer | null>(null);
  const current = useRef({ project, assets, time, playing, busy });
  current.current = { project, assets, time, playing, busy };
  const upload = useRef<HTMLInputElement>(null),
    openFile = useRef<HTMLInputElement>(null),
    musicInput = useRef<HTMLInputElement>(null),
    abort = useRef<AbortController | null>(null),
    exportDialog = useRef<HTMLDialogElement>(null);
  const soundRef = useRef(soundtrack);
  soundRef.current = soundtrack;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const mediaTarget = useRef<string | null>(null),
    savedProject = useRef(false),
    alive = useRef(true),
    playOrigin = useRef({ clock: 0, time: 0 }),
    audioContext = useRef<AudioContext | null>(null),
    audioSource = useRef<AudioBufferSourceNode | null>(null);
  const fitPreview = () => {
    const el = preview.current;
    if (!el) return;
    const ratio = formats.find((f) => f.id === current.current.project.aspect)!.ratio;
    const styles = getComputedStyle(el);
    const w = el.clientWidth - parseFloat(styles.paddingLeft) - parseFloat(styles.paddingRight),
      h = el.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom) - 32;
    const width = Math.max(80, Math.min(w, h * ratio));
    setPreviewSize({ width, height: width / ratio });
  };
  const duration = totalDuration(project),
    scene = project.scenes[Math.min(selected, project.scenes.length - 1)],
    format = formats.find((f) => f.id === project.aspect)!;
  useShotStrip(strip, project, assets, !ready || busy || playing || mediaBusy || exportOpen);
  const exportStill = useRef<HTMLCanvasElement>(null);
  const [reviewURL, setReviewURL] = useState('');
  useEffect(() => {
    if (!result || !exportOpen) {
      setReviewURL('');
      return;
    }
    const url = URL.createObjectURL(result.blob);
    setReviewURL(url);
    return () => URL.revokeObjectURL(url);
  }, [result, exportOpen]);
  const outputWidth = Math.round((format.ratio < 1 ? quality : quality * format.ratio) / 2) * 2;
  const outputHeight = Math.round((format.ratio < 1 ? quality / format.ratio : quality) / 2) * 2;
  function openExport() {
    const source = canvas.current,
      still = exportStill.current;
    if (source && still) {
      still.width = source.width;
      still.height = source.height;
      still.getContext('2d')?.drawImage(source, 0, 0);
    }
    setPlaying(false);
    setResult(null);
    setExportOpen(true);
  }
  const sceneAsset = assets.find((asset) => asset.id === scene.mediaId);
  const screenCrop = scene.screenCrop ?? { x: 0, y: 0, width: 1, height: 1 };
  const motionBeats = scene.cameraPath ?? [];
  const activeBeat = motionBeats[Math.min(beatIndex, Math.max(0, motionBeats.length - 1))];
  useEffect(() => setBeatIndex(0), [scene.id]);
  useEffect(() => {
    const rail = strip.current;
    const card = rail?.querySelector<HTMLElement>('.is-selected');
    if (!rail || !card) return;
    const bounds = rail.getBoundingClientRect(),
      item = card.getBoundingClientRect();
    if (item.left < bounds.left || item.right > bounds.right) {
      rail.scrollBy({
        left: item.left - bounds.left - (bounds.width - item.width) / 2,
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    }
  }, [selected, scene.id]);

  const selectScene = useCallback((index: number) => {
    const p = current.current.project;
    setSelected(index);
    setPlaying(false);
    setTime(
      p.scenes.slice(0, index).reduce((sum, s) => sum + s.duration, 0) + (index > 0 ? 0.35 : 0),
    );
  }, []);
  const change = useCallback((next: VideoProject) => {
    if (current.current.busy) return;
    setRestoreError(false);
    setPlaying(false);
    history.current.past = [
      ...history.current.past.slice(-49),
      structuredClone(current.current.project),
    ];
    history.current.future = [];
    current.current.project = next;
    setProject(next);
    setResult(null);
    setHistoryVersion((v) => v + 1);
  }, []);
  const editScene = (patch: Partial<VideoScene>) => {
    let nextPatch = patch;
    if (scene.cameraPath && !('cameraPath' in patch)) {
      const cameraPath = scene.cameraPath.map((point) => {
        const fields =
          point.progress === 0 ? startBeatFields : point.progress === 1 ? endBeatFields : null;
        if (!fields) return point;
        return {
          ...point,
          ...Object.fromEntries(
            Object.entries(fields)
              .filter(([key]) => typeof patch[key as keyof VideoScene] === 'number')
              .map(([key, axis]) => [axis, patch[key as keyof VideoScene]]),
          ),
        };
      });
      nextPatch = { ...patch, cameraPath };
    }
    change({
      ...project,
      scenes: project.scenes.map((s) => (s.id === scene.id ? { ...s, ...nextPatch } : s)),
    });
  };
  const cropScreen = (field: 'x' | 'y' | 'width' | 'height', percent: number) => {
    const crop = {
      ...screenCrop,
      [field]: Math.max(field === 'x' || field === 'y' ? 0 : 0.02, Math.min(1, percent / 100)),
    };
    crop.x = Math.min(0.98, crop.x);
    crop.y = Math.min(0.98, crop.y);
    crop.width = Math.min(1 - crop.x, crop.width);
    crop.height = Math.min(1 - crop.y, crop.height);
    editScene({ screenCrop: crop });
  };
  const chooseTemplate = (template: VideoProject['template']) => {
    const preset = defaultVideoProject(template);
    change({
      ...project,
      template,
      scenes:
        template === 'hardware'
          ? project.scenes.map((current, index) => {
              const shot = preset.scenes[index % preset.scenes.length];
              return {
                ...current,
                ...Object.fromEntries(hardwarePresetFields.map((key) => [key, shot[key]])),
                composition: 'device',
                transition: 'cut',
                lighting: 'cinema',
              };
            })
          : project.scenes,
    });
    setTime(0);
    setSelected(0);
  };
  const cameraRow = (
    label: string,
    start: HardwareCameraField,
    end: HardwareCameraField,
    min: number,
    max: number,
    step: number,
    multiplier = 1,
    fallback = 0,
  ) => {
    const input = (field: HardwareCameraField, isEnd: boolean) => (
      <input
        type="number"
        aria-label={`${label} ${isEnd ? 'end' : 'start'}`}
        min={min}
        max={max}
        step={step}
        value={
          Math.round(
            Number(scene[field] ?? (isEnd ? scene[start] : undefined) ?? fallback) *
              multiplier *
              1000,
          ) / 1000
        }
        onChange={(event) => {
          const value = event.currentTarget.valueAsNumber;
          if (Number.isFinite(value))
            editScene({ [field]: Math.max(min, Math.min(max, value)) / multiplier });
        }}
      />
    );
    return (
      <div className="vb-camera-row" key={start}>
        <span>{label}</span>
        {input(start, false)}
        {input(end, true)}
      </div>
    );
  };
  const updateBeat = (index: number, patch: Partial<VideoCameraKeyframe>) => {
    const original = motionBeats[index];
    if (!original) return;
    const updated = { ...original, ...patch };
    const cameraPath = normalizeCameraPath(
      motionBeats.map((point, i) => (i === index ? updated : point)),
      scene,
    );
    const fields =
      original.progress === 0 ? startBeatFields : original.progress === 1 ? endBeatFields : null;
    const endpoints = fields
      ? Object.fromEntries(Object.entries(fields).map(([key, axis]) => [key, updated[axis]]))
      : {};
    editScene({ ...endpoints, cameraPath });
    if (cameraPath)
      setBeatIndex(
        Math.max(
          0,
          cameraPath.findIndex((point) => Math.abs(point.progress - updated.progress) < 1e-6),
        ),
      );
  };
  const addBeat = (hold = false) => {
    let cameraPath = normalizeCameraPath(
      motionBeats.length ? motionBeats : [{ progress: 0 }, { progress: 1 }],
      scene,
    )!;
    if (cameraPath.length >= 8) return;
    let left = 0;
    if (hold) left = Math.min(beatIndex, cameraPath.length - 2);
    else
      for (let i = 1; i < cameraPath.length - 1; i++)
        if (
          cameraPath[i + 1].progress - cameraPath[i].progress >
          cameraPath[left + 1].progress - cameraPath[left].progress
        )
          left = i;
    const a = cameraPath[left],
      b = cameraPath[left + 1],
      progress = (a.progress + b.progress) / 2;
    const point: VideoCameraKeyframe = {
      progress,
      yaw: hold ? a.yaw : (a.yaw + b.yaw) / 2,
      tilt: hold ? a.tilt : (a.tilt + b.tilt) / 2,
      roll: hold ? a.roll : (a.roll + b.roll) / 2,
      zoom: hold ? a.zoom : (a.zoom + b.zoom) / 2,
      elevation: hold ? a.elevation : (a.elevation + b.elevation) / 2,
      offsetX: hold ? a.offsetX : (a.offsetX + b.offsetX) / 2,
      offsetY: hold ? a.offsetY : (a.offsetY + b.offsetY) / 2,
    };
    cameraPath = normalizeCameraPath([...cameraPath, point], scene)!;
    editScene({ cameraPath });
    setBeatIndex(cameraPath.findIndex((beat) => Math.abs(beat.progress - progress) < 1e-6));
  };
  const beatField = (
    label: string,
    field: keyof VideoCameraKeyframe,
    min: number,
    max: number,
    step: number,
    multiplier = 1,
  ) =>
    activeBeat && (
      <label className="vb-label" key={field}>
        {label}
        <input
          type="number"
          aria-label={`Motion beat ${label}`}
          min={min}
          max={max}
          step={step}
          disabled={
            field === 'progress' && (activeBeat.progress === 0 || activeBeat.progress === 1)
          }
          value={Math.round(activeBeat[field] * multiplier * 1000) / 1000}
          onChange={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (Number.isFinite(value))
              updateBeat(Math.min(beatIndex, motionBeats.length - 1), {
                [field]: Math.max(min, Math.min(max, value)) / multiplier,
              });
          }}
        />
      </label>
    );
  // Keep an edit on the same shot during Undo and Redo, including after a reorder.
  const restoreEdit = useCallback((next: VideoProject) => {
    const { project: previous, time: position } = current.current;
    const here = sceneAt(previous, position);
    const index = next.scenes.findIndex((item) => item.id === here.scene.id);
    const restored = index < 0 ? Math.min(here.index, next.scenes.length - 1) : index;
    const start = next.scenes.slice(0, restored).reduce((sum, item) => sum + item.duration, 0);
    current.current.project = next;
    setProject(next);
    setSelected(restored);
    setPlaying(false);
    setTime(start + Math.min(here.localTime, next.scenes[restored].duration - 0.001));
    setResult(null);
    setHistoryVersion((v) => v + 1);
  }, []);
  const undo = useCallback(() => {
    if (current.current.busy || !history.current.past.length) return;
    const value = history.current.past.pop()!;
    history.current.future.push(current.current.project);
    restoreEdit(value);
  }, [restoreEdit]);
  const redo = useCallback(() => {
    if (current.current.busy || !history.current.future.length) return;
    const value = history.current.future.pop()!;
    history.current.past.push(current.current.project);
    restoreEdit(value);
  }, [restoreEdit]);
  const saveFile = useCallback(async () => {
    try {
      const p = current.current;
      download(
        await createVideoProjectFile(
          p.project,
          p.assets,
          soundRef.current
            ? {
                name: soundRef.current.name,
                blob: soundRef.current.blob,
                volume: volumeRef.current,
              }
            : undefined,
        ),
        `${filename(p.project.name)}.forma-video`,
      );
      setNotice('Project saved, including your media and soundtrack.');
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => {
    alive.current = true;
    void loadVideoProject()
      .then(async (saved) => {
        if (!alive.current) {
          if (saved) disposeVideoAssets(saved.assets);
          return;
        }
        if (saved) {
          setProject(refreshStarter(saved));
          setAssets(saved.assets);
          if (saved.soundtrack) {
            setVolume(saved.soundtrack.volume);
            const buffer = await decodeSoundtrack(
              new File([saved.soundtrack.blob], saved.soundtrack.name, {
                type: saved.soundtrack.blob.type,
              }),
            );
            if (alive.current)
              setSoundtrack({ name: saved.soundtrack.name, buffer, blob: saved.soundtrack.blob });
          }
        }
        setSaveStatus('Saved on this device');
      })
      .catch((e) => {
        if (alive.current) {
          setRestoreError(true);
          setError(
            'Your saved film could not be opened. It has been kept. Open a project file, or edit this new film to start again. ' +
              errorText(e),
          );
          setSaveStatus('Saved film could not be opened');
        }
      })
      .finally(() => {
        if (alive.current) setHydrated(true);
      });
    void supportsAudioExport().then(setAudioSupported);
    return () => {
      alive.current = false;
      abort.current?.abort();
      audioSource.current?.stop();
      void audioContext.current?.close();
      disposeVideoAssets(current.current.assets);
    };
  }, []);
  useEffect(() => {
    if (!hydrated || restoreError) return;
    let active = true;
    setSaveStatus('Saving…');
    const timeout = setTimeout(() => {
      void saveVideoProject(
        project,
        assets,
        soundtrack ? { name: soundtrack.name, blob: soundtrack.blob, volume } : undefined,
      )
        .then(() => {
          if (active) setSaveStatus('Saved on this device');
        })
        .catch(() => {
          if (active) setSaveStatus('Autosave unavailable · save a project file');
        });
    }, 350);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [project, assets, hydrated, restoreError, soundtrack, volume]);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(id);
  }, [notice]);
  useEffect(() => {
    if (!hydrated || !canvas.current) return;
    let cancelled = false;
    const r = new VideoRenderer(canvas.current, current.current.project, current.current.assets);
    renderer.current = r;
    setLoading(true);
    setReady(false);
    void r
      .whenReady()
      .then(() => r.prepareFrame(0))
      .then(() => {
        if (cancelled) return;
        r.render(0);
        setReady(true);
        setLoading(false);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(errorText(e));
          setLoading(false);
        }
      });
    const resize = () => {
      fitPreview();
      if (current.current.busy) return;
      const { project: p } = current.current;
      const ratio = formats.find((f) => f.id === p.aspect)!.ratio;
      r.resize(
        Math.round(ratio < 1 ? 720 * ratio : 960),
        Math.round(ratio < 1 ? 720 : 960 / ratio),
        1,
      );
      void r
        .prepareFrame(current.current.time)
        .then(() => {
          if (!cancelled && !current.current.busy) r.render(current.current.time);
        })
        .catch((e) => {
          if (!cancelled) setError(errorText(e));
        });
    };
    resize();
    const observer = new ResizeObserver(resize);
    if (preview.current) observer.observe(preview.current);
    return () => {
      cancelled = true;
      observer.disconnect();
      r.dispose();
      renderer.current = null;
    };
  }, [hydrated, retry]);
  useEffect(() => {
    const r = renderer.current;
    if (!r || busy) return;
    fitPreview();
    r.setProject(project, assets);
    const ratio = format.ratio;
    r.resize(
      Math.round(ratio < 1 ? 720 * ratio : 960),
      Math.round(ratio < 1 ? 720 : 960 / ratio),
      1,
    );
    void r
      .prepareFrame(Math.min(time, duration - 0.001))
      .then(() => r.render(Math.min(time, duration - 0.001)))
      .catch((e) => setError(errorText(e)));
  }, [project, assets, ready]);
  useEffect(() => {
    if (!ready || busy) return;
    let frame = 0,
      painting = false,
      stopped = false,
      lastPaint = -1;
    playOrigin.current = { clock: performance.now(), time: current.current.time };
    const tick = async (now: number) => {
      if (stopped) return;
      if (!painting) {
        painting = true;
        const state = current.current;
        let next = state.playing
          ? playOrigin.current.time + (now - playOrigin.current.clock) / 1000
          : state.time;
        const end = totalDuration(state.project);
        if (next >= end) {
          next = end - 0.001;
          setPlaying(false);
        }
        if (!state.playing && lastPaint === next) {
          frame = requestAnimationFrame(tick);
          painting = false;
          return;
        }
        try {
          await renderer.current?.prepareFrame(next);
          if (!stopped) {
            renderer.current?.render(next);
            lastPaint = next;
            if (state.playing) {
              setTime(next);
              setSelected(sceneAt(state.project, next).index);
            }
          }
        } catch (e) {
          if (!stopped) {
            setError(errorText(e));
            setPlaying(false);
          }
        }
        painting = false;
      }
      if (!stopped) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
    };
  }, [ready, playing, busy, project]);
  useEffect(() => {
    audioSource.current?.stop();
    audioSource.current = null;
    if (!playing || !soundtrack || busy) return;
    const ctx = audioContext.current ?? (audioContext.current = new AudioContext());
    void ctx.resume();
    const source = ctx.createBufferSource(),
      gain = ctx.createGain();
    source.buffer = soundtrack.buffer;
    source.loop = true;
    gain.gain.value = volume;
    source.connect(gain).connect(ctx.destination);
    source.start(0, current.current.time % soundtrack.buffer.duration);
    audioSource.current = source;
    return () => {
      if (audioSource.current === source) {
        source.stop();
        audioSource.current = null;
      }
    };
  }, [playing, soundtrack, volume, busy]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (
        el.matches('input,textarea,select') ||
        el.isContentEditable ||
        current.current.busy ||
        exportOpen
      )
        return;
      if (e.code === 'Space' && !el.closest('button,a,summary')) {
        e.preventDefault();
        togglePlay();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveFile();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [ready, exportOpen]);
  useEffect(() => {
    const d = exportDialog.current;
    if (exportOpen) {
      d?.showModal();
      setPlaying(false);
    } else if (d?.open) d.close();
  }, [exportOpen]);
  const togglePlay = () => {
    if (!ready || busy) return;
    if (
      !current.current.playing &&
      current.current.time >= totalDuration(current.current.project) - 0.01
    )
      setTime(0);
    setPlaying((v) => !v);
  };
  function chooseMedia() {
    setPlaying(false);
    mediaTarget.current = scene.id;
    upload.current?.click();
  }
  function fillEmptyScreens() {
    if (!sceneAsset) return;
    const scenes = project.scenes.map((item) =>
      item.mediaId ? item : { ...item, mediaId: sceneAsset.id },
    );
    const count = project.scenes.filter((item) => !item.mediaId).length;
    change({ ...project, scenes });
    setNotice(`Added to ${count} more scene${count === 1 ? '' : 's'}.`);
  }
  async function addFiles(files: FileList | File[]) {
    if (mediaBusy || busy || !hydrated) return;
    setMediaBusy(true);
    setError('');
    try {
      const list = Array.from(files);
      if (!list.length) return;
      if (list.length > 13 - current.current.project.scenes.length)
        throw new Error(
          'A film can have up to 12 scenes. Add fewer files or remove a scene first.',
        );
      if (assets.length + list.length > MAX_VIDEO_ASSETS)
        throw new Error(`Keep up to ${MAX_VIDEO_ASSETS} media files in a project.`);
      if (
        assets.reduce((s, a) => s + a.blob.size, 0) + list.reduce((s, f) => s + f.size, 0) >
        MAX_VIDEO_ASSET_BYTES
      )
        throw new Error('Your media exceeds the 180 MB project limit. Choose smaller files.');
      const loaded: VideoAsset[] = [];
      try {
        for (const file of list) loaded.push(await loadVideoAsset(file));
      } catch (e) {
        disposeVideoAssets(loaded);
        throw e;
      }
      setAssets((v) => [...v, ...loaded]);
      let next = structuredClone(current.current.project);
      const target = next.scenes.findIndex((s) => s.id === (mediaTarget.current ?? scene.id));
      // Only the untouched product film starts on the back of the phone.
      // A first screen should be visible immediately. Keep authored shots intact.
      const pristine =
        target === 0 &&
        loaded.length === 1 &&
        !assets.length &&
        next.template === 'hardware' &&
        next.scenes.length === 6 &&
        next.scenes.every((shot) => !shot.mediaId) &&
        JSON.stringify(normalizeVideoProject(next).scenes.map(({ id, ...shot }) => shot)) ===
          JSON.stringify(
            normalizeVideoProject(defaultVideoProject('hardware')).scenes.map(
              ({ id, ...shot }) => shot,
            ),
          );
      if (pristine) {
        next.scenes.forEach((shot) => {
          shot.mediaId = loaded[0].id;
        });
        change(next);
        selectScene(2);
        setNotice('Screen applied to all six shots. Undo to remove it.');
      } else {
        const slot = Math.max(0, target);
        next.scenes[slot].mediaId = loaded[0].id;
        for (const asset of loaded.slice(1)) {
          next.scenes.push({
            ...next.scenes[slot],
            id: crypto.randomUUID(),
            mediaId: asset.id,
            title: '',
            subtitle: '',
          });
        }
        change(next);
        setNotice(loaded.length === 1 ? 'Screen updated.' : `${loaded.length} screens added.`);
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setMediaBusy(false);
      mediaTarget.current = null;
      if (upload.current) upload.current.value = '';
    }
  }
  async function importProject(file: File) {
    setMediaBusy(true);
    let opened: VideoAsset[] | undefined;
    let applied = false;
    try {
      const loaded = await readVideoProjectFile(file);
      opened = loaded.assets;
      const old = current.current.assets;
      const nextSoundtrack = loaded.soundtrack
        ? {
            name: loaded.soundtrack.name,
            buffer: await decodeSoundtrack(
              new File([loaded.soundtrack.blob], loaded.soundtrack.name, {
                type: loaded.soundtrack.blob.type,
              }),
            ),
            blob: loaded.soundtrack.blob,
          }
        : null;
      if (!alive.current) {
        disposeVideoAssets(loaded.assets);
        return;
      }
      setAssets(loaded.assets);
      applied = true;
      change(loaded.project);
      history.current = { past: [], future: [] };
      setSelected(0);
      setTime(0);
      setPlaying(false);
      setSoundtrack(nextSoundtrack);
      if (loaded.soundtrack) setVolume(loaded.soundtrack.volume);
      setNotice('Project opened.');
      setTimeout(() => disposeVideoAssets(old), 1000);
    } catch (e) {
      if (opened && !applied) disposeVideoAssets(opened);
      setError(errorText(e));
    } finally {
      setMediaBusy(false);
      if (openFile.current) openFile.current.value = '';
    }
  }
  const addScene = () => {
    if (project.scenes.length >= 12) return;
    setInspector('scene');
    const next = {
      ...project,
      scenes: [
        ...project.scenes,
        { ...scene, id: crypto.randomUUID(), title: '', subtitle: '', mediaId: undefined },
      ],
    };
    change(next);
    setSelected(next.scenes.length - 1);
    setTime(duration + 0.35);
    setPlaying(false);
  };
  const moveScene = (delta: number) => {
    const index = selected + delta;
    if (index < 0 || index >= project.scenes.length) return;
    const scenes = [...project.scenes];
    [scenes[index], scenes[selected]] = [scenes[selected], scenes[index]];
    change({ ...project, scenes });
    setSelected(index);
    setPlaying(false);
    setTime(
      scenes.slice(0, index).reduce((sum, s) => sum + s.duration, 0) + (index > 0 ? 0.35 : 0),
    );
  };
  async function renderVideo() {
    if (!renderer.current || busy || !ready) return;
    setError('');
    setResult(null);
    setBusy(true);
    setProgress(0);
    setPlaying(false);
    const controller = new AbortController();
    abort.current = controller;
    let timedOut = false;
    let lastProgress = performance.now();
    // Software rendering can be slow even while each frame completes. Apply
    // a deadline to inactivity only, so steady exports can finish at any speed.
    const watchdog = setInterval(() => {
      if (performance.now() - lastProgress > 90000) {
        timedOut = true;
        controller.abort();
      }
    }, 1000);
    try {
      await document.fonts.ready;
      const width = outputWidth,
        height = outputHeight;
      const r = renderer.current;
      const options = {
        width,
        height,
        duration,
        fps,
        quality: 'high' as const,
        prepareFrame: (t: number) => r.prepareFrame(t, controller.signal),
        onProgress: (p: number) => {
          lastProgress = performance.now();
          setProgress(p);
        },
        signal: controller.signal,
      };
      const output = soundtrack
        ? await exportVideoWithAudio(r, options, soundtrack.buffer, volume)
        : await exportVideo(r, options);
      setResult(output);
      download(output.blob, `${filename(project.name)}.${output.extension}`);
    } catch (e) {
      if (timedOut)
        setError(
          'Rendering stopped making progress. Your project is safe. Try HD at 720p or export without music.',
        );
      else if (e instanceof Error && e.name === 'AbortError')
        setNotice('Export cancelled. Your project is safe.');
      else setError(errorText(e));
    } finally {
      clearInterval(watchdog);
      setBusy(false);
      abort.current = null;
    }
  }
  async function poster() {
    if (!renderer.current || busy) return;
    setPlaying(false);
    setBusy(true);
    try {
      const r = renderer.current;
      await r.prepareFrame(time);
      const ratio = format.ratio;
      const width = Math.round(ratio < 1 ? 1080 : 1080 * ratio),
        height = Math.round(ratio < 1 ? 1080 / ratio : 1080);
      download(
        await exportImage(r, {
          width,
          height,
          format: 'png',
          transparent: false,
          time,
          prepareFrame: (t) => r.prepareFrame(t),
        }),
        `${filename(project.name)}-poster.png`,
      );
      setNotice('Poster saved.');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="vb-app">
      <a className="vb-skip" href="#video-scenes">
        Skip to scenes
      </a>
      <header className="vb-header">
        <div className="vb-identity">
          <a href={base} aria-label="Forma home">
            <BrandLockup />
          </a>
          <span className="vb-divider" />
          <a href={`${base}studio/`} className="vb-studio-link">
            Studio
          </a>
          <h1 className="vb-product-label">Video Builder</h1>
        </div>
        <div className="vb-file-actions">
          <button
            className="vb-icon"
            title="Open video project"
            aria-label="Open video project"
            disabled={busy || mediaBusy}
            onClick={() => openFile.current?.click()}
          >
            <FolderOpen size={18} />
          </button>
          <button
            className="vb-icon"
            title="Save project file (⌘S)"
            aria-label="Save video project"
            disabled={!hydrated || busy || mediaBusy}
            onClick={() => void saveFile()}
          >
            <ArrowDownToLine size={18} />
          </button>
          <button className="vb-export" disabled={!ready || busy || mediaBusy} onClick={openExport}>
            <Film size={16} />
            Export film
          </button>
        </div>
      </header>
      <div className="vb-workspace" inert={exportOpen}>
        <main className="vb-main">
          <div className="vb-project-bar">
            <div>
              <input
                className="vb-project-name"
                aria-label="Video project name"
                value={project.name}
                maxLength={80}
                disabled={busy}
                onChange={(e) => change({ ...project, name: e.target.value })}
              />
              <span className="vb-autosave">
                {saveStatus === 'Saved on this device' && <Check size={12} />} {saveStatus}
              </span>
            </div>
            <div className="vb-history">
              <button
                className="vb-quick-add"
                disabled={!hydrated || mediaBusy || busy}
                onClick={chooseMedia}
                aria-label={sceneAsset ? 'Replace screen' : 'Add screen'}
                title={sceneAsset ? 'Replace screen' : 'Add screen'}
              >
                <ImagePlus size={17} />
                <span>{sceneAsset ? 'Replace screen' : 'Add screen'}</span>
              </button>
              <button
                className="vb-icon"
                aria-label="Undo edit"
                disabled={!history.current.past.length || busy}
                onClick={undo}
              >
                <Undo2 size={16} />
              </button>
              <button
                className="vb-icon"
                aria-label="Redo edit"
                disabled={!history.current.future.length || busy}
                onClick={redo}
              >
                <Redo2 size={16} />
              </button>
            </div>
          </div>
          <div
            className="vb-preview-area"
            ref={preview}
            onDragOver={(e) => {
              e.preventDefault();
            }}
            onDrop={(e) => {
              e.preventDefault();
              mediaTarget.current = scene.id;
              setPlaying(false);
              void addFiles(e.dataTransfer.files);
            }}
          >
            <div
              className={`vb-canvas-wrap vb-aspect-${project.aspect}`}
              style={{
                aspectRatio: format.ratio,
                width: previewSize.width,
                height: previewSize.height,
              }}
            >
              <canvas ref={canvas} aria-label="Product video preview" />
              {loading && (
                <div className="vb-loading" role="status">
                  <LoaderCircle className="vb-spinner" size={24} />
                  <span>Preparing your film…</span>
                </div>
              )}
            </div>
            <div className="vb-preview-caption">
              <span>
                {format.name} · {quality === 2160 ? '4K' : quality === 1080 ? 'Full HD' : 'HD'} ·{' '}
                {fps} fps export
              </span>
              <button onClick={() => void poster()} disabled={!ready || busy}>
                <ArrowDownToLine size={13} />
                Save this frame
              </button>
            </div>
          </div>
          <div className="vb-player">
            <button
              className="vb-icon"
              aria-label="Restart preview"
              onClick={() => {
                setTime(0);
                setSelected(0);
                setPlaying(false);
              }}
              disabled={!ready || busy}
            >
              <RotateCcw size={16} />
            </button>
            <button
              className="vb-play"
              aria-label={playing ? 'Pause preview' : 'Play preview'}
              onClick={togglePlay}
              disabled={!ready || busy}
            >
              {playing ? (
                <Pause size={16} fill="currentColor" />
              ) : (
                <Play size={16} fill="currentColor" />
              )}
            </button>
            <span className="vb-clock">{stamp(time)}</span>
            <input
              aria-label="Film timeline"
              type="range"
              aria-valuetext={stamp(time) + ' of ' + stamp(duration)}
              min="0"
              max={Math.max(0.1, duration - 0.001)}
              step="0.01"
              value={Math.min(time, duration - 0.001)}
              disabled={!ready || busy}
              onChange={(e) => {
                const t = Number(e.target.value);
                setPlaying(false);
                setTime(t);
                setSelected(sceneAt(project, t).index);
              }}
            />
            <span className="vb-clock">{stamp(duration)}</span>
            <kbd>space</kbd>
          </div>
          <section id="video-scenes" className="vb-timeline" aria-label="Film scenes">
            <div className="vb-timeline-heading">
              <span>
                Scenes{' '}
                <b>
                  {selected + 1} of {project.scenes.length}
                </b>
              </span>
              <button onClick={addScene} disabled={project.scenes.length >= 12 || busy}>
                <Plus size={15} />
                Add scene
              </button>
            </div>
            <div className="vb-scene-strip" ref={strip}>
              {project.scenes.map((s, i) => {
                const asset = assets.find((a) => a.id === s.mediaId),
                  label = shotName(s, project),
                  active = i === selected;
                return (
                  <button
                    key={s.id}
                    className={`vb-scene ${active ? 'is-selected' : ''}`}
                    aria-label={`Scene ${i + 1}: ${label}, ${s.duration} seconds`}
                    aria-pressed={active}
                    disabled={busy}
                    onClick={() => {
                      setInspector('scene');
                      selectScene(i);
                    }}
                  >
                    <span
                      className="vb-scene-art"
                      style={{ background: s.background ?? project.background }}
                    >
                      {asset?.type === 'image' && <img src={asset.url} alt="" />}
                      <canvas className="vb-shot" aria-hidden="true" />
                      {asset?.type === 'video' && (
                        <span className="vb-clip-badge">
                          <Film size={10} />
                          Clip
                        </span>
                      )}
                      <span className="vb-scene-duration">{s.duration}s</span>
                      {active && (
                        <span
                          className="vb-shot-progress"
                          style={{ transform: 'scaleX(' + sceneAt(project, time).progress + ')' }}
                        />
                      )}
                    </span>
                    <span className="vb-scene-name">
                      <small>{String(i + 1).padStart(2, '0')}</small>
                      {label}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </main>
        <aside className="vb-inspector" aria-label="Film editor">
          <fieldset disabled={busy || mediaBusy || !hydrated}>
            <div className="vb-modes" role="group" aria-label="Editing controls">
              <button aria-pressed={inspector === 'scene'} onClick={() => setInspector('scene')}>
                Scene
              </button>
              <button aria-pressed={inspector === 'film'} onClick={() => setInspector('film')}>
                Film
              </button>
            </div>
            <div className="vb-section" hidden={inspector !== 'film'}>
              <label className="vb-label">
                Template
                <select
                  aria-label="Video template"
                  value={project.template}
                  onChange={(e) => chooseTemplate(e.target.value as VideoProject['template'])}
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <p className="vb-hint">
                {templates.find((t) => t.id === project.template)?.description}
              </p>
              <div className="vb-formats" role="group" aria-label="Film format">
                {formats.map((f) => (
                  <button
                    key={f.id}
                    className={project.aspect === f.id ? 'is-active' : ''}
                    aria-pressed={project.aspect === f.id}
                    onClick={() => change({ ...project, aspect: f.id })}
                  >
                    <span className={`vb-format-icon vb-format-${f.id}`} />
                    <span>{f.label}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="vb-section" hidden={inspector !== 'scene'}>
              <div className="vb-section-row">
                <h2>Scene {String(selected + 1).padStart(2, '0')}</h2>
                <div className="vb-scene-actions">
                  <button
                    className="vb-icon"
                    aria-label="Move scene earlier"
                    disabled={selected === 0}
                    onClick={() => moveScene(-1)}
                  >
                    <ChevronLeft size={15} />
                  </button>
                  <button
                    className="vb-icon"
                    aria-label="Move scene later"
                    disabled={selected === project.scenes.length - 1}
                    onClick={() => moveScene(1)}
                  >
                    <ChevronRight size={15} />
                  </button>
                  <button
                    className="vb-icon"
                    aria-label="Duplicate scene"
                    disabled={project.scenes.length >= 12}
                    onClick={() => {
                      const scenes = [...project.scenes];
                      scenes.splice(selected + 1, 0, { ...scene, id: crypto.randomUUID() });
                      change({ ...project, scenes });
                      selectScene(selected + 1);
                    }}
                  >
                    <Copy size={14} />
                  </button>
                  <button
                    className="vb-icon"
                    aria-label="Delete scene"
                    disabled={project.scenes.length === 1}
                    onClick={() => {
                      const scenes = project.scenes.filter((s) => s.id !== scene.id);
                      change({ ...project, scenes });
                      selectScene(Math.min(selected, scenes.length - 1));
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
              <div className="vb-screen-field">
                <button className="vb-upload" disabled={mediaBusy} onClick={chooseMedia}>
                  <ImagePlus size={18} />
                  <span>
                    {mediaBusy
                      ? 'Opening media…'
                      : scene.mediaId
                        ? (assets.find((a) => a.id === scene.mediaId)?.name ?? 'Replace media')
                        : 'Add a screenshot or recording'}
                    <small>Images up to 32 MB · Video up to 48 MB</small>
                  </span>
                  <Plus size={15} />
                </button>
                {assets.length > 0 && (
                  <select
                    aria-label="Choose scene media"
                    value={scene.mediaId ?? ''}
                    onChange={(e) => editScene({ mediaId: e.target.value || undefined })}
                  >
                    <option value="">Use example screen</option>
                    {assets.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.type === 'video' ? 'Clip · ' : ''}
                        {a.name}
                      </option>
                    ))}
                  </select>
                )}
                {sceneAsset && project.scenes.some((item) => !item.mediaId) && (
                  <button type="button" className="vb-fill" onClick={fillEmptyScreens}>
                    Fill empty scenes
                  </button>
                )}
                <div className="vb-fit">
                  <span>Media fit</span>
                  <button
                    className={scene.fit === 'contain' ? 'is-active' : ''}
                    aria-pressed={scene.fit === 'contain'}
                    onClick={() => editScene({ fit: 'contain' })}
                  >
                    Fit
                  </button>
                  <button
                    className={scene.fit === 'cover' ? 'is-active' : ''}
                    aria-pressed={scene.fit === 'cover'}
                    onClick={() => editScene({ fit: 'cover' })}
                  >
                    Fill
                  </button>
                </div>
              </div>
              {sceneAsset?.type === 'video' && (
                <div className="vb-recording-controls">
                  <p className="vb-hint">
                    {stamp(sceneAsset.duration ?? 0)} source recording. Clip audio is muted; add
                    your soundtrack below.
                  </p>
                  <div className="vb-fields">
                    <label className="vb-label">
                      Start at · seconds
                      <input
                        type="number"
                        aria-label="Recording start time"
                        min="0"
                        max={Math.max(0, (sceneAsset.duration ?? 0) - 0.04)}
                        step="0.1"
                        value={scene.mediaStart ?? 0}
                        onChange={(e) =>
                          editScene({
                            mediaStart: Math.min(
                              Math.max(0, (sceneAsset.duration ?? 0) - 0.04),
                              Math.max(0, Number(e.target.value)),
                            ),
                          })
                        }
                      />
                    </label>
                    <label className="vb-label">
                      Playback speed · ×
                      <input
                        type="number"
                        aria-label="Recording playback speed"
                        min="0.25"
                        max="3"
                        step="0.05"
                        value={scene.mediaSpeed ?? 1}
                        onChange={(e) =>
                          editScene({
                            mediaSpeed: Math.max(0.25, Math.min(3, Number(e.target.value))),
                          })
                        }
                      />
                    </label>
                  </div>
                  <label className="vb-label">
                    Recording playback
                    <select
                      aria-label="Recording playback"
                      value={scene.mediaFrozen ? 'hold' : 'play'}
                      onChange={(e) => editScene({ mediaFrozen: e.target.value === 'hold' })}
                    >
                      <option value="play">Play recording</option>
                      <option value="hold">Hold selected frame</option>
                    </select>
                  </label>
                  <p className="vb-hint">
                    The final frame holds if the scene is longer than your clip.
                  </p>
                </div>
              )}
              <div className="vb-fields">
                <label className="vb-label">
                  Device
                  <select
                    aria-label="Scene device"
                    value={scene.device}
                    onChange={(e) =>
                      editScene({
                        device: e.target.value as DeviceType,
                        finish: deviceFinish(
                          e.target.value as DeviceType,
                          scene.finish ?? 'silver',
                        ),
                      })
                    }
                  >
                    {Object.entries(DEVICE_NAMES).map(([id, name]) => (
                      <option key={id} value={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="vb-label">
                  Length
                  <select
                    aria-label="Scene duration"
                    value={scene.duration}
                    onChange={(e) => editScene({ duration: Number(e.target.value) })}
                  >
                    {[2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((v) => (
                      <option key={v} value={v}>
                        {v} seconds
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="vb-label">
                Composition
                <select
                  aria-label="Scene composition"
                  value={scene.composition ?? 'split'}
                  onChange={(e) =>
                    editScene({ composition: e.target.value as VideoScene['composition'] })
                  }
                >
                  <option value="device">Full 3D device</option>
                  <option value="split">Text + device</option>
                  <option value="hero">Device hero</option>
                  <option value="detail">Screen detail</option>
                  <option value="title">Title card</option>
                  <option value="outro">Closing card</option>
                </select>
              </label>
              <label className="vb-label">
                Headline <span className="vb-char-count">{scene.title.length}/100</span>
                <textarea
                  aria-label="Scene headline"
                  placeholder="Optional headline"
                  rows={2}
                  maxLength={100}
                  value={scene.title}
                  onChange={(e) => editScene({ title: e.target.value })}
                />
              </label>
              <label className="vb-label">
                Supporting text <span className="vb-char-count">{scene.subtitle.length}/180</span>
                <textarea
                  aria-label="Scene supporting text"
                  placeholder="Optional caption"
                  rows={2}
                  maxLength={180}
                  value={scene.subtitle}
                  onChange={(e) => editScene({ subtitle: e.target.value })}
                />
              </label>
              <label className="vb-label">
                Motion
                <select
                  aria-label="Scene motion"
                  value={scene.motion}
                  onChange={(e) => editScene({ motion: e.target.value as VideoScene['motion'] })}
                >
                  <option value="glide">Gentle glide</option>
                  <option value="turn">Slow turn</option>
                  <option value="still">Still</option>
                </select>
              </label>
              {project.template === 'hardware' && (
                <details className="vb-framing vb-hardware-camera">
                  <summary>Camera & light</summary>
                  <div className="vb-framing-content">
                    <div className="vb-fields">
                      <label className="vb-label">
                        Device finish
                        <select
                          aria-label="Film device finish"
                          value={scene.finish ?? 'silver'}
                          onChange={(e) =>
                            editScene({ finish: e.target.value as VideoScene['finish'] })
                          }
                        >
                          {DEVICE_FINISHES[scene.device].map((finish) => (
                            <option value={finish.id} key={finish.id}>
                              {finish.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="vb-label">
                        Lighting
                        <select
                          aria-label="Film device lighting"
                          value={scene.lighting ?? 'cinema'}
                          onChange={(e) =>
                            editScene({ lighting: e.target.value as VideoScene['lighting'] })
                          }
                        >
                          <option value="cinema">Cinematic</option>
                          <option value="studio">Soft studio</option>
                        </select>
                      </label>
                    </div>
                    <label className="vb-label">
                      Between shots
                      <select
                        aria-label="Shot transition"
                        value={scene.transition ?? 'cut'}
                        onChange={(e) =>
                          editScene({ transition: e.target.value as VideoScene['transition'] })
                        }
                      >
                        <option value="cut">Clean cut</option>
                        <option value="dissolve">Soft dissolve</option>
                      </select>
                    </label>
                    {scene.transition === 'dissolve' && (
                      <label className="vb-label">
                        Blend length · seconds
                        <input
                          aria-label="Scene blend duration"
                          type="number"
                          min=".08"
                          max="1.2"
                          step=".02"
                          value={scene.transitionDuration ?? 0.55}
                          onChange={(e) => {
                            const value = e.currentTarget.valueAsNumber;
                            if (Number.isFinite(value))
                              editScene({
                                transitionDuration: Math.max(0.08, Math.min(1.2, value)),
                              });
                          }}
                        />
                      </label>
                    )}
                    <label className="vb-label">
                      Motion detail
                      <select
                        aria-label="Camera motion detail"
                        value={scene.motionBlur ? 'natural' : 'crisp'}
                        onChange={(e) => editScene({ motionBlur: e.target.value === 'natural' })}
                      >
                        <option value="crisp">Crisp</option>
                        <option value="natural">Natural blur</option>
                      </select>
                    </label>
                    <p className="vb-hint">
                      Natural blur softens fast camera moves. Reading holds stay sharp.
                    </p>
                    <VideoOpticsControls
                      scene={scene}
                      onChange={editScene}
                      onSeek={(progress) => {
                        setPlaying(false);
                        setTime(
                          project.scenes
                            .slice(0, selected)
                            .reduce((sum, s) => sum + s.duration, 0) +
                            Math.min(
                              progress * scene.duration,
                              Math.max(0, scene.duration - 1 / 120),
                            ),
                        );
                      }}
                    />
                    <p className="vb-hint">
                      Set a beginning and an ending view. Forma moves smoothly between them.
                    </p>
                    <div className="vb-camera-head">
                      <span>Camera move</span>
                      <span>Start</span>
                      <span>End</span>
                    </div>
                    {cameraRow('Zoom · ×', 'zoomStart', 'zoomEnd', 0.45, 2.1, 0.05, 1, 1)}
                    {cameraRow('Orbit · °', 'cameraYaw', 'yawEnd', -180, 180, 1, 1, -12)}
                    {cameraRow('Tilt · °', 'cameraTilt', 'tiltEnd', -40, 40, 1)}
                    <details className="vb-camera-advanced">
                      <summary>More camera controls</summary>
                      {cameraRow('Roll · °', 'cameraRoll', 'rollEnd', -40, 40, 1)}
                      {cameraRow('Height · %', 'elevationStart', 'elevationEnd', -50, 50, 1, 100)}
                      {cameraRow(
                        'Pan across · %',
                        'cameraOffsetXStart',
                        'cameraOffsetXEnd',
                        -75,
                        75,
                        1,
                        100,
                      )}
                      {cameraRow(
                        'Pan up · %',
                        'cameraOffsetYStart',
                        'cameraOffsetYEnd',
                        -75,
                        75,
                        1,
                        100,
                      )}
                    </details>
                    <details className="vb-motion-beats">
                      <summary>
                        Motion beats{' '}
                        <span>
                          {motionBeats.length ? `${motionBeats.length} views` : 'Optional'}
                        </span>
                      </summary>
                      <p className="vb-hint">
                        Add a view where the camera should pause or change direction. Two identical
                        views hold the camera between them.
                      </p>
                      {motionBeats.length > 0 && (
                        <div className="vb-beat-list">
                          {motionBeats.map((point, index) => (
                            <div
                              className={`vb-beat-item ${Math.min(beatIndex, motionBeats.length - 1) === index ? 'is-selected' : ''}`}
                              key={`${index}-${point.progress}`}
                            >
                              <button
                                aria-label={`Select motion beat ${index + 1}`}
                                aria-pressed={Math.min(beatIndex, motionBeats.length - 1) === index}
                                onClick={() => setBeatIndex(index)}
                              >
                                <strong>
                                  {point.progress === 0
                                    ? 'Start'
                                    : point.progress === 1
                                      ? 'End'
                                      : `${Math.round(point.progress * 100)}%`}
                                </strong>
                                <span>{Math.round(point.yaw)}° orbit</span>
                                <span>{point.zoom.toFixed(2)}×</span>
                              </button>
                              <button
                                className="vb-icon"
                                aria-label={`Remove motion beat ${index + 1}`}
                                disabled={index === 0 || index === motionBeats.length - 1}
                                onClick={() => {
                                  editScene({
                                    cameraPath: motionBeats.filter((_, i) => i !== index),
                                  });
                                  setBeatIndex(Math.max(0, index - 1));
                                }}
                              >
                                <X size={12} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      {activeBeat && (
                        <div className="vb-beat-editor">
                          <div className="vb-fields">
                            {beatField('Time · %', 'progress', 1, 99, 1, 100)}
                            {beatField('Orbit · °', 'yaw', -180, 180, 1)}
                            {beatField('Zoom · ×', 'zoom', 0.45, 2.1, 0.05)}
                            {beatField('Tilt · °', 'tilt', -40, 40, 1)}
                          </div>
                          <details className="vb-camera-advanced">
                            <summary>More beat controls</summary>
                            <div className="vb-fields">
                              {beatField('Roll · °', 'roll', -40, 40, 1)}
                              {beatField('Height · %', 'elevation', -50, 50, 1, 100)}
                              {beatField('Pan across · %', 'offsetX', -75, 75, 1, 100)}
                              {beatField('Pan up · %', 'offsetY', -75, 75, 1, 100)}
                            </div>
                          </details>
                        </div>
                      )}
                      <div className="vb-beat-actions">
                        <button disabled={motionBeats.length >= 8} onClick={() => addBeat()}>
                          <Plus size={12} />
                          Add beat
                        </button>
                        {motionBeats.length > 0 && (
                          <button
                            disabled={
                              motionBeats.length >= 8 || !activeBeat || activeBeat.progress === 1
                            }
                            onClick={() => addBeat(true)}
                          >
                            Hold this view
                          </button>
                        )}
                        <button
                          onClick={() => {
                            editScene({
                              cameraPath: normalizeCameraPath(
                                [{ progress: 0 }, { progress: 1 }],
                                scene,
                              ),
                            });
                            setBeatIndex(0);
                          }}
                        >
                          Use endpoints
                        </button>
                      </div>
                    </details>
                    <div className="vb-light-controls">
                      <span className="vb-light-title">Light</span>
                      <label className="vb-label">
                        Light movement
                        <select
                          aria-label="Light movement"
                          value={scene.lightMode ?? 'sweep'}
                          onChange={(e) =>
                            editScene({ lightMode: e.target.value as VideoScene['lightMode'] })
                          }
                        >
                          <option value="directed">Directed · match the camera</option>
                          <option value="sweep">Automatic sweep</option>
                        </select>
                      </label>
                      <div className="vb-camera-head">
                        <span>Light</span>
                        <span>Start</span>
                        <span>End</span>
                      </div>
                      {cameraRow('Strength · %', 'lightStart', 'lightEnd', 0, 150, 1, 100, 1)}
                      {cameraRow('Angle · °', 'lightAngleStart', 'lightAngleEnd', -180, 180, 1)}
                      <p className="vb-hint">
                        Ease from shadow into light, or keep both values equal for steady
                        illumination.
                      </p>
                    </div>
                  </div>
                </details>
              )}
              <details className="vb-framing">
                <summary>
                  {project.template === 'hardware' ? 'Scene color' : 'Fine-tune framing'}
                </summary>
                <div className="vb-framing-content">
                  {project.template !== 'hardware' && (
                    <div className="vb-fields">
                      <label className="vb-label">
                        Device size · %
                        <input
                          type="number"
                          aria-label="Scene device size"
                          min="60"
                          max="160"
                          step="5"
                          value={Math.round((scene.deviceScale ?? 1) * 100)}
                          onChange={(e) =>
                            editScene({
                              deviceScale: Math.max(
                                0.6,
                                Math.min(1.6, Number(e.target.value) / 100),
                              ),
                            })
                          }
                        />
                      </label>
                      <label className="vb-label">
                        Camera angle · °
                        <input
                          type="number"
                          aria-label="Scene camera angle"
                          min="-180"
                          max="180"
                          step="1"
                          value={scene.cameraYaw ?? -12}
                          onChange={(e) =>
                            editScene({
                              cameraYaw: Math.max(-180, Math.min(180, Number(e.target.value))),
                            })
                          }
                        />
                      </label>
                    </div>
                  )}
                  <div className="vb-scene-background">
                    <label className="vb-color">
                      <input
                        aria-label="Scene background color"
                        type="color"
                        value={scene.background ?? project.background}
                        onChange={(e) => editScene({ background: e.target.value })}
                      />
                      <span>Scene background</span>
                    </label>
                    {scene.background && (
                      <button onClick={() => editScene({ background: undefined })}>
                        Use film color
                      </button>
                    )}
                  </div>
                  {project.template === 'cinematic' && scene.composition === 'detail' && (
                    <>
                      <div className="vb-crop-heading">
                        <span>Crop screen content</span>
                        <button
                          onClick={() =>
                            editScene({ screenCrop: { x: 0, y: 0, width: 1, height: 1 } })
                          }
                        >
                          Reset crop
                        </button>
                      </div>
                      <p className="vb-hint">
                        Trim status bars or focus on a part of your screen. Values are percentages
                        of the source.
                      </p>
                      <div className="vb-fields vb-crop-fields">
                        {(['x', 'y', 'width', 'height'] as const).map((key) => (
                          <label className="vb-label" key={key}>
                            {
                              ({ x: 'Left', y: 'Top', width: 'Width', height: 'Height' } as const)[
                                key
                              ]
                            }{' '}
                            · %
                            <input
                              type="number"
                              aria-label={`Screen crop ${key}`}
                              min={key === 'x' || key === 'y' ? 0 : 2}
                              max={
                                key === 'x' || key === 'y'
                                  ? 98
                                  : Math.round(
                                      (1 - (key === 'width' ? screenCrop.x : screenCrop.y)) * 100,
                                    )
                              }
                              step="1"
                              value={Math.round(screenCrop[key] * 100)}
                              onChange={(e) => cropScreen(key, Number(e.target.value))}
                            />
                          </label>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </details>
            </div>
            <div className="vb-section" hidden={inspector !== 'film'}>
              <h2>Look & sound</h2>
              <div className="vb-colors">
                <label className="vb-color">
                  <input
                    aria-label="Film background color"
                    type="color"
                    value={project.background}
                    onChange={(e) => change({ ...project, background: e.target.value })}
                  />
                  <span>Background</span>
                </label>
                <label className="vb-color">
                  <input
                    aria-label="Film accent color"
                    type="color"
                    value={project.accent}
                    onChange={(e) => change({ ...project, accent: e.target.value })}
                  />
                  <span>Accent</span>
                </label>
              </div>
              <button
                className="vb-soundtrack"
                disabled={!audioSupported || mediaBusy}
                onClick={() => musicInput.current?.click()}
              >
                <Music2 size={16} />
                <span>{soundtrack ? soundtrack.name : 'Add a soundtrack'}</span>
                <Plus size={14} />
              </button>
              {soundtrack ? (
                <>
                  <div className="vb-volume">
                    <Volume2 size={14} />
                    <input
                      aria-label="Soundtrack volume"
                      type="range"
                      min="0"
                      max="1"
                      step=".05"
                      value={volume}
                      onChange={(e) => setVolume(Number(e.target.value))}
                    />
                    <button
                      className="vb-icon"
                      aria-label="Remove soundtrack"
                      onClick={() => setSoundtrack(null)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <p className="vb-hint">Loops to fit your film. Saved with your project.</p>
                </>
              ) : (
                <p className="vb-hint">
                  {audioSupported
                    ? 'Optional · use audio you have permission to share.'
                    : 'Soundtrack export needs a browser with H.264 and AAC encoding. Silent video is available.'}
                </p>
              )}
            </div>
            <div className="vb-privacy">
              <Check size={13} />
              <span>Your media stays in this browser.</span>
            </div>
          </fieldset>
        </aside>
      </div>
      <input
        ref={upload}
        hidden
        type="file"
        accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
        multiple
        onChange={(e) => {
          if (e.target.files) void addFiles(e.target.files);
        }}
      />
      <input
        ref={openFile}
        hidden
        type="file"
        accept=".forma-video,application/json"
        onChange={(e) => {
          if (e.target.files?.[0]) void importProject(e.target.files[0]);
        }}
      />
      <input
        ref={musicInput}
        hidden
        type="file"
        accept="audio/mpeg,audio/wav,audio/mp4,audio/x-m4a,audio/ogg"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          setMediaBusy(true);
          void decodeSoundtrack(f)
            .then((buffer) => {
              setSoundtrack({ name: f.name, buffer, blob: f });
              setNotice('Soundtrack added.');
            })
            .catch((e) => setError(errorText(e)))
            .finally(() => {
              setMediaBusy(false);
              if (musicInput.current) musicInput.current.value = '';
            });
        }}
      />
      {error && !exportOpen && (
        <div className="vb-error" role="alert">
          <span>{error}</span>
          {!ready && (
            <button
              onClick={() => {
                setError('');
                setRetry((v) => v + 1);
              }}
            >
              Retry preview
            </button>
          )}
          <button aria-label="Dismiss error" onClick={() => setError('')}>
            <X size={16} />
          </button>
        </div>
      )}
      {notice && (
        <div className="vb-toast" role="status">
          <Check size={15} />
          {notice}
        </div>
      )}
      <dialog
        ref={exportDialog}
        className="vb-export-dialog"
        aria-labelledby="film-output-title"
        onCancel={(e) => {
          if (busy) e.preventDefault();
          else setExportOpen(false);
        }}
        onClose={() => {
          if (!busy) setExportOpen(false);
        }}
      >
        <div className="vb-modal-heading">
          <h2 id="film-output-title">
            {result ? 'Film exported' : busy ? 'Exporting film' : 'Export film'}
          </h2>
          <button
            className="vb-icon"
            aria-label="Close export"
            disabled={busy}
            onClick={() => setExportOpen(false)}
          >
            <X size={19} />
          </button>
        </div>
        <div className="vb-review">
          <canvas ref={exportStill} aria-label="Current frame" hidden={!!result} />
          {result && reviewURL && (
            <video playsInline controls src={reviewURL} aria-label="Exported film" />
          )}
        </div>
        <div className="vb-output-line">
          <strong>{project.name.trim() || 'Untitled film'}</strong>
          <span>
            {stamp(duration)} · {outputWidth} × {outputHeight} · {fps} fps
            {result
              ? ' · ' +
                result.extension.toUpperCase() +
                ' · ' +
                (result.blob.size / 1048576).toFixed(1) +
                ' MB'
              : ''}
          </span>
        </div>
        {error && (
          <p className="vb-modal-error" role="alert">
            {error}
          </p>
        )}
        {busy ? (
          <div className="vb-export-progress">
            <LoaderCircle className="vb-spinner" size={28} />
            <strong>{Math.round(progress * 100)}%</strong>
            <progress max="1" value={progress} />
            <p>Rendering your film. Keep this tab open.</p>
            <button className="vb-button" onClick={() => abort.current?.abort()}>
              Cancel export
            </button>
          </div>
        ) : (
          <>
            {!result && (
              <>
                <div className="vb-output-options">
                  <label className="vb-label">
                    Resolution
                    <select
                      aria-label="Export resolution"
                      value={quality}
                      onChange={(e) => {
                        setQuality(Number(e.target.value));
                        setResult(null);
                      }}
                    >
                      <option value={2160}>2160p 4K</option>
                      <option value={1080}>1080p Full HD</option>
                      <option value={720}>720p HD</option>
                    </select>
                  </label>
                  <label className="vb-label">
                    Frame rate
                    <select
                      aria-label="Export frame rate"
                      value={fps}
                      onChange={(e) => {
                        setFps(Number(e.target.value) as 30 | 60);
                        setResult(null);
                      }}
                    >
                      <option value={30}>30 fps</option>
                      <option value={60}>60 fps</option>
                    </select>
                  </label>
                </div>
                <p className="vb-hint">
                  {soundtrack
                    ? 'MP4 with audio. Music loops and fades at both ends.'
                    : 'Downloads as MP4, or WebM if MP4 is unavailable.'}
                </p>
              </>
            )}
            <div className="vb-modal-actions">
              {result ? (
                <>
                  <button
                    className="vb-button"
                    onClick={() =>
                      download(result.blob, `${filename(project.name)}.${result.extension}`)
                    }
                  >
                    <ArrowDownToLine size={16} />
                    Download again
                  </button>
                  <button
                    className="vb-button vb-button-quiet"
                    onClick={() => setExportOpen(false)}
                  >
                    Done
                  </button>
                </>
              ) : (
                <button className="vb-button" onClick={() => void renderVideo()}>
                  <Film size={17} />
                  Export & download
                </button>
              )}
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
