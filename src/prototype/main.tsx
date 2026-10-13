import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import './prototype.css';
import { WorkspaceFuturePrototype } from './WorkspaceFuturePrototype';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WorkspaceFuturePrototype />
  </StrictMode>,
);
