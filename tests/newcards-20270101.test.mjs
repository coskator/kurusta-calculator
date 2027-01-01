import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDbIndex, evaluateDamage, evaluateTimelineDamage } from '../src/engine/damageEngine.js';
import { analyzeSteadyLoop, buildSyncedSkillRecords, parseUniqueStateSpec, simulateTimeline } from '../src/engine/exLoopEngine.js';
import { createDefaultState, exportBackupJson, importBackupJson, reorderTeamSlots, switchActiveTeam } from '../src/state.js';
import { renderDamagePage } from '../src/ui/damageView.js';
import { renderSkillsPage } from '../src/ui/teamSkillView.js';
import { renderExLoopPage } from '../src/ui/exLoopView.js';
import { renderLibraryPage } from '../src/ui/raidLibView.js';

const db = buildDbIndex(JSON.parse(fs.readFileSync(new URL('../data/database.json', import.meta.url), 'utf8')));
const pater = 'パテル|死神の謹賀新年';
const kourei = '煌嶺|女帝新春モード';
const oldKourei = '煌嶺|大欲の女帝';
const flameRecord = (uses = 1, override = {}) => ({
  char: '煌嶺', face: '大欲の女帝', skill: '焔界', uses, target: '自动', overrides: { 1: override },
});
const thunderGod = 'シャロン|スイートホワイト';
const waterHuman = 'ヴィーナス|夏空の一番星';
const fireDemon = '蛍火|烈火の料理人';
const fireHuman = 'アポロ|フレイムフォーム';

function teamOf(keys, skills = [], options = {}) {
  const state = createDefaultState();
  const team = state.teams[0];
  const cfg = state.exLoop;
  const opts = options;
  team.sister1 = team.sister2 = '';
  state.skillRecords = [];
  const actions = Array(5).fill('普攻');
  for (let i = 0; i < 5; i++) {
    const [char = '', face = ''] = (keys[i] || '').split('|');
    const tier = opts.tiers?.[i] || 'C3';
    if (keys[i]) assert.ok(db.cardByKey.has(keys[i]), keys[i]);
    Object.assign(team.members[i], { char, face, tier, customStats: true, atk: 1000 });
    Object.assign(cfg.members[i], { tier, startAwake: opts.awake?.[i] ?? false, initCounter: opts.levels?.[i] ?? '',
      initAwakeGauge: opts.gauges?.[i] ?? '', ctMinOverride: 10, ctMaxOverride: 10 });
    const skill = skills[i] || '普攻';
    actions[i] = skill;
    Object.assign(state.damage.slots[i], { skill: skill === '普攻' ? '仅普攻' : skill, acting: keys[i] ? '是' : '否',
      element: '普通', stun: '是', crit: '是', mechCut: 0, inkLv: keys[i] === pater ? opts.levels?.[i] ?? '' : '',
      renki: keys[i] === kourei ? opts.levels?.[i] ?? '' : '', swordDance: keys[i] === kourei && Boolean(opts.awake?.[i]) });
    if (skill.startsWith('EX')) state.skillRecords.push({ char, face, skill, uses: 1, target: '自动', overrides: {} });
  }
  Object.assign(state.damage, { target: '敌3', enemyCount: 5, enemyNotes: [16, 16, 16, 16, 16], sourceMode: 'manual' });
  Object.assign(cfg.timeline, { steps: 7, initPositions: [0, 0, 0, 0, 0], initExOverride: 400,
    defaultActions: actions, stepOverrides: {}, sisterActiveMode: 'off', ...opts.timeline });
  return state;
}

function run(state) {
  const base = evaluateDamage(db, state);
  const tl = simulateTimeline(db, state.teams[0], state.exLoop, base, state.raid);
  const live = (n = 1) => evaluateTimelineDamage(db, state, tl, n, { includeStepSummaries: false });
  const sync = (n = 1) => {
    const copy = structuredClone(state);
    const result = buildSyncedSkillRecords(db, tl, state.skillRecords, 30, n, state.damage);
    copy.skillRecords = result.records;
    result.damageSnapshot.slots.forEach((s, i) => Object.assign(copy.damage.slots[i], s));
    copy.damage.unison.leader = result.damageSnapshot.unisonLeader;
    return { state: copy, result, manual: evaluateDamage(db, copy) };
  };
  return { base, tl, live, sync, first: tl.steps[0].actions[0] };
}

test('New Year gauges and opening resources follow rarity, explicit zero and on-entry gains', () => {
  const p = parseUniqueStateSpec(db.cardByKey.get(pater));
  assert.equal(p.maxGauge, 12);
  assert.deepEqual(p.chargeRule, { kind: 'filtered_ex_1_2', filter: ['水', '神族'], ex1: 1, ex2: 2 });
  const k = parseUniqueStateSpec(db.cardByKey.get(kourei));
  assert.equal(k.maxGauge, 3);
  assert.equal(k.chargeRule.kind, 'lead_unison');
  assert.equal(k.exitOnEx2Plus, false);
  for (const [tier, gauge] of [['★3', 0], ['★4', 1], ['★5', 2], ['C3', 2]]) {
    const { base, tl, first } = run(teamOf([pater, kourei], [], { tiers: [tier, tier] }));
    assert.deepEqual(tl.steps[0].uniqueStateAfter.slice(0, 2).map((u) => u.gauge), [gauge, gauge]);
    assert.equal(first.inkLvAtCast, 10 * gauge);
    assert.deepEqual(first.inkZoneAtCast.fronts, Array(5).fill(20 - 2 * gauge));
    assert.equal(tl.steps[0].actions[1].renkiAtCast, 10 * gauge);
    assert.equal(base.inkZone.lv, 10 * gauge);
    assert.equal(base.partyMeta.slots[1].swordDance.renki, 10 * gauge);
    const awake = run(teamOf([pater, kourei], ['EX2', 'EX2'], { tiers: [tier, tier], awake: [true, true] }));
    assert.equal(awake.first.inkLvAtCast, 10 * gauge + 20);
    assert.equal(awake.tl.steps[0].actions[1].renkiAtCast, 10 * gauge + 30);
    assert.deepEqual(awake.tl.steps[0].actions.map((a) => a.executed), ['EX2+', 'EX2+']);
  }
  const zero = run(teamOf([pater, kourei], [], { levels: [0, 0], gauges: [0, 0] }));
  assert.equal(zero.first.inkLvAtCast, 0);
  assert.equal(zero.tl.steps[0].actions[1].renkiAtCast, 0);
  assert.deepEqual(zero.tl.steps[0].uniqueStateAfter.slice(0, 2).map((u) => u.gauge), [0, 0]);
});

test('Pater LV30/60/90 gates read the cast, not the later lane expansion', () => {
  for (const lv of [0, 25, 29, 30, 59, 60, 89, 90, 100]) {
    for (const plus of [false, true]) {
      const sk = plus ? 'EX2+' : 'EX2';
      const { base, live, first, tl, sync } = run(teamOf([pater], [sk], { awake: [plus], levels: [lv] }));
      assert.equal(first.executed, sk);
      assert.equal(first.inkLvAtCast, lv);
      assert.equal(first.skGain, lv >= 90 ? (plus ? 40 : 20) : 0);
      const fronts = [...first.inkZoneAtCast.fronts];
      fronts[2] = Math.max(0, fronts[2] - (plus ? 8 : 5));
      assert.deepEqual(tl.steps[0].awakeSnapshot.inkZone.fronts, fronts);
      for (const ev of [base, live(), sync().manual]) {
        const c = ev.charResults[0];
        assert.equal(c.skillTotalRate, (plus ? 3600 : 2400) + (lv >= 60 ? 600 : 0));
        assert.equal(c.skillAtkBuff, 90 + (lv >= 30 ? 300 : 0));
        assert.deepEqual(c.perEnemy.map((e) => e.vulnPct), Array(5).fill(plus ? 16 : 12));
        assert.deepEqual(c.perEnemy.map((e) => e.hitMask), [0, 0, 1, 0, 0]);
      }
    }
  }
});

test('Kourei gains a gauge only from leading an actual unison; each EX2+ spends one, and the last removes 50 renki', () => {
  const leader = run(teamOf([kourei, fireHuman], ['EX1'], { levels: [20] }));
  const state = leader.tl.steps[0].uniqueStateAfter[0];
  assert.deepEqual([state.gauge, state.active, state.renki], [3, true, 55]);
  assert.equal(leader.live().charResults[0].skillAtkBuff, 300);
  for (const setup of [
    teamOf([fireHuman, kourei]),
    teamOf([kourei, fireHuman], ['蓄力', '蓄力']),
    teamOf([kourei]),
  ]) {
    const index = setup.teams[0].members.findIndex((m) => m.char === '煌嶺');
    const st = run(setup).tl.steps[0].uniqueStateAfter[index];
    assert.deepEqual([st.gauge, st.active, st.renki], [2, false, 20]);
  }
  const { tl, live, sync } = run(teamOf([kourei], ['EX2'], { levels: [80], awake: [true] }));
  assert.deepEqual(tl.steps.slice(0, 4).map((s) => {
    const a = s.actions[0], u = s.uniqueStateAfter[0];
    return [a.executed, u.gauge, u.active, a.renkiAtCast, u.renki, a.spent];
  }), [
    ['EX2+', 2, true, 80, 90, 180],
    ['EX2+', 1, true, 90, 100, 130],
    ['EX2+', 0, false, 100, 50, 130],
    ['EX2', 0, false, 50, 60, 130],
  ]);
  for (const ev of [live(3), sync(3).manual]) {
    assert.equal(ev.charResults[0].skillTotalRate, 6000);
    assert.equal(ev.charResults[0].slot.swordDance.atk, 300);
  }
  assert.equal(live(4).charResults[0].slot.swordDance.atk, 0);
});

test('Kourei discounts only a future successful EX, and EX1 CT duration uses the pre-cast threshold', () => {
  for (const [lv, next] of [[79, 90], [80, 60]]) {
    const { tl } = run(teamOf([kourei], ['EX2'], { levels: [lv], timeline: {
      stepOverrides: { 2: { actions: { 0: '普攻' } }, 3: { actions: { 0: 'EX1' } }, 4: { actions: { 0: 'EX1' } } },
    } }));
    assert.deepEqual(tl.steps.slice(0, 4).map((s) => s.actions[0].spent), [180, 0, next, 90]);
  }
  for (const lv of [24, 25]) {
    const { tl } = run(teamOf([kourei, fireDemon], ['EX1'], { levels: [lv], timeline: { initPositions: [0, 11, 0, 0, 0] } }));
    assert.equal(tl.steps[1].totalCt, 6);
    assert.equal(tl.steps[1].actions[0].slotIdx, 1);
    assert.equal(tl.steps[1].actions[0].shortenPct, lv === 25 ? 20 : 0);
  }
});

test('Resource snapshots survive mixed EX1 strength and previously ineligible or expired EX2 layers', () => {
  const mixed = run(teamOf([kourei], ['EX1'], { levels: [45] }));
  assert.equal(mixed.live(2).charResults[0].skillAtkBuff, 675);
  assert.equal(mixed.sync(2).manual.charResults[0].skillAtkBuff, 675);
  for (const [card, level, expected] of [[pater, 25, 480], [kourei, 20, 480]]) {
    const { live, sync } = run(teamOf([card], ['EX2'], { levels: [level] }));
    assert.equal(live(2).charResults[0].skillAtkBuff, expected);
    assert.equal(sync(2).manual.charResults[0].skillAtkBuff, expected);
  }
});

test('Pater partial ink uses each known lane position by default and follows its exact cast moment', () => {
  const s = teamOf([pater, kourei], ['EX2', 'EX2'], { levels: [25, 45], awake: [false, true] });
  s.damage.enemyNotes = [14, 15, 16, '', 0];
  const { live, sync } = run(s);
  const snap = sync();
  for (const ev of [live(), snap.manual]) {
    assert.equal(ev.charResults[0].stunPct, 207.5);
    assert.equal(ev.charResults[1].stunPct, 209);
    assert.deepEqual(ev.unison.enemies.map((e) => e.stunPct), [200, 209, 209, 200, 200]);
  }
  const restored = importBackupJson(exportBackupJson(snap.state), createDefaultState()).state;
  assert.equal(evaluateDamage(db, restored).charResults[1].stunPct, 209);
  restored.damage.slots[0].inkLv = 50;
  assert.equal(evaluateDamage(db, restored).charResults[1].stunPct, 215);
  restored.damage.slots[0].inkLv = 25;
  reorderTeamSlots(restored, [1, 0, 2, 3, 4]);
  assert.equal(evaluateDamage(db, restored).syncedInk, null);
  snap.state.teams[0].members[1].face = '大欲の女帝';
  assert.equal(evaluateDamage(db, snap.state).syncedInk, null);
});

test('Pater EX2+ needs four distinct professions for 1CT weakness and never grants it across lanes', () => {
  for (const keys of [[pater, kourei, thunderGod], [pater, kourei, thunderGod, waterHuman]]) {
    const s = teamOf(keys, ['EX2+'], { awake: [true] });
    const { base, live, sync, tl } = run(s);
    const pct = keys.length === 4 ? 150 : 100;
    for (const ev of [base, live(), sync().manual]) {
      assert.equal(ev.charResults[0].elemPct, pct);
      assert.deepEqual(ev.charResults[0].perEnemy.map((e) => e.elemPct), [100, 100, pct, 100, 100]);
      assert.deepEqual(ev.unison.enemies.map((e) => e.elemPct), [100, 100, pct, 100, 100]);
    }
    assert.ok(tl.steps[1].totalCt >= 1);
    assert.equal(live(2).charResults[1].elemPct, 100);
  }
});

test('Manual weakness and replacement by 焔界 accept only positive integral uses or a blank', () => {
  const s = teamOf([pater, kourei, thunderGod, waterHuman], ['EX1']);
  for (const uses of [0, -1, 0.5, '0.1', 'bad', 1, '1', '', null, undefined]) {
    const valid = uses == null || uses === '' || Number(uses) === 1;
    s.skillRecords = [{ char: 'パテル', face: '死神の謹賀新年', skill: 'EX2+', uses }];
    assert.equal(evaluateDamage(db, s).charResults[0].elemPct, valid ? 150 : 100);
    s.skillRecords = [{ char: '煌嶺', face: '大欲の女帝', skill: '焔界', uses }];
    assert.equal(evaluateDamage(db, s).inkZone == null, valid);
  }
});

test('Only the last valid 焔界 row applies, and only a real manual conflict needs a per-team choice', () => {
  const s = teamOf([pater, oldKourei], ['EX2', 'EX2'], { levels: [100] });
  const pages = (base) => {
    const ctx = { state: s, dbIndex: db, damageEval: base, baseDamageEval: base };
    return [renderDamagePage(ctx), renderSkillsPage(ctx)];
  };
  const selector = /data-dmg-global="zonePriority"/g;
  for (const html of pages(evaluateDamage(db, s))) assert.doesNotMatch(html, selector);
  delete s.damage.zonePriority;
  s.skillRecords.push(flameRecord(), flameRecord(4, { val: 23, cap: 4 }), flameRecord(0.5),
    flameRecord(0), flameRecord(1, { cap: 0 }), flameRecord(2, { val: 0 }), flameRecord(1, { ref: 0 }));
  const flame = evaluateDamage(db, s);
  assert.equal(flame.inkZone, null);
  assert.deepEqual(flame.evaluatedRecords.slice(2).map(r => r.slots[0].contrib), [0, 23, 0, 0, 0, 0, 0]);
  assert.deepEqual(flame.charResults.slice(0, 2).map(c => [c.stunPct, c.jSidePct]), [[200, 123], [200, 123]]);
  assert.equal(flame.charResults[0].skillTotalRate, 2400);
  assert.deepEqual(flame.evaluatedRecords.slice(0, 2).map(r => r.slots[2].contrib), [0, 20]);
  for (const html of pages(flame)) {
    assert.equal(html.match(selector)?.length, 1);
    assert.match(html, /value="flame" selected/);
  }
  s.damage.zonePriority = 'ink';
  const ink = evaluateDamage(db, s);
  assert.equal(ink.flameZone, null);
  assert.deepEqual(ink.charResults.slice(0, 2).map(c => [c.stunPct, c.jSidePct]), [[230, 100], [230, 100]]);
  assert.equal(ink.charResults[0].skillTotalRate, 3000);
  assert.deepEqual(ink.evaluatedRecords.slice(0, 2).map(r => r.slots[2].contrib), [300, 0]);
  for (const html of pages(ink)) assert.match(html, /value="ink" selected/);
  const saved = importBackupJson(exportBackupJson(s), createDefaultState()).state;
  switchActiveTeam(saved, 1, db);
  assert.equal(saved.damage.zonePriority, 'flame');
  switchActiveTeam(saved, 0, db);
  assert.equal(evaluateDamage(db, saved).inkZone.lv, 100);
  s.skillRecords = [flameRecord(0), flameRecord(1, { cap: 0 })];
  for (const html of pages(evaluateDamage(db, s))) assert.doesNotMatch(html, selector);
  s.damage.slots[0].inkLv = 0;
  assert.match(pages(evaluateDamage(db, s))[0], /墨染 LV0</);
  const only = teamOf([oldKourei]);
  only.damage.zonePriority = 'ink';
  only.skillRecords = [flameRecord(3), flameRecord(2)];
  assert.equal(evaluateDamage(db, only).charResults[0].jSidePct, 130);
});

test('Ink → flame → ink uses attack and unison snapshots, retaining the last five fronts only for 淘春', () => {
  const s = teamOf([pater, oldKourei], [], { levels: [60], gauges: [10, 11], timeline: {
    stepOverrides: { 1: { actions: { 0: 'EX1', 1: 'EX1' } }, 2: { actions: { 0: 'EX1' } } },
  } });
  s.damage.zonePriority = 'ink';
  const { tl, live, sync } = run(s);
  const [first, second] = tl.steps.map(st => st.awakeSnapshot);
  assert.equal(first.inkZone, null);
  assert.equal(first.flameZone.remainingCt, 40);
  assert.equal(first.unisonFlameZone, null);
  assert.deepEqual(first.unisonInkZone.fronts, [8, 8, 3, 8, 8]);
  assert.equal(second.unisonInkZone, null);
  assert.equal(second.flameZone, null);
  assert.deepEqual(second.inkZone.fronts, [4, 4, 0, 4, 4]);
  assert.equal(second.inkZone.remainingCt, 40);
  for (const [n, a, b, side] of [[1, 218, 219.5, 100], [2, 200, 200, 130], [3, 225.2, 225.2, 100]]) {
    const copy = sync(n);
    assert.equal(copy.result.records.filter(r => r.skill === '焔界').length, Number(n === 2));
    for (const ev of [live(n), copy.manual]) {
      assert.deepEqual(ev.charResults.slice(0, 2).map(c => [c.stunPct, c.jSidePct]), [[a, side], [b, side]]);
      assert.equal(ev.unison.enemies[2].stunPct, b);
    }
  }
  s.damage.sourceMode = 'timeline';
  const ctx = { state: s, dbIndex: db, damageEval: live(1), timelineForDamage: tl };
  const copy = sync(1);
  copy.state.damage.sourceMode = 'manual';
  assert.match(renderDamagePage(ctx), /墨染 LV65</);
  assert.match(renderDamagePage({ ...ctx, state: copy.state, damageEval: copy.manual }), /墨染 LV65</);
  for (const html of [renderDamagePage(ctx), renderSkillsPage(ctx)]) {
    assert.doesNotMatch(html, /data-dmg-global="zonePriority"/);
    assert.match(html, /步末 焔界/);
  }
});

test('No acting Pater, last-moment expiry and an empty zone snapshot survive sync and backup', () => {
  const idle = run(teamOf([pater, oldKourei], ['普攻', 'EX1'], {
    levels: [60], gauges: [0, 11], timeline: { initPositions: [1, 0, 0, 0, 0] },
  }));
  assert.equal(idle.tl.steps[0].actions.length, 1);
  assert.ok(idle.tl.steps[0].awakeSnapshot.flameZone);
  for (const ev of [idle.live(), idle.sync().manual]) {
    assert.equal(ev.inkZone.lv, 60);
    assert.equal(ev.charResults[1].stunPct, 218);
    assert.equal(ev.charResults[1].jSidePct, 100);
  }
  for (const flame of [false, true]) {
    for (const ct of [39, 40]) {
      const s = teamOf([pater, oldKourei], [], { levels: [100], awake: [false, flame],
        timeline: { initPositions: [ct, ct, 0, 0, 0] } });
      s.skillRecords = [flameRecord()];
      const { live, sync } = run(s);
      const copy = sync();
      const saved = importBackupJson(exportBackupJson(copy.state), createDefaultState()).state;
      for (const ev of [live(), copy.manual, evaluateDamage(db, saved)]) {
        assert.equal(Boolean(ev.inkZone), ct < 40 && !flame);
        assert.equal(Boolean(ev.flameZone), ct < 40 && flame);
        assert.equal(ev.charResults[0].jSidePct, ct < 40 && flame ? 130 : 100);
        assert.equal(ev.charResults[0].stunPct, ct < 40 && !flame ? 230 : 200);
      }
      if (ct === 40) {
        assert.ok(copy.result.zoneOnly);
        saved.damage.slots[0].skill = 'EX2+';
        assert.equal(evaluateDamage(db, saved).inkZone, null);
      }
    }
  }
});

test('Old Kourei EX2 slot 3 needs three enemies in an active 焔界 for every variant', () => {
  for (const skill of ['EX2', 'EX2+', 'EX2+（强化）']) {
    const s = teamOf([pater, oldKourei], ['普攻', skill]);
    const third = () => evaluateDamage(db, s).evaluatedRecords[0].slots[2].contrib;
    assert.equal(third(), 0);
    s.skillRecords.push(flameRecord());
    s.damage.enemyCount = 2;
    assert.equal(third(), 0);
    s.damage.enemyCount = 3;
    assert.equal(third(), 20);
    s.damage.zonePriority = 'ink';
    assert.equal(third(), 0);
  }
});

test('EX2 bonuses are decided at cast and keep their own 20CT / 30CT after either zone is replaced', () => {
  for (const startsFlame of [false, true]) {
    const opts = { levels: [90], awake: [false, startsFlame], gauges: startsFlame ? [11, 0] : [0, 11] };
    const withCast = (a, b) => run(teamOf([pater, oldKourei], [], { ...opts,
      timeline: { stepOverrides: { 1: { actions: { 0: a, 1: b } } } },
    }));
    const p = withCast('EX2', 'EX1');
    assert.equal(p.first.skGain, startsFlame ? 0 : 20);
    assert.equal(p.live().charResults[0].skillTotalRate, startsFlame ? 2400 : 3000);
    const k = withCast('EX1', 'EX2');
    assert.equal(k.tl.steps[0].actions[1].executed, startsFlame ? 'EX2+' : 'EX2');
    for (const n of [1, 2, 3, 4]) {
      const ct = k.tl.steps[n - 1].totalCt;
      for (const ev of [p.live(n), p.sync(n).manual]) {
        assert.equal(ev.charResults[0].skillAtkBuff, ct >= 30 ? 0 : startsFlame ? 90 : 390);
      }
      for (const ev of [k.live(n), k.sync(n).manual]) {
        assert.equal(ev.charResults[1].perEnemy[2].vulnPct, ct >= 20 ? 0 : startsFlame ? 32 : 12);
      }
    }
    assert.equal(k.tl.steps[2].totalCt, 20);
    assert.equal(p.tl.steps[3].totalCt, 30);
  }
});

test('Only EX1 cast inside 焔界 discounts the next successful EX, including after replacement', () => {
  for (const startsFlame of [false, true]) {
    const { tl } = run(teamOf([pater, oldKourei], [], { levels: [60], awake: [false, startsFlame],
      gauges: startsFlame ? [11, 0] : [0, 11], timeline: { stepOverrides: {
        1: { actions: { 0: 'EX1', 1: 'EX1' } },
        3: { actions: { 1: 'EX2' } }, 4: { actions: { 1: 'EX2' } },
      } },
    }));
    assert.deepEqual(tl.steps.slice(0, 4).map(st => st.actions[1].spent), [90, 0, startsFlame ? 80 : 180, 180]);
  }
});

test('Opening-zone order is shared by EX simulation and steady estimates for toggles and full gauges', () => {
  for (const [keys, awake, gauges, flame] of [
    [[pater, oldKourei], [], [0, 0], false],
    [[pater, oldKourei], [false, true], [], true],
    [[pater, oldKourei], [true, true], [], true],
    [[oldKourei, pater], [true, true], [], false],
    [[pater, oldKourei], [], [12, 12], true],
    [[oldKourei, pater], [], [12, 12], false],
  ]) {
    const actions = keys.map(k => k === pater ? 'EX2' : 'EX1');
    const s = teamOf(keys, actions, { awake, gauges, levels: keys.map(k => k === pater ? 90 : '') });
    s.exLoop.steady.beats = [{ name: 'A', actions: actions.map((action, slotIdx) => ({ slotIdx, action })) }];
    const { base, tl } = run(s);
    const beat = analyzeSteadyLoop(db, s.teams[0], s.exLoop, base, s.raid).beats[0];
    assert.equal(beat.actions[keys.indexOf(pater)].skGain, flame ? 0 : 20);
    assert.equal(beat.actions[keys.indexOf(oldKourei)].spent, flame ? 0 : 90);
    const act = tl.steps[0].actions[0];
    assert.equal(Boolean(act.flameZoneAtCast), flame);
    assert.equal(Boolean(act.inkZoneAtCast), !flame);
  }
});

test('Pater EX1 returns to the second position only on a stun break, falling back to action CT when alone', () => {
  const stunned = { stepOverrides: { 1: { stunBreak: { 0: true } } }, initPositions: [0, 7, 0, 0, 0] };
  const normal = run(teamOf([pater, fireHuman], ['EX1'], { timeline: { initPositions: stunned.initPositions } }));
  const solo = run(teamOf([pater], ['EX1'], { timeline: stunned }));
  const broken = run(teamOf([pater, fireHuman], ['EX1'], { timeline: stunned }));
  assert.equal(normal.first.didStunBreak, false);
  assert.equal(broken.first.didStunBreak, true);
  assert.equal(broken.first.returnCt, 7);
  assert.equal(solo.first.returnCt, normal.first.returnCt);
  assert.equal(solo.sync().result.inkOnly, true);
});

test('Damage, skill, EX and library views show the actual resource and variable factor', () => {
  const state = teamOf([pater, kourei], ['EX1', 'EX2+'], { levels: [20, 80], awake: [false, true] });
  const { base, tl, live } = run(state);
  const ctx = { state, dbIndex: db, damageEval: base, baseDamageEval: base, timelineForDamage: tl };
  for (const html of [renderDamagePage(ctx), renderSkillsPage(ctx)]) {
    assert.match(html, /data-field="inkLv"/);
    assert.match(html, /data-field="renki"/);
    assert.match(html, /練気 × 60% = 4800%/);
    assert.match(html, /按敌方可吸满 100 EX 估算/);
  }
  assert.match(renderExLoopPage(ctx), /按敌方可吸满 100 EX 估算/);
  state.damage.sourceMode = 'timeline';
  const real = renderDamagePage({ ...ctx, damageEval: live() });
  assert.match(real, /練気 × 60% = 4800%/);
  assert.doesNotMatch(real, /data-field="renki"/);
  state.library.tab = 'skills';
  state.library.query = '女帝新春モード';
  assert.match(renderLibraryPage(ctx), /練気 × 60% ×1/);
  for (const [query, loopTag, badge, count] of [
    ['女帝新春モード', 'exReduce', '练气≥80 减耗', 2],
    ['死神の謹賀新年', 'exGain', '墨染≥90 回EX', 2],
    ['死神の謹賀新年', 'returnPos', '击晕后贴第2位', 1],
  ]) {
    Object.assign(state.library, { query, loopTag });
    const html = renderLibraryPage(ctx);
    assert.equal(html.split(badge).length - 1, count);
    assert.equal(html.split('class="lib-zh-text"').length - 1, count);
  }
});

test('Pater ink expires at 40CT before the cast and reopens from the last five lane fronts after it', () => {
  const { tl, live } = run(teamOf([pater, fireHuman], [], {
    levels: [20], gauges: [10], timeline: {
      initPositions: [0, 39, 0, 0, 0],
      stepOverrides: { 1: { actions: { 0: 'EX1' } }, 6: { actions: { 0: 'EX1' } } },
    },
  }));
  const at = (ct) => tl.steps.find((step) => step.totalCt === ct);
  const last = at(39), refresh = at(40), next = at(49);
  assert.ok(last && refresh && next);
  assert.deepEqual(last.awakeSnapshot.inkZone.fronts, [16, 16, 11, 16, 16]);
  assert.equal(last.awakeSnapshot.inkZone.remainingCt, 1);
  assert.equal(live(last.step).charResults[1].stunPct, 207.5);

  const cast = refresh.actions[0];
  assert.equal(cast.executed, 'EX1');
  assert.equal(cast.inkZoneAtCast, null);
  assert.equal(cast.inkLvAtCast, 0);
  assert.equal(live(refresh.step).charResults[0].stunPct, 200);
  assert.equal(refresh.awakeSnapshot.unisonInkZone, null);
  assert.equal(refresh.uniqueStateAfter[0].active, true);
  const renewed = refresh.awakeSnapshot.inkZone;
  assert.deepEqual(renewed.fronts, [12, 12, 7, 12, 12]);
  assert.equal(renewed.lv, 45);
  assert.equal(renewed.remainingCt, 40);
  assert.equal(next.actions[0].inkZoneAtCast.remainingCt, 31);
  assert.equal(live(next.step).charResults[1].stunPct, 213.5);

  const expired = run(teamOf([pater], ['EX2'], {
    levels: [90], timeline: { initPositions: [40, 0, 0, 0, 0] },
  }));
  assert.equal(expired.tl.steps[0].awakeSnapshot.inkZone, null);
  assert.equal(expired.first.skGain, 0);
  assert.equal(expired.live().charResults[0].skillTotalRate, 2400);
});

test('Pater charges once per eligible ally, expands only the target before all lanes and exits after EX2+', () => {
  const s = teamOf([pater, kourei, fireHuman], ['EX1', 'EX1', 'EX1'], { gauges: [10], levels: [20] });
  s.damage.target = '敌5';
  s.damage.slots[0].enemyOverride = 2;
  const { tl, first } = run(s);
  assert.equal(first.inkTarget, 2);
  const st = tl.steps[0];
  assert.equal(st.uniqueStateAfter[0].active, true);
  assert.deepEqual(st.awakeSnapshot.unisonInkZone.fronts, [16, 11, 16, 16, 16]);
  assert.deepEqual(st.awakeSnapshot.inkZone.fronts, [12, 7, 12, 12, 12]);
  assert.equal(st.awakeSnapshot.inkZone.remainingCt, 40);
  const other = run(teamOf([pater, kourei, fireHuman], ['EX1', 'EX2', 'EX1'], { gauges: [0] }));
  assert.equal(other.tl.steps[0].uniqueStateAfter[0].gauge, 3);
  const exited = run(teamOf([pater, kourei], ['EX2', 'EX2'], { awake: [true] }));
  assert.equal(exited.tl.steps[0].uniqueStateAfter[0].gauge, 0);
  assert.equal(exited.tl.steps[0].uniqueStateAfter[0].active, false);
  assert.equal(run(teamOf([pater], ['EX2+'])).first.executed, 'EX2');
});

test('New Year effects and pulls count race OR water once, excluding nonmatching lanes', () => {
  const keys = [pater, kourei, thunderGod, fireDemon, fireHuman];
  for (const idx of [0, 1]) {
    const sk = idx === 0 ? ['EX2'] : ['普攻', 'EX2'];
    const pos = [16, 16, 16, 16, 16]; pos[idx] = 0;
    const { first, base, live } = run(teamOf(keys, sk, { levels: [30, 50], timeline: { initPositions: pos } }));
    assert.deepEqual(first.notesEvents.map((e) => [e.slotIdx, e.amount]), idx ? [[0, 7], [3, 7]] : [[1, 7], [2, 7]]);
    for (const ev of [base, live()]) {
      assert.deepEqual(ev.charResults.map((c) => c.skillAtkBuff), idx ? [570, 570, 0, 570, 0] : [570, 570, 570, 0, 0]);
      if (!idx) assert.deepEqual(ev.charResults[0].perEnemy.map((e) => e.vulnPct), Array(5).fill(36));
      else assert.deepEqual(ev.charResults.map((c) => c.critPct), [206, 206, 150, 206, 150]);
    }
  }
});

test('Kourei EX1/2/2+ apply pre-skill resource gates, including separate crit chance and crit damage', () => {
  for (const lv of [0, 20, 24, 25, 45, 49, 50, 79, 80, 100]) {
    for (const skill of ['EX1', 'EX2', 'EX2+']) {
      const plus = skill === 'EX2+';
      const { base, first, live, sync } = run(teamOf([kourei], [skill], { levels: [lv], awake: [plus] }));
      assert.equal(first.renkiAtCast, lv);
      assert.equal(first.renkiAfterSkill, Math.min(100, lv + (skill === 'EX1' ? 5 : 10)));
      assert.equal(first.shortenPct, skill === 'EX1' || (plus && lv >= 25) ? 20 : 0);
      for (const ev of [base, live(), sync().manual]) {
        const c = ev.charResults[0];
        assert.equal(c.skillTotalRate, plus ? 60 * lv : 0);
        assert.equal(c.skillHits, plus ? 1 : 0);
        assert.equal(c.skillAtkBuff, skill === 'EX1' ? (lv >= 50 ? 375 : 300)
          : 90 + (lv >= 25 ? 300 : 0) + (plus && lv >= 50 ? 300 : 0));
        assert.equal(c.critPct, skill === 'EX1' ? 150 : 162 + (lv >= 50 ? 20 : 0));
        assert.equal(c.slot.swordDance.critChance, plus && lv >= 80 ? 30 : 0);
      }
    }
  }
});
