import type { RouterClient } from '../core/types';
import { normMac } from '../core/ip';
import { RouterError, type Capabilities, type RouterHttp, type RouterInfo, type RouterSession } from './types';

/** Ubiquiti UniFi Network: UniFi OS consoles (Dream Machine, Cloud Gateway, Cloud Key) and the classic controller. */
export class UniFi implements RouterSession {
  readonly brand = 'unifi';
  readonly caps: Capabilities = { blockEffect: 'Blocks the device across the whole UniFi site. It cannot join Wi-Fi or use a wired UniFi port until unblocked.', kick: true, reboot: true, logs: true, traffic: true, connectedTime: true };
  private prefix = '';
  private csrf?: string;
  private site = 'default';
  private constructor(private http: RouterHttp) {}

  static async open(http: RouterHttp): Promise<UniFi> {
    const s = new UniFi(http);
    const { username, password, site } = http.target;
    // UniFi OS serves its own page at "/"; the classic controller redirects to /manage.
    const osConsole = (await http.send('/')).status === 200;
    const r = await http.send(osConsole ? '/api/auth/login' : '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    if (r.status === 499 || /2fa|mfa/i.test(r.body)) throw new RouterError('This UniFi account needs a second factor', 'Create a local admin on the console, without cloud access, and use that login here.');
    if (r.status === 429) throw new RouterError('Too many login attempts', 'Wait a few minutes before trying again.');
    if (r.status >= 400) throw new RouterError('The UniFi console refused that login', 'Use a local admin account. Ubiquiti cloud accounts do not work here.');
    if (osConsole) { s.prefix = '/proxy/network'; s.csrf = r.headers['x-csrf-token']; }
    const sites = await s.api('/api/self/sites');
    s.site = (sites.find((x: any) => site && (x.name === site || x.desc === site)) ?? sites[0])?.name ?? 'default';
    return s;
  }
  private async api(path: string, body?: object): Promise<any[]> {
    const r = await this.http.json(this.prefix + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json', ...(this.csrf && { 'X-CSRF-Token': this.csrf }) }, body: JSON.stringify(body) } : {});
    if (r?.meta?.rc !== 'ok') throw new RouterError(`UniFi error: ${r?.meta?.msg ?? 'unknown'}`, r?.meta?.msg === 'api.err.NoPermission' ? 'This admin is read-only. Use one with site admin rights.' : undefined);
    return r.data ?? [];
  }
  private s = (path: string, body?: object) => this.api(`/api/s/${this.site}${path}`, body);

  private async gateway() { const d = await this.s('/stat/device'); return { all: d, gw: d.find((x) => ['ugw', 'udm', 'uxg'].includes(x.type)) }; }
  async info(): Promise<RouterInfo> {
    const [{ all, gw }, health] = await Promise.all([this.gateway(), this.s('/stat/health')]);
    const wan = health.find((h) => h.subsystem === 'wan');
    const offline = all.filter((d) => d.state !== 1);
    return {
      model: gw?.model ?? 'UniFi Network', firmware: gw?.version, uptime: gw?.uptime, wanIp: wan?.wan_ip, wanUp: wan && wan.status === 'ok',
      cpuPct: Number(gw?.['system-stats']?.cpu) || undefined, memPct: Number(gw?.['system-stats']?.mem) || undefined,
      notes: [`${all.length} UniFi device${all.length === 1 ? '' : 's'} on this site`, ...offline.map((d) => `${d.name ?? d.model} is offline`)],
    };
  }
  async clients(): Promise<RouterClient[]> {
    const [live, known] = await Promise.all([this.s('/stat/sta'), this.s('/rest/user')]);
    const out = new Map<string, RouterClient>();
    for (const c of live) {
      const mac = normMac(c.mac);
      if (!mac) continue;
      const wired = !!c.is_wired;
      out.set(mac, {
        mac, ip: c.ip ?? c.last_ip, name: c.name || c.hostname || undefined, online: true, wired, connectedSec: c.uptime, rssi: wired ? undefined : c.signal, ssid: c.essid,
        band: wired ? undefined : ({ ng: '2.4 GHz', na: '5 GHz', '6e': '6 GHz' } as Record<string, string>)[c.radio],
        down: wired ? c['wired-tx_bytes'] : c.tx_bytes, up: wired ? c['wired-rx_bytes'] : c.rx_bytes, linkMbps: c.tx_rate ? Math.round(c.tx_rate / 1000) : c.wired_rate_mbps, vendor: c.oui || undefined,
      });
    }
    for (const u of known.filter((x) => x.blocked)) {
      const mac = normMac(u.mac);
      if (mac) out.set(mac, { mac, name: u.name || u.hostname, ip: u.last_ip, vendor: u.oui || undefined, online: false, ...out.get(mac), blocked: true });
    }
    return [...out.values()];
  }
  async setBlocked(client: { mac: string }, blocked: boolean): Promise<void> { await this.s('/cmd/stamgr', { cmd: blocked ? 'block-sta' : 'unblock-sta', mac: client.mac.toLowerCase() }); }
  async kick(mac: string): Promise<void> { await this.s('/cmd/stamgr', { cmd: 'kick-sta', mac: mac.toLowerCase() }); }
  async reboot(): Promise<void> {
    const { gw } = await this.gateway();
    if (!gw) throw new RouterError('This site has no UniFi gateway to restart', 'The customer\'s router is a different make. Restart it directly.');
    await this.s('/cmd/devmgr', { cmd: 'restart', mac: gw.mac, reboot_type: 'soft' });
  }
  async logs(): Promise<string[]> { return (await this.s('/stat/event', { _limit: 100 })).map((e) => `${new Date(e.time).toLocaleString()}  ${e.msg}`); }
  async close(): Promise<void> { await this.http.send(this.prefix ? '/api/auth/logout' : '/api/logout', { method: 'POST', headers: this.csrf ? { 'X-CSRF-Token': this.csrf } : {} }).catch(() => undefined); }
}
