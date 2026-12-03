import { StoreOrdersPage } from '@/components/store-orders-page';
import { getServerMessages } from '@/i18n/server';
export async function generateMetadata() {
  const { vi } = await getServerMessages();
  return { title: vi.sections.orders.label };
}
export default function Page() {
  return <StoreOrdersPage />;
}
