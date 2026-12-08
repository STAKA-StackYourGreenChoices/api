import { FileTokenSigner } from './file-token';

describe('FileTokenSigner', () => {
  const signer = new FileTokenSigner('secret-a');
  const payload = {
    key: 'receipts/x.jpg',
    contentType: 'image/jpeg',
    expiresAt: Math.floor(Date.now() / 1000) + 60,
  };

  it('round-trips a valid token', () => {
    expect(signer.verify(signer.sign(payload))).toEqual(payload);
  });

  it('rejects a token signed with another secret', () => {
    const other = new FileTokenSigner('secret-b');
    expect(signer.verify(other.sign(payload))).toBeNull();
  });

  it('rejects a token whose payload was edited', () => {
    const [, mac] = signer.sign(payload).split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...payload, key: 'receipts/other.jpg' }),
    ).toString('base64url');
    expect(signer.verify(`${forged}.${mac}`)).toBeNull();
  });

  it('rejects an expired token and garbage', () => {
    const expired = signer.sign({ ...payload, expiresAt: 1 });
    expect(signer.verify(expired)).toBeNull();
    expect(signer.verify('not-a-token')).toBeNull();
    expect(signer.verify('')).toBeNull();
  });

  it('refuses to run without a secret', () => {
    expect(() => new FileTokenSigner('')).toThrow();
  });
});
