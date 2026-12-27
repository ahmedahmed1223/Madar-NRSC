// The directory is random for each verified launch. Only the two trusted windows share this origin.
export const openBus = () => new BroadcastChannel('madar-output:' + new URL('.', location.href).pathname);
export const heartbeat = 1000;
export const stale = 5500;
// Commands and replies may be queued while a window is frozen. Never apply an expired message.
export const recent = time => Number.isFinite(time) && Math.abs(Date.now() - time) < 3000;
