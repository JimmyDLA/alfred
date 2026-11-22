import 'dotenv/config';
import { GeminiAlfredBrain } from './ai/alfredBrain.js';
import { createApp } from './app.js';
import { loadConfig, loadGuidebook } from './config.js';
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
const sms = new TwilioSmsNotifier(config.twilio);
const brain = new GeminiAlfredBrain(config.gemini.apiKey, config.gemini.model);

const handler = new MessageHandler({
  repull,
  brain,
  sms,
  store,
  defaultMode: config.alfredMode,
  autoSendConfidence: config.autoSendConfidence,
  hostName: config.hostName,
  getGuidebook: () => loadGuidebook(config.guidebookPath),
});

const app = createApp({ config, handler, sms, store });

const server = app.listen(config.port, () => {
  console.log(
    `[Alfred] Listening on port ${config.port} | mode=${handler.getCurrentMode()} | model=${config.gemini.model} | sms=${config.twilio.enabled ? 'twilio' : 'console-dry-run'}`,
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
