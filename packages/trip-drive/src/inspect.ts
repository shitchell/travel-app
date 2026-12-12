/**
 * `trip-drive inspect <route>` (chunk 24, issue #24; design:D196): the computed look of every
 * visible element inside the app root (`#app`, else `body`), as text (never a screenshot): tag,
 * role and name, font, margin and padding, colour on its effective background with the WCAG contrast ratio, the
 * box, overflow, and for images their natural width. A summary lists the type scale and spacing
 * values actually present, low-contrast text, overflowing elements, near-miss sibling alignment
 * and broken images.
 */
import { join } from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { contrastRatio, contrastThreshold, effectiveBackground, type RGBA } from './contrast.js';
import { PAIRING_HASH } from './detect.js';
import { appReady, pairApp, startDataApp } from './demo-app.js';
import { readDataDir } from './fold-build.js';
import { findMisaligned, type Box, type Misalignment } from './geometry.js';
import { BROWSER_ENV, openSession } from './index.js';
import { pickUser } from './walk.js';

export interface InspectElement {
  /** The element's index in the dump (what `misaligned` names). */
  id: string;
  tag: string;
  role: string;
  /** Approximate accessible name: aria-label, aria-labelledby, a label, alt, else the text. */
  name: string;
  /** Whether the element holds text of its own (a direct text node). */
  hasText: boolean;
  font: { family: string; size: number; weight: number; lineHeight: string };
  margin: string;
  padding: string;
  color: string;
  background: string;
  contrast: number;
  contrastThreshold: 3 | 4.5;
  box: { x: number; y: number; w: number; h: number };
  overflow: boolean;
  /** Images only: 0 means broken. */
  naturalWidth?: number;
}

export interface InspectReport {
  route: string;
  elements: InspectElement[];
  summary: {
    fontSizes: number[];
    spacing: string[];
    lowContrast: { id: string; tag: string; name: string; contrast: number; threshold: number }[];
    overflowing: { id: string; tag: string; name: string }[];
    misaligned: Misalignment[];
    brokenImages: { id: string; name: string }[];
  };
}

/** What the page reports per element (styles raw; the colour math runs here, in Node). */
interface RawElement {
  tag: string;
  role: string;
  name: string;
  hasText: boolean;
  parent: number;
  family: string;
  size: string;
  weight: string;
  lineHeight: string;
  margin: [string, string, string, string];
  padding: [string, string, string, string];
  color: string;
  backgrounds: string[];
  box: { x: number; y: number; w: number; h: number };
  overflow: boolean;
  naturalWidth?: number;
}

/**
 * Collects every visible element inside the app root (`#app`, else `body`), in document order
 * (runs in the page). Since chunk 25 the root is a plain div holding the `h1` (in a `header` since chunk 27) beside
 * `main`.
 */
function collect(): RawElement[] {
  const IMPLICIT: Record<string, string> = {
    a: 'link',
    button: 'button',
    nav: 'navigation',
    main: 'main',
    ul: 'list',
    ol: 'list',
    li: 'listitem',
    p: 'paragraph',
    select: 'combobox',
    textarea: 'textbox',
    table: 'table',
    tr: 'row',
    td: 'cell',
    th: 'columnheader',
    img: 'img',
    form: 'form',
    section: 'region',
    header: 'banner',
    footer: 'contentinfo',
    label: 'label',
  };
  const roleOf = (el: Element): string => {
    const explicit = el.getAttribute('role');
    if (explicit !== null && explicit !== '') return explicit;
    const tag = el.tagName.toLowerCase();
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'input') {
      const type = (el as HTMLInputElement).type;
      if (type === 'checkbox' || type === 'radio') return type;
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      return 'textbox';
    }
    if (tag === 'a' && !el.hasAttribute('href')) return 'generic';
    return IMPLICIT[tag] ?? 'generic';
  };
  const textOf = (el: Element | null): string =>
    (el instanceof HTMLElement ? el.innerText : (el?.textContent ?? ''))
      .replace(/\s+/g, ' ')
      .trim();
  const nameOf = (el: Element): string => {
    const label = el.getAttribute('aria-label');
    if (label !== null && label.trim() !== '') return label.trim();
    const by = el.getAttribute('aria-labelledby');
    if (by !== null) {
      const text = by
        .split(/\s+/)
        .map((id) => textOf(document.getElementById(id)))
        .join(' ')
        .trim();
      if (text !== '') return text;
    }
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
    ) {
      const labels = el.labels === null ? [] : [...el.labels];
      const text = labels
        .map((l) => textOf(l))
        .join(' ')
        .trim();
      if (text !== '') return text;
    }
    if (el instanceof HTMLImageElement) return el.alt;
    return textOf(el).slice(0, 80);
  };
  const visible = (el: Element, rect: DOMRect): boolean => {
    const style = getComputedStyle(el);
    return (
      rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    );
  };
  const root = document.getElementById('app') ?? document.body;
  const els = [...root.querySelectorAll('*')];
  const index = new Map<Element, number>();
  const out: RawElement[] = [];
  for (const el of els) {
    const rect = el.getBoundingClientRect();
    if (!visible(el, rect)) continue;
    const s = getComputedStyle(el);
    const backgrounds: string[] = [];
    for (let a: Element | null = el; a !== null; a = a.parentElement) {
      backgrounds.push(getComputedStyle(a).backgroundColor);
    }
    let parent = -1;
    for (let a = el.parentElement; a !== null; a = a.parentElement) {
      const i = index.get(a);
      if (i !== undefined) {
        parent = i;
        break;
      }
    }
    index.set(el, out.length);
    out.push({
      tag: el.tagName.toLowerCase(),
      role: roleOf(el),
      name: nameOf(el),
      hasText: [...el.childNodes].some(
        (n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== '',
      ),
      parent,
      family: s.fontFamily,
      size: s.fontSize,
      weight: s.fontWeight,
      lineHeight: s.lineHeight,
      margin: [s.marginTop, s.marginRight, s.marginBottom, s.marginLeft],
      padding: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft],
      color: s.color,
      backgrounds,
      box: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
      overflow: el.scrollWidth > el.clientWidth && el.clientWidth > 0,
      ...(el instanceof HTMLImageElement ? { naturalWidth: el.naturalWidth } : {}),
    });
  }
  return out;
}

const round = (n: number, places = 2): number => Math.round(n * 10 ** places) / 10 ** places;
const css = (c: RGBA): string =>
  c.a >= 1
    ? `rgb(${String(Math.round(c.r))}, ${String(Math.round(c.g))}, ${String(Math.round(c.b))})`
    : `rgba(${String(Math.round(c.r))}, ${String(Math.round(c.g))}, ${String(Math.round(c.b))}, ${String(c.a)})`;
const sides = (v: [string, string, string, string]): string =>
  v.every((x) => x === v[0]) ? v[0] : v.join(' ');

/** The contrast ratio, or 1 (the worst) for a colour the parser can't read. */
function safeContrast(color: string, bg: RGBA): number {
  try {
    return round(contrastRatio(color, bg));
  } catch {
    return 1;
  }
}

/** Builds the report from the page's raw elements (pure; exported for reuse). */
export function buildInspectReport(route: string, raw: RawElement[]): InspectReport {
  const elements: InspectElement[] = raw.map((r, i) => {
    const size = parseFloat(r.size);
    const weight = parseInt(r.weight, 10) || 400;
    const bg = effectiveBackground(r.backgrounds);
    const contrast = safeContrast(r.color, bg);
    return {
      id: `#${String(i)}`,
      tag: r.tag,
      role: r.role,
      name: r.name,
      hasText: r.hasText,
      font: { family: r.family, size, weight, lineHeight: r.lineHeight },
      margin: sides(r.margin),
      padding: sides(r.padding),
      color: r.color,
      background: css(bg),
      contrast,
      contrastThreshold: contrastThreshold(size, weight),
      box: { x: round(r.box.x), y: round(r.box.y), w: round(r.box.w), h: round(r.box.h) },
      overflow: r.overflow,
      ...(r.naturalWidth === undefined ? {} : { naturalWidth: r.naturalWidth }),
    };
  });

  const spacing = new Set<string>();
  for (const r of raw)
    for (const v of [...r.margin, ...r.padding]) if (parseFloat(v) !== 0) spacing.add(v);
  const children = new Map<number, Box[]>();
  raw.forEach((r, i) => {
    const e = elements[i];
    if (e === undefined) return;
    const list = children.get(r.parent) ?? [];
    list.push({ id: e.id, x: e.box.x, y: e.box.y, w: e.box.w, h: e.box.h });
    children.set(r.parent, list);
  });

  return {
    route,
    elements,
    summary: {
      fontSizes: [...new Set(elements.map((e) => e.font.size))].sort((a, b) => a - b),
      spacing: [...spacing].sort((a, b) => parseFloat(a) - parseFloat(b)),
      lowContrast: elements
        .filter((e) => e.hasText && e.contrast < e.contrastThreshold)
        .map((e) => ({
          id: e.id,
          tag: e.tag,
          name: e.name,
          contrast: e.contrast,
          threshold: e.contrastThreshold,
        })),
      overflowing: elements
        .filter((e) => e.overflow)
        .map((e) => ({ id: e.id, tag: e.tag, name: e.name })),
      misaligned: [...children.values()].flatMap((boxes) => findMisaligned(boxes)),
      brokenImages: elements
        .filter((e) => e.naturalWidth === 0)
        .map((e) => ({ id: e.id, name: e.name })),
    },
  };
}

export interface InspectOptions {
  root: string;
  route: string;
  /** A data dir; default the journeys' demo fixture data. */
  dataDir?: string | undefined;
  user?: string | undefined;
}

async function waitDrawn(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
  await page.waitForTimeout(150);
}

export async function runInspect(opts: InspectOptions): Promise<InspectReport> {
  const dataDir = opts.dataDir ?? join(opts.root, 'tests', 'e2e', 'fixtures', 'data');
  const user = pickUser(dataDir, opts.user);
  const app = await startDataApp(opts.root, readDataDir(dataDir));
  const browser = await chromium.launch({ env: BROWSER_ENV });
  try {
    const session = await openSession({ browser, baseURL: app.url });
    const page = session.page;
    // Every route but the pairing screen reads the source, so pair first.
    if (opts.route === PAIRING_HASH) await appReady(page);
    else await pairApp(session, app, user);
    await page.evaluate((h) => {
      if (h !== '#/' || location.hash !== '') location.hash = h;
    }, opts.route);
    await waitDrawn(page);
    const report = buildInspectReport(opts.route, await page.evaluate(collect));
    await session.close();
    return report;
  } finally {
    await browser.close();
    await app.close();
  }
}

/** The report as text: one line per element, then the summary. */
export function formatInspect(report: InspectReport): string {
  const out = [`inspect ${report.route}: ${String(report.elements.length)} elements`, ''];
  for (const e of report.elements) {
    const low = e.hasText && e.contrast < e.contrastThreshold ? ' LOW' : '';
    out.push(
      `${e.id} ${e.tag} ${e.role}${e.name === '' ? '' : ` "${e.name}"`}` +
        ` | ${String(e.font.size)}px/${String(e.font.weight)} lh ${e.font.lineHeight} ${e.font.family}` +
        ` | m ${e.margin} p ${e.padding}` +
        ` | ${e.color} on ${e.background} ${String(e.contrast)}:1${low}` +
        ` | ${String(e.box.x)},${String(e.box.y)} ${String(e.box.w)}x${String(e.box.h)}` +
        (e.overflow ? ' | OVERFLOW' : '') +
        (e.naturalWidth === undefined ? '' : ` | naturalWidth ${String(e.naturalWidth)}`),
    );
  }
  const s = report.summary;
  out.push(
    '',
    'summary:',
    `  font sizes: ${s.fontSizes.map((n) => `${String(n)}px`).join(', ')}`,
    `  spacing: ${s.spacing.join(', ')}`,
    `  low contrast (${String(s.lowContrast.length)}): ${s.lowContrast.map((l) => `${l.id} ${l.tag} "${l.name}" ${String(l.contrast)}:1 < ${String(l.threshold)}`).join('; ')}`,
    `  overflowing (${String(s.overflowing.length)}): ${s.overflowing.map((o) => `${o.id} ${o.tag} "${o.name}"`).join('; ')}`,
    `  misaligned (${String(s.misaligned.length)}): ${s.misaligned.map((m) => `${m.ids.join('/')} ${m.edge} ${String(m.delta)}px`).join('; ')}`,
    `  broken images (${String(s.brokenImages.length)}): ${s.brokenImages.map((b) => `${b.id} "${b.name}"`).join('; ')}`,
  );
  return `${out.join('\n')}\n`;
}
