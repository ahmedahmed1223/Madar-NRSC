import { AsyncLocalStorage } from 'node:async_hooks';

type Activity = { epoch: number; release?: () => void };

export class DatabaseMaintenanceBusy extends Error {}

/** Coordinates content requests and scheduled writes on the one database writer. */
export class DatabaseMaintenance {
  private readonly scope = new AsyncLocalStorage<Activity>();
  private readonly active = new Map<Activity, Promise<void>>();
  private draining = false;
  private owner?: Activity;
  private epoch = 0;

  get paused() { return this.draining; }

  private track<T>(work: (release: () => void) => T): T {
    const activity: Activity = { epoch: this.epoch };
    let done!: () => void;
    const pending = new Promise<void>(resolve => { done = resolve; });
    this.active.set(activity, pending);
    const release = () => { this.active.delete(activity); done(); };
    activity.release = release;
    return this.scope.run(activity, () => work(release));
  }

  request(work: (release: () => void) => void) { this.track(work); }

  detachRequest() { this.scope.getStore()?.release?.(); }

  async background<T>(work: () => Promise<T>) {
    if (this.paused) return;
    return this.track(async release => {
      try { return await work(); } finally { release(); }
    });
  }

  async waitForIdle() {
    while (this.active.size) await Promise.all(this.active.values());
  }

  checkConnection() {
    const activity = this.scope.getStore();
    if ((activity && activity.epoch !== this.epoch) || (this.owner && activity !== this.owner)) {
      throw new DatabaseMaintenanceBusy('Database maintenance');
    }
  }

  async exclusive<T>(work: () => Promise<T>, drainMs = 10_000): Promise<T> {
    if (this.paused) throw new DatabaseMaintenanceBusy('Database maintenance');
    this.draining = true;
    const caller = this.scope.getStore();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const pending = [...this.active].filter(([activity]) => activity !== caller).map(([, settled]) => settled);
      if (pending.length) await Promise.race([
        Promise.all(pending),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => reject(new DatabaseMaintenanceBusy('Database activity did not drain')), drainMs);
        }),
      ]);
      this.epoch++;
      // An abandoned request may still resume after its response disconnects.
      // Its old scope cannot access either the safety snapshot or the restored database.
      const owner = caller ?? { epoch: this.epoch };
      owner.epoch = this.epoch;
      this.owner = owner;
      return await this.scope.run(owner, work);
    } finally {
      clearTimeout(timeout);
      this.owner = undefined;
      this.draining = false;
    }
  }
}
