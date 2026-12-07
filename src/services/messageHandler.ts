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
