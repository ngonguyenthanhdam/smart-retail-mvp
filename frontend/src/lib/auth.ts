import { apiUrl } from './api';

/** Internal back-office roles. */
export type UserRole = 'ADMIN' | 'STORE_MANAGER' | 'STAFF';
/** Every signed-in account; CUSTOMER uses the storefront only. */
export type AccountRole = UserRole | 'CUSTOMER';

export type CurrentUser = {
  id: string;
  username: string;
  email: string;
  fullName: string;
  /** Contact phone (customers); null when the account has none yet. */
  phone?: string | null;
  role: AccountRole;
  locationId: string | null;
  location: { id: string; code: string; name: string } | null;
};

export type LoginCredentials = { identifier: string; password: string };

export class AuthRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code?: string,
    /** Sign-in only: wrong-password attempts left before the account is locked. */
    readonly remainingAttempts?: number,
    /** Sign-in only: seconds until a locked account may try again. */
    readonly retryAfterSeconds?: number,
  ) {
    super('Authentication request failed');
    this.name = 'AuthRequestError';
  }
}


async function authRequest(path: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(`${apiUrl}/auth/${path}`, {
    ...options,
    credentials: 'include',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    // Validation errors carry a machine code (INVALID_PHONE, PASSWORD_MISMATCH, EMAIL_TAKEN…).
    const body: unknown = await response.json().catch(() => null);
    const field = (name: string) => (body && typeof body === 'object' && name in body ? (body as Record<string, unknown>)[name] : undefined);
    const code = typeof field('code') === 'string' ? (field('code') as string) : undefined;
    const count = (name: string) => (typeof field(name) === 'number' ? (field(name) as number) : undefined);
    throw new AuthRequestError(response.status, code, count('remainingAttempts'), count('retryAfterSeconds'));
  }

  return response;
}

export async function fetchCurrentUser(): Promise<CurrentUser> {
  const response = await authRequest('me');
  return response.json();
}

export async function login(credentials: LoginCredentials): Promise<CurrentUser> {
  const response = await authRequest('login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  });
  return response.json();
}

export type RegistrationInput = {
  fullName: string;
  email: string;
  phone: string;
  password: string;
  confirmPassword: string;
};

export async function register(input: RegistrationInput): Promise<CurrentUser> {
  const response = await authRequest('register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return response.json();
}

/** A customer updates their own name and phone. Order contact details are never written here. */
export async function updateProfile(input: { fullName: string; phone: string }): Promise<CurrentUser> {
  const response = await authRequest('me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return response.json();
}

export async function logout(): Promise<void> {
  await authRequest('logout', { method: 'POST' });
}

export async function requestPasswordReset(email: string): Promise<void> {
  await authRequest('forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  await authRequest('reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, newPassword }),
  });
}
