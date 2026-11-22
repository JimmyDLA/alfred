import fs from 'node:fs';
import path from 'node:path';
import type { AlfredMode, EscalationCategory, PendingApproval } from '../types.js';

interface PersistedState {
  modeOverride?: AlfredMode;
  nextApprovalNumber: number;
  processedEventIds: string[];
  processedMessageIds: string[];
  approvals: Record<string, PendingApproval>;
}

const MAX_TRACKED_IDS = 2000;

export class StateStore {
  private readonly filePath: string | null;
  private state: PersistedState;

  constructor(filePath: string | null = null) {
    this.filePath = filePath ? path.resolve(filePath) : null;
    this.state = this.load();
  }

  private load(): PersistedState {
    if (this.filePath && fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedState>;
        return {
          modeOverride: parsed.modeOverride,
          nextApprovalNumber: parsed.nextApprovalNumber ?? 1,
          processedEventIds: Array.isArray(parsed.processedEventIds)
            ? parsed.processedEventIds
            : [],
          processedMessageIds: Array.isArray(parsed.processedMessageIds)
            ? parsed.processedMessageIds
            : [],
          approvals: parsed.approvals ?? {},
        };
      } catch (err) {
        console.warn('[Alfred] Failed to read state file, starting fresh:', err);
      }
    }

    return {
      nextApprovalNumber: 1,
      processedEventIds: [],
      processedMessageIds: [],
      approvals: {},
    };
  }

  private persist(): void {
    if (!this.filePath) return;
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getModeOverride(): AlfredMode | undefined {
    return this.state.modeOverride;
  }

  setModeOverride(mode: AlfredMode): void {
    this.state.modeOverride = mode;
    this.persist();
  }

  hasProcessedEvent(eventId: string): boolean {
    return this.state.processedEventIds.includes(eventId);
  }

  markEventProcessed(eventId: string): void {
    if (!eventId || this.hasProcessedEvent(eventId)) return;
    this.state.processedEventIds.push(eventId);
    if (this.state.processedEventIds.length > MAX_TRACKED_IDS) {
      this.state.processedEventIds = this.state.processedEventIds.slice(-MAX_TRACKED_IDS);
    }
    this.persist();
  }

  hasProcessedMessage(messageId: string): boolean {
    return this.state.processedMessageIds.includes(messageId);
  }

  markMessageProcessed(messageId: string): void {
    if (!messageId || this.hasProcessedMessage(messageId)) return;
    this.state.processedMessageIds.push(messageId);
    if (this.state.processedMessageIds.length > MAX_TRACKED_IDS) {
      this.state.processedMessageIds = this.state.processedMessageIds.slice(-MAX_TRACKED_IDS);
    }
    this.persist();
  }

  createApproval(input: {
    conversationId: string;
    messageId: string;
    guestName: string;
    listingName?: string;
    guestMessage: string;
    draftReply: string;
    reason: string;
    category: EscalationCategory;
  }): PendingApproval {
    const id = String(this.state.nextApprovalNumber++);
    const approval: PendingApproval = {
      id,
      ...input,
      createdAt: new Date().toISOString(),
      status: 'pending',
    };
    this.state.approvals[id] = approval;
    this.persist();
    return approval;
  }

  getApproval(id: string): PendingApproval | undefined {
    return this.state.approvals[id];
  }

  listPendingApprovals(): PendingApproval[] {
    return Object.values(this.state.approvals)
      .filter((a) => a.status === 'pending')
      .sort((a, b) => Number(b.id) - Number(a.id));
  }

  getLatestPendingApproval(): PendingApproval | undefined {
    return this.listPendingApprovals()[0];
  }

  updateApprovalStatus(id: string, status: PendingApproval['status']): PendingApproval | undefined {
    const existing = this.state.approvals[id];
    if (!existing) return undefined;
    existing.status = status;
    this.persist();
    return existing;
  }
}
