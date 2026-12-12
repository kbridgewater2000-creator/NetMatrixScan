import { useEffect, useMemo, useState } from 'react';
import type { Device } from '../core/types';
import { scanRange } from '../core/ip';
import { tagKey } from '../core/store';
import { diffDevices } from '../core/scanner';
import { PORTS, TYPE_LABEL } from '../core/identify';
import { bytes, duration, rate, when } from '../core/format';
import { signalGrade } from '../core/diagnose';
import { wake } from '../proto/wol';
import { blockRefusal } from '../routers';
import { subnetOf } from '../core/ip';
import { DeviceIcon, ErrorNote, Sheet, useTask } from './bits';
import { useApp } from './app';

type Filter = 'online' | 'review' | 'blocked' | 'wifi' | 'offline';
type Sort = 'ip' | 'traffic' | 'time' | 'signal';
const ipNum = (d: Device) => (d.ip ? d.ip.split('.').reduce((n, x) => n * 256 + Number(x), 0) : Infinity);

export function DevicesScreen({ onLeave }: { onLeave(): void }) {
  const { job, devices, progress, startScan, stopScan, net, session, rates, narrowed, go } = useApp();
  const [filter, setFilter] = useState<Filter>('online'), [sort, setSort] = useState<Sort>('ip'), [q, setQ] = useState(''), [open, setOpen] = useState<string>();
  const task = useTask();
  useEffect(() => () => { if (session) onLeave(); }, []); // eslint-disable-line
  const isNew = useMemo(() => new Set(job.previous ? diffDevices(job.previous.devices, devices).added.map(tagKey) : []), [job.previous, devices]);
  const trust = (d: Device) => job.tags[tagKey(d)]?.trust;
  const name = (d: Device) => job.tags[tagKey(d)]?.label ?? d.name ?? (d.vendor ? `${d.vendor} device` : 'Unnamed device');
  const sets: Record<Filter, Device[]> = {
    online: devices.filter((d) => d.online), review: devices.filter((d) => d.online && trust(d) !== 'known' && !d.isGateway && !d.isSelf), blocked: devices.filter((d) => d.router?.blocked),
    wifi: devices.filter((d) => d.online && d.router && d.router.wired === false), offline: devices.filter((d) => !d.online && !d.router?.blocked),
  };
  const traffic = (d: Device) => { const r = d.mac && rates.get(d.mac); return r ? r.down + r.up : undefined; };
  const shown = sets[filter].filter((d) => !q || [name(d), d.ip, d.mac, d.vendor, TYPE_LABEL[d.type]].join(' ').toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (sort === 'traffic' ? (traffic(b) ?? -1) - (traffic(a) ?? -1) : sort === 'time' ? (a.router?.connectedSec ?? Infinity) - (b.router?.connectedSec ?? Infinity) : sort === 'signal' ? (a.router?.rssi ?? 0) - (b.router?.rssi ?? 0) : 0) || ipNum(a) - ipNum(b));
  const range = net?.ip && net.prefix ? scanRange(net.ip, net.prefix) : undefined;
  const byIp = new Map(devices.map((d) => [d.ip, d]));
  const current = devices.find((d) => tagKey(d) === open || d.ip === open);
  const chips: [Filter, string][] = [['online', 'Online'], ['review', 'Not recognised'], ['blocked', 'Blocked'], ['wifi', 'On Wi-Fi'], ['offline', 'Offline']];

  return <>
    <section className="card">
      <div className="head"><div><h2>{progress ? progress.phase : job.scannedAt ? `${sets.online.length} devices online` : 'Scan this network'}</h2>
        <p className="muted small">{progress ? `${progress.done} of ${progress.total} checked` : job.scannedAt ? `Scanned ${when(job.scannedAt)}` : range ? `${range.hosts.length} addresses in ${net!.ip!.split('.').slice(0, 3).join('.')}.x` : 'Join the customer\'s Wi-Fi to start.'}</p></div>
        {progress ? <button className="btn" onClick={stopScan}>Stop</button> : <button className="btn hi" disabled={!range} onClick={() => task.run(startScan)}>{job.scannedAt ? 'Scan again' : 'Scan'}</button>}</div>
      {progress && <div className="bar"><i style={{ width: `${(100 * progress.done) / progress.total}%` }} /></div>}
      {range && range.hosts.length <= 254 && <>
        <div className="matrix" role="group" aria-label="Every address in this subnet">{range.hosts.map((ip) => {
          const d = byIp.get(ip);
          const cls = d?.router?.blocked ? 'blocked' : d?.isGateway ? 'gw' : d?.isSelf ? 'me' : d?.online ? (isNew.has(tagKey(d)) ? 'new' : 'up') : progress && !progress.cells.has(ip) ? 'wait' : '';
          return d ? <button key={ip} className={`cell ${cls}`} title={`${ip} ${name(d)}`} aria-label={`${ip} ${name(d)}`} onClick={() => setOpen(d.ip)} /> : <span key={ip} className={`cell ${cls}`} title={`${ip} free`} />;
        })}</div>
        <div className="legend"><span><i style={{ background: 'var(--ink)' }} />In use</span><span><i style={{ background: 'var(--hi)', boxShadow: 'inset 0 0 0 1px var(--ink)' }} />Router</span><span><i style={{ background: 'var(--down)' }} />This phone</span>{isNew.size > 0 && <span><i style={{ background: 'var(--warn)' }} />New</span>}{sets.blocked.length > 0 && <span><i style={{ background: 'var(--bad)' }} />Blocked</span>}<span><i style={{ background: 'var(--cell)' }} />Free</span></div>
      </>}
      {narrowed && <div className="note small">This is a large network, so only the 254 addresses around this phone were scanned.</div>}
      <ErrorNote>{task.error}</ErrorNote>
    </section>
    {devices.length > 0 && !session && !progress && <div className="note warn">MAC addresses, connection time, traffic and blocking come from the router. <button className="link" onClick={() => go('router')}>Connect to the router</button></div>}
    {devices.length > 0 && <>
      <div className="chips" role="group" aria-label="Filter">{chips.map(([id, label]) => <button key={id} className="chip" aria-pressed={filter === id} onClick={() => setFilter(id)}>{label} <span className="num">{sets[id].length}</span></button>)}</div>
      <div className="two" style={{ gridTemplateColumns: '1fr 150px' }}>
        <input className="search" type="search" placeholder="Find a device" aria-label="Search devices" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="f"><select aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as Sort)}><option value="ip">By IP</option><option value="traffic">Most traffic</option><option value="time">Newest first</option><option value="signal">Weakest signal</option></select></label>
      </div>
      <div className="list">{shown.map((d) => {
        const t = d.mac ? rates.get(d.mac) : undefined, c = d.router;
        return <button key={tagKey(d)} className={`dev ${d.online ? '' : 'off'}`} onClick={() => setOpen(tagKey(d))}>
          <DeviceIcon t={d.type} /><strong>{name(d)}</strong>
          <span className="r">{c?.blocked ? <span className="tag bad">Blocked</span> : d.isGateway ? <span className="tag">Router</span> : d.isSelf ? <span className="tag">This phone</span> : isNew.has(tagKey(d)) ? <span className="tag warn">New</span> : <span className="num">{c?.connectedSec !== undefined ? duration(c.connectedSec) : ''}</span>}</span>
          <span className="sub mono">{d.ip || 'no address'}{d.mac ? `  ${d.mac}` : ''}</span>
          <span className="sub num">{[trust(d) === 'known' ? 'Known' : undefined, d.vendor ?? (d.type !== 'unknown' ? TYPE_LABEL[d.type] : undefined), c?.band, c?.rssi && `${c.rssi} dBm`, t && t.down + t.up > 0 && `↓ ${rate(t.down)}`].filter(Boolean).slice(0, 5).join(', ') || 'Maker not known yet'}</span>
        </button>;
      })}{!shown.length && <p className="note" style={{ borderRadius: 0 }}>{q ? 'Nothing matches that search.' : filter === 'review' ? 'Every online device is marked as known.' : filter === 'wifi' && !session ? 'Connect to the router to see which devices use Wi-Fi.' : 'No devices here.'}</p>}</div>
    </>}
    {current && <DeviceSheet d={current} title={name(current)} onClose={() => setOpen(undefined)} />}
  </>;
}

function DeviceSheet({ d, title, onClose }: { d: Device; title: string; onClose(): void }) {
  const { job, setTag, session, rates, net, native, block, go, log, toast } = useApp();
  const tag = job.tags[tagKey(d)] ?? {}, c = d.router, r = d.mac ? rates.get(d.mac) : undefined;
  const [confirm, setConfirm] = useState(false);
  const task = useTask();
  const refusal = blockRefusal(d, net);
  const rows: [string, React.ReactNode][] = [
    ['IP address', <span className="mono">{d.ip || 'none right now'}</span>],
    ['MAC address', d.mac ? <span className="mono">{d.mac}</span> : session ? 'Not known to the router' : 'Connect to the router to see it'],
    ['Connected for', c?.connectedSec !== undefined ? duration(c.connectedSec) : session ? (c?.blocked && !c.online ? 'Not connected' : d.online ? 'Not reported by this router' : 'Offline') : `Seen since ${when(d.firstSeen)}`],
    ['Maker', d.randomMac ? 'Hidden by a private MAC address' : d.vendor ?? 'Unknown'], ['Type', TYPE_LABEL[d.type]], ...(d.model ? [['Model', d.model] as [string, string]] : []),
    ...(c ? [['Connection', c.wired ? 'Cable' : c.wired === false ? [c.ssid, c.band].filter(Boolean).join(', ') || 'Wi-Fi' : c.online || !c.blocked ? (d.online ? 'Cable, or another access point' : '–') : 'Dropped from Wi-Fi'] as [string, string]] : []),
    ...(c?.rssi ? [['Signal', <span className={signalGrade(c.rssi).severity}>{signalGrade(c.rssi).label}, {c.rssi} dBm</span>] as [string, React.ReactNode]] : []),
    ...(r ? [['Traffic now', `↓ ${rate(r.down)}  ↑ ${rate(r.up)}`] as [string, string]] : []), ...(c?.down !== undefined ? [['This session', `↓ ${bytes(c.down)}  ↑ ${bytes(c.up)}`] as [string, string]] : []),
    ...(d.openPorts.length ? [['Open ports', d.openPorts.map((p) => `${p} ${PORTS[p]?.name ?? ''}`.trim()).join(', ')] as [string, string]] : []), ...(d.nameSource ? [['Name from', d.nameSource] as [string, string]] : []),
  ];
  return <Sheet title={title} onClose={onClose}>
    {c?.blocked && <div className="note bad">Blocked on the router.</div>}
    {d.randomMac && !d.isSelf && <div className="note warn small">This device uses a private MAC address, as most phones do. It can come back with a different one, so change the Wi-Fi password if you need to keep it out for good.</div>}
    <section className="card"><dl className="kv">{rows.map(([k, v]) => <Row key={k} k={k} v={v} />)}</dl></section>
    <section className="card">
      <div className="row">{(['known', 'unknown'] as const).map((t) => <button key={t} className="chip" aria-pressed={tag.trust === t} onClick={() => setTag(d, { ...tag, trust: tag.trust === t ? undefined : t })}>{t === 'known' ? 'Customer knows it' : 'Not recognised'}</button>)}</div>
      <label className="f">Label<input value={tag.label ?? ''} placeholder={d.name ?? 'For example, Maya\'s phone'} maxLength={60} onChange={(e) => setTag(d, { ...tag, label: e.target.value || undefined })} /></label>
      <label className="f">Note<input value={tag.note ?? ''} maxLength={200} onChange={(e) => setTag(d, { ...tag, note: e.target.value || undefined })} /></label>
    </section>
    <ErrorNote>{task.error}</ErrorNote>
    <div className="row">
      <button className="btn" onClick={() => go('tools', 'ping', d.ip)} disabled={!d.ip}>Ping</button><button className="btn" onClick={() => go('tools', 'ports', d.ip)} disabled={!d.ip}>Scan ports</button>
      {d.openPorts.some((p) => p === 80 || p === 443) && <button className="btn" onClick={() => native.openUrl(`${d.openPorts.includes(443) && !d.openPorts.includes(80) ? 'https' : 'http'}://${d.ip}/`)}>Open web page</button>}
      {d.mac && net?.ip && !d.isSelf && <button className="btn" onClick={() => task.run(async () => { await wake(native, d.mac!, subnetOf(net.ip!, net.prefix!).broadcast); toast('Wake-up packet sent'); })}>Wake</button>}
      {session?.kick && c?.wired === false && c.online && !refusal && <button className="btn" disabled={task.busy} onClick={() => task.run(async () => { await session.kick!(d.mac!); log(`Disconnected ${title} (${d.mac}) from Wi-Fi.`); toast('Disconnected. It may rejoin in a moment.'); })}>Disconnect</button>}
    </div>
    {session ? (c?.blocked ? <button className="btn hi wide" disabled={task.busy} onClick={() => task.run(() => block(d, false))}>{task.busy ? 'Checking with the router…' : 'Unblock'}</button>
      : <><button className="btn danger wide" disabled={!!refusal || task.busy} onClick={() => setConfirm(true)}>{task.busy ? 'Checking with the router…' : 'Block this device'}</button>{refusal && <p className="muted small">{refusal}</p>}</>)
      : !d.isGateway && !d.isSelf && <button className="btn hi wide" onClick={() => go('router')}>Connect to the router to block</button>}
    {confirm && session && <Sheet ask title={`Block ${title}?`} onClose={() => setConfirm(false)}>
      <p>{session.caps.blockEffect}</p><p className="mono">{d.ip} {d.mac}</p><p className="muted small">You can unblock it here at any time.</p>
      <div className="row"><button className="btn danger" onClick={() => { setConfirm(false); void task.run(() => block(d, true)); }}>Block</button><button className="btn" onClick={() => setConfirm(false)}>Cancel</button></div>
    </Sheet>}
  </Sheet>;
}
const Row = ({ k, v }: { k: string; v: React.ReactNode }) => <><dt>{k}</dt><dd>{v}</dd></>;
