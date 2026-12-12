/**
 * The one boundary between the app and the operating system. Everything above it is plain
 * TypeScript, so the same engine runs on Android, on the desktop dev bridge, in the demo
 * and in unit tests. Binary payloads are base64.
 */
export interface NetInfo {
  connected: boolean;
  transport: 'wifi' | 'ethernet' | 'cellular' | 'vpn' | 'other' | 'none';
  ip?: string;
  prefix?: number;
  gateway?: string;
  dns: string[];
  ipv6: string[];
  ssid?: string;
  bssid?: string;
  rssi?: number;
  /** Link rate in Mbps */
  linkSpeed?: number;
  /** Channel centre frequency in MHz */
  freq?: number;
  vpnActive?: boolean;
  privateDns?: string;
  /** True when Android hides Wi-Fi details until location permission is granted. */
  needsLocation?: boolean;
}
export interface WifiAp { ssid: string; bssid: string; rssi: number; freq: number; width?: number; security: string }
export interface PingOpts { host: string; timeoutMs?: number; ttl?: number; size?: number; dontFragment?: boolean }
export interface PingReply { ok: boolean; ms?: number; from?: string; ttlExceeded?: boolean; tooBig?: boolean; ttl?: number; error?: string }
export interface TcpOpts { host: string; port: number; timeoutMs?: number; send?: string; readMs?: number; tls?: boolean }
export interface CertInfo { subject: string; issuer: string; notAfter: number; sha256: string; protocol?: string }
export interface TcpResult { open: boolean; refused?: boolean; ms: number; data?: string; cert?: CertInfo; error?: string }
export interface UdpOpts {
  host: string; port: number; data: string; timeoutMs?: number;
  /** Collect every reply until the timeout instead of returning on the first. */
  multi?: boolean;
  broadcast?: boolean;
}
export interface UdpReply { from: string; port: number; data: string; ms: number }
export interface HttpOpts {
  url: string; method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number;
  /** SHA-256 of a self-signed certificate the technician has accepted. */
  pin?: string;
}
export interface HttpResult {
  status: number; headers: Record<string, string>; cookies: string[]; body: string; ms: number;
  /** Set instead of a response when the certificate is not trusted: its SHA-256. */
  untrustedCert?: string;
}
export interface TransferOpts { url: string; direction: 'down' | 'up'; seconds: number; streams: number }
export interface TransferResult { bytes: number; ms: number; error?: string }
export interface ArpEntry { ip: string; mac: string }

export interface Native {
  kind: 'android' | 'bridge' | 'demo';
  netInfo(): Promise<NetInfo>;
  wifiScan(): Promise<WifiAp[]>;
  arp(): Promise<ArpEntry[]>;
  ping(o: PingOpts): Promise<PingReply>;
  tcp(o: TcpOpts): Promise<TcpResult>;
  udp(o: UdpOpts): Promise<UdpReply[]>;
  http(o: HttpOpts): Promise<HttpResult>;
  transfer(o: TransferOpts, onProgress?: (r: TransferResult) => void): Promise<TransferResult>;
  requestPermissions(): Promise<{ granted: boolean }>;
  secretGet(key: string): Promise<string | null>;
  secretSet(key: string, value: string): Promise<void>;
  secretDelete(key: string): Promise<void>;
  share(o: { filename: string; mime: string; content: string }): Promise<void>;
  printHtml(o: { title: string; html: string }): Promise<void>;
  openUrl(url: string): Promise<void>;
  keepAwake(on: boolean): Promise<void>;
}
