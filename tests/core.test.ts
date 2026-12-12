import { describe, expect, it } from 'vitest';
import { intToIp, ipToInt, isCgnat, isPrivate, isRandomMac, normMac, scanRange, subnetOf } from '../src/core/ip';
import { md5 } from '../src/core/md5';
import { decode, encodeAnswer, encodeQuery } from '../src/proto/dns';
import { encodeNbstat, parseNbstat } from '../src/proto/nbns';
import { decodeResponse, encodeGet, encodeResponse, Snmp } from '../src/proto/snmp';
import { magicPacket } from '../src/proto/wol';
import { tag, tags } from '../src/core/xml';
import { bestChannel, channelOf, channelScores, healthCheck, pathMtu, pingStats, speedTest, traceroute, wifiFindings } from '../src/core/diagnose';
import { DemoNative, DEMO_HOSTS } from '../src/native/demo';
import { diffDevices, mergeRouter, scan } from '../src/core/scanner';
import { classify } from '../src/core/identify';
import { devicesCsv, reportHtml } from '../src/core/report';
import { newJob } from '../src/core/store';
import { fromB64, hex, toB64 } from '../src/core/bytes';

describe('addresses', () => {
  it('computes subnets', () => {
    expect(subnetOf('192.168.1.57', 24)).toMatchObject({ network: '192.168.1.0', broadcast: '192.168.1.255', mask: '255.255.255.0', first: '192.168.1.1', last: '192.168.1.254', usable: 254 });
    expect(subnetOf('10.1.2.3', 22)).toMatchObject({ network: '10.1.0.0', broadcast: '10.1.3.255', usable: 1022 });
    expect(subnetOf('10.0.0.1', 31).usable).toBe(2);
    expect(subnetOf('1.2.3.4', 0)).toMatchObject({ network: '0.0.0.0', broadcast: '255.255.255.255', mask: '0.0.0.0' });
    expect(intToIp(ipToInt('255.254.0.9'))).toBe('255.254.0.9');
  });
  it('narrows wide networks', () => {
    expect(scanRange('10.20.30.40', 8)).toMatchObject({ prefix: 24, narrowed: true });
    expect(scanRange('10.20.30.40', 8).hosts).toHaveLength(254);
    expect(scanRange('10.20.30.40', 23)).toMatchObject({ narrowed: false });
  });
  it('knows private and carrier ranges', () => {
    expect(isPrivate('172.31.255.1')).toBe(true); expect(isPrivate('172.32.0.1')).toBe(false);
    expect(isCgnat('100.64.0.1')).toBe(true); expect(isCgnat('100.128.0.1')).toBe(false);
  });
  it('normalises MACs and spots private ones', () => {
    expect(normMac('a-b')).toBeUndefined(); expect(normMac('aabb.ccdd.ee0f')).toBe('AA:BB:CC:DD:EE:0F');
    expect(normMac('ff:ff:ff:ff:ff:ff')).toBeUndefined(); expect(normMac('01:00:5e:00:00:fb')).toBeUndefined(); expect(normMac('02:00:00:00:00:00')).toBeUndefined();
    expect(isRandomMac('A2:6F:19:C4:08:3B')).toBe(true); expect(isRandomMac('3C:22:FB:7A:01:9D')).toBe(false);
  });
});

describe('protocols', () => {
  it('matches the RFC 1321 MD5 vectors', () => {
    expect(md5('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0');
    expect(md5('12345678901234567890123456789012345678901234567890123456789012345678901234567890')).toBe('57edf4a22be3c955ac49da2e2107b67a');
  });
  it('round-trips DNS and follows compression', () => {
    expect(decode(encodeQuery([{ name: 'example.com', type: 'MX' }], { id: 77 }))).toMatchObject({ id: 77, response: false, questions: [{ name: 'example.com', type: 'MX' }] });
    const a = decode(encodeAnswer(5, 0, [{ name: 'x.lan', type: 'A', data: '10.0.0.9' }, { name: 'y', type: 'SRV', data: 'h.local', port: 99 }, { name: 'z', type: 'TXT', txt: { fn: 'Café TV' } }]));
    expect(a.records.map((r) => r.data)).toEqual(['10.0.0.9', 'h.local', 'fn=Café TV']);
    // "a.b" then a pointer back to offset 12
    const raw = Uint8Array.from([0, 1, 0x81, 0x80, 0, 1, 0, 1, 0, 0, 0, 0, 1, 97, 1, 98, 0, 0, 28, 0, 1, 0xc0, 12, 0, 28, 0, 1, 0, 0, 0, 9, 0, 16, 0x26, 6, 0x47, 0, 0x47, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x11, 0x11]);
    expect(decode(raw).records[0]).toMatchObject({ name: 'a.b', type: 'AAAA', data: '2606:4700:4700::1111' });
  });
  it('refuses a DNS pointer loop', () => {
    expect(() => decode(Uint8Array.from([0, 0, 0x80, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xc0, 12, 0, 1, 0, 1]))).toThrow(/loop/);
  });
  it('reads NetBIOS names and MACs', () => {
    expect(parseNbstat(encodeNbstat('OFFICE-NAS', 'WORKGROUP', '00:11:32:8C:51:0E'))).toEqual({ name: 'OFFICE-NAS', workgroup: 'WORKGROUP', mac: '00:11:32:8C:51:0E' });
  });
  it('encodes SNMP as net-snmp does, and walks a table', async () => {
    expect(hex(encodeGet('public', 0xa0, 1, '1.3.6.1.2.1.1.1.0'))).toBe('302602010104067075626c6963a01902010102010002010030' + '0e300c06082b060102010101000500');
    const rows = [['1.3.6.1.2.1.4.22.1.2.3.192.168.1.10', [0x00, 0x11, 0x32, 0x8c, 0x51, 0x0e]], ['1.3.6.1.2.1.4.22.1.2.3.192.168.1.31', [0xd8, 0xbb, 0xc1, 0x22, 0x90, 0x4f]], ['1.3.6.1.2.1.4.22.1.3.3.192.168.1.10', [1]]] as [string, number[]][];
    const fake = Object.assign(new DemoNative(), { udp: async (o: { data: string }) => {
      const q = decodeResponse(fromB64(o.data)), from = q.vars[0].oid;
      const i = rows.findIndex((r) => r[0] === from) + 1;
      return [{ from: 'x', port: 161, ms: 1, data: toB64(encodeResponse(q.id, rows.slice(i, i + 1).map(([oid, value]) => ({ oid, tag: 4, value })))) }];
    } });
    expect(await new Snmp(fake as never, 'x', 'public').arp()).toEqual([{ ip: '192.168.1.10', mac: '00:11:32:8C:51:0E' }, { ip: '192.168.1.31', mac: 'D8:BB:C1:22:90:4F' }]);
  });
  it('builds a Wake-on-LAN packet', () => { const p = magicPacket('00:11:32:8C:51:0E'); expect(p).toHaveLength(102); expect(hex(p.slice(96))).toBe('0011328c510e'); });
  it('reads namespaced XML', () => { expect(tag('<u:a><x:Name t="1">A &amp; B&#62;</x:Name></u:a>', 'Name')).toBe('A & B>'); expect(tags('<i>1</i><i>2</i>', 'i')).toEqual(['1', '2']); });
});

describe('diagnostics', () => {
  const native = new DemoNative({ delay: 0 });
  it('summarises ping', () => { expect(pingStats('h', [10, null, 20, 10])).toMatchObject({ sent: 4, received: 3, loss: 25, min: 10, max: 20, jitter: 10 }); });
  it('maps Wi-Fi channels', () => { expect([2412, 2484, 5180, 5955].map(channelOf)).toEqual([1, 14, 36, 1]); });
  it('recommends the emptiest channel', async () => { const s = channelScores((await native.wifiScan()).filter((a) => a.ssid !== 'Harbour-Cafe'), '2.4 GHz'); expect(bestChannel(s).channel).not.toBe(6); });
  it('flags open Wi-Fi', () => {
    const f = wifiFindings({ connected: true, transport: 'wifi', dns: [], ipv6: [], bssid: 'AA', freq: 2437 }, [{ ssid: 'x', bssid: 'aa', rssi: -40, freq: 2437, security: 'Open' }]);
    expect(f.find((x) => x.id === 'wifi-security')?.severity).toBe('bad');
  });
  it('traces a route and finds the MTU', async () => {
    const hops = await traceroute(native, '1.1.1.1');
    expect(hops.map((h) => h.ip)).toEqual(['192.168.1.1', '192.168.0.1', '62.3.80.17', '62.3.80.49', '195.66.225.179', '1.1.1.1']);
    expect(await pathMtu(native, '1.1.1.1')).toBe(1492);
  });
  it('finds the double NAT on the demo network', async () => {
    const r = await healthCheck(native);
    expect(r.findings.find((f) => f.id === 'nat')?.title).toMatch(/double NAT/);
    expect(r.findings.find((f) => f.id === 'upnp')?.severity).toBe('warn');
    expect(r.verdict.severity).toBe('warn');
  }, 20000);
  it('places the fault: no address, dead internet, dead DNS', async () => {
    const base = await native.netInfo();
    const make = (o: object) => Object.assign(new DemoNative({ delay: 0 }), o) as DemoNative;
    expect((await healthCheck(make({ netInfo: async () => ({ ...base, ip: '169.254.9.9' }) }))).verdict.title).toMatch(/between this device and the router/);
    const demo = new DemoNative({ delay: 0 });
    const lanOnly = make({ ping: (o: { host: string }) => (o.host.startsWith('192.168.1.') ? demo.ping(o) : Promise.resolve({ ok: false })), tcp: async () => ({ open: false, ms: 1 }) });
    expect((await healthCheck(lanOnly)).verdict.title).toMatch(/internet side/);
    const noDns = make({ udp: async (o: { host: string; port: number; data: string }) => (o.port === 53 && o.host === '192.168.1.1' ? [] : demo.udp(o)) });
    expect((await healthCheck(noDns)).verdict.title).toMatch(/DNS/);
  }, 30000);
  it('measures speed', async () => { const r = await speedTest(native, () => {}); expect(r.downMbps).toBeGreaterThan(150); expect(r.upMbps).toBeGreaterThan(15); expect(r.error).toBeUndefined(); }, 20000);
});

describe('scan', () => {
  it('finds, names and classifies every demo device, including one that ignores ping', async () => {
    const native = new DemoNative({ delay: 0 });
    let last = 0;
    const r = await scan(native, await native.netInfo(), { onProbe: (_ip, _a, done) => { last = done; } });
    expect(last).toBe(254);
    expect(r.devices).toHaveLength(DEMO_HOSTS.length);
    const at = (ip: string) => r.devices.find((d) => d.ip === `192.168.1.${ip}`)!;
    expect(at('1').type).toBe('router'); expect(at('119').online).toBe(true);
    expect(at('23')).toMatchObject({ name: 'Brother HL-L2350DW', type: 'printer' });
    expect(at('50')).toMatchObject({ name: 'Living room TV', type: 'tv' });
    expect(at('31')).toMatchObject({ name: 'FRONTDESK-PC', mac: 'D8:BB:C1:22:90:4F', type: 'computer' });
    expect(at('72').type).toBe('camera'); expect(at('42').type).toBe('phone');
  });
  it('survives probes that throw', async () => {
    const native = new DemoNative({ delay: 0 }), boom = async () => { throw new Error('socket'); };
    const r = await scan(Object.assign(new DemoNative({ delay: 0 }), { udp: boom, arp: boom }), await native.netInfo());
    expect(r.devices.length).toBeGreaterThan(8);
  });
  it('classifies by name before vendor', () => {
    expect(classify({ ip: '', online: true, openPorts: [], services: [], firstSeen: 0, lastSeen: 0, type: 'unknown', name: 'Samsung TV', vendor: 'Espressif' })).toBe('tv');
  });
  it('merges router clients and reports changes', async () => {
    const native = new DemoNative({ delay: 0 }), net = await native.netInfo(), { devices } = await scan(native, net);
    const merged = mergeRouter(devices, [{ mac: '9E:04:7B:E3:55:C1', ip: '192.168.1.118', online: true, connectedSec: 60 }, { mac: '5C:F9:38:11:42:0B', ip: '192.168.1.133', name: 'iPad', online: false }], net);
    expect(merged.find((d) => d.ip === '192.168.1.118')).toMatchObject({ mac: '9E:04:7B:E3:55:C1', randomMac: true, router: { connectedSec: 60 } });
    expect(merged.find((d) => d.name === 'iPad')?.online).toBe(false);
    // an address reused by a different device must not inherit the old one's identity
    const reused = mergeRouter([{ ...devices[1], mac: 'D8:BB:C1:22:90:4F' }], [{ mac: '3C:22:FB:7A:01:9D', ip: devices[1].ip, online: true }], net);
    expect(reused).toHaveLength(2);
    expect(diffDevices(devices.slice(1), devices).added).toHaveLength(1);
  });
});

describe('report', () => {
  it('escapes hostile device names in HTML and CSV', () => {
    const job = { ...newJob('A & B'), devices: [{ ip: '10.0.0.2', name: '<img src=x onerror=alert(1)>', online: true, openPorts: [], services: [], firstSeen: 0, lastSeen: 0, type: 'unknown' as const }, { ip: '10.0.0.3', name: '=HYPERLINK("http://x")', online: true, openPorts: [], services: [], firstSeen: 0, lastSeen: 0, type: 'unknown' as const }] };
    expect(reportHtml(job)).not.toContain('<img');
    expect(devicesCsv(job)).toContain(`"'=HYPERLINK(""http://x"")"`);
  });
});
