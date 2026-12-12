import { useState } from 'react';
import type { Native } from '../native/types';
import type { Job } from '../core/store';
import { devicesCsv, reportHtml } from '../core/report';
import { diffDevices } from '../core/scanner';
import { when } from '../core/format';
import { ErrorNote, Icon, Sheet, useTask } from './bits';
import { useApp } from './app';

function NewJobForm({ onCreate }: { onCreate(customer: string, site?: string): void }) {
  const [customer, setCustomer] = useState(''), [site, setSite] = useState(''), [ok, setOk] = useState(false);
  return <form className="card" onSubmit={(e) => { e.preventDefault(); if (ok && customer.trim()) onCreate(customer.trim(), site.trim() || undefined); }}>
    <h2>New job</h2>
    <label className="f">Customer<input value={customer} required maxLength={80} onChange={(e) => setCustomer(e.target.value)} /></label>
    <label className="f">Site or address (optional)<input value={site} maxLength={120} onChange={(e) => setSite(e.target.value)} /></label>
    <label className="c"><input type="checkbox" checked={ok} required onChange={(e) => setOk(e.target.checked)} /><span>The network's owner has agreed to me scanning it and managing its devices.</span></label>
    <button className="btn hi wide" disabled={!ok || !customer.trim()}>Start job</button>
  </form>;
}
const JobList = ({ jobs, onOpen }: { jobs: Job[]; onOpen(id: string): void }) => <div className="list">{jobs.map((j) => <button key={j.id} className="item" onClick={() => onOpen(j.id)}><strong>{j.customer}</strong><p>{[j.site, when(j.createdAt)].filter(Boolean).join(', ')}</p><Icon n="next" /></button>)}</div>;

const MINI = new Set([9, 22, 30, 35, 41, 49, 56, 60, 71, 79]);
export function Welcome({ jobs, onOpen, onCreate }: { native: Native; jobs: Job[]; onOpen(id: string): void; onCreate(c: string, s?: string): void }) {
  return <div className="welcome"><div>
    <div className="mini" aria-hidden>{Array.from({ length: 80 }, (_, i) => <i key={i} className={i === 0 ? 'gw' : i === 60 ? 'x' : MINI.has(i) ? 'on' : ''} />)}</div>
    <div><h1>NetMatrixScan</h1><p className="lede">See who is on a customer's network, find the fault, and block what should not be there.</p></div>
    <NewJobForm onCreate={onCreate} />
    {jobs.length > 0 && <><h2>Earlier jobs</h2><div style={{ color: 'var(--ink)' }}><JobList jobs={jobs} onOpen={onOpen} /></div></>}
  </div></div>;
}

export function JobScreen({ onSave }: { onSave(): void }) {
  const { job, jobs, updateJob, native, openJob, deleteJob, devices, session } = useApp();
  const [del, setDel] = useState(false);
  const task = useTask();
  const file = job.customer.replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'network', now = { ...job, devices };
  const diff = job.previous ? diffDevices(job.previous.devices, job.devices) : undefined;
  return <>
    <section className="card"><h2>{job.customer}</h2>{job.site && <p className="muted">{job.site}</p>}
      <label className="f">Notes for the report<textarea rows={4} value={job.notes ?? ''} placeholder="What the customer reported, what you changed" onChange={(e) => updateJob((j) => ({ ...j, notes: e.target.value }))} /></label>
      <div className="row"><button className="btn hi" onClick={() => task.run(async () => { if (session) onSave(); await native.printHtml({ title: `Network report ${job.customer}`, html: reportHtml(now) }); })}>Print or save PDF</button>
        <button className="btn" onClick={() => task.run(() => native.share({ filename: `${file}-report.html`, mime: 'text/html', content: reportHtml(now) }))}>Share report</button>
        <button className="btn" disabled={!devices.length} onClick={() => task.run(() => native.share({ filename: `${file}-devices.csv`, mime: 'text/csv', content: devicesCsv(now) }))}>Export devices</button></div>
      <ErrorNote>{task.error}</ErrorNote></section>
    {diff && <section className="card"><h2>Since the scan on {when(job.previous!.at)}</h2>{diff.added.length + diff.gone.length === 0 ? <p>Nothing changed.</p> : <table><tbody>{diff.added.map((d) => <tr key={`a${d.ip}`}><td><span className="tag warn">New</span></td><td>{d.name ?? 'Unnamed device'}</td><td className="mono">{d.ip}</td></tr>)}{diff.gone.map((d) => <tr key={`g${d.ip}`}><td><span className="tag">Left</span></td><td>{d.name ?? 'Unnamed device'}</td><td className="mono">{d.ip}</td></tr>)}</tbody></table>}</section>}
    <section className="card"><h2>Work log</h2><table><tbody>{[...job.log].reverse().map((l, i) => <tr key={l.at + i}><td className="muted" style={{ whiteSpace: 'nowrap' }}>{when(l.at)}</td><td>{l.text}</td></tr>)}</tbody></table></section>
    <div className="row"><button className="btn" onClick={() => openJob(undefined)}>New job</button><button className="btn" onClick={() => setDel(true)}>Delete this job</button></div>
    {jobs.length > 1 && <><h2 className="sec">Other jobs</h2><JobList jobs={jobs.filter((j) => j.id !== job.id)} onOpen={openJob} /></>}
    <p className="small muted">Jobs stay on this phone. Nothing is uploaded.</p>
    {del && <Sheet ask title={`Delete ${job.customer}?`} onClose={() => setDel(false)}><p>This removes its scans, notes and saved router password from this phone. It cannot be undone. Devices you blocked stay blocked on the router.</p><div className="row"><button className="btn danger" onClick={() => deleteJob(job.id)}>Delete job</button><button className="btn" onClick={() => setDel(false)}>Cancel</button></div></Sheet>}
  </>;
}
