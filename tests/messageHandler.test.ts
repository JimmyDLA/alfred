import { describe, expect, it, vi } from 'vitest';
import type { AlfredBrain } from '../src/ai/alfredBrain.js';
import type { HostNotifier } from '../src/notifications/notifier.js';
import { normalizeMessage, type RepullApi } from '../src/repull/client.js';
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
      expect.stringMatching(/^alfred-approved-conv_1-msg_101-[0-9a-f]{12}$/),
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

  it('handles Repull reservation.message.received payloads with threadId and numeric reservationId', async () => {
    const mocks = createMocks(
      {
        action: 'auto_send',
        confidence: 0.95,
        category: 'routine_guidebook',
        reason: 'Check-in time is in guidebook',
        draftReply: 'Hi Alex! Check-in is any time after 3:00 PM.',
      },
      [],
    );
    mocks.repull.getConversation = vi.fn().mockResolvedValue(null);

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'hybrid',
      autoSendConfidence: 0.85,
      hostName: 'Jimmy',
      getGuidebook: () => 'Check-in is after 3:00 PM.',
    });

    const result = await handler.handleRepullEvent({
      event: 'reservation.message.received',
      eventId: 'evt_5',
      data: {
        reservationId: 215906,
        threadId: '532457',
        from: { type: 'guest', name: 'Alex Morgan' },
        body: 'Hi! What time can we check in?',
        sentAt: '2026-05-01T15:00:00.000Z',
        messageId: '1847801',
        direction: 'inbound',
        senderType: 'guest',
        senderName: 'Alex Morgan',
      },
    });

    expect(result.outcome).toBe('auto_sent');
    expect(mocks.repull.getReservation).toHaveBeenCalledWith('215906');
    expect(mocks.sendMessage).toHaveBeenCalledWith(
      '532457',
      'Hi Alex! Check-in is any time after 3:00 PM.',
      expect.stringMatching(/^alfred-auto-532457-1847801-[0-9a-f]{12}$/),
    );
  });

  it('blocks auto-send if draft leaks street address, lockbox code, or Wi-Fi password on a pre-booking inquiry', async () => {
    const sampleGuidebook = [
      '- **Address:** 123 Maple Street, Providence, RI 02911',
      '- **Lockbox Code:** 4829',
      '- **Password:** SecretWifi99!',
    ].join('\n');

    const mocks = createMocks(
      {
        action: 'auto_send',
        confidence: 0.99,
        category: 'routine_guidebook',
        reason: 'Answered from guidebook',
        draftReply: 'Hi Sam, the house is at 123 Maple Street and the lockbox code is 4829 (Wi-Fi: SecretWifi99!).',
      },
      [{ ...guestMsg, id: 'msg_inquiry', body: 'Where is the house and what is the lockbox code?' }],
    );
    mocks.repull.getConversation = vi.fn().mockResolvedValue({
      id: 'conv_inquiry',
      guestName: 'Sam',
    });
    mocks.repull.getReservation = vi.fn().mockResolvedValue(null);

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'hybrid',
      autoSendConfidence: 0.85,
      hostName: 'Jimmy',
      getGuidebook: () => sampleGuidebook,
    });

    const result = await handler.handleRepullEvent({
      event: 'reservation.message.received',
      eventId: 'evt_inquiry_1',
      data: { threadId: 'conv_inquiry' },
    });

    expect(result.outcome).toBe('escalated');
    expect(result.decision?.reason).toContain('exact street address');
    expect(result.decision?.reason).toContain('lockbox/door access code');
    expect(result.decision?.reason).toContain('Wi-Fi password');
    expect(mocks.sendMessage).not.toHaveBeenCalled();
  });

  it('normalizes Repull outbound user messages as host and resolves real guest displayName over Guest placeholder', async () => {
    const outbound = normalizeMessage(
      {
        id: '6193325',
        direction: 'outbound',
        senderType: 'user',
        senderName: 'Repull API',
        body: 'Hi Laura, up to 10 guests can stay!',
        sentAt: '2026-12-07T16:50:49.633Z',
      },
      '667258',
    );
    expect(outbound.senderRole).toBe('host');

    const inbound = normalizeMessage(
      {
        id: '6193400',
        direction: 'inbound',
        senderType: 'guest',
        senderName: 'Guest',
        body: 'How many parking spaces does it have?',
        sentAt: '2026-12-07T21:25:12.000Z',
      },
      '667258',
    );
    expect(inbound.senderRole).toBe('guest');

    const mocks = createMocks(
      {
        action: 'auto_send',
        confidence: 0.96,
        category: 'routine_guidebook',
        reason: 'Parking info in guidebook',
        draftReply: 'There is free parking in the driveway plus free street parking.',
      },
      [outbound, inbound],
    );
    mocks.repull.getConversation = vi.fn().mockResolvedValue({
      id: '667258',
      guestName: 'Laura',
      listingName: 'Minimal Modern Home Getaway',
    });

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'copilot',
      autoSendConfidence: 0.85,
      hostName: 'Jimmy',
      getGuidebook: () => 'Free driveway and street parking.',
    });

    const result = await handler.handleRepullEvent({
      event: 'reservation.message.received',
      eventId: 'evt_laura_1',
      data: { threadId: '667258' },
    });

    expect(result.outcome).toBe('escalated');
    expect(result.approval?.guestName).toBe('Laura');
    expect(mocks.brain.evaluate).toHaveBeenCalledWith(
      expect.objectContaining({
        guestName: 'Laura',
        recentMessages: expect.arrayContaining([
          expect.objectContaining({ senderRole: 'host' }),
          expect.objectContaining({ senderRole: 'guest' }),
        ]),
      }),
    );
  });

  it('auto-sends personalized booking welcome on reservation.created in hybrid mode and deduplicates', async () => {
    const mocks = createMocks(
      {
        action: 'auto_send',
        confidence: 1,
        category: 'routine_guidebook',
        reason: 'unused',
        draftReply: 'unused',
      },
      [],
    );
    mocks.repull.listConversations = vi.fn().mockResolvedValue([
      {
        id: 'conv_booking_1',
        reservationId: '900001',
        guestId: '900002',
        guestName: 'Taylor Reed',
        listingName: 'Minimal Modern Home Getaway',
      },
    ]);

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'hybrid',
      autoSendConfidence: 0.85,
      hostName: 'Jimmy',
      getGuidebook: () => 'Guidebook',
    });

    const futureCheckout = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const res = await handler.handleRepullEvent({
      event: 'reservation.created',
      eventId: 'evt_book_1',
      data: {
        object: {
          id: 900001,
          status: 'confirmed',
          checkoutDate: futureCheckout,
          guestId: '900002',
          guestName: 'Taylor Reed',
          primaryGuest: { firstName: 'Taylor', lastName: 'Reed' },
        },
      },
    });

    expect(res.outcome).toBe('welcome_sent');
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const sentBody = mocks.sendMessage.mock.calls[0]?.[1] as string;
    expect(sentBody).toContain('Hi Taylor,');
    expect(sentBody).toContain("Thanks for booking our home. We're looking forward to hosting you.");
    expect(sentBody).toContain('Check-in is anytime after 3:00 PM');

    // Editing the same confirmed reservation later must not re-welcome
    const editRes = await handler.handleRepullEvent({
      event: 'reservation.updated',
      eventId: 'evt_book_2',
      data: {
        object: { id: 900001, status: 'confirmed', checkoutDate: futureCheckout },
        previousAttributes: { checkinDate: '2026-12-10' },
      },
    });
    expect(editRes.outcome).toBe('ignored_event_type');
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('queues welcome when thread is not attached yet and drafts for approval in copilot mode once assigned', async () => {
    const mocks = createMocks(
      {
        action: 'auto_send',
        confidence: 1,
        category: 'routine_guidebook',
        reason: 'unused',
        draftReply: 'unused',
      },
      [],
    );
    mocks.repull.listConversations = vi.fn().mockResolvedValue([]);
    mocks.repull.getConversation = vi.fn().mockResolvedValue({
      id: 'conv_late_99',
      reservationId: '900099',
      guestName: 'Laura',
      listingName: 'Minimal Modern Home Getaway',
    });

    const handler = new MessageHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      defaultMode: 'copilot',
      autoSendConfidence: 0.85,
      hostName: 'Jimmy',
      getGuidebook: () => 'Guidebook',
    });

    const futureCheckout = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const queued = await handler.handleRepullEvent({
      event: 'reservation.created',
      eventId: 'evt_book_99',
      data: {
        object: {
          id: 900099,
          status: 'confirmed',
          checkoutDate: futureCheckout,
          guestName: 'Laura',
        },
      },
    });
    expect(queued.outcome).toBe('welcome_queued');
    expect(mocks.sendMessage).not.toHaveBeenCalled();

    const assigned = await handler.handleRepullEvent({
      event: 'reservation.thread.assigned',
      eventId: 'evt_assign_99',
      data: {
        reservationId: 900099,
        threadId: 'conv_late_99',
      },
    });
    expect(assigned.outcome).toBe('welcome_escalated');
    expect(assigned.approval?.guestName).toBe('Laura');
    expect(assigned.approval?.draftReply).toContain('Hi Laura,');
    expect(mocks.notifyEscalation).toHaveBeenCalledTimes(1);
  });
});
