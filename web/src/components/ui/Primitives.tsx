import { getInitials } from '@muse/shared';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Eye,
  Info,
  Loader2,
  PauseCircle,
  XCircle,
} from 'lucide-react';
import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'outline' | 'quiet' | 'danger' | 'danger-outline';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  loading?: boolean;
  fullWidth?: boolean;
  disabledReason?: string;
}

export function Button({
  variant = 'outline',
  loading = false,
  fullWidth = false,
  disabledReason,
  disabled,
  className = '',
  children,
  title,
  ...rest
}: ButtonProps) {
  const isDisabled = disabled || loading;
  return (
    <button
      {...rest}
      disabled={isDisabled}
      title={isDisabled && disabledReason ? disabledReason : title}
      className={`btn btn-${variant}${fullWidth ? ' btn-full' : ''}${className ? ` ${className}` : ''}`}
    >
      {loading && <Loader2 size={16} strokeWidth={1.75} className="spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

export type StatusTone = 'gray' | 'blue' | 'amber' | 'purple' | 'green' | 'red';

const STATUS_ICONS: Record<StatusTone, ReactNode> = {
  gray: <Clock size={12} strokeWidth={1.75} aria-hidden="true" />,
  blue: <Loader2 size={12} strokeWidth={1.75} aria-hidden="true" />,
  amber: <PauseCircle size={12} strokeWidth={1.75} aria-hidden="true" />,
  purple: <Eye size={12} strokeWidth={1.75} aria-hidden="true" />,
  green: <CheckCircle2 size={12} strokeWidth={1.75} aria-hidden="true" />,
  red: <XCircle size={12} strokeWidth={1.75} aria-hidden="true" />,
};

/** Status badge pairing color + icon + text (Section 4.4) */
export function StatusBadge({
  tone,
  label,
  showIcon = true,
}: {
  tone: StatusTone;
  label: string;
  showIcon?: boolean;
}) {
  return (
    <span className={`status-badge status-${tone}`}>
      {showIcon && STATUS_ICONS[tone]}
      {label}
    </span>
  );
}

export function Tag({ label, color }: { label: string; color: string }) {
  return (
    <span className="tag-chip">
      <span className="tag-dot" style={{ background: color }} aria-hidden="true" />
      {label}
    </span>
  );
}

export function Avatar({
  name,
  size = 32,
}: {
  name: string;
  size?: 24 | 32 | 40;
}) {
  return (
    <span
      className={`avatar avatar-${size}`}
      title={name}
      aria-label={name}
    >
      {getInitials(name)}
    </span>
  );
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  label,
  disabledReason,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
  disabledReason?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      title={disabled && disabledReason ? disabledReason : label}
      className="switch"
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
}

export function Field({
  label,
  htmlFor,
  optional,
  help,
  error,
  children,
}: {
  label: string;
  htmlFor?: string;
  optional?: boolean;
  help?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label className="field-label" htmlFor={htmlFor}>
        {label}
        {optional && <span className="field-optional"> (optional)</span>}
      </label>
      {children}
      {error ? (
        <span className="field-error" role="alert">
          <AlertCircle size={12} strokeWidth={1.75} aria-hidden="true" />
          {error}
        </span>
      ) : help ? (
        <span className="field-help">{help}</span>
      ) : null}
    </div>
  );
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label?: string }) {
  const pct = max <= 0 ? 0 : Math.min(100, Math.round((value / max) * 100));
  return (
    <div className="progress-row">
      <div
        className="progress-track"
        role="progressbar"
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-label={label ?? `${value} of ${max}`}
      >
        <div className="progress-fill" style={{ width: `${pct}%` }} />
      </div>
      <span className="t-help tabular" style={{ whiteSpace: 'nowrap' }}>
        {label ?? `${value} of ${max}`}
      </span>
    </div>
  );
}

export function SummaryMetric({
  label,
  value,
  note,
}: {
  label: string;
  value: string | number;
  note?: string;
}) {
  return (
    <div className="summary-metric">
      <span className="t-label t-muted">{label}</span>
      <span className="summary-value">{value}</span>
      {note && <span className="t-help">{note}</span>}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <p className="t-card">{title}</p>
      <p className="t-body t-muted" style={{ maxWidth: 440 }}>{description}</p>
      {action}
    </div>
  );
}

export function AlertBanner({
  tone,
  children,
  action,
}: {
  tone: 'red' | 'amber' | 'blue' | 'green';
  children: ReactNode;
  action?: ReactNode;
}) {
  const icon =
    tone === 'red' ? (
      <AlertCircle size={16} strokeWidth={1.75} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
    ) : tone === 'green' ? (
      <CheckCircle2 size={16} strokeWidth={1.75} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
    ) : (
      <Info size={16} strokeWidth={1.75} style={{ flexShrink: 0, marginTop: 2 }} aria-hidden="true" />
    );
  return (
    <div className={`alert-banner alert-${tone}`} role={tone === 'red' ? 'alert' : 'status'}>
      <div className="row-8" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
        {icon}
        <div>{children}</div>
      </div>
      {action && <div style={{ flexShrink: 0 }}>{action}</div>}
    </div>
  );
}

export function TableSkeleton({ rows = 5, columns = 5 }: { rows?: number; columns?: number }) {
  return (
    <div className="table-wrap" aria-busy="true" aria-label="Loading rows">
      <table className="table">
        <thead>
          <tr>
            {Array.from({ length: columns }).map((_, c) => (
              <th key={c}>
                <div className="skeleton-bar" style={{ width: '65%' }} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }).map((_, r) => (
            <tr key={r}>
              {Array.from({ length: columns }).map((_, c) => (
                <td key={c}>
                  <div className="skeleton-bar" style={{ width: `${55 + ((r + c) % 4) * 10}%` }} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Tooltip appearing after 400ms hover/focus (Section 4.13) */
export function Tooltip({
  text,
  placement = 'top',
  children,
}: {
  text: string;
  placement?: 'top' | 'right';
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [timer, setTimer] = useState<number | null>(null);

  const show = () => {
    const id = window.setTimeout(() => setOpen(true), 400);
    setTimer(id);
  };
  const hide = () => {
    if (timer) window.clearTimeout(timer);
    setTimer(null);
    setOpen(false);
  };

  return (
    <span
      className="tooltip-wrap"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      {children}
      {open && (
        <span
          className={`tooltip-bubble${placement === 'right' ? ' tooltip-right' : ''}`}
          role="tooltip"
        >
          {text}
        </span>
      )}
    </span>
  );
}
