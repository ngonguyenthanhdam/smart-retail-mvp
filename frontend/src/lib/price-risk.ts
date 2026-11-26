export function grossDifference(selling: string | number | null | undefined,
  cost: string | number | null | undefined, purchaseRatio: string | number = 1) {
  if (selling == null || selling === '' || cost == null || cost === '') return null;
  const price = Number(selling), amount = Number(cost), ratio = Number(purchaseRatio);
  if (![price, amount, ratio].every(Number.isFinite) || price < 0 || amount < 0 || ratio <= 0) return null;
  return { sellingPrice: price, baseCost: amount / ratio, difference: price - amount / ratio };
}
export type PriceReference = {
  sellingPrice: string | null;
  baseCost: string | null;
  suggestedUnitCost: string | null;
  priceSource: { scope: string; location: { name: string } | null; date: string } | null;
};
