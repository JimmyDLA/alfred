# Alfred 🎩

**Alfred** is a calm, 24/7 AI guest-messaging butler for Airbnb hosts—built with **Node.js + TypeScript**, powered by:

* **[Repull](https://repull.dev)** — official Airbnb API bridge (webhooks + messaging API; free tier covers up to 3 listings)
* **Google Gemini (`@google/genai`)** — classifies guest messages against your property guidebook and drafts warm, accurate replies
* **Twilio SMS** — texts you when a guest asks something sensitive, with **two-way SMS approval** (`YES`, `EDIT`, `NO`, `MODE COPILOT`, `MODE HYBRID`)

---

## How Hybrid Mode Works

1. A guest sends a message on Airbnb.
2. Repull pushes a signed `conversation.updated` webhook to Alfred (`POST /webhooks/repull`).
3. Alfred verifies the `X-Repull-Signature` HMAC-SHA256 header, ignores outbound host messages, and loads the thread + reservation details + your `config/guidebook.md`.
4. Gemini evaluates the message with structured JSON output and strict guardrails:
   * **Routine guidebook question** (Wi-Fi, parking, check-in steps, appliances, local tips) with confidence ≥ `0.85` and no Airbnb policy violations → **auto-replies on Airbnb** via Repull.
   * **Sensitive or uncertain request** (refunds/discounts, booking changes, early check-in/late checkout, maintenance/emergencies, complaints, policy exceptions, missing info, or anything containing URLs/phone numbers/emails) → **texts you via Twilio** with a suggested draft.
5. You reply by text:
   * `YES` or `YES 1` — send Alfred's draft to the guest
   * `EDIT 1: Sure, 1pm works!` — send your custom message instead
   * `NO 1` — skip (handle directly in the Airbnb app)
   * `STATUS` — check Alfred's current mode & pending approvals
   * `MODE COPILOT` / `MODE HYBRID` — switch modes on the fly via text

---

## Quick Start

### 1. Install dependencies & configure files
```bash
npm install
cp .env.example .env
cp config/guidebook.example.md config/guidebook.md
```

Edit `config/guidebook.md` with your real Wi-Fi, parking, check-in/out instructions, and house rules.
Edit `.env` with your keys:
* `GEMINI_API_KEY` (from [Google AI Studio](https://aistudio.google.com))
* `REPULL_API_KEY` (from [Repull Dashboard](https://repull.dev) — free for up to 3 listings)
* Optional: `TWILIO_*` + `HOST_PHONE_NUMBER` (if omitted, SMS alerts print cleanly to the console for local testing)

### 2. Test locally before connecting Airbnb
Set `ALLOW_UNSIGNED_WEBHOOKS=true` in `.env`, run the dev server, and simulate a guest message:
```bash
npm run dev
```

In another terminal:
```bash
curl -X POST http://localhost:3000/dev/simulate \
  -H "Content-Type: application/json" \
  -d '{"guestName":"Maya","message":"Hi! What is the Wi-Fi password and where do we park?"}'
```

Try an escalation trigger:
```bash
curl -X POST http://localhost:3000/dev/simulate \
  -H "Content-Type: application/json" \
  -d '{"guestName":"Maya","message":"Can we check in 3 hours early and get a discount?"}'
```

### 3. Connect Airbnb & register Repull webhook
1. Deploy Alfred to an always-on HTTPS host (e.g., Render, Railway, Fly.io, or Google Cloud Run) and set `PUBLIC_BASE_URL` in `.env` (and set `ALLOW_UNSIGNED_WEBHOOKS=false`).
2. Generate your Airbnb OAuth Connect link (uses **messaging-only** scope so it won't disturb your listing settings or existing PMS):
   ```bash
   npm run repull:connect
   ```
   Open the printed URL and authorize your Airbnb account.
3. Register Alfred's webhook with Repull:
   ```bash
   npm run repull:webhook
   ```
   Copy the printed `REPULL_WEBHOOK_SECRET` into your `.env` and restart Alfred.

### 4. Wire up Two-Way SMS in Twilio
In your Twilio Console → Phone Numbers → your number → **Messaging Configuration**:
* Set *"A message comes in"* webhook to `POST https://<YOUR_PUBLIC_BASE_URL>/webhooks/twilio/sms`.

---

## Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Run Alfred with hot reload (`tsx watch`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run compiled production server |
| `npm run typecheck` | Run TypeScript type checking |
| `npm test` | Run Vitest test suite |
| `npm run repull:connect` | Mint a Repull Airbnb OAuth Connect link (messaging-only) |
| `npm run repull:webhook` | Register `/webhooks/repull` with Repull |
