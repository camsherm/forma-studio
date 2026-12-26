import React, { useEffect, useRef } from 'react';
import { ArrowRight, ArrowUpRight, Film } from 'lucide-react';
import { BrandLockup } from './brand';
import LandingDuo from './landing-duo';
import './landing.css';

const base = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/';
const studioUrl = `${base}studio/`;
const media = (name: string) => base + 'showcase/' + name;
const devices = [
  { id: 'iphone', name: 'Phone', image: 'iphone.webp', width: 965, height: 2112 },
  { id: 'ipad', name: 'Tablet', image: 'ipad.webp', width: 955, height: 1372 },
  { id: 'mac', name: 'Laptop', image: 'mac.webp', width: 1231, height: 1222 },
  { id: 'watch', name: 'Watch', image: 'watch.webp', width: 1002, height: 1600 },
];
function LinkArrow() {
  return (
    <span className="fl-link-arrow" aria-hidden="true">
      <ArrowRight size={15} />
    </span>
  );
}

export default function Landing() {
  const root = useRef<HTMLDivElement>(null),
    hero = useRef<HTMLElement>(null),
    progress = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const hash = window.location.hash.slice(1),
      target = ['examples', 'how-it-works'].includes(hash) ? 'devices' : hash;
    if (!['top', 'devices'].includes(target)) return;
    const frame = requestAnimationFrame(() =>
      root.current
        ?.querySelector<HTMLElement>(`#${target}`)
        ?.scrollIntoView({ behavior: 'instant', block: 'start' }),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    const element = root.current,
      section = hero.current;
    if (!element || !section) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    const draw = () => {
      frame = 0;
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      progress.current?.style.setProperty(
        'transform',
        `scaleY(${Math.max(0, Math.min(1, window.scrollY / max))})`,
      );
      const hold = Math.max(1, section.offsetHeight - window.innerHeight);
      const amount =
        reduced.matches || window.innerWidth <= 760
          ? 0
          : Math.max(0, Math.min(1, -section.getBoundingClientRect().top / hold));
      section.style.setProperty('--fl-scroll', String(amount));
    };
    const update = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const preference = () => {
      element.classList.toggle('fl-motion-ready', !reduced.matches);
      update();
    };
    const observer =
      'IntersectionObserver' in window
        ? new IntersectionObserver(
            (entries) => {
              entries.forEach((entry) => {
                if (entry.isIntersecting) {
                  (entry.target as HTMLElement).dataset.visible = 'true';
                  observer?.unobserve(entry.target);
                }
              });
            },
            { threshold: 0.12, rootMargin: '0px 0px -24px 0px' },
          )
        : null;
    if (observer) {
      element.querySelectorAll('[data-reveal]').forEach((item) => observer.observe(item));
      preference();
    }
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    reduced.addEventListener('change', preference);
    draw();
    return () => {
      observer?.disconnect();
      element.classList.remove('fl-motion-ready');
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      reduced.removeEventListener('change', preference);
      cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div ref={root} className="forma-landing">
      <div className="fl-atmosphere" aria-hidden="true" />
      <a className="fl-skip" href="#devices">
        Skip to devices
      </a>
      <div className="fl-progress" aria-hidden="true">
        <span ref={progress} />
      </div>
      <section ref={hero} className="fl-hero" id="top" aria-labelledby="fl-hero-title">
        <div className="fl-hero-sticky">
          <header className="fl-header">
            <a className="fl-brand" href={base} aria-label="Forma home">
              <BrandLockup />
            </a>
            <nav aria-label="Main navigation">
              <a className="fl-explore-link" href="#devices">
                Explore devices
                <ArrowUpRight size={16} />
              </a>
            </nav>
          </header>
          <div className="fl-hero-copy">
            <h1 id="fl-hero-title">
              Your app,
              <br />
              <em>beautifully framed.</em>
            </h1>
            <div className="fl-start">
              <a className="fl-cta" href={studioUrl}>
                Open studio
                <LinkArrow />
              </a>
              <a className="fl-cta fl-video" href={`${base}video/`}>
                <Film size={16} />
                Create video
              </a>
            </div>
          </div>
          <figure className="fl-hero-visual">
            <div className="fl-hero-product">
              <LandingDuo posterUrl={media('duo-live-poster.webp')} />
              <figcaption>Duo</figcaption>
            </div>
          </figure>
        </div>
      </section>
      <main>
        <section className="fl-devices fl-section" id="devices" aria-labelledby="fl-devices-title">
          <div className="fl-collection-heading" data-reveal>
            <h2 id="fl-devices-title">
              Choose a <em>device.</em>
            </h2>
          </div>
          <div className="fl-device-grid">
            {devices.map((device, index) => (
              <a
                className={`fl-device-card fl-device-${device.id}`}
                href={`${studioUrl}?device=${device.id}`}
                key={device.id}
                data-reveal
                style={{ '--fl-reveal-delay': `${(index % 2) * 70}ms` } as React.CSSProperties}
              >
                <div className="fl-device-image">
                  <img
                    src={media(device.image)}
                    alt=""
                    loading="lazy"
                    width={device.width}
                    height={device.height}
                  />
                </div>
                <div className="fl-device-caption">
                  <h3>{device.name}</h3>
                  <span aria-hidden="true">
                    <ArrowUpRight size={19} />
                  </span>
                </div>
              </a>
            ))}
          </div>
        </section>
        <section className="fl-video-section" aria-label="Video Builder">
          <div>
            <span>Video Builder</span>
            <h2>
              From screenshot
              <br />
              <em>to film.</em>
            </h2>
            <p>
              Choose a camera angle for each scene. Add screen recordings, set the timing and export
              your film.
            </p>
            <a href={`${base}video/`}>
              Open Video Builder <ArrowRight size={15} />
            </a>
          </div>
          <figure className="fl-film">
            <a href={base + 'video/'}>
              <img
                src={media('product-still.webp')}
                alt="A product shot framed with the film editor"
                width="1280"
                height="720"
                loading="lazy"
                style={{ width: '100%', height: 'auto', display: 'block' }}
              />
            </a>
            <figcaption>
              <span>Product film</span>
              <span>Open editor ↗</span>
            </figcaption>
          </figure>
        </section>
      </main>
      <footer className="fl-footer">
        <span>© {new Date().getFullYear()} Forma</span>
        <a href="#top">
          Back to top
          <ArrowUpRight size={15} />
        </a>
      </footer>
    </div>
  );
}
