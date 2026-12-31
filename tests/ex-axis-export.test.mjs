import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDbIndex, evaluateDamage, evaluateTimelineDamage } from '../src/engine/damageEngine.js';
import { simulateTimeline } from '../src/engine/exLoopEngine.js';
import { evaluateRaidScore } from '../src/engine/raidEngine.js';
import { createDefaultState } from '../src/state.js';
import { buildExAxisExportModel, renderExAxisToCanvas, sanitizeAxisFilename } from '../src/ui/exAxisExport.js';

const db = JSON.parse(fs.readFileSync(new URL('../data/database.json', import.meta.url), 'utf8'));
const dbIndex = buildDbIndex(db);

function createMockCanvas() {
  const calls = [];
  const grad = { addColorStop() {} };
  const ctx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: 'left',
    textBaseline: 'middle',
    lineJoin: 'miter',
    lineCap: 'butt',
    save() {},
    restore() {},
    scale() {},
    clip() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    arcTo() {},
    rect() {},
    fillRect(...a) { calls.push(['fillRect', ...a]); },
    fill() {},
    stroke() {},
    setLineDash() {},
    createLinearGradient() { return grad; },
    measureText(str) { return { width: String(str ?? '').length * 7 }; },
    fillText(str, x, y) { calls.push(['fillText', String(str ?? ''), x, y]); },
  };
  return {
    width: 0,
    height: 0,
    calls,
    getContext(kind) {
      assert.equal(kind, '2d');
      return ctx;
    },
  };
}

test('sanitizeAxisFilename produces safe PNG filenames', () => {
  const name = sanitizeAxisFilename('水神队 / 新春:测试*轴?', 20);
  assert.match(name, /^kurusta-ex-axis-水神队_新春_测试_轴-20步-\d{8}\.png$/);
  assert.doesNotMatch(name, /[\\/:*?"<>|\s]/);
});

test('buildExAxisExportModel extracts all steps, party/Sister cards, chart points, and live ink/renki badges', () => {
  const state = createDefaultState();
  const team = state.teams[0];
  team.name = '新春测试队';
  team.sister1 = 'ルルカ【Xmas】';
  team.sister2 = 'ヴィーナス【Xmas】';
  team.members[0] = { ...team.members[0], char: 'パテル', face: '死神の謹賀新年', tier: 'C3' };
  team.members[1] = { ...team.members[1], char: '煌嶺', face: '女帝新春モード', tier: 'C3' };
  state.exLoop.members[0].tier = 'C3';
  state.exLoop.members[0].defaultAction = 'EX2';
  state.exLoop.members[0].initCounter = 40;
  state.exLoop.members[1].tier = 'C3';
  state.exLoop.members[1].defaultAction = 'EX2';
  state.exLoop.members[1].initCounter = 50;
  state.exLoop.timeline.steps = 12;

  const evalBase = evaluateDamage(dbIndex, state);
  const model = buildExAxisExportModel({
    dbIndex,
    state,
    evalBase,
    options: { theme: 'dark', includeParty: true, includeChart: true, includeDetails: true },
  });

  assert.equal(model.meta.teamName, '新春测试队');
  assert.equal(model.rows.length, 12);
  assert.equal(model.chart.points.length, 13);
  assert.equal(model.kpis.length, 4);
  assert.equal(model.members.length, 5);
  assert.equal(model.members[0].char, 'パテル');
  assert.equal(model.members[1].char, '煌嶺');
  assert.match(model.sisters[0].gaugeText, /槽200/);
  assert.match(model.sisters[1].gaugeText, /槽200/);
  // Every step includes live ink, renki, and Sister gauge/trigger badges
  for (const r of model.rows) {
    assert.ok(r.badges.some((b) => b.text.startsWith('墨')), `step #${r.step} missing ink badge`);
    assert.ok(r.badges.some((b) => b.text.startsWith('気')), `step #${r.step} missing renki badge`);
    assert.equal(r.sisBadges.length, 2, `step #${r.step} missing S1/S2 gauge badges`);
  }

  // Expected damage & raid score preview matches live engines identically
  const tl = simulateTimeline(dbIndex, team, state.exLoop, evalBase, state.raid);
  const expectedDmg = evaluateTimelineDamage(dbIndex, state, tl, state.damage.timelineEvalStep, { includeStepSummaries: true });
  const expectedScore = evaluateRaidScore(expectedDmg, state.score);
  assert.ok(model.damagePreview);
  assert.equal(model.damagePreview.grandTotalExp, expectedDmg.totals.grandTotalExp);
  assert.equal(model.damagePreview.axisGrandTotal, expectedDmg.timelineEval.axisGrandTotal);
  assert.ok(model.damagePreview.actors.length > 0);
  assert.ok(model.scorePreview);
  assert.equal(model.scorePreview.total, expectedScore.total);
  const sumParts = model.scorePreview.breakdown.reduce((a, b) => a + (b.value || 0), 0);
  assert.equal(sumParts, expectedScore.total);
});

test('renderExAxisToCanvas draws both dark/light themes cleanly and handles empty/compact modes', () => {
  const emptyState = createDefaultState();
  const emptyDim = renderExAxisToCanvas(
    buildExAxisExportModel({ dbIndex, state: emptyState, evalBase: evaluateDamage(dbIndex, emptyState) }),
    createMockCanvas(),
  );
  assert.ok(emptyDim.pixelHeight > 400);

  const state = createDefaultState();
  const team = state.teams[0];
  team.name = '水神轴';
  team.sister1 = 'ルルカ【Xmas】';
  team.sister2 = 'ヴィーナス【Xmas】';
  team.members[0] = { ...team.members[0], char: 'パテル', face: '死神の謹賀新年', tier: 'C3' };
  team.members[1] = { ...team.members[1], char: '煌嶺', face: '女帝新春モード', tier: 'C3' };
  team.members[2] = { ...team.members[2], char: 'サーシャ', face: 'サマーお姉ちゃん♪', tier: 'C3' };
  state.exLoop.members[0].initCounter = 40;
  state.exLoop.members[1].initCounter = 50;
  state.exLoop.timeline.steps = 16;
  const evalBase = evaluateDamage(dbIndex, state);

  for (const theme of ['dark', 'light']) {
    for (const includeDetails of [false, true]) {
      const model = buildExAxisExportModel({
        dbIndex,
        state,
        evalBase,
        options: { theme, includeParty: true, includeChart: true, includeDetails },
      });
      const canvas = createMockCanvas();
      const dim = renderExAxisToCanvas(model, canvas);
      assert.equal(dim.logicalWidth, includeDetails ? 1520 : 1280);
      assert.equal(dim.dpr, 2);
      assert.equal(canvas.width, dim.pixelWidth);
      assert.equal(canvas.height, dim.pixelHeight);
      assert.ok(dim.pixelHeight > 1000 && dim.pixelHeight <= 14000);
      const texts = canvas.calls.filter((c) => c[0] === 'fillText').map((c) => c[1]);
      assert.ok(texts.some((t) => t.includes('クルスタ EX 循环排轴图')));
      assert.ok(texts.some((t) => t.includes('期望伤害预览')));
      assert.ok(texts.some((t) => t.includes('期望总力战分数预览')));
      assert.ok(texts.includes('#1'));
      assert.ok(texts.includes('#16'));
    }
  }

  // Compact mode (no damage/score, no party, no chart) is strictly shorter than full mode
  const fullModel = buildExAxisExportModel({
    dbIndex,
    state,
    evalBase,
    options: { theme: 'dark', includeDamageScore: true, includeParty: true, includeChart: true, includeDetails: false },
  });
  const compactModel = buildExAxisExportModel({
    dbIndex,
    state,
    evalBase,
    options: { theme: 'dark', includeDamageScore: false, includeParty: false, includeChart: false, includeDetails: false },
  });
  assert.equal(compactModel.damagePreview, null);
  assert.equal(compactModel.scorePreview, null);
  const dimFull = renderExAxisToCanvas(fullModel, createMockCanvas());
  const dimCompact = renderExAxisToCanvas(compactModel, createMockCanvas());
  assert.ok(dimCompact.logicalHeight < dimFull.logicalHeight - 400);
});
