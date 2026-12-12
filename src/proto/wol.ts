import type { Native } from '../native/types';
import { toB64 } from '../core/bytes';

export const magicPacket = (mac: string): Uint8Array => {
  const m = mac.split(':').map((h) => parseInt(h, 16));
  return Uint8Array.from([...Array<number>(6).fill(255), ...Array.from({ length: 16 }, () => m).flat()]);
};
export const wake = (native: Native, mac: string, broadcast: string) =>
  native.udp({ host: broadcast, port: 9, data: toB64(magicPacket(mac)), timeoutMs: 50, broadcast: true });
