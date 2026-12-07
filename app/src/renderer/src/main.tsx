import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { startRenderMode } from './render.mode';
import { savedMotionPreference } from './motion.preference';
import '@fontsource-variable/inter';
import './styles.css';

// WP-2 (record 57). Started here rather than inside a component so all three surfaces this entry
// mounts — the main window, the ⌘2 bar and the approval popup — follow the same decision.
startRenderMode(window.bimax.phase9, document.documentElement);
// Settings → Reduce motion, before the first frame of any surface (motion.preference.ts).
document.documentElement.toggleAttribute('data-reduce-motion', savedMotionPreference());

const ThreadQuickBar = React.lazy(() => import('./components/ThreadSurfaces').then(module => ({ default: module.ThreadQuickBar })));
const ThreadApprovals = React.lazy(() => import('./components/ThreadSurfaces').then(module => ({ default: module.ThreadApprovals })));
const OrganizePreview = React.lazy(() => import('./components/OrganizePreview').then(module => ({ default: module.OrganizePreview })));
const surface = new URLSearchParams(location.search).get('surface');

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <React.Suspense fallback={null}>
        {surface === 'quick' ? <ThreadQuickBar />
          : surface === 'approval' ? <ThreadApprovals />
            : surface === 'organize' ? <OrganizePreview /> : <App />}
      </React.Suspense>
    </ErrorBoundary>
  </React.StrictMode>,
);
