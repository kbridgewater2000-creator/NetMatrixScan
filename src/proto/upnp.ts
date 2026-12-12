import type { Native } from '../native/types';
import { ascii, fromB64, toAscii, toB64 } from '../core/bytes';
import { soap, tag, tags } from '../core/xml';

export interface SsdpDevice { ip: string; location?: string; server?: string; st?: string; friendlyName?: string; manufacturer?: string; model?: string; deviceType?: string; serial?: string; xml?: string }

const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return undefined; } };

export async function discover(native: Native, timeoutMs = 2500, target = 'ssdp:all'): Promise<SsdpDevice[]> {
  const msg = `M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${target}\r\n\r\n`;
  const replies = await native.udp({ host: '239.255.255.250', port: 1900, data: toB64(ascii(msg)), timeoutMs, multi: true });
  const found = new Map<string, SsdpDevice>();
  for (const r of replies) {
    const text = toAscii(fromB64(r.data));
    const h = (n: string) => new RegExp(`^${n}:\\s*(.+)$`, 'im').exec(text)?.[1].trim();
    const location = h('location');
    // Only follow descriptions hosted by the device that answered.
    const own = location && hostOf(location) === r.from ? location : undefined;
    const key = `${r.from}|${own ?? ''}`;
    if (!found.has(key)) found.set(key, { ip: r.from, location: own, server: h('server'), st: h('st') });
  }
  const list = [...found.values()];
  await Promise.all(list.filter((d) => d.location).slice(0, 40).map(async (d) => {
    try {
      const x = (await native.http({ url: d.location!, timeoutMs: 2500 })).body;
      Object.assign(d, {
        xml: x, friendlyName: tag(x, 'friendlyName'), manufacturer: tag(x, 'manufacturer'), deviceType: tag(x, 'deviceType'), serial: tag(x, 'serialNumber'),
        model: [tag(x, 'modelName'), tag(x, 'modelNumber')].filter(Boolean).join(' ') || undefined,
      });
    } catch { /* device went quiet */ }
  }));
  return list;
}

export interface PortMapping { proto: string; external: string; internal: string; client: string; description: string; enabled: boolean }
export interface WanStatus { wanIp?: string; state?: string; uptime?: number; lastError?: string; downMbps?: number; upMbps?: number }

/** Internet Gateway Device: many home routers report WAN state, traffic totals and port mappings here without a login. */
export class Igd {
  private constructor(private native: Native, readonly device: SsdpDevice, private services: { type: string; url: string }[]) {}

  static from(native: Native, d: SsdpDevice): Igd | undefined {
    if (!d.xml || !d.location) return undefined;
    const base = tag(d.xml, 'URLBase') || d.location;
    const services = tags(d.xml, 'service').flatMap((s) => {
      try { return [{ type: tag(s, 'serviceType') ?? '', url: new URL(tag(s, 'controlURL') ?? '', base).href }]; } catch { return []; }
    }).filter((s) => hostOf(s.url) === d.ip);
    return services.some((s) => /WAN(IP|PPP)Connection/.test(s.type)) ? new Igd(native, d, services) : undefined;
  }
  static async find(native: Native, gateway?: string): Promise<Igd | undefined> {
    const list = await discover(native, 2500, 'urn:schemas-upnp-org:device:InternetGatewayDevice:1');
    return list.filter((d) => !gateway || d.ip === gateway).map((d) => Igd.from(native, d)).find(Boolean);
  }

  private async call(match: RegExp, action: string, args: Record<string, string | number> = {}): Promise<string | undefined> {
    const s = this.services.find((x) => match.test(x.type));
    if (!s) return undefined;
    try {
      const r = await this.native.http({ url: s.url, method: 'POST', timeoutMs: 3000, ...soap(s.type, action, args) });
      return r.status === 200 ? r.body : undefined;
    } catch { return undefined; }
  }
  async status(): Promise<WanStatus> {
    const [ip, st, link] = await Promise.all([
      this.call(/WAN(IP|PPP)C/, 'GetExternalIPAddress'), this.call(/WAN(IP|PPP)C/, 'GetStatusInfo'), this.call(/WANCommon/, 'GetCommonLinkProperties')]);
    const mbps = (n: string) => (link ? Number(tag(link, n)) / 1e6 || undefined : undefined);
    return {
      wanIp: (ip && tag(ip, 'NewExternalIPAddress')) || undefined, state: st && tag(st, 'NewConnectionStatus'),
      uptime: st ? Number(tag(st, 'NewUptime')) || undefined : undefined, lastError: st && tag(st, 'NewLastConnectionError'),
      downMbps: mbps('NewLayer1DownstreamMaxBitRate'), upMbps: mbps('NewLayer1UpstreamMaxBitRate'),
    };
  }
  async traffic(): Promise<{ down: number; up: number } | undefined> {
    const [r, s] = await Promise.all([this.call(/WANCommon/, 'GetTotalBytesReceived'), this.call(/WANCommon/, 'GetTotalBytesSent')]);
    const down = r && tag(r, 'NewTotalBytesReceived'), up = s && tag(s, 'NewTotalBytesSent');
    return down && up ? { down: Number(down), up: Number(up) } : undefined;
  }
  async portMappings(): Promise<PortMapping[]> {
    const out: PortMapping[] = [];
    for (let i = 0; i < 100; i++) {
      const x = await this.call(/WAN(IP|PPP)C/, 'GetGenericPortMappingEntry', { NewPortMappingIndex: i });
      const client = x && tag(x, 'NewInternalClient');
      if (!x || !client) break;
      out.push({ proto: tag(x, 'NewProtocol') ?? '', external: tag(x, 'NewExternalPort') ?? '', internal: tag(x, 'NewInternalPort') ?? '', client, description: tag(x, 'NewPortMappingDescription') ?? '', enabled: tag(x, 'NewEnabled') === '1' });
    }
    return out;
  }
}
