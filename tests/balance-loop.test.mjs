import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDbIndex } from '../src/engine/damageEngine.js';
import { analyzeSteadyLoop, buildSyncedSkillRecords, simulateTimeline } from '../src/engine/exLoopEngine.js';
import { createDefaultState, exportBackupJson, importBackupJson } from '../src/state.js';

const db = buildDbIndex(JSON.parse(fs.readFileSync(new URL('../data/database.json', import.meta.url), 'utf8')));
const kirika = 'キリカ|マスターメイド';
const ana = 'アナ|狙い撃ちサマー';
const sasha = 'サーシャ|夏のお姉ちゃん♪';
const yuris = 'ユーリス|魔を断つ聖剣';
const sedona = 'セドナ|冷徹なる司令官';
const marion = 'マリオン|ドールズマスター';
const remika = 'レミカ|電撃熱唱の歌姫';
const sen = '閃|氷剣藤花';

function run(keys, initPositions, skill, opts = {}) {
  const { steps = 8, ctMode = 'max', stepOverrides = {}, subAttrs = [], beats, initHealDrive = 'off' } = opts;
  const team = {
    members: keys.map((key) => {
      const [char, face] = key.split('|');
      return { char, face, tier: 'C3' };
    }),
    sister1: '', sister2: '',
  };
  const slotIdx = initPositions.indexOf(0);
  const cfg = {
    members: Array.from({ length: 5 }, () => ({ tier: 'C3', limitBreakReducePct: 0 })),
    steady: {
      ctMode, ctInterval: 10,
      beats: beats ?? [
        { actions: [{ slotIdx, action: skill }] },
        { actions: keys.flatMap((_, i) => i === slotIdx ? [] : [{ slotIdx: i, action: '普攻' }]) },
      ],
    },
    timeline: {
      ctMode, steps, initHealDrive, fohActive: false, initExOverride: 400, initPositions, defaultActions: Array(5).fill('普攻'),
      stepOverrides: { 1: { actions: { [slotIdx]: skill } }, ...stepOverrides },
    },
  };
  const damage = { partyMeta: { slots: subAttrs.map((manualSubAttr) => ({ manualSubAttr })) } };
  const timeline = simulateTimeline(db, team, cfg, damage);
  const steady = analyzeSteadyLoop(db, team, cfg, damage);
  const first = timeline.steps[0].actions[0];
  assert.equal(first.executed, skill);
  const actions = (slot) => timeline.steps.flatMap((s) => s.actions.filter((a) => a.slotIdx === slot));
  return { timeline, steady, first, actions };
}

function checkPulls({ first, steady }, expected) {
  assert.deepEqual(first.notesEvents.map((e) => [e.slotIdx, e.amount]), expected);
  assert.deepEqual(steady.beats[0].actions[0].notesGiven.map((e) => [e.to, e.amount]), expected);
}

function checkShortening({ steady, actions }, expected) {
  assert.deepEqual(steady.members.filter((m) => m.valid).map((m) => m.totalShortenPct), expected);
  assert.deepEqual(expected.map((_, slot) => actions(slot)[0].shortenPct), expected);
}

test('キリカ EX1 counts human allies including herself and expires after 25CT', () => {
  for (const [third, amount] of [[ana, 24], [remika, 36]]) {
    const { actions, steady } = run([kirika, sen, third, sasha], [0, 9, 10, 11], 'EX1', { steps: 10 });
    assert.deepEqual(steady.members.slice(0, 4).map((m) => m.skillExUpRaw), [amount, 0, 0, 0]);
    const base = actions(0)[0].effExUp;
    assert.deepEqual(actions(0).slice(0, 3).map((a) => a.effExUp), [base, base + amount, base]);
  }
});

test('キリカ EX2 at two and three human allies keeps 7/4 pulls independent of the CT gate', () => {
  const two = run([kirika, sen, ana, sasha], [0, 9, 10, 11], 'EX2');
  checkShortening(two, [0, 0, 0, 0]);
  checkPulls(two, [[1, 7], [2, 4], [3, 4]]);
  const three = run([kirika, sen, remika, sasha], [0, 9, 10, 11], 'EX2');
  checkShortening(three, [10, 10, 10, 0]);
  checkPulls(three, [[1, 7], [2, 7], [3, 4]]);
  assert.equal(three.actions(2)[1].shortenPct, 0);
});

test('アナ EX1 locks the CT tie before warping and shortens the very same unit', () => {
  const result = run([ana, kirika, yuris, sen], [0, 10, 15, 4], 'EX1');
  assert.deepEqual(result.first.notesEvents.map((e) => [e.slotIdx, e.from, e.warpTo]), [[2, 15, 4]]);
  assert.deepEqual(result.steady.beats[0].actions[0].notesGiven.map((e) => e.to), [2]);
  checkShortening(result, [0, 0, 10, 0]);
  assert.deepEqual(result.actions(2).map((a) => a.shortenPct), [10, 10, 0]);
  const pair = run([ana, sedona], [0, 5], 'EX1');
  checkPulls(pair, []);
  checkShortening(pair, [0, 10]);
  checkPulls(run([ana, sasha, sedona], [0, 14, 15], 'EX2'), [[1, 10]]);
});

test('サーシャ EX1 shortens only herself, while all teammates advance', () => {
  const result = run([sasha, kirika, sen], [0, 10, 15], 'EX1');
  checkShortening(result, [10, 0, 0]);
  assert.equal(result.actions(0)[1].shortenPct, 0);
  checkPulls(result, [[1, 3], [2, 3]]);
});

test('ユーリス gains 40 EX up on EX1 and pulls the backmost ally 7 on EX2', () => {
  const keys = [yuris, ana, sen];
  const { actions, steady } = run(keys, [0, 10, 15], 'EX1');
  assert.deepEqual(steady.members.slice(0, 3).map((m) => m.skillExUpRaw), [40, 0, 0]);
  const base = actions(0)[0].effExUp;
  assert.deepEqual(actions(0).slice(0, 3).map((a) => a.effExUp), [base, base + 40, base]);
  checkPulls(run(keys, [0, 10, 15], 'EX2'), [[2, 7]]);
});

test('セドナ EX2 advances demons by 8 in every roll, others by 4 to 6', () => {
  for (const [ctMode, amount] of [['max', 4], ['avg', 5], ['min', 6]]) {
    const result = run([sedona, kirika, sasha], [0, 11, 15], 'EX2', { ctMode });
    checkPulls(result, [[1, amount], [2, 8]]);
    assert.deepEqual(result.first.notesEvents.map((e) => [e.minAmt, e.maxAmt]), [[4, 6], [8, 8]]);
  }
});

test('マリオン EX1 grants a one-use flat discount on the next EX, surviving a normal attack', () => {
  const { timeline, steady } = run([marion], [0], 'EX1', {
    stepOverrides: { 3: { actions: { 0: 'EX2' } }, 4: { actions: { 0: 'EX2' } } },
    beats: ['EX1', '普攻', 'EX2', 'EX2'].map((action) => ({ actions: [{ slotIdx: 0, action }] })),
  });
  assert.deepEqual(timeline.steps.slice(0, 4).map((s) => s.exSpent), [100, 0, 180, 200]);
  assert.deepEqual(steady.beats.map((b) => b.spent), [100, 0, 180, 200]);
});

test('閃 EX1 advances both neighbors plus the rear ally only when a lightning ally is present', () => {
  checkPulls(run([kirika, sen, sasha, sedona], [9, 0, 10, 18], 'EX1'), [[0, 3], [2, 3], [3, 10]]);
  checkPulls(run([ana, sen, sasha, sedona], [9, 0, 10, 18], 'EX1'), [[0, 3], [2, 3]]);
});

test('閃 EX2 charges both neighbors unconditionally and counts water/lightning dual matches once', () => {
  const result = run([kirika, sen, sasha, sedona], [9, 0, 10, 18], 'EX2', { subAttrs: ['水', '', '', '水'] });
  checkPulls(result, [[0, 5], [3, 5]]);
  assert.equal(result.first.wasCharged, false);
  assert.deepEqual(result.first.chargeGrantedTo, ['キリカ', 'サーシャ']);
  assert.deepEqual([0, 2, 3].map((slot) => result.actions(slot)[0].wasCharged), [true, true, false]);
  assert.equal(result.steady.members[1].skillExUpRaw, 100);
  assert.equal(result.actions(1)[1].effExUp, result.first.effExUp + 100);
});

test('レミカ EX1 heals 24% per lightning ally and advances lightning, EX2 advances the two lanes to her right', () => {
  const keys = [sen, remika, kirika, sasha, sedona];
  const pos = [9, 0, 10, 12, 15];
  const heal = run(keys, pos, 'EX1');
  checkPulls(heal, [[2, 4]]);
  assert.equal(heal.first.partyHpPctAfterCast, 148);
  assert.equal(heal.first.shortenPct, 75);
  checkPulls(run(keys, pos, 'EX2'), [[2, 6], [3, 6]]);
});

test('Heal Drive sync groups casts, preserves manual Sister rows, respects capacity and survives backup', () => {
  const keys = [remika, 'アナ|賀正ウェルカム'];
  const { timeline } = run(keys, [0, 0], 'EX1', {
    initHealDrive: 'on', stepOverrides: { 2: { actions: { 0: 'EX1' } } },
  });
  const manual = { char: 'シスター', face: 'ヴィーナス', skill: 'アクティブ', uses: 1 };
  const sync = buildSyncedSkillRecords(db, timeline, [manual], 3, 2);
  assert.equal(sync.truncated, false);
  assert.equal(sync.records.length, 3);
  assert.deepEqual(sync.records[0], manual);
  assert.equal(sync.records[1].uses, 2);
  assert.equal(sync.records[1]._syncMeta.healDriveUses, 2);
  assert.equal(sync.records[2].skill, '賀正状態');
  const state = createDefaultState();
  state.skillRecords = sync.records;
  const restored = importBackupJson(exportBackupJson(state), createDefaultState()).state;
  assert.deepEqual(restored.skillRecords, sync.records);
  const full = buildSyncedSkillRecords(db, timeline, [manual], 1, 2);
  assert.equal(full.truncated, true);
  assert.deepEqual(full.records, [manual]);
  const off = run(keys, [0, 0], 'EX1');
  assert.deepEqual(buildSyncedSkillRecords(db, off.timeline, [], 30, 1).records, []);
});
