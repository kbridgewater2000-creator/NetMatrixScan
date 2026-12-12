import type { Native } from '../native/types';
import { fromB64, toB64 } from '../core/bytes';

export const TYPES = { A: 1, NS: 2, CNAME: 5, SOA: 6, PTR: 12, MX: 15, TXT: 16, AAAA: 28, SRV: 33 } as const;
export type DnsType = keyof typeof TYPES;
const NAMES = Object.fromEntries(Object.entries(TYPES).map(([k, v]) => [v, k])) as Record<number, DnsType>;

export interface DnsRecord { name: string; type: string; ttl: number; data: string; port?: number; txt?: Record<string, string> }
export interface DnsMessage { id: number; rcode: number; response: boolean; questions: { name: string; type: string }[]; records: DnsRecord[] }

const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const encName = (name: string): number[] => {
  const out: number[] = [];
  for (const label of name.replace(/\.$/, '').split('.')) {
    const b = new TextEncoder().encode(label);
    if (!b.length || b.length > 63) throw new Error(`Not a valid host name: ${name}`);
    out.push(b.length, ...b);
  }
  return [...out, 0];
};

export function encodeQuery(questions: { name: string; type: DnsType }[], opts: { id?: number; recurse?: boolean; unicastReply?: boolean } = {}): Uint8Array {
  return Uint8Array.from([
    ...u16(opts.id ?? 0), ...u16(opts.recurse === false ? 0 : 0x0100), ...u16(questions.length), 0, 0, 0, 0, 0, 0,
    ...questions.flatMap((q) => [...encName(q.name), ...u16(TYPES[q.type]), ...u16(opts.unicastReply ? 0x8001 : 1)]),
  ]);
}

export interface AnswerSpec { name: string; type: 'A' | 'PTR' | 'SRV' | 'TXT'; data?: string; port?: number; txt?: Record<string, string> }
/** Used by the demo network and the tests to answer queries. */
export function encodeAnswer(id: number, rcode: number, records: AnswerSpec[]): Uint8Array {
  const body = records.flatMap((r) => {
    let d: number[];
    if (r.type === 'A') d = r.data!.split('.').map(Number);
    else if (r.type === 'SRV') d = [0, 0, 0, 0, ...u16(r.port ?? 0), ...encName(r.data!)];
    else if (r.type === 'TXT') d = Object.entries(r.txt ?? {}).flatMap(([k, v]) => { const b = new TextEncoder().encode(`${k}=${v}`); return [b.length, ...b]; });
    else d = encName(r.data!);
    return [...encName(r.name), ...u16(TYPES[r.type]), 0, 1, 0, 0, 0, 120, ...u16(d.length), ...d];
  });
  return Uint8Array.from([...u16(id), ...u16(0x8180 | rcode), 0, 0, ...u16(records.length), 0, 0, 0, 0, ...body]);
}

function ipv6Text(dv: DataView, p: number): string {
  const groups = Array.from({ length: 8 }, (_, k) => dv.getUint16(p + k * 2).toString(16));
  const zeros = groups.join(':').match(/(?:^|:)0(?::0)+(?=:|$)/g)?.sort((a, b) => b.length - a.length)[0];
  return zeros ? groups.join(':').replace(zeros, ':').replace(/^:(?!:)/, '::').replace(/:$/, '::').replace(/:{3,}/, '::') : groups.join(':');
}

export function decode(b: Uint8Array): DnsMessage {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 12;
  const name = (): string => {
    const labels: string[] = [];
    let q = p, jumped = false, hops = 0;
    for (;;) {
      const n = b[q];
      if (n === undefined) throw new Error('Truncated DNS name');
      if (n === 0) { q++; break; }
      if ((n & 0xc0) === 0xc0) {
        if (++hops > 20) throw new Error('DNS compression loop');
        const to = ((n & 0x3f) << 8) | b[q + 1];
        if (!jumped) p = q + 2;
        jumped = true;
        q = to;
        continue;
      }
      labels.push(new TextDecoder().decode(b.subarray(q + 1, q + 1 + n)));
      q += n + 1;
    }
    if (!jumped) p = q;
    return labels.join('.');
  };
  const flags = dv.getUint16(2);
  const questions: DnsMessage['questions'] = [];
  for (let i = 0; i < dv.getUint16(4); i++) {
    const n = name(), t = dv.getUint16(p);
    questions.push({ name: n, type: NAMES[t] ?? String(t) });
    p += 4;
  }
  const records: DnsRecord[] = [];
  const total = dv.getUint16(6) + dv.getUint16(8) + dv.getUint16(10);
  for (let i = 0; i < total && p < b.length; i++) {
    const n = name();
    const t = dv.getUint16(p), ttl = dv.getUint32(p + 4), len = dv.getUint16(p + 8);
    p += 10;
    const end = p + len;
    const r: DnsRecord = { name: n, type: NAMES[t] ?? String(t), ttl, data: '' };
    if (t === TYPES.A) r.data = Array.from(b.subarray(p, p + 4)).join('.');
    else if (t === TYPES.AAAA) r.data = ipv6Text(dv, p);
    else if (t === TYPES.PTR || t === TYPES.CNAME || t === TYPES.NS || t === TYPES.SOA) r.data = name();
    else if (t === TYPES.MX) { const pref = dv.getUint16(p); p += 2; r.data = `${pref} ${name()}`; }
    else if (t === TYPES.SRV) { r.port = dv.getUint16(p + 4); p += 6; r.data = name(); }
    else if (t === TYPES.TXT) {
      r.txt = {};
      const parts: string[] = [];
      for (let q = p; q < end; q += b[q] + 1) {
        const s = new TextDecoder().decode(b.subarray(q + 1, q + 1 + b[q]));
        if (!s) continue;
        parts.push(s);
        const eq = s.indexOf('=');
        if (eq > 0) r.txt[s.slice(0, eq).toLowerCase()] = s.slice(eq + 1);
      }
      r.data = parts.join(' ');
    }
    p = end;
    records.push(r);
  }
  return { id: dv.getUint16(0), rcode: flags & 15, response: (flags & 0x8000) !== 0, questions, records };
}

export const reverseName = (ip: string) => `${ip.split('.').reverse().join('.')}.in-addr.arpa`;
export const RCODES: Record<number, string> = { 0: 'OK', 1: 'format error', 2: 'server failure', 3: 'name does not exist', 5: 'refused' };

export interface LookupResult { ok: boolean; ms?: number; rcode?: number; records: DnsRecord[]; error?: string }
export async function lookup(native: Native, server: string, name: string, type: DnsType = 'A', timeoutMs = 2500): Promise<LookupResult> {
  const id = 1 + Math.floor(Math.random() * 65534);
  const replies = await native.udp({ host: server, port: 53, data: toB64(encodeQuery([{ name, type }], { id })), timeoutMs });
  for (const r of replies) {
    try {
      const m = decode(fromB64(r.data));
      if (m.id === id) return { ok: m.rcode === 0, rcode: m.rcode, ms: r.ms, records: m.records };
    } catch { /* malformed reply */ }
  }
  return { ok: false, records: [], error: 'No answer' };
}
