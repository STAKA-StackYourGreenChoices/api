import { Request } from 'express';
import ipaddr from 'ipaddr.js';

export function clientIp(request: Request): string {
  const address = request.ip ?? request.socket.remoteAddress ?? '';
  try {
    return ipaddr.process(address).toString();
  } catch {
    return 'unknown';
  }
}

/** Only the immediate web-server peer is trusted; never a client-supplied chain. */
export function trustedProxy(
  value = '',
): (address: string, hop: number) => boolean {
  const ranges = value
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const range = ipaddr.parseCIDR(
        part.includes('/') ? part : `${part}/${part.includes(':') ? 128 : 32}`,
      );
      if (range[1] === 0)
        throw new Error('TRUSTED_PROXY_IPS cannot trust every address');
      return range;
    });
  return (address, hop) => {
    if (hop !== 0) return false;
    try {
      const parsed = ipaddr.process(address);
      return ranges.some(
        ([network, bits]) =>
          parsed.kind() === network.kind() && parsed.match(network, bits),
      );
    } catch {
      return false;
    }
  };
}
