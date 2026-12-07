import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AlfredMode } from './types.js';

const booleanFromEnv = z
  .string()
  .optional()
  .transform((v) => v?.toLowerCase() === 'true');

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  PUBLIC_BASE_URL: z.string().url().optional().or(z.literal('')),

  ALFRED_MODE: z.enum(['hybrid', 'copilot']).default('hybrid'),
  ALFRED_AUTO_SEND_CONFIDENCE: z.coerce.number().min(0).max(1).default(0.85),
  GUIDEBOOK_PATH: z.string().default('./config/guidebook.md'),
  GUIDEBOOK_BASE64: z.string().default(''),
  STATE_FILE_PATH: z.string().default('./data/state.json'),
  HOST_NAME: z.string().default('Your Host'),
  REVIEW_POLL_INTERVAL_MINUTES: z.coerce.number().int().min(0).default(360),

  REPULL_API_KEY: z.string().default(''),
  REPULL_BASE_URL: z.string().url().default('https://api.repull.dev'),
  REPULL_WEBHOOK_SECRET: z.string().default(''),
  ALLOW_UNSIGNED_WEBHOOKS: booleanFromEnv,

  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),

  NTFY_SERVER_URL: z.string().url().default('https://ntfy.sh'),
  NTFY_TOPIC: z.string().default(''),
  NTFY_ACCESS_TOKEN: z.string().default(''),
  ACTION_SIGNING_SECRET: z.string().default(''),

  TWILIO_ACCOUNT_SID: z.string().default(''),
  TWILIO_AUTH_TOKEN: z.string().default(''),
  TWILIO_FROM_NUMBER: z.string().default(''),
  HOST_PHONE_NUMBER: z.string().default(''),
});

export interface AppConfig {
  port: number;
  publicBaseUrl: string;
  alfredMode: AlfredMode;
  autoSendConfidence: number;
  guidebookPath: string;
  guidebookBase64: string;
  stateFilePath: string;
  hostName: string;
  reviewPollIntervalMinutes: number;
  actionSigningSecret: string;
  repull: {
    apiKey: string;
    baseUrl: string;
    webhookSecret: string;
    allowUnsignedWebhooks: boolean;
  };
  gemini: {
    apiKey: string;
    model: string;
  };
  ntfy: {
    serverUrl: string;
    topic: string;
    accessToken: string;
    publicBaseUrl: string;
    actionSecret: string;
    enabled: boolean;
  };
  twilio: {
    accountSid: string;
    authToken: string;
    fromNumber: string;
    hostPhoneNumber: string;
    enabled: boolean;
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  const publicBaseUrl = (parsed.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
  const actionSigningSecret =
    parsed.ACTION_SIGNING_SECRET ||
    parsed.REPULL_WEBHOOK_SECRET ||
    (parsed.NTFY_TOPIC ? `ntfy-derived:${parsed.NTFY_TOPIC}` : '');

  const ntfyEnabled = Boolean(parsed.NTFY_TOPIC);
  const twilioEnabled = Boolean(
    parsed.TWILIO_ACCOUNT_SID &&
      parsed.TWILIO_AUTH_TOKEN &&
      parsed.TWILIO_FROM_NUMBER &&
      parsed.HOST_PHONE_NUMBER,
  );

  return {
    port: parsed.PORT,
    publicBaseUrl,
    alfredMode: parsed.ALFRED_MODE,
    autoSendConfidence: parsed.ALFRED_AUTO_SEND_CONFIDENCE,
    guidebookPath: parsed.GUIDEBOOK_PATH,
    guidebookBase64: parsed.GUIDEBOOK_BASE64,
    stateFilePath: parsed.STATE_FILE_PATH,
    hostName: parsed.HOST_NAME,
    reviewPollIntervalMinutes: parsed.REVIEW_POLL_INTERVAL_MINUTES,
    actionSigningSecret,
    repull: {
      apiKey: parsed.REPULL_API_KEY,
      baseUrl: parsed.REPULL_BASE_URL.replace(/\/+$/, ''),
      webhookSecret: parsed.REPULL_WEBHOOK_SECRET,
      allowUnsignedWebhooks: parsed.ALLOW_UNSIGNED_WEBHOOKS,
    },
    gemini: {
      apiKey: parsed.GEMINI_API_KEY,
      model: parsed.GEMINI_MODEL,
    },
    ntfy: {
      serverUrl: parsed.NTFY_SERVER_URL.replace(/\/+$/, ''),
      topic: parsed.NTFY_TOPIC,
      accessToken: parsed.NTFY_ACCESS_TOKEN,
      publicBaseUrl,
      actionSecret: actionSigningSecret,
      enabled: ntfyEnabled,
    },
    twilio: {
      accountSid: parsed.TWILIO_ACCOUNT_SID,
      authToken: parsed.TWILIO_AUTH_TOKEN,
      fromNumber: parsed.TWILIO_FROM_NUMBER,
      hostPhoneNumber: parsed.HOST_PHONE_NUMBER,
      enabled: twilioEnabled,
    },
  };
}

export function loadGuidebook(guidebookPath: string, guidebookBase64?: string): string {
  const encoded = guidebookBase64?.trim();
  if (encoded) {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8').trim();
    if (decoded) {
      return decoded;
    }
  }

  const resolved = path.resolve(guidebookPath);
  if (fs.existsSync(resolved)) {
    return fs.readFileSync(resolved, 'utf8');
  }

  const fallback = path.resolve('./config/guidebook.example.md');
  if (fs.existsSync(fallback)) {
    console.warn(
      `[Alfred] Guidebook not found at ${resolved}; falling back to ${fallback}. Set GUIDEBOOK_BASE64 or mount config/guidebook.md for production.`,
    );
    return fs.readFileSync(fallback, 'utf8');
  }

  return 'No property guidebook configured. Escalate all property-specific questions to the host.';
}
