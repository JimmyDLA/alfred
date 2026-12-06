import 'dotenv/config';
import { loadConfig } from '../config.js';
import { NtfyNotifier } from '../notifications/ntfyClient.js';

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.ntfy.enabled) {
    console.error('NTFY_TOPIC is not set in .env. Add a random private topic name first, e.g.:');
    console.error('  NTFY_TOPIC=alfred-my-secret-topic-9x4k2');
    process.exit(1);
  }

  const ntfy = new NtfyNotifier(config.ntfy);
  console.log(`[Alfred] Sending test escalation notification to ${config.ntfy.serverUrl}/${config.ntfy.topic}...`);

  await ntfy.notifyEscalation(
    {
      id: '999',
      conversationId: 'test-conv',
      messageId: 'test-msg',
      guestName: 'Maya (Test)',
      listingName: 'The Manor',
      guestMessage: 'Hi! Could we check in 2 hours early at 1:00 PM?',
      draftReply: 'Hi Maya! Let me check with our cleaner and get right back to you about a 1:00 PM check-in.',
      reason: 'Early check-in request requires host confirmation',
      category: 'early_checkin_or_late_checkout',
      createdAt: new Date().toISOString(),
      status: 'pending',
    },
    config.alfredMode,
  );

  console.log('[Alfred] Sent! Check the ntfy app on your phone.');
  if (!config.publicBaseUrl) {
    console.log(
      '[Alfred] Tip: Set PUBLIC_BASE_URL in .env once deployed so Approve / Edit / Skip action buttons appear on the notification.',
    );
  }
}

main().catch((err) => {
  console.error('[Alfred] ntfy test failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
