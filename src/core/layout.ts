// The pixel office's movable furniture, kept in .teddy-office/office.json so build-mode changes persist.
import { isRecord } from './util';

export interface LayoutItem {
  id: string;
  type: string;
  x: number;
  y: number;
  /** Desks: the bear who sits there. */
  owner?: string | null;
}

export const LAYOUT_VERSION = 1;
export const MAX_LAYOUT_ITEMS = 400;
/** The office floor is 640 x 384 pixels; furniture must stay on it. */
const WORLD = { w: 640, h: 384 };

/**
 * Reads office.json content: { version, items: [...] } or a bare array. Bad items are dropped and reported.
 * Returns null items when there is no usable layout (the office then uses its default furniture).
 */
export function parseLayout(raw: unknown): { items: LayoutItem[] | null; problems: string[] } {
  const problems: string[] = [];
  const list = Array.isArray(raw) ? raw : isRecord(raw) && Array.isArray(raw.items) ? raw.items : null;
  if (!list) {
    return { items: null, problems: ['office.json should hold { "items": [...] }; using the default furniture.'] };
  }
  const items: LayoutItem[] = [];
  const ids = new Set<string>();
  list.slice(0, MAX_LAYOUT_ITEMS).forEach((item, index) => {
    if (!isRecord(item) || typeof item.type !== 'string' || !item.type.trim()) {
      problems.push(`Furniture ${index + 1} in office.json has no type, so it was left out.`);
      return;
    }
    const x = Number(item.x);
    const y = Number(item.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > WORLD.w || y > WORLD.h) {
      problems.push(`Furniture ${index + 1} (${item.type}) is off the office floor, so it was left out.`);
      return;
    }
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `${item.type}-${index + 1}`;
    while (ids.has(id)) {
      id = `${id}-x`;
    }
    ids.add(id);
    const out: LayoutItem = { id, type: item.type.trim(), x: Math.round(x), y: Math.round(y) };
    if (typeof item.owner === 'string' && item.owner.trim()) {
      out.owner = item.owner.trim();
    }
    items.push(out);
  });
  if (list.length > MAX_LAYOUT_ITEMS) {
    problems.push(`office.json has more than ${MAX_LAYOUT_ITEMS} pieces of furniture; the rest were left out.`);
  }
  return { items, problems };
}

export function serializeLayout(items: readonly LayoutItem[]): string {
  return JSON.stringify({ version: LAYOUT_VERSION, items }, null, 2) + '\n';
}
