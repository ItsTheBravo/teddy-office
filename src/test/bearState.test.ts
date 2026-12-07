import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { defaultState, isHeld, isOfflineError, normalizeState, OFFLINE_RETRY_MINUTES, offlineMessage, offlineRetryDue, waitsForYou } from '../core/state';
import { BearState } from '../core/types';

const at = '2026-11-11T11:00:00.000Z';
const base = defaultState(at, '2026-11-11');
const waiting = (waitReason: BearState['waitReason'], lastActive = at): BearState => ({ ...base, status: 'waiting', waitReason, lastActive });

describe("A bear that can't reach Copilot", () => {
  it('tells a dropped connection, or Copilot still starting up, from a real failure', () => {
    for (const message of [
      // Ursula and Furlock, 10 Nov 2026: the connection dropped, and they stopped for a day.
      'Please check your firewall rules and network connection then try again. Error Code: net::ERR_HTTP2_PING_FAILED.',
      // Beartholemew, 11 Nov 2026: a second after the office opened, before Copilot had registered its models.
      'Chat provider for model copilot/Copilot/claude-sonnet-5.5 is not registered.',
      'read ECONNRESET',
      'connect ETIMEDOUT 140.82.112.21:443',
      'getaddrinfo ENOTFOUND api.githubcopilot.com',
      'fetch failed',
    ]) {
      assert.ok(isOfflineError(message), message);
    }
    for (const message of ['Response contained no choices.', 'Tool calling is not supported by this model', 'Message exceeds token limit.', '']) {
      assert.ok(!isOfflineError(message), message);
    }
  });

  it('says so in plain words, on one line, with when it tries again', () => {
    assert.equal(
      offlineMessage('Please check your firewall rules and network connection then try again.\nError Code: net::ERR_HTTP2_PING_FAILED.'),
      "Couldn't reach Copilot (Please check your firewall rules and network connection then try again. Error Code: net::ERR_HTTP2_PING_FAILED.). I'll try again in 5 minutes, or as soon as Copilot is back.",
    );
    assert.match(offlineMessage('x'.repeat(300)), /^Couldn't reach Copilot \(x{119}…\)\./);
  });

  it('tries again once its five minutes are up, and not before', () => {
    const start = Date.parse(at);
    assert.equal(OFFLINE_RETRY_MINUTES, 5);
    assert.equal(offlineRetryDue(waiting('offline'), start + 5 * 60_000 - 1), false);
    assert.equal(offlineRetryDue(waiting('offline'), start + 5 * 60_000), true);
    assert.equal(offlineRetryDue(waiting('offline', 'not a time'), start), true, "a hand-edited time it can't read");
    assert.equal(offlineRetryDue(waiting('consent'), start + 60 * 60_000), false, 'other waits clear up their own way');
    assert.equal(offlineRetryDue({ ...base, status: 'error', waitReason: 'offline' }, start + 60 * 60_000), false);
  });

  it('keeps waiting across a restart (state.json)', () => {
    assert.equal(normalizeState({ status: 'waiting', waitReason: 'offline', lastActive: at }, at, '2026-11-11').waitReason, 'offline');
  });
});

describe('Bears the council goes ahead without', () => {
  it('are the ones held until the owner does something: an error, a limit or a Copilot refusal', () => {
    assert.ok(waitsForYou({ ...base, status: 'error' }));
    assert.ok(waitsForYou(waiting('limit')));
    assert.ok(waitsForYou(waiting('blocked')));
    for (const reason of ['budget', 'consent', 'no_model', 'interrupted', 'offline'] as const) {
      assert.ok(!waitsForYou(waiting(reason)), reason);
      assert.ok(isHeld(waiting(reason)), `${reason}: still takes no new work meanwhile`);
    }
    assert.ok(!waitsForYou(base));
  });
});
