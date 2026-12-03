'use client';
import { useRef, useState, type KeyboardEvent } from 'react';
import { Check, Copy } from 'lucide-react';
import { useMessages } from '@/i18n/provider';

/** Giá trị tham chiếu dài (mã gốc, mã giao dịch): xuống dòng an toàn và có nút sao chép. */
export function CopyValue({ label, value }: { label: string; value: string }) {
  const o = useMessages().vi.operations;
  const [copied, setCopied] = useState(false);
  return (
    <div className="reference-row">
      <dt>{label}</dt>
      <dd>
        <code className="reference-value">{value}</code>
        <button
          type="button"
          className="icon-button reference-copy"
          aria-label={o.copyLabel(label)}
          title={o.copyLabel(label)}
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(
              () => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1600);
              },
              () => setCopied(false),
            );
          }}
        >
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
        </button>
        <span className="sr-only" role="status">
          {copied ? o.copied : ''}
        </span>
      </dd>
    </div>
  );
}

/** Thanh tab có ARIA đầy đủ: mũi tên trái/phải, Home/End chuyển tab. */
export function RecordTabs<K extends string>({
  label,
  idPrefix,
  tabs,
  value,
  onChange,
}: {
  label: string;
  idPrefix: string;
  tabs: { key: K; label: string }[];
  value: K;
  onChange: (key: K) => void;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  function move(event: KeyboardEvent, index: number) {
    const last = tabs.length - 1;
    const target =
      event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
      : event.key === 'Home' ? 0
      : event.key === 'End' ? last
      : -1;
    if (target < 0) return;
    event.preventDefault();
    onChange(tabs[target]!.key);
    refs.current[target]?.focus();
  }
  return (
    <div className="record-tabs" role="tablist" aria-label={label}>
      {tabs.map((tab, index) => (
        <button
          key={tab.key}
          ref={(node) => {
            refs.current[index] = node;
          }}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${tab.key}`}
          aria-controls={`${idPrefix}-panel-${tab.key}`}
          aria-selected={value === tab.key}
          tabIndex={value === tab.key ? 0 : -1}
          onClick={() => onChange(tab.key)}
          onKeyDown={(event) => move(event, index)}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
