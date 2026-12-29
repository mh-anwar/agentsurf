// Exhaustive finite-state checks of the production decision functions. No network or browser.
import assert from 'node:assert/strict';
import { decideLogin, type LoginStage, type LoginView } from '../../src/guard/login.ts';
import { StepGate, type GateState } from '../../src/guard/actions.ts';
import type { StepInfo } from '../../src/types.ts';

const observations: Record<keyof LoginView, boolean> = {
  challenge: false, rejected: false, bound: false, destinationBound: false, link: false,
  username: false, userAvailable: false, password: false, sameField: false,
};
const flags = Object.keys(observations) as (keyof LoginView)[];
const views = Array.from({ length: 2 ** flags.length }, (_, mask) => {
  const v = { ...observations };
  flags.forEach((k, i) => { v[k] = !!(mask & (1 << i)); });
  return v;
});

// The monitor remembers actual effects, separately from the controller's stage.
// Every action must consume a new capability. This also proves termination even
// when every new page is unrelated to the one the agent saw before.
function verifyLogin(decide: typeof decideLogin) {
  const queue: { stage: LoginStage; trace: string[] }[] = [{ stage: 'start', trace: [] }];
  const visited = new Set<string>();
  const successes = new Set<string>();
  let edges = 0;
  for (const { stage, trace } of queue) {
    const id = [stage, ...trace].join('/');
    if (visited.has(id)) continue;
    visited.add(id);
    for (const v of views) {
      edges++;
      const d = decide(stage, v);
      const a = d.action;
      const require = (ok: boolean, rule: string) => {
        if (!ok) throw new Error(`${rule}: ${id} + ${JSON.stringify(v)} -> ${a}`);
      };
      if (v.challenge) require(a === 'verify', 'challenge must stop');
      else if (v.rejected) require(a === 'refused', 'refusal must stop');
      if (a === 'submitted') {
        require(trace.at(-1) === 'submitPassword' && !v.password, 'premature completion');
        successes.add(trace.join('/'));
      }
      if (!('next' in d)) continue;
      require(!trace.includes(a), 'effect repeated');
      require(!trace.includes('submitPassword'), 'action after final submission');
      if (a === 'follow') require(!trace.length && v.link && !v.username && !v.password, 'unexpected navigation');
      else require(v.bound && v.destinationBound, 'origin violation');
      if (a === 'fillUser') require(v.username && v.userAvailable && !trace.includes('fillPassword'), 'invalid username entry');
      if (a === 'fillPassword') require(v.password, 'missing password field');
      if (a === 'submitUser') require(trace.at(-1) === 'fillUser' && v.sameField && v.username && !v.password, 'unsafe username submission');
      if (a === 'submitPassword') require(trace.at(-1) === 'fillPassword' && v.sameField && v.password, 'unsafe password submission');
      // The trace bounds length to five effects. Share equivalent successors across all inputs.
      const nextTrace = [...trace, a];
      const key = [d.next, ...nextTrace].join('/');
      if (!visited.has(key) && !queue.some(x => [x.stage, ...x.trace].join('/') === key)) queue.push({ stage: d.next, trace: nextTrace });
    }
  }
  // Non-vacuity: refusing everything cannot pass.
  for (const prefix of ['', 'follow/']) for (const before of ['', 'fillUser/', 'fillUser/submitUser/']) {
    assert.ok(successes.has(prefix + before + 'fillPassword/submitPassword'), 'valid path missing');
  }
  return { states: visited.size, transitions: edges, successfulPaths: successes.size };
}

// Two independent sessions and two distinct consequential operations. A token can
// be offered to either session in any order. The oracle uses only (owner, action)
// pairs and a set of outstanding permissions. Token values are opaque.
function verifyApprovals(mutate = false) {
  const policy = { readOnly: false, confirm: 'consequential' } as const;
  const actions: StepInfo[] = ['Pay now', 'Delete account'].map(label => ({
    verb: 'submit', method: 'POST', label, origin: 'https://example.test', dest: 'https://example.test/action',
  }));
  const initial = ['one', 'two'].map(s => new StepGate(policy, { s, k: 'synthetic test key' }));
  const tokens = initial.flatMap(g => actions.map(a => g.token(a)));
  const queue: { sessions: GateState[]; allowed: number; trace: string[] }[] = [
    { sessions: initial.map(g => g.state()), allowed: 0, trace: [] },
  ];
  const seen = new Map<string, number>();
  let edges = 0;
  let accepted = 0;
  for (const { sessions, allowed, trace } of queue) {
    // Serialization is a possible restart at every boundary. Check each distinct
    // concrete state against its abstract permissions before merging histories.
    const id = JSON.stringify(sessions);
    if (seen.has(id)) {
      assert.equal(seen.get(id), allowed, 'inconsistent approval state after ' + trace.join(', '));
      continue;
    }
    seen.set(id, allowed);
    for (const owner of [0, 1]) {
      for (let e = 0; e < tokens.length + actions.length; e++) {
        edges++;
        const g = new StepGate(policy, sessions[owner]);
        const event = e < tokens.length ? `confirm(${owner},${e})` : `attempt(${owner},${e - tokens.length})`;
        const path = [...trace, event];
        let next = allowed;
        if (e < tokens.length) {
          assert.ok(g.confirm(tokens[e]));
          if (Math.floor(e / actions.length) === owner) next |= 1 << e;
        } else {
          const action = e - tokens.length;
          const bit = 1 << (owner * actions.length + action);
          const ok = g.check(actions[action]).ok;
          if (ok !== !!(allowed & bit)) throw new Error('approval mismatch: ' + path.join(', '));
          if (ok) accepted++;
          next &= ~bit;
          if (mutate && ok) g.confirm(tokens[owner * actions.length + action]);
        }
        const pair = sessions.slice();
        pair[owner] = g.state();
        queue.push({ sessions: pair, allowed: next, trace: path });
      }
    }
  }
  assert.ok(accepted > 0);
  return { states: seen.size, transitions: edges, accepted };
}

console.log('Login', verifyLogin(decideLogin));
console.log('Approvals', verifyApprovals());
// Sensitivity controls. These intentionally broken implementations must be rejected.
assert.throws(() => verifyLogin((stage, v) => decideLogin(stage, { ...v, challenge: false })), /challenge must stop/);
assert.throws(() => verifyLogin((stage, v) => decideLogin(stage, { ...v, destinationBound: true })), /origin violation/);
assert.throws(() => verifyApprovals(true), /approval mismatch|inconsistent approval state/);
console.log('All three unsafe mutations detected.');
