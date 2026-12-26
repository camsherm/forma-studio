import React from 'react';
import './brand.css';

type BrandProps = { className?: string };

/** A continuous frame folded into an F. Shared by the studio and introduction. */
export function BrandMark({ className = '' }: BrandProps) {
  return (
    <svg
      className={`forma-brand-mark ${className}`}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6 29V11a8 8 0 0 1 8-8h14v6H15a3 3 0 0 0-3 3v3h12v6H12v8H6Z" fill="currentColor" />
      <path d="m24 9 4-6v6l-4 4V9Z" fill="currentColor" opacity=".55" />
    </svg>
  );
}

export function BrandWordmark({ className = '' }: BrandProps) {
  return <span className={`forma-brand-wordmark ${className}`}>forma</span>;
}

export function BrandLockup({ className = '' }: BrandProps) {
  return (
    <span className={`forma-brand-lockup ${className}`}>
      <BrandMark />
      <BrandWordmark />
    </span>
  );
}
