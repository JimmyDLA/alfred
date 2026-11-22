import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { parseRepullWebhook, verifyRepullSignature } from '../src/repull/webhook.js';

function sign(rawBody: string, secret: string, ts: number): string {
  const sig = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return `t=${ts},v1=${sig}`;
}

describe('verifyRepullSignature', () => {
  const secret = 'whsec_test_secret';
  const rawBody = JSON.stringify({
    event: 'conversation.updated',
    eventId: 'evt_123',
    data: { conversationId: 'conv_1' },
  });

  it('accepts a valid signature within timestamp tolerance', () => {
    const now = 1763800000;
    const header = sign(rawBody, secret, now - 10);
    const result = verifyRepullSignature(rawBody, header, secret, { nowUnixSeconds: now });
    expect(result.valid).toBe(true);
  });

  it('rejects a tampered body', () => {
    const now = 1763800000;
    const header = sign(rawBody, secret, now);
    const result = verifyRepullSignature(`${rawBody} `, header, secret, { nowUnixSeconds: now });
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('Invalid');
  });

  it('rejects a stale timestamp outside tolerance', () => {
    const now = 1763800000;
    const header = sign(rawBody, secret, now - 600);
    const result = verifyRepullSignature(rawBody, header, secret, { nowUnixSeconds: now });
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('Stale');
  });

  it('parses Repull webhook envelopes', () => {
    const parsed = parseRepullWebhook(rawBody);
    expect(parsed.event).toBe('conversation.updated');
    expect(parsed.eventId).toBe('evt_123');
    expect(parsed.data.conversationId).toBe('conv_1');
  });
});
