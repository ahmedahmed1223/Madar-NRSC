import { execFileSync } from 'node:child_process';
import path from 'node:path';

export function selectOpenSSL(
  override: string | undefined,
  candidates: readonly string[],
  probe: (candidate: string) => boolean,
): string {
  const choices = override ? [override] : candidates;
  for (const candidate of choices) {
    if (probe(candidate)) return candidate;
  }
  throw new Error('OpenSSL is required for the real loopback HTTPS delivery fixture. Install it or set OPENSSL_BIN to a tested executable; no TLS test is skipped.');
}

export function resolveTestOpenSSL(): string {
  const candidates = ['openssl'];
  if (process.platform === 'win32' && !process.env.OPENSSL_BIN) {
    // Git for Windows bundles OpenSSL even if its mingw64/bin directory is not on PATH.
    try {
      const gitExecPath = execFileSync('git', ['--exec-path'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (path.isAbsolute(gitExecPath)) candidates.push(path.resolve(gitExecPath, '..', '..', 'bin', 'openssl.exe'));
    } catch { /* PATH or an explicit operator-supplied OPENSSL_BIN may still work. */ }
  }
  return selectOpenSSL(process.env.OPENSSL_BIN, candidates, (candidate) => {
    try {
      const version = execFileSync(candidate, ['version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
      return /^(OpenSSL|LibreSSL)\s/.test(version);
    } catch { return false; }
  });
}
