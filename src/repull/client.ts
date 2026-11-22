import type { RepullConversation, RepullMessage, RepullReservation } from '../types.js';

export interface RepullClientOptions {
  apiKey: string;
  baseUrl?: string;
}

export interface SendMessageResult {
  status: number;
  messageId?: string;
  deliveryStatus?: string;
  raw: unknown;
}

export interface RepullApi {
  getConversation(conversationId: string): Promise<RepullConversation | null>;
  getConversationMessages(conversationId: string): Promise<RepullMessage[]>;
  getReservation(reservationId: string): Promise<RepullReservation | null>;
  sendMessage(
    conversationId: string,
    message: string,
    idempotencyKey?: string,
  ): Promise<SendMessageResult>;
  createConnectSession(input: {
    redirectUrl: string;
    accessType?: 'messaging' | 'full' | 'read_only';
    allowedProviders?: string[];
  }): Promise<{ sessionId: string; url: string; expiresAt?: string }>;
  registerWebhook(input: {
    url: string;
    events: string[];
  }): Promise<{ id?: string; secret?: string; raw: unknown }>;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function normalizeSenderRole(raw: Record<string, unknown>): RepullMessage['senderRole'] {
  const roleCandidate = (
    asString(raw.senderRole) ??
    asString(raw.senderType) ??
    asString(raw.role) ??
    asString(raw.direction) ??
    ''
  ).toLowerCase();

  if (roleCandidate === 'guest' || roleCandidate === 'inbound' || roleCandidate === 'incoming') {
    return 'guest';
  }
  if (
    roleCandidate === 'host' ||
    roleCandidate === 'cohost' ||
    roleCandidate === 'outbound' ||
    roleCandidate === 'outgoing'
  ) {
    return 'host';
  }
  if (roleCandidate === 'system') {
    return 'system';
  }
  if (raw.fromGuest === true || raw.isFromGuest === true) return 'guest';
  if (raw.fromHost === true || raw.isFromHost === true) return 'host';
  return 'unknown';
}

export function normalizeMessage(
  raw: Record<string, unknown>,
  fallbackConversationId: string,
): RepullMessage {
  const id =
    asString(raw.id) ??
    asString(raw.messageId) ??
    `${fallbackConversationId}-${Date.now()}`;
  const body =
    asString(raw.message) ??
    asString(raw.body) ??
    asString(raw.text) ??
    asString(raw.content) ??
    '';

  return {
    id,
    conversationId: asString(raw.conversationId) ?? fallbackConversationId,
    senderRole: normalizeSenderRole(raw),
    senderName: asString(raw.senderName) ?? asString(raw.authorName),
    body,
    createdAt:
      asString(raw.createdAt) ??
      asString(raw.sentAt) ??
      asString(raw.timestamp) ??
      new Date().toISOString(),
    status: asString(raw.status),
  };
}

export class RepullClient implements RepullApi {
  private readonly apiKey: string;
  private readonly baseUrl: string;

  constructor(options: RepullClientOptions) {
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? 'https://api.repull.dev').replace(/\/+$/, '');
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<{ status: number; data: T }> {
    if (!this.apiKey) {
      throw new Error('REPULL_API_KEY is not configured');
    }

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        ...extraHeaders,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    let json: unknown = {};
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = { raw: text };
      }
    }

    if (!res.ok) {
      throw new Error(
        `Repull API ${method} ${path} failed (${res.status}): ${JSON.stringify(json)}`,
      );
    }

    return { status: res.status, data: json as T };
  }

  async getConversation(conversationId: string): Promise<RepullConversation | null> {
    try {
      const { data } = await this.request<Record<string, unknown>>(
        'GET',
        `/v1/conversations/${encodeURIComponent(conversationId)}`,
      );
      const record = (data.data as Record<string, unknown> | undefined) ?? data;
      const guestObj = record.guest as Record<string, unknown> | undefined;
      const listingObj = record.listing as Record<string, unknown> | undefined;

      return {
        id: asString(record.id) ?? conversationId,
        listingId: asString(record.listingId) ?? asString(listingObj?.id),
        listingName: asString(record.listingName) ?? asString(listingObj?.name) ?? asString(listingObj?.title),
        reservationId: asString(record.reservationId),
        guestName:
          asString(record.guestName) ??
          asString(guestObj?.fullName) ??
          asString(guestObj?.firstName),
        platform: asString(record.platform) ?? asString(record.channel),
      };
    } catch (err) {
      console.warn(`[Repull] Could not fetch conversation ${conversationId}:`, err);
      return null;
    }
  }

  async getConversationMessages(conversationId: string): Promise<RepullMessage[]> {
    const { data } = await this.request<Record<string, unknown>>(
      'GET',
      `/v1/conversations/${encodeURIComponent(conversationId)}/messages?limit=20`,
    );

    const items = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.messages)
        ? data.messages
        : Array.isArray(data)
          ? data
          : [];

    return items
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => normalizeMessage(item, conversationId))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getReservation(reservationId: string): Promise<RepullReservation | null> {
    try {
      const { data } = await this.request<Record<string, unknown>>(
        'GET',
        `/v1/reservations/${encodeURIComponent(reservationId)}`,
      );
      const record = (data.data as Record<string, unknown> | undefined) ?? data;
      const guestObj = record.guest as Record<string, unknown> | undefined;
      const listingObj = record.listing as Record<string, unknown> | undefined;
      const accessCodes = record.accessCodes as Array<Record<string, unknown>> | undefined;

      return {
        id: asString(record.id) ?? reservationId,
        listingId: asString(record.listingId) ?? asString(listingObj?.id),
        listingName: asString(record.listingName) ?? asString(listingObj?.name),
        guestName:
          asString(record.guestName) ??
          asString(guestObj?.fullName) ??
          asString(guestObj?.firstName),
        checkIn: asString(record.checkIn) ?? asString(record.checkInDate) ?? asString(record.startDate),
        checkOut: asString(record.checkOut) ?? asString(record.checkOutDate) ?? asString(record.endDate),
        guestCount: typeof record.guestCount === 'number' ? record.guestCount : undefined,
        status: asString(record.status),
        accessCode: asString(accessCodes?.[0]?.code),
      };
    } catch (err) {
      console.warn(`[Repull] Could not fetch reservation ${reservationId}:`, err);
      return null;
    }
  }

  async sendMessage(
    conversationId: string,
    message: string,
    idempotencyKey?: string,
  ): Promise<SendMessageResult> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) {
      headers['Idempotency-Key'] = idempotencyKey;
    }

    const { status, data } = await this.request<Record<string, unknown>>(
      'POST',
      `/v1/conversations/${encodeURIComponent(conversationId)}/messages`,
      { message },
      headers,
    );

    const record = (data.data as Record<string, unknown> | undefined) ?? data;
    return {
      status,
      messageId: asString(record.id) ?? asString(record.messageId),
      deliveryStatus: asString(record.status),
      raw: data,
    };
  }

  async createConnectSession(input: {
    redirectUrl: string;
    accessType?: 'messaging' | 'full' | 'read_only';
    allowedProviders?: string[];
  }): Promise<{ sessionId: string; url: string; expiresAt?: string }> {
    const { data } = await this.request<Record<string, unknown>>('POST', '/v1/connect', {
      redirectUrl: input.redirectUrl,
      accessType: input.accessType ?? 'messaging',
      allowedProviders: input.allowedProviders ?? ['airbnb'],
    });

    const record = (data.data as Record<string, unknown> | undefined) ?? data;
    const url = asString(record.url);
    const sessionId = asString(record.sessionId) ?? '';
    if (!url) {
      throw new Error(`Repull connect session did not return a URL: ${JSON.stringify(data)}`);
    }
    return {
      sessionId,
      url,
      expiresAt: asString(record.expiresAt),
    };
  }

  async registerWebhook(input: {
    url: string;
    events: string[];
  }): Promise<{ id?: string; secret?: string; raw: unknown }> {
    const { data } = await this.request<Record<string, unknown>>('POST', '/v1/webhooks', {
      url: input.url,
      events: input.events,
    });

    const record = (data.data as Record<string, unknown> | undefined) ?? data;
    return {
      id: asString(record.id),
      secret: asString(record.secret),
      raw: data,
    };
  }
}
