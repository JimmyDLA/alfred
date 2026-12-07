import crypto from 'node:crypto';

export type ApprovalAction =
  | 'approve'
  | 'skip'
  | 'edit'
  | 'mode'
  | 'review_approve'
  | 'review_skip'
  | 'review_edit';

/**
 * Signs an HMAC-SHA256 token binding an approval ID and action type.
 * Used to secure ntfy action buttons and the mobile Edit page.
 */
export function signActionToken(
  targetId: string,
  action: ApprovalAction,
  secret: string,
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${action}:${targetId}`)
    .digest('base64url');
}

export function verifyActionToken(
  targetId: string,
  action: ApprovalAction,
  providedToken: string | undefined,
  secret: string,
): boolean {
  if (!secret || !providedToken) return false;
  const expected = signActionToken(targetId, action, secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(providedToken, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
