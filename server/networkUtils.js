import os from 'node:os';

const VIRTUAL = /(vethernet|wsl|docker|br-|veth|vmnet|virtualbox|vboxnet|vmware|hyper-?v|utun|tun\d|tap\d|zerotier|zt|tailscale|npcap|bluetooth|loopback|awdl|llw|bridge|anpi|ham|isatap|teredo)/i;
const WIFI = /(wi-?fi|wlan|wlp|wireless|airport|^en0$)/i;
const ETHER = /(ethernet|^eth|^en\d|^enp|^eno|^ens)/i;

function isPrivate(ip) {
  return /^192\.168\./.test(ip) || /^10\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
}

/**
 * All non-internal IPv4 addresses, best LAN candidate first.
 * Virtual adapters (WSL, Docker, VPN, Hyper-V…) are flagged and sorted last.
 */
export function getLanAddresses() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      const v4 = a.family === 'IPv4' || a.family === 4;
      if (!v4 || a.internal) continue;
      const virtual = VIRTUAL.test(name) || /^172\.(1[7-9]|2\d|3[01])\./.test(a.address) && /docker|br-|veth/i.test(name);
      let score = 0;
      if (WIFI.test(name)) score += 4;
      else if (ETHER.test(name)) score += 3;
      if (/^192\.168\./.test(a.address)) score += 2;
      else if (isPrivate(a.address)) score += 1;
      if (/^169\.254\./.test(a.address)) score -= 6;
      if (virtual) score -= 10;
      list.push({ name, address: a.address, virtual, score });
    }
  }
  list.sort((x, y) => y.score - x.score);
  return list;
}

export function getBestLanIp() {
  if (process.env.HOST_IP) return process.env.HOST_IP;
  const list = getLanAddresses();
  return list.length ? list[0].address : '127.0.0.1';
}
