import { useState } from 'react';
import type { Finding } from '../core/types';
import { auditDevices, healthCheck } from '../core/diagnose';
import { PLAYBOOKS, type Playbook } from '../core/playbooks';
import { when } from '../core/format';
import { ErrorNote, FindingRow, Icon, useTask } from './bits';
import { useApp } from './app';

const ORDER = { bad: 0, warn: 1, info: 2, ok: 3 };
export function DiagnoseScreen() {
  const { native, job, updateJob, devices, go, refreshNet } = useApp();
  const [live, setLive] = useState<Finding[]>(), [step, setStep] = useState(''), [book, setBook] = useState<Playbook>();
  const task = useTask();
  const run = () => task.run(async () => {
    setLive([]);
    try {
      await native.requestPermissions().catch(() => undefined);
      await refreshNet();
      const report = await healthCheck(native, (f) => setLive((l) => [...(l ?? []), f]), setStep);
      updateJob((j) => ({ ...j, health: report, log: [...j.log, { at: Date.now(), text: `Health check: ${report.verdict.title}.` }] }));
    } finally { setLive(undefined); }
  });
  if (book) return <>
    <button className="link" onClick={() => setBook(undefined)}>Back to diagnose</button>
    <section className="card"><h2>{book.title}</h2><p className="muted">{book.symptom}</p></section>
    <ol className="list" style={{ padding: 0, listStyle: 'none' }}>{book.steps.map((s, i) => <li key={s.text} className="finding"><b className="num">{i + 1}</b><div><div>{s.text}</div>{s.tool && <button className="link small" onClick={() => go(s.tool === 'health' ? 'diagnose' : s.tool === 'router' ? 'router' : 'devices', s.tool)} hidden={s.tool === 'health'}>Open this tool</button>}{s.tool === 'health' && <button className="link small" onClick={() => { setBook(undefined); void run(); }}>Run the health check</button>}</div></li>)}</ol>
  </>;
  const findings = live ?? [...(job.health?.findings ?? [])].sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  const audit = auditDevices(devices);
  return <>
    {job.health && !live && <section className={`card verdict ${job.health.verdict.severity}`}><Icon n={job.health.verdict.severity} /><h2>{job.health.verdict.title}</h2><p>{job.health.verdict.detail}</p><p className="muted small" style={{ color: 'var(--ink-2)' }}>Checked {when(job.health.at)}</p></section>}
    <section className="card">
      {!job.health && !live && <><h2>Find where the fault is</h2><p className="muted">Tests this phone, the Wi-Fi, the router, DNS and the provider in order. Takes about 20 seconds.</p></>}
      {live && <p role="status">{step}…</p>}
      <button className="btn hi wide" disabled={task.busy} onClick={run}>{task.busy ? 'Checking…' : job.health ? 'Run the health check again' : 'Run the health check'}</button>
      <ErrorNote>{task.error}</ErrorNote>
    </section>
    {findings.length > 0 && <div className="list">{findings.map((f) => <FindingRow key={f.id} f={f} />)}</div>}
    {audit.length > 0 && !live && <><h2 className="sec">Risky services on devices</h2><div className="list">{audit.map((f) => <FindingRow key={f.id} f={f} />)}</div></>}
    <h2 className="sec">Start from the complaint</h2>
    <div className="list">{PLAYBOOKS.map((p) => <button key={p.id} className="item" onClick={() => setBook(p)}><strong>{p.title}</strong><p>{p.symptom}</p><Icon n="next" /></button>)}</div>
  </>;
}
