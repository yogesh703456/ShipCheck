import { describe, expect, it } from 'vitest';
import { isUsername, normalizeUsername } from '@/lib/usernames';

describe('username normalization and validation', () => {
  it('normalizes case and surrounding whitespace consistently', () => {
    expect(normalizeUsername('  Ship_Check  ')).toBe('ship_check');
  });

  it('accepts the supported username format', () => {
    expect(isUsername('ship-check_2')).toBe(true);
  });

  it('rejects empty, invalid, and too-short usernames', () => {
    expect(isUsername('x')).toBe(false);
    expect(isUsername('ship check')).toBe(false);
    expect(isUsername('-ship')).toBe(false);
  });
});
