// The directory is random for each verified launch. Only the two trusted windows share this origin.
export const openBus = () => new BroadcastChannel('madar-output:' + new URL('.', location.href).pathname);
export const heartbeat = 1000;
export const stale = 5500;
// Commands and replies may be queued while a window is frozen. Never apply an expired message.
export const recent = time => Number.isFinite(time) && Math.abs(Date.now() - time) < 3000;
// A confirmation applies only to the exact, ordered set the operator reviewed.
export const layerRevision = layers => layers.map(item => item.layer + '/' + item.revision).join(',');
export const cueIdentity = cue => JSON.stringify([cue.storyId, cue.id, cue.file, cue.revision]);
