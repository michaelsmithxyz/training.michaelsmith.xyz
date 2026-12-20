import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

// Besides the page reset, this is the stylesheet the StyleX plugin appends the app's compiled rules to.
import './global.css';
import { SyncIndicator, engine, useTrainingState } from './sync.tsx';
import { trackVisualViewport } from './training/controls.tsx';
import { TrainingCalendar } from './training/TrainingCalendar.tsx';

function App() {
  const state = useTrainingState();
  return (
    <>
      {state && <TrainingCalendar state={state} dispatch={engine.dispatch} />}
      <SyncIndicator />
    </>
  );
}

engine.start();
trackVisualViewport();
// Sends pending edits and pulls edits made on other devices as soon as the page is back in use or the
// network returns, without waiting out a retry delay.
for (const event of ['focus', 'online'] as const) {
  window.addEventListener(event, () => void engine.sync());
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    void engine.sync();
  }
});

const container = document.getElementById('root');
if (!container) {
  throw new Error('index.html is missing the #root element');
}
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
