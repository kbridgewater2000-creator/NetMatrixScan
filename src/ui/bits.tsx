import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import type { DeviceType, Finding, Severity } from '../core/types';

const PATHS: Record<string, string> = {
  devices: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', diagnose: 'M3 12h4l3-8 4 16 3-8h4', tools: 'M14.7 6.3a4 4 0 0 0-5.4 5L3 17.6 6.4 21l6.3-6.3a4 4 0 0 0 5-5.4l-2.6 2.6-2.4-.6-.6-2.4z',
  router: 'M3 14h18v6H3zM7 17h.01M11 17h.01M17 14V8M14 6a4.2 4.2 0 0 1 6 0M12 3.6a7.4 7.4 0 0 1 10 0', job: 'M8 4H5v17h14V4h-3M9 2h6v4H9zM8 11h8M8 15h6',
  next: 'M9 5l7 7-7 7', close: 'M5 5l14 14M19 5L5 19', ok: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M8 12l3 3 5-6', info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 11v6M12 7.5v.01', warn: 'M12 3L2 20h20zM12 10v5M12 17.5v.01', bad: 'M8 3h8l5 5v8l-5 5H8l-5-5V8zM12 7v6M12 16.5v.01',
  ap: 'M12 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4M7 11a7 7 0 0 1 10 0M4 7.5a12 12 0 0 1 16 0', switch: 'M2 8h20v8H2zM6 12h.01M10 12h.01M14 12h.01M18 12h.01', phone: 'M7 2h10v20H7zM11 18.5h2', tablet: 'M4 3h16v18H4zM11 18h2', computer: 'M3 4h18v12H3zM8 20h8M12 16v4',
  tv: 'M2 5h20v13H2zM8 21h8', speaker: 'M6 2h12v20H6zM12 11a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M12 6.5v.01', printer: 'M7 8V3h10v5M4 8h16v9h-3M7 17H4V8M7 14h10v7H7z', camera: 'M3 7h13v10H3zM16 10.5l5-3v9l-5-3', nas: 'M4 3h16v8H4zM4 13h16v8H4zM8 7h.01M8 17h.01',
  console: 'M7 8h10a5 5 0 0 1 4.6 7l-.6 1.5a2.4 2.4 0 0 1-4 .7L15 15H9l-2 2.2a2.4 2.4 0 0 1-4-.7L2.4 15A5 5 0 0 1 7 8M8 10v3M6.5 11.5h3', iot: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9V15h7v-1.1A6 6 0 0 0 12 3', voip: 'M5 3h4l2 5-2.5 1.8a12 12 0 0 0 5.7 5.7L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2', server: 'M4 3h16v6H4zM4 10h16v5H4zM4 16h16v5H4zM8 6h.01M8 12.5h.01M8 18.5h.01',
  unknown: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.7M12 16.5v.01',
};
export const Icon = ({ n, className = '' }: { n: string; className?: string }) => <svg className={`i ${className}`} viewBox="0 0 24 24" aria-hidden><path d={PATHS[n] ?? PATHS.unknown} /></svg>;
export const DeviceIcon = ({ t }: { t: DeviceType }) => <Icon n={t} />;

const SEV_LABEL: Record<Severity, string> = { ok: 'OK', info: 'Note', warn: 'Needs attention', bad: 'Fault' };
export function FindingRow({ f }: { f: Finding }) {
  const [open, setOpen] = useState(f.severity === 'bad');
  return <div className="finding">
    <svg className={`i ${f.severity}`} viewBox="0 0 24 24" role="img" aria-label={SEV_LABEL[f.severity]}><path d={PATHS[f.severity]} /></svg>
    <div><h3>{f.title}</h3><p>{f.evidence}</p>
      {f.fix && (open ? <ol>{f.fix.map((x) => <li key={x}>{x}</li>)}</ol> : <button className="link small" onClick={() => setOpen(true)}>How to fix it</button>)}</div>
  </div>;
}

export function Sheet({ title, onClose, children, ask }: { title: string; onClose(): void; children: ReactNode; ask?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} className={ask ? 'ask' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => e.target === ref.current && onClose()}>
    <div className="sheet"><div className="head"><h2>{title}</h2>{!ask && <button className="x" aria-label="Close" onClick={onClose}><Icon n="close" /></button>}</div>{children}</div>
  </dialog>;
}

export interface Series { name: string; color: string; values: (number | null)[] }
/** Live line chart. Nulls are gaps; pass `misses` to mark them along the baseline. */
export function LineChart({ series, format, label, misses }: { series: Series[]; format(v: number): string; label(i: number): string; misses?: boolean }) {
  const [at, setAt] = useState<number>();
  const box = useRef<HTMLDivElement>(null), [W, setW] = useState(340);
  useEffect(() => { const o = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width)))); o.observe(box.current!); return () => o.disconnect(); }, []);
  const H = 170, L = 4, B = 22, T = 18;
  const n = Math.max(2, ...series.map((s) => s.values.length));
  const peak = Math.max(1e-9, ...series.flatMap((s) => s.values.map((v) => v ?? 0)));
  const step = 10 ** Math.floor(Math.log10(peak)), max = [1, 2, 5, 10].map((k) => k * step).find((v) => v >= peak)!;
  const x = (i: number) => L + (i / (n - 1)) * (W - L * 2), y = (v: number) => T + (1 - v / max) * (H - T - B);
  const path = (v: (number | null)[]) => v.reduce((d, p, i) => (p === null ? d : `${d}${i === 0 || v[i - 1] === null ? 'M' : 'L'}${x(i).toFixed(1)} ${y(p).toFixed(1)}`), '');
  const move = (e: PointerEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))))); };
  const shown = at !== undefined && at < n ? at : undefined;
  return <div>
    <div className="legend">{series.map((s) => { const last = s.values.at(-1); return <span key={s.name}><i className="line" style={{ background: s.color }} />{s.name} <b className="num" style={{ color: 'var(--ink)' }}>{last == null ? (s.values.length ? 'no reply' : '–') : format(last)}</b></span>; })}</div>
    <div ref={box} className="chart" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(undefined)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={series.map((s) => `${s.name}, latest ${s.values.at(-1) == null ? 'none' : format(s.values.at(-1)!)}`).join('; ')}>
        {[0, 0.5, 1].map((k) => <g key={k}><line x1={L} x2={W - L} y1={y(max * k)} y2={y(max * k)} stroke="var(--line)" />{k > 0 && <text x={L} y={y(max * k) - 4}>{format(max * k)}</text>}</g>)}
        {series.map((s) => <path key={s.name} d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" />)}
        {misses && series.map((s, k) => s.values.map((v, i) => v === null && <rect key={`${k}-${i}`} x={x(i) - 1.5} y={H - B + 2 + k * 8} width="3" height="7" fill="var(--bad)" />))}
        {shown !== undefined && <line x1={x(shown)} x2={x(shown)} y1={T} y2={H - B} stroke="var(--ink-2)" />}
        {shown !== undefined && series.map((s) => s.values[shown] != null && <circle key={s.name} cx={x(shown)} cy={y(s.values[shown]!)} r="4.5" fill={s.color} stroke="var(--card)" strokeWidth="2" />)}
      </svg>
      {shown !== undefined && <div className="tip num" style={shown > n / 2 ? { right: `${100 - (x(shown) / W) * 100 + 2}%` } : { left: `${(x(shown) / W) * 100 + 2}%` }}>{label(shown)}{series.map((s) => <div key={s.name}>{s.name}: {s.values[shown] == null ? (misses && shown < s.values.length ? 'no reply' : '–') : format(s.values[shown]!)}</div>)}</div>}
    </div>
  </div>;
}

/** Long jobs: one running at a time, with its error kept for display. */
export function useTask() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string>();
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await fn(); } catch (e) { const x = e as Error & { hint?: string }; setError([x.message, x.hint].filter(Boolean).join('. ').replace(/\.\. /g, '. ')); } finally { setBusy(false); }
  };
  return { busy, error, run, setError };
}
export const ErrorNote = ({ children }: { children?: ReactNode }) => (children ? <div className="note bad" role="alert">{children}</div> : null);
