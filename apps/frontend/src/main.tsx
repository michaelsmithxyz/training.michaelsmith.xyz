import { StrictMode, useReducer } from 'react';
import { createRoot } from 'react-dom/client';

// Besides the page reset, this is the stylesheet the StyleX plugin appends the app's compiled rules to.
import './global.css';
import { SAMPLE_LOG } from './sampleLog.ts';
import { trainingLogReducer } from './training/model.ts';
import { TrainingCalendar } from './training/TrainingCalendar.tsx';

function App() {
  const [log, dispatch] = useReducer(trainingLogReducer, SAMPLE_LOG);
  return <TrainingCalendar log={log} dispatch={dispatch} />;
}

const container = document.getElementById('root');
if (!container) throw new Error('index.html is missing the #root element');
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
