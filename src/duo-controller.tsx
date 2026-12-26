import React from 'react';
import { RotateCcw } from 'lucide-react';

interface Props {
  angle: number;
  onScrub: (angle: number) => void;
  onPose: (angle: number) => void;
  onReset: () => void;
}
export default function DuoController({ angle, onScrub, onPose, onReset }: Props) {
  const value = Math.max(0, Math.min(180, angle));
  return (
    <div className="duo-controller" role="group" aria-label="Quick fold controls">
      <div className="duo-controller-poses" role="group" aria-label="Device poses">
        {[
          { label: 'Closed', angle: 0 },
          { label: 'Folded', angle: 90 },
          { label: 'Open', angle: 180 },
        ].map((p) => (
          <button
            key={p.label}
            type="button"
            aria-label={p.label}
            title={p.label + ' · ' + p.angle + '°'}
            aria-pressed={Math.abs(value - p.angle) < 2}
            onClick={() => onPose(p.angle)}
          >
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden="true"
            >
              {p.angle === 0 ? (
                <rect x="7" y="3" width="10" height="18" rx="2" />
              ) : p.angle === 90 ? (
                <>
                  <path d="M12 4 4 6v14l8-2 8 2V6l-8-2Z" />
                  <path d="M12 4v14" />
                </>
              ) : (
                <>
                  <rect x="3" y="5" width="18" height="14" rx="2" />
                  <path d="M12 5v14" />
                </>
              )}
            </svg>
          </button>
        ))}
      </div>
      <label className="duo-controller-scrub">
        <span className="visually-hidden">Opening angle</span>
        <input
          aria-label="Opening angle"
          type="range"
          min="0"
          max="180"
          step="1"
          value={value}
          onChange={(e) => onScrub(Number(e.target.value))}
          style={{ '--range': (value / 180) * 100 + '%' } as React.CSSProperties}
        />
        <output aria-live="off">{Math.round(value)}°</output>
      </label>
      <button
        type="button"
        className="duo-controller-reset"
        aria-label="Reset view"
        title="Reset view"
        onClick={onReset}
      >
        <RotateCcw size={16} />
      </button>
    </div>
  );
}
