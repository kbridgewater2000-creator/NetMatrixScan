import type { RouterClient } from '../core/types';
import { b64Utf8 } from '../core/bytes';
import { normMac } from '../core/ip';
import { RouterError, type Capabilities, type RouterHttp, type RouterInfo, type RouterSession } from './types';

const COMMENT = 'NetMatrixScan block ';

/** RouterOS durations: "1w2d3h4m5s", "3m20s500ms" or "01:02:03". */
export function rosDuration(s?: string): number | undefined {
  if (!s) return undefined;
  const hms = /^(?:(\d+)d)?(\d+):(\d+):(\d+)/.exec(s);
  if (hms) return Number(hms[1] ?? 0) * 86400 + Number(hms[2]) * 3600 + Number(hms[3]) * 60 + Number(hms[4]);
  const unit: Record<string, number> = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };
  const parts = [...s.matchAll(/(\d+(?:\.\d+)?)(ms|us|w|d|h|m|s)/g)];
  return parts.length ? Math.floor(parts.reduce((n, [, v, u]) => n + Number(v) * (unit[u] ?? 0), 0)) : undefined;
}

/** MikroTik RouterOS 7.1 or later, over its REST API. */
export class MikroTik implements RouterSession {
  readonly brand = 'mikrotik';
  readonly caps: Capabilities = { blockEffect: 'Adds a firewall rule at the top of the forward chain that drops everything the device sends through the router, and drops it from Wi-Fi.', kick: true, reboot: true, logs: true, traffic: true, connectedTime: true };
  private auth: string;
  private wifiMenu?: string;
  private constructor(private http: RouterHttp) { this.auth = `Basic ${b64Utf8(`${http.target.username}:${http.target.password}`)}`; }

  static async open(http: RouterHttp): Promise<MikroTik> {
    const s = new MikroTik(http);
    const r = await s.rest('/system/resource');
    if (!r?.version) throw new RouterError('This does not look like RouterOS 7', 'The REST API needs RouterOS 7.1 or later with the www or www-ssl service turned on.');
    for (const menu of ['wifi', 'wireless', 'wifiwave2']) {
      if (await s.rest(`/interface/${menu}/registration-table`).then(Array.isArray, () => false)) { s.wifiMenu = menu; break; }
    }
    return s;
  }
  private rest(path: string, method = 'GET', body?: object): Promise<any> {
    return this.http.json(`/rest${path}`, { method, headers: { Authorization: this.auth, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  }
  private table = () => (this.wifiMenu ? this.rest(`/interface/${this.wifiMenu}/registration-table`) : Promise.resolve([])) as Promise<any[]>;

  async info(): Promise<RouterInfo> {
    const [r, addr, routes] = await Promise.all([this.rest('/system/resource'), this.rest('/ip/address').catch(() => []), this.rest('/ip/route').catch(() => [])]);
    const def = routes.find((x: any) => x['dst-address'] === '0.0.0.0/0' && x.active === 'true');
    const iface = def && (/%(.+)$/.exec(def['immediate-gw'] ?? '')?.[1] ?? def.gateway);
    return {
      model: r['board-name'], firmware: `RouterOS ${r.version}`, uptime: rosDuration(r.uptime), cpuPct: Number(r['cpu-load']),
      memPct: Math.round(100 * (1 - Number(r['free-memory']) / Number(r['total-memory']))), wanUp: !!def,
      wanIp: addr.find((a: any) => a.interface === iface || a['actual-interface'] === iface)?.address?.split('/')[0],
    };
  }

  private async blockRules(): Promise<{ id: string; mac?: string }[]> {
    const rules: any[] = await this.rest('/ip/firewall/filter');
    return rules.filter((r) => r.comment?.startsWith(COMMENT)).map((r) => ({ id: r['.id'], mac: normMac(r['src-mac-address']) }));
  }
  async clients(): Promise<RouterClient[]> {
    const [leases, arp, wifi, blocked] = await Promise.all([this.rest('/ip/dhcp-server/lease'), this.rest('/ip/arp'), this.table(), this.blockRules()]);
    const out = new Map<string, RouterClient>();
    const get = (raw?: string) => { const mac = normMac(raw); if (!mac) return undefined; let c = out.get(mac); if (!c) out.set(mac, (c = { mac, online: false })); return c; };
    for (const l of leases) {
      const c = get(l['active-mac-address'] ?? l['mac-address']);
      if (!c) continue;
      c.ip = l['active-address'] ?? l.address; c.name = l.comment || l['host-name']; c.online = l.status === 'bound';
      if (l.blocked === 'true') c.blocked = true;
    }
    const lan = new Set(leases.map((l: any) => l.server));
    for (const a of arp) {
      // The WAN gateway shows up in ARP too; only count entries that DHCP knows or that share its interface.
      const mac = normMac(a['mac-address']);
      if (!mac || a.complete === 'false' || (!out.has(mac) && !/bridge|lan/i.test(a.interface ?? '') && !lan.has(a.interface))) continue;
      const c = get(mac)!;
      c.ip ??= a.address;
      c.online ||= ['reachable', 'stale', 'delay', 'probe', 'permanent'].includes(a.status ?? 'reachable');
      c.wired ??= true;
    }
    for (const s of wifi) {
      const c = get(s['mac-address']);
      if (!c) continue;
      const [sent, received] = String(s.bytes ?? '').split(',').map(Number);
      Object.assign(c, { online: true, wired: false, ssid: s.ssid ?? s.interface, rssi: parseInt(s.signal ?? s['signal-strength'], 10) || undefined, connectedSec: rosDuration(s.uptime), down: Number.isFinite(sent) ? sent : undefined, up: Number.isFinite(received) ? received : undefined, linkMbps: linkRate(s['tx-rate']), band: /^6ghz/i.test(s.band ?? '') ? '6 GHz' : /^5ghz/i.test(s.band ?? '') ? '5 GHz' : /^2ghz/i.test(s.band ?? '') ? '2.4 GHz' : undefined });
    }
    for (const b of blocked) { const c = get(b.mac); if (c) c.blocked = true; }
    return [...out.values()];
  }

  async setBlocked(client: { mac: string }, blocked: boolean): Promise<void> {
    const mine = (await this.blockRules()).filter((r) => r.mac === client.mac);
    if (blocked === mine.length > 0) return;
    if (!blocked) { for (const r of mine) await this.rest(`/ip/firewall/filter/${encodeURIComponent(r.id)}`, 'DELETE'); return; }
    const filters: any[] = await this.rest('/ip/firewall/filter');
    // Built-in dynamic rules cannot be moved, so go before the first ordinary one.
    const first = filters.find((r) => r.dynamic !== 'true');
    await this.rest('/ip/firewall/filter', 'PUT', { chain: 'forward', action: 'drop', 'src-mac-address': client.mac, comment: COMMENT + client.mac, ...(first && { 'place-before': first['.id'] }) });
    await this.kick(client.mac).catch(() => undefined);
  }
  async kick(mac: string): Promise<void> {
    const s = (await this.table()).find((x) => normMac(x['mac-address']) === mac);
    if (!s) throw new RouterError('That device is not on this router\'s Wi-Fi');
    await this.rest(`/interface/${this.wifiMenu}/registration-table/${encodeURIComponent(s['.id'])}`, 'DELETE');
  }
  async reboot(): Promise<void> { await this.rest('/system/reboot', 'POST', {}); }
  async logs(): Promise<string[]> { return (await this.rest('/log')).slice(-200).map((l: any) => `${l.time}  ${l.message}`).reverse(); }
  async close(): Promise<void> { /* Basic auth keeps no session */ }
}

/** "866.7Mbps-80MHz/2S/SGI" (wireless) or a plain bit rate such as "866700000" (wifi). */
const linkRate = (s?: string): number | undefined => {
  const m = /^([\d.]+)\s*([MG]?)/i.exec(s ?? '');
  if (!m) return undefined;
  const n = Number(m[1]);
  return Math.round(m[2].toUpperCase() === 'G' ? n * 1000 : m[2] || n < 1e5 ? n : n / 1e6);
};
