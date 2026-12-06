# Alfred 🎩

**Alfred** is a calm, 24/7 AI guest-messaging butler for Airbnb hosts—built with **Node.js + TypeScript**, powered by:

* **[Repull](https://repull.dev)** — official Airbnb API bridge (webhooks + messaging API; free tier covers up to 3 listings)
* **Google Gemini (`@google/genai`)** — classifies guest messages against your property guidebook and drafts warm, accurate replies
* **[ntfy](https://ntfy.sh)** — free, instant phone push notifications with **1-tap `Approve & Send`, `Edit Reply`, and `Skip` buttons** (optional Twilio SMS is also still supported)

---

## How Hybrid Mode Works

1. A guest sends a message on Airbnb.
2. Repull pushes a signed `conversation.updated` webhook to Alfred (`POST /webhooks/repull`).
3. Alfred verifies the `X-Repull-Signature` HMAC-SHA256 header, ignores outbound host messages, and loads the thread + reservation details + your `config/guidebook.md`.
4. Gemini evaluates the message with structured JSON output and strict guardrails:
   * **Routine guidebook question** (Wi-Fi, parking, check-in steps, appliances, local tips) with confidence ≥ `0.85` and no Airbnb policy violations → **auto-replies on Airbnb** via Repull.
   * **Sensitive or uncertain request** (refunds/discounts, booking changes, early check-in/late checkout, maintenance/emergencies, complaints, policy exceptions, missing info, or anything containing URLs/phone numbers/emails) → **sends a push notification to your phone via ntfy** with urgency-matched sound and a suggested draft.
5. Right from the ntfy alert on your phone:
   * Tap **Approve & Send** — sends Alfred's drafted reply straight to the guest on Airbnb
   * Tap **Edit Reply** (or tap the alert) — opens a mobile edit page pre-filled with Alfred's draft so you can tweak it, hit Send, or switch Alfred between **Hybrid** and **Copilot** mode
   * Tap **Skip** — dismisses it so you can reply directly in the Airbnb app

---

## Quick Start

### 1. Install dependencies & configure files
```bash
npm install
cp .env.example .env
cp config/guidebook.example.md config/guidebook.md
```

Edit `config/guidebook.md` with your real Wi-Fi, parking, check-in/out instructions, and house rules.

### 2. Set up ntfy in 60 seconds
1. Install the free **ntfy** app on iPhone or Android.
2. Generate a random private topic name and signing secret in Terminal:
   ```bash
   echo "NTFY_TOPIC=alfred-$(openssl rand -hex 12)"
   echo "ACTION_SIGNING_SECRET=$(openssl rand -hex 32)"
   ```
3. Paste both values into `.env`.
4. In the **ntfy** app, tap **`+`** and subscribe to that exact `NTFY_TOPIC` name.
5. Test it right away:
   ```bash
   npm run ntfy:test
   ```
   You should get a test Alfred escalation alert on your phone immediately.

### 3. Test locally before connecting Airbnb
Add your `GEMINI_API_KEY` (from [Google AI Studio](https://aistudio.google.com)) and set `ALLOW_UNSIGNED_WEBHOOKS=true` in `.env`, then run:
```bash
npm run dev
```

In another terminal, test a routine question vs. an escalation:
```bash
curl -X POST http://localhost:3000/dev/simulate \
  -H "Content-Type: application/json" \
  -d '{"guestName":"Maya","message":"Hi! What is the Wi-Fi password and where do we park?"}'

curl -X POST http://localhost:3000/dev/simulate \
  -H "Content-Type: application/json" \
  -d '{"guestName":"Maya","message":"Can we check in 3 hours early and get a discount?"}'
```

### 4. Deploy & connect Airbnb via Repull
1. Deploy Alfred to an always-on HTTPS host (e.g., Render, Railway, Fly.io, or Google Cloud Run via `Dockerfile`), set `PUBLIC_BASE_URL` in `.env`, and set `ALLOW_UNSIGNED_WEBHOOKS=false`.
   *(Once `PUBLIC_BASE_URL` is set, every ntfy notification automatically includes the signed **Approve & Send**, **Edit Reply**, and **Skip** buttons.)*
2. Add your `REPULL_API_KEY` from [Repull](https://repull.dev) and mint an Airbnb OAuth link (**messaging-only** scope):
   ```bash
   npm run repull:connect
   ```
   Open the printed URL and authorize your Airbnb account.
3. Register Alfred's webhook with Repull:
   ```bash
   npm run repull:webhook
   ```
   Copy the printed `REPULL_WEBHOOK_SECRET` into `.env` and restart Alfred.

---

## Scripts

| Command | Description |
| :--- | :--- |
| `npm run dev` | Run Alfred with hot reload (`tsx watch`) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run compiled production server |
| `npm run typecheck` | Run TypeScript type checking |
| `npm test` | Run Vitest test suite |
| `npm run ntfy:test` | Send a test escalation push notification to your phone via ntfy |
| `npm run repull:connect` | Mint a Repull Airbnb OAuth Connect link (messaging-only) |
| `npm run repull:webhook` | Register `/webhooks/repull` with Repull |
