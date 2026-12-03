import type { ConfigService } from '@nestjs/config';

export type Audience = 'ADMIN' | 'CUSTOMER';
export type QuotaReason =
  | 'SYSTEM_MINUTE'
  | 'SYSTEM_DAY'
  | 'CUSTOMER_SHARE_MINUTE'
  | 'CUSTOMER_SHARE_DAY'
  | 'USER_MINUTE'
  | 'USER_DAY';

/**
 * Backend-side budget for Gemini calls. Every limit is configurable in backend/.env and is kept
 * below the project's Free Tier so the shared key never reaches Google's own limit in normal use.
 *  - GEMINI_RPM_LIMIT / GEMINI_RPD_LIMIT: all calls of the system (ADMIN + CUSTOMER).
 *  - AI_CUSTOMER_RPM_LIMIT / AI_CUSTOMER_RPD_LIMIT: all customers together, so the rest stays for ADMIN.
 *  - AI_CUSTOMER_USER_RPM / AI_CUSTOMER_USER_RPD: one customer account.
 * The day follows Google's reset (midnight Pacific time). Counters live in memory (one backend process).
 */
export const QUOTA_DEFAULTS = {
  GEMINI_RPM_LIMIT: 12,
  GEMINI_RPD_LIMIT: 300,
  AI_CUSTOMER_RPM_LIMIT: 6,
  AI_CUSTOMER_RPD_LIMIT: 150,
  AI_CUSTOMER_USER_RPM: 4,
  AI_CUSTOMER_USER_RPD: 30,
} as const;
export type QuotaLimits = Record<keyof typeof QUOTA_DEFAULTS, number>;

export function quotaLimits(config: ConfigService): QuotaLimits {
  const out = {} as QuotaLimits;
  for (const [key, fallback] of Object.entries(QUOTA_DEFAULTS) as [keyof QuotaLimits, number][]) {
    const raw = config.get<string>(key);
    const value = raw === undefined || raw === '' ? fallback : Number(raw);
    out[key] = Number.isInteger(value) && value >= 0 && value <= 100000 ? value : fallback;
  }
  return out;
}

export const pacificDay = (now = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(now);

/** Milliseconds until the next midnight in Pacific time (when Google resets daily quotas). */
export function untilPacificMidnight(now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0) % 24;
  const elapsed = (get('hour') * 3600 + get('minute') * 60 + get('second')) * 1000;
  return Math.max(60_000, 86_400_000 - elapsed);
}

const MINUTE = 60_000;
const prune = (stamps: number[], now: number) => {
  while (stamps.length && stamps[0]! <= now - MINUTE) stamps.shift();
  return stamps;
};

export class AiQuota {
  private minuteAll: number[] = [];
  private minuteCustomers: number[] = [];
  private minuteUsers = new Map<string, number[]>();
  private day = { key: '', all: 0, customers: 0, users: new Map<string, number>() };

  constructor(private readonly limits: () => QuotaLimits) {}

  private roll(now: number) {
    const key = pacificDay(now);
    if (key !== this.day.key) this.day = { key, all: 0, customers: 0, users: new Map() };
    prune(this.minuteAll, now);
    prune(this.minuteCustomers, now);
    for (const [id, stamps] of this.minuteUsers) if (!prune(stamps, now).length) this.minuteUsers.delete(id);
  }

  /** The first limit this call would cross, or null when it may go to Gemini. */
  check(audience: Audience, userId: string, now = Date.now()): QuotaReason | null {
    this.roll(now);
    const l = this.limits();
    if (this.minuteAll.length >= l.GEMINI_RPM_LIMIT) return 'SYSTEM_MINUTE';
    if (this.day.all >= l.GEMINI_RPD_LIMIT) return 'SYSTEM_DAY';
    if (audience === 'CUSTOMER') {
      if (this.minuteCustomers.length >= l.AI_CUSTOMER_RPM_LIMIT) return 'CUSTOMER_SHARE_MINUTE';
      if (this.day.customers >= l.AI_CUSTOMER_RPD_LIMIT) return 'CUSTOMER_SHARE_DAY';
      if ((this.minuteUsers.get(userId)?.length ?? 0) >= l.AI_CUSTOMER_USER_RPM) return 'USER_MINUTE';
      if ((this.day.users.get(userId) ?? 0) >= l.AI_CUSTOMER_USER_RPD) return 'USER_DAY';
    }
    return null;
  }

  /** Count one request sent to Google (successful or not: Google counts it too). */
  record(audience: Audience, userId: string, now = Date.now()) {
    this.roll(now);
    this.minuteAll.push(now);
    this.day.all++;
    if (audience === 'CUSTOMER') {
      this.minuteCustomers.push(now);
      this.day.customers++;
      const stamps = this.minuteUsers.get(userId) ?? [];
      stamps.push(now);
      this.minuteUsers.set(userId, stamps);
      this.day.users.set(userId, (this.day.users.get(userId) ?? 0) + 1);
    }
  }

  snapshot(now = Date.now()) {
    this.roll(now);
    const l = this.limits();
    return {
      day: this.day.key,
      system: { minute: this.minuteAll.length, minuteLimit: l.GEMINI_RPM_LIMIT, day: this.day.all, dayLimit: l.GEMINI_RPD_LIMIT },
      customers: {
        minute: this.minuteCustomers.length, minuteLimit: l.AI_CUSTOMER_RPM_LIMIT,
        day: this.day.customers, dayLimit: l.AI_CUSTOMER_RPD_LIMIT,
        perUserMinute: l.AI_CUSTOMER_USER_RPM, perUserDay: l.AI_CUSTOMER_USER_RPD,
      },
    };
  }
}
