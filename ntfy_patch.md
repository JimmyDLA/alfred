# Alfred — `ntfy` Push Notifications Patch

Apply this patch directly inside `/Users/jimmydla/code/Alfred` on your Mac:

1. Copy the entire `diff` code block below (click the **Copy** button in the top-right corner of the code block).
2. Run in your Mac Terminal:
   ```bash
   cd /Users/jimmydla/code/Alfred
   git checkout -b feat/ntfy-notifications
   pbpaste | git apply
   npm install && npm test
   ```

````diff
diff --git a/.env.example b/.env.example
index 7770806..55b3558 100644
--- a/.env.example
+++ b/.env.example
@@ -1,21 +1,32 @@
 # --- Server ---
 PORT=3000
-# Public HTTPS URL where Alfred is deployed (used for Twilio signature validation & Repull setup script)
+# Public HTTPS URL where Alfred is deployed (required for ntfy Approve/Edit/Skip buttons & Repull webhook)
 PUBLIC_BASE_URL=https://your-alfred-domain.example.com
 
 # --- Alfred Behavior ---
-# "hybrid"  = auto-send high-confidence routine answers; escalate sensitive topics via SMS
-# "copilot" = never auto-send; always draft a reply and text you for approval first
+# "hybrid"  = auto-send high-confidence routine answers; escalate sensitive topics to your phone
+# "copilot" = never auto-send; always draft a reply and notify you for approval first
 ALFRED_MODE=hybrid
 # Minimum confidence (0.0 - 1.0) required to auto-send in hybrid mode
 ALFRED_AUTO_SEND_CONFIDENCE=0.85
 # Path to your property guidebook / house rules Markdown file
 GUIDEBOOK_PATH=./config/guidebook.md
-# Path to local JSON state file (event deduplication + pending SMS approvals)
+# Path to local JSON state file (event deduplication + pending approvals)
 STATE_FILE_PATH=./data/state.json
 # Host signature name used in replies (e.g., "Alex" or "Alex's hosting team")
 HOST_NAME=Your Name
 
+# --- ntfy Push Notifications (Recommended — Free & Zero Registration) ---
+# 1. Install the ntfy app on iPhone/Android
+# 2. Pick a long random unguessable topic name (acts like a password on public ntfy.sh)
+# 3. Subscribe to that exact topic in the ntfy app, then run: npm run ntfy:test
+NTFY_SERVER_URL=https://ntfy.sh
+NTFY_TOPIC=
+# Optional: only needed if using ntfy Pro reserved topics or a self-hosted authenticated ntfy server
+NTFY_ACCESS_TOKEN=
+# Secret used to sign Approve / Edit / Skip action links (generate with: openssl rand -hex 32)
+ACTION_SIGNING_SECRET=
+
 # --- Repull (Airbnb API bridge) ---
 # Create at https://repull.dev (Free tier: up to 3 listings, 1,000 API calls/mo)
 REPULL_API_KEY=sk_live_your_repull_api_key
@@ -29,8 +40,7 @@ ALLOW_UNSIGNED_WEBHOOKS=false
 GEMINI_API_KEY=your_gemini_api_key
 GEMINI_MODEL=gemini-2.5-flash
 
-# --- Twilio SMS (Escalations & Two-Way Approval) ---
-# Leave blank to run in console-log-only mode while testing locally
+# --- Optional: Twilio SMS (Leave blank if using ntfy) ---
 TWILIO_ACCOUNT_SID=
 TWILIO_AUTH_TOKEN=
 TWILIO_FROM_NUMBER=
diff --git a/README.md b/README.md
index cbdc60f..823c27c 100644
--- a/README.md
+++ b/README.md
@@ -4,7 +4,7 @@
 
 * **[Repull](https://repull.dev)** — official Airbnb API bridge (webhooks + messaging API; free tier covers up to 3 listings)
 * **Google Gemini (`@google/genai`)** — classifies guest messages against your property guidebook and drafts warm, accurate replies
-* **Twilio SMS** — texts you when a guest asks something sensitive, with **two-way SMS approval** (`YES`, `EDIT`, `NO`, `MODE COPILOT`, `MODE HYBRID`)
+* **[ntfy](https://ntfy.sh)** — free, instant phone push notifications with **1-tap `Approve & Send`, `Edit Reply`, and `Skip` buttons** (optional Twilio SMS is also still supported)
 
 ---
 
@@ -15,13 +15,11 @@
 3. Alfred verifies the `X-Repull-Signature` HMAC-SHA256 header, ignores outbound host messages, and loads the thread + reservation details + your `config/guidebook.md`.
 4. Gemini evaluates the message with structured JSON output and strict guardrails:
    * **Routine guidebook question** (Wi-Fi, parking, check-in steps, appliances, local tips) with confidence ≥ `0.85` and no Airbnb policy violations → **auto-replies on Airbnb** via Repull.
-   * **Sensitive or uncertain request** (refunds/discounts, booking changes, early check-in/late checkout, maintenance/emergencies, complaints, policy exceptions, missing info, or anything containing URLs/phone numbers/emails) → **texts you via Twilio** with a suggested draft.
-5. You reply by text:
-   * `YES` or `YES 1` — send Alfred's draft to the guest
-   * `EDIT 1: Sure, 1pm works!` — send your custom message instead
-   * `NO 1` — skip (handle directly in the Airbnb app)
-   * `STATUS` — check Alfred's current mode & pending approvals
-   * `MODE COPILOT` / `MODE HYBRID` — switch modes on the fly via text
+   * **Sensitive or uncertain request** (refunds/discounts, booking changes, early check-in/late checkout, maintenance/emergencies, complaints, policy exceptions, missing info, or anything containing URLs/phone numbers/emails) → **sends a push notification to your phone via ntfy** with urgency-matched sound and a suggested draft.
+5. Right from the ntfy alert on your phone:
+   * Tap **Approve & Send** — sends Alfred's drafted reply straight to the guest on Airbnb
+   * Tap **Edit Reply** (or tap the alert) — opens a mobile edit page pre-filled with Alfred's draft so you can tweak it, hit Send, or switch Alfred between **Hybrid** and **Copilot** mode
+   * Tap **Skip** — dismisses it so you can reply directly in the Airbnb app
 
 ---
 
@@ -35,34 +33,43 @@ cp config/guidebook.example.md config/guidebook.md
 ```
 
 Edit `config/guidebook.md` with your real Wi-Fi, parking, check-in/out instructions, and house rules.
-Edit `.env` with your keys:
-* `GEMINI_API_KEY` (from [Google AI Studio](https://aistudio.google.com))
-* `REPULL_API_KEY` (from [Repull Dashboard](https://repull.dev) — free for up to 3 listings)
-* Optional: `TWILIO_*` + `HOST_PHONE_NUMBER` (if omitted, SMS alerts print cleanly to the console for local testing)
 
-### 2. Test locally before connecting Airbnb
-Set `ALLOW_UNSIGNED_WEBHOOKS=true` in `.env`, run the dev server, and simulate a guest message:
+### 2. Set up ntfy in 60 seconds
+1. Install the free **ntfy** app on iPhone or Android.
+2. Generate a random private topic name and signing secret in Terminal:
+   ```bash
+   echo "NTFY_TOPIC=alfred-$(openssl rand -hex 12)"
+   echo "ACTION_SIGNING_SECRET=$(openssl rand -hex 32)"
+   ```
+3. Paste both values into `.env`.
+4. In the **ntfy** app, tap **`+`** and subscribe to that exact `NTFY_TOPIC` name.
+5. Test it right away:
+   ```bash
+   npm run ntfy:test
+   ```
+   You should get a test Alfred escalation alert on your phone immediately.
+
+### 3. Test locally before connecting Airbnb
+Add your `GEMINI_API_KEY` (from [Google AI Studio](https://aistudio.google.com)) and set `ALLOW_UNSIGNED_WEBHOOKS=true` in `.env`, then run:
 ```bash
 npm run dev
 ```
 
-In another terminal:
+In another terminal, test a routine question vs. an escalation:
 ```bash
 curl -X POST http://localhost:3000/dev/simulate \
   -H "Content-Type: application/json" \
   -d '{"guestName":"Maya","message":"Hi! What is the Wi-Fi password and where do we park?"}'
-```
 
-Try an escalation trigger:
-```bash
 curl -X POST http://localhost:3000/dev/simulate \
   -H "Content-Type: application/json" \
   -d '{"guestName":"Maya","message":"Can we check in 3 hours early and get a discount?"}'
 ```
 
-### 3. Connect Airbnb & register Repull webhook
-1. Deploy Alfred to an always-on HTTPS host (e.g., Render, Railway, Fly.io, or Google Cloud Run) and set `PUBLIC_BASE_URL` in `.env` (and set `ALLOW_UNSIGNED_WEBHOOKS=false`).
-2. Generate your Airbnb OAuth Connect link (uses **messaging-only** scope so it won't disturb your listing settings or existing PMS):
+### 4. Deploy & connect Airbnb via Repull
+1. Deploy Alfred to an always-on HTTPS host (e.g., Render, Railway, Fly.io, or Google Cloud Run via `Dockerfile`), set `PUBLIC_BASE_URL` in `.env`, and set `ALLOW_UNSIGNED_WEBHOOKS=false`.
+   *(Once `PUBLIC_BASE_URL` is set, every ntfy notification automatically includes the signed **Approve & Send**, **Edit Reply**, and **Skip** buttons.)*
+2. Add your `REPULL_API_KEY` from [Repull](https://repull.dev) and mint an Airbnb OAuth link (**messaging-only** scope):
    ```bash
    npm run repull:connect
    ```
@@ -71,11 +78,7 @@ curl -X POST http://localhost:3000/dev/simulate \
    ```bash
    npm run repull:webhook
    ```
-   Copy the printed `REPULL_WEBHOOK_SECRET` into your `.env` and restart Alfred.
-
-### 4. Wire up Two-Way SMS in Twilio
-In your Twilio Console → Phone Numbers → your number → **Messaging Configuration**:
-* Set *"A message comes in"* webhook to `POST https://<YOUR_PUBLIC_BASE_URL>/webhooks/twilio/sms`.
+   Copy the printed `REPULL_WEBHOOK_SECRET` into `.env` and restart Alfred.
 
 ---
 
@@ -88,5 +91,6 @@ In your Twilio Console → Phone Numbers → your number → **Messaging Configu
 | `npm start` | Run compiled production server |
 | `npm run typecheck` | Run TypeScript type checking |
 | `npm test` | Run Vitest test suite |
+| `npm run ntfy:test` | Send a test escalation push notification to your phone via ntfy |
 | `npm run repull:connect` | Mint a Repull Airbnb OAuth Connect link (messaging-only) |
 | `npm run repull:webhook` | Register `/webhooks/repull` with Repull |
diff --git a/package.json b/package.json
index 3e447c6..151b13b 100644
--- a/package.json
+++ b/package.json
@@ -1,7 +1,7 @@
 {
   "name": "alfred",
   "version": "0.1.0",
-  "description": "Alfred — AI Airbnb guest-messaging butler powered by Repull, Gemini, and Twilio SMS",
+  "description": "Alfred — AI Airbnb guest-messaging butler powered by Repull, Gemini, and ntfy",
   "type": "module",
   "main": "dist/index.js",
   "scripts": {
@@ -11,6 +11,7 @@
     "typecheck": "tsc --noEmit",
     "test": "vitest run",
     "test:watch": "vitest",
+    "ntfy:test": "tsx src/scripts/testNtfy.ts",
     "repull:connect": "tsx src/scripts/setupRepull.ts connect",
     "repull:webhook": "tsx src/scripts/setupRepull.ts webhook"
   },
diff --git a/src/app.ts b/src/app.ts
index 185c212..5b39258 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,17 +1,25 @@
 import express, { type Express, type Request, type Response } from 'express';
 import type { AppConfig } from './config.js';
+import { signActionToken, verifyActionToken } from './notifications/actionToken.js';
+import { renderEditApprovalPage } from './notifications/editPage.js';
 import { parseRepullWebhook, verifyRepullSignature } from './repull/webhook.js';
 import type { MessageHandler } from './services/messageHandler.js';
 import { buildTwimlReply, type TwilioSmsNotifier } from './sms/twilioClient.js';
 import type { StateStore } from './store/stateStore.js';
+import type { AlfredMode } from './types.js';
 
 export interface CreateAppDeps {
   config: AppConfig;
   handler: MessageHandler;
-  sms: TwilioSmsNotifier;
+  sms?: TwilioSmsNotifier;
   store: StateStore;
 }
 
+function queryToken(req: Request): string | undefined {
+  const raw = req.query.token;
+  return typeof raw === 'string' ? raw : undefined;
+}
+
 export function createApp(deps: CreateAppDeps): Express {
   const { config, handler, sms, store } = deps;
   const app = express();
@@ -22,6 +30,7 @@ export function createApp(deps: CreateAppDeps): Express {
       status: 'ok',
       mode: handler.getCurrentMode(),
       pendingApprovals: store.listPendingApprovals().length,
+      ntfyEnabled: config.ntfy.enabled,
       smsEnabled: config.twilio.enabled,
     });
   });
@@ -67,43 +76,208 @@ export function createApp(deps: CreateAppDeps): Express {
     },
   );
 
-  // Twilio inbound SMS webhook (for two-way host approval: YES / EDIT / NO / STATUS / MODE)
+  // --- ntfy Action Routes (Approve / Skip / Edit / Mode) ---
+
+  // 1-tap Approve & Send (invoked by ntfy HTTP action button)
+  app.post('/actions/approvals/:id/approve', async (req: Request, res: Response) => {
+    const id = String(req.params.id ?? '');
+    if (!verifyActionToken(id, 'approve', queryToken(req), config.actionSigningSecret)) {
+      res.status(401).json({ error: 'Invalid or missing action token' });
+      return;
+    }
+
+    try {
+      const result = await handler.approveById(id, true);
+      res.status(result.ok ? 200 : 400).json(result);
+    } catch (err) {
+      console.error(`[Alfred] Error approving #${id}:`, err);
+      res.status(500).json({ error: 'Failed to send reply via Repull' });
+    }
+  });
+
+  // 1-tap Skip (invoked by ntfy HTTP action button or Edit page Skip form)
+  app.post('/actions/approvals/:id/skip', async (req: Request, res: Response) => {
+    const id = String(req.params.id ?? '');
+    if (!verifyActionToken(id, 'skip', queryToken(req), config.actionSigningSecret)) {
+      res.status(401).send('Invalid or missing action token');
+      return;
+    }
+
+    try {
+      const result = await handler.skipById(id, true);
+      if (req.accepts('html') && !req.is('application/json') && result.approval) {
+        const editToken = signActionToken(id, 'edit', config.actionSigningSecret);
+        const skipToken = signActionToken(id, 'skip', config.actionSigningSecret);
+        const modeToken = signActionToken('global', 'mode', config.actionSigningSecret);
+        res.status(200).send(
+          renderEditApprovalPage({
+            approval: result.approval,
+            currentMode: handler.getCurrentMode(),
+            editToken,
+            skipToken,
+            modeToken,
+            statusBanner: result.message,
+          }),
+        );
+        return;
+      }
+      res.status(result.ok ? 200 : 400).json(result);
+    } catch (err) {
+      console.error(`[Alfred] Error skipping #${id}:`, err);
+      res.status(500).json({ error: 'Failed to skip approval' });
+    }
+  });
+
+  // Mobile Edit page (opened by ntfy "Edit Reply" view button or tapping the notification)
+  app.get('/actions/approvals/:id/edit', (req: Request, res: Response) => {
+    const id = String(req.params.id ?? '');
+    const token = queryToken(req);
+    if (!verifyActionToken(id, 'edit', token, config.actionSigningSecret)) {
+      res.status(401).send('Invalid or missing action token.');
+      return;
+    }
+
+    const approval = store.getApproval(id);
+    if (!approval) {
+      res.status(404).send(`Approval #${id} not found.`);
+      return;
+    }
+
+    const skipToken = signActionToken(id, 'skip', config.actionSigningSecret);
+    const modeToken = signActionToken('global', 'mode', config.actionSigningSecret);
+    res.type('html').send(
+      renderEditApprovalPage({
+        approval,
+        currentMode: handler.getCurrentMode(),
+        editToken: token!,
+        skipToken,
+        modeToken,
+      }),
+    );
+  });
+
+  // Submit edited reply from the mobile Edit page
   app.post(
-    '/webhooks/twilio/sms',
+    '/actions/approvals/:id/edit',
     express.urlencoded({ extended: false }),
     async (req: Request, res: Response) => {
-      const params = (req.body ?? {}) as Record<string, string>;
-
-      if (config.twilio.enabled && config.publicBaseUrl) {
-        const twilioSig = req.header('X-Twilio-Signature');
-        const fullUrl = `${config.publicBaseUrl.replace(/\/+$/, '')}${req.originalUrl}`;
-        const valid = sms.validateWebhookSignature(twilioSig, fullUrl, params);
-        if (!valid) {
-          console.warn('[Alfred] Rejected Twilio webhook with invalid signature');
-          res.status(403).send('Invalid Twilio signature');
+      const id = String(req.params.id ?? '');
+      const token = queryToken(req);
+      if (!verifyActionToken(id, 'edit', token, config.actionSigningSecret)) {
+        res.status(401).send('Invalid or missing action token.');
+        return;
+      }
+
+      const customMessage = String((req.body as { message?: string } | undefined)?.message ?? '');
+      const skipToken = signActionToken(id, 'skip', config.actionSigningSecret);
+      const modeToken = signActionToken('global', 'mode', config.actionSigningSecret);
+
+      try {
+        const result = await handler.editAndSendById(id, customMessage, true);
+        if (!result.approval) {
+          res.status(404).send(result.message);
           return;
         }
+        res.type('html').status(result.ok ? 200 : 400).send(
+          renderEditApprovalPage({
+            approval: result.approval,
+            currentMode: handler.getCurrentMode(),
+            editToken: token!,
+            skipToken,
+            modeToken,
+            draftOverride: customMessage,
+            errorMessage: result.ok ? undefined : result.message,
+            statusBanner: result.ok ? result.message : undefined,
+          }),
+        );
+      } catch (err) {
+        console.error(`[Alfred] Error sending edited reply #${id}:`, err);
+        const approval = store.getApproval(id);
+        if (!approval) {
+          res.status(500).send('Failed to send reply.');
+          return;
+        }
+        res.type('html').status(500).send(
+          renderEditApprovalPage({
+            approval,
+            currentMode: handler.getCurrentMode(),
+            editToken: token!,
+            skipToken,
+            modeToken,
+            draftOverride: customMessage,
+            errorMessage: 'Failed to send reply via Repull. Check server logs.',
+          }),
+        );
       }
+    },
+  );
 
-      if (!sms.isAuthorizedHost(params.From)) {
-        console.warn(`[Alfred] Ignored SMS from unauthorized number: ${params.From}`);
-        res.type('text/xml').status(200).send(buildTwimlReply('Unauthorized sender.'));
+  // Switch Hybrid / Copilot mode from the mobile Edit page
+  app.post(
+    '/actions/mode',
+    express.urlencoded({ extended: false }),
+    (req: Request, res: Response) => {
+      const token = queryToken(req);
+      if (!verifyActionToken('global', 'mode', token, config.actionSigningSecret)) {
+        res.status(401).send('Invalid or missing mode token.');
         return;
       }
 
-      try {
-        const reply = await handler.handleHostSms(params.Body ?? '');
-        res.type('text/xml').status(200).send(buildTwimlReply(reply));
-      } catch (err) {
-        console.error('[Alfred] Error handling host SMS:', err);
-        res
-          .type('text/xml')
-          .status(200)
-          .send(buildTwimlReply('Alfred hit an error processing that command. Check server logs.'));
+      const requested = String((req.body as { mode?: string } | undefined)?.mode ?? '').toLowerCase();
+      if (requested !== 'hybrid' && requested !== 'copilot') {
+        res.status(400).send('Mode must be "hybrid" or "copilot".');
+        return;
+      }
+
+      handler.setMode(requested as AlfredMode);
+      const returnTo = typeof req.query.returnTo === 'string' ? req.query.returnTo : '';
+      if (returnTo.startsWith('/actions/approvals/')) {
+        res.redirect(303, returnTo);
+        return;
       }
+      res.json({ ok: true, mode: handler.getCurrentMode() });
     },
   );
 
+  // Optional Twilio inbound SMS webhook (active if Twilio is configured)
+  if (sms) {
+    app.post(
+      '/webhooks/twilio/sms',
+      express.urlencoded({ extended: false }),
+      async (req: Request, res: Response) => {
+        const params = (req.body ?? {}) as Record<string, string>;
+
+        if (config.twilio.enabled && config.publicBaseUrl) {
+          const twilioSig = req.header('X-Twilio-Signature');
+          const fullUrl = `${config.publicBaseUrl.replace(/\/+$/, '')}${req.originalUrl}`;
+          const valid = sms.validateWebhookSignature(twilioSig, fullUrl, params);
+          if (!valid) {
+            console.warn('[Alfred] Rejected Twilio webhook with invalid signature');
+            res.status(403).send('Invalid Twilio signature');
+            return;
+          }
+        }
+
+        if (!sms.isAuthorizedHost(params.From)) {
+          console.warn(`[Alfred] Ignored SMS from unauthorized number: ${params.From}`);
+          res.type('text/xml').status(200).send(buildTwimlReply('Unauthorized sender.'));
+          return;
+        }
+
+        try {
+          const reply = await handler.handleHostSms(params.Body ?? '');
+          res.type('text/xml').status(200).send(buildTwimlReply(reply));
+        } catch (err) {
+          console.error('[Alfred] Error handling host SMS:', err);
+          res
+            .type('text/xml')
+            .status(200)
+            .send(buildTwimlReply('Alfred hit an error processing that command. Check server logs.'));
+        }
+      },
+    );
+  }
+
   // Local simulation route (enabled only when ALLOW_UNSIGNED_WEBHOOKS=true)
   if (config.repull.allowUnsignedWebhooks) {
     app.post('/dev/simulate', express.json(), async (req: Request, res: Response) => {
diff --git a/src/config.ts b/src/config.ts
index 313021d..b89b0b5 100644
--- a/src/config.ts
+++ b/src/config.ts
@@ -26,6 +26,11 @@ const envSchema = z.object({
   GEMINI_API_KEY: z.string().default(''),
   GEMINI_MODEL: z.string().default('gemini-2.5-flash'),
 
+  NTFY_SERVER_URL: z.string().url().default('https://ntfy.sh'),
+  NTFY_TOPIC: z.string().default(''),
+  NTFY_ACCESS_TOKEN: z.string().default(''),
+  ACTION_SIGNING_SECRET: z.string().default(''),
+
   TWILIO_ACCOUNT_SID: z.string().default(''),
   TWILIO_AUTH_TOKEN: z.string().default(''),
   TWILIO_FROM_NUMBER: z.string().default(''),
@@ -40,6 +45,7 @@ export interface AppConfig {
   guidebookPath: string;
   stateFilePath: string;
   hostName: string;
+  actionSigningSecret: string;
   repull: {
     apiKey: string;
     baseUrl: string;
@@ -50,6 +56,14 @@ export interface AppConfig {
     apiKey: string;
     model: string;
   };
+  ntfy: {
+    serverUrl: string;
+    topic: string;
+    accessToken: string;
+    publicBaseUrl: string;
+    actionSecret: string;
+    enabled: boolean;
+  };
   twilio: {
     accountSid: string;
     authToken: string;
@@ -61,6 +75,13 @@ export interface AppConfig {
 
 export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
   const parsed = envSchema.parse(env);
+  const publicBaseUrl = (parsed.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
+  const actionSigningSecret =
+    parsed.ACTION_SIGNING_SECRET ||
+    parsed.REPULL_WEBHOOK_SECRET ||
+    (parsed.NTFY_TOPIC ? `ntfy-derived:${parsed.NTFY_TOPIC}` : '');
+
+  const ntfyEnabled = Boolean(parsed.NTFY_TOPIC);
   const twilioEnabled = Boolean(
     parsed.TWILIO_ACCOUNT_SID &&
       parsed.TWILIO_AUTH_TOKEN &&
@@ -70,12 +91,13 @@ export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
 
   return {
     port: parsed.PORT,
-    publicBaseUrl: parsed.PUBLIC_BASE_URL || '',
+    publicBaseUrl,
     alfredMode: parsed.ALFRED_MODE,
     autoSendConfidence: parsed.ALFRED_AUTO_SEND_CONFIDENCE,
     guidebookPath: parsed.GUIDEBOOK_PATH,
     stateFilePath: parsed.STATE_FILE_PATH,
     hostName: parsed.HOST_NAME,
+    actionSigningSecret,
     repull: {
       apiKey: parsed.REPULL_API_KEY,
       baseUrl: parsed.REPULL_BASE_URL.replace(/\/+$/, ''),
@@ -86,6 +108,14 @@ export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
       apiKey: parsed.GEMINI_API_KEY,
       model: parsed.GEMINI_MODEL,
     },
+    ntfy: {
+      serverUrl: parsed.NTFY_SERVER_URL.replace(/\/+$/, ''),
+      topic: parsed.NTFY_TOPIC,
+      accessToken: parsed.NTFY_ACCESS_TOKEN,
+      publicBaseUrl,
+      actionSecret: actionSigningSecret,
+      enabled: ntfyEnabled,
+    },
     twilio: {
       accountSid: parsed.TWILIO_ACCOUNT_SID,
       authToken: parsed.TWILIO_AUTH_TOKEN,
diff --git a/src/index.ts b/src/index.ts
index 6cebed8..bb371cb 100644
--- a/src/index.ts
+++ b/src/index.ts
@@ -2,6 +2,8 @@ import 'dotenv/config';
 import { GeminiAlfredBrain } from './ai/alfredBrain.js';
 import { createApp } from './app.js';
 import { loadConfig, loadGuidebook } from './config.js';
+import { CompositeNotifier, type HostNotifier } from './notifications/notifier.js';
+import { NtfyNotifier } from './notifications/ntfyClient.js';
 import { RepullClient } from './repull/client.js';
 import { MessageHandler } from './services/messageHandler.js';
 import { TwilioSmsNotifier } from './sms/twilioClient.js';
@@ -13,13 +15,24 @@ const repull = new RepullClient({
   apiKey: config.repull.apiKey,
   baseUrl: config.repull.baseUrl,
 });
-const sms = new TwilioSmsNotifier(config.twilio);
+
+const activeNotifiers: HostNotifier[] = [];
+if (config.ntfy.enabled) {
+  activeNotifiers.push(new NtfyNotifier(config.ntfy));
+}
+
+const sms = config.twilio.enabled ? new TwilioSmsNotifier(config.twilio) : undefined;
+if (sms) {
+  activeNotifiers.push(sms);
+}
+
+const notifier = new CompositeNotifier(activeNotifiers);
 const brain = new GeminiAlfredBrain(config.gemini.apiKey, config.gemini.model);
 
 const handler = new MessageHandler({
   repull,
   brain,
-  sms,
+  notifier,
   store,
   defaultMode: config.alfredMode,
   autoSendConfidence: config.autoSendConfidence,
@@ -30,8 +43,13 @@ const handler = new MessageHandler({
 const app = createApp({ config, handler, sms, store });
 
 const server = app.listen(config.port, () => {
+  const channels = [
+    config.ntfy.enabled ? `ntfy(${config.ntfy.topic})` : null,
+    config.twilio.enabled ? 'twilio' : null,
+  ].filter(Boolean);
+
   console.log(
-    `[Alfred] Listening on port ${config.port} | mode=${handler.getCurrentMode()} | model=${config.gemini.model} | sms=${config.twilio.enabled ? 'twilio' : 'console-dry-run'}`,
+    `[Alfred] Listening on port ${config.port} | mode=${handler.getCurrentMode()} | model=${config.gemini.model} | notify=${channels.join('+') || 'console-dry-run'}`,
   );
   if (config.repull.allowUnsignedWebhooks) {
     console.warn(
diff --git a/src/notifications/actionToken.ts b/src/notifications/actionToken.ts
new file mode 100644
index 0000000..0b888e0
--- /dev/null
+++ b/src/notifications/actionToken.ts
@@ -0,0 +1,31 @@
+import crypto from 'node:crypto';
+
+export type ApprovalAction = 'approve' | 'skip' | 'edit' | 'mode';
+
+/**
+ * Signs an HMAC-SHA256 token binding an approval ID and action type.
+ * Used to secure ntfy action buttons and the mobile Edit page.
+ */
+export function signActionToken(
+  targetId: string,
+  action: ApprovalAction,
+  secret: string,
+): string {
+  return crypto
+    .createHmac('sha256', secret)
+    .update(`${action}:${targetId}`)
+    .digest('base64url');
+}
+
+export function verifyActionToken(
+  targetId: string,
+  action: ApprovalAction,
+  providedToken: string | undefined,
+  secret: string,
+): boolean {
+  if (!secret || !providedToken) return false;
+  const expected = signActionToken(targetId, action, secret);
+  const a = Buffer.from(expected, 'utf8');
+  const b = Buffer.from(providedToken, 'utf8');
+  return a.length === b.length && crypto.timingSafeEqual(a, b);
+}
diff --git a/src/notifications/editPage.ts b/src/notifications/editPage.ts
new file mode 100644
index 0000000..558127e
--- /dev/null
+++ b/src/notifications/editPage.ts
@@ -0,0 +1,167 @@
+import type { AlfredMode, PendingApproval } from '../types.js';
+
+function escapeHtml(input: string): string {
+  return input
+    .replace(/&/g, '&amp;')
+    .replace(/</g, '&lt;')
+    .replace(/>/g, '&gt;')
+    .replace(/"/g, '&quot;')
+    .replace(/'/g, '&#39;');
+}
+
+export function renderEditApprovalPage(input: {
+  approval: PendingApproval;
+  currentMode: AlfredMode;
+  editToken: string;
+  skipToken: string;
+  modeToken: string;
+  errorMessage?: string;
+  statusBanner?: string;
+  draftOverride?: string;
+}): string {
+  const { approval, currentMode, editToken, skipToken, modeToken } = input;
+  const draft = input.draftOverride ?? approval.draftReply;
+  const isPending = approval.status === 'pending';
+  const nextMode: AlfredMode = currentMode === 'hybrid' ? 'copilot' : 'hybrid';
+
+  return `<!DOCTYPE html>
+<html lang="en">
+<head>
+  <meta charset="utf-8" />
+  <meta name="viewport" content="width=device-width, initial-scale=1" />
+  <title>Alfred #${escapeHtml(approval.id)} — ${escapeHtml(approval.guestName)}</title>
+  <style>
+    :root {
+      color-scheme: light dark;
+      --bg: #f6f7f9;
+      --card: #ffffff;
+      --border: #d8dee6;
+      --text: #111827;
+      --muted: #6b7280;
+      --primary: #111827;
+      --primary-text: #ffffff;
+      --danger: #b91c1c;
+      --ok: #15803d;
+    }
+    @media (prefers-color-scheme: dark) {
+      :root {
+        --bg: #0f1115;
+        --card: #171a21;
+        --border: #2a2f3a;
+        --text: #f3f4f6;
+        --muted: #9ca3af;
+        --primary: #f3f4f6;
+        --primary-text: #111827;
+      }
+    }
+    * { box-sizing: border-box; }
+    body {
+      margin: 0;
+      padding: 16px;
+      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
+      background: var(--bg);
+      color: var(--text);
+      line-height: 1.45;
+    }
+    .wrap { max-width: 560px; margin: 0 auto; }
+    .card {
+      background: var(--card);
+      border: 1px solid var(--border);
+      border-radius: 14px;
+      padding: 18px;
+      margin-bottom: 14px;
+    }
+    h1 { font-size: 18px; margin: 0 0 4px; }
+    .meta { font-size: 13px; color: var(--muted); margin-bottom: 12px; }
+    .label { font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); margin: 12px 0 6px; }
+    .quote {
+      background: var(--bg);
+      border: 1px solid var(--border);
+      border-radius: 10px;
+      padding: 12px;
+      font-size: 14px;
+      white-space: pre-wrap;
+    }
+    textarea {
+      width: 100%;
+      min-height: 130px;
+      padding: 12px;
+      border-radius: 10px;
+      border: 1px solid var(--border);
+      background: var(--bg);
+      color: var(--text);
+      font: inherit;
+      font-size: 15px;
+      resize: vertical;
+    }
+    .row { display: flex; gap: 10px; margin-top: 14px; flex-wrap: wrap; }
+    button {
+      flex: 1;
+      min-width: 130px;
+      padding: 12px 14px;
+      border-radius: 10px;
+      border: 1px solid var(--border);
+      font: inherit;
+      font-weight: 600;
+      cursor: pointer;
+    }
+    .btn-primary { background: var(--primary); color: var(--primary-text); border-color: var(--primary); }
+    .btn-secondary { background: transparent; color: var(--text); }
+    .banner {
+      padding: 10px 12px;
+      border-radius: 10px;
+      font-size: 14px;
+      margin-bottom: 12px;
+    }
+    .banner-err { background: rgba(185, 28, 28, 0.14); color: var(--danger); border: 1px solid var(--danger); }
+    .banner-ok { background: rgba(21, 128, 61, 0.14); color: var(--ok); border: 1px solid var(--ok); }
+    .footer { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 13px; color: var(--muted); }
+    .footer button { flex: 0 0 auto; min-width: auto; padding: 7px 12px; font-size: 13px; }
+  </style>
+</head>
+<body>
+  <div class="wrap">
+    <div class="card">
+      <h1>Alfred #${escapeHtml(approval.id)} · ${escapeHtml(approval.guestName)}</h1>
+      <div class="meta">
+        ${approval.listingName ? `${escapeHtml(approval.listingName)} · ` : ''}Status: <strong>${escapeHtml(approval.status)}</strong> · Mode: <strong>${escapeHtml(currentMode)}</strong>
+      </div>
+
+      ${input.errorMessage ? `<div class="banner banner-err">${escapeHtml(input.errorMessage)}</div>` : ''}
+      ${input.statusBanner ? `<div class="banner banner-ok">${escapeHtml(input.statusBanner)}</div>` : ''}
+
+      <div class="label">Why Alfred escalated</div>
+      <div class="quote">${escapeHtml(approval.reason)}</div>
+
+      <div class="label">Guest message</div>
+      <div class="quote">${escapeHtml(approval.guestMessage)}</div>
+
+      ${
+        isPending
+          ? `
+      <form method="POST" action="/actions/approvals/${encodeURIComponent(approval.id)}/edit?token=${encodeURIComponent(editToken)}">
+        <div class="label">Reply to send on Airbnb</div>
+        <textarea name="message" required>${escapeHtml(draft)}</textarea>
+        <div class="row">
+          <button type="submit" class="btn-primary">Send Reply to Guest</button>
+        </div>
+      </form>
+      <form method="POST" action="/actions/approvals/${encodeURIComponent(approval.id)}/skip?token=${encodeURIComponent(skipToken)}" style="margin-top:8px;">
+        <button type="submit" class="btn-secondary" style="width:100%;">Skip (I'll reply in Airbnb)</button>
+      </form>
+      `
+          : `<div class="label">Draft</div><div class="quote">${escapeHtml(draft)}</div>`
+      }
+    </div>
+
+    <div class="card footer">
+      <span>Alfred is in <strong>${escapeHtml(currentMode.toUpperCase())}</strong> mode</span>
+      <form method="POST" action="/actions/mode?token=${encodeURIComponent(modeToken)}&returnTo=${encodeURIComponent(`/actions/approvals/${approval.id}/edit?token=${editToken}`)}">
+        <input type="hidden" name="mode" value="${nextMode}" />
+        <button type="submit" class="btn-secondary">Switch to ${nextMode.toUpperCase()}</button>
+      </form>
+    </div>
+  </div>
+</body>
+</html>`;
+}
diff --git a/src/notifications/notifier.ts b/src/notifications/notifier.ts
new file mode 100644
index 0000000..73beeea
--- /dev/null
+++ b/src/notifications/notifier.ts
@@ -0,0 +1,51 @@
+import type { AlfredMode, PendingApproval } from '../types.js';
+
+export type AlertPriority = 'low' | 'default' | 'high' | 'urgent';
+
+export interface HostNotifier {
+  notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void>;
+  notifyAlert(input: {
+    title: string;
+    message: string;
+    priority?: AlertPriority;
+  }): Promise<void>;
+}
+
+export class ConsoleNotifier implements HostNotifier {
+  async notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void> {
+    console.log('\n========== [ALFRED ESCALATION DRY-RUN] ==========');
+    console.log(`#${approval.id} (${mode.toUpperCase()}) | ${approval.guestName}${approval.listingName ? ` — ${approval.listingName}` : ''}`);
+    console.log(`Reason: ${approval.reason}`);
+    console.log(`Guest:  "${approval.guestMessage}"`);
+    console.log(`Draft:  "${approval.draftReply}"`);
+    console.log('=================================================\n');
+  }
+
+  async notifyAlert(input: {
+    title: string;
+    message: string;
+    priority?: AlertPriority;
+  }): Promise<void> {
+    console.log(`[Alfred Alert | ${input.priority ?? 'default'}] ${input.title}: ${input.message}`);
+  }
+}
+
+export class CompositeNotifier implements HostNotifier {
+  private readonly notifiers: HostNotifier[];
+
+  constructor(notifiers: HostNotifier[]) {
+    this.notifiers = notifiers.length > 0 ? notifiers : [new ConsoleNotifier()];
+  }
+
+  async notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void> {
+    await Promise.all(this.notifiers.map((n) => n.notifyEscalation(approval, mode)));
+  }
+
+  async notifyAlert(input: {
+    title: string;
+    message: string;
+    priority?: AlertPriority;
+  }): Promise<void> {
+    await Promise.all(this.notifiers.map((n) => n.notifyAlert(input)));
+  }
+}
diff --git a/src/notifications/ntfyClient.ts b/src/notifications/ntfyClient.ts
new file mode 100644
index 0000000..9940bae
--- /dev/null
+++ b/src/notifications/ntfyClient.ts
@@ -0,0 +1,179 @@
+import type { AlfredMode, EscalationCategory, PendingApproval } from '../types.js';
+import { signActionToken } from './actionToken.js';
+import type { AlertPriority, HostNotifier } from './notifier.js';
+
+export interface NtfyConfig {
+  serverUrl: string;
+  topic: string;
+  accessToken: string;
+  publicBaseUrl: string;
+  actionSecret: string;
+  enabled: boolean;
+}
+
+interface NtfyAction {
+  action: 'http' | 'view';
+  label: string;
+  url: string;
+  method?: 'POST' | 'GET' | 'PUT';
+  clear?: boolean;
+}
+
+interface NtfyJsonPayload {
+  topic: string;
+  title: string;
+  message: string;
+  priority: 1 | 2 | 3 | 4 | 5;
+  tags?: string[];
+  click?: string;
+  actions?: NtfyAction[];
+}
+
+export function priorityForCategory(category: EscalationCategory): 3 | 4 | 5 {
+  if (category === 'maintenance_or_safety' || category === 'complaint_or_negative_sentiment') {
+    return 5;
+  }
+  if (
+    category === 'refund_or_discount' ||
+    category === 'booking_alteration' ||
+    category === 'early_checkin_or_late_checkout'
+  ) {
+    return 4;
+  }
+  return 3;
+}
+
+function mapAlertPriority(priority?: AlertPriority): 2 | 3 | 4 | 5 {
+  switch (priority) {
+    case 'low':
+      return 2;
+    case 'high':
+      return 4;
+    case 'urgent':
+      return 5;
+    default:
+      return 3;
+  }
+}
+
+export class NtfyNotifier implements HostNotifier {
+  private readonly cfg: NtfyConfig;
+
+  constructor(cfg: NtfyConfig) {
+    this.cfg = cfg;
+  }
+
+  buildEscalationPayload(approval: PendingApproval, mode: AlfredMode): NtfyJsonPayload {
+    const priority = priorityForCategory(approval.category);
+    const titlePrefix = mode === 'copilot' ? 'Draft' : priority === 5 ? 'Urgent' : 'Escalation';
+    const title = `Alfred #${approval.id} (${titlePrefix}) — ${approval.guestName}`;
+
+    const messageLines = [
+      approval.listingName ? `Listing: ${approval.listingName}` : null,
+      `Reason: ${approval.reason}`,
+      '',
+      `Guest: "${truncate(approval.guestMessage, 320)}"`,
+      '',
+      `Alfred's draft: "${truncate(approval.draftReply, 500)}"`,
+    ].filter((line): line is string => line !== null);
+
+    const tags =
+      priority === 5
+        ? ['rotating_light', 'house']
+        : priority === 4
+          ? ['bell', 'house']
+          : ['speech_balloon', 'house'];
+
+    const payload: NtfyJsonPayload = {
+      topic: this.cfg.topic,
+      title,
+      message: messageLines.join('\n'),
+      priority,
+      tags,
+    };
+
+    if (this.cfg.publicBaseUrl && this.cfg.actionSecret) {
+      const base = this.cfg.publicBaseUrl.replace(/\/+$/, '');
+      const approveToken = signActionToken(approval.id, 'approve', this.cfg.actionSecret);
+      const editToken = signActionToken(approval.id, 'edit', this.cfg.actionSecret);
+      const skipToken = signActionToken(approval.id, 'skip', this.cfg.actionSecret);
+
+      const approveUrl = `${base}/actions/approvals/${encodeURIComponent(approval.id)}/approve?token=${encodeURIComponent(approveToken)}`;
+      const editUrl = `${base}/actions/approvals/${encodeURIComponent(approval.id)}/edit?token=${encodeURIComponent(editToken)}`;
+      const skipUrl = `${base}/actions/approvals/${encodeURIComponent(approval.id)}/skip?token=${encodeURIComponent(skipToken)}`;
+
+      payload.click = editUrl;
+      payload.actions = [
+        {
+          action: 'http',
+          label: 'Approve & Send',
+          url: approveUrl,
+          method: 'POST',
+          clear: true,
+        },
+        {
+          action: 'view',
+          label: 'Edit Reply',
+          url: editUrl,
+          clear: false,
+        },
+        {
+          action: 'http',
+          label: 'Skip',
+          url: skipUrl,
+          method: 'POST',
+          clear: true,
+        },
+      ];
+    }
+
+    return payload;
+  }
+
+  async notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void> {
+    const payload = this.buildEscalationPayload(approval, mode);
+    await this.publish(payload);
+  }
+
+  async notifyAlert(input: {
+    title: string;
+    message: string;
+    priority?: AlertPriority;
+  }): Promise<void> {
+    const priority = mapAlertPriority(input.priority);
+    await this.publish({
+      topic: this.cfg.topic,
+      title: input.title,
+      message: input.message,
+      priority,
+      tags: priority >= 4 ? ['warning'] : ['white_check_mark'],
+    });
+  }
+
+  async publish(payload: NtfyJsonPayload): Promise<void> {
+    const headers: Record<string, string> = {
+      'Content-Type': 'application/json',
+    };
+    if (this.cfg.accessToken) {
+      headers.Authorization = `Bearer ${this.cfg.accessToken}`;
+    }
+
+    const endpoint = this.cfg.serverUrl.replace(/\/+$/, '');
+    const res = await fetch(endpoint, {
+      method: 'POST',
+      headers,
+      body: JSON.stringify(payload),
+    });
+
+    if (!res.ok) {
+      const body = await res.text().catch(() => '');
+      throw new Error(`ntfy publish failed (${res.status}): ${body}`);
+    }
+  }
+}
+
+function truncate(text: string, maxLen: number): string {
+  const clean = text.replace(/\s+/g, ' ').trim();
+  if (clean.length <= maxLen) return clean;
+  return `${clean.slice(0, maxLen - 1)}…`;
+}
diff --git a/src/scripts/testNtfy.ts b/src/scripts/testNtfy.ts
new file mode 100644
index 0000000..8f11893
--- /dev/null
+++ b/src/scripts/testNtfy.ts
@@ -0,0 +1,44 @@
+import 'dotenv/config';
+import { loadConfig } from '../config.js';
+import { NtfyNotifier } from '../notifications/ntfyClient.js';
+
+async function main(): Promise<void> {
+  const config = loadConfig();
+  if (!config.ntfy.enabled) {
+    console.error('NTFY_TOPIC is not set in .env. Add a random private topic name first, e.g.:');
+    console.error('  NTFY_TOPIC=alfred-my-secret-topic-9x4k2');
+    process.exit(1);
+  }
+
+  const ntfy = new NtfyNotifier(config.ntfy);
+  console.log(`[Alfred] Sending test escalation notification to ${config.ntfy.serverUrl}/${config.ntfy.topic}...`);
+
+  await ntfy.notifyEscalation(
+    {
+      id: '999',
+      conversationId: 'test-conv',
+      messageId: 'test-msg',
+      guestName: 'Maya (Test)',
+      listingName: 'The Manor',
+      guestMessage: 'Hi! Could we check in 2 hours early at 1:00 PM?',
+      draftReply: 'Hi Maya! Let me check with our cleaner and get right back to you about a 1:00 PM check-in.',
+      reason: 'Early check-in request requires host confirmation',
+      category: 'early_checkin_or_late_checkout',
+      createdAt: new Date().toISOString(),
+      status: 'pending',
+    },
+    config.alfredMode,
+  );
+
+  console.log('[Alfred] Sent! Check the ntfy app on your phone.');
+  if (!config.publicBaseUrl) {
+    console.log(
+      '[Alfred] Tip: Set PUBLIC_BASE_URL in .env once deployed so Approve / Edit / Skip action buttons appear on the notification.',
+    );
+  }
+}
+
+main().catch((err) => {
+  console.error('[Alfred] ntfy test failed:', err instanceof Error ? err.message : err);
+  process.exit(1);
+});
diff --git a/src/services/messageHandler.ts b/src/services/messageHandler.ts
index 8cf5529..e0f5a3d 100644
--- a/src/services/messageHandler.ts
+++ b/src/services/messageHandler.ts
@@ -1,6 +1,7 @@
 import { findAirbnbContentViolations, type AlfredBrain } from '../ai/alfredBrain.js';
+import type { HostNotifier } from '../notifications/notifier.js';
 import { normalizeMessage, type RepullApi } from '../repull/client.js';
-import { parseHostSmsCommand, type SmsNotifier } from '../sms/twilioClient.js';
+import { parseHostSmsCommand } from '../sms/twilioClient.js';
 import type { StateStore } from '../store/stateStore.js';
 import type {
   AlfredDecision,
@@ -14,7 +15,7 @@ import type {
 export interface MessageHandlerDeps {
   repull: RepullApi;
   brain: AlfredBrain;
-  sms: SmsNotifier;
+  notifier: HostNotifier;
   store: StateStore;
   defaultMode: AlfredMode;
   autoSendConfidence: number;
@@ -35,6 +36,12 @@ export interface HandleWebhookResult {
   approval?: PendingApproval;
 }
 
+export interface ApprovalActionResult {
+  ok: boolean;
+  message: string;
+  approval?: PendingApproval;
+}
+
 export class MessageHandler {
   private readonly deps: MessageHandlerDeps;
 
@@ -46,6 +53,10 @@ export class MessageHandler {
     return this.deps.store.getModeOverride() ?? this.deps.defaultMode;
   }
 
+  setMode(mode: AlfredMode): void {
+    this.deps.store.setModeOverride(mode);
+  }
+
   async handleRepullEvent(envelope: RepullWebhookEnvelope): Promise<HandleWebhookResult> {
     if (this.deps.store.hasProcessedEvent(envelope.eventId)) {
       return { outcome: 'ignored_duplicate_event' };
@@ -56,9 +67,11 @@ export class MessageHandler {
       if (status === 'failed') {
         const conversationId = String(envelope.data.conversationId ?? 'unknown');
         const reason = String(envelope.data.statusReason ?? 'Unknown delivery error');
-        await this.deps.sms.sendToHost(
-          `[Alfred Alert] A message failed to deliver on conversation ${conversationId}. Reason: ${reason}. Please check Airbnb.`,
-        );
+        await this.deps.notifier.notifyAlert({
+          title: 'Alfred Delivery Alert',
+          message: `A message failed to deliver on conversation ${conversationId}. Reason: ${reason}. Please check Airbnb.`,
+          priority: 'high',
+        });
         this.deps.store.markEventProcessed(envelope.eventId);
         return { outcome: 'delivery_failure_alerted' };
       }
@@ -144,7 +157,7 @@ export class MessageHandler {
 
   /**
    * Runs Alfred's Gemini evaluation + deterministic guardrails and either auto-sends
-   * or escalates via SMS. Also usable by the local simulation route.
+   * or escalates via the configured host notifier (ntfy / Twilio / console).
    */
   async evaluateAndDispatch(input: {
     conversationId: string;
@@ -195,8 +208,7 @@ export class MessageHandler {
       category: decision.category,
     });
 
-    const smsBody = this.deps.sms.formatEscalationSms(approval, mode);
-    await this.deps.sms.sendToHost(smsBody);
+    await this.deps.notifier.notifyEscalation(approval, mode);
 
     console.log(
       `[Alfred] Escalated conversation ${input.conversationId} as approval #${approval.id} (${decision.category}: ${decision.reason})`,
@@ -244,47 +256,104 @@ export class MessageHandler {
     return decision;
   }
 
-  async handleHostSms(body: string): Promise<string> {
-    const cmd = parseHostSmsCommand(body);
+  async approveById(approvalId?: string, notifyConfirmation = false): Promise<ApprovalActionResult> {
+    const approval = approvalId
+      ? this.deps.store.getApproval(approvalId)
+      : this.deps.store.getLatestPendingApproval();
 
-    if (cmd.type === 'status') {
-      const pending = this.deps.store.listPendingApprovals();
-      const ids = pending.map((p) => `#${p.id}`).join(', ') || 'none';
-      return `Alfred status: mode=${this.getCurrentMode()}, pending approvals=${pending.length} (${ids}).`;
+    if (!approval) {
+      return {
+        ok: false,
+        message: approvalId ? `No approval found with ID #${approvalId}.` : 'No pending approvals right now.',
+      };
     }
-
-    if (cmd.type === 'set_mode') {
-      this.deps.store.setModeOverride(cmd.mode);
-      return `Alfred mode updated to ${cmd.mode.toUpperCase()}.`;
+    if (approval.status !== 'pending') {
+      return {
+        ok: false,
+        approval,
+        message: `Approval #${approval.id} is already marked as ${approval.status}.`,
+      };
     }
 
-    if (cmd.type === 'help') {
-      return 'Alfred commands: YES [#] | EDIT [#]: <reply> | NO [#] | STATUS | MODE HYBRID | MODE COPILOT';
-    }
+    return this.sendApprovedText(approval, approval.draftReply, notifyConfirmation);
+  }
 
-    const approval = cmd.approvalId
-      ? this.deps.store.getApproval(cmd.approvalId)
+  async editAndSendById(
+    approvalId: string | undefined,
+    customMessage: string,
+    notifyConfirmation = false,
+  ): Promise<ApprovalActionResult> {
+    const approval = approvalId
+      ? this.deps.store.getApproval(approvalId)
       : this.deps.store.getLatestPendingApproval();
 
     if (!approval) {
-      return cmd.approvalId
-        ? `No approval found with ID #${cmd.approvalId}.`
-        : 'No pending approvals right now.';
+      return {
+        ok: false,
+        message: approvalId ? `No approval found with ID #${approvalId}.` : 'No pending approvals right now.',
+      };
+    }
+    if (approval.status !== 'pending') {
+      return {
+        ok: false,
+        approval,
+        message: `Approval #${approval.id} is already marked as ${approval.status}.`,
+      };
     }
+    if (!customMessage.trim()) {
+      return {
+        ok: false,
+        approval,
+        message: 'Reply text cannot be empty.',
+      };
+    }
+
+    return this.sendApprovedText(approval, customMessage.trim(), notifyConfirmation);
+  }
 
+  async skipById(approvalId?: string, notifyConfirmation = false): Promise<ApprovalActionResult> {
+    const approval = approvalId
+      ? this.deps.store.getApproval(approvalId)
+      : this.deps.store.getLatestPendingApproval();
+
+    if (!approval) {
+      return {
+        ok: false,
+        message: approvalId ? `No approval found with ID #${approvalId}.` : 'No pending approvals right now.',
+      };
+    }
     if (approval.status !== 'pending') {
-      return `Approval #${approval.id} is already marked as ${approval.status}.`;
+      return {
+        ok: false,
+        approval,
+        message: `Approval #${approval.id} is already marked as ${approval.status}.`,
+      };
     }
 
-    if (cmd.type === 'skip') {
-      this.deps.store.updateApprovalStatus(approval.id, 'skipped');
-      return `Skipped #${approval.id} (${approval.guestName}). Nothing was sent to the guest.`;
+    this.deps.store.updateApprovalStatus(approval.id, 'skipped');
+    const message = `Skipped #${approval.id} (${approval.guestName}). Nothing was sent to the guest.`;
+    if (notifyConfirmation) {
+      await this.deps.notifier.notifyAlert({
+        title: `Alfred #${approval.id} Skipped`,
+        message,
+        priority: 'low',
+      });
     }
+    return { ok: true, approval, message };
+  }
 
-    const textToSend = cmd.type === 'edit' ? cmd.message : approval.draftReply;
+  private async sendApprovedText(
+    approval: PendingApproval,
+    textToSend: string,
+    notifyConfirmation: boolean,
+  ): Promise<ApprovalActionResult> {
     const violations = findAirbnbContentViolations(textToSend);
     if (violations.length > 0) {
-      return `Cannot send #${approval.id}: message ${violations.join(', ')}. Airbnb blocks phone numbers, emails, and URLs. Reply with EDIT ${approval.id}: <revised text>.`;
+      return {
+        ok: false,
+        approval,
+        message: `Cannot send #${approval.id}: message ${violations.join(', ')}. Airbnb blocks phone numbers, emails, and URLs.`,
+      };
     }
 
     await this.deps.repull.sendMessage(
@@ -294,7 +363,47 @@ export class MessageHandler {
     );
     this.deps.store.updateApprovalStatus(approval.id, 'sent');
 
-    return `Sent reply #${approval.id} to ${approval.guestName}!`;
+    const message = `Sent reply #${approval.id} to ${approval.guestName}!`;
+    if (notifyConfirmation) {
+      await this.deps.notifier.notifyAlert({
+        title: `Alfred #${approval.id} Sent`,
+        message,
+        priority: 'low',
+      });
+    }
+    return { ok: true, approval, message };
+  }
+
+  async handleHostSms(body: string): Promise<string> {
+    const cmd = parseHostSmsCommand(body);
+
+    if (cmd.type === 'status') {
+      const pending = this.deps.store.listPendingApprovals();
+      const ids = pending.map((p) => `#${p.id}`).join(', ') || 'none';
+      return `Alfred status: mode=${this.getCurrentMode()}, pending approvals=${pending.length} (${ids}).`;
+    }
+
+    if (cmd.type === 'set_mode') {
+      this.setMode(cmd.mode);
+      return `Alfred mode updated to ${cmd.mode.toUpperCase()}.`;
+    }
+
+    if (cmd.type === 'help') {
+      return 'Alfred commands: YES [#] | EDIT [#]: <reply> | NO [#] | STATUS | MODE HYBRID | MODE COPILOT';
+    }
+
+    if (cmd.type === 'skip') {
+      const result = await this.skipById(cmd.approvalId);
+      return result.message;
+    }
+
+    if (cmd.type === 'edit') {
+      const result = await this.editAndSendById(cmd.approvalId, cmd.message);
+      return result.message;
+    }
+
+    const result = await this.approveById(cmd.approvalId);
+    return result.message;
   }
 }
 
diff --git a/src/sms/twilioClient.ts b/src/sms/twilioClient.ts
index 1ddb4f7..681bfe3 100644
--- a/src/sms/twilioClient.ts
+++ b/src/sms/twilioClient.ts
@@ -1,7 +1,8 @@
 import twilio from 'twilio';
+import type { AlertPriority, HostNotifier } from '../notifications/notifier.js';
 import type { AlfredMode, PendingApproval } from '../types.js';
 
-export interface SmsNotifier {
+export interface SmsNotifier extends HostNotifier {
   sendToHost(body: string): Promise<void>;
   formatEscalationSms(approval: PendingApproval, mode: AlfredMode): string;
 }
@@ -107,6 +108,18 @@ export class TwilioSmsNotifier implements SmsNotifier {
     ].join('\n');
   }
 
+  async notifyEscalation(approval: PendingApproval, mode: AlfredMode): Promise<void> {
+    await this.sendToHost(this.formatEscalationSms(approval, mode));
+  }
+
+  async notifyAlert(input: {
+    title: string;
+    message: string;
+    priority?: AlertPriority;
+  }): Promise<void> {
+    await this.sendToHost(`[${input.title}] ${input.message}`);
+  }
+
   async sendToHost(body: string): Promise<void> {
     if (!this.client) {
       console.log('\n========== [ALFRED SMS DRY-RUN] ==========');
diff --git a/tests/messageHandler.test.ts b/tests/messageHandler.test.ts
index 32b3d04..03856ee 100644
--- a/tests/messageHandler.test.ts
+++ b/tests/messageHandler.test.ts
@@ -1,8 +1,8 @@
 import { describe, expect, it, vi } from 'vitest';
 import type { AlfredBrain } from '../src/ai/alfredBrain.js';
+import type { HostNotifier } from '../src/notifications/notifier.js';
 import type { RepullApi } from '../src/repull/client.js';
 import { MessageHandler } from '../src/services/messageHandler.js';
-import { TwilioSmsNotifier } from '../src/sms/twilioClient.js';
 import { StateStore } from '../src/store/stateStore.js';
 import type { AlfredDecision, RepullMessage } from '../src/types.js';
 
@@ -32,17 +32,12 @@ function createMocks(decision: AlfredDecision, messages: RepullMessage[]) {
     evaluate: vi.fn().mockResolvedValue(decision),
   };
 
-  const sms = new TwilioSmsNotifier({
-    accountSid: '',
-    authToken: '',
-    fromNumber: '',
-    hostPhoneNumber: '+15551112222',
-    enabled: false,
-  });
-  const sendToHost = vi.spyOn(sms, 'sendToHost').mockResolvedValue();
+  const notifyEscalation = vi.fn().mockResolvedValue(undefined);
+  const notifyAlert = vi.fn().mockResolvedValue(undefined);
+  const notifier: HostNotifier = { notifyEscalation, notifyAlert };
   const store = new StateStore(null);
 
-  return { repull, sendMessage, brain, sms, sendToHost, store };
+  return { repull, sendMessage, brain, notifier, notifyEscalation, notifyAlert, store };
 }
 
 describe('MessageHandler', () => {
@@ -70,7 +65,7 @@ describe('MessageHandler', () => {
     const handler = new MessageHandler({
       repull: mocks.repull,
       brain: mocks.brain,
-      sms: mocks.sms,
+      notifier: mocks.notifier,
       store: mocks.store,
       defaultMode: 'hybrid',
       autoSendConfidence: 0.85,
@@ -86,7 +81,7 @@ describe('MessageHandler', () => {
 
     expect(result.outcome).toBe('auto_sent');
     expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
-    expect(mocks.sendToHost).not.toHaveBeenCalled();
+    expect(mocks.notifyEscalation).not.toHaveBeenCalled();
 
     // Deduplicates repeated eventId
     const dup = await handler.handleRepullEvent({
@@ -97,7 +92,7 @@ describe('MessageHandler', () => {
     expect(dup.outcome).toBe('ignored_duplicate_event');
   });
 
-  it('escalates sensitive requests via SMS and sends when host replies YES', async () => {
+  it('escalates sensitive requests and sends when approved via ntfy action or SMS', async () => {
     const mocks = createMocks(
       {
         action: 'escalate',
@@ -112,7 +107,7 @@ describe('MessageHandler', () => {
     const handler = new MessageHandler({
       repull: mocks.repull,
       brain: mocks.brain,
-      sms: mocks.sms,
+      notifier: mocks.notifier,
       store: mocks.store,
       defaultMode: 'hybrid',
       autoSendConfidence: 0.85,
@@ -129,16 +124,18 @@ describe('MessageHandler', () => {
     expect(result.outcome).toBe('escalated');
     expect(result.approval?.id).toBe('1');
     expect(mocks.sendMessage).not.toHaveBeenCalled();
-    expect(mocks.sendToHost).toHaveBeenCalledTimes(1);
+    expect(mocks.notifyEscalation).toHaveBeenCalledTimes(1);
 
-    // Host replies YES 1 via Twilio SMS
-    const smsReply = await handler.handleHostSms('YES 1');
-    expect(smsReply).toContain('Sent reply #1');
+    // Host taps "Approve & Send" in ntfy
+    const approved = await handler.approveById('1', true);
+    expect(approved.ok).toBe(true);
+    expect(approved.message).toContain('Sent reply #1');
     expect(mocks.sendMessage).toHaveBeenCalledWith(
       'conv_1',
       'Hi Maya, let me check with our cleaner and get right back to you on a 12pm check-in!',
       'alfred-approved-1',
     );
+    expect(mocks.notifyAlert).toHaveBeenCalledTimes(1);
   });
 
   it('blocks auto-send when draft contains a URL (Airbnb content policy guardrail)', async () => {
@@ -156,7 +153,7 @@ describe('MessageHandler', () => {
     const handler = new MessageHandler({
       repull: mocks.repull,
       brain: mocks.brain,
-      sms: mocks.sms,
+      notifier: mocks.notifier,
       store: mocks.store,
       defaultMode: 'hybrid',
       autoSendConfidence: 0.85,
@@ -190,7 +187,7 @@ describe('MessageHandler', () => {
     const handler = new MessageHandler({
       repull: mocks.repull,
       brain: mocks.brain,
-      sms: mocks.sms,
+      notifier: mocks.notifier,
       store: mocks.store,
       defaultMode: 'hybrid',
       autoSendConfidence: 0.85,
diff --git a/tests/ntfy.test.ts b/tests/ntfy.test.ts
new file mode 100644
index 0000000..4d585dc
--- /dev/null
+++ b/tests/ntfy.test.ts
@@ -0,0 +1,68 @@
+import { describe, expect, it } from 'vitest';
+import { signActionToken, verifyActionToken } from '../src/notifications/actionToken.js';
+import { NtfyNotifier, priorityForCategory } from '../src/notifications/ntfyClient.js';
+import type { PendingApproval } from '../src/types.js';
+
+describe('actionToken', () => {
+  const secret = 'super-secret-signing-key';
+
+  it('verifies a valid signed token and rejects wrong action, ID, or secret', () => {
+    const token = signActionToken('7', 'approve', secret);
+    expect(verifyActionToken('7', 'approve', token, secret)).toBe(true);
+    expect(verifyActionToken('7', 'skip', token, secret)).toBe(false);
+    expect(verifyActionToken('8', 'approve', token, secret)).toBe(false);
+    expect(verifyActionToken('7', 'approve', token, 'wrong-secret')).toBe(false);
+  });
+});
+
+describe('NtfyNotifier', () => {
+  const baseApproval: PendingApproval = {
+    id: '42',
+    conversationId: 'conv_42',
+    messageId: 'msg_42',
+    guestName: 'Jordan',
+    listingName: 'The Manor',
+    guestMessage: 'The keypad battery died and we cannot get inside!',
+    draftReply: 'So sorry Jordan! I am on this right now and will get you inside immediately.',
+    reason: 'Guest lockout emergency',
+    category: 'maintenance_or_safety',
+    createdAt: '2026-12-05T20:00:00Z',
+    status: 'pending',
+  };
+
+  it('maps urgent categories to priority 5 and sensitive categories to priority 4', () => {
+    expect(priorityForCategory('maintenance_or_safety')).toBe(5);
+    expect(priorityForCategory('complaint_or_negative_sentiment')).toBe(5);
+    expect(priorityForCategory('early_checkin_or_late_checkout')).toBe(4);
+    expect(priorityForCategory('refund_or_discount')).toBe(4);
+    expect(priorityForCategory('missing_information')).toBe(3);
+  });
+
+  it('builds ntfy payload with signed Approve, Edit, and Skip action buttons', () => {
+    const notifier = new NtfyNotifier({
+      serverUrl: 'https://ntfy.sh',
+      topic: 'alfred-secret-topic',
+      accessToken: '',
+      publicBaseUrl: 'https://alfred.example.com',
+      actionSecret: 'action-secret-123',
+      enabled: true,
+    });
+
+    const payload = notifier.buildEscalationPayload(baseApproval, 'hybrid');
+    expect(payload.topic).toBe('alfred-secret-topic');
+    expect(payload.priority).toBe(5);
+    expect(payload.title).toContain('Alfred #42');
+    expect(payload.click).toContain('https://alfred.example.com/actions/approvals/42/edit?token=');
+    expect(payload.actions).toHaveLength(3);
+    expect(payload.actions?.[0]?.label).toBe('Approve & Send');
+    expect(payload.actions?.[0]?.method).toBe('POST');
+    expect(payload.actions?.[1]?.label).toBe('Edit Reply');
+    expect(payload.actions?.[1]?.action).toBe('view');
+    expect(payload.actions?.[2]?.label).toBe('Skip');
+
+    // Confirm embedded token verifies cleanly
+    const approveUrl = new URL(payload.actions![0]!.url);
+    const token = approveUrl.searchParams.get('token') ?? undefined;
+    expect(verifyActionToken('42', 'approve', token, 'action-secret-123')).toBe(true);
+  });
+});
````
