import type { AlfredMode, PendingApproval, PendingReviewApproval } from '../types.js';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderEditApprovalPage(input: {
  approval: PendingApproval;
  currentMode: AlfredMode;
  editToken: string;
  skipToken: string;
  modeToken: string;
  errorMessage?: string;
  statusBanner?: string;
  draftOverride?: string;
}): string {
  const { approval, currentMode, editToken, skipToken, modeToken } = input;
  const draft = input.draftOverride ?? approval.draftReply;
  const isPending = approval.status === 'pending';
  const nextMode: AlfredMode = currentMode === 'hybrid' ? 'copilot' : 'hybrid';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Alfred #${escapeHtml(approval.id)} — ${escapeHtml(approval.guestName)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f6f7f9;
      --card: #ffffff;
      --border: #d8dee6;
      --text: #111827;
      --muted: #6b7280;
      --primary: #111827;
      --primary-text: #ffffff;
      --danger: #b91c1c;
      --ok: #15803d;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0f1115;
        --card: #171a21;
        --border: #2a2f3a;
        --text: #f3f4f6;
        --muted: #9ca3af;
        --primary: #f3f4f6;
        --primary-text: #111827;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap { max-width: 560px; margin: 0 auto; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px;
      margin-bottom: 14px;
    }
    h1 { font-size: 18px; margin: 0 0 4px; }
    .meta { font-size: 13px; color: var(--muted); margin-bottom: 12px; }
    .label { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); margin: 12px 0 6px; }
    .quote {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
      font-size: 14px;
      white-space: pre-wrap;
    }
    textarea {
      width: 100%;
      min-height: 130px;
      padding: 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font: inherit;
      font-size: 15px;
      resize: vertical;
    }
    .row { display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
    button {
      flex: 1;
      min-width: 130px;
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid var(--border);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary { background: var(--primary); color: var(--primary-text); border-color: var(--primary); }
    .btn-secondary { background: transparent; color: var(--text); }
    .banner {
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 14px;
      margin-bottom: 12px;
    }
    .banner-err { background: rgba(185, 28, 28, 0.14); color: var(--danger); border: 1px solid var(--danger); }
    .banner-ok { background: rgba(21, 128, 61, 0.14); color: var(--ok); border: 1px solid var(--ok); }
    .footer { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 13px; color: var(--muted); }
    .footer button { flex: 0 0 auto; min-width: auto; padding: 7px 12px; font-size: 13px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>Alfred #${escapeHtml(approval.id)} · ${escapeHtml(approval.guestName)}</h1>
      <div class="meta">
        ${approval.listingName ? `${escapeHtml(approval.listingName)} · ` : ''}Status: <strong>${escapeHtml(approval.status)}</strong> · Mode: <strong>${escapeHtml(currentMode)}</strong>
      </div>

      ${input.errorMessage ? `<div class="banner banner-err">${escapeHtml(input.errorMessage)}</div>` : ''}
      ${input.statusBanner ? `<div class="banner banner-ok">${escapeHtml(input.statusBanner)}</div>` : ''}

      <div class="label">Why Alfred escalated</div>
      <div class="quote">${escapeHtml(approval.reason)}</div>

      <div class="label">Guest message</div>
      <div class="quote">${escapeHtml(approval.guestMessage)}</div>

      ${
        isPending
          ? `
      <form method="POST" action="/actions/approvals/${encodeURIComponent(approval.id)}/edit?token=${encodeURIComponent(editToken)}">
        <div class="label">Reply to send on Airbnb</div>
        <textarea name="message" required>${escapeHtml(draft)}</textarea>
        <div class="row">
          <button type="submit" class="btn-primary">Send Reply to Guest</button>
        </div>
      </form>
      <form method="POST" action="/actions/approvals/${encodeURIComponent(approval.id)}/skip?token=${encodeURIComponent(skipToken)}" style="margin-top:8px;">
        <button type="submit" class="btn-secondary" style="width:100%;">Skip (I'll reply in Airbnb)</button>
      </form>
      `
          : `<div class="label">Draft</div><div class="quote">${escapeHtml(draft)}</div>`
      }
    </div>

    <div class="card footer">
      <span>Alfred is in <strong>${escapeHtml(currentMode.toUpperCase())}</strong> mode</span>
      <form method="POST" action="/actions/mode?token=${encodeURIComponent(modeToken)}&returnTo=${encodeURIComponent(`/actions/approvals/${approval.id}/edit?token=${editToken}`)}">
        <input type="hidden" name="mode" value="${nextMode}" />
        <button type="submit" class="btn-secondary">Switch to ${nextMode.toUpperCase()}</button>
      </form>
    </div>
  </div>
</body>
</html>`;
}

function renderStarSelect(name: string, label: string, selected: number): string {
  const options = [5, 4, 3, 2, 1]
    .map(
      (n) =>
        `<option value="${n}"${n === selected ? ' selected' : ''}>${'★'.repeat(n)}${'☆'.repeat(5 - n)} (${n})</option>`,
    )
    .join('');
  return `<div class="rating-row"><label for="${name}">${escapeHtml(label)}</label><select id="${name}" name="${name}">${options}</select></div>`;
}

export function renderEditReviewPage(input: {
  approval: PendingReviewApproval;
  editToken: string;
  skipToken: string;
  errorMessage?: string;
  statusBanner?: string;
  draftOverride?: string;
  privateFeedbackOverride?: string;
  cleanlinessOverride?: number;
  communicationOverride?: number;
  houseRulesOverride?: number;
  recommendedOverride?: boolean;
}): string {
  const { approval, editToken, skipToken } = input;
  const isGuestReview = approval.kind === 'guest_review';
  const isPending = approval.status === 'pending';
  const draftText = input.draftOverride ?? approval.draftText;
  const privateFeedback = input.privateFeedbackOverride ?? approval.privateFeedback ?? '';
  const cleanliness = input.cleanlinessOverride ?? approval.cleanlinessRating;
  const communication = input.communicationOverride ?? approval.communicationRating;
  const houseRules = input.houseRulesOverride ?? approval.houseRulesRating;
  const recommended = input.recommendedOverride ?? approval.isRevieweeRecommended;

  const heading = isGuestReview
    ? `Rate ${approval.guestName} (#R${approval.id})`
    : `Reply to ${approval.guestName}'s Review (#R${approval.id})`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Alfred · ${escapeHtml(heading)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f6f7f9;
      --card: #ffffff;
      --border: #d8dee6;
      --text: #111827;
      --muted: #6b7280;
      --primary: #111827;
      --primary-text: #ffffff;
      --danger: #b91c1c;
      --ok: #15803d;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0f1115;
        --card: #171a21;
        --border: #2a2f3a;
        --text: #f3f4f6;
        --muted: #9ca3af;
        --primary: #f3f4f6;
        --primary-text: #111827;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .wrap { max-width: 560px; margin: 0 auto; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 18px;
      margin-bottom: 14px;
    }
    h1 { font-size: 18px; margin: 0 0 4px; }
    .meta { font-size: 13px; color: var(--muted); margin-bottom: 12px; }
    .label { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); margin: 14px 0 6px; }
    .quote {
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px;
      font-size: 14px;
      white-space: pre-wrap;
    }
    .rating-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding: 8px 0;
      border-bottom: 1px solid var(--border);
      font-size: 14px;
    }
    .rating-row:last-of-type { border-bottom: none; }
    select {
      padding: 6px 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font: inherit;
    }
    textarea {
      width: 100%;
      min-height: 115px;
      padding: 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--text);
      font: inherit;
      font-size: 15px;
      resize: vertical;
    }
    textarea.small { min-height: 70px; }
    .note { font-size: 12px; color: var(--muted); margin-top: 8px; }
    .row { display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
    button {
      flex: 1;
      min-width: 130px;
      padding: 12px 14px;
      border-radius: 10px;
      border: 1px solid var(--border);
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary { background: var(--primary); color: var(--primary-text); border-color: var(--primary); }
    .btn-secondary { background: transparent; color: var(--text); }
    .banner {
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 14px;
      margin-bottom: 12px;
    }
    .banner-err { background: rgba(185, 28, 28, 0.14); color: var(--danger); border: 1px solid var(--danger); }
    .banner-ok { background: rgba(21, 128, 61, 0.14); color: var(--ok); border: 1px solid var(--ok); }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>${escapeHtml(heading)}</h1>
      <div class="meta">
        ${approval.listingName ? `${escapeHtml(approval.listingName)} · ` : ''}Status: <strong>${escapeHtml(approval.status)}</strong>${approval.expiresAt ? ` · Window closes: ${escapeHtml(approval.expiresAt.slice(0, 10))}` : ''}
      </div>

      ${input.errorMessage ? `<div class="banner banner-err">${escapeHtml(input.errorMessage)}</div>` : ''}
      ${input.statusBanner ? `<div class="banner banner-ok">${escapeHtml(input.statusBanner)}</div>` : ''}

      ${
        !isGuestReview && approval.guestReviewText
          ? `<div class="label">Guest's Review (${approval.guestRating ?? '?'}★)</div><div class="quote">${escapeHtml(approval.guestReviewText)}</div>`
          : ''
      }
      ${
        !isGuestReview && approval.guestPrivateFeedback
          ? `<div class="label">Private Note to You (not public)</div><div class="quote">${escapeHtml(approval.guestPrivateFeedback)}</div>`
          : ''
      }

      ${
        isPending
          ? `
      <form method="POST" action="/actions/reviews/${encodeURIComponent(approval.id)}/edit?token=${encodeURIComponent(editToken)}">
        ${
          isGuestReview
            ? `
        <div class="label">Ratings</div>
        ${renderStarSelect('cleanliness', 'Cleanliness', cleanliness)}
        ${renderStarSelect('communication', 'Communication', communication)}
        ${renderStarSelect('houseRules', 'Respect house rules', houseRules)}
        <div class="rating-row">
          <label for="recommended">Would you host ${escapeHtml(approval.guestName)} again?</label>
          <select id="recommended" name="recommended">
            <option value="true"${recommended ? ' selected' : ''}>Yes, recommend</option>
            <option value="false"${!recommended ? ' selected' : ''}>No, do not recommend</option>
          </select>
        </div>
        `
            : ''
        }

        <div class="label">${isGuestReview ? 'Public Review (shown on guest profile)' : 'Public Host Reply (shown on your listing)'}</div>
        <textarea name="publicReview" maxlength="1000" required>${escapeHtml(draftText)}</textarea>

        ${
          isGuestReview
            ? `
        <div class="label">Private Feedback (optional, only guest sees this)</div>
        <textarea class="small" name="privateFeedback" maxlength="1000">${escapeHtml(privateFeedback)}</textarea>
        `
            : ''
        }

        <div class="note">Airbnb reviews and public replies are final once published and cannot be edited.</div>
        <div class="row">
          <button type="submit" class="btn-primary">${isGuestReview ? 'Publish Guest Review on Airbnb' : 'Publish Public Reply on Airbnb'}</button>
        </div>
      </form>
      <form method="POST" action="/actions/reviews/${encodeURIComponent(approval.id)}/skip?token=${encodeURIComponent(skipToken)}" style="margin-top:8px;">
        <button type="submit" class="btn-secondary" style="width:100%;">Skip (I'll handle in Airbnb)</button>
      </form>
      `
          : `<div class="label">${isGuestReview ? 'Published Review' : 'Published Reply'}</div><div class="quote">${escapeHtml(draftText)}</div>`
      }
    </div>
  </div>
</body>
</html>`;
}
