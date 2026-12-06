import { describe, expect, it } from 'vitest';
import { signActionToken, verifyActionToken } from '../src/notifications/actionToken.js';
import { NtfyNotifier, priorityForCategory } from '../src/notifications/ntfyClient.js';
import type { PendingApproval } from '../src/types.js';

describe('actionToken', () => {
  const secret = 'super-secret-signing-key';

  it('verifies a valid signed token and rejects wrong action, ID, or secret', () => {
    const token = signActionToken('7', 'approve', secret);
    expect(verifyActionToken('7', 'approve', token, secret)).toBe(true);
    expect(verifyActionToken('7', 'skip', token, secret)).toBe(false);
    expect(verifyActionToken('8', 'approve', token, secret)).toBe(false);
    expect(verifyActionToken('7', 'approve', token, 'wrong-secret')).toBe(false);
  });
});

describe('NtfyNotifier', () => {
  const baseApproval: PendingApproval = {
    id: '42',
    conversationId: 'conv_42',
    messageId: 'msg_42',
    guestName: 'Jordan',
    listingName: 'The Manor',
    guestMessage: 'The keypad battery died and we cannot get inside!',
    draftReply: 'So sorry Jordan! I am on this right now and will get you inside immediately.',
    reason: 'Guest lockout emergency',
    category: 'maintenance_or_safety',
    createdAt: '2026-12-05T20:00:00Z',
    status: 'pending',
  };

  it('maps urgent categories to priority 5 and sensitive categories to priority 4', () => {
    expect(priorityForCategory('maintenance_or_safety')).toBe(5);
    expect(priorityForCategory('complaint_or_negative_sentiment')).toBe(5);
    expect(priorityForCategory('early_checkin_or_late_checkout')).toBe(4);
    expect(priorityForCategory('refund_or_discount')).toBe(4);
    expect(priorityForCategory('missing_information')).toBe(3);
  });

  it('builds ntfy payload with signed Approve, Edit, and Skip action buttons', () => {
    const notifier = new NtfyNotifier({
      serverUrl: 'https://ntfy.sh',
      topic: 'alfred-secret-topic',
      accessToken: '',
      publicBaseUrl: 'https://alfred.example.com',
      actionSecret: 'action-secret-123',
      enabled: true,
    });

    const payload = notifier.buildEscalationPayload(baseApproval, 'hybrid');
    expect(payload.topic).toBe('alfred-secret-topic');
    expect(payload.priority).toBe(5);
    expect(payload.title).toContain('Alfred #42');
    expect(payload.click).toContain('https://alfred.example.com/actions/approvals/42/edit?token=');
    expect(payload.actions).toHaveLength(3);
    expect(payload.actions?.[0]?.label).toBe('Approve & Send');
    expect(payload.actions?.[0]?.method).toBe('POST');
    expect(payload.actions?.[1]?.label).toBe('Edit Reply');
    expect(payload.actions?.[1]?.action).toBe('view');
    expect(payload.actions?.[2]?.label).toBe('Skip');

    // Confirm embedded token verifies cleanly
    const approveUrl = new URL(payload.actions![0]!.url);
    const token = approveUrl.searchParams.get('token') ?? undefined;
    expect(verifyActionToken('42', 'approve', token, 'action-secret-123')).toBe(true);
  });
});
