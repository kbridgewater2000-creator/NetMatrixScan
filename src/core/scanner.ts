import type { Native, NetInfo } from '../native/types';
import type { Device, RouterClient } from './types';
import { fromB64, pool, toB64 } from './bytes';
import { isRandomMac, normMac, scanRange } from './ip';
import { vendorOf } from './vendor';
import { classify, QUICK_PORTS } from './identify';
import { decode, encodeQuery, lookup, reverseName } from '../proto/dns';
import { nbstat } from '../proto/nbns';
import { discover } from '../proto/upnp';

export interface ScanEvents {
  onPhase?(text: string): void;
  /** Called once per probed address; `alive` drives the subnet matrix. */
  onProbe?(ip: string, alive: boolean, done: number, total: number): void;
  onDevices?(devices: Device[]): void;
}
export interface ScanResult { devices: Device[]; startedAt: number; ms: number; scannedPrefix: number; narrowed: boolean }

/** In a sweep of hundreds of probes a failed one means "no answer", never "stop the scan". */
const tolerant = (n: Native) => ({
  ping: (o: Parameters<Native['ping']>[0]) => n.ping(o).catch(() => ({ ok: false, ms: undefined })),
  tcp: (o: Parameters<Native['tcp']>[0]) => n.tcp(o).catch(() => ({ open: false, refused: undefined, ms: 0 })),
  udp: (o: Parameters<Native['udp']>[0]) => n.udp(o).catch(() => []),
  http: (o: Parameters<Native['http']>[0]) => n.http(o), arp: () => n.arp().catch(() => []),
}) as unknown as Native;

/** Some devices drop ping but still answer TCP; a refused connection proves the host is there. */
export async function isAlive(native: Native, ip: string): Promise<{ alive: boolean; ms?: number }> {
  const p = await native.ping({ host: ip, timeoutMs: 900 });
  if (p.ok) return { alive: true, ms: p.ms };
  const tries = await Promise.all([80, 443, 445, 62078].map((port) => native.tcp({ host: ip, port, timeoutMs: 600 })));
  const hit = tries.find((t) => t.open || t.refused);
  return { alive: !!hit, ms: hit?.ms };
}

const MDNS_SERVICES = ['_services._dns-sd._udp.local', '_googlecast._tcp.local', '_airplay._tcp.local', '_raop._tcp.local', '_ipp._tcp.local', '_printer._tcp.local',
  '_hap._tcp.local', '_workstation._tcp.local', '_smb._tcp.local', '_companion-link._tcp.local', '_sonos._tcp.local', '_androidtvremote2._tcp.local', '_device-info._tcp.local', '_matter._tcp.local', '_esphomelib._tcp.local', '_amzn-wplay._tcp.local'];

export interface MdnsHost { name?: string; friendly?: string; model?: string; services: Set<string> }
export async function mdns(native: Native, timeoutMs = 3000): Promise<Map<string, MdnsHost>> {
  const hosts = new Map<string, MdnsHost>();
  const ask = async (names: string[]) => {
    const data = toB64(encodeQuery(names.map((name) => ({ name, type: 'PTR' as const })), { recurse: false, unicastReply: true }));
    for (const r of await native.udp({ host: '224.0.0.251', port: 5353, data, timeoutMs, multi: true })) {
      const h = hosts.get(r.from) ?? { services: new Set<string>() };
      hosts.set(r.from, h);
      try {
        for (const rec of decode(fromB64(r.data)).records) {
          const svc = /(_[a-z0-9-]+)\._(tcp|udp)\.local/i.exec(rec.type === 'PTR' && rec.name.startsWith('_services') ? rec.data : rec.name)?.[1];
          if (svc) h.services.add(svc);
          if (rec.type === 'A' && rec.data === r.from) h.name = rec.name.replace(/\.local$/i, '');
          if (rec.type === 'SRV') h.name ??= rec.data.replace(/\.local$/i, '');
          if (rec.type === 'PTR' && svc && !rec.name.startsWith('_services') && !/^_raop/.test(svc)) {
            const label = rec.data.split(`.${svc}`)[0];
            if (label && !/^[0-9a-f-]{12,}$/i.test(label)) h.friendly ??= label;
          }
          if (rec.txt?.fn) h.friendly = rec.txt.fn;
          if (rec.txt?.md || rec.txt?.model || rec.txt?.ty) h.model ??= rec.txt.ty ?? rec.txt.md ?? rec.txt.model;
        }
      } catch { /* not valid mDNS */ }
    }
  };
  await Promise.all([ask(MDNS_SERVICES.slice(0, 8)), ask(MDNS_SERVICES.slice(8))]);
  return hosts;
}

export async function scan(source: Native, net: NetInfo, ev: ScanEvents = {}, opts: { previous?: Device[]; signal?: AbortSignal } = {}): Promise<ScanResult> {
  const native = tolerant(source);
  if (!net.ip || !net.prefix) throw new Error('No local network. Join the customer\'s Wi-Fi first.');
  const startedAt = Date.now();
  const range = scanRange(net.ip, net.prefix);
  const prev = new Map(opts.previous?.map((d) => [d.ip, d]));
  const found = new Map<string, Device>();
  const add = (ip: string, rttMs?: number) => {
    let d = found.get(ip);
    if (!d) {
      const old = prev.get(ip);
      d = { ip, online: true, type: 'unknown', openPorts: [], services: [], firstSeen: old?.firstSeen ?? startedAt, lastSeen: Date.now(), isGateway: ip === net.gateway || undefined, isSelf: ip === net.ip || undefined };
      found.set(ip, d);
    }
    d.rttMs ??= rttMs;
    return d;
  };
  const emit = () => ev.onDevices?.([...found.values()]);

  // Announcements run alongside the sweep: they find sleepy devices that ignore probes.
  const inRange = new Set(range.hosts);
  const announced = Promise.all([mdns(native), discover(native)]);
  ev.onPhase?.(`Probing ${range.hosts.length} addresses`);
  let done = 0;
  await pool(range.hosts, 40, async (ip) => {
    const r = ip === net.ip ? { alive: true, ms: 0 } : await isAlive(native, ip);
    if (r.alive) { add(ip, r.ms); emit(); }
    ev.onProbe?.(ip, r.alive, ++done, range.hosts.length);
  }, opts.signal);

  ev.onPhase?.('Reading names and services');
  const [mdnsHosts, ssdp] = await announced;
  for (const ip of [...mdnsHosts.keys(), ...ssdp.map((s) => s.ip)]) if (inRange.has(ip)) add(ip);
  const arp = new Map((await native.arp()).map((a) => [a.ip, normMac(a.mac)]));
  const server = net.gateway ?? net.dns[0];

  await pool([...found.values()], 12, async (d) => {
    const [ptr, nb] = await Promise.all([
      server ? lookup(native, server, reverseName(d.ip), 'PTR', 1200) : undefined,
      d.isSelf ? undefined : nbstat(native, d.ip),
    ]);
    if (!d.isSelf) {
      await Promise.all(QUICK_PORTS.map(async (port) => { if ((await native.tcp({ host: d.ip, port, timeoutMs: 700 })).open) d.openPorts.push(port); }));
      d.openPorts.sort((a, b) => a - b);
    }
    const m = mdnsHosts.get(d.ip);
    const up = ssdp.filter((s) => s.ip === d.ip);
    const desc = up.find((s) => s.friendlyName);
    if (m) d.services.push(...m.services);
    if (up.length) d.services.push('UPnP');
    d.mac = arp.get(d.ip) ?? nb?.mac;
    d.model = m?.model ?? (desc ? [desc.manufacturer, desc.model].filter(Boolean).join(' ') : undefined);
    d.vendor = vendorOf(d.mac) ?? desc?.manufacturer;
    d.randomMac = isRandomMac(d.mac) || undefined;
    const ptrName = ptr?.records.find((r) => r.type === 'PTR')?.data.replace(/\.(lan|home|local|localdomain|fritz\.box|home\.arpa)\.?$/i, '');
    const names: [string | undefined, string][] = [[m?.friendly, 'mDNS'], [desc?.friendlyName, 'UPnP'], [nb?.name, 'NetBIOS'], [m?.name, 'mDNS'], [ptrName, 'DNS']];
    const pick = names.find(([n]) => n);
    if (pick) [d.name, d.nameSource] = pick;
    d.type = classify(d);
    emit();
  }, opts.signal);

  return { devices: [...found.values()], startedAt, ms: Date.now() - startedAt, scannedPrefix: range.prefix, narrowed: range.narrowed };
}

/** Join the scan with the router's own client list. Match on MAC where known, otherwise on IP. */
export function mergeRouter(devices: Device[], clients: RouterClient[], net: NetInfo, now = Date.now()): Device[] {
  const out = devices.map((d) => ({ ...d, router: undefined as RouterClient | undefined }));
  for (const c of clients) {
    const byMac = out.find((x) => x.mac === c.mac);
    const byIp = c.ip ? out.find((x) => x.ip === c.ip && (!x.mac || x.mac === c.mac)) : undefined;
    let d = byMac ?? byIp;
    if (!d) {
      if (!c.ip && !c.online && !c.blocked) continue;
      d = { ip: c.ip ?? '', type: 'unknown', online: c.online, openPorts: [], services: [], firstSeen: now, lastSeen: now, isGateway: (!!c.ip && c.ip === net.gateway) || undefined, isSelf: (!!c.ip && c.ip === net.ip) || undefined, router: undefined };
      out.push(d as (typeof out)[number]);
    }
    d.router = c;
    d.mac ??= c.mac;
    d.vendor ??= vendorOf(d.mac) ?? c.vendor;
    d.randomMac = isRandomMac(d.mac) || undefined;
    if (!d.name && c.name) { d.name = c.name; d.nameSource = 'router'; }
    d.online ||= c.online;
    d.type = classify(d);
  }
  return out;
}

export interface ScanDiff { added: Device[]; gone: Device[] }
const key = (d: Device) => d.mac ?? d.ip;
export function diffDevices(before: Device[], after: Device[]): ScanDiff {
  const a = new Set(before.filter((d) => d.online).map(key)), b = new Set(after.filter((d) => d.online).map(key));
  return { added: after.filter((d) => d.online && !a.has(key(d))), gone: before.filter((d) => d.online && !b.has(key(d))) };
}
