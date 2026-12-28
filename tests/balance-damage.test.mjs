import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createDefaultState, exportBackupJson, importBackupJson, switchActiveTeam } from '../src/state.js';
import { buildDbIndex, evaluateDamage, evaluateTimelineDamage, resolveSkillHealSpec } from '../src/engine/damageEngine.js';
import { simulateTimeline, buildSyncedSkillRecords } from '../src/engine/exLoopEngine.js';
import { evaluateRaidScore } from '../src/engine/raidEngine.js';

const db = JSON.parse(fs.readFileSync(new URL('../data/database.json', import.meta.url), 'utf8'));
const index = buildDbIndex(db);
const cards = new Map(db.cards.map((c) => [c.no, c]));

function makeParty(ids, skill) {
  const state = createDefaultState();
  const { members } = state.teams[0];
  for (const [i, id] of ids.entries()) {
    const { name: char, title: face } = cards.get(id);
    members[i] = { char, face, tier: 'C3' };
    state.damage.slots[i].skill = i === 0 ? skill : '';
    if (i === 0) state.skillRecords = [{ char, face, skill, uses: 1, overrides: {} }];
  }
  state.damage.sourceMode = 'manual';
  state.damage.autoRaidMechCut = false;
  state.exLoop.members[0].startAwake = skill.endsWith('+');
  Object.assign(state.exLoop.timeline, {
    steps: 1, initExOverride: 400, initPositions: [0, 0, 0, 0, 0],
    defaultActions: [skill.replace('+', ''), '普攻', '普攻', '普攻', '普攻'],
    raidAdvRushOnly: false,
  });
  return state;
}

// Compare manual entry, the actual EX turn, and the records sent back to manual mode.
function firstCast(state, evalCt = 0) {
  const manual = evaluateDamage(index, state);
  const timeline = simulateTimeline(index, state.teams[0], state.exLoop, manual, state.raid);
  const action = timeline.steps[0].actions[0];
  assert.equal(action.executed, state.damage.slots[0].skill);
  const { step } = timeline.steps.find((st) => st.totalCt === evalCt);
  const live = evaluateTimelineDamage(index, state, timeline, step, { includeStepSummaries: false });
  const { records, damageSnapshot } = buildSyncedSkillRecords(index, timeline, [], 30, step, state.damage);
  const copy = structuredClone(state);
  copy.skillRecords = records;
  damageSnapshot.slots.forEach((slot, i) => Object.assign(copy.damage.slots[i], slot));
  Object.assign(copy.damage.unison, { leader: damageSnapshot.unisonLeader, rush: damageSnapshot.unisonRush });
  const synced = evaluateDamage(index, copy);
  return { action, manual, live, synced, modes: [manual, live, synced] };
}

test('legacy targetNotes callers supply only the selected enemy in manual, EX and synced damage', () => {
  const state = makeParty(['002002', '052001', '008002', '101001', '012001'], 'EX2');
  for (const [count, target, cut] of [[1, 1, 0], [5, 1, 90], [5, 3, 0], [5, 5, 0]]) {
    Object.assign(state.raid, { round: 'r3', enemies: count, adv1: cut ? '雷' : '闇', adv2: '光' });
    Object.assign(state.damage, { enemyCount: count, target: '敌' + target, targetNotes: '', autoRaidMechCut: true });
    const base = firstCast(state);
    for (const [notes, expected] of [['', 450], [null, 450], [' ', 450], ['invalid', 450], [-1, 450], [0, 675], ['10', 675], [11, 450]]) {
      state.damage.targetNotes = notes;
      const { modes, live, synced } = firstCast(state);
      assert.equal(synced.totals.skillExp, live.totals.skillExp);
      for (const [i, result] of modes.entries()) {
        const c = result.charResults[0];
        assert.equal(c.skillTotalRate, expected, 'target notes ' + JSON.stringify(notes));
        assert.equal(c.skillHits, 1);
        assert.equal(c.skillRange, '目标+左右2');
        assert.equal(c.mechCut, cut);
        assert.equal(result.partyMeta.unisonCount, 5);
        assert.equal(result.totals.unisonExp, base.modes[i].totals.unisonExp);
        assert.equal(result.totals.normalExp, base.modes[i].totals.normalExp);
        let raw = 0;
        for (const e of c.perEnemy) {
          const hit = e.enemy <= count && Math.abs(e.enemy - target) <= 2;
          assert.equal(e.hitMask, Number(hit));
          // A legacy scalar provides no information about adjacent enemies.
          const rate = e.enemy === target ? expected : 450;
          const amount = hit ? c.effAtk * (rate / 100) * c.otherMult * (100 - cut) / 100 : 0;
          assert.ok(Math.abs(e.dmgRaw - amount) < 1e-6, 'enemy ' + e.enemy + ' at ' + notes + ' notes');
          raw += amount;
        }
        assert.equal(c.skillExp, Math.ceil(raw * 1.005));
        assert.equal(result.totals.skillExp, c.skillExp);
        assert.equal(evaluateRaidScore(result, { round: 'r3' }).maxDmg,
          c.skillExp + result.totals.normalExp + result.totals.unisonExp);
      }
    }
  }
});

test('夏サーシャ EX2 uses each hit enemy’s own notes, with global and slot-specific clamps in all three modes', () => {
  const state = makeParty(['002002'], 'EX2');
  const notes = [0, '10', 11, '', 2];
  const cases = [
    // global count, target, override, actual target, rates (0 = outside the hit mask)
    [5, 3, '', 3, [675, 675, 450, 450, 675]],
    [5, 1, '', 1, [675, 675, 450, 0, 0]],
    [5, 5, '', 5, [0, 0, 450, 450, 675]],
    [5, 5, 3, 3, [675, 675, 450, 0, 0]],
    [2, 5, '', 2, [675, 675, 0, 0, 0]],
    [2, 5, 5, 2, [675, 675, 450, 450, 0]],
    [1, 1, '', 1, [675, 0, 0, 0, 0]],
  ];
  for (const [enemyCount, target, override, effective, rates] of cases) {
    Object.assign(state.damage, { enemyCount, target: `敌${target}`, enemyNotes: notes });
    state.raid.enemies = enemyCount;
    state.damage.slots[0].enemyOverride = override;
    const { modes, live, synced } = firstCast(state);
    assert.equal(live.totals.skillExp, synced.totals.skillExp);
    for (const result of modes) {
      const c = result.charResults[0];
      assert.equal(c.targetEnemy, effective);
      assert.equal(c.skillTotalRate, rates[effective - 1]);
      assert.deepEqual(c.perEnemy.map(e => e.notes), [0, 10, 11, '', 2]);
      assert.deepEqual(c.perEnemy.map(e => e.skillRate), rates);
      assert.deepEqual(c.perEnemy.map(e => e.notesBoosted), rates.map(r => r === 675));
      let raw = 0;
      for (const [i, e] of c.perEnemy.entries()) {
        assert.equal(e.hitMask, Number(rates[i] > 0));
        const expected = c.effAtk * (rates[i] / 100) * c.otherMult;
        assert.ok(Math.abs(e.dmgRaw - expected) < 1e-6);
        raw += expected;
      }
      assert.equal(c.skillExp, Math.ceil(raw * 1.005));
      assert.equal(evaluateRaidScore(result, { round: 'r3' }).maxDmg,
        c.skillExp + result.totals.normalExp + result.totals.unisonExp);
    }
  }
  assert.deepEqual(notes, [0, '10', 11, '', 2]);
});

test('blank, negative and invalid notes never become 0 or leak to another lane', () => {
  const state = makeParty(['002002'], 'EX2');
  for (const values of [[-1, null, '  ', false, []], ['no', NaN, Infinity, '0xA', 10.1]]) {
    state.damage.enemyNotes = values;
    const c = evaluateDamage(index, state).charResults[0];
    assert.deepEqual(c.perEnemy.map(e => e.skillRate), [450, 450, 450, 450, 450]);
  }
  state.damage.enemyNotes = ['', 0, 23];
  state.damage.targetNotes = 5;
  assert.deepEqual(evaluateDamage(index, state).charResults[0].perEnemy.map(e => e.skillRate), [450, 675, 450, 450, 450]);
});

test('v3 migration clamps only the legacy scalar, respects cleared arrays and retains hidden notes across teams', () => {
  const raw = createDefaultState();
  const old = (damage, enemyCount, target, targetNotes) => {
    delete damage.enemyNotes;
    Object.assign(damage, { enemyCount, target, targetNotes });
  };
  old(raw.damage, 2, '敌5', '10');
  old(raw.teams[1].workspace.damage, 5, '敌4', 0);
  old(raw.teams[2].workspace.damage, 5, '敌1', ' ');
  Object.assign(raw.teams[3].workspace.damage, { enemyCount: 2, target: '敌5', enemyNotes: ['', '12', -1, null, 0, 666], targetNotes: 2 });
  Object.assign(raw.teams[4].workspace.damage, { enemyNotes: ['', '', '', '', ''], targetNotes: 7 });
  const state = importBackupJson(JSON.stringify({ format: 'kurusta-web-v3', state: raw }), createDefaultState()).state;
  assert.equal(state.damage.target, '敌2');
  assert.deepEqual(state.damage.enemyNotes, ['', 10, '', '', '']);
  assert.ok(!Object.hasOwn(state.damage, 'targetNotes'));
  state.damage.enemyNotes[1] = '';
  switchActiveTeam(state, 1, index);
  assert.deepEqual(state.damage.enemyNotes, ['', '', '', 0, '']);
  switchActiveTeam(state, 2, index);
  assert.deepEqual(state.damage.enemyNotes, ['', '', '', '', '']);
  switchActiveTeam(state, 3, index);
  assert.equal(state.damage.target, '敌2');
  assert.deepEqual(state.damage.enemyNotes, ['', 12, '', '', 0]);
  state.damage.enemyCount = 5;
  state.damage.target = '敌5';
  assert.equal(evaluateDamage(index, state).targetNotes, 0);
  const backup = exportBackupJson(state);
  assert.ok(!backup.includes('"targetNotes"'));
  const restored = importBackupJson(backup, createDefaultState()).state;
  assert.deepEqual(restored.damage.enemyNotes, ['', 12, '', '', 0]);
  for (const ti of [4, 0]) {
    switchActiveTeam(restored, ti, index);
    assert.deepEqual(restored.damage.enemyNotes, ['', '', '', '', '']);
  }
});

test('damage-only notes cast permits EX snapshot sync without dropping manual records or enabling idle steps', () => {
  const state = makeParty(['002002'], 'EX2');
  state.damage.enemyNotes = [1, 20, 3, 12, 0];
  const manual = { char: 'ラファエロ', face: 'カリスマ藝術家', skill: 'EX1', uses: 2, overrides: { 1: { val: 15 } } };
  const stale = { ...manual, _syncSource: 'exloop', skill: 'EX2' };
  const tl = simulateTimeline(index, state.teams[0], state.exLoop, evaluateDamage(index, state), state.raid);
  const sync = result => buildSyncedSkillRecords(index, result, [manual, stale], 30, 1, state.damage);
  const actual = sync(tl);
  assert.equal(actual.notesRateOnly, true);
  assert.equal(actual.exCount, 0);
  assert.equal(actual.damageSnapshot.slots[0].skill, 'EX2');
  assert.deepEqual(actual.records, [manual]);
  assert.equal(sync({ ...tl, steps: [] }).notesRateOnly, false);
  for (const action of ['普攻', '蓄力', 'EX1']) {
    state.exLoop.timeline.defaultActions[0] = action;
    const other = simulateTimeline(index, state.teams[0], state.exLoop, evaluateDamage(index, state), state.raid);
    assert.equal(sync(other).notesRateOnly, false, action);
  }
});

test('帯電, Sister triggers and EX sync use the selected enemy; 百合 follows the same selection at 12', () => {
  const thunder = makeParty(['048004'], 'EX2');
  thunder.teams[0].sister1 = '煌嶺';
  thunder.exLoop.timeline.sisterInitGauge = [250, 0];
  thunder.damage.enemyNotes = [23, 22, '', 12, 0];
  for (const target of [1, 2, 3]) {
    thunder.damage.target = `敌${target}`;
    const { manual, live, synced, action } = firstCast(thunder);
    const enabled = target === 1;
    for (const result of [manual, live, synced]) {
      assert.equal(result.enemyMarkTotals[target - 1], enabled ? 20 : 0);
    }
    assert.equal(action.enemyStatusAtCast.帯電, +enabled);
    const tl = simulateTimeline(index, thunder.teams[0], thunder.exLoop, manual, thunder.raid);
    assert.equal(tl.steps[0].sisterEvents.some(e => e.name === '煌嶺'), enabled);
  }
  const lily = makeParty(['139001'], 'EX2+');
  lily.damage.enemyNotes = [11, 12, '', 23, 10];
  lily.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX1' } } };
  for (const target of [1, 2, 3]) {
    lily.damage.target = `敌${target}`;
    const tl = simulateTimeline(index, lily.teams[0], lily.exLoop, evaluateDamage(index, lily), lily.raid);
    assert.ok(tl.steps[1].actions[0].enemyStatusAtCast.百合 > 0);
    const live = evaluateTimelineDamage(index, lily, tl, 2);
    assert.equal(live.charResults[0].skillBaseRate, target === 2 ? 855 : 795);
  }
});

test('12/28 ATK buffs apply to the intended allies and preserve duration and marks', () => {
  for (const [ids, skill, expected, duration] of [
    [['002002', '008002', '052001'], 'EX1', [124, 0, 0], 40],
    [['008002', '002002', '052001'], 'EX2', [327 + 45 * 2, 327 + 45 * 2, 0], 40],
    [['052001', '002002', '012001'], 'EX1', [150, 150, 0], 40],
    // リーリア has ネビュラ as a second affiliation. サーシャ is 魔族 but does not belong to ネビュラ.
    [['052001', '026001', '002002'], 'EX2', [240, 240, 0], 30],
    [['052001', '002002'], 'EX2', [120, 0], 30],
    [['012001', '046001', '008002'], 'EX1', [225, 225, 0], 40],
    [['054001', '046001', '052001'], 'EX2', [450, 450, 0], 30],
    [['101001', '008002', '012001', '052001'], 'EX2', [200, 200, 200, 0], 40],
    [['043002', '052001', '046001'], 'EX2', [300, 300, 0], 30],
    [['043002', '052001', '046001'], 'EX2+', [450, 450, 0], 30],
  ]) {
    const { modes, live } = firstCast(makeParty(ids, skill));
    const key = cards.get(ids[0]).key + '|' + skill;
    for (const mode of modes) {
      assert.deepEqual(mode.charResults.slice(0, ids.length).map((c) => c.skillAtkBuff), expected, key);
      if (ids[0] === '043002') {
        assert.deepEqual(mode.charResults[0].perEnemy.map((e) => e.markPct), [0, 20, 20, 20, 0]);
        assert.equal(mode.charResults[1].perEnemy[2].markPct, 0);
      }
    }
    const atk = live.timelineEval.buffInstances.filter((b) => b.skillKey === key && b.type === '加攻');
    assert.ok(atk.length > 0 && atk.every((b) => b.durationCt === duration), key);
  }
});

test('シルヴィ and ジグ count allies satisfying either condition once, including the caster', () => {
  // 神族+雷, 神族, 雷, neither
  const sylvie = firstCast(makeParty(['101001', '008002', '012001', '052001'], 'EX1'));
  for (const mode of sylvie.modes) {
    assert.deepEqual(mode.charResults[0].perEnemy.map((e) => e.vulnPct), [0, 0, 8 * 3, 0, 0]);
  }
  // 人間+炎, 炎, 人間, neither
  for (const [skill, value] of [['EX2', 8], ['EX2+', 10]]) {
    const state = makeParty(['128001', '052001', '046001', '002002'], skill);
    state.exLoop.members[0].initCounter = 2;
    const { manual, live, synced } = firstCast(state);
    const buff = live.timelineEval.buffInstances.find((b) => b.type === '暴伤' && b.effSlot === 1);
    assert.deepEqual([buff.value, buff.refUsed, buff.durationCt], [value, 3, 20]);
    assert.equal(manual.evaluatedRecords[0].slots[0].contrib, value * 3);
    for (const mode of [live, synced]) {
      const extra = skill === 'EX2+' ? 2 * 20 : 0;
      assert.deepEqual(mode.charResults.slice(0, 4).map((c) => c.critPct), [150 + value * 3 + extra, 150, 150, 150]);
    }
  }
});

test('ミネコ EX2 vulnerability requires the caster and at least one teammate in unison', () => {
  const ids = ['114001', '052001', '046001', '008002', '012001'];
  for (const n of [1, 2, 3, 5]) {
    const { modes } = firstCast(makeParty(ids.slice(0, n), 'EX2'));
    for (const mode of modes) {
      assert.deepEqual(mode.charResults[0].perEnemy.map((e) => e.vulnPct), [0, 0, n >= 2 ? n * 20 : 0, 0, 0]);
    }
  }
  const inactive = makeParty(ids, 'EX2');
  inactive.damage.slots[0].acting = '否';
  assert.equal(evaluateDamage(index, inactive).charResults[1].perEnemy[2].vulnPct, 0);
});

test('レミカ EX1 heals 24% per 雷 ally and converts the same amount through Heal Drive', () => {
  const state = makeParty(['060001', '008004', '101001', '052001'], 'EX1');
  const skill = index.skillByKey.get('レミカ|電撃熱唱の歌姫|EX1');
  assert.equal(resolveSkillHealSpec(skill).coef, 24);
  assert.equal(resolveSkillHealSpec({ ...skill, fullText: '' }).coef, 24);
  Object.assign(state.exLoop.timeline, { fohActive: false, initHealDrive: 'off' });
  const { action } = firstCast(state);
  assert.equal(action.partyHpPctAfterCast - action.partyHpPctBeforeCast, 2 * 24);

  state.exLoop.timeline.initHealDrive = 'on';
  state.skillRecords.push({ char: 'アナ', face: '賀正ウェルカム', skill: '賀正状態', uses: 1, overrides: {} });
  for (const mode of firstCast(state).modes) {
    assert.deepEqual(mode.healDrive, { active: true, layers: 1, totalHeal: 48, atkBonus: 72 });
    assert.equal(mode.charResults[0].skillAtkBuff, 72);
  }
});

test('レミカ keeps the 25CT Heal Drive layer separate from 賀正状態 (15CT) and EX2 ATK (30CT) after sync', () => {
  for (const skill of ['EX1', 'EX2']) {
    const state = makeParty(['060001', '008004', '101001', '052001', '046001'], skill);
    Object.assign(state.exLoop.timeline, {
      steps: 12, ctMode: 'max', initHealDrive: 'on', initPositions: [0, 0, 0, 24, 25],
      stepOverrides: { 1: { actions: { 0: skill } } }, defaultActions: Array(5).fill('普攻'),
    });
    for (const ct of [24, 25, 34]) {
      const { live, synced } = firstCast(state, ct);
      const healAtk = ct < 25 ? (skill === 'EX1' ? 72 : 105) : 0;
      const ownAtk = ct < 30 && skill === 'EX2' ? 120 : 0;
      for (const mode of [live, synced]) {
        assert.equal(mode.partyMeta.healDriveActive, false);
        assert.equal(mode.healDrive.atkBonus, healAtk);
        assert.equal(mode.charResults[0].skillAtkBuff, ownAtk + healAtk);
        assert.equal(mode.charResults[1].skillAtkBuff, healAtk);
      }
    }
  }
});
