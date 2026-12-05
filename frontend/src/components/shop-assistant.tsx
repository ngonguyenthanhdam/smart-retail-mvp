'use client';
import { Bot, MessageCircle, RotateCcw, Send, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useAssistantCopy } from '@/i18n/shop-assistant';
import { ApiRequestError, apiRequest } from '@/lib/api';
import { formatQuantity, formatVND } from '@/lib/format';
import { readStore, subscribeShop } from '@/lib/shop';

type Basket = {
  store: { id: string; name: string }; budget: string | null; total: string; remaining: string | null; trimmed: boolean;
  lines: { productId: string; name: string; unit: string | null; quantity: number; unitPrice: string; lineTotal: string }[];
};
type ProductCard = { productId: string; name: string; unit: string | null; offers: { storeId: string; store: string; price: string; regularPrice?: string; available: boolean }[] };
type OrderCard = { id: string; orderNumber: string; store: string; createdAt: string; open: boolean; fulfillment: string; payment: string; receive: string; pay: string; total: string; items: number };
type Reply = {
  reply: string; mode: 'AI' | 'BACKEND'; aiUnavailable?: boolean; notice?: string; basket?: Basket; products?: ProductCard[]; orders?: OrderCard[]; suggestions?: string[];
};
type Entry = { id: number; role: 'user' | 'assistant'; text: string; reply?: Reply };

const MAX = 500;

function Text({ text }: { text: string }) {
  // Plain text only (no HTML); keep line breaks and drop markdown emphasis markers.
  return <>{text.replace(/\*\*/g, '').split('\n').map((line, i) => <p key={i}>{line}</p>)}</>;
}

/** Floating shopping assistant for signed-in CUSTOMER accounts (read-only advice; never edits the cart). */
export function ShopAssistant() {
  const { t, locale } = useAssistantCopy();
  const storeId = useSyncExternalStore(subscribeShop, readStore, () => null);
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [aiReady, setAiReady] = useState<boolean | null>(null);
  const counter = useRef(0);
  const log = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    apiRequest<{ ai: boolean }>('/shop/assistant/status', undefined, 12_000)
      .then((s) => { if (live) setAiReady(s.ai); })
      .catch(() => { if (live) setAiReady(false); });
    field.current?.focus();
    return () => { live = false; };
  }, [open]);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' });
  }, [entries, busy]);

  const ask = async (question: string) => {
    const message = question.trim();
    if (!message || busy) return;
    if (message.length > MAX) return setError(t.tooLong);
    setError('');
    setInput('');
    setEntries((list) => [...list, { id: ++counter.current, role: 'user', text: message }]);
    setBusy(true);
    try {
      const reply = await apiRequest<Reply>('/shop/assistant/messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, storeId: storeId ?? null, locale }),
      }, 45_000);
      // The header shows whether Gemini can be used; answers straight from store data say nothing about it.
      if (reply.mode === 'AI') setAiReady(true);
      else if (reply.aiUnavailable) setAiReady(false);
      setEntries((list) => [...list, { id: ++counter.current, role: 'assistant', text: reply.reply, reply }]);
    } catch (e) {
      setError(e instanceof ApiRequestError && e.message ? e.message : t.error);
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void ask(input);
  };
  const reset = async () => {
    setEntries([]);
    setError('');
    await apiRequest('/shop/assistant/reset', { method: 'POST' }).catch(() => undefined);
  };
  const last = [...entries].reverse().find((e) => e.role === 'assistant')?.reply;
  const chips = last?.suggestions?.length ? last.suggestions : entries.length ? [] : t.defaults;

  if (!open)
    return (
      <button type="button" className="shop-assistant-launcher" onClick={() => setOpen(true)} aria-label={t.open}>
        <MessageCircle size={20} aria-hidden="true" /> <span>{t.open}</span>
      </button>
    );
  return (
    <section className="shop-assistant" role="dialog" aria-label={t.title}>
      <header className="shop-assistant-head">
        <span className="shop-assistant-avatar" aria-hidden="true"><Bot size={18} /></span>
        <div>
          <h2>{t.title}</h2>
          <p className="shop-muted">
            <span className={`shop-assistant-dot${aiReady ? ' is-ready' : ''}`} aria-hidden="true" />
            {aiReady === null ? '…' : aiReady ? t.ready : t.limited}
          </p>
        </div>
        <button type="button" className="icon-button" onClick={() => void reset()} title={t.reset} aria-label={t.reset} disabled={busy}>
          <RotateCcw size={16} />
        </button>
        <button type="button" className="icon-button" onClick={() => setOpen(false)} title={t.close} aria-label={t.close}>
          <X size={18} />
        </button>
      </header>
      <div className="shop-assistant-log" ref={log} aria-live="polite">
        {!entries.length && <div className="shop-assistant-msg is-bot"><p>{t.welcome}</p></div>}
        {entries.map((entry) => (
          <div key={entry.id} className={`shop-assistant-msg ${entry.role === 'user' ? 'is-user' : 'is-bot'}`}>
            {entry.reply?.notice && <p className="shop-assistant-note">{entry.reply.notice}</p>}
            <Text text={entry.text} />
            {entry.reply?.basket && <BasketView basket={entry.reply.basket} />}
            {entry.reply?.products && (
              <ul className="shop-assistant-products">
                {entry.reply.products.map((p) => (
                  <li key={p.productId}>
                    <strong>{p.name}</strong>{p.unit && <span className="shop-muted"> · {p.unit}</span>}
                    <ul>
                      {p.offers.map((o) => (
                        <li key={o.storeId}>
                          <span>{o.store}</span>
                          <span>
                            {o.regularPrice && <s className="shop-muted">{formatVND(o.regularPrice)}</s>} {formatVND(o.price)}
                          </span>
                          <span className={`status-badge ${o.available ? 'pay-paid' : 'order-cancelled'}`}>{o.available ? t.inStock : t.outOfStock}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
            {entry.reply?.orders && (
              <ul className="shop-assistant-orders">
                {entry.reply.orders.map((o) => (
                  <li key={o.id}>
                    <div><strong>{o.orderNumber}</strong> <span className="shop-muted">· {o.store} · {t.items(o.items)}</span></div>
                    <div>{o.fulfillment}</div>
                    <div className="shop-muted">{o.payment} · {o.receive} · {formatVND(o.total)}</div>
                    <Link href={`/account/orders/${o.id}`} className="text-button">{t.viewOrder}</Link>
                  </li>
                ))}
              </ul>
            )}
            {entry.reply && <span className="shop-assistant-source">{entry.reply.mode === 'AI' ? t.fromAi : t.fromStore}</span>}
          </div>
        ))}
        {busy && <p className="shop-assistant-thinking" role="status">{t.thinking}</p>}
      </div>
      {!!chips.length && !busy && (
        <div className="shop-assistant-chips" aria-label={t.suggestions}>
          {chips.slice(0, 5).map((s) => <button type="button" key={s} onClick={() => void ask(s)}>{s}</button>)}
        </div>
      )}
      {error && <p className="shop-assistant-error" role="alert">{error}</p>}
      <form className="shop-assistant-form" onSubmit={submit}>
        <textarea
          ref={field} rows={1} value={input} maxLength={MAX} placeholder={t.placeholder} aria-label={t.placeholder}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(input); } }}
        />
        <button type="submit" className="primary-button" disabled={busy || !input.trim()} aria-label={t.send}><Send size={16} /></button>
      </form>
    </section>
  );
}

function BasketView({ basket }: { basket: Basket }) {
  const { t } = useAssistantCopy();
  return (
    <div className="shop-assistant-basket">
      <strong>{t.basketAt(basket.store.name)}</strong>
      <table>
        <thead><tr><th>{t.product}</th><th>{t.qty}</th><th>{t.unitPrice}</th><th>{t.lineTotal}</th></tr></thead>
        <tbody>
          {basket.lines.map((l) => (
            <tr key={l.productId}>
              <td>{l.name}</td>
              <td>{formatQuantity(String(l.quantity))}{l.unit ? ` ${l.unit}` : ''}</td>
              <td>{formatVND(l.unitPrice)}</td>
              <td>{formatVND(l.lineTotal)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl>
        <div><dt>{t.total}</dt><dd>{formatVND(basket.total)}</dd></div>
        {basket.budget !== null && <div><dt>{t.budget}</dt><dd>{formatVND(basket.budget)}</dd></div>}
        {basket.remaining !== null && <div><dt>{t.remaining}</dt><dd>{formatVND(basket.remaining)}</dd></div>}
      </dl>
      {basket.trimmed && <p className="shop-muted">{t.trimmed}</p>}
      <p className="shop-muted">{t.basketNote}</p>
    </div>
  );
}
