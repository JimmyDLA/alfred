import { describe, expect, it } from 'vitest';
import { findAirbnbContentViolations } from '../src/ai/alfredBrain.js';
import { parseHostSmsCommand } from '../src/sms/twilioClient.js';

describe('parseHostSmsCommand', () => {
  it('parses YES / APPROVE with optional approval ID', () => {
    expect(parseHostSmsCommand('YES')).toEqual({ type: 'approve', approvalId: undefined });
    expect(parseHostSmsCommand('yes 4')).toEqual({ type: 'approve', approvalId: '4' });
    expect(parseHostSmsCommand('APPROVE #12')).toEqual({ type: 'approve', approvalId: '12' });
  });

  it('parses NO / SKIP with optional approval ID', () => {
    expect(parseHostSmsCommand('NO')).toEqual({ type: 'skip', approvalId: undefined });
    expect(parseHostSmsCommand('skip 7')).toEqual({ type: 'skip', approvalId: '7' });
  });

  it('parses EDIT with and without ID', () => {
    expect(parseHostSmsCommand('EDIT: Sure, 1pm check-in works!')).toEqual({
      type: 'edit',
      approvalId: undefined,
      message: 'Sure, 1pm check-in works!',
    });
    expect(parseHostSmsCommand('edit 3: We can do 12pm checkout for free.')).toEqual({
      type: 'edit',
      approvalId: '3',
      message: 'We can do 12pm checkout for free.',
    });
  });

  it('parses STATUS and MODE switches', () => {
    expect(parseHostSmsCommand('status')).toEqual({ type: 'status' });
    expect(parseHostSmsCommand('MODE COPILOT')).toEqual({ type: 'set_mode', mode: 'copilot' });
    expect(parseHostSmsCommand('mode hybrid')).toEqual({ type: 'set_mode', mode: 'hybrid' });
  });
});

describe('findAirbnbContentViolations', () => {
  it('allows clean guest replies', () => {
    expect(
      findAirbnbContentViolations('Hi Maya! The Wi-Fi password is WelcomeHome2026 and check-in starts at 3:00 PM.'),
    ).toEqual([]);
  });

  it('flags phone numbers, email addresses, and external URLs', () => {
    expect(findAirbnbContentViolations('Call me at 555-867-5309')).toContain('contains phone number');
    expect(findAirbnbContentViolations('Email host@example.com for details')).toContain(
      'contains email address',
    );
    expect(findAirbnbContentViolations('Check https://myguide.example.com')).toContain(
      'contains external URL',
    );
  });
});
