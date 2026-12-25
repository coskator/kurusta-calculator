import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveMemberEquipment, setGearPreset } from '../src/engine/constants.js';
import { createDefaultState, exportBackupJson, importBackupJson, moveTeamSlot, switchActiveTeam } from '../src/state.js';
import { buildDbIndex, evaluateDamage, evaluateTimelineDamage } from '../src/engine/damageEngine.js';
import { simulateTimeline } from '../src/engine/exLoopEngine.js';
import { evaluateRaid } from '../src/engine/raidEngine.js';
import { renderTeamPage } from '../src/ui/teamSkillView.js';
import { renderExLoopPage } from '../src/ui/exLoopView.js';

const db = buildDbIndex(JSON.parse(fs.readFileSync(new URL('../data/database.json', import.meta.url), 'utf8')));
const seisha = '聖沙|サマーエクラエル';
const neze = 'ネーゼマイン《悪戯》|アビストリガー';
const rio = '梨緒|霹靂の射手';
const fiona = 'フィオナ|流星の姫君';
const ana = 'アナ|賀正ウェルカム';

function fixture(...cards) {
  const s = createDefaultState();
  cards.forEach((key, i) => {
    const [char, face] = key.split('|');
    Object.assign(s.teams[0].members[i], { char, face });
  });
  Object.assign(s.exLoop.timeline, {
    steps: 5, initExOverride: 400, initPositions: [0, 0, 0, 0, 0], defaultActions: Array(5).fill('普攻'),
  });
  s.exLoop.timeStopReady = true;
  return s;
}

function simulate(s) {
  return simulateTimeline(db, s.teams[0], s.exLoop, evaluateDamage(db, s), s.raid);
}

function damage(s, step = 1) {
  return evaluateTimelineDamage(db, s, simulate(s), step, { includeStepSummaries: false });
}

test('Gear presets swap only their own stats and retain accessory and manual adjustments', () => {
  const s = fixture(seisha, rio);
  const team = s.teams[0];
  const m = team.members[0];
  const cfg = s.exLoop.members[0];
  const card = db.cardByKey.get(seisha);
  const toggle = (key, value) => setGearPreset(card, m, cfg, team, key, value);
  const stats = () => {
    const a = resolveMemberEquipment(card, m, cfg, team);
    return [a.equipAtk, a.equipHp, a.equipExUp, a.equipCritRate, a.equipCritDmg];
  };
  assert.deepEqual(stats(), [1494, 2073, 60, 0, 0]);
  assert.ok(toggle('magicBroom', true));
  assert.deepEqual(stats(), [1710, 2073, 30, 16, 0]);
  assert.ok(toggle('critArmor', true));
  assert.deepEqual(stats(), [1710, 2764, 20, 16, 10]);
  assert.equal(toggle('critArmor', true), false);
  assert.equal(setGearPreset(db.cardByKey.get(rio), team.members[1], s.exLoop.members[1], team, 'magicBroom', true), false);
  assert.equal((renderTeamPage({ dbIndex: db, state: s }).match(/data-gear="magicBroom"/g) || []).length, 1);
  toggle('magicBroom', false);
  assert.deepEqual(stats(), [1494, 2764, 50, 0, 10]);
  toggle('critArmor', false);
  Object.assign(m, { equipAtk: 1534, equipExUp: 64 });
  toggle('magicBroom', true);
  assert.deepEqual(stats(), [1750, 2073, 34, 16, 0]);
  assert.equal(cfg.equipExUp, 34);
  toggle('magicBroom', false);
  assert.deepEqual(stats(), [1534, 2073, 64, 0, 0]);
});

test('Legacy manual gear totals are not counted twice', () => {
  const s = fixture(fiona);
  const team = s.teams[0];
  const m = team.members[0];
  const cfg = s.exLoop.members[0];
  const card = db.cardByKey.get(fiona);
  Object.assign(m, { equipAtk: 1710, equipHp: 2764, equipExUp: 20, equipCritDmg: 10 });
  const eq = resolveMemberEquipment(card, m, cfg, team);
  assert.ok(eq.magicBroom && eq.critArmor);
  assert.equal(eq.equipCritDmg, 10);
  setGearPreset(card, m, cfg, team, 'magicBroom', false);
  setGearPreset(card, m, cfg, team, 'critArmor', false);
  const def = resolveMemberEquipment(card, m, cfg, team);
  assert.deepEqual([def.equipAtk, def.equipHp, def.equipExUp, def.equipCritDmg], [1494, 2073, 60, 0]);
});

test('Legacy HP alone is insufficient to infer crit armor, and explicit settings take priority', () => {
  const s = fixture(fiona);
  const team = s.teams[0];
  const m = team.members[0];
  const read = () => resolveMemberEquipment(db.cardByKey.get(fiona), m, null, team);
  Object.assign(m, { equipHp: 2764, equipExUp: 60 });
  assert.equal(read().critArmor, false);
  m.equipExUp = 50;
  assert.equal(read().equipCritDmg, 10);
  m.critArmor = false;
  assert.equal(read().equipCritDmg, 0);
});

test('Crit armor adds ten points only to critical hits in both calculation modes', () => {
  const s = fixture(fiona);
  s.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX2' } } };
  const m = s.teams[0].members[0];
  const values = () => [evaluateDamage(db, s), damage(s)].map(r => r.charResults[0].critPct);
  const base = values();
  m.critArmor = true;
  assert.deepEqual(values(), base.map(v => v + 10));
  m.magicBroom = true;
  assert.deepEqual(values(), base.map(v => v + 10));
  s.damage.slots[0].crit = '否';
  assert.deepEqual(values(), [100, 100]);
});

test('Gear moves with the card and the Abyss refund setting stays with the team across backup and restore', () => {
  const s = fixture(neze, fiona);
  Object.assign(s.teams[0].members[1], { magicBroom: true, critArmor: true });
  s.exLoop.retryBomb = 'off';
  moveTeamSlot(s, 1, 0);
  switchActiveTeam(s, 1, db);
  assert.equal(s.exLoop.retryBomb, 'all');
  switchActiveTeam(s, 0, db);
  const u = importBackupJson(exportBackupJson(s), createDefaultState()).state;
  assert.equal(u.exLoop.retryBomb, 'off');
  assert.ok(u.teams[0].members[0].magicBroom && u.teams[0].members[0].critArmor);
  for (const render of [renderTeamPage, renderExLoopPage]) {
    const html = render({ dbIndex: db, state: u });
    assert.match(html, /data-abyss-refund/);
    assert.doesNotMatch(html, /data-abyss-refund checked/);
    assert.doesNotMatch(html, /data-abyss-reset/);
  }
});

test('聖沙 skips prior Unison actors without losing self-charge or charging the next round twice', () => {
  for (const skill of ['EX1', 'EX2', 'EX2（强化）', 'EX2+', 'EX2+（强化）']) {
    const s = fixture(rio, seisha, ana);
    s.exLoop.members[1].startAwake = skill.startsWith('EX2+');
    s.exLoop.timeline.stepOverrides = { 1: { leader: 0, actions: { 1: skill } } };
    const [first, second] = simulate(s).steps;
    const cast = first.actions[1];
    assert.equal(cast.executed, skill);
    assert.ok(!cast.chargeGrantedTo.includes('梨緒'));
    assert.equal(first.chargeUsesAfter[0], 0);
    assert.equal(first.actions[2].attackedWithCharge, true);
    assert.equal(second.actions.find(a => a.slotIdx === 0).attackedWithCharge, false);
    assert.equal(second.actions.find(a => a.slotIdx === 1).attackedWithCharge, true);
  }
});

test('聖沙 suppression marks every enemy but still only helps human attackers', () => {
  const s = fixture(seisha, ana);
  s.damage.enemyCount = 5;
  s.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX2' } } };
  for (const lv of [1, 2, 3]) {
    s.exLoop.members[0].initCounter = lv;
    const [human, god] = damage(s).charResults;
    assert.deepEqual(human.perEnemy.map(e => e.markPct), Array(5).fill(10 * lv));
    assert.deepEqual(god.perEnemy.map(e => e.markPct), Array(5).fill(0));
  }
});

test('Abyss EX1 uses the original backmost group for its crit damage buff, including ties', () => {
  const s = fixture(neze, rio, fiona, ana);
  s.exLoop.timeline.defaultActions[0] = 'EX1';
  s.exLoop.members[0].initCounter = 5;
  const bonus = () => damage(s).timelineEval.buffInstances.find(b => b.type === '暴伤' && b.contrib === 45);
  assert.deepEqual(bonus().appliesTo, [true, true, true, true, false]);
  s.exLoop.timeline.initPositions = [0, 2, 7, 7, 0];
  assert.deepEqual(bonus().appliesTo, [false, false, true, true, false]);
  s.exLoop.members[0].initCounter = 4;
  assert.equal(bonus(), undefined);
});

test('Abyss refund requires an actual EX2+ and scales with enemy count', () => {
  const s = fixture(neze);
  s.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX2' } } };
  const plain = simulate(s).steps[0];
  assert.equal(plain.actions[0].executed, 'EX2');
  assert.equal(plain.uniqueStateAfter[0].gauge, 3);
  assert.equal(plain.nBombEX, 0);
  s.exLoop.members[0].startAwake = true;
  for (const [enemies, mode, ex] of [[5, 'all', 30], [2, 'all', 12], [1, 'all', 6], [5, 'off', 0]]) {
    s.raid.enemies = enemies;
    s.exLoop.retryBomb = mode;
    const [a, b] = simulate(s).steps;
    assert.equal(a.actions[0].executed, 'EX2+');
    assert.equal(a.nBombEX, ex);
    assert.equal(a.nBombBefore, 220);
    assert.equal(b.exBefore, 220 + ex);
    assert.equal(a.exAfter, b.exBefore);
  }
});

test('Abyss refund cannot pay another actor in the same Unison or apply after an EX shortfall', () => {
  const s = fixture(neze, ana);
  s.exLoop.members[0].startAwake = true;
  const tl = s.exLoop.timeline;
  tl.initExOverride = 250;
  tl.stepOverrides = { 1: { leader: 0, actions: { 0: 'EX2', 1: 'EX2' } } };
  const step = simulate(s).steps[0];
  assert.equal(step.actions[1].exBeforeAction, 165);
  assert.equal(step.actions[1].executed, '普攻');
  assert.equal(step.nBombEX, 30);
  tl.initExOverride = 100;
  assert.equal(simulate(s).steps[0].nBombEX, 0);
});

test('Abyss exits at zero every time and only the next EX1 or EX2 adds a point', () => {
  const s = fixture(neze, rio, fiona);
  s.exLoop.members[0].startAwake = true;
  s.exLoop.timeline.defaultActions[0] = 'EX2';
  for (const skill of ['EX1', 'EX2']) {
    s.exLoop.timeline.stepOverrides = { 2: { actions: { 0: skill } } };
    const { steps } = simulate(s);
    assert.deepEqual(steps.map(t => t.actions[0].executed), ['EX2+', skill, 'EX2', 'EX2', 'EX2+']);
    assert.deepEqual(steps.map(t => t.uniqueStateAfter[0].gauge), [0, 1, 2, 3, 0]);
    assert.deepEqual(steps.map(t => t.nBombEX), [30, 0, 0, 0, 30]);
  }
});

test('Old Abyss retention settings are discarded on import for active and inactive teams', () => {
  const s = fixture(neze);
  s.exLoop.retryNMode = 'one';
  s.exLoop.retryBomb = 'off';
  switchActiveTeam(s, 1, db);
  s.exLoop.retryNMode = 'zero';
  const u = importBackupJson(exportBackupJson(s), createDefaultState()).state;
  assert.doesNotMatch(exportBackupJson(u), /"retryNMode"/);
  switchActiveTeam(u, 0, db);
  assert.equal(u.exLoop.retryBomb, 'off');
  u.exLoop.members[0].startAwake = true;
  u.exLoop.timeline.defaultActions[0] = 'EX2';
  const first = simulate(u).steps[0];
  assert.equal(first.actions[0].executed, 'EX2+');
  assert.equal(first.uniqueStateAfter[0].gauge, 0);
  assert.equal(first.nBombEX, 0);
});

test('Abyss refunds count overflow at the EX cap once', () => {
  const s = fixture(neze, rio, fiona);
  s.exLoop.members[0].startAwake = true;
  s.exLoop.timeline.defaultActions[0] = 'EX2';
  const on = simulate(s);
  assert.equal(on.steps[0].exAfter, 400);
  s.exLoop.retryBomb = 'off';
  const off = simulate(s);
  assert.equal(on.steps[0].exOverflow - off.steps[0].exOverflow, 30);
  assert.equal(on.summary.totalOverflow, on.steps.reduce((sum, x) => sum + x.exOverflow, 0));
});

test('A shield already reduced to zero before Unison does not count as a Unison break', () => {
  const s = fixture(rio, seisha, ana);
  const raid = s.raid;
  Object.assign(raid, { adv1: '雷', adv2: '炎' });
  for (let i = 1; i <= 9; i++) raid.rows[i] = { leader: '梨緒', actions: ['普通攻击', '普通攻击', '', '', ''] };
  const row = () => evaluateRaid(db, evaluateDamage(db, s), raid).rows[9];
  assert.equal(row().beforeUnison, 200);
  assert.ok(row().unisonBreak);
  raid.rows[1].actions[2] = raid.rows[2].actions[2] = '普通攻击';
  assert.equal(row().beforeUnison, 0);
  assert.ok(row().brokeHere);
  assert.equal(row().unisonBreak, false);
});
