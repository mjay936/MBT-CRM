import { formatDate } from '@muse/shared';
import { Calendar } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';

export interface PickerOption {
  id: string;
  label: string;
  sublabel?: string;
}

/**
 * Searchable picker (Section 4.5): starts after 2 characters, shows up to 10 matches,
 * supports ArrowUp/ArrowDown, Enter, and Esc.
 */
export function SearchablePicker({
  id,
  options,
  value,
  onChange,
  placeholder = 'Type at least 2 letters…',
  disabled = false,
  error = false,
}: {
  id?: string;
  options: readonly PickerOption[];
  value: string;
  onChange: (optionId: string) => void;
  placeholder?: string;
  disabled?: boolean;
  error?: boolean;
}) {
  const selected = options.find((o) => o.id === value);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return options
      .filter(
        (o) =>
          o.label.toLowerCase().includes(q) ||
          (o.sublabel?.toLowerCase().includes(q) ?? false)
      )
      .slice(0, 10);
  }, [options, query]);

  const inputValue = open ? query : selected?.label ?? '';

  return (
    <div className="picker-wrap">
      <input
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        disabled={disabled}
        className={`input${error ? ' has-error' : ''}`}
        placeholder={placeholder}
        value={inputValue}
        onFocus={() => {
          setOpen(true);
          setQuery('');
          setHighlight(0);
        }}
        onBlur={() => {
          window.setTimeout(() => setOpen(false), 140);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setHighlight(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setOpen(false);
          } else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setHighlight((h) => (matches.length === 0 ? 0 : Math.min(matches.length - 1, h + 1)));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setHighlight((h) => Math.max(0, h - 1));
          } else if (e.key === 'Enter' && open && matches[highlight]) {
            e.preventDefault();
            onChange(matches[highlight].id);
            setOpen(false);
          }
        }}
      />
      {open && (
        <div className="picker-list" role="listbox">
          {query.trim().length < 2 ? (
            <div className="t-help" style={{ padding: '8px' }}>
              Type at least 2 characters to search ({options.length} available).
            </div>
          ) : matches.length === 0 ? (
            <div className="t-help" style={{ padding: '8px' }}>
              No matches for “{query}”.
            </div>
          ) : (
            matches.map((opt, idx) => (
              <button
                key={opt.id}
                type="button"
                role="option"
                aria-selected={opt.id === value}
                className={`picker-option${idx === highlight ? ' highlighted' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(opt.id);
                  setOpen(false);
                }}
              >
                <span className="truncate">{opt.label}</span>
                {opt.sublabel && <span className="t-help">{opt.sublabel}</span>}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Date field (Section 4.5): accepts typing and picker, displays as "Jan 15, 2027".
 */
export function DateField({
  id,
  value,
  onChange,
  placeholder = 'Jan 15, 2027',
  disabled = false,
  error = false,
}: {
  id?: string;
  value: string;
  onChange: (isoDate: string) => void;
  placeholder?: string;
  disabled?: boolean;
  error?: boolean;
}) {
  const nativeRef = useRef<HTMLInputElement>(null);
  const [editingText, setEditingText] = useState<string | null>(null);

  const displayed = editingText !== null ? editingText : value ? formatDate(value) : '';

  const commitText = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      onChange('');
      return;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      onChange(trimmed);
      return;
    }
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, '0');
      const d = String(parsed.getDate()).padStart(2, '0');
      onChange(`${y}-${m}-${d}`);
    }
  };

  return (
    <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
      <input
        id={id}
        type="text"
        disabled={disabled}
        className={`input${error ? ' has-error' : ''}`}
        style={{ paddingRight: 38 }}
        placeholder={placeholder}
        value={displayed}
        onFocus={() => setEditingText(value || '')}
        onChange={(e) => setEditingText(e.target.value)}
        onBlur={() => {
          if (editingText !== null) {
            commitText(editingText);
            setEditingText(null);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && editingText !== null) {
            commitText(editingText);
            setEditingText(null);
          }
        }}
      />
      <button
        type="button"
        className="icon-btn"
        aria-label="Open date picker"
        disabled={disabled}
        style={{ position: 'absolute', right: 0, width: 36, height: 36 }}
        onClick={() => nativeRef.current?.showPicker?.()}
      >
        <Calendar size={16} strokeWidth={1.75} />
      </button>
      <input
        ref={nativeRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={{
          position: 'absolute',
          opacity: 0,
          pointerEvents: 'none',
          width: 1,
          height: 1,
          right: 8,
        }}
      />
    </div>
  );
}
