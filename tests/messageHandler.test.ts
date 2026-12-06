import { describe, expect, it, vi } from 'vitest';
import type { AlfredBrain } from '../src/ai/alfredBrain.js';
import type { HostNotifier } from '../src/notifications/notifier.js';
import type { RepullApi } from '../src/repull/client.js';
import { MessageHandler } from '../src/services/messageHandler.js';
import { StateStore } from '../src/store/stateStore.js';
import type { AlfredDecision, RepullMessage } from '../src/types.js';

function createMocks(decision: AlfredDecision, messages: RepullMessage[]) {
  const sendMessage = vi.fn().mockResolvedValue({ status: 200, messageId: 'sent_1', raw: {} });
  const repull: RepullApi = {
    getConversation: vi.fn().mockResolvedValue({
      id: 'conv_1',
      guestName: 'Maya',
      listingName: 'The Manor',
      reservationId: 'res_1',
    }),
    getConversationMessages: vi.fn().mockResolvedValue(messages),
    getReservation: vi.fn().mockResolvedValue({
      id: 'res_1',
      guestName: 'Maya',
      checkIn: '2026-12-01',
      checkOut: '2026-12-04',
      status: 'confirmed',
    }),
    sendMessage,
    createConnectSession: vi.fn(),
    registerWebhook: vi.fn(),
  };

  const brain: AlfredBrain = {
    evaluate: vi.fn().mockResolvedValue(decision),
  };

  const notifyEscalation = vi.fn().mockResolvedValue(undefined);
  const notifyAlert = vi.fn().mockResolvedValue(undefined);
  const notifier: HostNotifier = { notifyEscalation, notifyAlert };
  const store = new StateStore(null);

  return { repull, sendMessage, brain, notifier, notifyEscalation, notifyAlert, store };
}

describe('MessageHandler', () => {
  const guestMsg: RepullMessage = {
    id: 'msg_100',
    conversationId: 'conv_1',
    senderRole: 'guest',
    senderName: 'Maya',
    body: 'What is the Wi-Fi password?',
    createdAt: '2026-11-22T20:00:00Z',
  };

  it('auto-sends high-confidence routine replies in hybrid mode', async () => {
    const mocks = createMocks(
      {
        action: 'auto_send',
        confidence: 0.96,
        category: 'routine_guidebook',
        reason: 'Wi-Fi password is in guidebook',
        draftReply: 'Hi Maya! The Wi-Fi network is ManorGuest_5G and the password is WelcomeHome2026.',
      },
      [guestMsg],
    );

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'hybrid',
      autoSendConfidence: 0.85,
      hostName: 'Bruce',
      getGuidebook: () => 'Wi-Fi: ManorGuest_5G / WelcomeHome2026',
    });

    const result = await handler.handleRepullEvent({
      event: 'conversation.updated',
      eventId: 'evt_1',
      data: { conversationId: 'conv_1' },
    });

    expect(result.outcome).toBe('auto_sent');
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    expect(mocks.notifyEscalation).not.toHaveBeenCalled();

    // Deduplicates repeated eventId
    const dup = await handler.handleRepullEvent({
      event: 'conversation.updated',
      eventId: 'evt_1',
      data: { conversationId: 'conv_1' },
    });
    expect(dup.outcome).toBe('ignored_duplicate_event');
  });

  it('escalates sensitive requests and sends when approved via ntfy action or SMS', async () => {
    const mocks = createMocks(
      {
        action: 'escalate',
        confidence: 0.95,
        category: 'early_checkin_or_late_checkout',
        reason: 'Guest requested early check-in at 12pm',
        draftReply: 'Hi Maya, let me check with our cleaner and get right back to you on a 12pm check-in!',
      },
      [{ ...guestMsg, id: 'msg_101', body: 'Can we check in early at noon?' }],
    );

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'hybrid',
      autoSendConfidence: 0.85,
      hostName: 'Bruce',
      getGuidebook: () => 'Check-in is 3:00 PM.',
    });

    const result = await handler.handleRepullEvent({
      event: 'conversation.updated',
      eventId: 'evt_2',
      data: { conversationId: 'conv_1' },
    });

    expect(result.outcome).toBe('escalated');
    expect(result.approval?.id).toBe('1');
    expect(mocks.sendMessage).not.toHaveBeenCalled();
    expect(mocks.notifyEscalation).toHaveBeenCalledTimes(1);

    // Host taps "Approve & Send" in ntfy
    const approved = await handler.approveById('1', true);
    expect(approved.ok).toBe(true);
    expect(approved.message).toContain('Sent reply #1');
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      'conv_1',
      'Hi Maya, let me check with our cleaner and get right back to you on a 12pm check-in!',
      'alfred-approved-1',
    );
    expect(mocks.notifyAlert).toHaveBeenCalledTimes(1);
  });

  it('blocks auto-send when draft contains a URL (Airbnb content policy guardrail)', async () => {
    const mocks = createMocks(
      {
        action: 'auto_send',
        confidence: 0.99,
        category: 'routine_guidebook',
        reason: 'Routine guidebook answer',
        draftReply: 'Check our guide at https://example.com/guide',
      },
      [guestMsg],
    );

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'hybrid',
      autoSendConfidence: 0.85,
      hostName: 'Bruce',
      getGuidebook: () => 'Guidebook',
    });

    const result = await handler.handleRepullEvent({
      event: 'conversation.updated',
      eventId: 'evt_3',
      data: { conversationId: 'conv_1' },
    });

    expect(result.outcome).toBe('escalated');
    expect(result.decision?.category).toBe('airbnb_content_policy');
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('ignores outbound host messages to prevent reply loops', async () => {
    const mocks = createMocks(
      {
        action: 'auto_send',
        confidence: 0.99,
        category: 'routine_guidebook',
        reason: 'Should not run',
        draftReply: 'Should not send',
      },
      [{ ...guestMsg, id: 'msg_host', senderRole: 'host', body: 'Welcome!' }],
    );

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'hybrid',
      autoSendConfidence: 0.85,
      hostName: 'Bruce',
      getGuidebook: () => 'Guidebook',
    });

    const result = await handler.handleRepullEvent({
      event: 'conversation.updated',
      eventId: 'evt_4',
      data: { conversationId: 'conv_1' },
    });

    expect(result.outcome).toBe('ignored_non_guest_message');
    expect(mocks.brain.evaluate).not.toHaveBeenCalled();
  });
});
