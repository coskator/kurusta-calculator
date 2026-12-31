import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDbIndex, evaluateDamage, evaluateTimelineDamage } from '../src/engine/damageEngine.js';
import { buildSyncedSkillRecords, simulateTimeline } from '../src/engine/exLoopEngine.js';
import { createDefaultState, exportBackupJson, importBackupJson, reorderTeamSlots, switchActiveTeam } from '../src/state.js';
import { renderExLoopPage } from '../src/ui/exLoopView.js';

const db = buildDbIndex(JSON.parse(fs.readFileSync(new URL('../data/database.json', import.meta.url), 'utf8')));
const pater = 'パテル|死神の謹賀新年';
const kourei = '煌嶺|女帝新春モード';
const thunder = 'マハムート|降誕の聖夜竜';
const ana = 'アナ《煌炎》|煌炎の超天使';
const lily = 'ラファエロ|カリスマ藝術家';
const sasha = 'サーシャ|夏のお姉ちゃん♪';

function party(keys = [pater], actions = ['EX1'], overrides = {}) {
  const state = createDefaultState();
  state.skillRecords = [];
  const team = state.teams[0];
  team.sister1 = team.sister2 = '';
  const cfg = state.exLoop;
  const defaultActions = Array(5).fill('普攻');
  for (let i = 0; i < 5; i++) {
    const [char = '', face = ''] = (keys[i] || '').split('|');
    if (keys[i]) assert.ok(db.cardByKey.has(keys[i]), keys[i]);
    Object.assign(team.members[i], { char, face, tier: 'C3', atk: 1000, customStats: true });
    Object.assign(cfg.members[i], { tier: 'C3', ctMinOverride: 5, ctMaxOverride: 5, initAwakeGauge: 0,
      initCounter: keys[i] === pater ? 20 : '' });
    defaultActions[i] = actions[i] || '普攻';
    Object.assign(state.damage.slots[i], { acting: keys[i] ? '是' : '否', skill: actions[i] || '仅普攻',
      element: '普通', stun: '是', crit: '否', mechCut: 0 });
  }
  Object.assign(state.damage, { sourceMode: 'timeline', target: '敌3', enemyCount: 5, enemyNotes: [23, 11, '', 16, 0] });
  Object.assign(cfg.timeline, { steps: 6, initPositions: [0, 0, 0, 0, 0], initExOverride: 400,
    defaultActions, stepOverrides: overrides, sisterActiveMode: 'off' });
  return state;
}

function run(state) {
  const base = evaluateDamage(db, state);
  const tl = simulateTimeline(db, state.teams[state.activeTeamIndex], state.exLoop, base, state.raid);
  const live = (n = 1) => evaluateTimelineDamage(db, state, tl, n, { includeStepSummaries: false });
  const sync = (n = 1) => {
    const copy = structuredClone(state);
    const result = buildSyncedSkillRecords(db, tl, copy.skillRecords, 30, n, copy.damage);
    const snap = result.damageSnapshot;
    copy.skillRecords = result.records;
    Object.assign(copy.damage, { sourceMode: 'manual', syncedTarget: snap.target });
    snap.slots.forEach((s, i) => Object.assign(copy.damage.slots[i], s));
    Object.assign(copy.damage.unison, { leader: snap.unisonLeader, rush: snap.unisonRush });
    return { copy, result, manual: evaluateDamage(db, copy) };
  };
  const html = (inkPickerOpen = false) => renderExLoopPage({ inkPickerOpen, state, dbIndex: db, baseDamageEval: base, damageEval: base, timelineForDamage: tl });
  return { base, tl, live, sync, html };
}

test('Changing one EX target replays only its lane and subsequent ink; each step defaults independently', () => {
  const s = party([pater], ['EX1'], { 1: { target: '敌1' }, 2: { target: '敌5' }, 3: { target: '敌1' } });
  const before = run(s);
  assert.deepEqual(before.tl.steps.map((st) => st.targetEnemy), [1, 5, 1, 3, 3, 3]);
  assert.deepEqual(before.tl.steps.slice(0, 4).map((st) => st.awakeSnapshot.inkZone.fronts), [
    [11, 16, 16, 16, 16], [11, 16, 16, 16, 11], [6, 16, 16, 16, 11], [6, 16, 11, 16, 11],
  ]);
  assert.equal(before.live(1).charResults[0].perEnemy[0].inkBonus, 6);
  assert.equal(before.live(2).charResults[0].stunPct, 200);
  const result = evaluateTimelineDamage(db, s, before.tl, 2);
  assert.equal(result.timelineEval.targetOverride, 5);
  assert.equal(result.defaultTargetNum, 3);
  assert.equal(result.targetGlobalNum, 5);
  assert.equal(result.targetNotes, 0);
  assert.deepEqual(result.timelineEval.stepSummaries.map((x) => x.targetEnemy), [1, 5, 1, 3, 3, 3]);
  assert.equal(result.timelineEval.axisGrandTotal, before.tl.steps.reduce((v, st) => v + before.live(st.step).totals.grandTotalExp, 0));
  s.exLoop.timeline.stepOverrides[2].target = '敌4';
  const after = run(s);
  assert.deepEqual(after.tl.steps[0], before.tl.steps[0]);
  assert.deepEqual(after.tl.steps[2].actions[0].inkZoneAtCast.fronts, [11, 16, 16, 11, 16]);
  assert.deepEqual(after.tl.steps.map((st) => st.actions[0].inkTarget), [1, 4, 1, 3, 3, 3]);
  assert.equal(after.live(2).charResults[0].stunPct, 207.5);
  assert.equal(s.damage.target, '敌3');
});

test('Targets survive hiding lanes, saving, team switching and reordering. Invalid overrides fall back safely', () => {
  const s = party([pater], ['EX1'], { 1: { target: '敌5', returnCt: { 0: 6 } },
    2: { target: 4 }, 3: { target: '敌0' }, 4: { target: ['敌5'] }, 5: { target: '敌8' } });
  s.damage.enemyCount = s.raid.enemies = 2;
  s.damage.target = '敌1';
  const clamped = run(s);
  assert.equal(clamped.live().targetClampedFrom, 5);
  assert.deepEqual(clamped.tl.steps.map((st) => st.targetEnemy), [2, 2, 1, 1, 1, 1]);
  assert.equal(clamped.tl.steps[0].actions[0].targetNotes, 11);
  assert.deepEqual(clamped.tl.steps[0].awakeSnapshot.inkZone.fronts, [16, 11, 16, 16, 16]);
  switchActiveTeam(s, 1, db);
  assert.deepEqual(s.exLoop.timeline.stepOverrides, {});
  s.exLoop.timeline.stepOverrides[1] = { target: '敌3' };
  const loaded = importBackupJson(exportBackupJson(s), createDefaultState()).state;
  switchActiveTeam(loaded, 0, db);
  const ovr = loaded.exLoop.timeline.stepOverrides;
  assert.equal(ovr[1].target, '敌5');
  assert.equal(ovr[2].target, '敌4');
  for (const n of [3, 4, 5]) assert.equal(ovr[n].target, undefined);
  loaded.damage.enemyCount = loaded.raid.enemies = 5;
  reorderTeamSlots(loaded, [1, 0, 2, 3, 4]);
  const replay = run(loaded);
  assert.equal(replay.tl.steps[0].actions[0].slotIdx, 1);
  assert.equal(replay.tl.steps[0].actions[0].targetNotes, 0);
  assert.deepEqual(replay.tl.steps.map((st) => st.targetEnemy), [5, 4, 1, 1, 1, 1]);
  assert.deepEqual(loaded.exLoop.timeline.stepOverrides[1], { target: '敌5', returnCt: { 1: 6 } });
  switchActiveTeam(loaded, 1, db);
  assert.equal(loaded.exLoop.timeline.stepOverrides[1].target, '敌3');
});

test('Legacy targets and scalar notes stay on the original lane when an override is introduced', () => {
  const s = party();
  delete s.damage.enemyNotes;
  Object.assign(s.damage, { target: '敌5', enemyCount: 2, targetNotes: 19 });
  const old = importBackupJson(JSON.stringify({ format: 'kurusta-web-v3', state: s }), createDefaultState()).state;
  assert.deepEqual(old.damage.enemyNotes, ['', 19, '', '', '']);
  assert.equal(run(old).tl.steps.every((st) => st.targetOverride === null && st.targetEnemy === 2), true);
  old.exLoop.timeline.stepOverrides[1] = { target: '敌1' };
  const { live, tl } = run(old);
  assert.equal(live(1).targetNotes, '');
  assert.equal(live(2).targetNotes, 19);
  assert.equal(tl.steps[0].actions[0].targetNotes, '');
  assert.equal(tl.steps[1].actions[0].targetNotes, 19);
});

test('Waiting, charging, EX shortfall and vacant teams never expand ink or fabricate a target-only sync', () => {
  for (const action of ['Unison', '蓄力', 'EX1']) {
    const s = party([pater, kourei], [action], { 1: { target: '敌5' } });
    s.exLoop.timeline.initPositions[1] = 3;
    s.exLoop.timeline.initExOverride = 0;
    const { tl, live, sync } = run(s);
    const st = tl.steps[0];
    const a = st.actions[0];
    assert.deepEqual(st.awakeSnapshot.inkZone.fronts, [16, 16, 16, 16, 16]);
    assert.equal(st.targetEnemy, 5);
    assert.equal(sync(1).result.targetOnly, false);
    assert.equal(live(1).totals.skillExp, 0);
    if (action === 'EX1') {
      assert.ok(a.failReason);
      assert.equal(a.executed, '普攻');
      assert.equal(a.targetEnemy, 5);
      assert.ok(live(1).totals.normalExp > 0);
    } else {
      assert.equal(a.executed, action);
      assert.equal(a.targetEnemy, 0);
      assert.equal(live(1).totals.normalExp, 0);
    }
  }
  const empty = run(party([], [], { 1: { target: '敌1' } }));
  assert.equal(empty.tl.steps.length, 0);
  assert.equal(buildSyncedSkillRecords(db, empty.tl).damageSnapshot, null);
});

test('EX2+ expands eight only in the caster lane and grants 1CT weakness there while all-target vulnerability stays global', () => {
  const s = party([pater, kourei, 'シャロン|スイートホワイト', 'ヴィーナス|夏空の一番星'], ['EX2+'], { 1: { target: '敌5' } });
  s.exLoop.members[0].startAwake = true;
  for (const limit of ['', 2]) {
    s.damage.slots[0].enemyOverride = limit;
    const { live, tl, sync } = run(s);
    const lane = limit || 5;
    const expected = [1, 2, 3, 4, 5].map((k) => k === lane);
    const st = tl.steps[0];
    assert.equal(st.actions[0].targetEnemy, lane);
    assert.equal(st.actions[0].inkTarget, lane);
    assert.equal(st.actions[1].targetEnemy, 5);
    assert.deepEqual(st.awakeSnapshot.inkZone.fronts, expected.map((b) => b ? 8 : 16));
    for (const ev of [live(), sync().manual]) {
      const owner = ev.charResults[0];
      assert.equal(owner.targetEnemy, lane);
      assert.deepEqual(owner.perEnemy.map((e) => e.hitMask), expected.map(Number));
      assert.deepEqual(ev.unison.enemies.map((e) => e.elemPct), expected.map((b) => b ? 150 : 100));
      assert.ok(owner.perEnemy.every((e) => e.vulnPct === owner.perEnemy[0].vulnPct && e.vulnPct > 0));
    }
    assert.equal(live(2).charResults[0].elemPct, 100);
  }
});

test('Synchronized ink keeps the selected lane and distinct attack/unison snapshots without changing the axis default', () => {
  const s = party([pater, kourei], ['EX1', '普攻'], { 1: { target: '敌5' }, 3: { target: '敌1' } });
  s.damage.enemyNotes[4] = 12;
  const { tl, live, sync } = run(s);
  const { copy, result, manual } = sync();
  assert.equal(result.damageSnapshot.target, '敌5');
  assert.equal(result.damageSnapshot.slots[0].syncedInk.target, 5);
  assert.equal(copy.damage.target, '敌3');
  assert.equal(copy.damage.syncedTarget, '敌5');
  const restored = importBackupJson(exportBackupJson(copy), createDefaultState()).state;
  for (const ev of [live(), manual, evaluateDamage(db, restored)]) {
    assert.equal(ev.targetGlobalNum, 5);
    assert.equal(ev.defaultTargetNum, 3);
    assert.equal(ev.charResults[0].stunPct, 200);
    assert.equal(ev.charResults[1].stunPct, 207.5);
    assert.equal(ev.unison.enemies[4].inkBonus, 7.5);
    assert.equal(ev.charResults[1].normalExp, live().charResults[1].normalExp);
  }
  for (const mode of ['manual', 'timeline']) {
    restored.damage.sourceMode = mode;
    const replay = run(restored);
    const sequence = (timeline) => timeline.steps.map((st) => [st.targetEnemy, st.awakeSnapshot.inkZone?.fronts]);
    assert.deepEqual(sequence(replay.tl), sequence(tl));
    assert.equal(replay.live(2).targetGlobalNum, 3);
  }
});

test('Directed vulnerability stacks stay at their original targets, expire separately and affect subsequent normals', () => {
  const s = party([thunder], ['普攻'], {
    1: { target: '敌1', actions: { 0: 'EX1' } }, 2: { target: '敌5', actions: { 0: 'EX1' } },
    3: { target: '敌1', actions: { 0: 'EX1' } }, 4: { target: '敌1' },
  });
  const { live, sync, tl } = run(s);
  const values = (ev) => ev.charResults[0].perEnemy.map((e) => e.vulnPct);
  assert.equal(tl.steps[4].totalCt, 20);
  for (const [step, expected] of [[3, [16, 0, 0, 0, 8]], [4, [16, 0, 0, 0, 8]], [5, [8, 0, 0, 0, 8]]]) {
    assert.deepEqual(values(live(step)), expected);
    assert.deepEqual(values(sync(step).manual), expected);
  }
  assert.deepEqual(sync(3).result.records.map((r) => [r.target, r.uses]), [['敌1', 2], ['敌5', 1]]);
  const hit = live(4).charResults[0];
  s.exLoop.timeline.stepOverrides[4].target = '敌2';
  const miss = run(s).live(4).charResults[0];
  assert.equal(hit.targetEnemy, 1);
  assert.equal(miss.targetEnemy, 2);
  assert.ok(hit.normalExp > miss.normalExp);
  assert.deepEqual(miss.perEnemy.map((e) => e.vulnPct), values(live(4)));
});

test('A full-field attack can leave directed marks on different neighbours without moving or doubling them on sync', () => {
  const s = party([ana], ['EX2'], { 1: { target: '敌1' }, 2: { target: '敌5' } });
  for (const lane of [2, 5]) {
    s.exLoop.timeline.stepOverrides[2].target = `敌${lane}`;
    const { live, sync } = run(s);
    const expected = lane === 5 ? [20, 20, 0, 20, 20] : [20, 20, 20, 0, 0];
    for (const ev of [live(2), sync(2).manual]) {
      assert.deepEqual(ev.enemyMarkTotals, expected);
      assert.deepEqual(ev.charResults[0].perEnemy.map((e) => e.hitMask), [1, 1, 1, 1, 1]);
    }
    assert.equal(sync(2).manual.charResults[0].skillAtkBuff, live(2).charResults[0].skillAtkBuff);
    assert.deepEqual(live(3).enemyMarkTotals, expected);
    assert.deepEqual(sync(3).manual.enemyMarkTotals, expected);
  }
});

test('Sister directed enemy debuffs remember each activation, including after another target acts', () => {
  const s = party([thunder], ['普攻'], {
    1: { target: '敌1', sister1Trigger: 'on' }, 2: { target: '敌4', sister1Trigger: 'on' },
  });
  s.teams[0].sister1 = 'プトラ';
  s.exLoop.timeline.sisterInitGauge = 100;
  const { live, sync } = run(s);
  for (const ev of [live(3), sync(3).manual]) {
    assert.equal(ev.targetGlobalNum, 3);
    assert.deepEqual(ev.charResults[0].perEnemy.map((e) => e.vulnPct), [5, 0, 0, 5, 0]);
  }
});

test('Sasha uses each hit lane’s notes while the selected enemy and local count determine the actual range', () => {
  const s = party([sasha], ['EX2'], { 1: { target: '敌5' } });
  for (const [limit, expected] of [['', [0, 0, 450, 450, 675]], [2, [450, 450, 0, 0, 0]]]) {
    s.damage.slots[0].enemyOverride = limit;
    const { live, sync, tl } = run(s);
    assert.equal(tl.steps[0].actions[0].targetEnemy, limit || 5);
    for (const ev of [live(), sync().manual]) {
      assert.equal(ev.targetGlobalNum, 5);
      assert.equal(ev.charResults[0].targetEnemy, limit || 5);
      assert.deepEqual(ev.charResults[0].perEnemy.map((e) => e.skillRate), expected);
    }
  }
});

test('帯電, its Sister trigger and synchronized marks use the selected caster lane', () => {
  const s = party([thunder], ['EX2']);
  s.teams[0].sister1 = '煌嶺';
  Object.assign(s.exLoop.timeline, { sisterInitGauge: 100, sisterActiveMode: 'auto' });
  for (const [target, limit, active] of [[1, '', true], [2, '', false], [5, 1, true], [3, '', false]]) {
    s.damage.slots[0].enemyOverride = limit;
    s.exLoop.timeline.stepOverrides[1] = { target: `敌${target}` };
    const { tl, live, sync } = run(s);
    const st = tl.steps[0];
    assert.equal(st.actions[0].enemyStatusAtCast.帯電, Number(active));
    assert.equal(st.sisterEvents.some((ev) => ev.name === '煌嶺'), active);
    for (const ev of [live(), sync().manual]) assert.deepEqual(ev.enemyMarkTotals, [active ? 20 : 0, 0, 0, 0, 0]);
  }
});

test('Lily cannot jump lanes. EX2+ checks a live EX1 hit and that enemy’s notes at the 12 threshold', () => {
  const s = party([lily], ['EX2+'], { 1: { target: '敌1', actions: { 0: 'EX1' } } });
  s.damage.enemyNotes = [12, 11, 23, 23, 23];
  s.exLoop.members[0].startAwake = true;
  for (const [target, rate] of [[1, 855], [2, 795], [3, 750], [5, 750]]) {
    s.exLoop.timeline.stepOverrides[2] = { target: `敌${target}` };
    const { live, sync } = run(s);
    for (const ev of [live(2), sync(2).manual]) {
      assert.equal(ev.charResults[0].skillTotalRate, rate);
      assert.equal(ev.charResults[0].elemPct, target === 1 ? 150 : 100);
    }
  }
});

test('The same Rafael hit can contain flower, bud and unmarked enemies. Only flowers get EX2+ weakness in order', () => {
  for (const awake of [false, true]) {
    const s = party([lily, 'アポロ|フレイムフォーム', '蛍火|烈火の料理人'], ['EX2'], {
      1: { target: '敌2', actions: { 0: 'EX1' } }, 2: { target: '敌4', leader: 1 },
    });
    s.exLoop.members[0].startAwake = awake;
    s.damage.enemyNotes = [12, 11, '', 16, 18];
    const { tl, live, sync } = run(s);
    const act = tl.steps[1].actions[1];
    assert.equal(act.executed, awake ? 'EX2+' : 'EX2');
    assert.deepEqual(act.lilyEnemiesAtCast, [1, 2, 3]);
    const { copy, manual } = sync(2);
    const restored = importBackupJson(exportBackupJson(copy), createDefaultState()).state;
    const weak = [awake ? 150 : 100, 100, 100, 100, 100];
    const rates = awake ? [855, 795, 795, 750, 750] : [660, 630, 630, 600, 600];
    for (const ev of [live(2), manual, evaluateDamage(db, restored)]) {
      const owner = ev.charResults[0];
      assert.equal(owner.skillTotalRate, rates[3]);
      assert.deepEqual(owner.perEnemy.map((e) => e.lilyStatus), ['flower', 'bud', 'bud', 'none', 'none']);
      assert.deepEqual(owner.perEnemy.map((e) => e.skillRate), rates);
      assert.deepEqual(owner.perEnemy.map((e) => e.elemPct), weak);
      assert.deepEqual(ev.unison.enemies.map((e) => e.elemPct), weak);
      assert.equal(owner.skillExp, live(2).charResults[0].skillExp);
      if (awake) {
        assert.deepEqual(ev.charResults[1].perEnemy.map((e) => e.elemPct), Array(5).fill(100));
        assert.deepEqual(ev.charResults[2].perEnemy.map((e) => e.elemPct), weak);
      }
    }
    assert.equal(live(3).unison.enemies[0].elemPct, 100);
  }
});

test('Rafael counts repeated lanes once and expires each application independently at exactly 50CT', () => {
  const s = party([lily], ['普攻'], {
    1: { target: '敌1', actions: { 0: 'EX1' } }, 2: { target: '敌3', actions: { 0: 'EX1' } },
    11: { target: '敌5', actions: { 0: 'EX2' } }, 12: { target: '敌3', actions: { 0: 'EX2' } },
  });
  s.exLoop.timeline.steps = 12;
  const { tl, live, sync } = run(s);
  for (const [step, ct, lanes] of [[1, 0, [1, 2]], [2, 5, [1, 2, 3, 4]], [11, 50, [2, 3, 4]], [12, 55, []]]) {
    const st = tl.steps[step - 1];
    assert.equal(st.totalCt, ct);
    assert.deepEqual(st.actions[0].lilyEnemiesAtCast, lanes);
    assert.equal(st.actions[0].enemyStatusAtCast.百合, lanes.length);
  }
  for (const [step, rates] of [[11, [600, 630, 630, 660, 600]], [12, Array(5).fill(600)]]) {
    for (const ev of [live(step), sync(step).manual]) assert.deepEqual(ev.charResults[0].perEnemy.map((e) => e.skillRate), rates);
  }
  s.exLoop.timeline.stepOverrides[2].target = '敌1';
  const repeat = run(s);
  assert.equal(repeat.live(2).charResults[0].skillHits, 5);
  assert.deepEqual(repeat.tl.steps[1].actions[0].lilyEnemiesAtCast, [1, 2]);
  const legacy = party([lily], ['EX2+（强化）']);
  legacy.damage.sourceMode = 'manual';
  assert.deepEqual(run(legacy).base.charResults[0].perEnemy.map((e) => e.skillRate), Array(5).fill(855));
});

test('A normal with a pinned target can be copied without deleting manual entries or overriding later targets', () => {
  const s = party([thunder], ['普攻'], { 1: { target: '敌4' } });
  s.skillRecords = [{ char: 'マハムート', face: '降誕の聖夜竜', skill: 'EX1', uses: 1, target: '敌2', overrides: {} }];
  const { result, manual, copy } = run(s).sync();
  assert.equal(result.targetOnly, true);
  assert.deepEqual(result.records, s.skillRecords);
  assert.equal(manual.charResults[0].targetEnemy, 4);
  assert.equal(run(copy).live(2).targetGlobalNum, 3);
});

test('The axis keeps selectable enemies and fronts without repeating ink bonuses in action cells', () => {
  const s = party([pater], ['EX1'], { 1: { target: '敌5' } });
  s.damage.enemyCount = s.raid.enemies = 3;
  const partial = run(s).html();
  assert.equal((partial.match(/data-tl-enemy-notes=/g) || []).length, 3);
  assert.equal((partial.match(/data-tl-target=/g) || []).length, 6);
  const options = partial.match(/data-tl-target="1"[^>]*>([\s\S]*?)<\/select>/)[1];
  assert.match(options, /跟随全局·敌3/);
  assert.match(options, /value="敌3" selected/);
  assert.doesNotMatch(options, /value="敌[45]"/);
  assert.doesNotMatch(partial, /data-tl-ink-lane=|tl-ink-level|tl-lane-labels/);
  assert.match(partial, /id="btn-tl-ink-picker"/);
  const expanded = run(s).html(true);
  assert.doesNotMatch(expanded, /data-tl-target=/);
  assert.match(expanded, /data-tl-ink-fronts="1"[^>]*16 \/ 16 \/ 11 \/ 16 \/ 16/);
  const quick = expanded.match(/data-tl-ink-fronts="1"[^>]*>([\s\S]*?)<\/div>/)[1];
  assert.equal((quick.match(/data-tl-ink-lane=/g) || []).length, 5);
  assert.match(quick, /data-tl-ink-lane="3"[^>]*aria-pressed="true">11<\/button>/);
  assert.equal((quick.match(/data-tl-ink-lane="[45]" disabled/g) || []).length, 2);
  for (const [lv, assume, stun, expected] of [
    [20, false, '是', 200], [20, true, '是', 206], [20, true, '否', 100], [100, false, '是', 230],
  ]) {
    s.exLoop.members[0].initCounter = lv;
    s.damage.inkAssumeInside = assume;
    s.damage.slots[0].stun = stun;
    const { html, live } = run(s);
    const cells = html().match(/<td class="ex-cell-act\b[^>]*>[\s\S]*?<\/td>/g);
    assert.ok(cells?.length);
    assert.doesNotMatch(cells.join(''), /tl-ink-cast|data-tl-ink-step|缺ノーツ|试算|未眩晕|区外|未展开|\+\d+(?:\.\d+)?%|本槽敌/);
    assert.equal(live().charResults[0].stunPct, expected);
  }
  s.damage.slots[0].enemyOverride = 2;
  assert.match(run(s).html(), /本槽敌2<\/div>/);
});

test('Max ink stays in the summary. Quick mode shows covered lanes with no numeric zero grid', () => {
  const s = party([pater], ['EX1'], { 1: { target: '敌3' } });
  s.exLoop.members[0].initCounter = 100;
  s.damage.timelineEvalStep = 1;
  const { html } = run(s);
  for (const quick of [false, true]) {
    const markup = html(quick);
    const rows = markup.match(/<td class="mono text-center ex-cell-step"[^>]*>([\s\S]*?)<\/td>/g);
    assert.equal(rows.length, 6);
    assert.equal((markup.match(/#1 步末 · 墨染 LV100 · 全覆盖/g) || []).length, 1);
    for (const row of rows) {
      assert.doesNotMatch(row.replace(/<[^>]+>/g, ''), /墨100|墨染 LV100|默认3/);
      assert.equal((row.match(/data-tl-ink-lane=/g) || []).length, quick ? 5 : 0);
      assert.equal((row.match(/data-tl-target=/g) || []).length, quick ? 0 : 1);
      if (quick) {
        assert.equal((row.match(/data-front="0"/g) || []).length, 5);
        assert.doesNotMatch(row, />0<\/button>/);
      }
    }
  }
  const other = run(party([sasha], ['EX2'], {})).html(true);
  assert.doesNotMatch(other, /btn-tl-ink-picker|data-tl-ink-lane=|data-tl-ink-badge=/);
});

test('Right RUSH/Sister column shows live per-step ink level badges with transitions', () => {
  const s = party([pater], ['EX1'], { 1: { target: '敌3' } });
  s.exLoop.members[0].initCounter = 20;
  const markup = run(s).html(false);
  const badges = [...markup.matchAll(/<span[^>]*data-tl-ink-badge="(\d+)"[^>]*>([^<]+)<\/span>/g)];
  assert.equal(badges.length, 6);
  assert.match(badges[0][2], /^墨20→\d+$/);
  const sMax = party([pater], ['EX1'], { 1: { target: '敌3' } });
  sMax.exLoop.members[0].initCounter = 100;
  const maxBadges = [...run(sMax).html(false).matchAll(/<span[^>]*data-tl-ink-badge="(\d+)"[^>]*>([^<]+)<\/span>/g)];
  assert.equal(maxBadges.length, 6);
  assert.equal(maxBadges[0][2], '墨100');
});
