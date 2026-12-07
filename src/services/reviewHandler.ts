import { findAirbnbContentViolations, type ReviewBrain } from '../ai/alfredBrain.js';
import type { HostNotifier } from '../notifications/notifier.js';
import { normalizeReview, type RepullApi } from '../repull/client.js';
import type { StateStore } from '../store/stateStore.js';
import type {
  GuestReviewSubmission,
  PendingReviewApproval,
  RepullReservation,
  RepullReview,
  RepullWebhookEnvelope,
} from '../types.js';

export interface ReviewHandlerDeps {
  repull: RepullApi;
  brain: ReviewBrain;
  notifier: HostNotifier;
  store: StateStore;
  hostName: string;
  getGuidebook: () => string;
}

export interface ReviewActionResult {
  ok: boolean;
  message: string;
  approval?: PendingReviewApproval;
}

export interface ReviewSyncResult {
  checked: number;
  created: PendingReviewApproval[];
}

const RECENT_GUEST_REVIEW_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;

export class ReviewHandler {
  private readonly deps: ReviewHandlerDeps;

  constructor(deps: ReviewHandlerDeps) {
    this.deps = deps;
  }

  /**
   * Handles a `review.created` webhook event from Repull.
   */
  async handleReviewCreatedWebhook(
    envelope: RepullWebhookEnvelope,
  ): Promise<{ outcome: 'ignored_duplicate_event' | 'ignored_review' | 'review_drafted'; approval?: PendingReviewApproval }> {
    if (this.deps.store.hasProcessedEvent(envelope.eventId)) {
      return { outcome: 'ignored_duplicate_event' };
    }

    const rawObj =
      (envelope.data.object && typeof envelope.data.object === 'object'
        ? (envelope.data.object as Record<string, unknown>)
        : envelope.data);

    let review = normalizeReview(rawObj);
    if (review.id && this.deps.repull.getReview) {
      const fetched = await this.deps.repull.getReview(review.id);
      if (fetched && fetched.id) {
        review = fetched;
      }
    }

    if (!review.id) {
      this.deps.store.markEventProcessed(envelope.eventId);
      return { outcome: 'ignored_review' };
    }

    const approval = await this.maybeCreateReviewApproval(review, { enforceRecentWindow: false });
    this.deps.store.markEventProcessed(envelope.eventId);

    if (!approval) {
      return { outcome: 'ignored_review' };
    }
    return { outcome: 'review_drafted', approval };
  }

  /**
   * Polls Repull for pending host-to-guest reviews and recent unresponded guest reviews
   * in a single API call (`GET /v1/reviews?limit=15`).
   */
  async syncPendingReviews(limit = 15): Promise<ReviewSyncResult> {
    if (!this.deps.repull.listReviews) {
      return { checked: 0, created: [] };
    }

    const reviews = await this.deps.repull.listReviews({ limit });
    const created: PendingReviewApproval[] = [];

    for (const review of reviews) {
      const approval = await this.maybeCreateReviewApproval(review, { enforceRecentWindow: true });
      if (approval) {
        created.push(approval);
      }
    }

    return { checked: reviews.length, created };
  }

  private async maybeCreateReviewApproval(
    review: RepullReview,
    options: { enforceRecentWindow: boolean },
  ): Promise<PendingReviewApproval | null> {
    const now = Date.now();

    // Case 1: Host needs to review a departing guest
    if (review.reviewerRole === 'host') {
      if (review.submittedAt) return null;
      if (review.expiresAt) {
        const exp = Date.parse(review.expiresAt);
        if (Number.isFinite(exp) && exp <= now) return null;
      }

      const dedupeKey = `guest_review:${review.id}`;
      if (this.deps.store.hasProcessedReview(dedupeKey)) return null;

      let reservation: RepullReservation | null = null;
      if (review.reservationId) {
        reservation = await this.deps.repull.getReservation(review.reservationId);
      }

      const guestName = review.guestName ?? reservation?.guestName ?? 'Guest';
      const listingName = review.listingName ?? reservation?.listingName;
      const draft = await this.deps.brain.draftGuestReview({
        guidebook: this.deps.getGuidebook(),
        hostName: this.deps.hostName,
        guestName,
        listingName,
        reservation,
      });

      const approval = this.deps.store.createReviewApproval({
        kind: 'guest_review',
        reviewId: review.id,
        reservationId: review.reservationId,
        guestName,
        listingName,
        draftText: draft.publicReview,
        privateFeedback: draft.privateFeedback || undefined,
        cleanlinessRating: 5,
        communicationRating: 5,
        houseRulesRating: 5,
        isRevieweeRecommended: true,
        expiresAt: review.expiresAt,
      });

      this.deps.store.markReviewProcessed(dedupeKey);
      await this.notifyReview(approval);
      console.log(
        `[Alfred] Drafted guest review #R${approval.id} for ${guestName} (reviewId=${review.id})`,
      );
      return approval;
    }

    // Case 2: Guest left a visible public review of our home that has no host reply yet
    if (review.reviewerRole === 'guest') {
      if (review.hasResponse) return null;
      if (review.hidden) return null;
      const guestReviewText = review.publicReview?.trim() ?? '';
      if (!guestReviewText) return null;

      if (options.enforceRecentWindow && review.submittedAt) {
        const submittedMs = Date.parse(review.submittedAt);
        if (Number.isFinite(submittedMs) && now - submittedMs > RECENT_GUEST_REVIEW_WINDOW_MS) {
          return null;
        }
      }

      const dedupeKey = `review_reply:${review.id}`;
      if (this.deps.store.hasProcessedReview(dedupeKey)) return null;

      let reservation: RepullReservation | null = null;
      if (review.reservationId) {
        reservation = await this.deps.repull.getReservation(review.reservationId);
      }

      const guestName = review.guestName ?? reservation?.guestName ?? 'Guest';
      const listingName = review.listingName ?? reservation?.listingName;
      const draftReply = await this.deps.brain.draftReviewReply({
        guidebook: this.deps.getGuidebook(),
        hostName: this.deps.hostName,
        guestName,
        listingName,
        guestRating: review.rating,
        guestReviewText,
        guestPrivateFeedback: review.privateFeedback,
      });

      const approval = this.deps.store.createReviewApproval({
        kind: 'review_reply',
        reviewId: review.id,
        reservationId: review.reservationId,
        guestName,
        listingName,
        guestReviewText,
        guestRating: review.rating,
        guestPrivateFeedback: review.privateFeedback ?? undefined,
        draftText: draftReply,
        cleanlinessRating: 5,
        communicationRating: 5,
        houseRulesRating: 5,
        isRevieweeRecommended: true,
        expiresAt: review.expiresAt,
      });

      this.deps.store.markReviewProcessed(dedupeKey);
      await this.notifyReview(approval);
      console.log(
        `[Alfred] Drafted public reply #R${approval.id} to ${guestName}'s review (reviewId=${review.id})`,
      );
      return approval;
    }

    return null;
  }

  private async notifyReview(approval: PendingReviewApproval): Promise<void> {
    if (this.deps.notifier.notifyReviewApproval) {
      await this.deps.notifier.notifyReviewApproval(approval);
      return;
    }
    await this.deps.notifier.notifyAlert({
      title:
        approval.kind === 'guest_review'
          ? `Alfred Review #R${approval.id} — Rate ${approval.guestName}`
          : `Alfred Review Reply #R${approval.id} — ${approval.guestName}`,
      message: approval.draftText,
      priority: 'default',
    });
  }

  /**
   * 1-tap approval: submits the drafted guest review (with default/saved ratings)
   * OR posts the drafted public reply to the guest's review.
   */
  async approveReviewById(id: string, notifyConfirmation = true): Promise<ReviewActionResult> {
    const approval = this.deps.store.getReviewApproval(id);
    if (!approval) {
      return { ok: false, message: `Review approval #R${id} not found.` };
    }
    if (approval.status !== 'pending') {
      return {
        ok: false,
        approval,
        message: `Review #R${approval.id} was already ${approval.status}.`,
      };
    }

    return this.submitReview(
      approval,
      {
        publicReview: approval.draftText,
        cleanlinessRating: approval.cleanlinessRating,
        communicationRating: approval.communicationRating,
        houseRulesRating: approval.houseRulesRating,
        isRevieweeRecommended: approval.isRevieweeRecommended,
        privateFeedback: approval.privateFeedback,
      },
      notifyConfirmation,
    );
  }

  async editAndSubmitReviewById(
    id: string,
    submission: GuestReviewSubmission,
    notifyConfirmation = true,
  ): Promise<ReviewActionResult> {
    const approval = this.deps.store.getReviewApproval(id);
    if (!approval) {
      return { ok: false, message: `Review approval #R${id} not found.` };
    }
    if (approval.status !== 'pending') {
      return {
        ok: false,
        approval,
        message: `Review #R${approval.id} was already ${approval.status}.`,
      };
    }

    return this.submitReview(approval, submission, notifyConfirmation);
  }

  async skipReviewById(id: string, notifyConfirmation = true): Promise<ReviewActionResult> {
    const approval = this.deps.store.getReviewApproval(id);
    if (!approval) {
      return { ok: false, message: `Review approval #R${id} not found.` };
    }
    if (approval.status !== 'pending') {
      return {
        ok: false,
        approval,
        message: `Review #R${approval.id} was already ${approval.status}.`,
      };
    }

    this.deps.store.updateReviewApprovalStatus(approval.id, 'skipped');
    const message = `Skipped review #R${approval.id} for ${approval.guestName}. You can handle it in the Airbnb app.`;
    if (notifyConfirmation) {
      await this.deps.notifier.notifyAlert({
        title: `Alfred Review #R${approval.id} Skipped`,
        message,
        priority: 'low',
      });
    }
    return { ok: true, approval, message };
  }

  private async submitReview(
    approval: PendingReviewApproval,
    submission: GuestReviewSubmission,
    notifyConfirmation: boolean,
  ): Promise<ReviewActionResult> {
    const text = submission.publicReview.trim();
    if (!text) {
      return { ok: false, approval, message: 'Review text cannot be empty.' };
    }
    if (text.length > 1000) {
      return {
        ok: false,
        approval,
        message: 'Review text exceeds Airbnb’s 1,000-character limit.',
      };
    }
    const privateNote = submission.privateFeedback?.trim() ?? '';
    if (privateNote.length > 1000) {
      return {
        ok: false,
        approval,
        message: 'Private feedback exceeds Airbnb’s 1,000-character limit.',
      };
    }

    const violations = findAirbnbContentViolations(text);
    if (violations.length > 0) {
      return {
        ok: false,
        approval,
        message: `Cannot publish #R${approval.id}: text ${violations.join(', ')}. Airbnb blocks phone numbers, emails, and URLs.`,
      };
    }

    if (approval.kind === 'guest_review') {
      if (!this.deps.repull.submitGuestReview) {
        return { ok: false, approval, message: 'Repull client does not support submitting guest reviews.' };
      }
      await this.deps.repull.submitGuestReview(approval.reviewId, {
        ...submission,
        publicReview: text,
        privateFeedback: privateNote || undefined,
      });
      this.deps.store.updateReviewApprovalStatus(approval.id, 'submitted', {
        draftText: text,
        privateFeedback: privateNote || undefined,
        cleanlinessRating: submission.cleanlinessRating,
        communicationRating: submission.communicationRating,
        houseRulesRating: submission.houseRulesRating,
        isRevieweeRecommended: submission.isRevieweeRecommended,
      });

      const message = `Published your review of ${approval.guestName} on Airbnb!`;
      if (notifyConfirmation) {
        await this.deps.notifier.notifyAlert({
          title: `Alfred Review #R${approval.id} Published`,
          message,
          priority: 'low',
        });
      }
      return { ok: true, approval, message };
    }

    if (!this.deps.repull.replyToReview) {
      return { ok: false, approval, message: 'Repull client does not support replying to reviews.' };
    }
    await this.deps.repull.replyToReview(approval.reviewId, text);
    this.deps.store.updateReviewApprovalStatus(approval.id, 'submitted', {
      draftText: text,
    });

    const message = `Published your public reply to ${approval.guestName}'s review on Airbnb!`;
    if (notifyConfirmation) {
      await this.deps.notifier.notifyAlert({
        title: `Alfred Review Reply #R${approval.id} Published`,
        message,
        priority: 'low',
      });
    }
    return { ok: true, approval, message };
  }
}
