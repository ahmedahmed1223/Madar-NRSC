// A fixed subset of loopback/demo browser fixtures. Never accepts a server URL or a database.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = process.argv.slice(2);
if (cli[0] !== '--confirm-isolated' || cli.length > 2 || (cli.length === 2 && cli[1] !== '--list')) {
  console.error('أوقف التشغيل: استخدم --confirm-isolated، ويمكن إلحاق --list فقط. لا تُقبل عناوين أو قواعد بيانات.');
  process.exit(2);
}

const root = fileURLToPath(new URL('../../', import.meta.url));
const localEnv = readdirSync(root).some(name => /^\.env(?:\.|$)/.test(name) && name !== '.env.example');
if (localEnv) {
  console.error('أوقف التشغيل: استخدم نسخة تطوير نظيفة بلا ملفات إعداد محلية.');
  process.exit(2);
}

// Never inherit production endpoints, credentials, E2E overrides, preload switches, or proxy config.
const inherited = ['PATH', 'PATHEXT', 'SystemRoot', 'ComSpec', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA',
  'TMP', 'TEMP', 'TMPDIR', 'LANG', 'LC_ALL', 'PLAYWRIGHT_BROWSERS_PATH', 'PLAYWRIGHT_CHROMIUM'];
const env = Object.fromEntries(inherited.flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
if (env.PLAYWRIGHT_CHROMIUM && !path.isAbsolute(env.PLAYWRIGHT_CHROMIUM)) {
  console.error('أوقف التشغيل: مسار Chromium الاختباري يجب أن يكون مطلقًا.');
  process.exit(2);
}
Object.assign(env, {
  DATABASE_ENGINE: 'sqlite', STORAGE_SYNC_SECONDS: '0', WIRE_POLL_MINUTES: '0', NOTIFY_DELIVERY_SECONDS: '0',
  BACKUP_INTERVAL_HOURS: '0', UPDATE_MODE: 'manual', BACKGROUND_JOB_QUEUE: 'local', ENABLE_SQL_CONSOLE: 'false',
  ALLOW_DB_RESET: 'false', E2E_FILE_WORKERS: '1', NODE_OPTIONS: '--max-old-space-size=1100',
  GOMAXPROCS: '2', GOMEMLIMIT: '500MiB', RAYON_NUM_THREADS: '2',
});

const files = [
  'journey-fixes.spec.ts',
  'manual-shift-handover.spec.ts',
  'shift-handover-resilience.spec.ts',
  'news-workflow-history.spec.ts',
  'station-hierarchy.spec.ts',
];
const cases = [
  'task creation preserves the draft on refusal',
  'hands an open assignment to a named colleague outside the roster',
  'stopped waiting retains draft and reconciles a committed lost response',
  'incoming summary opens the handover tab and a revoked permission cannot acknowledge',
  'a saved draft, its submission, and a return note appear as separate events',
  'a branch manager sees its own subtree and explicit cooperation',
];

function run(command, args, shell = false) {
  const { status, error } = spawnSync(command, args, { cwd: root, env, stdio: 'inherit', shell, windowsHide: true });
  if (error) console.error(error.message);
  if (status !== 0) process.exit(status ?? 1);
}

if (cli[1] !== '--list') {
  console.log('بروفة محلية فقط: سجلات تجريبية، لا بث، لا موصّلات، ولا بيانات حقيقية.');
  run('npm', ['run', 'build'], process.platform === 'win32');
}
run(process.execPath, ['tests/e2e/run-isolated.mjs', ...files,
  '--grep', cases.join('|'), '--workers=1', '--output', 'test-results/academy-rehearsal',
  ...(cli[1] === '--list' ? ['--list'] : []),
]);
