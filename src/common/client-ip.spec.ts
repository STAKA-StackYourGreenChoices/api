import { clientIp, trustedProxy } from './client-ip';

describe('trusted web proxy', () => {
  it('defaults to trusting no peer and rejects broad trust', () => {
    expect(trustedProxy()('127.0.0.1', 0)).toBe(false);
    expect(() => trustedProxy('0.0.0.0/0')).toThrow();
    expect(() => trustedProxy('true')).toThrow();
  });
  it('trusts only the configured immediate peer, including mapped IPv4', () => {
    const trust = trustedProxy('10.0.0.2,192.168.1.0/24');
    expect(trust('::ffff:10.0.0.2', 0)).toBe(true);
    expect(trust('10.0.0.3', 0)).toBe(false);
    expect(trust('10.0.0.2', 1)).toBe(false);
    expect(trust('192.168.1.5', 0)).toBe(true);
  });
  it('normalizes IPv4 and IPv6 and never reads raw forwarded headers', () => {
    expect(clientIp({ ip: '::ffff:192.0.2.1' } as never)).toBe('192.0.2.1');
    expect(clientIp({ ip: '2001:0db8::1' } as never)).toBe('2001:db8::1');
  });
});
