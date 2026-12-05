import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { StatusTone } from '@/lib/presentation-status';
import styles from './summary.module.css';

/** Presentation only: callers supply the existing formatted value and status. */
export function MetricCard({
  label,
  value,
  hint,
  note,
  icon: Icon,
  tone = 'neutral',
  badge,
  muted = false,
}: {
  label: string;
  value: ReactNode;
  /** Short definition shown as a tooltip on the label (kept out of the card body). */
  hint?: string;
  /** Visible note, only for information needed to read the value correctly. */
  note?: string;
  icon: LucideIcon;
  tone?: StatusTone;
  badge?: ReactNode;
  muted?: boolean;
}) {
  return (
    <section className={`${styles.metricCard}${muted ? ` ${styles.mutedCard}` : ''}`}>
      <div className={styles.metricHeading}>
        <span className={styles.iconTile}>
          <Icon size={21} strokeWidth={1.8} aria-hidden="true" />
        </span>
        <h2 title={hint}>{label}</h2>
      </div>
      <p className={styles.metricValue} data-status-tone={tone}>
        {value}
      </p>
      {(note || badge) && (
        <div className={styles.metricFoot}>
          {note && <span>{note}</span>}
          {badge}
        </div>
      )}
    </section>
  );
}
