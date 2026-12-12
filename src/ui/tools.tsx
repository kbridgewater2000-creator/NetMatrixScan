import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { NetInfo, TcpResult, WifiAp } from '../native/types';
import { bandOf, bestChannel, channelOf, channelScores, pathMtu, pingStats, signalGrade, speedTest, traceroute, type Hop } from '../core/diagnose';
import { COMMON_PORTS, PORTS } from '../core/identify';
import { isIpv4, isPrivate, normMac, subnetOf } from '../core/ip';
import { pool, sleep } from '../core/bytes';
import { clock, duration, mbps, rate, when } from '../core/format';
import type { ToolId } from '../core/playbooks';
import { lookup, RCODES, reverseName, TYPES, type DnsType, type LookupResult } from '../proto/dns';
import { Snmp, type SnmpInterface } from '../proto/snmp';
import { Igd, type PortMapping, type WanStatus } from '../proto/upnp';
import { wake } from '../proto/wol';
import { ErrorNote, Icon, LineChart, useTask } from './bits';
import { useApp } from './app';

const LIST: [ToolId, string, string, () => ReactNode][] = [
  ['speed', 'Speed test', 'Download, upload and lag under load', Speed], ['wifi', 'Wi-Fi survey', 'Live signal, nearby networks, best channel', Wifi],
  ['monitor', 'Outage monitor', 'Catch dropouts and see which side failed', Monitor], ['ping', 'Ping', 'Loss, latency and jitter to any host', Ping],
  ['trace', 'Traceroute', 'Every hop on the way, and the MTU', Trace], ['dns', 'DNS lookup', 'Compare the router with public resolvers', Dns],
  ['ports', 'Port scan', 'What a device has open', Ports], ['upnp', 'Internet port and UPnP', 'WAN status, live traffic, open ports', Upnp],
  ['http', 'Web and certificate check', 'Response, redirects and expiry', Http], ['snmp', 'SNMP reader', 'Switch and router interface counters', SnmpTool],
  ['wol', 'Wake-on-LAN', 'Turn on a sleeping computer', Wol], ['subnet', 'Subnet calculator', 'Ranges, masks and broadcast', SubnetTool],
];
export function ToolsScreen() {
  const { tool, go, closeTool } = useApp();
  const t = LIST.find((x) => x[0] === tool);
  if (!t) return <div className="list">{LIST.map(([id, title, sub]) => <button key={id} className="item" onClick={() => go('tools', id)}><strong>{title}</strong><p>{sub}</p><Icon n="next" /></button>)}</div>;
  const Body = t[3];
  return <><button className="link" onClick={closeTool}>All tools</button><h2 className="sec">{t[1]}</h2><Body /></>;
}

const cleanHost = (s: string) => s.trim().replace(/^https?:\/\//i, '').replace(/[/:].*$/, '');
function useHost(fallback = '') { const { toolHost } = useApp(); return useState(toolHost || fallback); }
const HostInput = ({ label, value, onChange, placeholder }: { label: string; value: string; onChange(v: string): void; placeholder?: string }) =>
  <label className="f">{label}<input value={value} placeholder={placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => onChange(e.target.value)} /></label>;

function Speed() {
  const { native, job, updateJob } = useApp();
  const [live, setLive] = useState<{ phase: string; v: number }>();
  const task = useTask(), r = job.speed.at(-1);
  const GRADE: Record<string, string> = { 'A+': 'No added lag', A: 'Very little added lag', B: 'Some lag when busy', C: 'Calls and games will stutter when busy', D: 'Bad lag when busy', F: 'Unusable when busy' };
  return <>
    <section className="card">
      {live ? <div className="stats"><div><b className="num">{live.phase === 'latency' ? '…' : mbps(live.v)}</b><span>{live.phase === 'latency' ? 'Measuring latency' : `Mbps ${live.phase === 'down' ? 'download' : 'upload'}`}</span></div></div>
        : r && <><div className="stats"><div><b className="num">{mbps(r.downMbps)}</b><span>Mbps download</span></div><div><b className="num">{mbps(r.upMbps)}</b><span>Mbps upload</span></div><div><b className="num">{r.idleMs === undefined ? '–' : Math.round(r.idleMs)}</b><span>ms latency</span></div><div><b>{r.grade ?? '–'}</b><span>bufferbloat</span></div></div>
          {r.grade && r.loadedMs !== undefined && <p className="small muted">{GRADE[r.grade]}: latency goes from {Math.round(r.idleMs!)} to {Math.round(r.loadedMs)} ms under load.{'CDF'.includes(r.grade) ? ' Turn on SQM or QoS in the router at about 90% of line speed.' : ''}</p>}</>}
      <button className="btn hi wide" disabled={task.busy} onClick={() => task.run(async () => {
        try { const s = await speedTest(native, (phase, v) => setLive({ phase, v })); if (s.error) throw new Error(s.error); updateJob((j) => ({ ...j, speed: [...j.speed, s].slice(-20), log: [...j.log, { at: Date.now(), text: `Speed test: ${mbps(s.downMbps)} down, ${mbps(s.upMbps)} up Mbps.` }] })); } finally { setLive(undefined); }
      })}>{task.busy ? 'Testing…' : 'Start'}</button>
      <ErrorNote>{task.error}</ErrorNote>
      <p className="small muted">Uses Cloudflare's speed servers. A fast line can use 1 GB or more per test, so take care on metered connections.</p>
    </section>
    {job.speed.length > 1 && <section className="card"><h2>Earlier tests</h2><table><tbody><tr><th>When</th><th>Down</th><th>Up</th><th>Lag</th></tr>{[...job.speed].reverse().slice(1).map((s) => <tr key={s.at}><td>{when(s.at)}</td><td className="num">{mbps(s.downMbps)}</td><td className="num">{mbps(s.upMbps)}</td><td>{s.grade ?? '–'}</td></tr>)}</tbody></table></section>}
  </>;
}

function Wifi() {
  const { native } = useApp();
  const [sig, setSig] = useState<{ net?: NetInfo; hist: (number | null)[] }>({ hist: [] }), [aps, setAps] = useState<WifiAp[]>(), [band, setBand] = useState<'2.4 GHz' | '5 GHz'>('2.4 GHz');
  const task = useTask();
  useEffect(() => { let live = true; (async () => { await native.requestPermissions().catch(() => undefined); while (live) { const net = await native.netInfo().catch(() => undefined); if (live) setSig((s) => ({ net, hist: [...s.hist, net?.rssi ?? null].slice(-60) })); await sleep(1000); } })(); return () => { live = false; }; }, [native]);
  const { net } = sig, g = net?.rssi !== undefined ? signalGrade(net.rssi) : undefined;
  const others = aps?.filter((a) => a.ssid !== net?.ssid) ?? [], scores = channelScores(others, band), best = bestChannel(scores), top = Math.max(1, ...scores.map((s) => s.load));
  return <>
    <section className="card">{net?.rssi === undefined ? <div className="note">{net?.needsLocation ? 'Allow location and turn it on. Android needs both before it shows Wi-Fi details.' : 'This device is not on Wi-Fi.'}</div> : <>
      <div className="stats"><div><b className="num">{net.rssi}</b><span>dBm, <span className={g!.severity}>{g!.label.toLowerCase()}</span></span></div><div><b className="num">{net.freq ? channelOf(net.freq) : '–'}</b><span>channel, {net.freq ? bandOf(net.freq) : ''}</span></div><div><b className="num">{net.linkSpeed ?? '–'}</b><span>Mbps link</span></div></div>
      <LineChart series={[{ name: 'Signal above −100 dBm', color: 'var(--down)', values: sig.hist.map((v) => (v === null ? null : Math.max(0, v + 100))) }]} format={(v) => `${Math.round(v - 100)} dBm`} label={(i) => `${sig.hist.length - 1 - i} s ago`} />
      <p className="small muted">Walk the property and watch this number. Aim for −67 dBm or better wherever they work or stream.</p></>}</section>
    <section className="card"><div className="head"><h2>Nearby networks</h2><button className="btn" disabled={task.busy} onClick={() => task.run(async () => { const l = await native.wifiScan(); setAps(l); if (!l.length) throw new Error('No networks found. Check that Wi-Fi and location are on. Android allows four scans every two minutes'); })}>{task.busy ? 'Scanning…' : aps ? 'Scan again' : 'Scan'}</button></div>
      <ErrorNote>{task.error}</ErrorNote>
      {aps && aps.length > 0 && <>
        <div className="row">{(['2.4 GHz', '5 GHz'] as const).map((b) => <button key={b} className="chip" aria-pressed={band === b} onClick={() => setBand(b)}>{b}</button>)}</div>
        <div className="note ok">Best {band} channel here: <b>{best.channel}</b></div>
        <table><tbody><tr><th>Channel</th><th style={{ width: '55%' }}>Interference</th><th>Networks</th></tr>{scores.map((s) => <tr key={s.channel}><td className="num">{s.channel}</td><td title={`Channel ${s.channel}: interference ${s.load}, ${s.networks} networks`}><div style={{ height: 14, width: `${Math.max(1, (100 * s.load) / top)}%`, background: 'var(--down)', borderRadius: '0 4px 4px 0' }} /></td><td className="num">{s.networks}</td></tr>)}</tbody></table>
        <table><tbody><tr><th>Network</th><th>Channel</th><th>Signal</th><th>Security</th></tr>{aps.filter((a) => bandOf(a.freq) === band).sort((a, b) => b.rssi - a.rssi).map((a) => <tr key={a.bssid}><td>{a.ssid || 'Hidden network'}{a.ssid === net?.ssid && ' (this one)'}</td><td className="num">{channelOf(a.freq)}</td><td className="num">{a.rssi}</td><td className={/open|wep/i.test(a.security) ? 'bad' : ''}>{a.security}</td></tr>)}</tbody></table></>}
    </section></>;
}

function Monitor() {
  const { native, net, log } = useApp();
  const [pts, setPts] = useState<{ at: number; gw: number | null; wan: number | null }[]>([]), [on, setOn] = useState(false), [events, setEvents] = useState<{ from: number; to?: number; side: string }[]>([]), [started, setStarted] = useState(0);
  const tally = useRef({ n: 0, gw: 0, wan: 0 });
  useEffect(() => {
    if (!on || !net?.gateway) return;
    let live = true; const gwIp = net.gateway; let misses = 0, open = false;
    void native.keepAwake(true);
    (async () => {
      while (live) {
        const at = Date.now();
        const [g, a, b] = await Promise.all([gwIp, '1.1.1.1', '8.8.8.8'].map((host) => native.ping({ host, timeoutMs: 1500 }).catch(() => ({ ok: false, ms: undefined }))));
        if (!live) break;
        const gw = g.ok ? g.ms ?? 0 : null, wan = a.ok ? a.ms ?? 0 : b.ok ? b.ms ?? 0 : null;
        tally.current.n++; if (gw === null) tally.current.gw++; if (wan === null) tally.current.wan++;
        setPts((p) => [...p, { at, gw, wan }].slice(-120));
        // Two misses in a row start an outage; a single lost ping is just loss.
        if (wan === null) { if (++misses === 2 && !open) { open = true; setEvents((e) => [...e, { from: at - 2000, side: gw === null ? 'Router or Wi-Fi' : 'Internet line' }]); } }
        else { misses = 0; if (open) { open = false; setEvents((e) => e.map((x, i) => (i === e.length - 1 ? { ...x, to: at } : x))); } }
        await sleep(Math.max(0, 2000 - (Date.now() - at)));
      }
    })();
    return () => { live = false; void native.keepAwake(false); };
  }, [on, net?.gateway, native]);
  const t = tally.current;
  const toggle = () => {
    if (on) { log(`Outage monitor ran ${duration((Date.now() - started) / 1000)}: ${events.length} outage${events.length === 1 ? '' : 's'}, ${t.n ? ((100 * t.wan) / t.n).toFixed(1) : 0}% internet loss.${events.map((e) => ` ${clock(e.from)} ${e.side}${e.to ? ` for ${duration((e.to - e.from) / 1000)}` : ', not recovered'}.`).join('')}`); setOn(false); } else { tally.current = { n: 0, gw: 0, wan: 0 }; setPts([]); setEvents([]); setStarted(Date.now()); setOn(true); }
  };
  return <section className="card">
    <LineChart misses series={[{ name: 'Router', color: 'var(--up)', values: pts.map((p) => p.gw) }, { name: 'Internet', color: 'var(--down)', values: pts.map((p) => p.wan) }]} format={(v) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`} label={(i) => (pts[i] ? clock(pts[i].at) : '')} />
    {t.n > 0 && <p className="small muted num">{t.n} checks. Loss: router {((100 * t.gw) / t.n).toFixed(1)}%, internet {((100 * t.wan) / t.n).toFixed(1)}%. Red marks are missed replies.</p>}
    <button className={`btn wide ${on ? '' : 'hi'}`} disabled={!net?.gateway} onClick={toggle}>{on ? 'Stop and save to the job log' : 'Start monitoring'}</button>
    {events.length > 0 ? <table><tbody><tr><th>Started</th><th>Where</th><th>Lasted</th></tr>{events.map((e) => <tr key={e.from}><td className="num">{clock(e.from)}</td><td>{e.side}</td><td className="num">{e.to ? duration((e.to - e.from) / 1000) : 'Still down'}</td></tr>)}</tbody></table> : on && <p className="small muted">No outages yet. Keep the app open; the screen stays on.</p>}
  </section>;
}

function Ping() {
  const { native, net } = useApp();
  const [host, setHost] = useHost(net?.gateway), [series, setSeries] = useState<(number | null)[]>([]), [on, setOn] = useState(false);
  useEffect(() => { if (!on) return; let live = true; const h = cleanHost(host); (async () => { for (let i = 0; i < 300 && live; i++) { const r = await native.ping({ host: h, timeoutMs: 2000 }).catch(() => ({ ok: false, ms: undefined })); if (!live) return; setSeries((s) => [...s, r.ok ? r.ms ?? 0 : null]); await sleep(r.ok ? 700 : 0); } if (live) setOn(false); })(); return () => { live = false; }; }, [on]); // eslint-disable-line
  const s = pingStats(host, series), f = (n?: number) => (n === undefined ? '–' : n < 10 ? n.toFixed(1) : Math.round(n));
  return <section className="card">
    <HostInput label="Host or IP address" value={host} onChange={setHost} />
    <div className="row">{[net?.gateway, '1.1.1.1', '8.8.8.8'].filter((x): x is string => !!x).map((x) => <button key={x} className="chip mono" aria-pressed={host === x} disabled={on} onClick={() => setHost(x)}>{x}</button>)}</div>
    <button className={`btn wide ${on ? '' : 'hi'}`} disabled={!cleanHost(host)} onClick={() => { if (!on) setSeries([]); setOn(!on); }}>{on ? 'Stop' : 'Start'}</button>
    {series.length > 0 && <><LineChart misses series={[{ name: 'Reply time', color: 'var(--down)', values: series.slice(-60) }]} format={(v) => `${f(v)} ms`} label={(i) => `Ping ${Math.max(0, series.length - 60) + i + 1}`} />
      <div className="stats"><div><b className={`num ${s.loss > 1 ? 'bad' : ''}`}>{s.loss.toFixed(s.loss && s.loss < 10 ? 1 : 0)}%</b><span>loss of {s.sent}</span></div><div><b className="num">{f(s.avg)}</b><span>ms average</span></div><div><b className="num">{f(s.max)}</b><span>ms worst</span></div><div><b className="num">{f(s.jitter)}</b><span>ms jitter</span></div></div></>}
  </section>;
}

function Trace() {
  const { native } = useApp();
  const [host, setHost] = useHost('1.1.1.1'), [hops, setHops] = useState<(Hop & { name?: string })[]>([]), [mtu, setMtu] = useState<string>();
  const task = useTask();
  return <section className="card"><HostInput label="Host or IP address" value={host} onChange={setHost} />
    <button className="btn hi wide" disabled={task.busy || !cleanHost(host)} onClick={() => task.run(async () => {
      setHops([]); setMtu(undefined); const h = cleanHost(host);
      const [list, m] = await Promise.all([traceroute(native, h, 24, setHops), pathMtu(native, h)]);
      setMtu(m ? `${m} bytes` : 'could not be measured');
      setHops(await Promise.all(list.map(async (x) => ({ ...x, name: x.ip && isIpv4(x.ip) ? (await lookup(native, '1.1.1.1', reverseName(x.ip), 'PTR', 1500)).records.find((r) => r.type === 'PTR')?.data : undefined }))));
    })}>{task.busy ? 'Tracing…' : 'Trace'}</button><ErrorNote>{task.error}</ErrorNote>
    {hops.length > 0 && <table><tbody><tr><th>Hop</th><th>Address</th><th>Time</th></tr>{hops.map((h) => <tr key={h.ttl}><td className="num">{h.ttl}</td><td><span className="mono">{h.ip ?? 'no reply'}</span>{h.ip && isPrivate(h.ip) && h.ttl > 1 && <span className="warn small"> private</span>}{h.name && <div className="small muted">{h.name}</div>}</td><td className="num">{h.ms === undefined ? '–' : `${Math.round(h.ms)} ms`}</td></tr>)}</tbody></table>}
    {mtu && <p>Path MTU: {mtu}</p>}<p className="small muted">A hop with no reply is normal if later hops answer.</p></section>;
}

function Dns() {
  const { native, net } = useApp();
  const [name, setName] = useHost(), [type, setType] = useState<DnsType>('A'), [res, setRes] = useState<{ server: string; r: LookupResult }[]>([]);
  const task = useTask();
  const servers = [...new Set([...(net?.dns.filter(isIpv4) ?? []), '1.1.1.1', '8.8.8.8', '9.9.9.9'])];
  return <section className="card"><div className="two"><HostInput label="Name" value={name} onChange={setName} placeholder="example.com" /><label className="f">Record<select value={type} onChange={(e) => setType(e.target.value as DnsType)}>{Object.keys(TYPES).map((t) => <option key={t}>{t}</option>)}</select></label></div>
    <button className="btn hi wide" disabled={task.busy || !cleanHost(name)} onClick={() => task.run(async () => { const n = cleanHost(name), rev = isIpv4(n); setRes(await Promise.all(servers.map(async (server) => ({ server, r: await lookup(native, server, rev ? reverseName(n) : n, rev ? 'PTR' : type) })))); })}>{task.busy ? 'Looking up…' : 'Look up'}</button><ErrorNote>{task.error}</ErrorNote>
    {res.length > 0 && <table><tbody><tr><th>Server</th><th>Answer</th><th>Time</th></tr>{res.map(({ server, r }) => <tr key={server}><td className="mono">{server}</td><td className="mono">{r.error ?? (r.rcode ? RCODES[r.rcode] ?? `error ${r.rcode}` : r.records.map((x) => x.data).filter(Boolean).join(', ') || 'no records')}</td><td className="num">{r.ms === undefined ? '–' : `${Math.round(r.ms)} ms`}</td></tr>)}</tbody></table>}</section>;
}

function Ports() {
  const { native, net } = useApp();
  const [host, setHost] = useHost(net?.gateway), [spec, setSpec] = useState(''), [open, setOpen] = useState<number[]>(), [done, setDone] = useState('');
  const task = useTask();
  const parse = (): number[] => { if (!spec.trim()) return COMMON_PORTS; const out = new Set<number>(); for (const part of spec.split(',')) { const m = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part); if (!m) throw new Error('Use ports like 80, 443, 8000-8100'); for (let p = Number(m[1]); p <= Number(m[2] ?? m[1]) && out.size < 2049; p++) if (p > 0 && p < 65536) out.add(p); } if (out.size > 2048) throw new Error('Scan up to 2048 ports at a time'); return [...out]; };
  return <section className="card"><HostInput label="Device on this network" value={host} onChange={setHost} /><HostInput label="Ports (blank for common ones)" value={spec} onChange={setSpec} placeholder="80, 443, 8000-8100" />
    <button className="btn hi wide" disabled={task.busy} onClick={() => task.run(async () => {
      const h = cleanHost(host); if (!isIpv4(h) || !isPrivate(h)) throw new Error('Enter a local address. This tool only scans the customer\'s own network');
      const list = parse(), hit: number[] = []; let n = 0; setOpen([]); await pool(list, 50, async (port) => { if ((await native.tcp({ host: h, port, timeoutMs: 1000 })).open) { hit.push(port); setOpen([...hit].sort((a, b) => a - b)); } setDone(`${++n} of ${list.length}`); });
    })}>{task.busy ? `Scanning ${done}` : 'Scan ports'}</button><ErrorNote>{task.error}</ErrorNote>
    {open && (open.length ? <table><tbody><tr><th>Port</th><th>Service</th></tr>{open.map((p) => <tr key={p}><td className="num">{p}</td><td>{PORTS[p]?.name ?? 'Unknown'}{PORTS[p]?.risk && <div className="small warn">{PORTS[p].risk}</div>}</td></tr>)}</tbody></table> : !task.busy && <p>No open ports found.</p>)}</section>;
}

function Upnp() {
  const { native, net } = useApp();
  const [igd, setIgd] = useState<Igd | null>(), [st, setSt] = useState<WanStatus>(), [maps, setMaps] = useState<PortMapping[]>([]), [tr, setTr] = useState<{ at: number; down: number; up: number }[]>([]);
  useEffect(() => { let live = true; (async () => {
    const g = (await Igd.find(native, net?.gateway).catch(() => undefined)) ?? null; if (!live) return; setIgd(g); if (!g) return;
    const [s, m] = await Promise.all([g.status(), g.portMappings()]); if (!live) return; setSt(s); setMaps(m);
    let prev = await g.traffic(), at = Date.now();
    while (live && prev) { await sleep(2000); const t = await g.traffic(), now = Date.now(); if (!t || !live) break; const sec = (now - at) / 1000; if (t.down >= prev.down && t.up >= prev.up) { const p = prev; setTr((l) => [...l, { at: now, down: (t.down - p.down) / sec, up: (t.up - p.up) / sec }].slice(-60)); } prev = t; at = now; }
  })(); return () => { live = false; }; }, [native, net?.gateway]);
  if (igd === undefined) return <section className="card"><p role="status">Asking the router…</p></section>;
  if (!igd) return <section className="card"><p>The router does not answer UPnP.</p><p className="muted small">That is the safer setting. Sign in on the Router tab to see traffic instead.</p></section>;
  return <><section className="card"><h2>{[igd.device.manufacturer, igd.device.model].filter(Boolean).join(' ') || 'Router'}</h2><dl className="kv"><dt>Internet</dt><dd>{st?.state ?? '–'}</dd><dt>Internet address</dt><dd className="mono">{st?.wanIp ?? '–'}{st?.wanIp && isPrivate(st.wanIp) && <div className="warn small">Private address: there is another router in front.</div>}</dd><dt>Connected for</dt><dd>{duration(st?.uptime)}</dd>{st?.downMbps && <><dt>Port speed</dt><dd>{mbps(st.downMbps)} / {mbps(st.upMbps ?? 0)} Mbps</dd></>}</dl></section>
    {tr.length > 0 && <section className="card"><h2>Internet traffic now</h2><LineChart series={[{ name: 'Download', color: 'var(--down)', values: tr.map((x) => x.down) }, { name: 'Upload', color: 'var(--up)', values: tr.map((x) => x.up) }]} format={(v) => rate(v)} label={(i) => (tr[i] ? clock(tr[i].at) : '')} /></section>}
    <section className="card"><h2>Ports open to the internet</h2>{maps.length ? <table><tbody><tr><th>Outside</th><th>Goes to</th><th>For</th></tr>{maps.map((m) => <tr key={m.proto + m.external}><td className="num">{m.proto} {m.external}</td><td className="mono">{m.client}:{m.internal}</td><td>{m.description || '–'}{PORTS[Number(m.internal)]?.risk && <div className="warn small">{PORTS[Number(m.internal)].name} should not be exposed.</div>}</td></tr>)}</tbody></table> : <p>No ports were opened by UPnP.</p>}</section></>;
}

function Http() {
  const { native } = useApp();
  const [url, setUrl] = useHost(), [out, setOut] = useState<{ status: number; ms: number; server?: string; to?: string; tls?: TcpResult; bad?: boolean }>();
  const task = useTask(), days = out?.tls?.cert ? Math.floor((out.tls.cert.notAfter - Date.now()) / 864e5) : undefined;
  return <section className="card"><HostInput label="Website or device address" value={url} onChange={setUrl} placeholder="https://example.com" />
    <button className="btn hi wide" disabled={task.busy || !url.trim()} onClick={() => task.run(async () => { const u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`); const tls = u.protocol === 'https:' ? await native.tcp({ host: u.hostname, port: Number(u.port) || 443, tls: true, timeoutMs: 5000 }) : undefined; const r = await native.http({ url: u.href }); setOut({ status: r.status, ms: r.ms, server: r.headers.server, to: r.headers.location, tls, bad: !!r.untrustedCert }); })}>{task.busy ? 'Checking…' : 'Check'}</button><ErrorNote>{task.error}</ErrorNote>
    {out && <dl className="kv"><dt>Response</dt><dd>{out.bad ? <span className="bad">Certificate not trusted</span> : `HTTP ${out.status} in ${Math.round(out.ms)} ms`}</dd>{out.to && <><dt>Redirects to</dt><dd>{out.to}</dd></>}{out.server && <><dt>Server</dt><dd>{out.server}</dd></>}{out.tls?.cert && <><dt>Certificate</dt><dd>{out.tls.cert.subject}</dd><dt>Issued by</dt><dd>{out.tls.cert.issuer}</dd><dt>Expires</dt><dd className={days! < 0 ? 'bad' : days! < 15 ? 'warn' : ''}>{days! < 0 ? `${-days!} days ago` : `in ${days} days`}</dd><dt>Encryption</dt><dd>{out.tls.cert.protocol}</dd></>}</dl>}</section>;
}

function SnmpTool() {
  const { native, net } = useApp();
  const [host, setHost] = useHost(net?.gateway), [com, setCom] = useState('public'), [out, setOut] = useState<{ name?: string; descr?: string; ifs: SnmpInterface[]; rate: Map<string, { rx: number; tx: number }>; arp: { ip: string; mac: string }[] }>();
  const task = useTask();
  return <section className="card"><HostInput label="Router or switch address" value={host} onChange={setHost} /><HostInput label="Community (read-only)" value={com} onChange={setCom} />
    <button className="btn hi wide" disabled={task.busy} onClick={() => task.run(async () => {
      const s = new Snmp(native, cleanHost(host), com), d = await s.get('1.3.6.1.2.1.1.1.0'); if (!d) throw new Error('No SNMP answer. Turn on SNMP v2c on the device and check the community name');
      const [n, a, arp] = await Promise.all([s.get('1.3.6.1.2.1.1.5.0'), s.interfaces(), s.arp()]); const t0 = Date.now(); await sleep(3000); const b = await s.interfaces(), sec = (Date.now() - t0) / 1000;
      setOut({ name: n?.text, descr: d.text, ifs: b, arp, rate: new Map(b.map((x) => { const p = a.find((y) => y.index === x.index); const diff = (v: number, w: number) => (((v - w) % 2 ** 32) + 2 ** 32) % 2 ** 32 / sec; return [x.index, p ? { rx: diff(x.rx, p.rx), tx: diff(x.tx, p.tx) } : { rx: 0, tx: 0 }]; })) });
    })}>{task.busy ? 'Reading…' : 'Read'}</button><ErrorNote>{task.error}</ErrorNote>
    {out && <><dl className="kv"><dt>Name</dt><dd>{out.name ?? '–'}</dd><dt>Description</dt><dd>{out.descr}</dd></dl><table><tbody><tr><th>Interface</th><th>In</th><th>Out</th><th>Errors</th></tr>{out.ifs.map((i) => <tr key={i.index} className={i.up ? '' : 'muted'}><td>{i.name}{!i.up && ' (down)'}</td><td className="num">{rate(out.rate.get(i.index)?.rx)}</td><td className="num">{rate(out.rate.get(i.index)?.tx)}</td><td className={`num ${i.errors ? 'warn' : ''}`}>{i.errors}</td></tr>)}</tbody></table>{out.arp.length > 0 && <table><tbody><tr><th>IP address</th><th>MAC address</th></tr>{out.arp.map((a) => <tr key={a.ip + a.mac}><td className="mono">{a.ip}</td><td className="mono">{a.mac}</td></tr>)}</tbody></table>}</>}</section>;
}

function Wol() {
  const { native, net, devices, job } = useApp();
  const [mac, setMac] = useState(''), [sent, setSent] = useState<string>();
  const task = useTask(), known = devices.filter((d) => d.mac && ['computer', 'nas', 'server'].includes(d.type));
  return <section className="card"><HostInput label="MAC address" value={mac} onChange={setMac} placeholder="AA:BB:CC:DD:EE:FF" />{known.length > 0 && <div className="row">{known.map((d) => <button key={d.mac} className="chip" onClick={() => setMac(d.mac!)}>{job.tags[d.mac!]?.label ?? d.name ?? d.ip}</button>)}</div>}
    <button className="btn hi wide" disabled={task.busy} onClick={() => task.run(async () => { const m = normMac(mac); if (!m) throw new Error('That is not a valid MAC address'); if (!net?.ip) throw new Error('Not connected to a local network'); await wake(native, m, subnetOf(net.ip, net.prefix ?? 24).broadcast); setSent(m); })}>Send wake-up packet</button><ErrorNote>{task.error}</ErrorNote>
    {sent && <div className="note ok">Sent to {sent}. Give it a minute, then ping it.</div>}<p className="small muted">Works on cabled computers with Wake-on-LAN turned on in the BIOS.</p></section>;
}

function SubnetTool() {
  const { net } = useApp();
  const [v, setV] = useState(net?.ip ? `${net.ip}/${net.prefix}` : ''), m = /^\s*([\d.]+)\s*\/\s*(\d{1,2})\s*$/.exec(v), ok = m && isIpv4(m[1]) && Number(m[2]) <= 32, s = ok ? subnetOf(m[1], Number(m[2])) : undefined;
  return <section className="card"><HostInput label="Address and prefix" value={v} onChange={setV} placeholder="192.168.1.10/24" />{s ? <dl className="kv"><dt>Network</dt><dd className="mono">{s.network}/{s.prefix}</dd><dt>Mask</dt><dd className="mono">{s.mask}</dd><dt>Usable</dt><dd className="mono">{s.first} to {s.last}</dd><dt>Broadcast</dt><dd className="mono">{s.broadcast}</dd><dt>Hosts</dt><dd className="num">{s.usable.toLocaleString()}</dd></dl> : <p className="muted">Enter an address such as 192.168.1.10/24.</p>}</section>;
}
