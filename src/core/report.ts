import type { Job } from './store';
import { tagKey } from './store';
import { auditDevices } from './diagnose';
import { TYPE_LABEL } from './identify';
import { duration, mbps, when } from './format';
import { esc } from './xml';

const SEV = { ok: 'OK', info: 'Note', warn: 'Attention', bad: 'Fault' } as const;

export function reportHtml(job: Job): string {
  const speed = job.speed.at(-1);
  const findings = [...(job.health?.findings ?? []), ...auditDevices(job.devices)];
  const order = { bad: 0, warn: 1, info: 2, ok: 3 };
  const online = job.devices.filter((d) => d.online);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Network report: ${esc(job.customer)}</title><style>
body{font:14px/1.5 system-ui,sans-serif;color:#14201d;max-width:820px;margin:32px auto;padding:0 20px}h1{font-size:24px;margin:0}h2{font-size:16px;margin:28px 0 8px;border-bottom:2px solid #14201d;padding-bottom:4px}
p{margin:4px 0}table{width:100%;border-collapse:collapse;font-size:12.5px}th,td{text-align:left;padding:6px 8px 6px 0;border-bottom:1px solid #ccd5d1;vertical-align:top}code{font-family:ui-monospace,monospace}
.sev{font-weight:700;white-space:nowrap}.bad{color:#a3231a}.warn{color:#8a5200}.ok{color:#14653c}.info{color:#40524c}ol{margin:4px 0 0;padding-left:18px}tr{break-inside:avoid}</style></head><body>
<h1>Network report</h1><p><strong>${esc(job.customer)}</strong>${job.site ? `, ${esc(job.site)}` : ''}</p><p>${esc(when(Date.now()))}</p>
${job.notes ? `<h2>Technician notes</h2><p style="white-space:pre-wrap">${esc(job.notes)}</p>` : ''}
${job.health ? `<h2>Result</h2><p class="${job.health.verdict.severity}"><strong>${esc(job.health.verdict.title)}</strong></p><p>${esc(job.health.verdict.detail)}</p>` : ''}
${speed ? `<h2>Speed</h2><p>${mbps(speed.downMbps)} Mbps down, ${mbps(speed.upMbps)} Mbps up${speed.idleMs !== undefined ? `, ${Math.round(speed.idleMs)} ms latency` : ''}${speed.grade ? `, bufferbloat grade ${esc(speed.grade)}` : ''}. Measured ${esc(when(speed.at))}.</p>` : ''}
${findings.length ? `<h2>Findings</h2><table>${findings.sort((a, b) => order[a.severity] - order[b.severity]).map((f) => `<tr><td class="sev ${f.severity}">${SEV[f.severity]}</td><td><strong>${esc(f.title)}</strong><br>${esc(f.evidence)}${f.fix && f.severity !== 'ok' ? `<ol>${f.fix.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}</td></tr>`).join('')}</table>` : ''}
${job.devices.length ? `<h2>Devices (${online.length} online)</h2><table><tr><th>Name</th><th>IP address</th><th>MAC address</th><th>Maker and type</th><th>Connected</th><th>Status</th></tr>${job.devices.map((d) => {
    const t = job.tags[tagKey(d)];
    return `<tr><td>${esc(t?.label ?? d.name ?? 'Unnamed')}${t?.note ? `<br><small>${esc(t.note)}</small>` : ''}</td><td><code>${esc(d.ip)}</code></td><td><code>${esc(d.mac ?? 'not visible')}</code></td><td>${esc([d.vendor, TYPE_LABEL[d.type]].filter(Boolean).join(', '))}</td><td>${d.router?.connectedSec !== undefined ? duration(d.router.connectedSec) : '–'}</td><td>${d.router?.blocked ? 'Blocked' : !d.online ? 'Offline' : t?.trust === 'known' ? 'Known' : t?.trust === 'unknown' ? 'Not recognised' : 'Online'}</td></tr>`;
  }).join('')}</table>` : ''}
<h2>Work log</h2><table>${job.log.map((l) => `<tr><td style="white-space:nowrap">${esc(when(l.at))}</td><td>${esc(l.text)}</td></tr>`).join('')}</table>
<p style="margin-top:28px;color:#40524c;font-size:12px">Made with NetMatrixScan, free and open source.</p></body></html>`;
}

/** Quotes every cell and neutralises formulas: device names come from the network and are untrusted. */
const cell = (v: unknown) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
export function devicesCsv(job: Job): string {
  const rows = job.devices.map((d) => {
    const t = job.tags[tagKey(d)];
    return [t?.label ?? d.name, d.ip, d.mac, d.vendor, TYPE_LABEL[d.type], d.online ? 'online' : 'offline', d.router?.connectedSec, d.router?.rssi, d.router?.band ?? (d.router?.wired ? 'wired' : ''), d.router?.blocked ? 'yes' : 'no', d.openPorts.join(' '), t?.trust, t?.note];
  });
  return [['Name', 'IP', 'MAC', 'Vendor', 'Type', 'Status', 'Connected seconds', 'Signal dBm', 'Band', 'Blocked', 'Open ports', 'Trust', 'Note'], ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
