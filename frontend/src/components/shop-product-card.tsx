'use client';
import {
  Apple, Beef, Carrot, Croissant, CupSoda, Egg, Fish, Flame, LayoutGrid, Milk, Minus, Package, Plus, ShoppingBasket, ShoppingCart, Soup,
  SprayCan, Wheat, type LucideIcon,
} from 'lucide-react';
import { ProductImage } from '@/components/product-image';
import type { ShopCopy } from '@/i18n/shop';
import { formatQuantity, formatVND } from '@/lib/format';
import { compareDecimal, type ShopProduct } from '@/lib/shop';

/** Amount in large type with a smaller currency suffix ("15.000" + "VND"). */
export function Money({ value, className = '', label }: { value: string; className?: string; label?: string }) {
  const text = formatVND(value);
  const cut = text.lastIndexOf(' ');
  return (
    <strong className={`shop-money ${className}`.trim()} aria-label={label ? `${label} ${text}` : undefined}>
      {cut > 0 ? <>{text.slice(0, cut)}<small>{text.slice(cut + 1)}</small></> : text}
    </strong>
  );
}

const plain = (value: string) => value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
// Icons follow the category name (Vietnamese or English); unknown names get a neutral basket.
const ICONS: [RegExp, LucideIcon][] = [
  [/\b(banh|bread|bakery|cake)\b/, Croissant],
  [/\b(do uong|nuoc|ca phe|tra|drink|beverage|juice|soda|coffee|tea)\b/, CupSoda],
  [/\b(sua|milk|dairy|yogurt)\b/, Milk],
  [/\b(rau|cu|vegetable|veggie)\b/, Carrot],
  [/\b(trai cay|hoa qua|fruit)\b/, Apple],
  [/\b(trung|egg)\b/, Egg],
  [/\b(thit|meat|beef|pork|chicken)\b/, Beef],
  [/\b(hai san|thuy san|ca tuoi|ca bien|seafood|fish)\b/, Fish],
  [/\b(mi|pho|bun|noodle|instant)\b/, Soup],
  [/\b(gia dung|ve sinh|household|cleaning|tay rua)\b/, SprayCan],
  [/\b(dong hop|canned|can)\b/, Package],
  [/\b(kho|gao|ngu coc|dry|rice|grain|flour)\b/, Wheat],
];
export function CategoryIcon({ name }: { name: string | null }) {
  const Icon = name === null ? LayoutGrid : ICONS.find(([pattern]) => pattern.test(plain(name)))?.[1] ?? ShoppingBasket;
  return <span className="shop-chip-icon" aria-hidden="true"><Icon size={18} /></span>;
}

type Status = { kind: 'out' | 'full' | 'cart' | 'sale' | 'ok'; text: string };

/**
 * Product card. Every block has a fixed height (2-line name, unit, reserved old-price line, price, status)
 * and the action sits at the bottom, so cards in a row line up whatever their content.
 */
export function ProductCard({ product: p, quantity, onAdd, t }: {
  product: ShopProduct; quantity: string; onAdd: (product: ShopProduct, delta: number) => void; t: ShopCopy;
}) {
  const inCart = compareDecimal(quantity, '0') > 0;
  const full = compareDecimal(quantity, p.maxQuantity) >= 0;
  const ends = p.promotion?.endsAt ? new Date(p.promotion.endsAt) : null;
  const until = ends && !Number.isNaN(ends.getTime())
    ? `${String(ends.getDate()).padStart(2, '0')}/${String(ends.getMonth() + 1).padStart(2, '0')}`
    : null;
  const status: Status = !p.available ? { kind: 'out', text: t.outOfStock }
    : full && inCart ? { kind: 'full', text: t.maxShort }
      : inCart ? { kind: 'cart', text: t.inCart(formatQuantity(quantity)) }
        : until ? { kind: 'sale', text: t.saleUntil(until) }
          : { kind: 'ok', text: t.inStock };
  return (
    <li className={`shop-card${p.available ? '' : ' is-out'}`}>
      <div className="shop-card-media">
        <ProductImage name={p.name} imageKey={p.imageKey} imagePath={p.imagePath} />
        {(p.bestSellerRank || p.promotion) && (
          <div className="shop-badges">
            {p.promotion && <span className="shop-badge shop-badge-sale">{t.off(p.promotion.percentOff)}</span>}
            {p.bestSellerRank && <span className="shop-badge shop-badge-best"><Flame size={12} aria-hidden="true" />{t.bestSeller}</span>}
          </div>
        )}
      </div>
      <div className="shop-card-body">
        <h3 className="shop-card-name" title={p.name}>{p.name}</h3>
        <p className="shop-card-unit">{p.unit.name ? t.unit(p.unit.name) : ' '}</p>
        <div className="shop-card-price">
          <p className="shop-card-was">
            {p.promotion
              ? <s className="shop-regular-price" aria-label={`${t.regularPrice} ${formatVND(p.promotion.regularPrice)}`}>{formatVND(p.promotion.regularPrice)}</s>
              : <span aria-hidden="true">{' '}</span>}
          </p>
          <p className="shop-card-now">
            <Money value={p.price} className={p.promotion ? 'shop-sale-price' : ''} label={p.promotion ? t.salePrice : undefined} />
          </p>
        </div>
        <p className={`shop-card-status is-${status.kind}`}>{status.text}</p>
        <div className="shop-card-action">
          {!p.available ? (
            <button type="button" className="shop-add" disabled>{t.soldOut}</button>
          ) : inCart ? (
            <div className="shop-stepper" role="group" aria-label={`${t.quantity}: ${p.name}`}>
              <button type="button" aria-label={t.decrease} onClick={() => onAdd(p, -1)}><Minus size={18} /></button>
              <span aria-live="polite">{formatQuantity(quantity)}</span>
              <button type="button" className="is-plus" aria-label={t.add} disabled={full} onClick={() => onAdd(p, 1)}><Plus size={18} /></button>
            </div>
          ) : (
            <button type="button" className="shop-add" onClick={() => onAdd(p, 1)}>
              <ShoppingCart size={17} aria-hidden="true" /> {t.addToCart}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}
