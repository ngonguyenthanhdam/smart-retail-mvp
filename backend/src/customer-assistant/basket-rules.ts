import { Prisma } from '../../generated/prisma/client';
import type { CatalogProduct, Store } from './customer-data';
import type { Need } from './customer-intent';

/**
 * Rule-based budget basket (Task 03): works without Gemini. Products are grouped into simple roles by
 * category code (Task 02 categories) or by words of the name; one store is chosen; quantities are whole,
 * within what can be bought, and the total never exceeds the budget. The service re-verifies the result.
 */
type Role = { key: string; codes: string[]; words: RegExp; cap: number };
const BREAKFAST: Role[] = [
  { key: 'main', codes: ['DM09', 'DM08'], words: /\b(banh mi|banh bao|xoi|trung|mi an lien|ngu coc|banh)\b/, cap: 3 },
  { key: 'drink', codes: ['DM02-02', 'DM02'], words: /\b(sua|sua tuoi|ca phe|tra|nuoc cam)\b/, cap: 3 },
  { key: 'fruit', codes: ['DM04'], words: /\b(chuoi|tao|cam|xoai|nho|le)\b/, cap: 2 },
];
const MEAL: Role[] = [
  { key: 'protein', codes: ['DM01', 'DM07', 'DM08'], words: /\b(thit|ga|heo|bo|ca phi le|ca hoi|tom|muc|trung)\b/, cap: 2 },
  { key: 'veg', codes: ['DM03'], words: /\b(rau|ca chua|ca rot|khoai|bap cai|cai|hanh)\b/, cap: 3 },
  { key: 'staple', codes: ['DM05'], words: /\b(gao|mi|bun|mien|nui|dau)\b/, cap: 2 },
  { key: 'fruit', codes: ['DM04'], words: /\b(chuoi|tao|cam|xoai|nho|le)\b/, cap: 2 },
];
const ROLES: Record<Need, Role[]> = {
  BREAKFAST, LUNCH: MEAL, DINNER: MEAL, FOOD: BREAKFAST,
  DRINK: [{ key: 'drink', codes: ['DM02'], words: /\b(nuoc|sua|tra|ca phe|soda)\b/, cap: 4 }],
  HOUSEHOLD: [{ key: 'home', codes: ['DM06'], words: /\b(nuoc rua|rua chen|khan giay|giay|xa phong|bot giat|nuoc giat)\b/, cap: 3 }],
};
/** Never suggested for a meal or a drink (cleaning products, cooking oil on its own). */
const NOT_FOOD = /\b(rua|giat|lau|xa phong|khan giay|giay ve sinh)\b/;

/** Catalog group codes of Task 02 (DM01…DM09 and their children); older groups such as FC-GOODS are not one of them. */
const groupCodes = (p: CatalogProduct) => p.categories.filter((c) => /^DM\d/.test(c));

function fits(p: CatalogProduct, role: Role, need: Need) {
  if (need !== 'HOUSEHOLD' && (p.categories.includes('DM06') || NOT_FOOD.test(p.folded))) return false;
  // A product in a catalog group is judged by its group only; name words are the fallback for items
  // without a group (or still in an older catch-all group that says nothing about the need).
  const codes = groupCodes(p);
  if (codes.length) return codes.some((c) => role.codes.includes(c));
  return role.words.test(p.folded);
}

/** Typical item of the role first (milk for a breakfast drink, not the cheapest water), then price. */
const typical = (p: CatalogProduct, role: Role) => (groupCodes(p).includes(role.codes[0]!) || role.words.test(p.folded) ? 0 : 1);

const GENERIC_WORDS = new Set(['ml', 'lit', 'kg', 'gram', 'lon', 'chai', 'hop', 'goi', 'tui', 'vi', 'thung', 'bich', 'nuoc', 'loai', 'co', 'ga', 'qa']);
const words = (p: CatalogProduct) => p.folded.split(/[^a-z0-9]+/).filter((w) => w.length >= 2 && !GENERIC_WORDS.has(w) && !/^\d/.test(w));

/**
 * Products similar to the given ones: same specific group first, then same parent group or a shared name word.
 * A group that holds most of the catalog (one catch-all group) says nothing about similarity, and food
 * is never "replaced" by a cleaning product or the other way round.
 */
export function similarProducts(base: CatalogProduct[], catalog: CatalogProduct[]) {
  const asked = new Set(base.map((p) => p.productId));
  const size = new Map<string, number>();
  for (const p of catalog) for (const c of p.categories) size.set(c, (size.get(c) ?? 0) + 1);
  const informative = (c: string) => (size.get(c) ?? 0) <= Math.max(3, catalog.length * 0.4);
  const leaf = new Set(base.map((p) => p.categories[0]).filter((c): c is string => !!c && informative(c)));
  const parents = new Set(base.flatMap((p) => p.categories.slice(1)).filter(informative));
  const baseWords = new Set(base.flatMap(words));
  const cleaning = (p: CatalogProduct) => p.categories.includes('DM06') || NOT_FOOD.test(p.folded);
  const kind = base.some(cleaning);
  const scored = catalog.filter((p) => !asked.has(p.productId) && cleaning(p) === kind).map((p) => ({ p,
    score: (p.categories[0] && leaf.has(p.categories[0]) ? 3 : 0) + (p.categories.some((c) => parents.has(c)) ? 1 : 0)
      + (words(p).some((w) => baseWords.has(w)) ? 2 : 0) })).filter((x) => x.score > 0);
  const top = Math.max(0, ...scored.map((x) => x.score));
  // Keep the closest matches; a parent-group-only match is used when nothing closer exists.
  return scored.filter((x) => x.score >= Math.min(top, 2)).sort((a, b) => b.score - a.score).map((x) => x.p);
}

export type Plan = { store: Store; lines: { product: CatalogProduct; quantity: number }[]; roles: number; covered: number };

function planAt(store: Store, catalog: CatalogProduct[], roles: Role[], need: Need, budget: number): Plan {
  const offer = (p: CatalogProduct) => p.offers.find((o) => o.storeId === store.id && o.available && o.max.greaterThanOrEqualTo(1));
  const lines: { product: CatalogProduct; price: Prisma.Decimal; quantity: number; cap: number }[] = [];
  let left = new Prisma.Decimal(budget);
  // One product per role: a typical item for the role first, then the cheapest that still fits (ties: discounted first, then name).
  for (const role of roles) {
    const options = catalog
      .filter((p) => !lines.some((l) => l.product === p) && fits(p, role, need) && offer(p) && offer(p)!.price.lte(left))
      .sort((a, b) => typical(a, role) - typical(b, role) || offer(a)!.price.comparedTo(offer(b)!.price) || Number(!!offer(b)!.regular) - Number(!!offer(a)!.regular) || a.name.localeCompare(b.name, 'vi'));
    const pick = options[0];
    if (!pick) continue;
    const o = offer(pick)!;
    lines.push({ product: pick, price: o.price, quantity: 1, cap: Math.min(role.cap, Math.floor(Number(o.max)), 10) });
    left = left.sub(o.price);
  }
  // Use more of the budget with whole extra units, round-robin, never above stock or a sensible cap.
  for (let changed = true; changed;) {
    changed = false;
    for (const line of lines) if (line.quantity < line.cap && line.price.lte(left)) { line.quantity++; left = left.sub(line.price); changed = true; }
  }
  return { store, lines: lines.map(({ product, quantity }) => ({ product, quantity })), roles: roles.length, covered: lines.length };
}

/** Best plan: most roles covered, then the customer's store, then the closest to the budget. */
export function planBasket(catalog: CatalogProduct[], stores: Store[], selected: Store | null, need: Need | null, budget: number) {
  const roles = ROLES[need ?? 'FOOD'];
  const ordered = selected ? [selected, ...stores.filter((s) => s.id !== selected.id)] : stores;
  const spent = (p: Plan) => p.lines.reduce((sum, l) => sum + Number(l.product.offers.find((o) => o.storeId === p.store.id)!.price) * l.quantity, 0);
  let best: Plan | null = null;
  for (const store of ordered) {
    const plan = planAt(store, catalog, roles, need ?? 'FOOD', budget);
    if (!plan.lines.length) continue;
    if (!best || plan.covered > best.covered || (plan.covered === best.covered && best.store.id !== selected?.id && spent(plan) > spent(best))) best = plan;
  }
  return best;
}

/** Cheapest product for this need that can be bought anywhere (used to explain an impossible budget). */
export function cheapestFor(catalog: CatalogProduct[], need: Need | null) {
  const roles = ROLES[need ?? 'FOOD'];
  let min: { product: CatalogProduct; price: Prisma.Decimal; store: string } | null = null;
  for (const p of catalog) if (roles.some((r) => fits(p, r, need ?? 'FOOD')))
    for (const o of p.offers) if (o.available && (!min || o.price.lessThan(min.price))) min = { product: p, price: o.price, store: o.storeName };
  return min;
}
