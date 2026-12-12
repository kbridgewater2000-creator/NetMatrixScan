import type { RouterClient } from '../core/types';
import { b64Utf8 } from '../core/bytes';
import { normMac } from '../core/ip';
import { RouterError, type Capabilities, type RouterHttp, type RouterInfo, type RouterSession } from './types';

const FORM = { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'asusrouter-NetMatrixScan-DUTUtil-1.0' };
const LISTS = ['MULTIFILTER_MAC', 'MULTIFILTER_DEVICENAME', 'MULTIFILTER_ENABLE', 'MULTIFILTER_MACFILTER_DAYTIME_V2'] as const;
/** The schedule the firmware itself gives a new rule. It is ignored while the rule type is "block". */
const DEFAULT_SCHEDULE = 'W03E21000700<W04122000800';
const BLOCK = '2', MAX_RULES = 16;
/** ASUS escapes these without a semicolon ("1&#622" is "1>2"), so a normal entity decoder would corrupt rules. */
const decode = (s: string) => s.replace(/&#(62|60|38|39|34);?/g, (_, n) => String.fromCharCode(Number(n)));
interface Rule { mac: string; name: string; type: string; schedule: string }

/** ASUSWRT and Asuswrt-Merlin, over the API the ASUS Router phone app uses. */
export class Asus implements RouterSession {
  readonly brand = 'asus';
  readonly caps: Capabilities = { blockEffect: 'Turns on "Block internet access" for the device under Parental Controls. It stays on Wi-Fi but gets no internet.', kick: false, reboot: true, logs: false, traffic: false, connectedTime: true };
  private constructor(private http: RouterHttp) {}

  static async open(http: RouterHttp): Promise<Asus> {
    const s = new Asus(http);
    const { username, password } = http.target;
    const r = await http.json('/login.cgi', { method: 'POST', headers: FORM, body: `login_authorization=${encodeURIComponent(b64Utf8(`${username}:${password}`))}` });
    if (!r?.asus_token) {
      if (String(r?.error_status) === '7') throw new RouterError('The router has locked out logins for a while', 'Too many wrong passwords. Wait a few minutes or restart the router.');
      if (String(r?.error_status) === '9') throw new RouterError('Someone else is logged in to this router', 'ASUS allows one admin at a time. Close the router page elsewhere and try again.');
      throw new RouterError('The router refused that login', 'Check the admin user name and password.');
    }
    http.cookies.set('asus_token', r.asus_token);
    return s;
  }
  private hook = (hooks: string) => this.http.json('/appGet.cgi', { method: 'POST', headers: FORM, body: `hook=${encodeURIComponent(hooks)}` });
  private nvram = (keys: readonly string[]) => this.hook(keys.map((k) => `nvram_get(${k})`).join(';'));

  async info(): Promise<RouterInfo> {
    const [n, live] = await Promise.all([this.nvram(['productid', 'firmver', 'buildno', 'extendno', 'wan0_ipaddr', 'wan0_state_t']), this.hook('uptime();memory_usage()').catch(() => ({}))]);
    const up = /\((\d+) secs/.exec(String(live.uptime ?? ''));
    const mem = live.memory_usage ?? live;
    return {
      model: n.productid, firmware: [n.firmver, n.buildno, n.extendno].filter(Boolean).join('.'), uptime: up ? Number(up[1]) : undefined, wanIp: n.wan0_ipaddr, wanUp: n.wan0_state_t === '2',
      memPct: Number(mem?.mem_total) ? Math.round((100 * Number(mem.mem_used)) / Number(mem.mem_total)) : undefined,
    };
  }

  private async rules(): Promise<{ on: boolean; rules: Rule[] }> {
    const n = await this.nvram(['MULTIFILTER_ALL', ...LISTS]);
    const [macs, names, types, times] = LISTS.map((k) => { const v = decode(String(n[k] ?? '')); return v ? v.split('>') : []; });
    return { on: n.MULTIFILTER_ALL === '1', rules: macs.filter(Boolean).map((mac, i) => ({ mac, name: names[i] ?? '', type: types[i] ?? '0', schedule: times[i] || DEFAULT_SCHEDULE })) };
  }
  async clients(): Promise<RouterClient[]> {
    const [r, pc] = await Promise.all([this.hook('get_clientlist()'), this.rules()]);
    const list = r.get_clientlist ?? {};
    const blocked = new Set(pc.on ? pc.rules.filter((x) => x.type === BLOCK).map((x) => normMac(x.mac)) : []);
    const out: RouterClient[] = Object.entries<any>(list).flatMap(([key, c]) => {
      const mac = normMac(key);
      if (!mac || typeof c !== 'object') return [];
      const wl = Number(c.isWL ?? 0), t = /^(\d+):(\d+):(\d+)$/.exec(c.wlConnectTime ?? '');
      const online = String(c.isOnline) === '1';
      return [{
        mac, ip: c.ip || undefined, name: decode(c.nickName || c.name || '') || undefined, online, wired: wl === 0, band: wl === 1 ? '2.4 GHz' : wl === 4 ? '6 GHz' : wl ? '5 GHz' : undefined,
        rssi: wl && Number(c.rssi) < 0 ? Number(c.rssi) : undefined, connectedSec: online && t ? Number(t[1]) * 3600 + Number(t[2]) * 60 + Number(t[3]) : undefined,
        linkMbps: Number(c.curTx) || undefined, vendor: c.vendor || undefined, blocked: blocked.has(mac) || undefined,
      }];
    });
    for (const x of pc.rules) { const mac = normMac(x.mac); if (mac && blocked.has(mac) && !out.some((c) => c.mac === mac)) out.push({ mac, name: x.name, online: false, blocked: true }); }
    return out;
  }
  async setBlocked(client: { mac: string; name?: string }, blocked: boolean): Promise<void> {
    const { on, rules } = await this.rules();
    const at = rules.findIndex((r) => normMac(r.mac) === client.mac);
    if (blocked) {
      if (at >= 0) rules[at].type = BLOCK;
      else {
        if (rules.length >= MAX_RULES) throw new RouterError(`This router allows ${MAX_RULES} parental control rules and all are used`, 'Remove one in Parental Controls first.');
        rules.push({ mac: client.mac, name: (client.name || client.mac).replace(/[<>&'"]/g, '').slice(0, 32), type: BLOCK, schedule: DEFAULT_SCHEDULE });
      }
      // Turning the feature on would also wake schedules the customer had switched off.
      if (!on && rules.some((r) => r.type !== BLOCK && r.type !== '0')) throw new RouterError('Parental Controls is off but has saved schedules', 'Turning it on would also start those schedules. Review them on the router first.');
    } else if (at >= 0) rules.splice(at, 1);
    else return;
    const col = (k: keyof Rule) => rules.map((r) => r[k]).join('>');
    const body = JSON.stringify({ action_mode: 'apply', rc_service: 'restart_firewall', MULTIFILTER_ALL: blocked || on ? '1' : '0', MULTIFILTER_MAC: col('mac'), MULTIFILTER_DEVICENAME: col('name'), MULTIFILTER_ENABLE: col('type'), MULTIFILTER_MACFILTER_DAYTIME_V2: col('schedule') });
    await this.apply(body);
  }
  private apply = (json: string) => this.http.json('/applyapp.cgi', { method: 'POST', headers: FORM, body: encodeURIComponent(json) });
  async reboot(): Promise<void> { await this.apply(JSON.stringify({ action_mode: 'apply', rc_service: 'reboot' })); }
  async close(): Promise<void> { await this.http.send('/Logout.asp', { headers: FORM }).catch(() => undefined); }
}
