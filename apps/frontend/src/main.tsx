import { apply, type Action, type TrainingState } from '@michaelsmithxyz/training-model';
import { StrictMode, useReducer } from 'react';
import { createRoot } from 'react-dom/client';

// Besides the page reset, this is the stylesheet the StyleX plugin appends the app's compiled rules to.
import './global.css';
import { SAMPLE_STATE } from './sampleState.ts';
import { TrainingCalendar } from './training/TrainingCalendar.tsx';

function applyActions(state: TrainingState, actions: readonly Action[]): TrainingState {
  return actions.reduce((current, action) => apply(current, action).state, state);
}

function App() {
  const [state, dispatch] = useReducer(applyActions, SAMPLE_STATE);
  return <TrainingCalendar state={state} dispatch={dispatch} />;
}

const container = document.getElementById('root');
if (!container) throw new Error('index.html is missing the #root element');
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
