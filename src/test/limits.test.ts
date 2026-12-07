import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { checkCanStart, checkStep, dailyUsed, hasDailyBudget, taskLimits } from '../core/budget';
import { parseJsonActions } from '../core/jsonActions';
import { chooseModel, matchModel } from '../core/modelMatch';
import { normalizeRoster } from '../core/roster';
import { defaultState } from '../core/state';
import { DEFAULT_LIMITS } from '../core/types';

const TOOLS = ['read_file', 'complete_task', 'write_notes'];

describe('limits and the daily budget', () => {
  // A 20,000-token allowance keeps the arithmetic readable; the default is checked on its own below.
  const limits = { ...DEFAULT_LIMITS, maxTaskTokens: 20_000 };
  const base = { stepsUsed: 0, taskTokens: 0, nextInputTokens: 1000, dailyUsed: 0, limits };

  it('lets a request through when everything is within limits', () => {
    assert.equal(checkStep(base), null);
  });

  it('gives a task you type 100,000 tokens by default', () => {
    assert.equal(DEFAULT_LIMITS.maxTaskTokens, 100_000);
    assert.equal(checkStep({ ...base, limits: DEFAULT_LIMITS, stepsUsed: 3, taskTokens: 19_500, nextInputTokens: 600 }), null);
  });

  it('stops at the step limit, and says how to carry on', () => {
    const hit = checkStep({ ...base, stepsUsed: 8 });
    assert.equal(hit?.kind, 'steps');
    assert.match(hit!.message, /all 8 steps/);
    assert.match(hit!.message, /Click Continue.*or Reply/);
  });

  it('stops before a request would pass the per-task token limit', () => {
    assert.equal(checkStep({ ...base, stepsUsed: 3, taskTokens: 19_500, nextInputTokens: 400 }), null);
    const hit = checkStep({ ...base, stepsUsed: 3, taskTokens: 19_500, nextInputTokens: 600 });
    assert.equal(hit?.kind, 'task_tokens');
    assert.match(hit!.message, /Click Continue.*or Reply/);
  });

  it('says so when the briefing alone is over the per-task limit', () => {
    const hit = checkStep({ ...base, nextInputTokens: 25_000 });
    assert.equal(hit?.kind, 'task_tokens');
    assert.match(hit!.message, /briefing alone/);
  });

  it('stops every bear once a daily budget would be passed', () => {
    const budgeted = { ...limits, dailyBudget: 2_000_000 };
    const hit = checkStep({ ...base, limits: budgeted, dailyUsed: 2_000_000 - 500 });
    assert.equal(hit?.kind, 'daily');
    assert.equal(checkCanStart(2_000_000, budgeted)?.kind, 'daily');
    assert.equal(checkCanStart(1_999_999, budgeted), null);
  });

  it('has no daily budget by default: only each task\'s own allowance stops a bear', () => {
    assert.equal(DEFAULT_LIMITS.dailyBudget, 0);
    assert.equal(hasDailyBudget(DEFAULT_LIMITS), false);
    assert.equal(checkStep({ ...base, limits: { ...limits, dailyBudget: 0 }, dailyUsed: 50_000_000 }), null);
    assert.equal(checkCanStart(50_000_000, DEFAULT_LIMITS), null);
    assert.equal(checkStep({ ...base, limits: { ...limits, dailyBudget: 0 }, dailyUsed: 50_000_000, stepsUsed: 8 })?.kind, 'steps', 'the steps limit still holds');
  });

  it('counts only today in the daily total', () => {
    const today = { ...defaultState('t', '2026-11-04'), tokensUsedToday: 1200 };
    const yesterday = { ...defaultState('t', '2026-11-03'), tokensUsedToday: 9999 };
    assert.equal(dailyUsed([today, yesterday, today], '2026-11-04'), 2400);
  });

  it('gives post rounds, research rounds, council reviews and work from email or the Data Desk their own allowances', () => {
    const settings = {
      limits: DEFAULT_LIMITS,
      emailTaskTokens: 100_000,
      mail: { maxStepsPerRound: 12, maxTokensPerRound: 60_000 },
      research: { maxStepsPerRound: 6, maxTokensPerRound: 30_000 },
      council: { maxStepsPerReview: 6, maxTokensPerReview: 80_000 },
    };
    assert.deepEqual(taskLimits({}, settings), DEFAULT_LIMITS, 'your own tasks keep the normal allowance');
    const round = taskLimits({ kind: 'mail', refs: { mail: ['M-0001'] } }, settings);
    assert.deepEqual([round.maxSteps, round.maxTaskTokens], [12, 60_000]);
    const research = taskLimits({ kind: 'research' }, settings);
    assert.deepEqual([research.maxSteps, research.maxTaskTokens], [6, 30_000]);
    const review = taskLimits({ kind: 'review', refs: { council: 'C-0001', mail: ['M-0001'] } }, settings);
    assert.deepEqual([review.maxSteps, review.maxTaskTokens, review.dailyBudget], [6, 80_000, DEFAULT_LIMITS.dailyBudget], 'a review has the council allowance, even with an email');
    const revision = taskLimits({ kind: 'revision', refs: { council: 'C-0001' } }, settings);
    assert.deepEqual([revision.maxSteps, revision.maxTaskTokens], [DEFAULT_LIMITS.maxSteps, DEFAULT_LIMITS.maxTaskTokens], 'a revision is normal work');
    const fromEmail = taskLimits({ refs: { mail: ['M-0001'] } }, settings);
    assert.deepEqual([fromEmail.maxSteps, fromEmail.maxTaskTokens, fromEmail.dailyBudget], [DEFAULT_LIMITS.maxSteps, 100_000, DEFAULT_LIMITS.dailyBudget]);
    assert.equal(taskLimits({ kind: 'ticket' }, settings).maxTaskTokens, 100_000);
    assert.equal(taskLimits({ refs: { mail: [] } }, settings).maxTaskTokens, DEFAULT_LIMITS.maxTaskTokens);
    const generous = { ...settings, limits: { ...DEFAULT_LIMITS, maxTaskTokens: 150_000 } };
    assert.equal(taskLimits({ kind: 'ticket' }, generous).maxTaskTokens, 150_000, 'never less than the normal allowance');
  });
});

describe('JSON-action fallback protocol', () => {
  it('reads an action from a fenced block', () => {
    const r = parseJsonActions('Sure.\n```json\n{"tool": "read_file", "args": {"path": "a.txt"}}\n```', TOOLS);
    assert.deepEqual(r.actions, [{ tool: 'read_file', args: { path: 'a.txt' } }]);
    assert.deepEqual(r.errors, []);
  });

  it('reads a bare object in prose, even with braces inside strings', () => {
    const r = parseJsonActions('I will finish: {"tool":"complete_task","args":{"result":"Use {braces} and \\"quotes\\""}} thanks', TOOLS);
    assert.equal(r.actions[0].args.result, 'Use {braces} and "quotes"');
  });

  it('reads arrays, {"actions": [...]}, inline args and string args', () => {
    assert.equal(parseJsonActions('[{"tool":"read_file","args":{"path":"a"}},{"tool":"read_file","args":{"path":"b"}}]', TOOLS).actions.length, 2);
    assert.equal(parseJsonActions('{"actions":[{"tool":"read_file","args":{"path":"a"}}]}', TOOLS).actions.length, 1);
    assert.deepEqual(parseJsonActions('{"tool":"read_file","path":"a"}', TOOLS).actions[0].args, { path: 'a' });
    assert.deepEqual(parseJsonActions('{"tool":"read_file","args":"{\\"path\\":\\"a\\"}"}', TOOLS).actions[0].args, { path: 'a' });
  });

  it('reports unknown tools and broken JSON, and ignores plain prose', () => {
    assert.match(parseJsonActions('{"tool":"rm_rf","args":{}}', TOOLS).errors[0], /Unknown tool "rm_rf"/);
    assert.match(parseJsonActions('```json\n{"tool": "read_file", "args": {"path": }\n```', TOOLS).errors[0], /could not be parsed/);
    assert.deepEqual(parseJsonActions('Here is my answer: margins are fine [see notes].', TOOLS), { actions: [], errors: [] });
  });
});

describe('roster and model choice', () => {
  it('gives every bear a unique folder-safe id and sensible defaults', () => {
    const { bears, problems } = normalizeRoster([
      { name: 'Barnaby', role: 'Analyst' },
      { name: 'barnaby!', role: 'Twin', fur: 'brown', accessory: 'cape' },
      { role: 'No name' },
      { name: '  Zoë Bear  ' },
    ]);
    assert.deepEqual(
      bears.map((b) => b.id),
      ['barnaby', 'barnaby-2', 'zoe-bear'],
    );
    assert.match(bears[1].fur, /^#[0-9A-F]{6}$/);
    assert.notEqual(bears[1].accessory, 'cape');
    assert.equal(bears[2].role, 'Office bear');
    assert.equal(problems.length, 1);
  });

  const models = [
    { id: 'claude-sonnet-4.5', family: 'claude-sonnet-4.5', name: 'Claude Sonnet 4.5', vendor: 'copilot' },
    { id: 'gpt-4.1', family: 'gpt-4.1', name: 'GPT-4.1', vendor: 'copilot' },
    { id: 'gpt-5-mini', family: 'gpt-5-mini', name: 'GPT-5 mini', vendor: 'copilot' },
  ];

  it('matches a model by id, family, name or prefix', () => {
    assert.equal(matchModel(models, 'GPT-4.1')?.id, 'gpt-4.1');
    assert.equal(matchModel(models, 'claude sonnet 4.5')?.id, 'claude-sonnet-4.5');
    assert.equal(matchModel(models, 'claude')?.id, 'claude-sonnet-4.5');
    assert.equal(matchModel(models, 'llama'), undefined);
  });

  it("uses the bear's model, then the office default, then an included model", () => {
    assert.equal(chooseModel(models, 'claude-sonnet-4.5', 'gpt-4.1').model?.id, 'claude-sonnet-4.5');
    assert.equal(chooseModel(models, '', 'gpt-4.1').model?.id, 'gpt-4.1');
    assert.equal(chooseModel(models, '', '').model?.id, 'gpt-5-mini');
    const fallback = chooseModel(models, 'o9-ultra', '');
    assert.equal(fallback.model?.id, 'gpt-5-mini');
    assert.match(fallback.note ?? '', /o9-ultra/);
    assert.equal(chooseModel([], 'gpt-4.1', '').model, undefined);
  });

  it('without the old included models, picks the cheapest current ones before GPT-4o mini', () => {
    const now = [
      { id: 'claude-opus-5.5', family: 'claude-opus-5.5', name: 'Claude Opus 5.5', vendor: 'copilot' },
      { id: 'gpt-4o-mini', family: 'gpt-4o-mini', name: 'GPT-4o mini', vendor: 'copilot' },
      { id: 'gpt-6-luna', family: 'gpt-6-luna', name: 'GPT-6 Luna', vendor: 'copilot' },
      { id: 'claude-haiku-5.5', family: 'claude-haiku-5.5', name: 'Claude Haiku 5.5', vendor: 'copilot' },
    ];
    assert.equal(chooseModel(now, '', '').model?.id, 'claude-haiku-5.5');
    assert.equal(chooseModel(now.filter((m) => m.id !== 'claude-haiku-5.5'), '', '').model?.id, 'gpt-6-luna', 'Opus is never picked automatically');
    assert.equal(chooseModel(now.filter((m) => /^(gpt-4o|claude-opus)/.test(m.id)), '', '').model?.id, 'gpt-4o-mini');
    assert.equal(chooseModel([...now, ...models], '', '').model?.id, 'claude-haiku-5.5', 'Claude comes first');
  });

  it("puts each bear on its model: Opus 5.5 for Pito, Bearistotle, the Adjudicator and Voice; Astra, Argon and Grok for the other reviewers; Sonnet 5.5 for the workers; each with fallbacks", () => {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'));
    const props = pkg.contributes.configuration.properties;
    const roster = normalizeRoster(props['teddyOffice.bears'].default).bears;
    const officeDefault: string = props['teddyOffice.defaultModel'].default;
    const ids = ['claude-haiku-5.5', 'claude-opus-4.8', 'claude-opus-5', 'claude-opus-5.5', 'claude-sonnet-5.5', 'claude-sonnet-5', 'gemini-4-argon', 'gemini-3.8-flash', 'gpt-6-astra', 'gpt-6-luna', 'grok-4.7', 'grok-4.6', 'gpt-4o-mini', 'claude-haiku-4.5'];
    const copilot = ids.map((id) => ({ id, family: id, name: id, vendor: 'copilot' }));
    const without = (...gone: string[]) => copilot.filter((m) => !gone.includes(m.id));
    const chosen = (list: typeof copilot) => Object.fromEntries(roster.map((b) => [b.id, chooseModel(list, b.model, officeDefault).model?.id]));
    assert.equal(roster.length, 11);
    assert.equal(officeDefault, 'claude-haiku-5.5');
    assert.deepEqual(chosen(copilot), {
      pito: 'claude-opus-5.5',
      barnaby: 'claude-sonnet-5.5',
      beatrix: 'claude-sonnet-5.5',
      mortimer: 'claude-sonnet-5.5',
      beartholemew: 'claude-sonnet-5.5',
      bearistotle: 'claude-opus-5.5',
      'ursula-doubtfire': 'grok-4.7',
      bearyonce: 'claude-opus-5.5',
      'furlock-holmes': 'gpt-6-astra',
      'sun-tzoo': 'gemini-4-argon',
      'ruth-bear-ginsburg': 'claude-opus-5.5',
    });
    const newest = chosen(without('grok-4.7', 'gpt-6-astra', 'gemini-4-argon'));
    assert.deepEqual([newest['ursula-doubtfire'], newest['furlock-holmes'], newest['sun-tzoo']], ['grok-4.6', 'claude-opus-5.5', 'claude-opus-5.5'], 'each reviewer falls down its own list');
    const noOpus = chosen(without('claude-opus-5.5'));
    assert.deepEqual([noOpus.pito, noOpus.bearistotle, noOpus['ruth-bear-ginsburg'], noOpus.bearyonce], ['claude-sonnet-5.5', 'claude-sonnet-5.5', 'claude-opus-5', 'claude-opus-5']);
    assert.equal(chosen(without('claude-sonnet-5.5')).barnaby, 'claude-haiku-5.5', 'a missing Sonnet 5.5 falls back to the office default');
    const fewer = chosen(without('claude-sonnet-5.5', 'claude-haiku-5.5'));
    assert.equal(fewer.barnaby, 'claude-sonnet-5', 'still on Claude when both are missing');
  });
});
