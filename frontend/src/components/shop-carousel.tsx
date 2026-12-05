'use client';
import { ChevronLeft, ChevronRight, Pause, Play } from 'lucide-react';
import Image from 'next/image';
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';
import { useShopCopy } from '@/i18n/shop';

// Advertising images only: they never change a price or a promotion.
const SLIDES = ['/assets/banners/christmas-1.webp', '/assets/banners/christmas-2.webp', '/assets/banners/christmas-3.webp'];
const DELAY = 5000;

const motionQuery = '(prefers-reduced-motion: reduce)';
function subscribeMotion(listener: () => void) {
  const media = window.matchMedia(motionQuery);
  media.addEventListener('change', listener);
  return () => media.removeEventListener('change', listener);
}

/** Banner carousel: changes every 5 seconds, pauses on hover/focus or with its pause button; arrows, dots and swipe. */
export function ShopCarousel({ target }: { target: string }) {
  const { t } = useShopCopy();
  const [index, setIndex] = useState(0);
  const [stopped, setStopped] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const reduced = useSyncExternalStore(subscribeMotion, () => window.matchMedia(motionQuery).matches, () => false);
  const touch = useRef<number | null>(null);
  const count = SLIDES.length;
  // Reduced motion keeps the 5-second rotation (with a pause button) but drops the sliding animation (see CSS).
  const running = !stopped && !hovered && !focused;
  const go = (next: number) => setIndex((next + count) % count);

  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setIndex((i) => (i + 1) % count), DELAY);
    return () => window.clearTimeout(timer);
  }, [running, index, count]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowLeft') { event.preventDefault(); go(index - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); go(index + 1); }
  };
  const open = (event: MouseEvent) => {
    const section = document.getElementById(target);
    if (!section) return;
    event.preventDefault();
    section.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  };

  return (
    <section className="shop-carousel" aria-roledescription="carousel" aria-label={t.banners}
      onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false); }}
      onKeyDown={onKeyDown}
      onTouchStart={(e) => { touch.current = e.touches[0]?.clientX ?? null; }}
      onTouchEnd={(e) => {
        const start = touch.current; touch.current = null;
        const end = e.changedTouches[0]?.clientX;
        if (start !== null && end !== undefined && Math.abs(end - start) > 40) go(index + (end < start ? 1 : -1));
      }}>
      <div className="shop-carousel-frame">
        <div className="shop-carousel-viewport" aria-live={running ? 'off' : 'polite'}>
          <div className="shop-carousel-track" style={{ transform: `translateX(-${index * 100}%)` }}>
            {SLIDES.map((src, i) => (
              <a key={src} href={`#${target}`} className="shop-slide" role="group" aria-roledescription="slide"
                aria-label={`${t.goToSlide(i + 1, count)}: ${t.bannerAlt[i]}`} aria-hidden={i !== index} tabIndex={i === index ? 0 : -1} onClick={open}>
                <Image unoptimized src={src} alt="" width={1672} height={941} className="shop-slide-backdrop" aria-hidden="true" priority={i === 0} />
                <Image unoptimized src={src} alt={t.bannerAlt[i] ?? ''} width={1672} height={941} className="shop-slide-image" priority={i === 0} />
              </a>
            ))}
          </div>
        </div>
        <button type="button" className="shop-carousel-arrow is-prev" aria-label={t.prevSlide} onClick={() => go(index - 1)}><ChevronLeft size={22} /></button>
        <button type="button" className="shop-carousel-arrow is-next" aria-label={t.nextSlide} onClick={() => go(index + 1)}><ChevronRight size={22} /></button>
      </div>
      <div className="shop-carousel-bar">
        <p className="shop-banner-note">{t.bannerNote}</p>
        <div className="shop-carousel-controls">
          <div className="shop-carousel-dots">
            {SLIDES.map((src, i) => (
              <button key={src} type="button" aria-label={t.goToSlide(i + 1, count)} aria-current={i === index ? 'true' : undefined}
                onClick={() => go(i)} />
            ))}
          </div>
            <button type="button" className="shop-carousel-pause" aria-label={stopped ? t.playSlides : t.pauseSlides}
            onClick={() => setStopped((s) => !s)}>
            {stopped ? <Play size={14} /> : <Pause size={14} />}
          </button>
        </div>
      </div>
    </section>
  );
}
