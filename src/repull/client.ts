import type {
  GuestReviewSubmission,
  RepullConversation,
  RepullMessage,
  RepullReservation,
  RepullReview,
} from '../types.js';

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
  listConversations?(options?: {
    limit?: number;
    order?: 'recent' | 'created';
  }): Promise<RepullConversation[]>;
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
  listReviews?(options?: {
    reviewerRole?: 'host' | 'guest';
    limit?: number;
  }): Promise<RepullReview[]>;
  getReview?(reviewId: string): Promise<RepullReview | null>;
  submitGuestReview?(
    reviewId: string,
    input: GuestReviewSubmission,
  ): Promise<{ status: number; raw: unknown }>;
  replyToReview?(
    reviewId: string,
    message: string,
  ): Promise<{ status: number; raw: unknown }>;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asId(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function normalizeSenderRole(raw: Record<string, unknown>): RepullMessage['senderRole'] {
  const fromObj = raw.from && typeof raw.from === 'object' ? (raw.from as Record<string, unknown>) : undefined;
  const direction = (asString(raw.direction) ?? '').toLowerCase();
  const roleCandidate = (
    asString(raw.senderRole) ??
    asString(raw.senderType) ??
    asString(fromObj?.type) ??
    asString(raw.role) ??
    ''
  ).toLowerCase();

  if (roleCandidate === 'system') {
    return 'system';
  }
  if (roleCandidate === 'guest') {
    return 'guest';
  }
  if (roleCandidate === 'host' || roleCandidate === 'cohost' || roleCandidate === 'user') {
    return 'host';
  }
  if (direction === 'inbound' || direction === 'incoming') {
    return 'guest';
  }
  if (direction === 'outbound' || direction === 'outgoing') {
    return 'host';
  }
  if (raw.fromGuest === true || raw.isFromGuest === true) return 'guest';
  if (raw.fromHost === true || raw.isFromHost === true) return 'host';
  return 'unknown';
}

export function normalizeMessage(
  raw: Record<string, unknown>,
  fallbackConversationId: string,
): RepullMessage {
  const fromObj = raw.from && typeof raw.from === 'object' ? (raw.from as Record<string, unknown>) : undefined;
  const id =
    asId(raw.id) ??
    asId(raw.messageId) ??
    `${fallbackConversationId}-${Date.now()}`;
  const body =
    asString(raw.message) ??
    asString(raw.body) ??
    asString(raw.text) ??
    asString(raw.content) ??
    '';

  return {
    id,
    conversationId: asId(raw.conversationId) ?? asId(raw.threadId) ?? fallbackConversationId,
    senderRole: normalizeSenderRole(raw),
    senderName: asString(raw.senderName) ?? asString(fromObj?.name) ?? asString(raw.authorName),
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
        id: asId(record.id) ?? conversationId,
        listingId: asId(record.listingId) ?? asId(listingObj?.id),
        listingName:
          asString(record.listingName) ??
          asString(listingObj?.name) ??
          asString(listingObj?.title) ??
          asString(record.subject),
        reservationId: asId(record.reservationId),
        guestId: asId(record.guestId) ?? asId(guestObj?.id),
        guestName:
          asString(record.guestName) ??
          asString(guestObj?.displayName) ??
          asString(guestObj?.firstName) ??
          asString(guestObj?.fullName) ??
          asString(guestObj?.name),
        platform: asString(record.platform) ?? asString(record.channel),
      };
    } catch (err) {
      console.warn(`[Repull] Could not fetch conversation ${conversationId}:`, err);
      return null;
    }
  }

  async listConversations(options?: {
    limit?: number;
    order?: 'recent' | 'created';
  }): Promise<RepullConversation[]> {
    const params = new URLSearchParams();
    params.set('limit', String(options?.limit ?? 25));
    params.set('order', options?.order ?? 'recent');

    const { data } = await this.request<Record<string, unknown>>(
      'GET',
      `/v1/conversations?${params.toString()}`,
    );

    const items = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.conversations)
        ? data.conversations
        : Array.isArray(data)
          ? data
          : [];

    return items
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((record) => {
        const guestObj = record.guest as Record<string, unknown> | undefined;
        const listingObj = record.listing as Record<string, unknown> | undefined;
        return {
          id: asId(record.id) ?? '',
          listingId: asId(record.listingId) ?? asId(listingObj?.id),
          listingName:
            asString(record.listingName) ??
            asString(listingObj?.name) ??
            asString(listingObj?.title) ??
            asString(record.subject),
          reservationId: asId(record.reservationId),
          guestId: asId(record.guestId) ?? asId(guestObj?.id),
          guestName:
            asString(record.guestName) ??
            asString(guestObj?.displayName) ??
            asString(guestObj?.firstName) ??
            asString(guestObj?.fullName) ??
            asString(guestObj?.name),
          platform: asString(record.platform) ?? asString(record.channel),
        };
      })
      .filter((c) => Boolean(c.id));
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
      const guestObj =
        (record.primaryGuest as Record<string, unknown> | undefined) ??
        (record.guest as Record<string, unknown> | undefined);
      const listingObj = record.listing as Record<string, unknown> | undefined;
      const occupancyObj = record.occupancy as Record<string, unknown> | undefined;
      const guestDetailsObj = record.guestDetails as Record<string, unknown> | undefined;
      const accessCodes = record.accessCodes as Array<Record<string, unknown>> | undefined;

      return {
        id: asId(record.id) ?? reservationId,
        listingId: asId(record.listingId) ?? asId(listingObj?.id),
        listingName: asString(record.listingName) ?? asString(listingObj?.name),
        guestName:
          asString(record.guestName) ??
          asString(guestObj?.fullName) ??
          asString(guestObj?.firstName),
        checkIn:
          asString(record.checkIn) ??
          asString(record.checkinDate) ??
          asString(record.checkInDate) ??
          asString(record.startDate),
        checkOut:
          asString(record.checkOut) ??
          asString(record.checkoutDate) ??
          asString(record.checkOutDate) ??
          asString(record.endDate),
        guestCount:
          typeof record.guestCount === 'number'
            ? record.guestCount
            : typeof occupancyObj?.total === 'number'
              ? occupancyObj.total
              : typeof guestDetailsObj?.numberOfGuests === 'number'
                ? guestDetailsObj.numberOfGuests
                : undefined,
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
      messageId: asId(record.id) ?? asId(record.messageId),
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
      id: asId(record.id),
      secret: asString(record.secret),
      raw: data,
    };
  }

  async listReviews(options?: {
    reviewerRole?: 'host' | 'guest';
    limit?: number;
  }): Promise<RepullReview[]> {
    const params = new URLSearchParams();
    if (options?.reviewerRole) params.set('reviewerRole', options.reviewerRole);
    params.set('limit', String(options?.limit ?? 15));

    const { data } = await this.request<Record<string, unknown>>(
      'GET',
      `/v1/reviews?${params.toString()}`,
    );

    const items = Array.isArray(data.data)
      ? data.data
      : Array.isArray(data.reviews)
        ? data.reviews
        : Array.isArray(data)
          ? data
          : [];

    return items
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => normalizeReview(item));
  }

  async getReview(reviewId: string): Promise<RepullReview | null> {
    try {
      const { data } = await this.request<Record<string, unknown>>(
        'GET',
        `/v1/reviews/${encodeURIComponent(reviewId)}`,
      );
      const record = (data.data as Record<string, unknown> | undefined) ?? data;
      return normalizeReview(record, reviewId);
    } catch (err) {
      console.warn(`[Repull] Could not fetch review ${reviewId}:`, err);
      return null;
    }
  }

  async submitGuestReview(
    reviewId: string,
    input: GuestReviewSubmission,
  ): Promise<{ status: number; raw: unknown }> {
    const overall = Math.max(
      1,
      Math.min(
        5,
        Math.round(
          (input.cleanlinessRating + input.communicationRating + input.houseRulesRating) / 3,
        ),
      ),
    );
    const body: Record<string, unknown> = {
      publicReview: input.publicReview.trim(),
      rating: overall,
      categoryRatings: [
        { category: 'cleanliness', rating: clampStar(input.cleanlinessRating) },
        { category: 'communication', rating: clampStar(input.communicationRating) },
        { category: 'respect_house_rules', rating: clampStar(input.houseRulesRating) },
      ],
      isRevieweeRecommended: input.isRevieweeRecommended,
    };
    if (input.privateFeedback?.trim()) {
      body.privateFeedback = input.privateFeedback.trim();
    }

    const { status, data } = await this.request<unknown>(
      'POST',
      `/v1/reviews/${encodeURIComponent(reviewId)}/guest-review`,
      body,
    );
    return { status, raw: data };
  }

  async replyToReview(
    reviewId: string,
    message: string,
  ): Promise<{ status: number; raw: unknown }> {
    const { status, data } = await this.request<unknown>(
      'POST',
      `/v1/reviews/${encodeURIComponent(reviewId)}/reply`,
      { message: message.trim() },
    );
    return { status, raw: data };
  }
}

function clampStar(n: number): number {
  if (!Number.isFinite(n)) return 5;
  return Math.max(1, Math.min(5, Math.round(n)));
}

export function normalizeReview(
  raw: Record<string, unknown>,
  fallbackId?: string,
): RepullReview {
  const roleRaw = (asString(raw.reviewerRole) ?? 'guest').toLowerCase();
  const reviewerRole: 'host' | 'guest' = roleRaw === 'host' ? 'host' : 'guest';
  const ratingVal =
    typeof raw.rating === 'number'
      ? raw.rating
      : typeof raw.overallRating === 'number'
        ? raw.overallRating
        : null;
  const hasResponse = Boolean(
    raw.responded === true ||
      (raw.response && typeof raw.response === 'object') ||
      (typeof raw.response === 'string' && raw.response.trim().length > 0),
  );

  return {
    id: asId(raw.id) ?? fallbackId ?? '',
    platform: asString(raw.platform) ?? asString(raw.channel),
    listingId: asId(raw.listingId),
    listingName: asString(raw.listingName),
    reservationId: asId(raw.reservationId),
    guestName: asString(raw.guestName),
    reviewerRole,
    rating: ratingVal,
    publicReview: typeof raw.publicReview === 'string' ? raw.publicReview : null,
    privateFeedback: typeof raw.privateFeedback === 'string' ? raw.privateFeedback : null,
    isRevieweeRecommended:
      typeof raw.isRevieweeRecommended === 'boolean'
        ? raw.isRevieweeRecommended
        : typeof raw.recommended === 'boolean'
          ? raw.recommended
          : null,
    hasResponse,
    submittedAt: asString(raw.submittedAt) ?? null,
    expiresAt: asString(raw.expiresAt) ?? asString(raw.respondByAt) ?? null,
    hidden: typeof raw.hidden === 'boolean' ? raw.hidden : undefined,
  };
}
