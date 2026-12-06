import type { AlfredMode, PendingApproval } from '../types.js';

export type AlertPriority = 'low' | 'default' | 'high' | 'urgent';

export interface HostNotifier {
  notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void>;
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

  async notifyAlert(input: {
    title: string;
    message: string;
    priority?: AlertPriority;
  }): Promise<void> {
    await Promise.all(this.notifiers.map((n) => n.notifyAlert(input)));
  }
}
