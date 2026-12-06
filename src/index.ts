import 'dotenv/config';
import { GeminiAlfredBrain } from './ai/alfredBrain.js';
import { createApp } from './app.js';
import { loadConfig, loadGuidebook } from './config.js';
import { CompositeNotifier, type HostNotifier } from './notifications/notifier.js';
import { NtfyNotifier } from './notifications/ntfyClient.js';
import { RepullClient } from './repull/client.js';
import { MessageHandler } from './services/messageHandler.js';
import { TwilioSmsNotifier } from './sms/twilioClient.js';
import { StateStore } from './store/stateStore.js';

const config = loadConfig();
const store = new StateStore(config.stateFilePath);
const repull = new RepullClient({
  apiKey: config.repull.apiKey,
  baseUrl: config.repull.baseUrl,
});

const activeNotifiers: HostNotifier[] = [];
if (config.ntfy.enabled) {
  activeNotifiers.push(new NtfyNotifier(config.ntfy));
}

const sms = config.twilio.enabled ? new TwilioSmsNotifier(config.twilio) : undefined;
if (sms) {
  activeNotifiers.push(sms);
}

const notifier = new CompositeNotifier(activeNotifiers);
const brain = new GeminiAlfredBrain(config.gemini.apiKey, config.gemini.model);

const handler = new MessageHandler({
  repull,
  brain,
  notifier,
  store,
  defaultMode: config.alfredMode,
  autoSendConfidence: config.autoSendConfidence,
  hostName: config.hostName,
  getGuidebook: () => loadGuidebook(config.guidebookPath, config.guidebookBase64),
});

const app = createApp({ config, handler, sms, store });

const server = app.listen(config.port, () => {
  const channels = [
    config.ntfy.enabled ? `ntfy(${config.ntfy.topic})` : null,
    config.twilio.enabled ? 'twilio' : null,
  ].filter(Boolean);

  const guidebookSource = config.guidebookBase64.trim()
    ? 'env:GUIDEBOOK_BASE64'
    : config.guidebookPath;
  // Validate guidebook availability immediately at startup so deploy logs surface misconfigurations early
  loadGuidebook(config.guidebookPath, config.guidebookBase64);

  console.log(
    `[Alfred] Listening on port ${config.port} | mode=${handler.getCurrentMode()} | model=${config.gemini.model} | notify=${channels.join('+') || 'console-dry-run'} | guidebook=${guidebookSource}`,
  );
  if (config.repull.allowUnsignedWebhooks) {
    console.warn(
      '[Alfred] WARNING: ALLOW_UNSIGNED_WEBHOOKS=true — disable this before deploying to production.',
    );
  }
});

function shutdown(signal: string): void {
  console.log(`[Alfred] Received ${signal}, shutting down cleanly...`);
  server.close(() => process.exit(0));
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
