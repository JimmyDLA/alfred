import { findAirbnbContentViolations, type AlfredBrain } from '../ai/alfredBrain.js';
import { normalizeMessage, type RepullApi } from '../repull/client.js';
import { parseHostSmsCommand, type SmsNotifier } from '../sms/twilioClient.js';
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
  sms: SmsNotifier;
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
    | 'delivery_failure_alerted';
  decision?: AlfredDecision;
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

  async handleRepullEvent(envelope: RepullWebhookEnvelope): Promise<HandleWebhookResult> {
    if (this.deps.store.hasProcessedEvent(envelope.eventId)) {
      return { outcome: 'ignored_duplicate_event' };
    }

    if (envelope.event === 'conversation.message.status_changed') {
      const status = String(envelope.data.status ?? '').toLowerCase();
      if (status === 'failed') {
        const conversationId = String(envelope.data.conversationId ?? 'unknown');
        const reason = String(envelope.data.statusReason ?? 'Unknown delivery error');
        await this.deps.sms.sendToHost(
          `[Alfred Alert] A message failed to deliver on conversation ${conversationId}. Reason: ${reason}. Please check Airbnb.`,
        );
        this.deps.store.markEventProcessed(envelope.eventId);
        return { outcome: 'delivery_failure_alerted' };
      }
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_event_type' };
    }

    if (envelope.event !== 'conversation.updated') {
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_event_type' };
    }

    const conversationId = extractConversationId(envelope.data);
    if (!conversationId) {
      console.warn('[Alfred] conversation.updated missing conversationId:', envelope.data);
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
      conversation?.reservationId ??
      (typeof envelope.data.reservationId === 'string' ? envelope.data.reservationId : undefined);

    let reservation: RepullReservation | null = null;
    if (reservationId) {
      reservation = await this.deps.repull.getReservation(reservationId);
    }

    const guestName =
      conversation?.guestName ??
      reservation?.guestName ??
      latestMessage.senderName ??
      'Guest';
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
   * or escalates via SMS. Also usable by the local simulation route.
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
    const rawDecision = await this.deps.brain.evaluate({
      guidebook: this.deps.getGuidebook(),
      hostName: this.deps.hostName,
      guestName: input.guestName,
      listingName: input.listingName,
      reservation: input.reservation ?? null,
      recentMessages: input.recentMessages,
      latestGuestMessage: input.latestMessage.body,
    });

    const decision = this.applyGuardrails(rawDecision, mode);

    if (decision.action === 'auto_send' && !input.dryRun) {
      await this.deps.repull.sendMessage(
        input.conversationId,
        decision.draftReply,
        `alfred-reply-${input.latestMessage.id}`,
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

    const smsBody = this.deps.sms.formatEscalationSms(approval, mode);
    await this.deps.sms.sendToHost(smsBody);

    console.log(
      `[Alfred] Escalated conversation ${input.conversationId} as approval #${approval.id} (${decision.category}: ${decision.reason})`,
    );

    return { outcome: 'escalated', decision, approval };
  }

  private applyGuardrails(decision: AlfredDecision, mode: AlfredMode): AlfredDecision {
    const violations = findAirbnbContentViolations(decision.draftReply);
    if (violations.length > 0) {
      return {
        ...decision,
        action: 'escalate',
        category: 'airbnb_content_policy',
        reason: `Blocked auto-send: draft ${violations.join(', ')} (Airbnb rejects these)`,
      };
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

  async handleHostSms(body: string): Promise<string> {
    const cmd = parseHostSmsCommand(body);

    if (cmd.type === 'status') {
      const pending = this.deps.store.listPendingApprovals();
      const ids = pending.map((p) => `#${p.id}`).join(', ') || 'none';
      return `Alfred status: mode=${this.getCurrentMode()}, pending approvals=${pending.length} (${ids}).`;
    }

    if (cmd.type === 'set_mode') {
      this.deps.store.setModeOverride(cmd.mode);
      return `Alfred mode updated to ${cmd.mode.toUpperCase()}.`;
    }

    if (cmd.type === 'help') {
      return 'Alfred commands: YES [#] | EDIT [#]: <reply> | NO [#] | STATUS | MODE HYBRID | MODE COPILOT';
    }

    const approval = cmd.approvalId
      ? this.deps.store.getApproval(cmd.approvalId)
      : this.deps.store.getLatestPendingApproval();

    if (!approval) {
      return cmd.approvalId
        ? `No approval found with ID #${cmd.approvalId}.`
        : 'No pending approvals right now.';
    }

    if (approval.status !== 'pending') {
      return `Approval #${approval.id} is already marked as ${approval.status}.`;
    }

    if (cmd.type === 'skip') {
      this.deps.store.updateApprovalStatus(approval.id, 'skipped');
      return `Skipped #${approval.id} (${approval.guestName}). Nothing was sent to the guest.`;
    }

    const textToSend = cmd.type === 'edit' ? cmd.message : approval.draftReply;
    const violations = findAirbnbContentViolations(textToSend);
    if (violations.length > 0) {
      return `Cannot send #${approval.id}: message ${violations.join(', ')}. Airbnb blocks phone numbers, emails, and URLs. Reply with EDIT ${approval.id}: <revised text>.`;
    }

    await this.deps.repull.sendMessage(
      approval.conversationId,
      textToSend,
      `alfred-approved-${approval.id}`,
    );
    this.deps.store.updateApprovalStatus(approval.id, 'sent');

    return `Sent reply #${approval.id} to ${approval.guestName}!`;
  }
}

function extractConversationId(data: Record<string, unknown>): string | undefined {
  if (typeof data.conversationId === 'string' && data.conversationId) return data.conversationId;
  if (typeof data.id === 'string' && data.id) return data.id;
  const nested = data.conversation as Record<string, unknown> | undefined;
  if (nested && typeof nested.id === 'string' && nested.id) return nested.id;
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
      : undefined);

  if (!candidate) return null;
  return normalizeMessage(candidate, conversationId);
}
