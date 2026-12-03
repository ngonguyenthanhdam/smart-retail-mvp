export type Dashboard = {
  from: string;
  to: string;
  locationId: string | null;
  paymentMethod?: 'CASH' | 'ZALOPAY' | null;
  scope?: { revenue: string; sandboxWallet: string; expenses: 'PERIOD' | 'PERIOD_ALL_METHODS' };
  metrics: {
    revenue: string;
    cogs: string;
    expenses: string;
    grossProfit: string;
    /** null when a payment-method filter is applied: expenses are not attributed to methods. */
    estimatedOperatingProfit: string | null;
    invoices: number;
    quantity: string;
  };
  trend: { date: string; revenue: string }[];
  topProducts: { id: string; sku: string; name: string; quantity: string; unit: string | null }[];
  storeComparison?: {
    id: string;
    code: string;
    name: string;
    revenue: string;
    quantity: string;
    grossProfit: string;
  }[];
  inventory: {
    asOf: string;
    quantity: string;
    value: string;
    activeProducts: number;
    lowStockPairs: number;
    blockedLots: number;
    blockedQuantity: string;
  };
};

export function displayReportDate(value: string) {
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}
