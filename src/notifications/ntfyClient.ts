import type { AlfredMode, EscalationCategory, PendingApproval } from '../types.js';
import { signActionToken } from './actionToken.js';
import type { AlertPriority, HostNotifier } from './notifier.js';

export interface NtfyConfig {
  serverUrl: string;
  topic: string;
  accessToken: string;
  publicBaseUrl: string;
  actionSecret: string;
  enabled: boolean;
}

interface NtfyAction {
  action: 'http' | 'view';
  label: string;
  url: string;
  method?: 'POST' | 'GET' | 'PUT';
  clear?: boolean;
}

interface NtfyJsonPayload {
  topic: string;
  title: string;
  message: string;
  priority: 1 | 2 | 3 | 4 | 5;
  tags?: string[];
  click?: string;
  actions?: NtfyAction[];
}

export function priorityForCategory(category: EscalationCategory): 3 | 4 | 5 {
  if (category === 'maintenance_or_safety' || category === 'complaint_or_negative_sentiment') {
    return 5;
  }
  if (
    category === 'refund_or_discount' ||
    category === 'booking_alteration' ||
    category === 'early_checkin_or_late_checkout'
  ) {
    return 4;
  }
  return 3;
}

function mapAlertPriority(priority?: AlertPriority): 2 | 3 | 4 | 5 {
  switch (priority) {
    case 'low':
      return 2;
    case 'high':
      return 4;
    case 'urgent':
      return 5;
    default:
      return 3;
  }
}

export class NtfyNotifier implements HostNotifier {
  private readonly cfg: NtfyConfig;

  constructor(cfg: NtfyConfig) {
    this.cfg = cfg;
  }

  buildEscalationPayload(approval: PendingApproval, mode: AlfredMode): NtfyJsonPayload {
    const priority = priorityForCategory(approval.category);
    const titlePrefix = mode === 'copilot' ? 'Draft' : priority === 5 ? 'Urgent' : 'Escalation';
    const title = `Alfred #${approval.id} (${titlePrefix}) — ${approval.guestName}`;

    const messageLines = [
      approval.listingName ? `Listing: ${approval.listingName}` : null,
      `Reason: ${approval.reason}`,
      '',
      `Guest: "${truncate(approval.guestMessage, 320)}"`,
      '',
      `Alfred's draft: "${truncate(approval.draftReply, 500)}"`,
    ].filter((line): line is string => line !== null);

    const tags =
      priority === 5
        ? ['rotating_light', 'house']
        : priority === 4
          ? ['bell', 'house']
          : ['speech_balloon', 'house'];

    const payload: NtfyJsonPayload = {
      topic: this.cfg.topic,
      title,
      message: messageLines.join('\n'),
      priority,
      tags,
    };

    if (this.cfg.publicBaseUrl && this.cfg.actionSecret) {
      const base = this.cfg.publicBaseUrl.replace(/\/+$/, '');
      const approveToken = signActionToken(approval.id, 'approve', this.cfg.actionSecret);
      const editToken = signActionToken(approval.id, 'edit', this.cfg.actionSecret);
      const skipToken = signActionToken(approval.id, 'skip', this.cfg.actionSecret);

      const approveUrl = `${base}/actions/approvals/${encodeURIComponent(approval.id)}/approve?token=${encodeURIComponent(approveToken)}`;
      const editUrl = `${base}/actions/approvals/${encodeURIComponent(approval.id)}/edit?token=${encodeURIComponent(editToken)}`;
      const skipUrl = `${base}/actions/approvals/${encodeURIComponent(approval.id)}/skip?token=${encodeURIComponent(skipToken)}`;

      payload.click = editUrl;
      payload.actions = [
        {
          action: 'http',
          label: 'Approve & Send',
          url: approveUrl,
          method: 'POST',
          clear: true,
        },
        {
          action: 'view',
          label: 'Edit Reply',
          url: editUrl,
          clear: false,
        },
        {
          action: 'http',
          label: 'Skip',
          url: skipUrl,
          method: 'POST',
          clear: true,
        },
      ];
    }

    return payload;
  }

  async notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void> {
    const payload = this.buildEscalationPayload(approval, mode);
    await this.publish(payload);
  }

  async notifyAlert(input: {
    title: string;
    message: string;
    priority?: AlertPriority;
  }): Promise<void> {
    const priority = mapAlertPriority(input.priority);
    await this.publish({
      topic: this.cfg.topic,
      title: input.title,
      message: input.message,
      priority,
      tags: priority >= 4 ? ['warning'] : ['white_check_mark'],
    });
  }

  async publish(payload: NtfyJsonPayload): Promise<void> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.cfg.accessToken) {
      headers.Authorization = `Bearer ${this.cfg.accessToken}`;
    }

    const endpoint = this.cfg.serverUrl.replace(/\/+$/, '');
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`ntfy publish failed (${res.status}): ${body}`);
    }
  }
}

function truncate(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}
