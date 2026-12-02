import { useId } from 'react';

export interface Series {
  key: string;
  label: string;
  className: string;
  values: number[];
}

/**
 * Accessible grouped bar chart: SVG is hidden from assistive tech and the same
 * data is provided as a visually hidden table plus a text summary.
 */
export function BarChart({ labels, series, format, summary, height = 180, target }: { labels: string[]; series: Series[]; format: (v: number) => string; summary: string; height?: number; target?: { value: number; label: string } }) {
  const id = useId();
  const max = Math.max(1, ...series.flatMap((s) => s.values), target?.value ?? 0);
  const W = Math.max(320, labels.length * 56);
  const H = height;
  const pad = { l: 8, r: 8, t: 8, b: 22 };
  const plotH = H - pad.t - pad.b;
  const groupW = (W - pad.l - pad.r) / Math.max(1, labels.length);
  const barW = Math.max(4, Math.min(22, (groupW - 10) / series.length));
  return (
    <figure style={{ margin: 0 }} aria-labelledby={`${id}-s`}>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden style={{ height: H }}>
        {[0.25, 0.5, 0.75, 1].map((f) => (
          <line key={f} className="grid-line" x1={pad.l} x2={W - pad.r} y1={pad.t + plotH * (1 - f)} y2={pad.t + plotH * (1 - f)} />
        ))}
        {labels.map((l, i) => {
          const gx = pad.l + i * groupW + (groupW - barW * series.length) / 2;
          return (
            <g key={i}>
              {series.map((s, si) => {
                const v = s.values[i] ?? 0;
                const h = (Math.max(0, v) / max) * plotH;
                return <rect key={s.key} className={s.className} x={gx + si * barW} y={pad.t + plotH - h} width={barW - 2} height={h} rx="3" />;
              })}
              <text x={pad.l + i * groupW + groupW / 2} y={H - 6} textAnchor="middle">{l}</text>
            </g>
          );
        })}
        {target && <line className="target-line" x1={pad.l} x2={W - pad.r} y1={pad.t + plotH * (1 - target.value / max)} y2={pad.t + plotH * (1 - target.value / max)} />}
      </svg>
      {series.length > 1 && (
        <div className="legend" aria-hidden>
          {series.map((s) => (
            <span key={s.key}><i style={{ background: s.className === 'bar-income' ? 'var(--success)' : 'var(--accent)' }} />{s.label}</span>
          ))}
          {target && <span><i style={{ background: 'var(--text-tertiary)', height: 2 }} />{target.label}</span>}
        </div>
      )}
      <figcaption id={`${id}-s`} className="small muted" style={{ marginTop: 6 }}>{summary}</figcaption>
      <div className="sr-only"><table>
        <caption>{summary}</caption>
        <thead><tr><th scope="col">Zeitraum</th>{series.map((s) => <th key={s.key} scope="col">{s.label}</th>)}</tr></thead>
        <tbody>
          {labels.map((l, i) => (
            <tr key={i}><th scope="row">{l}</th>{series.map((s) => <td key={s.key}>{format(s.values[i] ?? 0)}</td>)}</tr>
          ))}
        </tbody>
      </table></div>
    </figure>
  );
}

export function HBarList({ items, format, label }: { items: { label: string; value: number }[]; format: (v: number) => string; label: string }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul className="hbar-list list" aria-label={label}>
      {items.map((i) => (
        <li key={i.label} className="hbar">
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{i.label}</span>
          <span className="track" aria-hidden><span style={{ width: `${(i.value / max) * 100}%` }} /></span>
          <span className="num money">{format(i.value)}</span>
        </li>
      ))}
    </ul>
  );
}
