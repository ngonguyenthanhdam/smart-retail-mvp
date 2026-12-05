import type { PrismaService } from '../database/prisma.service';

/**
 * Read-only two-level category choices for the product form (Task 02). Categories themselves are
 * maintained by `npm run catalog:categories`; the retired category management API stays retired.
 */
export async function categoryOptions(db: PrismaService) {
  const rows = await db.category.findMany({
    where: { isActive: true, OR: [{ parentId: null }, { parent: { isActive: true } }] },
    select: { id: true, code: true, name: true, parentId: true },
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
  });
  return { items: rows };
}
