import { useEffect, useState } from 'react';

export interface LiveQuality {
  width: number;
  height: number;
  receivedFps: number | null;
}

/** Count delivered video frames; the requested capture rate is not a measurement. */
export function useLiveQuality(video: HTMLVideoElement | null): LiveQuality | null {
  const [quality, setQuality] = useState<LiveQuality | null>(null);
  useEffect(() => {
    if (!video) {
      setQuality(null);
      return;
    }
    let callback = 0;
    let received = 0;
    let previousFrames: number | null = null;
    let start = performance.now();
    const measurable = typeof video.requestVideoFrameCallback === 'function';
    const frame: VideoFrameRequestCallback = (_now, metadata) => {
      received +=
        previousFrames === null ? 1 : Math.max(0, metadata.presentedFrames - previousFrames);
      previousFrames = metadata.presentedFrames;
      callback = video.requestVideoFrameCallback(frame);
    };
    setQuality({ width: video.videoWidth, height: video.videoHeight, receivedFps: null });
    if (measurable) callback = video.requestVideoFrameCallback(frame);
    const timer = window.setInterval(() => {
      const now = performance.now();
      setQuality({
        width: video.videoWidth,
        height: video.videoHeight,
        receivedFps: measurable ? Math.round((received * 1000) / Math.max(1, now - start)) : null,
      });
      received = 0;
      start = now;
    }, 1000);
    return () => {
      clearInterval(timer);
      if (measurable) video.cancelVideoFrameCallback(callback);
    };
  }, [video]);
  return quality;
}

export function recordingDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      reject(new DOMException('Export cancelled.', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, milliseconds);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
}
