import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import Landing from './Landing';
import '@fontsource-variable/cormorant-garamond';
import '@fontsource-variable/cormorant-garamond/wght-italic.css';
import '@fontsource-variable/ibm-plex-sans';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import { LETHE, setProtocol } from '@fractal/sdk/src/protocol';
import './styles.css';

// Lethe runs fractal's engine under its own identity: keys, notes, lth1 addresses and the
// EIP-712 domain all say Lethe. Set before anything derives keys.
setProtocol(LETHE);

// VITE_PREVIEW builds the public site before the contracts are live: app pages show a launch screen,
// and the wallet/proving code is not bundled at all.
const Soon = lazy(() => import('./Soon'));
const pages = import.meta.env.VITE_PREVIEW
  ? { '/app': Soon, '/claim': Soon, '/receipt': Soon, '/terminal': Soon, '/wallet': Soon }
  : {
      '/app': lazy(() => import('./App')),
      '/claim': lazy(() => import('./Claim')),
      '/receipt': lazy(() => import('./Receipt')),
      '/terminal': lazy(() => import('./Terminal')),
      '/wallet': lazy(() => import('./Wallet')),
    };
const path = window.location.pathname.replace(/\/+$/, '') as keyof typeof pages;
const Page = pages[path];

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <div className="grain" aria-hidden="true" />
    {Page ? (
      <Suspense fallback={<div className="app-shell"><p className="muted">Loading…</p></div>}>
        <Page />
      </Suspense>
    ) : (
      <Landing />
    )}
  </StrictMode>,
);
