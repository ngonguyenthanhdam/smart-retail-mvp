import { AiCenterPage } from '@/components/ai-center/ai-center-page';
import { getServerMessages } from '@/i18n/server';

export async function generateMetadata() {
  const { vi } = await getServerMessages();
  return { title: vi.sections['ai-center'].label };
}
export default function Page() {
  return <AiCenterPage />;
}
