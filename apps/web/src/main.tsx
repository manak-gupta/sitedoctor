import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { usePath } from './lib/router.ts';
import { Landing } from './pages/Landing.tsx';
import { AuditPage } from './pages/AuditPage.tsx';
import './index.css';

function App() {
  const path = usePath();
  const auditId = /^\/a\/([0-9a-f-]{36})\/?$/i.exec(path)?.[1];
  return auditId ? <AuditPage id={auditId} /> : <Landing />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
