import { expect, it } from 'vitest';
import { approvedOgrafStudioUrl } from '../src/shared/ografStudioUrl';

it('accepts a deliberate studio origin without handing over a session, query parameters or data', () => {
  const madar = 'https://madar.example.test';
  expect(approvedOgrafStudioUrl('https://studio.example.test/editor', madar)).toBe('https://studio.example.test/editor');
  expect(approvedOgrafStudioUrl('http://127.0.0.1:8133/', madar)).toBe('http://127.0.0.1:8133/');
  for (const untrusted of [undefined, '/editor', 'https://madar.example.test/other-app', 'http://studio.example.test',
    'javascript:alert(1)', 'https://user:pass@studio.example.test', 'https://studio.example.test/?session=value',
    'https://studio.example.test/#session', ' https://studio.example.test/\nblocked ']) {
    expect(approvedOgrafStudioUrl(untrusted, madar), untrusted).toBeUndefined();
  }
});
