import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-ignore plain JS dev tool
import { methods } from '../tools/native-node.mjs';
import { DemoNative } from '../src/native/demo';
import type { Native } from '../src/native/types';
import { blockRefusal, connect, detectBrand, setBlocked, type Brand, type Target } from '../src/routers';
import { rosDuration } from '../src/routers/mikrotik';
import { digestHeader } from '../src/routers/fritz';

/** Adapters run over real HTTP against small servers that behave like each router. */
const native = { http: methods.http } as unknown as Native;
const MAC = '9E:04:7B:E3:55:C1', OTHER = '3C:22:FB:7A:01:9D';
const victim = { ip: '192.168.1.118', mac: MAC, name: 'Stranger', type: 'phone' as const };
let server: http.Server | undefined;
afterEach(() => { server?.close(); server = undefined; });

type Req = { method: string; path: string; headers: http.IncomingHttpHeaders; body: string };
type Res = { status?: number; headers?: Record<string, string>; json?: unknown; text?: string };
async function serve(handler: (r: Req) => Res): Promise<number> {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { const r = handler({ method: req.method!, path: req.url!, headers: req.headers, body }); res.writeHead(r.status ?? 200, r.headers); res.end(r.text ?? JSON.stringify(r.json ?? null)); });
  });
  await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
  return (server.address() as AddressInfo).port;
}
const target = (brand: Brand, port: number, password = 'pw'): Target => ({ brand, host: '127.0.0.1', port, https: false, username: 'admin', password });

describe('OpenWrt', () => {
  const demo = () => new DemoNative({ delay: 0, password: 'pw' });
  const t: Target = { brand: 'openwrt', host: '192.168.1.1', https: false, username: 'root', password: 'pw' };
  it('logs in, lists, blocks, verifies and unblocks', async () => {
    const n = demo(), s = await connect(n, t);
    expect(await s.info()).toMatchObject({ model: expect.stringContaining('Flint'), wanIp: '192.168.0.14', wanUp: true });
    const c = (await s.clients()).find((x) => x.mac === MAC)!;
    expect(c).toMatchObject({ ip: '192.168.1.118', online: true, band: '2.4 GHz', wired: false }); expect(c.connectedSec).toBeGreaterThan(3600); expect(c.down!).toBeGreaterThan(c.up!);
    await setBlocked(s, victim, true, undefined, 1);
    expect((await s.clients()).find((x) => x.mac === MAC)?.blocked).toBe(true);
    await setBlocked(s, victim, false, undefined, 1);
    expect((await s.clients()).find((x) => x.mac === MAC)?.blocked).toBeFalsy();
  });
  it('rejects a wrong password', async () => { await expect(connect(demo(), { ...t, password: 'no' })).rejects.toThrow(/refused that login/); });
  it('is detected without logging in', async () => { expect(await detectBrand(demo(), '192.168.1.1')).toMatchObject({ brand: 'openwrt', https: false }); });
});

it('MikroTik: places the block first, kicks, and removes only its own rule', async () => {
  let rules: any[] = [{ '.id': '*0', dynamic: 'true', action: 'passthrough' }, { '.id': '*5', action: 'fasttrack-connection', dynamic: 'false' }];
  const calls: string[] = [];
  const port = await serve((r) => {
    if (r.headers.authorization !== `Basic ${Buffer.from('admin:pw').toString('base64')}`) return { status: 401 };
    calls.push(`${r.method} ${r.path}`);
    if (r.path === '/rest/system/resource') return { json: { version: '7.16', uptime: '1w2d3h4m5s', 'cpu-load': '7', 'free-memory': '50', 'total-memory': '100', 'board-name': 'hAP ax3' } };
    if (r.path === '/rest/interface/wifi/registration-table') return { json: [{ '.id': '*9', 'mac-address': MAC, signal: '-71', uptime: '3h20m5s', bytes: '9000,400', ssid: 'Home', band: '5ghz-ax', 'tx-rate': '1200950000' }] };
    if (r.path === '/rest/ip/dhcp-server/lease') return { json: [{ 'mac-address': MAC, address: '192.168.1.118', 'host-name': 'x', status: 'bound' }] };
    if (r.path === '/rest/ip/firewall/filter' && r.method === 'PUT') { const b = JSON.parse(r.body); expect(b['place-before']).toBe('*5'); rules = [rules[0], { '.id': '*A', ...b }, rules[1]]; return { json: rules[1] }; }
    if (r.path === '/rest/ip/firewall/filter') return { json: rules };
    if (r.method === 'DELETE' && r.path.startsWith('/rest/ip/firewall/filter/')) { rules = rules.filter((x) => x['.id'] !== decodeURIComponent(r.path.split('/').pop()!)); return { status: 204, text: '' }; }
    if (r.method === 'DELETE') return { status: 204, text: '' };
    if (r.path === '/rest/ip/arp') return { json: [] };
    return { status: 404, json: {} };
  });
  const s = await connect(native, target('mikrotik', port));
  expect((await s.clients())[0]).toMatchObject({ connectedSec: 12005, rssi: -71, down: 9000, up: 400, band: '5 GHz', linkMbps: 1201, ip: '192.168.1.118' });
  await setBlocked(s, victim, true, undefined, 1);
  expect(calls).toContain('DELETE /rest/interface/wifi/registration-table/*9');
  await setBlocked(s, victim, false, undefined, 1);
  expect(rules.map((x) => x['.id'])).toEqual(['*0', '*5']);
  await expect(connect(native, target('mikrotik', port, 'bad'))).rejects.toThrow(/refused that login/);
});
it('reads RouterOS durations', () => { expect(['1w2d3h4m5s', '01:02:03', '1d00:00:10', '3m20s500ms', undefined].map(rosDuration)).toEqual([788645, 3723, 86410, 200, undefined]); });

it('UniFi OS: carries the cookie and CSRF token, then blocks', async () => {
  const blocked = new Set<string>();
  const port = await serve((r) => {
    const ok = (data: unknown[]) => ({ json: { meta: { rc: 'ok' }, data } });
    if (r.path === '/') return { text: '<title>UniFi OS</title>' };
    if (r.path === '/api/auth/login') return JSON.parse(r.body).password === 'pw' ? { headers: { 'Set-Cookie': 'TOKEN=abc; path=/; HttpOnly', 'X-CSRF-Token': 'csrf1' }, json: {} } : { status: 403, json: {} };
    if (r.headers.cookie !== 'TOKEN=abc') return { status: 401 };
    if (r.path === '/proxy/network/api/self/sites') return ok([{ name: 'default', desc: 'Home' }]);
    if (r.path.endsWith('/stat/sta')) return ok(blocked.size ? [] : [{ mac: MAC.toLowerCase(), ip: '192.168.1.118', uptime: 4000, signal: -60, radio: 'na', tx_bytes: 500, rx_bytes: 20, tx_rate: 866000, essid: 'Home' }]);
    if (r.path.endsWith('/rest/user')) return ok([...blocked].map((mac) => ({ mac, blocked: true, hostname: 'x' })));
    if (r.path.endsWith('/cmd/stamgr')) { if (r.headers['x-csrf-token'] !== 'csrf1') return { status: 403 }; const b = JSON.parse(r.body); if (b.cmd === 'block-sta') blocked.add(b.mac); else blocked.delete(b.mac); return ok([]); }
    return { status: 404, json: {} };
  });
  const s = await connect(native, target('unifi', port));
  expect((await s.clients())[0]).toMatchObject({ mac: MAC, connectedSec: 4000, band: '5 GHz', down: 500, up: 20, linkMbps: 866 });
  await setBlocked(s, victim, true, undefined, 1);
  expect([...blocked]).toEqual([MAC.toLowerCase()]);
  await setBlocked(s, victim, false, undefined, 1);
  expect(blocked.size).toBe(0);
  await expect(connect(native, target('unifi', port, 'bad'))).rejects.toThrow(/refused that login/);
});

it('ASUS: adds a block without losing the customer\'s own parental rules', async () => {
  const nv: Record<string, string> = { MULTIFILTER_ALL: '1', MULTIFILTER_MAC: OTHER, MULTIFILTER_DEVICENAME: 'Kid laptop', MULTIFILTER_ENABLE: '1', MULTIFILTER_MACFILTER_DAYTIME_V2: 'W03E21000700&#60W04122000800' };
  const port = await serve((r) => {
    if (r.path === '/login.cgi') return decodeURIComponent(r.body.split('=')[1]) === Buffer.from('admin:pw').toString('base64') ? { json: { asus_token: 't1' } } : { json: { error_status: '3' } };
    if (r.headers.cookie !== 'asus_token=t1') return { json: { error_status: '2' } };
    if (r.path === '/applyapp.cgi') { const b = JSON.parse(decodeURIComponent(r.body)); for (const [k, v] of Object.entries<string>(b)) if (k.startsWith('MULTI')) nv[k] = v.replace(/>/g, '&#62').replace(/</g, '&#60'); return { json: { modify: '1', run_service: b.rc_service } }; }
    const hook = decodeURIComponent(r.body.slice(5));
    if (hook === 'get_clientlist()') return { json: { get_clientlist: { [MAC]: { isOnline: '1', isWL: '2', ip: '192.168.1.118', name: 'x', rssi: '-70', wlConnectTime: '01:00:05', curTx: '433' }, maclist: [MAC], ClientAPILevel: '5' } } };
    return { json: Object.fromEntries([...hook.matchAll(/nvram_get\((\w+)\)/g)].map(([, k]) => [k, nv[k] ?? ''])) };
  });
  const s = await connect(native, target('asus', port));
  expect((await s.clients())[0]).toMatchObject({ mac: MAC, connectedSec: 3605, band: '5 GHz', rssi: -70 });
  await setBlocked(s, victim, true, undefined, 1);
  expect(nv).toMatchObject({ MULTIFILTER_MAC: `${OTHER}&#62${MAC}`, MULTIFILTER_ENABLE: '1&#622', MULTIFILTER_DEVICENAME: 'Kid laptop&#62Stranger' });
  await setBlocked(s, victim, false, undefined, 1);
  expect(nv).toMatchObject({ MULTIFILTER_ALL: '1', MULTIFILTER_MAC: OTHER, MULTIFILTER_ENABLE: '1' });
  expect(nv.MULTIFILTER_MACFILTER_DAYTIME_V2).toBe('W03E21000700&#60W04122000800');
  await expect(connect(native, target('asus', port, 'bad'))).rejects.toThrow(/refused that login/);
});

describe('FRITZ!Box', () => {
  it('computes the RFC 2617 digest', () => {
    const h = digestHeader('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"', { user: 'Mufasa', pass: 'Circle Of Life', method: 'GET', uri: '/dir/index.html', nc: 1, cnonce: '0a4f113b' });
    expect(h).toContain('response="6629fae49393a05397450978507c4ef1"');
  });
  it('answers the challenge, lists and blocks by IP', async () => {
    let off = false;
    const md = (s: string) => createHash('md5').update(s).digest('hex');
    const port = await serve((r) => {
      const item = `<Item><IPAddress>192.168.1.118</IPAddress><MACAddress>${MAC}</MACAddress><Active>1</Active><HostName>x</HostName><InterfaceType>802.11</InterfaceType><X_AVM-DE_Disallow>${off ? 1 : 0}</X_AVM-DE_Disallow></Item>`;
      if (r.path === '/hosts.lua?sid=1') return { text: `<List>${item}</List>` };
      const a = r.headers.authorization ?? '', f = (n: string) => new RegExp(`\\b${n}="?([^",]+)`).exec(a)?.[1];
      if (f('response') !== md(`${md('admin:HTTPS Access:pw')}:N1:${f('nc')}:${f('cnonce')}:auth:${md(`POST:${r.path}`)}`)) return { status: 401, headers: { 'WWW-Authenticate': 'Digest realm="HTTPS Access",nonce="N1",algorithm=MD5,qop="auth"' }, text: '' };
      if (r.body.includes('GetHostListPath')) return { text: '<r><NewX_AVM-DE_HostListPath>/hosts.lua?sid=1</NewX_AVM-DE_HostListPath></r>' };
      if (r.body.includes('DisallowWANAccessByIP')) { expect(r.body).toContain('<NewIPv4Address>192.168.1.118</NewIPv4Address>'); off = r.body.includes('<NewDisallow>1</NewDisallow>'); }
      return { text: '<r><NewModelName>FRITZ!Box 7590</NewModelName><NewUpTime>99</NewUpTime></r>' };
    });
    const s = await connect(native, target('fritz', port));
    expect((await s.clients())[0]).toMatchObject({ mac: MAC, wired: false, online: true });
    await setBlocked(s, victim, true, undefined, 1); expect(off).toBe(true);
    await setBlocked(s, victim, false, undefined, 1); expect(off).toBe(false);
    await expect(connect(native, target('fritz', port, 'bad'))).rejects.toThrow(/refused that login/);
  });
});

describe('block safety', () => {
  it('never blocks the router, this phone, or an unknown MAC', () => {
    const net = { connected: true, transport: 'wifi' as const, ip: '192.168.1.57', gateway: '192.168.1.1', dns: [], ipv6: [] };
    expect(blockRefusal({ ...victim, ip: '192.168.1.1' }, net)).toMatch(/router itself/);
    expect(blockRefusal({ ...victim, ip: '192.168.1.57' }, net)).toMatch(/phone you are using/);
    expect(blockRefusal({ ...victim, mac: undefined }, net)).toMatch(/MAC/);
    expect(blockRefusal(victim, net)).toBeUndefined();
  });
  it('reports failure when the router says yes but does nothing', async () => {
    const s = { clients: async () => [{ mac: MAC, online: true }], setBlocked: async () => {} };
    await expect(setBlocked(s as never, victim, true, undefined, 1)).rejects.toThrow(/does not show the device as blocked/);
  });
});
