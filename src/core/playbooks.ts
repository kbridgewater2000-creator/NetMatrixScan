/** Field procedures for the calls technicians get most. `tool` links a step to the screen that does it. */
export type ToolId = 'health' | 'speed' | 'wifi' | 'ping' | 'trace' | 'dns' | 'ports' | 'monitor' | 'wol' | 'subnet' | 'upnp' | 'http' | 'snmp' | 'devices' | 'router';
export interface Step { text: string; tool?: ToolId }
export interface Playbook { id: string; title: string; symptom: string; steps: Step[] }

export const PLAYBOOKS: Playbook[] = [
  { id: 'slow', title: 'Internet is slow', symptom: 'Pages load slowly, video buffers', steps: [
    { text: 'Run the speed test beside the router, then where the customer has the problem. A big gap means Wi-Fi, not the line.', tool: 'speed' },
    { text: 'Compare the result beside the router with the plan they pay for. Within about 80% is normal over Wi-Fi.' },
    { text: 'Check the bufferbloat grade. C or worse makes calls and games stall whenever someone uploads. Turn on SQM or QoS at 90% of line speed.', tool: 'speed' },
    { text: 'Sort devices by traffic and look for one using most of the bandwidth.', tool: 'devices' },
    { text: 'Check the channel survey and move off a crowded channel.', tool: 'wifi' }] },
  { id: 'nointernet', title: 'No internet at all', symptom: 'Connected to Wi-Fi, nothing loads', steps: [
    { text: 'Run the health check. It tells you whether the fault is Wi-Fi, the router, DNS or the provider.', tool: 'health' },
    { text: 'If it stops at the router: power the modem off, then the router. Bring the modem up fully before the router.' },
    { text: 'Check the router\'s WAN address. None, or 0.0.0.0, points to cabling, PPPoE login or the provider.', tool: 'router' },
    { text: 'If only DNS fails, set the router\'s DNS to 1.1.1.1 and 8.8.8.8.', tool: 'dns' }] },
  { id: 'dropouts', title: 'Connection drops out', symptom: 'Works, then stops for seconds or minutes', steps: [
    { text: 'Start the outage monitor and leave it running for at least 10 minutes. It shows whether the router or the internet drops first.', tool: 'monitor' },
    { text: 'Router drops too: check signal, channel and any device roaming between access points.', tool: 'wifi' },
    { text: 'Only the internet drops: read the router log for WAN disconnects and check coax, fibre or DSL connectors.', tool: 'router' },
    { text: 'Check the router\'s uptime. A recent restart nobody asked for suggests a failing power supply or overheating.', tool: 'router' }] },
  { id: 'deadspot', title: 'Weak Wi-Fi in some rooms', symptom: 'Good near the router, bad elsewhere', steps: [
    { text: 'Walk the property with the live signal meter. Aim for -67 dBm or better wherever they work or stream.', tool: 'wifi' },
    { text: 'Move the router somewhere central, high and in the open before buying anything.' },
    { text: 'Cable an access point to the weak area. Use mesh only if cable is impossible, and place nodes where signal is still better than -65 dBm.' }] },
  { id: 'intruder', title: 'Unknown device on the network', symptom: '"Someone is using our Wi-Fi"', steps: [
    { text: 'Scan, then go through unrecognised devices with the customer. The vendor, name and open services usually give it away.', tool: 'devices' },
    { text: 'Mark what they recognise as known, so new arrivals stand out next visit.', tool: 'devices' },
    { text: 'Connect to the router and block whatever is left.', tool: 'router' },
    { text: 'A block goes by MAC address, and phones can change theirs. To shut someone out for good, change the Wi-Fi password and reconnect trusted devices.' },
    { text: 'Turn off WPS and change the router\'s admin password.' }] },
  { id: 'wontjoin', title: 'A device will not join Wi-Fi', symptom: 'Wrong password, "can\'t connect", or no IP', steps: [
    { text: 'Check the block list first: the device may have been blocked earlier.', tool: 'router' },
    { text: 'Forget the network on the device and re-enter the password.' },
    { text: 'Smart-home devices are often 2.4 GHz only. Give 2.4 GHz its own name and use WPA2 instead of WPA3-only.', tool: 'wifi' },
    { text: 'If it connects but shows 169.254.x.x, the address pool is full or DHCP is down. Check free addresses in the matrix.', tool: 'devices' }] },
  { id: 'printer', title: 'Printer shows offline', symptom: 'Printed before, not now', steps: [
    { text: 'Find the printer in the device list. If it is missing, it has lost Wi-Fi, so reconnect it from its own panel.', tool: 'devices' },
    { text: 'If its IP changed, the computer is still using the old one. Reserve an address for it in the router and re-add it.', tool: 'router' },
    { text: 'Check ports 9100 and 631 on the printer.', tool: 'ports' },
    { text: 'Make sure the printer and computer are not split between main and guest networks.' }] },
  { id: 'gaming', title: 'Lag or strict NAT on a console', symptom: 'High ping, cannot join parties', steps: [
    { text: 'Run the health check and look for double NAT or CGNAT.', tool: 'health' },
    { text: 'Check that the console has an active UPnP mapping, or forward its ports by hand.', tool: 'upnp' },
    { text: 'Check the bufferbloat grade, and use a cable to the console.', tool: 'speed' }] },
  { id: 'sites', title: 'Only some sites or apps fail', symptom: 'Most things work, a few never load', steps: [
    { text: 'Look the name up on the router\'s DNS and on 1.1.1.1 and compare the answers.', tool: 'dns' },
    { text: 'Check the site\'s response and certificate. A date error usually means the device clock is wrong.', tool: 'http' },
    { text: 'Run the health check for a small MTU or broken IPv6. Both cause half-loaded pages.', tool: 'health' },
    { text: 'Check for filtering or parental controls in the router.', tool: 'router' }] },
  { id: 'calls', title: 'Video calls break up', symptom: 'Frozen video, robotic audio', steps: [
    { text: 'Ping the router and 1.1.1.1. Calls need under 1% loss and under 30 ms jitter.', tool: 'ping' },
    { text: 'Run the speed test and look at upload and the bufferbloat grade.', tool: 'speed' },
    { text: 'Look for a cloud backup or camera filling the upload.', tool: 'devices' }] },
];
