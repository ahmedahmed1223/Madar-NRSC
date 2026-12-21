import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { readFileSync } from 'node:fs';
import { connectRenderer, maxReply } from './isolated-channel.mjs';

// Fail closed even when a deployment platform adds a default network.
const status = readFileSync('/proc/self/status', 'utf8');
if (process.getuid() !== 65534 || !/^CapEff:\s+0+$/m.test(status) || !/^NoNewPrivs:\s+1$/m.test(status) ||
    Object.values(networkInterfaces()).flat().some(address => !address.internal)) {
  throw Error('Expected a non-privileged, networkless renderer');
}
const socket = await connectRenderer('/channel/renderer.sock');
let input = Buffer.alloc(0), child, completed = false;
function stop() {
  child?.kill('SIGKILL');
  process.exit(1);
}
socket.on('error', stop);
socket.on('end', () => { if (!completed) stop(); });
socket.on('data', chunk => {
  if (child || input.length + chunk.length > 1048580) return stop();
  input = Buffer.concat([input,chunk]);
  if (input.length < 4) return;
  const size = input.readUInt32BE();
  if (!size || size > 1048576 || input.length > size + 4) return stop();
  if (input.length < size + 4) return;
  child = spawn(process.execPath, ['run.mjs'], { cwd: '/stage',
    env: { HOME: '/tmp', PATH: '/usr/local/bin:/usr/bin:/bin', PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright',
      MADAR_REQUIRE_LOOPBACK_ONLY: '1' }, stdio: ['pipe','pipe','ignore'] });
  const timeout = setTimeout(stop, 90000);
  let bytes = 0;
  child.on('error', stop);
  child.stdin.on('error', stop);
  child.stdout.on('data', part => {
    if ((bytes += part.length) > maxReply) return stop();
    socket.write(part);
  });
  child.once('close', code => {
    clearTimeout(timeout);
    if (code !== 0) return stop();
    completed = true;
    socket.end(() => process.exit(0));
  });
  child.stdin.end(input.subarray(4));
  input = Buffer.alloc(0);
});
