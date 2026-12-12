import type { Native } from '../native/types';
import { fromB64, toB64 } from '../core/bytes';
import { normMac } from '../core/ip';

const WILDCARD = [0x20, 0x43, 0x4b, ...Array<number>(30).fill(0x41), 0];
/** NetBIOS node status. Windows PCs and NAS boxes answer with their name and MAC, no router login needed. */
export const nbstatQuery = (): Uint8Array => Uint8Array.from([0x4e, 0x4d, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...WILDCARD, 0, 0x21, 0, 1]);
export interface NbInfo { name?: string; workgroup?: string; mac?: string }

export function parseNbstat(b: Uint8Array): NbInfo {
  let p = 12;
  if ((b[p] & 0xc0) === 0xc0) p += 2;
  else { while (p < b.length && b[p]) p += b[p] + 1; p++; }
  p += 10;
  const count = b[p++];
  const out: NbInfo = {};
  for (let i = 0; i < count && p + 18 <= b.length; i++, p += 18) {
    const name = Array.from(b.subarray(p, p + 15), (c) => String.fromCharCode(c)).join('').trim();
    const group = (b[p + 16] & 0x80) !== 0;
    if (b[p + 15] !== 0) continue;
    if (group) out.workgroup ??= name; else out.name ??= name;
  }
  if (p + 6 <= b.length) out.mac = normMac(Array.from(b.subarray(p, p + 6), (x) => x.toString(16).padStart(2, '0')).join(''));
  return out;
}

/** Used by the demo network and the tests. */
export function encodeNbstat(name: string, workgroup: string, mac: string): Uint8Array {
  const pad = (s: string) => Array.from(s.padEnd(15).slice(0, 15), (c) => c.charCodeAt(0));
  return Uint8Array.from([0x4e, 0x4d, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0, ...WILDCARD, 0, 0x21, 0, 1, 0, 0, 0, 0, 0, 43,
    2, ...pad(name), 0, 4, 0, ...pad(workgroup), 0, 0x84, 0, ...mac.split(':').map((h) => parseInt(h, 16))]);
}

export async function nbstat(native: Native, ip: string): Promise<NbInfo | undefined> {
  const [r] = await native.udp({ host: ip, port: 137, data: toB64(nbstatQuery()), timeoutMs: 900 });
  try { return r && parseNbstat(fromB64(r.data)); } catch { return undefined; }
}
