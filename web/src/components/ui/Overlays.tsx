import { X } from 'lucide-react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { Button } from './Primitives';

/* ---- Toasts (Section 4.7: bottom-left, 5s success with Undo, persistent errors) ---- */
export interface ToastItem {
  id: string;
  kind: 'success' | 'error';
  message: string;
  onUndo?: () => void;
}

interface ToastContextValue {
  showSuccess: (message: string, onUndo?: () => void) => void;
  showError: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showSuccess = useCallback(
    (message: string, onUndo?: () => void) => {
      const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev, { id, kind: 'success', message, onUndo }]);
      window.setTimeout(() => dismiss(id), 5000);
    },
    [dismiss]
  );

  const showError = useCallback((message: string) => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { id, kind: 'error', message }]);
  }, []);

  return (
    <ToastContext.Provider value={{ showSuccess, showError }}>
      {children}
      <div className="toast-stack" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            <span>{t.message}</span>
            <div className="row-8" style={{ flexWrap: 'nowrap' }}>
              {t.onUndo && (
                <Button
                  variant="quiet"
                  onClick={() => {
                    t.onUndo?.();
                    dismiss(t.id);
                  }}
                >
                  Undo
                </Button>
              )}
              <button
                type="button"
                className="icon-btn"
                aria-label="Dismiss message"
                onClick={() => dismiss(t.id)}
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            </div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}

/* ---- Drawer (360px filter / 480px edit, Esc + Discard changes guard) ---- */
export function Drawer({
  open,
  title,
  width = 480,
  dirty = false,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  width?: 360 | 480;
  dirty?: boolean;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const attemptClose = useCallback(() => {
    if (dirty) {
      setConfirmDiscard(true);
    } else {
      onClose();
    }
  }, [dirty, onClose]);

  useEffect(() => {
    if (!open) {
      setConfirmDiscard(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (confirmDiscard) setConfirmDiscard(false);
        else attemptClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, attemptClose, confirmDiscard]);

  if (!open) return null;

  return (
    <div
      className="overlay-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) attemptClose();
      }}
    >
      <aside
        className={`drawer-panel drawer-${width}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="drawer-header">
          <h2 className="t-card">{title}</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={attemptClose}
            aria-label="Close drawer"
          >
            <X size={20} strokeWidth={1.75} />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-footer">{footer}</div>}
      </aside>

      {confirmDiscard && (
        <Modal
          open
          title="Discard changes?"
          width={440}
          onClose={() => setConfirmDiscard(false)}
          footer={
            <>
              <Button variant="outline" onClick={() => setConfirmDiscard(false)}>
                Keep editing
              </Button>
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
              >
                Discard
              </Button>
            </>
          }
        >
          <p className="t-body t-muted">You have unsaved changes in this panel. Closing now will discard them.</p>
        </Modal>
      )}
    </div>
  );
}

/* ---- Modal (440px confirm / 560px form) ---- */
export function Modal({
  open,
  title,
  width = 440,
  onClose,
  footer,
  children,
}: {
  open: boolean;
  title: string;
  width?: 440 | 560;
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="overlay-backdrop modal-center"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`modal-panel modal-${width}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="drawer-header">
          <h2 className="t-card">{title}</h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label="Close dialog"
          >
            <X size={20} strokeWidth={1.75} />
          </button>
        </div>
        <div className="drawer-body">{children}</div>
        {footer && <div className="drawer-footer">{footer}</div>}
      </div>
    </div>
  );
}
