import type { AlfredMode, PendingApproval } from '../types.js';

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
