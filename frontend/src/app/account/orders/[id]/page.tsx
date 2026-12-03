import { Suspense } from 'react';
import { CustomerOrderPage } from '@/components/customer-orders';
export const metadata = { title: 'Order' };
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense>
      <CustomerOrderPage id={id} />
    </Suspense>
  );
}
