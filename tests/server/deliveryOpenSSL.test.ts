import { expect, it } from 'vitest';
import { selectOpenSSL } from '../fixtures/testOpenSSL';

it('picks a validated executable and uses a configured override exclusively', () => {
  const attempted: string[] = [];
  const probe = (candidate: string) => { attempted.push(candidate); return candidate === 'bundled'; };
  expect(selectOpenSSL(undefined, ['PATH', 'bundled'], probe)).toBe('bundled');
  expect(attempted).toEqual(['PATH', 'bundled']);
  attempted.length = 0;
  expect(() => selectOpenSSL('missing-override', ['PATH', 'bundled'], probe)).toThrow(/OpenSSL.*OPENSSL_BIN/);
  expect(attempted).toEqual(['missing-override']);
});

it('fails explicitly if a TLS fixture cannot be prepared instead of disabling TLS or skipping tests', () => {
  expect(() => selectOpenSSL(undefined, ['PATH'], () => false)).toThrow(/OpenSSL.*OPENSSL_BIN/);
});
