export interface ModelLike {
  id: string;
  family: string;
  name: string;
  vendor: string;
}

/**
 * Used when a bear's own model and the office default aren't available (or aren't set). the owner wants every bear
 * on Claude (6 Nov 2026), so Claude comes first, cheapest first: Claude Haiku 5.5 ($0.10 per million input tokens),
 * Sonnet 5.5 and 5 ($2), Haiku 4.5 ($1). Opus is never picked automatically. If no Claude model is offered: on the
 * older request-based plans gpt-5-mini and gpt-4.1 cost no premium requests; under per-token billing GPT-6 Luna is
 * as cheap as Haiku 5.5. gpt-4o-mini is the last resort: in the first live post round (5 Nov 2026) it handed nearly
 * every email to a bear.
 */
export const AUTO_MODEL_PREFERENCE = [
  'claude-haiku-5.5',
  'claude-sonnet-5.5',
  'claude-sonnet-5',
  'claude-haiku-4.5',
  'gpt-5-mini',
  'gpt-4.1',
  'gpt-6-luna',
  'gpt-5.6-luna',
  'gpt-5.4-nano',
  'gpt-4o',
  'gpt-4o-mini',
];

/** Finds a model by exact id, then family, then display name, then id/family prefix (case-insensitive). */
export function matchModel<T extends ModelLike>(models: readonly T[], preference: string): T | undefined {
  const p = preference.trim().toLowerCase();
  if (!p) {
    return undefined;
  }
  return (
    models.find((m) => m.id.toLowerCase() === p) ??
    models.find((m) => m.family.toLowerCase() === p) ??
    models.find((m) => m.name.toLowerCase() === p) ??
    models.find((m) => m.id.toLowerCase().startsWith(p) || m.family.toLowerCase().startsWith(p))
  );
}

/** The first model a preference names: "gpt-6-astra, claude-opus-5.5" → "gpt-6-astra". */
export function firstChoice(preference: string): string {
  return preference.split(',')[0]?.trim() ?? '';
}

/**
 * The bear's model, else the office default, else the first preferred model, else the first model. A preference
 * can list several models, in order ("gpt-6-astra, claude-opus-5.5"): the first one on offer wins.
 */
export function chooseModel<T extends ModelLike>(
  models: readonly T[],
  bearPreference: string,
  officeDefault: string,
): { model: T | undefined; note: string | null } {
  if (models.length === 0) {
    return { model: undefined, note: null };
  }
  const missing: string[] = [];
  for (const pref of [bearPreference, officeDefault]) {
    for (const choice of pref.split(',').map((p) => p.trim()).filter(Boolean)) {
      const found = matchModel(models, choice);
      if (found) {
        return { model: found, note: missing.length ? `Model "${missing[0]}" isn't available; using ${found.name}.` : null };
      }
      missing.push(choice);
    }
  }
  const auto = AUTO_MODEL_PREFERENCE.map((p) => models.find((m) => m.id.toLowerCase() === p || m.family.toLowerCase() === p)).find(
    (m): m is T => m !== undefined,
  );
  const model = auto ?? models[0];
  return { model, note: missing.length ? `Model "${missing[0]}" isn't available; using ${model.name}.` : null };
}
