/**
 * Where a share link was posted. Share buttons add `?ch=<id>` to the link so
 * views can be attributed (event tracking reads the same list).
 */
export const SHARE_CHANNELS = [
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'instagram', label: 'Instagram' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'x', label: 'X' },
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'pinterest', label: 'Pinterest' },
  { id: 'telegram', label: 'Telegram' },
  { id: 'email', label: 'Email' },
  { id: 'sms', label: 'SMS' },
  { id: 'qr', label: 'QR code' },
  { id: 'embed', label: 'Embedded on a website' },
  { id: 'copy', label: 'Copied link' },
  { id: 'native', label: 'Phone share sheet' },
  { id: 'other', label: 'Other' },
] as const;

export type ShareChannelId = (typeof SHARE_CHANNELS)[number]['id'];

const IDS = new Set<string>(SHARE_CHANNELS.map((c) => c.id));

/** A known channel id, or `other` for anything else (including missing). */
export function normalizeChannel(raw?: string | null): ShareChannelId {
  const value = raw?.trim().toLowerCase() ?? '';
  return (IDS.has(value) ? value : 'other') as ShareChannelId;
}

/** "Asha Rao" → "Asha". Only first names are ever public. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || 'A STAKA member';
}
