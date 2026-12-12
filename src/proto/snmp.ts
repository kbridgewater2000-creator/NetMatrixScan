import type { Native } from '../native/types';
import { ascii, fromB64, toB64 } from '../core/bytes';
import { normMac } from '../core/ip';

/** Minimal read-only SNMP v2c: enough to read a router's or switch's ARP table and interface counters. */
type Pdu = 0xa0 | 0xa5; // GetRequest, GetBulkRequest
const tlv = (t: number, v: number[]): number[] => [t, ...(v.length < 128 ? [v.length] : v.length < 256 ? [0x81, v.length] : [0x82, v.length >> 8, v.length & 255]), ...v];
const int = (n: number): number[] => {
  const o: number[] = [];
  do { o.unshift(n & 255); n = Math.floor(n / 256); } while (n > 0);
  if (o[0] & 0x80) o.unshift(0);
  return tlv(2, o);
};
export const encOid = (oid: string): number[] => {
  const [a, b, ...rest] = oid.split('.').map(Number);
  return tlv(6, [a * 40 + b, ...rest.flatMap((n) => {
    const o = [n % 128];
    while (n >= 128) { n = Math.floor(n / 128); o.unshift((n % 128) | 128); }
    return o;
  })]);
};
export const encodeGet = (community: string, pdu: Pdu, id: number, oid: string, bulk = 0): Uint8Array =>
  Uint8Array.from(tlv(0x30, [...int(1), ...tlv(4, [...ascii(community)]),
    ...tlv(pdu, [...int(id), ...int(0), ...int(bulk), ...tlv(0x30, tlv(0x30, [...encOid(oid), 5, 0]))])]));
/** Used by tests: a response carrying raw varbinds. */
export const encodeResponse = (id: number, vars: { oid: string; tag: number; value: number[] }[]): Uint8Array =>
  Uint8Array.from(tlv(0x30, [...int(1), ...tlv(4, [...ascii('public')]),
    ...tlv(0xa2, [...int(id), ...int(0), ...int(0), ...tlv(0x30, vars.flatMap((v) => tlv(0x30, [...encOid(v.oid), ...tlv(v.tag, v.value)])))])]));

export interface VarBind { oid: string; tag: number; raw: Uint8Array; num: number; text: string }
export function decodeResponse(b: Uint8Array): { id: number; error: number; vars: VarBind[] } {
  const read = (p: number) => {
    let len = b[p + 1], h = 2;
    if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i++) len = len * 256 + b[p + 2 + i]; h += n; }
    if (!(p + h + len <= b.length)) throw new Error('Truncated SNMP message');
    return { tag: b[p], s: p + h, e: p + h + len };
  };
  const num = (s: number, e: number) => { let n = 0; for (let i = s; i < e; i++) n = n * 256 + b[i]; return n; };
  const msg = read(0), ver = read(msg.s), com = read(ver.e), pdu = read(com.e), id = read(pdu.s), err = read(id.e), idx = read(err.e), list = read(idx.e);
  const vars: VarBind[] = [];
  for (let p = list.s; p < list.e;) {
    const vb = read(p), o = read(vb.s), v = read(o.e);
    const parts = [Math.floor(b[o.s] / 40), b[o.s] % 40];
    let n = 0;
    for (let i = o.s + 1; i < o.e; i++) { n = n * 128 + (b[i] & 127); if (!(b[i] & 128)) { parts.push(n); n = 0; } }
    const raw = b.slice(v.s, v.e);
    vars.push({ oid: parts.join('.'), tag: v.tag, raw, num: num(v.s, v.e), text: new TextDecoder().decode(raw) });
    p = vb.e;
  }
  return { id: num(id.s, id.e), error: num(err.s, err.e), vars };
}

export interface SnmpInterface { index: string; name: string; up: boolean; speedMbps: number; rx: number; tx: number; errors: number }

export class Snmp {
  private id = 1;
  constructor(private native: Native, private host: string, private community: string) {}

  private async ask(pdu: Pdu, oid: string, bulk = 0): Promise<VarBind[] | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const id = this.id++;
      const replies = await this.native.udp({ host: this.host, port: 161, data: toB64(encodeGet(this.community, pdu, id, oid, bulk)), timeoutMs: 1800 });
      for (const r of replies) {
        try { const d = decodeResponse(fromB64(r.data)); if (d.id === id) return d.vars; } catch { /* retry */ }
      }
    }
    return undefined;
  }
  async get(oid: string) { const v = (await this.ask(0xa0, oid))?.[0]; return v && v.tag < 0x80 ? v : undefined; }

  async walk(root: string, max = 2000): Promise<VarBind[]> {
    const out: VarBind[] = [];
    let cur = root;
    while (out.length < max) {
      const vars = await this.ask(0xa5, cur, 20);
      if (!vars?.length) break;
      for (const v of vars) {
        if (!v.oid.startsWith(`${root}.`) || v.tag >= 0x80 || v.oid === cur) return out;
        out.push(v);
        cur = v.oid;
      }
    }
    return out;
  }
  async arp(): Promise<{ ip: string; mac: string }[]> {
    return (await this.walk('1.3.6.1.2.1.4.22.1.2')).flatMap((v) => {
      const mac = normMac(Array.from(v.raw, (x) => x.toString(16).padStart(2, '0')).join(''));
      return mac ? [{ ip: v.oid.split('.').slice(-4).join('.'), mac }] : [];
    });
  }
  async interfaces(): Promise<SnmpInterface[]> {
    const [names, status, speed, inn, out, inErr] = await Promise.all(['2', '8', '5', '10', '16', '14'].map((c) => this.walk(`1.3.6.1.2.1.2.2.1.${c}`, 100)));
    const pick = (l: VarBind[], i: string) => l.find((v) => v.oid.endsWith(`.${i}`))?.num ?? 0;
    return names.map((n) => {
      const i = n.oid.split('.').pop()!;
      return { index: i, name: n.text.replace(/\0/g, ''), up: pick(status, i) === 1, speedMbps: pick(speed, i) / 1e6, rx: pick(inn, i), tx: pick(out, i), errors: pick(inErr, i) };
    });
  }
}
