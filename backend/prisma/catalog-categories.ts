import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client';

/**
 * Task 02 — simple two-level product categories and classification of existing products.
 * Idempotent and conservative:
 *  - categories are created by code when missing (an existing code is reused, never renamed);
 *  - only products that are uncategorized or still in the legacy single group (FC-GOODS) are
 *    classified, by whole words of their name; products that match no rule stay as they are;
 *  - only products.category_id changes: no SKU, id, price, stock, image or sale row is touched;
 *  - the legacy group is deactivated (not deleted) once it holds no product.
 * Dry run by default; pass --apply to write. Usage: npm run catalog:categories [-- --apply]
 */
export const CATEGORY_TREE: { code: string; name: string; children?: { code: string; name: string }[] }[] = [
  { code: 'DM01', name: 'Thịt', children: [
    { code: 'DM01-01', name: 'Gà' }, { code: 'DM01-02', name: 'Heo' }, { code: 'DM01-03', name: 'Bò' }] },
  { code: 'DM02', name: 'Đồ uống', children: [{ code: 'DM02-01', name: 'Nước' }, { code: 'DM02-02', name: 'Sữa' }] },
  { code: 'DM03', name: 'Rau củ' },
  { code: 'DM04', name: 'Trái cây' },
  { code: 'DM05', name: 'Thực phẩm khô' },
  { code: 'DM06', name: 'Đồ gia dụng' },
  // Needed by the products actually sold (fish, eggs, bread).
  { code: 'DM07', name: 'Hải sản' },
  { code: 'DM08', name: 'Trứng' },
  { code: 'DM09', name: 'Bánh mì & bánh' },
];
export const LEGACY_GROUP = 'FC-GOODS';

/** First matching rule wins; phrases match whole words of the lower-cased product name. */
export const RULES: [string, string[]][] = [
  ['DM06', ['nước rửa', 'rửa chén', 'khăn giấy', 'giấy vệ sinh', 'xà phòng', 'bột giặt', 'nước giặt', 'nước lau']],
  ['DM01-01', ['thịt gà', 'gà', 'cánh gà', 'đùi gà']],
  ['DM01-02', ['thịt heo', 'heo', 'thịt lợn', 'lợn', 'sườn']],
  ['DM01-03', ['thịt bò', 'bò']],
  ['DM07', ['cá', 'tôm', 'mực', 'cua', 'nghêu', 'hải sản']],
  ['DM02-02', ['sữa', 'sữa chua']],
  ['DM02', ['cà phê', 'trà']],
  ['DM02-01', ['nước', 'soda', 'nước ngọt', 'nước khoáng']],
  ['DM08', ['trứng']],
  ['DM09', ['bánh mì', 'bánh']],
  ['DM04', ['chuối', 'táo', 'cam', 'xoài', 'nho', 'dưa hấu', 'lê', 'ổi', 'thanh long']],
  ['DM03', ['cà chua', 'cà rốt', 'khoai tây', 'khoai', 'rau', 'bắp cải', 'hành', 'cải']],
  ['DM05', ['gạo', 'mì', 'mì ăn liền', 'đậu', 'dầu ăn', 'bún', 'miến', 'nui', 'đường', 'muối']],
];

export function classify(name: string): string | null {
  const text = ` ${name.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
  for (const [code, phrases] of RULES) if (phrases.some((phrase) => text.includes(` ${phrase} `))) return code;
  return null;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL!, options: '-c timezone=UTC' }) });
  try {
    const report = await prisma.$transaction(async (tx) => {
      const created: string[] = [];
      const ids = new Map<string, string>();
      const ensure = async (code: string, name: string, parentId: string | null) => {
        const existing = await tx.category.findUnique({ where: { code } });
        if (existing) { ids.set(code, existing.id); return; }
        const id = randomUUID();
        if (apply) await tx.category.create({ data: { id, code, name, parentId, isActive: true, createdAt: new Date() } });
        ids.set(code, id); created.push(`${code} ${name}`);
      };
      for (const top of CATEGORY_TREE) {
        await ensure(top.code, top.name, null);
        for (const child of top.children ?? []) await ensure(child.code, child.name, ids.get(top.code)!);
      }
      const legacy = await tx.category.findUnique({ where: { code: LEGACY_GROUP } });
      const products = await tx.product.findMany({
        where: { deletedAt: null, OR: [{ categoryId: null }, ...(legacy ? [{ categoryId: legacy.id }] : [])] },
        select: { id: true, sku: true, name: true }, orderBy: { sku: 'asc' },
      });
      const moved: string[] = [], unmatched: string[] = [];
      for (const product of products) {
        const code = classify(product.name);
        if (!code) { unmatched.push(`${product.sku} ${product.name}`); continue; }
        if (apply) await tx.product.update({ where: { id: product.id }, data: { categoryId: ids.get(code)! } });
        moved.push(`${product.sku} ${product.name} -> ${code}`);
      }
      let legacyDeactivated = false;
      if (legacy && legacy.isActive && apply && !(await tx.product.count({ where: { categoryId: legacy.id } }))) {
        await tx.category.update({ where: { id: legacy.id }, data: { isActive: false } });
        legacyDeactivated = true;
      }
      return { apply, created, moved, unmatched, legacyDeactivated };
    }, { isolationLevel: 'Serializable', timeout: 30_000 });
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
