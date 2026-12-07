import { Accessory, ACCESSORIES, BearConfig, BearHome, BEAR_HOMES } from './types';
import { isHexColor, isRecord, slugify } from './util';

export const FUR_PALETTE = ['#B98657', '#EDCFA6', '#8C5E3C', '#E6A65E', '#C2B6A9', '#A88B73', '#D9B28B', '#9C7556', '#C9A27E', '#B07B4F', '#F2E3CF', '#7A5A44'];
const ACCESSORY_ROTATION: Accessory[] = ['glasses', 'bow', 'bowtie', 'headphones', 'scarf', 'none'];
export const MAX_BEARS = 24;

export interface RosterResult {
  bears: BearConfig[];
  problems: string[];
}

/** Turns the teddyOffice.bears setting into a clean roster with unique, folder-safe ids. */
export function normalizeRoster(raw: unknown): RosterResult {
  const problems: string[] = [];
  if (!Array.isArray(raw)) {
    if (raw !== undefined) {
      problems.push('teddyOffice.bears should be a list of bears.');
    }
    return { bears: [], problems };
  }
  const bears: BearConfig[] = [];
  const ids = new Set<string>();
  raw.forEach((item, index) => {
    if (!isRecord(item)) {
      problems.push(`Bear ${index + 1} in teddyOffice.bears isn't an object.`);
      return;
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) {
      problems.push(`Bear ${index + 1} in teddyOffice.bears has no name.`);
      return;
    }
    if (bears.length >= MAX_BEARS) {
      problems.push(`Only the first ${MAX_BEARS} bears fit in the office; ${name} was left out.`);
      return;
    }
    const base = slugify(name) || `bear-${index + 1}`;
    let id = base;
    for (let n = 2; ids.has(id); n++) {
      id = `${base}-${n}`;
    }
    ids.add(id);
    const accessory = ACCESSORIES.includes(item.accessory as Accessory)
      ? (item.accessory as Accessory)
      : ACCESSORY_ROTATION[index % ACCESSORY_ROTATION.length];
    bears.push({
      id,
      name,
      role: typeof item.role === 'string' && item.role.trim() ? item.role.trim() : 'Office bear',
      model: typeof item.model === 'string' ? item.model.trim() : '',
      fur: isHexColor(item.fur) ? item.fur.toUpperCase() : FUR_PALETTE[index % FUR_PALETTE.length],
      accessory,
      home: BEAR_HOMES.includes(item.home as BearHome) ? (item.home as BearHome) : 'desk',
      nightShift: item.nightShift === true,
      sash: isHexColor(item.sash) ? item.sash.toUpperCase() : null,
    });
  });
  return { bears, problems };
}

/** Picks a fur colour and accessory for a new bear that differ from the existing ones where possible. */
export function suggestLook(existing: readonly BearConfig[]): { fur: string; accessory: Accessory } {
  const usedFur = new Set(existing.map((b) => b.fur.toUpperCase()));
  const usedAcc = new Set(existing.map((b) => b.accessory));
  const fur = FUR_PALETTE.find((c) => !usedFur.has(c)) ?? FUR_PALETTE[existing.length % FUR_PALETTE.length];
  const accessory = ACCESSORY_ROTATION.find((a) => !usedAcc.has(a)) ?? 'none';
  return { fur, accessory };
}
