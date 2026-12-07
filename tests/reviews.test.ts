import { describe, expect, it, vi } from 'vitest';
import type { ReviewBrain } from '../src/ai/alfredBrain.js';
import { verifyActionToken } from '../src/notifications/actionToken.js';
import { renderEditReviewPage } from '../src/notifications/editPage.js';
import type { HostNotifier } from '../src/notifications/notifier.js';
import { NtfyNotifier } from '../src/notifications/ntfyClient.js';
import type { RepullApi } from '../src/repull/client.js';
import { ReviewHandler } from '../src/services/reviewHandler.js';
import { StateStore } from '../src/store/stateStore.js';
import type { RepullReview } from '../src/types.js';

function createReviewMocks(reviews: RepullReview[]) {
  const submitGuestReview = vi.fn().mockResolvedValue({ status: 200, raw: {} });
  const replyToReview = vi.fn().mockResolvedValue({ status: 200, raw: {} });
  const listReviews = vi.fn().mockResolvedValue(reviews);
  const getReview = vi.fn().mockResolvedValue(reviews[0] ?? null);

  const repull: RepullApi = {
    getConversation: vi.fn().mockResolvedValue(null),
    getConversationMessages: vi.fn().mockResolvedValue([]),
    getReservation: vi.fn().mockResolvedValue({
      id: '766576',
      guestName: 'Lisset',
      listingName: 'Minimal Modern Home Getaway',
      checkIn: '2026-12-03',
      checkOut: '2026-12-06',
      status: 'confirmed',
    }),
    sendMessage: vi.fn(),
    createConnectSession: vi.fn(),
    registerWebhook: vi.fn(),
    listReviews,
    getReview,
    submitGuestReview,
    replyToReview,
  };

  const brain: ReviewBrain = {
    draftGuestReview: vi.fn().mockResolvedValue({
      publicReview:
        'Lisset was a great guest! Super easy to communicate with and left our home in great shape. Welcome back anytime.',
      privateFeedback: 'Thanks again for staying with us!',
    }),
    draftReviewReply: vi.fn().mockResolvedValue(
      'Hi Lisset, thanks so much for the kind review! Glad you and your family enjoyed our home.',
    ),
  };

  const notifyReviewApproval = vi.fn().mockResolvedValue(undefined);
  const notifyAlert = vi.fn().mockResolvedValue(undefined);
  const notifier: HostNotifier = {
    notifyEscalation: vi.fn().mockResolvedValue(undefined),
    notifyReviewApproval,
    notifyAlert,
  };

  const store = new StateStore(null);
  return {
    repull,
    submitGuestReview,
    replyToReview,
    listReviews,
    getReview,
    brain,
    notifier,
    notifyReviewApproval,
    notifyAlert,
    store,
  };
}

describe('ReviewHandler & Review Notifications', () => {
  it('syncs unsubmitted host-to-guest reviews, deduplicates re-polls, and submits on 1-tap approve', async () => {
    const futureExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const expiredDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const mocks = createReviewMocks([
      {
        id: '3569643',
        platform: 'airbnb',
        reservationId: '766576',
        guestName: 'Lisset',
        reviewerRole: 'host',
        hasResponse: false,
        submittedAt: null,
        expiresAt: futureExpiry,
      },
      {
        id: '3569644',
        platform: 'airbnb',
        guestName: 'Old Guest',
        reviewerRole: 'host',
        hasResponse: false,
        submittedAt: null,
        expiresAt: expiredDate,
      },
      {
        id: '3569645',
        platform: 'airbnb',
        guestName: 'Already Reviewed',
        reviewerRole: 'host',
        hasResponse: false,
        submittedAt: '2026-12-01T10:00:00Z',
        expiresAt: futureExpiry,
      },
    ]);

    const handler = new ReviewHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      hostName: 'Jimmy',
      getGuidebook: () => 'Tone: casual',
    });

    const firstSync = await handler.syncPendingReviews();
    expect(firstSync.checked).toBe(3);
    expect(firstSync.created).toHaveLength(1);
    expect(firstSync.created[0]?.guestName).toBe('Lisset');
    expect(mocks.notifyReviewApproval).toHaveBeenCalledTimes(1);

    // Re-polling must not duplicate notification
    const secondSync = await handler.syncPendingReviews();
    expect(secondSync.created).toHaveLength(0);
    expect(mocks.notifyReviewApproval).toHaveBeenCalledTimes(1);

    // 1-tap approve publishes 5-star guest review
    const approved = await handler.approveReviewById('1', true);
    expect(approved.ok).toBe(true);
    expect(mocks.submitGuestReview).toHaveBeenCalledWith('3569643', {
      publicReview:
        'Lisset was a great guest! Super easy to communicate with and left our home in great shape. Welcome back anytime.',
      cleanlinessRating: 5,
      communicationRating: 5,
      houseRulesRating: 5,
      isRevieweeRecommended: true,
      privateFeedback: 'Thanks again for staying with us!',
    });
    expect(mocks.store.getReviewApproval('1')?.status).toBe('submitted');
  });

  it('supports editing star ratings and recommend toggle before publishing', async () => {
    const mocks = createReviewMocks([
      {
        id: '4001',
        platform: 'airbnb',
        guestName: 'Jordan',
        reviewerRole: 'host',
        hasResponse: false,
        submittedAt: null,
      },
    ]);

    const handler = new ReviewHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      hostName: 'Jimmy',
      getGuidebook: () => 'Tone: casual',
    });

    await handler.syncPendingReviews();
    const res = await handler.editAndSubmitReviewById('1', {
      publicReview: 'Jordan communicated well, though the kitchen needed extra cleaning.',
      cleanlinessRating: 3,
      communicationRating: 5,
      houseRulesRating: 4,
      isRevieweeRecommended: false,
      privateFeedback: 'Please load dishes before checkout next time.',
    });

    expect(res.ok).toBe(true);
    expect(mocks.submitGuestReview).toHaveBeenCalledWith('4001', {
      publicReview: 'Jordan communicated well, though the kitchen needed extra cleaning.',
      cleanlinessRating: 3,
      communicationRating: 5,
      houseRulesRating: 4,
      isRevieweeRecommended: false,
      privateFeedback: 'Please load dishes before checkout next time.',
    });
  });

  it('handles review.created webhooks for guest reviews and publishes public host reply on approval', async () => {
    const guestReview: RepullReview = {
      id: '90210',
      platform: 'airbnb',
      reservationId: '766576',
      guestName: 'Lisset',
      reviewerRole: 'guest',
      rating: 5,
      publicReview: 'Loved the home, super clean and great location!',
      privateFeedback: 'Maybe add extra bath towels.',
      hasResponse: false,
      submittedAt: new Date().toISOString(),
      hidden: false,
    };
    const mocks = createReviewMocks([guestReview]);

    const handler = new ReviewHandler({
      repull: mocks.repull,
      brain: mocks.brain,
      notifier: mocks.notifier,
      store: mocks.store,
      hostName: 'Jimmy',
      getGuidebook: () => 'Tone: casual',
    });

    const webhookRes = await handler.handleReviewCreatedWebhook({
      event: 'review.created',
      eventId: 'evt_rev_1',
      data: { object: { id: 90210, reviewerRole: 'guest' } },
    });

    expect(webhookRes.outcome).toBe('review_drafted');
    expect(webhookRes.approval?.kind).toBe('review_reply');
    expect(webhookRes.approval?.guestPrivateFeedback).toBe('Maybe add extra bath towels.');

    const blocked = await handler.editAndSubmitReviewById('1', {
      publicReview: 'Visit https://example.com to book direct!',
      cleanlinessRating: 5,
      communicationRating: 5,
      houseRulesRating: 5,
      isRevieweeRecommended: true,
    });
    expect(blocked.ok).toBe(false);
    expect(mocks.replyToReview).not.toHaveBeenCalled();

    const published = await handler.approveReviewById('1', true);
    expect(published.ok).toBe(true);
    expect(mocks.replyToReview).toHaveBeenCalledWith(
      '90210',
      'Hi Lisset, thanks so much for the kind review! Glad you and your family enjoyed our home.',
    );
  });

  it('builds signed ntfy review actions and renders mobile review edit page', () => {
    const secret = 'test-review-secret';
    const ntfy = new NtfyNotifier({
      serverUrl: 'https://ntfy.sh',
      topic: 'alfred-test',
      accessToken: '',
      publicBaseUrl: 'https://alfred.example.com',
      actionSecret: secret,
      enabled: true,
    });

    const approval = {
      id: '7',
      kind: 'guest_review' as const,
      reviewId: '3569643',
      guestName: 'Lisset',
      listingName: 'Minimal Modern Home Getaway',
      draftText: 'Lisset was a great guest!',
      privateFeedback: 'Thanks again!',
      cleanlinessRating: 5,
      communicationRating: 5,
      houseRulesRating: 5,
      isRevieweeRecommended: true,
      expiresAt: '2026-12-20T14:01:42.000Z',
      createdAt: '2026-12-07T13:00:00Z',
      status: 'pending' as const,
    };

    const payload = ntfy.buildReviewPayload(approval);
    expect(payload.title).toContain('Lisset');
    expect(payload.actions).toHaveLength(3);
    expect(payload.actions?.[0]?.label).toBe('Post 5★ Review');
    expect(payload.actions?.[1]?.label).toBe('Edit Review & Stars');

    const approveUrl = new URL(payload.actions![0]!.url);
    expect(
      verifyActionToken('7', 'review_approve', approveUrl.searchParams.get('token') ?? undefined, secret),
    ).toBe(true);

    const html = renderEditReviewPage({
      approval,
      editToken: 'tok_edit',
      skipToken: 'tok_skip',
    });
    expect(html).toContain('Rate Lisset');
    expect(html).toContain('name="cleanliness"');
    expect(html).toContain('name="recommended"');
    expect(html).toContain('Publish Guest Review on Airbnb');
  });
});
