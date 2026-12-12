import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Native, NetInfo } from '../native/types';
import type { Device, DeviceTag, RouterClient } from '../core/types';
import type { RouterSession, Target } from '../routers';
import { connect, setBlocked } from '../routers';
import { diffDevices, mergeRouter, scan } from '../core/scanner';
import { loadActive, loadJobs, newJob, saveActive, saveJobs, tagKey, type Job } from '../core/store';
import type { ToolId } from '../core/playbooks';
import { Icon } from './bits';
import { DevicesScreen } from './devices';
import { DiagnoseScreen } from './diagnose';
import { ToolsScreen } from './tools';
import { RouterScreen } from './router';
import { JobScreen, Welcome } from './job';

export type Tab = 'devices' | 'diagnose' | 'tools' | 'router' | 'job';
export interface Progress { phase: string; done: number; total: number; cells: Map<string, boolean>; devices: Device[] }
export interface Rate { down: number; up: number }

interface Ctx {
  native: Native; net?: NetInfo; refreshNet(): Promise<NetInfo>;
  job: Job; jobs: Job[]; updateJob(fn: (j: Job) => Job): void; log(text: string): void; setTag(d: Device, t: DeviceTag): void;
  openJob(id?: string): void; createJob(customer: string, site?: string): void; deleteJob(id: string): void;
  devices: Device[]; progress?: Progress; startScan(): Promise<void>; stopScan(): void; narrowed: boolean;
  session?: RouterSession; signIn(t: Target): Promise<void>; signOut(): Promise<void>; routerError?: string;
  rates: Map<string, Rate>; traffic: { at: number; down: number; up: number }[]; block(d: Device, on: boolean): Promise<void>;
  go(tab: Tab, tool?: ToolId, host?: string): void; tool?: ToolId; toolHost?: string; closeTool(): void; toast(text: string): void;
}
const AppCtx = createContext<Ctx>(null!);
export const useApp = () => useContext(AppCtx);
const REPO = 'https://github.com/kbridgewater2000-creator/NetMatrixScan';

export function App({ native }: { native: Native }) {
  const [jobs, setJobs] = useState<Job[]>(() => {
    const saved = loadJobs();
    return native.kind === 'demo' && !saved.length ? [{ ...newJob('Harbour Cafe', 'Front counter'), id: 'demo' }] : saved;
  });
  const [activeId, setActiveId] = useState<string | undefined>(() => loadActive() ?? (native.kind === 'demo' ? 'demo' : undefined));
  const [tab, setTab] = useState<Tab>('devices');
  const [tool, setTool] = useState<{ id: ToolId; host?: string }>();
  const [net, setNet] = useState<NetInfo>();
  const [progress, setProgress] = useState<Progress>();
  const [narrowed, setNarrowed] = useState(false);
  const [session, setSession] = useState<RouterSession>();
  const [routerError, setRouterError] = useState<string>();
  const [clients, setClients] = useState<RouterClient[]>();
  const [rates, setRates] = useState(new Map<string, Rate>());
  const [traffic, setTraffic] = useState<Ctx['traffic']>([]);
  const [message, setMessage] = useState<string>();
  const abort = useRef<AbortController | undefined>(undefined);
  const last = useRef<{ at: number; clients: Map<string, RouterClient> } | undefined>(undefined);
  const main = useRef<HTMLElement>(null);
  const job = jobs.find((j) => j.id === activeId);

  useEffect(() => {
    try { saveJobs(jobs); } catch { setMessage('Storage is full. Export and delete old jobs.'); }
  }, [jobs]);
  useEffect(() => saveActive(activeId), [activeId]);
  useEffect(() => { if (!message) return; const t = setTimeout(() => setMessage(undefined), 4500); return () => clearTimeout(t); }, [message]);
  useEffect(() => { main.current?.scrollTo(0, 0); }, [tab, tool?.id]);

  const refreshNet = useCallback(async () => { const n = await native.netInfo(); setNet(n); return n; }, [native]);
  useEffect(() => {
    refreshNet().catch(() => undefined);
    const t = setInterval(() => { if (!document.hidden) refreshNet().catch(() => undefined); }, 10000);
    return () => clearInterval(t);
  }, [refreshNet]);

  const updateJob = useCallback((fn: (j: Job) => Job) => setJobs((l) => l.map((j) => (j.id === activeId ? fn(j) : j))), [activeId]);
  const log = useCallback((text: string) => updateJob((j) => ({ ...j, log: [...j.log, { at: Date.now(), text }].slice(-300) })), [updateJob]);

  const readClients = useCallback(async (s: RouterSession) => {
    const list = await s.clients(), at = Date.now(), prev = last.current;
    const now = new Map(list.map((c) => [c.mac, c]));
    if (prev) {
      const sec = (at - prev.at) / 1000, next = new Map<string, Rate>();
      for (const [mac, c] of now) {
        const p = prev.clients.get(mac);
        // Counters restart when a device reconnects, so a drop means "unknown", not a negative rate.
        if (p?.down !== undefined && c.down !== undefined && p.up !== undefined && c.up !== undefined && c.down >= p.down && c.up >= p.up) next.set(mac, { down: (c.down - p.down) / sec, up: (c.up - p.up) / sec });
      }
      setRates(next);
      if (s.caps.traffic) setTraffic((t) => [...t, { at, down: [...next.values()].reduce((n, r) => n + r.down, 0), up: [...next.values()].reduce((n, r) => n + r.up, 0) }].slice(-60));
    }
    last.current = { at, clients: now };
    setClients(list);
  }, []);

  useEffect(() => {
    if (!session) return;
    let live = true, timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (!document.hidden) {
        try { await readClients(session); if (live) setRouterError(undefined); } catch (e) { if (live) setRouterError((e as Error).message); }
      }
      if (live) timer = setTimeout(tick, 4000);
    };
    tick();
    return () => { live = false; clearTimeout(timer); };
  }, [session, readClients]);

  const signOut = useCallback(async () => {
    const s = session;
    setSession(undefined); setClients(undefined); setRates(new Map()); setTraffic([]); setRouterError(undefined); last.current = undefined;
    await s?.close().catch(() => undefined);
  }, [session]);

  const devices = useMemo(() => {
    const base = progress ? progress.devices : job?.devices ?? [];
    return clients && net ? mergeRouter(base, clients, net) : base;
  }, [progress, job?.devices, clients, net]);
  // Keep what the router told us with the job, so it survives signing out and reaches the report.
  const devicesRef = useRef(devices);
  devicesRef.current = devices;
  const keepRouterData = useCallback(() => updateJob((j) => ({ ...j, devices: devicesRef.current })), [updateJob]);

  const startScan = async () => {
    const n = await refreshNet();
    abort.current?.abort();
    const ctl = (abort.current = new AbortController());
    const p: Progress = { phase: 'Starting', done: 0, total: 1, cells: new Map(), devices: [] };
    const push = () => { if (!ctl.signal.aborted) setProgress({ ...p }); };
    push();
    const before = job?.devices ?? [];
    try {
      const r = await scan(native, n, {
        onPhase: (t) => { p.phase = t; push(); }, onProbe: (ip, alive, done, total) => { p.cells.set(ip, alive); p.done = done; p.total = total; push(); }, onDevices: (d) => { p.devices = d; push(); },
      }, { previous: before, signal: ctl.signal });
      if (ctl.signal.aborted) return;
      setNarrowed(r.narrowed);
      const added = job?.scannedAt ? diffDevices(before, r.devices).added.length : 0;
      updateJob((j) => ({ ...j, previous: j.scannedAt ? { at: j.scannedAt, devices: before } : undefined, devices: r.devices, scannedAt: r.startedAt, log: [...j.log, { at: Date.now(), text: `Scanned the network: ${r.devices.length} devices online${added ? `, ${added} new since the last scan` : ''}.` }] }));
    } finally { if (abort.current === ctl) { setProgress(undefined); abort.current = undefined; } }
  };
  const stopScan = () => { abort.current?.abort(); abort.current = undefined; setProgress(undefined); };

  const switchJob = (id?: string) => { stopScan(); void signOut(); setActiveId(id); setTool(undefined); setTab('devices'); };

  if (!job) return <Welcome native={native} jobs={jobs} onOpen={switchJob} onCreate={(c, s) => { const j = newJob(c, s); setJobs((l) => [j, ...l]); switchJob(j.id); }} />;

  // Android's back button: close the top dialog, then the open tool, then return to Devices.
  window.__nmsBack = () => {
    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (dialog) dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    else if (tool) setTool(undefined);
    else if (tab !== 'devices') setTab('devices');
    else return false;
    return true;
  };

  const ctx: Ctx = {
    native, net, refreshNet, job, jobs, updateJob, log, devices, progress, startScan, stopScan, narrowed, session, signOut, routerError, rates, traffic,
    setTag: (d, t) => updateJob((j) => ({ ...j, tags: { ...j.tags, [tagKey(d)]: t } })),
    openJob: switchJob, createJob: (c, s) => { const j = newJob(c, s); setJobs((l) => [j, ...l]); switchJob(j.id); },
    deleteJob: (id) => { setJobs((l) => l.filter((j) => j.id !== id)); if (id === activeId) switchJob(undefined); void native.secretDelete(`router:${id}`); },
    signIn: async (t) => {
      const s = await connect(native, t);
      last.current = undefined;
      await readClients(s);
      setSession(s);
      const { password: _omit, ...saved } = t;
      updateJob((j) => ({ ...j, router: saved, log: [...j.log, { at: Date.now(), text: `Signed in to the router at ${t.host}.` }] }));
    },
    block: async (d, on) => {
      if (!session) throw new Error('Connect to the router first');
      await setBlocked(session, d, on, net, session.brand === 'asus' ? 3000 : 1500);
      await readClients(session);
      const name = job.tags[tagKey(d)]?.label ?? d.name ?? d.ip;
      log(`${on ? 'Blocked' : 'Unblocked'} ${name} (${d.mac}). Confirmed on the router.`);
      setTimeout(keepRouterData, 0);
      setMessage(`${name} is ${on ? 'blocked' : 'unblocked'}`);
    },
    go: (t, id, host) => { setTab(id && !['health', 'devices', 'router'].includes(id) ? 'tools' : t); setTool(id && !['health', 'devices', 'router'].includes(id) ? { id, host } : undefined); },
    tool: tool?.id, toolHost: tool?.host, closeTool: () => setTool(undefined), toast: setMessage,
  };
  const TABS: [Tab, string][] = [['devices', 'Devices'], ['diagnose', 'Diagnose'], ['tools', 'Tools'], ['router', 'Router'], ['job', 'Job']];
  const netLine = !net ? 'Reading network…' : !net.connected ? 'Not connected' : `${net.ssid ?? { wifi: 'Wi-Fi', ethernet: 'Ethernet', cellular: 'Mobile data', vpn: 'VPN', other: 'Connected', none: 'Not connected' }[net.transport]}, ${net.ip}`;
  return <AppCtx.Provider value={ctx}>
    <div className="app">
      <header><div className="top"><div><h1>{job.customer}</h1><p>{netLine}</p></div>{session && <span className="tag ok">Router connected</span>}</div>
        {native.kind === 'demo' && <div className="demo">Simulated network. <a href={`${REPO}/releases`} target="_blank" rel="noopener">Get the Android app</a></div>}</header>
      <main ref={main}>{tab === 'devices' ? <DevicesScreen onLeave={keepRouterData} /> : tab === 'diagnose' ? <DiagnoseScreen /> : tab === 'tools' ? <ToolsScreen /> : tab === 'router' ? <RouterScreen onSave={keepRouterData} /> : <JobScreen onSave={keepRouterData} />}</main>
      <nav className="nav">{TABS.map(([id, label]) => <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => { setTab(id); setTool(undefined); }}><Icon n={id} />{label}</button>)}</nav>
      {message && <div className="toast" role="status">{message}</div>}
    </div>
  </AppCtx.Provider>;
}
