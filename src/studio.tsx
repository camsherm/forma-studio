import { isSupportedScreenType, isScreenDataURL, decodeScreenData } from './screen-data';
import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  Crosshair,
  Aperture,
  ArrowDownToLine,
  ArrowUpFromLine,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Copy,
  Expand,
  FileUp,
  Film,
  FolderOpen,
  Image as ImageIcon,
  Layers2,
  LoaderCircle,
  Maximize2,
  Monitor,
  MonitorUp,
  Move3D,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Settings2,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Tablet,
  Undo2,
  Redo2,
  Video,
  Watch,
  X,
  Trash2,
  Link2,
  ScanLine,
} from 'lucide-react';
import { StudioEngine, currentDuoFoldAngle } from './engine';
import {
  foldRevealProgress,
  computeDuoDisplayState,
  duoLoopTimeForAngle,
  DUO_PRESET_DURATION,
} from './duo-motion';
import { normalizeView, stillConfig } from './scene-motion';
import { exportImage, exportVideo, downloadBlob, type CaptureStats } from './exporter';
import { useLiveQuality, recordingDelay, type LiveQuality } from './use-live-quality';
import {
  DEFAULT_CONFIG,
  DEVICE_NAMES,
  ASPECTS,
  type StudioConfig,
  type DeviceType,
  type MediaSource,
  type StudioEngineAPI,
  type DuoManualTransition,
} from './types';
import { saveLocal, loadLocal, blobToData, type StoredAsset, type Project } from './storage';
import { DEVICE_FINISHES, DEVICE_DETAILS, deviceFinish } from './device-catalog';
import {
  deepClone,
  validatedConfig,
  interruptManualTransition,
  configForAutosave,
  resetDefaultScreenFraming,
  configForDeviceLaunch,
  urlForDevice,
} from './project-state';
import { BrandLockup } from './brand';
import DuoController from './duo-controller';
import ExportPreview, {
  exportPreviewConfig,
  type ExportBackground,
  type ExportPreviewHandle,
} from './export-preview';
import { ScreenGuidance } from './screen-guidance';
import { LIGHTING_STYLES } from './lighting';
import { environments, environmentURL } from './environments';
import { studioBackdrop } from './studio-backdrop';
import './style.css';
import './studio-enhancements.css';

type Asset = StoredAsset & { url: string; media: MediaSource };
type Modal = 'export' | 'live' | 'guide' | null;
const deviceIcons = { iphone: Smartphone, duo: Layers2, ipad: Tablet, mac: Monitor, watch: Watch };
const palettes = [
  { name: 'Cloud', color: '#f0f0f2' },
  { name: 'Linen', color: '#e9e5df' },
  { name: 'Mist', color: '#dce5e9' },
  { name: 'Sage', color: '#dce3da' },
  { name: 'Lilac', color: '#e2dfee' },
  { name: 'Graphite', color: '#202020' },
];
const MAX_ASSETS = 12;
const MAX_MEDIA_BYTES = 180 * 1024 * 1024;
const MAX_PROJECT_BYTES = 300 * 1024 * 1024;
function disposeAsset(asset: Asset) {
  if (asset.media instanceof HTMLVideoElement) {
    asset.media.pause();
    asset.media.removeAttribute('src');
    asset.media.srcObject = null;
    asset.media.load();
  }
  URL.revokeObjectURL(asset.url);
}
function timed<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
async function seekVideo(
  video: HTMLVideoElement,
  time: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
  const target = Math.max(0, Math.min(time, Math.max(0, video.duration - 0.001)));
  video.pause();
  if (!video.seeking && Math.abs(video.currentTime - target) < 0.0001 && video.readyState >= 2)
    return;
  await new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', failed);
      signal?.removeEventListener('abort', cancel);
      error ? reject(error) : resolve();
    };
    const done = () => finish();
    const failed = () =>
      finish(new Error('This recording could not seek to the next frame. Try H.264 MP4.'));
    const cancel = () => finish(new DOMException('Export cancelled.', 'AbortError'));
    const timer = setTimeout(
      () => finish(new Error('The video decoder took too long. Try a smaller recording.')),
      8000,
    );
    video.addEventListener('seeked', done, { once: true });
    video.addEventListener('error', failed, { once: true });
    signal?.addEventListener('abort', cancel, { once: true });
    video.currentTime = target;
  });
}
function launchConfig(value: unknown): StudioConfig {
  return configForDeviceLaunch(value, new URLSearchParams(location.search).get('device'));
}
function Range({
  label,
  value,
  min,
  max,
  step = 1,
  onChange,
  unit = '',
  display,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (n: number) => void;
  unit?: string;
  display?: string;
}) {
  return (
    <label className="range-field">
      <span className="range-heading">
        <span>{label}</span>
        <span className="range-value">{display ?? `${Math.round(value)}${unit}`}</span>
      </span>
      <input
        aria-label={label}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ '--range': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties}
      />
    </label>
  );
}
function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
}) {
  return (
    <button
      className={`toggle ${checked ? 'on' : ''}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
    >
      <span />
    </button>
  );
}
export default function Studio() {
  const [config, setConfig] = useState<StudioConfig>(() => launchConfig(DEFAULT_CONFIG));
  const configRef = useRef(config);
  configRef.current = config;
  const backdrop = useMemo(
    () =>
      studioBackdrop(
        config.environment ? { background: '#202020', backgroundStyle: 'solid' } : config,
      ),
    [config.environment, config.background, config.backgroundStyle],
  );
  const [focusPicking, setFocusPicking] = useState(false);
  const [poseTransitioning, setPoseTransitioning] = useState(false);
  const poseRaf = useRef(0);
  const manualFold = useRef<(Omit<DuoManualTransition, 'elapsed'> & { began: number }) | null>(
    null,
  );
  const manualAt = (now = performance.now()): DuoManualTransition | null =>
    manualFold.current
      ? { ...manualFold.current, elapsed: Math.max(0, (now - manualFold.current.began) / 1000) }
      : null;
  const stopPose = useCallback((preserveDisplay = false) => {
    cancelAnimationFrame(poseRaf.current);
    poseRaf.current = 0;
    if (preserveDisplay && manualFold.current) {
      const held = interruptManualTransition(configRef.current.foldAngle, {
        ...manualFold.current,
        elapsed: Math.max(0, (performance.now() - manualFold.current.began) / 1000),
      });
      manualFold.current = { ...held, began: performance.now() - held.elapsed * 1000 };
    } else manualFold.current = null;
    setPoseTransitioning(false);
  }, []);
  useEffect(() => () => cancelAnimationFrame(poseRaf.current), []);
  const [projectFile, setProjectFile] = useState<{ url: string; filename: string } | null>(null);
  const [name, setName] = useState('Untitled scene');
  const [assets, setAssets] = useState<Asset[]>([]);
  const assetsRef = useRef(assets);
  assetsRef.current = assets;
  const [primary, setPrimary] = useState<string | null>(null);
  const [secondary, setSecondary] = useState<string | null>(null);
  const [cover, setCover] = useState<string | null>(null);
  const [screenTarget, setScreenTarget] = useState<'primary' | 'secondary' | 'cover'>('primary');
  const [restoreFailed, setRestoreFailed] = useState(false);
  const requestedScreenPose = useRef<'primary' | 'secondary' | 'cover' | null>(null);
  const [screenPoseRequest, setScreenPoseRequest] = useState(0);
  // A versioned request also runs for reusing the same media or restoring an
  // already-default display, after React commits framing and source changes.
  const requestScreenPose = useCallback((target: 'primary' | 'secondary' | 'cover') => {
    const next = configRef.current.device === 'duo' ? target : 'primary';
    requestedScreenPose.current = next;
    setScreenTarget(next);
    setScreenPoseRequest((version) => version + 1);
  }, []);
  const [tab, setTab] = useState<'scene' | 'screen' | 'fold' | 'motion'>('scene');
  const [modal, setModal] = useState<Modal>(null);
  const [projectMenu, setProjectMenu] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const timeUI = useRef(false);
  timeUI.current = config.device === 'duo' || (panelOpen && (tab === 'fold' || tab === 'motion'));
  const [playing, setPlaying] = useState(
    () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const [time, setTime] = useState(0);
  const timeRef = useRef(0);
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [saveStatus, setSaveStatus] = useState('Saved on this device');
  const [dragging, setDragging] = useState(false);
  // Decode the saved scene before the first GPU frame; shader compilation must not
  // compete with startup media deadlines on slower devices.
  const renderReady = useRef(false);
  renderReady.current = ready && loaded && !error;
  const [historyVersion, setHistoryVersion] = useState(0);
  const history = useRef<{
    past: StudioConfig[];
    future: StudioConfig[];
    last: number;
    key: string;
  }>({ past: [], future: [], last: 0, key: '' });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engine = useRef<StudioEngineAPI | null>(null);
  const stageArea = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  const uploadTarget = useRef<'primary' | 'secondary' | 'cover'>('primary');
  const exporting = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ url: string; blob: Blob; extension: string } | null>(null);
  const [exportType, setExportType] = useState<'image' | 'video'>('image');
  const [imageFormat, setImageFormat] = useState<'png' | 'jpeg'>('png');
  const [resolution, setResolution] = useState(2560);
  const [exportBackground, setExportBackground] = useState<ExportBackground>('transparent');
  const [floatingShadow, setFloatingShadow] = useState(true);
  const [exportTime, setExportTime] = useState(0);
  const [previewStatus, setPreviewStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const exportResume = useRef<boolean | null>(null);
  const [fps, setFps] = useState<30 | 60>(60);
  const [liveFps, setLiveFps] = useState<30 | 60>(30);
  const exportPreviewRef = useRef<ExportPreviewHandle | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [captureStats, setCaptureStats] = useState<CaptureStats | null>(null);
  const [recordedSource, setRecordedSource] = useState<LiveQuality | null>(null);
  const [live, setLive] = useState<{
    stream: MediaStream;
    video: HTMLVideoElement;
    name: string;
  } | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveMode, setLiveMode] = useState<'usb' | 'wireless' | 'desktop'>('usb');
  const liveQuality = useLiveQuality(live?.video ?? null);
  const liveQualityRef = useRef(liveQuality);
  liveQualityRef.current = liveQuality;
  const [liveError, setLiveError] = useState('');
  const [guidePage, setGuidePage] = useState(0);
  const liveAttempt = useRef(0);

  const loadedRef = useRef(false);
  const mediaBusyRef = useRef(false);
  const pendingAssets = useRef(0);
  const [mediaBusy, setMediaBusy] = useState(false);
  const modalRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLElement>(null);
  const adjustRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!panelOpen) return;
    const inspector = inspectorRef.current;
    if (!inspector) return;
    const origin = document.activeElement;
    const raf = requestAnimationFrame(() =>
      inspector
        .querySelector<HTMLElement>(
          '.inspector-content button,.inspector-content input,.inspector-content summary',
        )
        ?.focus(),
    );
    return () => {
      cancelAnimationFrame(raf);
      requestAnimationFrame(() => {
        if (
          !modalRef.current &&
          (document.activeElement === document.body || inspector.contains(document.activeElement))
        ) {
          const target =
            origin instanceof HTMLElement && origin.isConnected ? origin : adjustRef.current;
          target?.focus();
        }
      });
    };
  }, [panelOpen]);
  useEffect(() => {
    if (!panelOpen) return;
    const dismiss = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      if (
        !inspectorRef.current?.contains(target) &&
        !target.closest('.tool-dock,.duo-controller,.studio-toolbar,.scene-frame')
      )
        setPanelOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [panelOpen]);
  useEffect(() => {
    if (panelOpen) inspectorRef.current?.querySelector('.inspector-content')?.scrollTo({ top: 0 });
  }, [tab, panelOpen]);
  useEffect(() => {
    if (!panelOpen) return;
    const inspector = inspectorRef.current;
    const workspace = inspector?.parentElement;
    if (!inspector || !workspace) return;
    const update = () => {
      const height = inspector.offsetHeight;
      if (height > 0) workspace.style.setProperty('--studio-sheet-height', `${height}px`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(inspector);
    update();
    return () => {
      observer.disconnect();
      workspace.style.removeProperty('--studio-sheet-height');
    };
  }, [panelOpen, tab]);
  const tell = useCallback((message: string) => {
    setToast(message);
  }, []);
  useEffect(
    () => () => {
      if (projectFile) URL.revokeObjectURL(projectFile.url);
    },
    [projectFile],
  );
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 4200);
    return () => clearTimeout(t);
  }, [toast]);
  const patch = useCallback(
    (changes: Partial<StudioConfig>, record = true) => {
      if (exporting.current || !loadedRef.current) return;
      if (record) stopPose(!('motion' in changes || 'duoDisplaySnapshot' in changes));
      setConfig((current) => {
        const next = { ...current, ...changes };
        if (record) {
          const h = history.current;
          const key = Object.keys(changes).join(',');
          if (Date.now() - h.last > 450 || key !== h.key) {
            h.past = [
              ...h.past.slice(-49),
              deepClone(configForAutosave(current, timeRef.current, manualAt())),
            ];
            h.future = [];
            setHistoryVersion((v) => v + 1);
          }
          h.last = Date.now();
          h.key = key;
        }
        return next;
      });
    },
    [stopPose],
  );
  const undo = useCallback(() => {
    if (exporting.current || !loadedRef.current) return;
    const held = configForAutosave(configRef.current, timeRef.current, manualAt());
    stopPose();
    const h = history.current;
    if (!h.past.length) return;
    const next = h.past.pop()!;
    h.future.push(deepClone(held));
    h.last = 0;
    if (next.motion !== configRef.current.motion) {
      timeRef.current = 0;
      setTime(0);
      setPlaying(
        next.motion !== 'still' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      );
    }
    setConfig(next);
    setHistoryVersion((v) => v + 1);
  }, []);
  const redo = useCallback(() => {
    if (exporting.current || !loadedRef.current) return;
    const held = configForAutosave(configRef.current, timeRef.current, manualAt());
    stopPose();
    const h = history.current;
    if (!h.future.length) return;
    const next = h.future.pop()!;
    h.past.push(deepClone(held));
    h.last = 0;
    if (next.motion !== configRef.current.motion) {
      timeRef.current = 0;
      setTime(0);
      setPlaying(
        next.motion !== 'still' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      );
    }
    setConfig(next);
    setHistoryVersion((v) => v + 1);
  }, []);
  void historyVersion;
  const changeView = useCallback((view: StudioConfig['view']) => {
    if (exporting.current || !loadedRef.current) return;
    const current = configRef.current,
      h = history.current;
    if (Date.now() - h.last > 450 || h.key !== 'view') {
      h.past = [
        ...h.past.slice(-49),
        deepClone(configForAutosave(current, timeRef.current, manualAt())),
      ];
      h.future = [];
      setHistoryVersion((v) => v + 1);
    }
    h.last = Date.now();
    h.key = 'view';
    const next = { ...current, view };
    configRef.current = next;
    setConfig(next);
  }, []);
  const loadAsset = useCallback(async (stored: StoredAsset): Promise<Asset> => {
    const url = URL.createObjectURL(stored.blob);
    let media: MediaSource | undefined;
    try {
      if (stored.type === 'video') {
        const video = document.createElement('video');
        media = video;
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = 'auto';
        await new Promise<void>((resolve, reject) => {
          const finish = (error?: Error) => {
            clearTimeout(timer);
            video.onloadeddata = null;
            video.onerror = null;
            error ? reject(error) : resolve();
          };
          const timer = setTimeout(
            () => finish(new Error('This video took too long to open. Try a shorter MP4 (H.264).')),
            15000,
          );
          video.onloadeddata = () => finish();
          video.onerror = () =>
            finish(
              new Error('This video format cannot be opened in this browser. Try MP4 (H.264).'),
            );
          video.src = url;
          video.load();
        });
      } else {
        const image = new window.Image();
        media = image;
        image.src = url;
        await timed(
          image.decode(),
          15000,
          'This image took too long to open. Try a smaller PNG or JPG.',
        ).catch((error) => {
          throw new Error(
            error instanceof Error && error.message.includes('too long')
              ? error.message
              : 'This image format cannot be opened in this browser. Try PNG, JPG, or WebP.',
          );
        });
      }
      const width = media instanceof HTMLVideoElement ? media.videoWidth : media.naturalWidth;
      const height = media instanceof HTMLVideoElement ? media.videoHeight : media.naturalHeight;
      if (!width || !height)
        throw new Error('This file does not contain a readable image or video.');
      return { ...stored, url, media, width, height };
    } catch (error) {
      if (media instanceof HTMLVideoElement) {
        media.pause();
        media.removeAttribute('src');
        media.load();
      }
      URL.revokeObjectURL(url);
      throw error;
    }
  }, []);
  useEffect(() => {
    let mounted = true;
    timed(loadLocal(), 8000, 'Saved work could not be read.')
      .then(async (p) => {
        if (!p) return;
        if (!Array.isArray(p.assets)) throw new Error('Saved work is not readable.');
        const decoded = await Promise.allSettled(p.assets.map(loadAsset));
        const restored = decoded
          .filter((a): a is PromiseFulfilledResult<Asset> => a.status === 'fulfilled')
          .map((a) => a.value);
        if (!mounted) {
          restored.forEach(disposeAsset);
          return;
        }
        setName(String(p.name || 'Untitled scene').slice(0, 80));
        setConfig(launchConfig(p.config));
        setPlaying(
          launchConfig(p.config).motion !== 'still' &&
            !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        );
        assetsRef.current = restored;
        setAssets(restored);
        setPrimary(restored.some((a) => a.id === p.primary) ? p.primary : null);
        setSecondary(restored.some((a) => a.id === p.secondary) ? p.secondary : null);
        setCover(restored.some((a) => a.id === p.cover) ? p.cover! : null);
        if (decoded.some((a) => a.status === 'rejected')) {
          setRestoreFailed(true);
          setSaveStatus('Original saved scene protected');
          tell('Some saved screens could not open. Your original saved scene is preserved.');
        }
      })
      .catch(() => {
        if (mounted) {
          setRestoreFailed(true);
          setSaveStatus('Original saved scene protected');
        }
      })
      .finally(() => {
        if (mounted) {
          loadedRef.current = true;
          setLoaded(true);
        }
      });
    return () => {
      mounted = false;
    };
  }, [loadAsset, tell]);
  // Preserve the incoming homepage choice until restoration is complete. Later
  // device changes, including portable project opens, become the refresh target.
  useEffect(() => {
    if (!loaded) return;
    const next = urlForDevice(location.href, config.device);
    if (next !== location.href) window.history.replaceState(window.history.state, '', next);
  }, [loaded, config.device]);
  useEffect(() => {
    if (!loaded || restoreFailed) return;
    let active = true;
    setSaveStatus('Saving…');
    const t = setTimeout(() => {
      const project: Project = {
        name,
        config: configForAutosave(config, timeRef.current, manualAt()),
        assets: assets.map(({ id, name, type, blob, width, height }) => ({
          id,
          name,
          type,
          blob,
          width,
          height,
        })),
        primary,
        secondary,
        cover,
      };
      saveLocal(project)
        .then(() => {
          if (active) setSaveStatus('Saved on this device');
        })
        .catch(() => {
          if (active) setSaveStatus('Autosave unavailable · save a project file');
        });
    }, 350);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [loaded, restoreFailed, name, config, assets, primary, secondary, cover]);
  useEffect(() => {
    // A slow WebGL context can otherwise block the IndexedDB startup timer.
    if (!loaded || !canvasRef.current) return;
    try {
      const instance = new StudioEngine(canvasRef.current, configRef.current, changeView);
      instance.setTransparent(true, true);
      engine.current = instance;
      return () => {
        instance.dispose();
        engine.current = null;
      };
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : 'The 3D scene could not start. Try a browser with WebGL enabled.',
      );
    }
  }, [loaded]);
  useEffect(() => {
    if (!exporting.current) {
      engine.current?.update(config);
      engine.current?.setTransparent(!config.environment, true);
    }
  }, [loaded, config, busy]);
  // A different device may need its own geometry and textures. Keep its preview
  // and export gate pending, and ignore completion from a superseded selection.
  useEffect(() => {
    const instance = engine.current;
    if (!instance) return;
    let active = true;
    const device = config.device;
    setReady(false);
    setError('');
    timed(
      instance.whenReady(),
      60000,
      'This device took too long to load. Check your connection and try again.',
    )
      .then(() => {
        if (active && configRef.current.device === device) setReady(true);
      })
      .catch((e) => {
        if (active && configRef.current.device === device)
          setError(
            e instanceof Error ? e.message : 'This device could not load. Please try again.',
          );
      });
    return () => {
      active = false;
    };
  }, [loaded, config.device, config.environment]);
  useEffect(() => {
    if (exporting.current) return;
    const a = assets.find((a) => a.id === primary)?.media ?? null;
    const b = assets.find((a) => a.id === secondary)?.media ?? null;
    const c = assets.find((a) => a.id === cover)?.media ?? null;
    engine.current?.setMedia(live?.video ?? a, b, c);
  }, [loaded, assets, primary, secondary, cover, live, ready, busy]);
  const sizeScene = useCallback(() => {
    if (exporting.current || !stageArea.current || !frameRef.current) return;
    const area = stageArea.current.getBoundingClientRect();
    const ratio = ASPECTS[configRef.current.aspect];
    const w = Math.min(area.width, area.height * ratio);
    const h = w / ratio;
    frameRef.current.style.width = `${w}px`;
    frameRef.current.style.height = `${h}px`;
    if (w > 0 && h > 0) {
      engine.current?.resize(w, h, Math.min(window.devicePixelRatio, 2));
      // Finish decoding demo screens before compiling the first frame.
      if (renderReady.current) engine.current?.render(timeRef.current, manualAt() ?? undefined);
    }
  }, []);
  useEffect(() => {
    const observer = new ResizeObserver(sizeScene);
    if (stageArea.current) observer.observe(stageArea.current);
    sizeScene();
    return () => observer.disconnect();
  }, [loaded, sizeScene, ready]);
  useEffect(() => {
    sizeScene();
  }, [config.aspect, sizeScene]);
  useEffect(() => {
    let raf = 0;
    let previous = performance.now();
    let lastUI = 0;
    const tick = (now: number) => {
      const delta = Math.max(0, Math.min((now - previous) / 1000, 0.05));
      previous = now;
      if (!exporting.current && renderReady.current) {
        if (playingRef.current)
          timeRef.current = (timeRef.current + delta) % configRef.current.duration;
        engine.current?.render(timeRef.current, manualAt(now) ?? undefined);
        if (timeUI.current && now - lastUI > 60) {
          setTime(timeRef.current);
          lastUI = now;
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  useEffect(() => {
    if (exporting.current) return;
    assets.forEach((a) => {
      if (!(a.media instanceof HTMLVideoElement)) return;
      const active =
        (!live && a.id === primary) ||
        (config.device === 'duo' && (a.id === secondary || a.id === cover));
      if (playing && active) a.media.play().catch(() => {});
      else a.media.pause();
    });
  }, [playing, assets, primary, secondary, cover, config.device, live, busy]);
  useEffect(() => {
    if (panelOpen) setTime(timeRef.current);
  }, [panelOpen, tab]);
  const upload = useCallback((target: 'primary' | 'secondary' | 'cover' = 'primary') => {
    if (exporting.current || !loadedRef.current) return;
    uploadTarget.current = target;
    inputRef.current?.click();
  }, []);
  const addFiles = useCallback(
    async (files: File[], target: 'primary' | 'secondary' | 'cover' = 'primary') => {
      if (exporting.current || !loadedRef.current) return;
      if (mediaBusyRef.current) {
        tell('Wait for your current screens to finish opening.');
        return;
      }
      const valid = files.filter((f) => isSupportedScreenType(f.type));
      if (!valid.length) {
        tell('Choose a PNG, JPG, WebP, MP4 or WebM file.');
        return;
      }
      if (assetsRef.current.length + pendingAssets.current + valid.length > MAX_ASSETS) {
        tell('Keep up to 12 screens per project. Remove a screen to add another.');
        return;
      }
      if (
        assetsRef.current.reduce((sum, a) => sum + a.blob.size, 0) +
          valid.reduce((sum, f) => sum + f.size, 0) >
        MAX_MEDIA_BYTES
      ) {
        tell('Keep project media under 180 MB so your saved project opens reliably.');
        return;
      }
      mediaBusyRef.current = true;
      pendingAssets.current = valid.length;
      setMediaBusy(true);
      const created: Asset[] = [];
      try {
        for (const file of valid) {
          try {
            created.push(
              await loadAsset({
                id: crypto.randomUUID(),
                name: file.name,
                type: file.type.startsWith('video/') ? 'video' : 'image',
                blob: file,
                width: 0,
                height: 0,
              }),
            );
          } catch (error) {
            tell(error instanceof Error ? error.message : 'That file could not be opened.');
          }
        }
        if (!created.length) return;
        if (exporting.current) {
          created.forEach(disposeAsset);
          return;
        }
        const next = [...assetsRef.current, ...created];
        assetsRef.current = next;
        setAssets(next);
        const destination = configRef.current.device === 'duo' ? target : 'primary';
        if (destination === 'secondary') setSecondary(created[0].id);
        else if (destination === 'cover') setCover(created[0].id);
        else {
          setPrimary(created[0].id);
          if (liveRef.current) {
            liveRef.current.stream.getTracks().forEach((t) => t.stop());
            liveRef.current.video.srcObject = null;
            liveRef.current = null;
            setLive(null);
          }
          if (created[1] && configRef.current.device === 'duo') setSecondary(created[1].id);
        }
        requestScreenPose(destination);
        setTab('screen');
        setPanelOpen(true);
        tell(created.length > 1 ? `${created.length} screens added` : 'Screen added');
      } finally {
        pendingAssets.current = 0;
        mediaBusyRef.current = false;
        setMediaBusy(false);
      }
    },
    [loadAsset, tell, requestScreenPose],
  );
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if (
        exporting.current ||
        !loadedRef.current ||
        (e.target as HTMLElement)?.matches('input,textarea,[contenteditable]')
      )
        return;
      const files = Array.from(e.clipboardData?.files ?? []);
      if (files.length) {
        e.preventDefault();
        void addFiles(files, configRef.current.device === 'duo' ? screenTarget : 'primary');
      }
    };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [addFiles, screenTarget]);
  const stopLive = useCallback(() => {
    if (exporting.current || !loadedRef.current) return;
    liveRef.current?.stream.getTracks().forEach((t) => t.stop());
    if (liveRef.current) liveRef.current.video.srcObject = null;
    liveRef.current = null;
    setLive(null);
  }, []);
  useEffect(
    () => () => {
      liveAttempt.current++;
      abort.current?.abort();
      liveRef.current?.stream.getTracks().forEach((t) => t.stop());
      if (liveRef.current) liveRef.current.video.srcObject = null;
      assetsRef.current.forEach(disposeAsset);
    },
    [],
  );
  const connectLive = async () => {
    if (exporting.current || !loadedRef.current || liveBusy) return;
    if (mediaBusyRef.current) {
      tell('Wait for your current screens to finish opening.');
      return;
    }
    if (!navigator.mediaDevices?.getDisplayMedia) {
      tell(
        'Live screen sharing needs desktop Chrome, Edge, or Safari over HTTPS. Screenshot uploads work here.',
      );
      return;
    }
    setLiveBusy(true);
    setLiveError('');
    const attempt = ++liveAttempt.current;
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          displaySurface: 'window',
          width: { ideal: 3840 },
          height: { ideal: 2160 },
          frameRate: { ideal: 60, max: 60 },
        },
        audio: false,
      });
      if (exporting.current || attempt !== liveAttempt.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await timed(video.play(), 10000, 'The shared window did not start playing.');
      if (!video.videoWidth || !video.videoHeight)
        throw new Error('The shared window did not provide readable frames.');
      if (attempt !== liveAttempt.current) {
        stream.getTracks().forEach((t) => t.stop());
        video.srcObject = null;
        return;
      }
      stopLive();
      const activeStream = stream;
      stream.getVideoTracks()[0].addEventListener(
        'ended',
        () => {
          if (liveRef.current?.stream === activeStream) {
            abort.current?.abort();
            liveRef.current.video.srcObject = null;
            liveRef.current = null;
            setLive(null);
            tell('Live screen disconnected');
          }
        },
        { once: true },
      );
      const source = {
        stream,
        video,
        name: stream.getVideoTracks()[0].label.startsWith('web-contents-media-stream:')
          ? 'Shared browser tab'
          : stream.getVideoTracks()[0].label || 'Live screen',
      };
      liveRef.current = source;
      setLive(source);
      requestScreenPose('primary');
      setModal(null);
      setTab('screen');
      setPanelOpen(true);
      setPlaying(true);
      tell('Live screen connected. Use your device as usual.');
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      if (attempt !== liveAttempt.current) return;
      const err = e as DOMException;
      console.warn('Live capture failed:', err.name, err.message);
      const message =
        err.name === 'NotAllowedError'
          ? 'Sharing was cancelled or not allowed. Connect again when you’re ready.'
          : err.name === 'InvalidStateError'
            ? 'Bring this studio tab to the front, then press Connect again.'
            : err.name === 'NotReadableError'
              ? 'macOS could not share this window. Check Screen & System Audio Recording access for your browser in System Settings, then reopen the browser.'
              : err.name === 'NotFoundError'
                ? 'No shareable window is available. Open the QuickTime or Mirroring preview first.'
                : 'This browser could not open screen sharing. Try desktop Chrome or Safari and check macOS screen recording access.';
      setLiveError(message);
      tell(message);
    } finally {
      if (attempt === liveAttempt.current) setLiveBusy(false);
    }
  };
  const animatePreview = () => {
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      canvasRef.current?.animate(
        [
          { opacity: 0.3, transform: 'scale(.985)' },
          { opacity: 1, transform: 'scale(1)' },
        ],
        { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' },
      );
  };
  const selectDevice = (device: DeviceType) => {
    if (
      exporting.current ||
      !loadedRef.current ||
      mediaBusyRef.current ||
      device === configRef.current.device
    )
      return;
    requestedScreenPose.current = null;
    setFocusPicking(false);
    setScreenTarget('primary');
    if (tab === 'fold' && device !== 'duo') setPanelOpen(false);
    const recommended = (d: DeviceType): StudioConfig['aspect'] =>
      d === 'iphone' || d === 'ipad' ? 'portrait' : d === 'watch' ? 'square' : 'landscape';
    patch({
      device,
      aspect:
        configRef.current.aspect === recommended(configRef.current.device)
          ? recommended(device)
          : configRef.current.aspect,
      duoDisplaySnapshot: undefined,
      finish: deviceFinish(device, configRef.current.finish),
      view: normalizeView(),
      motion: config.motion === 'unfold' && device !== 'duo' ? 'spin' : config.motion,
    });
    engine.current?.resetView();
    scrub(0, playingRef.current);
    animatePreview();
  };
  const scrub = (value: number, resume = false) => {
    if (exporting.current || !loadedRef.current) return;
    timeRef.current = value;
    setTime(value);
    assetsRef.current.forEach((a) => {
      if (
        a.media instanceof HTMLVideoElement &&
        ((!liveRef.current && a.id === primary) ||
          (configRef.current.device === 'duo' && (a.id === secondary || a.id === cover))) &&
        Number.isFinite(a.media.duration)
      ) {
        a.media.pause();
        a.media.currentTime = value % a.media.duration;
        if (resume) void a.media.play().catch(() => {});
      }
    });
  };
  const moveFold = (angle: number) => {
    if (exporting.current || !loadedRef.current) return;
    const frozen = stillConfig(configRef.current, timeRef.current, manualAt());
    const start = frozen.foldAngle;
    const display = frozen.duoDisplaySnapshot;
    const fromInside =
      start >= 55
        ? true
        : start <= 35
          ? false
          : (display?.innerOpacity ?? 1) >= (display?.coverOpacity ?? 0);
    stopPose();
    setPlaying(false);
    patch({ ...frozen, duoDisplaySnapshot: undefined });
    if (Math.abs(angle - start) < 0.01) return;
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : DUO_PRESET_DURATION;
    manualFold.current = {
      fromAngle: start,
      toAngle: angle,
      fromInside,
      duration,
      began: performance.now(),
    };
    if (!duration) {
      patch({ foldAngle: angle }, false);
      return;
    }
    setPoseTransitioning(true);
    const began = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - began) / (duration * 1000));
      const eased = foldRevealProgress(t);
      patch({ foldAngle: start + (angle - start) * eased }, false);
      if (t < 1) poseRaf.current = requestAnimationFrame(tick);
      else {
        poseRaf.current = 0;
        setPoseTransitioning(false);
      }
    };
    poseRaf.current = requestAnimationFrame(tick);
  };
  const selectScreenTarget = (target: 'primary' | 'secondary' | 'cover') => {
    if (exporting.current || !loadedRef.current || mediaBusyRef.current) return;
    requestScreenPose(target);
  };
  useEffect(() => {
    const target = requestedScreenPose.current;
    if (!target || !loaded) return;
    requestedScreenPose.current = null;
    if (configRef.current.device === 'duo') moveFold(target === 'cover' ? 0 : 180);
  }, [screenPoseRequest, loaded]);
  const resetComposition = () => {
    patch({
      view: normalizeView(),
      scale: 1,
      rotateX: DEFAULT_CONFIG.rotateX,
      rotateY: DEFAULT_CONFIG.rotateY,
    });
    tell('View reset');
  };
  const scrubFoldAngle = (angle: number) => {
    const frozen = stillConfig(configRef.current, timeRef.current);
    stopPose();
    setPlaying(false);
    patch({ ...frozen, foldAngle: angle, duoDisplaySnapshot: undefined });
  };
  const previewMotion = (motion: StudioConfig['motion']) => {
    setFocusPicking(false);
    const frozen =
      motion === 'still' ? stillConfig(configRef.current, timeRef.current, manualAt()) : null;
    patch(
      frozen ?? {
        motion,
        duoDisplaySnapshot: undefined,
        ...(motion === 'focus' ? { depthOfField: true } : {}),
      },
    );
    const resume = motion !== 'still';
    if (resume) {
      const duration = configRef.current.duration;
      scrub(
        motion === 'unfold'
          ? duoLoopTimeForAngle(currentDuoFoldAngle(configRef.current, timeRef.current), duration)
          : 0,
        true,
      );
    }
    setPlaying(resume);
  };
  const pickFocus = (x: number, y: number) => {
    patch({
      depthOfField: true,
      ...(configRef.current.motion === 'focus' ? { motion: 'still' } : {}),
      focusPoint: { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) },
    });
    setFocusPicking(false);
    tell('Focus point set');
  };
  const saveProject = async () => {
    if (exporting.current || !loadedRef.current) return;
    setProjectMenu(false);
    if (mediaBusyRef.current) {
      tell('Wait for your current screens to finish opening.');
      return;
    }
    try {
      if (assetsRef.current.reduce((sum, a) => sum + a.blob.size, 0) > MAX_MEDIA_BYTES)
        throw new Error('Keep project media under 180 MB before saving.');
      const encoded = await Promise.all(
        assets.map(async (a) => ({
          id: a.id,
          name: a.name,
          type: a.type,
          width: a.width,
          height: a.height,
          data: await blobToData(a.blob),
        })),
      );
      const blob = new Blob(
        [
          JSON.stringify({
            format: 'forma-studio',
            version: 1,
            name,
            config:
              config.motion === 'still' ? stillConfig(config, timeRef.current, manualAt()) : config,
            assets: encoded,
            primary,
            secondary,
            cover,
          }),
        ],
        { type: 'application/json' },
      );
      if (blob.size > MAX_PROJECT_BYTES)
        throw new Error('This project is too large to save. Remove some media first.');
      const filename = `${name.trim().replace(/[^a-z0-9_-]/gi, '-') || 'scene'}.forma`;
      setProjectFile({ url: URL.createObjectURL(blob), filename });
      downloadBlob(blob, filename);
      setToast('');
    } catch (error) {
      tell(
        error instanceof Error
          ? error.message
          : 'Project could not be saved. Try fewer or smaller media files.',
      );
    }
  };
  const openProject = async (file: File) => {
    if (exporting.current || !loadedRef.current) return;
    if (mediaBusyRef.current) {
      tell('Wait for your current screens to finish opening.');
      return;
    }
    mediaBusyRef.current = true;
    setMediaBusy(true);
    const opened: Asset[] = [];
    let committed = false;
    try {
      if (file.size > MAX_PROJECT_BYTES)
        throw new Error('Project is too large to open. Choose a file under 300 MB.');
      const p = JSON.parse(await file.text());
      if (
        !p ||
        p.format !== 'forma-studio' ||
        p.version !== 1 ||
        !Array.isArray(p.assets) ||
        p.assets.length > MAX_ASSETS
      )
        throw new Error('This is not a supported Forma project.');
      let total = 0;
      const ids = new Set<string>();
      for (const a of p.assets) {
        if (!a || typeof a.data !== 'string' || !isScreenDataURL(a.data))
          throw new Error('This project contains unsupported media.');
        if (typeof a.id !== 'string' || !a.id || ids.has(a.id))
          throw new Error('This project contains invalid or duplicate screens.');
        ids.add(a.id);
        const comma = a.data.indexOf(',');
        if (total + (a.data.length - comma - 1) * 0.75 > MAX_MEDIA_BYTES + 3)
          throw new Error('This project contains more than 180 MB of media.');
        const blob = decodeScreenData(a.data);
        total += blob.size;
        if (total > MAX_MEDIA_BYTES)
          throw new Error('This project contains more than 180 MB of media.');
        const type = blob.type.startsWith('video/') ? 'video' : 'image';
        opened.push(
          await loadAsset({
            id: a.id,
            name: String(a.name || 'Screen').slice(0, 255),
            type,
            blob,
            width: 0,
            height: 0,
          }),
        );
      }
      if (exporting.current) return;
      stopPose();
      setFocusPicking(false);
      stopLive();
      const old = assetsRef.current;
      engine.current?.setMedia(null);
      assetsRef.current = opened;
      setAssets(opened);
      old.forEach(disposeAsset);
      setPrimary(opened.some((a) => a.id === p.primary) ? p.primary : null);
      setSecondary(opened.some((a) => a.id === p.secondary) ? p.secondary : null);
      setCover(opened.some((a) => a.id === p.cover) ? p.cover : null);
      setConfig(validatedConfig(p.config));
      setPlaying(
        validatedConfig(p.config).motion !== 'still' &&
          !window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      );
      setName(String(p.name || 'Untitled scene').slice(0, 80));
      history.current = { past: [], future: [], last: 0, key: '' };
      setHistoryVersion((v) => v + 1);
      timeRef.current = 0;
      setTime(0);
      committed = true;
      setRestoreFailed(false);
      tell('Project opened');
    } catch (error) {
      tell(error instanceof Error ? error.message : 'This project could not be opened.');
    } finally {
      if (!committed) opened.forEach(disposeAsset);
      mediaBusyRef.current = false;
      setMediaBusy(false);
    }
  };
  const removeAsset = (id: string) => {
    if (exporting.current || !loadedRef.current || mediaBusyRef.current) return;
    const found = assetsRef.current.find((a) => a.id === id);
    const next = assetsRef.current.filter((a) => a.id !== id);
    assetsRef.current = next;
    setAssets(next);
    if (primary === id) setPrimary(null);
    if (secondary === id) setSecondary(null);
    if (cover === id) setCover(null);
    setTimeout(() => {
      if (found) disposeAsset(found);
    }, 100);
  };
  const openExport = () => {
    if (exporting.current || !loadedRef.current || !ready || poseTransitioning) return;
    exportResume.current = playingRef.current;
    playingRef.current = false;
    setPlaying(false);
    assetsRef.current.forEach((a) => {
      if (a.media instanceof HTMLVideoElement) a.media.pause();
    });
    if (configRef.current.environment) setExportBackground('scene');
    setPreviewStatus('loading');
    setExportTime(timeRef.current);
    setFloatingShadow(configRef.current.shadow > 0);
    setPanelOpen(false);
    setModal('export');
  };
  const closeModal = () => {
    if (exporting.current) return;
    if (liveBusy) {
      liveAttempt.current++;
      setLiveBusy(false);
    }
    setModal(null);
    if (exportResume.current !== null) {
      const resume = exportResume.current;
      exportResume.current = null;
      playingRef.current = resume;
      setPlaying(resume);
    }
    if (result) {
      URL.revokeObjectURL(result.url);
      setResult(null);
    }
  };
  useEffect(() => {
    if (!modal) return;
    const dialog = modalRef.current;
    if (!dialog) return;
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () =>
      Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),video[controls],[tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hidden && el.offsetParent !== null);
    const raf = requestAnimationFrame(() => {
      (focusable()[0] ?? dialog).focus();
    });
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const list = focusable();
      if (!list.length) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = list[0],
        last = list[list.length - 1];
      if (
        event.shiftKey &&
        (document.activeElement === first || !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        last.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || !dialog.contains(document.activeElement))
      ) {
        event.preventDefault();
        first.focus();
      }
    };
    dialog.addEventListener('keydown', trap);
    return () => {
      cancelAnimationFrame(raf);
      dialog.removeEventListener('keydown', trap);
      requestAnimationFrame(() => {
        if (previous?.isConnected) previous.focus();
      });
    };
  }, [modal]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !exporting.current) {
        closeModal();
        setFocusPicking(false);
        setProjectMenu(false);
        setPanelOpen(false);
        return;
      }
      if (
        exporting.current ||
        !loadedRef.current ||
        modal ||
        (e.target as HTMLElement)?.matches('input,textarea,[contenteditable]')
      )
        return;
      if (e.defaultPrevented) return;
      if (
        e.code === 'Space' &&
        !(e.target as HTMLElement)?.closest('select,button,a,video,summary,[role=tab]')
      ) {
        e.preventDefault();
        stopPose();
        if (configRef.current.motion === 'still')
          previewMotion(configRef.current.device === 'duo' ? 'unfold' : 'spin');
        else setPlaying((p) => !p);
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveProject();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const outputSize = () => {
    const ratio = ASPECTS[config.aspect];
    const w = ratio >= 1 ? resolution : Math.round((resolution * ratio) / 2) * 2;
    const h = ratio >= 1 ? Math.round(resolution / ratio / 2) * 2 : resolution;
    return { width: w, height: h };
  };
  const runExport = async () => {
    if (
      !engine.current ||
      exporting.current ||
      !loadedRef.current ||
      liveBusy ||
      poseTransitioning ||
      !ready
    )
      return;
    if (mediaBusyRef.current) {
      tell('Wait for your current screens to finish opening.');
      return;
    }
    setBusy(true);
    exporting.current = true;
    setProgress(0);
    setCaptureStats(null);
    setRecordedSource(live ? liveQuality : null);
    setCountdown(null);
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    abort.current = new AbortController();
    const { width, height } = outputSize();
    const baseExportConfig =
      config.motion === 'still' ? stillConfig(config, exportTime, manualAt()) : config;
    const exportConfig = exportPreviewConfig(baseExportConfig, exportBackground, floatingShadow);
    const activeVideos = assets
      .filter(
        (a) =>
          a.media instanceof HTMLVideoElement &&
          ((!live && a.id === primary) ||
            (config.device === 'duo' && (a.id === secondary || a.id === cover))),
      )
      .map((a) => a.media as HTMLVideoElement);
    const playback = activeVideos.map((video) => ({
      video,
      paused: video.paused,
      time: video.currentTime,
    }));
    const liveTrack = live?.stream.getVideoTracks()[0];
    const originalCaptureConstraints = liveTrack?.getConstraints();
    let captureConstraintsChanged = false;
    try {
      // Release the modal GPU viewer before capture starts; a passive busy-effect
      // cleanup would otherwise run after the encoder has already received frames.
      exportPreviewRef.current?.dispose();
      engine.current.update(exportConfig);
      let blob: Blob, extension: string;
      if (exportType === 'image') {
        activeVideos.forEach((video) => video.pause());
        await Promise.all(
          playback.map(({ video, time }) => seekVideo(video, time, abort.current?.signal)),
        );
        blob = await exportImage(engine.current, {
          width,
          height,
          format: imageFormat,
          transparent: imageFormat === 'png' && exportBackground === 'transparent',
          floatingShadow,
          time: exportTime,
        });
        extension = imageFormat === 'jpeg' ? 'jpg' : 'png';
      } else {
        const signal = abort.current.signal;
        if (live) {
          if (liveTrack)
            await liveTrack
              .applyConstraints({
                width: { max: width },
                height: { max: height },
                frameRate: { ideal: 60, max: 60 },
              })
              .then(() => {
                captureConstraintsChanged = true;
              })
              .catch(() => {});
          for (const seconds of [3, 2, 1]) {
            setCountdown(seconds);
            await recordingDelay(1000, signal);
          }
          setCountdown(null);
          setRecordedSource({
            width: live.video.videoWidth,
            height: live.video.videoHeight,
            receivedFps: liveQualityRef.current?.receivedFps ?? null,
          });
        }
        activeVideos.forEach((video) => video.pause());
        const prepareFrame =
          activeVideos.length && !live
            ? async (time: number) => {
                await Promise.all(
                  playback.map(({ video, time: start }) =>
                    seekVideo(video, (start + time) % video.duration, signal),
                  ),
                );
              }
            : undefined;
        const beforeRealtime = async () => {
          await Promise.all(
            activeVideos.map((video) =>
              timed(
                video.play(),
                5000,
                'A screen recording could not start playing. Try uploading MP4 (H.264).',
              ),
            ),
          );
        };
        const output = await exportVideo(engine.current, {
          width,
          height,
          duration: config.duration,
          fps: live ? liveFps : fps,
          quality: 'high',
          onProgress: setProgress,
          signal,
          realtime: !!live,
          prepareFrame,
          beforeRealtime,
          onCaptureStats: setCaptureStats,
        });
        blob = output.blob;
        extension = output.extension;
      }
      const url = URL.createObjectURL(blob);
      setResult({ url, blob, extension });
      downloadBlob(blob, `forma-${config.device}-${width}x${height}.${extension}`);
      tell(`${exportType === 'image' ? 'Image' : 'Video'} exported`);
    } catch (error) {
      if ((error as Error).name !== 'AbortError')
        tell((error as Error).message || 'Export failed. Try a smaller resolution.');
    } finally {
      if (
        captureConstraintsChanged &&
        liveTrack?.readyState === 'live' &&
        originalCaptureConstraints
      )
        await liveTrack.applyConstraints(originalCaptureConstraints).catch(() => {});
      playback.forEach(({ video, paused, time }) => {
        video.pause();
        try {
          video.currentTime = time;
        } catch {}
        if (!paused) void video.play().catch(() => {});
      });
      abort.current = null;
      setCountdown(null);
      setBusy(false);
      exporting.current = false;
      engine.current?.update(configRef.current);
      sizeScene();
    }
  };
  const primaryAsset = assets.find((a) => a.id === primary);
  const secondaryAsset = assets.find((a) => a.id === secondary);
  const coverAsset = assets.find((a) => a.id === cover);
  const activeTarget = config.device === 'duo' ? screenTarget : 'primary';
  const activeAsset =
    activeTarget === 'cover'
      ? coverAsset
      : activeTarget === 'secondary'
        ? secondaryAsset
        : primaryAsset;
  const targetId =
    activeTarget === 'cover' ? cover : activeTarget === 'secondary' ? secondary : primary;
  const activeCrop =
    activeTarget === 'cover'
      ? config.coverCrop
      : activeTarget === 'secondary'
        ? config.secondaryCrop
        : config.crop;
  const activeFit =
    activeTarget === 'cover'
      ? config.coverFit
      : activeTarget === 'secondary'
        ? config.secondaryFit
        : config.fit;
  const cropPatch = (crop: StudioConfig['crop']) =>
    patch(
      activeTarget === 'cover'
        ? { coverCrop: crop }
        : activeTarget === 'secondary'
          ? { secondaryCrop: crop }
          : { crop },
    );
  const fitPatch = (fit: StudioConfig['fit']) =>
    patch(
      activeTarget === 'cover'
        ? { coverFit: fit }
        : activeTarget === 'secondary'
          ? { secondaryFit: fit }
          : { fit },
    );
  const assignScreen = (id: string | null) => {
    if (exporting.current || !loadedRef.current || mediaBusyRef.current) return;
    if (activeTarget === 'cover') setCover(id);
    else if (activeTarget === 'secondary') setSecondary(id);
    else {
      stopLive();
      setPrimary(id);
    }
    requestScreenPose(activeTarget);
  };
  const restoreDemo = (
    target: 'primary' | 'secondary' | 'cover' = activeTarget,
    theme?: StudioConfig['duoTheme'],
  ) => {
    if (exporting.current || !loadedRef.current || mediaBusyRef.current) return;
    if (target === 'cover') setCover(null);
    else if (target === 'secondary') setSecondary(null);
    else {
      stopLive();
      setPrimary(null);
      setSecondary(null);
      setScreenTarget('primary');
    }
    patch({
      ...resetDefaultScreenFraming(configRef.current, target),
      ...(theme ? { duoTheme: theme } : {}),
    });
    requestScreenPose(target);
    tell('demo screen restored');
  };
  const canRenderVideoFrames =
    typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
  const displayedFold = currentDuoFoldAngle(config, time);

  return (
    <div
      className="app"
      aria-busy={!loaded || busy || mediaBusy}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          if (!exporting.current && loadedRef.current && !modal) setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        if (!exporting.current && loadedRef.current && !modal)
          void addFiles(Array.from(e.dataTransfer.files), activeTarget);
      }}
    >
      <header className="header" inert={busy || !loaded || !!modal}>
        <div className="header-leading">
          <a
            className="brand"
            href={
              (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'
            }
            aria-label="Forma home"
            title="Back to Forma"
          >
            <BrandLockup />
          </a>
          <span className="header-divider" />
          <div className="project-wrap">
            <button
              className="project-name"
              title="Project menu"
              aria-label={`Project menu, ${name}`}
              aria-expanded={projectMenu}
              onClick={() => {
                setProjectMenu(!projectMenu);
              }}
            >
              <span>{name}</span>
              <ChevronDown size={13} />
            </button>
            {projectMenu && (
              <>
                <button
                  className="menu-scrim"
                  aria-label="Close project menu"
                  onClick={() => setProjectMenu(false)}
                />
                <div className="project-menu">
                  <label>
                    Scene name
                    <input
                      aria-label="Scene name"
                      value={name}
                      maxLength={80}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </label>
                  <div className="project-status">
                    <Check size={12} />
                    {saveStatus}
                  </div>
                  <div className="project-history">
                    <button disabled={!history.current.past.length} onClick={undo}>
                      <Undo2 size={15} />
                      Undo
                    </button>
                    <button disabled={!history.current.future.length} onClick={redo}>
                      <Redo2 size={15} />
                      Redo
                    </button>
                  </div>
                  <button onClick={() => void saveProject()}>
                    <ArrowDownToLine size={16} />
                    Save project<span>⌘S</span>
                  </button>
                  <button
                    onClick={() => {
                      setProjectMenu(false);
                      projectInput.current?.click();
                    }}
                  >
                    <FolderOpen size={16} />
                    Open project
                  </button>
                  <div className="menu-separator" />
                  <button
                    onClick={() => {
                      const resume = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
                      patch(deepClone(DEFAULT_CONFIG));
                      engine.current?.resetView();
                      scrub(0, resume);
                      setPlaying(resume);
                      setProjectMenu(false);
                      tell('Scene reset');
                    }}
                  >
                    <RotateCcw size={16} />
                    Reset scene
                  </button>
                  <button
                    onClick={() => {
                      setProjectMenu(false);
                      setGuidePage(0);
                      setModal('guide');
                    }}
                  >
                    <CircleHelp size={16} />
                    Studio guide
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
        <div className="header-actions">
          <a
            className="button forma-video-link"
            title="Video Builder"
            aria-label="Video Builder"
            href={`${(import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'}video/`}
          >
            <Film size={15} />
            <span>Video Builder</span>
          </a>
          <button
            className="button upload-button"
            aria-label="Add screen"
            title="Add screen"
            disabled={mediaBusy}
            onClick={() => upload(activeTarget)}
          >
            <Plus size={17} />
            <span>Add screen</span>
          </button>
          <button
            className="button primary"
            onClick={openExport}
            disabled={
              !ready ||
              !loaded ||
              mediaBusy ||
              liveBusy ||
              busy ||
              poseTransitioning ||
              focusPicking
            }
          >
            <ArrowUpFromLine size={15} />
            Export
          </button>
        </div>
      </header>
      {(restoreFailed || projectFile || toast) && (
        <div className="studio-notices" inert={busy || !loaded || !!modal}>
          {restoreFailed && (
            <div className="recovery-notice" role="status">
              <span>Your original saved scene is protected.</span>
              <button onClick={() => void saveProject()}>Save this session as a project</button>
            </div>
          )}
          {projectFile && (
            <div className="project-ready" role="status">
              <span>
                <Check size={14} />
                Project ready
              </span>
              <a href={projectFile.url} download={projectFile.filename}>
                <ArrowDownToLine size={13} />
                Download project
              </a>
              <button
                className="icon-button"
                aria-label="Dismiss project download"
                onClick={() => setProjectFile(null)}
              >
                <X size={13} />
              </button>
            </div>
          )}
          {toast && (
            <div className="toast" role="status">
              <Check size={15} />
              <span className="notice-message">{toast}</span>
              <button aria-label="Dismiss notification" onClick={() => setToast('')}>
                <X size={12} />
              </button>
            </div>
          )}
        </div>
      )}
      <div
        className={`workspace ${panelOpen ? 'panel-open' : ''} ${config.device === 'duo' ? 'has-duo' : ''}`}
        style={
          {
            background: backdrop.background,
            '--studio-backdrop-caption': backdrop.caption,
            '--studio-backdrop-content': backdrop.content,
            '--studio-backdrop-hint': backdrop.hint,
          } as React.CSSProperties
        }
        inert={busy || !loaded || !!modal}
      >
        <main className={`studio ${config.device === 'duo' ? 'has-duo-controls' : ''}`}>
          <div className="studio-toolbar">
            <div className="device-tabs" role="group" aria-label="Device model">
              {(Object.keys(DEVICE_NAMES) as DeviceType[]).map((d) => {
                const Icon = deviceIcons[d];
                return (
                  <button
                    key={d}
                    className={config.device === d ? 'active' : ''}
                    aria-label={DEVICE_NAMES[d]}
                    title={DEVICE_NAMES[d]}
                    aria-pressed={config.device === d}
                    disabled={mediaBusy}
                    onClick={() => selectDevice(d)}
                  >
                    <Icon size={16} />
                    <span>{d === 'watch' ? 'Watch' : d === 'duo' ? 'Duo' : DEVICE_NAMES[d]}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="model-caption">
            {DEVICE_NAMES[config.device]}
            <span>{DEVICE_DETAILS[config.device]}</span>
          </div>
          <div className="stage-area" ref={stageArea}>
            <div
              className="scene-frame"
              data-photo={!!config.environment}
              ref={frameRef}
              data-testid="scene-frame"
            >
              <canvas
                ref={canvasRef}
                className={focusPicking ? 'picking-focus' : ''}
                tabIndex={0}
                onPointerDownCapture={(e) => {
                  if (!focusPicking) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  pickFocus((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
                }}
                aria-label={`Interactive 3D ${DEVICE_NAMES[config.device]} mockup. Drag to rotate, scroll to zoom, or use arrow keys. Plus and minus zoom. Home resets the view.`}
                onKeyDown={(e) => {
                  if (focusPicking && (e.key === 'Enter' || e.code === 'Space')) {
                    e.preventDefault();
                    pickFocus(0.5, 0.5);
                    return;
                  }
                  const step = ((e.shiftKey ? 15 : 5) * Math.PI) / 180;
                  const turn = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
                  const tilt = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
                  const zoom = e.key === '+' || e.key === '=' ? 0.05 : e.key === '-' ? -0.05 : 0;
                  if (turn || tilt || zoom || e.key === 'Home') {
                    e.preventDefault();
                    const view = normalizeView(configRef.current.view);
                    changeView(
                      e.key === 'Home'
                        ? normalizeView()
                        : normalizeView({
                            ...view,
                            x: view.x + tilt,
                            y: view.y + turn,
                            zoom: view.zoom + zoom,
                          }),
                    );
                  }
                }}
              />
              {focusPicking && (
                <div className="focus-prompt" role="status">
                  <Crosshair size={15} />
                  <span>Click the device to focus</span>
                  <button onClick={() => setFocusPicking(false)}>Cancel</button>
                </div>
              )}
              {live && (
                <div className="preview-label">
                  <span className="status-dot connected" />
                  Live screen
                </div>
              )}
              {!ready && !error && (
                <div className="scene-loading">
                  <LoaderCircle className="spin" size={24} />
                  <span>Preparing your studio…</span>
                </div>
              )}
              {error && (
                <div className="scene-error">
                  <Monitor size={32} />
                  <strong>The preview couldn’t start</strong>
                  <p>{error}</p>
                  <button className="button" onClick={() => location.reload()}>
                    Try again
                  </button>
                </div>
              )}
            </div>
          </div>
          {config.device === 'duo' && (
            <DuoController
              angle={displayedFold}
              onScrub={scrubFoldAngle}
              onPose={moveFold}
              onReset={resetComposition}
            />
          )}
          <div className="tool-dock" role="group" aria-label="Studio tools">
            {(
              [
                { id: 'screen', label: 'Screen', Icon: ImageIcon },
                { id: 'scene', label: 'Style', Icon: Settings2 },
                ...(config.device === 'duo' ? [{ id: 'fold', label: 'Fold', Icon: Layers2 }] : []),
                { id: 'motion', label: 'Motion', Icon: RotateCw },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                className={`tool-button ${panelOpen && tab === id ? 'selected' : ''}`}
                aria-expanded={panelOpen && tab === id}
                aria-controls="studio-inspector"
                onClick={(e) => {
                  adjustRef.current = e.currentTarget;
                  setTab(id as typeof tab);
                  setPanelOpen((current) => !(current && tab === id));
                  setProjectMenu(false);
                }}
              >
                <Icon size={17} />
                <span>{label}</span>
              </button>
            ))}
            <span className="dock-divider" />
            <button
              className="dock-play"
              aria-label={playing ? 'Pause animation' : 'Play animation'}
              title="Space to play or pause"
              onClick={() => {
                stopPose();
                if (config.motion === 'still')
                  previewMotion(config.device === 'duo' ? 'unfold' : 'spin');
                else setPlaying(!playing);
              }}
            >
              {playing ? (
                <Pause size={17} fill="currentColor" />
              ) : (
                <Play size={17} fill="currentColor" />
              )}
            </button>
          </div>
          <div className="canvas-hint">
            {live ? (
              <>
                <span className="status-dot connected" />
                Live screen connected
              </>
            ) : (
              <>
                <span className="mouse-guidance">Drag to rotate · Scroll to zoom</span>
                <span className="touch-guidance">Drag to rotate</span>
              </>
            )}
          </div>
        </main>
        <aside
          ref={inspectorRef}
          role="dialog"
          id="studio-inspector"
          className={`inspector ${panelOpen ? 'open' : ''}`}
          inert={!panelOpen}
          aria-hidden={!panelOpen}
          aria-labelledby="inspector-title"
        >
          <div className="inspector-heading">
            <h2 id="inspector-title">
              {tab === 'scene'
                ? 'Style'
                : tab === 'screen'
                  ? 'Screen'
                  : tab === 'fold'
                    ? 'Fold'
                    : 'Motion'}
            </h2>
            <button
              className="icon-button close-inspector"
              aria-label="Close controls"
              onClick={() => setPanelOpen(false)}
            >
              <X size={16} />
            </button>
          </div>
          <div id="scene-controls" className="inspector-content" key={tab}>
            {tab === 'fold' ? (
              <>
                <div className="fold-control">
                  <div className="fold-pose-fallback">
                    <Range
                      label="Opening angle"
                      value={displayedFold}
                      min={0}
                      max={180}
                      onChange={scrubFoldAngle}
                      unit="°"
                    />
                    <div className="pose-options">
                      {[
                        { name: 'Closed', angle: 0 },
                        { name: 'Folded', angle: 90 },
                        { name: 'Open', angle: 180 },
                      ].map((p) => (
                        <button
                          key={p.name}
                          className={Math.abs(displayedFold - p.angle) < 2 ? 'active' : ''}
                          aria-pressed={Math.abs(displayedFold - p.angle) < 2}
                          onClick={() => moveFold(p.angle)}
                        >
                          {p.name}
                        </button>
                      ))}
                    </div>
                  </div>
                  <span className="direction-label">Open toward</span>
                  <div className="direction-options" role="group" aria-label="Opening direction">
                    {(
                      [
                        { id: 'left', label: 'Left', Icon: ArrowLeft },
                        { id: 'right', label: 'Right', Icon: ArrowRight },
                        { id: 'up', label: 'Up', Icon: ArrowUp },
                        { id: 'down', label: 'Down', Icon: ArrowDown },
                      ] as const
                    ).map(({ id, label, Icon }) => (
                      <button
                        key={id}
                        className={config.foldDirection === id ? 'active' : ''}
                        aria-pressed={config.foldDirection === id}
                        onClick={() => patch({ foldDirection: id })}
                      >
                        <Icon size={13} />
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="fold-blur-row toggle-row">
                  <div>
                    <strong>Blur transition</strong>
                    <small>A smooth blur from the hinge to the edge.</small>
                  </div>
                  <Toggle
                    label="Blur transition"
                    checked={config.foldBlur}
                    onChange={() => patch({ foldBlur: !config.foldBlur })}
                  />
                </div>
                <button
                  className="button full fold-preview"
                  onClick={() => {
                    previewMotion('unfold');
                    setPanelOpen(false);
                  }}
                >
                  <Play size={14} />
                  Animate fold
                </button>
              </>
            ) : tab === 'motion' ? (
              <>
                <div className="motion-options" role="group" aria-label="Motion preset">
                  {(
                    [
                      { id: 'spin', name: 'Spin', detail: 'A full 360° turn', Icon: RotateCw },
                      ...(config.device === 'duo'
                        ? [
                            {
                              id: 'unfold',
                              name: 'Open & close',
                              detail: 'A smooth, weighted fold',
                              Icon: Layers2,
                            },
                          ]
                        : []),
                      {
                        id: 'focus',
                        name: 'Focus sweep',
                        detail: 'Soft cinematic depth',
                        Icon: Aperture,
                      },
                      {
                        id: 'still',
                        name: 'Still',
                        detail: 'Keep the device in place',
                        Icon: Square,
                      },
                    ] as const
                  ).map(({ id, name, detail, Icon }) => (
                    <button
                      key={id}
                      aria-pressed={config.motion === id}
                      className={config.motion === id ? 'selected' : ''}
                      onClick={() => previewMotion(id as StudioConfig['motion'])}
                    >
                      <span className="motion-symbol">
                        <Icon size={18} />
                      </span>
                      <span>
                        <strong>{name}</strong>
                        <small>{detail}</small>
                      </span>
                      {config.motion === id && <Check size={16} />}
                    </button>
                  ))}
                </div>
                <div className="motion-timing">
                  <div className="section-title">Preview</div>
                  <div className="timeline">
                    <input
                      type="range"
                      aria-label="Animation timeline"
                      min={0}
                      max={config.duration}
                      step={0.01}
                      value={time}
                      onChange={(e) => {
                        stopPose();
                        setPlaying(false);
                        scrub(Number(e.target.value));
                      }}
                      style={
                        { '--range': `${(time / config.duration) * 100}%` } as React.CSSProperties
                      }
                    />
                    <span className="timeline-time">
                      {time.toFixed(1)}
                      <span> / {Number(config.duration.toFixed(1))}s</span>
                    </span>
                  </div>
                  <label className="duration-row">
                    Duration
                    <select
                      className="duration-select"
                      aria-label="Animation duration"
                      value={config.duration}
                      onChange={(e) => {
                        patch({ duration: Number(e.target.value) });
                        scrub(0, playingRef.current);
                      }}
                    >
                      {![3, 6, 8.6, 10].includes(config.duration) && (
                        <option value={config.duration}>{config.duration}s</option>
                      )}
                      <option value={8.6}>8.6s · Default</option>
                      <option value={3}>3s</option>
                      <option value={6}>6s</option>
                      <option value={10}>10s</option>
                    </select>
                  </label>
                </div>
              </>
            ) : tab === 'scene' ? (
              <>
                <section className="control-section view-presets">
                  <div className="section-title">Camera view</div>
                  <div className="pose-options">
                    {[
                      { name: 'Front', x: 0, y: 0 },
                      { name: 'Angled', x: -6, y: -25 },
                      { name: 'Back', x: 0, y: 180 },
                    ].map((v) => (
                      <button
                        key={v.name}
                        onClick={() => {
                          setPlaying(false);
                          patch({
                            ...stillConfig(configRef.current, timeRef.current),
                            rotateX: v.x,
                            rotateY: 0,
                            view: normalizeView({
                              x: 0,
                              y: (v.y * Math.PI) / 180,
                              z: 0,
                              zoom: 1,
                              elevation: 0,
                            }),
                          });
                          scrub(0);
                        }}
                      >
                        {v.name}
                      </button>
                    ))}
                  </div>
                </section>
                <section className="control-section">
                  <div className="section-title">
                    Backdrop
                    <span className="section-caption">
                      {config.environment
                        ? 'Environment'
                        : (palettes.find((p) => p.color === config.background)?.name ?? 'Custom')}
                    </span>
                  </div>
                  <div className="palette-options">
                    {palettes.map((p) => (
                      <button
                        key={p.name}
                        aria-label={`${p.name} background`}
                        title={p.name}
                        aria-pressed={!config.environment && config.background === p.color}
                        onClick={() => patch({ environment: undefined, background: p.color })}
                        className={
                          !config.environment && config.background === p.color ? 'active' : ''
                        }
                        style={{ background: p.color }}
                      >
                        {!config.environment && config.background === p.color && (
                          <Check size={13} color={p.name === 'Graphite' ? '#fff' : '#35343b'} />
                        )}
                      </button>
                    ))}
                    <label className="custom-color" title="Custom background">
                      <Plus size={13} />
                      <input
                        type="color"
                        aria-label="Custom background color"
                        value={config.background}
                        onChange={(e) =>
                          patch({ environment: undefined, background: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  <div className="toggle-row">
                    <span>Studio gradient</span>
                    <Toggle
                      label="Studio gradient"
                      checked={!config.environment && config.backgroundStyle === 'gradient'}
                      onChange={() =>
                        patch({
                          environment: undefined,
                          backgroundStyle:
                            config.environment || config.backgroundStyle === 'solid'
                              ? 'gradient'
                              : 'solid',
                        })
                      }
                    />
                  </div>
                </section>
                <section className="control-section scene-environments">
                  <div className="section-title">
                    Environment
                    <span className="section-caption">
                      {environments.find(([id]) => id === config.environment)?.[1] ?? 'None'}
                    </span>
                  </div>
                  <div className="environment-grid" role="group" aria-label="Gradient environment">
                    <button
                      aria-label="No environment"
                      aria-pressed={!config.environment}
                      onClick={() => patch({ environment: undefined })}
                    >
                      <span className="environment-off" />
                      None
                    </button>
                    {environments.map(([id, title]) => (
                      <button
                        key={id}
                        aria-label={title + ' environment'}
                        aria-pressed={config.environment === id}
                        onClick={() => patch({ environment: id })}
                      >
                        <img
                          src={environmentURL(id, true)}
                          alt=""
                          loading="lazy"
                          decoding="async"
                        />
                        {title}
                      </button>
                    ))}
                  </div>
                </section>
                <section className="control-section">
                  <div className="section-title">
                    Device finish
                    <span className="section-caption">
                      {
                        DEVICE_FINISHES[config.device].find(
                          (f) => f.id === deviceFinish(config.device, config.finish),
                        )?.label
                      }
                    </span>
                  </div>
                  <div className="finish-options">
                    {DEVICE_FINISHES[config.device].map((f) => (
                      <button
                        key={f.id}
                        aria-label={f.label}
                        title={f.label}
                        aria-pressed={deviceFinish(config.device, config.finish) === f.id}
                        className={
                          deviceFinish(config.device, config.finish) === f.id ? 'active' : ''
                        }
                        onClick={() => patch({ finish: f.id })}
                      >
                        <span style={{ background: f.color }} />
                        {deviceFinish(config.device, config.finish) === f.id && <Check size={12} />}
                      </button>
                    ))}
                  </div>
                </section>
                <section className="control-section">
                  <div className="section-title">
                    Canvas
                    <span className="section-caption">
                      {config.aspect === 'landscape'
                        ? '16:10'
                        : config.aspect === 'square'
                          ? '1:1'
                          : '9:16'}
                    </span>
                  </div>
                  <div className="aspect-options">
                    {(['landscape', 'square', 'portrait'] as const).map((a) => (
                      <button
                        key={a}
                        className={config.aspect === a ? 'active' : ''}
                        aria-label={`${a} canvas`}
                        aria-pressed={config.aspect === a}
                        onClick={() => patch({ aspect: a })}
                      >
                        <span className={`aspect-symbol ${a}`} />
                        <span>{a[0].toUpperCase() + a.slice(1)}</span>
                      </button>
                    ))}
                  </div>
                </section>
                <details className="advanced-controls lighting-section">
                  <summary>
                    <span>
                      Lighting
                      <small>
                        {LIGHTING_STYLES.find((p) => p.id === config.lightingStyle)?.label}
                      </small>
                    </span>
                    <ChevronDown size={13} />
                  </summary>
                  <div className="lighting-presets" role="group" aria-label="Lighting preset">
                    {LIGHTING_STYLES.map((p) => (
                      <button
                        key={p.id}
                        aria-pressed={config.lightingStyle === p.id}
                        onClick={() => patch({ lightingStyle: p.id })}
                      >
                        <span className={'lighting-sample ' + p.id} aria-hidden="true" />
                        {p.label}
                      </button>
                    ))}
                  </div>
                  <Range
                    label="Light direction"
                    value={config.lightingDirection}
                    min={-180}
                    max={180}
                    unit="°"
                    onChange={(value) => patch({ lightingDirection: value })}
                  />
                  <button
                    className="text-button reset-lighting"
                    onClick={() => patch({ lightingStyle: 'studio', lightingDirection: 0 })}
                  >
                    <RotateCcw size={13} />
                    Reset lighting
                  </button>
                </details>
                <details className="advanced-controls focus-section">
                  <summary>
                    Depth of field
                    <ChevronDown size={13} />
                  </summary>
                  <div className="toggle-row">
                    <span>Depth of field</span>
                    <Toggle
                      label="Depth of field"
                      checked={config.depthOfField}
                      onChange={() =>
                        patch({
                          depthOfField: !config.depthOfField,
                          ...(config.depthOfField && config.motion === 'focus'
                            ? { motion: 'spin' }
                            : {}),
                        })
                      }
                    />
                  </div>
                  {config.depthOfField && (
                    <div className="focus-controls">
                      <Range
                        label="Blur strength"
                        min={0}
                        max={1}
                        step={0.01}
                        value={config.blurStrength}
                        display={`${Math.round(config.blurStrength * 100)}%`}
                        onChange={(v) => patch({ blurStrength: v })}
                      />
                      <div className="focus-actions">
                        <button
                          className="button small"
                          onClick={() => {
                            setPlaying(false);
                            if (config.motion === 'focus') {
                              patch(stillConfig(configRef.current, timeRef.current));
                              scrub(0);
                            }
                            setPanelOpen(false);
                            setFocusPicking(true);
                            setTimeout(() => canvasRef.current?.focus(), 280);
                          }}
                        >
                          <Crosshair size={14} />
                          Pick focus
                        </button>
                        <button
                          className="icon-button"
                          aria-label="Center focus"
                          title="Center focus"
                          onClick={() => patch({ focusPoint: { x: 0.5, y: 0.5 } })}
                        >
                          <RotateCcw size={14} />
                        </button>
                      </div>
                      <button
                        className="text-button"
                        onClick={() => {
                          previewMotion('focus');
                          setPanelOpen(false);
                        }}
                      >
                        <Play size={12} />
                        Preview focus sweep
                      </button>
                    </div>
                  )}
                </details>
                <details className="advanced-controls">
                  <summary>
                    Light & composition
                    <ChevronDown size={13} />
                  </summary>{' '}
                  <section className="control-section">
                    <div className="section-title">
                      Light & depth
                      <ScanLine size={14} />
                    </div>
                    <Range
                      label="Shadow"
                      min={0}
                      max={1}
                      step={0.01}
                      value={config.shadow}
                      display={`${Math.round(config.shadow * 100)}%`}
                      onChange={(v) => patch({ shadow: v })}
                    />
                    <Range
                      label="Screen reflection"
                      min={0}
                      max={1}
                      step={0.01}
                      value={config.reflection}
                      display={`${Math.round(config.reflection * 100)}%`}
                      onChange={(v) => patch({ reflection: v })}
                    />
                  </section>
                  <section className="control-section">
                    <div className="section-title">
                      Composition
                      <Maximize2 size={14} />
                    </div>
                    <Range
                      label="Scale"
                      min={0.55}
                      max={1.6}
                      step={0.01}
                      value={config.scale}
                      display={`${Math.round(config.scale * 100)}%`}
                      onChange={(v) => patch({ scale: v })}
                    />
                    <div className="double-range">
                      <Range
                        label="Tilt"
                        min={-45}
                        max={45}
                        value={config.rotateX}
                        unit="°"
                        onChange={(v) => patch({ rotateX: v })}
                      />
                      <Range
                        label="Turn"
                        min={-65}
                        max={65}
                        value={config.rotateY}
                        unit="°"
                        onChange={(v) => patch({ rotateY: v })}
                      />
                    </div>
                    <button className="text-button reset-composition" onClick={resetComposition}>
                      <RotateCcw size={13} />
                      Reset view
                    </button>
                  </section>
                </details>
              </>
            ) : (
              <>
                {config.device === 'duo' && (
                  <>
                    <div className="screen-target-tabs" role="group" aria-label="Display to edit">
                      <button
                        className={screenTarget !== 'cover' ? 'active' : ''}
                        aria-pressed={screenTarget !== 'cover'}
                        onClick={() => selectScreenTarget('primary')}
                      >
                        Inside
                      </button>
                      <button
                        className={screenTarget === 'cover' ? 'active' : ''}
                        aria-pressed={screenTarget === 'cover'}
                        onClick={() => selectScreenTarget('cover')}
                      >
                        Cover
                      </button>
                    </div>
                    <p className="screen-source-help">
                      {screenTarget === 'cover'
                        ? 'The outer display, visible when the phone is closed.'
                        : 'One continuous image across the unfolded display.'}
                    </p>
                  </>
                )}
                <section className="control-section">
                  <div className="section-title">
                    {activeTarget === 'cover'
                      ? 'Cover screen'
                      : activeTarget === 'secondary'
                        ? 'Second half'
                        : 'Your design'}
                    <span className="section-caption">
                      {live && activeTarget === 'primary'
                        ? 'Live'
                        : activeAsset
                          ? `${activeAsset.width} × ${activeAsset.height}`
                          : 'demo screen'}
                    </span>
                  </div>
                  <button
                    className="upload-zone"
                    aria-busy={mediaBusy}
                    disabled={mediaBusy}
                    onClick={() => upload(activeTarget)}
                  >
                    <span className="upload-icon">
                      {mediaBusy ? (
                        <LoaderCircle className="spin" size={19} />
                      ) : (
                        <ArrowUpFromLine size={19} />
                      )}
                    </span>
                    <strong>
                      {mediaBusy
                        ? 'Opening your screen…'
                        : activeAsset
                          ? 'Replace this screen'
                          : 'Add a screen'}
                    </strong>
                    <span className="mouse-guidance">Drop a file or click to browse</span>
                    <small>PNG, JPG, WebP, MP4 · 180 MB per project</small>
                  </button>
                  {live && activeTarget === 'primary' && (
                    <div className="live-source">
                      <span className="status-dot connected" />
                      <span>
                        <strong>Live screen connected</strong>
                        <small>{live.name}</small>
                        {liveQuality && (
                          <small>
                            {liveQuality.width} × {liveQuality.height}
                            {liveQuality.receivedFps !== null
                              ? ` · ${liveQuality.receivedFps} fps received`
                              : ''}
                          </small>
                        )}
                      </span>
                      <button
                        className="icon-button"
                        aria-label="Disconnect live screen"
                        onClick={stopLive}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}
                  {activeAsset && !(live && activeTarget === 'primary') && (
                    <div className="active-source">
                      <span className="source-thumb">
                        {activeAsset.type === 'image' ? (
                          <img src={activeAsset.url} alt="Current screen" />
                        ) : (
                          <Video size={18} />
                        )}
                      </span>
                      <div>
                        <strong>{activeAsset.name}</strong>
                        <small>
                          {activeAsset.width} × {activeAsset.height}
                        </small>
                      </div>
                      <span className="source-active">
                        <Check size={12} />
                      </span>
                    </div>
                  )}
                </section>
                <ScreenGuidance device={config.device} target={activeTarget} />
                <button
                  className="source-connect"
                  onClick={() => {
                    if (live) stopLive();
                    else {
                      setPanelOpen(false);
                      setModal('live');
                    }
                  }}
                >
                  <MonitorUp size={18} />
                  <span>
                    <strong>{live ? 'Disconnect live screen' : 'Connect a live screen'}</strong>
                    <small>
                      {live ? 'Return to your saved screen' : 'Use your iPhone or Mac in real time'}
                    </small>
                  </span>
                  <ChevronRight size={16} />
                </button>
                {config.device === 'duo' && screenTarget !== 'cover' && (
                  <details className="advanced-controls screen-disclosure">
                    <summary>
                      Separate inner halves
                      <ChevronDown size={13} />
                    </summary>
                    <p className="control-description">
                      Keep one continuous image, or give the second half its own design.
                    </p>
                    <button
                      className="second-screen"
                      disabled={mediaBusy}
                      onClick={() => {
                        selectScreenTarget('secondary');
                        upload('secondary');
                      }}
                    >
                      {secondaryAsset ? (
                        <>
                          <ImageIcon size={16} />
                          <span>{secondaryAsset.name}</span>
                        </>
                      ) : (
                        <>
                          <Plus size={16} />
                          Add a second half
                        </>
                      )}
                    </button>
                    {secondaryAsset && (
                      <>
                        <button
                          className="text-button"
                          onClick={() =>
                            selectScreenTarget(
                              screenTarget === 'secondary' ? 'primary' : 'secondary',
                            )
                          }
                        >
                          {screenTarget === 'secondary'
                            ? 'Edit the first half'
                            : 'Edit the second half'}
                        </button>
                        <button
                          className="text-button secondary-clear"
                          onClick={() => {
                            setSecondary(null);
                            selectScreenTarget('primary');
                          }}
                        >
                          Use one continuous screen
                        </button>
                      </>
                    )}
                  </details>
                )}
                <details className="advanced-controls screen-disclosure">
                  <summary>
                    Fit & crop
                    <ChevronDown size={13} />
                  </summary>
                  <div className="segment">
                    <button
                      className={activeFit === 'cover' ? 'active' : ''}
                      aria-pressed={activeFit === 'cover'}
                      onClick={() => fitPatch('cover')}
                    >
                      <Expand size={14} />
                      Fill screen
                    </button>
                    <button
                      className={activeFit === 'contain' ? 'active' : ''}
                      aria-pressed={activeFit === 'contain'}
                      onClick={() => fitPatch('contain')}
                    >
                      <Square size={13} />
                      Fit inside
                    </button>
                  </div>
                  <Range
                    label="Crop zoom"
                    min={1}
                    max={3}
                    step={0.01}
                    value={activeCrop.zoom}
                    display={`${activeCrop.zoom.toFixed(2)}×`}
                    onChange={(v) => cropPatch({ ...activeCrop, zoom: v })}
                  />
                  <div className="double-range">
                    <Range
                      label="Horizontal"
                      min={0}
                      max={100}
                      value={activeCrop.x}
                      unit="%"
                      onChange={(v) => cropPatch({ ...activeCrop, x: v })}
                    />
                    <Range
                      label="Vertical"
                      min={0}
                      max={100}
                      value={activeCrop.y}
                      unit="%"
                      onChange={(v) => cropPatch({ ...activeCrop, y: v })}
                    />
                  </div>
                  <button
                    className="text-button"
                    onClick={() => cropPatch({ x: 50, y: 50, zoom: 1 })}
                  >
                    <RotateCcw size={12} />
                    Reset crop
                  </button>
                </details>
                {config.device === 'duo' && (
                  <section className="control-section">
                    <div className="section-title">Demo screens</div>
                    <div className="segment">
                      <button
                        aria-pressed={config.duoTheme === 'wallpaper'}
                        className={config.duoTheme === 'wallpaper' ? 'active' : ''}
                        onClick={() =>
                          restoreDemo(activeTarget === 'cover' ? 'cover' : 'primary', 'wallpaper')
                        }
                      >
                        Wallpaper
                      </button>
                      <button
                        aria-pressed={config.duoTheme === 'launcher'}
                        className={config.duoTheme === 'launcher' ? 'active' : ''}
                        onClick={() =>
                          restoreDemo(activeTarget === 'cover' ? 'cover' : 'primary', 'launcher')
                        }
                      >
                        Dashboard
                      </button>
                    </div>
                  </section>
                )}
                {assets.length > 0 && (
                  <section className="control-section">
                    <div className="section-title">
                      Media library<span className="section-caption">{assets.length}/12</span>
                    </div>
                    <div className="media-grid">
                      {assets.map((a) => (
                        <div
                          className={`media-card ${a.id === targetId ? 'selected' : ''}`}
                          key={a.id}
                        >
                          <button
                            className="media-select"
                            title={`Use ${a.name}`}
                            aria-label={`Use ${a.name}`}
                            onClick={() => assignScreen(a.id)}
                          >
                            {a.type === 'image' ? (
                              <img src={a.url} alt={a.name} />
                            ) : (
                              <video src={a.url} muted />
                            )}
                            {a.id === targetId && (
                              <span>
                                <Check size={12} />
                              </span>
                            )}
                          </button>
                          <button
                            className="delete-media"
                            aria-label={`Remove ${a.name}`}
                            onClick={() => removeAsset(a.id)}
                          >
                            <Trash2 size={11} />
                          </button>
                          <small title={a.name}>{a.name}</small>
                        </div>
                      ))}
                    </div>
                    <button className="button full small" onClick={() => restoreDemo()}>
                      Restore demo screen
                    </button>
                  </section>
                )}
                <div className="screen-tip">
                  <ShieldCheck size={16} />
                  <p>Your screens stay on this device.</p>
                </div>
              </>
            )}
          </div>
        </aside>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
        multiple
        hidden
        aria-label="Upload screen files"
        onChange={(e) => {
          const target = uploadTarget.current;
          uploadTarget.current = 'primary';
          void addFiles(Array.from(e.target.files ?? []), target);
          e.target.value = '';
        }}
      />
      <input
        ref={projectInput}
        type="file"
        accept=".forma,application/json"
        hidden
        aria-label="Open Forma project"
        onChange={(e) => {
          if (e.target.files?.[0]) void openProject(e.target.files[0]);
          e.target.value = '';
        }}
      />
      {!loaded && (
        <div className="modal-backdrop" role="status" aria-live="polite" style={{ zIndex: 130 }}>
          <div className="modal" style={{ width: 300, textAlign: 'center' }}>
            <LoaderCircle
              size={25}
              className="spin"
              style={{ color: 'var(--forma-ink)', marginBottom: 15 }}
            />
            <p className="modal-description" style={{ margin: 0 }}>
              Opening your studio…
            </p>
          </div>
        </div>
      )}
      {dragging && (
        <div className="drop-overlay">
          <div>
            <ArrowDownToLine size={38} />
            <h2>Add your screen</h2>
            <p>Drop screenshots or a screen recording to begin.</p>
          </div>
        </div>
      )}
      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <div
            ref={modalRef}
            tabIndex={-1}
            className={`modal ${modal === 'export' ? 'export-modal' : modal === 'live' ? 'live-modal' : 'guide-modal'}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-title"
          >
            <button
              className="modal-close icon-button"
              aria-label="Close dialog"
              disabled={busy}
              onClick={closeModal}
            >
              <X size={19} />
            </button>
            {modal === 'export' ? (
              <>
                <h2 id="modal-title">
                  {result
                    ? 'Export complete'
                    : exportType === 'image'
                      ? 'Export image'
                      : 'Export video'}
                </h2>
                <p className="modal-description">
                  {DEVICE_NAMES[config.device]} ·{' '}
                  {exportType === 'image'
                    ? imageFormat === 'png'
                      ? 'PNG'
                      : 'JPEG'
                    : config.duration + 's video'}
                </p>
                {result ? (
                  <div className="export-result">
                    {result.extension === 'mp4' || result.extension === 'webm' ? (
                      <video src={result.url} controls autoPlay loop muted playsInline />
                    ) : (
                      <img src={result.url} alt="Your exported mockup" />
                    )}
                    <div className="export-complete">
                      <span>
                        <Check size={15} />
                        Your {result.extension.toUpperCase()} is ready
                        <span className="file-size">
                          {(result.blob.size / 1024 / 1024).toFixed(1)} MB
                        </span>
                      </span>
                      <a
                        className="button primary"
                        href={result.url}
                        download={`forma-${config.device}.${result.extension}`}
                      >
                        <ArrowDownToLine size={15} />
                        Download {result.extension.toUpperCase()}
                      </a>
                    </div>
                    {captureStats && (
                      <div className="capture-summary">
                        <strong>
                          {captureStats.timing === 'fixed' && captureStats.outputFps
                            ? `${captureStats.outputFps} fps · ${captureStats.encodedFrames} frames · ${Number((captureStats.outputDurationSeconds ?? config.duration).toFixed(2))} seconds`
                            : 'Browser recording · variable frame timing'}
                        </strong>
                        {captureStats.timing === 'variable' && (
                          <p>
                            This browser used real-time recording. Frame rate and duration can vary.
                            For a steady frame-by-frame file, try desktop Chrome or Edge.
                          </p>
                        )}
                        {recordedSource && (
                          <span>
                            Source before recording: {recordedSource.width} ×{' '}
                            {recordedSource.height}
                            {recordedSource.receivedFps !== null
                              ? ` · about ${recordedSource.receivedFps} fps received`
                              : ''}
                          </span>
                        )}
                        {(captureStats.repeatedFrames ?? captureStats.missedDeadlines) > 0 && (
                          <p>
                            {captureStats.repeatedFrames !== null
                              ? `${captureStats.repeatedFrames} of ${captureStats.targetFrames} rendered frames were held to keep timing steady.`
                              : 'Some capture deadlines were missed.'}{' '}
                            Try HD, 30 fps, or turn off depth of field for smoother live recording.
                          </p>
                        )}
                      </div>
                    )}
                    <button
                      className="text-button"
                      onClick={() => {
                        URL.revokeObjectURL(result.url);
                        setResult(null);
                      }}
                    >
                      Change export settings
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="export-settings-layout">
                      <div className="export-compose">
                        <ExportPreview
                          ref={exportPreviewRef}
                          config={config}
                          source={live?.video ?? primaryAsset?.media ?? null}
                          secondarySource={secondaryAsset?.media ?? null}
                          coverSource={coverAsset?.media ?? null}
                          time={exportTime}
                          background={exportBackground}
                          floatingShadow={floatingShadow}
                          video={exportType === 'video'}
                          disabled={busy}
                          onStateChange={(state) => setPreviewStatus(state.status)}
                        />
                        <div
                          className="export-backgrounds"
                          role="group"
                          aria-label="Export background"
                        >
                          {(
                            [
                              { id: 'scene', label: 'Scene' },
                              { id: 'light', label: 'Light' },
                              { id: 'dark', label: 'Dark' },
                              { id: 'transparent', label: 'Clear' },
                            ] as const
                          ).map((b) => (
                            <button
                              key={b.id}
                              disabled={busy || (exportType === 'video' && b.id === 'transparent')}
                              aria-label={
                                b.id === 'transparent'
                                  ? 'Transparent background'
                                  : b.label + ' background'
                              }
                              aria-pressed={exportBackground === b.id}
                              onClick={() => {
                                setExportBackground(b.id);
                                if (b.id === 'transparent') setImageFormat('png');
                              }}
                            >
                              <span
                                className={'export-background-swatch ' + b.id}
                                aria-hidden="true"
                              />
                              {b.label}
                            </button>
                          ))}
                        </div>
                        <div className="export-shadow-row toggle-row">
                          <div>
                            <strong>Floating shadow</strong>
                            <small>A soft shadow beneath the device.</small>
                          </div>
                          <Toggle
                            label="Floating shadow"
                            checked={floatingShadow}
                            onChange={() => {
                              if (!busy) setFloatingShadow(!floatingShadow);
                            }}
                          />
                        </div>
                        {previewStatus === 'error' && (
                          <p className="export-source-note">
                            Preview unavailable. Retry above or export directly.
                          </p>
                        )}
                        {live && (
                          <p className="export-source-note">
                            Live screen. Export captures the latest frame.
                          </p>
                        )}
                      </div>
                      <div className="export-settings">
                        <div className="export-type segment">
                          <button
                            className={exportType === 'image' ? 'active' : ''}
                            aria-pressed={exportType === 'image'}
                            disabled={busy}
                            onClick={() => setExportType('image')}
                          >
                            <ImageIcon size={17} />
                            Still image
                          </button>
                          <button
                            className={exportType === 'video' ? 'active' : ''}
                            aria-pressed={exportType === 'video'}
                            disabled={busy}
                            onClick={() => {
                              setExportType('video');
                              if (exportBackground === 'transparent') setExportBackground('scene');
                            }}
                          >
                            <Film size={17} />
                            Motion video
                          </button>
                        </div>
                        <div className="export-options">
                          <label>
                            Resolution
                            <select
                              aria-label="Export resolution"
                              disabled={busy}
                              value={resolution}
                              onChange={(e) => setResolution(Number(e.target.value))}
                            >
                              <option value={1920}>HD · 1920 px</option>
                              <option value={2560}>2K · 2560 px</option>
                              <option value={3840}>4K · 3840 px</option>
                            </select>
                            <small>
                              {outputSize().width} × {outputSize().height} pixels
                            </small>
                          </label>
                          {exportType === 'image' ? (
                            <label>
                              Format
                              <select
                                aria-label="Image format"
                                disabled={busy}
                                value={imageFormat}
                                onChange={(e) => {
                                  setImageFormat(e.target.value as 'png' | 'jpeg');
                                  if (
                                    e.target.value === 'jpeg' &&
                                    exportBackground === 'transparent'
                                  )
                                    setExportBackground('scene');
                                }}
                              >
                                <option value="png">PNG · Lossless</option>
                                <option value="jpeg">JPG · High quality</option>
                              </select>
                              <small>
                                {imageFormat === 'png' ? 'Supports transparency' : 'Smaller file'}
                              </small>
                            </label>
                          ) : (
                            <label>
                              Frame rate
                              <select
                                aria-label="Video frame rate"
                                disabled={busy}
                                value={live ? liveFps : fps}
                                onChange={(e) =>
                                  (live ? setLiveFps : setFps)(Number(e.target.value) as 30 | 60)
                                }
                              >
                                <option value={30}>
                                  {live ? '30 fps · Recommended' : '30 fps · Smooth'}
                                </option>
                                <option value={60}>
                                  {live ? '60 fps · Fast source' : '60 fps · Extra smooth'}
                                </option>
                              </select>
                              <small>{config.duration}s · MP4 when supported</small>
                            </label>
                          )}
                        </div>
                        {exportType === 'video' && (
                          <div className="export-info">
                            <Film size={17} />
                            <p>
                              {live
                                ? 'Recording starts after a 3-second countdown. Keep the studio visible and use your phone. Start at 30 fps for reliable motion; 60 fps depends on your source and Mac.'
                                : canRenderVideoFrames
                                  ? 'The studio renders each frame for consistent motion, including uploaded recordings. Video exports use MP4, with real-time recording as a browser fallback.'
                                  : 'This browser records video in real time, so frame rate and timing can vary. For frame-by-frame export, open the studio in desktop Chrome or Edge.'}
                            </p>
                          </div>
                        )}
                        {busy ? (
                          <div className="export-progress">
                            <div className="progress-label">
                              <span>
                                <LoaderCircle size={16} className="spin" />
                                {exportType === 'image'
                                  ? 'Rendering your image…'
                                  : countdown !== null
                                    ? `Starting in ${countdown}…`
                                    : live
                                      ? 'Recording your screen…'
                                      : 'Rendering your video…'}
                              </span>
                              <strong>{Math.round(progress * 100)}%</strong>
                            </div>
                            <div
                              className="progress-track"
                              role="progressbar"
                              aria-label="Export progress"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={Math.round(progress * 100)}
                            >
                              <span style={{ width: `${Math.max(3, progress * 100)}%` }} />
                            </div>
                            {exportType === 'video' && (
                              <button
                                className="text-button"
                                onClick={() => abort.current?.abort()}
                              >
                                Cancel export
                              </button>
                            )}
                          </div>
                        ) : (
                          <button
                            className="button primary export-submit"
                            disabled={previewStatus === 'loading'}
                            onClick={() => void runExport()}
                          >
                            <ArrowDownToLine size={17} />
                            {exportType === 'image'
                              ? `Export ${imageFormat.toUpperCase()}`
                              : live
                                ? 'Record video'
                                : 'Export video'}
                            <span>
                              {outputSize().width} × {outputSize().height}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>
                  </>
                )}
              </>
            ) : modal === 'live' ? (
              <>
                <span className="modal-symbol">
                  <MonitorUp size={24} />
                </span>
                <h2 id="modal-title">Connect a live screen</h2>
                <p className="modal-description">
                  Use your device while it appears in your mockup.
                </p>
                <div className="live-mode segment">
                  <button
                    className={liveMode === 'usb' ? 'active' : ''}
                    onClick={() => setLiveMode('usb')}
                  >
                    <Link2 size={15} />
                    USB device
                  </button>
                  <button
                    className={liveMode === 'wireless' ? 'active' : ''}
                    onClick={() => setLiveMode('wireless')}
                  >
                    <Smartphone size={15} />
                    Mirroring
                  </button>
                  <button
                    className={liveMode === 'desktop' ? 'active' : ''}
                    onClick={() => setLiveMode('desktop')}
                  >
                    <Monitor size={15} />
                    Mac
                  </button>
                </div>
                <ol className="connection-steps">
                  {(liveMode === 'usb'
                    ? [
                        [
                          'Plug in your iPhone or iPad',
                          'Connect it to your Mac using a USB cable. Trust the Mac on your device if prompted.',
                        ],
                        [
                          'Open your screen in QuickTime',
                          'Choose File → New Movie Recording. In the menu next to Record, select your device as the camera.',
                        ],
                        [
                          'Choose the QuickTime window',
                          'Click Connect below and share the QuickTime preview. Keep using your physical device as usual.',
                        ],
                      ]
                    : liveMode === 'wireless'
                      ? [
                          [
                            'Open iPhone Mirroring on your Mac',
                            'Connect with Apple’s iPhone Mirroring app and leave your iPhone locked.',
                          ],
                          [
                            'Share the mirroring window',
                            'Click Connect below and select the iPhone Mirroring window.',
                          ],
                          [
                            'Interact from your Mac',
                            'Control your iPhone in the Mirroring app. Unlocking the physical phone ends the session.',
                          ],
                        ]
                      : [
                          [
                            'Open the app you want to show',
                            'Use any Mac app, browser tab, or desktop window.',
                          ],
                          [
                            'Choose an app window',
                            'Click Connect below and select that window in your browser’s screen picker.',
                          ],
                          [
                            'Make it move',
                            'Interact with your app. The mockup updates live and can be recorded from Export.',
                          ],
                        ]
                  ).map(([title, description], i) => (
                    <li key={title}>
                      <span>{i + 1}</span>
                      <div>
                        <strong>{title}</strong>
                        <p>{description}</p>
                      </div>
                    </li>
                  ))}
                </ol>
                <div className="live-note">
                  <ShieldCheck size={16} />
                  <p>
                    Your selected source stays local. Use Screen → Fit & crop to crop window
                    borders. Live capture requires a supported desktop browser.
                  </p>
                </div>
                {liveError && (
                  <p className="live-error" role="alert">
                    {liveError}
                  </p>
                )}
                <button
                  className="button primary full"
                  disabled={liveBusy}
                  onClick={() => void connectLive()}
                >
                  {liveBusy ? <LoaderCircle className="spin" size={16} /> : <MonitorUp size={17} />}
                  {liveBusy ? 'Waiting for your browser…' : 'Connect a live screen'}
                </button>
                {liveBusy && (
                  <button
                    className="text-button cancel-live"
                    onClick={() => {
                      liveAttempt.current++;
                      setLiveBusy(false);
                      tell('Connection cancelled. Dismiss the browser picker if it is still open.');
                    }}
                  >
                    Cancel connection
                  </button>
                )}
                <p className="live-disclaimer">
                  Apple Watch supports uploaded screenshots. Live Watch capture is experimental
                  through Watch Mirroring on iPhone.
                </p>
              </>
            ) : (
              <>
                <h2 id="modal-title">A quick look around</h2>
                <p className="modal-description">Create, adjust, and export.</p>
                <div className="guide-tabs segment">
                  {['Create', 'Fine-tune', 'Export'].map((t, i) => (
                    <button
                      key={t}
                      className={guidePage === i ? 'active' : ''}
                      onClick={() => setGuidePage(i)}
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <div className="guide-content">
                  {guidePage === 0 ? (
                    <>
                      <div className="guide-illustration">
                        <ImageIcon size={32} />
                        <span>+</span>
                        <Smartphone size={42} />
                      </div>
                      <h3>Your screen is the starting point.</h3>
                      <p>
                        Drop a screenshot or screen recording anywhere, paste an image with ⌘V, or
                        choose Add screen. Pick a device above the canvas.
                      </p>
                      <p>
                        The included demo screens are visual previews. Connect your iPhone to
                        interact with real iOS.
                      </p>
                      <p>
                        For Duo, one design spans the inside display. Add a second screen to treat
                        each half separately. Choose left, right, up, or down to explore its fold
                        from either orientation. Blur transition follows the hinge: the moving half
                        dissolves while the stationary half stays sharp. The moving display stays
                        soft until the final degrees of opening, then resolves. The exterior screen
                        stays opaque. The effect is included in your exports.
                      </p>
                    </>
                  ) : guidePage === 1 ? (
                    <>
                      <div className="guide-illustration">
                        <Move3D size={42} />
                      </div>
                      <h3>Make it feel just right.</h3>
                      <p>
                        Drag the device to orbit. Scroll to zoom. With the preview focused, arrow
                        keys rotate, + and − zoom, and Home resets the view. Your view is saved with
                        your project. Open Style for finishes, gradient backgrounds, and cinematic
                        depth of field. Pick a focus point or preview a smooth focus sweep.
                      </p>
                      <p>
                        Use Screen → Fit & crop to crop captured window borders. Choose a motion
                        preset, or pause and scrub the timeline for a perfect still.
                      </p>
                    </>
                  ) : (
                    <>
                      <div className="guide-illustration">
                        <Film size={42} />
                      </div>
                      <h3>A launch-worthy first impression.</h3>
                      <p>
                        Export sharp PNGs, transparent cutouts, JPGs, or motion video in up to 4K.
                        Designs and uploaded recordings render frame by frame; live screens record
                        in real time.
                      </p>
                      <p>
                        Your work saves in this browser. Open the project name at the top left →
                        Save project to keep a portable copy with your media included.
                      </p>
                    </>
                  )}
                </div>
                <div className="guide-footer">
                  <span>
                    ⌘Z Undo<span>Space Play / pause</span>
                  </span>
                  <button
                    className="button primary"
                    onClick={() => (guidePage < 2 ? setGuidePage((p) => p + 1) : closeModal())}
                  >
                    {guidePage < 2 ? 'Next' : 'Let’s create'}
                    <ChevronRight size={15} />
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
