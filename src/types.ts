export type AlfredMode = 'hybrid' | 'copilot';

export type EscalationCategory =
  | 'routine_guidebook'
  | 'refund_or_discount'
  | 'booking_alteration'
  | 'early_checkin_or_late_checkout'
  | 'maintenance_or_safety'
  | 'complaint_or_negative_sentiment'
  | 'policy_exception'
  | 'missing_information'
  | 'airbnb_content_policy'
  | 'low_confidence'
  | 'other';

export interface RepullMessage {
  id: string;
  conversationId: string;
  senderRole: 'guest' | 'host' | 'system' | 'unknown';
  senderName?: string;
  body: string;
  createdAt: string;
  status?: string;
}

export interface RepullConversation {
  id: string;
  listingId?: string;
  listingName?: string;
  reservationId?: string;
  guestId?: string;
  guestName?: string;
  platform?: string;
  messages?: RepullMessage[];
}

export interface RepullReservation {
  id: string;
  listingId?: string;
  listingName?: string;
  guestName?: string;
  checkIn?: string;
  checkOut?: string;
  guestCount?: number;
  status?: string;
  accessCode?: string;
}

export interface RepullWebhookEnvelope {
  event: string;
  eventId: string;
  apiVersion?: string;
  timestamp?: string;
  data: Record<string, unknown>;
}

export interface AlfredDecision {
  action: 'auto_send' | 'escalate';
  confidence: number;
  category: EscalationCategory;
  reason: string;
  draftReply: string;
}

export interface PendingApproval {
  id: string;
  conversationId: string;
  messageId: string;
  guestName: string;
  listingName?: string;
  guestMessage: string;
  draftReply: string;
  reason: string;
  category: EscalationCategory;
  createdAt: string;
  status: 'pending' | 'sent' | 'skipped';
}

export interface RepullReview {
  id: string;
  platform?: string;
  listingId?: string;
  listingName?: string;
  reservationId?: string;
  guestName?: string;
  reviewerRole: 'host' | 'guest';
  rating?: number | null;
  publicReview?: string | null;
  privateFeedback?: string | null;
  isRevieweeRecommended?: boolean | null;
  hasResponse: boolean;
  submittedAt?: string | null;
  expiresAt?: string | null;
  hidden?: boolean;
}

export interface GuestReviewSubmission {
  publicReview: string;
  cleanlinessRating: number;
  communicationRating: number;
  houseRulesRating: number;
  isRevieweeRecommended: boolean;
  privateFeedback?: string;
}

export type ReviewApprovalKind = 'guest_review' | 'review_reply';

export interface PendingReviewApproval {
  id: string;
  kind: ReviewApprovalKind;
  reviewId: string;
  reservationId?: string;
  guestName: string;
  listingName?: string;
  guestReviewText?: string;
  guestRating?: number | null;
  guestPrivateFeedback?: string;
  draftText: string;
  privateFeedback?: string;
  cleanlinessRating: number;
  communicationRating: number;
  houseRulesRating: number;
  isRevieweeRecommended: boolean;
  expiresAt?: string | null;
  createdAt: string;
  status: 'pending' | 'submitted' | 'skipped';
}
