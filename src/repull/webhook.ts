import crypto from 'node:crypto';
import type { RepullWebhookEnvelope } from '../types.js';

export interface SignatureCheckResult {
  valid: boolean;
  reason?: string;
}

const DEFAULT_TOLERANCE_SECONDS = 300;

/**
 * Verifies Repull's `X-Repull-Signature` header (`t=<unix_ts>,v1=<hex>`).
 * Recomputes HMAC-SHA256 over `${t}.${rawBody}` using the webhook signing secret.
 */
export function verifyRepullSignature(
  rawBody: string,
  signatureHeader: string | undefined,
  signingSecret: string,
  options?: { toleranceSeconds?: number; nowUnixSeconds?: number },
): SignatureCheckResult {
  if (!signingSecret) {
    return { valid: false, reason: 'REPULL_WEBHOOK_SECRET is not configured' };
  }
  if (!signatureHeader) {
    return { valid: false, reason: 'Missing X-Repull-Signature header' };
  }

  const parts: Record<string, string> = {};
  for (const segment of signatureHeader.split(',')) {
    const idx = segment.indexOf('=');
    if (idx > 0) {
      const key = segment.slice(0, idx).trim();
      const val = segment.slice(idx + 1).trim();
      if (key && val) parts[key] = val;
    }
  }

  const timestamp = parts.t;
  const v1 = parts.v1;
  if (!timestamp || !v1) {
    return { valid: false, reason: 'Malformed X-Repull-Signature header' };
  }

  const parsedTs = Number(timestamp);
  if (!Number.isFinite(parsedTs)) {
    return { valid: false, reason: 'Invalid signature timestamp' };
  }

  const now = options?.nowUnixSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = options?.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(now - parsedTs) > tolerance) {
    return { valid: false, reason: 'Stale webhook signature timestamp' };
  }

  const expectedHex = crypto
    .createHmac('sha256', signingSecret)
    .update(`${timestamp}.${rawBody}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'utf8');
  const providedBuf = Buffer.from(v1, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return { valid: false, reason: 'Invalid webhook signature' };
  }

  return { valid: true };
}

/**
 * Parses a raw Repull webhook JSON body into a normalized envelope.
 * Supports both `event` and `type` discriminator keys defensively.
 */
export function parseRepullWebhook(rawBody: string): RepullWebhookEnvelope {
  const parsed = JSON.parse(rawBody) as Record<string, unknown>;
  const eventName =
    (typeof parsed.event === 'string' && parsed.event) ||
    (typeof parsed.type === 'string' && parsed.type) ||
    'unknown';

  const eventId =
    (typeof parsed.eventId === 'string' && parsed.eventId) ||
    (typeof parsed.id === 'string' && parsed.id) ||
    crypto.createHash('sha256').update(rawBody).digest('hex').slice(0, 24);

  const data =
    parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
      ? (parsed.data as Record<string, unknown>)
      : {};

  return {
    event: eventName,
    eventId,
    apiVersion: typeof parsed.apiVersion === 'string' ? parsed.apiVersion : undefined,
    timestamp: typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined,
    data,
  };
}
