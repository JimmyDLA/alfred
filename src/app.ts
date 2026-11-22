import express, { type Express, type Request, type Response } from 'express';
import type { AppConfig } from './config.js';
import { parseRepullWebhook, verifyRepullSignature } from './repull/webhook.js';
import type { MessageHandler } from './services/messageHandler.js';
import { buildTwimlReply, type TwilioSmsNotifier } from './sms/twilioClient.js';
import type { StateStore } from './store/stateStore.js';

export interface CreateAppDeps {
  config: AppConfig;
  handler: MessageHandler;
  sms: TwilioSmsNotifier;
  store: StateStore;
}

export function createApp(deps: CreateAppDeps): Express {
  const { config, handler, sms, store } = deps;
  const app = express();

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      service: 'alfred',
      status: 'ok',
      mode: handler.getCurrentMode(),
      pendingApprovals: store.listPendingApprovals().length,
      smsEnabled: config.twilio.enabled,
    });
  });

  // Repull webhook: capture exact raw body bytes for HMAC-SHA256 verification
  app.post(
    '/webhooks/repull',
    express.raw({ type: 'application/json', limit: '2mb' }),
    async (req: Request, res: Response) => {
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body.toString('utf8')
        : typeof req.body === 'string'
          ? req.body
          : '';

      if (!rawBody) {
        res.status(400).json({ error: 'Empty webhook payload' });
        return;
      }

      if (!config.repull.allowUnsignedWebhooks) {
        const sigHeader = req.header('X-Repull-Signature');
        const verification = verifyRepullSignature(
          rawBody,
          sigHeader,
          config.repull.webhookSecret,
        );
        if (!verification.valid) {
          console.warn(`[Alfred] Rejected Repull webhook: ${verification.reason}`);
          res.status(401).json({ error: verification.reason });
          return;
        }
      }

      try {
        const envelope = parseRepullWebhook(rawBody);
        const result = await handler.handleRepullEvent(envelope);
        res.status(200).json({ ok: true, outcome: result.outcome });
      } catch (err) {
        console.error('[Alfred] Error handling Repull webhook:', err);
        res.status(500).json({ error: 'Internal error processing webhook' });
      }
    },
  );

  // Twilio inbound SMS webhook (for two-way host approval: YES / EDIT / NO / STATUS / MODE)
  app.post(
    '/webhooks/twilio/sms',
    express.urlencoded({ extended: false }),
    async (req: Request, res: Response) => {
      const params = (req.body ?? {}) as Record<string, string>;

      if (config.twilio.enabled && config.publicBaseUrl) {
        const twilioSig = req.header('X-Twilio-Signature');
        const fullUrl = `${config.publicBaseUrl.replace(/\/+$/, '')}${req.originalUrl}`;
        const valid = sms.validateWebhookSignature(twilioSig, fullUrl, params);
        if (!valid) {
          console.warn('[Alfred] Rejected Twilio webhook with invalid signature');
          res.status(403).send('Invalid Twilio signature');
          return;
        }
      }

      if (!sms.isAuthorizedHost(params.From)) {
        console.warn(`[Alfred] Ignored SMS from unauthorized number: ${params.From}`);
        res.type('text/xml').status(200).send(buildTwimlReply('Unauthorized sender.'));
        return;
      }

      try {
        const reply = await handler.handleHostSms(params.Body ?? '');
        res.type('text/xml').status(200).send(buildTwimlReply(reply));
      } catch (err) {
        console.error('[Alfred] Error handling host SMS:', err);
        res
          .type('text/xml')
          .status(200)
          .send(buildTwimlReply('Alfred hit an error processing that command. Check server logs.'));
      }
    },
  );

  // Local simulation route (enabled only when ALLOW_UNSIGNED_WEBHOOKS=true)
  if (config.repull.allowUnsignedWebhooks) {
    app.post('/dev/simulate', express.json(), async (req: Request, res: Response) => {
      const body = req.body as {
        guestName?: string;
        listingName?: string;
        message?: string;
        conversationId?: string;
      };
      if (!body.message) {
        res.status(400).json({ error: 'Provide { "message": "..." }' });
        return;
      }

      try {
        const conversationId = body.conversationId ?? 'sim-conv-1';
        const messageId = `sim-msg-${Date.now()}`;
        const result = await handler.evaluateAndDispatch({
          conversationId,
          latestMessage: {
            id: messageId,
            conversationId,
            senderRole: 'guest',
            senderName: body.guestName ?? 'Test Guest',
            body: body.message,
            createdAt: new Date().toISOString(),
          },
          recentMessages: [],
          guestName: body.guestName ?? 'Test Guest',
          listingName: body.listingName ?? 'Demo Listing',
          dryRun: true,
        });
        res.json(result);
      } catch (err) {
        console.error('[Alfred] Simulation error:', err);
        res.status(500).json({ error: err instanceof Error ? err.message : 'Simulation failed' });
      }
    });
  }

  return app;
}
