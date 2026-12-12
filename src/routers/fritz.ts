import type { RouterClient } from '../core/types';
import { normMac } from '../core/ip';
import { md5 } from '../core/md5';
import { soap, tag, tags } from '../core/xml';
import { RouterError, type Capabilities, type RouterHttp, type RouterInfo, type RouterSession } from './types';

const SERVICES = {
  device: ['urn:dslforum-org:service:DeviceInfo:1', '/upnp/control/deviceinfo'],
  config: ['urn:dslforum-org:service:DeviceConfig:1', '/upnp/control/deviceconfig'],
  hosts: ['urn:dslforum-org:service:Hosts:1', '/upnp/control/hosts'],
  filter: ['urn:dslforum-org:service:X_AVM-DE_HostFilter:1', '/upnp/control/x_hostfilter'],
  ppp: ['urn:dslforum-org:service:WANPPPConnection:1', '/upnp/control/wanpppconn1'],
  ip: ['urn:dslforum-org:service:WANIPConnection:1', '/upnp/control/wanipconnection1'],
} as const;

export function digestHeader(challenge: string, o: { user: string; pass: string; method: string; uri: string; nc: number; cnonce: string }): string {
  const p = (n: string) => new RegExp(`\\b${n}="?([^",]+)"?`, 'i').exec(challenge)?.[1];
  const realm = p('realm') ?? '', nonce = p('nonce') ?? '', qop = /qop="?[^"]*\bauth\b/i.test(challenge) ? 'auth' : undefined;
  const nc = o.nc.toString(16).padStart(8, '0');
  const ha1 = md5(`${o.user}:${realm}:${o.pass}`), ha2 = md5(`${o.method}:${o.uri}`);
  const response = md5(qop ? `${ha1}:${nonce}:${nc}:${o.cnonce}:${qop}:${ha2}` : `${ha1}:${nonce}:${ha2}`);
  const opaque = p('opaque');
  return `Digest username="${o.user}", realm="${realm}", nonce="${nonce}", uri="${o.uri}", response="${response}", algorithm=MD5${qop ? `, qop=${qop}, nc=${nc}, cnonce="${o.cnonce}"` : ''}${opaque ? `, opaque="${opaque}"` : ''}`;
}

/** AVM FRITZ!Box over TR-064. */
export class Fritz implements RouterSession {
  readonly brand = 'fritz';
  readonly caps: Capabilities = { blockEffect: 'Blocks internet access for the device. It stays on the home network.', kick: false, reboot: true, logs: true, traffic: false, connectedTime: false };
  private challenge?: string;
  private nc = 0;
  private constructor(private http: RouterHttp) {}

  static async open(http: RouterHttp): Promise<Fritz> {
    const s = new Fritz(http);
    await s.call('device', 'GetInfo');
    return s;
  }
  private async call(svc: keyof typeof SERVICES, action: string, args: Record<string, string | number> = {}): Promise<string> {
    const [type, uri] = SERVICES[svc];
    const req = soap(type, action, args);
    const { username: user, password: pass } = this.http.target;
    const attempt = () => this.http.send(uri, { method: 'POST', body: req.body, headers: { ...req.headers, ...(this.challenge && { Authorization: digestHeader(this.challenge, { user, pass, method: 'POST', uri, nc: ++this.nc, cnonce: crypto.getRandomValues(new Uint32Array(2)).join('') }) }) } });
    let r = await attempt();
    if (r.status === 401 && r.headers['www-authenticate']) { this.challenge = r.headers['www-authenticate']; this.nc = 0; r = await attempt(); }
    if (r.status === 401) throw new RouterError('The FRITZ!Box refused that login', 'Use a FRITZ!Box user with the "FRITZ!Box settings" right. The user name is listed under System > FRITZ!Box users.');
    if (r.status !== 200) {
      const why = tag(r.body, 'errorDescription');
      throw new RouterError(`The FRITZ!Box could not run ${action}${why ? `: ${why}` : ''}`, r.status === 404 ? 'Turn on "Allow access for applications" under Home Network > Network > Network settings.' : undefined);
    }
    return r.body;
  }
  async info(): Promise<RouterInfo> {
    const d = await this.call('device', 'GetInfo');
    const wan = await this.call('ppp', 'GetInfo').then((x) => (tag(x, 'NewConnectionStatus') === 'Connected' ? x : this.call('ip', 'GetInfo'))).catch(() => this.call('ip', 'GetInfo').catch(() => undefined));
    return { model: tag(d, 'NewModelName'), firmware: tag(d, 'NewSoftwareVersion'), uptime: Number(tag(d, 'NewUpTime')), wanIp: (wan && tag(wan, 'NewExternalIPAddress')) || undefined, wanUp: wan ? tag(wan, 'NewConnectionStatus') === 'Connected' : undefined, notes: ['FRITZ!Box does not report how long each device has been connected.'] };
  }
  async clients(): Promise<RouterClient[]> {
    const path = tag(await this.call('hosts', 'X_AVM-DE_GetHostListPath'), 'NewX_AVM-DE_HostListPath');
    if (!path?.startsWith('/')) throw new RouterError('The FRITZ!Box did not offer a device list');
    const xml = (await this.http.send(path)).body;
    return tags(xml, 'Item').flatMap((i) => {
      const mac = normMac(tag(i, 'MACAddress'));
      if (!mac) return [];
      const iface = tag(i, 'InterfaceType') ?? '';
      return [{
        mac, ip: tag(i, 'IPAddress') || undefined, name: tag(i, 'X_AVM-DE_FriendlyName') || tag(i, 'HostName') || undefined, online: tag(i, 'Active') === '1',
        wired: iface ? iface !== '802.11' : undefined, linkMbps: Number(tag(i, 'X_AVM-DE_Speed')) || undefined, blocked: tag(i, 'X_AVM-DE_Disallow') === '1' || undefined,
      }];
    });
  }
  async setBlocked(client: { mac: string; ip?: string }, blocked: boolean): Promise<void> {
    if (!client.ip) throw new RouterError('The FRITZ!Box blocks by IP address, and this device has none right now', 'Wait until it is online, then try again.');
    await this.call('filter', 'DisallowWANAccessByIP', { NewIPv4Address: client.ip, NewDisallow: blocked ? 1 : 0 });
  }
  async reboot(): Promise<void> { await this.call('config', 'Reboot'); }
  async logs(): Promise<string[]> { return (tag(await this.call('device', 'GetDeviceLog'), 'NewDeviceLog') ?? '').split('\n').filter(Boolean); }
  async close(): Promise<void> { /* digest keeps no session */ }
}
