import { describe, expect, it } from 'vitest';
import { vapidContact } from '../../src/server/delivery';

describe('vapidContact', () => {
  it('keeps https addresses and real mail domains', () => {
    expect(vapidContact('https://madar.example.org')).toBe('https://madar.example.org');
    expect(vapidContact('mailto:newsroom@example.com', 'https://x.test')).toBe('mailto:newsroom@example.com');
  });
  it('replaces a localhost contact with the https station address', () => {
    expect(vapidContact('mailto:admin@localhost', 'https://madar.example.org/app')).toBe('https://madar.example.org');
  });
  it('keeps the configured value when no https address is known', () => {
    expect(vapidContact('mailto:admin@localhost', 'http://10.0.0.5')).toBe('mailto:admin@localhost');
  });
});
