import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ASPECTS } from './types';
import {
  ExportPreviewController,
  type ExportPreviewOptions,
  type ExportPreviewState,
} from './export-preview-controller';
import './export-preview.css';

export { exportPreviewConfig, type ExportBackground } from './export-preview-controller';
export interface ExportPreviewHandle {
  dispose(): void;
}
export interface ExportPreviewProps extends ExportPreviewOptions {
  ref?: React.Ref<ExportPreviewHandle>;
  aspect?: number;
  disabled?: boolean;
  /** Video previews show a frozen composition, never start playback. */
  video?: boolean;
  onReadyChange?: (ready: boolean) => void;
  onStateChange?: (state: ExportPreviewState) => void;
}

export default function ExportPreview(props: ExportPreviewProps) {
  const {
    config,
    source,
    secondarySource,
    coverSource,
    time,
    background,
    floatingShadow,
    aspect,
    disabled = false,
    video = false,
  } = props;
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const controller = useRef<ExportPreviewController | null>(null);
  const readyCallback = useRef(props.onReadyChange);
  readyCallback.current = props.onReadyChange;
  const stateCallback = useRef(props.onStateChange);
  stateCallback.current = props.onStateChange;
  const [state, setState] = useState<ExportPreviewState>({ status: 'loading' });
  useImperativeHandle(
    props.ref,
    () => ({
      dispose() {
        controller.current?.dispose();
        controller.current = null;
      },
    }),
    [],
  );
  useEffect(() => {
    if (disabled || !host.current || !canvas.current) return;
    const instance = new ExportPreviewController(host.current, canvas.current, (next) => {
      setState(next);
      stateCallback.current?.(next);
      readyCallback.current?.(next.status === 'ready');
    });
    controller.current = instance;
    return () => {
      controller.current = null;
      instance.dispose();
      readyCallback.current?.(false);
    };
  }, [disabled]);
  useEffect(() => {
    controller.current?.update({
      config,
      source,
      secondarySource,
      coverSource,
      time,
      background,
      floatingShadow,
    });
  }, [config, source, secondarySource, coverSource, time, background, floatingShadow, disabled]);
  const ratio =
    typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0
      ? aspect
      : ASPECTS[config.aspect];
  return (
    <figure
      className="export-preview"
      data-background={background}
      data-state={state.status}
      aria-busy={!disabled && state.status === 'loading'}
    >
      <div
        className="export-preview-frame"
        ref={host}
        style={{ aspectRatio: ratio, '--export-aspect': ratio } as React.CSSProperties}
      >
        {!disabled && (
          <canvas
            ref={canvas}
            role="img"
            aria-label={video ? 'Video composition preview' : 'Image export preview'}
            aria-hidden={state.status !== 'ready'}
          />
        )}
        {!disabled && state.status === 'loading' && (
          <div className="export-preview-status" role="status">
            <span className="export-preview-spinner" aria-hidden="true" />
            Preparing preview
          </div>
        )}
        {!disabled && state.status === 'error' && (
          <div className="export-preview-status export-preview-error" role="alert">
            <span>{state.message}</span>
            <button type="button" onClick={() => controller.current?.retry()}>
              Try again
            </button>
          </div>
        )}
      </div>
      <figcaption>
        {video
          ? 'Composition preview · motion renders in your video'
          : background === 'transparent'
            ? 'Transparent background'
            : 'Export preview'}
      </figcaption>
    </figure>
  );
}
