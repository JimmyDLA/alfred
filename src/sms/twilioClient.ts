import twilio from 'twilio';
import type { AlertPriority, HostNotifier } from '../notifications/notifier.js';
import type { AlfredMode, PendingApproval } from '../types.js';

export interface SmsNotifier extends HostNotifier {
  sendToHost(body: string): Promise<void>;
  formatEscalationSms(approval: PendingApproval, mode: AlfredMode): string;
}

export type HostSmsCommand =
  | { type: 'approve'; approvalId?: string }
  | { type: 'skip'; approvalId?: string }
  | { type: 'edit'; approvalId?: string; message: string }
  | { type: 'status' }
  | { type: 'set_mode'; mode: AlfredMode }
  | { type: 'help' };

export function normalizePhoneNumber(num: string): string {
  return num.replace(/[^\d+]/g, '');
}

/**
 * Parses two-way SMS replies from the host:
 *   - "YES" / "YES 3" / "APPROVE 3" / "SEND 3"
 *   - "NO" / "NO 3" / "SKIP 3"
 *   - "EDIT: Sure, 1pm works!" / "EDIT 3: Sure, 1pm works!"
 *   - "STATUS"
 *   - "MODE COPILOT" / "MODE HYBRID"
 */
export function parseHostSmsCommand(rawBody: string): HostSmsCommand {
  const trimmed = rawBody.trim();
  if (!trimmed) return { type: 'help' };

  const approveMatch = trimmed.match(/^(?:yes|y|approve|send)(?:\s+#?(\d+))?$/i);
  if (approveMatch) {
    return { type: 'approve', approvalId: approveMatch[1] };
  }

  const skipMatch = trimmed.match(/^(?:no|n|skip|ignore|dismiss)(?:\s+#?(\d+))?$/i);
  if (skipMatch) {
    return { type: 'skip', approvalId: skipMatch[1] };
  }

  const editMatch = trimmed.match(/^edit(?:\s+#?(\d+))?\s*[:\-]?\s+([\s\S]+)$/i);
  if (editMatch && editMatch[2]?.trim()) {
    return {
      type: 'edit',
      approvalId: editMatch[1],
      message: editMatch[2].trim(),
    };
  }

  if (/^status$/i.test(trimmed)) {
    return { type: 'status' };
  }

  const modeMatch = trimmed.match(/^mode\s+(hybrid|copilot)$/i);
  if (modeMatch && modeMatch[1]) {
    return {
      type: 'set_mode',
      mode: modeMatch[1].toLowerCase() as AlfredMode,
    };
  }

  return { type: 'help' };
}

export function buildTwimlReply(message: string): string {
  const escaped = message
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escaped}</Message></Response>`;
}

export interface TwilioSmsConfig {
  accountSid: string;
  authToken: string;
  fromNumber: string;
  hostPhoneNumber: string;
  enabled: boolean;
}

export class TwilioSmsNotifier implements SmsNotifier {
  private readonly cfg: TwilioSmsConfig;
  private readonly client: ReturnType<typeof twilio> | null;

  constructor(cfg: TwilioSmsConfig) {
    this.cfg = cfg;
    this.client = cfg.enabled ? twilio(cfg.accountSid, cfg.authToken) : null;
  }

  formatEscalationSms(approval: PendingApproval, mode: AlfredMode): string {
    const header =
      mode === 'copilot'
        ? `[Alfred #${approval.id} - Draft]`
        : `[Alfred #${approval.id} - Escalation]`;

    const guestExcerpt = truncate(approval.guestMessage, 220);
    const draftExcerpt = truncate(approval.draftReply, 420);

    return [
      `${header} ${approval.guestName}${approval.listingName ? ` (${approval.listingName})` : ''}`,
      `Reason: ${approval.reason}`,
      `Guest: "${guestExcerpt}"`,
      `Draft: "${draftExcerpt}"`,
      `Reply: YES ${approval.id} | EDIT ${approval.id}: <msg> | NO ${approval.id}`,
    ].join('\n');
  }

  async notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void> {
    await this.sendToHost(this.formatEscalationSms(approval, mode));
  }

  async notifyAlert(input: {
    title: string;
    message: string;
    priority?: AlertPriority;
  }): Promise<void> {
    await this.sendToHost(`[${input.title}] ${input.message}`);
  }

  async sendToHost(body: string): Promise<void> {
    if (!this.client) {
      console.log('\n========== [ALFRED SMS DRY-RUN] ==========');
      console.log(body);
      console.log('==========================================\n');
      return;
    }

    await this.client.messages.create({
      from: this.cfg.fromNumber,
      to: this.cfg.hostPhoneNumber,
      body,
    });
  }

  validateWebhookSignature(
    signatureHeader: string | undefined,
    fullUrl: string,
    params: Record<string, string>,
  ): boolean {
    if (!this.cfg.enabled) return true;
    if (!signatureHeader) return false;
    return twilio.validateRequest(this.cfg.authToken, signatureHeader, fullUrl, params);
  }

  isAuthorizedHost(fromNumber: string | undefined): boolean {
    if (!this.cfg.hostPhoneNumber) return true;
    if (!fromNumber) return false;
    return normalizePhoneNumber(fromNumber) === normalizePhoneNumber(this.cfg.hostPhoneNumber);
  }
}

function truncate(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}
