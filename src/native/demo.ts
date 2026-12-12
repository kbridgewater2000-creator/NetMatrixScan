import type { HttpOpts, HttpResult, Native, NetInfo, WifiAp } from './types';
import { fromB64, sleep, toB64, ascii } from '../core/bytes';
import { decode, encodeAnswer, reverseName, type AnswerSpec } from '../proto/dns';
import { encodeNbstat } from '../proto/nbns';
import { tag } from '../core/xml';

/**
 * A simulated customer network. It answers at packet level, so the demo and the tests run the
 * same scanner, diagnostics and OpenWrt adapter that the real app does.
 */
interface Host {
  ip: string; mac: string; ms: number; ports: number[]; dns?: string; mdns?: AnswerSpec[]; nb?: [string, string]; upnp?: { name: string; maker: string; model: string };
  wifi?: { radio: 0 | 1; rssi: number; since: number; down: number; up: number }; pingable?: boolean; hidden?: boolean;
}
const GW = '192.168.1.1', SELF = '192.168.1.57';
const H = 3600;
const cast = (name: string, md: string): AnswerSpec[] => [{ name: '_googlecast._tcp.local', type: 'PTR', data: `${name.replace(/\W/g, '-')}._googlecast._tcp.local` }, { name: `${name}._googlecast._tcp.local`, type: 'TXT', txt: { fn: name, md } }];
const svc = (label: string, service: string, host: string, ip: string, txt?: Record<string, string>): AnswerSpec[] => [{ name: `${service}.local`, type: 'PTR', data: `${label}.${service}.local` }, ...(txt ? [{ name: `${label}.${service}.local`, type: 'TXT' as const, txt }] : []), { name: `${host}.local`, type: 'A', data: ip }];

export const DEMO_HOSTS: Host[] = [
  { ip: GW, mac: 'E4:95:6E:40:1A:20', ms: 2, ports: [22, 53, 80], dns: 'OpenWrt', upnp: { name: 'Home router', maker: 'GL.iNet', model: 'Flint 2' } },
  { ip: '192.168.1.10', mac: '00:11:32:8C:51:0E', ms: 1, ports: [22, 80, 139, 443, 445, 5000], nb: ['OFFICE-NAS', 'WORKGROUP'], mdns: svc('Office NAS', '_smb._tcp', 'OFFICE-NAS', '192.168.1.10', { model: 'DS220+' }) },
  { ip: '192.168.1.23', mac: '3C:2A:F4:19:77:C2', ms: 6, ports: [80, 515, 631, 9100], mdns: svc('Brother HL-L2350DW', '_ipp._tcp', 'BRW3C2AF41977C2', '192.168.1.23', { ty: 'Brother HL-L2350DW series' }), wifi: { radio: 0, rssi: -58, since: 9 * 24 * H, down: 800, up: 300 } },
  { ip: '192.168.1.31', mac: 'D8:BB:C1:22:90:4F', ms: 3, ports: [135, 445, 3389], dns: 'FRONTDESK-PC', nb: ['FRONTDESK-PC', 'WORKGROUP'] },
  { ip: '192.168.1.36', mac: '3C:22:FB:7A:01:9D', ms: 8, ports: [], mdns: svc('Maya MacBook Pro', '_companion-link._tcp', 'Mayas-MacBook-Pro', '192.168.1.36'), wifi: { radio: 1, rssi: -52, since: 5 * H + 1260, down: 310000, up: 42000 } },
  { ip: '192.168.1.42', mac: 'A2:6F:19:C4:08:3B', ms: 31, ports: [62078], dns: 'iPhone', wifi: { radio: 1, rssi: -61, since: 2 * H + 540, down: 95000, up: 8000 } },
  { ip: '192.168.1.44', mac: 'F2:8D:51:0B:AA:17', ms: 44, ports: [], dns: 'Galaxy-S24', wifi: { radio: 1, rssi: -66, since: 47 * 60, down: 12000, up: 4000 } },
  { ip: '192.168.1.50', mac: '54:60:09:E1:3C:88', ms: 9, ports: [8008, 8009], mdns: cast('Living room TV', 'Chromecast'), wifi: { radio: 1, rssi: -63, since: 26 * H, down: 2350000, up: 21000 } },
  { ip: SELF, mac: '4A:11:C0:5D:E2:70', ms: 0, ports: [], wifi: { radio: 1, rssi: -54, since: 11 * 60, down: 3000, up: 2000 } },
  { ip: '192.168.1.61', mac: '44:65:0D:70:5A:E6', ms: 14, ports: [], dns: 'echo-kitchen', wifi: { radio: 0, rssi: -70, since: 6 * 24 * H, down: 5000, up: 3000 } },
  { ip: '192.168.1.72', mac: 'EC:71:DB:35:A0:64', ms: 12, ports: [80, 554], dns: 'reolink-driveway', wifi: { radio: 0, rssi: -77, since: 3 * H + 120, down: 4000, up: 510000 } },
  { ip: '192.168.1.80', mac: '24:0A:C4:8F:12:3D', ms: 22, ports: [23, 80], dns: 'ESP_8F123D', wifi: { radio: 0, rssi: -72, since: 14 * 24 * H, down: 200, up: 200 } },
  { ip: '192.168.1.118', mac: '9E:04:7B:E3:55:C1', ms: 58, ports: [], wifi: { radio: 0, rssi: -84, since: 19 * H + 900, down: 1450000, up: 690000 } },
  { ip: '192.168.1.119', mac: 'B8:27:EB:61:0F:9A', ms: 4, ports: [22], pingable: false },
];

const APS: WifiAp[] = [
  { ssid: 'Harbour-Cafe', bssid: 'e4:95:6e:40:1a:22', rssi: -54, freq: 5180, width: 80, security: 'WPA2/WPA3' },
  { ssid: 'Harbour-Cafe', bssid: 'e4:95:6e:40:1a:21', rssi: -49, freq: 2437, width: 20, security: 'WPA2/WPA3' },
  { ssid: 'SKY7F21C', bssid: '10:13:31:aa:01:10', rssi: -61, freq: 2437, width: 20, security: 'WPA2' },
  { ssid: 'NETGEAR42', bssid: 'a0:40:a0:22:91:0c', rssi: -68, freq: 2437, width: 20, security: 'WPA2' },
  { ssid: 'BT-WholeHome', bssid: '84:26:2b:10:55:31', rssi: -72, freq: 2462, width: 20, security: 'WPA2' },
  { ssid: 'Salon Guest', bssid: '78:8a:20:ef:01:7a', rssi: -66, freq: 2412, width: 20, security: 'Open' },
  { ssid: 'DIRECT-7B-HP', bssid: '9a:e7:43:00:2b:7b', rssi: -79, freq: 2437, width: 20, security: 'WPA2' },
  { ssid: 'SKY7F21C', bssid: '10:13:31:aa:01:14', rssi: -70, freq: 5200, width: 80, security: 'WPA2' },
  { ssid: 'OfficeUpstairs', bssid: 'f4:92:bf:33:c9:01', rssi: -64, freq: 5220, width: 40, security: 'WPA3' },
];

const wobble = (n: number, f = 0.35) => Math.max(0.3, n * (1 + (Math.random() - 0.5) * f));
const IGD = 'urn:schemas-upnp-org:service:';

export class DemoNative implements Native {
  readonly kind = 'demo';
  private started = Date.now();
  private secrets = new Map<string, string>();
  private rules = new Map<string, string>();
  private staged: (() => void)[] = [];
  private kicked = new Map<string, number>();
  private loaded = false;
  /** `delay: 0` removes the simulated latency, for tests. */
  constructor(private opts: { delay?: number; password?: string } = {}) {}
  private wait = (ms: number) => sleep(ms * (this.opts.delay ?? 1));

  async netInfo(): Promise<NetInfo> {
    return { connected: true, transport: 'wifi', ip: SELF, prefix: 24, gateway: GW, dns: [GW], ipv6: [], ssid: 'Harbour-Cafe', bssid: APS[0].bssid, rssi: -54 + Math.round((Math.random() - 0.5) * 5), linkSpeed: 780, freq: 5180 };
  }
  async wifiScan() { await this.wait(900); return APS.map((a) => ({ ...a, rssi: a.rssi + Math.round((Math.random() - 0.5) * 4) })); }
  async arp() { return []; }

  async ping(o: { host: string; ttl?: number; size?: number; dontFragment?: boolean }) {
    const local = DEMO_HOSTS.find((h) => h.ip === o.host);
    if (o.host.startsWith('192.168.1.')) {
      if (!local || local.pingable === false) { await this.wait(260); return { ok: false, error: 'timeout' }; }
      const ms = wobble(local.ms); await this.wait(ms); return { ok: true, ms, ttl: 64, from: o.host };
    }
    const path = [GW, '192.168.0.1', '62.3.80.17', '62.3.80.49', '195.66.225.179'];
    if (o.ttl && o.ttl <= path.length) { const ms = wobble(2 + o.ttl * 3); await this.wait(ms); return { ok: false, ttlExceeded: true, from: path[o.ttl - 1], ms }; }
    if (o.dontFragment && (o.size ?? 0) > 1464) return { ok: false, tooBig: true };
    const ms = wobble(17 + (this.loaded ? 96 : 0)); await this.wait(ms); return { ok: true, ms, ttl: 57, from: o.host };
  }
  async tcp(o: { host: string; port: number; tls?: boolean }) {
    const h = DEMO_HOSTS.find((x) => x.ip === o.host);
    if (!h && o.host.startsWith('192.168.1.')) { await this.wait(150); return { open: false, ms: 600, error: 'timeout' }; }
    const ms = wobble(h?.ms ?? 18); await this.wait(ms);
    const open = h ? h.ports.includes(o.port) : [80, 443].includes(o.port);
    return { open, refused: open ? undefined : true, ms, cert: open && o.tls ? { subject: `CN=${o.host}`, issuer: 'CN=Demo Trust Services', notAfter: Date.now() + 61 * 864e5, sha256: 'ab'.repeat(32), protocol: 'TLSv1.3' } : undefined };
  }
  async udp(o: { host: string; port: number; data: string; timeoutMs?: number }) {
    const q = fromB64(o.data);
    const reply = (from: string, b: Uint8Array, ms = 4) => ({ from, port: o.port, data: toB64(b), ms });
    if (o.port === 53) {
      const m = decode(q), n = m.questions[0]?.name ?? '';
      const ms = wobble(o.host === GW ? 21 : 18); await this.wait(ms);
      const host = DEMO_HOSTS.find((h) => reverseName(h.ip) === n);
      if (n.endsWith('in-addr.arpa')) return [reply(o.host, encodeAnswer(m.id, host?.dns ? 0 : 3, host?.dns ? [{ name: n, type: 'PTR', data: `${host.dns}.lan` }] : []), ms)];
      if (n.startsWith('nms-')) return [reply(o.host, encodeAnswer(m.id, 3, []), ms)];
      return [reply(o.host, encodeAnswer(m.id, 0, m.questions[0].type === 'A' ? [{ name: n, type: 'A', data: '203.0.113.80' }] : []), ms)];
    }
    if (o.port === 5353) { await this.wait(1200); return DEMO_HOSTS.filter((h) => h.mdns).map((h) => reply(h.ip, encodeAnswer(0, 0, h.mdns!))); }
    if (o.port === 1900) { await this.wait(900); return DEMO_HOSTS.filter((h) => h.upnp).map((h) => reply(h.ip, ascii(`HTTP/1.1 200 OK\r\nLOCATION: http://${h.ip}:5000/rootDesc.xml\r\nSERVER: OpenWRT UPnP/1.1 MiniUPnPd/2.3\r\nST: upnp:rootdevice\r\n\r\n`))); }
    const h = DEMO_HOSTS.find((x) => x.ip === o.host);
    if (o.port === 137 && h?.nb) { await this.wait(5); return [reply(h.ip, encodeNbstat(h.nb[0], h.nb[1], h.mac))]; }
    await this.wait(Math.min(200, o.timeoutMs ?? 200));
    return [];
  }

  async http(o: HttpOpts): Promise<HttpResult> {
    const u = new URL(o.url), ms = wobble(12);
    await this.wait(ms);
    const ok = (body: string, status = 200, headers = {}): HttpResult => ({ status, headers, cookies: [], body, ms });
    if (u.pathname === '/generate_204') return ok('', 204);
    if (u.hostname !== GW) return ok('<!doctype html><title>Example</title>', 200, { server: 'demo', 'content-type': 'text/html' });
    if (u.port === '5000') return ok(this.igd(u.pathname, o));
    if (u.port) throw new Error('Connection refused');
    if (u.pathname === '/ubus') return ok(JSON.stringify(this.ubus(JSON.parse(o.body ?? '{}'))));
    if (u.pathname === '/') return ok('<html><head><meta http-equiv="refresh" content="0; URL=cgi-bin/luci/"></head></html>');
    return ok('', 404);
  }
  private totals() { const t = (Date.now() - this.started) / 1000; const sum = (k: 'down' | 'up') => DEMO_HOSTS.reduce((n, h) => n + (h.wifi && !this.isBlocked(h.mac) ? h.wifi[k] : 0), 0); return { down: Math.round(8.1e11 + t * sum('down')), up: Math.round(9.4e10 + t * sum('up')) }; }
  private igd(path: string, o: HttpOpts): string {
    if (path === '/rootDesc.xml') {
      const s = (t: string) => `<service><serviceType>${IGD}${t}</serviceType><controlURL>/ctl/${t.slice(0, 6)}</controlURL></service>`;
      return `<root><device><friendlyName>Home router</friendlyName><manufacturer>GL.iNet</manufacturer><modelName>Flint 2</modelName><serviceList>${s('WANCommonInterfaceConfig:1')}${s('WANIPConnection:1')}</serviceList></device></root>`;
    }
    const a = o.headers?.SOAPAction ?? '', t = this.totals(), r = (x: string) => `<s:Envelope><s:Body>${x}</s:Body></s:Envelope>`;
    if (a.includes('GetExternalIPAddress')) return r('<NewExternalIPAddress>192.168.0.14</NewExternalIPAddress>');
    if (a.includes('GetStatusInfo')) return r('<NewConnectionStatus>Connected</NewConnectionStatus><NewUptime>1204500</NewUptime><NewLastConnectionError>ERROR_NONE</NewLastConnectionError>');
    if (a.includes('LinkProperties')) return r('<NewLayer1DownstreamMaxBitRate>1000000000</NewLayer1DownstreamMaxBitRate><NewLayer1UpstreamMaxBitRate>1000000000</NewLayer1UpstreamMaxBitRate>');
    if (a.includes('BytesReceived')) return r(`<NewTotalBytesReceived>${t.down}</NewTotalBytesReceived>`);
    if (a.includes('BytesSent')) return r(`<NewTotalBytesSent>${t.up}</NewTotalBytesSent>`);
    if (a.includes('PortMappingEntry') && tag(o.body ?? '', 'NewPortMappingIndex') === '0') return r('<NewExternalPort>8554</NewExternalPort><NewProtocol>TCP</NewProtocol><NewInternalPort>554</NewInternalPort><NewInternalClient>192.168.1.72</NewInternalClient><NewEnabled>1</NewEnabled><NewPortMappingDescription>Reolink</NewPortMappingDescription>');
    return r('');
  }

  private isBlocked = (mac: string) => [...this.rules.values()].includes(mac);
  private ubus(req: any): object {
    const [sid, obj, method, p] = req.params ?? [];
    const res = (data?: unknown, code = 0) => ({ jsonrpc: '2.0', id: req.id, result: data === undefined ? [code] : [code, data] });
    if (obj === 'session' && method === 'login') return p.username === 'root' && p.password === (this.opts.password ?? 'demo') ? res({ ubus_rpc_session: 'd'.repeat(32) }) : res(undefined, 6);
    if (sid !== 'd'.repeat(32)) return { jsonrpc: '2.0', id: req.id, error: { code: -32002, message: 'Access denied' } };
    const t = (Date.now() - this.started) / 1000;
    const radio = (i: number) => DEMO_HOSTS.filter((h) => h.wifi?.radio === i && (this.kicked.get(h.mac) ?? 0) < Date.now());
    switch (`${obj}.${method}`) {
      case 'system.board': return res({ model: 'GL.iNet GL-MT6000 (Flint 2)', release: { description: 'OpenWrt 24.10.2' } });
      case 'system.info': return res({ uptime: 1204731 + Math.floor(t), load: [14200, 12100, 9800], memory: { total: 1021e6, free: 610e6, available: 690e6 } });
      case 'network.interface.wan.status': return res({ up: true, 'ipv4-address': [{ address: '192.168.0.14' }] });
      case 'iwinfo.devices': return res({ devices: ['phy0-ap0', 'phy1-ap0'] });
      case 'iwinfo.info': return res({ ssid: 'Harbour-Cafe', frequency: p.device === 'phy0-ap0' ? 2437 : 5180 });
      case 'iwinfo.assoclist': return res({ results: radio(p.device === 'phy0-ap0' ? 0 : 1).map((h) => {
        const blocked = this.isBlocked(h.mac), w = h.wifi!;
        return { mac: h.mac, signal: w.rssi + Math.round((Math.random() - 0.5) * 3), connected_time: Math.floor(w.since + t), rx: { bytes: Math.round(w.up * (w.since + (blocked ? 0 : t)) * wobble(1, 0.00001)), rate: 390000 }, tx: { bytes: Math.round(w.down * (w.since + (blocked ? 0 : t)) * wobble(1, 0.00001)), rate: 520000 } };
      }) });
      case 'luci-rpc.getDHCPLeases': return res({ dhcp_leases: [...DEMO_HOSTS.slice(1).map((h) => ({ macaddr: h.mac, ipaddr: h.ip, hostname: h.nb?.[0] ?? h.dns ?? undefined, expires: 30000 })), { macaddr: '5C:F9:38:11:42:0B', ipaddr: '192.168.1.133', hostname: 'Delivery-iPad', expires: 9000 }] });
      case 'luci-rpc.getHostHints': return res({ [DEMO_HOSTS[0].mac]: { ipaddrs: [GW], name: 'OpenWrt.lan' } });
      case 'uci.get': return res({ values: Object.fromEntries([...this.rules].map(([k, m]) => [k, { name: `NetMatrixScan block ${m}`, src_mac: m }])) });
      case 'uci.changes': return res({ changes: {} });
      case 'uci.add': this.staged.push(() => this.rules.set(p.name, p.values.src_mac)); return res({ section: p.name });
      case 'uci.delete': this.staged.push(() => this.rules.delete(p.section)); return res();
      case 'uci.apply': this.staged.splice(0).forEach((f) => f()); return res();
      case 'hostapd.phy0-ap0.del_client': case 'hostapd.phy1-ap0.del_client': this.kicked.set(p.addr.toUpperCase(), Date.now() + p.ban_time / 4); return res();
      case 'log.read': return res({ log: [[-40, 'hostapd: phy0-ap0: AP-STA-DISCONNECTED 9e:04:7b:e3:55:c1'], [-38, 'hostapd: phy0-ap0: AP-STA-CONNECTED 9e:04:7b:e3:55:c1'], [-12, 'dnsmasq-dhcp: DHCPACK(br-lan) 192.168.1.57 4a:11:c0:5d:e2:70'], [-3, 'dropbear: Password auth succeeded for \'root\'']].map(([s, msg]) => ({ time: Date.now() + Number(s) * 60000, msg })) });
      case 'system.reboot': case 'session.destroy': return res();
      default: return res(undefined, 4);
    }
  }

  async transfer(o: { direction: 'down' | 'up' }, onProgress?: (r: { bytes: number; ms: number }) => void) {
    const peak = (o.direction === 'down' ? 286 : 34) * 125; // bytes per ms
    let bytes = 0, ms = 0;
    this.loaded = true;
    for (let i = 0; i < 20; i++) { await this.wait(200); ms += 200; bytes += peak * 200 * Math.min(1, (i + 2) / 6) * wobble(1, 0.15); onProgress?.({ bytes, ms }); }
    this.loaded = false;
    return { bytes, ms };
  }
  async requestPermissions() { return { granted: true }; }
  async secretGet(k: string) { return this.secrets.get(k) ?? null; }
  async secretSet(k: string, v: string) { this.secrets.set(k, v); }
  async secretDelete(k: string) { this.secrets.delete(k); }
  share = webShare;
  printHtml = webPrint;
  async openUrl(url: string) { window.open(url, '_blank', 'noopener'); }
  async keepAwake() { /* nothing to keep awake */ }
}

export async function webShare(o: { filename: string; mime: string; content: string }) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([o.content], { type: o.mime }));
  a.download = o.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
export async function webPrint(o: { title: string; html: string }) {
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;width:0;height:0;border:0';
  f.srcdoc = o.html;
  document.body.append(f);
  f.onload = () => { f.contentWindow!.print(); setTimeout(() => f.remove(), 60000); };
}
