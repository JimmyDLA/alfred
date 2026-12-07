import crypto from 'node:crypto';
import {
  findAirbnbContentViolations,
  findPreBookingPrivacyViolations,
  type AlfredBrain,
} from '../ai/alfredBrain.js';
import type { HostNotifier } from '../notifications/notifier.js';
import { normalizeMessage, type RepullApi } from '../repull/client.js';
import { parseHostSmsCommand } from '../sms/twilioClient.js';
import type { StateStore } from '../store/stateStore.js';
import type {
  AlfredDecision,
  AlfredMode,
  PendingApproval,
  RepullMessage,
  RepullReservation,
  RepullWebhookEnvelope,
} from '../types.js';

export interface MessageHandlerDeps {
  repull: RepullApi;
  brain: AlfredBrain;
  notifier: HostNotifier;
  store: StateStore;
  defaultMode: AlfredMode;
  autoSendConfidence: number;
  hostName: string;
  getGuidebook: () => string;
}

export interface HandleWebhookResult {
  outcome:
    | 'ignored_duplicate_event'
    | 'ignored_event_type'
    | 'ignored_non_guest_message'
    | 'ignored_duplicate_message'
    | 'auto_sent'
    | 'escalated'
    | 'welcome_sent'
    | 'welcome_escalated'
    | 'welcome_queued'
    | 'delivery_failure_alerted';
  decision?: AlfredDecision;
  approval?: PendingApproval;
}

export interface ApprovalActionResult {
  ok: boolean;
  message: string;
  approval?: PendingApproval;
}

export class MessageHandler {
  private readonly deps: MessageHandlerDeps;

  constructor(deps: MessageHandlerDeps) {
    this.deps = deps;
  }

  getCurrentMode(): AlfredMode {
    return this.deps.store.getModeOverride() ?? this.deps.defaultMode;
  }

  setMode(mode: AlfredMode): void {
    this.deps.store.setModeOverride(mode);
  }

  async handleRepullEvent(envelope: RepullWebhookEnvelope): Promise<HandleWebhookResult> {
    if (this.deps.store.hasProcessedEvent(envelope.eventId)) {
      return { outcome: 'ignored_duplicate_event' };
    }

    if (envelope.event === 'conversation.message.status_changed') {
      const status = String(envelope.data.status ?? '').toLowerCase();
      if (status === 'failed') {
        const conversationId = String(envelope.data.conversationId ?? 'unknown');
        const reason = String(envelope.data.statusReason ?? 'Unknown delivery error');
        await this.deps.notifier.notifyAlert({
          title: 'Alfred Delivery Alert',
          message: `A message failed to deliver on conversation ${conversationId}. Reason: ${reason}. Please check Airbnb.`,
          priority: 'high',
        });
        this.deps.store.markEventProcessed(envelope.eventId);
        return { outcome: 'delivery_failure_alerted' };
      }
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_event_type' };
    }

    if (
      envelope.event === 'reservation.created' ||
      envelope.event === 'reservation.updated' ||
      envelope.event === 'reservation.thread.assigned'
    ) {
      return this.handleBookingWelcomeEvent(envelope);
    }

    if (
      envelope.event !== 'reservation.message.received' &&
      envelope.event !== 'conversation.updated'
    ) {
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_event_type' };
    }

    const conversationId = extractConversationId(envelope.data);
    if (!conversationId) {
      console.warn(`[Alfred] ${envelope.event} missing conversationId/threadId:`, envelope.data);
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_event_type' };
    }

    // Fetch thread messages; fall back to inline webhook message if API returns empty
    let messages: RepullMessage[] = [];
    try {
      messages = await this.deps.repull.getConversationMessages(conversationId);
    } catch (err) {
      console.warn(
        `[Alfred] Failed to fetch messages for ${conversationId}, checking inline webhook data:`,
        err,
      );
    }

    const inlineMessage = extractInlineMessage(envelope.data, conversationId);
    if (messages.length === 0 && inlineMessage) {
      messages = [inlineMessage];
    }

    const latestMessage = messages[messages.length - 1];
    if (!latestMessage || !latestMessage.body.trim()) {
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_non_guest_message' };
    }

    // Never reply to our own / host / system messages
    if (latestMessage.senderRole !== 'guest') {
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_non_guest_message' };
    }

    if (this.deps.store.hasProcessedMessage(latestMessage.id)) {
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_duplicate_message' };
    }

    const conversation = await this.deps.repull.getConversation(conversationId);
    const reservationId =
      conversation?.reservationId ?? extractIdValue(envelope.data.reservationId);

    let reservation: RepullReservation | null = null;
    if (reservationId) {
      reservation = await this.deps.repull.getReservation(reservationId);
    }

    const guestName =
      pickRealGuestName(
        conversation?.guestName,
        reservation?.guestName,
        latestMessage.senderName,
        typeof envelope.data.senderName === 'string' ? envelope.data.senderName : undefined,
      ) ?? 'Guest';
    const listingName = conversation?.listingName ?? reservation?.listingName;

    const result = await this.evaluateAndDispatch({
      conversationId,
      latestMessage,
      recentMessages: messages,
      guestName,
      listingName,
      reservation,
    });

    this.deps.store.markMessageProcessed(latestMessage.id);
    this.deps.store.markEventProcessed(envelope.eventId);
    return result;
  }

  /**
   * Runs Alfred's Gemini evaluation + deterministic guardrails and either auto-sends
   * or escalates via the configured host notifier (ntfy / Twilio / console).
   */
  async evaluateAndDispatch(input: {
    conversationId: string;
    latestMessage: RepullMessage;
    recentMessages: RepullMessage[];
    guestName: string;
    listingName?: string;
    reservation?: RepullReservation | null;
    dryRun?: boolean;
  }): Promise<HandleWebhookResult> {
    const mode = this.getCurrentMode();
    const guidebook = this.deps.getGuidebook();
    const isConfirmedReservation = input.reservation?.status?.toLowerCase() === 'confirmed';
    const rawDecision = await this.deps.brain.evaluate({
      guidebook,
      hostName: this.deps.hostName,
      guestName: input.guestName,
      listingName: input.listingName,
      reservation: input.reservation ?? null,
      recentMessages: input.recentMessages,
      latestGuestMessage: input.latestMessage.body,
    });

    const decision = this.applyGuardrails(rawDecision, mode, {
      guidebook,
      isConfirmedReservation,
    });

    if (decision.action === 'auto_send' && !input.dryRun) {
      await this.deps.repull.sendMessage(
        input.conversationId,
        decision.draftReply,
        buildMessageIdempotencyKey('auto', input.conversationId, input.latestMessage.id, decision.draftReply),
      );
      console.log(
        `[Alfred] Auto-sent reply on conversation ${input.conversationId} (confidence=${decision.confidence.toFixed(2)}, category=${decision.category})`,
      );
      return { outcome: 'auto_sent', decision };
    }

    if (decision.action === 'auto_send' && input.dryRun) {
      return { outcome: 'auto_sent', decision };
    }

    const approval = this.deps.store.createApproval({
      conversationId: input.conversationId,
      messageId: input.latestMessage.id,
      guestName: input.guestName,
      listingName: input.listingName,
      guestMessage: input.latestMessage.body,
      draftReply: decision.draftReply,
      reason: decision.reason,
      category: decision.category,
    });

    await this.deps.notifier.notifyEscalation(approval, mode);

    console.log(
      `[Alfred] Escalated conversation ${input.conversationId} as approval #${approval.id} (${decision.category}: ${decision.reason})`,
    );

    return { outcome: 'escalated', decision, approval };
  }

  private applyGuardrails(
    decision: AlfredDecision,
    mode: AlfredMode,
    context: { guidebook: string; isConfirmedReservation: boolean },
  ): AlfredDecision {
    const violations = findAirbnbContentViolations(decision.draftReply);
    if (violations.length > 0) {
      return {
        ...decision,
        action: 'escalate',
        category: 'airbnb_content_policy',
        reason: `Blocked auto-send: draft ${violations.join(', ')} (Airbnb rejects these)`,
      };
    }

    if (!context.isConfirmedReservation) {
      const privacyViolations = findPreBookingPrivacyViolations(
        decision.draftReply,
        context.guidebook,
      );
      if (privacyViolations.length > 0) {
        return {
          ...decision,
          action: 'escalate',
          category: 'policy_exception',
          reason: `Blocked auto-send: draft ${privacyViolations.join(', ')} for a non-confirmed booking/inquiry`,
        };
      }
    }

    if (!decision.draftReply.trim()) {
      return {
        ...decision,
        action: 'escalate',
        reason: 'Blocked auto-send: empty draft reply',
      };
    }

    if (mode === 'copilot') {
      return {
        ...decision,
        action: 'escalate',
        reason: `Copilot mode active (${decision.reason})`,
      };
    }

    if (decision.action === 'auto_send' && decision.confidence < this.deps.autoSendConfidence) {
      return {
        ...decision,
        action: 'escalate',
        category: 'low_confidence',
        reason: `Confidence ${decision.confidence.toFixed(2)} below threshold ${this.deps.autoSendConfidence.toFixed(2)} (${decision.reason})`,
      };
    }

    return decision;
  }

  async approveById(approvalId?: string, notifyConfirmation = false): Promise<ApprovalActionResult> {
    const approval = approvalId
      ? this.deps.store.getApproval(approvalId)
      : this.deps.store.getLatestPendingApproval();

    if (!approval) {
      return {
        ok: false,
        message: approvalId ? `No approval found with ID #${approvalId}.` : 'No pending approvals right now.',
      };
    }
    if (approval.status !== 'pending') {
      return {
        ok: false,
        approval,
        message: `Approval #${approval.id} is already marked as ${approval.status}.`,
      };
    }

    return this.sendApprovedText(approval, approval.draftReply, notifyConfirmation);
  }

  async editAndSendById(
    approvalId: string | undefined,
    customMessage: string,
    notifyConfirmation = false,
  ): Promise<ApprovalActionResult> {
    const approval = approvalId
      ? this.deps.store.getApproval(approvalId)
      : this.deps.store.getLatestPendingApproval();

    if (!approval) {
      return {
        ok: false,
        message: approvalId ? `No approval found with ID #${approvalId}.` : 'No pending approvals right now.',
      };
    }
    if (approval.status !== 'pending') {
      return {
        ok: false,
        approval,
        message: `Approval #${approval.id} is already marked as ${approval.status}.`,
      };
    }
    if (!customMessage.trim()) {
      return {
        ok: false,
        approval,
        message: 'Reply text cannot be empty.',
      };
    }

    return this.sendApprovedText(approval, customMessage.trim(), notifyConfirmation);
  }

  async skipById(approvalId?: string, notifyConfirmation = false): Promise<ApprovalActionResult> {
    const approval = approvalId
      ? this.deps.store.getApproval(approvalId)
      : this.deps.store.getLatestPendingApproval();

    if (!approval) {
      return {
        ok: false,
        message: approvalId ? `No approval found with ID #${approvalId}.` : 'No pending approvals right now.',
      };
    }
    if (approval.status !== 'pending') {
      return {
        ok: false,
        approval,
        message: `Approval #${approval.id} is already marked as ${approval.status}.`,
      };
    }

    this.deps.store.updateApprovalStatus(approval.id, 'skipped');
    const message = `Skipped #${approval.id} (${approval.guestName}). Nothing was sent to the guest.`;
    if (notifyConfirmation) {
      await this.deps.notifier.notifyAlert({
        title: `Alfred #${approval.id} Skipped`,
        message,
        priority: 'low',
      });
    }
    return { ok: true, approval, message };
  }

  private async sendApprovedText(
    approval: PendingApproval,
    textToSend: string,
    notifyConfirmation: boolean,
  ): Promise<ApprovalActionResult> {
    const violations = findAirbnbContentViolations(textToSend);
    if (violations.length > 0) {
      return {
        ok: false,
        approval,
        message: `Cannot send #${approval.id}: message ${violations.join(', ')}. Airbnb blocks phone numbers, emails, and URLs.`,
      };
    }

    await this.deps.repull.sendMessage(
      approval.conversationId,
      textToSend,
      buildMessageIdempotencyKey('approved', approval.conversationId, approval.messageId, textToSend),
    );
    this.deps.store.updateApprovalStatus(approval.id, 'sent');

    const message = `Sent reply #${approval.id} to ${approval.guestName}!`;
    if (notifyConfirmation) {
      await this.deps.notifier.notifyAlert({
        title: `Alfred #${approval.id} Sent`,
        message,
        priority: 'low',
      });
    }
    return { ok: true, approval, message };
  }

  async handleHostSms(body: string): Promise<string> {
    const cmd = parseHostSmsCommand(body);

    if (cmd.type === 'status') {
      const pending = this.deps.store.listPendingApprovals();
      const ids = pending.map((p) => `#${p.id}`).join(', ') || 'none';
      return `Alfred status: mode=${this.getCurrentMode()}, pending approvals=${pending.length} (${ids}).`;
    }

    if (cmd.type === 'set_mode') {
      this.setMode(cmd.mode);
      return `Alfred mode updated to ${cmd.mode.toUpperCase()}.`;
    }

    if (cmd.type === 'help') {
      return 'Alfred commands: YES [#] | EDIT [#]: <reply> | NO [#] | STATUS | MODE HYBRID | MODE COPILOT';
    }

    if (cmd.type === 'skip') {
      const result = await this.skipById(cmd.approvalId);
      return result.message;
    }

    if (cmd.type === 'edit') {
      const result = await this.editAndSendById(cmd.approvalId, cmd.message);
      return result.message;
    }

    const result = await this.approveById(cmd.approvalId);
    return result.message;
  }

  private async handleBookingWelcomeEvent(
    envelope: RepullWebhookEnvelope,
  ): Promise<HandleWebhookResult> {
    if (envelope.event === 'reservation.thread.assigned') {
      const reservationId = extractIdValue(envelope.data.reservationId);
      const threadId =
        extractIdValue(envelope.data.threadId) ?? extractIdValue(envelope.data.conversationId);
      if (!reservationId || !threadId) {
        this.deps.store.markEventProcessed(envelope.eventId);
        return { outcome: 'ignored_event_type' };
      }

      const pending = this.deps.store.getPendingWelcome(reservationId);
      if (!pending || this.deps.store.hasWelcomedReservation(reservationId)) {
        this.deps.store.markEventProcessed(envelope.eventId);
        return { outcome: 'ignored_event_type' };
      }

      const conv = await this.deps.repull.getConversation(threadId);
      const guestName =
        pickRealGuestName(conv?.guestName, pending.guestName) ?? 'Guest';
      const listingName = conv?.listingName ?? pending.listingName;
      const result = await this.dispatchBookingWelcome({
        reservationId,
        conversationId: threadId,
        guestName,
        listingName,
      });
      this.deps.store.markEventProcessed(envelope.eventId);
      return result;
    }

    const obj =
      envelope.data.object && typeof envelope.data.object === 'object'
        ? (envelope.data.object as Record<string, unknown>)
        : envelope.data;

    const reservationId = extractIdValue(obj.id) ?? extractIdValue(envelope.data.reservationId);
    const status = String(obj.status ?? '').toLowerCase();
    if (!reservationId || status !== 'confirmed') {
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_event_type' };
    }

    if (envelope.event === 'reservation.updated') {
      const prev =
        envelope.data.previousAttributes && typeof envelope.data.previousAttributes === 'object'
          ? (envelope.data.previousAttributes as Record<string, unknown>)
          : undefined;
      const prevStatus = String(prev?.status ?? '').toLowerCase();
      const justConfirmed =
        prevStatus === 'pending' ||
        prevStatus === 'inquiry' ||
        prevStatus === 'awaiting_payment' ||
        prevStatus === 'requested';
      if (!justConfirmed) {
        this.deps.store.markEventProcessed(envelope.eventId);
        return { outcome: 'ignored_event_type' };
      }
    }

    // Never welcome past stays or historical imports older than 48h
    const checkOutRaw =
      (typeof obj.checkoutDate === 'string' && obj.checkoutDate) ||
      (typeof obj.checkOut === 'string' && obj.checkOut) ||
      undefined;
    if (checkOutRaw) {
      const checkOutMs = Date.parse(checkOutRaw);
      if (Number.isFinite(checkOutMs) && checkOutMs + 24 * 60 * 60 * 1000 < Date.now()) {
        this.deps.store.markEventProcessed(envelope.eventId);
        return { outcome: 'ignored_event_type' };
      }
    }

    if (this.deps.store.hasWelcomedReservation(reservationId)) {
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_duplicate_message' };
    }

    const primaryGuest =
      obj.primaryGuest && typeof obj.primaryGuest === 'object'
        ? (obj.primaryGuest as Record<string, unknown>)
        : undefined;
    const guestId = extractIdValue(obj.guestId) ?? extractIdValue(primaryGuest?.id);
    const initialGuestName = pickRealGuestName(
      typeof primaryGuest?.firstName === 'string' ? primaryGuest.firstName : undefined,
      typeof obj.guestName === 'string' ? obj.guestName : undefined,
    );
    const listingName = typeof obj.listingName === 'string' ? obj.listingName : undefined;

    let conversationId =
      extractIdValue(obj.threadId) ??
      extractIdValue(obj.conversationId) ??
      extractIdValue(envelope.data.threadId) ??
      extractIdValue(envelope.data.conversationId);
    let convGuestName: string | undefined;
    let convListingName: string | undefined;

    if (!conversationId && this.deps.repull.listConversations) {
      try {
        const conversations = await this.deps.repull.listConversations({
          limit: 25,
          order: 'recent',
        });
        const match =
          conversations.find((c) => c.reservationId === reservationId) ??
          (guestId ? conversations.find((c) => c.guestId === guestId) : undefined);
        if (match) {
          conversationId = match.id;
          convGuestName = match.guestName;
          convListingName = match.listingName;
        }
      } catch (err) {
        console.warn(`[Alfred] Failed to look up conversation for reservation ${reservationId}:`, err);
      }
    }

    if (!conversationId) {
      this.deps.store.queuePendingWelcome({
        reservationId,
        guestName: initialGuestName,
        listingName,
      });
      this.deps.store.markEventProcessed(envelope.eventId);
      console.log(
        `[Alfred] Queued booking welcome for reservation ${reservationId} (waiting for conversation thread to attach)`,
      );
      return { outcome: 'welcome_queued' };
    }

    const guestName = pickRealGuestName(convGuestName, initialGuestName) ?? 'Guest';
    const result = await this.dispatchBookingWelcome({
      reservationId,
      conversationId,
      guestName,
      listingName: convListingName ?? listingName,
    });
    this.deps.store.markEventProcessed(envelope.eventId);
    return result;
  }

  private async dispatchBookingWelcome(input: {
    reservationId: string;
    conversationId: string;
    guestName: string;
    listingName?: string;
  }): Promise<HandleWebhookResult> {
    const welcomeText = buildBookingWelcomeMessage(input.guestName);
    const mode = this.getCurrentMode();

    if (mode === 'hybrid') {
      await this.deps.repull.sendMessage(
        input.conversationId,
        welcomeText,
        buildMessageIdempotencyKey('auto', input.conversationId, `welcome-${input.reservationId}`, welcomeText),
      );
      this.deps.store.markReservationWelcomed(input.reservationId);
      await this.deps.notifier.notifyAlert({
        title: `Alfred Sent Booking Welcome — ${input.guestName}`,
        message: `Auto-sent your booking welcome message on reservation #${input.reservationId}.`,
        priority: 'low',
      });
      console.log(
        `[Alfred] Auto-sent booking welcome on conversation ${input.conversationId} (reservation ${input.reservationId})`,
      );
      return { outcome: 'welcome_sent' };
    }

    const approval = this.deps.store.createApproval({
      conversationId: input.conversationId,
      messageId: `welcome-${input.reservationId}`,
      guestName: input.guestName,
      listingName: input.listingName,
      guestMessage: `(New confirmed booking #${input.reservationId})`,
      draftReply: welcomeText,
      reason: 'New booking confirmed — ready to send your welcome message (Copilot mode active)',
      category: 'routine_guidebook',
    });
    this.deps.store.markReservationWelcomed(input.reservationId);
    await this.deps.notifier.notifyEscalation(approval, mode);
    console.log(
      `[Alfred] Drafted booking welcome #${approval.id} for ${input.guestName} (reservation ${input.reservationId})`,
    );
    return { outcome: 'welcome_escalated', approval };
  }
}

export function buildBookingWelcomeMessage(guestName?: string): string {
  const realName = pickRealGuestName(guestName);
  const firstName = realName?.split(/\s+/)[0];
  const greeting = firstName ? `Hi ${firstName},` : 'Hi there,';
  return [
    greeting,
    '',
    "Thanks for booking our home. We're looking forward to hosting you. Check-in is anytime after 3:00 PM with easy self check-in, and all the lockbox and house details will be ready for you before arrival.",
    '',
    'Feel free to reach out if you have any questions while planning your trip. Happy to help.',
  ].join('\n');
}

function pickRealGuestName(...candidates: Array<string | undefined>): string | undefined {
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const lower = trimmed.toLowerCase();
    if (lower === 'guest' || lower === 'airbnb guest' || lower === 'unknown' || lower === 'repull api') {
      continue;
    }
    return trimmed;
  }
  return undefined;
}

function buildMessageIdempotencyKey(
  kind: 'auto' | 'approved',
  conversationId: string,
  messageId: string,
  body: string,
): string {
  const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
  return `alfred-${kind}-${conversationId}-${messageId}-${hash}`;
}

function extractIdValue(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function extractConversationId(data: Record<string, unknown>): string | undefined {
  const direct =
    extractIdValue(data.conversationId) ??
    extractIdValue(data.threadId) ??
    extractIdValue(data.id);
  if (direct) return direct;
  const nested = data.conversation as Record<string, unknown> | undefined;
  if (nested) return extractIdValue(nested.id);
  return undefined;
}

function extractInlineMessage(
  data: Record<string, unknown>,
  conversationId: string,
): RepullMessage | null {
  const candidate =
    (data.latestMessage as Record<string, unknown> | undefined) ??
    (data.lastMessage as Record<string, unknown> | undefined) ??
    (data.message && typeof data.message === 'object'
      ? (data.message as Record<string, unknown>)
      : undefined) ??
    (typeof data.body === 'string' || typeof data.messageId === 'string' ? data : undefined);

  if (!candidate) return null;
  return normalizeMessage(candidate, conversationId);
}
