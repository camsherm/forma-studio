import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { StudioEngineAPI } from './types';

export interface ImageExportOptions {
  width: number;
  height: number;
  format: 'png' | 'jpeg';
  transparent: boolean;
  /** Keep a soft floor shadow when exporting a transparent PNG. */
  floatingShadow?: boolean;
  time: number;
  /** Prepare media and transition snapshots after applying the output size. */
  prepareFrame?: (time: number) => Promise<void>;
}

export interface VideoExportOptions {
  width: number;
  height: number;
  duration: number;
  fps: 30 | 60;
  quality: 'standard' | 'high';
  /** Live feeds and uploaded movies must advance on the real clock. */
  realtime?: boolean;
  /** Seek uploaded recordings before each deterministic output frame. */
  prepareFrame?: (time: number) => Promise<void>;
  /** Start source playback if the browser needs the real-time fallback. */
  beforeRealtime?: () => Promise<void>;
  onProgress: (progress: number) => void;
  /** Renderer cadence; source-screen cadence must be measured on its video. */
  onCaptureStats?: (stats: CaptureStats) => void;
  signal?: AbortSignal;
}

export interface CaptureStats {
  method: 'webcodecs' | 'mediarecorder';
  requestedFps: number;
  targetFrames: number;
  /** MediaRecorder does not expose its encoded frame count or duplicates. */
  encodedFrames: number | null;
  renderedFrames: number;
  repeatedFrames: number | null;
  missedDeadlines: number;
  /** Fresh canvas renders per wall-clock second, not incoming phone frames. */
  deliveredFps: number;
  elapsedSeconds: number;
  maxFrameGapMs: number;
  /** Exact only after a WebCodecs file passes its encoded-frame count check. */
  outputFps?: number | null;
  outputDurationSeconds?: number | null;
  timing?: 'fixed' | 'variable';
  encoderAttempts?: number;
  fallbackReason?: 'webcodecs-unavailable' | 'encoders-rejected';
}

export interface VideoExportResult {
  blob: Blob;
  extension: 'mp4' | 'webm';
  mimeType: string;
  captureStats?: CaptureStats;
}

const activeExports = new WeakSet<StudioEngineAPI>();
const LIVE_TIMESTAMP_OFFSET_US = 1_000_000;

function abortError(): DOMException {
  return new DOMException('Export cancelled.', 'AbortError');
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

function waitForOperation(operation: () => Promise<void>, signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (complete: () => void) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      complete();
    };
    const onAbort = () => finish(() => reject(abortError()));
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      // Observe late completion/rejection after cancellation without keeping
      // the export locked while a browser callback or shared asset is pending.
      Promise.resolve(operation()).then(
        () => finish(resolve),
        (error) => finish(() => reject(error)),
      );
    } catch (error) {
      finish(() => reject(error));
    }
  });
}

function waitForAssets(engine: StudioEngineAPI, signal?: AbortSignal): Promise<void> {
  return waitForOperation(() => engine.whenReady(), signal);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function dimensions(width: number, height: number, video = false): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) {
    throw new Error('Choose a valid export resolution.');
  }
  if (width > 8192 || height > 8192 || width * height > 34_000_000) {
    throw new Error('The export is too large. Choose a resolution of 8K or smaller.');
  }
  if (video && (width % 2 || height % 2)) {
    throw new Error('Video width and height must be even numbers.');
  }
}

/** The host pauses its preview and ResizeObserver until this promise settles. */
async function withOutputSize<T>(
  engine: StudioEngineAPI,
  width: number,
  height: number,
  transparent: boolean,
  operation: () => Promise<T>,
  floatingShadow = false,
): Promise<T> {
  if (activeExports.has(engine)) throw new Error('An export is already in progress.');
  activeExports.add(engine);
  const original = engine.getSize();
  const originalTransparency =
    (engine as StudioEngineAPI & { getTransparent?: () => boolean }).getTransparent?.() ?? false;
  const originalFloatingShadow =
    (engine as StudioEngineAPI & { getFloatingShadow?: () => boolean }).getFloatingShadow?.() ??
    false;
  try {
    engine.resize(width, height, 1);
    engine.setTransparent(transparent, floatingShadow);
    return await operation();
  } finally {
    try {
      engine.setTransparent(originalTransparency, originalFloatingShadow);
      engine.resize(original.width, original.height, original.pixelRatio);
      engine.render(0);
    } finally {
      activeExports.delete(engine);
    }
  }
}

export async function exportImage(
  engine: StudioEngineAPI,
  options: ImageExportOptions,
): Promise<Blob> {
  dimensions(options.width, options.height);
  const mimeType = options.format === 'jpeg' ? 'image/jpeg' : 'image/png';
  return withOutputSize(
    engine,
    options.width,
    options.height,
    options.transparent && options.format === 'png',
    async () => {
      await waitForAssets(engine);
      if (options.prepareFrame) await options.prepareFrame(options.time);
      engine.render(options.time);
      return new Promise<Blob>((resolve, reject) => {
        try {
          engine.canvas.toBlob(
            (blob) => {
              if (blob) resolve(blob);
              else
                reject(
                  new Error('The browser could not create this image. Try a smaller resolution.'),
                );
            },
            mimeType,
            0.97,
          );
        } catch (error) {
          reject(new Error(`Image export failed: ${errorMessage(error)}`));
        }
      });
    },
    options.floatingShadow === true,
  );
}

function nextTask(signal?: AbortSignal, milliseconds = 0): Promise<void> {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(abortError());
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function bitrate(options: VideoExportOptions): number {
  const pixelsPerSecond = options.width * options.height * options.fps;
  return Math.round(
    Math.min(
      100_000_000,
      Math.max(6_000_000, pixelsPerSecond * (options.quality === 'high' ? 0.24 : 0.14)),
    ),
  );
}

async function* avcConfigurations(options: VideoExportOptions): AsyncGenerator<VideoEncoderConfig> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return;
  // A successful capability probe is not proof that this particular encoder
  // can start or preserve every frame. Try a software implementation as well
  // as the browser's hardware/default implementations before using a recorder.
  for (const codec of ['avc1.640034', 'avc1.640033', 'avc1.64002a', 'avc1.42002a']) {
    for (const hardwareAcceleration of [
      'prefer-hardware',
      'prefer-software',
      'no-preference',
    ] as const) {
      checkAbort(options.signal);
      const config: VideoEncoderConfig = {
        codec,
        width: options.width,
        height: options.height,
        framerate: options.fps,
        bitrate: bitrate(options),
        bitrateMode: 'variable',
        hardwareAcceleration,
        latencyMode: 'quality',
        avc: { format: 'avc' },
      };
      let supported = false;
      try {
        await waitForOperation(async () => {
          supported = (await VideoEncoder.isConfigSupported(config)).supported === true;
        }, options.signal);
      } catch {
        /* Some browsers reject unsupported profiles instead of returning false. */
      }
      checkAbort(options.signal);
      if (supported) yield config;
    }
  }
}

// Slow software renderers may take several seconds per readback. Allow the
// encoder time to drain its pending frames while keeping cancellation immediate.
export function offlineEncoderDeadline(elapsedMs: number, submitted: number) {
  const frameMs = elapsedMs / Math.max(1, submitted);
  return Math.max(15_000, Math.min(60_000, frameMs * 16));
}

async function flushEncoder(
  encoder: VideoEncoder,
  signal?: AbortSignal,
  deadlineMs = 15_000,
): Promise<void> {
  let timer: number | undefined;
  try {
    await waitForOperation(
      () =>
        Promise.race([
          encoder.flush(),
          new Promise<never>((_, reject) => {
            timer = window.setTimeout(
              () => reject(new Error('The video encoder stalled while finishing the movie.')),
              deadlineMs,
            );
          }),
        ]),
      signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

function encoderFailureKind(error: unknown): string {
  if (error instanceof Error && error.message.includes('omitted video frames'))
    return 'frame-count';
  if (error instanceof Error && error.message.includes('encoder stalled')) return 'stalled';
  return error instanceof DOMException ? error.name : 'encode-error';
}

async function waitUntil(deadline: number, signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  while (performance.now() < deadline) {
    await nextTask(signal, Math.max(1, Math.ceil(deadline - performance.now())));
  }
}

function newCaptureStats(
  options: VideoExportOptions,
  method: CaptureStats['method'],
): CaptureStats {
  return {
    method,
    requestedFps: options.fps,
    targetFrames: Math.max(1, Math.round(options.duration * options.fps)),
    encodedFrames: method === 'webcodecs' ? 0 : null,
    renderedFrames: 0,
    repeatedFrames: method === 'webcodecs' ? 0 : null,
    missedDeadlines: 0,
    deliveredFps: 0,
    elapsedSeconds: 0,
    maxFrameGapMs: 0,
    timing: method === 'webcodecs' ? 'fixed' : 'variable',
    outputFps: null,
    outputDurationSeconds: null,
  };
}

function reportCaptureStats(
  options: VideoExportOptions,
  stats: CaptureStats,
  startedAt: number,
  endedAt = performance.now(),
): CaptureStats {
  stats.elapsedSeconds = Math.max(0, (endedAt - startedAt) / 1000);
  stats.deliveredFps =
    stats.elapsedSeconds > 0
      ? Math.min(options.fps, stats.renderedFrames / stats.elapsedSeconds)
      : 0;
  const snapshot = { ...stats };
  options.onCaptureStats?.(snapshot);
  return snapshot;
}

class LiveEncodingError extends Error {
  constructor(
    message: string,
    readonly captureStarted: boolean,
  ) {
    super(message);
  }
}

async function encodeMp4(
  engine: StudioEngineAPI,
  options: VideoExportOptions,
  config: VideoEncoderConfig,
): Promise<VideoExportResult> {
  const frameCount = Math.max(1, Math.round(options.duration * options.fps));
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: options.width, height: options.height, frameRate: options.fps },
    fastStart: { expectedVideoChunks: frameCount },
    firstTimestampBehavior: 'strict',
  });
  let encodingFailure: Error | null = null;
  let encodedOutputCount = 0;
  let submittedFrames = 0;
  let warmingUp = !!options.realtime;
  let warmDecoderConfig: VideoDecoderConfig | undefined;
  const encoder = new VideoEncoder({
    output: (chunk, metadata) => {
      if (warmingUp) {
        if (metadata?.decoderConfig) warmDecoderConfig = metadata.decoderConfig;
        return;
      }
      try {
        // A warm encoder might emit decoder configuration only for its first
        // pre-roll frame. Reattach that metadata to the first kept keyframe.
        const keptMetadata =
          encodedOutputCount === 0 && !metadata?.decoderConfig && warmDecoderConfig
            ? { ...metadata, decoderConfig: warmDecoderConfig }
            : metadata;
        const keptTimestamp = options.realtime
          ? chunk.timestamp - LIVE_TIMESTAMP_OFFSET_US
          : undefined;
        muxer.addVideoChunk(chunk, keptMetadata, keptTimestamp);
        encodedOutputCount++;
        if (stats) stats.encodedFrames = encodedOutputCount;
      } catch (error) {
        encodingFailure = error instanceof Error ? error : new Error(String(error));
      }
    },
    error: (error) => {
      encodingFailure = error;
    },
  });
  const onAbort = () => {
    if (encoder.state !== 'closed') encoder.close();
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const stats = newCaptureStats(options, 'webcodecs');
  let startedAt = 0;
  let lastRenderedAt = 0;
  let lastReportAt = 0;
  let lastProgressAt = 0;
  let lastFrame: VideoFrame | null = null;
  try {
    checkAbort(options.signal);
    encoder.configure(config);
    startedAt = performance.now();
    if (options.realtime) {
      // Prime the GPU readback and the same actual encoder before its clock
      // starts. These pre-roll chunks are discarded, never muxed into a file.
      engine.render(0);
      for (let warmIndex = 0; warmIndex < 3; warmIndex++) {
        checkAbort(options.signal);
        const timestamp = Math.round((warmIndex * 1_000_000) / options.fps);
        const frame = new VideoFrame(engine.canvas, {
          timestamp,
          duration: Math.round(1_000_000 / options.fps),
        });
        try {
          encoder.encode(frame, { keyFrame: warmIndex === 0 });
        } finally {
          frame.close();
        }
      }
      await flushEncoder(encoder, options.signal);
      if (encodingFailure) throw encodingFailure;
      warmingUp = false;
      if (options.beforeRealtime) await waitForOperation(options.beforeRealtime, options.signal);
      checkAbort(options.signal);
      startedAt = performance.now();
    }
    for (let index = 0; index < frameCount; index++) {
      checkAbort(options.signal);
      if (encodingFailure) throw encodingFailure;
      if (options.realtime)
        await waitUntil(startedAt + (index * 1000) / options.fps, options.signal);
      // Bound unencoded frames, even if a hardware encoder stops making progress.
      const queueStartedAt = performance.now();
      const queueDeadline = options.realtime
        ? 2000
        : offlineEncoderDeadline(queueStartedAt - startedAt, submittedFrames);
      while (encoder.encodeQueueSize >= 3) {
        await nextTask(options.signal, 4);
        if (encodingFailure) throw encodingFailure;
        if (performance.now() - queueStartedAt > queueDeadline) {
          throw new Error('The video encoder stalled. Choose a smaller resolution or 30 fps.');
        }
      }
      const timeOffset = options.realtime ? LIVE_TIMESTAMP_OFFSET_US : 0;
      const timestamp = timeOffset + Math.round((index * 1_000_000) / options.fps);
      const nextTimestamp = timeOffset + Math.round(((index + 1) * 1_000_000) / options.fps);
      const init = { timestamp, duration: nextTimestamp - timestamp };
      let frame: VideoFrame;
      if (
        options.realtime &&
        lastFrame &&
        index <
          Math.min(
            frameCount - 1,
            Math.floor(((performance.now() - startedAt) * options.fps) / 1000),
          )
      ) {
        // Preserve the exact output clock when a render misses a deadline.
        // Repeating the previous captured image does not invent phone frames.
        frame = new VideoFrame(lastFrame, init);
        stats.repeatedFrames!++;
        stats.missedDeadlines++;
      } else {
        if (!options.realtime && options.prepareFrame)
          await waitForOperation(() => options.prepareFrame!(index / options.fps), options.signal);
        checkAbort(options.signal);
        engine.render(index / options.fps);
        frame = new VideoFrame(engine.canvas, init);
        if (stats) {
          const now = performance.now();
          if (lastRenderedAt)
            stats.maxFrameGapMs = Math.max(stats.maxFrameGapMs, now - lastRenderedAt);
          lastRenderedAt = now;
          stats.renderedFrames++;
          if (options.realtime) {
            lastFrame?.close();
            lastFrame = frame;
          }
        }
      }
      try {
        encoder.encode(frame, { keyFrame: index % (options.fps * 2) === 0 });
        submittedFrames++;
      } finally {
        if (frame !== lastFrame) frame.close();
      }
      const now = performance.now();
      if (!options.realtime || now - lastProgressAt >= 100 || index === frameCount - 1) {
        options.onProgress(Math.min(0.96, ((index + 1) / frameCount) * 0.96));
        lastProgressAt = now;
      }
      if (stats && now - lastReportAt >= 250) {
        reportCaptureStats(options, stats, startedAt);
        lastReportAt = now;
      }
      // Keep cancellation responsive when encoding offline or catching up.
      if (index % 4 === 0) await nextTask(options.signal);
    }
    if (options.realtime) await waitUntil(startedAt + options.duration * 1000, options.signal);
    const captureEndedAt = performance.now();
    await flushEncoder(
      encoder,
      options.signal,
      options.realtime ? 15_000 : offlineEncoderDeadline(captureEndedAt - startedAt, submittedFrames),
    );
    checkAbort(options.signal);
    if (encodingFailure) throw encodingFailure;
    if (encodedOutputCount !== frameCount)
      throw new Error('The encoder omitted video frames. Choose a smaller resolution or 30 fps.');
    stats.outputFps = options.fps;
    stats.outputDurationSeconds = frameCount / options.fps;
    const finalStats = reportCaptureStats(options, stats, startedAt, captureEndedAt);
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    if (!blob.size) throw new Error('The encoder produced an empty movie.');
    options.onProgress(1);
    return {
      blob,
      extension: 'mp4',
      mimeType: 'video/mp4',
      ...(finalStats ? { captureStats: finalStats } : {}),
    };
  } catch (error) {
    checkAbort(options.signal);
    if (options.realtime)
      throw new LiveEncodingError(
        `Live recording could not finish. ${errorMessage(error)}`,
        submittedFrames > 0,
      );
    throw error;
  } finally {
    lastFrame?.close();
    options.signal?.removeEventListener('abort', onAbort);
    if (encoder.state !== 'closed') encoder.close();
  }
}

function recordingMimeTypes(): Array<string | undefined> {
  if (typeof MediaRecorder === 'undefined')
    throw new Error(
      'Video export is unavailable in this browser. Try the latest Chrome or Safari.',
    );
  const supported = [
    'video/mp4;codecs=avc1.640034',
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ].filter((mime) => MediaRecorder.isTypeSupported(mime));
  return [...supported, undefined];
}

async function recordRealtime(
  engine: StudioEngineAPI,
  options: VideoExportOptions,
): Promise<VideoExportResult> {
  const mimeTypes = recordingMimeTypes();
  if (typeof engine.canvas.captureStream !== 'function') {
    throw new Error('This browser cannot record the canvas. Try the latest Chrome or Safari.');
  }
  checkAbort(options.signal);
  engine.render(0);
  let stream = engine.canvas.captureStream(0);
  const manualTrack = stream.getVideoTracks?.()[0] as CanvasCaptureMediaStreamTrack | undefined;
  let requestFrame: (() => void) | undefined;
  if (typeof manualTrack?.requestFrame === 'function')
    requestFrame = () => manualTrack.requestFrame();
  else {
    stream.getTracks().forEach((track) => track.stop());
    stream = engine.canvas.captureStream(options.fps);
  }
  let recorder: MediaRecorder | undefined;
  let lastRecorderError: unknown;
  // Codec support alone does not guarantee the requested dimensions/bitrate.
  for (const mimeType of mimeTypes) {
    try {
      recorder = new MediaRecorder(stream, {
        ...(mimeType ? { mimeType } : {}),
        videoBitsPerSecond: bitrate(options),
      });
      break;
    } catch (error) {
      lastRecorderError = error;
    }
  }
  if (!recorder) {
    stream.getTracks().forEach((track) => track.stop());
    throw new Error(
      `The browser could not start video recording: ${errorMessage(lastRecorderError)}`,
    );
  }
  const activeRecorder = recorder;
  let frameTimer = 0;
  let stopTimer = 0;
  let watchdog = 0;
  const chunks: Blob[] = [];
  const stats = newCaptureStats(options, 'mediarecorder');
  let startedAt = 0;
  let finalStats: CaptureStats | undefined;
  let failure: Error | DOMException | null = null;
  let onAbort: () => void = () => {};
  try {
    return await new Promise<VideoExportResult>((resolve, reject) => {
      let finished = false;
      const fail = (error: Error | DOMException) => {
        if (finished) return;
        failure = error;
        finished = true;
        if (activeRecorder.state !== 'inactive') {
          try {
            activeRecorder.stop();
          } catch {
            /* Already stopped. */
          }
        }
        reject(error);
      };
      onAbort = () => fail(abortError());
      options.signal?.addEventListener('abort', onAbort, { once: true });
      activeRecorder.ondataavailable = (event) => {
        if (event.data.size > 0 && !failure) chunks.push(event.data);
      };
      activeRecorder.onerror = () =>
        fail(new Error('Video recording failed. Try a smaller resolution or another browser.'));
      activeRecorder.onstop = () => {
        if (finished) return;
        finished = true;
        if (failure || options.signal?.aborted) {
          reject(failure ?? abortError());
          return;
        }
        const actualType = activeRecorder.mimeType || chunks.find((chunk) => chunk.type)?.type;
        if (!actualType || (!actualType.includes('mp4') && !actualType.includes('webm'))) {
          reject(
            new Error('The browser returned an unsupported movie format. Try Chrome or Safari.'),
          );
          return;
        }
        const extension = actualType.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(chunks, { type: actualType });
        if (!blob.size) {
          reject(new Error('The recording was empty. Keep this window open and try again.'));
          return;
        }
        finalStats ??= reportCaptureStats(options, stats, startedAt);
        options.onProgress(1);
        resolve({ blob, extension, mimeType: actualType, captureStats: finalStats });
      };
      activeRecorder.onstart = () => {
        startedAt = performance.now();
        let lastSlot = -1;
        let lastRenderedAt = 0;
        let lastReportAt = 0;
        let lastProgressAt = 0;
        const tick = () => {
          if (finished || activeRecorder.state === 'inactive') return;
          const now = performance.now();
          const elapsed = (now - startedAt) / 1000;
          if (elapsed >= options.duration) return;
          const slot = Math.min(stats.targetFrames - 1, Math.floor(elapsed * options.fps));
          if (slot > lastSlot) {
            try {
              engine.render(slot / options.fps);
              requestFrame?.();
              const renderedAt = performance.now();
              if (lastRenderedAt)
                stats.maxFrameGapMs = Math.max(stats.maxFrameGapMs, renderedAt - lastRenderedAt);
              lastRenderedAt = renderedAt;
              stats.renderedFrames++;
              stats.missedDeadlines += Math.max(0, slot - lastSlot - 1);
              lastSlot = slot;
              if (renderedAt - lastProgressAt >= 100) {
                options.onProgress(Math.min(0.97, (elapsed / options.duration) * 0.97));
                lastProgressAt = renderedAt;
              }
              if (renderedAt - lastReportAt >= 250) {
                reportCaptureStats(options, stats, startedAt);
                lastReportAt = renderedAt;
              }
            } catch (error) {
              fail(new Error(`Rendering failed: ${errorMessage(error)}`));
              return;
            }
          }
          if (slot < stats.targetFrames - 1) {
            const deadline = startedAt + ((slot + 1) * 1000) / options.fps;
            frameTimer = window.setTimeout(
              tick,
              Math.max(1, Math.ceil(deadline - performance.now())),
            );
          }
        };
        tick();
        stopTimer = window.setTimeout(() => {
          if (finished || activeRecorder.state === 'inactive') return;
          try {
            // Hold the final sampled pose; rendering duration would wrap the
            // animation back to frame zero immediately before stopping.
            finalStats = reportCaptureStats(options, stats, startedAt);
            activeRecorder.stop();
          } catch (error) {
            fail(new Error(`Recording could not finish: ${errorMessage(error)}`));
          }
        }, options.duration * 1000);
      };
      watchdog = window.setTimeout(
        () => fail(new Error('Video recording timed out. Keep this window open and try again.')),
        options.duration * 1000 + 15_000,
      );
      try {
        checkAbort(options.signal);
        activeRecorder.start(250);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  } finally {
    clearTimeout(frameTimer);
    clearTimeout(stopTimer);
    clearTimeout(watchdog);
    options.signal?.removeEventListener('abort', onAbort);
    activeRecorder.onstart = null;
    activeRecorder.onstop = null;
    activeRecorder.ondataavailable = null;
    activeRecorder.onerror = null;
    if (activeRecorder.state !== 'inactive') {
      try {
        activeRecorder.stop();
      } catch {
        /* Already stopped. */
      }
    }
    stream.getTracks().forEach((track) => track.stop());
  }
}

export async function exportVideo(
  engine: StudioEngineAPI,
  options: VideoExportOptions,
): Promise<VideoExportResult> {
  dimensions(options.width, options.height, true);
  if (!Number.isFinite(options.duration) || options.duration <= 0 || options.duration > 120) {
    throw new Error('Choose a movie duration between 1 and 120 seconds.');
  }
  if (options.fps !== 30 && options.fps !== 60)
    throw new Error('Choose 30 or 60 frames per second.');
  checkAbort(options.signal);
  options.onProgress(0);
  return withOutputSize(engine, options.width, options.height, false, async () => {
    await waitForAssets(engine, options.signal);
    checkAbort(options.signal);
    let encoderFailure: unknown;
    let encoderAttempts = 0;
    const stalledAccelerations = new Set<HardwareAcceleration>();
    for await (const config of avcConfigurations(options)) {
      checkAbort(options.signal);
      if (stalledAccelerations.has(config.hardwareAcceleration ?? 'no-preference')) continue;
      encoderAttempts++;
      try {
        // Uploaded recordings are sought per frame, so each new attempt starts
        // from the same source timestamp rather than the failed attempt's tail.
        const result = await encodeMp4(engine, options, config);
        const captureStats = result.captureStats
          ? { ...result.captureStats, encoderAttempts }
          : undefined;
        if (captureStats) options.onCaptureStats?.(captureStats);
        return { ...result, ...(captureStats ? { captureStats } : {}) };
      } catch (error) {
        checkAbort(options.signal);
        // A real interaction cannot be replayed after a partial live capture.
        if (error instanceof LiveEncodingError && error.captureStarted) throw error;
        encoderFailure = error;
        if (encoderFailureKind(error) === 'stalled')
          stalledAccelerations.add(config.hardwareAcceleration ?? 'no-preference');
        console.warn(
          'Forma H.264 encoder attempt failed; trying another supported encoder.',
          {
            codec: config.codec,
            acceleration: config.hardwareAcceleration,
            reason: encoderFailureKind(error),
          },
          errorMessage(error),
        );
        options.onProgress(0);
      }
    }
    try {
      // A failed encoder may already have advanced uploaded recordings. Start
      // the fallback at the same source frame as the deterministic attempt.
      if (options.prepareFrame)
        await waitForOperation(() => options.prepareFrame!(0), options.signal);
      checkAbort(options.signal);
      if (options.beforeRealtime) await waitForOperation(options.beforeRealtime, options.signal);
      checkAbort(options.signal);
      const result = await recordRealtime(engine, options);
      const captureStats = result.captureStats
        ? {
            ...result.captureStats,
            encoderAttempts,
            fallbackReason: (encoderFailure
              ? 'encoders-rejected'
              : 'webcodecs-unavailable') as CaptureStats['fallbackReason'],
          }
        : undefined;
      if (captureStats) options.onCaptureStats?.(captureStats);
      return { ...result, ...(captureStats ? { captureStats } : {}) };
    } catch (error) {
      checkAbort(options.signal);
      if (encoderFailure) {
        throw new Error(`Video export failed. ${errorMessage(error)} Try a smaller resolution.`);
      }
      throw error;
    }
  });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Safari needs the URL to remain alive while its download process picks it up.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
