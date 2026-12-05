import type { Request } from 'express';

export const ROLE_CODES = ['ADMIN', 'STORE_MANAGER', 'STAFF', 'CUSTOMER'] as const;
export type RoleCode = (typeof ROLE_CODES)[number];
/** Roles of the internal back office. CUSTOMER is never one of them. */
export const INTERNAL_ROLE_CODES = ['ADMIN', 'STORE_MANAGER', 'STAFF'] as const;
export type InternalRoleCode = (typeof INTERNAL_ROLE_CODES)[number];
/** Purchase cost, margin and COGS are visible to ADMIN and STORE_MANAGER only. */
export function canSeeCost(role: RoleCode): boolean {
  return role === 'ADMIN' || role === 'STORE_MANAGER';
}

export interface AuthenticatedUser {
  id: string;
  username: string;
  email: string;
  fullName: string;
  phone: string | null;
  role: RoleCode;
  locationId: string | null;
  location: { id: string; code: string; name: string } | null;
}

export type AuthenticatedRequest = Request & { user?: AuthenticatedUser };

export function isRoleCode(value: string): value is RoleCode {
  return ROLE_CODES.some((role) => role === value);
}
