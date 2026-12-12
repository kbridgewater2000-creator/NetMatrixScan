import type { Native, NetInfo, WifiAp } from '../native/types';
import type { Device, Finding, Severity } from './types';
import { sleep } from './bytes';
import { isCgnat, isLinkLocal, isPrivate } from './ip';
import { PORTS } from './identify';
import { lookup } from '../proto/dns';
import { Igd } from '../proto/upnp';

export interface PingStats { host: string; sent: number; received: number; loss: number; min?: number; avg?: number; max?: number; jitter?: number; series: (number | null)[] }
export function pingStats(host: string, series: (number | null)[]): PingStats {
  const ok = series.filter((x): x is number => x !== null);
  const avg = ok.length ? ok.reduce((a, b) => a + b, 0) / ok.length : undefined;
  const steps = ok.slice(1).map((x, i) => Math.abs(x - ok[i]));
  return {
    host, series, sent: series.length, received: ok.length, loss: series.length ? (100 * (series.length - ok.length)) / series.length : 0, avg,
    min: ok.length ? Math.min(...ok) : undefined, max: ok.length ? Math.max(...ok) : undefined,
    jitter: steps.length ? steps.reduce((a, b) => a + b, 0) / steps.length : undefined,
  };
}
export async function burst(native: Native, host: string, count: number, gapMs = 120): Promise<PingStats> {
  const series: (number | null)[] = Array(count).fill(null);
  const runs: Promise<void>[] = [];
  for (let i = 0; i < count; i++) {
    runs.push(native.ping({ host, timeoutMs: 2000 }).then((r) => { series[i] = r.ok ? r.ms ?? null : null; }));
    if (i < count - 1) await sleep(gapMs);
  }
  await Promise.all(runs);
  return pingStats(host, series);
}

export interface Hop { ttl: number; ip?: string; ms?: number; reached: boolean }
export async function traceroute(native: Native, host: string, maxHops = 24, onHop?: (hops: Hop[]) => void): Promise<Hop[]> {
  const hops: Hop[] = [];
  for (let start = 1; start <= maxHops; start += 4) {
    const batch = await Promise.all([0, 1, 2, 3].map(async (i): Promise<Hop> => {
      const ttl = start + i;
      let r = await native.ping({ host, ttl, timeoutMs: 1800 });
      if (!r.ok && !r.ttlExceeded) r = await native.ping({ host, ttl, timeoutMs: 1800 });
      return { ttl, ip: r.from, ms: r.ms, reached: r.ok };
    }));
    for (const h of batch) { hops.push(h); if (h.reached) { onHop?.([...hops]); return hops; } }
    onHop?.([...hops]);
    if (hops.length >= 8 && hops.slice(-8).every((h) => !h.ip)) break;
  }
  return hops;
}

/** Largest unfragmented packet to the host (IP MTU), by binary search. */
export async function pathMtu(native: Native, host: string): Promise<number | undefined> {
  const fits = async (size: number) => {
    for (let i = 0; i < 2; i++) { const r = await native.ping({ host, size, dontFragment: true, timeoutMs: 1500 }); if (r.ok) return true; if (r.tooBig) return false; }
    return false;
  };
  if (await fits(1472)) return 1500;
  if (!(await fits(1200))) return undefined;
  let lo = 1200, hi = 1472;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (await fits(mid)) lo = mid; else hi = mid; }
  return lo + 28;
}

// ---- Wi-Fi ----
export const channelOf = (freq: number): number => freq === 2484 ? 14 : freq < 2500 ? (freq - 2407) / 5 : freq >= 5955 ? (freq - 5950) / 5 : (freq - 5000) / 5;
export const bandOf = (freq: number): '2.4 GHz' | '5 GHz' | '6 GHz' => (freq < 3000 ? '2.4 GHz' : freq >= 5945 ? '6 GHz' : '5 GHz');
export const signalGrade = (rssi: number): { label: string; severity: Severity } =>
  rssi >= -60 ? { label: 'Strong', severity: 'ok' } : rssi >= -67 ? { label: 'Good', severity: 'ok' } : rssi >= -75 ? { label: 'Weak', severity: 'warn' } : { label: 'Very weak', severity: 'bad' };

export interface ChannelScore { channel: number; networks: number; load: number }
/** Interference per candidate channel: each overlapping network counts by its received power and overlap. */
export function channelScores(aps: WifiAp[], band: '2.4 GHz' | '5 GHz'): ChannelScore[] {
  const candidates = band === '2.4 GHz' ? [1, 6, 11] : [36, 40, 44, 48, 149, 153, 157, 161];
  const near = aps.filter((a) => bandOf(a.freq) === band);
  return candidates.map((channel) => {
    let load = 0, networks = 0;
    for (const a of near) {
      const half = band === '2.4 GHz' ? 5 : Math.max(2, (a.width ?? 20) / 10);
      const overlap = Math.max(0, 1 - Math.abs(channelOf(a.freq) - channel) / half);
      if (overlap > 0) { networks++; load += overlap * Math.max(0, a.rssi + 95); }
    }
    return { channel, networks, load: Math.round(load) };
  });
}
export const bestChannel = (s: ChannelScore[]) => [...s].sort((a, b) => a.load - b.load)[0];

// ---- Health check ----
export interface HealthReport { at: number; findings: Finding[]; verdict: { severity: Severity; title: string; detail: string } }
const f1 = (n?: number) => (n === undefined ? '–' : n < 10 ? n.toFixed(1) : String(Math.round(n)));
const summary = (s: PingStats) => `${s.received}/${s.sent} replies, ${f1(s.avg)} ms average, ${f1(s.jitter)} ms jitter`;

export async function healthCheck(native: Native, onFinding?: (f: Finding) => void, onStep?: (s: string) => void): Promise<HealthReport> {
  const findings: Finding[] = [];
  const add = (f: Finding) => { findings.push(f); onFinding?.(f); };
  const net = await native.netInfo();

  onStep?.('Checking the connection');
  if (!net.connected || !net.ip) {
    add({ id: 'ip', title: 'Not connected to a network', severity: 'bad', evidence: 'This phone has no local IP address.', fix: ['Join the customer\'s Wi-Fi and run the check again.', 'If it will not join, forget the network and re-enter the password.', 'If several devices cannot join, restart the router and check that its Wi-Fi light is on.'] });
    return finish(findings);
  }
  if (net.transport === 'wifi') {
    if (net.rssi !== undefined) {
      const g = signalGrade(net.rssi);
      add({ id: 'signal', title: `${g.label} Wi-Fi signal here`, severity: g.severity, evidence: `${net.rssi} dBm${net.freq ? ` on channel ${channelOf(net.freq)} (${bandOf(net.freq)})` : ''}${net.linkSpeed ? `, ${net.linkSpeed} Mbps link` : ''}`, fix: g.severity === 'ok' ? undefined : ['Repeat the test next to the router. If it is strong there, this is a coverage problem, not the internet line.', 'Move the router into the open, away from metal, mirrors, TVs and microwaves.', 'Add a wired access point, or a mesh node halfway to the weak spot.'] });
      if (net.freq && bandOf(net.freq) === '2.4 GHz' && net.rssi > -60) add({ id: 'band', title: 'Connected on 2.4 GHz despite a strong signal', severity: 'info', evidence: 'The 5 GHz band is usually several times faster this close to the router.', fix: ['Check that 5 GHz is turned on in the router.', 'Turn on band steering, or give 5 GHz its own name and join it.'] });
    } else if (net.needsLocation) add({ id: 'signal', title: 'Wi-Fi signal not checked', severity: 'info', evidence: 'Android hides Wi-Fi details until location permission is granted and location is on.' });
  }
  if (net.vpnActive) add({ id: 'vpn', title: 'A VPN is on', severity: 'warn', evidence: 'Traffic from this phone goes through a VPN, which skews every internet test.', fix: ['Turn the VPN off on this phone and run the check again.'] });
  if (isLinkLocal(net.ip)) {
    add({ id: 'ip', title: 'The router is not handing out addresses', severity: 'bad', evidence: `This phone gave itself ${net.ip}, which means DHCP did not answer.`, fix: ['Check that DHCP is on in the router.', 'Check whether the address pool is full, and shorten the lease time or widen the pool.', 'Look for a loose cable or failed switch between here and the router.', 'Restart the router.'] });
    return finish(findings);
  }
  if (!net.gateway) { add({ id: 'ip', title: 'No default gateway', severity: 'bad', evidence: `${net.ip} was assigned without a router address.`, fix: ['Check the DHCP settings on the router.', 'Remove any static IP set on this device.'] }); return finish(findings); }
  add({ id: 'ip', title: 'IP address assigned', severity: 'ok', evidence: `${net.ip}/${net.prefix}, router ${net.gateway}` });

  onStep?.('Testing the path to the router and the internet');
  const [gw, wanA, wanB] = await Promise.all([burst(native, net.gateway, 20), burst(native, '1.1.1.1', 15, 160), burst(native, '8.8.8.8', 15, 160)]);
  const wan = wanA.received >= wanB.received ? wanA : wanB;
  const lanBad = gw.received > 0 && (gw.loss > 5 || (gw.avg ?? 0) > 60);
  const lanWarn = gw.received > 0 && (gw.loss > 0 || (gw.avg ?? 0) > 20 || (gw.jitter ?? 0) > 15);
  if (gw.received === 0) {
    const web = await Promise.all([80, 443, 53].map((port) => native.tcp({ host: net.gateway!, port, timeoutMs: 1500 })));
    const up = web.some((t) => t.open || t.refused) || wan.received > 0;
    add({ id: 'gateway', title: up ? 'Router ignores ping' : 'Router is not responding', severity: up ? 'info' : 'bad', evidence: up ? 'It answers other traffic, so ping is probably turned off in its firewall.' : `No reply from ${net.gateway} to ping or its admin ports.`, fix: up ? undefined : ['Power-cycle the router: off for 30 seconds, then on.', 'Connect by cable. If that works, the fault is in the router\'s Wi-Fi.', 'Check the power supply and for overheating.'] });
  } else {
    add({ id: 'gateway', title: lanBad ? 'Poor connection to the router' : lanWarn ? 'Unsteady connection to the router' : 'Clean connection to the router', severity: lanBad ? 'bad' : lanWarn ? 'warn' : 'ok', evidence: summary(gw), fix: lanBad || lanWarn ? ['Run this again beside the router. If it clears up, the problem is Wi-Fi range or interference.', 'Run the Wi-Fi channel tool and move to a quieter channel.', 'Look for a device saturating the network in the device list.', 'If it is still poor over cable, replace the cable, then suspect the router.'] : undefined });
  }
  if (wan.received === 0) {
    const t = await native.tcp({ host: '1.1.1.1', port: 443, timeoutMs: 2500 });
    add(t.open ? { id: 'internet', title: 'Internet reachable, ping blocked', severity: 'info', evidence: 'Web traffic passes but ping replies are filtered.' }
      : { id: 'internet', title: 'No internet past the router', severity: 'bad', evidence: 'No reply from 1.1.1.1 or 8.8.8.8, though the local network is up.', fix: ['Check the modem or fibre box for a red or missing internet light.', 'Restart the modem first. Wait for it to come online, then restart the router.', 'Check the router\'s WAN page: no WAN address means a cabling, login or provider fault.', 'Check for a provider outage or a suspended account, then open a ticket with this report.'] });
  } else {
    const bad = wan.loss > 5 || (wan.avg ?? 0) > 150, warn = wan.loss > 0 || (wan.avg ?? 0) > 70 || (wan.jitter ?? 0) > 25;
    add({ id: 'internet', title: bad ? 'Poor internet connection' : warn ? 'Internet connection is unsteady' : 'Internet connection is clean', severity: bad ? 'bad' : warn ? 'warn' : 'ok', evidence: `${summary(wan)} to ${wan.host}`, fix: bad || warn ? ['Compare with the router result above. If the router is clean, the fault is on the line or at the provider.', 'Check the modem\'s signal levels and error counters.', 'Run the outage monitor for a few minutes and attach its log to the provider ticket.'] : undefined });
  }

  onStep?.('Testing DNS');
  const servers = [...new Set([...net.dns.filter((d) => d.includes('.')), net.gateway])].slice(0, 3);
  const time = async (s: string) => { const rs = await Promise.all(['www.google.com', 'www.wikipedia.org', 'www.cloudflare.com'].map((n) => lookup(native, s, n))); const ok = rs.filter((r) => r.ok); return { s, ok: ok.length, ms: ok.length ? ok.reduce((a, r) => a + r.ms!, 0) / ok.length : undefined }; };
  const [own, pub, bogus] = await Promise.all([Promise.all(servers.map(time)), time('1.1.1.1'), lookup(native, servers[0], `nms-${Math.random().toString(36).slice(2, 10)}.com`)]);
  const primary = own[0];
  const dnsText = [...own, pub].map((d) => `${d.s}: ${d.ms === undefined ? 'no answer' : `${Math.round(d.ms)} ms`}`).join(', ');
  if (!primary.ok) add({ id: 'dns', title: 'DNS is not answering', severity: pub.ok || own.some((o) => o.ok) ? 'bad' : 'warn', evidence: dnsText, fix: ['Set the router\'s DNS servers to 1.1.1.1 and 8.8.8.8, then reconnect devices.', 'If the router itself relays DNS, restart it.', 'Check that no filter or ad blocker on the network is offline.'] });
  else if (primary.ms! > 150 && (pub.ms ?? 999) < primary.ms! / 2) add({ id: 'dns', title: 'DNS is slow', severity: 'warn', evidence: dnsText, fix: ['Change the router\'s DNS to a faster public resolver.'] });
  else add({ id: 'dns', title: 'DNS is working', severity: 'ok', evidence: dnsText });
  if (bogus.ok && bogus.records.some((r) => r.type === 'A')) add({ id: 'dns-hijack', title: 'DNS answers for names that do not exist', severity: 'warn', evidence: `${servers[0]} returned ${bogus.records.find((r) => r.type === 'A')!.data} for a made-up domain.`, fix: ['Some providers do this for search pages. Otherwise check the router\'s DNS settings for tampering.', 'Set DNS to a resolver you trust and change the router\'s admin password.'] });

  onStep?.('Checking for a sign-in page, NAT and MTU');
  const [portal, hops, mtu, v6] = await Promise.all([
    native.http({ url: 'http://connectivitycheck.gstatic.com/generate_204', timeoutMs: 5000 }).catch(() => undefined),
    Promise.all([2, 3].map((ttl) => native.ping({ host: '1.1.1.1', ttl, timeoutMs: 1800 }))),
    wan.received ? pathMtu(native, '1.1.1.1') : undefined,
    net.ipv6.some((a) => /^[23]/.test(a)) ? native.tcp({ host: '2606:4700:4700::1111', port: 443, timeoutMs: 2500 }) : undefined,
  ]);
  if (portal && portal.status !== 204) add({ id: 'portal', title: 'A sign-in page is intercepting web traffic', severity: 'warn', evidence: `The connectivity test returned HTTP ${portal.status} instead of 204.`, fix: ['Open a browser on the device and complete the sign-in page.', 'On a home connection this can mean the account is suspended or the modem needs activation.'] });
  const igd = await Igd.find(native, net.gateway).catch(() => undefined);
  const wanStatus = await igd?.status();
  const second = hops.map((h) => (h.ttlExceeded ? h.from : undefined)).find((ip) => ip && ip !== net.gateway);
  const outer = wanStatus?.wanIp ?? second;
  if (outer && isPrivate(outer)) add({ id: 'nat', title: 'Two routers in a row (double NAT)', severity: 'warn', evidence: wanStatus?.wanIp ? `The router's internet address is ${outer}, a private address.` : `The next hop after the router is ${outer}, a private address. Some providers also do this inside their network.`, fix: ['Put the provider\'s modem-router into bridge mode, or', 'set the customer\'s own router to access-point mode.', 'Until then, expect trouble with port forwarding, game consoles, VPNs and some cameras.'] });
  else if (outer && isCgnat(outer)) add({ id: 'nat', title: 'Provider shares one address between customers (CGNAT)', severity: 'info', evidence: `The upstream address ${outer} is in the carrier-grade NAT range.`, fix: ['Port forwarding cannot work. Ask the provider for a public IP, or use IPv6 or a relay VPN.'] });
  else if (outer) add({ id: 'nat', title: 'Single NAT', severity: 'ok', evidence: wanStatus?.wanIp ? 'The router has its own public address.' : 'The hop after the router is already public.' });
  if (mtu !== undefined) add({ id: 'mtu', title: mtu < 1400 ? 'Unusually small MTU' : 'MTU is normal', severity: mtu < 1400 ? 'warn' : 'ok', evidence: `Largest unfragmented packet: ${mtu} bytes${mtu === 1492 ? ' (typical for PPPoE)' : ''}`, fix: mtu < 1400 ? [`Set the router's WAN MTU to ${mtu}, or turn on MSS clamping.`, 'Symptoms are sites that half-load and VPNs that connect but pass no traffic.'] : undefined });
  if (v6) add(v6.open ? { id: 'ipv6', title: 'IPv6 works', severity: 'ok', evidence: 'Reached a public IPv6 address.' } : { id: 'ipv6', title: 'IPv6 is assigned but broken', severity: 'warn', evidence: 'Devices get an IPv6 address but cannot reach the internet with it, which causes long pauses.', fix: ['Restart the router so it renews its IPv6 prefix.', 'If the provider has no working IPv6, turn it off in the router.'] });
  const mappings = (await igd?.portMappings()) ?? [];
  if (mappings.length) add({ id: 'upnp', title: `${mappings.length} port${mappings.length > 1 ? 's' : ''} opened automatically by UPnP`, severity: mappings.some((m) => PORTS[Number(m.internal)]?.risk) ? 'warn' : 'info', evidence: mappings.slice(0, 5).map((m) => `${m.proto} ${m.external} → ${m.client}:${m.internal}${m.description ? ` (${m.description})` : ''}`).join('; '), fix: ['Ask the customer whether they recognise each one.', 'Turn UPnP off in the router if nothing needs it. Consoles and some games do.'] });

  if (net.transport === 'wifi') {
    onStep?.('Surveying nearby Wi-Fi');
    const aps = await native.wifiScan().catch(() => []);
    findings.push(...wifiFindings(net, aps).map((f) => { onFinding?.(f); return f; }));
  }
  return finish(findings);
}

export function wifiFindings(net: NetInfo, aps: WifiAp[]): Finding[] {
  const out: Finding[] = [];
  const mine = aps.find((a) => a.bssid.toLowerCase() === net.bssid?.toLowerCase());
  if (mine) {
    const weak = /^open$/i.test(mine.security) ? 'has no password' : /WEP/.test(mine.security) ? 'uses WEP, which can be broken in minutes' : mine.security === 'WPA' ? 'uses the original WPA, which is obsolete' : undefined;
    out.push(weak ? { id: 'wifi-security', title: 'Wi-Fi is not secure', severity: 'bad', evidence: `"${mine.ssid}" ${weak}.`, fix: ['Set security to WPA2/WPA3 (AES) with a password of 12 or more characters.', 'Put visitors on a separate guest network.'] } : { id: 'wifi-security', title: 'Wi-Fi encryption is current', severity: 'ok', evidence: `"${mine.ssid}" uses ${mine.security}.` });
  }
  if (net.freq && aps.length) {
    const band = bandOf(net.freq);
    if (band !== '6 GHz') {
      const others = aps.filter((a) => !mine || a.ssid !== mine.ssid);
      const scores = channelScores(others, band), best = bestChannel(scores), ch = channelOf(net.freq);
      const here = [...scores].sort((a, b) => Math.abs(a.channel - ch) - Math.abs(b.channel - ch))[0];
      const crowded = here.load > 60 && best.load < here.load * 0.6;
      const offGrid = band === '2.4 GHz' && ![1, 6, 11].includes(ch);
      out.push(crowded || offGrid
        ? { id: 'channel', title: `Channel ${ch} is ${crowded ? 'crowded' : 'between the standard channels'}`, severity: 'warn', evidence: `Networks overlapping it: ${here.networks}. On channel ${best.channel}: ${best.networks}.`, fix: [`Set the ${band} channel to ${best.channel}${band === '2.4 GHz' ? ' and its width to 20 MHz' : ''}.`] }
        : { id: 'channel', title: `Channel ${ch} is a good choice here`, severity: 'ok', evidence: `Other networks overlapping it: ${here.networks}.` });
    }
  }
  return out;
}

const RANK: Severity[] = ['ok', 'info', 'warn', 'bad'];
export const worst = (f: { severity: Severity }[]): Severity => f.reduce<Severity>((w, x) => (RANK.indexOf(x.severity) > RANK.indexOf(w) ? x.severity : w), 'ok');

/** Say where the fault is, working outwards: this device, Wi-Fi, router, DNS, then the provider. */
function finish(findings: Finding[]): HealthReport {
  const sev = (id: string) => findings.find((f) => f.id === id)?.severity;
  const is = (id: string, ...s: Severity[]) => s.includes(sev(id) as Severity);
  let verdict: HealthReport['verdict'];
  if (is('ip', 'bad')) verdict = { severity: 'bad', title: 'The fault is between this device and the router', detail: 'There is no usable IP address, so nothing past this point can work yet.' };
  else if (is('gateway', 'bad') || (is('gateway', 'warn') && is('signal', 'warn', 'bad'))) verdict = { severity: 'bad', title: is('signal', 'warn', 'bad') ? 'The fault is Wi-Fi coverage' : 'The fault is inside the customer\'s network', detail: 'Traffic is already being lost or delayed before it reaches the internet line.' };
  else if (is('internet', 'bad')) verdict = { severity: 'bad', title: 'The fault is on the internet side', detail: 'The local network is healthy. Check the modem, then the provider.' };
  else if (is('dns', 'bad')) verdict = { severity: 'bad', title: 'The fault is DNS', detail: 'The internet is reachable, but names are not being looked up.' };
  else {
    const n = findings.filter((f) => f.severity === 'warn' || f.severity === 'bad').length;
    verdict = n ? { severity: 'warn', title: `Working, with ${n} thing${n > 1 ? 's' : ''} to fix`, detail: 'None of these takes the connection down, but each can explain a complaint.' } : { severity: 'ok', title: 'No faults found', detail: 'The network looks healthy from here. If the complaint comes and goes, run the outage monitor.' };
  }
  return { at: Date.now(), findings, verdict };
}

// ---- Devices ----
export function auditDevices(devices: Device[]): Finding[] {
  return devices.flatMap((d) => d.openPorts.filter((p) => PORTS[p]?.risk && !(p === 445 && ['computer', 'nas', 'server'].includes(d.type))).map((p): Finding => ({
    id: `port-${d.ip}-${p}`, title: `${d.name ?? d.ip}: ${PORTS[p].name} is open`, severity: [23, 2323, 5555].includes(p) ? 'bad' : 'warn', evidence: `${d.ip} accepts connections on port ${p}.`, fix: [PORTS[p].risk!],
  })));
}

// ---- Speed ----
export interface SpeedResult { at: number; downMbps: number; upMbps: number; idleMs?: number; loadedMs?: number; grade?: string; error?: string }
export const bloatGrade = (extra: number) => (extra < 5 ? 'A+' : extra < 30 ? 'A' : extra < 60 ? 'B' : extra < 200 ? 'C' : extra < 400 ? 'D' : 'F');
export async function speedTest(native: Native, onUpdate: (phase: 'latency' | 'down' | 'up', mbps: number) => void): Promise<SpeedResult> {
  onUpdate('latency', 0);
  const idle = await burst(native, '1.1.1.1', 10);
  const loaded: number[] = [];
  const run = async (direction: 'down' | 'up') => {
    let live = true;
    const pinger = (async () => { await sleep(1500); while (live) { const r = await native.ping({ host: '1.1.1.1', timeoutMs: 2000 }); if (live && r.ok && r.ms !== undefined) loaded.push(r.ms); await sleep(250); } })();
    const url = direction === 'down' ? 'https://speed.cloudflare.com/__down?bytes=50000000' : 'https://speed.cloudflare.com/__up';
    const r = await native.transfer({ url, direction, seconds: 8, streams: direction === 'down' ? 6 : 4 }, (p) => onUpdate(direction, (p.bytes * 8) / p.ms / 1000));
    live = false;
    await pinger;
    return { mbps: r.ms ? (r.bytes * 8) / r.ms / 1000 : 0, error: r.bytes ? undefined : r.error ?? 'No data was transferred' };
  };
  const down = await run('down'), up = await run('up');
  const sorted = loaded.sort((a, b) => a - b);
  const loadedMs = sorted.length ? sorted[Math.floor(sorted.length / 2)] : undefined;
  return { at: Date.now(), downMbps: down.mbps, upMbps: up.mbps, idleMs: idle.avg, loadedMs, grade: loadedMs !== undefined && idle.avg !== undefined ? bloatGrade(loadedMs - idle.avg) : undefined, error: down.error ?? up.error };
}
