import { PromotionsPage } from '@/components/promotions-page';
import { getServerMessages } from '@/i18n/server';
export async function generateMetadata() {
  const { vi } = await getServerMessages();
  return { title: vi.sections.promotions.label };
}
export default function Page() {
  return <PromotionsPage />;
}
