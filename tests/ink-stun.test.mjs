import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildDbIndex, evaluateDamage, evaluateTimelineDamage } from '../src/engine/damageEngine.js';
import { resolveInkCoverage } from '../src/engine/inkZone.js';
import { simulateTimeline } from '../src/engine/exLoopEngine.js';
import { createDefaultState, exportBackupJson, importBackupJson, switchActiveTeam } from '../src/state.js';
import { renderDamagePage } from '../src/ui/damageView.js';

const raw = JSON.parse(readFileSync(new URL('../data/database.json', import.meta.url), 'utf8'));
const index = buildDbIndex(raw);

function party(lv, notes = ['', '', '', '', '']) {
  const s = createDefaultState();
  for (const [i, no] of ['079003', '002002'].entries()) {
    const c = raw.cards.find(x => x.no === no);
    Object.assign(s.teams[0].members[i], { char: c.name, face: c.title, tier: 'C3', customStats: true, atk: 1000 });
    Object.assign(s.exLoop.members[i], { tier: 'C3', initCounter: i ? '' : lv, startAwake: false });
    Object.assign(s.damage.slots[i], { acting: '是', skill: i ? 'EX2' : 'EX1', stun: '是', crit: '否',
      inkLv: i ? '' : lv, element: '普通', mechCut: 0 });
  }
  Object.assign(s.damage, { sourceMode: 'manual', enemyNotes: notes, target: '敌3', autoRaidMechCut: false });
  Object.assign(s.exLoop.timeline, { steps: 1, initExOverride: 400, initPositions: [0, 0, 0, 0, 0],
    defaultActions: ['EX1', 'EX2', '普攻', '普攻', '普攻'], sisterActiveMode: 'off' });
  return s;
}

function both(s) {
  const manual = evaluateDamage(index, s);
  const axis = simulateTimeline(index, s.teams[0], s.exLoop, manual, s.raid);
  const live = evaluateTimelineDamage(index, s, axis, 1, { includeStepSummaries: false });
  return [manual, live];
}

test('Ink coverage depends on each lane, including TL0 and the exact front; assumptions never change known positions', () => {
  const zone = { fronts: [0, 4, 4, 4, 4], lv: 84 };
  const notes = ['', '', 0, 3, 4];
  const all = assumed => notes.map((_, i) => resolveInkCoverage(zone, notes, i + 1, assumed));
  assert.deepEqual(all(false).map(x => x.status), ['full', 'unknown', 'outside', 'outside', 'inside']);
  assert.deepEqual(all(true).map(x => x.bonus), [25.2, 25.2, 0, 0, 25.2]);
  assert.equal(resolveInkCoverage(null, notes, 2, true).bonus, 0);
  assert.equal(resolveInkCoverage(zone, notes, 0, true).bonus, 0);
});

test('LV100 adds 30 percentage points without a note in normal, skill and unison damage; Sasha still sees a blank', () => {
  const blank = both(party(100));
  const known = both(party(100, Array(5).fill(11)));
  const zero = both(party(100, Array(5).fill(0)));
  for (const [i, result] of blank.entries()) {
    assert.deepEqual(result.charResults.slice(0, 2).map(c => c.stunPct), [230, 230]);
    assert.deepEqual(result.unison.enemies.map(e => e.stunPct), Array(5).fill(230));
    assert.deepEqual(result.totals, known[i].totals);
    assert.equal(result.charResults[1].skillTotalRate, 450);
    assert.equal(zero[i].charResults[1].skillTotalRate, 675);
    assert.deepEqual(result.enemyNotes, Array(5).fill(''));
  }
});

test('Pater makes only the targeted lane fully covered after casting. Allies and unison use their own moments', () => {
  const s = party(76);
  const [, live] = both(s);
  assert.equal(live.charResults[0].stunPct, 200);
  assert.equal(live.charResults[1].stunPct, 224.3);
  assert.deepEqual(live.charResults[1].perEnemy.map(e => e.inkBonus), [0, 0, 24.3, 0, 0]);
  assert.deepEqual(live.unison.enemies.map(e => e.inkBonus), [0, 0, 24.3, 0, 0]);
  s.damage.slots[0].stun = '否';
  s.damage.unison.enemies[2].stun = '是';
  const [, explicit] = both(s);
  assert.equal(explicit.charResults[0].stunPct, 100);
  assert.equal(explicit.unison.enemies[2].stunPct, 224.3);
  s.damage.unison.enemies[2].stun = '否';
  assert.equal(both(s)[1].unison.enemies[2].inkBonus, 0);
});

test('Partial ink coverage can be simulated for missing positions only and is preserved per team', () => {
  const s = party(20, [0, 16, '', 15, '']);
  assert.equal(both(s)[0].charResults[0].stunPct, 200);
  s.damage.inkAssumeInside = true;
  for (const [i, res] of both(s).entries()) {
    const added = i ? 7.5 : 6;
    assert.equal(res.charResults[0].stunPct, 206);
    assert.deepEqual(res.charResults[1].perEnemy.map(x => x.inkBonus), [0, added, added, 0, added]);
    assert.deepEqual(res.charResults[1].perEnemy.map(x => x.skillRate), [675, 450, 450, 450, 450]);
    assert.deepEqual(res.unison.enemies.map(e => e.inkBonus), [0, added, added, 0, added]);
  }
  const loaded = importBackupJson(exportBackupJson(s), createDefaultState()).state;
  assert.equal(loaded.damage.inkAssumeInside, true);
  switchActiveTeam(loaded, 1, index);
  assert.equal(loaded.damage.inkAssumeInside, false);
  switchActiveTeam(loaded, 0, index);
  assert.equal(loaded.damage.inkAssumeInside, true);
  assert.deepEqual(loaded.damage.enemyNotes, [0, 16, '', 15, '']);
});

test('Damage breakdown distinguishes a missing position, a full lane and a non-stunned hit', () => {
  const s = party(20);
  const render = () => renderDamagePage({ dbIndex: index, state: s, damageEval: evaluateDamage(index, s) });
  assert.match(render(), /待填ノーツ/);
  s.damage.inkAssumeInside = true;
  assert.match(render(), /敌3 · 试算<\/span><b>\+6%/);
  s.damage.slots[0].inkLv = 100;
  assert.match(render(), /敌3 · 全覆盖<\/span><b>\+30%/);
  s.damage.slots[0].stun = '否';
  assert.match(render(), /敌3 · 未眩晕<\/span><b>\+0%/);
});
