import express, { type Express, type Request, type Response } from 'express';
import type { AppConfig } from './config.js';
import { signActionToken, verifyActionToken } from './notifications/actionToken.js';
import { renderEditApprovalPage, renderEditReviewPage } from './notifications/editPage.js';
import { parseRepullWebhook, verifyRepullSignature } from './repull/webhook.js';
import type { MessageHandler } from './services/messageHandler.js';
import type { ReviewHandler } from './services/reviewHandler.js';
import { buildTwimlReply, type TwilioSmsNotifier } from './sms/twilioClient.js';
import type { StateStore } from './store/stateStore.js';
import type { AlfredMode } from './types.js';

export interface CreateAppDeps {
  config: AppConfig;
  handler: MessageHandler;
  reviewHandler?: ReviewHandler;
  sms?: TwilioSmsNotifier;
  store: StateStore;
}

function queryToken(req: Request): string | undefined {
  const raw = req.query.token;
  return typeof raw === 'string' ? raw : undefined;
}

export function createApp(deps: CreateAppDeps): Express {
  const { config, handler, reviewHandler, sms, store } = deps;
  const app = express();

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      service: 'alfred',
      status: 'ok',
      mode: handler.getCurrentMode(),
      pendingApprovals: store.listPendingApprovals().length,
      pendingReviewApprovals: store.listPendingReviewApprovals().length,
      ntfyEnabled: config.ntfy.enabled,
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
        if (envelope.event === 'review.created' && reviewHandler) {
          const reviewResult = await reviewHandler.handleReviewCreatedWebhook(envelope);
          res.status(200).json({ ok: true, outcome: reviewResult.outcome });
          return;
        }
        const result = await handler.handleRepullEvent(envelope);
        res.status(200).json({ ok: true, outcome: result.outcome });
      } catch (err) {
        console.error('[Alfred] Error handling Repull webhook:', err);
        res.status(500).json({ error: 'Internal error processing webhook' });
      }
    },
  );

  // --- ntfy Action Routes (Approve / Skip / Edit / Mode) ---

  // 1-tap Approve & Send (invoked by ntfy HTTP action button)
  app.post('/actions/approvals/:id/approve', async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    if (!verifyActionToken(id, 'approve', queryToken(req), config.actionSigningSecret)) {
      res.status(401).json({ error: 'Invalid or missing action token' });
      return;
    }

    try {
      const result = await handler.approveById(id, true);
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      console.error(`[Alfred] Error approving #${id}:`, err);
      res.status(500).json({ error: 'Failed to send reply via Repull' });
    }
  });

  // 1-tap Skip (invoked by ntfy HTTP action button or Edit page Skip form)
  app.post('/actions/approvals/:id/skip', async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    if (!verifyActionToken(id, 'skip', queryToken(req), config.actionSigningSecret)) {
      res.status(401).send('Invalid or missing action token');
      return;
    }

    try {
      const result = await handler.skipById(id, true);
      if (req.accepts('html') && !req.is('application/json') && result.approval) {
        const editToken = signActionToken(id, 'edit', config.actionSigningSecret);
        const skipToken = signActionToken(id, 'skip', config.actionSigningSecret);
        const modeToken = signActionToken('global', 'mode', config.actionSigningSecret);
        res.status(200).send(
          renderEditApprovalPage({
            approval: result.approval,
            currentMode: handler.getCurrentMode(),
            editToken,
            skipToken,
            modeToken,
            statusBanner: result.message,
          }),
        );
        return;
      }
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      console.error(`[Alfred] Error skipping #${id}:`, err);
      res.status(500).json({ error: 'Failed to skip approval' });
    }
  });

  // Mobile Edit page (opened by ntfy "Edit Reply" view button or tapping the notification)
  app.get('/actions/approvals/:id/edit', (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    const token = queryToken(req);
    if (!verifyActionToken(id, 'edit', token, config.actionSigningSecret)) {
      res.status(401).send('Invalid or missing action token.');
      return;
    }

    const approval = store.getApproval(id);
    if (!approval) {
      res.status(404).send(`Approval #${id} not found.`);
      return;
    }

    const skipToken = signActionToken(id, 'skip', config.actionSigningSecret);
    const modeToken = signActionToken('global', 'mode', config.actionSigningSecret);
    res.type('html').send(
      renderEditApprovalPage({
        approval,
        currentMode: handler.getCurrentMode(),
        editToken: token!,
        skipToken,
        modeToken,
      }),
    );
  });

  // Submit edited reply from the mobile Edit page
  app.post(
    '/actions/approvals/:id/edit',
    express.urlencoded({ extended: false }),
    async (req: Request, res: Response) => {
      const id = String(req.params.id ?? '');
      const token = queryToken(req);
      if (!verifyActionToken(id, 'edit', token, config.actionSigningSecret)) {
        res.status(401).send('Invalid or missing action token.');
        return;
      }

      const customMessage = String((req.body as { message?: string } | undefined)?.message ?? '');
      const skipToken = signActionToken(id, 'skip', config.actionSigningSecret);
      const modeToken = signActionToken('global', 'mode', config.actionSigningSecret);

      try {
        const result = await handler.editAndSendById(id, customMessage, true);
        if (!result.approval) {
          res.status(404).send(result.message);
          return;
        }
        res.type('html').status(result.ok ? 200 : 400).send(
          renderEditApprovalPage({
            approval: result.approval,
            currentMode: handler.getCurrentMode(),
            editToken: token!,
            skipToken,
            modeToken,
            draftOverride: customMessage,
            errorMessage: result.ok ? undefined : result.message,
            statusBanner: result.ok ? result.message : undefined,
          }),
        );
      } catch (err) {
        console.error(`[Alfred] Error sending edited reply #${id}:`, err);
        const approval = store.getApproval(id);
        if (!approval) {
          res.status(500).send('Failed to send reply.');
          return;
        }
        res.type('html').status(500).send(
          renderEditApprovalPage({
            approval,
            currentMode: handler.getCurrentMode(),
            editToken: token!,
            skipToken,
            modeToken,
            draftOverride: customMessage,
            errorMessage: 'Failed to send reply via Repull. Check server logs.',
          }),
        );
      }
    },
  );

  // Switch Hybrid / Copilot mode from the mobile Edit page
  app.post(
    '/actions/mode',
    express.urlencoded({ extended: false }),
    (req: Request, res: Response) => {
      const token = queryToken(req);
      if (!verifyActionToken('global', 'mode', token, config.actionSigningSecret)) {
        res.status(401).send('Invalid or missing mode token.');
        return;
      }

      const requested = String((req.body as { mode?: string } | undefined)?.mode ?? '').toLowerCase();
      if (requested !== 'hybrid' && requested !== 'copilot') {
        res.status(400).send('Mode must be "hybrid" or "copilot".');
        return;
      }

      handler.setMode(requested as AlfredMode);
      const returnTo = typeof req.query.returnTo === 'string' ? req.query.returnTo : '';
      if (returnTo.startsWith('/actions/approvals/')) {
        res.redirect(303, returnTo);
        return;
      }
      res.json({ ok: true, mode: handler.getCurrentMode() });
    },
  );

  // --- ntfy Review Action Routes (Approve / Skip / Edit Guest Reviews & Public Replies) ---
  if (reviewHandler) {
    app.post('/actions/reviews/:id/approve', async (req: Request, res: Response) => {
      const id = String(req.params.id ?? '');
      if (!verifyActionToken(id, 'review_approve', queryToken(req), config.actionSigningSecret)) {
        res.status(401).json({ error: 'Invalid or missing action token' });
        return;
      }

      try {
        const result = await reviewHandler.approveReviewById(id, true);
        res.status(result.ok ? 200 : 400).json(result);
      } catch (err) {
        console.error(`[Alfred] Error publishing review #R${id}:`, err);
        res.status(500).json({ error: 'Failed to publish review via Repull' });
      }
    });

    app.post('/actions/reviews/:id/skip', async (req: Request, res: Response) => {
      const id = String(req.params.id ?? '');
      if (!verifyActionToken(id, 'review_skip', queryToken(req), config.actionSigningSecret)) {
        res.status(401).send('Invalid or missing action token');
        return;
      }

      try {
        const result = await reviewHandler.skipReviewById(id, true);
        if (req.accepts('html') && !req.is('application/json') && result.approval) {
          const editToken = signActionToken(id, 'review_edit', config.actionSigningSecret);
          const skipToken = signActionToken(id, 'review_skip', config.actionSigningSecret);
          res.type('html').status(200).send(
            renderEditReviewPage({
              approval: result.approval,
              editToken,
              skipToken,
              statusBanner: result.message,
            }),
          );
          return;
        }
        res.status(result.ok ? 200 : 400).json(result);
      } catch (err) {
        console.error(`[Alfred] Error skipping review #R${id}:`, err);
        res.status(500).json({ error: 'Failed to skip review' });
      }
    });

    app.get('/actions/reviews/:id/edit', (req: Request, res: Response) => {
      const id = String(req.params.id ?? '');
      const token = queryToken(req);
      if (!verifyActionToken(id, 'review_edit', token, config.actionSigningSecret)) {
        res.status(401).send('Invalid or missing action token.');
        return;
      }

      const approval = store.getReviewApproval(id);
      if (!approval) {
        res.status(404).send(`Review approval #R${id} not found.`);
        return;
      }

      const skipToken = signActionToken(id, 'review_skip', config.actionSigningSecret);
      res.type('html').send(
        renderEditReviewPage({
          approval,
          editToken: token!,
          skipToken,
        }),
      );
    });

    app.post(
      '/actions/reviews/:id/edit',
      express.urlencoded({ extended: false }),
      async (req: Request, res: Response) => {
        const id = String(req.params.id ?? '');
        const token = queryToken(req);
        if (!verifyActionToken(id, 'review_edit', token, config.actionSigningSecret)) {
          res.status(401).send('Invalid or missing action token.');
          return;
        }

        const body = (req.body ?? {}) as Record<string, string | undefined>;
        const publicReview = String(body.publicReview ?? '');
        const privateFeedback = String(body.privateFeedback ?? '');
        const cleanliness = Number(body.cleanliness ?? 5);
        const communication = Number(body.communication ?? 5);
        const houseRules = Number(body.houseRules ?? 5);
        const recommended = String(body.recommended ?? 'true').toLowerCase() !== 'false';
        const skipToken = signActionToken(id, 'review_skip', config.actionSigningSecret);

        try {
          const result = await reviewHandler.editAndSubmitReviewById(
            id,
            {
              publicReview,
              privateFeedback: privateFeedback || undefined,
              cleanlinessRating: cleanliness,
              communicationRating: communication,
              houseRulesRating: houseRules,
              isRevieweeRecommended: recommended,
            },
            true,
          );
          if (!result.approval) {
            res.status(404).send(result.message);
            return;
          }
          res.type('html').status(result.ok ? 200 : 400).send(
            renderEditReviewPage({
              approval: result.approval,
              editToken: token!,
              skipToken,
              draftOverride: publicReview,
              privateFeedbackOverride: privateFeedback,
              cleanlinessOverride: cleanliness,
              communicationOverride: communication,
              houseRulesOverride: houseRules,
              recommendedOverride: recommended,
              errorMessage: result.ok ? undefined : result.message,
              statusBanner: result.ok ? result.message : undefined,
            }),
          );
        } catch (err) {
          console.error(`[Alfred] Error publishing edited review #R${id}:`, err);
          const approval = store.getReviewApproval(id);
          if (!approval) {
            res.status(500).send('Failed to publish review.');
            return;
          }
          res.type('html').status(500).send(
            renderEditReviewPage({
              approval,
              editToken: token!,
              skipToken,
              draftOverride: publicReview,
              privateFeedbackOverride: privateFeedback,
              cleanlinessOverride: cleanliness,
              communicationOverride: communication,
              houseRulesOverride: houseRules,
              recommendedOverride: recommended,
              errorMessage: 'Failed to publish review via Repull. Check server logs.',
            }),
          );
        }
      },
    );
  }

  // Optional Twilio inbound SMS webhook (active if Twilio is configured)
  if (sms) {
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
  }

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
