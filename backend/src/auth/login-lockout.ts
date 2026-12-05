/**
 * Failed sign-in limit per identifier (BUG-SEC-01): after MAX_FAILURES wrong passwords for the same
 * username/email, that identifier is refused for LOCK_MS, even with the right password. Other
 * identifiers are not affected. A successful sign-in clears the count. The same rule applies to
 * identifiers that match no account, so the response does not reveal whether an account exists.
 * Kept in memory: one backend process, reset on restart (documented limitation).
 */
export const MAX_FAILURES = 5;
export const LOCK_MS = 5 * 60_000;
const MAX_ENTRIES = 10_000;

type Entry = { failures: number; lockedUntil: number; lastAt: number };

export class LoginLockout {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  static key(identifier: string) {
    return identifier.trim().toLowerCase();
  }

  /** Seconds left on the lock, or 0 when the identifier may try again. */
  lockedFor(identifier: string): number {
    const entry = this.entries.get(LoginLockout.key(identifier));
    if (!entry || entry.lockedUntil <= this.now()) return 0;
    return Math.ceil((entry.lockedUntil - this.now()) / 1000);
  }

  /** Records a wrong password; returns attempts left (0 means the identifier is now locked). */
  fail(identifier: string): number {
    const key = LoginLockout.key(identifier);
    const now = this.now();
    let entry = this.entries.get(key);
    // A finished lock, or failures older than the lock window, start a new count.
    if (!entry || (entry.lockedUntil && entry.lockedUntil <= now) || now - entry.lastAt > LOCK_MS)
      entry = { failures: 0, lockedUntil: 0, lastAt: now };
    entry.failures += 1;
    entry.lastAt = now;
    if (entry.failures >= MAX_FAILURES) entry.lockedUntil = now + LOCK_MS;
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.prune(now);
    return Math.max(0, MAX_FAILURES - entry.failures);
  }

  succeed(identifier: string) {
    this.entries.delete(LoginLockout.key(identifier));
  }

  private prune(now: number) {
    if (this.entries.size <= MAX_ENTRIES) return;
    for (const [key, entry] of this.entries) if (entry.lockedUntil <= now) this.entries.delete(key);
    // Still too many (mass locking): drop the oldest entries first.
    for (const key of this.entries.keys()) {
      if (this.entries.size <= MAX_ENTRIES) break;
      this.entries.delete(key);
    }
  }
}
