import type { AlfredMode, PendingApproval, PendingReviewApproval } from '../types.js';

export type AlertPriority = 'low' | 'default' | 'high' | 'urgent';

export interface HostNotifier {
  notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void>;
  notifyReviewApproval?(approval: PendingReviewApproval): Promise<void>;
  notifyAlert(input: {
    title: string;
    message: string;
    priority?: AlertPriority;
  }): Promise<void>;
}

export class ConsoleNotifier implements HostNotifier {
  async notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void> {
    console.log('\n========== [ALFRED ESCALATION DRY-RUN] ==========');
    console.log(`#${approval.id} (${mode.toUpperCase()}) | ${approval.guestName}${approval.listingName ? ` — ${approval.listingName}` : ''}`);
    console.log(`Reason: ${approval.reason}`);
    console.log(`Guest:  "${approval.guestMessage}"`);
    console.log(`Draft:  "${approval.draftReply}"`);
    console.log('=================================================\n');
  }

  async notifyReviewApproval(approval: PendingReviewApproval): Promise<void> {
    console.log('\n========== [ALFRED REVIEW DRY-RUN] ==========');
    console.log(
      `#R${approval.id} (${approval.kind}) | ${approval.guestName}${approval.listingName ? ` — ${approval.listingName}` : ''}`,
    );
    if (approval.guestReviewText) {
      console.log(`Guest Review (${approval.guestRating ?? '?'}★): "${approval.guestReviewText}"`);
    }
    console.log(`Draft: "${approval.draftText}"`);
    console.log('=============================================\n');
  }

  async notifyAlert(input: {
    title: string;
    message: string;
    priority?: AlertPriority;
  }): Promise<void> {
    console.log(`[Alfred Alert | ${input.priority ?? 'default'}] ${input.title}: ${input.message}`);
  }
}

export class CompositeNotifier implements HostNotifier {
  private readonly notifiers: HostNotifier[];

  constructor(notifiers: HostNotifier[]) {
    this.notifiers = notifiers.length > 0 ? notifiers : [new ConsoleNotifier()];
  }

  async notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void> {
    await Promise.all(this.notifiers.map((n) => n.notifyEscalation(approval, mode)));
  }

  async notifyReviewApproval(approval: PendingReviewApproval): Promise<void> {
    await Promise.all(
      this.notifiers.map((n) =>
        n.notifyReviewApproval
          ? n.notifyReviewApproval(approval)
          : n.notifyAlert({
              title:
                approval.kind === 'guest_review'
                  ? `Alfred Review #R${approval.id} — Rate ${approval.guestName}`
                  : `Alfred Review Reply #R${approval.id} — ${approval.guestName}`,
              message: approval.draftText,
              priority: 'default',
            }),
      ),
    );
  }

  async notifyAlert(input: {
    title: string;
    message: string;
    priority?: AlertPriority;
  }): Promise<void> {
    await Promise.all(this.notifiers.map((n) => n.notifyAlert(input)));
  }
}
