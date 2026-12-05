'use client';
import { useDynamic } from '@/i18n/dynamic';
import { useScreen } from '@/i18n/provider';
import { useEffect, useId, useRef, useState } from 'react';
import type { ForecastDetail } from '@/lib/forecasts';
import { formatForecastDailyQuantity, isForecastValue } from '@/lib/forecast-format';
import { useFormatters } from '@/i18n/formatters';
import type { DisplayUnit } from '@/lib/format';
import { displayReportDate } from './dashboard/types';

export function DemandChart({
  series,
  name,
  unit,
}: {
  series: NonNullable<ForecastDetail['dailySeries']>[number];
  name: string;
  unit?: DisplayUnit | null;
}) {
  const { unitLabel } = useFormatters();
  const displayQuantity = (value: number) =>
    `${formatForecastDailyQuantity(value)} ${unitLabel(unit)}`;
  const dynamic = useDynamic();
  const { t } = usePageCopy();
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [selected, setSelected] = useState<number | null>(null);
  const sliderId = useId();
  useEffect(() => {
    if (!container.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.max(260, Math.floor(entry.contentRect.width))),
    );
    observer.observe(container.current);
    return () => observer.disconnect();
  }, []);
  const historical = series.history ?? [];
  const all = [...historical, ...series.daily];
  const max = Math.max(
    1,
    ...all.filter((point) => isForecastValue(point.quantity)).map((point) => point.quantity),
  );
  const left = 46;
  const right = width - 16;
  const x = (index: number) =>
    all.length === 1
      ? (left + right) / 2
      : left + (index * (right - left)) / Math.max(1, all.length - 1);
  // Plot area 35–220 px (taller than before); values are drawn exactly, never smoothed.
  const y = (value: number) => 220 - (value * 185) / max;
  const path = (rows: typeof all, offset = 0) => {
    let connected = false;
    return rows
      .map((point, index) => {
        if (!isForecastValue(point.quantity)) {
          connected = false;
          return '';
        }
        const command = connected ? 'L' : 'M';
        connected = true;
        return `${command}${x(index + offset)},${y(point.quantity)}`;
      })
      .join(' ');
  };
  const activeIndex = Math.max(0, Math.min(selected ?? historical.length, all.length - 1));
  const active = all[activeIndex];
  const activeKind = activeIndex < historical.length ? t.sold : t.expected;
  // Boundary between recorded history and the forecast (exists only when both are present).
  const boundary =
    historical.length && series.daily.length ? (x(historical.length - 1) + x(historical.length)) / 2 : null;
  const tickCount = Math.min(all.length, width < 480 ? 3 : 5);
  const ticks = [
    ...new Set(
      Array.from({ length: tickCount }, (_, i) =>
        tickCount === 1 ? 0 : Math.round((i * (all.length - 1)) / (tickCount - 1)),
      ),
    ),
  ];
  const shortDate = (value: string) => displayReportDate(value.slice(0, 10)).slice(0, 5);
  const displayDate = (value: string) => displayReportDate(value.slice(0, 10));
  return (
    <div className="demand-chart">
      <div className="chart-legend">
        <span>
          <i aria-hidden="true" />
          {t.sold}
        </span>
        <span>
          <i aria-hidden="true" />
          {t.expected}
        </span>
        <small>
          {name} · {unitLabel(unit)} {t.daily}
        </small>
      </div>
      <div className="demand-chart-readout">
        <output htmlFor={sliderId}>
          {active
            ? `${displayDate(active.date)} · ${activeKind}: ${displayQuantity(active.quantity)}`
            : t.noDataPointsYet}
        </output>
      </div>
      <div ref={container} className="demand-chart-canvas">
        <svg
          viewBox={`0 0 ${width} 260`}
          role="img"
          aria-label={dynamic.dailyHistory(name)}
          onPointerMove={(event) => {
            const bounds = event.currentTarget.getBoundingClientRect();
            const position = ((event.clientX - bounds.left) * width) / bounds.width;
            setSelected(
              Math.max(
                0,
                Math.min(
                  all.length - 1,
                  Math.round(((position - left) / (right - left)) * (all.length - 1)),
                ),
              ),
            );
          }}
        >
          <title>
            {t.salesQuantityFor} {name}
          </title>
          <desc>{t.solidLineSoldDashedLineExpectedDetailed}</desc>
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => (
            <g key={ratio}>
              <line
                x1={left}
                x2={right}
                y1={y(max * ratio)}
                y2={y(max * ratio)}
                stroke={ratio === 0 ? 'var(--ds-control-border)' : 'var(--ds-border)'}
              />
              <text x={left - 8} y={y(max * ratio) + 4} textAnchor="end">
                {formatForecastDailyQuantity(max * ratio)}
              </text>
            </g>
          ))}
          {boundary !== null && (
            <g className="demand-chart-boundary">
              <line x1={boundary} x2={boundary} y1="30" y2="220" />
              <text x={boundary + 6} y="28">
                {t.expected}
              </text>
            </g>
          )}
          <path d={path(historical)} fill="none" stroke="var(--rs-green-700)" strokeWidth="2.75" strokeLinejoin="round" />
          <path
            d={path(series.daily, historical.length)}
            fill="none"
            stroke="var(--ds-warning)"
            strokeWidth="2.75"
            strokeDasharray="7 5"
            strokeLinejoin="round"
          />
          {active && isForecastValue(active.quantity) && (
            <g>
              <line
                x1={x(activeIndex)}
                x2={x(activeIndex)}
                y1="30"
                y2="220"
                stroke="var(--ds-control-border)"
                strokeDasharray="3 4"
              />
              <circle
                cx={x(activeIndex)}
                cy={y(active.quantity)}
                r="5"
                stroke="var(--ds-surface)"
                strokeWidth="2"
                fill={activeIndex < historical.length ? 'var(--rs-green-700)' : 'var(--ds-warning)'}
              />
            </g>
          )}
          {ticks.map((index, i) => (
            <text
              key={index}
              x={x(index)}
              y="248"
              textAnchor={ticks.length === 1 ? 'middle' : i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'}
            >
              {shortDate(all[index].date)}
            </text>
          ))}
        </svg>
      </div>
      {all.length > 1 && (
        <>
          <label className="sr-only" htmlFor={sliderId}>
            {t.viewDailySalesQuantity}
          </label>
          <input
            className="demand-chart-slider"
            id={sliderId}
            type="range"
            min={0}
            max={all.length - 1}
            value={activeIndex}
            aria-valuetext={
              active
                ? `${displayDate(active.date)} · ${activeKind}: ${displayQuantity(active.quantity)}`
                : undefined
            }
            onChange={(event) => setSelected(Number(event.target.value))}
          />
        </>
      )}
      <details className="demand-chart-data">
        <summary>{t.viewDailyFigures}</summary>
        <div
          className="admin-table-scroll"
          role="region"
          aria-label={t.dailySalesQuantityAndForecast}
          tabIndex={0}
        >
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">{t.date}</th>
                <th scope="col">{t.dataType}</th>
                <th scope="col" className="numeric-cell">
                  {t.quantity}
                </th>
              </tr>
            </thead>
            <tbody>
              {all.map((point, index) => (
                <tr key={`${point.date}-${index}`}>
                  <th scope="row">{point.date}</th>
                  <td>{index < historical.length ? t.sold : t.expected}</td>
                  <td className="numeric-cell">{displayQuantity(point.quantity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

function usePageCopy() {
  const t = useScreen('demand_chart');

  return { t };
}
