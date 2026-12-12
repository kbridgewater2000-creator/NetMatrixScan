import { useEffect, useState } from 'react';
import { BRANDS, CertificateError, MANUAL_GUIDES, detectBrand, type Brand, type RouterInfo, type Target } from '../routers';
import { tagKey } from '../core/store';
import { clock, duration, rate } from '../core/format';
import { ErrorNote, LineChart, Sheet, useTask } from './bits';
import { useApp } from './app';

export function RouterScreen({ onSave }: { onSave(): void }) { return useApp().session ? <Connected onSave={onSave} /> : <SignIn />; }

function SignIn() {
  const { native, net, job, signIn, updateJob } = useApp();
  const saved = job.router;
  const [brand, setBrand] = useState<Brand>((saved?.brand as Brand) ?? 'openwrt'), [host, setHost] = useState(saved?.host ?? net?.gateway ?? ''), [port, setPort] = useState(saved?.port ? String(saved.port) : '');
  const [https, setHttps] = useState(saved?.https ?? BRANDS.openwrt.https), [user, setUser] = useState(saved?.username ?? BRANDS.openwrt.defaultUser), [pass, setPass] = useState(''), [keep, setKeep] = useState(false);
  const [found, setFound] = useState<string>(), [cert, setCert] = useState<CertificateError>();
  const task = useTask(), key = `router:${job.id}`;
  const pick = (b: Brand) => { setBrand(b); setUser(BRANDS[b].defaultUser); setHttps(BRANDS[b].https); setPort(''); };
  useEffect(() => {
    let live = true;
    void native.secretGet(key).then((p) => { if (live && p) { setPass(p); setKeep(true); } });
    if (!saved && net?.gateway) { setHost(net.gateway); setFound('Identifying the router…'); void detectBrand(native, net.gateway).then((r) => { if (!live) return; if (r.brand) { pick(r.brand); if (r.https !== undefined) setHttps(r.https); if (r.port) setPort(String(r.port)); } setFound(r.brand ? `Looks like ${BRANDS[r.brand].label}.` : `Not a make this app can sign in to${r.hint ? ` ("${r.hint}")` : ''}. Use the manual steps below.`); }); }
    return () => { live = false; };
  }, [net?.gateway]); // eslint-disable-line
  const attempt = (pin?: string) => task.run(async () => {
    const h = host.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (!/^[\w.-]+$/.test(h)) throw new Error('Enter the router\'s address without a port, for example 192.168.1.1');
    const t: Target = { brand, host: h, port: Number(port) || undefined, https, username: user.trim(), password: pass, pin: pin ?? (saved?.host === h ? saved.pin : undefined) };
    try { await signIn(t); await (keep ? native.secretSet(key, pass) : native.secretDelete(key)); } catch (e) { if (e instanceof CertificateError) { setCert(e); return; } throw e; }
  });
  return <>
    <form className="card" onSubmit={(e) => { e.preventDefault(); void attempt(); }}>
      <h2>Sign in to the router</h2>{found && <p className="muted" role="status">{found}</p>}
      <label className="f">Make<select value={brand} onChange={(e) => pick(e.target.value as Brand)}>{Object.entries(BRANDS).map(([id, b]) => <option key={id} value={id}>{b.label}</option>)}</select><small>{BRANDS[brand].needs}</small></label>
      <div className="two"><label className="f">Address<input value={host} required autoCapitalize="none" spellCheck={false} onChange={(e) => setHost(e.target.value)} /></label><label className="f">Port<input value={port} inputMode="numeric" placeholder="auto" onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} /></label></div>
      <label className="f">User name<input value={user} autoCapitalize="none" spellCheck={false} autoComplete="off" onChange={(e) => setUser(e.target.value)} /></label>
      <label className="f">Password<input type="password" value={pass} autoComplete="off" onChange={(e) => setPass(e.target.value)} />{native.kind === 'demo' && <small>The demo router's password is "demo".</small>}</label>
      <label className="c"><input type="checkbox" checked={https} onChange={(e) => setHttps(e.target.checked)} /><span>Use HTTPS{!https && brand !== 'fritz' && <span className="warn small"><br />Without it, the password crosses the customer's network unencrypted.</span>}</span></label>
      {native.kind === 'android' && <label className="c"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /><span>Remember the password for this job, encrypted on this phone</span></label>}
      <ErrorNote>{task.error}</ErrorNote>
      <button className="btn hi wide" disabled={task.busy}>{task.busy ? 'Connecting…' : 'Connect'}</button>
    </form>
    <h2 className="sec">Other routers, step by step</h2>
    <div className="list">{MANUAL_GUIDES.map((g) => <details key={g.brand} className="guide"><summary><strong>{g.brand}</strong></summary><p className="muted small">{g.where}</p><ol>{g.steps.map((s) => <li key={s}>{s}</li>)}</ol></details>)}</div>
    {net?.gateway && <button className="btn" onClick={() => native.openUrl(`http://${net.gateway}/`)}>Open the router's web page</button>}
    {cert && <Sheet ask title={cert.changed ? 'The router\'s certificate changed' : 'Trust this router?'} onClose={() => setCert(undefined)}>
      {cert.changed ? <div className="note bad">Expected after a factory reset or firmware update. Otherwise something may be posing as the router, so check before you continue.</div> : <p>{cert.hint} Your password has not been sent yet.</p>}
      <p className="small muted">Certificate fingerprint</p><p className="mono">{cert.sha256.toUpperCase().match(/.{4}/g)?.join(' ')}</p>
      <div className="row"><button className="btn hi" onClick={() => { const pin = cert.sha256; setCert(undefined); updateJob((j) => (j.router ? { ...j, router: { ...j.router, pin } } : j)); void attempt(pin); }}>Trust and connect</button><button className="btn" onClick={() => setCert(undefined)}>Cancel</button></div>
    </Sheet>}
  </>;
}

function Connected({ onSave }: { onSave(): void }) {
  const { session, signOut, devices, job, rates, traffic, routerError, block, go, log, toast, native } = useApp();
  const s = session!;
  const [info, setInfo] = useState<RouterInfo>(), [lines, setLines] = useState<string[]>(), [reboot, setReboot] = useState(false);
  const task = useTask();
  useEffect(() => { let live = true; const read = () => s.info().then((i) => live && setInfo(i)).catch((e) => live && task.setError(e.message)); void read(); const t = setInterval(() => { if (!document.hidden) void read(); }, 15000); return () => { live = false; clearInterval(t); }; }, [s]); // eslint-disable-line
  const blocked = devices.filter((d) => d.router?.blocked), name = (d: (typeof devices)[number]) => job.tags[tagKey(d)]?.label ?? d.name ?? d.mac ?? d.ip;
  const top = devices.filter((d) => d.mac && rates.has(d.mac)).map((d) => ({ d, r: rates.get(d.mac!)! })).sort((a, b) => b.r.down + b.r.up - a.r.down - a.r.up).slice(0, 5);
  return <>
    {routerError && <ErrorNote>Lost contact with the router: {routerError}. Still trying.</ErrorNote>}
    <section className="card"><div className="head"><h2>{info?.model ?? BRANDS[s.brand].label}</h2><button className="btn" onClick={() => { onSave(); void signOut(); }}>Sign out</button></div>
      {info && <><dl className="kv"><dt>Internet</dt><dd className={info.wanUp === false ? 'bad' : ''}>{info.wanUp === undefined ? '–' : info.wanUp ? 'Connected' : 'Down'}</dd><dt>Internet address</dt><dd className="mono">{info.wanIp ?? '–'}</dd><dt>Running for</dt><dd>{duration(info.uptime)}</dd><dt>Firmware</dt><dd>{info.firmware ?? '–'}</dd>{info.cpuPct !== undefined && <><dt>Load</dt><dd className="num">{info.cpuPct}%{info.memPct !== undefined && `, memory ${info.memPct}%`}</dd></>}</dl>{info.notes?.map((n) => <p key={n} className="small muted">{n}</p>)}</>}
    </section>
    <ErrorNote>{task.error}</ErrorNote>
    {s.caps.traffic ? <section className="card"><h2>Traffic now</h2>{traffic.length > 0 ? <LineChart series={[{ name: 'Download', color: 'var(--down)', values: traffic.map((x) => x.down) }, { name: 'Upload', color: 'var(--up)', values: traffic.map((x) => x.up) }]} format={(v) => rate(v)} label={(i) => (traffic[i] ? clock(traffic[i].at) : '')} /> : <p className="muted">Measuring…</p>}
      {top.length > 0 && <table><tbody><tr><th>Busiest devices</th><th>Down</th><th>Up</th></tr>{top.map(({ d, r }) => <tr key={d.mac}><td>{name(d)}</td><td className="num">{rate(r.down)}</td><td className="num">{rate(r.up)}</td></tr>)}</tbody></table>}
      <p className="small muted">{s.brand === 'unifi' ? 'Totals cover every client UniFi reports.' : 'Counts Wi-Fi devices. Cabled devices are not metered one by one.'}</p></section>
      : <div className="note">This router does not report traffic for each device. <button className="link" onClick={() => go('tools', 'upnp')}>See total internet traffic</button></div>}
    <section className="card"><h2>Blocked devices</h2><p className="muted small">{s.caps.blockEffect}</p>
      {blocked.length ? <table><tbody>{blocked.map((d) => <tr key={tagKey(d)}><td><strong>{name(d)}</strong><div className="mono muted">{d.mac}</div></td><td style={{ textAlign: 'right' }}><button className="btn" disabled={task.busy} onClick={() => task.run(() => block(d, false))}>Unblock</button></td></tr>)}</tbody></table> : <p>None. <button className="link" onClick={() => go('devices')}>Choose a device to block</button></p>}</section>
    <div className="row">{s.logs && <button className="btn" disabled={task.busy} onClick={() => task.run(async () => setLines(await s.logs!()))}>Read the router log</button>}<button className="btn" onClick={() => native.openUrl(`${job.router?.https ? 'https' : 'http'}://${job.router?.host}/`)}>Open admin page</button>{s.reboot && <button className="btn" onClick={() => setReboot(true)}>Restart router</button>}</div>
    {lines && <Sheet title="Router log" onClose={() => setLines(undefined)}><pre style={{ maxHeight: '65dvh' }}>{lines.join('\n') || 'The log is empty.'}</pre></Sheet>}
    {reboot && <Sheet ask title="Restart the router?" onClose={() => setReboot(false)}><p>Everyone on this network loses their connection for two to five minutes. Check with the customer first.</p><div className="row"><button className="btn danger" onClick={() => { setReboot(false); void task.run(async () => { await s.reboot!(); log('Restarted the router.'); toast('The router is restarting'); await signOut(); }); }}>Restart now</button><button className="btn" onClick={() => setReboot(false)}>Cancel</button></div></Sheet>}
  </>;
}
