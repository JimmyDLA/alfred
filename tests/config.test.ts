import { describe, expect, it } from 'vitest';
import { loadConfig, loadGuidebook } from '../src/config.js';

describe('config & loadGuidebook', () => {
  it('decodes GUIDEBOOK_BASE64 when provided', () => {
    const markdown = '# Minimal Modern Home Getaway\n- Wi-Fi: Byte4Guest';
    const encoded = Buffer.from(markdown, 'utf8').toString('base64');

    const result = loadGuidebook('./config/does-not-exist.md', encoded);
    expect(result).toBe(markdown);
  });

  it('parses GUIDEBOOK_BASE64 from env in loadConfig', () => {
    const encoded = Buffer.from('# Test Guidebook', 'utf8').toString('base64');
    const cfg = loadConfig({ GUIDEBOOK_BASE64: encoded });
    expect(cfg.guidebookBase64).toBe(encoded);
  });
});
