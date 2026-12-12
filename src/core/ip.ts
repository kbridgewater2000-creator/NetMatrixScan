export const ipToInt = (ip: string): number => ip.split('.').reduce((n, o) => n * 256 + Number(o), 0);
export const intToIp = (n: number): string => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
export const isIpv4 = (s: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) && s.split('.').every((o) => Number(o) < 256);

export interface Subnet { network: string; broadcast: string; mask: string; prefix: number; first: string; last: string; usable: number }

export function subnetOf(ip: string, prefix: number): Subnet {
  const size = 2 ** (32 - prefix);
  const net = Math.floor(ipToInt(ip) / size) * size;
  const bcast = net + size - 1;
  const small = prefix >= 31;
  return {
    network: intToIp(net), broadcast: intToIp(bcast), mask: intToIp(2 ** 32 - size), prefix,
    first: intToIp(small ? net : net + 1), last: intToIp(small ? bcast : bcast - 1), usable: small ? size : size - 2,
  };
}

/** Hosts to probe. Networks wider than /22 are narrowed to the /24 around `ip` so a scan stays quick and polite. */
export function scanRange(ip: string, prefix: number): { hosts: string[]; prefix: number; narrowed: boolean } {
  const narrowed = prefix < 22;
  const p = narrowed ? 24 : prefix;
  const s = subnetOf(ip, p);
  const hosts: string[] = [];
  for (let n = ipToInt(s.first); n <= ipToInt(s.last); n++) hosts.push(intToIp(n));
  return { hosts, prefix: p, narrowed };
}

const within = (ip: string, net: string, prefix: number) => subnetOf(ip, prefix).network === net;
export const isPrivate = (ip: string) => within(ip, '10.0.0.0', 8) || within(ip, '172.16.0.0', 12) || within(ip, '192.168.0.0', 16);
export const isCgnat = (ip: string) => within(ip, '100.64.0.0', 10);
export const isLinkLocal = (ip: string) => within(ip, '169.254.0.0', 16);

/** Canonical AA:BB:CC:DD:EE:FF, or undefined when it is not a real unicast MAC. */
export function normMac(mac?: string | null): string | undefined {
  if (!mac) return undefined;
  const h = mac.replace(/[^0-9a-f]/gi, '').toUpperCase();
  if (h.length !== 12 || /^0+$/.test(h) || h === '020000000000' || parseInt(h.slice(0, 2), 16) & 1) return undefined;
  return h.match(/../g)!.join(':');
}
/** Phones use a "private" (locally administered) MAC per network; blocking one is easy to sidestep. */
export const isRandomMac = (mac?: string) => !!mac && (parseInt(mac.slice(0, 2), 16) & 2) === 2;
