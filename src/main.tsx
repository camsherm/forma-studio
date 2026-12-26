import React, { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './fonts.css';
import './theme.css';
const VideoBuilder = lazy(() => import('./video-builder'));
const videoRoute = /\/video(?:\/|$)/.test(location.pathname);
const Studio = lazy(() => import('./studio'));
const Landing = lazy(() => import('./landing'));
const studioRoute = /\/studio(?:\/|$)/.test(location.pathname) || location.hash === '#studio';
const waiting = (
  <main
    role="status"
    style={{
      minHeight: '100dvh',
      display: 'grid',
      placeItems: 'center',
      background: 'var(--forma-bg)',
      color: 'var(--forma-muted)',
      font: '14px Forma Sans, -apple-system, BlinkMacSystemFont, sans-serif',
    }}
  >
    Preparing {studioRoute ? 'your studio' : 'Forma'}…
  </main>
);
createRoot(document.getElementById('root')!).render(
  <Suspense fallback={waiting}>
    {videoRoute ? <VideoBuilder /> : studioRoute ? <Studio /> : <Landing />}
  </Suspense>,
);
