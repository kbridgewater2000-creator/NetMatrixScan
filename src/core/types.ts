export type DeviceType =
  | 'router' | 'ap' | 'switch' | 'phone' | 'tablet' | 'computer' | 'tv' | 'speaker' | 'printer' | 'camera'
  | 'nas' | 'console' | 'iot' | 'voip' | 'server' | 'unknown';

/** What the router says about one client. Directions are from the customer's side: down = to the device. */
export interface RouterClient {
  mac: string;
  ip?: string;
  name?: string;
  online: boolean;
  wired?: boolean;
  /** Seconds since the device joined, as reported by the router. */
  connectedSec?: number;
  rssi?: number;
  band?: string;
  ssid?: string;
  /** Running byte totals for this session. */
  down?: number;
  up?: number;
  linkMbps?: number;
  blocked?: boolean;
  vendor?: string;
}

export interface Device {
  ip: string;
  mac?: string;
  name?: string;
  nameSource?: string;
  vendor?: string;
  model?: string;
  os?: string;
  type: DeviceType;
  randomMac?: boolean;
  online: boolean;
  isGateway?: boolean;
  isSelf?: boolean;
  rttMs?: number;
  openPorts: number[];
  services: string[];
  firstSeen: number;
  lastSeen: number;
  router?: RouterClient;
}

/** Technician-entered facts about a device, kept per customer. */
export interface DeviceTag { label?: string; trust?: 'known' | 'unknown'; note?: string }

export type Severity = 'ok' | 'info' | 'warn' | 'bad';
export interface Finding {
  id: string;
  title: string;
  severity: Severity;
  /** The measurement behind the verdict. */
  evidence: string;
  /** What to do about it, in the order to try. */
  fix?: string[];
}
