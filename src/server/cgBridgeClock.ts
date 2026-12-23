// Keep the original ten-second lifetime, expressed in the station bridge's
// own clock. Project from receipt, not the midpoint, so latency can only
// shorten a command. Never use a scheduled playout time as a clock sample.
const lifetimeMs = 10_000;
const maxSampleAgeMs = 30_000;
const maxRoundTripMs = 3000;

export class CgBridgeClock {
  private readonly samples = new Map<string, { origin: string; time: number; started: number; received: number }>();

  clear(stationId: string) {
    this.samples.delete(stationId);
  }

  observe(stationId: string, origin: string, time: number | undefined, started: number, received = performance.now()) {
    if (time === undefined || !Number.isSafeInteger(time) || time < 1e12 || time >= 1e13 ||
      received < started || received - started > maxRoundTripMs) return;
    const previous = this.samples.get(stationId);
    if (previous && previous.started > started) return;
    this.samples.set(stationId, { origin, time, started, received });
  }

  time(stationId: string, origin: string, now = performance.now()) {
    const sample = this.samples.get(stationId);
    if (!sample || sample.origin !== origin) return undefined;
    const age = now - sample.received;
    if (age < 0 || age > maxSampleAgeMs) return undefined;
    return sample.time + Math.floor(age);
  }

  deadline(stationId: string, origin: string, now = performance.now()) {
    // Old bridges have no explicit clock and retain their UTC contract.
    if (this.samples.get(stationId)?.origin !== origin) return Date.now() + lifetimeMs;
    const time = this.time(stationId, origin, now);
    return time === undefined ? undefined : time + lifetimeMs;
  }
}
