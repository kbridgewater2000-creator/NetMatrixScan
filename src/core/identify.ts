import type { Device, DeviceType } from './types';

export const PORTS: Record<number, { name: string; risk?: string }> = {
  21: { name: 'FTP', risk: 'FTP sends passwords in clear text. Turn it off or use SFTP.' },
  22: { name: 'SSH' },
  23: { name: 'Telnet', risk: 'Telnet is unencrypted and is how most IoT botnets get in. Turn it off.' },
  25: { name: 'SMTP' }, 53: { name: 'DNS' }, 80: { name: 'HTTP' }, 81: { name: 'HTTP alt' }, 110: { name: 'POP3' }, 111: { name: 'RPC' },
  135: { name: 'Windows RPC' }, 139: { name: 'NetBIOS' }, 143: { name: 'IMAP' }, 443: { name: 'HTTPS' },
  445: { name: 'SMB file sharing', risk: 'Normal for PCs and NAS boxes on a trusted LAN. Make sure it is never port-forwarded.' },
  515: { name: 'LPD print' }, 548: { name: 'AFP' }, 554: { name: 'RTSP video', risk: 'A camera stream is reachable on the LAN. Check that it needs a password.' },
  631: { name: 'IPP print' }, 1433: { name: 'SQL Server' }, 1883: { name: 'MQTT', risk: 'Unencrypted MQTT can expose smart-home controls.' },
  1900: { name: 'UPnP' }, 2323: { name: 'Telnet alt', risk: 'Telnet on an alternate port is a common sign of a compromised device.' },
  3074: { name: 'Xbox Live' }, 3306: { name: 'MySQL' },
  3389: { name: 'Remote Desktop', risk: 'Fine on the LAN with a strong password. Never forward it to the internet; use a VPN.' },
  5000: { name: 'UPnP / Synology' }, 5060: { name: 'SIP' }, 5353: { name: 'mDNS' }, 5357: { name: 'Windows WSD' },
  5555: { name: 'Android debugging', risk: 'ADB over the network gives full control of this device. Turn off network debugging.' },
  5900: { name: 'VNC', risk: 'VNC is often left without a strong password. Check it.' },
  7000: { name: 'AirPlay' }, 8000: { name: 'HTTP alt' }, 8008: { name: 'Chromecast' }, 8009: { name: 'Chromecast' }, 8080: { name: 'HTTP alt' },
  8081: { name: 'HTTP alt' }, 8123: { name: 'Home Assistant' }, 8291: { name: 'MikroTik Winbox' }, 8443: { name: 'HTTPS alt' }, 8728: { name: 'MikroTik API' },
  8883: { name: 'MQTT TLS' }, 9000: { name: 'HTTP alt' }, 9100: { name: 'Raw print' }, 32400: { name: 'Plex' }, 37777: { name: 'Dahua DVR' }, 49000: { name: 'TR-064' }, 62078: { name: 'iPhone sync' },
};
/** Quick pass during a scan: enough to classify a device without hammering it. */
export const QUICK_PORTS = [22, 80, 443, 445, 554, 631, 3389, 8009, 9100, 62078];
export const COMMON_PORTS = Object.keys(PORTS).map(Number);

export const TYPE_LABEL: Record<DeviceType, string> = {
  router: 'Router', ap: 'Access point', switch: 'Switch', phone: 'Phone', tablet: 'Tablet', computer: 'Computer', tv: 'TV / streaming',
  speaker: 'Speaker', printer: 'Printer', camera: 'Camera', nas: 'Storage', console: 'Game console', iot: 'Smart home', voip: 'VoIP phone', server: 'Server', unknown: 'Unidentified',
};

const RULES: [DeviceType, RegExp][] = [
  ['printer', /printer|laserjet|officejet|deskjet|envy \d|epson|brother (hl|mfc|dcp)|canon (mg|ts|mf|pixma)|_ipp\b|_printer\b|_pdl-datastream/i],
  ['camera', /camera|\bcam\b|ipcam|hikvision|dahua|reolink|amcrest|arlo|wyze ?cam|\bring\b|doorbell|axis comm|nvr|dvr|_rtsp\b/i],
  ['console', /playstation|\bps[45]\b|xbox|nintendo/i],
  ['tv', /\btv\b|bravia|roku|chromecast|fire ?(tv|stick)|apple ?tv|androidtv|shield|webos|tizen|vizio|_androidtvremote|_googlecast/i],
  ['speaker', /sonos|echo|alexa|homepod|google home|nest (mini|audio|hub)|bose|soundbar|_sonos\b|_raop\b/i],
  ['tablet', /ipad|galaxy[- ]tab|\btablet\b|kindle/i],
  ['phone', /iphone|galaxy|pixel|oneplus|redmi|\bandroid[-_]|phone|xiaomi|huawei (p|mate)|motorola|_companion-link.*iphone/i],
  ['nas', /\bnas\b|synology|qnap|diskstation|readynas|my ?cloud|truenas|_adisk\b/i],
  ['voip', /polycom|yealink|grandstream|cisco spa|_sip\b/i],
  ['ap', /access point|\bap\b|unifi (u6|u7|uap|ac)|eap\d{3}|\baruba|ruckus/i],
  ['switch', /\bswitch\b|\busw\b|catalyst|edgeswitch/i],
  ['computer', /macbook|imac|mac ?mini|desktop|laptop|notebook|thinkpad|\bpc\b|windows|_workstation|_smb\b|surface|dell|lenovo|chromebook/i],
  ['server', /server|proxmox|esxi|raspberry|ubuntu|debian/i],
  ['iot', /espressif|tuya|shelly|tasmota|smart|thermostat|ecobee|nest|hue|philips light|wemo|kasa|tapo|lifx|_hap\b|_matter|_esphomelib|irobot|roomba|meross|sonoff|plug|bulb/i],
];

export function classify(d: Device): DeviceType {
  if (d.isGateway) return 'router';
  const named = [d.name, d.model, d.os].filter(Boolean).join(' ');
  const all = [named, d.services.join(' '), d.vendor].join(' ');
  // What the device calls itself is better evidence than its network chip's maker.
  for (const text of [named, all]) for (const [type, re] of RULES) if (text && re.test(text)) return type;
  const p = new Set(d.openPorts);
  if (p.has(9100) || p.has(631) || p.has(515)) return 'printer';
  if (p.has(62078)) return 'phone';
  if (p.has(8009)) return 'tv';
  if (p.has(554) || p.has(37777)) return 'camera';
  if (p.has(3389) || p.has(445)) return 'computer';
  // Phones and laptops are what randomise MACs; with nothing else open, phone is the better guess.
  if (d.randomMac) return 'phone';
  return 'unknown';
}
