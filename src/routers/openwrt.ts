import type { RouterClient } from '../core/types';
import { normMac } from '../core/ip';
import { bandOf } from '../core/diagnose';
import { RouterError, type Capabilities, type RouterHttp, type RouterInfo, type RouterSession } from './types';

const NO_SESSION = '00000000000000000000000000000000';
const ruleName = (mac: string) => `nms_${mac.replace(/:/g, '').toLowerCase()}`;

/** OpenWrt (and GL.iNet) over ubus JSON-RPC, the same API the LuCI web interface uses. */
export class OpenWrt implements RouterSession {
  readonly brand = 'openwrt';
  readonly caps: Capabilities = { blockEffect: 'Adds a firewall rule that stops the device reaching the internet, and drops it from Wi-Fi. It can still rejoin Wi-Fi, but gets no internet.', kick: true, reboot: true, logs: true, traffic: true, connectedTime: true };
  private sid = NO_SESSION;
  private rpcId = 0;
  private constructor(private http: RouterHttp) {}

  static async open(http: RouterHttp): Promise<OpenWrt> {
    const s = new OpenWrt(http);
    const login = await s.call('session', 'login', { username: http.target.username, password: http.target.password, timeout: 3600 }, true);
    if (!login?.ubus_rpc_session) throw new RouterError('The router refused that login', 'Use the LuCI login, usually "root".');
    s.sid = login.ubus_rpc_session;
    return s;
  }

  private async call(object: string, method: string, params: object = {}, login = false): Promise<any> {
    const r = await this.http.json('/ubus', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++this.rpcId, method: 'call', params: [login ? NO_SESSION : this.sid, object, method, params] }) });
    if (r?.error) {
      if (r.error.code === -32002) throw new RouterError('Access denied by the router', 'The session expired or this user lacks permission. Connect again as root.');
      throw new RouterError(`Router error: ${r.error.message}`);
    }
    if (!Array.isArray(r?.result)) throw new RouterError('This does not look like OpenWrt');
    const [code, data] = r.result;
    if (code === 6) { if (login) return undefined; throw new RouterError('Access denied by the router', `This login may not use ${object} ${method}.`); }
    if (code !== 0) throw new RouterError(`OpenWrt could not run ${object} ${method} (code ${code})`);
    return data ?? {};
  }
  /** For details that differ between builds: missing is fine. */
  private maybe = (object: string, method: string, params?: object) => this.call(object, method, params).catch(() => undefined);

  async info(): Promise<RouterInfo> {
    const [board, sys, wan] = await Promise.all([this.call('system', 'board'), this.call('system', 'info'), this.maybe('network.interface.wan', 'status')]);
    return {
      model: board.model, firmware: board.release?.description, uptime: sys.uptime,
      cpuPct: sys.load ? Math.min(100, Math.round(sys.load[0] / 655.36)) : undefined,
      memPct: sys.memory ? Math.round(100 * (1 - (sys.memory.available ?? sys.memory.free) / sys.memory.total)) : undefined,
      wanIp: wan?.['ipv4-address']?.[0]?.address, wanUp: wan?.up,
    };
  }

  private async radios(): Promise<{ device: string; ssid?: string; band?: string; clients: any[] }[]> {
    const list: string[] = (await this.maybe('iwinfo', 'devices'))?.devices ?? [];
    return Promise.all(list.map(async (device) => {
      const [info, assoc] = await Promise.all([this.maybe('iwinfo', 'info', { device }), this.maybe('iwinfo', 'assoclist', { device })]);
      return { device, ssid: info?.ssid, band: info?.frequency ? bandOf(info.frequency) : undefined, clients: assoc?.results ?? [] };
    }));
  }
  private async blockRules(): Promise<{ section: string; mac: string }[]> {
    const rules = (await this.call('uci', 'get', { config: 'firewall', type: 'rule' })).values ?? {};
    return Object.entries<any>(rules).filter(([name]) => name.startsWith('nms_')).flatMap(([section, r]) => { const mac = normMac([r.src_mac].flat()[0]); return mac ? [{ section, mac }] : []; });
  }

  async clients(): Promise<RouterClient[]> {
    const [radios, leases, hints, blocked] = await Promise.all([this.radios(), this.maybe('luci-rpc', 'getDHCPLeases'), this.maybe('luci-rpc', 'getHostHints'), this.blockRules()]);
    const out = new Map<string, RouterClient>();
    const get = (raw: string) => { const mac = normMac(raw); if (!mac) return undefined; let c = out.get(mac); if (!c) out.set(mac, (c = { mac, online: false })); return c; };
    for (const l of leases?.dhcp_leases ?? []) { const c = get(l.macaddr); if (c) { c.ip = l.ipaddr; c.name = l.hostname || undefined; } } // a lease can outlive the device, so it does not count as online
    for (const [mac, h] of Object.entries<any>(hints ?? {})) { const c = get(mac); if (c) { c.ip ??= h.ipaddrs?.[0] ?? h.ipv4; c.name ??= h.name; } }
    for (const r of radios) for (const s of r.clients) {
      const c = get(s.mac);
      if (!c) continue;
      // rx/tx are from the router's side, so what it received is the customer's upload.
      Object.assign(c, { online: true, wired: false, ssid: r.ssid, band: r.band, rssi: s.signal, connectedSec: s.connected_time, up: s.rx?.bytes, down: s.tx?.bytes, linkMbps: s.tx?.rate ? Math.round(s.tx.rate / 1000) : undefined });
    }
    for (const b of blocked) { const c = get(b.mac); if (c) c.blocked = true; }
    return [...out.values()];
  }

  async setBlocked(client: { mac: string; name?: string }, blocked: boolean): Promise<void> {
    const pending = (await this.maybe('uci', 'changes', {}))?.changes;
    if (pending && Object.keys(pending).length) throw new RouterError('The router has unsaved changes from this login', 'Save or revert them in LuCI first, so they are not applied by accident.');
    const existing = (await this.blockRules()).filter((r) => r.mac === client.mac);
    if (blocked === existing.length > 0) return;
    if (blocked) {
      await this.call('uci', 'add', { config: 'firewall', type: 'rule', name: ruleName(client.mac), values: { name: `NetMatrixScan block ${client.mac}`, src: 'lan', src_mac: client.mac, dest: '*', proto: 'all', target: 'REJECT' } });
    } else for (const r of existing) await this.call('uci', 'delete', { config: 'firewall', section: r.section });
    await this.call('uci', 'apply', { rollback: false });
    if (blocked) await this.kick(client.mac).catch(() => undefined);
  }
  async kick(mac: string): Promise<void> {
    const list: string[] = (await this.maybe('iwinfo', 'devices'))?.devices ?? [];
    const done = await Promise.all(list.map((d) => this.call(`hostapd.${d}`, 'del_client', { addr: mac.toLowerCase(), reason: 5, deauth: true, ban_time: 30000 }).then(() => true, () => false)));
    if (!done.some(Boolean)) throw new RouterError('The router did not allow the disconnect', 'This build does not expose Wi-Fi client control to the web login.');
  }
  async reboot(): Promise<void> { await this.call('system', 'reboot'); }
  async logs(): Promise<string[]> {
    const r = await this.call('log', 'read', { lines: 200, stream: false, oneshot: true });
    return (r.log ?? []).map((l: any) => `${new Date(l.time).toLocaleTimeString()}  ${l.msg}`).reverse();
  }
  async close(): Promise<void> { await this.maybe('session', 'destroy'); }
}
