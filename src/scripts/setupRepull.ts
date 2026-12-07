import 'dotenv/config';
import { loadConfig } from '../config.js';
import { RepullClient } from '../repull/client.js';

async function main(): Promise<void> {
  const command = process.argv[2];
  const config = loadConfig();
  const repull = new RepullClient({
    apiKey: config.repull.apiKey,
    baseUrl: config.repull.baseUrl,
  });

  if (command === 'connect') {
    const redirectUrl = config.publicBaseUrl
      ? `${config.publicBaseUrl.replace(/\/+$/, '')}/health`
      : 'https://repull.dev';

    console.log('[Alfred] Creating Repull Airbnb Connect session (accessType: "messaging")...');
    const session = await repull.createConnectSession({
      redirectUrl,
      accessType: 'messaging',
      allowedProviders: ['airbnb'],
    });

    console.log('\nOpen this URL in your browser to connect your Airbnb account:');
    console.log(session.url);
    if (session.expiresAt) {
      console.log(`Expires at: ${session.expiresAt}`);
    }
    return;
  }

  if (command === 'webhook') {
    if (!config.publicBaseUrl) {
      throw new Error(
        'Set PUBLIC_BASE_URL in .env first (e.g., https://alfred.yourdomain.com or your ngrok URL).',
      );
    }

    const webhookUrl = `${config.publicBaseUrl.replace(/\/+$/, '')}/webhooks/repull`;
    console.log(`[Alfred] Registering Repull webhook at ${webhookUrl}...`);
    const result = await repull.registerWebhook({
      url: webhookUrl,
      events: [
        'reservation.message.received',
        'conversation.message.status_changed',
        'reservation.created',
        'reservation.updated',
        'reservation.thread.assigned',
        'review.created',
      ],
    });

    console.log('\nWebhook registered!');
    if (result.id) console.log(`Webhook ID: ${result.id}`);
    if (result.secret) {
      console.log(`Add this to your .env file:\nREPULL_WEBHOOK_SECRET=${result.secret}`);
    } else {
      console.log('Full response:', JSON.stringify(result.raw, null, 2));
    }
    return;
  }

  console.log('Usage:');
  console.log('  npm run repull:connect  — Generate an Airbnb OAuth Connect link (messaging-only mode)');
  console.log('  npm run repull:webhook  — Register PUBLIC_BASE_URL/webhooks/repull with Repull');
  process.exit(1);
}

main().catch((err) => {
  console.error('[Alfred] Setup error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
