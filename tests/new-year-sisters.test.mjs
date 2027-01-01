import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDbIndex, evaluateDamage, evaluateTimelineDamage } from '../src/engine/damageEngine.js';
import { buildSyncedSkillRecords, simulateTimeline } from '../src/engine/exLoopEngine.js';
import { createDefaultState } from '../src/state.js';

const db = buildDbIndex(JSON.parse(fs.readFileSync(new URL('../data/database.json', import.meta.url), 'utf8')));
const pater = 'パテル【新春】';
const kourei = '煌嶺【新春】';
const mixed = ['ルリエル|自称隠れ天使', 'ルルカ|蒼穹の仮想歌姫', 'シャロン|スイートホワイト',
  '蛍火|烈火の料理人', '梨緒|霹靂の射手'];

function party(keys = mixed, s1 = pater, s2 = kourei) {
  const state = createDefaultState();
  const team = state.teams[0];
  Object.assign(team, { sister1: s1, sister2: s2 });
  state.skillRecords = [];
  Object.assign(state.damage, { sourceMode: 'manual', target: '敌3', enemyCount: 5, autoSisterPassive: true });
  state.exLoop.maxInitCounters = false;
  state.exLoop.timeStopReady = true;
  for (let i = 0; i < 5; i++) {
    const [char = '', face = ''] = (keys[i] || '').split('|');
    if (keys[i]) assert.ok(db.cardByKey.has(keys[i]), keys[i]);
    team.members[i] = { char, face, tier: 'C3' };
    Object.assign(state.exLoop.members[i], { tier: 'C3', ctMinOverride: 5, ctMaxOverride: 5 });
    Object.assign(state.damage.slots[i], { acting: char ? '是' : '否', skill: '仅普攻', adv: '是', crit: '是', stun: '是' });
  }
  Object.assign(state.exLoop.timeline, { steps: 6, initExOverride: 400, initPositions: Array(5).fill(0),
    defaultActions: Array(5).fill('普攻'), sisterActiveMode: 'auto', sisterInitGauge: 100,
    sisterInitTriggers: [0, 0], stepOverrides: {} });
  return state;
}

function run(state) {
  const tl = simulateTimeline(db, state.teams[0], state.exLoop, evaluateDamage(db, state), state.raid);
  const live = n => evaluateTimelineDamage(db, state, tl, n, { includeStepSummaries: false });
  const synced = n => {
    const copy = structuredClone(state);
    copy.skillRecords = buildSyncedSkillRecords(db, tl, [], 30, n, copy.damage).records;
    return evaluateDamage(db, copy);
  };
  return { tl, live, synced };
}

function active(face, uses = 1, overrides = {}, target = '自动') {
  return { char: 'シスター', face, skill: 'アクティブ', uses, target, overrides };
}

// Official notices 27010115 and 27010116. Two water allies also satisfy their race condition.
test('Sister formation counts the union once and the fourth distinct profession unlocks Pater +15%', () => {
  const state = party();
  for (const result of [evaluateDamage(db, state), run(state).live(1)]) {
    assert.deepEqual(result.charResults.map(r => r.slot.sisterBaseAtkPct), [50, 50, 45, 45, 40]);
    assert.deepEqual(result.charResults.map(r => r.skillAtkBuff), [320, 320, 160, 160, 0]);
    assert.deepEqual(result.charResults.map(r => r.elemBuff), [55, 55, 35, 20, 0]);
    assert.deepEqual(result.charResults.map(r => r.critPct), [150, 150, 150, 150, 150]);
  }
  const smaller = evaluateDamage(db, party(mixed.slice(0, 4), pater, ''));
  assert.equal(smaller.charResults[0].elemBuff, 20);
  assert.equal(smaller.charResults[0].skillAtkBuff, 160);
});

test('Pater active gives +100% once at five cumulative breaks and only affects water or divine allies', () => {
  const state = party(mixed, pater, '');
  for (const breaks of [0, 4, 5, 8]) {
    state.skillRecords = [active(pater, 1, { 3: { ref: breaks } })];
    const r = evaluateDamage(db, state);
    const atk = breaks >= 5 ? 410 : 310;
    assert.deepEqual(r.charResults.map(c => c.skillAtkBuff), [atk, atk, atk, 0, 0]);
    assert.deepEqual(r.charResults.map(c => c.critPct), [160, 160, 160, 150, 150]);
  }
});

test('Kourei active only debuffs the selected enemy and permanently adds stun damage on uses 2 through 4', () => {
  const state = party(mixed, kourei, '');
  for (const [uses, stun] of [[1, 0], [2, 5], [3, 10], [4, 15], [7, 15]]) {
    state.skillRecords = [active(kourei, uses, {}, '敌4')];
    const r = evaluateDamage(db, state);
    assert.deepEqual(r.charResults.map(c => c.stunBuff), [stun, stun, 0, stun, 0]);
    assert.deepEqual(r.charResults[0].perEnemy.map(e => e.vulnPct), [0, 0, 0, 12 * uses, 0]);
    assert.equal(r.charResults[0].skillAtkBuff, 160 + 100 * uses);
    assert.equal(r.charResults[2].skillAtkBuff, 0);
  }
});

test('Pater needs an upward EX crossing and uses the break count at that moment', () => {
  for (const [start, prior, expected] of [[300, 5, 0], [299, 4, 150], [299, 5, 250]]) {
    const state = party([mixed[0]], '', pater);
    Object.assign(state.exLoop.timeline, { initExOverride: start, sisterInitTriggers: [0, prior], stunnedEnemies: 5 });
    const { tl, live, synced } = run(state);
    assert.equal(tl.steps[0].sisterEvents.length, expected ? 1 : 0);
    assert.equal(live(1).charResults[0].skillAtkBuff, 120);
    assert.equal(live(1).charResults[0].critPct, 150);
    assert.equal(live(2).charResults[0].skillAtkBuff, 120 + expected);
    assert.equal(synced(2).charResults[0].skillAtkBuff, 120 + expected);
  }
});

test('Pater crossing 300 from unison rewards cannot buff the attack that earned the EX', () => {
  const state = party(mixed.slice(0, 2), pater, '');
  state.exLoop.timeline.initExOverride = 40;
  const { tl, live, synced } = run(state);
  assert.ok(tl.steps[0].exAfter >= 300);
  assert.equal(tl.steps[0].sisterEvents[0].phase, 'pre_return');
  const initial = live(1).charResults[0];
  assert.equal(initial.skillAtkBuff, 140);
  assert.equal(initial.critPct, 150);
  assert.equal(initial.unisonEffAtk, initial.effAtk);
  for (const [step, elapsed] of [[2, 5], [3, 10], [4, 15]]) {
    assert.equal(tl.steps[step - 1].totalCt - tl.steps[0].totalCt, elapsed);
    for (const result of [live(step), synced(step)]) {
      assert.equal(result.charResults[0].skillAtkBuff, elapsed < 15 ? 290 : 140);
      assert.equal(result.charResults[0].critPct, elapsed < 10 ? 160 : 150);
    }
  }
});

test('A break after triggering Pater cannot upgrade that cast, even if the next cast is stronger', () => {
  const state = party(['パテル|死神の謹賀新年'], pater, '');
  Object.assign(state.exLoop.timeline, { initExOverride: 299, sisterInitTriggers: [4, 0],
    stepOverrides: { 1: { actions: { 0: 'EX1' }, stunBreak: { 0: true } }, 2: { sister1Trigger: 'on' } } });
  const { tl, live, synced } = run(state);
  assert.equal(tl.steps[0].actions[0].didStunBreak, true);
  assert.deepEqual(tl.steps.slice(0, 2).map(st => st.sisterEvents[0].stunBreaksAtTrigger), [4, 5]);
  // The normal attack crosses 300 before the same ally's EX1 breaks the gauge.
  const control = structuredClone(state);
  control.exLoop.timeline.sisterActiveMode = 'off';
  const noTrigger = run(control).live(1).charResults[0];
  const triggered = live(1).charResults[0];
  assert.equal(triggered.normalExp, noTrigger.normalExp);
  assert.equal(triggered.skillAtkBuff, noTrigger.skillAtkBuff + 150);
  assert.equal(triggered.critPct, noTrigger.critPct + 10);
  assert.ok(triggered.skillExp > noTrigger.skillExp);
  const surviving = live(2).timelineEval.buffInstances.filter(i => i.skillKey === 'シスター|パテル【新春】|アクティブ' && i.alive);
  assert.equal(surviving.filter(i => i.type === '加攻').reduce((sum, i) => sum + i.contrib, 0), 400);
  const row = synced(2).evaluatedRecords.find(r => r.face === pater);
  assert.equal(row.slots.find(e => e.slot === 3).contrib, 100);
});

test('EX2 and EX2+ trigger Kourei against the actual enemy, EX1 does not', () => {
  for (const [action, awake, expected] of [['EX1', false, 'EX1'], ['EX2', false, 'EX2'], ['EX2', true, 'EX2+']]) {
    const state = party(['煌嶺|女帝新春モード', mixed[0]], kourei, '');
    state.exLoop.members[0].startAwake = awake;
    state.damage.slots[0].enemyOverride = 2;
    state.exLoop.timeline.stepOverrides = { 1: { actions: { 0: action }, target: '敌5' } };
    const { tl, live, synced } = run(state);
    const first = tl.steps[0];
    assert.equal(first.actions[0].executed, expected);
    assert.equal(first.sisterEvents.length, action === 'EX1' ? 0 : 1);
    if (action === 'EX1') continue;
    assert.equal(first.sisterEvents[0].targetEnemy, 2);
    const layer = live(2).timelineEval.buffInstances.find(i => i.skillKey === 'シスター|煌嶺【新春】|アクティブ' && i.type === '易伤');
    assert.equal(layer.contrib, 6);
    assert.deepEqual(layer.enemyMask, [false, true, false, false, false]);
    assert.deepEqual(synced(2).charResults[1].perEnemy.map(e => e.vulnPct), [0, 6, 0, 0, 0]);
  }
});

test('Kourei preserves permanent stun stacks and exactly expires 10CT and 15CT effects in sync', () => {
  const state = party([mixed[0]], '', kourei);
  Object.assign(state.exLoop.timeline, { sisterInitTriggers: [0, 2],
    stepOverrides: { 1: { sister2Trigger: 'on', target: '敌4' } } });
  const { tl, live, synced } = run(state);
  assert.equal(tl.steps[0].sisterEvents.length, 1);
  for (const [step, elapsed] of [[2, 5], [3, 10], [4, 15]]) {
    assert.equal(tl.steps[step - 1].totalCt - tl.steps[0].totalCt, elapsed);
    for (const result of [live(step), synced(step)]) {
      assert.equal(result.charResults[0].stunBuff, 10);
      assert.equal(result.charResults[0].skillAtkBuff, elapsed < 15 ? 220 : 120);
      assert.deepEqual(result.charResults[0].perEnemy.map(e => e.vulnPct), [0, 0, 0, elapsed < 10 ? 3 : 0, 0]);
    }
  }
});
