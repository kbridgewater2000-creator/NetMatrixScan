export function duration(sec?: number): string {
  if (sec === undefined || !Number.isFinite(sec)) return '–';
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : m ? `${m}m` : `${Math.floor(sec)}s`;
}
export function bytes(n?: number): string {
  if (n === undefined) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return `${n < 10 && i ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}
export const rate = (bytesPerSec?: number): string => {
  if (bytesPerSec === undefined) return '–';
  const b = bytesPerSec * 8;
  return b >= 1e6 ? `${(b / 1e6).toFixed(b < 1e7 ? 1 : 0)} Mbps` : b >= 1e3 ? `${Math.round(b / 1e3)} kbps` : b > 0 ? '<1 kbps' : 'idle';
};
export const mbps = (n: number) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
export const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
