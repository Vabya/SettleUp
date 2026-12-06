import crypto from 'node:crypto';

const SLUG_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

export function hashHostToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateHostToken(): string {
  return crypto.randomBytes(24).toString('base64url');
}

export function generateShareSlug(length = 12): string {
  const bytes = crypto.randomBytes(length);
  let slug = '';
  for (let i = 0; i < length; i++) {
    slug += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
  }
  return slug;
}

export function computeImageIdempotencyKey(
  sessionId: string,
  imageBase64: string
): string {
  return crypto
    .createHash('sha256')
    .update(sessionId)
    .update(':')
    .update(imageBase64)
    .digest('hex');
}
