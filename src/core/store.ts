import type { Device, DeviceTag } from './types';
import type { HealthReport, SpeedResult } from './diagnose';

/** One customer site. Stays on the device; router passwords are never part of it. */
export interface Job {
  id: string;
  customer: string;
  site?: string;
  notes?: string;
  createdAt: number;
  /** When the technician confirmed the customer agreed to the work. */
  consentAt: number;
  tags: Record<string, DeviceTag>;
  devices: Device[];
  scannedAt?: number;
  /** Device list from the scan before the last, for "what changed". */
  previous?: { at: number; devices: Device[] };
  health?: HealthReport;
  speed: SpeedResult[];
  log: { at: number; text: string }[];
  router?: { brand: string; host: string; port?: number; https: boolean; username: string; pin?: string };
}

const KEY = 'nms.jobs.v1', ACTIVE = 'nms.active.v1';
export const tagKey = (d: { mac?: string; ip: string }) => d.mac ?? d.ip;

export function loadJobs(): Job[] {
  try { const j = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(j) ? j : []; } catch { return []; }
}
export const saveJobs = (jobs: Job[]) => localStorage.setItem(KEY, JSON.stringify(jobs));
export const loadActive = () => localStorage.getItem(ACTIVE) ?? undefined;
export const saveActive = (id?: string) => (id ? localStorage.setItem(ACTIVE, id) : localStorage.removeItem(ACTIVE));

export const newJob = (customer: string, site?: string): Job => ({
  id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, customer, site, createdAt: Date.now(), consentAt: Date.now(), tags: {}, devices: [], speed: [],
  log: [{ at: Date.now(), text: 'Job opened. Customer permission confirmed.' }],
});
