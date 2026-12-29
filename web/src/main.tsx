import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ToastProvider } from './components/ui/Overlays';
import { AuthProvider } from './lib/auth';
import './styles/tokens.css';
import './styles/components.css';

function reportClientDiag(payload: Record<string, unknown>) {
  try {
    void fetch('/api/client-diag', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        href: window.location.href,
        ua: navigator.userAgent,
        ...payload,
      }),
    });
  } catch {
    // ignore
  }
}

function showFatalError(message: string) {
  const root = document.getElementById('root');
  if (root && root.textContent?.trim() === 'Loading MUSE MBT CRM…') {
    root.innerHTML = '';
    const box = document.createElement('div');
    box.style.cssText = 'max-width:560px;margin:48px auto;padding:20px;border:1px solid #b03421;border-radius:8px;background:#fbe9e5;color:#b03421;font-family:system-ui,sans-serif;';
    box.textContent = `Could not start MUSE MBT CRM: ${message}`;
    root.appendChild(box);
  }
}

window.addEventListener('error', (event) => {
  reportClientDiag({ kind: 'error', message: event.message, filename: event.filename, lineno: event.lineno });
  showFatalError(event.message);
});

window.addEventListener('unhandledrejection', (event) => {
  const msg = event.reason instanceof Error ? event.reason.message : String(event.reason);
  reportClientDiag({ kind: 'unhandledrejection', message: msg });
  showFatalError(msg);
});

const rootEl = document.getElementById('root')!;
createRoot(rootEl).render(
  <StrictMode>
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  </StrictMode>
);
