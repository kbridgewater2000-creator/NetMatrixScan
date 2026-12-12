import { isRandomMac } from './ip';

let table: Map<string, string> | undefined;

export function loadVendors(text: string): void {
  table = new Map();
  for (const line of text.split('\n')) {
    const [name, prefixes] = line.split('\t');
    for (let i = 0; i + 6 <= (prefixes?.length ?? 0); i += 6) table.set(prefixes.slice(i, i + 6), name);
  }
}
/** A private (randomised) MAC carries no vendor, so none is returned for it. */
export const vendorOf = (mac?: string): string | undefined =>
  mac && !isRandomMac(mac) ? table?.get(mac.replace(/:/g, '').slice(0, 6)) : undefined;
