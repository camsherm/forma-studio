import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import type { VideoExportOptions, VideoExportResult, CaptureStats } from './exporter';
import type { StudioEngineAPI } from './types';

export const MAX_SOUNDTRACK_BYTES = 32 * 1024 * 1024;
const SAMPLE_RATE = 48_000;
const active = new WeakSet<StudioEngineAPI>();
const unavailable =
  'Soundtrack export needs a browser with H.264 and AAC encoding. Try Chrome on desktop, or export without music.';
const aborted = () => new DOMException('Export cancelled.', 'AbortError');
function check(signal?: AbortSignal) {
  if (signal?.aborted) throw aborted();
}

async function bounded<T>(
  operation: Promise<T>,
  signal?: AbortSignal,
  timeout = 30_000,
): Promise<T> {
  check(signal);
  return new Promise((resolve, reject) => {
    const done = (error?: unknown, value?: T) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      error ? reject(error) : resolve(value!);
    };
    const cancel = () => done(aborted());
    const timer = setTimeout(
      () =>
        done(new Error('The encoder took too long. Try a smaller export or export without music.')),
      timeout,
    );
    signal?.addEventListener('abort', cancel, { once: true });
    operation.then(
      (value) => done(undefined, value),
      (error) => done(error),
    );
  });
}
const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const audioConfig: AudioEncoderConfig = {
  codec: 'mp4a.40.2',
  sampleRate: SAMPLE_RATE,
  numberOfChannels: 2,
  bitrate: 192_000,
};
async function videoConfig(
  options: { width: number; height: number; fps: number; quality?: string },
  signal?: AbortSignal,
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return null;
  for (const codec of ['avc1.640034', 'avc1.64002a', 'avc1.42002a']) {
    const config: VideoEncoderConfig = {
      codec,
      width: options.width,
      height: options.height,
      framerate: options.fps,
      bitrate: Math.min(
        50_000_000,
        Math.max(
          5_000_000,
          options.width * options.height * options.fps * (options.quality === 'high' ? 0.22 : 0.14),
        ),
      ),
      latencyMode: 'quality',
      avc: { format: 'avc' },
    };
    try {
      if ((await bounded(VideoEncoder.isConfigSupported(config), signal, 5000)).supported)
        return config;
    } catch (error) {
      check(signal);
    }
  }
  return null;
}

export async function supportsAudioExport(): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return false;
  try {
    return (
      (await bounded(AudioEncoder.isConfigSupported(audioConfig), undefined, 5000)).supported ===
        true && !!(await videoConfig({ width: 1280, height: 720, fps: 30 }))
    );
  } catch {
    return false;
  }
}

/** Decode on-device; no soundtrack bytes are uploaded. Close the temporary audio context. */
export async function decodeSoundtrack(file: File): Promise<AudioBuffer> {
  if (!file.size || file.size > MAX_SOUNDTRACK_BYTES)
    throw new Error('Choose a soundtrack smaller than 32 MB.');
  if (!/^audio\//.test(file.type) && !/\.(mp3|wav|m4a|aac|ogg|flac)$/i.test(file.name))
    throw new Error('Choose an MP3, WAV, M4A, or another browser-compatible audio file.');
  if (typeof AudioContext === 'undefined')
    throw new Error('Audio decoding is unavailable in this browser.');
  const context = new AudioContext();
  try {
    const audio = await bounded(
      context.decodeAudioData(await file.arrayBuffer()),
      undefined,
      20_000,
    );
    if (!audio.length || !Number.isFinite(audio.duration) || audio.duration < 0.1)
      throw new Error('This soundtrack does not contain readable audio.');
    if (audio.duration > 600) throw new Error('Choose a soundtrack shorter than 10 minutes.');
    return audio;
  } catch (error) {
    throw new Error(
      error instanceof Error && /Choose|soundtrack/.test(error.message)
        ? error.message
        : 'This audio format could not be decoded. Try an MP3 or WAV file.',
    );
  } finally {
    await context.close().catch(() => {});
  }
}

/** Planar stereo PCM, linearly resampled with a short overlap at loop joins. */
export function soundtrackPCM(
  audio: Pick<AudioBuffer, 'sampleRate' | 'length' | 'numberOfChannels' | 'getChannelData'>,
  start: number,
  count: number,
  totalFrames: number,
  volume: number,
): Float32Array<ArrayBuffer> {
  const result = new Float32Array(count * 2);
  const gain = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0;
  const fadeFrames = Math.min(SAMPLE_RATE * 0.35, totalFrames / 3);
  const overlap = Math.min(Math.round(audio.sampleRate * 0.025), Math.floor(audio.length / 4));
  const period = Math.max(1, audio.length - overlap);
  for (let channel = 0; channel < 2; channel++) {
    const source = audio.getChannelData(Math.min(channel, audio.numberOfChannels - 1));
    const sample = (position: number) => {
      const x = Math.max(0, Math.min(source.length - 1, position)),
        i = Math.floor(x);
      return source[i] + (source[Math.min(source.length - 1, i + 1)] - source[i]) * (x - i);
    };
    for (let i = 0; i < count; i++) {
      const frame = start + i,
        sourceTime = (frame * audio.sampleRate) / SAMPLE_RATE;
      // The overlap begins only once the initial complete source approaches its end.
      let position = sourceTime,
        value: number;
      if (sourceTime < audio.length - overlap) value = sample(position);
      else {
        position = (sourceTime - (audio.length - overlap)) % period;
        if (position < overlap) {
          const mix = position / Math.max(1, overlap);
          value = sample(audio.length - overlap + position) * (1 - mix) + sample(position) * mix;
        } else value = sample(position);
      }
      const fade = Math.max(
        0,
        Math.min(
          1,
          frame / Math.max(1, fadeFrames),
          (totalFrames - 1 - frame) / Math.max(1, fadeFrames),
        ),
      );
      result[channel * count + i] = value * gain * fade;
    }
  }
  return result;
}

/** Deterministic MP4 with real AAC audio. Never silently drops the chosen soundtrack. */
export async function exportVideoWithAudio(
  engine: StudioEngineAPI,
  options: VideoExportOptions,
  audio: AudioBuffer,
  volume = 0.6,
): Promise<VideoExportResult> {
  check(options.signal);
  if (active.has(engine)) throw new Error('An export is already in progress.');
  if (options.realtime)
    throw new Error('Soundtrack export is available for the screenshot video builder.');
  if (
    !Number.isInteger(options.width) ||
    !Number.isInteger(options.height) ||
    options.width < 2 ||
    options.height < 2 ||
    options.width % 2 ||
    options.height % 2 ||
    options.width > 3840 ||
    options.height > 3840 ||
    !Number.isFinite(options.duration) ||
    options.duration <= 0 ||
    options.duration > 144 ||
    ![30, 60].includes(options.fps)
  )
    throw new Error('Choose a valid video size and a duration of up to 144 seconds.');
  if (!audio?.length || !audio.numberOfChannels || !Number.isFinite(audio.sampleRate))
    throw new Error('Add a readable soundtrack first.');
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined')
    throw new Error(unavailable);
  active.add(engine);
  let config: VideoEncoderConfig | null;
  try {
    config = await videoConfig(options, options.signal);
    if (
      !config ||
      !(await bounded(AudioEncoder.isConfigSupported(audioConfig), options.signal, 5000)).supported
    )
      throw new Error(unavailable);
  } catch (error) {
    active.delete(engine);
    throw error;
  }
  const size = engine.getSize(),
    transparent = engine.getTransparent(),
    shadow = engine.getFloatingShadow();
  const frameCount = Math.round(options.duration * options.fps),
    audioFrames = Math.round((frameCount / options.fps) * SAMPLE_RATE);
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width: options.width, height: options.height, frameRate: options.fps },
    audio: { codec: 'aac', numberOfChannels: 2, sampleRate: SAMPLE_RATE },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'strict',
  });
  let failure: Error | null = null,
    videoChunks = 0,
    audioChunks = 0,
    audioEndUs = 0;
  let video: VideoEncoder;
  let sound: AudioEncoder;
  try {
    video = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          muxer.addVideoChunk(chunk, meta);
          videoChunks++;
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error));
        }
      },
      error: (error) => {
        failure = error;
      },
    });
    try {
      sound = new AudioEncoder({
        output: (chunk, meta) => {
          try {
            muxer.addAudioChunk(chunk, meta);
            audioChunks++;
            audioEndUs = Math.max(
              audioEndUs,
              chunk.timestamp + (chunk.duration ?? (1024 / SAMPLE_RATE) * 1_000_000),
            );
          } catch (error) {
            failure = error instanceof Error ? error : new Error(String(error));
          }
        },
        error: (error) => {
          failure = error;
        },
      });
    } catch (error) {
      if (video.state !== 'closed') video.close();
      throw error;
    }
  } catch (error) {
    active.delete(engine);
    throw error;
  }
  const cancel = () => {
    if (video.state !== 'closed') video.close();
    if (sound.state !== 'closed') sound.close();
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  const started = performance.now();
  let lastRendered = started,
    maxGap = 0;
  // Offline 4K60 shading/encoding has eight times the pixel throughput of
  // Full HD30. Give healthy high-resolution exports a workload-aware allowance;
  // per-operation/stall guards, cancellation and the ten-minute ceiling remain.
  const workload = Math.max(
    1,
    Math.sqrt((options.width * options.height * options.fps) / (1920 * 1080 * 30)),
  );
  const deadline =
    started + Math.min(600_000, Math.max(120_000, options.duration * 4_000 * workload));
  const checkExport = () => {
    check(options.signal);
    if (performance.now() >= deadline)
      throw new Error(
        'Rendering took too long. Your project is safe. Try HD (720p), fewer scenes, or export without music.',
      );
  };
  const waitExport = <T>(operation: Promise<T>, timeout: number) => {
    checkExport();
    return bounded(
      operation,
      options.signal,
      Math.max(1, Math.min(timeout, deadline - performance.now())),
    );
  };
  async function queue(encoder: VideoEncoder | AudioEncoder) {
    const start = performance.now();
    while (encoder.encodeQueueSize >= 4) {
      checkExport();
      if (failure) throw failure;
      if (performance.now() - start > 15_000)
        throw new Error('The encoder stalled. Try a smaller export.');
      await pause();
    }
  }
  try {
    checkExport();
    engine.resize(options.width, options.height, 1);
    engine.setTransparent(false);
    await waitExport(engine.whenReady(), 60_000);
    video.configure(config);
    sound.configure(audioConfig);
    // Submit audio in small planar blocks, allowing the UI and cancellation to run.
    for (let start = 0; start < audioFrames; start += 4096) {
      checkExport();
      if (failure) throw failure;
      await queue(sound);
      const count = Math.min(4096, audioFrames - start),
        data = new AudioData({
          format: 'f32-planar',
          sampleRate: SAMPLE_RATE,
          numberOfFrames: count,
          numberOfChannels: 2,
          timestamp: Math.round((start / SAMPLE_RATE) * 1_000_000),
          data: soundtrackPCM(audio, start, count, audioFrames, volume),
        });
      try {
        sound.encode(data);
      } finally {
        data.close();
      }
      if (start % 16384 === 0) {
        options.onProgress((0.08 * start) / audioFrames);
        await pause();
      }
    }
    await waitExport(sound.flush(), 20_000);
    if (failure) throw failure;
    if (!audioChunks || audioEndUs < (audioFrames / SAMPLE_RATE) * 1_000_000 - 50_000)
      throw new Error(
        'The encoder omitted part of the soundtrack. Retry, or export without music.',
      );
    for (let i = 0; i < frameCount; i++) {
      checkExport();
      if (failure) throw failure;
      await queue(video);
      if (options.prepareFrame) await waitExport(options.prepareFrame(i / options.fps), 30_000);
      checkExport();
      engine.render(i / options.fps);
      const timestamp = Math.round((i / options.fps) * 1_000_000),
        next = Math.round(((i + 1) / options.fps) * 1_000_000);
      const frame = new VideoFrame(engine.canvas, { timestamp, duration: next - timestamp });
      try {
        video.encode(frame, { keyFrame: i % (options.fps * 2) === 0 });
      } finally {
        frame.close();
      }
      const now = performance.now();
      maxGap = Math.max(maxGap, now - lastRendered);
      lastRendered = now;
      options.onProgress(0.08 + (0.88 * (i + 1)) / frameCount);
      if (i % 4 === 0) await pause();
    }
    await waitExport(video.flush(), 30_000);
    checkExport();
    if (failure) throw failure;
    if (videoChunks !== frameCount || audioChunks === 0)
      throw new Error('The encoder omitted video or audio. Retry at a smaller resolution.');
    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    if (!blob.size) throw new Error('The export produced an empty movie.');
    const elapsed = Math.max(0.001, (performance.now() - started) / 1000);
    const captureStats: CaptureStats = {
      method: 'webcodecs',
      requestedFps: options.fps,
      targetFrames: frameCount,
      encodedFrames: videoChunks,
      renderedFrames: frameCount,
      repeatedFrames: 0,
      missedDeadlines: 0,
      deliveredFps: Math.min(options.fps, frameCount / elapsed),
      elapsedSeconds: elapsed,
      maxFrameGapMs: maxGap,
      outputFps: options.fps,
      outputDurationSeconds: frameCount / options.fps,
      timing: 'fixed',
    };
    options.onCaptureStats?.(captureStats);
    options.onProgress(1);
    return { blob, extension: 'mp4', mimeType: 'video/mp4', captureStats };
  } catch (error) {
    check(options.signal);
    throw error;
  } finally {
    options.signal?.removeEventListener('abort', cancel);
    cancel();
    try {
      engine.setTransparent(transparent, shadow);
      engine.resize(size.width, size.height, size.pixelRatio);
    } finally {
      active.delete(engine);
    }
  }
}
