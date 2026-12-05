import {
  BadgePercent,
  BarChart3,
  BrainCircuit,
  Bell,
  Boxes,
  CircleDollarSign,
  ClipboardList,
  LayoutDashboard,
  Package,
  ReceiptText,
  ShoppingBag,
  RefreshCw,
  Store,
  Users,
} from 'lucide-react';

import type { AccountRole } from '@/lib/auth';

export const navigation = [
  { id: 'dashboard', group: 'overview', icon: LayoutDashboard },
  { id: 'stores', group: 'operations', icon: Store },
  { id: 'users', group: 'operations', icon: Users },
  { id: 'products', group: 'operations', icon: Package },
  { id: 'inventory', group: 'operations', icon: Boxes },
  { id: 'purchases', group: 'operations', icon: ClipboardList },
  { id: 'sales', group: 'operations', icon: ReceiptText },
  { id: 'orders', group: 'operations', icon: ShoppingBag },
  { id: 'promotions', group: 'operations', icon: BadgePercent },
  { id: 'expenses', group: 'operations', icon: CircleDollarSign },
  { id: 'forecasts', group: 'planning', icon: BarChart3 },
  { id: 'ai-center', group: 'planning', icon: BrainCircuit },
  { id: 'replenishment', group: 'planning', icon: RefreshCw },
  { id: 'alerts', group: 'planning', icon: Bell },
] as const;

export type SectionId = (typeof navigation)[number]['id'];
export type NavigationGroup = (typeof navigation)[number]['group'];

export const navigationGroups: readonly NavigationGroup[] = ['overview', 'operations', 'planning'];

export function findSection(value: string) {
  return navigation.find((section) => section.id === value);
}

export function canAccessSection(role: AccountRole, section: SectionId): boolean {
  if (role === 'CUSTOMER') return false;
  // Store promotions belong to the store manager only (not ADMIN, not STAFF); the API enforces it too.
  if (section === 'promotions') return role === 'STORE_MANAGER';
  if (role === 'ADMIN') return true;
  if (role === 'STORE_MANAGER')
    return section !== 'stores' && section !== 'users';
  return (
    role === 'STAFF' && (section === 'products' || section === 'inventory' || section === 'sales' || section === 'orders')
  );
}

export function defaultRoute(role: AccountRole): string {
  return role === 'CUSTOMER' ? '/shop' : role === 'STAFF' ? '/sales' : '/dashboard';
}

export {
  CUSTOMER_PATHS,
  PUBLIC_SHOP_PATHS,
  isCustomerPath,
  isPublicShopPath,
  safeNext,
  storefrontFitsRole,
} from '@/lib/shop-routes';
