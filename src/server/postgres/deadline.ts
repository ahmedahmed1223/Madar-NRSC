export class PostgresCommandTimeout extends Error {
  constructor() { super('PostgreSQL command response deadline exceeded'); }
}

/** The caller must discard the checked-out connection on timeout. */
export function withPostgresDeadline<T>(start: () => Promise<T>, milliseconds: number): Promise<T> {
  if (milliseconds <= 0) return Promise.reject(new PostgresCommandTimeout());
  let timeout: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new PostgresCommandTimeout()), milliseconds);
  });
  return Promise.race([Promise.resolve().then(start), deadline]).finally(() => clearTimeout(timeout));
}
