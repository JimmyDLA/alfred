# Alfred 🎩

**Alfred** is a calm, 24/7 AI guest-messaging butler for Airbnb hosts—built with **Node.js + TypeScript**, powered by:

* **[Repull](https://repull.dev)** — official Airbnb API bridge (webhooks + messaging & reviews API; free tier covers up to 3 listings)
* **Google Gemini (`@google/genai`, `gemini-3.5-flash-lite`)** — classifies guest messages against your property guidebook and drafts casual replies, booking welcomes, and reviews in your voice
* **[Railway](https://railway.com)** — always-on Docker host with a persistent volume (`/app/data`) and `GUIDEBOOK_BASE64` support
* **[ntfy](https://ntfy.sh)** — free, instant phone push notifications with **1-tap `Approve & Send`, `Edit Reply`, and `Skip` buttons** (optional Twilio SMS is also still supported)

---

## Architecture

```mermaid
flowchart TD
    Airbnb["Airbnb
Guest Messages, Bookings & Reviews"]
    Repull["Repull
Airbnb API Bridge & Webhooks"]

    subgraph Railway["Railway — Always-On Docker Host"]
        direction TB
        Alfred["Alfred
Express + TypeScript Butler"]
        Guidebook["Guidebook
House Rules & Tone"]
        State[("Persistent Volume
/app/data/state.json")]
    end

    Gemini["Google Gemini
gemini-3.5-flash-lite"]
    Ntfy["ntfy
Push Notifications"]
    Host["Your Phone
Approve / Edit / Skip"]

    Airbnb <-->|"Syncs inbox & reviews"| Repull
    Repull -->|"1. Signed webhook"| Alfred
    Alfred <-->|"House facts & voice"| Guidebook
    Alfred <-->|"Approvals & dedupe"| State
    Alfred <-->|"2. Classify & draft"| Gemini
    Alfred -.->|"3a. Auto-reply (Hybrid)"| Repull
    Alfred -->|"3b. Escalations, Copilot & Reviews"| Ntfy
    Ntfy -->|"4. Push alert"| Host
    Host -->|"5. 1-tap Approve / Edit"| Alfred
    Alfred -->|"6. Send reply or review"| Repull

    classDef airbnb fill:#FFF1F2,stroke:#FF385C,stroke-width:2px,color:#881337
    classDef repull fill:#EEF2FF,stroke:#4F46E5,stroke-width:2px,color:#1E1B4B
    classDef alfred fill:#0F172A,stroke:#38BDF8,stroke-width:2.5px,color:#FFFFFF
    classDef storage fill:#F0F9FF,stroke:#0284C7,stroke-width:1.5px,color:#0C4A6E
    classDef gemini fill:#EFF6FF,stroke:#2563EB,stroke-width:2px,color:#1E3A8A
    classDef ntfy fill:#F0FDFA,stroke:#0D9488,stroke-width:2px,color:#115E59
    classDef host fill:#FFFBEB,stroke:#D97706,stroke-width:2px,color:#78350F

    class Airbnb airbnb
    class Repull repull
    class Alfred alfred
    class Guidebook,State storage
    class Gemini gemini
    class Ntfy ntfy
    class Host host
    style Railway fill:#F5F3FF,stroke:#7C3AED,stroke-width:2px,stroke-dasharray:5 5,color:#4C1D95
```

---

## How Hybrid Mode Works

1. A guest sends a message, completes a booking, or enters a review window on Airbnb.
2. Repull pushes a signed webhook (`reservation.message.received`, `reservation.created`, `review.created`, etc.) to Alfred on Railway (`POST /webhooks/repull`).
3. Alfred verifies the `X-Repull-Signature` HMAC-SHA256 header, ignores outbound host messages, and loads the thread + reservation details + your guidebook (`config/guidebook.md` or `GUIDEBOOK_BASE64`).
4. Gemini evaluates the message with structured JSON output and strict guardrails (including Airbnb's no-URL/phone/email rule and pre-booking privacy protection so exact address, lockbox code, and Wi-Fi password are never shared before confirmation):
   * **Routine guidebook question** (Wi-Fi for confirmed guests, parking, check-in steps, appliances, local tips) with confidence ≥ `0.85` → **auto-replies on Airbnb** via Repull in **Hybrid** mode.
   * **Sensitive or uncertain request** (refunds/discounts, booking changes, early check-in/late checkout, maintenance/emergencies, complaints, policy exceptions, missing info) or **Copilot mode** → **sends a push notification to your phone via ntfy** with urgency-matched sound and a suggested draft.
   * **New confirmed booking** → sends (Hybrid) or drafts (Copilot) your personalized post-booking welcome message.
   * **Guest reviews & public replies** → always drafts for 1-tap approval on your phone before publishing to Airbnb.
5. Right from the ntfy alert on your phone:
   * Tap **Approve & Send** / **Post 5★ Review** — sends Alfred's drafted reply or review straight to Airbnb
   * Tap **Edit Reply** / **Edit Review & Stars** (or tap the alert) — opens a mobile edit page pre-filled with Alfred's draft so you can tweak text, adjust star ratings, or switch Alfred between **Hybrid** and **Copilot** mode
   * Tap **Skip** — dismisses it so you can handle it directly in the Airbnb app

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
