import { useState } from 'react';
import { Button } from './Primitives';

/**
 * Charts (Section 4.15):
 * - Horizontal bars to compare people, clients, or services (starts at 0, direct labels).
 * - Line charts for change over time.
 * - Never pie, 3D, or gauge. Max 6 colors. Always offers table of same numbers.
 */
export interface BarDatum {
  label: string;
  value: number;
  color?: string;
}

export function HorizontalBarChart({
  title,
  unit = '',
  data,
}: {
  title: string;
  unit?: string;
  data: readonly BarDatum[];
}) {
  const [showTable, setShowTable] = useState(false);
  const maxVal = Math.max(1, ...data.map((d) => d.value));

  return (
    <div className="card stack-12">
      <div className="row-between">
        <h3 className="t-card">{title}</h3>
        <Button variant="quiet" onClick={() => setShowTable((v) => !v)}>
          {showTable ? 'Show chart' : 'Show table'}
        </Button>
      </div>

      {showTable ? (
        <div className="table-wrap" style={{ maxHeight: 280 }}>
          <table className="table compact">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Value</th>
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.label}>
                  <td>{d.label}</td>
                  <td className="num">{d.value}{unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="stack-12" role="img" aria-label={title}>
          {data.map((d) => {
            const pct = Math.max(0, Math.min(100, (d.value / maxVal) * 100));
            return (
              <div key={d.label} className="stack-4">
                <div className="row-between">
                  <span className="t-label">{d.label}</span>
                  <span className="t-help tabular">{d.value}{unit}</span>
                </div>
                <div className="progress-track" style={{ flex: 'none', width: '100%', height: 10 }}>
                  <div
                    className="progress-fill"
                    style={{
                      width: `${pct}%`,
                      background: d.color ?? 'var(--brand)',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export interface LineDatum {
  label: string;
  value: number;
}

export function LineChart({
  title,
  data,
  unit = '',
}: {
  title: string;
  data: readonly LineDatum[];
  unit?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const w = 480;
  const h = 160;
  const padL = 36;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const maxVal = Math.max(1, ...data.map((d) => d.value));

  const points = data.map((d, i) => {
    const x = padL + (data.length <= 1 ? 0 : (i / (data.length - 1)) * (w - padL - padR));
    const y = padT + (1 - d.value / maxVal) * (h - padT - padB);
    return { x, y, ...d };
  });

  const pathD = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');

  return (
    <div className="card stack-12">
      <div className="row-between">
        <h3 className="t-card">{title}</h3>
        <Button variant="quiet" onClick={() => setShowTable((v) => !v)}>
          {showTable ? 'Show chart' : 'Show table'}
        </Button>
      </div>
      {showTable ? (
        <div className="table-wrap" style={{ maxHeight: 280 }}>
          <table className="table compact">
            <thead>
              <tr>
                <th>Period</th>
                <th className="num">Value</th>
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.label}>
                  <td>{d.label}</td>
                  <td className="num">{d.value}{unit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${w} ${h}`}
          style={{ width: '100%', height: 'auto', display: 'block' }}
          role="img"
          aria-label={title}
        >
          {[0, 0.5, 1].map((step) => {
            const y = padT + (1 - step) * (h - padT - padB);
            const val = Math.round(step * maxVal);
            return (
              <g key={step}>
                <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--divider)" strokeWidth={1} />
                <text x={padL - 6} y={y + 4} textAnchor="end" fontSize="11" fill="var(--text-2)">
                  {val}
                </text>
              </g>
            );
          })}
          <path d={pathD} fill="none" stroke="var(--brand)" strokeWidth={2} strokeLinejoin="round" />
          {points.map((p) => (
            <g key={p.label}>
              <circle cx={p.x} cy={p.y} r={3.5} fill="var(--brand)" />
              <text x={p.x} y={h - 8} textAnchor="middle" fontSize="11" fill="var(--text-2)">
                {p.label}
              </text>
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}
