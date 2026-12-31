import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ACC_ATTR_COUNT_CARDS, DEFAULT_ARMOR_STATS, DEFAULT_WEAPON_STATS, STAR_UNIQUE_ABILITIES, computePreBattleStats, countAccessoryAttrBonus, evalSisterBaseAtkForSlot, formatSisterBaseAtkBadge, getAvailableNormalEnchants, getDefaultEnchantsForProfession, getOverEnchantsForProfession, parseSisterBaseAtkSpec, resolveCardStarAbility, resolveCardTierStats, resolveMemberEnchants, resolveMemberEquipment } from '../src/engine/constants.js';
import { buildDbIndex, calcAutoRaidMechCut, calcHitMask, evaluateDamage, evaluateTimelineDamage, isKnownAttackRange, isSlotRaidAdvantage, parseSubAttrGrants, resolveEffectDurationMeta, resolveSkillHealSpec, resolveSubAttrGrantTargets } from '../src/engine/damageEngine.js';
import { applyBulkRaidLeader, buildRaidRowsFromTimeline, evaluateRaid, evaluateRaidScore, getActiveRaidRowIndices, getExecutableRaidActionsForCard, getRowActingSlotIndices, resolveRaidRowLeaderSlot, resolveRaidTimelinePlan } from '../src/engine/raidEngine.js';
import { createDefaultState, createEmptyNormalEnchants, createEmptyTeam, detectEnemyCountConflicts, exportBackupJson, hydrateMemberEnchantsFromCard, importBackupJson, moveTeamSlot, reconcileLegacyExtraHitsNotice, reconcileSyncedSkillRecordsWithTeam, resetActiveTeamWorkspace, resetAllCardEnchantsToDefault, resetCardEnchantsToDefault, resolveEnemyCountConflicts, setCardEnchants, switchActiveTeam, syncAllTeamsCardEnchants, upgradeLegacyCardEnchants, validateV3StateStructure } from '../src/state.js';
import {
  SISTER_CHARGE_EX,
  SISTER_CHARGE_NORMAL,
  SISTER_CHARGE_UNISON,
  analyzeSteadyLoop,
  buildLoopMembers,
  buildReturnCtDistribution,
  buildSteadySyncPlan,
  buildSyncedSkillRecords,
  calcActionExGain,
  calcChargeReturnCt,
  calcEffectiveActionCt,
  calcEffectiveExUp,
  calcSkillExCostDetailed,
  calcUnisonExBonus,
  getMemberBonusProcSpec,
  getMemberCounterSpec,
  parseSisterLoopSpec,
  parseUniqueStateSpec,
  simulateTimeline,
} from '../src/engine/exLoopEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/database.json'), 'utf8'));
const oracle = JSON.parse(fs.readFileSync(path.join(__dirname, 'v215-oracle.json'), 'utf8'));
const dbIndex = buildDbIndex(db);

// Test-only fixture with 3 populated teams (production createDefaultState() starts with 5 clean empty teams)
function createSeededTestState() {
  const st = createDefaultState();
  const seededTeams = [
    {
      name: '阵容1 · 光神演示',
      autoBaseStats: true,
      useStandardEquip: true,
      members: [
        { char: '聖沙', face: 'サマーエクラエル', tier: 'C3', atk: 5000, hp: 26000 },
        { char: 'リア', face: 'トロピカルミエル', tier: 'C3', atk: 5000, hp: 26000 },
        { char: 'ロロット', face: '碧水のミューズ', tier: 'C3', atk: 5000, hp: 26000 },
        { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3', atk: 5000, hp: 26000 },
        { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3', atk: 5000, hp: 26000 },
      ],
      sister1: 'メルエル',
      sister2: 'ヴィーナス【神光】',
    },
    {
      name: '阵容2 · EX循环演示',
      autoBaseStats: true,
      useStandardEquip: true,
      members: [
        { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3', atk: 5000, hp: 18000 },
        { char: 'フィオナ', face: '初日の出を迎えて', tier: 'C3', atk: 4500, hp: 19000 },
        { char: 'コハルコ', face: '正義のハッカー', tier: 'C3', atk: 3800, hp: 17000 },
        { char: 'ルリエル', face: '加護の角笛', tier: 'C3', atk: 3600, hp: 16500 },
        { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3', atk: 6359, hp: 14484 },
      ],
      sister1: 'ヴィーナス',
      sister2: 'ヴィーナス【神光】',
    },
    {
      name: '阵容3 · 2.1.5基线',
      autoBaseStats: false,
      useStandardEquip: true,
      members: [
        { char: '梨緒', face: '霹靂の射手', tier: 'C3', atk: 2000, hp: 12175 },
        { char: 'アナ', face: '賀正ウェルカム', tier: 'C3', atk: 2400, hp: 38648 },
        { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3', atk: 6107, hp: 16761 },
        { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3', atk: 2600, hp: 11557 },
        { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3', atk: 6359, hp: 14484 },
      ],
      sister1: 'ルヴィネ',
      sister2: 'メルエル',
    },
    createEmptyTeam('阵容4'),
    createEmptyTeam('阵容5'),
  ];
  st.teams = seededTeams.map((tm) => {
    const base = createEmptyTeam(tm.name);
    return {
      ...base,
      ...tm,
      members: [0, 1, 2, 3, 4].map((mi) => ({ ...base.members[mi], ...(tm.members?.[mi] || {}) })),
    };
  });
  st.activeTeamIndex = 2;
  st.damage.slots[0].acting = '否';
  st.damage.slots[0].skill = '仅普攻';
  st.damage.slots[0].mechCut = 100;
  st.damage.slots[1].acting = '否';
  st.damage.slots[1].skill = 'EX2';
  st.damage.slots[1].mechCut = 50;
  st.damage.slots[2].skill = 'EX2+（强化）';
  st.damage.slots[3].skill = 'EX2+';
  st.damage.slots[3].mechCut = 50;
  st.damage.slots[4].skill = 'EX2+（强化）';
  st.damage.unison.leader = 4;
  st.skillRecords = [
    { char: 'シスター', face: 'ルヴィネ', skill: 'チームスキル', uses: 1, target: '自动', overrides: {} },
    { char: 'シスター', face: 'ルヴィネ', skill: 'アクティブ', uses: 2, target: '自动', overrides: {} },
    { char: '梨緒', face: '霹靂の射手', skill: 'EX2', uses: 1, target: '敌3', overrides: {} },
    { char: 'アナ', face: '賀正ウェルカム', skill: 'EX2', uses: 3, target: '自动', overrides: {} },
    { char: 'ルヴィネ', face: '新たなる女神の器', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
    { char: 'ルヴィネ', face: '新たなる女神の器', skill: 'EX2', uses: 15, target: '自动', overrides: {} },
    { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', skill: 'EX2', uses: 10, target: '自动', overrides: {} },
    { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', skill: 'EX1', uses: 3, target: '自动', overrides: {} },
  ];
  syncAllTeamsCardEnchants(st, dbIndex);
  return st;
}

function buildStateFromOracle() {
  const dv = oracle.damageView;
  const activeTeamIdx = oracle.teams.findIndex((t) =>
    t.members.every((m, i) => m.char === dv['r3_角色'][i] && m.face === dv['r4_卡面'][i])
  );
  const idx = activeTeamIdx >= 0 ? activeTeamIdx : 0;

  const damageSlots = [0, 1, 2, 3, 4].map((i) => ({
    acting: dv['r6_是否出手'][i] || '是',
    skill: dv['r7_技能'][i] || 'EX2',
    rush: dv['r8_RUSH'][i] ?? 101,
    crit: dv['r9_暴击'][i] || '是',
    element: dv['r10_属性相性'][i] || '有利',
    stun: dv['r11_敌人眩晕'][i] || '是',
    unisonBonus: dv['r19_合击专用增幅%'][i] ?? 0,
    selfAtkBuff: dv['r26_自身 ATK 加成%'][i] ?? 0,
    charge: dv['r27_蓄力'][i] || '无',
    burstLv: dv['r28_固有／爆裂等级'][i] ?? 0,
    extraHits: dv['r29_追加攻击次数'][i] ?? '',
    overheal: dv['r30_超额治疗量%'][i] ?? 200,
    consumedEx: dv['r31_消耗 EX 槽'][i] ?? 500,
    useCount: dv['r32_倍率成长次数'][i] ?? 3,
    enchantType: dv['r33_特殊附魔'][i] || '无',
    enchantVal: dv['r34_附魔数值%'][i] ?? 50,
    mechCut: dv['r35_敌方机制减伤%'][i] ?? 0,
    enemyReduction: dv['r36_敌方减伤%'][i] ?? 0,
    position: dv['r37_角色站位'][i] ?? i + 1,
    enemyOverride: dv['r38_敌人数覆盖'][i] ?? '',
  }));

  const leaderName = dv['r20_领队列号'][0];
  const leaderSlot = Math.max(1, oracle.teams[idx].members.findIndex((m) => m.char === leaderName) + 1);

  const skillRecords = oracle.skills.map((s) => {
    const overrides = {};
    for (let k = 0; k < 6; k++) {
      const sl = s.slots[k];
      if (!sl) continue;
      // Only include explicit overrides if needed; keep blank for auto
      overrides[k + 1] = {};
    }
    return {
      char: s.char,
      face: s.face,
      skill: s.skill,
      uses: s.uses ?? '',
      target: s.target || '',
      overrides,
    };
  });

  return {
    teams: oracle.teams,
    activeTeamIndex: idx,
    damage: {
      enemyCount: 5,
      target: dv.target || '敌3',
      targetNotes: dv.targetNotes ?? null,
      autoSisterPassive: false, // v2.1.5 Excel only counted manually registered Sister team skills
      excelLegacyOhCompat: true, // v2.1.5 Excel had an OR-leak quirk on @OH/@FOH; real-game mode strictly enforces target filters
      slots: damageSlots,
      unison: {
        leader: leaderSlot,
        rush: dv['r20_领队列号'][2] ?? 101,
        enemies: [0, 1, 2, 3, 4].map(() => ({ element: '跟随领队', stun: '跟随领队', mechCut: '' })),
      },
    },
    skillRecords,
    skillSpecial: {
      attrCountManual: '',
      autoPrereq: '是',
      godManual: ['', '', '', '', ''],
      subAttrManual: ['', '', '', '', ''],
      healDriveCap: '',
      enemyExGauge: 0,
    },
  };
}

test('Oracle parity: v2.1.5 default team damage, unison, and raid score', () => {
  const state = buildStateFromOracle();
  const res = evaluateDamage(dbIndex, state);
  const dv = oracle.damageView;

  console.log('--- Oracle Parity Diagnostics ---');
  for (let i = 0; i < 5; i++) {
    const gotPct = Math.round(res.charResults[i].atkMult * 100) + '%';
    const expPct = dv['r12_ATK 倍率'][i];
    console.log(
      `Slot ${i + 1} (${res.charResults[i].slot.char}): ATK% got=${gotPct} exp=${expPct} | SkillExp got=${res.charResults[i].skillExp} exp=${dv['r13_技能期望伤害'][i]} | NormalExp got=${res.charResults[i].normalExp} exp=${dv['r14_普攻期望伤害'][i]}`
    );
  }
  console.log(`UnisonExp got=${res.unison.exp} exp=${dv['r21_合击期望伤害'][0]}`);
  console.log(`HealDrive got=${JSON.stringify(res.healDrive)} expOn=${oracle.skillSpecial.healDriveOn} expAtk=${oracle.skillSpecial.healDriveAtk}`);

  // Verify exact parity on all 5 slots (ATK%, SkillExp, NormalExp) + Unison
  for (let i = 0; i < 5; i++) {
    assert.equal(Math.round(res.charResults[i].atkMult * 100) + '%', dv['r12_ATK 倍率'][i], `Slot ${i + 1} ATK%`);
    assert.equal(res.charResults[i].skillExp, dv['r13_技能期望伤害'][i], `Slot ${i + 1} skillExp`);
    assert.equal(res.charResults[i].normalExp, dv['r14_普攻期望伤害'][i], `Slot ${i + 1} normalExp`);
  }
  assert.equal(res.unison.exp, dv['r21_合击期望伤害'][0], 'Unison expected damage');

  // Verify Raid shield cutting (r3 two shields 7000 -> 9000 + sub-attribute advantage)
  const raidRes = evaluateRaid(dbIndex, res, {
    round: 'r3',
    adv1: '光',
    adv2: '',
    enemies: 5,
    subAttr: ['光', '', '', '', ''],
    rows: [
      { leader: 'ルヴィネ', actions: ['普通攻击', '', '', '', ''] }, // planning row -> ignored
      { leader: 'ルヴィネ', actions: ['普通攻击', '', 'EX2+（强化）', '', 'EX2+（强化）'] }, // 10*10 + 60*10 + 60*10 + 50*10 = 1800
    ],
  });
  assert.equal(raidRes.rows[0].cut, null, 'Pre-shield planning row does not cut shield');
  assert.equal(raidRes.rows[1].cut, 1800, 'Shield cut with sub-attr advantage + AOE EX + unison leader advantage');
  assert.equal(raidRes.shield1Rem, 5200, 'r3 Shield 1 starts at 7000 -> 5200');
  assert.equal(raidRes.shield2Max, 9000, 'r3 Shield 2 starts at 9000');
});

test('v2.1.5 battle condition edge cases (RUSH, notes 22/23, mark dedup, blank round)', () => {
  // 1. マハムート 降誕の聖夜竜 EX2 帯電 at targetNotes 22 vs 23
  const baseState = {
    teams: [
      {
        name: 'T1',
        members: [
          { char: 'マハムート', face: '降誕の聖夜竜', atk: 3000, hp: 10000 },
          { char: '', face: '', atk: 0, hp: 0 },
          { char: '', face: '', atk: 0, hp: 0 },
          { char: '', face: '', atk: 0, hp: 0 },
          { char: '', face: '', atk: 0, hp: 0 },
        ],
        sister1: '',
        sister2: '',
      },
    ],
    activeTeamIndex: 0,
    damage: {
      enemyCount: 1,
      target: '敌1',
      targetNotes: 22,
      slots: [0, 1, 2, 3, 4].map((i) => ({
        acting: i === 0 ? '是' : '否',
        skill: i === 0 ? 'EX2' : '',
        rush: 30,
        crit: '否',
        element: '通常',
        stun: '否',
        position: i + 1,
      })),
      unison: { leader: 1, rush: 30, enemies: [] },
    },
    skillRecords: [{ char: 'マハムート', face: '降誕の聖夜竜', skill: 'EX2', uses: 1, target: '敌1', overrides: {} }],
    skillSpecial: {},
  };

  const r22 = evaluateDamage(dbIndex, baseState);
  assert.equal(r22.charResults[0].perEnemy[0].markPct, 0, 'Notes 22 should NOT trigger 帯電');
  assert.equal(r22.charResults[0].skillAtkBuff, 150, 'RUSH 30 -> +150% ATK');

  baseState.damage.targetNotes = 23;
  const r23 = evaluateDamage(dbIndex, baseState);
  assert.equal(r23.charResults[0].perEnemy[0].markPct, 20, 'Notes 23 triggers 帯電 (+20% mark)');

  // 2. Same mark class on same enemy takes MAX (not SUM)
  baseState.skillRecords = [
    { char: '梨緒', face: '霹靂の射手', skill: 'EX2', uses: 1, target: '敌1', overrides: {} },
    { char: '梨緒', face: '霹靂の射手', skill: 'EX2', uses: 1, target: '敌1', overrides: {} },
  ];
  const rMark = evaluateDamage(dbIndex, baseState);
  assert.equal(rMark.enemyMarkTotals[0], 50, 'Duplicate 標的 on same enemy stays 50% (not 100%)');

  // 3. Blank round in Raid Score leaves total null
  const scBlank = evaluateRaidScore(r23, {
    round: '',
    clearSec: 60,
    maxRush: 100,
    rocketStart: 1,
    unisonMembers: 5,
    rumbleWins: 5,
    challenges: 1,
    overheal: 0,
    actionCount: 20,
  });
  assert.equal(scBlank.total, null, 'Blank round must yield null total score');

  const scR3 = evaluateRaidScore(r23, {
    round: 'r3',
    clearSec: 60,
    maxRush: 100,
    rocketStart: 1,
    unisonMembers: 5,
    rumbleWins: 5,
    challenges: 1,
    overheal: 0,
    actionCount: 20,
  });
  assert.equal(scR3.breakCount, 2, 'r3 defaults to 2 breaks');
  assert.ok(scR3.total > 2000000, 'r3 valid total score computed');
});

test('EX-loop core formulas match Wiki specifications', () => {
  // Normal attack: ceil((100 + EX_UP) / 3.75)
  assert.equal(calcActionExGain(0, 'normal'), 27);   // 100/3.75 = 26.67 -> 27
  assert.equal(calcActionExGain(100, 'normal'), 54); // 200/3.75 = 53.33 -> 54
  assert.equal(calcActionExGain(100, 'charge'), 134); // 200/1.5 = 133.33 -> 134
  assert.equal(calcActionExGain(100, 'chargedNormal'), 67); // 200/3 = 66.67 -> 67
  assert.equal(calcActionExGain(100, 'normal', true), 32); // withered: floor(54 * 0.6) = 32

  // Skill buff EX上昇 cap is 300, base & equip are uncapped
  assert.equal(calcEffectiveExUp(100, 120, 450), 520); // 100 + 120 + min(300, 450)

  // Action CT shortening: floor(ct * (100 - pct) / 100), floor 5CT
  assert.equal(calcEffectiveActionCt(19, 21), 15); // Wiki example: 19 * 0.79 = 15.01 -> 15
  assert.equal(calcEffectiveActionCt(15, 80), 5);  // 15 * 0.20 = 3 -> floor 5CT

  // Unison EX bonus: count * 40 * (1 + sister%)
  assert.equal(calcUnisonExBonus(1), 0);
  assert.equal(calcUnisonExBonus(2), 80);
  assert.equal(calcUnisonExBonus(3), 120);
  assert.equal(calcUnisonExBonus(5), 200);
  assert.equal(calcUnisonExBonus(3, 50), 180); // Sister Venus +50%

  // Unison charge return CT: floor(avg)
  assert.equal(calcChargeReturnCt(['ディフェンス', 'スピード']), 9); // floor((7+12)/2) = 9
});

test('EX-loop Mode 1 (Steady Diagnosis) & Mode 2 (Timeline Simulator)', () => {
  const team = {
    name: 'LoopTest',
    members: [
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', atk: 3000, hp: 10000 },
      { char: 'フィオナ', face: '初日の出を迎えて', atk: 3000, hp: 10000 },
      { char: 'コハルコ', face: '正義のハッカー', atk: 3000, hp: 10000 },
      { char: 'ルリエル', face: '加護の角笛', atk: 3000, hp: 10000 },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', atk: 5000, hp: 14000 },
    ],
    sister1: 'ヴィーナス',
    sister2: '',
  };

  const loopCfg = {
    members: [0, 1, 2, 3, 4].map(() => ({
      equipExInit: 20,
      equipExUp: 120,
      limitBreakReducePct: 10,
      extraCtShortenPct: 0,
      extraExUpBuff: 0,
    })),
    steady: {
      ctMode: 'max',
      ctInterval: 1,
      globalCtShortenPct: 40,
      beats: [
        { name: '拍 A', actions: [{ slotIdx: 0, action: 'EX1' }, { slotIdx: 1, action: 'EX1' }] },
        { name: '拍 B', actions: [{ slotIdx: 2, action: 'EX2' }, { slotIdx: 3, action: '普攻' }, { slotIdx: 4, action: '普攻' }] },
      ],
    },
    timeline: {
      steps: 20,
      ctMode: 'max',
      rocketStart: 'PERFECT',
      defaultActions: ['EX1', 'EX1', 'EX2', '普攻', '普攻'],
    },
  };

  const steadyRes = analyzeSteadyLoop(dbIndex, team, loopCfg);
  assert.equal(steadyRes.sisterProfile.unisonExPct, 50, 'Auto-detected Sister Venus +50% unison EX');
  assert.equal(steadyRes.beats.length, 2);
  assert.ok(steadyRes.economics.totalGain > 0);
  console.log('Steady verdict:', steadyRes.verdictLabel, 'Net:', steadyRes.economics.net);

  const tlRes = simulateTimeline(dbIndex, team, loopCfg);
  assert.equal(tlRes.steps.length, 20);
  assert.ok(tlRes.summary.totalCt > 0);
  for (const st of tlRes.steps) {
    assert.ok(st.exAfter >= 0 && st.exAfter <= 400, `EX gauge stayed within [0,400] at step ${st.step}`);
  }
  console.log('Timeline summary:', JSON.stringify(tlRes.summary));
});

test('Growth tiers (★3 / ★4 / ★5 / C1 / C2 / C3) match Wiki MAX+Core3 and tier ability formulas', () => {
  // 1. ATK card: フィオナ 流星の姫君 (Wiki MAX+C3: HP 12535, ATK 3645, EX 40, EXup 108)
  const fiona = dbIndex.cardByKey.get('フィオナ|流星の姫君');
  const fC3 = resolveCardTierStats(fiona, 'C3');
  assert.equal(fC3.hp, 12535);
  assert.equal(fC3.atk, 3645);
  assert.equal(fC3.exInit, 40);
  assert.equal(fC3.exUp, 108);
  assert.equal(fC3.exCostReducePct, 10);

  const f3 = resolveCardTierStats(fiona, '★3');
  assert.equal(f3.exInit, 30);
  assert.equal(f3.exUp, 81);
  assert.equal(f3.exCostReducePct, 0);
  assert.ok(Math.abs(f3.atk - Math.round(1512 * 1.1)) <= 2, `★3 Lv100+affection ATK expected ~1663, got ${f3.atk}`);

  const f4 = resolveCardTierStats(fiona, '★4');
  assert.equal(f4.exInit, 35);
  assert.equal(f4.exUp, 95);
  assert.equal(f4.exCostReducePct, 5);
  assert.equal(f4.predicted, true);

  const f5 = resolveCardTierStats(fiona, '★5');
  const fC1 = resolveCardTierStats(fiona, 'C1');
  const fC2 = resolveCardTierStats(fiona, 'C2');
  assert.ok(f3.atk < f4.atk && f4.atk < f5.atk && f5.atk < fC1.atk && fC1.atk < fC2.atk && fC2.atk < fC3.atk);

  // 2. SUP card: ヨミ 爆裂破邪の巫女 (Wiki MAX+C3: EX 70 = 40 + 30 SUP Core3, EXup 132)
  const yomi = dbIndex.cardByKey.get('ヨミ|爆裂破邪の巫女');
  assert.equal(resolveCardTierStats(yomi, 'C3').exInit, 70);
  assert.equal(resolveCardTierStats(yomi, 'C2').exInit, 60);
  assert.equal(resolveCardTierStats(yomi, 'C1').exInit, 55);
  assert.equal(resolveCardTierStats(yomi, '★5').exInit, 50);
  assert.equal(resolveCardTierStats(yomi, '★4').exInit, 40);
  assert.equal(resolveCardTierStats(yomi, '★3').exInit, 30);

  // 3. SPD card: 梨緒 霹靂の射手 (Wiki MAX+C3: EXup 65 = 40 + 25 SPD Core3)
  const rio = dbIndex.cardByKey.get('梨緒|霹靂の射手');
  assert.equal(resolveCardTierStats(rio, 'C3').exUp, 65);
  assert.equal(resolveCardTierStats(rio, 'C2').exUp, 55);
  assert.equal(resolveCardTierStats(rio, 'C1').exUp, 50);
  assert.equal(resolveCardTierStats(rio, '★5').exUp, 45);
  assert.equal(resolveCardTierStats(rio, '★4').exUp, 37);
  assert.equal(resolveCardTierStats(rio, '★3').exUp, 30);
});

test('Time-Stop Warmup Completed fixes all unit CTs to 5 in steady & timeline modes', () => {
  const team = {
    name: 'TimeStopTest',
    members: [
      { char: '梨緒', face: '霹靂の射手', atk: 2000, hp: 12175 },
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38648 },
      { char: 'ルヴィネ', face: '新たなる女神の器', atk: 6107, hp: 16761 },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', atk: 2600, hp: 11557 },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', atk: 6359, hp: 14484 },
    ],
    sister1: '',
    sister2: '',
  };

  const baseCfg = {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExInit: 0, equipExUp: 0, extraCtShortenPct: 0 })),
    steady: {
      ctMode: 'max',
      ctInterval: 1,
      globalCtShortenPct: 0,
      beats: [
        { name: 'A', actions: [{ slotIdx: 0, action: '普攻' }, { slotIdx: 1, action: '普攻' }] },
        { name: 'B', actions: [{ slotIdx: 2, action: '普攻' }, { slotIdx: 3, action: '普攻' }, { slotIdx: 4, action: '普攻' }] },
      ],
    },
    timeline: {
      steps: 12,
      ctMode: 'max',
      rocketStart: 'PERFECT',
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '蓄力'],
    },
  };

  const offSteady = analyzeSteadyLoop(dbIndex, team, baseCfg);
  assert.ok(offSteady.members.every((m) => m.effCt > 5), 'Without timeStopReady, unshortened CTs exceed 5');

  const onCfg = { ...baseCfg, timeStopReady: true };
  const onSteady = analyzeSteadyLoop(dbIndex, team, onCfg);
  assert.equal(onSteady.timeStopReady, true);
  for (const m of onSteady.members) {
    assert.equal(m.effCt, 5, `${m.char} effCt must be fixed at 5 when timeStopReady=true`);
    assert.equal(m.atCtFloor, true);
    assert.equal(m.timeStopForced, true);
  }

  const onTl = simulateTimeline(dbIndex, team, onCfg);
  assert.equal(onTl.timeStopReady, true);
  for (const st of onTl.steps) {
    for (const act of st.actions) {
      assert.equal(act.returnCt, 5, `Step #${st.step} ${act.char} (${act.executed}) returnCt must be fixed at 5`);
    }
    for (const p of st.posAfter) {
      if (p != null) assert.ok(p <= 5, `Time-stop track position should stay <= 5, got ${p}`);
    }
  }
});

test('Sister passive & active EX-loop and notes-advance integration across steady & timeline', () => {
  // 1. All newline-cleaned limited Sisters must resolve cleanly
  const checkNames = [
    'ヴィーナス',
    'ヴィーナス【神光】',
    'ネーゼマイン【悪戯】',
    'アナ【新春】',
    'ウィステリア【怠惰】',
    'せつな【開花】',
    'パテル',
    'ロロット',
    'ルリエル',
    'ステラ',
  ];
  for (const nm of checkNames) {
    const sis = dbIndex.sisterByName.get(nm);
    assert.ok(sis, `Sister "${nm}" must exist in sisterByName`);
    const spec = parseSisterLoopSpec(sis);
    assert.equal(spec.hasLoopImpact, true, `Sister "${nm}" should be recognized as having EX/CT/Notes loop impact`);
  }

  // 2. Passive EX上昇 (パテル: 闇 & スピード +20) & Permanent CT-1 (ロロット: 神族 & ヒール -1)
  const passiveTeam = {
    name: 'SisterPassiveTest',
    members: [
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', atk: 2600, hp: 11557 }, // 闇 + 神族 + サポート (not SPD)
      { char: '梨緒', face: '霹靂の射手', atk: 3000, hp: 10000 },                      // 雷 + 人間 + スピード (not 闇)
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38648 },                    // 炎 + 神族 + ヒール (matches ロロット!)
      { char: 'コハルコ', face: '正義のハッカー', atk: 3000, hp: 10000 },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', atk: 6359, hp: 14484 },
    ],
    sister1: 'パテル',
    sister2: 'ロロット',
  };
  const noSisMembers = buildLoopMembers(dbIndex, { ...passiveTeam, sister1: '', sister2: '' }, {});
  const withSisMembers = buildLoopMembers(dbIndex, passiveTeam, {});
  assert.equal(withSisMembers[0].sisterExUp, 0, 'パテル must NOT buff 闇+サポート (requires 闇 AND スピード)');
  assert.equal(withSisMembers[1].sisterExUp, 0, 'パテル must NOT buff 光+スピード (requires 闇 AND スピード)');
  assert.equal(withSisMembers[2].sisterPermCtDelta, -1, 'ロロット gives 神族+ヒール permanent CT -1');
  assert.equal(withSisMembers[2].ctMax, noSisMembers[2].ctMax - 1, 'Permanent CT-1 lowers ctMax by 1');

  // Verify 闇+スピード card gets +20 EX上昇 from パテル
  const darkSpdCard = db.cards.find((c) => !c.isSister && c.attribute === '闇' && c.profession === 'スピード');
  assert.ok(darkSpdCard, 'At least one 闇+スピード card exists');
  const darkSpdTeam = {
    ...passiveTeam,
    members: [{ char: darkSpdCard.name, face: darkSpdCard.title, atk: 3000, hp: 10000 }, ...passiveTeam.members.slice(1)],
  };
  const mDarkSpd = buildLoopMembers(dbIndex, darkSpdTeam, {});
  assert.equal(mDarkSpd[0].sisterExUp, 20, `パテル gives ${darkSpdCard.name} (闇+スピード) EX上昇 +20`);

  // 3. Steady-state Sister active EX + Notes Advance (ヴィーナス + ヴィーナス【神光】)
  const activeTeam = {
    name: 'SisterActiveTest',
    members: [
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', atk: 3000, hp: 10000 },
      { char: 'フィオナ', face: '初日の出を迎えて', atk: 3000, hp: 10000 },
      { char: 'ルヴィネ', face: '新たなる女神の器', atk: 5000, hp: 15000 },
      { char: 'ルリエル', face: '加護の角笛', atk: 3000, hp: 10000 },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', atk: 6000, hp: 14000 },
    ],
    sister1: 'ヴィーナス',
    sister2: 'ヴィーナス【神光】',
  };
  const activeCfg = {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExInit: 0, equipExUp: 0 })),
    steady: {
      ctMode: 'max',
      ctInterval: 1,
      sisterActiveMode: 'every_cycle',
      beats: [
        { name: 'A', actions: [{ slotIdx: 0, action: 'EX1' }, { slotIdx: 1, action: 'EX1' }] },
        { name: 'B', actions: [{ slotIdx: 2, action: 'EX2' }, { slotIdx: 3, action: '普攻' }, { slotIdx: 4, action: '普攻' }] },
      ],
    },
    timeline: {
      steps: 10,
      ctMode: 'max',
      sisterActiveMode: 'auto',
      sisterInitGauge: 100, // full gauge on entry to verify immediate trigger
      initPositions: [1, 1, 5, 5, 5],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  };

  const stRes = analyzeSteadyLoop(dbIndex, activeTeam, activeCfg);
  assert.equal(stRes.economics.sisterGain, 100, 'Every-cycle Sister ヴィーナス adds +100 EX per cycle');
  assert.equal(stRes.effectiveSisterUnisonExPct, 25, '1 trigger across 2 unison beats averages +25% unison EX');
  assert.equal(stRes.members[0].sisterAdvReceived, 4, 'Every-cycle Sister ヴィーナス【神光】 adds +4 notes advance');

  // 4. Timeline auto trigger: step 1 unison with EX2 triggers both ヴィーナス (+100 EX, +50% unison EX) & ヴィーナス【神光】 (allies at 5CT pulled to 1CT!)
  const tlRes = simulateTimeline(dbIndex, activeTeam, activeCfg);
  const step1 = tlRes.steps[0];
  assert.equal(step1.sisterEvents.length, 2, 'Both full-gauge Sisters fire on step 1 unison + EX2');
  assert.equal(step1.exSisterGain, 100, 'Sister ヴィーナス grants +100 EX on step 1');
  assert.equal(step1.exUnisonGain, 120, '2-member unison with Sister ヴィーナス +50% grants 80*1.5 = 120 EX');
  // Slots 2, 3, 4 started at 5CT -> after dt=1 they were at 4CT -> ヴィーナス【神光】 pulls by 4 -> clamped at 1CT!
  assert.equal(step1.posAfter[2], 1, 'Slot 3 pulled to 1CT by Sister ヴィーナス【神光】');
  assert.equal(step1.posAfter[3], 1, 'Slot 4 pulled to 1CT by Sister ヴィーナス【神光】');
  assert.equal(step1.posAfter[4], 1, 'Slot 5 pulled to 1CT by Sister ヴィーナス【神光】');
  // After triggering on step 1, both Sisters immediately continue charging from subsequent same-CT actions:
  // ヴィーナス (max 200, pre-action unison_arrive): 2*15.5(normal) + 15.5(EX2) + 4.5(unison) = 51/200 = 26%
  // ヴィーナス【神光】 (max 250, mid-step actor 0 EX2): 15.5(actor 1 normal) + 4.5(unison) = 20/250 = 8%
  assert.deepEqual(step1.sisterGaugesAfter, [26, 8], 'Both Sisters continue charging in the same CT after triggering');
  assert.ok(tlRes.steps[1].sisterGaugesAfter[0] > step1.sisterGaugesAfter[0], 'Sister gauge continues recharging on subsequent steps');
});

test('Database integrity: 307/307 title-matched Wiki MAX+Core3 stats with zero profession drift', () => {
  const chars = db.cards.filter((c) => !c.isSister);
  assert.equal(chars.length, 307);
  for (const c of chars) {
    assert.equal(c.stats?.source, 'wiki_max_core3', `${c.key} must have real Wiki MAX+Core3 stats`);
    assert.ok(c.stats.atk > 500 && c.stats.hp > 2000, `${c.key} stats must be full LV100+Core3 values`);
  }
  // Previously ID-drifted ATK cards (post-108xxx) must now have true ~3000+ Core3 ATK
  for (const key of [
    'メテオラ|爆砕★破壊天使',
    'アポロ(大人)|グロウンヒーロー',
    'リィベル|深淵書庫の管理者',
    'ジグ|竜焔の魔剣騎士',
    'クーシェン|斉天大聖',
    'ヘレナ|舞うは九浄の桜花',
  ]) {
    const card = dbIndex.cardByKey.get(key);
    assert.ok(card, `${key} exists`);
    assert.equal(card.profession, 'アタック');
    assert.ok(card.stats.atk >= 2700, `${key} Core3 ATK should be >= 2700, got ${card.stats.atk}`);
  }
  const nyVenus = chars.find((c) => c.title === '招福の明星');
  assert.ok(nyVenus && nyVenus.stats.atk === 3831, '招福の明星 Core3 ATK corrected to 3831');
  // All gacha ★3 ATK cards must have Core3 ATK >= 2600 (no SUP/HEAL mis-join)
  const badGachaAtk = chars.filter(
    (c) => c.profession === 'アタック' && c.stats.rarity === 3 && (c.stats.obtain || '').includes('ガチャ') && c.stats.atk < 2600
  );
  assert.equal(badGachaAtk.length, 0, `Unexpected low ATK gacha ★3 ATK cards: ${badGachaAtk.map((c) => `${c.key}=${c.stats.atk}`).join(', ')}`);
  // SUP / HEAL cards must not accidentally hold ATK-tier 3000+ stats
  assert.ok(chars.filter((c) => c.profession === 'ヒール').every((c) => c.stats.atk < 2200), 'No HEAL card mis-joined to ATK stats');
  assert.ok(chars.filter((c) => c.profession === 'サポート').every((c) => c.stats.atk < 2600), 'No SUP card mis-joined to ATK stats');
});

test('Independent EX cost reduction (Raksha, Sesia, Claudia, Oohime), min floor & immunity to other allies', () => {
  // 1. ラクシャ|円環の守護天使|EX2: official Wiki base 300 -> C3 -10%(270) -> -RUSH*1, floor 150, immune to other allies' EX reduction
  const rakshaEx2 = dbIndex.skillByKey.get('ラクシャ|円環の守護天使|EX2');
  assert.ok(rakshaEx2);
  assert.equal(rakshaEx2.loop.exCost, 300, 'Official Wiki base EX cost for ラクシャ|円環の守護天使 EX2 is 300');
  assert.equal(rakshaEx2.loop.immuneOtherExReduce, true);
  assert.equal(rakshaEx2.loop.minExFloor, 150);

  // RUSH 0, C3 (-10%), other ally grants -100 flat -> IMMUNE, still 270!
  const r0 = calcSkillExCostDetailed(rakshaEx2, {
    limitBreakReducePct: 10,
    otherBuffFlatReduce: 100,
    rush: 0,
  });
  assert.equal(r0.cost, 270, 'Raksha EX2 at RUSH=0 ignores other-ally -100 EX reduction (270)');
  assert.equal(r0.immuneSkipped, true);

  // RUSH 50 -> 270 - 50 = 220
  const r50 = calcSkillExCostDetailed(rakshaEx2, { limitBreakReducePct: 10, rush: 50 });
  assert.equal(r50.cost, 220);

  // RUSH 100 -> 270 - 100 = 170
  const r100 = calcSkillExCostDetailed(rakshaEx2, { limitBreakReducePct: 10, rush: 100 });
  assert.equal(r100.cost, 170);

  // RUSH 125 -> 270 - 125 = 145 -> clamped at minExFloor 150!
  const r125 = calcSkillExCostDetailed(rakshaEx2, { limitBreakReducePct: 10, rush: 125 });
  assert.equal(r125.cost, 150, 'Raksha EX2 clamped at 150 minimum floor when RUSH >= 120');
  assert.equal(r125.floorApplied, true);

  // 2. Timeline simulation with ラクシャ|円環の守護天使 + シャロン|純白のシスター (ally -100 EX reduce)
  // Verify Raksha's EX2/EX2+ cost decreases LIVE as RUSH grows step by step (and drops to 150 once RUSH >= 120)!
  const rakshaTeam = {
    name: 'RakshaExTest',
    members: [
      { char: 'シャロン', face: '純白のシスター', atk: 1200, hp: 9000 },
      { char: 'ラクシャ', face: '円環の守護天使', atk: 3300, hp: 12000 },
      { char: 'ルリエル', face: '加護の角笛', atk: 1000, hp: 7000 },
      { char: 'フィオナ', face: '流星の姫君', atk: 3600, hp: 12500 },
      { char: 'コハルコ', face: '正義のハッカー', atk: 1100, hp: 6500 },
    ],
    sister1: 'ヴィーナス',
    sister2: 'ヴィーナス【神光】',
  };
  const tlRaksha = simulateTimeline(dbIndex, rakshaTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExInit: 0, equipExUp: 0 })),
    timeline: {
      steps: 8,
      initRush: 105,
      initExOverride: 400,
      initPositions: [1, 1, 2, 2, 2],
      defaultActions: ['EX1', 'EX2', '普攻', '普攻', '普攻'],
      sisterActiveMode: 'auto',
      sisterInitGauge: 20,
    },
  });
  const rakshaActs = tlRaksha.steps
    .map((st) => st.actions.find((a) => a.slotIdx === 1 && a.executed.startsWith('EX2')))
    .filter(Boolean);
  assert.ok(rakshaActs.length >= 3, 'Raksha casts EX2/EX2+ multiple times across 8 steps');
  // Step 1: initRush 105 + Sharon normal(+1) + Sharon EX1(+1) + Raksha normal(+1) = 108 -> 270 - 108 = 162 (ignores Sharon's -100!)
  assert.equal(rakshaActs[0].spent, 162, `Step 1 Raksha EX2 dynamically reduces from 270 by live RUSH (got ${rakshaActs[0].spent})`);
  assert.ok(rakshaActs[1].spent < rakshaActs[0].spent, `Step 2 Raksha EX2+ costs less than Step 1 as RUSH rises (${rakshaActs[1].spent} < ${rakshaActs[0].spent})`);
  // Once RUSH crosses 120 (8 hits per EX2 + 10 hits per EX2+ + allies), cost reaches 150 floor!
  assert.equal(rakshaActs[rakshaActs.length - 1].spent, 150, 'Raksha EX2 hits 150 floor once live RUSH >= 120');

  // 3. Empirical Sister gauge verification (200 max for ヴィーナス, 250 max for ヴィーナス【神光】)
  const expectedStep1Gain = 2 * SISTER_CHARGE_NORMAL + 2 * SISTER_CHARGE_EX + SISTER_CHARGE_UNISON;
  assert.equal(tlRaksha.steps[0].sisterGaugeInfo[0].max, 200);
  assert.equal(tlRaksha.steps[0].sisterGaugeInfo[0].val, Math.round(40 + expectedStep1Gain));
  assert.equal(tlRaksha.steps[0].sisterGaugeInfo[1].max, 250);
  assert.equal(tlRaksha.steps[0].sisterGaugeInfo[1].val, Math.round(50 + expectedStep1Gain));

  // 4. セシア《前夜》 EX1 万成の恩寵 dynamically reduces official 300-cost (C3=270) EX2 by 20 per EX1 cast down to 150 floor
  const sesiaTeam = {
    name: 'SesiaTest',
    members: [
      { char: 'セシア《前夜》', face: '夜明けにみるユメ', atk: 3100, hp: 12000 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSesia = simulateTimeline(dbIndex, sesiaTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExInit: 0, equipExUp: 0, extraExUpBuff: 300 })),
    timeline: {
      steps: 8,
      initExOverride: 400,
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: {
        3: { actions: { 0: 'EX2' } }, // After 2 EX1 casts -> 270 - 40 = 230
        8: { actions: { 0: 'EX2' } }, // After 6 EX1 casts -> 270 - 120 = 150 (floor!)
      },
    },
  });
  assert.equal(tlSesia.steps[2].actions[0].spent, 230, 'Sesia EX2 (base 300, C3 270) after 2 EX1 casts costs 230');
  assert.equal(tlSesia.steps[7].actions[0].spent, 150, 'Sesia EX2 after 6 EX1 casts hits 150 floor');
});

test('Awake / Unique state (XX状態) auto-accumulation, EX2->EX2+ upgrade & loop buffs', () => {
  // 1. サチ|ダークトレジャー (リバース状態): 3 EX casts -> enters リバース状態 -> EX上昇+150 & EX2 auto-upgrades to EX2+
  const sachiCard = dbIndex.cardByKey.get('サチ|ダークトレジャー');
  const sachiSpec = parseUniqueStateSpec(sachiCard);
  assert.equal(sachiSpec.name, 'リバース状態');
  assert.equal(sachiSpec.maxGauge, 3);
  assert.ok(sachiSpec.whileActiveEffects.some((e) => e.kind === 'self_ex_up' && e.value === 150));

  const sachiTeam = {
    name: 'SachiAwake',
    members: [
      { char: 'サチ', face: 'ダークトレジャー', atk: 2000, hp: 10000 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSachi = simulateTimeline(dbIndex, sachiTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', equipExInit: 0, equipExUp: 0 }, {}, {}, {}, {}],
    timeline: {
      steps: 5,
      initExOverride: 400,
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { 4: { actions: { 0: 'EX2' } } }, // Step 4: after 3 EX1 casts, should be in リバース状態!
    },
  });
  assert.equal(tlSachi.steps[2].awakeEvents.length, 1, 'Sachi enters リバース状態 after 3rd EX1');
  assert.equal(tlSachi.steps[3].actions[0].executed, 'EX2+', 'Sachi EX2 auto-upgrades to EX2+ in リバース状態');
  assert.equal(
    tlSachi.steps[3].actions[0].effExUp,
    tlSachi.steps[0].actions[0].effExUp + 150,
    'Sachi gains +150 EX上昇 while in リバース状態'
  );

  // 2. アナ|賀正ウェルカム (賀正状態 ヒールドライブ): HEAL ally casting heal EX gains +10 EX
  const anaTeam = {
    name: 'AnaHealDrive',
    members: [
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlAnaOff = simulateTimeline(dbIndex, anaTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3', startAwake: false }, {}, {}, {}, {}],
    timeline: { steps: 3, initExOverride: 400, defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  const tlAnaOn = simulateTimeline(dbIndex, anaTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3', startAwake: true }, {}, {}, {}, {}],
    timeline: { steps: 3, initExOverride: 400, defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(
    tlAnaOn.steps[0].actions[0].skGain - tlAnaOff.steps[0].actions[0].skGain,
    10,
    'Heal Drive grants +10 EX when HEAL ally casts heal EX (even on non-timeStop step 1 without expiring before arrival)'
  );
  // Also verify timeStopReady auto-enables Heal Drive (15CT) without forcing startAwake EX2+, and initHealDrive='off' disables it
  const tlAnaTsAuto = simulateTimeline(dbIndex, anaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: false }, {}, {}, {}, {}],
    timeline: { steps: 3, initExOverride: 400, defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  const tlAnaTsOff = simulateTimeline(dbIndex, anaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: false }, {}, {}, {}, {}],
    timeline: { steps: 3, initExOverride: 400, initHealDrive: 'off', defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlAnaTsAuto.steps[0].actions[0].skGain, 10, 'timeStopReady auto-inherits Heal Drive +10 EX on Anna EX2');
  assert.equal(tlAnaTsOff.steps[0].actions[0].skGain, 0, 'initHealDrive=off cleanly disables initial Heal Drive');

  // 3. 梨緒|霹靂の射手 (霹靂状態 星力結晶): official EX2+ base cost is 100 (C3=90); +100 EX crystal covers shortfall from 10 EX!
  const rioTeam = {
    name: 'RioCrystal',
    members: [
      { char: '梨緒', face: '霹靂の射手', atk: 2000, hp: 12000 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlRio = simulateTimeline(dbIndex, rioTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true, exUpOverride: 50 }, {}, {}, {}, {}],
    timeline: { steps: 2, initExOverride: 10, defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlRio.steps[0].actions[0].executed, 'EX2+', 'Star Crystal +100 buffer allows casting 90-cost EX2+ from 10 EX');
  assert.equal(tlRio.steps[0].warnings.length, 0, 'Step 1 has no EX shortfall thanks to Star Crystal');
  assert.ok(tlRio.steps[0].awakeEvents.some((e) => e.stateName === '星力結晶'), 'Star Crystal consumption logged');

  // 4. クロト《厄災》|最後の魔王 (厄災状態): -20 EX cost on enter -> EX2+ costs 160 (180 - 20)
  const kurotoTeam = {
    name: 'KurotoAwake',
    members: [
      { char: 'クロト《厄災》', face: '最後の魔王', atk: 2200, hp: 9000 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlKuroto = simulateTimeline(dbIndex, kurotoTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, {}, {}, {}, {}],
    timeline: { steps: 2, initExOverride: 300, defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlKuroto.steps[0].actions[0].executed, 'EX2+');
  assert.equal(tlKuroto.steps[0].actions[0].spent, 160, '厄災状態 reduces Kuroto EX2+ cost by 20 (180 -> 160)');

  // 5. プトラ|蒼海の国の元気娘 (元気溌剌状態): CT -30% shorten while active
  const putraTeam = {
    name: 'PutraAwake',
    members: [
      { char: 'プトラ', face: '蒼海の国の元気娘', atk: 3331, hp: 12411 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlPutraOff = simulateTimeline(dbIndex, putraTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3', startAwake: false }, {}, {}, {}, {}],
    timeline: { steps: 2, defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'] },
  });
  const tlPutraOn = simulateTimeline(dbIndex, putraTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3', startAwake: true }, {}, {}, {}, {}],
    timeline: { steps: 2, defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.ok(
    tlPutraOn.steps[0].actions[0].returnCt < tlPutraOff.steps[0].actions[0].returnCt,
    `元気溌剌状態 CT-30% shortens Putra returnCt (${tlPutraOn.steps[0].actions[0].returnCt} < ${tlPutraOff.steps[0].actions[0].returnCt})`
  );
});

test('Micro-mechanics (Luvine Re-advent/Star Mark/EX recovery, exact absorb %, returnPos, EX refund) & all 11 awake fixes', () => {
  // 1. ルヴィネ (新たなる女神の器):
  //    - EX1: diffMainAttr notes advance (7 for different main-attr vs 4 for same main-attr) & distinctMainAttr*4% CT shorten
  //    - ポラリス状態: any ally EX1 +1 / EX2 +2 (max 15) -> enters 元素の星紋 LV1 (or LV4 under timeStopReady+startAwake)
  //    - EX2 / EX2+: at 元素の星紋 LV4+, absorbs distinctAttrCount*20 & recovers 20% (+20 for 5 attrs, +24 with EX1 attr+1!)
  //    - EX2+: 再臨 (2 uses) warps Luvine to 0CT to act again on next 2 different-main-attr ally arrivals!
  const luvineTeam = {
    name: 'LuvineFullTest',
    members: [
      { char: 'ルヴィネ', face: '新たなる女神の器', atk: 6107, hp: 16761 },          // 光
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38648 },                // 炎 (diff)
      { char: '梨緒', face: '霹靂の射手', atk: 2000, hp: 12175 },                    // 雷 (diff)
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', atk: 2600, hp: 11557 }, // 闇 (diff)
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', atk: 6359, hp: 14484 }, // 光 (same main-attr as Luvine!)
    ],
    sister1: '',
    sister2: '',
  };

  // 1A. Test EX1 diffMainAttr pull (7 vs 4), distinctMainAttr CT shorten (4 distinct main attrs = 16%), and ポラリス gauge accumulation
  const tlLuv1 = simulateTimeline(dbIndex, luvineTeam, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', startAwake: false, equipExUp: 400 })),
    timeline: {
      steps: 4,
      initExOverride: 400,
      initPositions: [1, 10, 10, 10, 10],
      defaultActions: ['EX1', 'EX2', 'EX2', 'EX2', '普攻'],
    },
  });
  const luvAct1 = tlLuv1.steps[0].actions[0];
  assert.equal(luvAct1.executed, 'EX1');
  const pullAna = luvAct1.notesEvents.find((e) => e.to === 'アナ');
  const pullMeru = luvAct1.notesEvents.find((e) => e.to === 'メルエル《極光》');
  assert.equal(pullAna.amount, 7, 'Luvine EX1 pulls different-main-attr ally (炎 アナ) by 7');
  assert.equal(pullMeru.amount, 4, 'Luvine EX1 pulls same-main-attr ally (光 メルエル) by 4');
  assert.equal(luvAct1.shortenPct, 16, 'Luvine EX1 grants 4 distinct main attrs * 4% = 16% CT shorten');
  // ポラリス状態 starts at +2 (★5 Unique Ability 初期固有ゲージ+2), +1 on Luvine EX1 -> 3/15, then +2*3 = +6 when 3 allies cast EX2 -> 9/15!
  assert.equal(tlLuv1.steps[0].uniqueStateAfter[0].gauge, 3, 'Luvine ポラリス starts at +2 (★5 UA) +1 on own EX1 = 3');
  assert.equal(tlLuv1.steps[1].uniqueStateAfter[0].gauge, 9, 'Luvine ポラリス +2 per any ally EX2 (3 + 6 = 9)');

  // 1B. Test 元素の星紋 LV4 EX recovery (+16 for 4 attrs) AND EX2+ 再臨 x2 (and stops after 2 uses!)
  const tlLuv2 = simulateTimeline(dbIndex, luvineTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 4,
      initExOverride: 400,
      initPositions: [1, 12, 14, 16, 18],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { actions: { 0: 'EX2' } } },
    },
  });
  // Step 1: Luvine at 1CT casts EX2 -> auto-upgrades to EX2+, recovers 6*20*20% = +24 EX (4 main attrs + ルヴィネ acc +1 + 梨緒 acc +1 = 6!), gets 再臨×2, returns to 5CT!
  // EX2+ pulls all allies by 10 -> positions become [5, 1, 3, 5, 7]
  assert.equal(tlLuv2.steps[0].actions[0].executed, 'EX2+', 'Luvine auto-upgrades EX2 -> EX2+ in ポラリス状態');
  assert.equal(tlLuv2.steps[0].actions[0].skGain, 24, 'Luvine EX2+ recovers 6 distinct attrs (4 main + 2 acc) * 20 * 20% = +24 EX at Star Mark LV4');
  assert.equal(tlLuv2.steps[0].reAdventCharges[0], 2, 'Luvine EX2+ grants 再臨×2');
  // Step 2 (dt=1): アナ (炎, diff main attr) arrives at 0CT -> Luvine warps from 4CT -> 0CT via 再臨 #1 (1 left) and acts again!
  assert.ok(tlLuv2.steps[1].arrived.includes(0), 'Step 2: Luvine warps onto ACT bar via 再臨 #1 with 炎 アナ');
  assert.equal(tlLuv2.steps[1].reAdventCharges[0], 1, 'Step 2: 再臨 charges decremented 2 -> 1');
  assert.ok(tlLuv2.steps[1].awakeEvents.some((e) => e.stateName === '再臨'), 'Step 2 logs 再臨 warp event');
  // Step 3 (dt=2): 梨緒 (雷, diff main attr) arrives at 0CT -> Luvine warps from 3CT -> 0CT via 再臨 #2 (0 left)!
  assert.ok(tlLuv2.steps[2].arrived.includes(0), 'Step 3: Luvine warps onto ACT bar via 再臨 #2 with 雷 梨緒');
  assert.equal(tlLuv2.steps[2].reAdventCharges[0], 0, 'Step 3: 再臨 charges exhausted (0 left)');
  // Step 4 (dt=2): ネーゼマイン (闇) arrives at 0CT -> Luvine is at 3CT with 0 再臨 left, so she does NOT warp!
  assert.equal(tlLuv2.steps[3].arrived.includes(0), false, 'Step 4: Luvine does not warp once 再臨×2 is exhausted');

  // 1C. Test 元素の星紋 seal accumulation LV1 -> LV2 on 5 normal attacks (4 distinct ally attrs + 1 Luvine rainbow seal)
  const tlLuvSeals = simulateTimeline(dbIndex, luvineTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 1, 1, 1],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // 4 allies contribute 炎, 雷, 闇, 光 (4 unique seals) + Luvine contributes 1 rainbow seal = 5 seals -> upgrades LV1 -> LV2!
  assert.equal(tlLuvSeals.steps[0].starMark.lv, 2, '5 seals (4 attrs + 1 rainbow) upgrade 元素の星紋 LV1 -> LV2');

  // 1D. Verify timeStopReady auto-inherits 元素の星紋 LV4 without startAwake, AND Luvine accessory (+1) + Luvine EX1 (+1) boosts EX2 absorb 20 (5 attrs) -> 24 (6 attrs)!
  const luvineOnlyAccTeam = {
    ...luvineTeam,
    members: [
      luvineTeam.members[0], // ルヴィネ (光, acc+1)
      luvineTeam.members[1], // アナ (炎)
      { char: 'ラクシャ', face: '円環の守護天使', atk: 2500, hp: 14000, tier: 'C3' }, // 雷 (no acc)
      luvineTeam.members[3], // ネーゼマイン (闇)
      luvineTeam.members[4], // メルエル (光)
    ],
  };
  const tlLuvNoEx1 = simulateTimeline(dbIndex, luvineOnlyAccTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: false }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 3,
      initExOverride: 400,
      initPositions: [1, 15, 16, 17, 18],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlLuvNoEx1.steps[0].actions[0].skGain, 20, '4 main attrs + ルヴィネ accessory(+1) = 5 attrs -> EX2 absorb +20 EX');

  const tlLuvAttrPlus = simulateTimeline(dbIndex, luvineOnlyAccTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: false }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 3,
      initExOverride: 400,
      initPositions: [1, 15, 16, 17, 18],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { actions: { 0: 'EX1' } }, 2: { actions: { 0: 'EX2' } } },
    },
  });
  assert.equal(tlLuvAttrPlus.steps[0].starMark.lv, 4, 'timeStopReady auto-inherits 元素の星紋 LV4 even without startAwake');
  const luvStep2 = tlLuvAttrPlus.steps[1].actions.find((a) => a.slotIdx === 0);
  assert.equal(luvStep2.skGain, 24, 'Luvine EX1 属性カウント+1 stacks with ルヴィネ accessory(+1): 5 -> 6 attrs (+20 -> +24 EX)');

  // 2. Exact EX absorb recovery percentage: サチ|ダークトレジャー EX2 = 150*20% = +30, EX2+ = 300*20% = +60 (NOT 150/300!)
  const sachiTeam = {
    name: 'SachiAbsorbTest',
    members: [
      { char: 'サチ', face: 'ダークトレジャー', atk: 3000, hp: 12000 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSachiEx2 = simulateTimeline(dbIndex, sachiTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: false }, {}, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  const tlSachiEx2p = simulateTimeline(dbIndex, sachiTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, {}, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlSachiEx2.steps[0].actions[0].skGain, 30, 'サチ|ダークトレジャー EX2 recovers 150*20% = +30 EX');
  assert.equal(tlSachiEx2p.steps[0].actions[0].skGain, 60, 'サチ|ダークトレジャー EX2+ recovers 300*20% = +60 EX');

  // 3. Return position overrides: アポロ|流星ライダー EX1 (fixed_1) & イクシリオン|健全シーレジャー EX1 (match_front2)
  const retTeam = {
    name: 'ReturnPosTest',
    members: [
      { char: 'アポロ', face: '流星ライダー', atk: 3000, hp: 12000 },
      { char: 'イクシリオン', face: '健全シーレジャー', atk: 3000, hp: 12000 },
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38648 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlRet = simulateTimeline(dbIndex, retTeam, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 3, 9],
      defaultActions: ['EX1', 'EX1', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlRet.steps[0].actions[0].returnCt, 1, 'アポロ|流星ライダー EX1 rewrites returnCt to 1');
  assert.equal(tlRet.steps[0].actions[0].returnNote, '技退1');
  // Step 2: イクシリオン arrives at T=3 (dt=2), while アポロ returned to 1 -> already acted? Wait: at step 1 アポロ->1, イクシリオン->2, アナ->8.
  // Let's test イクシリオン match_front2 directly when she arrives first and front-2 ally is at 7CT:
  const tlRet2 = simulateTimeline(dbIndex, retTeam, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 1,
      initExOverride: 400,
      initPositions: [8, 1, 15],
      defaultActions: ['普攻', 'EX1', '普攻', '普攻', '普攻'],
    },
  });
  // After dt=1, イクシリオン is at 0, アポロ is at 7, アナ is at 14 -> イクシリオン EX1 matches front-2 ally (アポロ at 7CT)!
  assert.equal(tlRet2.steps[0].actions[0].returnCt, 7, 'イクシリオン|健全シーレジャー EX1 returns to match front-2 ally (7CT)');
  assert.equal(tlRet2.steps[0].actions[0].returnNote, '贴2位');

  // 4. EX還元 (オオヒメ(ちぃ) EX2: ラッシュ50以上の時 +40 EX once party gains +30 RUSH)
  const oohimeMiniTeam = {
    name: 'ExRefundTest',
    members: [
      { char: 'オオヒメ(ちぃ)', face: '天恵の幼アバター', atk: 3000, hp: 12000 },
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38648 },
      { char: '梨緒', face: '霹靂の射手', atk: 2000, hp: 12175 },
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
    sister1: '',
    sister2: '',
  };
  const tlRefundLowRush = simulateTimeline(dbIndex, oohimeMiniTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initRush: 0,
      initExOverride: 400,
      initPositions: [1, 1, 1],
      defaultActions: ['EX2', 'EX2', 'EX2', '普攻', '普攻'],
    },
  });
  assert.equal(
    tlRefundLowRush.steps[0].awakeEvents.some((e) => e.stateName === 'EX還元'),
    false,
    'オオヒメ(ちぃ) EX2 does NOT grant EX還元 when RUSH < 50'
  );
  const tlRefund = simulateTimeline(dbIndex, oohimeMiniTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 10,
      initRush: 50,
      initExOverride: 400,
      initPositions: [1, 1, 1],
      defaultActions: ['EX2', 'EX2', 'EX2', '普攻', '普攻'],
    },
  });
  assert.ok(
    tlRefund.steps.some((st) => st.awakeEvents.some((e) => e.stateName === 'EX還元' && e.text.includes('返还 EX+40'))),
    'オオヒメ(ちぃ) EX2 EX還元 resolves and grants +40 EX after +30 RUSH when RUSH >= 50'
  );

  // 5. Key awake-state fixes from 68-card audit:
  //    - ラクシャ|円環の守護天使: single EX2 gives +3 gauge -> immediately enters 円環状態 (3/3)!
  //    - ルルカ|聖夜のキャロル: entering awake boosts Sister gauge by 30%
  //    - イレーナ|魅惑チョコラート: charges on ANY ally unison & grants +10 flat unison EX
  //    - サラン《暴食》: charges +1 every 5CT
  //    - フィオナ《魔王》: pulls front-2+ 人間/魔族 to match front-1 position on enter
  //    - クラウディア《黄昏》: vanishes after 1 exit; ロロット: upgradeEx2=true
  const awakeBatchTeam = {
    name: 'AwakeFixesBatch',
    members: [
      { char: 'ラクシャ', face: '円環の守護天使', atk: 3300, hp: 12000 },
      { char: 'ルルカ', face: '聖夜のキャロル', atk: 2000, hp: 10000 },
      { char: 'イレーナ', face: '魅惑チョコラート', atk: 2000, hp: 10000 },
      { char: 'サラン《暴食》', face: '甘い幸せの魔将', atk: 2000, hp: 10000 },
      { char: 'フィオナ《魔王》', face: '星を見るもの', atk: 3500, hp: 12000 },
    ],
    sister1: 'ヴィーナス', // maxGauge 150
    sister2: '',
  };
  const tlAwk = simulateTimeline(dbIndex, awakeBatchTeam, {
    timeStopReady: false,
    members: [
      { tier: 'C3', startAwake: false },
      { tier: 'C3', startAwake: true }, // ルルカ triggers +30% Sister gauge on init (20% -> 50% = 75/150)
      { tier: 'C3', startAwake: true }, // イレーナ grants +10 flat unison EX x3
      { tier: 'C3', startAwake: false }, // サラン《暴食》 charges +1 per 5CT
      { tier: 'C3', startAwake: false },
    ],
    timeline: {
      steps: 2,
      initExOverride: 400,
      sisterActiveMode: 'manual',
      sisterInitGauge: 20,
      initPositions: [5, 5, 10, 12, 15],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // Step 1 (dt=5): ラクシャ casts EX2 -> immediately enters 円環状態 (3/3)!
  assert.equal(tlAwk.steps[0].uniqueStateAfter[0].active, true, 'ラクシャ|円環 enters 円環状態 from a single EX2 (+3)');
  // Step 1 (dt=5): サラン《暴食》 gains +1 gauge from 5CT elapsed!
  assert.equal(tlAwk.steps[0].uniqueStateAfter[3].gauge, 1, 'サラン《暴食》 gains +1 gauge after 5CT');
  // Step 1: 2-man unison (ラクシャ+ルルカ) does NOT include イレーナ -> イレーナ's self-unison +10 MUST NOT fire (stays 80)!
  assert.equal(tlAwk.steps[0].exUnisonGain, 80, 'イレーナ awake (+10 自身のユニゾン) does NOT fire when イレーナ is not in unison');
  // When イレーナ DOES participate in the unison, she grants +10 flat unison EX (120 -> 130)!
  const tlAwkIrena = simulateTimeline(dbIndex, awakeBatchTeam, {
    timeStopReady: false,
    members: [
      { tier: 'C3', startAwake: false },
      { tier: 'C3', startAwake: true },
      { tier: 'C3', startAwake: true }, // イレーナ in unison at pos 5!
      { tier: 'C3', startAwake: false },
      { tier: 'C3', startAwake: false },
    ],
    timeline: {
      steps: 1,
      initExOverride: 400,
      sisterActiveMode: 'manual',
      sisterInitGauge: 20,
      initPositions: [5, 5, 5, 12, 15],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlAwkIrena.steps[0].exUnisonGain, 130, 'イレーナ awake grants +10 flat unison EX when イレーナ participates (120 -> 130)');
  // Step 1: ヴィーナス maxGauge=200 -> 20% (40) + ルルカ +30% (60) = 100, plus step 1 actions (2 normal + 1 EX + 1 unison = 51) = 151/200!
  assert.equal(tlAwk.steps[0].sisterGaugeInfo[0].max, 200);
  assert.equal(tlAwk.steps[0].sisterGaugeInfo[0].val, 151, 'ルルカ|聖夜 +30% Sister gauge boost applied cleanly');

  // Verify ロロット upgradeEx2 & クラウディア《黄昏》 vanish-after-1-exit
  const rorotto = dbIndex.cardByKey.get('ロロット|碧水のミューズ');
  const claudia = dbIndex.cardByKey.get('クラウディア《黄昏》|黄昏の姫君');
  assert.equal(parseUniqueStateSpec(rorotto).upgradeEx2, true, 'ロロット|碧水のミューズ upgrades EX2 -> EX2+');
  assert.equal(parseUniqueStateSpec(claudia).maxExitsBeforeVanish, 1, 'クラウディア《黄昏》 vanishes after 1 exit');

  // 6. Strict EX2 <-> EX2+ alternation for ラクシャ|円環の守護天使 (EX2+ exits 円環状態 to 0/3 and MUST NOT self-recharge!)
  const rakshaSolo = {
    name: 'RakshaCycleTest',
    members: [
      { char: 'ラクシャ', face: '円環の守護天使', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlRakCycle = simulateTimeline(dbIndex, rakshaSolo, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true, equipExUp: 500 }, {}, {}, {}, {}],
    timeline: {
      steps: 5,
      initExOverride: 400,
      initRush: 120,
      defaultActions: ['EX2+', '普攻', '普攻', '普攻', '普攻'], // Even if user selects EX2+, non-awake step must execute EX2!
    },
  });
  const rakSeq = tlRakCycle.steps.map((st) => st.actions[0].executed);
  assert.deepEqual(rakSeq, ['EX2+', 'EX2', 'EX2+', 'EX2', 'EX2+'], `ラクシャ must strictly alternate EX2+ -> EX2 -> EX2+ -> EX2 -> EX2+, got ${rakSeq.join(' -> ')}`);
  assert.equal(tlRakCycle.steps[0].uniqueStateAfter[0].active, false, 'After EX2+, 円環状態 exits to normal');
  assert.equal(tlRakCycle.steps[0].uniqueStateAfter[0].gauge, 0, 'After EX2+, 円環ゲージ stays 0 (not self-recharged to 3!)');
  assert.equal(tlRakCycle.steps[1].uniqueStateAfter[0].active, true, 'After EX2, 円環状態 enters (3/3) ready for next EX2+');

  // Also verify メルエル《極光》 EX2+ exits to 0/5 (not 1/5)
  const meruSolo = {
    name: 'MeruExitTest',
    members: [{ char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, {}, {}, {}, {}],
    sister1: '',
    sister2: '',
  };
  const tlMeruExit = simulateTimeline(dbIndex, meruSolo, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, {}, {}, {}, {}],
    timeline: { steps: 2, initExOverride: 400, defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlMeruExit.steps[0].actions[0].executed, 'EX2+');
  assert.equal(tlMeruExit.steps[0].uniqueStateAfter[0].gauge, 0, 'メルエル《極光》 EX2+ exits サーヴァント状態 cleanly to 0/5');
  assert.equal(tlMeruExit.steps[1].uniqueStateAfter[0].gauge, 1, 'Next action starts recharging 1/5');

  // 7. Elevator effects: メルエル《極光》 EX1 (return to 1CT + absorb 50 EX on stun break) & ネーゼマイン《悪戯》 EX1 (warp backmost ally to front-2 position)
  const elevTeam = {
    name: 'ElevatorTest',
    members: [
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: '梨緒', face: '霹靂の射手', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlElev = simulateTimeline(dbIndex, elevTeam, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 5,
      initExOverride: 400,
      assumeStunBreak: true,
      initPositions: [1, 2, 7, 15],
      defaultActions: ['EX1', 'EX1', '普攻', '普攻', '普攻'],
    },
  });
  // Step 1: メルエル《極光》 solo EX1 (no fake minUnison:3 gate!) -> returns straight to 1CT (技退1) and gains +50 EX!
  assert.equal(tlElev.steps[0].actions[0].returnCt, 1, 'メルエル《極光》 EX1 returns to 1CT on stun break');
  assert.equal(tlElev.steps[0].actions[0].returnNote, '技退1');
  assert.equal(tlElev.steps[0].actions[0].skGain, 50, 'メルエル《極光》 EX1 absorbs 100*50% = +50 EX on stun break');
  // Step 2 (dt=1): メルエル returned to 1CT -> now at 0CT together with ネーゼマイン (was at 1CT)!
  // Meanwhile アナ is at 2CT (was 7-1-3(神族拉条)-1 = 2CT), 梨緒 is at 13CT (15-1-1 = 13CT).
  // ネーゼマイン《悪戯》 EX1 advances front-2 (アナ 2->1CT), then warps backmost (梨緒 13CT) straight to front-2 (1CT)!!
  assert.equal(tlElev.steps[1].posAfter[3], 1, 'ネーゼマイン《悪戯》 EX1 elevator warps backmost ally (梨緒) straight to front-2 position (1CT)');
});

test('Accessory Enchants (Normal 3-slot + Over-Enchant) & Auto Sister Formation Effects (基礎ATK% + チームスキル)', () => {
  // 1. All 77 Sisters parse 基礎ATK% cleanly (global 20% + conditional 5% or dynamic x1%)
  for (const s of db.sisters) {
    const spec = parseSisterBaseAtkSpec(s);
    assert.equal(spec.globalPct, 20, `Sister ${s.name} must have global +20% 基礎ATK`);
    assert.ok(spec.extra != null, `Sister ${s.name} must have green-slot conditional/dynamic 基礎ATK`);
  }

  // 2. Damage Engine: Auto Sister formation (基礎ATK% + combat buffs) + Damage Over-Enchants (暴伤50%, 合击300%, 克制35%, 眩晕50%) + Normal Enchant ATK/HP%
  const team = {
    name: 'EnchantAndSisterDmgTest',
    autoBaseStats: true,
    members: [
      {
        char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3', equipAtk: 1000, equipHp: 2000,
        enchantType: '暴伤', enchantVal: 50, normalEnchants: [{ type: 'ATK', val: 14 }, { type: 'HP', val: 14 }, { type: '初期EX', val: 28 }],
      },
      {
        char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3', equipAtk: 500, equipHp: 1000,
        enchantType: '合击', enchantVal: 300, enchantAtkPct: 0, enchantHpPct: 0, enchantExInit: 0, enchantNormalRush: false,
      },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3', equipAtk: 0, equipHp: 0, enchantType: '克制', enchantVal: 35 },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3', equipAtk: 0, equipHp: 0, enchantType: '眩晕', enchantVal: 50 },
      { char: '梨緒', face: '霹靂の射手', tier: 'C3', equipAtk: 0, equipHp: 0, enchantType: '无', enchantVal: 0 },
    ],
    sister1: 'メルエル', // 光 基礎ATK +25% (20+5), 光 ATK+100%, 光有利+50%
    sister2: 'ヴィーナス', // 人間 基礎ATK +25% (20+5), 人間 ATK+100%, 人間暴伤+50%
  };

  const baseState = {
    teams: [team],
    activeTeamIndex: 0,
    damage: {
      enemyCount: 5,
      target: '敌3',
      targetNotes: '',
      autoSisterPassive: true,
      slots: [0, 1, 2, 3, 4].map((i) => ({
        acting: '是', skill: 'EX2', rush: 101, crit: '是', element: '有利', stun: '是',
        unisonBonus: 0, selfAtkBuff: 0, charge: '无', overheal: 200, consumedEx: 500, useCount: 3,
        enchantType: '无', enchantVal: 0, mechCut: 0, enemyReduction: 0, position: i + 1, enemyOverride: '',
      })),
      unison: { leader: 1, rush: 101, enemies: [0, 1, 2, 3, 4].map(() => ({ element: '跟随领队', stun: '跟随领队', mechCut: '' })) },
    },
    skillRecords: [], // Notice: EMPTY skillRecords! Sister チームスキル must auto-apply!
    skillSpecial: { attrCountManual: '', autoPrereq: '是', godManual: ['', '', '', '', ''], subAttrManual: ['', '', '', '', ''], healDriveCap: '', enemyExGauge: 0 },
  };

  const ev = evaluateDamage(dbIndex, baseState);

  // Verify Sister 基礎ATK% (メルエル《極光》 is 光+神族 -> メルエル+25%, ヴィーナス+20% = +45%!)
  const meruSlot = ev.partyMeta.slots[0];
  assert.equal(meruSlot.sisterBaseAtkPct, 45, 'メルエル《極光》(光/神族) gets +25% (メルエル) + 20% (ヴィーナス) = +45% 基礎ATK');
  const expectedMeruPre = computePreBattleStats(meruSlot.card, 'C3', { sisterBaseAtkPct: 45, enchantAtkPct: 14, enchantHpPct: 14, equipAtk: 1000, equipHp: 2000 });
  assert.equal(ev.charResults[0].baseAtk, expectedMeruPre.atk, 'Auto baseAtk matches official additive formula (Sister+Enchant+Equip)');
  assert.equal(meruSlot.hp, expectedMeruPre.hp, 'Auto HP matches official additive formula (Enchant HP%+Equip HP)');

  // Verify 梨緒 (雷/人間) gets +20% (メルエル) + 25% (ヴィーナス) = +45%, and receives ヴィーナス 人間 ATK+100% + 暴伤+50% automatically!
  assert.equal(ev.partyMeta.slots[4].sisterBaseAtkPct, 45, '梨緒(雷/人間) gets +20% + 25% = +45% 基礎ATK');
  assert.equal(ev.charResults[4].skillAtkBuff, 100, '梨緒 auto-receives Sister ヴィーナス 人間 ATK+100%');
  assert.equal(ev.charResults[4].critPct, 200, '梨緒 auto-receives Sister ヴィーナス 人間 暴伤+50% (150+50=200%)');

  // Verify メルエル《極光》 auto-receives Sister メルエル 光 ATK+100% & 光有利+50% + Over-Enchant 暴伤+50%
  assert.equal(ev.charResults[0].skillAtkBuff, 100, 'メルエル auto-receives Sister メルエル 光 ATK+100%');
  assert.equal(ev.charResults[0].elemPct, 200, 'メルエル auto-receives Sister メルエル 光有利+50% (150+50=200%)');
  assert.equal(ev.charResults[0].critPct, 200, 'メルエル Over-Enchant 暴伤+50% adds to critPct (150+50=200%)');

  // Verify Over-Enchants: ヴィーナス《神光》 合击+300%, ルヴィネ 克制+35%, アナ 眩晕+50%
  assert.equal(ev.charResults[1].accUnison, 300, 'ヴィーナス Over-Enchant 合击+300%');
  assert.ok(ev.unison.bonusSum >= 300, `Unison total bonus includes +300% from Over-Enchant (got ${ev.unison.bonusSum}%)`);
  assert.equal(ev.charResults[2].elemPct, 235, 'ルヴィネ (光) gets 150 + Sister光50 + 克制附魔35 = 235%');
  assert.equal(ev.charResults[3].stunPct, 250, 'アナ gets 200 + 眩晕附魔50 = 250%');

  // Verify smart dedup: manually adding シスター|メルエル|チームスキル must NOT double-count!
  const evWithManual = evaluateDamage(dbIndex, {
    ...baseState,
    skillRecords: [{ char: 'シスター', face: 'メルエル', skill: 'チームスキル', uses: 1, target: '自动', overrides: {} }],
  });
  assert.equal(evWithManual.charResults[0].skillAtkBuff, 100, 'Manual Sister team skill dedupes cleanly (still 100%, not 200%)');
  assert.equal(evWithManual.charResults[0].elemPct, 200, 'Manual Sister team skill dedupes elemBuff cleanly');

  // 3. EX-Loop Engine: Loop Enchants (初期EX+84, 普攻RUSH+1, 3合缩CT 20%, 蓄攻EX+10, 开局RUSH+10, 最速CT) & Sister フィオナ【新春】 固有ゲージ+1!
  const loopTeam = {
    name: 'LoopEnchantAndFionaTest',
    members: [
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3', enchantType: '3合缩CT', enchantVal: 20, normalEnchants: [{ type: '初期EX', val: 28 }, { type: '普攻RUSH', val: 80 }, { type: '无', val: 0 }] },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3', enchantType: '蓄攻EX', enchantVal: 10 },
      { char: '梨緒', face: '霹靂の射手', tier: 'C3', enchantType: '开局RUSH', enchantVal: 10 },
      { char: 'コハルコ', face: '正義のハッカー', tier: 'C3', enchantType: '最速CT', enchantVal: 100 },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3', enchantType: '无', enchantVal: 0 },
    ],
    sister1: 'フィオナ【新春】', // 光属性の通常攻撃で「固有ゲージ」+1
    sister2: '',
  };
  const baseNoEnchTeam = {
    ...loopTeam,
    members: loopTeam.members.map((m) => ({ char: m.char, face: m.face, tier: m.tier })),
    sister1: '',
  };
  const loopCfg = {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExInit: 0, equipExUp: 0 })),
    timeline: {
      steps: 3,
      ctMode: 'max',
      initRush: 0,
      initPositions: [1, 1, 1, 2, 8],
      defaultActions: ['普攻', '蓄力', '普攻', '普攻', '普攻'],
      stepOverrides: { 2: { actions: { 1: '普攻' } } },
    },
  };

  const tlWithEnch = simulateTimeline(dbIndex, loopTeam, loopCfg);
  const tlNoEnch = simulateTimeline(dbIndex, baseNoEnchTeam, loopCfg);

  // Initial EX increased by +28 (single normal slot GOD max)
  assert.equal(tlWithEnch.initEx, Math.min(400, tlNoEnch.initEx + 28), 'Normal enchant 初期EX +28 adds to initEx');
  // Initial RUSH starts at +10 from 梨緒 开局RUSH+10, plus ヴィーナス normal attack gives +2 RUSH (1+1 enchantNormalRush) instead of +1!
  assert.equal(tlWithEnch.initRushFromEnchants, 10, '开局RUSH+10 recorded');
  assert.equal(tlWithEnch.steps[0].rushBefore, 10, 'Step 1 starts at RUSH 10');
  assert.equal(tlWithEnch.steps[0].rushAfter - tlWithEnch.steps[0].rushBefore, 4, 'Step 1 RUSH gain = ヴィーナス(2) + 梨緒(1) + 合击(1) = 4 (ルヴィネ charged)');
  // 3-member unison -> ヴィーナス《神光》 gets 20% CT shorten from 3合缩CT Over-Enchant!
  assert.equal(tlWithEnch.steps[0].actions[0].shortenPct, 20, '3合缩CT grants 20% CT shorten on 3-member unison');
  assert.ok(tlWithEnch.steps[0].actions[0].returnCt < tlNoEnch.steps[0].actions[0].returnCt, '3合缩CT reduces returnCt');
  // Sister フィオナ【新春】: ヴィーナス《神光》(光) normal attack grants +1 固有ゲージ (on top of any base rule)!
  assert.ok(tlWithEnch.steps[0].uniqueStateAfter[0].gauge > tlNoEnch.steps[0].uniqueStateAfter[0].gauge, 'Sister フィオナ【新春】 adds +1 固有ゲージ on 光 normal attack');
  // Step 2: コハルコ (最速CT) uses ctMin instead of ctMax even under ctMode='max'!
  const koharukoActWith = tlWithEnch.steps[1].actions.find((a) => a.slotIdx === 3);
  const koharukoActNo = tlNoEnch.steps[1].actions.find((a) => a.slotIdx === 3);
  assert.ok(koharukoActWith.returnCt < koharukoActNo.returnCt, `最速CT forces ctMin (${koharukoActWith.returnCt} < ${koharukoActNo.returnCt})`);
  // Charged attack EX +10 on ルヴィネ (charged on step 1, normal attack on step 3 -> let's test direct charged step)
  const tlChargeEx = simulateTimeline(dbIndex, loopTeam, {
    ...loopCfg,
    timeline: {
      steps: 2,
      ctMode: 'max',
      initPositions: [1, 1, 10, 10, 10],
      defaultActions: ['普攻', '蓄力', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { actions: { 1: '蓄力' } }, 2: { actions: { 1: '普攻' } } },
    },
  });
  const tlChargeNo = simulateTimeline(dbIndex, baseNoEnchTeam, {
    ...loopCfg,
    timeline: {
      steps: 2,
      ctMode: 'max',
      initPositions: [1, 1, 10, 10, 10],
      defaultActions: ['普攻', '蓄力', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { actions: { 1: '蓄力' } }, 2: { actions: { 1: '普攻' } } },
    },
  });
  const luvChgWith = tlChargeEx.steps[1].actions.find((a) => a.slotIdx === 1);
  const luvChgNo = tlChargeNo.steps[1].actions.find((a) => a.slotIdx === 1);
  assert.equal(luvChgWith.gain - luvChgNo.gain, 10, '蓄攻EX+10 grants +10 extra EX on charged normal attack');

  // 4. SUP Over-Enchants (EX减费 -10, 合击EX +15) + Non-repeating 3-slot Normal Enchants (default GOD max) + Over-Enchant 超HP(+20%)/超EX(+40)
  // Duplicate normal slots must be deduplicated (max 14% normal + 20% over = 34% HP; max 28 normal + 40 over = +68 EX)!
  const supCheck = resolveMemberEnchants({
    enchantType: '超HP',
    normalEnchants: [{ type: 'HP' }, { type: 'HP' }, { type: 'ATK' }],
  });
  assert.equal(supCheck.hpPct, 34, 'Duplicate Normal HP deduplicated: 14% normal + 20% Over-Enchant 超HP = 34%');
  assert.equal(supCheck.atkPct, 14, 'Distinct Normal ATK slot counted at GOD 14%');
  const availSlot2 = getAvailableNormalEnchants([{ type: 'HP', val: 14 }, { type: '无', val: 0 }, { type: 'ATK', val: 14 }], 1).map((s) => s.id);
  assert.ok(!availSlot2.includes('HP') && !availSlot2.includes('ATK') && availSlot2.includes('初期EX'), 'Normal slot dropdown hides types already selected in other slots');

  const exCheck = resolveMemberEnchants({
    enchantType: '超EX',
    normalEnchants: [{ type: '初期EX' }, { type: 'HP' }, { type: 'ATK' }],
  });
  assert.equal(exCheck.exInit, 68, 'Normal 初期EX(28) + Over-Enchant 超EX(40) = GOD max +68 EX');

  const supLoopTeam = {
    name: 'SupEnchantTest',
    members: [
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3', enchantType: 'EX减费', normalEnchants: [{ type: '初期EX' }, { type: 'HP' }, { type: '普攻RUSH' }] },
      { char: 'コハルコ', face: '正義のハッカー', tier: 'C3', enchantType: '合击EX', normalEnchants: [{ type: 'HP' }, { type: 'ATK' }, { type: '无' }] },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSup = simulateTimeline(dbIndex, supLoopTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 1,
      initExOverride: 300,
      initPositions: [1, 1],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // ルリエル C3 EX1 base 100 -> -10% (90) -> SUP EX减费 -10 => 80!
  assert.equal(tlSup.steps[0].actions[0].spent, 80, 'SUP Over-Enchant EX减费(-10) lowers C3 EX1 cost 90 -> 80');
  // 2-member unison base +80 + コハルコ SUP 合击EX(+15) => 95!
  assert.equal(tlSup.steps[0].exUnisonGain, 95, 'SUP Over-Enchant 合击EX(+15) adds +15 to unison EX (80 -> 95)');

  // 5. Profession filtering for Over-Enchants
  const atkEnchs = getOverEnchantsForProfession('アタック').map((s) => s.id);
  const supEnchs = getOverEnchantsForProfession('サポート').map((s) => s.id);
  const spdEnchs = getOverEnchantsForProfession('スピード').map((s) => s.id);
  assert.ok(atkEnchs.includes('眩晕') && atkEnchs.includes('暴伤') && !atkEnchs.includes('EX减费') && !atkEnchs.includes('开局RUSH'));
  assert.ok(supEnchs.includes('EX减费') && supEnchs.includes('合击EX') && !supEnchs.includes('眩晕') && !supEnchs.includes('最速CT'));
  assert.ok(spdEnchs.includes('开局RUSH') && spdEnchs.includes('最速CT') && !spdEnchs.includes('合击EX') && !spdEnchs.includes('开局OH'));
  assert.ok(supEnchs.includes('超HP') && supEnchs.includes('克制'), 'Common Over-Enchants appear for all professions');
});

test('Raid shield cutting links EX-Loop tail directly with last step aligned to 盾后 1CT (r1/r2 & r3)', () => {
  const team = {
    name: 'RaidLinkTest',
    autoBaseStats: true,
    members: [
      { char: '梨緒', face: '霹靂の射手', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
    ],
    sister1: 'ルヴィネ',
    sister2: 'メルエル',
  };
  const tl = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 16,
      initExOverride: 400,
      initPositions: [1, 1, 2, 2, 2],
      defaultActions: ['EX1', '蓄力', 'EX2', 'EX1', '普攻'],
    },
  });

  // r1: last step (#16) aligns to row index 11 (盾后 1CT) by REAL totalCt; any empty CT stays blank!
  const mapR1 = buildRaidRowsFromTimeline(dbIndex, tl, 'r1');
  assert.equal(mapR1.endRowIdx, 11);
  assert.equal(mapR1.rows[11].sourceStep, 16, 'r1: last EX step (#16) aligns to index 11 (盾后 1CT)');
  const anchorCt = tl.steps[15].totalCt;
  assert.equal(mapR1.anchorCt, anchorCt);
  // Every mapped row rIdx must match exact targetCt = anchorCt - (11 - rIdx)
  for (let rIdx = 0; rIdx <= 11; rIdx++) {
    const expCt = anchorCt - (11 - rIdx);
    if (mapR1.rows[rIdx].sourceStep != null) {
      assert.equal(mapR1.rows[rIdx].sourceCt, expCt, `Row ${rIdx} maps exact CT T${expCt}`);
    } else if (expCt >= 0) {
      assert.equal(mapR1.rows[rIdx].sourceCt, expCt, `Empty row ${rIdx} preserves empty CT T${expCt}`);
    }
  }

  // Verify action translation: 蓄力 -> '', 普攻 -> '普通攻击', EX skills kept intact
  const flatActions = mapR1.rows.slice(0, 12).flatMap((r) => r.actions);
  assert.ok(flatActions.includes('普通攻击'), 'EX-loop 普攻 translates to Raid 普通攻击');
  assert.ok(!flatActions.includes('蓄力') && !flatActions.includes('待機'), '蓄力/待機 do not emit shield-cutting skills');
  // Slot 1 (アナ) always does 蓄力 -> must be '' in every mapped row
  assert.ok(mapR1.rows.slice(0, 12).every((r) => r.actions[1] === ''), 'Charge-only slot leaves Raid cells blank');

  // Verify evaluateRaid cuts shield cleanly from mapped rows
  const dmgEval = evaluateDamage(dbIndex, {
    teams: [team],
    activeTeamIndex: 0,
    damage: { enemyCount: 5, target: '敌3', autoSisterPassive: true, slots: [0, 1, 2, 3, 4].map((i) => ({ acting: '是', skill: 'EX2', position: i + 1 })), unison: { leader: 1, rush: 101, enemies: [] } },
    skillRecords: [],
    skillSpecial: {},
  });
  const raidRes = evaluateRaid(dbIndex, dmgEval, { round: 'r1', adv1: '光', adv2: '', enemies: 5, subAttr: ['', '', '', '', ''], rows: mapR1.rows });
  assert.ok(raidRes.shield1Cut > 0, `Mapped EX-loop tail cuts shield cleanly (cut=${raidRes.shield1Cut})`);

  // r3: last step (#16) aligns to row index 22 (盾后 1CT) by real CT
  const mapR3 = buildRaidRowsFromTimeline(dbIndex, tl, 'r3');
  assert.equal(mapR3.endRowIdx, 22);
  assert.equal(mapR3.rows[22].sourceStep, 16, 'r3: last EX step (#16) aligns to index 22 (盾后 1CT)');
  assert.equal(mapR3.rows[22].sourceCt, anchorCt);

  // Custom anchorStep override (#14 -> 盾后 1CT)
  const mapShift = buildRaidRowsFromTimeline(dbIndex, tl, 'r1', 14);
  assert.equal(mapShift.rows[11].sourceStep, 14, 'Custom anchorStep #14 aligns to index 11 (盾后 1CT)');
  assert.equal(mapShift.rows[11].sourceCt, tl.steps[13].totalCt);

  // Continuous 1CT timeline fills all 12 rows (index 0..11) continuously
  const tl1ct = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 120 })),
    timeline: {
      steps: 14,
      initExOverride: 400,
      initPositions: [1, 1, 2, 2, 2],
      defaultActions: ['EX1', 'EX2', 'EX2', 'EX1', '普攻'],
    },
  });
  const map1ct = buildRaidRowsFromTimeline(dbIndex, tl1ct, 'r1');
  assert.equal(map1ct.rows[11].sourceStep, 14);
  assert.equal(map1ct.rows[0].sourceStep, 3, 'Continuous 1CT timeline maps #3..#14 to all 12 rows');
  assert.equal(map1ct.mappedCount, 12);
});

test('Sync EX-loop timeline to skill table automatically includes Star Mark, awake states, level/zone buffs & Sister actives', () => {
  // 1. Luvine (元素の星紋 LV4+ -> LV5/6) + Meruel Aurora (サーヴァント状態 + 天啓LV) + Ana New Year (賀正状態 / Heal Drive) + Sister active
  const team1 = {
    name: 'SyncAwakeTest1',
    autoBaseStats: true,
    members: [
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'クラウディア', face: '生誕祭の聖衣', tier: 'C3' },
      { char: 'リィベル', face: '書を照らす光', tier: 'C3' },
    ],
    sister1: 'ヴィーナス【神光】',
    sister2: '',
  };
  const tl1 = simulateTimeline(dbIndex, team1, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: true }, // Luvine enters ポラリス状態 -> 元素の星紋 LV4 (in timeStopReady)
      { tier: 'C3', startAwake: true }, // Meruel enters サーヴァント状態 -> 天啓LV1 (+1 from EX1 stun-break!)
      { tier: 'C3', startAwake: true }, // Ana enters 賀正状態 -> ヒールドライブ 15CT
      { tier: 'C3', startAwake: true }, // Claudia enters 聖衣状態 -> 威光LV1 (levels up with RUSH!)
      { tier: 'C3', startAwake: true }, // Lybel enters 竜灯状態 -> オーバーラッシュ 25CT
    ],
    timeline: {
      steps: 8,
      initRush: 110,
      initExOverride: 400,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      assumeStunBreak: true,
      initPositions: [1, 1, 2, 2, 2],
      defaultActions: ['EX1', 'EX1', 'EX2', 'EX2', 'EX2'],
    },
  });

  const synced1 = buildSyncedSkillRecords(dbIndex, tl1, [], 30);
  const skills1 = synced1.records.map((r) => `${r.char}|${r.skill}`);

  // Star Mark must be synced (LV4, LV5, or LV6 depending on normal attacks)
  const starRec = synced1.records.find((r) => r.char === 'ルヴィネ' && /^元素の星紋LV[4-6]$/.test(r.skill));
  assert.ok(starRec, `Luvine 元素の星紋LV4+ synced (got: ${skills1.join(', ')})`);

  // Meruel awake state + 天啓LV >= 2 (1 from startAwake + stun-breaks from EX1)
  assert.ok(skills1.includes('メルエル《極光》|サーヴァント状態'), 'Meruel サーヴァント状態 synced');
  const enlRec = synced1.records.find((r) => r.char === 'メルエル《極光》' && /^天啓LV(\d+)$/.test(r.skill));
  assert.ok(enlRec && Number(enlRec.skill.match(/\d+/)[0]) >= 2, `Meruel 天啓LV >= 2 synced (got ${enlRec?.skill})`);

  // Ana 賀正状態 (activates Heal Drive in damageEngine!)
  assert.ok(skills1.includes('アナ|賀正状態'), 'Ana 賀正状態 synced');

  // Claudia 威光LV2+ (gained >= 30 RUSH during 8 steps of multi-hit EX skills!)
  const gloryRec = synced1.records.find((r) => r.char === 'クラウディア' && /^威光LV[23]$/.test(r.skill));
  assert.ok(gloryRec, `Claudia 威光LV2+ synced (got: ${skills1.join(', ')})`);

  // Lybel オーバーラッシュ with ref override > 0 (since finalRush > 100)
  const overRushRec = synced1.records.find((r) => r.char === 'リィベル' && r.skill === 'オーバーラッシュ');
  assert.ok(overRushRec, 'Lybel オーバーラッシュ synced');
  assert.ok(overRushRec.overrides?.[1]?.ref > 0, `Lybel オーバーラッシュ ref synced from finalRush (got ${overRushRec.overrides?.[1]?.ref})`);

  // Triggered Sister active (ヴィーナス【神光】 has ATK buff on アクティブ) synced automatically
  assert.ok(skills1.includes('シスター|アクティブ'), 'Triggered Sister active skill synced');

  // Verify synced records evaluate cleanly in damageEngine with actual stat effects!
  const dmg1 = evaluateDamage(dbIndex, {
    teams: [team1],
    activeTeamIndex: 0,
    damage: {
      enemyCount: 5,
      target: '敌3',
      autoSisterPassive: true,
      slots: [0, 1, 2, 3, 4].map((i) => ({ acting: '是', skill: 'EX2', rush: tl1.summary.finalRush, crit: '是', element: '有利', stun: '是', position: i + 1 })),
      unison: { leader: 1, rush: tl1.summary.finalRush, enemies: [] },
    },
    skillRecords: synced1.records,
    skillSpecial: {},
  });
  const starLv = Number(starRec.skill.match(/\d+/)[0]);
  assert.ok(dmg1.charResults[0].elemBuff >= starLv * 5, `Luvine 元素の星紋LV${starLv} contributes +${starLv * 5}% elem dmg`);
  assert.ok(dmg1.charResults[1].stunBuff >= Number(enlRec.skill.match(/\d+/)[0]) * 5, 'Meruel 天啓 contributes stun dmg bonus');
  assert.equal(dmg1.healDrive.active, true, 'Ana 賀正状態 activates Heal Drive automatically in damageEngine');

  // 2. Test 聖沙 (制圧LV), レイラ (崩壊LV), 煌嶺 (焔界), クロト《厄災》 (厄災状態 even when EX2+ exits awake!), ルリエル (神楽状態)
  const team2 = {
    name: 'SyncAwakeTest2',
    autoBaseStats: true,
    members: [
      { char: '聖沙', face: 'サマーエクラエル', tier: 'C3' },
      { char: 'レイラ', face: '最後のコラプサー', tier: 'C3' },
      { char: '煌嶺', face: '大欲の女帝', tier: 'C3' },
      { char: 'クロト《厄災》', face: '最後の魔王', tier: 'C3' },
      { char: 'ルリエル', face: 'でんでん神楽', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tl2 = simulateTimeline(dbIndex, team2, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', startAwake: true })),
    timeline: {
      steps: 6,
      initRush: 80,
      initExOverride: 400,
      initPositions: [1, 1, 2, 2, 2],
      defaultActions: ['EX2', 'EX2', 'EX2', 'EX2', 'EX2'],
    },
  });
  const synced2 = buildSyncedSkillRecords(dbIndex, tl2, [], 30);
  const skills2 = synced2.records.map((r) => `${r.char}|${r.skill}`);
  assert.ok(skills2.some((s) => /^聖沙\|制圧LV[1-3]$/.test(s)), `Seisha 制圧LV synced (${skills2.join(', ')})`);
  assert.ok(skills2.some((s) => /^レイラ\|崩壊LV[1-3]$/.test(s)), `Leila 崩壊LV synced (${skills2.join(', ')})`);
  assert.ok(skills2.includes('煌嶺|焔界'), 'Kourei 焔界 synced');
  assert.ok(skills2.includes('ルリエル|神楽状態'), 'Luriel 神楽状態 synced within 20CT duration');
  // クロト《厄災》 exited 厄災状態 on step 2 -> NOT synced at step 6 (expired!), but IS synced when evaluating step 2!
  assert.equal(skills2.includes('クロト《厄災》|厄災状態'), false, 'Exited 厄災状態 is NOT synced at step 6');
  const kurotoCastStep = tl2.steps.find((s) => s.actions.some((a) => a.char === 'クロト《厄災》' && a.executed.startsWith('EX2+')))?.step;
  assert.ok(kurotoCastStep >= 1, 'Kuroto casts EX2+ during timeline');
  const syncedAtKuroto = buildSyncedSkillRecords(dbIndex, tl2, [], 30, kurotoCastStep);
  assert.ok(
    syncedAtKuroto.records.some((r) => r.char === 'クロト《厄災》' && r.skill === '厄災状態'),
    'Kuroto 厄災状態 IS synced when evaluating the exact EX2+ cast step'
  );
});

test('Raid leader filtering (only acting units) & bulk leader reassignment (specific char & auto-advantage)', () => {
  const team = {
    name: 'RaidBulkLeaderTest',
    autoBaseStats: true,
    members: [
      { char: '梨緒', face: '霹靂の射手', tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const dmgEval = evaluateDamage(dbIndex, {
    teams: [team],
    activeTeamIndex: 0,
    damage: {
      enemyCount: 5,
      target: '敌3',
      autoSisterPassive: false,
      slots: [0, 1, 2, 3, 4].map((i) => ({ acting: '是', skill: 'EX2', position: i + 1 })),
      unison: { leader: 1, rush: 101, enemies: [] },
    },
    skillRecords: [],
    skillSpecial: {},
  });
  const slots = dmgEval.partyMeta.slots;

  // 1. Manual mode: row 1 has slots 0 & 1 acting; row 2 has slots 2 & 3 acting; row 3 has slot 0 only
  const rows = Array.from({ length: 23 }, () => ({ leader: '', actions: ['', '', '', '', ''] }));
  rows[1] = { leader: 'メルエル《極光》', actions: ['普通攻击', 'EX1', '', '', ''] }; // invalid leader (slot 3 didn't act!)
  rows[2] = { leader: 'ネーゼマイン《悪戯》', actions: ['', '', '普通攻击', 'EX1', ''] }; // non-adv leader (slot 2)
  rows[3] = { leader: '梨緒', actions: ['普通攻击', '', '', '', ''] };

  assert.deepEqual(getRowActingSlotIndices(rows[1], slots), [0, 1], 'Row 1 acting filter returns only slots 0 and 1');
  assert.deepEqual(getRowActingSlotIndices(rows[2], slots), [2, 3], 'Row 2 acting filter returns only slots 2 and 3');

  // Non-acting leader on row 1 must NOT grant 10x unison bonus (falls back to 1x = +50 instead of +500)
  const raidState = { round: 'r1', adv1: '光', adv2: '', enemies: 5, subAttr: ['', '', '', '', ''], linkExLoop: false, rows };
  const evalBefore = evaluateRaid(dbIndex, dmgEval, raidState);
  assert.equal(evalBefore.rows[1].unisonCut, 50, 'Off-CT leader does not trigger 10x unison shield cut');
  assert.equal(evalBefore.rows[2].unisonCut, 50, 'Non-advantage leader gets 1x unison cut (+50)');

  // 2. Bulk assign specific slot (slot 1 = ルヴィネ): must ONLY update row 1 (where slot 1 acts), leave rows 2 & 3 untouched!
  const bulkSpec = applyBulkRaidLeader({ choice: '1', slots, raidState });
  assert.equal(bulkSpec.updatedCount, 1, 'Specific leader only updates rows where that unit acts');
  assert.equal(rows[1].leader, 'ルヴィネ');
  assert.equal(rows[2].leader, 'ネーゼマイン《悪戯》', 'Row 2 untouched because ルヴィネ does not act there');

  // 3. Bulk auto-advantage ('__auto_adv__'): row 1 -> ルヴィネ (光), row 2 -> メルエル《極光》 (光), row 3 -> 梨緒 (only actor)
  const bulkAuto = applyBulkRaidLeader({ choice: '__auto_adv__', slots, raidState });
  assert.equal(bulkAuto.updatedCount, 3);
  assert.equal(rows[1].leader, 'ルヴィネ');
  assert.equal(rows[2].leader, 'メルエル《極光》');
  assert.equal(rows[3].leader, '梨緒');
  const evalAfter = evaluateRaid(dbIndex, dmgEval, raidState);
  assert.equal(evalAfter.rows[1].unisonCut, 500, 'Advantage leader ルヴィネ boosts row 1 unison cut to +500');
  assert.equal(evalAfter.rows[2].unisonCut, 500, 'Advantage leader メルエル boosts row 2 unison cut to +500');

  // 4. EX-Linked mode: bulk auto-advantage writes stepOverrides[step].leader directly into timeline!
  const exTimelineState = {
    steps: 14,
    initExOverride: 400,
    initPositions: [1, 1, 2, 2, 2],
    defaultActions: ['EX1', 'EX2', 'EX1', 'EX1', '普攻'],
    stepOverrides: {},
  };
  const tl = simulateTimeline(dbIndex, team, { timeStopReady: true, members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })), timeline: exTimelineState });
  const mapped = buildRaidRowsFromTimeline(dbIndex, tl, 'r1');
  const linkedState = { round: 'r1', adv1: '光', adv2: '', enemies: 5, subAttr: ['', '', '', '', ''], linkExLoop: true, rows: [] };
  const bulkLinked = applyBulkRaidLeader({ choice: '__auto_adv__', slots, raidState: linkedState, exTimelineState, mapped });
  assert.ok(bulkLinked.updatedCount > 0, 'EX-linked bulk auto-advantage updates timeline stepOverrides');
  const tlAfter = simulateTimeline(dbIndex, team, { timeStopReady: true, members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })), timeline: exTimelineState });
  const mappedAfter = buildRaidRowsFromTimeline(dbIndex, tlAfter, 'r1');
  for (let i = 0; i <= 11; i++) {
    const r = mappedAfter.rows[i];
    const acting = getRowActingSlotIndices(r, slots);
    if (acting.includes(1) || acting.includes(3)) {
      assert.ok(r.leader === 'ルヴィネ' || r.leader === 'メルエル《極光》', `Linked row ${i} chose 光 advantage leader (got ${r.leader})`);
    }
  }
});

test('Luvine EX2+ exit resets Polaris gauge strictly to 0 for next CT (no same-CT recharge from trailing allies)', () => {
  const team = {
    name: 'LuvinePolarisResetTest',
    autoBaseStats: true,
    members: [
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: '梨緒', face: '霹靂の射手', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tl = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 8,
      initExOverride: 400,
      initPositions: [1, 1, 1, 2, 2],
      defaultActions: ['EX2', 'EX2', 'EX2', 'EX2', 'EX2'],
    },
  });
  // Step 1: Luvine is leader & casts EX2+, followed by trailing allies casting EX2 in the SAME CT unison.
  // Luvine must finish step 1 strictly at 0/15 (not +2 or +4 from trailing allies), so step 2 starts at 0!
  const st1 = tl.steps[0];
  assert.equal(st1.actions[0].executed, 'EX2+', 'Step 1 Luvine casts EX2+');
  assert.equal(st1.uniqueStateAfter[0].active, false, 'Step 1 Luvine exits ポラリス状態');
  assert.equal(st1.uniqueStateAfter[0].gauge, 0, 'Step 1 Luvine ends strictly at 0/15 even when trailing allies cast EX2 in same CT');
  // Step 2: starts from 0 -> only counts EX casts executed in step 2
  const st2 = tl.steps[1];
  const st2ExpectedDelta = st2.actions.reduce((acc, a) => acc + (a.executed.startsWith('EX2') ? 2 : a.executed.startsWith('EX1') ? 1 : 0), 0);
  assert.equal(st2.uniqueStateAfter[0].gauge, st2ExpectedDelta, `Step 2 counts cleanly from 0 (expected ${st2ExpectedDelta}/15)`);

  // 2. Verify other peer awake classes also reset strictly to 0 on EX2+ exit (filtered_ex_1_2, any_ally_action, rush_per_10)
  // AND verify 1-battle bonus limits (アポロ|プリティドール 1x EX gain, リィベル|書を照らす光 3x RUSH double) do NOT lock out re-entering awake!
  const peerTeam = {
    name: 'PeerAwakeResetTest',
    autoBaseStats: true,
    members: [
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' }, // filtered_ex_1_2 (人間/神族, max 10)
      { char: 'フィオナ', face: '初日の出を迎えて', tier: 'C3' }, // any_ally_action (max 10)
      { char: 'リィベル', face: '書を照らす光', tier: 'C3' }, // rush_per_10 (max 3, bonus 3x/battle)
      { char: 'アポロ', face: 'プリティドール', tier: 'C3' }, // self_unison (max 3, bonus 1x/battle)
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }, // ally_heal_ex (max 5)
    ],
    sister1: '',
    sister2: '',
  };
  const tlPeer = simulateTimeline(dbIndex, peerTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', startAwake: true, extraExUpBuff: 400 })),
    timeline: {
      steps: 14,
      initExOverride: 400,
      initPositions: [1, 1, 1, 1, 1],
      defaultActions: ['EX1', 'EX1', 'EX2', 'EX2', '普攻'],
    },
  });
  // Step 1: all 5 start awake; each one that casts EX2+ must end step 1 strictly at 0!
  const pSt1 = tlPeer.steps[0];
  for (const act of pSt1.actions) {
    if (act.executed.startsWith('EX2+')) {
      const uAfter = pSt1.uniqueStateAfter[act.slotIdx];
      assert.equal(uAfter.active, false, `${act.char} exits awake on step 1 EX2+`);
      assert.equal(uAfter.gauge, 0, `${act.char} ends step 1 strictly at 0/${uAfter.max} despite trailing allies`);
    }
  }
  // Verify アポロ|プリティドール re-charges after her 1st EX2+ exit (not locked out by bonus 1x/battle cap!)
  const apolloTransitions = tlPeer.awakeStateSnapshot.uniqueStates[3].transitions;
  assert.ok(apolloTransitions >= 2, `アポロ|プリティドール must re-enter ミラクル状態 after 1st exit (got ${apolloTransitions})`);
  // Verify リィベル|書を照らす光 can enter 竜灯状態 >= 4 times across 14 steps (not locked out by 3x rush-double bonus cap!)
  const lybelTransitions = tlPeer.awakeStateSnapshot.uniqueStates[2].transitions;
  assert.ok(lybelTransitions >= 4, `リィベル|書を照らす光 must re-enter 竜灯状態 > 3 times (got ${lybelTransitions})`);
});

test('Exact Kurusta EX execution order: pre-selection EX gate -> leader then L-to-R (normal +EX capped 400 -> skill -cost) -> mid-unison cancel -> unison EX last', () => {
  const team = {
    name: 'ExOrderTest',
    autoBaseStats: true,
    members: [
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' }, // slot 0: EX2 cost 180
      { char: 'コハルコ', face: '正義のハッカー', tier: 'C3' }, // slot 1: EX2 cost 180
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' }, // slot 2: EX2 cost 180
      { char: '梨緒', face: '霹靂の射手', tier: 'C3' }, // slot 3
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }, // slot 4
    ],
    sister1: '',
    sister2: '',
  };

  // Case 1: Pre-selection EX gate — initEx = 150 < 180 (EX2 cost), even though normal attack would push EX > 180,
  // slot 0 cannot select EX2 before attacking and must downgrade to normal attack!
  const tlPreGate = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', exUpOverride: 100 })), // normal gain = 60 -> 150+60=210 >= 180
    timeline: {
      steps: 5,
      initExOverride: 150,
      autoDowngradeOnLowEx: true,
      initPositions: [1, 5, 5, 5, 5],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlPreGate.steps[0].actions[0].executed, '普攻', 'Pre-selection EX 150 < 180 prevents choosing EX2 even if normal attack would reach 210');
  assert.equal(tlPreGate.steps[0].exAfter, 150 + tlPreGate.steps[0].actions[0].gain);

  // Case 2: Normal attack BEFORE EX spend caps at 400!
  // initEx = 380, slot 0 normal attack gain = 60 -> 380+60 = 400 (overflow +40!), THEN EX2 -180 -> 220 (NOT 380-180+60 = 260)!
  const tlCapOrder = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', exUpOverride: 100 })),
    timeline: {
      steps: 5,
      initExOverride: 380,
      initPositions: [1, 5, 5, 5, 5],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const aCap = tlCapOrder.steps[0].actions[0];
  assert.equal(aCap.executed, 'EX2');
  assert.equal(aCap.exAfterNormal, 400, 'Normal attack hits 400 cap BEFORE EX2 deduction');
  assert.equal(aCap.exAfterAction, 220, 'EX2 deducts 180 from 400 -> 220');
  assert.equal(tlCapOrder.steps[0].exOverflow, aCap.gain - 20, 'Normal attack excess overflows at 400 before skill spend');

  // Case 3: 3-member Unison (leader = slot 2, then L-to-R: slot 0 -> slot 1, then Unison +120 last)
  // Exact per-actor selection gate: each actor checks EX >= cost RIGHT BEFORE her own normal attack!
  // Subcase 3A: initEx = 250 -> leader (slot 2) casts EX2: 250 + g100(54) - 180 = 124.
  // Next is slot 0 (EXup 250, normal gain = 81): even though 124 + 81 = 205 >= 180, at selection time EX is ONLY 124 < 180!
  // So slot 0 CANNOT select EX2 and must downgrade to normal attack (124 + 81 = 205)!
  // Then slot 1 arrives with EX = 205 >= 180 -> CAN select EX2! (205 + 54 - 180 = 79), then Unison +120 -> 199!
  const g100 = calcActionExGain(100, 'normal'); // 54
  const g250 = calcActionExGain(250, 'normal'); // 81
  const tlUni = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [
      { tier: 'C3', exUpOverride: 250 }, // slot 0: arrives at 124 < 180 -> CANNOT select EX2! Does normal +81 -> 205
      { tier: 'C3', exUpOverride: 100 }, // slot 1: arrives at 205 >= 180 -> CAN select EX2! 205 + 54 - 180 = 79
      { tier: 'C3', exUpOverride: 100 }, // slot 2 (leader): 250 + 54 - 180 = 124
      { tier: 'C3', exUpOverride: 100 },
      { tier: 'C3', exUpOverride: 100 },
    ],
    timeline: {
      steps: 5,
      initExOverride: 250,
      autoDowngradeOnLowEx: true,
      initPositions: [1, 1, 1, 5, 5],
      defaultActions: ['EX2', 'EX2', 'EX2', '普攻', '普攻'],
      stepOverrides: { 1: { leader: 2 } },
    },
  });
  const sUni = tlUni.steps[0];
  assert.deepEqual(sUni.execOrder, [2, 0, 1], 'Execution order is Leader (2) first, then left-to-right (0 -> 1)');
  assert.equal(sUni.actions[0].slotIdx, 2);
  assert.equal(sUni.actions[0].executed, 'EX2');
  assert.equal(sUni.actions[0].exBeforeAction, 250);
  assert.equal(sUni.actions[0].exAfterNormal, 250 + g100);
  const afterLead = 250 + g100 - 180;
  assert.equal(sUni.actions[0].exAfterAction, afterLead);

  assert.equal(sUni.actions[1].slotIdx, 0);
  assert.equal(sUni.actions[1].exBeforeAction, afterLead);
  assert.equal(sUni.actions[1].executed, '普攻', 'Slot 0 cannot select EX2 when live EX (124) < 180 BEFORE her own normal attack');
  assert.ok(sUni.actions[1].failReason.includes('选技EX不足'), `Slot 0 records pre-normal selection failure (got: ${sUni.actions[1].failReason})`);
  const afterSlot0 = afterLead + g250;
  assert.equal(sUni.actions[1].exAfterNormal, afterSlot0);
  assert.equal(sUni.actions[1].exAfterAction, afterSlot0);

  assert.equal(sUni.actions[2].slotIdx, 1);
  assert.equal(sUni.actions[2].exBeforeAction, afterSlot0);
  assert.equal(sUni.actions[2].executed, 'EX2', 'Slot 1 CAN select EX2 because slot 0 normal attack raised EX to 205 >= 180');
  const afterSlot1 = afterSlot0 + g100 - 180;
  assert.equal(sUni.actions[2].exAfterNormal, afterSlot0 + g100);
  assert.equal(sUni.actions[2].exAfterAction, afterSlot1);

  assert.equal(sUni.exUnisonGain, 120, '3-member unison adds +120 EX AFTER all individual attacks');
  assert.equal(sUni.exAfter, afterSlot1 + 120, 'Final EX after unison = post-attacks EX + 120');

  // Subcase 3B: Exact user bug report — 199 EX -> leader (+86, -170) = 115 -> next actor needs 180 -> MUST fail even if autoDowngrade=false!
  const tl115 = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [
      { tier: 'C3', exUpOverride: 250 }, // slot 0: normal +81, 115+81=196 >= 180, still CANNOT select EX2 at 115!
      { tier: 'C3', exUpOverride: 250 },
      { tier: 'C3', exUpOverride: 250 },
      { tier: 'C3', exUpOverride: 250 },
      { tier: 'C3', exUpOverride: 250 },
    ],
    timeline: {
      steps: 2,
      initExOverride: 199,
      autoDowngradeOnLowEx: false,
      initPositions: [1, 1, 5, 5, 5],
      defaultActions: ['EX2', 'EX2', '普攻', '普攻', '普攻'],
    },
  });
  const st115 = tl115.steps[0];
  const expAfter0 = 199 + g250 - 180; // 113 (< 180)
  assert.equal(st115.actions[0].exAfterAction, expAfter0);
  assert.equal(st115.actions[1].exBeforeAction, expAfter0);
  assert.ok(st115.actions[1].failReason.includes('选技EX不足'), 'Non-downgrade mode still flags pre-normal selection EX shortfall');
  assert.ok(st115.warnings.some((w) => w.includes('选技 EX 断档')), 'Warning pushed so UI marks row EX red');
});

test('Total War rule: non-advantage units grant 0 RUSH on normal & EX attacks (affects live RUSH & Raksha dynamic cost)', () => {
  const team = {
    name: 'RaidZeroRushTest',
    autoBaseStats: true,
    members: [
      { char: '梨緒', face: '霹靂の射手', tier: 'C3', normalEnchants: [{ type: '普攻RUSH', val: 80 }] }, // 雷 / 人間 (NON-adv when adv1=光)
      { char: 'ラクシャ', face: '円環の守護天使', tier: 'C3' }, // 雷 / 神族 (NON-adv for 光, ADV for 神族!)
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' }, // 光 / 神族 (ADV!)
      { char: 'ウィステリア《怠惰》', face: '闇を支配せし魔将', tier: 'C3' }, // 闇 / 魔族 (NON-adv for both 光 and 神族!)
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 光 / 神族 (ADV!)
    ],
    sister1: '',
    sister2: '',
  };

  // Case 1: adv1 = '光' -> slots 0 (雷), 1 (雷 ラクシャ), 3 (闇) are NON-advantage and must add 0 RUSH!
  const tlLight = simulateTimeline(
    dbIndex,
    team,
    {
      timeStopReady: true,
      members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
      timeline: {
        steps: 5,
        initRush: 0,
        initExOverride: 400,
        raidAdvRushOnly: true,
        initPositions: [1, 1, 2, 1, 2],
        defaultActions: ['EX1', 'EX2', 'EX2', 'EX1', '普攻'],
      },
    },
    null,
    { adv1: '光', adv2: '', enemies: 5, subAttr: ['', '', '', '', ''] }
  );
  // Step 1: slots 0 (雷), 1 (雷 ラクシャ EX2 AoE 8-hit), 3 (闇) all act — NONE of them are 光 -> RUSH stays strictly 0!
  // And Raksha EX2 stays at full 270 (0 RUSH reduction)!
  assert.equal(tlLight.raidAdvRushInfo.enabled, true);
  assert.deepEqual(tlLight.raidAdvRushInfo.memberIsAdv, [false, false, true, false, true]);
  assert.equal(tlLight.steps[0].rushAfter, 0, 'Non-advantage units (even with AoE EX2 & normal-RUSH enchant) add 0 RUSH');
  const rActLight = tlLight.steps[0].actions.find((a) => a.slotIdx === 1);
  assert.equal(rActLight.spent, 270, 'Raksha EX2 gets 0 RUSH reduction when only non-advantage units acted');
  // Step 2: slots 2 (ルヴィネ 光) & 4 (メルエル 光) act -> both are 光 advantage -> RUSH increases!
  assert.ok(tlLight.steps[1].rushAfter > 0, `Advantage 光 units on step 2 normally increase RUSH (got ${tlLight.steps[1].rushAfter})`);

  // Case 2: adv1 = '神族' -> Raksha (神族) IS advantage -> normal +1 & EX2 8 hits = +9 RUSH!
  const tlGod = simulateTimeline(
    dbIndex,
    team,
    {
      timeStopReady: true,
      members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
      timeline: {
        steps: 5,
        initRush: 0,
        initExOverride: 400,
        raidAdvRushOnly: true,
        initPositions: [1, 1, 2, 1, 2],
        defaultActions: ['EX1', 'EX2', 'EX2', 'EX1', '普攻'],
      },
    },
    null,
    { adv1: '神族', adv2: '', enemies: 5, subAttr: ['', '', '', '', ''] }
  );
  assert.deepEqual(tlGod.raidAdvRushInfo.memberIsAdv, [false, true, true, false, true]);
  // Step 1: slot 0 (人間) +0, slot 3 (魔族) +0, slot 1 (ラクシャ 神族) normal +1 & EX2 8 hits = +9 RUSH (AoE does NOT multiply by enemies!)
  // Before Raksha's EX2 spend, her own normal attack already gave +1 RUSH -> 270 - 1 = 269!
  const rActGod = tlGod.steps[0].actions.find((a) => a.slotIdx === 1);
  assert.equal(rActGod.spent, 269, 'Advantage Raksha gets +1 RUSH from own normal attack before EX2 spend (270 -> 269)');
  assert.equal(tlGod.steps[0].rushAfter, 9, 'Advantage Raksha adds 1 (normal) + 8 (EX2 hits, no enemy multiplier) = 9 RUSH while non-adv allies add 0');

  // Case 3: Sub-attribute (raid.subAttr & manual subAttr) and God attribute ONLY apply to Total War shield cutting,
  // NEVER to 0-RUSH (`raidAdvRushOnly`). Main attribute must match adv1/adv2 for attribute advantage in 0-RUSH!
  const stSubGod = createDefaultState();
  stSubGod.activeTeamIndex = 0;
  stSubGod.teams[0].members = team.members.map((m) => ({ ...m }));
  stSubGod.teams[0].sister1 = '';
  stSubGod.teams[0].sister2 = '';
  // Give slot 0 (梨緒 雷/人間) manual sub-attribute 光, slot 1 (ラクシャ 雷/神族) raid sub-attribute 光,
  // and slot 3 (ネーゼマイン 闇/魔族) manual God attribute 神 — none of slots 0/1/3 has main attribute 光!
  stSubGod.skillSpecial.subAttrManual = ['光', '', '', '', ''];
  stSubGod.skillSpecial.godManual = ['', '', '', '神', ''];
  stSubGod.raid.adv1 = '光';
  stSubGod.raid.adv2 = '';
  stSubGod.raid.round = 'r1';
  stSubGod.raid.enemies = 5;
  stSubGod.raid.subAttr = ['', '光', '', '', ''];
  const dmgEvalSubGod = evaluateDamage(dbIndex, stSubGod);
  assert.equal(dmgEvalSubGod.partyMeta.slots[0].effectiveSubAttr, '光');
  assert.equal(dmgEvalSubGod.partyMeta.slots[3].effectiveGod, true);

  const tlSubGod = simulateTimeline(
    dbIndex,
    stSubGod.teams[0],
    {
      timeStopReady: true,
      members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
      timeline: {
        steps: 3,
        initRush: 0,
        initExOverride: 400,
        raidAdvRushOnly: true,
        initPositions: [1, 1, 2, 1, 2],
        defaultActions: ['EX1', 'EX2', 'EX2', 'EX1', '普攻'],
      },
    },
    dmgEvalSubGod,
    stSubGod.raid
  );
  // 0-RUSH must ignore sub-attribute (slot 0 manual 光, slot 1 raid.subAttr 光) AND God attribute (slot 3 神)!
  assert.deepEqual(
    tlSubGod.raidAdvRushInfo.memberIsAdv,
    [false, false, true, false, true],
    'Sub-attribute and God attribute must NOT make non-main-attr units advantageous for 0-RUSH'
  );
  assert.equal(
    tlSubGod.steps[0].rushAfter,
    0,
    'Slots 0 (manual subAttr 光), 1 (raid subAttr 光), and 3 (God 神) still gain strictly 0 RUSH under adv1=光'
  );
  const rActSubGod = tlSubGod.steps[0].actions.find((a) => a.slotIdx === 1);
  assert.equal(rActSubGod.spent, 270, 'Raksha EX2 receives 0 RUSH discount despite raid subAttr=光');

  // Contrast: Total War shield cutting (`evaluateRaid`) STILL honors sub-attribute & God attribute (10x shield cut)!
  const raidRowsSubGod = Array.from({ length: 23 }, () => ({ leader: '', actions: ['', '', '', '', ''] }));
  raidRowsSubGod[1] = { leader: 'ウィステリア《怠惰》', actions: ['普通攻击', '普通攻击', '', '普通攻击', ''] };
  const raidResSubGod = evaluateRaid(dbIndex, dmgEvalSubGod, {
    ...stSubGod.raid,
    rows: raidRowsSubGod,
  });
  const shieldRow1 = raidResSubGod.rows[1];
  assert.equal(shieldRow1.perChar[0], 100, 'Shield cut: slot 0 manual subAttr 光 gets 10x shield cut (10 -> 100)');
  assert.equal(shieldRow1.perChar[1], 100, 'Shield cut: slot 1 raid subAttr 光 gets 10x shield cut (10 -> 100)');
  assert.equal(shieldRow1.perChar[3], 100, 'Shield cut: slot 3 God attribute 神 gets 10x shield cut (10 -> 100)');
  assert.equal(shieldRow1.unisonCut, 500, 'Shield cut: God leader gets 10x unison bonus (50 -> 500)');
});

test('Lossless slot reordering (moveTeamSlot) synchronously remaps team, equips, timeline overrides/leaders, steady beats, damage & raid', () => {
  const st = createSeededTestState();
  // Seed recognizable values across slots 0..4 (Team 3: 0=梨緒, 1=アナ, 2=ルヴィネ, 3=ネーゼ, 4=メルエル)
  st.exLoop.members.forEach((m, i) => {
    m.equipExUp = (i + 1) * 10; // 10, 20, 30, 40, 50
  });
  st.exLoop.timeline.initPositions = [1, 2, 1, 2, 1];
  st.exLoop.timeline.defaultActions = ['EX1', 'EX2', 'EX2', 'EX2', '普攻'];
  st.exLoop.timeline.stepOverrides = {
    3: { leader: 4, actions: { 2: 'EX2+', 4: 'EX1' } }, // メルエル(4) leader, ルヴィネ(2) EX2+, メルエル(4) EX1
    4: { leader: 1, actions: { 1: 'EX2', 3: 'EX2', 4: '普攻' } },
  };
  st.damage.unison.leader = 3; // 1-based -> ルヴィネ(idx 2)
  st.raid.subAttr = ['雷', '炎', '光', '闇', '光'];
  st.raid.rows[0].actions = ['EX1', 'EX2', 'EX2', 'EX2', '普通攻击'];

  // Move slot 4 (メルエル) to slot 2 (between アナ(1) and ルヴィネ(2)):
  // New order: [0=梨緒, 1=アナ, 2=メルエル(was 4), 3=ルヴィネ(was 2), 4=ネーゼ(was 3)]
  assert.equal(moveTeamSlot(st, 4, 2), true);

  const chars = st.teams[st.activeTeamIndex].members.map((m) => m.char);
  assert.deepEqual(chars, ['梨緒', 'アナ', 'メルエル《極光》', 'ルヴィネ', 'ネーゼマイン《悪戯》']);
  assert.deepEqual(st.exLoop.members.map((m) => m.equipExUp), [10, 20, 50, 30, 40], 'Equipment EX上昇 follows each character');
  assert.deepEqual(st.exLoop.timeline.initPositions, [1, 2, 1, 1, 2], 'Initial positions follow each character');
  assert.deepEqual(st.exLoop.timeline.defaultActions, ['EX1', 'EX2', '普攻', 'EX2', 'EX2'], 'Default actions follow each character');

  // Step 3: メルエル was 4 -> now 2 (leader & EX1); ルヴィネ was 2 -> now 3 (EX2+)
  assert.equal(st.exLoop.timeline.stepOverrides[3].leader, 2, 'Timeline step leader remapped to new slot index');
  assert.deepEqual(st.exLoop.timeline.stepOverrides[3].actions, { 2: 'EX1', 3: 'EX2+' }, 'Timeline step action overrides remapped');
  // Step 4: アナ stayed 1; ネーゼ was 3 -> now 4; メルエル was 4 -> now 2
  assert.equal(st.exLoop.timeline.stepOverrides[4].leader, 1);
  assert.deepEqual(st.exLoop.timeline.stepOverrides[4].actions, { 1: 'EX2', 4: 'EX2', 2: '普攻' });

  // Damage 1-based leader (was 3 = ルヴィネ -> now slot 3 -> 1-based 4) & slot positions 1..5
  assert.equal(st.damage.unison.leader, 4, 'Damage 1-based unison leader tracks moved character');
  assert.deepEqual(st.damage.slots.map((s) => s.position), [1, 2, 3, 4, 5], 'Damage slot positions stay 1..5');

  // Raid subAttr & row actions remapped
  assert.deepEqual(st.raid.subAttr, ['雷', '炎', '光', '光', '闇']);
  assert.deepEqual(st.raid.rows[0].actions, ['EX1', 'EX2', '普通攻击', 'EX2', 'EX2']);
});

test('Audit regression suite (#01-#12): backup validation, target clamping, 3-lane range, CT raid mapping, tier isolation, sync cleanup, 1CT convergence, valid raid actions, 2.0.3 overrides & input guards', () => {
  // #01 (P0): Malformed v3 backup must throw BEFORE mutating state
  const def = createDefaultState();
  assert.throws(
    () => importBackupJson(JSON.stringify({ format: 'kurusta-web-v3', state: { teams: [null] } }), def),
    /teams\[0\]/,
    '#01 rejects malformed teams: [null]'
  );
  assert.throws(
    () => validateV3StateStructure({ activeTeamIndex: 99, teams: def.teams }),
    /activeTeamIndex/,
    '#01 rejects out-of-range activeTeamIndex'
  );

  // #02 (P1): Shrinking enemyCount to 1 with stale target 敌3 clamps to 敌1 instead of zeroing skill & normal damage
  const st02 = createSeededTestState();
  st02.damage.enemyCount = 1;
  st02.damage.target = '敌3';
  const dmg02Stale = evaluateDamage(dbIndex, st02);
  st02.damage.target = '敌1';
  const dmg02Clean = evaluateDamage(dbIndex, st02);
  assert.equal(dmg02Stale.targetGlobalNum, 1, '#02 clamps stale target 敌3 to 敌1');
  assert.equal(dmg02Stale.targetClampedFrom, 3);
  assert.equal(dmg02Stale.totals.skillExp, dmg02Clean.totals.skillExp, '#02 stale 敌3 produces same skill damage as 敌1');
  assert.equal(dmg02Stale.totals.normalExp, dmg02Clean.totals.normalExp, '#02 stale 敌3 produces same normal damage as 敌1');
  assert.ok(dmg02Stale.totals.skillExp > 0 && dmg02Stale.totals.normalExp > 0);

  // #03 (P1): Left/right 3-lane EX2 (キリカ|マスターメイド, セドナ|冷徹なる司令官) hits all 5 from 敌3 and 1..4 from 敌1
  for (const key of ['キリカ|マスターメイド|EX2', 'セドナ|冷徹なる司令官|EX2']) {
    const sk = dbIndex.skillByKey.get(key);
    assert.equal(sk.range, '目标+左右3', `#03 ${key} range normalized to 目标+左右3`);
    assert.deepEqual([1, 2, 3, 4, 5].map((k) => calcHitMask(sk.range, 3, 5, k)), [1, 1, 1, 1, 1]);
    assert.deepEqual([1, 2, 3, 4, 5].map((k) => calcHitMask(sk.range, 1, 5, k)), [1, 1, 1, 1, 0]);
  }
  assert.equal(dbIndex.skillByKey.get('ジュエリー|星選の名探偵|EX2').range, '目标+左右2', '#03 bonus: ジュエリー EX2 normalized to 目标+左右2');
  assert.equal(isKnownAttackRange('目标+左右3'), true);
  assert.equal(isKnownAttackRange('ノーツ范围'), false);

  // #04 (P1): Default 16-step timeline (bare equip baseline) maps by real CT, leaving non-acting CTs blank rather than compressing steps
  const st04 = createSeededTestState();
  st04.teams[st04.activeTeamIndex].useStandardEquip = false;
  const dmg04 = evaluateDamage(dbIndex, st04);
  const tl04 = simulateTimeline(dbIndex, st04.teams[st04.activeTeamIndex], st04.exLoop, dmg04, st04.raid);
  const map04 = buildRaidRowsFromTimeline(dbIndex, tl04, 'r1');
  const last04 = tl04.steps[tl04.steps.length - 1];
  assert.equal(map04.rows[11].sourceCt, last04.totalCt, '#04 anchor #16 maps to its real totalCt');
  assert.equal(map04.rows[1].sourceCt, last04.totalCt - 10, '#04 剩余 10CT maps strictly to anchorCt - 10');
  const actingCts04 = new Set(tl04.steps.map((s) => s.totalCt));
  const blankRows04 = map04.rows.slice(1, 11).filter((r) => r.sourceStep === null);
  assert.ok(blankRows04.length >= 1, '#04 non-acting CT slots inside 10CT shield remain blank (never compressed)');
  for (const r of blankRows04) {
    assert.equal(actingCts04.has(r.sourceCt), false, '#04 blank row corresponds to a CT with no acting step');
  }
  const raid04 = evaluateRaid(dbIndex, dmg04, { ...st04.raid, rows: map04.rows });
  assert.ok(raid04.shield1Cut > 0, '#04 real-CT mapped raid evaluates shield1Cut cleanly');

  // #05 (P1): Switching from Team 3 (slot 0 = ★3) to Team 1 (聖沙 = C3) must NOT leak ★3 into Team 1 EX loop
  const st05 = createSeededTestState();
  st05.teams[2].members[0].tier = '★3';
  st05.exLoop.members[0].tier = '★3'; // simulate stale global slot tier
  st05.activeTeamIndex = 0; // switch to Team 1 where 聖沙 is C3!
  const tl05 = simulateTimeline(dbIndex, st05.teams[0], st05.exLoop, null, st05.raid);
  assert.equal(tl05.members[0].tier, 'C3', '#05 Team 1 slot 0 reads its own C3 tier, not Team 3 ★3');
  assert.equal(tl05.members[0].limitBreakReducePct, 10, '#05 C3 grants -10% EX cost reduction');

  // #06 (P1): Turning Sister active OFF and re-syncing cleanly removes stale auto-synced Sister active
  const st06 = createSeededTestState();
  st06.activeTeamIndex = 0; // Team 1 (Sister ヴィーナス【神光】)
  st06.skillRecords = [];
  st06.exLoop.timeline.sisterActiveMode = 'auto';
  const tl06On = simulateTimeline(dbIndex, st06.teams[0], st06.exLoop, null, st06.raid);
  const syn06On = buildSyncedSkillRecords(dbIndex, tl06On, st06.skillRecords, 30);
  assert.ok(syn06On.records.some((r) => r.char === 'シスター' && r.skill === 'アクティブ'), '#06 auto mode syncs Sister active');
  st06.exLoop.timeline.sisterActiveMode = 'off';
  const tl06Off = simulateTimeline(dbIndex, st06.teams[0], st06.exLoop, null, st06.raid);
  const syn06Off = buildSyncedSkillRecords(dbIndex, tl06Off, syn06On.records, 30);
  assert.equal(
    syn06Off.records.some((r) => r.char === 'シスター' && r.skill === 'アクティブ'),
    false,
    '#06 turning Sister off & re-syncing clears stale auto-synced Sister active'
  );

  // #07 (P1): Non-1CT periodic intervals (all 普攻 with 1,4,1,4 CT gaps) must NOT report sustained 1CT convergence (only positionRepeatAt)
  const st07a = createSeededTestState();
  st07a.activeTeamIndex = 0;
  st07a.exLoop.timeStopReady = true;
  st07a.exLoop.timeline.steps = 12;
  st07a.exLoop.timeline.initPositions = [1, 2, 1, 2, 2];
  st07a.exLoop.timeline.sisterActiveMode = 'off';
  st07a.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
  const tl07a = simulateTimeline(dbIndex, st07a.teams[0], st07a.exLoop, null, st07a.raid);
  assert.equal(tl07a.summary.loopDetectedAt, null, '#07 Team 1 (all 普攻 with 1,4,1,4 CT gaps) is NOT a sustained 1CT cycle');
  assert.ok(tl07a.summary.positionRepeatAt != null, '#07 records positionRepeatAt separately with reason');

  // Team 1 with real skills (including fixed ネーゼマイン《悪戯》 EX2 25% CT shorten!) genuinely converges to a sustained 1CT cycle!
  const st07b = createSeededTestState();
  st07b.activeTeamIndex = 0;
  st07b.exLoop.timeline.steps = 25;
  const tl07b = simulateTimeline(dbIndex, st07b.teams[0], st07b.exLoop, null, st07b.raid);
  assert.ok(tl07b.summary.loopDetectedAt != null, '#07 Team 1 with real skills genuinely converges to a sustained 1CT loop');
  assert.ok(tl07b.summary.loopDetectedAt.cycleLength >= 1);

  // #08 & #09 (P1/P2): Passive states (元素の星紋LV1) & invalid skills (EX1（强化）) cannot act or grant 10x leader unison cut
  const luvRaidOpts = getExecutableRaidActionsForCard(dbIndex, 'ルヴィネ|新たなる女神の器');
  assert.ok(luvRaidOpts.includes('EX2') && !luvRaidOpts.some((x) => x.includes('星紋')), '#08 manual Raid options exclude passive states');
  const st08 = createSeededTestState();
  const dmg08 = evaluateDamage(dbIndex, st08);
  const makeRaidWithSlot2 = (act2) => {
    const rows = Array.from({ length: 23 }, () => ({ leader: '', actions: ['', '', '', '', ''] }));
    rows[1] = { leader: 'ルヴィネ', actions: ['普通攻击', '普通攻击', act2, '', ''] };
    return evaluateRaid(dbIndex, dmg08, { round: 'r1', adv1: '光', adv2: '', enemies: 5, subAttr: ['', '', '', '', ''], rows });
  };
  const rPassive = makeRaidWithSlot2('元素の星紋LV1');
  const rInvalid = makeRaidWithSlot2('EX1（强化）');
  const rClean = makeRaidWithSlot2('');
  assert.equal(rPassive.rows[1].cut, 70, '#08 passive state gives 0 personal cut & cannot boost unison leader (70, not 620)');
  assert.equal(rPassive.rows[1].actionCount, 2);
  assert.equal(rInvalid.rows[1].cut, 70, '#09 invalid skill cannot boost unison leader (70, not 520)');
  assert.equal(rClean.rows[1].cut, 70);

  // #10 (P2): Real 2.0.3 HTML backup using `overrides` migrates cleanly (team, stats, manual mode, sisters)
  const v203Backup = JSON.stringify({
    schema: 1,
    app: 'kurusta-calculator',
    version: '2.0.3',
    exportedAt: '2026-12-16T00:00:00.000Z',
    overrides: {
      '阵容表!B4': 'ルヴィネ',
      '阵容表!B5': '新たなる女神の器',
      '阵容表!B6': 6200,
      '阵容表!B7': 17000,
      '阵容表!B8': 'ルヴィネ',
      '阵容表!E8': 'メルエル',
      '伤害表!D2': 3,
      '伤害表!E5': '敌2',
      '未知表!Z99': 'ignored',
    },
  });
  const mig = importBackupJson(v203Backup, createDefaultState());
  assert.equal(mig.ok, true);
  assert.equal(mig.migrated, true);
  assert.equal(mig.state.teams[0].members[0].char, 'ルヴィネ');
  assert.equal(mig.state.teams[0].members[0].atk, 6200);
  assert.equal(mig.state.teams[0].autoBaseStats, false, '#10 manual ATK/HP override disables autoBaseStats so migrated stats take effect');
  assert.equal(mig.state.teams[0].sister1, 'ルヴィネ');
  assert.equal(mig.state.damage.enemyCount, 3);
  assert.equal(mig.state.damage.target, '敌2');
  assert.deepEqual(mig.report.unmappedKeys, ['未知表!Z99'], '#10 lists unmapped legacy keys');

  // #11 (P2): Fractional/negative extraHits ignored & flagged; negative maxDmgOverride pauses total score
  const st11 = createSeededTestState();
  const baseDmg11 = evaluateDamage(dbIndex, st11).charResults[2].skillExp;
  st11.damage.slots[2].extraHits = 0.5;
  const fracDmg11 = evaluateDamage(dbIndex, st11);
  assert.equal(fracDmg11.charResults[2].slot._extraHitsInvalid, true, '#11 flags fractional extraHits 0.5');
  assert.equal(fracDmg11.charResults[2].skillExp, baseDmg11, '#11 fractional extraHits does not inflate skill hits');
  st11.damage.slots[2].extraHits = -10;
  const negDmg11 = evaluateDamage(dbIndex, st11);
  assert.equal(negDmg11.charResults[2].slot._extraHitsInvalid, true, '#11 flags negative extraHits -10');
  assert.equal(negDmg11.charResults[2].skillExp, baseDmg11, '#11 negative extraHits does not produce -9 hits');

  const scoreNeg = evaluateRaidScore(fracDmg11, { ...st11.score, maxDmgOverride: -1 });
  assert.equal(scoreNeg.total, null, '#11 negative maxDmgOverride pauses total score');
  assert.ok(scoreNeg.errors.length > 0, '#11 surfaces error message for negative damage override');
  const scoreAuto = evaluateRaidScore(fracDmg11, { ...st11.score, maxDmgOverride: '' });
  assert.ok(scoreAuto.total > 0, '#11 blank maxDmgOverride preserves auto linkage');
});

test('onEnemyStun gating (メルエル《極光》 EX1): default off, immune to stunnedEnemies, per-step stunBreak toggle & slot reorder', () => {
  const meruTeam = {
    name: 'MeruelStunGateTest',
    members: [
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };

  // 1. Default assumeStunBreak=false: even when stunnedEnemies=5 (enemies ALREADY stunned), EX1 does NOT self-return to 1CT or absorb +50 EX!
  const tlNoStun = simulateTimeline(dbIndex, meruTeam, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: true },
      { tier: 'C3' },
      { tier: 'C3' },
      { tier: 'C3' },
      { tier: 'C3' },
    ],
    timeline: {
      steps: 4,
      initExOverride: 400,
      stunnedEnemies: 5,
      initEnlightenmentLv: 0,
      initPositions: [1, 2, 2],
      defaultActions: ['EX1', 'EX2', 'EX2', '普攻', '普攻'],
    },
  });
  const a1 = tlNoStun.steps[0].actions[0];
  assert.equal(a1.hasOnEnemyStun, true, 'メルエル《極光》 EX1 flagged as hasOnEnemyStun');
  assert.equal(a1.didStunBreak, false, 'Default assumeStunBreak=false does not trigger stun break even with stunnedEnemies=5');
  assert.equal(a1.returnCt, 5, 'Without stun break under timeStopReady, メルエル《極光》 EX1 returns to normal 5CT (no 1CT self-elevator)');
  assert.equal(a1.returnNote, '', 'No 技退1 returnNote when stun break not triggered');
  assert.equal(a1.skGain, 0, 'No +50 EX absorb when stun break not triggered');
  // Next step (T2): only アナ & ネーゼマイン act; メルエル《極光》 is NOT at 0CT!
  assert.equal(tlNoStun.steps[1].arrived.includes(0), false, 'メルエル《極光》 does not appear in next CT when EX1 did not break stun');
  assert.equal(tlNoStun.awakeStateSnapshot.enlightenment.lv, 1, '天啓LV stays at 1 (from startAwake only, no false stun-break +1)');

  // 2. Per-step stunBreak override: Step 1 explicitly triggers stun break -> returns to 1CT + absorbs +50 EX + 天啓LV+1; Step 2 stays non-stun!
  const tlPerStep = simulateTimeline(dbIndex, meruTeam, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: true },
      { tier: 'C3' },
      { tier: 'C3' },
      { tier: 'C3' },
      { tier: 'C3' },
    ],
    timeline: {
      steps: 3,
      initExOverride: 400,
      assumeStunBreak: false,
      initEnlightenmentLv: 0,
      initPositions: [1, 2, 2],
      defaultActions: ['EX1', 'EX2', 'EX2', '普攻', '普攻'],
      stepOverrides: {
        1: { stunBreak: { 0: true } },
      },
    },
  });
  const p1 = tlPerStep.steps[0].actions[0];
  assert.equal(p1.didStunBreak, true, 'Step 1 per-step stunBreak=true triggers stun break');
  assert.equal(p1.returnCt, 1, 'Step 1 triggers 1CT self-elevator');
  assert.equal(p1.returnNote, '技退1');
  assert.equal(p1.skGain, 50, 'Step 1 absorbs +50 EX');
  assert.equal(tlPerStep.steps[1].arrived.includes(0), true, 'Step 2 includes メルエル《極光》 after Step 1 1CT return');
  const p2Meru = tlPerStep.steps[1].actions.find((x) => x.slotIdx === 0);
  assert.equal(p2Meru.didStunBreak, false, 'Step 2 inherits global false (no stun break)');
  assert.equal(p2Meru.returnCt, 5, 'Step 2 returns to normal 5CT');
  assert.equal(p2Meru.skGain, 0, 'Step 2 does not absorb EX');
  assert.equal(tlPerStep.awakeStateSnapshot.enlightenment.lv, 2, '天啓LV incremented once from Step 1 stun break only');

  // 3. Steady mode: default assumeStunBreak=false does not credit +50 EX to メルエル《極光》 EX1
  const steadyNoStun = analyzeSteadyLoop(dbIndex, meruTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    steady: {
      stunnedEnemies: 5,
      beats: [{ name: 'Beat 1', actions: [{ slotIdx: 0, action: 'EX1' }] }],
    },
  });
  assert.equal(steadyNoStun.beats[0].actions[0].skGain, 0, 'Steady mode does not credit stun-break EX absorb when assumeStunBreak=false');

  // 4. Slot reorder remaps stepOverrides[step].stunBreak keys along with character
  const stOrd = createDefaultState();
  assert.equal(stOrd.exLoop.timeline.assumeStunBreak, false, 'Default state ships with assumeStunBreak=false');
  stOrd.exLoop.timeline.stepOverrides = { 3: { actions: { 4: 'EX1' }, stunBreak: { 4: true } } };
  moveTeamSlot(stOrd, 4, 3);
  assert.deepEqual(stOrd.exLoop.timeline.stepOverrides[3].stunBreak, { 3: true }, 'moveTeamSlot remaps per-step stunBreak slot keys');
});

test('Direct custom final ATK/HP (per-slot & full-team bypass all calculations) & Team-owned EX equipment', () => {
  // 1. Per-slot customStats=true bypasses tier, Sister base ATK%, enchant ATK/HP% and equipAtk/equipHp completely
  const st = createSeededTestState();
  st.activeTeamIndex = 0;
  const team = st.teams[0];
  team.autoBaseStats = true;
  team.sister1 = 'ヴィーナス【神光】';
  team.sister2 = 'メルエル';
  // Slot 0: direct custom final stats = 7777 / 33333, despite equipAtk=999, ATK%+14%, HP%+14%, and Sisters!
  team.members[0] = {
    ...team.members[0],
    char: 'メルエル《極光》',
    face: 'サーヴァントノヴァ',
    tier: 'C3',
    customStats: true,
    atk: 7777,
    hp: 33333,
    equipAtk: 999,
    equipHp: 8888,
    enchantType: '暴伤',
    enchantVal: 50,
    normalEnchants: [
      { type: 'ATK', val: 14 },
      { type: 'HP', val: 14 },
      { type: '初期EX', val: 28 },
    ],
  };
  // Slot 1: stays in auto-computed mode
  team.members[1] = {
    ...team.members[1],
    char: 'アナ',
    face: '賀正ウェルカム',
    tier: 'C3',
    customStats: false,
    atk: 1111,
    hp: 2222,
    equipAtk: 500,
    equipHp: 1000,
  };

  const dmgRes = evaluateDamage(dbIndex, st);
  assert.equal(dmgRes.partyMeta.slots[0].usingCustomStats, true, 'Slot 0 flagged as usingCustomStats');
  assert.equal(dmgRes.partyMeta.slots[0].baseAtk, 7777, 'Slot 0 customStats uses exact ATK 7777 with ZERO extra calculation');
  assert.equal(dmgRes.partyMeta.slots[0].hp, 33333, 'Slot 0 customStats uses exact HP 33333 with ZERO extra calculation');
  assert.equal(dmgRes.charResults[0].baseAtk, 7777, 'Damage result uses exact custom ATK 7777');
  assert.equal(dmgRes.partyMeta.slots[0].effectiveOverEnchant, '暴伤', 'Combat over-enchant (暴伤) still active under customStats');
  assert.equal(dmgRes.partyMeta.slots[1].usingCustomStats, false, 'Slot 1 stays auto-computed');
  assert.ok(dmgRes.partyMeta.slots[1].autoComputedStats && dmgRes.partyMeta.slots[1].baseAtk === dmgRes.partyMeta.slots[1].autoComputedStats.atk && dmgRes.partyMeta.slots[1].baseAtk !== 1111, 'Slot 1 still auto-computes ATK');

  // 2. Whole-team autoBaseStats=false makes all slots use direct final ATK/HP without recalculation
  team.autoBaseStats = false;
  const dmgManual = evaluateDamage(dbIndex, st);
  assert.equal(dmgManual.partyMeta.slots[1].usingCustomStats, true);
  assert.equal(dmgManual.partyMeta.slots[1].baseAtk, 1111, 'Team manual mode uses exact ATK 1111 without Sister/enchant/equip addition');
  assert.equal(dmgManual.partyMeta.slots[1].hp, 2222, 'Team manual mode uses exact HP 2222 without enchant/equip addition');

  // 3. EX equipment stored on team.members[i] drives buildLoopMembers & stays isolated per team
  team.members[0].equipExInit = 35;
  team.members[0].equipExUp = 42;
  team.members[0].equipCtDelta = -2;
  team.members[0].extraCtShortenPct = 10;
  team.members[0].limitBreakReducePct = 5;
  const mTeam0 = buildLoopMembers(dbIndex, team, st.exLoop, dmgManual);
  assert.equal(mTeam0[0].equipExInit, 35, 'Team-owned equipExInit read by EX-Loop engine');
  assert.equal(mTeam0[0].equipExUp, 42, 'Team-owned equipExUp read by EX-Loop engine');
  assert.equal(mTeam0[0].equipCtDelta, -2, 'Team-owned equipCtDelta read by EX-Loop engine');
  assert.equal(mTeam0[0].extraCtShortenPct, 10, 'Team-owned extraCtShortenPct read by EX-Loop engine');
  assert.equal(mTeam0[0].limitBreakReducePct, 5, 'Team-owned limitBreakReducePct read by EX-Loop engine');

  // Team 2 (st.teams[1]) has independent EX equipment (standard weapon+30 + armor+30 = 60, acc EX=0) even if exLoop.members[0] had stale values
  st.exLoop.members[0].equipExInit = 99;
  st.exLoop.members[0].equipExUp = 88;
  const mTeam1 = buildLoopMembers(dbIndex, st.teams[1], st.exLoop, null);
  assert.equal(mTeam1[0].equipExInit, 0, 'Team 2 equipExInit isolated from Team 1 and stale exLoop.members');
  assert.equal(mTeam1[0].equipExUp, 60, 'Team 2 equipExUp uses standard Weapon(30)+Armor(30)=60, isolated from Team 1(42) and stale exLoop(88)');

  // 4. Slot reorder moves team-owned EX equip & customStats together with character
  moveTeamSlot(st, 0, 2);
  assert.equal(st.teams[0].members[2].customStats, true, 'customStats follows slot reorder');
  assert.equal(st.teams[0].members[2].atk, 7777, 'custom ATK follows slot reorder');
  assert.equal(st.teams[0].members[2].equipExInit, 35, 'equipExInit follows slot reorder');
  assert.equal(st.teams[0].members[2].equipExUp, 42, 'equipExUp follows slot reorder');

  // 5. Legacy v3 backup migration copies old exLoop.members EX equip into active team.members when absent
  const legacyBackup = JSON.stringify({
    format: 'kurusta-web-v3',
    state: {
      activeTeamIndex: 0,
      teams: [
        {
          name: 'LegacyTeam',
          autoBaseStats: true,
          members: [
            { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3', atk: 5000, hp: 20000 },
            { char: '', face: '' },
            { char: '', face: '' },
            { char: '', face: '' },
            { char: '', face: '' },
          ],
          sister1: '',
          sister2: '',
        },
      ],
      exLoop: {
        members: [
          { equipExInit: 25, equipExUp: 30, equipCtDelta: -1, extraCtShortenPct: 5, limitBreakReducePct: 5 },
          {},
          {},
          {},
          {},
        ],
      },
    },
  });
  const imp = importBackupJson(legacyBackup, createDefaultState());
  assert.equal(imp.ok, true);
  assert.equal(imp.state.teams[0].members[0].equipExInit, 25, 'Legacy exLoop equipExInit migrated to team.members');
  assert.equal(imp.state.teams[0].members[0].equipExUp, 30, 'Legacy exLoop equipExUp migrated to team.members');
  assert.equal(imp.state.teams[0].members[0].equipCtDelta, -1, 'Legacy exLoop equipCtDelta migrated to team.members');
  assert.equal(imp.state.teams[0].members[0].extraCtShortenPct, 5, 'Legacy exLoop extraCtShortenPct migrated to team.members');
  assert.equal(imp.state.teams[0].members[0].limitBreakReducePct, 5, 'Legacy exLoop limitBreakReducePct migrated to team.members');
});

test('Sister errata & dynamic formation effects: ネーゼマイン【悪戯】, ルヴィネ distinct main attrs, 異属性数, RUSH caps & ATK/HP÷calibers', () => {
  // 1. ネーゼマイン【悪戯】 Sister green 基礎ATK5% applies to 人間 or 神族 (NOT 闇/魔法)
  const sisNeze = dbIndex.sisterByName.get('ネーゼマイン【悪戯】');
  assert.ok(sisNeze, 'ネーゼマイン【悪戯】 sister exists');
  assert.ok(sisNeze.passiveText.includes('人間または神族の味方の基礎ATK5%アップ'), 'ネーゼマイン【悪戯】 passiveText corrected from Wiki individual page');
  const nezeSpec = parseSisterBaseAtkSpec(sisNeze);
  assert.equal(nezeSpec.globalPct, 20);
  assert.equal(nezeSpec.extra.kind, 'cond_flat');
  assert.equal(nezeSpec.extra.value, 5);
  assert.deepEqual(nezeSpec.extra.tags.sort(), ['人間', '神族'].sort());

  const dummySlots = [
    { validCard: true, attribute: '光', race: '神族、魔族', attackType: '斬撃' }, // 神族 -> +25%
    { validCard: true, attribute: '闇', race: '魔族', attackType: '魔法' },       // 闇+魔法但非人間/神族 -> +20%
    { validCard: true, attribute: '炎', race: '人間', attackType: '打撃' },       // 人間 -> +25%
  ];
  assert.equal(evalSisterBaseAtkForSlot([sisNeze], dummySlots[0], dummySlots).totalPct, 25, '神族 gets 25% from ネーゼマイン【悪戯】');
  assert.equal(evalSisterBaseAtkForSlot([sisNeze], dummySlots[1], dummySlots).totalPct, 20, 'Non-人間/神族 闇魔法 gets only 20%');
  assert.equal(evalSisterBaseAtkForSlot([sisNeze], dummySlots[2], dummySlots).totalPct, 25, '人間 gets 25% from ネーゼマイン【悪戯】');

  // 2. ルヴィネ Sister counts ACTUAL distinct main attributes (never defaults to 25% when party has 2 attrs!)
  const sisLuv = dbIndex.sisterByName.get('ルヴィネ');
  const st2 = createDefaultState();
  st2.activeTeamIndex = 0;
  st2.teams[0].autoBaseStats = true;
  st2.teams[0].sister1 = 'ルヴィネ';
  st2.teams[0].sister2 = 'アポロ';
  st2.teams[0].members = [
    { ...st2.teams[0].members[0], char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 光
    { ...st2.teams[0].members[1], char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },          // 光
    { ...st2.teams[0].members[2], char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' }, // 闇
    { ...st2.teams[0].members[3], char: '', face: '', tier: 'C3' },
    { ...st2.teams[0].members[4], char: '', face: '', tier: 'C3' },
  ];
  st2.skillRecords = [
    { char: 'ルヴィネ', face: '新たなる女神の器', skill: 'EX2+', uses: 1, target: '自动', overrides: {} },
  ];
  const dmg2 = evaluateDamage(dbIndex, st2);
  assert.equal(dmg2.partyMeta.actualMainAttrCount, 2, '2 distinct main attributes (光, 闇)');
  assert.equal(dmg2.partyMeta.totalAttrCount, 3, '2 main + 1 ルヴィネ acc = 3 total attrs');
  assert.equal(dmg2.partyMeta.slots[0].sisterBaseAtkBreakdown[0].pct, 22, 'ルヴィネ Sister base ATK% = 20 + 2*1 = 22% (not 25%!)');
  assert.equal(dmg2.partyMeta.slots[0].sisterBaseAtkBreakdown[1].pct, 22, 'アポロ Sister base ATK% = 20 + 2*1 = 22%');
  const luvBadge = formatSisterBaseAtkBadge(sisLuv, dmg2.partyMeta.slots, { effectiveMainAttrCount: dmg2.partyMeta.sisterBaseMainAttrCount });
  assert.equal(luvBadge, '全队基礎ATK+22% (20%+2主属×1%)', 'ルヴィネ badge dynamically shows 22% for 2 main attrs');
  const luvAuto = dmg2.autoSisterEffects.find((ae) => ae.face === 'ルヴィネ');
  assert.equal(luvAuto.slots[0].contrib, 80, 'ルヴィネ チームスキル ATK = 40% * 2 = 80%');
  assert.equal(luvAuto.slots[1].contrib, 16, 'ルヴィネ チームスキル elem = 8% * 2 = 16%');

  // 3. Traditional 異属性数 (`attribute_count`) dynamically tracks totalAttrCount (not stuck at 6!)
  const apolloAuto = dmg2.autoSisterEffects.find((ae) => ae.face === 'アポロ');
  assert.equal(apolloAuto.slots[0].refUsed, 3, 'アポロ チームスキル 異属性数 tracks totalAttrCount=3 (not 6)');
  assert.equal(apolloAuto.slots[0].contrib, 60, 'アポロ チームスキル ATK = 20% * 3 = 60%');
  const luvEx2Rec = dmg2.evaluatedRecords[0];
  assert.equal(luvEx2Rec.slots[0].refUsed, 3, 'ルヴィネ EX2+ 異属性数 tracks totalAttrCount=3 (not 6)');
  assert.equal(luvEx2Rec.slots[1].contrib, 0, 'ルヴィネ EX2+ crit dmg prereq (≥3 distinct main attrs) gates to 0 when only 2 main attrs');

  // 4. RUSH-based Sister caps & リィベル【中華】 same-main-attr >= 3 bonus
  const stCap = createDefaultState();
  stCap.activeTeamIndex = 0;
  stCap.teams[0].sister1 = 'リィベル【中華】';
  stCap.teams[0].sister2 = 'ラクシャ';
  stCap.teams[0].members = [
    { ...stCap.teams[0].members[0], char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 光
    { ...stCap.teams[0].members[1], char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },          // 光
    { ...stCap.teams[0].members[2], char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' },  // 光 (3x 光!)
    { ...stCap.teams[0].members[3], char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' }, // 闇
    { ...stCap.teams[0].members[4], char: '', face: '', tier: 'C3' },
  ];
  stCap.damage.slots.forEach((sl) => { sl.rush = 200; });
  stCap.skillRecords = [];
  const dmgCap = evaluateDamage(dbIndex, stCap);
  const lybelAuto = dmgCap.autoSisterEffects.find((ae) => ae.face === 'リィベル【中華】');
  assert.equal(lybelAuto.slots[1].contrib, 20, 'リィベル【中華】 RUSH×0.16% capped at 20% (not 32%)');
  assert.equal(lybelAuto.slots[2].contrib, 15, 'リィベル【中華】 same-main-attr≥3 bonus (+15%) activates with 3 Light allies');
  const rakAuto = dmgCap.autoSisterEffects.find((ae) => ae.face === 'ラクシャ');
  assert.equal(rakAuto.slots[1].contrib, 30, 'ラクシャ Sister RUSH×0.3% capped at 30% (not 60%)');

  // 5. Dynamic `基础ATK÷200` and `自身HP÷2000` follow custom final ATK/HP!
  const stRatio = createDefaultState();
  stRatio.activeTeamIndex = 0;
  stRatio.teams[0].autoBaseStats = false;
  stRatio.teams[0].members[0] = { ...stRatio.teams[0].members[0], char: 'ネーゼマイン', face: '逆転ダイスロール', atk: 4000, hp: 16000 };
  stRatio.teams[0].members[1] = { ...stRatio.teams[0].members[1], char: 'アナ', face: '賀正ウェルカム', atk: 2000, hp: 40000 };
  stRatio.skillRecords = [
    { char: 'ネーゼマイン', face: '逆転ダイスロール', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
    { char: 'アナ', face: '賀正ウェルカム', skill: 'EX2+', uses: 1, target: '自动', overrides: {} },
  ];
  const dmgRatio = evaluateDamage(dbIndex, stRatio);
  assert.equal(dmgRatio.evaluatedRecords[0].slots[1].refUsed, 20, '基础ATK÷200 computes floor(4000/200)=20');
  assert.equal(dmgRatio.evaluatedRecords[1].slots[1].refUsed, 20, '自身HP÷2000 computes floor(40000/2000)=20');
});

test('Full skill-effect audit fixes: formation prereqs/switches, ミルフィー 激励 target, せつな stealth gate, セーラ EX absorb, シャロン/ミウ EX reduce', () => {
  // 1. Formation prerequisites & prereq switches in damageEngine
  const stPr = createDefaultState();
  stPr.activeTeamIndex = 0;
  stPr.teams[0].sister1 = 'ステラ'; // チームスキル slot 2 requires 光 or 打撃 >= 5
  stPr.teams[0].sister2 = '';
  stPr.teams[0].members = [
    { ...stPr.teams[0].members[0], char: 'アポロ', face: '爆誕見習いメイド', tier: 'C3' }, // 光 SPD
    { ...stPr.teams[0].members[1], char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 光 ATK
    { ...stPr.teams[0].members[2], char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' }, // 光 ATK
    { ...stPr.teams[0].members[3], char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' }, // 光 ATK
    { ...stPr.teams[0].members[4], char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }, // 炎 HEAL 打撃 (3 professions: SPD, ATK, HEAL; 5 Light/Blunt!)
  ];
  stPr.skillRecords = [
    { char: 'アポロ', face: '爆誕見習いメイド', skill: 'EX2', uses: 1, target: '自动', overrides: {} }, // slot 3 requires 4 distinct professions
    { char: 'シスター', face: 'ラファエロ', skill: 'アクティブ', uses: 1, target: '自动', overrides: {} }, // prereq switch: 光/打撃>=3 -> 250%
    { char: 'シスター', face: 'いろは', skill: 'アクティブ', uses: 1, target: '自动', overrides: {} }, // prereq switch: 4 distinct profs -> 250% (only 3 here!)
  ];
  const dmgPr = evaluateDamage(dbIndex, stPr);
  const stellaAuto = dmgPr.autoSisterEffects.find((ae) => ae.face === 'ステラ');
  assert.equal(stellaAuto.slots[1].contrib, 30, 'ステラ Sister slot 2 activates with 5 Light/Blunt allies');
  assert.equal(dmgPr.evaluatedRecords[0].slots[2].contrib, 0, 'アポロ EX2 slot 3 (4 distinct profs) gated to 0 with only 3 professions');
  assert.equal(dmgPr.evaluatedRecords[1].slots[0].value, 250, 'ラファエロ Sister active switches to 250% with >=3 Light/Blunt allies');
  assert.ok(dmgPr.evaluatedRecords[2].slots[0].value < 250, 'いろは Sister active stays below 250% with only 3 distinct professions');

  // 2. ミルフィー EX2 grants 激励 (3+ unison return-to-1) to right-1 Light ally, NOT to self!
  const skMil = dbIndex.skillByKey.get('ミルフィー|チアーエンジェル|EX2');
  assert.equal(skMil.loop.returnPos, null, 'ミルフィー EX2 must NOT set self returnPos');
  assert.equal(skMil.loop.grantReturnPos.length, 1, 'ミルフィー EX2 grants 激励 returnPos buff to right-1 Light ally');
  const milTeam = {
    name: 'MilfieTest',
    members: [
      { char: 'ミルフィー', face: 'チアーエンジェル', tier: 'C3' }, // pos 1
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // pos 2 (right-1 光!)
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlMil = simulateTimeline(dbIndex, milTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 1],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const milAct = tlMil.steps[0].actions.find((a) => a.slotIdx === 0);
  const meruAct = tlMil.steps[0].actions.find((a) => a.slotIdx === 1);
  assert.equal(milAct.returnCt, 5, 'ミルフィー herself returns to normal 5CT (does not self-return to 1CT)');
  assert.equal(meruAct.returnCt, 1, 'Right-1 Light ally receives 激励 and returns to 1CT in 3-unit unison');
  assert.equal(meruAct.returnNote, '激励退1');

  // 3. せつな EX2 开花の恩宠 requires stealth (no free 1CT return without stealth!)
  const skSet = dbIndex.skillByKey.get('せつな|桜花・紫桜忍軍|EX2');
  assert.equal(skSet.loop.returnPos?.gate?.stealth, true, 'せつな EX2 returnPos gated on stealth');
  const setTeam = {
    name: 'SetsunaTest',
    members: [
      { char: 'せつな', face: '桜花・紫桜忍軍', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSet = simulateTimeline(dbIndex, setTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlSet.steps[0].actions[0].returnCt, 5, 'せつな EX2 without stealth returns to normal 5CT');

  // 4. セーラ|マリンガンナー EX2 ATK-scaled EX absorb (requires 3 Dark professions)
  const skSera = dbIndex.skillByKey.get('セーラ|マリンガンナー|EX2');
  assert.equal(skSera.loop.exGain[0]?.kind, 'absorb_atk_scaled', 'セーラ EX2 parses absorb_atk_scaled');
  const seraTeam = {
    name: 'SeraTest',
    members: [
      { char: 'セーラ', face: 'マリンガンナー', tier: 'C3' }, // 闇 SUP
      { char: 'サーシャ', face: '夏のお姉ちゃん♪', tier: 'C3' }, // 闇 SPD
      { char: 'ソフィア', face: '新春アクセル', tier: 'C3' }, // 闇 HEAL (3rd Dark profession!)
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSera = simulateTimeline(dbIndex, seraTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 1,
      initExOverride: 400,
      initPositions: [1, 5, 5],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const seraAtk = dbIndex.cardByKey.get('セーラ|マリンガンナー').stats.atk;
  const expSeraEx = Math.min(80, 20 + Math.floor(seraAtk / 150) * 4);
  assert.equal(tlSera.steps[0].actions[0].skGain, expSeraEx, `セーラ EX2 absorbs ${expSeraEx} EX with 3 Dark professions`);

  // 5. シャロン|スイートホワイト EX2 & ミウ|鋭刃のアサシン EX2 parenthetical EX cost reductions parsed cleanly
  const skSha = dbIndex.skillByKey.get('シャロン|スイートホワイト|EX2');
  assert.equal(skSha.loop.exCostReduce[0]?.value, 10, 'シャロン EX2 base reduce 10 parsed');
  assert.equal(skSha.loop.exCostReduce[0]?.exactUnison2Value, 15, 'シャロン EX2 2-unit unison reduce 15 parsed');
  const skMiu = dbIndex.skillByKey.get('ミウ|鋭刃のアサシン|EX2');
  assert.equal(skMiu.loop.exCostReduce[0]?.value, 10, 'ミウ EX2 base reduce 10 parsed');
  assert.equal(skMiu.loop.exCostReduce[0]?.maxSkillUsesCond?.value, 40, 'ミウ EX2 first-3-uses reduce 40 parsed');
});

test('Configurable Raid shield axis length (early break 1..10 CT for r1/r2 & r3, end & start anchor modes)', () => {
  const team = {
    name: 'RaidLenTest',
    autoBaseStats: true,
    members: [
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
    ],
    sister1: 'ヴィーナス',
    sister2: '',
  };
  const dmgEval = evaluateDamage(dbIndex, {
    teams: [team],
    activeTeamIndex: 0,
    damage: {
      enemyCount: 5,
      target: '敌3',
      autoSisterPassive: true,
      slots: [0, 1, 2, 3, 4].map((i) => ({ acting: '是', skill: 'EX2', position: i + 1 })),
      unison: { leader: 1, rush: 101, enemies: [] },
    },
    skillRecords: [],
    skillSpecial: {},
  });

  // Continuous 1CT timeline of 20 steps: #1=T1, #2=T2, ..., #20=T20
  const tl = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 120 })),
    timeline: {
      steps: 20,
      initExOverride: 400,
      initPositions: [1, 1, 2, 2, 2],
      defaultActions: ['EX2', 'EX2', 'EX2', 'EX1', 'EX2'],
    },
  });

  // 1. Canonical active row indices
  assert.deepEqual(getActiveRaidRowIndices('r1', 6), [0, 1, 2, 3, 4, 5, 6, 11], 'r1 with shield1Len=6 has 8 active rows');
  assert.deepEqual(
    getActiveRaidRowIndices('r3', 5, 7),
    [0, 1, 2, 3, 4, 5, 11, 12, 13, 14, 15, 16, 17, 18, 22],
    'r3 with shield1Len=5, shield2Len=7 has 15 active rows'
  );

  // 2. r1 end-anchored with shield1Len=6: #20(T20) -> 盾后1CT (idx 11), #14..#19 -> 剩余10..5CT (idx 1..6), #13 -> 盾前1CT (idx 0)
  const mapEnd6 = buildRaidRowsFromTimeline(dbIndex, tl, 'r1', '', { shield1Len: 6, anchorMode: 'end' });
  assert.equal(mapEnd6.windowLen, 8);
  assert.equal(mapEnd6.windowStartCt, 13);
  assert.equal(mapEnd6.windowEndCt, 20);
  assert.equal(mapEnd6.rows[0].sourceStep, 13, '盾前1CT maps to #13');
  assert.equal(mapEnd6.rows[1].sourceStep, 14, '剩余10CT maps to #14');
  assert.equal(mapEnd6.rows[6].sourceStep, 19, '剩余5CT (6th shield CT) maps to #19');
  assert.equal(mapEnd6.rows[7].sourceStep, null, 'Inactive row idx 7 stays empty');
  assert.equal(mapEnd6.rows[11].sourceStep, 20, '盾后1CT maps to #20');

  // 3. r1 start-anchored at #3 with shield1Len=6: #3 -> 盾前1CT (idx 0), #4..#9 -> Shield 1 (idx 1..6), #10 -> 盾后1CT (idx 11)
  const mapStart6 = buildRaidRowsFromTimeline(dbIndex, tl, 'r1', 3, { shield1Len: 6, anchorMode: 'start' });
  assert.equal(mapStart6.windowStartCt, 3);
  assert.equal(mapStart6.windowEndCt, 10);
  assert.equal(mapStart6.rows[0].sourceStep, 3, 'start-anchored 盾前1CT maps to #3');
  assert.equal(mapStart6.rows[1].sourceStep, 4, 'start-anchored 剩余10CT maps to #4');
  assert.equal(mapStart6.rows[6].sourceStep, 9, 'start-anchored 剩余5CT maps to #9');
  assert.equal(mapStart6.rows[11].sourceStep, 10, 'start-anchored 盾后1CT maps to #10');

  // 4. r3 end-anchored with shield1Len=6, shield2Len=7 (windowLen=16): #5..#20
  const mapR3 = buildRaidRowsFromTimeline(dbIndex, tl, 'r3', '', { shield1Len: 6, shield2Len: 7, anchorMode: 'end' });
  assert.equal(mapR3.windowLen, 16);
  assert.equal(mapR3.rows[0].sourceStep, 5, 'r3 盾前1CT -> #5');
  assert.equal(mapR3.rows[6].sourceStep, 11, 'r3 一盾第6CT -> #11');
  assert.equal(mapR3.rows[11].sourceStep, 12, 'r3 盾间1CT -> #12');
  assert.equal(mapR3.rows[12].sourceStep, 13, 'r3 二盾第1CT -> #13');
  assert.equal(mapR3.rows[18].sourceStep, 19, 'r3 二盾第7CT -> #19');
  assert.equal(mapR3.rows[19].sourceStep, null, 'r3 inactive idx 19 stays empty');
  assert.equal(mapR3.rows[22].sourceStep, 20, 'r3 盾后1CT -> #20');

  // 5. evaluateRaid strictly excludes inactive rows (idx 7..10) and tracks break1UsedCt / brokeHere / afterBreak
  const fullEval = evaluateRaid(dbIndex, dmgEval, {
    round: 'r1',
    adv1: '光',
    adv2: '',
    enemies: 5,
    subAttr: ['', '', '', '', ''],
    shield1Len: 10,
    rows: buildRaidRowsFromTimeline(dbIndex, tl, 'r1', 3, { shield1Len: 10, anchorMode: 'start' }).rows,
  });
  assert.equal(fullEval.shield1Rem, 0, 'Light team breaks r1 6000 shield well before 10CT');
  assert.ok(fullEval.break1UsedCt != null && fullEval.break1UsedCt < 10, `Breaks early (used ${fullEval.break1UsedCt}CT < 10CT)`);
  assert.equal(fullEval.rows[fullEval.break1UsedCt].brokeHere, true, 'Breaking row flagged brokeHere=true');
  assert.equal(fullEval.rows[fullEval.break1UsedCt + 1].afterBreak, true, 'Post-break row flagged afterBreak=true');

  // Shrinking shield1Len to 1CT leaves shield unbroken even if manual rows 2..10 have actions!
  const manualRows = Array.from({ length: 23 }, () => ({ leader: 'ルヴィネ', actions: ['EX2', 'EX2', 'EX2', '', ''] }));
  const evalLen1 = evaluateRaid(dbIndex, dmgEval, {
    round: 'r1',
    adv1: '光',
    adv2: '',
    enemies: 5,
    subAttr: ['', '', '', '', ''],
    shield1Len: 1,
    rows: manualRows,
  });
  assert.equal(evalLen1.rows.filter((r) => r.active).length, 3, 'shield1Len=1 activates exactly 3 rows (pre + 1 shield + post)');
  assert.equal(evalLen1.rows[2].active, false, 'Row 2 inactive when shield1Len=1');
  assert.ok(evalLen1.shield1Rem > 0 && evalLen1.shield1Cut === evalLen1.rows[1].cut, 'Only row 1 cut counted when shield1Len=1');

  // 6. applyBulkRaidLeader only updates active rows for the chosen shield length
  const manualState = { round: 'r1', adv1: '光', adv2: '', enemies: 5, subAttr: ['', '', '', '', ''], shield1Len: 4, linkExLoop: false, rows: manualRows };
  const bulkRes = applyBulkRaidLeader({ choice: '2', slots: dmgEval.partyMeta.slots, raidState: manualState, dbIndex });
  assert.equal(bulkRes.updatedCount, 6, 'shield1Len=4 updates only the 6 active rows (idx 0..4 + 11), skipping inactive idx 5..10');
  assert.equal(manualRows[4].leader, 'メルエル《極光》');
  assert.equal(manualRows[5].leader, 'ルヴィネ', 'Inactive row 5 untouched by bulk leader update');
});

test('Skill EX recovery resolves strictly AFTER skill cost deduction (no 400-cap loss, mid-step 300-crossing Sister trigger)', () => {
  // 1. At 400 EX, アナ EX2 (-180) + Heal Drive (+10) must drop to 220 first then recover +10 -> 230 (NOT capped before spending!)
  //    And Sister ルヴィネ (EX 300+ -> 299-) must detect the mid-step drop below 300 even if later unison pushes EX back >= 300!
  const team = {
    name: 'PostCostRecoveryTest',
    autoBaseStats: true,
    members: [
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: 'ルヴィネ', // triggers when EX crosses 300+ -> 299-
    sister2: '',
  };
  const tl = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 100 })),
    timeline: {
      steps: 2,
      initExOverride: 400,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [1, 1, 1, 1],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const st1 = tl.steps[0];
  const ana = st1.actions[0];
  assert.equal(ana.exAfterNormal, 400, 'Normal attack at 400 stays capped at 400');
  assert.equal(ana.spent, 180);
  assert.equal(ana.exAfterCost, 220, 'Cost deducted first: 400 - 180 = 220');
  assert.equal(ana.skGain, 10, 'Heal Drive grants +10 EX');
  assert.equal(ana.exAfterAction, 230, 'Skill recovery applied AFTER cost deduction: 220 + 10 = 230 (no 400-cap loss)');
  assert.ok(st1.exAfter >= 300, `Trailing allies + 4-man unison bring step-end EX back >= 300 (got ${st1.exAfter})`);
  assert.ok(
    st1.sisterEvents.some((e) => e.name === 'ルヴィネ'),
    'Sister ルヴィネ (300+ -> 299-) auto-triggers on mid-step drop even though step-end EX returned >= 300'
  );
  // Actor 0 (アナ) EX2 drops EX 400->220 -> ルヴィネ fires (0/250) -> trailing 3 allies normal (3*15.5) + unison (4.5) = 51/250 (20%)
  assert.equal(st1.sisterGaugesAfter[0], 20, 'Sister ルヴィネ resets to 0 on Actor 0 EX2 and recharges 51/250 (20%) from trailing allies + unison in the same CT');
  assert.equal(
    tl.sisterActiveTriggerCounts['ルヴィネ'],
    2,
    'Triggers on step 1 (100% -> recharges 20% same-CT) and again on step 5 after recharging to 100%'
  );

  // 2. Pre-selection gate MUST NOT pre-count skill recovery: at 175 EX, アナ cannot select 180-cost EX2 even with +10 Heal Drive
  const tlLow = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 1,
      initExOverride: 175,
      initPositions: [1, 5, 5, 5],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlLow.steps[0].actions[0].executed, '普攻', 'Cannot pre-count Heal Drive +10 to pass 180-cost selection gate at 175 EX');
  assert.equal(tlLow.steps[0].actions[0].skGain, 0);
});

test('Meruel Aurora EX2+ cost reduction defaults to full 5 stunned (-50 -> 130 EX) and upgrades EX2（强化）', () => {
  const meruTeam = {
    name: 'MeruCostTest',
    autoBaseStats: true,
    members: [
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };

  // 1. Default timeline (no stunnedEnemies specified) defaults to full 5 stunned -> 130 EX; EX2（强化） upgrades cleanly to EX2+（强化）
  const tl = simulateTimeline(dbIndex, meruTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, {}, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 300,
      defaultActions: ['EX2（强化）', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const a1 = tl.steps[0].actions[0];
  assert.equal(a1.executed, 'EX2+（强化）', 'EX2（强化） auto-upgrades to EX2+（强化） in サーヴァント状態');
  assert.equal(a1.spent, 130, 'C3 EX2+（强化） defaults to full 5 stunned enemies -> 130 EX (180 - 50)');

  // 2. Steady mode also defaults to full 5 stunned -> 130 EX
  const sd = analyzeSteadyLoop(dbIndex, meruTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, {}, {}, {}, {}],
    steady: { beats: [{ name: 'A', actions: [{ slotIdx: 0, action: 'EX2+' }] }] },
  });
  assert.equal(sd.beats[0].spent, 130, 'Steady EX2+ defaults to full 5 stunned -> 130 EX');
});

test('All Sisters (including pure damage-buff Sisters like ルヴィネ) auto-trigger, charge mid-step & sync to skill table', () => {
  // 1. Sister ルヴィネ (max 250, EX 300+ -> 299-): mid-step gauge fill from 90% (225/250) -> actor1 normal+EX (+31 -> 250) -> actor2 EX2 drops EX 300+ -> 299-!
  const team = {
    name: 'SisterRuvineAutoTest',
    autoBaseStats: true,
    members: [
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: 'ルヴィネ',
    sister2: 'ルネア', // EX 299- -> 300+ (also pure damage-buff Sister!)
  };

  // Start at 240 EX, 90% Sister gauge (225/250):
  // - Slot 0 (アナ) normal (+15.5 Sis -> 240.5, EX 240 -> ~295), EX1 (-90 -> ~205, +15.5 Sis -> 250 MAX!)
  // - Slot 1 (ルヴィネ) normal (+EX -> ~265), wait: start at 260 EX so slot 1 normal pushes EX >= 300 then EX2 drops < 300!
  const tlMid = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 150 })),
    timeline: {
      steps: 2,
      initExOverride: 360,
      sisterActiveMode: 'auto',
      sisterInitGauge: 90, // 225/250: NOT full at step start, reaches 250 after actor 0 normal+EX (+31)!
      initPositions: [1, 1, 5, 5],
      defaultActions: ['EX1', 'EX2', '普攻', '普攻', '普攻'],
    },
  });
  const s1 = tlMid.steps[0];
  // Actor 0 (アナ): 360 + ~64(normal) = 400 -> EX1 (-90 -> 310, still >=300; +10 HD -> 320), Sis reaches 225+31 = 250!
  // Actor 1 (ルヴィネ): 320 + ~64 = 384 -> EX2 (-180 -> 204, crosses 300->299 while Sis is 250/250!)
  assert.ok(
    s1.sisterEvents.some((e) => e.name === 'ルヴィネ'),
    'Sister ルヴィネ fills mid-step (90% -> 100%) and triggers immediately when actor 2 drops EX 300+ -> 299-'
  );
  assert.ok(
    s1.sisterEvents.find((e) => e.name === 'ルヴィネ').text.includes('ATK'),
    'Pure buff Sister event log shows readable active buff summary'
  );
  // Actor 1 (last actor) EX2 triggers ルヴィネ (0/250) -> Unison Attack (+4.5) recharges to 4.5/250 (2%) in the same CT
  assert.equal(s1.sisterGaugesAfter[0], 2, 'Sister ルヴィネ resets to 0 on Actor 1 EX2 and recharges +4.5 (2%) from Unison Attack');

  // Synced skill records must include シスター|ルヴィネ|アクティブ
  const synced = buildSyncedSkillRecords(dbIndex, tlMid, []);
  const ruvSisRec = synced.records.find((r) => r.char === 'シスター' && r.face === 'ルヴィネ' && r.skill === 'アクティブ');
  assert.ok(ruvSisRec && ruvSisRec.uses >= 1, 'Sync to skill table includes triggered Sister ルヴィネ active skill');

  // 2. Non-crossing guard: when EX stays strictly < 300 the entire step, full-gauge Sister ルヴィネ must NOT fire;
  //    meanwhile post-unison EX bonus pushing EX from <300 to >=300 MUST fire Sister ルネア (ex_cross_300_up)!
  const tlUp = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 1,
      initExOverride: 100,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [1, 1, 1, 1],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const stUp = tlUp.steps[0];
  assert.ok(stUp.exAfter >= 300, `4-man normal + unison pushes EX from 100 to >= 300 (got ${stUp.exAfter})`);
  assert.equal(
    stUp.sisterEvents.some((e) => e.name === 'ルヴィネ'),
    false,
    'Sister ルヴィネ does NOT trigger when EX never crossed 300+ -> 299-'
  );
  assert.ok(
    stUp.sisterEvents.some((e) => e.name === 'ルネア'),
    'Sister ルネア (299- -> 300+) triggers when EX crosses upward into >= 300'
  );

  // 3. Arrival pure-buff Sister (アルテ) & enemy-stunned Sister (メルエル【極光】)
  const team2 = {
    name: 'SisterOtherTriggers',
    autoBaseStats: true,
    members: [
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: 'アルテ',
    sister2: 'メルエル【極光】',
  };
  const tlNoStun = simulateTimeline(dbIndex, team2, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, {}, {}, {}, {}],
    timeline: {
      steps: 1,
      initExOverride: 300,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      assumeStunBreak: false,
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.ok(tlNoStun.steps[0].sisterEvents.some((e) => e.name === 'アルテ'), 'Arrival pure-buff Sister アルテ auto-triggers');
  assert.equal(
    tlNoStun.steps[0].sisterEvents.some((e) => e.name === 'メルエル【極光】'),
    false,
    'Stun-triggered Sister メルエル【極光】 does NOT fire when assumeStunBreak=false'
  );

  const tlWithStun = simulateTimeline(dbIndex, team2, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, {}, {}, {}, {}],
    timeline: {
      steps: 1,
      initExOverride: 300,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      assumeStunBreak: true,
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.ok(
    tlWithStun.steps[0].sisterEvents.some((e) => e.name === 'メルエル【極光】'),
    'Stun-triggered Sister メルエル【極光】 auto-triggers when enemy stun breaks'
  );
});

test('Editable initial awake/unique-state gauge (partial warmup, full auto-awake, clamping & slot reorder)', () => {
  const team = {
    name: 'InitAwakeGaugeTest',
    autoBaseStats: true,
    members: [
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },      // ポラリス状態 max 15 (+2 per any EX2)
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // サーヴァント状態 max 5
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };

  // 1. Partial initial gauge: ルヴィネ starts at 13/15 (not yet awake) -> Step 1 EX2 (+2) hits 15/15 and awakens on Step 1 -> Step 2 casts EX2+!
  const tlPartial = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: false, initAwakeGauge: 13 },
      { tier: 'C3', startAwake: false, initAwakeGauge: 2 },
      {},
      {},
      {},
    ],
    timeline: {
      steps: 5,
      initExOverride: 400,
      initPositions: [1, 5],
      defaultActions: ['EX2', 'EX1', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlPartial.steps[0].actions[0].executed, 'EX2', 'At 13/15, Step 1 casts regular EX2 (not EX2+)');
  assert.equal(tlPartial.steps[0].uniqueStateAfter[0].active, true, 'After Step 1 EX2 (+2 -> 15/15), ルヴィネ enters ポラリス状態');
  assert.equal(tlPartial.steps[0].uniqueStateAfter[0].gauge, 15);
  assert.equal(tlPartial.steps[0].uniqueStateAfter[1].gauge, 2, 'メルエル《極光》 preserves partial initial gauge 2/5 before acting');
  assert.equal(
    tlPartial.steps[0].awakeEvents.some((e) => e.slotIdx === 0 && e.stateName === 'ポラリス状態'),
    true,
    'Step 1 logs ポラリス状態 transition event'
  );

  // 2. Full initial gauge (without setting startAwake=true) automatically starts awake & clamps overflow (e.g. 99 -> 15)
  const tlFull = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: false, initAwakeGauge: 99 },
      { tier: 'C3', startAwake: false, initAwakeGauge: 5 },
      {},
      {},
      {},
    ],
    timeline: {
      steps: 5,
      initExOverride: 400,
      initPositions: [1, 1],
      defaultActions: ['EX2', 'EX2（强化）', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlFull.steps[0].actions[0].executed, 'EX2+', 'initAwakeGauge >= maxGauge auto-starts awake and upgrades EX2 -> EX2+');
  assert.equal(tlFull.steps[0].actions[1].executed, 'EX2+（强化）', 'メルエル《極光》 initAwakeGauge=5 auto-starts awake and upgrades EX2（强化） -> EX2+（强化）');

  // 3. moveTeamSlot preserves initAwakeGauge across slot reordering
  const st = createDefaultState();
  st.exLoop.members[0].initAwakeGauge = 11;
  st.exLoop.members[2].initAwakeGauge = 2;
  assert.equal(moveTeamSlot(st, 0, 2), true);
  assert.equal(st.exLoop.members[2].initAwakeGauge, 11, 'moveTeamSlot carries initAwakeGauge to new slot index');
  assert.equal(st.exLoop.members[1].initAwakeGauge, 2);
});

test('Step exTrace records exact chronological EX math matching exBefore -> exAfter with zero discrepancy', () => {
  const team = {
    name: 'ExTraceTest',
    autoBaseStats: true,
    members: [
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: 'ヴィーナス',
    sister2: '',
  };
  const tl = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 50 })),
    timeline: {
      steps: 6,
      initExOverride: 250,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [1, 1, 1, 5],
      defaultActions: ['EX2', 'EX2', '普攻', 'EX1', '普攻'],
    },
  });

  for (const st of tl.steps) {
    assert.ok(Array.isArray(st.exTrace) && st.exTrace.length > 0, `Step ${st.step} has non-empty exTrace`);
    let running = st.exBefore;
    for (const tr of st.exTrace) {
      assert.equal(tr.before, running, `Step ${st.step} trace "${tr.label}" starts from previous running EX ${running}`);
      if (tr.delta > 0) {
        assert.equal(tr.after, Math.min(400, tr.before + tr.delta), `Positive trace capped at 400`);
        assert.equal(tr.overflow, Math.max(0, tr.before + tr.delta - 400), `Overflow recorded accurately`);
      } else if (tr.delta < 0) {
        assert.equal(tr.after, tr.before + tr.delta, `Negative trace subtracts exact cost`);
      }
      running = tr.after;
    }
    assert.equal(running, st.exAfter, `Step ${st.step} final exTrace running EX matches st.exAfter (${st.exAfter})`);
  }

  // Verify Step 1 contains Sister ヴィーナス +100, アナ normal + EX2 cost + HD+10 recovery, ルヴィネ normal + EX2 cost + 星紋吸EX, and 3-man unison +180
  const s1Kinds = tl.steps[0].exTrace.map((t) => t.kind);
  assert.equal(s1Kinds[0], 'sister', 'Pre-action Sister ヴィーナス +100 recorded first');
  assert.ok(s1Kinds.includes('normal') && s1Kinds.includes('cost') && s1Kinds.includes('skill') && s1Kinds.includes('unison'));
  const anaCost = tl.steps[0].exTrace.find((t) => t.kind === 'cost' && t.slotIdx === 0);
  assert.ok(anaCost && anaCost.detail.includes('基200'), 'Cost trace includes formula summary');
  const uniTr = tl.steps[0].exTrace.find((t) => t.kind === 'unison');
  assert.ok(uniTr && uniTr.delta === 180 && uniTr.detail.includes('150%(Sis)'), 'Unison trace includes Sister +50% breakdown');
});

test('Timeline-CT Damage Engine: independent per-effect CT expiration, intra-unison orderPos, Heal Drive 25CT & while-awake EX2+', () => {
  // Setup a realistic 3-unit + Sister ルヴィネ scenario with explicit CT spacing:
  // - Sister ルヴィネ active: slot 1 ATK (15CT), slot 2 CritDmg (10CT) -> fires at Step 1 (T=1CT)
  // - Step 2 at T=12CT (elapsed = 11CT): Sister 10CT CritDmg EXPIRED (0 layers), Sister 15CT ATK STILL ALIVE (rem 4CT)!
  // - Step 3 at T=17CT (elapsed = 16CT): Sister 15CT ATK ALSO EXPIRED (0 layers)!
  const team = {
    name: 'TimelineCtDamageTest',
    autoBaseStats: true,
    members: [
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },       // 光: EX2 ATK(30CT) + Crit(25CT)
      { char: 'ラクシャ', face: '円環の守護天使', tier: 'C3' },        // 雷: EX2 Stun(1CT) + ATK(30CT) + Vuln(20CT)
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 光: サーヴァント状態 ATK+300% + EX2+(20CT)
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },            // 炎: Heal Drive (25CT ATK per heal EX)
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: 'ルヴィネ', // 15CT ATK + 10CT CritDmg on 300->299
    sister2: '',
  };

  const baseState = createDefaultState();
  baseState.teams[0] = team;
  baseState.activeTeamIndex = 0;
  baseState.damage.sourceMode = 'timeline';
  baseState.damage.enemyCount = 5;
  baseState.damage.target = '敌3';
  baseState.damage.autoSisterPassive = true;

  // 1. Test independent per-effect expiration (10CT CritDmg vs 15CT ATK on Sister ルヴィネ, plus 1CT stun bonus on ラクシャ)
  const tlDur = simulateTimeline(dbIndex, team, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 5,
      initExOverride: 400,
      initRush: 120,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [1, 1, 20, 20],
      defaultActions: ['EX2', 'EX2', '普攻', '普攻', '普攻'],
      stepOverrides: {
        1: { leader: 0, actions: { 0: 'EX2', 1: 'EX2' } }, // T=1CT: ルヴィネ(0) + ラクシャ(1), Sister ルヴィネ fires!
        2: { actions: { 0: '普攻', 1: '普攻', 2: '普攻', 3: '普攻' } },
      },
    },
  });
  const s1 = tlDur.steps[0];
  assert.ok(s1.sisterEvents.some((e) => e.name === 'ルヴィネ'), 'Sister ルヴィネ fires on step 1');

  // Evaluate at Step 1 (T=1CT):
  // - Intra-unison orderPos: ルヴィネ (orderPos=0) acts BEFORE ラクシャ (orderPos=1)!
  //   So ルヴィネ does NOT get ラクシャ's EX2 ATK/Vuln on Step 1, whereas ラクシャ DOES get ルヴィネ's EX2 ATK+Crit AND her own 1CT stun bonus!
  const dmgS1 = evaluateTimelineDamage(dbIndex, baseState, tlDur, 1, { includeStepSummaries: true });
  assert.equal(dmgS1.timelineEval.evalStep, 1);
  assert.equal(dmgS1.charResults[0].slot.orderPos, 0, 'ルヴィネ is orderPos 0 (leader)');
  assert.equal(dmgS1.charResults[1].slot.orderPos, 1, 'ラクシャ is orderPos 1');
  // ラクシャ (神族/雷) receives BOTH ルヴィネ EX2 ATK (3*125=375%) + own ラクシャ EX2 ATK (2*75*3=450% or matching count) -> strictly higher skillAtkBuff than ルヴィネ!
  assert.ok(
    dmgS1.charResults[1].skillAtkBuff > dmgS1.charResults[0].skillAtkBuff,
    `orderPos=1 ラクシャ (${dmgS1.charResults[1].skillAtkBuff}%) gets earlier actor ルヴィネ + own buff vs orderPos=0 ルヴィネ (${dmgS1.charResults[0].skillAtkBuff}%)`
  );
  // ラクシャ's 1CT stun bonus (+50%) is active on Step 1
  assert.ok(dmgS1.charResults[1].stunBuff >= 50, `ラクシャ gets her 1CT stun bonus on Step 1 (got ${dmgS1.charResults[1].stunBuff}%)`);
  // On Step 1, Sister ルヴィネ's 15CT ATK AND 10CT CritDmg are both live (remaining 15CT and 10CT)
  const sisAtkS1 = dmgS1.timelineEval.buffEntries.find((b) => b.skillKey === 'シスター|ルヴィネ|アクティブ' && b.type === '加攻');
  const sisCritS1 = dmgS1.timelineEval.buffEntries.find((b) => b.skillKey === 'シスター|ルヴィネ|アクティブ' && b.type === '暴伤');
  assert.equal(sisAtkS1.liveLayers, 1);
  assert.equal(sisAtkS1.minRemCt, 15);
  assert.equal(sisCritS1.liveLayers, 1);
  assert.equal(sisCritS1.minRemCt, 10);

  // Find a later step where elapsed CT is between 10 and 14 (e.g. T=12..14) to verify 10CT CritDmg EXPIRED while 15CT ATK is STILL ALIVE!
  const stepMid = tlDur.steps.find((st) => st.totalCt - s1.totalCt >= 10 && st.totalCt - s1.totalCt < 15);
  assert.ok(stepMid, `Found mid step with 10 <= dt < 15 (steps: ${tlDur.steps.map((s) => s.totalCt).join(',')})`);
  const dmgMid = evaluateTimelineDamage(dbIndex, baseState, tlDur, stepMid.step, { includeStepSummaries: false });
  const sisAtkMid = dmgMid.timelineEval.buffEntries.find((b) => b.skillKey === 'シスター|ルヴィネ|アクティブ' && b.type === '加攻');
  const sisCritMid = dmgMid.timelineEval.buffEntries.find((b) => b.skillKey === 'シスター|ルヴィネ|アクティブ' && b.type === '暴伤');
  assert.equal(sisAtkMid.liveLayers, 1, 'At 10 <= elapsed < 15 CT, Sister ルヴィネ 15CT ATK is STILL alive');
  assert.equal(sisCritMid.liveLayers, 0, 'At 10 <= elapsed < 15 CT, Sister ルヴィネ 10CT CritDmg has EXPIRED');
  assert.equal(sisCritMid.expiredCasts, 1);
  // Also ラクシャ's 1CT stun bonus from Step 1 has expired!
  const rakStunMid = dmgMid.timelineEval.buffEntries.find((b) => b.skillKey === 'ラクシャ|円環の守護天使|EX2' && b.type === '眩晕加算');
  assert.equal(rakStunMid.liveLayers, 0, 'ラクシャ 1CT stun bonus expired after 1 CT');

  // 2. Test while-awake EX2+ retains サーヴァント状態 (+300% ATK) at cast moment even though awake exits after EX2+!
  const tlMeru = simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3', startAwake: true }, { tier: 'C3' }, {}],
    timeline: {
      steps: 5,
      initExOverride: 400,
      initPositions: [5, 5, 1, 5],
      defaultActions: ['普攻', '普攻', 'EX2（强化）', 'EX2', '普攻'],
    },
  });
  // Step 1: メルエル《極光》 casts EX2+（强化） while awake (exits awake after cast) -> must STILL have サーヴァント状態 (+300% ATK) on Step 1!
  const dmgMeru1 = evaluateTimelineDamage(dbIndex, baseState, tlMeru, 1, { includeStepSummaries: false });
  assert.equal(dmgMeru1.charResults[2].slot.activeSkill?.skill, 'EX2+（强化）');
  assert.ok(
    dmgMeru1.timelineEval.buffEntries.some((b) => b.skillKey === 'メルエル《極光》|サーヴァントノヴァ|サーヴァント状態' && b.liveLayers === 1),
    'While-awake サーヴァント状態 (+300% ATK) applies during the EX2+（强化） cast step'
  );
  // Step 2: メルエル《極光》 has exited awake state -> サーヴァント状態 is no longer active!
  const dmgMeru2 = evaluateTimelineDamage(dbIndex, baseState, tlMeru, 2, { includeStepSummaries: false });
  assert.equal(
    dmgMeru2.timelineEval.buffEntries.some((b) => b.skillKey === 'メルエル《極光》|サーヴァントノヴァ|サーヴァント状態' && b.liveLayers > 0),
    false,
    'After EX2+ exits awake state, サーヴァント状態 is no longer active on subsequent steps'
  );

  // 3. Heal Drive 25CT per-cast stack tracked cleanly on Step 2 (when アナ casts EX2 under timeStopReady auto Heal Drive)
  assert.ok(dmgMeru2.healDrive.layers >= 1 && dmgMeru2.healDrive.atkBonus > 0, 'Heal Drive 25CT ATK stack recorded when アナ casts heal EX2');
  assert.ok(
    dmgS1.timelineEval.stepSummaries.length === tlDur.steps.length && dmgS1.timelineEval.axisGrandTotal > 0,
    'Full-axis step summaries computed across all steps'
  );
});

test('All 9 accessory 属性カウント+1 cards, Heal Drive ×1.5 ATK, 15 sub-attr grants, @SELFSUB/@SUBATTR/@OH & live 神属性', () => {
  // 1. All 9 Wiki-verified accessory 属性カウント+1 cards exist in database.json
  assert.equal(ACC_ATTR_COUNT_CARDS.length, 9);
  for (const ck of ACC_ATTR_COUNT_CARDS) {
    assert.ok(dbIndex.cardByKey.has(ck), `ACC_ATTR_COUNT_CARDS entry missing from DB: ${ck}`);
  }

  // 2. ルヴィネ accessory +1 works in EX-loop absorb EX AND Damage (both manual & timeline)
  // Team: アナ(炎/神族/ヒール), ルヴィネ(光/神族/アタック), レイラ(闇/人間/アタック), ラクシャ(雷/神族/スピード), メルエル《極光》(光/神族・魔族/アタック)
  // Main attrs = 4 (炎/光/闇/雷); ルヴィネ accessory adds +1 => 5 distinct attrs even WITHOUT EX1!
  const team4Color = {
    name: 'LuvineAccTest',
    autoBaseStats: false,
    sister1: '',
    sister2: '',
    members: [
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', atk: 6000, hp: 16000, tier: 'C3' },
      { char: 'レイラ', face: '最後のコラプサー', atk: 3100, hp: 12000, tier: 'C3' },
      { char: 'ラクシャ', face: '円環の守護天使', atk: 2500, hp: 14000, tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', atk: 6000, hp: 14000, tier: 'C3' },
    ],
  };

  // EX-loop: ルヴィネ EX2 with 元素の星紋 LV4 absorbs distinctAttrCount * 20 * 20% = 5 * 4 = +20 EX (not +16!)
  const tlLuv = simulateTimeline(dbIndex, team4Color, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 5,
      initExOverride: 400,
      initStarMarkLv: '4',
      initHealDrive: 'on',
      initPositions: [1, 1, 5, 5, 5],
      defaultActions: ['EX2', 'EX2', '普攻', '普攻', '普攻'],
    },
  });
  const st1Luv = tlLuv.steps[0];
  assert.equal(st1Luv.distinctAttrCountAfter, 5, '4 main attrs + ルヴィネ accessory(+1) = 5 distinct attrs in EX loop');
  const luvAct1 = st1Luv.actions.find((a) => a.slotIdx === 1);
  assert.equal(luvAct1.skGain, 20, 'ルヴィネ EX2 星紋吸EX uses 5 attrs (5*20*20% = +20 EX, not +16)');

  // Timeline Damage on Step 1:
  // - ルヴィネ EX2 ATK = 125% * 5 = 625% (with accessory +1!)
  // - アナ EX2 heal = 50% + 10% * 4 (神族/炎: アナ, ルヴィネ, ラクシャ, メルエル) = 90% -> Heal Drive ATK = 90 * 1.5 = +135% (NOT +13.5%!)
  // - Real-game @OH gate: アナ EX2 (炎/神族/@OH) buffs 神族/炎 allies, NOT サチ (闇/魔族)!
  const stLuvState = createDefaultState();
  stLuvState.teams = [team4Color];
  stLuvState.activeTeamIndex = 0;
  stLuvState.damage.autoSisterPassive = false;
  stLuvState.damage.sourceMode = 'timeline';
  stLuvState.exLoop.timeStopReady = true;
  stLuvState.exLoop.timeline.initHealDrive = 'on';

  const tlDmg1 = evaluateTimelineDamage(dbIndex, stLuvState, tlLuv, 1, { includeStepSummaries: false });
  assert.equal(tlDmg1.partyMeta.totalAttrCount, 5, 'Timeline damage counts 4 main + 1 ルヴィネ accessory = 5');
  assert.equal(tlDmg1.partyMeta.attrCountFromAcc, 1);
  const luvAtkEntry = tlDmg1.timelineEval.buffEntries.find((b) => b.skillKey === 'ルヴィネ|新たなる女神の器|EX2' && b.type === '加攻');
  assert.equal(luvAtkEntry.liveContrib, 625, 'ルヴィネ EX2 ATK = 125% × 5 = 625%');
  assert.equal(tlDmg1.healDrive.layers, 1);
  assert.equal(tlDmg1.healDrive.atkBonus, 135, 'アナ EX2 Heal Drive ATK = 90% × 1.5 = +135% (fixed ×10 bug)');
  // Real-game @OH gate check: サチ(slot 2, 闇/魔族) gets ルヴィネ EX2 (625%) + Heal Drive (135%) = 760% (NOT アナ EX2's 炎/神族 buff!)
  // ルヴィネ(slot 1, 光/神族) acts at orderPos=1 and gets アナ EX2(450) + HD(135) + ルヴィネ EX2(625) = 1210!
  assert.equal(tlDmg1.charResults[1].skillAtkBuff, 1210, 'ルヴィネ (神族) gets アナ EX2(450) + HD(135) + ルヴィネ EX2(625) = 1210%');
  assert.equal(tlDmg1.charResults[2].skillAtkBuff, 760, 'サチ (闇/魔族) does NOT receive アナ EX2 炎/神族/@OH buff (gets 625 + 135 = 760%)');

  // 3. Manual mode Heal Drive ×1.5 + full-width ＋ heal parser (マグダレナ EX1) + 舞亜 distinct-attr heal
  const manHdState = createDefaultState();
  manHdState.teams = [
    {
      name: 'ManualHD',
      autoBaseStats: false,
      sister1: '',
      sister2: '',
      members: [
        { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' },
        { char: 'マグダレナ', face: '“境界”を護る者', atk: 2400, hp: 20000, tier: 'C3' },
        { char: '舞亜', face: '聖夜パティシエ', atk: 2400, hp: 20000, tier: 'C3' },
        { char: 'ルヴィネ', face: '新たなる女神の器', atk: 6000, hp: 16000, tier: 'C3' },
        { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', atk: 2600, hp: 12000, tier: 'C3' },
      ],
    },
  ];
  manHdState.activeTeamIndex = 0;
  manHdState.damage.autoSisterPassive = false;
  manHdState.skillRecords = [
    { char: 'アナ', face: '賀正ウェルカム', skill: '賀正状態', uses: 1, target: '自动', overrides: {} },
    { char: 'アナ', face: '賀正ウェルカム', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
    { char: 'マグダレナ', face: '“境界”を護る者', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
    { char: '舞亜', face: '聖夜パティシエ', skill: 'EX2', uses: 1, target: '自动', overrides: {} },
  ];
  const manHdRes = evaluateDamage(dbIndex, manHdState);
  // アナ EX1 grants 炎 sub-attr to ALL HEAL allies (アナ, マグダレナ, 舞亜)!
  assert.equal(manHdRes.partyMeta.slots[0].effectiveSubAttr, '炎');
  assert.equal(manHdRes.partyMeta.slots[1].effectiveSubAttr, '炎');
  assert.equal(manHdRes.partyMeta.slots[2].effectiveSubAttr, '炎');
  // Main attrs: アナ(炎), マグダレナ(光), 舞亜(闇), ルヴィネ(光), ネーゼマイン(闇) => 3 main + 1 ルヴィネ acc = 4 totalAttrCount
  assert.equal(manHdRes.partyMeta.totalAttrCount, 4);
  // Per-cast heals:
  // - アナ EX1: 60 + 12 * 5 (神族/炎: アナ[炎/神], マグダレナ[神/副炎], 舞亜[副炎], ルヴィネ[神], ネーゼマイン《悪戯》[人間・神族]) = 120%
  // - マグダレナ EX1 (full-width ＋!): 60 + 12 * 4 (神族/光: アナ[神], マグダレナ[光/神], ルヴィネ[光/神], ネーゼマイン《悪戯》[神]) = 108%
  // - 舞亜 EX2 (byDistinctAttr): 50 + 9 * 4 (totalAttrCount=4) = 86%
  // Total heal = 314% -> Heal Drive ATK = 314 * 1.5 = 471%
  assert.equal(manHdRes.healDrive.active, true);
  assert.equal(manHdRes.healDrive.totalHeal, 314);
  assert.equal(manHdRes.healDrive.atkBonus, 471);

  // 4. All sub-attribute grants & @SELFSUB / @SUBATTR semantics:
  // (a) リィベル|書を照らす光 EX1 (3x 闇 魔族 -> self 闇 sub-attr) + EX2 (光/@SUBATTR + 光/@SUBATTR/@SELFSUB = 40+20=60% crit dmg to BOTH 光 and 闇 allies!)
  const ribelState = createDefaultState();
  ribelState.teams = [
    {
      name: 'RibelSub',
      autoBaseStats: false,
      sister1: '',
      sister2: '',
      members: [
        { char: 'リィベル', face: '書を照らす光', atk: 5000, hp: 15000, tier: 'C3' }, // 光/魔族
        { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', atk: 3000, hp: 12000, tier: 'C3' }, // 闇/魔族
        { char: 'レイラ', face: '最後のコラプサー', atk: 4000, hp: 13000, tier: 'C3' }, // 闇/魔族
        { char: 'イクシリオン《色欲》', face: '欲望の爆炎魔将', atk: 5000, hp: 14000, tier: 'C3' }, // 闇/魔族 (Wait: let's check attr!)
        { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' }, // 炎/神族
      ],
    },
  ];
  // Ensure slots 1,2,3 are all 闇 魔族
  const darkDemons = dbIndex.db.cards.filter((c) => !c.isSister && c.attribute === '闇' && c.race.includes('魔族')).slice(0, 3);
  assert.ok(darkDemons.length === 3);
  for (let k = 0; k < 3; k++) {
    ribelState.teams[0].members[k + 1] = { char: darkDemons[k].name, face: darkDemons[k].title, atk: 4000, hp: 13000, tier: 'C3' };
  }
  ribelState.activeTeamIndex = 0;
  ribelState.damage.autoSisterPassive = false;
  ribelState.skillRecords = [
    { char: 'リィベル', face: '書を照らす光', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
    { char: 'リィベル', face: '書を照らす光', skill: 'EX2', uses: 1, target: '自动', overrides: {} },
  ];
  const ribelRes = evaluateDamage(dbIndex, ribelState);
  assert.equal(ribelRes.partyMeta.slots[0].effectiveSubAttr, '闇', 'リィベル EX1 grants 闇 sub-attr when 3+ 闇 魔族 in party');
  assert.equal(ribelRes.charResults[0].critPct, 210, 'リィベル (光) gets 150 + 40 + 20 = 210% crit');
  assert.equal(ribelRes.charResults[1].critPct, 210, '闇 ally matches @SUBATTR (same as リィベル sub-attr 闇) + @SELFSUB => 210% crit');
  assert.equal(ribelRes.charResults[4].critPct, 150, '炎 ally gets neither 光 nor 闇 @SUBATTR => 150% crit');

  // (b) レイラ|潮騒のコラプサー EX1 (self 闇 + left-2 光->闇) + EX2 (全/@SELFSUB -> buffs ENTIRE party +50% crit!)
  // & アポロ|プリティドール EX1 (copies left-1 main attr) & ネーゼマイン|逆転ダイスロール EX1 (left/right 炎->水)
  const laylaState = createDefaultState();
  laylaState.teams = [
    {
      name: 'LaylaSub',
      autoBaseStats: false,
      sister1: '',
      sister2: '',
      members: [
        { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', atk: 5000, hp: 14000, tier: 'C3' }, // 光 (left-2 of Layla)
        { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' }, // 炎
        { char: 'レイラ', face: '潮騒のコラプサー', atk: 4000, hp: 14000, tier: 'C3' }, // 光
        { char: 'ネーゼマイン', face: '逆転ダイスロール', atk: 3000, hp: 12000, tier: 'C3' }, // 水
        { char: 'アポロ', face: 'プリティドール', atk: 5000, hp: 15000, tier: 'C3' }, // 水 (left-1 is 水)
      ],
    },
  ];
  laylaState.activeTeamIndex = 0;
  laylaState.damage.autoSisterPassive = false;
  laylaState.skillRecords = [
    { char: 'レイラ', face: '潮騒のコラプサー', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
    { char: 'レイラ', face: '潮騒のコラプサー', skill: 'EX2', uses: 1, target: '自动', overrides: {} },
    { char: 'アポロ', face: 'プリティドール', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
  ];
  const laylaRes = evaluateDamage(dbIndex, laylaState);
  assert.equal(laylaRes.partyMeta.slots[0].effectiveSubAttr, '闇', 'レイラ潮騒 EX1 grants 闇 to left-2 光 ally メルエル');
  assert.equal(laylaRes.partyMeta.slots[2].effectiveSubAttr, '闇', 'レイラ潮騒 EX1 grants 闇 to self');
  assert.equal(laylaRes.partyMeta.slots[4].effectiveSubAttr, '水', 'アポロ EX1 copies left-1 main attr 水 to self');
  // Main attrs: 光, 炎, 水 (3) + sub-attr 闇 (adds 1 new attr => 4!) + アポロ acc (+1 => 5!)
  assert.equal(laylaRes.partyMeta.totalAttrCount, 5, 'New sub-attr 闇 expands distinct attrs 3->4, plus アポロ acc +1 = 5');
  // レイラ EX2 全/@SELFSUB (+50% crit) applies to ENTIRE party including アナ(slot 1, no sub-attr) and アポロ(slot 4)!
  assert.equal(laylaRes.charResults[1].critPct, 200, '全/@SELFSUB applies +50% crit to non-caster ally アナ');
  assert.equal(laylaRes.charResults[4].critPct, 200, '全/@SELFSUB applies +50% crit to アポロ');

  // 5. Live 神属性 (ヴィーナス《神光》) in timeline mode: OFF before awake, ON after 神光状態 (15CT), grants all-element advantage + matches 炎/水 buffs!
  const godTeam = {
    name: 'GodAttrTest',
    autoBaseStats: false,
    sister1: '',
    sister2: '',
    members: [
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', atk: 6000, hp: 15000, tier: 'C3' }, // 光/人間・神族
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' }, // 炎/神族
      { char: 'ネーゼマイン', face: '逆転ダイスロール', atk: 3000, hp: 12000, tier: 'C3' }, // 水
      { char: '', face: '', atk: 0, hp: 0 },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
  };
  const godState = createDefaultState();
  godState.teams = [godTeam];
  godState.activeTeamIndex = 0;
  godState.damage.autoSisterPassive = false;
  godState.damage.slots[0].element = '等倍'; // Set neutral to prove 神属性 forces 有利 150%!

  // Not awake yet -> effectiveGod = false -> elemPct = 100%
  const tlGodOff = simulateTimeline(dbIndex, godTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: false }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: { steps: 5, initExOverride: 400, initPositions: [1, 5, 5], defaultActions: ['EX2', '普攻', '普攻'] },
  });
  const dmgGodOff = evaluateTimelineDamage(dbIndex, godState, tlGodOff, 1, { includeStepSummaries: false });
  assert.equal(dmgGodOff.partyMeta.slots[0].effectiveGod, false, 'Before entering 神光状態, ヴィーナス《神光》 does not have 神属性 yet');
  assert.equal(dmgGodOff.charResults[0].elemPct, 100);

  // Start awake -> 神属性 active (15CT) -> effectiveGod = true -> elemPct = 150% even when element="等倍", AND receives 水-only buffs!
  const tlGodOn = simulateTimeline(dbIndex, godTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: { steps: 5, initExOverride: 400, initPositions: [1, 5, 1], defaultActions: ['EX2', '普攻', 'EX2'] },
  });
  const dmgGodOn = evaluateTimelineDamage(dbIndex, godState, tlGodOn, 1, { includeStepSummaries: false });
  assert.equal(dmgGodOn.partyMeta.slots[0].effectiveGod, true, 'In 神光状態, ヴィーナス《神光》 has live 神属性');
  assert.equal(dmgGodOn.charResults[0].elemPct, 150, '神属性 forces 有利 150% element multiplier even when enemy is 等倍');

  // 6. Annulus EX1 dynamic EX上昇 (distinctAttrCount × 8 incl. accessory +1), Annulus EX2 sub-attr-only pull, Seisha EX2 charge upgrade, and Luvine trace breakdown
  const annTeam = {
    name: 'AnnulusAndSeishaTest',
    autoBaseStats: false,
    sister1: '',
    sister2: '',
    members: [
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' }, // 炎
      { char: 'アニュラス', face: '祝宴の始まり', atk: 4000, hp: 14000, tier: 'C3' }, // 光 (left-1 is 炎)
      { char: 'ルヴィネ', face: '新たなる女神の器', atk: 6000, hp: 16000, tier: 'C3' }, // 光 (accessory +1)
      { char: '聖沙', face: 'サマーエクラエル', atk: 5000, hp: 16000, tier: 'C3' }, // 雷 (accessory +1)
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', atk: 3000, hp: 12000, tier: 'C3' }, // 闇
    ],
  };
  // Main attrs: 炎/光/雷/闇 (4) + ルヴィネ acc (+1) + 聖沙 acc (+1) = 6!
  const tlAnn = simulateTimeline(dbIndex, annTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: { steps: 6, initExOverride: 400, initPositions: [5, 1, 1, 5, 5], defaultActions: ['普攻', 'EX1', 'EX2', '普攻', '普攻'] },
  });
  assert.equal(tlAnn.attrCountInfo.accBonus, 2, 'Timeline attrCountInfo reports 2 accessory +1 cards (ルヴィネ + 聖沙)');
  assert.equal(tlAnn.attrCountInfo.finalDistinctAttr, 6, 'Timeline reaches 6/6 distinct attributes');
  const luvTrace = (tlAnn.steps[0].exTrace || []).find((t) => t.label.includes('ルヴィネ') && t.kind === 'skill');
  assert.ok(luvTrace && luvTrace.detail.includes('6异属,含饰品+2'), `Luvine EX trace details accessory bonus (got ${luvTrace?.detail})`);

  const seishaState = createDefaultState();
  seishaState.teams = [annTeam];
  seishaState.activeTeamIndex = 0;
  seishaState.damage.autoSisterPassive = false;
  seishaState.damage.slots[3].charge = '有';
  seishaState.skillRecords = [{ char: '聖沙', face: 'サマーエクラエル', skill: 'EX2', uses: 1, target: '自动', overrides: {} }];
  const seishaRes = evaluateDamage(dbIndex, seishaState);
  // Charged 聖沙 EX2: 137.5% × 6 = 825% ATK!
  assert.equal(seishaRes.evaluatedRecords[0].slots[0].contrib, 825, 'Charged 聖沙 EX2 upgrades 125% -> 137.5% × 6 = 825%');

  // 7. メルエル《極光》 天啓 defaults to LV10 in timeline, synced skills, and manual damage (incl. EX1 50% ATK & no double-count when manually overridden)
  const meruDefaultTeam = {
    name: 'MeruelDefaultLv10Test',
    autoBaseStats: false,
    sister1: '',
    sister2: '',
    members: [
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', atk: 6000, hp: 14000, tier: 'C3' }, // 光/神族・魔族
      { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' }, // 炎/神族
      { char: 'ルヴィネ', face: '新たなる女神の器', atk: 6000, hp: 16000, tier: 'C3' }, // 光/神族
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', atk: 3000, hp: 12000, tier: 'C3' }, // 闇/人間・神族
      { char: 'ラクシャ', face: '円環の守護天使', atk: 5000, hp: 14000, tier: 'C3' }, // 雷/神族
    ],
  };
  const tlMeruDef = simulateTimeline(dbIndex, meruDefaultTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: { steps: 4, initExOverride: 400, initPositions: [1, 5, 5, 5, 5], defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlMeruDef.awakeStateSnapshot.enlightenment.lv, 10, 'Timeline defaults メルエル《極光》 天啓 to LV10');
  assert.equal(tlMeruDef.steps[0].extraStates.enlightenmentLv, 10, 'Step #1 immediately has 天啓LV10');

  const meruSt = createDefaultState();
  meruSt.teams = [meruDefaultTeam];
  meruSt.activeTeamIndex = 0;
  meruSt.damage.autoSisterPassive = false;
  meruSt.damage.slots[0].enchantType = '无';
  meruSt.damage.slots[0].enchantVal = 0;
  const tlMeruDmg = evaluateTimelineDamage(dbIndex, meruSt, tlMeruDef, 1, { includeStepSummaries: false });
  // Base stun 200% + 天啓LV10 50% = 250%
  assert.equal(tlMeruDmg.charResults[0].stunPct, 250, 'Timeline damage applies 天啓LV10 (+50% stun dmg => 250%)');
  // メルエル EX1 with 天啓LV10 (>=5): 50% × 5 (all 5 are 神族/魔族) = +250% ATK!
  const meruEx1Entry = tlMeruDmg.timelineEval.buffEntries.find((e) => e.sourceLabel === 'メルエル《極光》 EX1' && e.type === '加攻');
  assert.equal(meruEx1Entry?.liveContrib, 250, 'Timeline メルエル EX1 uses 50%×5=250% ATK at 天啓LV10');

  // Manual mode without explicit 天啓 record -> auto applies 天啓LV10 (+50% stun) & EX1 50%×5=250% ATK
  meruSt.skillRecords = [{ char: 'メルエル《極光》', face: 'サーヴァントノヴァ', skill: 'EX1', uses: 1, target: '自动', overrides: {} }];
  const manMeruAuto = evaluateDamage(dbIndex, meruSt);
  assert.equal(manMeruAuto.autoEnlightenment?.lv, 10, 'Manual mode auto-applies 天啓LV10');
  assert.equal(manMeruAuto.charResults[0].stunPct, 250, 'Manual mode applies 天啓LV10 (+50% stun => 250%)');
  assert.equal(manMeruAuto.evaluatedRecords[0].slots[0].contrib, 250, 'Manual mode メルエル EX1 uses 50%×5=250% ATK at default 天啓LV10');

  // Manual mode with explicit 天啓LV3 -> overrides default LV10 (no double-count: stun=215%, EX1=30%×5=150%)
  meruSt.skillRecords.push({ char: 'メルエル《極光》', face: 'サーヴァントノヴァ', skill: '天啓LV3', uses: 1, target: '自动', overrides: {} });
  const manMeruOvr = evaluateDamage(dbIndex, meruSt);
  assert.equal(manMeruOvr.autoEnlightenment, null, 'Manual 天啓LV3 suppresses auto 天啓LV10 (no double-count)');
  assert.equal(manMeruOvr.charResults[0].stunPct, 215, 'Manual 天啓LV3 yields 200+15=215% stun dmg');
  assert.equal(manMeruOvr.evaluatedRecords[0].slots[0].contrib, 150, 'Manual 天啓LV3 (<5) keeps EX1 at 30%×5=150% ATK');
});

test('v3.1.0 comprehensive skill audit regression: rightmost EX1, Ixion Lust attack types, Iroha professions, OH/FOH tiers, RUSH>=30 EX1, Sisters & EX-loop gaps', () => {
  // 1. Rightmost-ally EX1 target fix (e.g. ヨミ|巫女狐の嫁入り EX1 must ONLY buff rightmost slot, not whole party!)
  const rmState = createDefaultState();
  rmState.teams = [
    {
      name: 'RightmostAndRushTest',
      autoBaseStats: false,
      sister1: '',
      sister2: '',
      members: [
        { char: 'ヨミ', face: '巫女狐の嫁入り', atk: 3000, hp: 14000, tier: 'C3' }, // pos 1
        { char: 'マハムート', face: '降誕の聖夜竜', atk: 4000, hp: 15000, tier: 'C3' }, // pos 2 (雷)
        { char: 'イクシリオン', face: '想贈エクスタシー', atk: 4000, hp: 14000, tier: 'C3' }, // pos 3
        { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' }, // pos 4
        { char: 'ルヴィネ', face: '新たなる女神の器', atk: 6000, hp: 16000, tier: 'C3' }, // pos 5 (rightmost!)
      ],
    },
  ];
  rmState.activeTeamIndex = 0;
  rmState.damage.autoSisterPassive = false;
  rmState.damage.slots.forEach((s) => { s.rush = 50; });
  rmState.skillRecords = [
    { char: 'ヨミ', face: '巫女狐の嫁入り', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
    { char: 'イクシリオン', face: '想贈エクスタシー', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
    { char: 'マハムート', face: '降誕の聖夜竜', skill: 'EX1', uses: 1, target: '自动', overrides: {} },
  ];
  const rmRes = evaluateDamage(dbIndex, rmState);
  // ヨミ EX1 buffs ONLY pos 5 (ルヴィネ: 75 + min(150, floor(3000/200)*12=180)=225% ATK); pos 1 & pos 2 must get 0 from ヨミ!
  assert.equal(rmRes.charResults[0].atkMult, 1, 'ヨミ EX1 does NOT leak to slot 0');
  assert.equal(rmRes.charResults[4].atkMult, 3.25, 'ヨミ EX1 applies 75+150=225% ATK strictly to rightmost slot 4 (ルヴィネ)');
  // イクシリオン|想贈エクスタシー EX1 buffs ONLY self (slot 2: 45×5=225% ATK)
  assert.equal(rmRes.charResults[2].atkMult, 3.25, 'イクシリオン 想贈エクスタシー EX1 buffs self +225% ATK only');
  assert.equal(rmRes.charResults[3].atkMult, 1, 'イクシリオン 想贈エクスタシー EX1 does NOT leak to slot 3');
  // マハムート EX1 at RUSH 50 (>=30): upgrades 8% -> 10% × 雷数(1) = 10%
  assert.equal(rmRes.evaluatedRecords[2].slots[0].value, 10, 'マハムート EX1 upgrades 8% -> 10% at RUSH>=30');

  // 2. イクシリオン《色欲》 EX2: checks distinctAttackTypes (1..3) instead of 魔族/闇 or hardcoded 5!
  const ixState = createDefaultState();
  ixState.teams = [
    {
      name: 'IxionAttackTypesTest',
      autoBaseStats: false,
      sister1: '',
      sister2: '',
      members: [
        { char: 'イクシリオン《色欲》', face: '営みを愛する魔将', atk: 5000, hp: 14000, tier: 'C3' }, // 闇/斬撃
        { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', atk: 3000, hp: 12000, tier: 'C3' }, // 闇/魔法
        { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' }, // 炎/魔法
        { char: '', face: '', atk: 0, hp: 0 },
        { char: '', face: '', atk: 0, hp: 0 },
      ],
    },
  ];
  ixState.activeTeamIndex = 0;
  ixState.damage.autoSisterPassive = false;
  ixState.skillRecords = [{ char: 'イクシリオン《色欲》', face: '営みを愛する魔将', skill: 'EX2', uses: 1, target: '自动', overrides: {} }];
  // Only 2 distinct attack types (斬撃 + 魔法) -> slot 2 暴伤 gated to 0, slot 3 加攻 uses 125%×2=250% (NOT 625%!)
  const ixRes2 = evaluateDamage(dbIndex, ixState);
  assert.equal(ixRes2.partyMeta.distinctAttackTypes, 2);
  assert.equal(ixRes2.evaluatedRecords[0].slots[1].contrib, 0, 'Ixion Lust EX2 crit dmg gated off when distinctAttackTypes=2');
  assert.equal(ixRes2.evaluatedRecords[0].slots[2].contrib, 250, 'Ixion Lust EX2 slot 3 ATK scales by distinctAttackTypes=2 (125×2=250%)');
  // Add a 魔法 member (ルヴィネ) -> 3 distinct attack types (斬撃+打撃+魔法) -> slot 2 暴伤 active, slot 3 加攻 = 125%×3=375%
  ixState.teams[0].members[3] = { char: 'ルヴィネ', face: '新たなる女神の器', atk: 6000, hp: 16000, tier: 'C3' }; // 光/魔法
  const ixRes3 = evaluateDamage(dbIndex, ixState);
  assert.equal(ixRes3.partyMeta.distinctAttackTypes, 3);
  assert.equal(ixRes3.evaluatedRecords[0].slots[1].contrib, 24, 'Ixion Lust EX2 crit dmg activates at distinctAttackTypes=3 (12%×2闇=24%)');
  assert.equal(ixRes3.evaluatedRecords[0].slots[2].contrib, 375, 'Ixion Lust EX2 slot 3 ATK scales by distinctAttackTypes=3 (125×3=375%)');

  // 3. いろは|Magica2026 EX2 (distinctProfessions) & OH/FOH tiered vuln (せつな|桜花・紫桜忍軍 EX2) & Dynamic Sisters (アナ【新春】, 蘭美【Xmas】)
  const miscState = createDefaultState();
  miscState.teams = [
    {
      name: 'IrohaOhSisterTest',
      autoBaseStats: false,
      sister1: 'アナ【新春】',
      sister2: '蘭美【Xmas】',
      members: [
        { char: 'いろは', face: 'Magica2026', atk: 5000, hp: 14000, tier: 'C3' }, // 炎/人間/アタック
        { char: 'せつな', face: '桜花・紫桜忍軍', atk: 5000, hp: 14000, tier: 'C3' }, // 雷/魔族/スピード
        { char: 'アナ', face: '賀正ウェルカム', atk: 2400, hp: 38000, tier: 'C3' }, // 炎/神族/ヒール
        { char: '', face: '', atk: 0, hp: 0 },
        { char: '', face: '', atk: 0, hp: 0 },
      ],
    },
  ];
  miscState.activeTeamIndex = 0;
  miscState.damage.autoSisterPassive = false;
  miscState.damage.slots.forEach((s, i) => { s.acting = i < 3 ? '是' : '否'; s.overheal = 200; });
  miscState.skillRecords = [
    { char: 'いろは', face: 'Magica2026', skill: 'EX2', uses: 1, target: '自动', overrides: {} },
    { char: 'せつな', face: '桜花・紫桜忍軍', skill: 'EX2', uses: 1, target: '自动', overrides: {} },
    { char: 'シスター', face: 'アナ【新春】', skill: 'アクティブ', uses: 1, target: '自动', overrides: {} },
    { char: 'シスター', face: '蘭美【Xmas】', skill: 'アクティブ', uses: 1, target: '自动', overrides: {} },
  ];
  const miscRes = evaluateDamage(dbIndex, miscState);
  assert.equal(miscRes.evaluatedRecords[0].slots[1].contrib, 225, 'いろは EX2 slot 2 scales by distinctProfessions=3 (75%×3=225%)');
  assert.equal(miscRes.evaluatedRecords[0].slots[2].contrib, 42, 'いろは EX2 slot 3 scales by distinctProfessions=3 (14%×3=42%)');
  assert.equal(miscRes.evaluatedRecords[1].slots[0].value, 16, 'せつな EX2 upgrades 8% -> 16% at FOH (overheal=200)');
  assert.equal(miscRes.evaluatedRecords[2].slots[0].contrib, 150, 'Sister アナ【新春】 active computes 100%+1ヒール×50%=150%');
  assert.equal(miscRes.evaluatedRecords[3].slots[0].contrib, 100, 'Sister 蘭美【Xmas】 active slot 1 triggers at 3-unison (+100%)');
  assert.equal(miscRes.evaluatedRecords[3].slots[1].contrib, 0, 'Sister 蘭美【Xmas】 active slot 2 gated off at 3-unison (needs 4)');

  // 4. EX-loop audit fixes: マトイ《纏雷》 EX1 (right-1 +4 notes + charge), マリオン《葬礼》 EX2 (ネビュラ×16 EX absorb), ウィステリア《怠惰》 EX1 (-30 EX上昇)
  const loopAuditTeam = {
    name: 'LoopAuditBatch',
    autoBaseStats: false,
    sister1: '',
    sister2: '',
    members: [
      { char: 'マトイ《纏雷》', face: '絶対普遍の守り手', atk: 4000, hp: 14000, tier: 'C3' },
      { char: 'マリオン《葬礼》', face: '魔女を狩る魔女', atk: 4000, hp: 14000, tier: 'C3' }, // ネビュラ
      { char: 'ウィステリア《怠惰》', face: '闇を支配せし魔将', atk: 4000, hp: 14000, tier: 'C3' },
      { char: 'ベアトリス', face: 'ヴァンプキャット', atk: 4000, hp: 14000, tier: 'C3' },
      { char: '', face: '', atk: 0, hp: 0 },
    ],
  };
  const tlAudit = simulateTimeline(dbIndex, loopAuditTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: { steps: 4, initExOverride: 400, initPositions: [1, 8, 1, 1, 5], defaultActions: ['EX1', 'EX2', 'EX1', 'EX1', '普攻'] },
  });
  // Step 1: マトイ EX1 pulls right-1 ally マリオン (8 -> 4, minus 1CT step advance => 3) AND grants charge!
  assert.equal(tlAudit.steps[0].posAfter[1], 3, 'マトイ《纏雷》 EX1 纏雷の恩寵 pulls right-1 ally マリオン 8CT -> 7CT(after dt=1) -> 3CT');
  // マリオン casts EX2 on her turn -> wasCharged=true & 葬礼の呪縛 absorbs ネビュラ(1)×16 = +16 EX!
  const marionStep = tlAudit.steps.find((s) => (s.actions || []).some((a) => a.slotIdx === 1 && a.executed === 'EX2'));
  assert.ok(marionStep, 'マリオン reaches ACT bar and casts EX2');
  const marionAct = marionStep.actions.find((a) => a.slotIdx === 1);
  assert.equal(marionAct.wasCharged, true, 'マトイ《纏雷》 EX1 纏雷の恩寵 grants charge to right-1 ally マリオン');
  assert.equal(marionAct.skGain, 16, 'マリオン《葬礼》 EX2 葬礼の呪縛 recovers ネビュラ(1)×16 = +16 EX');
});

test('Per-card global enchant memory (cardEnchants) & 5-profession GOD defaults: cross-team sync, zero cross-slot leak, char switch hydration & legacy migration', () => {
  // 0. Verify all 5 profession GOD-max defaults
  const defAtk = getDefaultEnchantsForProfession('アタック');
  assert.equal(defAtk.enchantType, '眩晕');
  assert.deepEqual(defAtk.normalEnchants.map((s) => s.type), ['ATK', 'HP', '普攻RUSH']);
  const defSpd = getDefaultEnchantsForProfession('スピード');
  assert.equal(defSpd.enchantType, '克制');
  assert.deepEqual(defSpd.normalEnchants.map((s) => s.type), ['ATK', 'HP', '普攻RUSH']);
  const defSup = getDefaultEnchantsForProfession('サポート');
  assert.equal(defSup.enchantType, 'EX减费');
  assert.deepEqual(defSup.normalEnchants.map((s) => s.type), ['ATK', 'HP', '普攻RUSH']);
  const defHeal = getDefaultEnchantsForProfession('ヒール');
  assert.equal(defHeal.enchantType, '超HP');
  assert.deepEqual(defHeal.normalEnchants.map((s) => s.type), ['HP', 'ATK', '普攻RUSH']);
  const defDef = getDefaultEnchantsForProfession('ディフェンス');
  assert.equal(defDef.enchantType, '克制');
  assert.deepEqual(defDef.normalEnchants.map((s) => s.type), ['ATK', 'HP', '普攻RUSH']);

  // 1. Default state: each character receives its own profession GOD defaults (zero cross-slot leak)
  const st = createSeededTestState();
  assert.equal(st.teams[0].members[4].enchantType, '眩晕', 'Team 1 slot 5 (ルヴィネ ATK) gets ATK default 眩晕 50');
  assert.equal(st.teams[2].members[2].enchantType, '眩晕', 'Team 3 slot 3 (ルヴィネ ATK) gets ATK default 眩晕 50');
  assert.equal(st.teams[1].members[4].enchantType, '眩晕', 'Team 2 slot 5 (メルエル ATK) gets ATK default 眩晕 50');
  assert.equal(st.teams[0].members[2].enchantType, '超HP', 'Team 1 slot 3 (ロロット HEAL) gets HEAL default 超HP 20% (no ATK 眩晕 leak)');
  assert.equal(st.teams[1].members[1].enchantType, '克制', 'Team 2 slot 2 (フィオナ SPD) gets SPD default 克制 35%');
  assert.equal(st.teams[1].members[2].enchantType, 'EX减费', 'Team 2 slot 3 (コハルコ SUP) gets SUP default EX减费 10 (no ATK 眩晕 leak)');
  assert.equal(st.teams[3].members[2].enchantType, '无', 'Team 4 empty slot 3 stays 无');

  // Verify damageEngine sees exact profession defaults on Team 2 (incl. SUP EX减费 & HEAL 34% HP)
  st.activeTeamIndex = 1;
  const dmgT2 = evaluateDamage(dbIndex, st);
  assert.equal(dmgT2.partyMeta.slots[1].effectiveOverEnchant, '克制', 'Team 2 フィオナ SPD has 克制');
  assert.equal(dmgT2.partyMeta.slots[2].effectiveOverEnchant, 'EX减费', 'Team 2 コハルコ SUP has EX减费');
  assert.equal(dmgT2.partyMeta.slots[4].effectiveOverEnchant, '眩晕', 'Team 2 メルエル ATK has 眩晕');

  // 2. Editing ルヴィネ in Team 1 automatically updates Team 3 & EX-Loop & Damage with zero manual re-entry
  setCardEnchants(st, 'ルヴィネ', '新たなる女神の器', {
    enchantType: '暴伤',
    enchantVal: 50,
    normalEnchants: [
      { type: '初期EX', val: 28 },
      { type: 'ATK', val: 14 },
      { type: '无', val: 0 },
    ],
  });
  assert.equal(st.teams[0].members[4].enchantType, '暴伤', 'Team 1 ルヴィネ updated to 暴伤');
  assert.equal(st.teams[2].members[2].enchantType, '暴伤', 'Team 3 ルヴィネ auto-synced to 暴伤');
  assert.equal(st.teams[2].members[2].normalEnchants[0].type, '初期EX', 'Team 3 ルヴィネ auto-synced normal enchant 初期EX');
  assert.equal(st.teams[2].members[2].normalEnchants[0].val, 28, 'Team 3 ルヴィネ auto-synced normal enchant value 28');
  assert.equal(st.teams[1].members[2].enchantType, 'EX减费', 'Team 2 コハルコ unaffected by ルヴィネ edit');

  st.activeTeamIndex = 2;
  const dmgT3 = evaluateDamage(dbIndex, st);
  assert.equal(dmgT3.partyMeta.slots[2].effectiveOverEnchant, '暴伤', 'Team 3 Damage engine reflects synced 暴伤');
  assert.equal(dmgT3.partyMeta.slots[2].enchantExInit, 28, 'Team 3 Damage engine reflects synced 初期EX +28');
  const loopM3 = buildLoopMembers(dbIndex, st.teams[2], st.exLoop, dmgT3);
  assert.equal(loopM3[2].enchantExInit, 28, 'Team 3 EX-Loop engine reflects synced 初期EX +28');

  // 3. Placing ルヴィネ into Team 4 hydrates her custom enchants; switching to DEF ソフィア fills DEF defaults (克制+ATK+HP+RUSH) without losing ルヴィネ memory
  const t4m0 = st.teams[3].members[0];
  t4m0.char = 'ルヴィネ';
  t4m0.face = '新たなる女神の器';
  hydrateMemberEnchantsFromCard(st, t4m0, dbIndex.cardByKey.get('ルヴィネ|新たなる女神の器'));
  assert.equal(t4m0.enchantType, '暴伤', 'Team 4 newly added ルヴィネ auto-loads saved 暴伤');
  assert.equal(t4m0.normalEnchants[0].type, '初期EX', 'Team 4 newly added ルヴィネ auto-loads saved 初期EX');

  t4m0.char = 'ソフィア';
  t4m0.face = '氷刃の妖精';
  hydrateMemberEnchantsFromCard(st, t4m0, dbIndex.cardByKey.get('ソフィア|氷刃の妖精'));
  assert.equal(t4m0.enchantType, '克制', 'Switching slot to unconfigured DEF ソフィア fills DEF default 克制 35%');
  assert.deepEqual(t4m0.normalEnchants.map((s) => s.type), ['ATK', 'HP', '普攻RUSH'], 'DEF ソフィア fills ATK/HP/普攻RUSH');
  assert.equal(st.cardEnchants['ルヴィネ|新たなる女神の器']?.enchantType, '暴伤', 'Old card ルヴィネ keeps its saved memory in cardEnchants');

  // 4. Explicitly clearing ルヴィネ to 无 persists across ALL teams (does NOT snap back to profession default!), and resetCardEnchantsToDefault restores ATK default
  setCardEnchants(st, 'ルヴィネ', '新たなる女神の器', {
    enchantType: '无',
    enchantVal: 0,
    normalEnchants: createEmptyNormalEnchants(),
  });
  assert.equal(st.teams[0].members[4].enchantType, '无', 'Clearing ルヴィネ clears Team 1');
  assert.equal(st.teams[2].members[2].enchantType, '无', 'Clearing ルヴィネ clears Team 3');
  assert.equal(st.cardEnchants['ルヴィネ|新たなる女神の器']?.enchantType, '无', 'Explicit 无 clear persisted in cardEnchants');
  resetCardEnchantsToDefault(st, 'ルヴィネ', '新たなる女神の器', 'アタック');
  assert.equal(st.teams[0].members[4].enchantType, '眩晕', 'Resetting ルヴィネ restores ATK default 眩晕 across Team 1');
  assert.equal(st.teams[2].members[2].enchantType, '眩晕', 'Resetting ルヴィネ restores ATK default 眩晕 across Team 3');
  assert.equal(st.cardEnchants['ルヴィネ|新たなる女神の器'], undefined, 'Resetting deletes custom override key');

  // 5. Legacy pre-enchantDefaultVersion=2 backup upgrades bare 眩晕 seed -> full ATK defaults while preserving user custom overrides (e.g. 初期EX)
  const legacyV3 = createSeededTestState();
  delete legacyV3.cardEnchants;
  delete legacyV3.enchantDefaultVersion;
  legacyV3.demoTeamsClearedVersion = 2;
  legacyV3.activeTeamIndex = 2;
  legacyV3.teams[2].members[2].enchantType = '无';
  legacyV3.teams[2].members[2].enchantVal = 0;
  legacyV3.teams[2].members[2].normalEnchants = createEmptyNormalEnchants();
  legacyV3.damage.slots[2].enchantType = '暴伤';
  legacyV3.damage.slots[2].enchantVal = 50;
  legacyV3.teams[0].members[4].enchantType = '无';
  legacyV3.teams[0].members[4].normalEnchants = [{ type: '初期EX', val: 28 }, { type: '无', val: 0 }, { type: '无', val: 0 }];
  const imported = importBackupJson(JSON.stringify({ format: 'kurusta-web-v3', state: legacyV3 }), createDefaultState());
  upgradeLegacyCardEnchants(imported.state, dbIndex);
  assert.equal(imported.ok, true);
  assert.equal(imported.state.enchantDefaultVersion, 3);
  assert.equal(imported.state.cardEnchants['ルヴィネ|新たなる女神の器']?.enchantType, '暴伤', 'Migration preserves custom active team 暴伤');
  assert.equal(imported.state.cardEnchants['ルヴィネ|新たなる女神の器']?.normalEnchants[0].type, '初期EX', 'Migration merges custom normalEnchants from other team');
  assert.equal(imported.state.teams[0].members[4].enchantType, '暴伤', 'Migrated 暴伤 synced to Team 1 ルヴィネ');
  assert.equal(imported.state.teams[2].members[2].normalEnchants[0].type, '初期EX', 'Migrated 初期EX synced to Team 3 ルヴィネ');
  assert.equal(imported.state.teams[1].members[2].enchantType, 'EX减费', 'Unconfigured Team 2 コハルコ receives SUP default EX减费 (zero leak)');
  assert.equal(imported.state.damage.slots[2].enchantType, '无', 'Legacy damage.slots enchant cleared after migration');

  // 6. Legacy v2 cardEnchants with partial/empty entries for non-demo cards (e.g. ラクシャ / ジュリエッテ / ソフィア) auto-backfill full profession defaults,
  // and ALL 302 character cards in database.json receive valid profession defaults
  const v2Partial = createSeededTestState();
  v2Partial.enchantDefaultVersion = 2;
  v2Partial.cardEnchants = {
    'ラクシャ|円環の守護天使': { enchantType: '克制', enchantVal: 35, normalEnchants: createEmptyNormalEnchants() }, // SPD missing normal 3 slots
    'ソフィア|氷刃の妖精': { enchantType: '无', enchantVal: 0, normalEnchants: [{ type: '初期EX', val: 28 }, { type: '无', val: 0 }, { type: '无', val: 0 }] }, // DEF missing over-enchant
    'アナ|賀正ウェルカム': { enchantType: '无', enchantVal: 0, normalEnchants: createEmptyNormalEnchants() }, // HEAL legacy empty
  };
  v2Partial.teams[3].members[0].char = 'ラクシャ';
  v2Partial.teams[3].members[0].face = '円環の守護天使';
  v2Partial.teams[3].members[1].char = 'ソフィア';
  v2Partial.teams[3].members[1].face = '氷刃の妖精';
  upgradeLegacyCardEnchants(v2Partial, dbIndex);
  assert.equal(v2Partial.enchantDefaultVersion, 3);
  assert.equal(v2Partial.teams[3].members[0].enchantType, '克制');
  assert.deepEqual(v2Partial.teams[3].members[0].normalEnchants.map((s) => s.type), ['ATK', 'HP', '普攻RUSH'], 'Legacy partial SPD ラクシャ backfilled normal 3 slots');
  assert.equal(v2Partial.teams[3].members[1].enchantType, '克制', 'Legacy DEF ソフィア backfilled over-enchant 克制');
  assert.equal(v2Partial.teams[3].members[1].normalEnchants[0].type, '初期EX', 'Legacy DEF ソフィア kept custom 初期EX');
  assert.equal(v2Partial.teams[2].members[1].enchantType, '超HP', 'Legacy empty HEAL アナ upgraded to 超HP');

  const allCharCards = db.cards.filter((c) => !c.isSister);
  const freshSt = createDefaultState();
  for (const c of allCharCards) {
    const slot = { char: c.name, face: c.title };
    hydrateMemberEnchantsFromCard(freshSt, slot, c);
    assert.ok(slot.enchantType && slot.enchantType !== '无', `${c.key} (${c.profession}) must have default over-enchant`);
    assert.ok(slot.normalEnchants.every((s) => s.type && s.type !== '无'), `${c.key} (${c.profession}) must have 3 default normal enchants`);
  }
  resetAllCardEnchantsToDefault(v2Partial, dbIndex);
  assert.equal(v2Partial.teams[3].members[1].normalEnchants[0].type, 'ATK', 'resetAllCardEnchantsToDefault restores DEF ソフィア to ATK/HP/普攻RUSH');
});

test('Standard Weapon (648 ATK + 30 EX上昇) + Armor (2073 HP + 30 EX上昇) + 307/307 Wiki Unique Accessories integration', () => {
  assert.equal(DEFAULT_WEAPON_STATS.atk, 648);
  assert.equal(DEFAULT_WEAPON_STATS.exUp, 30);
  assert.equal(DEFAULT_ARMOR_STATS.hp, 2073);
  assert.equal(DEFAULT_ARMOR_STATS.exUp, 30);

  // 1. All 307 character cards in database.json carry Wiki Lv60 MAX accessory data
  const charCards = db.cards.filter((c) => !c.isSister);
  assert.equal(charCards.length, 307);
  const missingAcc = charCards.filter((c) => !c.accessory || !c.accessory.name);
  assert.equal(missingAcc.length, 0, `All 307 cards must have Wiki accessory data (missing: ${missingAcc.map((c) => c.key).join(', ')})`);

  // 2. Spot-check key Wiki Lv60 accessories & combined standard weapon + armor + accessory totals
  const stdTeam = { useStandardEquip: true };
  const luvCard = dbIndex.cardByKey.get('ルヴィネ|新たなる女神の器');
  const anaCard = dbIndex.cardByKey.get('アナ|賀正ウェルカム');
  const nezCard = dbIndex.cardByKey.get('ネーゼマイン《悪戯》|アビストリガー');
  const rioCard = dbIndex.cardByKey.get('梨緒|霹靂の射手');
  const sofCard = dbIndex.cardByKey.get('ソフィア|氷刃の妖精');
  const wisCard = dbIndex.cardByKey.get('ウィステリア《怠惰》|闇を支配せし魔将');

  const luvEq = resolveMemberEquipment(luvCard, { equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '' }, {}, stdTeam);
  assert.equal(luvCard.accessory.level, 60, 'Accessory level is Lv60 awakened');
  assert.equal(luvEq.equipAtk, 648 + 846, 'ルヴィネ default equipAtk = 648(weapon) + 846(Lv60 acc) = 1494');
  assert.equal(luvEq.equipHp, 2073, 'ルヴィネ default equipHp = 2073(armor)');
  assert.equal(luvEq.equipExInit, 0);
  assert.equal(luvEq.equipExUp, 60, 'ルヴィネ default equipExUp = 30(weapon) + 30(armor) = 60');

  const anaEq = resolveMemberEquipment(anaCard, { equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '' }, {}, stdTeam);
  assert.equal(anaEq.equipAtk, 648);
  assert.equal(anaEq.equipHp, 2073);
  assert.equal(anaEq.equipExUp, 95, 'アナ default equipExUp = 30 + 30 + 35(Lv60 acc) = 95');
  assert.equal(anaEq.equipFirstCtDelta, -7, 'アナ accessory grants 初回行動CT-7');

  const nezEq = resolveMemberEquipment(nezCard, { equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '' }, {}, stdTeam);
  assert.equal(nezEq.equipExUp, 118, 'ネーゼマイン《悪戯》 default equipExUp = 30 + 30 + 58(Lv60 acc) = 118');

  const rioEq = resolveMemberEquipment(rioCard, { equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '' }, {}, stdTeam);
  assert.equal(rioEq.equipExInit, 116, '梨緒 default equipExInit = 116(Lv60 acc)');
  assert.equal(rioEq.equipExUp, 60);

  const sofEq = resolveMemberEquipment(sofCard, { equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '' }, {}, stdTeam);
  assert.equal(sofEq.equipHp, 2073 + 2436, 'ソフィア default equipHp = 2073(armor) + 2436(Lv60 acc) = 4509');
  assert.equal(sofEq.equipCtDelta, -2, 'ソフィア accessory grants permanent 行動CT-2');

  const wisEq = resolveMemberEquipment(wisCard, { equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '' }, {}, stdTeam);
  assert.equal(wisEq.equipAtk, 648 + 508, 'ウィステリア《怠惰》 Lv60 acc ATK=508 -> 1156');
  assert.equal(wisEq.accCrit, 16.8, 'ウィステリア《怠惰》 Lv60 acc Crit=16.8%');

  // 3. Explicit per-field override (including 0) & team toggle OFF
  const ovrEq = resolveMemberEquipment(luvCard, { equipAtk: 0, equipHp: '', equipExInit: 50, equipExUp: '', equipCtDelta: '' }, {}, stdTeam);
  assert.equal(ovrEq.equipAtk, 0, 'Explicit equipAtk=0 overrides standard 1494');
  assert.equal(ovrEq.equipHp, 2073, 'Unset equipHp keeps standard 2073');
  assert.equal(ovrEq.equipExInit, 50, 'Explicit equipExInit=50 overrides 0');
  assert.equal(ovrEq.equipExUp, 60, 'Unset equipExUp keeps standard 60');

  const bareEq = resolveMemberEquipment(luvCard, { equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '' }, {}, { useStandardEquip: false });
  assert.equal(bareEq.equipAtk, 0);
  assert.equal(bareEq.equipHp, 0);
  assert.equal(bareEq.equipExUp, 0);

  // 4. End-to-end damageEngine & exLoopEngine verification (autoBaseStats ATK/HP, EX init, EX上昇, CT-2 & 初回CT-7)
  const st = createDefaultState();
  st.activeTeamIndex = 0;
  st.teams[0].autoBaseStats = true;
  st.teams[0].useStandardEquip = true;
  st.teams[0].sister1 = '';
  st.teams[0].sister2 = '';
  st.teams[0].members = [
    { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3', equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '', enchantType: '无', enchantVal: 0, normalEnchants: [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }] },
    { char: 'アナ', face: '賀正ウェルカム', tier: 'C3', equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '', enchantType: '无', enchantVal: 0, normalEnchants: [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }] },
    { char: '梨緒', face: '霹靂の射手', tier: 'C3', equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '', enchantType: '无', enchantVal: 0, normalEnchants: [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }] },
    { char: 'ソフィア', face: '氷刃の妖精', tier: 'C3', equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '', enchantType: '无', enchantVal: 0, normalEnchants: [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }] },
    { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3', equipAtk: '', equipHp: '', equipExInit: '', equipExUp: '', equipCtDelta: '', enchantType: '无', enchantVal: 0, normalEnchants: [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }] },
  ];
  const dmg = evaluateDamage(dbIndex, st);
  assert.equal(dmg.partyMeta.slots[0].baseAtk, luvCard.stats.atk + 648 + 846, 'Damage engine applies weapon 648 + ルヴィネ Lv60 acc 846');
  assert.equal(dmg.partyMeta.slots[3].hp, sofCard.stats.hp + 2073 + 2436, 'Damage engine applies armor 2073 + ソフィア Lv60 acc 2436');

  const loopM = buildLoopMembers(dbIndex, st.teams[0], st.exLoop, dmg);
  assert.equal(loopM[1].equipExUp, 95, 'EX-loop アナ gets 60+35=95 EX上昇');
  assert.equal(loopM[1].equipFirstCtDelta, -7, 'EX-loop アナ gets 初回行動CT-7');
  assert.equal(loopM[2].equipExInit, 116, 'EX-loop 梨緒 gets Lv60 初期EX+116');
  assert.equal(loopM[3].ctMax, sofCard.stats.ctMax - 2, 'EX-loop ソフィア gets permanent CT-2');
  assert.equal(loopM[4].equipExUp, 118, 'EX-loop ネーゼマイン gets 60+58=118 EX上昇');

  // Verify アナ opening CT in timeline is accelerated by -7 from her accessory (ctMax=21, rocket=10 -> pos=4 -> arrives at T=3CT vs T=10CT without)
  const tlWithAcc = simulateTimeline(dbIndex, st.teams[0], {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExInit: '', equipExUp: '', equipCtDelta: '' })),
    timeline: { steps: 2, ctMode: 'max', rocketStart: 'PERFECT', initPositions: ['', '', '', '', ''], defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'] },
  });
  const anaFirstStep = tlWithAcc.steps[0];
  assert.equal(anaFirstStep.totalCt, Math.max(1, anaCard.stats.ctMax - 7 - 10) - 1, 'アナ starts at pos=4 and arrives first at T=3CT thanks to accessory 初回行動CT-7');

  // 5. Legacy pre-equipDefaultVersion=2 backup upgrades 0 -> '' (auto) while preserving non-zero custom overrides
  const legacyV3 = createDefaultState();
  delete legacyV3.equipDefaultVersion;
  legacyV3.teams[0].members[0].equipAtk = 0;
  legacyV3.teams[0].members[0].equipHp = 0;
  legacyV3.teams[0].members[1].equipAtk = 1500;
  legacyV3.teams[0].members[1].equipExUp = 120;
  const mig = importBackupJson(JSON.stringify({ format: 'kurusta-web-v3', state: legacyV3 }), createDefaultState());
  assert.equal(mig.state.equipDefaultVersion, 2);
  assert.equal(mig.state.teams[0].useStandardEquip, true);
  assert.equal(mig.state.teams[0].members[0].equipAtk, '', 'Legacy 0 equipAtk migrated to auto ("")');
  assert.equal(mig.state.teams[0].members[0].equipHp, '', 'Legacy 0 equipHp migrated to auto ("")');
  assert.equal(mig.state.teams[0].members[1].equipAtk, 1500, 'Non-zero custom equipAtk=1500 preserved');
  assert.equal(mig.state.teams[0].members[1].equipExUp, 120, 'Non-zero custom equipExUp=120 preserved');
});

test('Clean blank default teams & safe one-time legacy demo-team cleanup preserving customized teams', () => {
  // 1. Fresh createDefaultState() starts with 5 completely empty teams, 0 skillRecords, activePage='team', activeTeamIndex=0
  const def = createDefaultState();
  assert.equal(def.activePage, 'team');
  assert.equal(def.activeTeamIndex, 0);
  assert.equal(def.teams.length, 5);
  assert.deepEqual(def.teams.map((t) => t.name), ['阵容1', '阵容2', '阵容3', '阵容4', '阵容5']);
  for (const tm of def.teams) {
    assert.equal(tm.useStandardEquip, true);
    assert.equal(tm.sister1, '');
    assert.equal(tm.sister2, '');
    assert.ok(tm.members.every((m) => m.char === '' && m.face === ''), `${tm.name} must have 5 empty slots`);
  }
  assert.equal(def.skillRecords.length, 0);

  // All engines run cleanly with zero errors on completely empty default state
  const emptyDmg = evaluateDamage(dbIndex, def);
  assert.equal(emptyDmg.totals.grandTotalExp, 0);
  const emptyTl = simulateTimeline(dbIndex, def.teams[0], def.exLoop, emptyDmg, def.raid);
  assert.ok(Array.isArray(emptyTl.steps));
  const emptyTlDmg = evaluateTimelineDamage(dbIndex, def, emptyTl, '', { includeStepSummaries: true });
  assert.equal(emptyTlDmg.totals.grandTotalExp, 0);
  const emptySteady = analyzeSteadyLoop(dbIndex, def.teams[0], def.exLoop, emptyDmg);
  assert.ok(emptySteady && Array.isArray(emptySteady.members));
  const emptyRaid = evaluateRaid(dbIndex, emptyDmg, def.raid);
  assert.equal(emptyRaid.shield1Cut, 0);
  const emptyScore = evaluateRaidScore(emptyDmg, def.score);
  assert.ok(emptyScore != null);

  // 2. Legacy save with demo Team 2 (even with slots tweaked/reordered!) & demo Team 3 + one user-renamed Team 1
  const legacyDemo = createSeededTestState();
  legacyDemo.demoTeamsClearedVersion = 1; // simulate user already upgraded to v1 where tweaked Team 2 survived
  legacyDemo.teams[0].name = '我的光神主力队'; // user renamed Team 1 & changed slot 0 -> MUST be preserved!
  legacyDemo.teams[0].members[0].char = 'アナ';
  legacyDemo.teams[0].members[0].face = '賀正ウェルカム';
  // Swap two slots in Team 2 ('阵容2 · EX循环演示') as if user tweaked it during testing -> MUST still be cleared!
  const tmpT2 = legacyDemo.teams[1].members[0];
  legacyDemo.teams[1].members[0] = legacyDemo.teams[1].members[1];
  legacyDemo.teams[1].members[1] = tmpT2;
  const imp = importBackupJson(JSON.stringify({ format: 'kurusta-web-v3', state: legacyDemo }), createDefaultState());
  assert.equal(imp.ok, true);
  assert.equal(imp.state.demoTeamsClearedVersion, 2);
  assert.equal(imp.state.teams[0].name, '我的光神主力队', 'User-renamed custom Team 1 preserved');
  assert.equal(imp.state.teams[0].members[0].char, 'アナ', 'User-customized Team 1 roster preserved');
  assert.equal(imp.state.teams[1].name, '阵容2', 'Tweaked legacy demo Team 2 cleared');
  assert.ok(imp.state.teams[1].members.every((m) => m.char === ''), 'Tweaked legacy demo Team 2 members cleared');
  assert.equal(imp.state.teams[2].name, '阵容3', 'Legacy demo Team 3 cleared');
  assert.ok(imp.state.teams[2].members.every((m) => m.char === ''), 'Legacy demo Team 3 members cleared');
  assert.equal(imp.state.skillRecords.length, 0, 'Legacy demo skillRecords cleared when Team 3 cleared');
  assert.equal(imp.state.activeTeamIndex, 0, 'Active team auto-switches from cleared Team 3 to remaining populated Team 1');
});

test('フィオナ《魔王》 awakening pulls all 5 人間/魔族 into 5U line after return, then returns left-2 units to 1CT, and EX1 targets left-2 only', () => {
  // 1. Verify EX1 loop targets are strictly left_self (lanes: 2, filter: 人間/魔族) instead of all-party filtered_allies
  const fionaEx1 = dbIndex.skillByKey.get('フィオナ《魔王》|星を見るもの|EX1');
  assert.ok(fionaEx1, 'フィオナ《魔王》 EX1 exists in DB');
  assert.equal(fionaEx1.loop.notesAdvance[0]?.target?.scope, 'left_self');
  assert.equal(fionaEx1.loop.notesAdvance[0]?.target?.lanes, 2);
  assert.deepEqual(fionaEx1.loop.notesAdvance[0]?.target?.filter, ['人間', '魔族']);
  assert.equal(fionaEx1.loop.ctMods[0]?.target?.scope, 'left_self');
  assert.equal(fionaEx1.loop.ctMods[0]?.target?.lanes, 2);
  assert.equal(fionaEx1.loop.exCostReduce[0]?.target?.scope, 'left_self');
  assert.equal(fionaEx1.loop.exCostReduce[0]?.target?.lanes, 2);

  // 2. Staggered 2+3 party (all 人間/魔族) with フィオナ《魔王》 in slot 3 (index 2):
  // When gauge hits 15/15 during step where slots [2,4,5] act, acting units return to 5CT first,
  // then Step 6B pulls front-2+ 人間/魔族 to front-1 -> all 5 aligned into a 5U line -> next step is 5U -> left 2 (slots 1 & 2) return to 1CT!
  const teamSlot3 = {
    useStandardEquip: true,
    members: [
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },            // 1: 人間 (left-2 of Fiona Maou)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },        // 2: 魔族 (left-1 of Fiona Maou)
      { char: 'フィオナ《魔王》', face: '星を見るもの', tier: 'C3' },  // 3: 人間、魔族
      { char: 'フィオナ', face: '太陽の祝福', tier: 'C3' },            // 4: 人間
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 5: 神族、魔族
    ],
    sister1: '',
    sister2: '',
  };
  const tl3 = simulateTimeline(dbIndex, teamSlot3, {
    timeStopReady: true,
    members: [
      { tier: 'C3' },
      { tier: 'C3' },
      { tier: 'C3', initAwakeGauge: 12 }, // starts at 12/15 -> hits 15/15 on Step 1 when [1,3] cast EX1 (+1) + EX2 (+2)!
      { tier: 'C3' },
      { tier: 'C3' },
    ],
    timeline: {
      steps: 4,
      initExOverride: 400,
      initRush: 100,
      initPositions: [1, 2, 1, 2, 2],
      defaultActions: ['EX1', 'EX1', 'EX2', 'EX1', '普攻'],
    },
  });

  // Step 1 (T1): [1,3] act at 0 while [2,4,5] wait at 1 -> [1,3] cast EX1(+1) + EX2(+2) => gauge 12+3=15 -> 魔王状態!
  // After [1,3] return to 5CT -> positions=[5,1,5,1,1] -> Step 6B pulls slots 1 & 3 (5->1) => posAfter=[1,1,1,1,1]!
  const st1 = tl3.steps[0];
  assert.deepEqual(st1.arrived, [0, 2]);
  assert.equal(st1.uniqueStateAfter[2].active, true, 'Step 1 enters 魔王状態 at 15/15');
  assert.deepEqual(st1.posAfter, [1, 1, 1, 1, 1], 'Step 1 aligns all 5 人間/魔族 to 1CT (5U line)');
  assert.ok(st1.awakePullEvents.length === 2, 'Step 1 records 2 post-return pull events for slots 1 & 3');
  assert.equal(st1.actions.find((a) => a.slotIdx === 0)?.pulledAfterReturn?.to, 1);
  assert.equal(st1.actions.find((a) => a.slotIdx === 2)?.pulledAfterReturn?.to, 1);

  // Step 2 (T2, dt=1): Full 5U! Fiona Maou casts EX2+ and exits awake; left-2 (slots 1 & 2) return to 1CT!
  const st2 = tl3.steps[1];
  assert.equal(st2.dt, 1, 'Step 2 occurs 1CT later');
  assert.deepEqual(st2.arrived, [0, 1, 2, 3, 4], 'Step 2 is a full 5-person 5U unison');
  assert.equal(st2.actions.find((a) => a.slotIdx === 2)?.executed, 'EX2+', 'Fiona Maou casts EX2+ during the 5U');
  assert.equal(st2.actions.find((a) => a.slotIdx === 0)?.returnCt, 1, 'Left-2 slot 1 returns to 1CT');
  assert.equal(st2.actions.find((a) => a.slotIdx === 0)?.returnNote, '觉退1');
  assert.equal(st2.actions.find((a) => a.slotIdx === 1)?.returnCt, 1, 'Left-1 slot 2 returns to 1CT');
  assert.equal(st2.actions.find((a) => a.slotIdx === 1)?.returnNote, '觉退1');
  assert.equal(st2.actions.find((a) => a.slotIdx === 2)?.returnCt, 5, 'Fiona Maou herself returns to 5CT');
  assert.equal(st2.actions.find((a) => a.slotIdx === 3)?.returnCt, 5, 'Right-side slot 4 returns to 5CT');
  assert.equal(st2.actions.find((a) => a.slotIdx === 4)?.returnCt, 5, 'Right-side slot 5 returns to 5CT');
  assert.deepEqual(st2.posAfter, [1, 1, 5, 5, 5], 'After 5U, only left-2 units sit at 1CT');

  // Step 3 (T3, dt=1): Left-2 units [0, 1] immediately act next CT!
  const st3 = tl3.steps[2];
  assert.equal(st3.dt, 1);
  assert.deepEqual(st3.arrived, [0, 1], 'Step 3: left-2 units act immediately 1CT after 5U');

  // 3. Verify Fiona Maou in slot 5 (index 4): left-2 units are slots 3 & 4 (indices 2 & 3)
  const teamSlot5 = {
    ...teamSlot3,
    members: [
      teamSlot3.members[0],
      teamSlot3.members[1],
      teamSlot3.members[3], // 3: ヴィーナス (人間, left-2)
      teamSlot3.members[4], // 4: メルエル《極光》 (神族、魔族, left-1)
      teamSlot3.members[2], // 5: フィオナ《魔王》
    ],
  };
  const tl5 = simulateTimeline(dbIndex, teamSlot5, {
    timeStopReady: true,
    members: [
      { tier: 'C3' },
      { tier: 'C3' },
      { tier: 'C3' },
      { tier: 'C3' },
      { tier: 'C3', initAwakeGauge: 13 },
    ],
    timeline: {
      steps: 3,
      initExOverride: 400,
      initRush: 100,
      initPositions: [2, 2, 1, 2, 1],
      defaultActions: ['普攻', '普攻', 'EX1', '普攻', 'EX2'],
    },
  });
  assert.deepEqual(tl5.steps[0].posAfter, [1, 1, 1, 1, 1], 'Slot 5 Fiona Maou also aligns all 5 units into 5U line');
  assert.deepEqual(tl5.steps[1].arrived, [0, 1, 2, 3, 4], 'Step 2 is 5U with Fiona Maou in slot 5');
  assert.deepEqual(tl5.steps[1].posAfter, [5, 5, 1, 1, 5], 'Slot 5 Fiona Maou returns slots 3 & 4 (left-2) to 1CT');
  assert.deepEqual(tl5.steps[2].arrived, [2, 3], 'Step 3: slots 3 & 4 act immediately 1CT after 5U');
});

test('Full-DB movement & EX mechanics audit regression: backmost, nested-paren notes, conditional CT, charge return, move speed, RUSH targets & awake gates', () => {
  // 1. 一番後方 (backmost) pulls ONLY the single backmost on-track unit, NOT all allies!
  const backmostTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ソフィア', face: '新春アクセル', tier: 'C3' },        // 1: 水, EX2 pulls backmost +7 & right-1 +5 (when 水>=1)
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },          // 2: 炎 (right-1 of Sophia)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },          // 3: 闇 (mid-track, should NOT be pulled!)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },      // 4: 水 (mid-track, should NOT be pulled!)
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 5: backmost (at 15CT)
    ],
    sister1: '',
    sister2: '',
  };
  const tlBm = simulateTimeline(dbIndex, backmostTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 1,
      initExOverride: 400,
      initPositions: [1, 10, 11, 12, 15],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // After dt=1: posBefore=[0, 9, 10, 11, 14]. Sophia EX2 pulls right-1 (slot 2: 9->4) and backmost (slot 5: 14->7); slots 3 & 4 STAY untouched at 10 & 11!
  assert.deepEqual(tlBm.steps[0].posAfter, [5, 4, 10, 11, 7], 'ソフィア|新春 EX2 pulls ONLY right-1 (+5) and backmost (+7), leaving mid-track units untouched');

  // 2. Nested-paren OH notesAdvance (シャロン|スイートホワイト EX2: +6 with FOH/OH vs +3 without)
  const sharonEx2 = dbIndex.skillByKey.get('シャロン|スイートホワイト|EX2');
  assert.equal(sharonEx2.loop.notesAdvance.length, 1, 'シャロン EX2 nested-paren OH notesAdvance parsed');
  assert.equal(sharonEx2.loop.notesAdvance[0].min, 3);
  assert.equal(sharonEx2.loop.notesAdvance[0].condBonus?.onOverheal, true);
  assert.equal(sharonEx2.loop.notesAdvance[0].condBonus?.min, 6);
  const sharonTeam = {
    useStandardEquip: true,
    members: [
      { char: 'シャロン', face: 'スイートホワイト', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }, // 神族
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' }, // 人間 (non-神族/雷 -> NOT pulled)
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlShaOh = simulateTimeline(dbIndex, sharonTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: { steps: 1, initExOverride: 400, fohActive: true, initPositions: [1, 10, 10, 10, 10], defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  const tlShaNoOh = simulateTimeline(dbIndex, sharonTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: { steps: 1, initExOverride: 400, fohActive: false, initHealDrive: 'off', initPositions: [1, 10, 10, 10, 10], defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  // dt=1 -> Ana at 9, Fiona at 9:
  // In Timeline Mode, シャロン EX2 heals party HP FIRST (50%+2*10% = +70% -> 170% OH!), so even starting at 100% HP
  // it enters Overheal and pulls 神族/雷 +6 (9->3)! In Steady Mode, fohActive:false gives +3 while fohActive:true gives +6.
  assert.equal(tlShaOh.steps[0].posAfter[1], 3, 'シャロン EX2 pulls 神族/雷 +6 under FOH (9->3)');
  assert.equal(tlShaNoOh.steps[0].partyHpPctAfter, 170, 'シャロン EX2 self-heal lifts party HP 100% -> 170% (Overheal)');
  assert.equal(tlShaNoOh.steps[0].posAfter[1], 3, 'シャロン EX2 self-heal enters OH and triggers +6 pull (9->3)');
  assert.equal(tlShaOh.steps[0].posAfter[2], 9, 'シャロン EX2 does not pull non-神族/雷 ally');
  const stShaNoOh = analyzeSteadyLoop(dbIndex, sharonTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: { initHealDrive: 'off' },
    steady: {
      fohActive: false,
      beats: [
        { name: '拍1', actions: [{ slotIdx: 0, action: 'EX2' }] },
        { name: '拍2', actions: [{ slotIdx: 1, action: '普攻' }, { slotIdx: 2, action: '普攻' }] },
      ],
    },
  });
  const stShaOh = analyzeSteadyLoop(dbIndex, sharonTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    steady: {
      fohActive: true,
      beats: [
        { name: '拍1', actions: [{ slotIdx: 0, action: 'EX2' }] },
        { name: '拍2', actions: [{ slotIdx: 1, action: '普攻' }, { slotIdx: 2, action: '普攻' }] },
      ],
    },
  });
  assert.equal(stShaNoOh.members[1].advReceived, 3, 'Steady mode: シャロン EX2 pulls +3 when OH/FOH unchecked');
  assert.equal(stShaOh.members[1].advReceived, 6, 'Steady mode: シャロン EX2 pulls +6 when OH/FOH checked');

  // 3. Parenthesized conditional CT shorten (ネーゼマイン《悪戯》 EX2: 25% for 人間/神族, 10% for others!)
  const nezeEx2 = dbIndex.skillByKey.get('ネーゼマイン《悪戯》|アビストリガー|EX2');
  assert.equal(nezeEx2.loop.ctMods.length, 1, 'ネーゼマイン《悪戯》 EX2 conditional CT shorten parsed');
  assert.equal(nezeEx2.loop.ctMods[0].pct, 10);
  assert.equal(nezeEx2.loop.ctMods[0].condBonus?.pct, 25);
  assert.deepEqual(nezeEx2.loop.ctMods[0].condBonus?.filter, ['人間', '神族']);
  const nezeCtTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' }, // 神族 -> 25%
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },             // 魔族 -> 10%
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlNezeCt = simulateTimeline(dbIndex, nezeCtTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: { steps: 2, initExOverride: 400, initPositions: [1, 2, 10, 10, 10], defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlNezeCt.steps[0].actions[0].shortenPct, 25, 'ネーゼマイン《悪戯》 EX2 gives 25% CT shorten to 神族');
  assert.equal(tlNezeCt.steps[1].actions[0].shortenPct, 10, 'ネーゼマイン《悪戯》 EX2 gives 10% CT shorten to non-人間/神族');

  // 4. Special movement: ヘレナ(クルくる) EX1 99% charge return shorten -> 1CT, and クーシェン EX1 moveSpeedBonus +2 (3x speed)
  const helenaTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ヘレナ(クルくる)', face: '夏に咲く二千本桜', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlHel = simulateTimeline(dbIndex, helenaTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3' }, {}, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 10, 10, 10, 10],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { 2: { actions: { 0: '蓄力' } } },
    },
  });
  assert.equal(tlHel.steps[1].actions[0].returnCt, 1, 'ヘレナ(クルくる) EX1 99% charge return shorten makes next 蓄力 return to 1CT');

  const kushenTeam = {
    useStandardEquip: true,
    members: [
      { char: 'クーシェン', face: '空神メイド化計画', tier: 'C3' },       // 光/魔族
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },           // 魔族
      { char: 'フィオナ《魔王》', face: '星を見るもの', tier: 'C3' },     // 魔族
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 光/魔族
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },         // 光
    ],
    sister1: '',
    sister2: '',
  };
  const tlKu = simulateTimeline(dbIndex, kushenTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 20, 20, 20, 20],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // Step 1: Kushen returns to 5CT with moveSpeedBonus +2 (speed=3/CT) -> reaches ACT bar in ceil(5/3) = 2CT instead of 5CT!
  assert.equal(tlKu.steps[1].dt, 2, 'クーシェン EX1 (+2 move speed = 3/CT) covers 5CT return in 2CT');

  // 5. コハルコ《光誕》 EX1 must NOT falsely pull all allies from the barrier-broken footnote;
  //    アポロ|流星ライダー EX2+ (+10 all) & ジグ EX2+ (+6 人/炎) & メイプル|妹魔王増量中 EX1 (+3 right-1) parsed;
  //    オオヒメ(ちぃ) EX1 grants RUSH×2 to right-1 ally, NOT self;
  //    ウィステリア《怠惰》 EX2+ clears EX上昇-30 debuff from EX1!
  const kohaEx1 = dbIndex.skillByKey.get('コハルコ《光誕》|ウィッチレプリカ|EX1');
  assert.equal(kohaEx1.loop.notesAdvance.length, 1, 'コハルコ《光誕》 EX1 has only 1 real notesAdvance (no fake barrier-broken pull)');
  assert.deepEqual(kohaEx1.loop.notesAdvance[0].target.filter, ['アタック', 'ヒール']);
  assert.equal(dbIndex.skillByKey.get('アポロ|流星ライダー|EX2+').loop.notesAdvance[0]?.min, 10);
  assert.equal(dbIndex.skillByKey.get('ジグ|竜焔の魔剣騎士|EX2+').loop.notesAdvance[0]?.min, 6);
  assert.equal(dbIndex.skillByKey.get('メイプル|妹魔王増量中|EX1').loop.notesAdvance[0]?.target?.scope, 'right_self');
  assert.equal(dbIndex.skillByKey.get('オオヒメ(ちぃ)|天恵の幼アバター|EX1').loop.rushGain[0]?.target?.scope, 'right_self');
  assert.equal(dbIndex.skillByKey.get('セナリィ|悪姫兎視たんたん|EX2').loop.notesAdvance.length, 2, 'セナリィ|悪姫 EX2 splits dual 炎+5 and 水+5 advances');

  // 6. アナ|賀正ウェルカム EX1 pulls +7 in Heal Drive vs +5 outside Heal Drive
  const anaTeam = {
    useStandardEquip: true,
    members: [
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlAnaHd = simulateTimeline(dbIndex, anaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, initHealDrive: 'on', initPositions: [1, 10, 10, 10, 10], defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  const tlAnaNoHd = simulateTimeline(dbIndex, anaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, initHealDrive: 'off', initPositions: [1, 10, 10, 10, 10], defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlAnaHd.steps[0].posAfter[1], 2, 'アナ|賀正 EX1 pulls +7 during Heal Drive (9->2)');
  assert.equal(tlAnaNoHd.steps[0].posAfter[1], 4, 'アナ|賀正 EX1 pulls +5 outside Heal Drive (9->4)');
});

test('Position / Lane / Rank Judgment: distinct-CT front_nth & backmost multi-unit targeting, pre-warp inherited buffs, Sisters ここあ/ステラ/トリシャ/ネーゼマインHW, match_front2 fallback & damageEngine lane buffs', () => {
  // 1. Official Kurusta distinct-CT ranking during multi-unit unison:
  //    ACT bar [0, 0] = rank 1; stacked [6, 6] = rank 2 (BOTH targeted by 前から2番目!); [12, 12] = backmost (BOTH warped together!)
  const rankTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' }, // 1: EX1: front_2 +4, backmost CT-30% & warp to front_2!
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },                 // 2: at ACT bar (pos 1 -> 0 with slot 1)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },                 // 3: front_2 A (pos 7 -> 6)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },             // 4: front_2 B (pos 7 -> 6)
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 5: backmost (pos 13 -> 12)
    ],
    sister1: '',
    sister2: '',
  };
  const tlRank = simulateTimeline(dbIndex, rankTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 7, 7, 13],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // After dt=1: posBefore=[0, 0, 6, 6, 12].
  // ネーゼマイン《悪戯》 EX1:
  //   a) 前から2番目 (BOTH slots 3 & 4 at 6CT) advance +4 -> 2CT! (Previously BUG: picked slot 2 at 0CT and moved NOBODY!)
  //   b) 一番後方 (slot 5 at 12CT) warps to NEW front_2 (2CT) AND receives CT-30%! (Previously BUG: post-warp CT-30% missed slot 5!)
  assert.equal(tlRank.steps[0].posAfter[2], 2, '前から2番目 targets slot 3 (6->2) during 2-man unison');
  assert.equal(tlRank.steps[0].posAfter[3], 2, '前から2番目 targets BOTH stacked allies (slot 4 also 6->2)');
  assert.equal(tlRank.steps[0].posAfter[4], 2, '一番後方 (slot 5) warps to updated front_2 (12->2)');
  // Step 2 (dt=2): slots 3, 4, 5 all arrive together as a 3U! Slot 5 MUST have the 30% CT shorten from pre-warp backmost!
  assert.deepEqual(tlRank.steps[1].arrived, [2, 3, 4], 'Step 2: warped slot 5 joins slots 3 & 4 at 2CT -> 3U');
  assert.equal(tlRank.steps[1].actions.find((a) => a.slotIdx === 4)?.shortenPct, 30, 'Pre-warp backmost slot 5 receives the 30% CT shorten (not stolen by another unit)');
  assert.equal(tlRank.steps[1].actions.find((a) => a.slotIdx === 2)?.shortenPct, 0, 'Non-backmost slot 3 does NOT steal backmost CT shorten');

  // 2. Tied backmost multi-unit warp + pre-warp CT shorten: [0, 5, 12, 12] -> BOTH slots 3 & 4 warp 12->5 AND BOTH get CT shorten!
  const tiedBmTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ネーゼマイン', face: '悪戯な赤ずきん', tier: 'C3' }, // 1: EX1 backmost -> front_2 + CT-20%(45CT)
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },         // 2: front_2 (pos 6 -> 5)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },         // 3: tied backmost A (pos 13 -> 12)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },     // 4: tied backmost B (pos 13 -> 12)
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlTiedBm = simulateTimeline(dbIndex, tiedBmTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}],
    timeline: { steps: 2, initExOverride: 400, initPositions: [1, 6, 13, 13, 10], defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlTiedBm.steps[0].posAfter[2], 5, 'Tied backmost slot 3 warps 12->5');
  assert.equal(tlTiedBm.steps[0].posAfter[3], 5, 'Tied backmost slot 4 ALSO warps 12->5 together');
  assert.equal(tlTiedBm.steps[1].actions.find((a) => a.slotIdx === 2)?.shortenPct, 20, 'Tied backmost slot 3 gets 20% CT shorten');
  assert.equal(tlTiedBm.steps[1].actions.find((a) => a.slotIdx === 3)?.shortenPct, 20, 'Tied backmost slot 4 ALSO gets 20% CT shorten');

  // 3. Sister ここあ (warp_front2_to_1) & Sister ステラ (warp_backmost_to_front2) off-by-one fix!
  const sisCocoaTeam = {
    useStandardEquip: true,
    members: [
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },         // 1: ACT bar unison (pos 1 -> 0)
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },   // 2: ACT bar unison (pos 1 -> 0)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },         // 3: 前から2番目 A (pos 6 -> 5)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },     // 4: 前から2番目 B (pos 6 -> 5)
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // 5: 前から3番目 (pos 11 -> 10)
    ],
    sister1: 'ここあ',
    sister2: '',
  };
  const tlCocoa = simulateTimeline(dbIndex, sisCocoaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 1,
      initExOverride: 400,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [1, 1, 6, 6, 11],
      defaultActions: ['Unison', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // Sister ここあ triggers on unison_command: 前から2番目 = BOTH slots 3 & 4 (5 -> 1CT), slot 5 stays at 10CT!
  assert.equal(tlCocoa.steps[0].isUnisonWaitStep, true, 'Step 1 executes Unison command wait');
  assert.equal(tlCocoa.steps[0].posAfter[0], 0, 'Waiting slot 1 stays parked at ACT bar (0CT)');
  assert.equal(tlCocoa.steps[0].posAfter[1], 0, 'Co-arrived slot 2 stays parked at ACT bar (0CT)');
  assert.equal(tlCocoa.steps[0].posAfter[2], 1, 'Sister ここあ warps 前から2番目 slot 3 to 1CT (not off-by-one!)');
  assert.equal(tlCocoa.steps[0].posAfter[3], 1, 'Sister ここあ warps stacked 前から2番目 slot 4 to 1CT together');
  assert.equal(tlCocoa.steps[0].posAfter[4], 10, 'Sister ここあ leaves 前から3番目 slot 5 untouched at 10CT');

  // 4. returnPos: match_front2 fallback when NO other ally is on track (5U / solo) returns normal action CT, NOT 1CT!
  const matchF2Solo = {
    useStandardEquip: true,
    members: [
      { char: 'ウィステリア', face: '司書の夏休み', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlF2Solo = simulateTimeline(dbIndex, matchF2Solo, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, {}, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, initPositions: [1, 10, 10, 10, 10], defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlF2Solo.steps[0].actions[0].returnCt, 5, 'match_front2 with no on-track target falls back to action CT (5CT in timeStop), NOT 1CT');

  // 5. damageEngine lane-restricted buffs: ウィステリア|司書の夏休み EX1 (右1 only), プリムラ《セカンド》 EX1 (自己 only), ヒトリ EX1 (右1 only)
  const stLane = createDefaultState();
  stLane.teams[0].useStandardEquip = true;
  stLane.teams[0].members = [
    { char: 'ウィステリア', face: '司書の夏休み', tier: 'C3' },       // pos 1 -> EX1 +150% ATK ONLY to pos 2 (右1)!
    { char: 'プリムラ《セカンド》', face: '破滅の第二局', tier: 'C3' }, // pos 2 -> EX1 +54%*count ATK ONLY to pos 2 (自己)!
    { char: 'ヒトリ', face: 'はにかみチシャ猫', tier: 'C3' },         // pos 3 -> EX1 +100% ATK ONLY to pos 4 (右1)!
    { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },             // pos 4 -> receives ヒトリ EX1 (+100%), NOT ウィステリア/プリムラ!
    { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },             // pos 5 -> receives NONE of the 3 lane/self buffs!
  ];
  stLane.skillRecords = [
    { char: 'ウィステリア', face: '司書の夏休み', skill: 'EX1', uses: 1, overrides: {} },
    { char: 'プリムラ《セカンド》', face: '破滅の第二局', skill: 'EX1', uses: 1, overrides: {} },
    { char: 'ヒトリ', face: 'はにかみチシャ猫', skill: 'EX1', uses: 1, overrides: {} },
  ];
  const dmgLane = evaluateDamage(dbIndex, stLane);
  const atkPctOf = (idx) => Math.round((dmgLane.charResults[idx].atkMult - 1) * 100);
  assert.equal(atkPctOf(0), 0, 'Pos 1 (ウィステリア) does NOT receive her own 右1 buff');
  assert.ok(atkPctOf(1) >= 150 + 54, `Pos 2 (プリムラ) receives ウィステリア 右1 (+150%) AND own 自己 buff, got ${atkPctOf(1)}%`);
  assert.equal(atkPctOf(2), 0, 'Pos 3 (ヒトリ) does NOT receive 右1 or pos 2 self buff');
  assert.equal(atkPctOf(3), 100, 'Pos 4 (アナ) receives ONLY ヒトリ 右1 (+100%)');
  assert.equal(atkPctOf(4), 0, 'Pos 5 (フィオナ) receives NONE of the lane/self buffs');
});

test('聖沙 EX2 / EX2+ grants Charge to the backmost group before advancing selected allies', () => {
  const team = createEmptyTeam('聖沙 EX2');
  team.members = [
    { char: 'フィオナ《魔王》', face: '星を見るもの', tier: 'C3' },
    { char: '聖沙', face: 'サマーエクラエル', tier: 'C3' },
    { char: 'ルルゥ', face: '炎宿せし宝石', tier: 'C3' },
    { char: 'シズハ《心願》', face: '聖杯の真魔法少女', tier: 'C3' },
    { char: 'ヴィーナス', face: '夏空の一番星', tier: 'C3' },
  ];
  const run = (skill, luluCt = 4) => simulateTimeline(dbIndex, team, {
    timeStopReady: true,
    members: [{}, { startAwake: skill.startsWith('EX2+') }],
    timeline: {
      initExOverride: 400,
      initPositions: [0, 0, luluCt, 4, 0],
      defaultActions: ['EX2', skill, 'EX1', 'EX2', '普攻'],
      stepOverrides: { 1: { leader: 1 } },
      steps: 5,
    },
  }).steps;

  // 聖沙 pulls only シズハ, then フィオナ brings ルルゥ forward to join her.
  for (const skill of ['EX2', 'EX2（强化）', 'EX2+', 'EX2+（强化）']) {
    const [cast, next] = run(skill);
    assert.equal(cast.actions[0].executed, skill);
    assert.deepEqual(cast.actions[0].notesEvents.map(e => e.slotIdx), [3]);
    assert.deepEqual(cast.chargedAfter, ['', 'super', 'normal', 'normal', ''], skill);
    assert.deepEqual(next.actions.map(a => a.attackedWithCharge), [true, true]);
    assert.deepEqual(next.chargeUsesAfter, [0, 1, 0, 0, 0]);
    assert.equal(next.uniqueStateAfter[1].gauge, cast.uniqueStateAfter[1].gauge + 2);
    for (const a of next.actions) assert.equal(a.gain, calcActionExGain(a.effExUp, 'chargedNormal'));
  }

  // Moving シズハ from 4 to 1 CT must not transfer her Charge to ルルゥ at 2 CT.
  assert.deepEqual(run('EX2', 2)[0].chargedAfter, ['', 'super', '', 'normal', '']);
});

test('Charge grant & EX judgment: same-unison/next-CT chargedNormal EX, EX absorb/cost-reduce gates, Super Charge (2-action +200% ATK) & Apollo subAttr bullets', () => {
  // 1. Same-unison Charge grant -> trailing actors immediately get chargedNormal (+25% EX), Charge-gated +100 EX absorb, Charge-gated -30 EX cost buff, and awake gauge!
  const sameUniTeam = {
    useStandardEquip: true,
    members: [
      { char: 'フィオナ', face: '初日の出を迎えて', tier: 'C3' }, // 1: EX1 grants Charge to right-3 (slots 2,3,4)
      { char: 'ヴィーナス', face: '招福の明星', tier: 'C3' },    // 2: EX1 absorbs +100 EX ONLY when charged
      { char: 'ヘレナ', face: '輝きは白波の如く', tier: 'C3' },   // 3: EX1 self -30 EX cost ONLY when charged; 白波ゲージ +1 on charged normal
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },       // 4: receives Charge -> chargedNormal EX +25%
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const runSameUni = (slot1Act) =>
    simulateTimeline(dbIndex, sameUniTeam, {
      timeStopReady: true,
      members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}],
      timeline: {
        steps: 2,
        initExOverride: 300,
        initPositions: [1, 1, 1, 1, 10],
        stepOverrides: {
          1: { actions: [slot1Act, 'EX1', 'EX1', '普攻', '普攻'] },
          2: { actions: ['普攻', '普攻', 'EX2', '普攻', '普攻'] },
        },
        defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
      },
    });

  const tlNoChg = runSameUni('普攻');
  const tlWithChg = runSameUni('EX1');

  const vNo = tlNoChg.steps[0].actions.find((a) => a.slotIdx === 1);
  const vYes = tlWithChg.steps[0].actions.find((a) => a.slotIdx === 1);
  assert.equal(vNo.attackedWithCharge, false);
  assert.equal(vYes.attackedWithCharge, true, 'Same-unison Charge grant makes trailing ヴィーナス attack with Charge');
  assert.ok(vYes.gain > vNo.gain, `Charged normal EX gain (${vYes.gain}) must exceed normal EX gain (${vNo.gain})`);
  assert.equal(vNo.skGain, 0, 'Uncharged ヴィーナス EX1 gets 0 EX absorb');
  assert.equal(vYes.skGain, 100, 'Charged ヴィーナス EX1 triggers +100 EX absorb');

  const hNo1 = tlNoChg.steps[0].actions.find((a) => a.slotIdx === 2);
  const hYes1 = tlWithChg.steps[0].actions.find((a) => a.slotIdx === 2);
  const hNo2 = tlNoChg.steps[1].actions.find((a) => a.slotIdx === 2);
  const hYes2 = tlWithChg.steps[1].actions.find((a) => a.slotIdx === 2);
  assert.equal(hNo1.attackedWithCharge, false);
  assert.equal(hYes1.attackedWithCharge, true);
  assert.equal(tlNoChg.steps[0].uniqueStateAfter[2].gauge, 0, 'Uncharged ヘレナ does NOT charge 白波ゲージ');
  assert.equal(tlWithChg.steps[0].uniqueStateAfter[2].gauge, 1, 'Same-unison charged ヘレナ increments 白波ゲージ (+1)');
  assert.equal(hNo2.spent - hYes2.spent, 30, `ヘレナ EX1 -30 EX cost buff fires ONLY when charged (uncharged=${hNo2.spent}, charged=${hYes2.spent})`);

  // 2. 聖沙|サマーエクラエル EX2: Super Charge (2-action, priority activation, minUnison=2, +200% ATK in damageEngine)
  const seishaTeam = {
    useStandardEquip: true,
    members: [
      { char: '聖沙', face: 'サマーエクラエル', tier: 'C3' },
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSeishaSolo = simulateTimeline(dbIndex, seishaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, initPositions: [1, 5, 10, 10, 10], defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlSeishaSolo.steps[0].actions[0].wasSuperCharged, false, '聖沙 solo EX2 does NOT trigger 2+ unison Super Charge');
  assert.equal(tlSeishaSolo.steps[0].chargedAfter[0], '', '聖沙 solo EX2 leaves self uncharged');

  const tlSeishaUni = simulateTimeline(dbIndex, seishaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: {
      steps: 3,
      initExOverride: 400,
      initPositions: [1, 1, 10, 10, 10],
      stepOverrides: {
        1: { actions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
        2: { actions: ['普攻', '普攻', '普攻', '普攻', '普攻'] },
        3: { actions: ['普攻', '普攻', '普攻', '普攻', '普攻'] },
      },
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const s1 = tlSeishaUni.steps[0].actions.find((a) => a.slotIdx === 0);
  const s2 = tlSeishaUni.steps[1].actions.find((a) => a.slotIdx === 0);
  const s3 = tlSeishaUni.steps[2].actions.find((a) => a.slotIdx === 0);
  assert.equal(s1.attackedWithCharge, false, 'Turn 1 聖沙 normal attack ran BEFORE EX2 priority Super Charge');
  assert.equal(s1.wasSuperCharged, true, 'Turn 1 聖沙 EX2 activates priority Super Charge for its own EX2 effects');
  assert.equal(tlSeishaUni.steps[0].chargedAfter[0], 'super', 'Turn 1 end retains 1 remaining action of Super Charge');
  assert.equal(tlSeishaUni.steps[0].chargeUsesAfter[0], 1);
  assert.equal(s2.attackedWithSuperCharge, true, 'Turn 2 聖沙 attacks with remaining Super Charge (+25% EX)');
  assert.ok(s2.gain > s1.gain, `Turn 2 Super-Charged normal EX (${s2.gain}) > Turn 1 uncharged normal EX (${s1.gain})`);
  assert.equal(tlSeishaUni.steps[1].chargedAfter[0], '', 'Turn 2 consumes 2nd action of Super Charge');
  assert.equal(s3.attackedWithCharge, false, 'Turn 3 聖沙 is no longer charged');

  // Verify damageEngine applies +200% ATK for Super Charge on Turn 1 EX2!
  const stSc = createDefaultState();
  stSc.teams[0] = { ...seishaTeam };
  stSc.exLoop = {
    ...stSc.exLoop,
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: {
      ...stSc.exLoop.timeline,
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 10, 10, 10],
      stepOverrides: { 1: { actions: ['EX2', '普攻', '普攻', '普攻', '普攻'] } },
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  };
  const dmgSc = evaluateTimelineDamage(dbIndex, stSc, tlSeishaUni, 1);
  // Base EX2 ATK buff: (2 main attrs + 1 from 聖沙 unique accessory 属性カウント+1 = 3) * 137.5% (charged!) = 412.5%, PLUS +200% Super Charge = 612.5% (~613%)!
  const seishaAtkPct = Math.round((dmgSc.charResults[0].atkMult - 1) * 100);
  assert.equal(seishaAtkPct, 613, `Super Charge gives +200% ATK + 3*137.5% charged EX2 buff = 612.5% (got ${seishaAtkPct}%)`);

  // 3. アポロ|プリティドール EX2+: Dark sub-attr grants Charge to ALL non-self allies (not Dark-only!), Thunder sub-attr -20 EX, Fire sub-attr notes 7->10
  const apolloTeamNoSub = {
    useStandardEquip: true,
    members: [
      { char: 'アポロ', face: 'プリティドール', tier: 'C3' }, // 1: EX2+
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },   // 2: 光 (not 闇!)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },   // 3: 光 人間 (waiting at 12CT)
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlApNo = simulateTimeline(dbIndex, apolloTeamNoSub, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 5, 12, 10, 10],
      stepOverrides: { 1: { actions: ['EX2', '普攻', '普攻', '普攻', '普攻'] }, 2: { actions: ['EX1', '普攻', '普攻', '普攻', '普攻'] } },
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlApNo.steps[0].chargedAfter[1], '', 'Without 闇 sub-attr, アポロ EX2+ does NOT grant Charge');
  assert.equal(tlApNo.steps[0].posAfter[2], 4, 'Without 炎 sub-attr, アポロ EX2+ pulls 人間 by 7 (11->4CT)');

  const apolloDmgMeta = {
    partyMeta: {
      slots: [
        { position: 1, effectiveSubAttr: '闇' },
        { position: 2, effectiveSubAttr: '雷' },
        { position: 3, effectiveSubAttr: '炎' },
        { position: 4, effectiveSubAttr: '' },
        { position: 5, effectiveSubAttr: '' },
      ],
    },
  };
  const tlApSub = simulateTimeline(
    dbIndex,
    apolloTeamNoSub,
    {
      timeStopReady: true,
      members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
      timeline: {
        steps: 5,
        initExOverride: 400,
        initPositions: [1, 5, 12, 10, 10],
        stepOverrides: { 1: { actions: ['EX2', '普攻', '普攻', '普攻', '普攻'] } },
        defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
      },
    },
    apolloDmgMeta
  );
  assert.equal(tlApSub.steps[0].chargedAfter[1], 'normal', 'With 闇 sub-attr, アポロ EX2+ grants Charge to non-Dark ally アナ');
  assert.equal(tlApSub.steps[0].chargedAfter[2], 'normal', 'With 闇 sub-attr, アポロ EX2+ grants Charge to non-Dark ally フィオナ');
  assert.equal(tlApSub.steps[0].posAfter[2], 1, 'With 炎 sub-attr, アポロ EX2+ upgrades 人間 pull 7->10 (11->1CT)');
  const apNextAct = tlApSub.steps.slice(1).flatMap((s) => s.actions).find((a) => a.slotIdx === 0 && a.executed === 'EX1');
  assert.equal(apNextAct.spent, 70, `With 雷 sub-attr, アポロ next EX1 gets -20 EX cost (90-20=70, got ${apNextAct.spent})`);

  // 4. リア|騎士皇女 EX2 (chargedAllAllies: non-Light ally pulled +10 ONLY when リア is charged) & トリシャ EX2 Fire>=3 chargeGrant gate
  const riaTeam = {
    useStandardEquip: true,
    members: [
      { char: 'リア', face: '騎士皇女', tier: 'C3' },        // 1: 光; EX2 pulls 光+10 (ALL allies+10 when charged!)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' }, // 2: 水 (waiting at 12CT)
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlRiaNo = simulateTimeline(dbIndex, riaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, initPositions: [1, 12, 10, 10, 10], defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlRiaNo.steps[0].posAfter[1], 11, 'Uncharged リア EX2 does NOT pull 水 ally サーシャ');
  const tlRiaChg = simulateTimeline(dbIndex, riaTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 20, 10, 10, 10],
      stepOverrides: { 1: { actions: ['蓄力', '普攻', '普攻', '普攻', '普攻'] }, 2: { actions: ['EX2', '普攻', '普攻', '普攻', '普攻'] } },
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.ok(tlRiaChg.steps[1].actions[0].notesEvents.some((e) => e.to === 'サーシャ' && e.amount === 10), 'Charged リア EX2 expands notes+10 to ALL allies including 水 サーシャ');
});

test('Full condition audit: フィオナ《魔王》 & ヴィーナス《神光》 cast-step unison/ATK/vuln/critDmg, self/lane/FOH-exclusive targets, Beatrice stun formula & Sisters', () => {
  // 1. フィオナ《魔王》: Step 1 casts EX2 in 3U (Fiona Maou [人間,魔族] + 1 人間 + 1 魔族), Step 2 bursts while Fiona Maou is WAITING!
  // Also test solo Step 1 vs 3U Step 2 (solo cast MUST NOT inherit Step 2's unison!).
  const fionaTeam = {
    name: 'FionaMaouCondTest',
    useStandardEquip: true,
    members: [
      { char: 'フィオナ《魔王》', face: '星を見るもの', tier: 'C3' },       // 1: 人間、魔族 (counts as both!)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },                 // 2: 人間
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },             // 3: 魔族 (Step 1 3U has 2 人間 & 2 魔族!)
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },                 // 4: 神族 (neither 人間 nor 魔族)
      { char: 'サラン《暴食》', face: '甘い幸せの魔将', tier: 'C3' },       // 5: 魔族 (total 人間=2, 魔族=3 -> ONLY 魔族>=3 ATK+375% triggers, NOT 750%; 人間/魔族 total=4!)
    ],
    sister1: '',
    sister2: '',
  };
  const stFm = createDefaultState();
  stFm.teams[0] = { ...fionaTeam };
  stFm.exLoop = {
    ...stFm.exLoop,
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      ...stFm.exLoop.timeline,
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 1, 2, 2],
      stepOverrides: {
        1: { actions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
        2: { actions: ['普攻', '普攻', '普攻', '普攻', '普攻'] },
      },
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  };
  const tlFm = simulateTimeline(dbIndex, fionaTeam, stFm.exLoop);
  const dmgFm = evaluateTimelineDamage(dbIndex, stFm, tlFm, 2);
  // On Step 2, フィオナ《魔王》 is WAITING, yet her Step 1 3U EX2 MUST still provide:
  // - ATK: 375% (魔族=3 >= 3, 人間=2 < 3 -> NOT 750%!)
  // - 易伤: 4 (人間/魔族 count) * 6% (human 2U) + 4 * 6% (demon 2U) = 48%!
  const anaAtkFm = Math.round((dmgFm.charResults[3].atkMult - 1) * 100);
  const sashaVulnFm = dmgFm.charResults[4].perEnemy[0].vulnPct;
  assert.equal(anaAtkFm, 375, `フィオナ《魔王》 EX2 with 2 人間 + 3 魔族 gives 375% team ATK (got ${anaAtkFm}%)`);
  assert.equal(sashaVulnFm, 48, `フィオナ《魔王》 Step 1 3U EX2 vuln (4*6% + 4*6% = 48%) MUST persist on Step 2 when she is waiting (got ${sashaVulnFm}%)`);

  // Solo Step 1 EX2 followed by Step 2 unison MUST yield 0% vuln (never leak Step 2's unison back to Step 1!)
  stFm.exLoop.timeline.initPositions = [1, 2, 2, 2, 2];
  const tlFmSolo = simulateTimeline(dbIndex, fionaTeam, stFm.exLoop);
  const dmgFmSolo = evaluateTimelineDamage(dbIndex, stFm, tlFmSolo, 2);
  assert.equal(dmgFmSolo.charResults[4].perEnemy[0].vulnPct, 0, 'フィオナ《魔王》 solo Step 1 EX2 MUST give 0% vuln even if Step 2 is a 4U unison');

  // 2. ヴィーナス《神光》: Step 1 casts EX2 in 3U (Venus Shinko [人間,神族] + 1 人間 + 1 神族), Step 2 bursts while Venus Shinko is WAITING!
  const venusTeam = {
    name: 'VenusShinkoCondTest',
    useStandardEquip: true,
    members: [
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' }, // 1: 人間、神族 (counts as both!)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },               // 2: 人間
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },               // 3: 神族
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' }, // 4: 人間、神族 -> total 人間=3, 神族=3 -> BOTH 375% = 750% ATK!
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },           // 5: 魔族 -> total 人間/神族 = 4 -> 4*5% + 4*5% = 40% 暴伤!
    ],
    sister1: '',
    sister2: '',
  };
  const stVs = createDefaultState();
  stVs.teams[0] = { ...venusTeam };
  stVs.exLoop = {
    ...stVs.exLoop,
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      ...stVs.exLoop.timeline,
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 1, 2, 2],
      stepOverrides: {
        1: { actions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
        2: { actions: ['普攻', '普攻', '普攻', '普攻', '普攻'] },
      },
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  };
  const tlVs = simulateTimeline(dbIndex, venusTeam, stVs.exLoop);
  const dmgVs = evaluateTimelineDamage(dbIndex, stVs, tlVs, 2);
  const sashaAtkVs = Math.round((dmgVs.charResults[4].atkMult - 1) * 100);
  const sashaCritVs = dmgVs.charResults[4].critPct;
  assert.equal(sashaAtkVs, 750, `ヴィーナス《神光》 EX2 with 3 人間 + 3 神族 gives 750% team ATK (got ${sashaAtkVs}%)`);
  assert.equal(sashaCritVs, 190, `ヴィーナス《神光》 Step 1 3U EX2 暴伤 (4*5%+4*5%=40%, total 190%) persists on Step 2 while she waits (got ${sashaCritVs}%)`);

  // 3. Self-only, lane-only, FOH-exclusive & formula fixes in evaluateDamage
  const stMisc = createDefaultState();
  stMisc.teams[0].useStandardEquip = true;
  stMisc.teams[0].members = [
    { char: 'イングリット', face: '渇望の武闘天使', tier: 'C3' },       // 1: 闇; EX2 self-only 400% at FOH (NOT 600%!)
    { char: 'トリシャ', face: 'おみくじどうぞ', tier: 'C3' },           // 2: EX1 右1 only +150% -> slot 3 ONLY!
    { char: 'ベアトリス', face: 'ヴァンプキャット', tier: 'C3' },       // 3: EX2 stun = 50 + RUSH*0.3 (at RUSH 10 -> 53%, NOT 80%!)
    { char: 'モネ', face: '水着サンタ！？', tier: 'C3' },               // 4: SUP; EX1 自己(non-DEF 150%) + 右1(DEF 225%)!
    { char: 'サラン《暴食》', face: '甘い幸せの魔将', tier: 'C3' },     // 5: DEF/闇; receives モネ 右1 DEF 225% + own 闇 ATK 300%, and EX2 #3 暴伤 = 60% at FOH!
  ];
  stMisc.damage.slots.forEach((ds) => { ds.overheal = 200; ds.rush = 10; ds.stun = '是'; ds.crit = '是'; });
  stMisc.skillRecords = [
    { char: 'イングリット', face: '渇望の武闘天使', skill: 'EX2', uses: 1, overrides: {} },
    { char: 'トリシャ', face: 'おみくじどうぞ', skill: 'EX1', uses: 1, overrides: {} },
    { char: 'ベアトリス', face: 'ヴァンプキャット', skill: 'EX2', uses: 1, overrides: {} },
    { char: 'モネ', face: '水着サンタ！？', skill: 'EX1', uses: 1, overrides: {} },
    { char: 'サラン《暴食》', face: '甘い幸せの魔将', skill: 'EX2', uses: 1, overrides: {} },
  ];
  const dmgMisc = evaluateDamage(dbIndex, stMisc);
  const atkOf = (i) => Math.round((dmgMisc.charResults[i].atkMult - 1) * 100);
  // Slot 1 (イングリット, 闇): receives own FOH 400% (OH 200% suppressed!) + サラン《暴食》 闇 ATK 300% = 700% (NOT 900%!)
  assert.equal(atkOf(0), 700, `イングリット EX2 at FOH gets 400% own (FOH suppresses OH 200%) + 300% Saran 闇 ATK = 700% (got ${atkOf(0)}%)`);
  // Verify at OH=100 (non-FOH), イングリット drops by exactly 200% (400% -> 200% own)
  stMisc.damage.slots.forEach((ds) => { ds.overheal = 100; });
  const dmgMiscOh = evaluateDamage(dbIndex, stMisc);
  const ingOhAtk = Math.round((dmgMiscOh.charResults[0].atkMult - 1) * 100);
  assert.equal(ingOhAtk, 500, `イングリット EX2 at OH=100 gets 200% own + 300% Saran 闇 ATK = 500% (got ${ingOhAtk}%)`);
  // Slot 2 (トリシャ, 炎): receives NONE of イングリット/トリシャ右1/モネ/サラン
  assert.equal(atkOf(1), 0, `Slot 2 (トリシャ) must NOT receive イングリット self-only ATK or own 右1 ATK, got ${atkOf(1)}%`);
  // Slot 3 (ベアトリス, 闇): stunPct = 200 + 53 (at RUSH=10, NOT 80!)
  const beatStunNoEnch = dmgMisc.charResults[2].stunPct - (dmgMisc.partyMeta.slots[2].effectiveOverEnchant === '眩晕' ? dmgMisc.partyMeta.slots[2].effectiveOverEnchantVal : 0);
  assert.equal(beatStunNoEnch, 253, `ベアトリス EX2 at RUSH=10 gives 50+10*0.3=53% stun (253%), NOT capped 80% (got ${beatStunNoEnch}%)`);
  // Slot 4 (モネ, non-DEF): receives own EX1 base +150% ATK; Slot 5 (サラン《暴食》, HEAL -> non-DEF or check DEF with マトイ):
  assert.equal(atkOf(3), 150, `モネ|水着サンタ EX1 gives non-DEF self 150% ATK (got ${atkOf(3)}%)`);
  assert.ok(dmgMisc.charResults[4].critPct >= 150 + 60, `サラン《暴食》 EX2 #3 at FOH gives 60% 暴伤 (got ${dmgMisc.charResults[4].critPct}%)`);
  // Dedicated DEF check for モネ|水着サンタ EX1 right-1 DEF target (マトイ《纏雷》):
  const stMoneDef = createDefaultState();
  stMoneDef.teams[0].useStandardEquip = true;
  stMoneDef.teams[0].members = [
    { char: 'モネ', face: '水着サンタ！？', tier: 'C3' },
    { char: 'マトイ《纏雷》', face: '絶対普遍の守り手', tier: 'C3' }, // DEF right-1 -> 225%!
    { char: '', face: '' },
    { char: '', face: '' },
    { char: '', face: '' },
  ];
  stMoneDef.skillRecords = [{ char: 'モネ', face: '水着サンタ！？', skill: 'EX1', uses: 1, overrides: {} }];
  const dmgMoneDef = evaluateDamage(dbIndex, stMoneDef);
  assert.equal(Math.round((dmgMoneDef.charResults[0].atkMult - 1) * 100), 150, 'モネ (non-DEF) gets 150%');
  assert.equal(Math.round((dmgMoneDef.charResults[1].atkMult - 1) * 100), 225, 'マトイ《纏雷》 (DEF right-1) gets upgraded 225%');

  // 4. Sister Charge-target (@CHARGED) & RUSH/Stun upgrades (ヘレナ, リィベル, メルエル【極光】)
  const stSis = createDefaultState();
  stSis.teams[0].useStandardEquip = true;
  stSis.teams[0].members = [
    { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },               // 1: 光, charged = '有'
    { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },           // 2: 魔族/水/魔法, charged = '无'
    { char: '', face: '' },
    { char: '', face: '' },
    { char: '', face: '' },
  ];
  stSis.damage.slots[0].charge = '有';
  stSis.damage.slots[0].rush = 100;
  stSis.damage.slots[1].charge = '无';
  stSis.damage.slots[1].rush = 100;
  stSis.damage.enemyCount = 5;
  stSis.skillRecords = [
    { char: 'シスター', face: 'ヘレナ', skill: 'アクティブ', uses: 1, overrides: {} },           // +150% ONLY to charged slot 1
    { char: 'シスター', face: 'リィベル', skill: 'アクティブ', uses: 1, overrides: {} },         // 闇/魔法 RUSH>=100 -> +250% to slot 2
    { char: 'シスター', face: 'メルエル【極光】', skill: 'アクティブ', uses: 1, overrides: {} }, // 神/魔 enemyCount>=3 -> +250% to slot 2
  ];
  const dmgSis = evaluateDamage(dbIndex, stSis);
  // Slot 1 (フィオナ, 光/魔法/人間): +50% charge + 150% Sister ヘレナ (@CHARGED) + 250% Sister リィベル (魔法, RUSH=100) = 450%
  assert.equal(Math.round((dmgSis.charResults[0].atkMult - 1) * 100), 450, 'Charged slot 1 gets 50% charge + 150% Sister ヘレナ + 250% Sister リィベル = 450%');
  // Slot 2 (サーシャ, 魔族/水/非魔法): uncharged (NO Sister ヘレナ, NO Sister リィベル), gets Sister メルエル【極光】 250% (enemyCount=5>=3)!
  assert.equal(Math.round((dmgSis.charResults[1].atkMult - 1) * 100), 250, 'Uncharged slot 2 skips Sister ヘレナ and gets Sister メルエル【極光】 250% (enemyCount>=3)');
  // Drop enemyCount to 2 & rush to 50 -> Sister メルエル【極光】 drops 250%->150%, Sister リィベル drops 250%->150%!
  stSis.damage.enemyCount = 2;
  stSis.damage.slots[0].rush = 50;
  stSis.damage.slots[1].rush = 50;
  const dmgSisLow = evaluateDamage(dbIndex, stSis);
  assert.equal(Math.round((dmgSisLow.charResults[0].atkMult - 1) * 100), 350, 'At RUSH=50, Sister リィベル drops 250%->150% (50+150+150=350%)');
  assert.equal(Math.round((dmgSisLow.charResults[1].atkMult - 1) * 100), 150, 'At enemyCount=2, Sister メルエル【極光】 drops 250%->150%');
});

test('Per-team independent workspaces: EX-loop (defaultActions, initPositions, steps, initRush, overrides), skillRecords, raid, damage & score stay isolated across team switches & backup roundtrip', () => {
  const st = createDefaultState();
  // Populate Team 1 (index 0) and Team 2 (index 1) sharing ルヴィネ to verify enchants still sync globally
  st.teams[0].members[0].char = 'ルヴィネ';
  st.teams[0].members[0].face = '新たなる女神の器';
  st.teams[1].members[0].char = 'ルヴィネ';
  st.teams[1].members[0].face = '新たなる女神の器';
  st.teams[1].members[1].char = 'フィオナ《魔王》';
  st.teams[1].members[1].face = 'クロトを継ぐ魔王';

  // Configure Team 1 workspace
  st.exLoop.timeStopReady = true;
  st.exLoop.timeline.steps = 24;
  st.exLoop.timeline.initRush = 88;
  st.exLoop.timeline.defaultActions = ['EX2', 'EX2', 'EX1', '普攻', '蓄力'];
  st.exLoop.timeline.initPositions = [1, 1, 2, 2, 2];
  st.exLoop.timeline.stepOverrides = { 2: { actions: { 0: 'EX2+' } } };
  st.exLoop.members[0].startAwake = true;
  st.exLoop.members[0].initAwakeGauge = 15;
  st.skillRecords = [{ char: 'ルヴィネ', face: '新たなる女神の器', skill: 'EX2', uses: 2, target: '自动', overrides: {} }];
  st.raid.round = 'r3';
  st.raid.adv1 = '光';
  st.raid.shield1Len = 7;
  st.raid.shield2Len = 6;
  st.raid.linkExLoop = false;
  st.raid.rows[0].actions[0] = 'EX2';
  st.damage.sourceMode = 'manual';
  st.damage.target = '敌1';
  st.score.clearSec = 42;

  // Switch to Team 2 -> should start with clean default workspace (NOT Team 1's values!)
  assert.equal(switchActiveTeam(st, 1, dbIndex), true);
  assert.equal(st.activeTeamIndex, 1);
  assert.equal(st.exLoop.timeStopReady, false, 'Team 2 starts with its own timeStopReady=false');
  assert.equal(st.exLoop.timeline.steps, 16, 'Team 2 starts with default steps=16');
  assert.equal(st.exLoop.timeline.initRush, 0, 'Team 2 starts with default initRush=0');
  assert.deepEqual(st.exLoop.timeline.defaultActions, ['EX1', 'EX1', 'EX2', 'EX1', '普攻'], 'Team 2 starts with default actions');
  assert.deepEqual(st.exLoop.timeline.initPositions, ['', '', '', '', ''], 'Team 2 starts with default initPositions');
  assert.deepEqual(st.exLoop.timeline.stepOverrides, {}, 'Team 2 starts with empty stepOverrides');
  assert.equal(st.skillRecords.length, 0, 'Team 2 starts with empty skillRecords');
  assert.equal(st.raid.round, 'r1', 'Team 2 starts with default raid round r1');
  assert.equal(st.raid.shield1Len, 10, 'Team 2 starts with default shield1Len 10');
  assert.equal(st.damage.sourceMode, 'timeline', 'Team 2 starts with default damage sourceMode');

  // Customize Team 2 workspace differently + update shared card enchant for ルヴィネ
  st.exLoop.timeline.steps = 30;
  st.exLoop.timeline.initRush = 120;
  st.exLoop.timeline.defaultActions = ['EX1', 'EX2', 'EX2', 'EX2', 'EX1'];
  st.exLoop.timeline.initPositions = [1, 1, 1, 2, 2];
  st.skillRecords = [{ char: 'フィオナ《魔王》', face: 'クロトを継ぐ魔王', skill: 'EX2+', uses: 1, target: '自动', overrides: {} }];
  st.raid.round = 'r2';
  st.raid.adv1 = '闇';
  st.raid.shield1Len = 8;
  st.score.clearSec = 55;
  setCardEnchants(st, 'ルヴィネ', '新たなる女神の器', {
    enchantType: '暴伤',
    enchantVal: 50,
    normalEnchants: [{ type: 'ATK', val: 14 }, { type: 'HP', val: 14 }, { type: '初期EX', val: 28 }],
  });

  // Switch back to Team 1 -> Team 1's entire workspace is restored intact, AND global enchant synced!
  assert.equal(switchActiveTeam(st, 0, dbIndex), true);
  assert.equal(st.exLoop.timeStopReady, true);
  assert.equal(st.exLoop.timeline.steps, 24);
  assert.equal(st.exLoop.timeline.initRush, 88);
  assert.deepEqual(st.exLoop.timeline.defaultActions, ['EX2', 'EX2', 'EX1', '普攻', '蓄力']);
  assert.deepEqual(st.exLoop.timeline.initPositions, [1, 1, 2, 2, 2]);
  assert.deepEqual(st.exLoop.timeline.stepOverrides, { 2: { actions: { 0: 'EX2+' } } });
  assert.equal(st.exLoop.members[0].startAwake, true);
  assert.equal(st.exLoop.members[0].initAwakeGauge, 15);
  assert.equal(st.skillRecords.length, 1);
  assert.equal(st.skillRecords[0].char, 'ルヴィネ');
  assert.equal(st.raid.round, 'r3');
  assert.equal(st.raid.shield1Len, 7);
  assert.equal(st.raid.shield2Len, 6);
  assert.equal(st.raid.rows[0].actions[0], 'EX2');
  assert.equal(st.damage.sourceMode, 'manual');
  assert.equal(st.score.clearSec, 42);
  assert.equal(st.teams[0].members[0].enchantType, '暴伤', 'Per-card global enchant still syncs across teams');

  // Backup export + import roundtrip preserves BOTH Team 1 & Team 2 workspaces
  const exported = exportBackupJson(st);
  const imported = importBackupJson(exported, createDefaultState()).state;
  assert.equal(imported.exLoop.timeline.steps, 24);
  assert.equal(imported.raid.shield1Len, 7);
  switchActiveTeam(imported, 1, dbIndex);
  assert.equal(imported.exLoop.timeline.steps, 30);
  assert.equal(imported.exLoop.timeline.initRush, 120);
  assert.deepEqual(imported.exLoop.timeline.defaultActions, ['EX1', 'EX2', 'EX2', 'EX2', 'EX1']);
  assert.deepEqual(imported.exLoop.timeline.initPositions, [1, 1, 1, 2, 2]);
  assert.equal(imported.skillRecords[0].char, 'フィオナ《魔王》');
  assert.equal(imported.raid.round, 'r2');
  assert.equal(imported.raid.adv1, '闇');
  assert.equal(imported.raid.shield1Len, 8);
  assert.equal(imported.score.clearSec, 55);

  // Resetting active team workspace (Team 2) does NOT touch Team 1
  resetActiveTeamWorkspace(imported);
  assert.equal(imported.exLoop.timeline.steps, 16);
  assert.equal(imported.skillRecords.length, 0);
  switchActiveTeam(imported, 0, dbIndex);
  assert.equal(imported.exLoop.timeline.steps, 24, 'Team 1 workspace unaffected by clearing Team 2');
  assert.equal(imported.skillRecords[0].char, 'ルヴィネ');
});

test('0CT timeline movement, dynamic HP% (100%->OH->300% FOH), HEAL pulls, post-return Sisters & repaired self-scope skills', () => {
  // 1. 0CT manual initPositions ([0, 0, 1, 1, 1]): Step #1 fires at T0 (dt=0), Step #2 at T1 (dt=1) with 1->0 & 5->4, pull floors at 1CT
  const zeroCtTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'シャロン', face: 'スイートホワイト', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlZero = simulateTimeline(dbIndex, zeroCtTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 3,
      initExOverride: 400,
      fohActive: true,
      initPositions: [0, 0, 1, 1, 1],
      defaultActions: ['普攻', '普攻', 'EX2', '普攻', '普攻'],
    },
  });
  assert.equal(tlZero.steps[0].totalCt, 0, 'Step #1 with 0CT start acts immediately at T0');
  assert.equal(tlZero.steps[0].dt, 0);
  assert.deepEqual(tlZero.steps[0].arrived, [0, 1]);
  assert.deepEqual(tlZero.steps[0].posAfter, [5, 5, 1, 1, 1], 'Slots 0,1 return to 5CT while 2,3,4 stay at 1CT');
  assert.equal(tlZero.steps[1].totalCt, 1, 'Step #2 advances 1CT (T1): 1->0 acts, 5->4 then pulled to 1CT floor');
  assert.equal(tlZero.steps[1].dt, 1);
  assert.deepEqual(tlZero.steps[1].arrived, [2, 3, 4]);
  // シャロン EX2 pulls 神族/雷 (slots 0=ルヴィネ 神族, 1=アナ 神族) from 4->1 (clamped at NOTES_ADVANCE_FLOOR=1, NOT 0!)
  assert.equal(tlZero.steps[1].posAfter[0], 1, 'Pull clamps at 1CT floor (never warps directly to 0CT)');
  assert.equal(tlZero.steps[1].posAfter[1], 1);
  assert.equal(tlZero.steps[2].totalCt, 2, 'Step #3 advances 1CT (T2): 1->0 slots 0,1 act immediately on next CT');
  assert.deepEqual(tlZero.steps[2].arrived, [0, 1]);

  // 2. Dynamic party HP% progression (fohActive: false):
  //    2a. せつな|愛遁チョコギフト EX2 heals +100% -> 1st cast reaches 200% (OH CT-15% fires, 300% FOH +6 pull DOES NOT);
  //        2nd cast reaches 300% (FOH!) -> 300% FOH +6 pull IMMEDIATELY fires!
  const setsunaTeam = {
    useStandardEquip: true,
    members: [
      { char: 'せつな', face: '愛遁チョコギフト', tier: 'C3' },
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSetsunaDyn = simulateTimeline(dbIndex, setsunaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      fohActive: false,
      initPositions: [0, 12, 10, 10, 10],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlSetsunaDyn.steps[0].partyHpPctAfter, 200, '1st せつな EX2 heals 100% -> 200% HP (not 300% FOH yet)');
  assert.equal(tlSetsunaDyn.steps[0].posAfter[1], 12, 'At 200% HP, 300% FOH +6 pull does NOT trigger');
  // Step #2: dt=5 (せつな returns to 5CT -> 0CT), フィオナ moves 12->7, 2nd せつな EX2 heals 200%->300% -> FOH +6 pull (7->1)!
  assert.equal(tlSetsunaDyn.steps[1].partyHpPctAfter, 300, '2nd せつな EX2 reaches 300% FOH');
  assert.equal(tlSetsunaDyn.steps[1].posAfter[1], 1, 'At 300% FOH, せつな EX2 +6 pull triggers (7->1)');

  //    2b. HEAL 开局OH 150% Over-Enchant -> starts at 250% HP -> ロロット EX2 heals +70% -> 300% FOH on Turn 1!
  const lolotteTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ロロット', face: '碧水のミューズ', tier: 'C3', enchantType: '开局OH', enchantVal: 150 },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }, // 神族 (+10% heal -> 50+20=+70%)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlLolotteOhEnch = simulateTimeline(dbIndex, lolotteTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: {
      steps: 1,
      initExOverride: 400,
      fohActive: false,
      initHealDrive: 'off',
      initPositions: [0, 10, 10, 10, 10],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlLolotteOhEnch.steps[0].partyHpPctAfter, 300, '开局OH 150% (250%) + ロロット EX2 (+70%) hits 300% FOH on Turn 1');
  assert.equal(tlLolotteOhEnch.steps[0].posAfter[2], 4, 'ロロット EX2 300% FOH +6 pull fires on Turn 1 (10->4)');

  //    2c. Non-heal OH-gated pull (エンジュ|ビーチバスター EX1) does NOT fire at 100% HP, DOES fire at FOH
  const enjuOhTeam = {
    useStandardEquip: true,
    members: [
      { char: 'エンジュ', face: 'ビーチバスター', tier: 'C3' },
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' }, // 魔族・水
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlEnjuNoOh = simulateTimeline(dbIndex, enjuOhTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, fohActive: false, initPositions: [0, 9, 10, 10, 10], defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  const tlEnjuOh = simulateTimeline(dbIndex, enjuOhTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, fohActive: true, initPositions: [0, 9, 10, 10, 10], defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlEnjuNoOh.steps[0].posAfter[1], 9, 'Non-heal OH-gated pull does NOT fire at 100% HP');
  assert.equal(tlEnjuOh.steps[0].posAfter[1], 5, 'Non-heal OH-gated pull fires +4 under OH/FOH (9->5)');

  //    2d. サラン《暴食》 EX2 drains overheal HP back to 100% when fohActive is false
  const saranTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ロロット', face: '碧水のミューズ', tier: 'C3', enchantType: '开局OH', enchantVal: 150 },
      { char: 'サラン《暴食》', face: '甘い幸せの魔将', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlSaran = simulateTimeline(dbIndex, saranTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: { steps: 1, initExOverride: 400, fohActive: false, initPositions: [0, 0, 10, 10, 10], defaultActions: ['EX2', 'EX2', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlSaran.steps[0].partyHpPctAfter, 100, 'サラン《暴食》 EX2 drains OH back to 100% after cast');

  // 3. Steady Mode evaluates HEAL OH/FOH/HD upgrades & gates (ルルゥ EX2 3->6, アナ EX1 5->7, ロロット EX2 FOH gate)
  const steadyHealTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ルルゥ', face: '炎宿せし宝石', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'ロロット', face: '碧水のミューズ', tier: 'C3' },
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const stHealOff = analyzeSteadyLoop(dbIndex, steadyHealTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}],
    timeline: { initHealDrive: 'off' },
    steady: {
      fohActive: false,
      beats: [
        { name: '拍1', actions: [{ slotIdx: 0, action: 'EX2' }, { slotIdx: 1, action: 'EX1' }, { slotIdx: 2, action: 'EX2' }] },
        { name: '拍2', actions: [{ slotIdx: 3, action: '普攻' }] },
      ],
    },
  });
  const stHealAuto = analyzeSteadyLoop(dbIndex, steadyHealTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}],
    timeline: { initHealDrive: 'auto' },
    steady: {
      fohActive: true,
      beats: [
        { name: '拍1', actions: [{ slotIdx: 0, action: 'EX2' }, { slotIdx: 1, action: 'EX1' }, { slotIdx: 2, action: 'EX2' }] },
        { name: '拍2', actions: [{ slotIdx: 3, action: '普攻' }] },
      ],
    },
  });
  const stHealOn = analyzeSteadyLoop(dbIndex, steadyHealTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}],
    timeline: { initHealDrive: 'always' },
    steady: {
      fohActive: true,
      beats: [
        { name: '拍1', actions: [{ slotIdx: 0, action: 'EX2' }, { slotIdx: 1, action: 'EX1' }, { slotIdx: 2, action: 'EX2' }] },
        { name: '拍2', actions: [{ slotIdx: 3, action: '普攻' }] },
      ],
    },
  });
  // For フィオナ (slot 3, 光/人間/魔法):
  // - fohActive:false: ルルゥ EX2 (+3魔法) + アナ EX1 (+5全) + ロロット EX2 (0, FOH gated) = 8
  // - fohActive:true, HD auto (timed 15CT): ルルゥ EX2 (+6魔法 OH) + アナ EX1 (+5全, HD expires) + ロロット EX2 (+6全 FOH) = 17
  // - fohActive:true, HD always (permanent): ルルゥ EX2 (+6魔法 OH) + アナ EX1 (+7全 HD) + ロロット EX2 (+6全 FOH) = 19
  assert.equal(stHealOff.members[3].advReceived, 8, 'Steady mode fohActive:false: ルルゥ(+3)+アナ(+5)+ロロット(0)=8');
  assert.equal(stHealAuto.members[3].advReceived, 17, 'Steady mode fohActive:true + timed HD auto: ルルゥ(+6)+アナ(+5)+ロロット(+6)=17');
  assert.equal(stHealOn.members[3].advReceived, 19, 'Steady mode fohActive:true + permanent HD always: ルルゥ(+6)+アナ(+7)+ロロット(+6)=19');

  // 4. All 7 previously-misclassified scope:"self" skills & Sister ラクシャ now pull allies properly
  const towaEx2 = dbIndex.skillByKey.get('トワ先生|聖夜に永遠の愛を|EX2');
  assert.equal(towaEx2.loop.notesAdvance[0].target.scope, 'filtered_allies');
  assert.deepEqual(towaEx2.loop.notesAdvance[0].target.filter.sort(), ['ヒール', '雷'].sort());
  const natashaEx2 = dbIndex.skillByKey.get('ナターシャ|吸血エンジェル？|EX2');
  assert.equal(natashaEx2.loop.notesAdvance[0].target.scope, 'filtered_allies');
  assert.deepEqual(natashaEx2.loop.notesAdvance[0].target.filter.sort(), ['ヒール', '炎'].sort());
  const towaTeam = {
    useStandardEquip: true,
    members: [
      { char: 'トワ先生', face: '聖夜に永遠の愛を', tier: 'C3' },
      { char: 'ロロット', face: '碧水のミューズ', tier: 'C3' }, // 水/ヒール -> pulled +7 by トワ先生!
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' }, // 光/ATK -> NOT pulled by トワ先生
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlTowa = simulateTimeline(dbIndex, towaTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: { steps: 1, initExOverride: 400, fohActive: true, initPositions: [0, 10, 10, 10, 10], defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'] },
  });
  assert.equal(tlTowa.steps[0].posAfter[1], 3, 'トワ先生|聖夜 EX2 pulls ヒール/雷 ally +7 (10->3)');
  assert.equal(tlTowa.steps[0].posAfter[2], 10, 'トワ先生|聖夜 EX2 does not pull non-ヒール/雷 ally');

  // アポロ(大人)|グロウンヒーロー EX1: awake-gated 闇/人間 pull
  const apolloEx1 = dbIndex.skillByKey.get('アポロ(大人)|グロウンヒーロー|EX1');
  assert.equal(apolloEx1.loop.notesAdvance[0].target.scope, 'filtered_allies');
  assert.equal(apolloEx1.loop.notesAdvance[0].gate?.awake, true);

  // ここあ|Magica2026 EX1: dual +4/+4 pulls parsed
  const cocoaEx1 = dbIndex.skillByKey.get('ここあ|Magica2026|EX1');
  assert.equal(cocoaEx1.loop.notesAdvance.length, 2, 'ここあ|Magica2026 EX1 parses both 4-note pulls');

  // アム|祝配の車力要塞 EX2: 3U upgrades pull 7 -> 10
  const amuEx2 = dbIndex.skillByKey.get('アム|祝配の車力要塞|EX2');
  assert.equal(amuEx2.loop.notesAdvance[0].unisonUpgrade?.minUnison, 3);
  assert.equal(amuEx2.loop.notesAdvance[0].unisonUpgrade?.min, 10);

  // ジュリエッテ|海風の貴族令嬢 EX2: base 10CT CT shorten at EX<300, upgraded to 25CT at EX>=300
  const julEx2 = dbIndex.skillByKey.get('ジュリエッテ|海風の貴族令嬢|EX2');
  assert.equal(julEx2.loop.ctMods[0].minEx, 0, 'ジュリエッテ EX2 base CT shorten is NOT gated by EX>=300');
  assert.equal(julEx2.loop.ctMods[0].durationCt, 10);
  assert.equal(julEx2.loop.ctMods[0].exDurationBonus?.minEx, 300);
  assert.equal(julEx2.loop.ctMods[0].exDurationBonus?.durationCt, 25);

  // 5. Post-return Sister リィベル (`unison_after`, targets 闇/魔法) pulls returned actors (5 -> 2 instead of wasted at 0CT!)
  const ribelTeam = {
    useStandardEquip: true,
    members: [
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },       // 魔法 (waiting at 10)
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' }, // 魔法 (acting at 0 -> returns 5 -> pulled to 2!)
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' }, // 闇/魔法, rightmost (acting at 0 -> returns 5 -> pulled to 2!)
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: 'リィベル',
    sister2: '',
  };
  const tlRibel = simulateTimeline(dbIndex, ribelTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}, {}],
    timeline: {
      steps: 1,
      initExOverride: 400,
      fohActive: true,
      initPositions: [10, 0, 0, 10, 10],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { sister1Trigger: 'on' } },
    },
  });
  assert.equal(tlRibel.steps[0].posAfter[1], 2, 'Sister リィベル fires AFTER unison actors return (5->2)');
  assert.equal(tlRibel.steps[0].posAfter[2], 2);
  assert.equal(tlRibel.steps[0].posAfter[0], 7, 'Sister リィベル also pulls non-acting 闇/魔法 ally (10->7)');

  // 6. Sister せつな【チョコ】 300% FOH CT shorten (魔族 -10%) fires ONLY when FOH is live
  const setsunaSisTeam = {
    useStandardEquip: true,
    members: [
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' }, // 魔族
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: 'せつな【チョコ】',
    sister2: '',
  };
  const tlSisFohOn = simulateTimeline(dbIndex, setsunaSisTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      fohActive: true,
      initPositions: [0, 10, 10, 10, 10],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { sister1Trigger: 'on' } },
    },
  });
  const tlSisFohOff = simulateTimeline(dbIndex, setsunaSisTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3' }, { tier: 'C3' }, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      fohActive: false,
      initPositions: [0, 10, 10, 10, 10],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { sister1Trigger: 'on' } },
    },
  });
  const fohEventOn = (tlSisFohOn.steps[0].sisterEvents || []).map((e) => e.text).join(' ');
  const fohEventOff = (tlSisFohOff.steps[0].sisterEvents || []).map((e) => e.text).join(' ');
  assert.match(fohEventOn, /CT缩短\d+%/, 'Sister せつな【チョコ】 applies FOH CT shorten when 300% FOH is live');
  assert.doesNotMatch(fohEventOff, /CT缩短\d+%/, 'Sister せつな【チョコ】 skips FOH CT shorten when HP is 100%');

  // 7. フィオナ《魔王》 awakening 觉退1 takes priority over ルルゥ EX1 (`match_front2`) & is consumed on that action (no leak!)
  const luluFionaTeam = {
    useStandardEquip: true,
    members: [
      { char: 'ルルゥ', face: '炎宿せし宝石', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'フィオナ《魔王》', face: '星を見るもの', tier: 'C3' },
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlLuluFiona = simulateTimeline(dbIndex, luluFionaTeam, {
    timeStopReady: true,
    members: [{}, {}, { initAwakeGauge: 14 }, {}, {}],
    timeline: {
      steps: 4,
      initExOverride: 400,
      fohActive: true,
      initPositions: [0, 0, 0, 1, 1],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // Step #1: フィオナ《魔王》 awakens -> pulls all 5 to 1CT (5U) & grants left-2 (ルルゥ, メルエル) 觉退1 (1 use)
  assert.deepEqual(tlLuluFiona.steps[0].posAfter, [1, 1, 1, 1, 1]);
  // Step #2 (5U): ルルゥ casts EX1 (3U+ match_front2), but 觉退1 takes priority -> returns to 1CT (NOT overwritten to 5CT!)
  const step2Lulu = tlLuluFiona.steps[1].actions.find((a) => a.slotIdx === 0);
  assert.equal(step2Lulu.executed, 'EX1');
  assert.equal(step2Lulu.returnCt, 1, '魔王退1 takes priority over ルルゥ EX1 match_front2 in 5U');
  assert.equal(step2Lulu.returnNote, '觉退1');
  assert.deepEqual(tlLuluFiona.steps[1].posAfter, [1, 1, 5, 5, 5], 'Both left-2 units (ルルゥ & メルエル) return to 1CT');
  // Step #3 (2U: ルルゥ + メルエル): 觉退1 was ALREADY consumed at Step #2, so ルルゥ (2U, <3U) returns to normal 5CT (no leak!)
  const step3Lulu = tlLuluFiona.steps[2].actions.find((a) => a.slotIdx === 0);
  assert.equal(step3Lulu.returnCt, 5, '觉退1 is cleanly consumed at Step #2 and never leaks to Step #3');
  assert.equal(step3Lulu.returnNote, '');
});

test('Per-step return CT override, exact random CT/pull-back-to-1CT probability & slot reorder preservation', () => {
  // 1. Exact discrete distribution over uniform raw CT [11..15] with 30% CT shorten -> {7: 1/5, 8: 1/5, 9: 2/5, 10: 1/5}
  const dist = buildReturnCtDistribution(11, 15, 0, 30, 0);
  assert.deepEqual(
    dist.map((e) => [e.ct, Math.round(e.prob * 100)]),
    [[7, 20], [8, 20], [9, 40], [10, 20]]
  );

  // 2. Non-time-stop timeline:
  //    Slot 0 (フィオナ|流星の姫君) with ctMinOverride=11, ctMaxOverride=15, extraCtShortenPct=30 -> natural retCt ∈ {7, 8, 9, 9, 10}
  //    Slot 1 (アナ|賀正ウェルカム) casts EX1 (+7 all-ally pull under FOH) at Step #2 (dt=1)
  //    Pull threshold to hit 1CT on Step #2: retCt - 1 - 7 <= 1 => retCt <= 9 => 4/5 = 80%!
  const probTeam = {
    useStandardEquip: true,
    members: [
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: '', face: '' },
      { char: '', face: '' },
      { char: '', face: '' },
    ],
    sister1: '',
    sister2: '',
  };
  // 2a. Auto (ctMode='max' -> retCt=10): Step #2 posAfter[0]=2 (misses 1CT under worst case), YET pullBackProbs[0] shows exact 80%!
  const tlAuto = simulateTimeline(dbIndex, probTeam, {
    timeStopReady: false,
    members: [{ ctMinOverride: 11, ctMaxOverride: 15, extraCtShortenPct: 30 }, {}, {}, {}, {}],
    timeline: {
      steps: 3,
      initExOverride: 400,
      fohActive: true,
      initHealDrive: 'on',
      initPositions: [0, 1, 10, 10, 10],
      defaultActions: ['普攻', 'EX1', '普攻', '普攻', '普攻'],
    },
  });
  const act1Auto = tlAuto.steps[0].actions[0];
  assert.equal(act1Auto.returnCt, 10);
  assert.equal(act1Auto.returnCtMin, 7);
  assert.equal(act1Auto.returnCtMax, 10);
  assert.equal(tlAuto.steps[1].posAfter[0], 2, 'Under worst-case CT15 -> ret10, Step #2 ends at 2CT (10-1-7=2)');
  const pb2Auto = tlAuto.steps[1].pullBackProbs[0];
  assert.equal(pb2Auto.probTo1, 0.8, 'Exact probability of being pulled back to 1CT on Step #2 is 4/5 = 80%');
  assert.equal(pb2Auto.pct, 80);
  assert.equal(pb2Auto.showBadge, true);
  assert.equal(act1Auto.nextPullBack.pct, 80, 'Action #1 back-annotated with Step #2 pull-back probability 80%');
  assert.equal(tlAuto.summary.chainPullBackProb, 0.8);

  // 2b. Manual per-step CT override: user changes Step #1 slot 0 returnCt to 9 -> Step #2 hits 1CT & Step #3 acts at T2,
  //     WHILE pullBackProbs[0] STILL accurately reports 80% (and manualRollProb = 80%)!
  const tlManual = simulateTimeline(dbIndex, probTeam, {
    timeStopReady: false,
    members: [{ ctMinOverride: 11, ctMaxOverride: 15, extraCtShortenPct: 30 }, {}, {}, {}, {}],
    timeline: {
      steps: 3,
      initExOverride: 400,
      fohActive: true,
      initHealDrive: 'on',
      initPositions: [0, 1, 10, 10, 10],
      defaultActions: ['普攻', 'EX1', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { returnCt: { 0: 9 } } },
    },
  });
  const act1Man = tlManual.steps[0].actions[0];
  assert.equal(act1Man.returnCt, 9);
  assert.equal(act1Man.autoReturnCt, 10);
  assert.equal(act1Man.isManualReturnCt, true);
  assert.equal(act1Man.manualRollProb, 0.8, 'Natural roll probability of <=9CT is 4/5 = 80%');
  assert.equal(tlManual.steps[1].posAfter[0], 1, 'With manual returnCt=9, Step #2 reaches 1CT (9-1-7=1)');
  assert.deepEqual(tlManual.steps[2].arrived, [0], 'Slot 0 acts on Step #3 at T2');
  assert.equal(tlManual.steps[1].pullBackProbs[0].probTo1, 0.8, 'Probability badge still reflects true 80% game odds');
  assert.equal(tlManual.steps[1].pullBackProbs[0].isManualSource, true);

  // 2b2. Turning `showStepCt: false` pauses manual returnCt overrides cleanly without deleting them
  const tlManualPaused = simulateTimeline(dbIndex, probTeam, {
    timeStopReady: false,
    showStepCt: false,
    members: [{ ctMinOverride: 11, ctMaxOverride: 15, extraCtShortenPct: 30 }, {}, {}, {}, {}],
    timeline: {
      steps: 3,
      initExOverride: 400,
      fohActive: true,
      initHealDrive: 'on',
      initPositions: [0, 1, 10, 10, 10],
      defaultActions: ['普攻', 'EX1', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { returnCt: { 0: 9 } } },
    },
  });
  assert.equal(tlManualPaused.steps[0].actions[0].returnCt, 10, 'showStepCt:false pauses manual returnCt override');
  assert.equal(tlManualPaused.steps[0].actions[0].isManualReturnCt, false);

  // 2c. Impossible manual CT override (natural retCt ∈ {12..14}, pull=+7 -> max reach is 12-1-7=4, so probTo1=0%):
  //     Even if user forces returnCt=5 so posAfter=1, pullBackProbs warns 0%!
  const tlImpossible = simulateTimeline(dbIndex, probTeam, {
    timeStopReady: false,
    members: [{ ctMinOverride: 12, ctMaxOverride: 14, extraCtShortenPct: 0 }, {}, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      fohActive: true,
      initHealDrive: 'on',
      initPositions: [0, 1, 10, 10, 10],
      defaultActions: ['普攻', 'EX1', '普攻', '普攻', '普攻'],
      stepOverrides: { 1: { returnCt: { 0: 5 } } },
    },
  });
  assert.equal(tlImpossible.steps[1].posAfter[0], 1);
  assert.equal(tlImpossible.steps[1].pullBackProbs[0].probTo1, 0, 'Impossible manual roll shows 0% probability');
  assert.equal(tlImpossible.steps[1].pullBackProbs[0].showBadge, true, '0% warning badge shown on manual 1CT');

  // 3. Slot reordering (`moveTeamSlot`) losslessly remaps `stepOverrides[step].returnCt`
  const st = createDefaultState();
  st.teams[0].members[0] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3' };
  st.teams[0].members[1] = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' };
  st.exLoop.timeline.stepOverrides = { 1: { returnCt: { 0: 8 } } };
  moveTeamSlot(st, 0, 1);
  assert.deepEqual(st.exLoop.timeline.stepOverrides[1].returnCt, { 1: 8 }, 'moveTeamSlot remaps per-step returnCt override');
});

test('Default Total War gimmick damage reduction: R1/R2 (non-adv 90%) & R3 (non-adv single 100%/AoE 90%, adv single 50%/AoE 0%)', () => {
  const mkState = (round, adv1, adv2 = '') => {
    const st = createDefaultState();
    st.damage.sourceMode = 'manual';
    st.damage.autoRaidMechCut = true;
    st.raid.round = round;
    st.raid.adv1 = adv1;
    st.raid.adv2 = adv2;
    // Slot 0: 光/神族 ルヴィネ EX2+ (全体 AoE)
    // Slot 1: 光/人間 フィオナ|初日の出を迎えて EX2 (单体 Single)
    // Slot 2: 水/魔族 サーシャ|アイスクイーン EX2 (单体 Single)
    // Slot 3: 闇/魔族 フィオナ《魔王》|星を見るもの EX2 (全体 AoE)
    st.teams[0].members[0] = { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' };
    st.teams[0].members[1] = { char: 'フィオナ', face: '初日の出を迎えて', tier: 'C3' };
    st.teams[0].members[2] = { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' };
    st.teams[0].members[3] = { char: 'フィオナ《魔王》', face: '星を見るもの', tier: 'C3' };
    st.damage.slots[0].skill = 'EX2+'; // 全体
    st.damage.slots[1].skill = 'EX2';  // 单体
    st.damage.slots[2].skill = 'EX1';  // 单体
    st.damage.slots[3].skill = 'EX2';  // 全体
    st.damage.unison.leader = 2;       // Slot 1 (光/人間, 单体 EX2) as leader to verify Unison uses AoE (0%), NOT 50%!
    return st;
  };

  // 1. R1 (adv1='光'): 光 slots 0,1 -> 0%, non-adv 闇 slots 2,3 -> 90% (skill, normal, unison)
  const stR1 = mkState('r1', '光');
  const resR1 = evaluateDamage(dbIndex, stR1);
  assert.equal(resR1.charResults[0].mechCut, 0, 'R1 adv AoE skill = 0%');
  assert.equal(resR1.charResults[0].normalMechCut, 0, 'R1 adv normal = 0%');
  assert.equal(resR1.charResults[1].mechCut, 0, 'R1 adv single skill = 0%');
  assert.equal(resR1.charResults[2].mechCut, 90, 'R1 non-adv single skill = 90%');
  assert.equal(resR1.charResults[2].normalMechCut, 90, 'R1 non-adv normal = 90%');
  assert.equal(resR1.charResults[3].mechCut, 90, 'R1 non-adv AoE skill = 90%');

  // 2. R2 (adv1='魔族' race advantage!): 魔族 slots 2,3 -> 0%, non-魔族 slots 0,1 -> 90%
  const stR2 = mkState('r2', '魔族');
  const resR2 = evaluateDamage(dbIndex, stR2);
  assert.equal(resR2.charResults[0].mechCut, 90, 'R2 non-adv race = 90%');
  assert.equal(resR2.charResults[1].mechCut, 90, 'R2 non-adv race = 90%');
  assert.equal(resR2.charResults[2].mechCut, 0, 'R2 adv race (魔族) = 0%');
  assert.equal(resR2.charResults[3].mechCut, 0, 'R2 adv race (魔族) = 0%');
  assert.equal(resR2.unison.enemies[0].cut, 90, 'R2 non-adv leader Unison = 90%');

  // 3. R3 (adv1='光'):
  //    - Slot 0 (光, 全体 EX2+): skill=0%, normal(单体)=50%, unison(全体)=0%
  //    - Slot 1 (光, 单体 EX2):  skill=50%, normal(单体)=50%, unison(全体)=0%!
  //    - Slot 2 (闇, 单体 EX2):  skill=100% (1 dmg/hit), normal(单体)=100% (1 dmg), unison(全体)=90%
  //    - Slot 3 (闇, 全体 EX2):  skill=90%, normal(单体)=100% (1 dmg), unison(全体)=90%
  const stR3 = mkState('r3', '光');
  const resR3 = evaluateDamage(dbIndex, stR3);
  assert.equal(resR3.charResults[0].mechCut, 0, 'R3 adv AoE skill = 0%');
  assert.equal(resR3.charResults[0].normalMechCut, 50, 'R3 adv normal (single) = 50%');
  assert.equal(resR3.charResults[1].mechCut, 50, 'R3 adv single skill = 50%');
  assert.equal(resR3.charResults[1].normalMechCut, 50, 'R3 adv normal = 50%');
  assert.equal(resR3.charResults[1].unisonMechCut, 0, 'R3 adv leader Unison (AoE) = 0% (NOT 50%!)');
  assert.equal(resR3.unison.enemies[0].cut, 0, 'R3 Unison uses leader AoE gimmick reduction (0%)');
  assert.equal(resR3.charResults[2].mechCut, 100, 'R3 non-adv single skill = 100%');
  assert.equal(resR3.charResults[2].normalMechCut, 100, 'R3 non-adv normal = 100%');
  assert.equal(resR3.charResults[2].normalExp, 1, 'R3 non-adv normal 100% cut clamps damage to 1');
  assert.equal(resR3.charResults[3].mechCut, 90, 'R3 non-adv AoE skill = 90%');
  assert.equal(resR3.charResults[3].normalMechCut, 100, 'R3 non-adv normal (single) = 100%');
  assert.equal(resR3.charResults[3].normalExp, 1);

  // 4. R3 Timeline-CT damage mode applies the exact same rules automatically
  stR3.damage.sourceMode = 'timeline';
  stR3.exLoop.members.forEach((em) => { em.equipExUp = 250; });
  stR3.exLoop.timeline.initPositions = [0, 0, 1, 1, 10];
  stR3.exLoop.timeline.defaultActions = ['EX2', 'EX2', 'EX1', 'EX2', '普攻'];
  stR3.exLoop.timeline.initExOverride = 400;
  const tlR3 = simulateTimeline(dbIndex, stR3.teams[0], stR3.exLoop, null, stR3.raid);
  const resTlR3Step1 = evaluateTimelineDamage(dbIndex, stR3, tlR3, 1);
  const resTlR3Step2 = evaluateTimelineDamage(dbIndex, stR3, tlR3, 2);
  assert.equal(resTlR3Step1.charResults[0].mechCut, 0, 'Timeline R3 adv AoE = 0%');
  assert.equal(resTlR3Step1.charResults[0].normalMechCut, 50, 'Timeline R3 adv normal = 50%');
  assert.equal(resTlR3Step1.charResults[1].mechCut, 50, 'Timeline R3 adv single = 50%');
  assert.equal(resTlR3Step2.charResults[2].mechCut, 100, 'Timeline R3 non-adv single = 100%');
  assert.equal(resTlR3Step2.charResults[3].mechCut, 90, 'Timeline R3 non-adv AoE = 90%');

  // 5. Manual override & disabling autoRaidMechCut
  stR3.damage.sourceMode = 'manual';
  stR3.damage.slots[2].mechCut = 0;
  const resManualOvr = evaluateDamage(dbIndex, stR3);
  assert.equal(resManualOvr.charResults[2].mechCut, 0, 'Explicit manual mechCut=0 overrides R3 100% auto');
  assert.equal(resManualOvr.charResults[2].mechCutSource, 'manual');

  stR3.damage.slots[2].mechCut = '';
  stR3.damage.autoRaidMechCut = false;
  const resAutoOff = evaluateDamage(dbIndex, stR3);
  assert.equal(resAutoOff.charResults[2].mechCut, 0, 'Disabling autoRaidMechCut reverts blank mechCut to 0%');
  assert.equal(resAutoOff.charResults[1].mechCut, 0);
});

test('Sister gauge continues recharging in the same CT after triggering (pre-action, mid-step EX, post-return, solo 1U)', () => {
  const baseTeam = {
    name: 'SisterSameCtChargeTest',
    autoBaseStats: true,
    members: [
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
      { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' },
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
      { char: 'フィオナ《魔王》', face: '星を見るもの', tier: 'C3' },
    ],
    sister1: 'ヴィーナス', // pre-action unison_arrive, max 200
    sister2: 'ヴィーナス【神光】', // mid-step ex2_used, max 250
  };

  // 1. 5U with 4 EX casts:
  //    - ヴィーナス (max 200, unison_arrive) fires before actors -> 5*15.5 + 4*15.5 + 4.5 = 144/200 (72%) in same CT!
  //    - ヴィーナス【神光】 (max 250, ex2_used) fires on Actor 0 EX2 -> remaining 4 actors (4*15.5 + 3*15.5) + unison 4.5 = 113/250 (45%) in same CT!
  const tl5u = simulateTimeline(dbIndex, baseTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 120 })),
    timeline: {
      steps: 5,
      initExOverride: 400,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [0, 0, 0, 0, 0],
      defaultActions: ['EX2', 'EX1', 'EX1', 'EX1', '普攻'],
    },
  });
  const s1 = tl5u.steps[0];
  assert.equal(s1.sisterEvents.length, 2, 'Both Sisters fire on step 1');
  assert.equal(s1.sisterGaugeInfo[0].val, 144, 'Pre-action ヴィーナス recharges 5*15.5 + 4*15.5 + 4.5 = 144/200 in same CT');
  assert.equal(s1.sisterGaugesAfter[0], 72);
  assert.equal(s1.sisterGaugeInfo[1].val, 113, 'Mid-step ヴィーナス【神光】 (fired on Actor 0 EX2) recharges 4*15.5 + 3*15.5 + 4.5 = 113/250 in same CT');
  assert.equal(s1.sisterGaugesAfter[1], 45);

  // 2. Solo 1U casting EX2 with ex2_used Sister -> no trailing actors & no unison -> ends at 0 (no double-dip from triggering EX2)
  const tlSolo = simulateTimeline(dbIndex, baseTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 120 })),
    timeline: {
      steps: 5,
      initExOverride: 400,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [0, 10, 10, 10, 10],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlSolo.steps[0].sisterEvents.filter((e) => e.slotIndex === 1).length, 1, 'Solo EX2 fires ヴィーナス【神光】');
  assert.equal(tlSolo.steps[0].sisterGaugeInfo[1].val, 0, 'Solo EX2 does not double-dip Sister gauge after triggering');

  // 3. Post-return unison_after Sister (リィベル, max 250, requires rightmost ally in unison):
  //    Unison Attack (+4.5) runs BEFORE unison_after fires, so:
  //    (a) at 100%, firing at end of CT resets cleanly to 0;
  //    (b) at 86% (215/250), 2 normals (+31 -> 246) is still < 250, and Unison Attack (+4.5 -> 250) fills & fires リィベル!
  const ribelTeam = { ...baseTeam, sister1: 'リィベル', sister2: '' };
  const tlRibel = simulateTimeline(dbIndex, ribelTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 120 })),
    timeline: {
      steps: 5,
      initExOverride: 400,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [0, 10, 10, 10, 0],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlRibel.steps[0].sisterEvents.length, 1, 'unison_after Sister リィベル fires on step 1');
  assert.equal(tlRibel.steps[0].sisterGaugeInfo[0].val, 0, 'unison_after Sister firing after Unison Attack ends CT at 0');

  const tlRibelFill = simulateTimeline(dbIndex, ribelTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 120 })),
    timeline: {
      steps: 5,
      initExOverride: 400,
      sisterActiveMode: 'auto',
      sisterInitGauge: 86, // 215/250 + 2*15.5 (246) + 4.5 unison (250) -> triggers unison_after!
      initPositions: [0, 10, 10, 10, 0],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlRibelFill.steps[0].sisterEvents.length, 1, 'Unison Attack +4.5 completes 246->250 and fires unison_after リィベル');
  assert.equal(tlRibelFill.steps[0].sisterGaugeInfo[0].val, 0);
});

test('v3.1.2 Codex review fixes (#01 live OH scaling, #02 1CT tail validation, #03 single-enemy stun cap, #04 range & R3 parity)', () => {
  // #01A: Solo プリムラ EX2 — fohActive=false (HP 100% -> OH 0) gives 2100%, fohActive=true (HP 300% -> OH 200) gives 4200%
  // even while manual slot ds.overheal remains 200!
  const makeOhState = (members, actions, fohActive) => {
    const st = createDefaultState();
    st.teams[0].members = [0, 1, 2, 3, 4].map((i) => members[i] || { char: '', face: '', tier: 'C3' });
    st.damage.sourceMode = 'timeline';
    st.damage.autoRaidMechCut = false;
    st.damage.timelineEvalStep = 1;
    st.exLoop.timeline.steps = 5;
    st.exLoop.timeline.fohActive = fohActive;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initPositions = members.map((_, i) => (i < actions.length ? 0 : 10));
    st.exLoop.timeline.defaultActions = [0, 1, 2, 3, 4].map((i) => actions[i] || '普攻');
    return st;
  };
  const primula = { char: 'プリムラ', face: '反転せし白き終末', tier: 'C3' };
  const tryph = { char: 'トリュファイナ', face: '光と再生の魔女', tier: 'C3' };
  const magChii = { char: 'マグダレナ（ちぃ）', face: '境界の幼アバター', tier: 'C3' };
  const anaHeal = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' };

  const stOhOff = makeOhState([primula], ['EX2'], false);
  const tlOhOff = simulateTimeline(dbIndex, stOhOff.teams[0], stOhOff.exLoop, null, stOhOff.raid);
  const resOhOff = evaluateTimelineDamage(dbIndex, stOhOff, tlOhOff, 1);
  assert.equal(tlOhOff.steps[0].actions[0].partyHpPctBeforeCast, 100);
  assert.equal(resOhOff.charResults[0].skillTotalRate, 2100, 'FOH off (HP 100%, OH 0) -> プリムラ EX2 = 2100%');

  const stOhOn = makeOhState([primula], ['EX2'], true);
  const tlOhOn = simulateTimeline(dbIndex, stOhOn.teams[0], stOhOn.exLoop, null, stOhOn.raid);
  const resOhOn = evaluateTimelineDamage(dbIndex, stOhOn, tlOhOn, 1);
  assert.equal(tlOhOn.steps[0].actions[0].partyHpPctBeforeCast, 300);
  assert.equal(resOhOn.charResults[0].skillTotalRate, 4200, 'FOH on (HP 300%, OH 200) -> プリムラ EX2 = 4200%');
  assert.ok(resOhOn.charResults[0].skillExp > resOhOff.charResults[0].skillExp * 1.9, 'OH=200 deals ~2x OH=0 damage');

  // #01B: マグダレナ（ちぃ） deals damage BEFORE her own post-damage heal (at HP 100%, rate = 300%, NOT boosted by self-heal)
  const stMag = makeOhState([magChii], ['EX2'], false);
  const tlMag = simulateTimeline(dbIndex, stMag.teams[0], stMag.exLoop, null, stMag.raid);
  const resMag = evaluateTimelineDamage(dbIndex, stMag, tlMag, 1);
  assert.equal(tlMag.steps[0].actions[0].partyHpPctBeforeCast, 100);
  assert.ok(tlMag.steps[0].actions[0].partyHpPctAfterCast > 100, 'マグダレナ（ちぃ） heals party after dealing damage');
  assert.equal(resMag.charResults[0].skillTotalRate, 300, 'Damage resolves before self-heal (300% at HP 100%)');

  // #01C: Intra-unison order: healer heals (EX1 90EX) -> プリムラ consumes live OH for boosted rate -> trailing トリュファイナ sees drained HP 100%!
  const stOrder = makeOhState([anaHeal, primula, tryph], ['EX1', 'EX2', 'EX2'], false);
  stOrder.exLoop.timeline.initHealDrive = 'off';
  const tlOrder = simulateTimeline(dbIndex, stOrder.teams[0], stOrder.exLoop, null, stOrder.raid);
  const resOrder = evaluateTimelineDamage(dbIndex, stOrder, tlOrder, 1);
  const primHpBefore = tlOrder.steps[0].actions[1].partyHpPctBeforeCast;
  assert.ok(primHpBefore > 100, `Preceding healer raises HP > 100% before プリムラ casts (got ${primHpBefore}%)`);
  assert.equal(
    resOrder.charResults[1].skillTotalRate,
    Math.round(2100 + (primHpBefore - 100) * 10.5),
    'プリムラ uses live post-heal OH% in the same unison'
  );
  assert.equal(tlOrder.steps[0].actions[2].partyHpPctBeforeCast, 100, 'プリムラ drains OH back to 100% before trailing トリュファイナ');
  assert.equal(resOrder.charResults[2].skillTotalRate, 2400, 'Trailing トリュファイナ receives OH=0 -> 2400%');

  // #02: Exact Codex 1CT convergence counterexample (with standard GOD enchants: step 23 repeats step 20,
  //      but step 31 has dt=3 -> MUST revoke loopDetectedAt and report brokenAtStep = 31!)
  const ceSt = createDefaultState();
  const ceDefs = [
    { char: '梨緒', face: '霹靂の射手' },
    { char: 'アナ', face: 'ソルヴアーチャー' },
    { char: 'ルヴィネ', face: '新たなる女神の器' },
    { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー' },
    { char: 'メルエル《極光》', face: 'サーヴァントノヴァ' },
  ];
  ceDefs.forEach((d, idx) => {
    Object.assign(ceSt.teams[0].members[idx], d);
  });
  upgradeLegacyCardEnchants(ceSt, dbIndex);
  ceSt.exLoop.timeline.steps = 40;
  ceSt.exLoop.timeline.defaultActions = ['EX2', '普攻', 'EX2', 'EX1', '普攻'];
  const tlCe = simulateTimeline(dbIndex, ceSt.teams[0], ceSt.exLoop, evaluateDamage(dbIndex, ceSt), ceSt.raid);
  assert.equal(tlCe.summary.loopDetectedAt, null, 'Candidate cycle broken (dt>1) MUST NOT claim sustained 1CT convergence');
  assert.equal(tlCe.summary.positionRepeatAt?.brokenAtStep, 29, 'First breaking step (#29 with ★5 UA initial gauges) is reported cleanly');

  // #03: Single-enemy stunnedEnemies cap for メルエル《極光》 EX2+
  const meruTeam = {
    name: 'MeruSingleEnemyTest',
    autoBaseStats: true,
    members: [{ char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, {}, {}, {}, {}],
    sister1: '',
    sister2: '',
  };
  const tlMeru1 = simulateTimeline(
    dbIndex,
    meruTeam,
    {
      timeStopReady: true,
      members: [{ tier: 'C3', startAwake: true }, {}, {}, {}, {}],
      timeline: { steps: 5, initExOverride: 300, defaultActions: ['EX2（强化）', '普攻', '普攻', '普攻', '普攻'] },
    },
    null,
    { round: 'r1', adv1: '', adv2: '', enemies: 1 }
  );
  assert.equal(tlMeru1.steps[0].actions[0].spent, 170, 'Single-enemy raid caps stunnedEnemies to 1 -> メルエル EX2+ costs 170 EX (180-10)');

  // #04: Normalized skill ranges & R3 gimmick reduction parity
  const stR3Fix = createDefaultState();
  stR3Fix.raid = { ...stR3Fix.raid, round: 'r3', adv1: '光', adv2: '', enemies: 5 };
  stR3Fix.damage.sourceMode = 'manual';
  stR3Fix.damage.autoRaidMechCut = true;
  stR3Fix.damage.enemyCount = 5;
  stR3Fix.damage.target = '敌3';
  stR3Fix.teams[0].members = [
    { char: 'ヨミ', face: '爆裂破邪の巫女', tier: 'C3' }, // 闇 EX1 -> 单体
    { char: 'マハムート', face: '宵闇の極星', tier: 'C3' }, // 闇 EX1 -> 单体
    { char: 'マリオン', face: 'ドールズマスター', tier: 'C3' }, // 闇 EX1 -> 单体
    { char: 'ネーゼマイン', face: 'トラップボマー', tier: 'C3' }, // 闇 EX2 -> 全体
    { char: '環', face: 'お気楽バイト天使', tier: 'C3' }, // 炎 EX2 -> ノーツ范围 (R3 AoE = 90%)
  ];
  stR3Fix.damage.slots[0].skill = 'EX1';
  stR3Fix.damage.slots[1].skill = 'EX1';
  stR3Fix.damage.slots[2].skill = 'EX1';
  stR3Fix.damage.slots[3].skill = 'EX2';
  stR3Fix.damage.slots[4].skill = 'EX2';
  const resR3Fix = evaluateDamage(dbIndex, stR3Fix);
  for (const idx of [0, 1, 2]) {
    assert.equal(resR3Fix.charResults[idx].skillRange, '单体', `Slot ${idx} range normalized to 单体`);
    assert.equal(resR3Fix.charResults[idx].mechCut, 100, `Slot ${idx} non-adv R3 single skill gets 100% cut`);
    assert.equal(resR3Fix.charResults[idx].skillExp, resR3Fix.charResults[idx].skillHits, '100% cut clamps damage to 1 per hit');
  }
  assert.equal(resR3Fix.charResults[3].skillRange, '全体', 'ネーゼマイン EX2 range normalized to 全体');
  assert.equal(resR3Fix.charResults[3].mechCut, 90, 'ネーゼマイン EX2 non-adv R3 AoE gets 90% cut');
  assert.equal(resR3Fix.charResults[3].perEnemy.filter((e) => e.hitMask).length, 5, 'ネーゼマイン EX2 hits all 5 enemies');
  assert.equal(resR3Fix.charResults[4].mechCut, 90, 'ノーツ范围 non-adv R3 AoE gets 90% cut');
});

test('Sync EX Loop to manual Skill Table strictly excludes expired EX/Sister/state buffs and caps mixed-duration sub-effects', () => {
  // Build a 10-step timeline spanning > 30 CT where:
  // - Step 1 (T=0CT): Slot 0 (ルヴィネ) casts EX2 (20CT + 10CT? or 15CT) and Sister ルヴィネ (15CT active) triggers once on step 1
  // - Steps 2..10: everyone uses 普攻 so by the final step (T >= 30CT), BOTH step-1 EX buff and step-1 Sister active have EXPIRED!
  const st = createDefaultState();
  st.teams[0].members = [
    { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
    { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
    { char: '', face: '', tier: 'C3' },
    { char: '', face: '', tier: 'C3' },
    { char: '', face: '', tier: 'C3' },
  ];
  st.teams[0].sister1 = 'ルヴィネ'; // 15CT active buff on EX 300+ -> 299-
  st.exLoop.timeStopReady = true;
  st.exLoop.timeline.steps = 10;
  st.exLoop.timeline.initExOverride = 400;
  st.exLoop.timeline.sisterInitGauge = 100;
  st.exLoop.timeline.initPositions = [0, 0, 10, 10, 10];
  st.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
  // Only cast EX2 on step 1 (T=0CT); steps 2..10 are pure 普攻 (5CT each -> final step T=45CT!)
  st.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX2' } } };

  const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, null, st.raid);
  const lastStep = tl.steps[tl.steps.length - 1];
  assert.ok(lastStep.totalCt >= 35, `Final step elapsed well past 15CT/20CT (T=${lastStep.totalCt}CT)`);

  // Syncing at step 1 (T=0CT) MUST include both ルヴィネ EX2 and Sister ルヴィネ active
  const synAt1 = buildSyncedSkillRecords(dbIndex, tl, [], 30, 1);
  assert.ok(synAt1.records.some((r) => r.char === 'ルヴィネ' && r.skill === 'EX2'), 'Step 1 sync includes ルヴィネ EX2');
  assert.ok(synAt1.records.some((r) => r.char === 'シスター' && r.face === 'ルヴィネ' && r.skill === 'アクティブ'), 'Step 1 sync includes Sister ルヴィネ active');

  // Syncing at final step (T=45CT) MUST exclude both expired ルヴィネ EX2 AND expired Sister ルヴィネ active!
  const synAtEnd = buildSyncedSkillRecords(dbIndex, tl, [], 30);
  assert.equal(synAtEnd.records.some((r) => r.char === 'ルヴィネ' && r.skill === 'EX2'), false, 'Expired ルヴィネ EX2 excluded at final step');
  assert.equal(
    synAtEnd.records.some((r) => r.char === 'シスター' && r.face === 'ルヴィネ' && r.skill === 'アクティブ'),
    false,
    'Expired Sister ルヴィネ active excluded at final step'
  );
  assert.ok(synAtEnd.expiredSkipped >= 2, `Reported >= 2 expired skills filtered (got ${synAtEnd.expiredSkipped})`);

  // Mixed-duration sub-effects test: find a base EX1/EX2 skill with two buff effects having different CT durations (one short <=15CT, one long >=30CT)
  const mixedSk = db.skills.find((sk) => {
    if (sk.isSister || !['EX1', 'EX2'].includes(sk.skill) || !sk.effects || sk.effects.length < 2) return false;
    const durs = sk.effects.filter((e) => e.type && e.type !== '不使用' && e.durationCt > 0).map((e) => e.durationCt);
    return durs.length >= 2 && Math.min(...durs) <= 15 && Math.max(...durs) >= 30;
  });
  assert.ok(mixedSk, 'Found a multi-duration skill in DB for sub-effect expiration parity');
  const shortEff = mixedSk.effects.find((e) => e.type && e.type !== '不使用' && e.durationCt > 0 && e.durationCt <= 15);
  const longEff = mixedSk.effects.find((e) => e.type && e.type !== '不使用' && e.durationCt >= 30);
  const stMix = createDefaultState();
  stMix.teams[0].members[0] = { char: mixedSk.name, face: mixedSk.title, tier: 'C3' };
  stMix.exLoop.timeStopReady = true;
  stMix.exLoop.timeline.steps = 6; // T = 0, 5, 10, 15, 20, 25 -> at step 5 (T=20CT): shortEff (<=15CT) expired, longEff (>=30CT) alive!
  stMix.exLoop.timeline.initExOverride = 400;
  stMix.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stMix.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
  stMix.exLoop.timeline.stepOverrides = { 1: { actions: { 0: mixedSk.skill } } };
  const tlMix = simulateTimeline(dbIndex, stMix.teams[0], stMix.exLoop, null, stMix.raid);
  const synMix = buildSyncedSkillRecords(dbIndex, tlMix, [], 30, 5); // T=20CT
  const mixRec = synMix.records.find((r) => r.char === mixedSk.name && r.skill === mixedSk.skill);
  assert.ok(mixRec, `Skill ${mixedSk.key} kept at T=20CT because long sub-effect (${longEff.durationCt}CT) is still alive`);
  assert.equal(mixRec.overrides?.[shortEff.slot]?.cap, 0, `Expired short sub-effect (${shortEff.durationCt}CT) explicitly capped to 0`);
  // Verify manual evaluateDamage evaluates expired sub-effect to 0 layers / 0% contrib!
  stMix.damage.sourceMode = 'manual';
  stMix.skillRecords = synMix.records;
  const manualRes = evaluateDamage(dbIndex, stMix);
  const evRec = manualRes.evaluatedRecords.find((er) => er.key === mixedSk.key || er.record?.skill === mixedSk.skill) || manualRes.evaluatedRecords[0];
  const shortEv = evRec.slots.find((sl) => sl.slot === shortEff.slot);
  const longEv = evRec.slots.find((sl) => sl.slot === longEff.slot);
  assert.equal(shortEv.layers, 0, 'Manual Damage Calc gives 0 layers to expired sub-effect');
  assert.equal(shortEv.contrib, 0, 'Manual Damage Calc gives 0% contrib to expired sub-effect');
  assert.equal(longEv.layers, 1, 'Manual Damage Calc preserves 1 alive layer for still-active long sub-effect');

  // Full 5-member parity check: syncing records + damageSnapshot matches timeline main DPS & Unison damage exactly!
  const stPar = createDefaultState();
  [
    { char: '梨緒', face: '霹靂の射手' },
    { char: 'アナ', face: '賀正ウェルカム' },
    { char: 'ルヴィネ', face: '新たなる女神の器' },
    { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー' },
    { char: 'メルエル《極光》', face: 'サーヴァントノヴァ' },
  ].forEach((d, idx) => Object.assign(stPar.teams[0].members[idx], d));
  stPar.teams[0].sister1 = 'ヴィーナス';
  stPar.teams[0].sister2 = 'ルヴィネ';
  upgradeLegacyCardEnchants(stPar, dbIndex);
  stPar.exLoop.timeStopReady = true;
  stPar.exLoop.timeline.steps = 10;
  stPar.exLoop.timeline.initPositions = [0, 0, 0, 1, 1];
  stPar.exLoop.timeline.defaultActions = ['EX1', 'EX2', 'EX2', 'EX2', 'EX2'];
  const tlPar = simulateTimeline(dbIndex, stPar.teams[0], stPar.exLoop, evaluateDamage(dbIndex, stPar), stPar.raid);
  const tlDmg = evaluateTimelineDamage(dbIndex, stPar, tlPar);
  const synPar = buildSyncedSkillRecords(dbIndex, tlPar, [], 30);
  const stManPar = structuredClone(stPar);
  stManPar.damage.sourceMode = 'manual';
  stManPar.skillRecords = synPar.records;
  for (let si = 0; si < 5; si++) Object.assign(stManPar.damage.slots[si], synPar.damageSnapshot.slots[si]);
  stManPar.damage.unison.leader = synPar.damageSnapshot.unisonLeader;
  stManPar.damage.unison.rush = synPar.damageSnapshot.unisonRush;
  const manDmg = evaluateDamage(dbIndex, stManPar);
  assert.equal(
    manDmg.charResults[4].skillExp,
    tlDmg.charResults[4].skillExp,
    'Synced manual mode matches EX-axis main DPS (メルエル) skill damage to the exact digit'
  );
  assert.equal(
    manDmg.unison.exp,
    tlDmg.unison.exp,
    'Synced manual mode matches EX-axis Unison damage to the exact digit'
  );
  assert.equal(manDmg.charResults[1].skillExp, 0, 'Non-acting Slot 1 stays 0 in synced manual mode');
  assert.equal(manDmg.charResults[2].skillExp, 0, 'Non-acting Slot 2 stays 0 in synced manual mode');
});

test('v3.1.2 Codex round-2 fixes (#01 skill cooldowns, #02 charge isolation, #03 sync conditions, #04 charged extra hits, #05 opening FOH OH drain, #06 steady single-enemy stun cap)', () => {
  // #01A: アポロ|流星ライダー EX1 has 4CT cooldown -> T=0 casts EX1, T=1/2/3 blocked by cooldown, T=4 casts EX1 again; NEVER fake 1CT loop!
  const stApollo = createDefaultState();
  stApollo.teams[0].members[0] = { char: 'アポロ', face: '流星ライダー', tier: 'C3' };
  upgradeLegacyCardEnchants(stApollo, dbIndex);
  stApollo.exLoop.timeline.steps = 16;
  stApollo.exLoop.timeline.initExOverride = 400;
  stApollo.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stApollo.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
  const tlApollo = simulateTimeline(dbIndex, stApollo.teams[0], stApollo.exLoop, null, stApollo.raid);
  const apolloEx1Cts = tlApollo.steps
    .filter((s) => s.actions.some((a) => a.slotIdx === 0 && a.executed === 'EX1'))
    .map((s) => s.totalCt);
  assert.ok(apolloEx1Cts.length >= 2, 'アポロ casts EX1 multiple times across 16 steps');
  for (let k = 1; k < apolloEx1Cts.length; k++) {
    assert.ok(apolloEx1Cts[k] - apolloEx1Cts[k - 1] >= 4, `アポロ EX1 cooldown >= 4CT (${apolloEx1Cts[k - 1]} -> ${apolloEx1Cts[k]})`);
  }
  assert.equal(tlApollo.summary.loopDetectedAt, null, 'Cooldown-interrupted アポロ EX1 axis MUST NOT claim sustained 1CT convergence');
  assert.ok(tlApollo.steps[1].actions[0].cooldownRem > 0, 'Step 2 (T=1CT) flags remaining cooldown');

  // #01B: マトイ|二刀普遍の巫女 EX1 has 60CT cooldown -> second cast at T=14CT MUST be blocked!
  const stMatoi = createDefaultState();
  stMatoi.teams[0].members[0] = { char: 'マトイ', face: '二刀普遍の巫女', tier: 'C3' };
  upgradeLegacyCardEnchants(stMatoi, dbIndex);
  stMatoi.exLoop.timeline.steps = 10;
  stMatoi.exLoop.timeline.initExOverride = 400;
  stMatoi.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stMatoi.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
  const tlMatoi = simulateTimeline(dbIndex, stMatoi.teams[0], stMatoi.exLoop, null, stMatoi.raid);
  const matoiEx1Cts = tlMatoi.steps
    .filter((s) => s.actions.some((a) => a.slotIdx === 0 && a.executed === 'EX1'))
    .map((s) => s.totalCt);
  for (let k = 1; k < matoiEx1Cts.length; k++) {
    assert.ok(matoiEx1Cts[k] - matoiEx1Cts[k - 1] >= 60, `マトイ EX1 cooldown >= 60CT (${matoiEx1Cts[k - 1]} -> ${matoiEx1Cts[k]})`);
  }

  // #02: Syncing charged Step 3 to manual ds.charge='有' MUST NOT leak back into uncharged Step 1 in Real-Time CT mode!
  const stHel = createDefaultState();
  stHel.teams[0].members[0] = { char: 'ヘレナ(クルくる)', face: '夏に咲く二千本桜', tier: 'C3' };
  upgradeLegacyCardEnchants(stHel, dbIndex);
  stHel.exLoop.timeline.steps = 5;
  stHel.exLoop.timeline.initExOverride = 400;
  stHel.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stHel.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
  stHel.exLoop.timeline.stepOverrides = { 2: { actions: { 0: '蓄力' } } };
  const tlHel = simulateTimeline(dbIndex, stHel.teams[0], stHel.exLoop, null, stHel.raid);
  const dmgHel1Before = evaluateTimelineDamage(dbIndex, stHel, tlHel, 1).charResults[0];
  const dmgHel3Before = evaluateTimelineDamage(dbIndex, stHel, tlHel, 3).charResults[0];
  assert.equal(dmgHel1Before.skillTotalRate, 480);
  assert.equal(dmgHel3Before.skillTotalRate, 600);
  const synHel3 = buildSyncedSkillRecords(dbIndex, tlHel, [], 30, 3);
  Object.assign(stHel.damage.slots[0], synHel3.damageSnapshot.slots[0]);
  assert.equal(stHel.damage.slots[0].charge, '有');
  const dmgHel1After = evaluateTimelineDamage(dbIndex, stHel, tlHel, 1).charResults[0];
  assert.equal(dmgHel1After.skillTotalRate, 480, 'Manual ds.charge=有 MUST NOT pollute uncharged Step 1 in timeline mode');
  assert.equal(dmgHel1After.skillExp, dmgHel1Before.skillExp, 'Historical Step 1 damage unchanged after syncing Step 3');

  // #03: ベアトリス|ヴァンプキャット EX2 synced on Step 1 (EX1 uses = 0) preserves 427.5% rate & blocks unmet +400% ATK buff!
  const stBea = createDefaultState();
  stBea.teams[0].members[0] = { char: 'ベアトリス', face: 'ヴァンプキャット', tier: 'C3' };
  upgradeLegacyCardEnchants(stBea, dbIndex);
  stBea.exLoop.timeline.steps = 5;
  stBea.exLoop.timeline.initExOverride = 400;
  stBea.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stBea.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
  const tlBea = simulateTimeline(dbIndex, stBea.teams[0], stBea.exLoop, null, stBea.raid);
  const dmgBeaLive = evaluateTimelineDamage(dbIndex, stBea, tlBea, 1).charResults[0];
  const synBea = buildSyncedSkillRecords(dbIndex, tlBea, [], 30, 1);
  const stBeaMan = structuredClone(stBea);
  stBeaMan.damage.sourceMode = 'manual';
  stBeaMan.skillRecords = synBea.records;
  Object.assign(stBeaMan.damage.slots[0], synBea.damageSnapshot.slots[0]);
  const dmgBeaMan = evaluateDamage(dbIndex, stBeaMan).charResults[0];
  assert.equal(dmgBeaMan.skillTotalRate, dmgBeaLive.skillTotalRate, 'ベアトリス EX2 rate matches 427.5% after sync');
  assert.equal(dmgBeaMan.skillExp, dmgBeaLive.skillExp, 'ベアトリス EX2 skillExp matches live without phantom +400% ATK');

  // #04: 聖沙|サマーエクラエル EX1 charged auto +2 hits (6 -> 8), with manual extraHits override respected (0 -> 6, 2 -> 8)
  const stSeisa = createDefaultState();
  stSeisa.teams[0].members[0] = { char: '聖沙', face: 'サマーエクラエル', tier: 'C3' };
  upgradeLegacyCardEnchants(stSeisa, dbIndex);
  stSeisa.exLoop.timeline.steps = 5;
  stSeisa.exLoop.timeline.initExOverride = 400;
  stSeisa.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stSeisa.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
  stSeisa.exLoop.timeline.stepOverrides = { 2: { actions: { 0: '蓄力' } } };
  const tlSeisa = simulateTimeline(dbIndex, stSeisa.teams[0], stSeisa.exLoop, null, stSeisa.raid);
  assert.equal(evaluateTimelineDamage(dbIndex, stSeisa, tlSeisa, 1).charResults[0].skillHits, 6, 'Uncharged 聖沙 EX1 = 6 hits');
  assert.equal(evaluateTimelineDamage(dbIndex, stSeisa, tlSeisa, 3).charResults[0].skillHits, 8, 'Charged 聖沙 EX1 = 8 hits (+2 auto)');
  stSeisa.damage.slots[0].extraHits = 0;
  assert.equal(evaluateTimelineDamage(dbIndex, stSeisa, tlSeisa, 3).charResults[0].skillHits, 6, 'Manual extraHits=0 overrides charged auto +2');
  stSeisa.damage.slots[0].extraHits = 2;
  assert.equal(evaluateTimelineDamage(dbIndex, stSeisa, tlSeisa, 3).charResults[0].skillHits, 8, 'Manual extraHits=2 does not double-add');

  // #05: Opening FOH (fohActive=true) starts at 300% HP and STILL drains to 100% after プリムラ / イングリット / サラン《暴食》 EX2!
  const stDrain = createDefaultState();
  stDrain.teams[0].members[0] = { char: 'プリムラ', face: '反転せし白き終末', tier: 'C3' };
  stDrain.teams[0].members[1] = { char: 'トリュファイナ', face: '光と再生の魔女', tier: 'C3' };
  upgradeLegacyCardEnchants(stDrain, dbIndex);
  stDrain.exLoop.timeline.steps = 5;
  stDrain.exLoop.timeline.fohActive = true;
  stDrain.exLoop.timeline.initExOverride = 400;
  stDrain.exLoop.timeline.initPositions = [0, 0, 10, 10, 10];
  stDrain.exLoop.timeline.defaultActions = ['EX2', 'EX2', '普攻', '普攻', '普攻'];
  const tlDrain = simulateTimeline(dbIndex, stDrain.teams[0], stDrain.exLoop, null, stDrain.raid);
  const resDrain = evaluateTimelineDamage(dbIndex, stDrain, tlDrain, 1);
  assert.equal(tlDrain.steps[0].actions[0].partyHpPctBeforeCast, 300);
  assert.equal(tlDrain.steps[0].actions[0].partyHpPctAfterCast, 100);
  assert.equal(tlDrain.steps[0].actions[1].partyHpPctBeforeCast, 100);
  assert.equal(resDrain.charResults[0].skillTotalRate, 4200, 'Lead プリムラ consumes opening 300% FOH -> 4200%');
  assert.equal(resDrain.charResults[1].skillTotalRate, 2400, 'Trailing トリュファイナ sees drained 100% HP -> 2400% (NOT 4800%)');

  // #06: Steady mode respects raid.enemies=1 ceiling for メルエル《極光》 EX2+ (170 EX, matching timeline mode!)
  const meruSteadyTeam = {
    name: 'MeruSteady1Enemy',
    autoBaseStats: true,
    members: [{ char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, {}, {}, {}, {}],
    sister1: '',
    sister2: '',
  };
  const sd1 = analyzeSteadyLoop(
    dbIndex,
    meruSteadyTeam,
    { timeStopReady: true, members: [{ tier: 'C3' }, {}, {}, {}, {}], steady: { beats: [{ name: 'A', actions: [{ slotIdx: 0, action: 'EX2+' }] }] } },
    null,
    { round: 'r1', adv1: '', adv2: '', enemies: 1 }
  );
  assert.equal(sd1.beats[0].spent, 170, 'Steady mode with raid.enemies=1 clamps stunnedEnemies to 1 -> 170 EX');
});

test('v3.1.3 Codex round-3 fixes & data-pollution hardening (cooldown hard-block, steady CD check, subAttr isolation, unstunned sync, OH extra hits, dynamic RUSH, multi-team enemy conflict)', () => {
  // 1. Cooldown is a HARD rule even with autoDowngradeOnLowEx=false, separated from EX shortfall, and negative EX does NOT execute invalid skills!
  const stMatoi = createDefaultState();
  stMatoi.teams[0].members[0] = { char: 'マトイ', face: '二刀普遍の巫女', tier: 'C3' };
  upgradeLegacyCardEnchants(stMatoi, dbIndex);
  stMatoi.exLoop.timeline.steps = 6;
  stMatoi.exLoop.timeline.initExOverride = 400;
  stMatoi.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stMatoi.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
  stMatoi.exLoop.timeline.autoDowngradeOnLowEx = false;
  const tlMatOff = simulateTimeline(dbIndex, stMatoi.teams[0], stMatoi.exLoop, null, stMatoi.raid);
  assert.equal(tlMatOff.steps[1].actions[0].executed, '普攻', 'Cooldown skill MUST downgrade to 普攻 even when autoDowngradeOnLowEx=false');
  assert.equal(tlMatOff.steps[1].actions[0].spent, 0, 'Cooldown-blocked skill spends 0 EX');
  assert.equal(tlMatOff.steps[1].actions[0].cooldownBlocked, true);
  assert.equal(evaluateTimelineDamage(dbIndex, stMatoi, tlMatOff, 2).totals.skillExp, 0, 'Cooldown-blocked step deals 0 skill damage');
  assert.equal(tlMatOff.summary.shortfallSteps, 0, 'Cooldown conflicts must NOT be counted as EX shortfalls');
  assert.ok(tlMatOff.summary.cooldownBlockedSteps > 0, 'Cooldown conflicts counted separately in cooldownBlockedSteps');

  // 1B. Init EX = 0 with autoDowngradeOnLowEx=false preserves negative EX deficit for gap planning, but deals 0 skill damage and 0 skill casts!
  stMatoi.exLoop.timeline.initExOverride = 0;
  const tlMatZero = simulateTimeline(dbIndex, stMatoi.teams[0], stMatoi.exLoop, null, stMatoi.raid);
  assert.ok(tlMatZero.steps[0].exAfter < 0, `Planned EX deficit preserved (${tlMatZero.steps[0].exAfter} < 0)`);
  assert.equal(tlMatZero.steps[0].actions[0].executed, '普攻', 'Invalid negative-EX skill is not executed');
  assert.equal(tlMatZero.steps[0].actions[0].exShortfallBlocked, true);
  assert.equal(tlMatZero.skillCastCounts['マトイ|二刀普遍の巫女|EX1'] || 0, 0, 'Invalid negative-EX cast is not counted');
  assert.equal(evaluateTimelineDamage(dbIndex, stMatoi, tlMatZero, 1).totals.skillExp, 0, 'Invalid negative-EX cast deals 0 skill damage');

  // 2. Steady-state loop detects cooldown violations (シャロン 12CT EX1 on 5CT beat must NOT claim stable!)
  const sharonTeam = {
    name: 'SharonSteadyCd',
    autoBaseStats: true,
    members: [{ char: 'シャロン', face: '純白のシスター', tier: 'C3' }, {}, {}, {}, {}],
    sister1: '',
    sister2: '',
  };
  const sdSharon = analyzeSteadyLoop(dbIndex, sharonTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3' }, {}, {}, {}, {}],
    steady: {
      ctInterval: 5,
      beats: [{ name: 'A', actions: [{ slotIdx: 0, action: 'EX1' }] }],
    },
  });
  assert.equal(sdSharon.allCooldownOk, false);
  assert.notEqual(sdSharon.verdictStatus, 'stable_1ct', 'Steady mode must NOT declare 12CT cooldown skill stable on 5CT cycle');
  assert.equal(sdSharon.cooldownViolations.length, 1);
  assert.equal(sdSharon.cooldownViolations[0].cooldownCt, 12);
  assert.equal(sdSharon.cooldownViolations[0].intervalCt, 5);
  assert.equal(sdSharon.cooldownViolations[0].deficitCt, 7);

  // 3. Zero false-positive subAttrSelf in database & ZERO cross-step pollution after syncing step 3 back to step 1!
  for (const sk of db.skills) {
    if (sk.subAttrSelf && sk.subAttrSelf !== '无') {
      assert.match(sk.fullText || '', /サブ属性[」」]?を付与|サブ属性[」」]?に付与|コピーし/, `${sk.key} subAttrSelf must match explicit grant`);
    }
  }
  const stMeru = createDefaultState();
  stMeru.teams[0].members[0] = { char: 'メルエル(ちぃ)', face: '勇恋邁進', tier: 'C3' };
  upgradeLegacyCardEnchants(stMeru, dbIndex);
  stMeru.raid.adv1 = '光';
  stMeru.exLoop.timeline.steps = 5;
  stMeru.exLoop.timeline.initExOverride = 400;
  stMeru.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stMeru.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
  stMeru.exLoop.timeline.stepOverrides = { 2: { actions: { 0: '蓄力' } } };
  const baseBefore = evaluateDamage(dbIndex, stMeru);
  const tlBefore = simulateTimeline(dbIndex, stMeru.teams[0], stMeru.exLoop, baseBefore, stMeru.raid);
  const s1Before = evaluateTimelineDamage(dbIndex, stMeru, tlBefore, 1).totals.grandTotalExp;
  const syncedMeru = buildSyncedSkillRecords(dbIndex, tlBefore, stMeru.skillRecords, 30, 3, stMeru.damage);
  stMeru.skillRecords = syncedMeru.records;
  for (let si = 0; si < 5; si++) {
    Object.assign(stMeru.damage.slots[si], syncedMeru.damageSnapshot.slots[si]);
  }
  // Even if manual skillRecords has a real subAttr-granting skill (メルエル(ちぃ) EX1), timeline step 1 must NEVER inherit it!
  stMeru.skillRecords.push({ char: 'メルエル(ちぃ)', face: '勇恋邁進', skill: 'EX1', uses: 1, target: '自动', overrides: {} });
  const baseAfter = evaluateDamage(dbIndex, stMeru);
  const tlAfter = simulateTimeline(dbIndex, stMeru.teams[0], stMeru.exLoop, baseAfter, stMeru.raid);
  const s1After = evaluateTimelineDamage(dbIndex, stMeru, tlAfter, 1).totals.grandTotalExp;
  assert.equal(s1After, s1Before, 'Syncing step 3 and adding manual sub-attr skills must NEVER pollute timeline step 1');
  assert.equal(tlAfter.steps[0].subAttrAfter[0], '', 'Timeline step 1 starts with NO leaked subAttr from manual skillRecords');

  // 4. Unstunned target sync (ルルカ|VR水着配信 EX2) respects damage.slots[i].stun === '否'
  const stRuruka = createDefaultState();
  stRuruka.teams[0].members[0] = { char: 'ルルカ', face: 'VR水着配信', tier: 'C3' };
  upgradeLegacyCardEnchants(stRuruka, dbIndex);
  stRuruka.exLoop.timeline.steps = 5;
  stRuruka.exLoop.timeline.initExOverride = 400;
  stRuruka.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stRuruka.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
  stRuruka.damage.slots[0].stun = '否';
  const tlRuruka = simulateTimeline(dbIndex, stRuruka.teams[0], stRuruka.exLoop, null, stRuruka.raid);
  const syncNoStun = buildSyncedSkillRecords(dbIndex, tlRuruka, [], 30, 1, stRuruka.damage);
  assert.equal(syncNoStun.damageSnapshot.slots[0].skill, 'EX2', 'Unstunned ルルカ must sync as base EX2, NOT EX2（强化）');
  stRuruka.damage.slots[0].stun = '是';
  const syncYesStun = buildSyncedSkillRecords(dbIndex, tlRuruka, [], 30, 1, stRuruka.damage);
  assert.equal(syncYesStun.damageSnapshot.slots[0].skill, 'EX2（强化）', 'Stunned ルルカ syncs as EX2（强化）');

  // 5. OH extra hits (+2) match `オーバーヒール状態（100％超）の時、攻撃回数2回増加` at 100%, 101%, 300%, and post-OH drain!
  const ohHitCards = [
    ['ヘレナ', '輝きは白波の如く', 6, 8],
    ['イングリット', '渇望の武闘天使', 6, 8],
    ['レイラ', '最後のコラプサー', 5, 7],
  ];
  for (const [ch, fa, baseH, ohH] of ohHitCards) {
    const stH = createDefaultState();
    stH.teams[0].members[0] = { char: ch, face: fa, tier: 'C3' };
    upgradeLegacyCardEnchants(stH, dbIndex);
    stH.damage.sourceMode = 'manual';
    stH.damage.slots[0].skill = 'EX1';
    stH.damage.slots[0].extraHits = '';
    stH.damage.slots[0].overheal = 0;
    assert.equal(evaluateDamage(dbIndex, stH).charResults[0].skillHits, baseH, `${ch} EX1 at 100% HP (OH=0) = ${baseH} hits`);
    stH.damage.slots[0].overheal = 1;
    assert.equal(evaluateDamage(dbIndex, stH).charResults[0].skillHits, ohH, `${ch} EX1 at 101% HP (OH=1) = ${ohH} hits`);
    stH.damage.slots[0].overheal = 200;
    assert.equal(evaluateDamage(dbIndex, stH).charResults[0].skillHits, ohH, `${ch} EX1 at 300% HP (OH=200) = ${ohH} hits`);
  }
  // Post-OH drain in timeline: プリムラ drains 300%->100%, trailing レイラ EX1 gets base 5 hits (NOT 7)
  const stOhDrainHit = createDefaultState();
  stOhDrainHit.teams[0].members[0] = { char: 'プリムラ', face: '反転せし白き終末', tier: 'C3' };
  stOhDrainHit.teams[0].members[1] = { char: 'レイラ', face: '最後のコラプサー', tier: 'C3' };
  upgradeLegacyCardEnchants(stOhDrainHit, dbIndex);
  stOhDrainHit.exLoop.timeline.fohActive = true;
  stOhDrainHit.exLoop.timeline.initExOverride = 400;
  stOhDrainHit.exLoop.timeline.initPositions = [0, 0, 10, 10, 10];
  stOhDrainHit.exLoop.timeline.defaultActions = ['EX2', 'EX1', '普攻', '普攻', '普攻'];
  const tlOhDrainHit = simulateTimeline(dbIndex, stOhDrainHit.teams[0], stOhDrainHit.exLoop, null, stOhDrainHit.raid);
  assert.equal(evaluateTimelineDamage(dbIndex, stOhDrainHit, tlOhDrainHit, 1).charResults[1].skillHits, 5, 'After OH drain to 100%, レイラ EX1 drops back to 5 hits');

  // 6. Extra hits & live sub-attributes propagate into timeline RUSH (including before/during/after 40CT expiry!)
  const stSeisaR = createDefaultState();
  stSeisaR.teams[0].members[0] = { char: '聖沙', face: 'サマーエクラエル', tier: 'C3' };
  upgradeLegacyCardEnchants(stSeisaR, dbIndex);
  stSeisaR.exLoop.timeline.raidAdvRushOnly = false;
  stSeisaR.exLoop.timeline.initRush = 12;
  stSeisaR.exLoop.timeline.initExOverride = 400;
  stSeisaR.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stSeisaR.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
  stSeisaR.exLoop.timeline.stepOverrides = { 2: { actions: { 0: '蓄力' } } };
  const tlSeisaR = simulateTimeline(dbIndex, stSeisaR.teams[0], stSeisaR.exLoop, null, stSeisaR.raid);
  // Step 1: 12 + (1+1 normal+enchant) + 6 hits = 20; Step 2: charge (+0); Step 3: 20 + 2 normal + 8 charged hits = 30!
  assert.equal(tlSeisaR.steps[0].rushAfter, 20, 'Uncharged 聖沙 EX1 adds 2 normal + 6 skill = +8 RUSH (12->20)');
  assert.equal(tlSeisaR.steps[2].rushAfter, 30, 'Charged 聖沙 EX1 adds 2 normal + 8 skill = +10 RUSH (20->30)');

  // 6B. Dynamic sub-attribute (40CT lifecycle) ONLY affects Total War shield cutting, NOT 0-RUSH!
  const stSubR = createDefaultState();
  stSubR.teams[0].members[0] = { char: 'メルエル(ちぃ)', face: '勇恋邁進', tier: 'C3' };
  upgradeLegacyCardEnchants(stSubR, dbIndex);
  stSubR.raid.adv1 = '光'; // base attr is 水 -> EX1 grants 光 sub-attr for 40CT (shield-only, still 0 RUSH!)
  stSubR.exLoop.timeline.raidAdvRushOnly = true;
  stSubR.exLoop.timeline.steps = 8;
  stSubR.exLoop.timeline.initExOverride = 400;
  stSubR.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stSubR.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
  stSubR.exLoop.timeline.stepOverrides = { 2: { actions: { 0: 'EX1' } } };
  const tlSubR = simulateTimeline(dbIndex, stSubR.teams[0], stSubR.exLoop, null, stSubR.raid);
  assert.equal(tlSubR.steps[0].subAttrAfter[0], '', 'Before EX1, no sub-attr');
  assert.equal(tlSubR.steps[0].rushAfter, 0, 'Before EX1 sub-attr grant, 水 メルエル(ちぃ) is non-adv under 光 -> 0 RUSH');
  assert.equal(tlSubR.steps[1].subAttrAfter[0], '光', 'Step 2 EX1 grants 光 sub-attr');
  assert.equal(tlSubR.steps[1].rushAfter, 0, 'Step 2 EX1 grants 光 sub-attr, which ONLY affects shield cutting and does NOT bypass 0 RUSH');
  assert.equal(tlSubR.steps[2].subAttrAfter[0], '光', 'Step 3 光 sub-attr stays active');
  assert.equal(tlSubR.steps[2].rushAfter, 0, 'Step 3 normal attack while 光 sub-attr active still adds 0 RUSH');
  const expiredStep = tlSubR.steps.find((s) => s.step > 2 && s.subAttrAfter[0] === '');
  assert.ok(expiredStep, '光 sub-attr expires after 40CT');
  assert.equal(expiredStep.rushAfter, expiredStep.rushBefore, 'After 40CT sub-attr expiry, stays 0 RUSH');

  // 7. Legacy multi-team enemy-count conflict detection & explicit resolution
  const legacySt = createDefaultState();
  legacySt.damage.enemyCount = 1;
  legacySt.raid.enemies = 5;
  legacySt.teams[1].workspace.damage.enemyCount = 3;
  legacySt.teams[1].workspace.raid.enemies = 5;
  const conflicts = detectEnemyCountConflicts(legacySt);
  assert.equal(conflicts.length, 2, 'Detects enemy-count conflicts across both active and inactive teams');
  assert.equal(conflicts[0].damageEnemies, 1);
  assert.equal(conflicts[0].raidEnemies, 5);
  assert.equal(conflicts[1].damageEnemies, 3);
  assert.equal(conflicts[1].raidEnemies, 5);
  const fixedCnt = resolveEnemyCountConflicts(legacySt, 'damage');
  assert.equal(fixedCnt, 2);
  assert.equal(legacySt.raid.enemies, 1);
  assert.equal(legacySt.teams[1].workspace.raid.enemies, 3);
  assert.equal(detectEnemyCountConflicts(legacySt).length, 0);
});

test('v3.1.4 Codex review fixes (A repeated-use & RUSH-gate sync, B per-step Raid subAttr isolation, C non-destructive enemy conflict resolution, instant critDmg duration)', () => {
  // A1: 蘭美|バニーサンタ EX2 — 1st cast (no +300% ATK), 2nd cast (EX2（2回目以降） +300% ATK = 627,034), 3rd step normal (1CT expired -> 0 buff), 4th step 3rd EX2 (+300% again)
  const stRanmi = createDefaultState();
  stRanmi.teams[0].members[0] = { char: '蘭美', face: 'バニーサンタ', tier: 'C3' };
  upgradeLegacyCardEnchants(stRanmi, dbIndex);
  stRanmi.exLoop.timeline.steps = 5;
  stRanmi.exLoop.timeline.initExOverride = 400;
  stRanmi.exLoop.timeline.raidAdvRushOnly = false;
  stRanmi.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stRanmi.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
  stRanmi.exLoop.timeline.stepOverrides = { 3: { actions: { 0: '普攻' } } };
  const tlRanmi = simulateTimeline(dbIndex, stRanmi.teams[0], stRanmi.exLoop, evaluateDamage(dbIndex, stRanmi), stRanmi.raid);

  const syncCompare = (st, tl, stepNum) => {
    const syn = buildSyncedSkillRecords(dbIndex, tl, [], 30, stepNum, st.damage);
    const m = structuredClone(st);
    m.skillRecords = syn.records;
    m.damage.sourceMode = 'manual';
    for (let i = 0; i < 5; i++) Object.assign(m.damage.slots[i], syn.damageSnapshot.slots[i]);
    m.damage.unison.leader = syn.damageSnapshot.unisonLeader;
    m.damage.unison.rush = syn.damageSnapshot.unisonRush;
    return {
      syn,
      live: evaluateTimelineDamage(dbIndex, st, tl, stepNum, { includeStepSummaries: false }),
      manual: evaluateDamage(dbIndex, m),
    };
  };

  const r1 = syncCompare(stRanmi, tlRanmi, 1);
  assert.equal(r1.syn.records.some((r) => r.skill === 'EX2（2回目以降）'), false, 'Step 1 (1st EX2) must NOT emit EX2（2回目以降）');
  assert.equal(r1.manual.totals.skillExp, r1.live.totals.skillExp, 'Step 1 蘭美 live vs manual skill parity');

  const r2 = syncCompare(stRanmi, tlRanmi, 2);
  assert.ok(r2.syn.records.some((r) => r.skill === 'EX2（2回目以降）' && r.uses === 1), 'Step 2 (2nd EX2) emits EX2（2回目以降） ×1');
  assert.equal(r2.manual.charResults[0].skillAtkBuff, 300, 'Step 2 manual gets +300% ATK');
  assert.equal(r2.manual.totals.skillExp, r2.live.totals.skillExp, 'Step 2 蘭美 live vs manual exact skill parity (627,034)');

  const r3 = syncCompare(stRanmi, tlRanmi, 3);
  assert.equal(r3.syn.records.length, 0, 'Step 3 normal attack: 1CT EX2（2回目以降） expired cleanly');

  const r4 = syncCompare(stRanmi, tlRanmi, 4);
  assert.ok(r4.syn.records.some((r) => r.skill === 'EX2（2回目以降）' && r.uses === 1), 'Step 4 (3rd EX2 after normal) emits EX2（2回目以降） ×1 again');
  assert.equal(r4.manual.totals.skillExp, r4.live.totals.skillExp, 'Step 4 蘭美 exact skill parity');

  // A2: プトラ|蒼海の国の元気娘 EX1 (3回目以降), ベアトリス|お日様ヴァンプ EX1 (3回目以降), パテル|フカヒレライダー EX1 (RUSH>=30), メルエル|一途アイドル EX2 (instant critDmg)
  for (const [ch, fa, act, stepNum] of [
    ['プトラ', '蒼海の国の元気娘', 'EX1', 3],
    ['ベアトリス', 'お日様ヴァンプ', 'EX1', 3],
    ['パテル', 'フカヒレライダー', 'EX1', 3],
    ['メルエル', '一途アイドル', 'EX2', 2],
  ]) {
    const stX = createDefaultState();
    stX.teams[0].members[0] = { char: ch, face: fa, tier: 'C3' };
    upgradeLegacyCardEnchants(stX, dbIndex);
    stX.exLoop.timeline.steps = 5;
    stX.exLoop.timeline.initExOverride = 400;
    stX.exLoop.timeline.raidAdvRushOnly = false;
    stX.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
    stX.exLoop.timeline.defaultActions = [act, '普攻', '普攻', '普攻', '普攻'];
    const tlX = simulateTimeline(dbIndex, stX.teams[0], stX.exLoop, evaluateDamage(dbIndex, stX), stX.raid);
    const cmp = syncCompare(stX, tlX, stepNum);
    assert.equal(cmp.manual.totals.skillExp, cmp.live.totals.skillExp, `${ch}|${fa}|${act} step ${stepNum} live vs manual exact skill parity`);
  }

  // B: Linked Raid shield calculation is 100% invariant to which step is selected on Damage page (uses each mapped row's own live subAttr/God!)
  for (const [ch, fa, advAttr, expectedCut] of [
    ['メルエル(ちぃ)', '勇恋邁進', '光', 300],
    ['レイラ', '潮騒のコラプサー', '闇', 700],
  ]) {
    const stB = createDefaultState();
    stB.teams[0].members[0] = { char: ch, face: fa, tier: 'C3' };
    upgradeLegacyCardEnchants(stB, dbIndex);
    Object.assign(stB.raid, { adv1: advAttr, adv2: '', round: 'r1', linkExLoop: true, anchorMode: 'start' });
    stB.exLoop.timeStopReady = true;
    Object.assign(stB.exLoop.timeline, {
      steps: 16,
      initExOverride: 400,
      raidAdvRushOnly: true,
      initPositions: [0, 10, 10, 10, 10],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { 2: { actions: { 0: 'EX1' } } },
    });
    const tlB = simulateTimeline(dbIndex, stB.teams[0], stB.exLoop, evaluateDamage(dbIndex, stB), stB.raid);
    const mappedRows = buildRaidRowsFromTimeline(dbIndex, tlB, 'r1', '', { anchorMode: 'start', shield1Len: 10, shield2Len: 10 }).rows;
    const cutAt = (obsStep) => {
      stB.damage.timelineEvalStep = obsStep;
      const dmgEv = evaluateTimelineDamage(dbIndex, stB, tlB, obsStep, { includeStepSummaries: false });
      return evaluateRaid(dbIndex, dmgEv, { ...stB.raid, rows: mappedRows }).shield1Cut;
    };
    const c1 = cutAt(1);
    const c3 = cutAt(3);
    const c10 = cutAt(10);
    assert.equal(c1, expectedCut, `${ch} linked shield at obs step 1 = ${expectedCut}`);
    assert.equal(c3, expectedCut, `${ch} linked shield at obs step 3 = ${expectedCut}`);
    assert.equal(c10, expectedCut, `${ch} linked shield at obs step 10 = ${expectedCut}`);
  }

  // C: Resolving legacy enemy-count conflict to 1 enemy MUST NOT permanently cap stunnedEnemies when user later raises enemies back to 5 (both timeline & steady!)
  const stC = createDefaultState();
  stC.teams[0].members[0] = { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' };
  upgradeLegacyCardEnchants(stC, dbIndex);
  stC.exLoop.timeStopReady = true;
  stC.exLoop.members[0].startAwake = true;
  stC.exLoop.timeline.initExOverride = 400;
  stC.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
  stC.exLoop.timeline.defaultActions = ['EX2+（强化）', '普攻', '普攻', '普攻', '普攻'];
  stC.exLoop.steady.beats = [{ name: 'A', actions: [{ slotIdx: 0, action: 'EX2+（强化）' }] }];
  const tlCost = () => simulateTimeline(dbIndex, stC.teams[0], stC.exLoop, evaluateDamage(dbIndex, stC), stC.raid).steps[0].actions[0].spent;
  const sdCost = () => analyzeSteadyLoop(dbIndex, stC.teams[0], stC.exLoop, evaluateDamage(dbIndex, stC), stC.raid).beats[0].spent;
  assert.equal(tlCost(), 130);
  assert.equal(sdCost(), 130);
  stC.damage.enemyCount = 1;
  stC.raid.enemies = 5;
  resolveEnemyCountConflicts(stC, 'damage');
  assert.equal(tlCost(), 170, 'Unified to 1 enemy -> 170 EX (timeline)');
  assert.equal(sdCost(), 170, 'Unified to 1 enemy -> 170 EX (steady)');
  stC.damage.enemyCount = 5;
  stC.raid.enemies = 5;
  assert.equal(tlCost(), 130, 'Raising back to 5 enemies restores 130 EX (timeline)');
  assert.equal(sdCost(), 130, 'Raising back to 5 enemies restores 130 EX (steady)');
});

test('Sister ルルカ【Xmas】 cumulative advantage-elem passive, リーリア RUSH scaling, ラクシャ active stacking, target gates & all RUSH Sisters', () => {
  // Helper: zero out card enchants so elemPct / atkMult / critDmgMult assertions are exact and clean
  const clearEnchants = (st) => {
    for (const m of st.teams[0].members) {
      if (!m?.char) continue;
      m.enchantType = '无';
      m.enchantVal = 0;
      m.normalEnchants = [
        { type: '无', val: 0 },
        { type: '无', val: 0 },
        { type: '无', val: 0 },
      ];
    }
  };

  // 1. シスター|ルルカ【Xmas】|チームスキル: 20% base + 5% per active trigger from 2nd trigger onwards (max 35%) for 雷/魔族 only
  const stLu = createDefaultState();
  // Slot 0: 梨緒|霹靂の射手 (雷/人間 -> eligible), Slot 1: アナ|賀正ウェルカム (炎/神族 -> NOT eligible, no 属性伤害 on EX2)
  stLu.teams[0].members[0] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' };
  stLu.teams[0].members[1] = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' };
  stLu.teams[0].sister1 = 'ルルカ【Xmas】';
  clearEnchants(stLu);
  stLu.damage.slots[0].adv = '是';
  stLu.damage.slots[1].adv = '是';

  // 1A. Manual mode: 0, 1, 2, 3, 4, 5 registered active uses -> 170, 170, 175, 180, 185, 185% for 雷 slot; 150% for 光/神族 slot
  for (const [uses, expElem] of [
    [0, 170],
    [1, 170],
    [2, 175],
    [3, 180],
    [4, 185],
    [5, 185],
  ]) {
    stLu.damage.sourceMode = 'manual';
    stLu.skillRecords = uses > 0 ? [{ char: 'シスター', face: 'ルルカ【Xmas】', skill: 'アクティブ', uses, target: '自动', overrides: {} }] : [];
    const r = evaluateDamage(dbIndex, stLu);
    assert.equal(r.charResults[0].elemPct, expElem, `Manual ルルカ【Xmas】 active×${uses}: 雷 slot elemPct = ${expElem}%`);
    assert.equal(r.charResults[1].elemPct, 150, `Manual ルルカ【Xmas】 active×${uses}: non-雷/魔族 slot stays 150%`);
  }

  // 1B. Timeline mode: ルルカ【Xmas】 charges on EX2 casts -> triggers 5 times across 20 steps
  stLu.damage.sourceMode = 'timeline';
  stLu.skillRecords = [];
  stLu.exLoop.timeStopReady = true;
  Object.assign(stLu.exLoop.timeline, {
    steps: 20,
    initExOverride: 400,
    initPositions: [0, 0, 10, 10, 10],
    defaultActions: ['EX2', 'EX2', '普攻', '普攻', '普攻'],
  });
  const tlLu = simulateTimeline(dbIndex, stLu.teams[0], stLu.exLoop, evaluateDamage(dbIndex, stLu), stLu.raid);
  const triggerSteps = [];
  for (const st of tlLu.steps) {
    for (const ev of st.sisterEvents || []) {
      if (ev.name === 'ルルカ【Xmas】') triggerSteps.push({ step: st.step, ct: st.totalCt, phase: ev.phase });
    }
  }
  assert.ok(triggerSteps.length >= 5, `ルルカ【Xmas】 triggered >= 5 times (got ${triggerSteps.length})`);

  // Evaluate on the step right AFTER each trigger (so permanent stack is active for all moments on that step)
  const stepBeforeFirst = Math.max(1, triggerSteps[0].step - 1);
  if (triggerSteps[0].step > 1) {
    const d0 = evaluateTimelineDamage(dbIndex, stLu, tlLu, stepBeforeFirst, { includeStepSummaries: false });
    assert.equal(d0.charResults[0].elemPct, 170, 'Before 1st trigger: 雷 slot elemPct = 170%');
  }
  const expByCount = [170, 175, 180, 185, 185];
  for (let k = 0; k < 5; k++) {
    const checkStep = Math.min(tlLu.steps.length, triggerSteps[k].step + 1);
    const dk = evaluateTimelineDamage(dbIndex, stLu, tlLu, checkStep, { includeStepSummaries: false });
    const countByCheck = triggerSteps.filter((t) => t.step < checkStep).length;
    const expectedElem = Math.min(185, 170 + Math.max(0, countByCheck - 1) * 5);
    assert.equal(
      dk.charResults[0].elemPct,
      expectedElem,
      `Timeline after ${countByCheck} ルルカ【Xmas】 trigger(s) (step ${checkStep}): 雷 slot elemPct = ${expectedElem}%`
    );
    assert.equal(dk.charResults[1].elemPct, 150, `Timeline step ${checkStep}: non-雷/魔族 slot stays 150%`);
    const ae = dk.autoSisterEffects.find((x) => x.face === 'ルルカ【Xmas】');
    const totalUpToCheck = triggerSteps.filter((t) => t.step <= checkStep).length;
    assert.equal(
      ae.slots.find((sl) => sl.slot === 2).contrib,
      Math.min(35, 20 + Math.max(0, totalUpToCheck - 1) * 5),
      `autoSisterEffects summary badge reflects cumulative passive at step ${checkStep}`
    );
  }
  assert.equal(
    evaluateTimelineDamage(dbIndex, stLu, tlLu, tlLu.steps.length, { includeStepSummaries: false }).charResults[0].elemPct,
    expByCount[4],
    'Final step after 5 triggers caps strictly at 185% (+35%)'
  );

  // 1C. EX-loop -> manual sync parity when earlier 15CT ルルカ【Xmas】 actives have already expired
  const syncEnd = buildSyncedSkillRecords(dbIndex, tlLu, [], 30, tlLu.steps.length, stLu.damage);
  const stLuSync = structuredClone(stLu);
  stLuSync.damage.sourceMode = 'manual';
  stLuSync.skillRecords = syncEnd.records;
  const dmgLuSync = evaluateDamage(dbIndex, stLuSync);
  assert.equal(dmgLuSync.charResults[0].elemPct, 185, 'Synced manual mode preserves permanent 35% (185% total) even after earlier 15CT actives expired');
  assert.equal(dmgLuSync.charResults[1].elemPct, 150, 'Synced manual mode keeps non-雷/魔族 slot at 150%');

  // 2. シスター|リーリア|アクティブ: 雷属性 ATK 100% + RUSH×1% (max 250%)
  const stLee = createDefaultState();
  stLee.teams[0].members[0] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' }; // 雷
  stLee.teams[0].members[1] = { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' }; // 光
  clearEnchants(stLee);
  stLee.damage.sourceMode = 'manual';
  stLee.damage.autoSisterPassive = false;
  stLee.skillRecords = [{ char: 'シスター', face: 'リーリア', skill: 'アクティブ', uses: 1, target: '自动', overrides: {} }];
  for (const [rush, expAtk] of [
    [0, 100],
    [50, 150],
    [100, 200],
    [150, 250],
    [200, 250],
  ]) {
    stLee.damage.slots[0].rush = rush;
    stLee.damage.slots[1].rush = rush;
    stLee.damage.unison.rush = rush;
    const r = evaluateDamage(dbIndex, stLee);
    assert.equal(r.charResults[0].skillAtkBuff, expAtk, `リーリア active at RUSH=${rush}: 雷 slot ATK = +${expAtk}%`);
    assert.equal(r.charResults[1].skillAtkBuff, 0, `リーリア active at RUSH=${rush}: 光 slot ATK = 0%`);
  }

  // 3. シスター|ラクシャ|アクティブ: 雷/神族 ATK 150% -> 2nd 200% -> 3rd+ 250% (NO whole-party leak, NO double-stacking!)
  const stRak = createDefaultState();
  stRak.teams[0].members[0] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' }; // 雷/人間 (eligible)
  stRak.teams[0].members[1] = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }; // 炎/神族 (eligible)
  stRak.teams[0].members[2] = { char: 'サーシャ', face: '夏のお姉ちゃん♪', tier: 'C3' }; // 闇/魔族 (NOT eligible)
  clearEnchants(stRak);
  stRak.damage.sourceMode = 'manual';
  stRak.damage.autoSisterPassive = false;
  for (const [uses, expTotal] of [
    [1, 150],
    [2, 350], // 150 + 200
    [3, 600], // 150 + 200 + 250
    [4, 850], // 150 + 200 + 250 + 250
  ]) {
    stRak.skillRecords = [{ char: 'シスター', face: 'ラクシャ', skill: 'アクティブ', uses, target: '自动', overrides: {} }];
    const r = evaluateDamage(dbIndex, stRak);
    assert.equal(r.charResults[0].skillAtkBuff, expTotal, `Manual ラクシャ active×${uses}: 雷 slot ATK = +${expTotal}%`);
    assert.equal(r.charResults[1].skillAtkBuff, expTotal, `Manual ラクシャ active×${uses}: 神族 slot ATK = +${expTotal}%`);
    assert.equal(r.charResults[2].skillAtkBuff, 0, `Manual ラクシャ active×${uses}: non-雷/神族 slot ATK = 0% (no slot-2 leak!)`);
  }

  // 3B. Timeline & Sync parity for ラクシャ active across 3+ triggers (1st=150, 2nd=200, 3rd=250, 4th=250)
  stRak.teams[0].sister1 = 'ラクシャ';
  stRak.raid.adv1 = '';
  stRak.raid.adv2 = '';
  stRak.damage.sourceMode = 'timeline';
  stRak.skillRecords = [];
  stRak.exLoop.timeStopReady = true;
  Object.assign(stRak.exLoop.timeline, {
    steps: 24,
    initExOverride: 400,
    initPositions: [0, 0, 0, 10, 10],
    defaultActions: ['EX2', '普攻', 'EX2', '普攻', '普攻'],
  });
  const tlRak = simulateTimeline(dbIndex, stRak.teams[0], stRak.exLoop, evaluateDamage(dbIndex, stRak), stRak.raid);
  const rakEvs = [];
  for (const st of tlRak.steps) {
    for (const ev of st.sisterEvents || []) {
      if (ev.name === 'ラクシャ') rakEvs.push({ step: st.step, ct: st.totalCt });
    }
  }
  assert.ok(rakEvs.length >= 3, `ラクシャ triggered >= 3 times in timeline (got ${rakEvs.length})`);
  const evalRakStep = tlRak.steps.length;
  const evalRakCt = tlRak.steps[evalRakStep - 1].totalCt;
  const dmgRakTl = evaluateTimelineDamage(dbIndex, stRak, tlRak, evalRakStep, { includeStepSummaries: false });
  const expectedAliveRakAtk = rakEvs.reduce((acc, ev, idx) => {
    const alive = evalRakCt - ev.ct >= 0 && evalRakCt - ev.ct < 15;
    return alive ? acc + Math.min(250, 150 + idx * 50) : acc;
  }, 0);
  const tlRakSisSumSlot0 = dmgRakTl.timelineEval.buffInstances
    .filter((b) => b.skillKey === 'シスター|ラクシャ|アクティブ' && b.alive && b.appliesTo[0])
    .reduce((s, b) => s + b.contrib, 0);
  const tlRakSisSumSlot2 = dmgRakTl.timelineEval.buffInstances
    .filter((b) => b.skillKey === 'シスター|ラクシャ|アクティブ' && b.alive && b.appliesTo[2])
    .reduce((s, b) => s + b.contrib, 0);
  assert.equal(tlRakSisSumSlot0, expectedAliveRakAtk, `Timeline ラクシャ active exact alive ATK = ${expectedAliveRakAtk}%`);
  assert.equal(tlRakSisSumSlot2, 0, 'Timeline ラクシャ active leaks 0% to non-雷/神族');
  const synRak = buildSyncedSkillRecords(dbIndex, tlRak, [], 30, evalRakStep, stRak.damage);
  const stRakSync = structuredClone(stRak);
  stRakSync.damage.sourceMode = 'manual';
  stRakSync.skillRecords = synRak.records.filter((r) => r.char === 'シスター' && r.face === 'ラクシャ');
  const dmgRakSync = evaluateDamage(dbIndex, stRakSync);
  assert.equal(
    dmgRakSync.charResults[0].skillAtkBuff,
    expectedAliveRakAtk,
    'Synced manual ラクシャ active matches timeline exact alive ATK even after cast #1 expired'
  );
  assert.equal(dmgRakSync.charResults[2].skillAtkBuff, 0, 'Synced manual ラクシャ active leaks 0% to non-雷/神族');

  // 4. Target gate fixes: 煌嶺|アクティブ slot 1 (炎/魔族) & メルエル【極光】|アクティブ slot 2 (神族/魔族)
  const stGate = createDefaultState();
  stGate.teams[0].members[0] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' }; // 雷/人間 (neither 炎/魔族 nor 神族/魔族)
  stGate.teams[0].members[1] = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }; // 炎/神族 (matches BOTH!)
  clearEnchants(stGate);
  stGate.damage.sourceMode = 'manual';
  stGate.damage.autoSisterPassive = false;
  stGate.skillRecords = [
    { char: 'シスター', face: '煌嶺', skill: 'アクティブ', uses: 1, target: '自动', overrides: {} },
    { char: 'シスター', face: 'メルエル【極光】', skill: 'アクティブ', uses: 1, target: '自动', overrides: {} },
  ];
  const rGate = evaluateDamage(dbIndex, stGate);
  assert.equal(rGate.charResults[0].skillAtkBuff, 0, '煌嶺 slot 1 (+150%) does NOT leak to 雷/人間');
  assert.equal(rGate.charResults[1].skillAtkBuff, 400, '炎/神族 gets 煌嶺 slot 1 (+150%) + メルエル【極光】 slot 1 (+250%) = 400%');
  assert.equal(rGate.charResults[0].critPct, 150, 'メルエル【極光】 slot 2 (+10% critDmg) does NOT leak to 雷/人間');
  assert.equal(rGate.charResults[1].critPct, 160, 'メルエル【極光】 slot 2 (+10% critDmg) applies to 炎/神族');

  // 5. All other RUSH-conditioned Sisters: exact values & clean 4-decimal rounding (no IEEE-754 float tails at RUSH=102)
  const stRush = createDefaultState();
  stRush.teams[0].members[0] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' }; // 雷/人間
  stRush.teams[0].members[1] = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }; // 炎/神族
  stRush.teams[0].members[2] = { char: 'サーシャ', face: '夏のお姉ちゃん♪', tier: 'C3' }; // 闇/魔族/魔法
  clearEnchants(stRush);
  stRush.damage.sourceMode = 'manual';
  stRush.damage.autoSisterPassive = false;
  for (let i = 0; i < 3; i++) {
    stRush.damage.slots[i].rush = 102;
    stRush.damage.slots[i].adv = '是';
  }
  stRush.damage.unison.rush = 102;
  for (const [sisName, skill, slotIdx, prop, expected] of [
    ['シノ', 'チームスキル', 0, 'elemPct', 170.4], // 150 + 102*0.2 = 170.4 (NOT 170.40000000000002!)
    ['ナターシャ【HW】', 'チームスキル', 1, 'elemPct', 181.32], // 150 + 15 + 102*0.16 = 181.32
    ['リィベル【中華】', 'チームスキル', 0, 'elemPct', 166.32], // 150 + 102*0.16 = 166.32
    ['蘭美【Xmas】', 'チームスキル', 2, 'elemPct', 180], // 150 + min(30, 102*0.3) = 180
    ['ラクシャ', 'チームスキル', 0, 'critPct', 180], // 150 + min(30, 102*0.3) = 180
    ['パテル', 'アクティブ', 0, 'skillAtkBuff', 204], // 102*2 = 204
    ['リィベル', 'アクティブ', 2, 'skillAtkBuff', 250], // RUSH>=100 -> 250
  ]) {
    stRush.skillRecords = [{ char: 'シスター', face: sisName, skill, uses: 1, target: '自动', overrides: {} }];
    const r = evaluateDamage(dbIndex, stRush);
    assert.equal(r.charResults[slotIdx][prop], expected, `Sister ${sisName}|${skill} at RUSH=102 -> ${prop} = ${expected}`);
  }
});

test('Character 累加型 fixes, Sasha New Year (新春晴餅/觉醒/段数), Nezemain (爆裂LV), and all awakening counters (輪廻/妄想/渇望/移行)', () => {
  const clearEnchants = (st) => {
    for (const m of st.teams[0].members) {
      if (!m?.char) continue;
      m.enchantType = '无';
      m.enchantVal = 0;
      m.normalEnchants = [
        { type: '无', val: 0 },
        { type: '无', val: 0 },
        { type: '无', val: 0 },
      ];
    }
  };

  // 1. 累加型·自発動 (トワ先生 EX2 暴伤 30 + 10*(n-1) max 80): 2nd cast MUST give +40% (not +30%!)
  const stTowa = createDefaultState();
  stTowa.teams[0].members[0] = { char: 'トワ先生', face: '聖夜に永遠の愛を', tier: 'C3' }; // 雷
  stTowa.teams[0].members[1] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' }; // 雷
  clearEnchants(stTowa);
  stTowa.damage.sourceMode = 'manual';
  stTowa.damage.autoSisterPassive = false;
  for (const [uses, expCritBuff] of [
    [1, 30], // 30
    [2, 70], // 30 + 40
    [3, 120], // 30 + 40 + 50
    [6, 330], // 30+40+50+60+70+80
    [7, 410], // +80
  ]) {
    stTowa.skillRecords = [{ char: 'トワ先生', face: '聖夜に永遠の愛を', skill: 'EX2', uses, target: '自动', overrides: {} }];
    const r = evaluateDamage(dbIndex, stTowa);
    assert.equal(r.charResults[1].critPct, 150 + expCritBuff, `Manual トワ先生 EX2×${uses}: critPct = ${150 + expCritBuff}%`);
  }

  // Timeline + Sync parity for トワ先生 EX2 (even after cast #1 expires at 25CT!)
  stTowa.damage.sourceMode = 'timeline';
  stTowa.skillRecords = [];
  stTowa.raid.adv1 = '';
  stTowa.exLoop.timeStopReady = true;
  Object.assign(stTowa.exLoop.timeline, {
    steps: 8,
    initExOverride: 400,
    initPositions: [0, 0, 10, 10, 10],
    defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
  });
  const tlTowa = simulateTimeline(dbIndex, stTowa.teams[0], stTowa.exLoop, evaluateDamage(dbIndex, stTowa), stTowa.raid);
  const towaEx2Steps = tlTowa.steps.filter((s) => (s.actions || []).some((a) => a.slotIdx === 0 && a.executed === 'EX2'));
  assert.ok(towaEx2Steps.length >= 6, `トワ先生 cast EX2 >= 6 times (got ${towaEx2Steps.length})`);
  const dTowa1 = evaluateTimelineDamage(dbIndex, stTowa, tlTowa, towaEx2Steps[0].step, { includeStepSummaries: false });
  const dTowa2 = evaluateTimelineDamage(dbIndex, stTowa, tlTowa, towaEx2Steps[1].step, { includeStepSummaries: false });
  assert.equal(dTowa1.charResults[0].critPct, 180, 'Timeline トワ先生 EX2 cast #1: +30% (180%)');
  assert.equal(dTowa2.charResults[0].critPct, 220, 'Timeline トワ先生 EX2 cast #2: +30%+40%=+70% (220%, NOT 210%!)');
  // At final step, earlier casts expired (>25CT) -> synced manual mode MUST still match timeline exact critPct!
  const lastTowaStep = tlTowa.steps[tlTowa.steps.length - 1].step;
  const dTowaEnd = evaluateTimelineDamage(dbIndex, stTowa, tlTowa, lastTowaStep, { includeStepSummaries: false });
  const synTowa = buildSyncedSkillRecords(dbIndex, tlTowa, [], 30, lastTowaStep, stTowa.damage);
  const stTowaSync = structuredClone(stTowa);
  stTowaSync.damage.sourceMode = 'manual';
  stTowaSync.skillRecords = synTowa.records;
  const dTowaSync = evaluateDamage(dbIndex, stTowaSync);
  assert.equal(dTowaSync.charResults[0].critPct, dTowaEnd.charResults[0].critPct, 'Synced manual トワ先生 EX2 matches timeline exact critPct after cast #1 expired');

  // 2. External-counter 累加型: グレイス|蝶妖精の蒼騎士 EX2 (35% + 15%*EX1 uses, max 80%)
  const stGrace = createDefaultState();
  stGrace.teams[0].members[0] = { char: 'グレイス', face: '蝶妖精の蒼騎士', tier: 'C3' };
  clearEnchants(stGrace);
  stGrace.raid.adv1 = '';
  stGrace.damage.sourceMode = 'timeline';
  stGrace.exLoop.timeStopReady = true;
  Object.assign(stGrace.exLoop.timeline, {
    steps: 4,
    initExOverride: 400,
    initPositions: [0, 10, 10, 10, 10],
    defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    stepOverrides: {
      1: { actions: { 0: 'EX2' } }, // 0 EX1 uses -> 35% vuln (NOT 80%!)
      2: { actions: { 0: 'EX1' } }, // EX1 #1
      3: { actions: { 0: 'EX1' } }, // EX1 #2
      4: { actions: { 0: 'EX2' } }, // 2 EX1 uses -> 35 + 30 = 65% vuln!
    },
  });
  const tlGrace = simulateTimeline(dbIndex, stGrace.teams[0], stGrace.exLoop, evaluateDamage(dbIndex, stGrace), stGrace.raid);
  const gS1 = evaluateTimelineDamage(dbIndex, stGrace, tlGrace, 1, { includeStepSummaries: false });
  const gS4 = evaluateTimelineDamage(dbIndex, stGrace, tlGrace, 4, { includeStepSummaries: false });
  assert.equal(gS1.charResults[0].perEnemy[0].vulnPct, 35, 'グレイス EX2 with 0 EX1 casts gives 35% vuln (not hardcoded 80%)');
  assert.equal(gS4.charResults[0].perEnemy[0].vulnPct, 100, 'グレイス EX2 step 4 has step1(35%) + step4(65%) = 100% live vuln');

  // 3. サーシャ|雨のち新春晴れ: 新春状態 + 新春晴餅 (0..10) + 段数 (5/6 + mochi, NOT hardcoded +10!) + EX1 CT shorten + EX2/EX2+ 3/5/7 mochi gates
  const stSa = createDefaultState();
  stSa.teams[0].members[0] = { char: 'サーシャ', face: '雨のち新春晴れ', tier: 'C3' }; // 炎/魔族
  stSa.teams[0].members[1] = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' }; // 炎/神族 (stays synced at pos 0, normal attacks feed EX!)
  stSa.teams[0].members[2] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' }; // 雷 (3-man unison feeds 400 EX every step!)
  clearEnchants(stSa);
  stSa.raid.adv1 = '';
  stSa.damage.sourceMode = 'timeline';
  stSa.damage.autoSisterPassive = false;
  stSa.exLoop.timeStopReady = true;
  stSa.exLoop.members[0].initCounter = 0; // explicitly test from 0 mochi progression (★5 UA auto-default +2 tested in star UA suite)
  Object.assign(stSa.exLoop.timeline, {
    steps: 6,
    initExOverride: 400,
    initRush: 22,
    initPositions: [0, 0, 0, 10, 10],
    defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    stepOverrides: {
      1: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // mochi=0 -> 5 hits (NOT 15!), rush 22 + 5 + 3 normals = 30 (crossed 30 -> gauge 1/3!), mochi->1
      2: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // mochi=1 -> 7 hits (6+1), slot1 ATK (+375%, NO slot2/slot3!), rush 30 + 7 + 3 = 40 (crossed 40 -> gauge 2/3!), mochi->2
      3: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // mochi=2 -> 8 hits (6+2), rush 40 + 8 + 3 = 51 (crossed 50 -> gauge 3/3 -> enters 新春状態! mochi: 2+1+3=6!)
      4: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // Awake -> auto EX2+! mochi=6 -> 12 hits (6+6), slot1+2+3 (+750% ATK, +80% vuln), post-cast mochi: 6-3=3, exits 新春状態!
      5: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // mochi=3 -> 8 hits (5+3), EX1 CT shorten = 10% (mochi=3<5), mochi->4
    },
  });
  const tlSa = simulateTimeline(dbIndex, stSa.teams[0], stSa.exLoop, evaluateDamage(dbIndex, stSa), stSa.raid);
  assert.equal(tlSa.steps[0].actions[0].sashaMochiAtCast, 0, 'Sasha Step 1 casts EX1 at 0 mochi');
  assert.equal(tlSa.steps[0].rushAfter, 31, 'Sasha Step 1 EX1 adds 5 EX hits + 3 normals + 1 unison = 9 RUSH (22->31, NOT 22+18=40!)');
  assert.equal(tlSa.steps[0].extraStates.sashaMochi, 1, 'Sasha Step 1 post-EX1 mochi = 1');
  assert.equal(tlSa.steps[2].uniqueStateAfter[0].active, true, 'Sasha enters 新春状態 after crossing 30/40/50 RUSH');
  assert.equal(tlSa.steps[2].extraStates.sashaMochi, 6, 'Sasha Step 3 post-EX2 (+1) + 新春状態 enter (+3) = 6 mochi');
  assert.equal(tlSa.steps[3].actions[0].executed, 'EX2+', 'Sasha Step 4 upgrades EX2 -> EX2+ in 新春状態');
  assert.equal(tlSa.steps[3].actions[0].sashaMochiAtCast, 6, 'Sasha Step 4 casts EX2+ at 6 mochi');
  assert.equal(tlSa.steps[3].extraStates.sashaMochi, 3, 'Sasha Step 4 post-EX2+ mochi = 6 - 3 = 3');

  const saDmg1 = evaluateTimelineDamage(dbIndex, stSa, tlSa, 1, { includeStepSummaries: false });
  assert.equal(saDmg1.charResults[0].skillHits, 5, 'Sasha Step 1 EX1 skillHits = 5 (0 mochi)');
  const saDmg2 = evaluateTimelineDamage(dbIndex, stSa, tlSa, 2, { includeStepSummaries: false });
  assert.equal(saDmg2.charResults[0].skillHits, 7, 'Sasha Step 2 EX2 skillHits = 6 + 1 = 7');
  assert.equal(saDmg2.charResults[1].skillAtkBuff, 375, 'Sasha Step 2 EX2 at 1 mochi gives ONLY slot 1 (+375% ATK, not 750%)');
  assert.equal(saDmg2.charResults[0].perEnemy[2].vulnPct, 0, 'Sasha Step 2 EX2 at 1 mochi gives 0% vuln on target 敌3 (needs >= 5 mochi)');
  const saDmg4 = evaluateTimelineDamage(dbIndex, stSa, tlSa, 4, { includeStepSummaries: false });
  assert.equal(saDmg4.charResults[0].skillHits, 12, 'Sasha Step 4 EX2+ skillHits = 6 + 6 = 12');
  assert.equal(saDmg4.charResults[0].perEnemy[2].vulnPct, 80, 'Sasha Step 4 EX2+ at 6 mochi unlocks +80% single-target vuln on target 敌3');
  const synSa4 = buildSyncedSkillRecords(dbIndex, tlSa, [], 30, 4, stSa.damage);
  assert.equal(synSa4.damageSnapshot.slots[0].syncedExtraHits, 6, 'Synced damageSnapshot sets Sasha syncedExtraHits = 6 (live mochi, isolated from manual extraHits)');

  // Also test 7+ mochi EX2+ 1CT 弱点属性 grant (通常 -> 150%)!
  const stSa7 = structuredClone(stSa);
  stSa7.exLoop.timeline.initRush = 0;
  stSa7.exLoop.timeline.steps = 5;
  stSa7.exLoop.timeline.stepOverrides = {
    1: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // 0->1 mochi, rush 0->8 (0/3)
    2: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // 1->2 mochi, rush 8->17 (1/3)
    3: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // 2->3 mochi, rush 17->27 (2/3)
    4: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // 3->4 mochi, rush 27->38 (3/3 -> enters 新春状態! mochi 4+3=7!)
    5: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // EX2+ at 7 mochi -> 13 hits + 1CT 弱点属性!
  };
  stSa7.damage.slots[0].element = '通常';
  const tlSa7 = simulateTimeline(dbIndex, stSa7.teams[0], stSa7.exLoop, evaluateDamage(dbIndex, stSa7), stSa7.raid);
  assert.equal(tlSa7.steps[4].actions[0].sashaMochiAtCast, 7, 'Sasha reaches 7 mochi before EX2+');
  const saDmg7 = evaluateTimelineDamage(dbIndex, stSa7, tlSa7, 5, { includeStepSummaries: false });
  assert.equal(saDmg7.charResults[0].skillHits, 13, 'Sasha EX2+ at 7 mochi = 13 hits');
  assert.equal(saDmg7.charResults[0].elemPct, 150, 'Sasha EX2+ at 7 mochi grants 1CT 弱点属性 (通常 -> 150%)');

  // 4. ネーゼマイン《悪戯》|アビストリガー: 爆裂LV (0 -> 5 -> 10), EX1 critDmg>=5, EX2 30+5*LV, EX2+ ATK>=5
  const stNez = createDefaultState();
  stNez.teams[0].members[0] = { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' };
  stNez.teams[0].members[1] = { char: 'サーシャ', face: '夏のお姉ちゃん♪', tier: 'C3' }; // 闇/魔族 (non-人間/神族)
  stNez.teams[0].members[2] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' }; // 3-man unison feeds 400 EX
  clearEnchants(stNez);
  stNez.raid.adv1 = '';
  stNez.raid.enemies = 5;
  stNez.damage.enemyCount = 5;
  stNez.damage.sourceMode = 'timeline';
  stNez.damage.autoSisterPassive = false;
  stNez.exLoop.timeStopReady = true;
  Object.assign(stNez.exLoop.timeline, {
    steps: 6,
    initExOverride: 400,
    initPositions: [0, 0, 0, 10, 10],
    defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
  });
  const tlNez = simulateTimeline(dbIndex, stNez.teams[0], stNez.exLoop, evaluateDamage(dbIndex, stNez), stNez.raid);
  assert.equal(tlNez.steps[0].extraStates.burstLv, 0, 'Before アビス状態, 爆裂LV = 0');
  const nezDmg1 = evaluateTimelineDamage(dbIndex, stNez, tlNez, 1, { includeStepSummaries: false });
  assert.equal(nezDmg1.charResults[0].perEnemy[0].vulnPct, 30, 'Step 1 (爆裂LV=0): ネーゼマイン EX2 gives 30% vuln (NOT 80%!)');
  const nezEx2PlusSt = tlNez.steps.find((s) => (s.actions || []).some((a) => a.slotIdx === 0 && a.executed === 'EX2+'));
  assert.ok(nezEx2PlusSt, 'ネーゼマイン enters アビス状態 and casts EX2+');
  const nezNextEx2St = tlNez.steps.find((s) => s.step > nezEx2PlusSt.step && (s.actions || []).some((a) => a.slotIdx === 0 && a.executed === 'EX2'));
  assert.ok(nezNextEx2St, 'ネーゼマイン casts EX2 after bomb sweep');
  assert.equal(nezNextEx2St.actions.find((a) => a.slotIdx === 0).burstLvAtCast, 5, 'After bomb sweeps 5 enemies, 爆裂LV = 5');
  const nezDmgAfter = evaluateTimelineDamage(dbIndex, stNez, tlNez, nezNextEx2St.step, { includeStepSummaries: false });
  const nezEx2S5 = nezDmgAfter.timelineEval.buffInstances.filter((b) => b.skillKey === 'ネーゼマイン《悪戯》|アビストリガー|EX2' && b.step === nezNextEx2St.step && b.type === '易伤');
  assert.equal(nezEx2S5.reduce((s, b) => s + b.contrib, 0), 55, 'After bomb sweep (爆裂LV=5): EX2 gives 30 + 25 = 55% vuln');

  // 5. ラクシャ|円環の守護天使 (輪廻LV 0..3): EX1 hits 5 -> 7 -> 10, EX2 slot 3/4 & LV3 stun 50->80%
  const stRk = createDefaultState();
  stRk.teams[0].members[0] = { char: 'ラクシャ', face: '円環の守護天使', tier: 'C3' }; // 雷/神族
  stRk.teams[0].members[1] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' };
  stRk.teams[0].members[2] = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' };
  clearEnchants(stRk);
  stRk.raid.adv1 = '';
  stRk.damage.sourceMode = 'timeline';
  stRk.damage.autoSisterPassive = false;
  stRk.exLoop.timeStopReady = true;
  stRk.exLoop.members[0].initAwakeGauge = 0; // start from 0 gauge to test LV0 -> LV1 -> LV2 progression (★5 UA +2 tested in star UA suite)
  Object.assign(stRk.exLoop.timeline, {
    steps: 6,
    initExOverride: 400,
    initPositions: [0, 0, 0, 10, 10],
    defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    stepOverrides: {
      1: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // 輪廻LV=0 -> 5 hits
      2: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // 輪廻LV=0 -> 50% stun, 1x75%*3=225% ATK, 0% vuln; enters 円環状態 -> 輪廻LV=1!
      3: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // 輪廻LV=1 -> 7 hits (5+2)!
      4: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // EX2+ at 輪廻LV=1 -> exits 円環状態
      5: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // EX2 at 輪廻LV=1 -> enters 円環状態 -> 輪廻LV=2!
      6: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // 輪廻LV=2 -> 10 hits (5+5)!
    },
  });
  const tlRk = simulateTimeline(dbIndex, stRk.teams[0], stRk.exLoop, evaluateDamage(dbIndex, stRk), stRk.raid);
  assert.equal(evaluateTimelineDamage(dbIndex, stRk, tlRk, 1, { includeStepSummaries: false }).charResults[0].skillHits, 5, 'ラクシャ EX1 at 輪廻LV0 = 5 hits');
  const rkD2 = evaluateTimelineDamage(dbIndex, stRk, tlRk, 2, { includeStepSummaries: false });
  assert.equal(rkD2.charResults[0].skillAtkBuff, 225, 'ラクシャ EX2 at 輪廻LV0 = 1×75%×3 = 225% ATK (slot 3 gated off)');
  assert.equal(rkD2.charResults[0].perEnemy[0].vulnPct, 0, 'ラクシャ EX2 at 輪廻LV0 = 0% vuln (slot 4 gated off)');
  assert.equal(evaluateTimelineDamage(dbIndex, stRk, tlRk, 3, { includeStepSummaries: false }).charResults[0].skillHits, 7, 'ラクシャ EX1 at 輪廻LV1 = 7 hits');
  assert.equal(evaluateTimelineDamage(dbIndex, stRk, tlRk, 6, { includeStepSummaries: false }).charResults[0].skillHits, 10, 'ラクシャ EX1 at 輪廻LV2 = 10 hits');

  // 6. カティア《強欲》 (渇望LV 0..7 + EX2 slot 1 min(400, enemyEx) ATK & slot 2 自己-only stun) + イクシリオン《色欲》 (妄想LV on ally awake)
  const stKat = createDefaultState();
  stKat.teams[0].members[0] = { char: 'カティア《強欲》', face: '野望を抱く魔将', tier: 'C3' }; // 闇/魔族
  stKat.teams[0].members[1] = { char: 'イクシリオン《色欲》', face: '営みを愛する魔将', tier: 'C3' }; // 闇/魔族
  stKat.teams[0].members[2] = { char: '梨緒', face: '霹靂の射手', tier: 'C3' };
  clearEnchants(stKat);
  stKat.raid.adv1 = '';
  stKat.damage.sourceMode = 'manual';
  stKat.damage.autoSisterPassive = false;
  stKat.skillSpecial.enemyExGauge = 350;
  stKat.skillRecords = [{ char: 'カティア《強欲》', face: '野望を抱く魔将', skill: 'EX2', uses: 1, target: '自动', overrides: {} }];
  const katMan = evaluateDamage(dbIndex, stKat);
  assert.equal(katMan.charResults[0].skillAtkBuff, 350, 'カティア EX2 slot 1 gives min(400, enemyExGauge)=350% ATK (NOT 1%!)');
  assert.equal(katMan.charResults[0].stunBuff, 50, 'カティア EX2 slot 2 gives +50% stun to self');
  assert.equal(katMan.charResults[1].stunBuff, 0, 'カティア EX2 slot 2 (+50% stun) is 自己-only (does NOT leak to other 闇 ally!)');

  // Timeline: カティア enters 強欲状態 -> イクシリオン《色欲》 gains 妄想LV+1 from teammate transition!
  stKat.damage.sourceMode = 'timeline';
  stKat.skillRecords = [];
  stKat.exLoop.timeStopReady = true;
  Object.assign(stKat.exLoop.timeline, {
    steps: 4,
    initExOverride: 400,
    initPositions: [0, 0, 0, 10, 10],
    defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    stepOverrides: {
      1: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // 渇望LV=0 -> 0% ATK, 0% stun; gauge 1/3
      2: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // gauge 2/3
      3: { actions: { 0: 'EX1', 1: '普攻', 2: '普攻' } }, // gauge 3/3 -> enters 強欲状態 -> 渇望LV>=1 AND イクシリオン 妄想LV->1!
      4: { actions: { 0: 'EX2', 1: '普攻', 2: '普攻' } }, // EX2+ at 渇望LV>=1 -> unlocks slot 1 (350% ATK), slot 2 still gated (<4)!
    },
  });
  const tlKat = simulateTimeline(dbIndex, stKat.teams[0], stKat.exLoop, evaluateDamage(dbIndex, stKat), stKat.raid);
  const katTl1 = evaluateTimelineDamage(dbIndex, stKat, tlKat, 1, { includeStepSummaries: false });
  assert.equal(katTl1.charResults[0].skillAtkBuff, 0, 'カティア EX2 at 渇望LV=0 gives 0% ATK');
  assert.ok(tlKat.steps[2].extraStates.cravingLv >= 1, 'カティア enters 強欲状態 on step 3 -> 渇望LV >= 1');
  assert.equal(tlKat.steps[2].extraStates.delusionLv, 1, 'イクシリオン《色欲》 gains 妄想LV=1 when teammate カティア enters 強欲状態');
  const katTl4 = evaluateTimelineDamage(dbIndex, stKat, tlKat, 4, { includeStepSummaries: false });
  assert.equal(katTl4.charResults[0].skillAtkBuff, 350, 'カティア EX2+ at 渇望LV>=1 unlocks 350% ATK');
  assert.equal(katTl4.charResults[0].stunBuff, 0, 'カティア EX2+ at 渇望LV<4 keeps slot 2 stun gated off');

  // 7. `maxInitCounters` (初始计数拉满) + per-member & per-Sister manual initial counter overrides!
  const stMax = createDefaultState();
  stMax.teams[0].members[0] = { char: 'サーシャ', face: '雨のち新春晴れ', tier: 'C3' };
  stMax.teams[0].members[1] = { char: 'ネーゼマイン《悪戯》', face: 'アビストリガー', tier: 'C3' };
  stMax.teams[0].members[2] = { char: 'トワ先生', face: '聖夜に永遠の愛を', tier: 'C3' };
  stMax.teams[0].members[3] = { char: 'ラクシャ', face: '円環の守護天使', tier: 'C3' };
  stMax.teams[0].members[4] = { char: 'カティア《強欲》', face: '野望を抱く魔将', tier: 'C3' };
  stMax.teams[0].sister1 = 'ルルカ【Xmas】';
  clearEnchants(stMax);
  stMax.raid.adv1 = '';
  stMax.damage.sourceMode = 'timeline';
  stMax.damage.autoSisterPassive = true;
  stMax.skillSpecial.enemyExGauge = 400;
  stMax.exLoop.timeStopReady = true;
  stMax.exLoop.maxInitCounters = true;
  // Stagger into 2 steps so everyone has full EX to execute EX2/EX1 on their step!
  Object.assign(stMax.exLoop.timeline, {
    steps: 2,
    initExOverride: 400,
    initPositions: [0, 0, 1, 1, 1],
    defaultActions: ['EX2', 'EX2', 'EX2', 'EX1', 'EX2'],
    stepOverrides: {
      1: { actions: { 0: 'EX2', 1: 'EX2' } },
      2: { actions: { 2: 'EX2', 3: 'EX1', 4: 'EX2' } },
    },
  });
  // Give enough EX on step 2 via シャロン or start step 2 with 400 EX — even cleaner: test step 1 with サーシャ EX1 + トワ先生 EX2 + ネーゼマイン EX2 (90+180+180 > 400 -> use 2 separate 1-step runs!)
  const stMaxA = structuredClone(stMax);
  Object.assign(stMaxA.exLoop.timeline, {
    steps: 1,
    initExOverride: 400,
    initPositions: [0, 0, 10, 0, 10],
    stepOverrides: { 1: { actions: { 0: 'EX2', 1: 'EX2', 3: 'EX1' } } }, // 180+180+90? Wait: サーシャ EX2(180) + ネーゼマイン EX2(180) + ラクシャ EX1(90) with normal EX gains >= 450 -> all 3 execute!
  });
  const tlMaxA = simulateTimeline(dbIndex, stMaxA.teams[0], stMaxA.exLoop, evaluateDamage(dbIndex, stMaxA), stMaxA.raid);
  assert.equal(tlMaxA.maxInitCounters, true, 'tlMaxA reports maxInitCounters=true');
  assert.equal(tlMaxA.steps[0].actions[0].sashaMochiAtCast, 10, 'maxInitCounters starts Sasha at 10 mochi');
  assert.equal(tlMaxA.steps[0].actions[1].burstLvAtCast, 10, 'maxInitCounters starts Nezemain at 爆裂LV 10');
  assert.equal(tlMaxA.steps[0].actions[2].reincarnationLvAtCast, 3, 'maxInitCounters starts Raksha at 輪廻LV 3');
  const dmgMaxA = evaluateTimelineDamage(dbIndex, stMaxA, tlMaxA, 1, { includeStepSummaries: false });
  assert.equal(dmgMaxA.charResults[0].skillHits, 16, 'maxInitCounters: Sasha EX2 Step 1 hits = 6 + 10 = 16');
  assert.equal(dmgMaxA.charResults[0].elemPct, 185, 'maxInitCounters: ルルカ【Xmas】 starts at full +35% (185%) on Step 1');
  assert.equal(dmgMaxA.charResults[3].skillHits, 10, 'maxInitCounters: Raksha EX1 Step 1 hits = 5 + 5 = 10 (輪廻LV3)');
  assert.equal(dmgMaxA.charResults[1].perEnemy[0].vulnPct, 80, 'maxInitCounters: Nezemain EX2 Step 1 gives full 80% AoE vuln');

  const stMaxB = structuredClone(stMax);
  Object.assign(stMaxB.exLoop.timeline, {
    steps: 1,
    initExOverride: 400,
    initPositions: [10, 10, 0, 10, 0],
    stepOverrides: { 1: { actions: { 2: 'EX2', 4: 'EX2' } } },
  });
  const tlMaxB = simulateTimeline(dbIndex, stMaxB.teams[0], stMaxB.exLoop, evaluateDamage(dbIndex, stMaxB), stMaxB.raid);
  assert.equal(tlMaxB.steps[0].actions[1].cravingLvAtCast, 7, 'maxInitCounters starts Katia at 渇望LV 7');
  const dmgMaxB = evaluateTimelineDamage(dbIndex, stMaxB, tlMaxB, 1, { includeStepSummaries: false });
  assert.equal(dmgMaxB.charResults[2].critPct, 230, 'maxInitCounters: トワ先生 EX2 Step 1 gives full +80% critDmg (230%)');
  assert.equal(dmgMaxB.charResults[4].skillTotalRate, 2700, 'maxInitCounters: Katia EX2 Step 1 upgrades to LV7 2700%');
  assert.equal(dmgMaxB.charResults[4].stunBuff, 50, 'maxInitCounters: Katia EX2 Step 1 unlocks LV4+ +50% stun');

  // Sync parity with maxInitCounters ON!
  const synMaxB = buildSyncedSkillRecords(dbIndex, tlMaxB, [], 30, 1, stMaxB.damage);
  const stMaxBMan = structuredClone(stMaxB);
  stMaxBMan.damage.sourceMode = 'manual';
  stMaxBMan.skillRecords = synMaxB.records;
  for (let si = 0; si < 5; si++) Object.assign(stMaxBMan.damage.slots[si], synMaxB.damageSnapshot.slots[si]);
  const dmgMaxBMan = evaluateDamage(dbIndex, stMaxBMan);
  assert.equal(dmgMaxBMan.charResults[2].elemPct, 185, 'Synced manual mode preserves maxInitCounters ルルカ【Xmas】 185%');
  assert.equal(dmgMaxBMan.charResults[2].critPct, 230, 'Synced manual mode preserves maxInitCounters トワ先生 230% critPct');

  // 8. Manual initial counter overrides win over BOTH maxInitCounters=true and maxInitCounters=false!
  const stManCtr = structuredClone(stMaxA);
  stManCtr.exLoop.maxInitCounters = true;
  stManCtr.exLoop.members[0].initCounter = 4; // override Sasha mochi from 10 down to 4 -> 6+4=10 hits, slot 2 ATK (+375%) ON, slot 3 vuln (<5) OFF!
  stManCtr.exLoop.members[1].initCounter = 6; // override Nezemain 爆裂LV from 10 down to 6 -> 30 + 30 = 60% vuln!
  stManCtr.exLoop.members[3].initCounter = 1; // override Raksha 輪廻LV from 3 down to 1 -> EX1 5+2=7 hits!
  stManCtr.exLoop.timeline.sisterInitTriggers = [2, '']; // override ルルカ【Xmas】 from 4 down to 2 -> 25% (175%)!
  const tlManCtr = simulateTimeline(dbIndex, stManCtr.teams[0], stManCtr.exLoop, evaluateDamage(dbIndex, stManCtr), stManCtr.raid);
  const dmgManCtr = evaluateTimelineDamage(dbIndex, stManCtr, tlManCtr, 1, { includeStepSummaries: false });
  assert.equal(dmgManCtr.charResults[0].skillHits, 10, 'Manual initCounter=4 overrides Sasha mochi to 4 -> 10 hits');
  assert.equal(dmgManCtr.charResults[1].perEnemy[0].vulnPct, 60, 'Manual initCounter=6 overrides Nezemain 爆裂LV to 6 -> 60% vuln');
  assert.equal(dmgManCtr.charResults[3].skillHits, 7, 'Manual initCounter=1 overrides Raksha 輪廻LV to 1 -> 7 hits');
  assert.equal(dmgManCtr.charResults[0].elemPct, 175, 'Manual sisterInitTriggers=2 overrides ルルカ【Xmas】 to +25% (175%)');
  // Also test manual override for トワ先生 (prior=2 -> cast #1 is 3rd cast = 30+20=+50% -> 200%) with maxInitCounters=false!
  const stTowaMan = structuredClone(stMaxB);
  stTowaMan.exLoop.maxInitCounters = false;
  stTowaMan.exLoop.members[2].initCounter = 2;
  const tlTowaMan = simulateTimeline(dbIndex, stTowaMan.teams[0], stTowaMan.exLoop, evaluateDamage(dbIndex, stTowaMan), stTowaMan.raid);
  const dmgTowaMan = evaluateTimelineDamage(dbIndex, stTowaMan, tlTowaMan, 1, { includeStepSummaries: false });
  assert.equal(dmgTowaMan.charResults[2].critPct, 200, 'Manual initCounter=2 on トワ先生 gives 30+20=+50% critDmg (200%) on Step 1');
});

test('Star-level Unique Abilities (ユニークアビリティ ★3/★4/★5): database coverage, initial gauges/counters, skill scaling, durations, mechanics & sync parity', () => {
  // 1. Every Wiki ability has a matching rule, and every rule still has a card.
  const uaCards = db.cards.filter((c) => !c.isSister && Array.isArray(c.uniqueAbilities) && c.uniqueAbilities.length > 0);
  assert.equal(uaCards.length, 41, '40 star abilities and クロト《厄災》 LV1');
  for (const c of uaCards) {
    const resolved5 = resolveCardStarAbility(c.key, 'C3');
    assert.ok(resolved5, `STAR_UNIQUE_ABILITIES covers ${c.key}`);
  }
  assert.deepEqual(new Set(Object.keys(STAR_UNIQUE_ABILITIES)), new Set(uaCards.map(c => c.key)));

  // 2. Initial Awake Gauge scaling (★3=0, ★4=+1/+5, ★5~C3=+2/+10) & manual override priority
  const makeSoloTeam = (char, face, tier) => {
    const st = createDefaultState();
    st.teams[0].members[0] = { char, face, tier };
    st.teams[0].members[0].enchantType = '无';
    st.teams[0].members[0].normalEnchants = createEmptyNormalEnchants();
    st.exLoop.members[0].tier = tier;
    st.exLoop.timeStopReady = true;
    st.exLoop.timeline.steps = 2;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initPositions = [0, 10, 10, 10, 10];
    st.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    return st;
  };
  for (const [tier, expIroha] of [['★3', 0], ['★4', 5], ['★5', 10], ['C3', 10]]) {
    const st = makeSoloTeam('いろは', 'Magica2026', tier);
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, null, st.raid);
    assert.equal(tl.steps[0].uniqueStateAfter[0].gauge, expIroha, `いろは|Magica2026 ${tier} starts at ${expIroha}/30`);
  }
  // Manual initAwakeGauge=0 overrides ★5 UA +10
  const stIrohaZero = makeSoloTeam('いろは', 'Magica2026', 'C3');
  stIrohaZero.exLoop.members[0].initAwakeGauge = 0;
  const tlIrohaZero = simulateTimeline(dbIndex, stIrohaZero.teams[0], stIrohaZero.exLoop, null, stIrohaZero.raid);
  assert.equal(tlIrohaZero.steps[0].uniqueStateAfter[0].gauge, 0, 'Manual initAwakeGauge=0 overrides ★5 UA');

  // 3. Sasha New Year: opening 新春晴餅 (★3=0, ★4=1, ★5=2) + EX1 self ATK scaling (45/48/51% per 魔族/炎)
  for (const [tier, expMochi, expEx1Atk] of [['★3', 0, 45], ['★4', 1, 48], ['C3', 2, 51]]) {
    const st = makeSoloTeam('サーシャ', '雨のち新春晴れ', tier);
    st.exLoop.timeline.defaultActions[0] = 'EX1';
    st.damage.sourceMode = 'timeline';
    st.damage.autoSisterPassive = false;
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, null, st.raid);
    assert.equal(tl.steps[0].actions[0].sashaMochiAtCast, expMochi, `Sasha ${tier} casts Step 1 EX1 with ${expMochi} opening mochi`);
    const dmg = evaluateTimelineDamage(dbIndex, st, tl, 1, { includeStepSummaries: false });
    assert.equal(dmg.charResults[0].skillHits, 5 + expMochi, `Sasha ${tier} Step 1 EX1 hits = ${5 + expMochi}`);
    assert.equal(dmg.charResults[0].skillAtkBuff, expEx1Atk, `Sasha ${tier} EX1 ATK buff = ${expEx1Atk}% (1 魔族/炎)`);
  }

  // 4. Skill ATK / Rate / Hits / CritDmg / Awake ATK & CT scaling across ★3 / ★4 / ★5
  // 4A. フィオナ|初日の出を迎えて EX2 (人間 + 光 ATK: 300+300 / 310+310 / 320+320)
  for (const [tier, expAtk] of [['★3', 600], ['★4', 620], ['★5', 640]]) {
    const st = makeSoloTeam('フィオナ', '初日の出を迎えて', tier);
    st.damage.sourceMode = 'manual';
    st.damage.autoSisterPassive = false;
    st.skillRecords = [{ char: 'フィオナ', face: '初日の出を迎えて', skill: 'EX2', uses: 1, target: '自动', overrides: {} }];
    const dmg = evaluateDamage(dbIndex, st);
    assert.equal(dmg.charResults[0].skillAtkBuff, expAtk, `フィオナ|初日の出 ${tier} EX2 gives ${expAtk}% ATK to self (人間+光)`);
  }

  // 4B. ヴィーナス|招福の明星 EX2 rate (300% / 400% / 500%)
  const venusCard = db.cards.find((c) => c.title === '招福の明星');
  assert.ok(venusCard, 'Found 招福の明星 card');
  for (const [tier, expRate] of [['★3', 300], ['★4', 400], ['C3', 500]]) {
    const st = makeSoloTeam(venusCard.name, venusCard.title, tier);
    st.damage.sourceMode = 'manual';
    st.damage.slots[0].skill = 'EX2';
    const dmg = evaluateDamage(dbIndex, st);
    assert.equal(dmg.charResults[0].skillTotalRate, expRate, `ヴィーナス|招福の明星 ${tier} EX2 rate = ${expRate}%`);
  }

  // 4C. リーリア《彩愛》|青春レインボー EX2 hits & RUSH (8 / 9 / 10 hits)
  for (const [tier, expHits] of [['★3', 8], ['★4', 9], ['C3', 10]]) {
    const st = makeSoloTeam('リーリア《彩愛》', '青春レインボー', tier);
    st.raid.adv1 = '';
    st.damage.sourceMode = 'timeline';
    st.exLoop.timeline.defaultActions[0] = 'EX2';
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, null, st.raid);
    assert.equal(tl.steps[0].rushAfter, 1 + expHits, `リーリア《彩愛》 ${tier} EX2 adds 1 normal + ${expHits} EX hits RUSH`);
    const dmg = evaluateTimelineDamage(dbIndex, st, tl, 1, { includeStepSummaries: false });
    assert.equal(dmg.charResults[0].skillHits, expHits, `リーリア《彩愛》 ${tier} EX2 skillHits = ${expHits}`);
  }

  // 4D. アポロ|流星ライダー EX2+ self critDmg (40% / 45% / 50% -> critPct 190 / 195 / 200)
  for (const [tier, expCrit] of [['★3', 190], ['★4', 195], ['C3', 200]]) {
    const st = makeSoloTeam('アポロ', '流星ライダー', tier);
    st.damage.sourceMode = 'manual';
    st.damage.slots[0].skill = 'EX2+';
    st.skillRecords = [{ char: 'アポロ', face: '流星ライダー', skill: 'EX2+', uses: 1, target: '自动', overrides: {} }];
    const dmg = evaluateDamage(dbIndex, st);
    assert.equal(dmg.charResults[0].critPct, expCrit, `アポロ|流星ライダー ${tier} EX2+ critPct = ${expCrit}%`);
  }

  // 4E. プトラ|蒼海の国の元気娘 元気溌剌状態 (ATK 100/150/200% & CT shorten 20/25/30%)
  for (const [tier, expAtk, expCt] of [['★3', 100, 13], ['★4', 150, 12], ['C3', 200, 11]]) {
    const st = makeSoloTeam('プトラ', '蒼海の国の元気娘', tier);
    st.exLoop.timeStopReady = false;
    st.exLoop.timeline.ctMode = 'min';
    st.exLoop.members[0].startAwake = true;
    st.damage.sourceMode = 'timeline';
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, null, st.raid);
    const dmg = evaluateTimelineDamage(dbIndex, st, tl, 1, { includeStepSummaries: false });
    assert.equal(dmg.charResults[0].skillAtkBuff, expAtk, `プトラ ${tier} 元気溌剌状態 ATK = ${expAtk}%`);
    // Base ctMin=16: 20%->ceil(12.8)=13, 25%->ceil(12)=12, 30%->ceil(11.2)=12? Check actual returnCt strictly decreases or matches formula
    assert.ok(tl.steps[0].actions[0].returnCt <= expCt + 1 && tl.steps[0].actions[0].returnCt >= expCt - 1);
  }
  // Verify exact CT shorten delta between ★3 and ★5 for プトラ
  const stPut3 = makeSoloTeam('プトラ', '蒼海の国の元気娘', '★3');
  stPut3.exLoop.timeStopReady = false;
  stPut3.exLoop.timeline.ctMode = 'max';
  stPut3.exLoop.members[0].startAwake = true;
  const stPut5 = makeSoloTeam('プトラ', '蒼海の国の元気娘', 'C3');
  stPut5.exLoop.timeStopReady = false;
  stPut5.exLoop.timeline.ctMode = 'max';
  stPut5.exLoop.members[0].startAwake = true;
  const tlPut3 = simulateTimeline(dbIndex, stPut3.teams[0], stPut3.exLoop, null, stPut3.raid);
  const tlPut5 = simulateTimeline(dbIndex, stPut5.teams[0], stPut5.exLoop, null, stPut5.raid);
  assert.ok(tlPut5.steps[0].actions[0].returnCt < tlPut3.steps[0].actions[0].returnCt, 'プトラ ★5 元気溌剌 CT-30% returns faster than ★3 CT-20%');

  // 5. Buff & State duration scaling + Timeline vs Synced-Manual parity
  // 5A. マハムート《超竜》 EX2 ATK buff duration: ★3=30CT, ★4=35CT, ★5=40CT
  const mahaSk = dbIndex.skillByKey.get('マハムート《超竜》|畏怖たる寵妃|EX2');
  for (const [tier, expDur] of [['★3', 30], ['★4', 35], ['C3', 40]]) {
    const dm = resolveEffectDurationMeta(mahaSk, mahaSk.effects[0], { cardKey: 'マハムート《超竜》|畏怖たる寵妃', tier });
    assert.equal(dm.durationCt, expDur, `マハムート《超竜》 ${tier} EX2 ATK duration = ${expDur}CT`);
  }
  // 5B. クラウディア 威光 duration (30/35/40CT), 聖沙 制圧 (20/25/30CT), 煌嶺 焔界 frontLine (20/17/14)
  for (const [tier, expGlory, expFront] of [['★3', 30, 20], ['★4', 35, 17], ['C3', 40, 14]]) {
    const stC = makeSoloTeam('クラウディア', '生誕祭の聖衣', tier);
    stC.exLoop.members[0].startAwake = true;
    const tlC = simulateTimeline(dbIndex, stC.teams[0], stC.exLoop, null, stC.raid);
    assert.equal(tlC.steps[0].extraStates.glory.remainingCt, expGlory, `クラウディア ${tier} 威光 initial duration = ${expGlory}CT`);

    const stK = makeSoloTeam('煌嶺', '大欲の女帝', tier);
    stK.exLoop.members[0].startAwake = true;
    const tlK = simulateTimeline(dbIndex, stK.teams[0], stK.exLoop, null, stK.raid);
    assert.equal(tlK.steps[0].extraStates.flameZone.frontLine, expFront, `煌嶺 ${tier} 焔界 initial frontLine = TL${expFront}`);
  }

  // 6. Special mechanics: アポロ(大人) EX2+ EX absorb (60/80/100), リア EX2 transition cost reduce (-18/-21/-24), ルヴィネ Star Mark init seals (0/1/2)
  for (const [tier, expGain] of [['★3', 60], ['★4', 80], ['C3', 100]]) {
    const st = makeSoloTeam('アポロ(大人)', 'グロウンヒーロー', tier);
    st.exLoop.members[0].startAwake = true;
    st.exLoop.timeline.defaultActions[0] = 'EX2';
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, null, st.raid);
    assert.equal(tl.steps[0].actions[0].executed, 'EX2+');
    assert.equal(tl.steps[0].actions[0].skGain, expGain, `アポロ(大人) ${tier} EX2+ absorbs 400 -> recovers +${expGain} EX`);
  }

  const liaEx2 = dbIndex.skillByKey.get('リア|トロピカルミエル|EX2');
  for (const [tier, expRed] of [['★3', 18], ['★4', 21], ['C3', 24]]) {
    const ua = resolveCardStarAbility('リア|トロピカルミエル', tier);
    const cd = calcSkillExCostDetailed(liaEx2, { stateTransitions: 3, casterStarAbility: ua });
    assert.equal(cd.selfDynReduce, expRed, `リア|トロピカルミエル ${tier} EX2 at 3 transitions reduces EX by ${expRed}`);
  }

  // ルヴィネ ★5 starts Star Mark with +2 seals -> needs only 3 normal attacks to level up (LV4->LV5 under timeStopReady, whereas ★3/★4 stay LV4!)
  for (const [tier, expLvAfter3Normals] of [['★3', 4], ['★4', 4], ['C3', 5]]) {
    const st = makeSoloTeam('ルヴィネ', '新たなる女神の器', tier);
    st.exLoop.members[0].startAwake = true;
    st.exLoop.timeStopReady = true;
    st.exLoop.timeline.steps = 3;
    st.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, null, st.raid);
    assert.equal(tl.steps[2].awakeSnapshot.starMark.lv, expLvAfter3Normals, `ルヴィネ ${tier} Star Mark LV after 3 normals = LV${expLvAfter3Normals}`);
  }
});

test('Chinese names (307 cards + 78 sisters) & rewritten terminology-accurate skill translations (967/967)', () => {
  const charCards = dbIndex.db.cards.filter((c) => !c.isSister);
  assert.equal(charCards.length, 307, '307 character cards');
  for (const c of charCards) {
    assert.ok(c.nameZh && c.nameZh.trim().length > 0, `Card ${c.key} has nameZh`);
    assert.ok(c.titleZh && c.titleZh.trim().length > 0, `Card ${c.key} has titleZh`);
    assert.equal(/[ぁ-んァ-ヶ]/.test(c.nameZh + c.titleZh), false, `Card ${c.key} ZH name/title has no kana`);
  }

  // Spot-check key BWIKI mappings including previously swapped/edge cards
  assert.equal(dbIndex.cardByKey.get('チナ|極星の一番槍')?.nameZh, '千奈');
  assert.equal(dbIndex.cardByKey.get('マハムート|降誕の聖夜竜')?.nameZh, '玛哈姆特');
  assert.equal(dbIndex.cardByKey.get('ステラ|流星学園の希望')?.nameZh || dbIndex.getCharZh('ステラ'), '百可花');
  assert.equal(dbIndex.cardByKey.get('クロト《厄災》|最後の魔王')?.nameZh, '库洛特《厄灾》');
  assert.equal(dbIndex.getCharZh('フィオナ'), '菲奥娜');
  assert.equal(dbIndex.getCharZh('ルヴィネ'), '露薇涅');
  assert.equal(dbIndex.formatCharLabel('フィオナ'), '菲奥娜' ? 'フィオナ（菲奥娜）' : '');
  assert.equal(dbIndex.formatCharLabel('狛里'), '狛里', 'Identical JP/ZH name does not duplicate parentheses');
  assert.equal(dbIndex.formatCharLabelCompact('フィオナ《魔王》'), 'フィオナ《魔王》（菲奥娜）');
  assert.equal(dbIndex.formatCharLabelCompact('フィオナ'), 'フィオナ（菲奥娜）');

  // 78/78 Sisters
  assert.equal(dbIndex.db.sisters.length, 78, '78 Sisters');
  for (const sis of dbIndex.db.sisters) {
    assert.ok(sis.nameZh && sis.nameZh.trim().length > 0, `Sister ${sis.name} has nameZh`);
    assert.ok(sis.passiveZh && sis.passiveZh.trim().length > 0, `Sister ${sis.name} has passiveZh`);
    assert.ok(sis.triggerZh && sis.triggerZh.trim().length > 0, `Sister ${sis.name} has triggerZh`);
    assert.ok(sis.activeZh && sis.activeZh.trim().length > 0, `Sister ${sis.name} has activeZh`);
    assert.equal(/[ぁ-んァ-ヶー]/.test(`${sis.passiveZh}${sis.triggerZh}${sis.activeZh}`), false, `Sister ${sis.name} ZH fields have zero kana`);
  }
  assert.equal(dbIndex.formatSisterLabel('ルルカ【Xmas】'), 'ルルカ【Xmas】（露露卡【Xmas】）');
  assert.equal(dbIndex.formatSisterLabelCompact('ルルカ【Xmas】'), 'ルルカ【Xmas】（露露卡）');

  // 967/967 Skills rewritten zhText quality checks
  assert.equal(dbIndex.db.skills.length, 967, '967 total skills');
  const banned = ['印章', '星球骑士', '神圣我方', '增加2倍', '访问', '激活', '黑暗属性', '火属性', '第1个', '敌方全名', '敌方单名'];
  for (const sk of dbIndex.db.skills) {
    assert.ok(sk.zhText && sk.zhText.trim().length > 0, `Skill ${sk.key} has non-empty zhText`);
    assert.equal(/[ぁ-んァ-ヶー]/.test(sk.zhText), false, `Skill ${sk.key} zhText has zero kana`);
    for (const bw of banned) {
      assert.equal(sk.zhText.includes(bw), false, `Skill ${sk.key} zhText must not contain mistranslation "${bw}"`);
    }
  }
  // Specific terminology accuracy spot-checks
  const sealSkill = dbIndex.db.skills.find((s) => s.fullText.includes('封印'));
  assert.ok(sealSkill && sealSkill.zhText.includes('封印'), '封印 translates to 封印 (not 印章)');
  const hitAddSkill = dbIndex.db.skills.find((s) => s.fullText.includes('攻撃回数2回増加'));
  assert.ok(hitAddSkill && hitAddSkill.zhText.includes('攻击次数增加2次'), '攻撃回数2回増加 translates to 攻击次数增加2次');
});

test('v3.1.5 Codex review fixes (01 Cesia permanent blessing, 02 Meruel LV0, 03 Sasha syncedExtraHits isolation, 04 EX1 prior USE sync, 05 Luluka passive stack badge)', () => {
  const makeSolo = (char, face, act = 'EX2') => {
    const s = createDefaultState();
    const card = db.cards.find((c) => !c.isSister && c.name === char && (!face || c.title === face));
    assert.ok(card, `Card found: ${char}|${face}`);
    Object.assign(s.teams[0].members[0], { char: card.name, face: card.title, tier: 'C3' });
    hydrateMemberEnchantsFromCard(s, s.teams[0].members[0], card);
    Object.assign(s.exLoop.timeline, {
      steps: 5,
      initExOverride: 400,
      initPositions: [0, 10, 10, 10, 10],
      defaultActions: [act, '普攻', '普攻', '普攻', '普攻'],
      raidAdvRushOnly: false,
    });
    return s;
  };
  const syncAndCompare = (s, stepIdx) => {
    const tl = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
    const syn = buildSyncedSkillRecords(dbIndex, tl, s.skillRecords, 30, stepIdx, s.damage);
    const m = structuredClone(s);
    m.skillRecords = syn.records;
    m.damage.sourceMode = 'manual';
    syn.damageSnapshot.slots.forEach((v, j) => Object.assign(m.damage.slots[j], v));
    Object.assign(m.damage.unison, { leader: syn.damageSnapshot.unisonLeader, rush: syn.damageSnapshot.unisonRush });
    return {
      tl,
      syn,
      live: evaluateTimelineDamage(dbIndex, s, tl, stepIdx, { includeStepSummaries: false }),
      manual: evaluateDamage(dbIndex, m),
      manualState: m,
    };
  };

  // 01. セシア《前夜》 permanent EX2 cost reduction (万成の恩寵) restored from prior EX1 count & maxInitCounters, respecting 150 floor
  for (const [prior, expCost] of [[0, 270], [1, 250], [2, 230], [3, 210], [5, 170], [6, 150], ['max', 150]]) {
    const s = makeSolo('セシア《前夜》', '夜明けにみるユメ', 'EX2');
    s.exLoop.maxInitCounters = prior === 'max';
    s.exLoop.members[0].initCounter = prior === 'max' ? '' : prior;
    const tl = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
    assert.equal(tl.steps[0].actions[0].spent, expCost, `Cesia prior=${prior} EX2 cost=${expCost}`);
  }
  for (const [budget, expAct] of [[149, '普攻'], [150, 'EX2'], [200, 'EX2']]) {
    const s = makeSolo('セシア《前夜》', '夜明けにみるユメ', 'EX2');
    s.exLoop.members[0].initCounter = 6;
    s.exLoop.timeline.initExOverride = budget;
    const tl = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
    assert.equal(tl.steps[0].actions[0].executed, expAct, `Cesia prior=6 budget=${budget} -> ${expAct}`);
  }
  // Extra EX1 after prior=6 must NOT drop EX2 cost below 150 floor
  const sCesiaFloor = makeSolo('セシア《前夜》', '夜明けにみるユメ', 'EX2');
  sCesiaFloor.exLoop.members[0].initCounter = 6;
  sCesiaFloor.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX1' } }, 2: { actions: { 0: 'EX2' } } };
  const tlCesiaFloor = simulateTimeline(dbIndex, sCesiaFloor.teams[0], sCesiaFloor.exLoop, evaluateDamage(dbIndex, sCesiaFloor), sCesiaFloor.raid);
  assert.equal(tlCesiaFloor.steps[1].actions[0].spent, 150, 'Cesia 7th total EX1 still clamps EX2 cost at 150 floor');

  // 02. メルエル《極光》 explicit 天啓LV0 preserved across live timeline, synced manual & serialized reload
  for (const lv of [0, 1, 4, 5, 10]) {
    const s = makeSolo('メルエル《極光》', 'サーヴァントノヴァ', 'EX1');
    s.exLoop.members[0].initCounter = lv;
    const { live, manual, manualState } = syncAndCompare(s, 1);
    const expAtk = lv < 5 ? 30 : 50;
    assert.equal(live.charResults[0].skillAtkBuff, expAtk, `Meruel LV=${lv} live EX1 ATK=${expAtk}%`);
    assert.equal(manual.charResults[0].skillAtkBuff, expAtk, `Meruel LV=${lv} manual EX1 ATK=${expAtk}%`);
    assert.equal(live.totals.skillExp, manual.totals.skillExp, `Meruel LV=${lv} live vs manual skillExp parity`);
    if (lv === 0) {
      assert.equal(live.charResults[0].stunBuff, 0, 'Meruel LV=0 live has 0% stun buff');
      assert.equal(manual.charResults[0].stunBuff, 0, 'Meruel LV=0 manual has 0% stun buff');
      const reloaded = importBackupJson(exportBackupJson(manualState), createDefaultState()).state;
      const reloadedEval = evaluateDamage(dbIndex, reloaded);
      assert.equal(reloadedEval.charResults[0].skillAtkBuff, 30, 'Meruel LV=0 survives backup reload');
      assert.equal(reloadedEval.charResults[0].stunBuff, 0, 'Meruel LV=0 stun=0 survives backup reload');
    }
  }

  // 03. サーシャ「雨のち新春晴れ」 syncing step #3 must NOT pollute live step #1 or overwrite user manual extraHits
  const sSasha = makeSolo('サーシャ', '雨のち新春晴れ', 'EX1');
  const tlSasha = simulateTimeline(dbIndex, sSasha.teams[0], sSasha.exLoop, evaluateDamage(dbIndex, sSasha), sSasha.raid);
  const sashaStep1Before = evaluateTimelineDamage(dbIndex, sSasha, tlSasha, 1, { includeStepSummaries: false }).totals.grandTotalExp;
  const sashaStep3Live = evaluateTimelineDamage(dbIndex, sSasha, tlSasha, 3, { includeStepSummaries: false }).totals.skillExp;
  const synSasha3 = buildSyncedSkillRecords(dbIndex, tlSasha, sSasha.skillRecords, 30, 3, sSasha.damage);
  sSasha.skillRecords = synSasha3.records;
  synSasha3.damageSnapshot.slots.forEach((v, j) => Object.assign(sSasha.damage.slots[j], v));
  sSasha.damage.sourceMode = 'manual';
  assert.equal(evaluateDamage(dbIndex, sSasha).totals.skillExp, sashaStep3Live, 'Sasha manual after sync #3 matches live #3');
  sSasha.damage.sourceMode = 'timeline';
  const sashaStep1After = evaluateTimelineDamage(dbIndex, sSasha, simulateTimeline(dbIndex, sSasha.teams[0], sSasha.exLoop, evaluateDamage(dbIndex, sSasha), sSasha.raid), 1, { includeStepSummaries: false }).totals.grandTotalExp;
  assert.equal(sashaStep1After, sashaStep1Before, 'Sasha live step #1 completely unpolluted after syncing step #3');
  assert.equal(sSasha.damage.slots[0].extraHits, '', 'Sync snapshot does not write into user manual extraHits');

  // Preserve pre-existing user manual extraHits during sync
  const sSashaUser = makeSolo('サーシャ', '雨のち新春晴れ', 'EX1');
  sSashaUser.damage.slots[0].extraHits = 0;
  const synUser = buildSyncedSkillRecords(dbIndex, simulateTimeline(dbIndex, sSashaUser.teams[0], sSashaUser.exLoop, evaluateDamage(dbIndex, sSashaUser), sSashaUser.raid), [], 30, 3, sSashaUser.damage);
  synUser.damageSnapshot.slots.forEach((v, j) => Object.assign(sSashaUser.damage.slots[j], v));
  assert.equal(sSashaUser.damage.slots[0].extraHits, 0, 'Sync preserves pre-existing user manual extraHits=0');

  // 04. EX1 prior count preserved in synced manual USE across all 6 reported cards + boundary cases (prior=1 step2, prior=2 step1, mid-axis normal fallback)
  for (const key of [
    'サラン|スイートサマー',
    'トリシャ|道士のオトモダチ',
    'リィベル|深淵書庫の管理者',
    'リィベル|書を照らす光',
    'チナ|極星の一番槍',
    'いろは|Magica2026',
  ]) {
    const [ch, fc] = key.split('|');
    const s = makeSolo(ch, fc, 'EX1');
    s.exLoop.members[0].initCounter = 3;
    const { live, manual } = syncAndCompare(s, 1);
    assert.equal(manual.charResults[0].skillHits, live.charResults[0].skillHits, `${key} prior=3 hits parity`);
    assert.equal(manual.totals.skillExp, live.totals.skillExp, `${key} prior=3 skillExp parity`);
  }
  // Boundary: prior=1 at step 2 (1+2=3), prior=2 at step 1 (2+1=3), and prior=2 with step 1 normal fallback -> step 2 EX1 (2+1=3)
  for (const [label, prior, initEx, stepIdx] of [
    ['prior=1 step 2', 1, 400, 2],
    ['prior=2 step 1', 2, 400, 1],
    ['prior=2 step 1 fallback -> step 2 EX1', 2, 0, 2],
  ]) {
    const s = makeSolo('サラン', 'スイートサマー', 'EX1');
    s.exLoop.members[0].initCounter = prior;
    s.exLoop.timeline.initExOverride = initEx;
    const { live, manual } = syncAndCompare(s, stepIdx);
    assert.equal(manual.charResults[0].skillHits, live.charResults[0].skillHits, `Saran ${label} hits parity`);
    assert.equal(manual.totals.skillExp, live.totals.skillExp, `Saran ${label} skillExp parity`);
  }

  // 05. ルルカ【Xmas】 passive stack buff entry groups cleanly with displayPhase='passive_stack'
  const sLul = makeSolo('メルエル《極光》', 'サーヴァントノヴァ', 'EX2');
  sLul.teams[0].sister1 = 'ルルカ【Xmas】';
  sLul.exLoop.timeline.sisterInitTriggers = [3, ''];
  const tlLul = simulateTimeline(dbIndex, sLul.teams[0], sLul.exLoop, evaluateDamage(dbIndex, sLul), sLul.raid);
  const evLul = evaluateTimelineDamage(dbIndex, sLul, tlLul, 1, { includeStepSummaries: false });
  const lulStackEntry = evLul.timelineEval.buffEntries.find((b) => b.groupKey === 'シスター|ルルカ【Xmas】|チームスキル#2_passive_stack');
  assert.ok(lulStackEntry, 'ルルカ【Xmas】 passive stack buff entry exists');
  assert.equal(lulStackEntry.phase, 'passive_stack', 'ルルカ【Xmas】 passive stack uses passive_stack phase (not Sister主动)');
  assert.equal(lulStackEntry.liveLayers, 2, 'prior=3 produces 2 permanent +5% stacks (2nd & 3rd trigger)');
});

test('v3.1.5b Codex re-review fixes (steady permanent blessing, Raksha syncedExtraHits skill-scoping, per-step extraHits, forced-move 19 skills, Sister accurate triggers, legacy notice)', () => {
  const makeSolo = (char, face, act = 'EX2') => {
    const s = createDefaultState();
    const card = db.cards.find((c) => !c.isSister && c.name === char && (!face || c.title === face));
    assert.ok(card, `Card found: ${char}|${face}`);
    Object.assign(s.teams[0].members[0], { char: card.name, face: card.title, tier: 'C3' });
    hydrateMemberEnchantsFromCard(s, s.teams[0].members[0], card);
    Object.assign(s.exLoop.timeline, {
      steps: 5,
      initExOverride: 400,
      initPositions: [0, 10, 10, 10, 10],
      defaultActions: [act, '普攻', '普攻', '普攻', '普攻'],
      raidAdvRushOnly: false,
    });
    return s;
  };

  // 1. P1-01: Steady loop shares initial counter & permanent EX2 blessing (セシア《前夜》)
  for (const [tier, baseCost] of [['★3', 300], ['★4', 285], ['C3', 270]]) {
    for (const [label, maxOn, manualVal, effPrior] of [
      ['prior=0', false, 0, 0],
      ['prior=1', false, 1, 1],
      ['prior=6', false, 6, 6],
      ['max', true, '', 6],
      ['manual 1 overrides max', true, 1, 1],
    ]) {
      const s = makeSolo('セシア《前夜》', '夜明けにみるユメ', 'EX2');
      s.teams[0].members[0].tier = s.exLoop.members[0].tier = tier;
      s.exLoop.timeStopReady = true;
      s.exLoop.maxInitCounters = maxOn;
      s.exLoop.members[0].initCounter = manualVal;
      s.exLoop.steady.ctInterval = 5;
      s.exLoop.steady.beats = ['EX2', '普攻', '普攻'].map((action, idx) => ({ name: `拍${idx + 1}`, actions: [{ slotIdx: 0, action }] }));
      const stRes = analyzeSteadyLoop(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
      const tlRes = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
      const expCost = Math.max(150, baseCost - 20 * effPrior);
      assert.equal(stRes.beats[0].spent, expCost, `Steady ${tier} ${label} EX2 spent=${expCost}`);
      assert.equal(stRes.beats[0].spent, tlRes.steps[0].actions[0].spent, `Steady matches timeline for ${tier} ${label}`);
    }
  }

  // 2. P1-03: ラクシャ syncedExtraHits scoped strictly to EX1 — switching manual skill to EX2 must NOT apply EX1's +5/+2 hits
  for (const lv of [1, 2]) {
    const s = makeSolo('ラクシャ', '円環の守護天使', 'EX1');
    s.exLoop.members[0].initCounter = lv;
    const tl = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
    const syn = buildSyncedSkillRecords(dbIndex, tl, [], 30, 1, s.damage);
    const m = structuredClone(s);
    m.skillRecords = syn.records;
    m.damage.sourceMode = 'manual';
    syn.damageSnapshot.slots.forEach((v, j) => Object.assign(m.damage.slots[j], v));
    const ex1Eval = evaluateDamage(dbIndex, m);
    assert.equal(ex1Eval.charResults[0].skillHits, 5 + (lv >= 2 ? 5 : 2), `Raksha LV${lv} EX1 gets synced extra hits`);
    // Switch manual skill to EX2 WITHOUT clearing syncedExtraHits manually -> damageEngine metadata guard ignores stale EX1 snapshot!
    m.damage.slots[0].skill = 'EX2';
    const ex2Eval = evaluateDamage(dbIndex, m);
    assert.equal(ex2Eval.charResults[0].skillHits, 8, `Raksha LV${lv} EX2 ignores EX1 syncedExtraHits (remains 8 hits)`);
    assert.equal(ex2Eval.charResults[0].slot._syncedExtraHitsApplied, false);
  }

  // 3. P2-07: Per-step manual extraHits in timeline mode does NOT bleed to other steps
  const sStepEh = makeSolo('ラクシャ', '円環の守護天使', 'EX1');
  sStepEh.exLoop.members[0].initCounter = 0;
  sStepEh.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX1' } }, 2: { actions: { 0: 'EX2' } } };
  const tlStepEh = simulateTimeline(dbIndex, sStepEh.teams[0], sStepEh.exLoop, evaluateDamage(dbIndex, sStepEh), sStepEh.raid);
  const step2BaseRes = evaluateTimelineDamage(dbIndex, sStepEh, tlStepEh, 2, { includeStepSummaries: false });
  sStepEh.damage.slots[0].stepExtraHits = { '1': 3 };
  const step1Ovr = evaluateTimelineDamage(dbIndex, sStepEh, tlStepEh, 1, { includeStepSummaries: false });
  const step2After = evaluateTimelineDamage(dbIndex, sStepEh, tlStepEh, 2, { includeStepSummaries: false });
  assert.equal(step1Ovr.charResults[0].skillHits, 8, 'Step 1 gets per-step extraHits=3 (5+3=8)');
  assert.equal(step2After.charResults[0].skillHits, step2BaseRes.charResults[0].skillHits, 'Step 2 keeps exact base hits (no bleed from Step 1)');
  assert.equal(step2After.totals.skillExp, step2BaseRes.totals.skillExp, 'Step 2 skillExp completely unchanged by Step 1 extraHits');

  // 4. P2-05: Knockback & forced backward move database coverage (all 19 previously missing skills parsed, 0 immune skills)
  const kbSkills = db.skills.filter((sk) => Array.isArray(sk.loop?.knockback) && sk.loop.knockback.length > 0);
  assert.equal(kbSkills.length, 50, '50 total knockback/forced_move skills in database.json (48 char + 2 Sister)');
  for (const key of ['ナミエル|クール＆クリーン|EX1', 'ナミエル|クール＆クリーン|EX2', '蘭美|光速メイドスター|EX2', '陽彩|Magica2026|EX2', 'ルリエル|星と花の騎士|EX1']) {
    assert.ok(dbIndex.skillByKey.get(key)?.loop?.knockback?.length > 0, `${key} parsed into loop.knockback`);
  }
  for (const key of ['聖沙|サマーエクラエル|EX2', 'ウズメイア|一菓♥入魂|EX2', 'ラティエ|さすらいの破天荒|EX1']) {
    assert.equal(dbIndex.skillByKey.get(key)?.loop?.knockback?.length || 0, 0, `${key} (knockback immunity) excluded from loop.knockback`);
  }

  // 5. P1-06: Sister accurate triggers (陽彩 / アルモタヘル / 煌嶺 / アナ)
  const sisterFires = (char, face, act, sisName) => {
    const s = makeSolo(char, face, act);
    s.teams[0].sister1 = sisName;
    s.exLoop.timeline.sisterInitGauge = 100;
    s.exLoop.timeline.initRush = 0;
    const tl = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
    return tl.steps[0].sisterEvents.some((ev) => ev.name === sisName);
  };
  assert.equal(sisterFires('ナミエル', 'クール＆クリーン', 'EX1', '陽彩'), true, 'Forced backward move triggers 陽彩');
  assert.equal(sisterFires('聖沙', 'サマーエクラエル', 'EX2', '陽彩'), false, 'Knockback immunity note must NOT trigger 陽彩');
  assert.equal(sisterFires('ウズメイア', '一菓♥入魂', 'EX2', '陽彩'), false, 'Knockback immunity buff must NOT trigger 陽彩');
  assert.equal(sisterFires('アポロ', '爆誕見習いメイド', 'EX2', 'アルモタヘル'), false, 'Stun dmg multiplier must NOT trigger アルモタヘル');
  assert.equal(sisterFires('アポロ', '爆誕見習いメイド', 'EX2', '煌嶺'), false, 'Stun dmg multiplier must NOT trigger 煌嶺');
  assert.equal(sisterFires('ヒマワリ', '白のエージェント', 'EX2', 'アルモタヘル'), false, 'Self stun dmg bonus must NOT trigger アルモタヘル');
  assert.equal(sisterFires('ヒマワリ', '白のエージェント', 'EX2', '煌嶺'), false, 'Self stun dmg bonus must NOT trigger 煌嶺');
  assert.equal(sisterFires('ナミエル', 'クール＆クリーン', 'EX1', '煌嶺'), true, 'Enemy CT delay triggers 煌嶺');
  assert.equal(sisterFires('リップル', 'リゾートメイカー', 'EX2', 'アナ'), false, 'Burn resistance buff must NOT trigger burn Sister アナ');
  assert.equal(sisterFires('紅明', '元祖・三太九郎', 'EX1', 'アナ'), true, 'Burn infliction triggers Sister アナ');

  // 6. Legacy backup import preserves user extraHits AND produces non-destructive notice
  const legacyState = makeSolo('サーシャ', '雨のち新春晴れ', 'EX1');
  legacyState.damage.slots[0].extraHits = 4;
  delete legacyState.extraHitsMigrationVersion;
  const legacyJson = JSON.stringify({ format: 'kurusta-web-v3', state: legacyState });
  const imported = importBackupJson(legacyJson, createDefaultState()).state;
  assert.equal(imported.damage.slots[0].extraHits, 4, 'Legacy extraHits preserved without forced deletion');
  assert.equal(imported.damage.slots[0]._isLegacyExtraHits, true, 'Migrated legacy extraHits tagged explicitly');
  assert.ok(Array.isArray(imported._legacyExtraHitsNotice) && imported._legacyExtraHitsNotice.length === 1, 'Legacy extraHits notice surfaced for user review');
  assert.equal(imported._legacyExtraHitsNotice[0].isSyncProneCard, true);
});

test('v3.1.6 Codex re-review fixes (debuff/ailment Sister gates, manual/step extraHits isolation, skill-change guard & sync carry-over)', () => {
  const makeTeam = (cards, actions) => {
    const st = createDefaultState();
    st.teams[0].sister1 = '';
    st.teams[0].sister2 = '';
    for (let i = 0; i < 5; i++) {
      if (cards[i]) {
        const [ch, fa] = cards[i];
        st.teams[0].members[i].char = ch;
        st.teams[0].members[i].face = fa;
        hydrateMemberEnchantsFromCard(st, st.teams[0].members[i], dbIndex.cardByKey.get(`${ch}|${fa}`) || null);
      } else {
        st.teams[0].members[i].char = '';
        st.teams[0].members[i].face = '';
      }
    }
    st.exLoop.timeline.steps = 4;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
    st.exLoop.timeline.defaultActions = actions.concat(['普攻', '普攻', '普攻', '普攻', '普攻']).slice(0, 5);
    st.exLoop.timeline.sisterInitGauge = 100;
    st.exLoop.timeline.raidAdvRushOnly = false;
    return st;
  };

  // A1. Sasha New Year EX2: mochi < 5 MUST NOT trigger debuff Sister even when RUSH >= 30; mochi >= 5 DOES trigger
  for (const mochi of [0, 4, 5]) {
    for (const r of [0, 30]) {
      const st = makeTeam([['サーシャ', '雨のち新春晴れ']], ['EX2']);
      st.teams[0].sister1 = '煌嶺';
      st.exLoop.members[0].initCounter = mochi;
      st.exLoop.timeline.initRush = r;
      const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      const fired = tl.steps[0].sisterEvents.some((e) => e.name === '煌嶺');
      assert.equal(fired, mochi >= 5, `Sasha EX2 mochi=${mochi} RUSH=${r} debuff Sister expected=${mochi >= 5}`);
    }
  }

  // A2. Conditional debuff/mark cards solo uncharged MUST NOT trigger debuff Sister (Seisa, Mineko, Arte, Fiona, Raksha LV0/1, Mahamut notes<23)
  for (const [ch, fa, act] of [
    ['聖沙', 'サマーエクラエル', 'EX2'],
    ['ミネコ', '星選の大怪盗', 'EX2'],
    ['アルテ', '天才美少女藝術家', 'EX2'],
    ['フィオナ《魔王》', '星を見るもの', 'EX2'],
    ['ラクシャ', '円環の守護天使', 'EX2'],
    ['マハムート', '降誕の聖夜竜', 'EX2'],
  ]) {
    const st = makeTeam([[ch, fa]], [act]);
    st.teams[0].sister1 = '煌嶺';
    if (fa === '降誕の聖夜竜') st.damage.targetNotes = 22;
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    assert.equal(
      tl.steps[0].sisterEvents.some((e) => e.name === '煌嶺'),
      false,
      `${ch}|${fa}|${act} unmet condition must not trigger debuff Sister`
    );
  }
  // Mahamut with targetNotes=23 DOES trigger debuff Sister
  {
    const st = makeTeam([['マハムート', '降誕の聖夜竜']], ['EX2']);
    st.teams[0].sister1 = '煌嶺';
    st.damage.targetNotes = 23;
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    assert.equal(tl.steps[0].sisterEvents.some((e) => e.name === '煌嶺'), true, 'Mahamut notes=23 triggers debuff Sister');
  }
  // Steady mode also enforces debuff gates for Sasha mochi=0 vs mochi=5
  {
    const st0 = makeTeam([['サーシャ', '雨のち新春晴れ']], ['EX2']);
    st0.teams[0].sister1 = '煌嶺';
    st0.exLoop.members[0].initCounter = 0;
    st0.exLoop.steady.beats = [{ name: 'A', actions: [{ slotIdx: 0, action: 'EX2' }] }];
    const rep0 = analyzeSteadyLoop(dbIndex, st0.teams[0], st0.exLoop, evaluateDamage(dbIndex, st0), st0.raid);
    assert.equal(rep0.sisterSlotReports[0].matchingBeats, 0, 'Steady Sasha mochi=0 has 0 debuff beats');
    st0.exLoop.members[0].initCounter = 5;
    const rep5 = analyzeSteadyLoop(dbIndex, st0.teams[0], st0.exLoop, evaluateDamage(dbIndex, st0), st0.raid);
    assert.equal(rep5.sisterSlotReports[0].matchingBeats, 1, 'Steady Sasha mochi=5 has 1 debuff beat');
  }

  // B. Ailment Sisters respect runtime gates (Ixion Lust delusion LV0 vs LV1/7; Maple self-stun excluded)
  for (const lv of [0, 1, 7]) {
    for (const sis of ['アルモタヘル', 'せつな【開花】']) {
      const st = makeTeam([['イクシリオン《色欲》', '営みを愛する魔将']], ['EX1']);
      st.teams[0].sister1 = sis;
      st.exLoop.members[0].initCounter = lv;
      const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      assert.equal(
        tl.steps[0].sisterEvents.some((e) => e.name === sis),
        lv >= 1,
        `Ixion Lust EX1 delusion=${lv} ${sis} expected=${lv >= 1}`
      );
    }
  }
  {
    const st = makeTeam([['メイプル', '妹魔王増量中']], ['EX2']);
    st.teams[0].sister1 = 'アルモタヘル';
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    assert.equal(
      tl.steps[0].sisterEvents.some((e) => e.name === 'アルモタヘル'),
      false,
      'Maple self-stun must not trigger enemy ailment Sister'
    );
  }

  // C. Manual manualExtraHits is isolated from timeline mode, and same-step skill change guards stepExtraHits
  {
    const st = makeTeam([['サーシャ', '雨のち新春晴れ']], ['EX1']);
    st.exLoop.members[0].initCounter = 0;
    st.damage.slots[0].skill = 'EX1';
    st.damage.slots[0].manualExtraHits = 7;
    const manRes = evaluateDamage(dbIndex, st);
    assert.equal(manRes.charResults[0].skillHits, 12, 'Manual manualExtraHits=7 applies on manual page (base 5 + 7 = 12)');

    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    const live1 = evaluateTimelineDamage(dbIndex, st, tl, 1, { includeStepSummaries: false });
    assert.equal(live1.charResults[0].skillHits, 5, 'Manual manualExtraHits=7 must NOT bleed into timeline mode (stays base 5)');

    // Step-scoped { val: 3, skill: 'EX1' } applies to EX1 (5+3=8), but NOT when step 1 changes to EX2 (base 1)
    st.damage.slots[0].stepExtraHits = { '1': { val: 3, skill: 'EX1' } };
    const liveEx1 = evaluateTimelineDamage(dbIndex, st, tl, 1, { includeStepSummaries: false });
    assert.equal(liveEx1.charResults[0].skillHits, 8, 'Matching skill stepExtraHits applies +3 to EX1 (5+3=8)');

    st.exLoop.timeline.defaultActions[0] = 'EX2';
    const tlEx2 = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    assert.equal(tlEx2.steps[0].actions[0].executed, 'EX2', 'Step 1 actually casts EX2');
    const liveEx2 = evaluateTimelineDamage(dbIndex, st, tlEx2, 1, { includeStepSummaries: false });
    assert.equal(liveEx2.charResults[0].skillHits, 6, 'Skill change EX1->EX2 must NOT apply EX1 stepExtraHits +3 (stays EX2 base 6)');
    assert.equal(liveEx2.charResults[0].slot._stepExtraHitsMismatch?.origSkill, 'EX1');
  }

  // D. Sync to manual table carries over current step's stepExtraHits (both plain number & skill-scoped object)
  for (const overrideVal of ['', 0, 1, 2, 4, { val: 3, skill: 'EX1' }]) {
    const st = makeTeam([['サーシャ', '雨のち新春晴れ']], ['EX1']);
    if (overrideVal !== '') st.damage.slots[0].stepExtraHits = { '1': overrideVal };
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    const live = evaluateTimelineDamage(dbIndex, st, tl, 1, { includeStepSummaries: false });
    const syn = buildSyncedSkillRecords(dbIndex, tl, st.skillRecords, 30, 1, st.damage);
    const stMan = JSON.parse(JSON.stringify(st));
    stMan.skillRecords = syn.records;
    stMan.damage.sourceMode = 'manual';
    syn.damageSnapshot.slots.forEach((v, j) => Object.assign(stMan.damage.slots[j], v));
    Object.assign(stMan.damage.unison, { leader: syn.damageSnapshot.unisonLeader, rush: syn.damageSnapshot.unisonRush });
    const manual = evaluateDamage(dbIndex, stMan);
    assert.equal(
      manual.totals.skillExp,
      live.totals.skillExp,
      `Sync parity for stepExtraHits=${JSON.stringify(overrideVal)}`
    );
  }
});

test('v3.1.7 Codex re-review fixes (01 mark gates & HP-scaling debuff preservation, 02 steady charge tracking, 03-04 legacy migration & sync priority, 05 Magdalena 3-tier, 06 enemy-status pull gates & Rafael dedup, 07 no-buff sync)', () => {
  const makeParty = (cards, actions, sis1 = '') => {
    const st = createDefaultState();
    st.teams[0].sister1 = sis1;
    st.teams[0].sister2 = '';
    for (let i = 0; i < 5; i++) {
      if (cards[i]) {
        const [ch, fa] = cards[i];
        st.teams[0].members[i].char = ch;
        st.teams[0].members[i].face = fa;
        hydrateMemberEnchantsFromCard(st, st.teams[0].members[i], dbIndex.cardByKey.get(`${ch}|${fa}`) || null);
      } else {
        st.teams[0].members[i].char = '';
        st.teams[0].members[i].face = '';
      }
    }
    st.exLoop.timeline.steps = 5;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initPositions = [0, 8, 12, 14, 18];
    st.exLoop.timeline.defaultActions = actions.concat(['普攻', '普攻', '普攻', '普攻', '普攻']).slice(0, 5);
    st.exLoop.timeline.sisterInitGauge = 100;
    st.exLoop.timeline.raidAdvRushOnly = false;
    st.exLoop.steady.beats = actions.map((action, slotIdx) => ({ name: `b${slotIdx}`, actions: [{ slotIdx, action }] }));
    return st;
  };
  const syncCompare = (st, step = 1) => {
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    const live = evaluateTimelineDamage(dbIndex, st, tl, step, { includeStepSummaries: false });
    const syn = buildSyncedSkillRecords(dbIndex, tl, st.skillRecords, 30, step, st.damage);
    const m = JSON.parse(JSON.stringify(st));
    m.skillRecords = syn.records;
    m.damage.sourceMode = 'manual';
    syn.damageSnapshot.slots.forEach((v, j) => Object.assign(m.damage.slots[j], v));
    Object.assign(m.damage.unison, { leader: syn.damageSnapshot.unisonLeader, rush: syn.damageSnapshot.unisonRush });
    return { tl, syn, live, manual: evaluateDamage(dbIndex, m) };
  };

  // 01A. ナミエル (打撃>=3) & アルモタヘル（ちぃ） (守護天使>=3): 2 qualified vs 3 qualified vs full 5-unit team with only 2 qualified
  {
    const na = ['ナミエル', 'ハニーフロスティ'];
    const al = ['アルモタヘル（ちぃ）', 'きゃぷちゃーみー'];
    const strike2 = ['サーシャ', '雨のち新春晴れ'];
    const strike3 = ['アナ', 'ソルヴアーチャー'];
    const nonStrikeA = ['聖沙', 'サマーエクラエル'];
    const nonStrikeB = ['フィオナ', '流星の姫君'];
    const nonStrikeC = ['ラクシャ', '円環の守護天使'];
    const guard2 = ['ラクシャ', '円環の守護天使'];
    const guard3 = ['マグダレナ（ちぃ）', 'すこっぷりちぃ'];

    for (const [label, cards, expectTrigger] of [
      ['Namiel 2 strike', [na, strike2], false],
      ['Namiel full-5 only 2 strike', [na, strike2, nonStrikeA, nonStrikeB, nonStrikeC], false],
      ['Namiel 3 strike', [na, strike2, strike3], true],
      ['Almotaher 2 guard', [al, guard2], false],
      ['Almotaher full-5 only 2 guard', [al, guard2, nonStrikeA, nonStrikeB, strike2], false],
      ['Almotaher 3 guard', [al, guard2, guard3], true],
    ]) {
      const st = makeParty(cards, ['EX2', ...cards.slice(1).map(() => '普攻')], '煌嶺');
      const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      const steadyBeats = analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid).sisterSlotReports[0].matchingBeats;
      assert.equal(tl.steps[0].sisterEvents.some((e) => e.name === '煌嶺'), expectTrigger, `${label} live Sister`);
      assert.equal(steadyBeats > 0, expectTrigger, `${label} steady Sister`);
    }
  }

  // 01B. HP-scaling debuff skills preserve base 8% debuff at normal HP (fohActive=false), while strict FOH-only skill stays gated
  for (const [ch, fa, act, expectNonFoh] of [
    ['せつな', '桜花・紫桜忍軍', 'EX2', true],
    ['イレーナ', '永遠のティアーモ', 'EX2', true],
    ['ケイティ', '聖域の制圧天使', 'EX1', true],
    ['アルモタヘル（ちぃ）', '命脈の幼アバター', 'EX1', false],
  ]) {
    const st = makeParty([[ch, fa]], [act], '煌嶺');
    st.exLoop.timeline.fohActive = false;
    st.exLoop.steady.fohActive = false;
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    const steadyBeats = analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid).sisterSlotReports[0].matchingBeats;
    assert.equal(tl.steps[0].sisterEvents.some((e) => e.name === '煌嶺'), expectNonFoh, `${ch}|${fa} non-FOH live`);
    assert.equal(steadyBeats > 0, expectNonFoh, `${ch}|${fa} non-FOH steady`);
  }

  // 02. Steady charge tracking is per-caster (partner self-charge does NOT charge Arte; own charge DOES; normal consumes charge)
  {
    const ar = ['アルテ', '天才美少女藝術家'];
    const sa = ['サーシャ', '雨のち新春晴れ'];
    const stPartnerChg = makeParty([ar, sa], ['EX2', '蓄力'], '煌嶺');
    assert.equal(
      analyzeSteadyLoop(dbIndex, stPartnerChg.teams[0], stPartnerChg.exLoop, evaluateDamage(dbIndex, stPartnerChg), stPartnerChg.raid).sisterSlotReports[0].matchingBeats,
      0,
      'Partner self-charge does not grant charge to Arte in steady mode'
    );
    const stSelfChg = makeParty([ar], ['蓄力'], '煌嶺');
    stSelfChg.exLoop.steady.beats = [
      { name: 'b0', actions: [{ slotIdx: 0, action: '蓄力' }] },
      { name: 'b1', actions: [{ slotIdx: 0, action: 'EX2' }] },
    ];
    assert.equal(
      analyzeSteadyLoop(dbIndex, stSelfChg.teams[0], stSelfChg.exLoop, evaluateDamage(dbIndex, stSelfChg), stSelfChg.raid).sisterSlotReports[0].matchingBeats,
      1,
      'Caster own charge beat before EX2 triggers debuff Sister in steady mode'
    );
    const stConsumed = makeParty([ar], ['蓄力'], '煌嶺');
    stConsumed.exLoop.steady.beats = [
      { name: 'b0', actions: [{ slotIdx: 0, action: '蓄力' }] },
      { name: 'b1', actions: [{ slotIdx: 0, action: '普攻' }] },
      { name: 'b2', actions: [{ slotIdx: 0, action: 'EX2' }] },
    ];
    assert.equal(
      analyzeSteadyLoop(dbIndex, stConsumed.teams[0], stConsumed.exLoop, evaluateDamage(dbIndex, stConsumed), stConsumed.raid).sisterSlotReports[0].matchingBeats,
      0,
      'Intervening normal attack consumes charge before EX2 in steady mode'
    );
  }

  // 03 & 04. Legacy v3.1.5 backup (migrationVersion=2) with bare stepExtraHits & global extraHits=7
  {
    const rawOld = makeParty([['サーシャ', '雨のち新春晴れ']], ['EX1']);
    rawOld.exLoop.members[0].initCounter = 0;
    rawOld.extraHitsMigrationVersion = 2;
    rawOld.damage.slots[0].extraHits = 7;
    rawOld.damage.slots[0].stepExtraHits = { '1': 3 };
    const imported = importBackupJson(JSON.stringify({ format: 'kurusta-web-v3', state: rawOld }), createDefaultState()).state;
    assert.equal(imported.extraHitsMigrationVersion, 3);
    assert.equal(imported.damage.slots[0]._isLegacyExtraHits, true);
    assert.equal(imported.damage.slots[0].stepExtraHits['1']?.legacyUnscoped, true, 'Bare legacy stepExtraHits wrapped as legacyUnscoped');
    assert.ok(Array.isArray(imported._legacyExtraHitsNotice) && imported._legacyExtraHitsNotice.length >= 2, 'Notice covers both legacy global & bare step');

    // Switching step 1 to EX2 must NOT apply legacyUnscoped 3 (nor global 7 because legacyUnscoped holds step 1 pending confirmation)
    imported.exLoop.timeline.defaultActions[0] = 'EX2';
    const tlEx2 = simulateTimeline(dbIndex, imported.teams[0], imported.exLoop, evaluateDamage(dbIndex, imported), imported.raid);
    const liveEx2 = evaluateTimelineDamage(dbIndex, imported, tlEx2, 1, { includeStepSummaries: false });
    assert.equal(liveEx2.charResults[0].skillHits, 6, 'Legacy unscoped stepExtraHits does not silently apply to EX2');

    // Legacy global 7 with new scoped step override 0/1/4 -> sync prefers synced snapshot over legacy global 7 (and preserves legacy 7)
    for (const stepVal of [0, 1, 4]) {
      const st4 = makeParty([['サーシャ', '雨のち新春晴れ']], ['EX1']);
      st4.damage.slots[0].extraHits = 7;
      st4.damage.slots[0].stepExtraHits = { '1': { val: stepVal, skill: 'EX1' } };
      const { live, manual, syn } = syncCompare(st4, 1);
      assert.equal(manual.totals.skillExp, live.totals.skillExp, `Sync snapshot (${stepVal}) overrides legacy global 7`);
      assert.equal(st4.damage.slots[0].extraHits, 7, 'Original legacy global value preserved');
      // Roundtrip export/import keeps synced snapshot priority
      const stSynced = JSON.parse(JSON.stringify(st4));
      stSynced.skillRecords = syn.records;
      stSynced.damage.sourceMode = 'manual';
      syn.damageSnapshot.slots.forEach((v, j) => Object.assign(stSynced.damage.slots[j], v));
      const rt = importBackupJson(exportBackupJson(stSynced), createDefaultState()).state;
      assert.equal(evaluateDamage(dbIndex, rt).totals.skillExp, live.totals.skillExp, `Export/import roundtrip keeps synced (${stepVal}) priority over legacy 7`);
    }
  }

  // 05. マグダレナ（ちぃ）「すこっぷりちぃ」EX2 3-tier guardian counts (including full 5-unit team with non-guardians)
  {
    const ma = ['マグダレナ（ちぃ）', 'すこっぷりちぃ'];
    const guards = [
      ['ラクシャ', '円環の守護天使'],
      ['アルモタヘル（ちぃ）', 'きゃぷちゃーみー'],
      ['セシア', '万成の幼天使'],
      ['環', 'お気楽バイト天使'],
    ];
    const fillers = [
      ['聖沙', 'サマーエクラエル'],
      ['フィオナ', '流星の姫君'],
      ['サーシャ', '雨のち新春晴れ'],
      ['アナ', 'ソルヴアーチャー'],
    ];
    for (let gCnt = 1; gCnt <= 5; gCnt++) {
      const party = [ma, ...guards.slice(0, gCnt - 1), ...fillers.slice(0, 5 - gCnt)];
      const st = makeParty(party, ['EX2', '普攻', '普攻', '普攻', '普攻']);
      // Put a non-guardian filler or guardian神族 at slot 1? For gCnt>=2, slot 1 is ラクシャ (神族 & 守護天使)
      const { tl, live, manual } = syncCompare(st, 1);
      const expDmg = gCnt === 1 ? 217124 : gCnt === 5 ? 364769 : 303974;
      assert.equal(live.totals.skillExp, expDmg, `Full-5 party with ${gCnt} guardians live skillExp`);
      assert.equal(manual.totals.skillExp, expDmg, `Full-5 party with ${gCnt} guardians manual skillExp`);
      if (gCnt >= 2) {
        assert.equal(tl.steps[0].posAfter[1], gCnt >= 3 ? 3 : 8, `Full-5 party with ${gCnt} guardians push gate`);
      }
      const steadyRes = analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      if (gCnt >= 2) {
        assert.equal(steadyRes.members[1].advReceived >= 5, gCnt >= 3, `Steady push gate with ${gCnt} guardians`);
      }
    }
  }

  // 06. キサナ / シズハ / ラファエロ enemy-count & status-coverage pull gates + Rafael no duplicate pull
  {
    const sa = ['サーシャ', '雨のち新春晴れ'];
    for (const card of [
      ['キサナ', 'マッドクーガー'],
      ['シズハ', '謹賀の甘酒'],
      ['ラファエロ', 'カリスマ藝術家'],
    ]) {
      const st1 = makeParty([card, sa], ['EX1', '普攻']);
      st1.raid.enemies = st1.damage.enemyCount = 1;
      const tl1 = simulateTimeline(dbIndex, st1.teams[0], st1.exLoop, evaluateDamage(dbIndex, st1), st1.raid);
      assert.equal(tl1.steps[0].posAfter[1], 8, `${card[0]} 1-enemy must NOT push`);
    }
    // Rafael 4-enemy timeStopReady: step 1 covers 3 enemies (<4 -> no push), step 2 reaches 4 enemies -> pushes EXACTLY ONCE (+5, 14->9, NOT twice 14->4)
    const stRaf = makeParty([['ラファエロ', 'カリスマ藝術家'], sa], ['EX1', '普攻']);
    stRaf.raid.enemies = stRaf.damage.enemyCount = 4;
    stRaf.exLoop.timeStopReady = true;
    stRaf.exLoop.timeline.initPositions = [0, 24, 0, 0, 0];
    const tlRaf = simulateTimeline(dbIndex, stRaf.teams[0], stRaf.exLoop, evaluateDamage(dbIndex, stRaf), stRaf.raid);
    assert.equal(tlRaf.steps[0].actions[0].notesEvents.filter((e) => e.slotIdx === 1).length, 0, 'Rafael 1st EX1 covers 3 enemies (<4), 0 push');
    assert.equal(tlRaf.steps[1].actions[0].notesEvents.filter((e) => e.slotIdx === 1).length, 1, 'Rafael 2nd EX1 pushes at most ONCE (no duplicate push)');
    assert.equal(tlRaf.steps[1].posAfter[1], 14, 'Rafael 2nd EX1 moves slot 1 by 5 (19->14), not 10');
  }

  // 07. No-buff card (フィオナ|流星の姫君 EX1) with manual stepExtraHits produces valid damageSnapshot & parity
  {
    const stFio = makeParty([['フィオナ', '流星の姫君']], ['EX1']);
    stFio.damage.slots[0].stepExtraHits = { '1': { val: 3, skill: 'EX1' } };
    const { syn, live, manual } = syncCompare(stFio, 1);
    assert.equal(syn.exCount, 0, 'Fiona EX1 has 0 buff records');
    assert.equal(syn.damageSnapshot.slots[0].syncedExtraHits, 3, 'damageSnapshot carries stepExtraHits=3');
    assert.equal(manual.totals.skillExp, live.totals.skillExp, 'Fiona EX1 synced skill damage matches live');
  }
});

test('v3.1.8 Codex re-review fixes (A steady charge EX, B steady enemy-status expiry, C Rafael Lily>=4 hits/RUSH/sync, D Shizuha confusion gates, E idle Sasha no-op sync, F Buff unmet status, G legacy notice cleanup)', () => {
  const makeParty = (cards, actions, extraTl = {}) => {
    const st = createDefaultState();
    cards.forEach(([char, face], i) => {
      const card = db.cards.find((c) => c.name === char && (!face || c.title === face) && !c.isSister);
      assert.ok(card, `Card exists: ${char}|${face}`);
      const m = st.teams[0].members[i];
      Object.assign(m, { char: card.name, face: card.title, tier: 'C3' });
      hydrateMemberEnchantsFromCard(st, m, card);
    });
    st.exLoop.timeStopReady = true;
    Object.assign(st.exLoop.timeline, {
      steps: 5,
      initExOverride: 400,
      initPositions: [0, 24, 0, 0, 0],
      defaultActions: [...actions, '普攻', '普攻', '普攻', '普攻', '普攻'].slice(0, 5),
      ...extraTl,
    });
    return st;
  };
  const syncCompare = (st, evalStep = 1) => {
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    const syn = buildSyncedSkillRecords(dbIndex, tl, st.skillRecords, 30, evalStep, st.damage);
    const live = evaluateTimelineDamage(dbIndex, st, tl, evalStep, { includeStepSummaries: false });
    const stM = JSON.parse(JSON.stringify(st));
    stM.skillRecords = syn.records;
    stM.damage.sourceMode = 'manual';
    syn.damageSnapshot.slots.forEach((v, j) => Object.assign(stM.damage.slots[j], v));
    Object.assign(stM.damage.unison, { leader: syn.damageSnapshot.unisonLeader, rush: syn.damageSnapshot.unisonRush });
    const manual = evaluateDamage(dbIndex, stM);
    return { tl, syn, live, manual };
  };

  // A. Steady per-beat charge consumption matches timeline EX economics
  {
    const runSoloCycle = (card, plan) => {
      const st = makeParty([card], ['EX1'], { initPositions: [0, 13, 0, 0, 0] });
      st.raid.enemies = st.damage.enemyCount = 5;
      st.exLoop.steady.ctInterval = 5;
      st.exLoop.steady.beats = plan.map((action, bi) => ({ name: `B${bi}`, actions: [{ slotIdx: 0, action }] }));
      st.exLoop.timeline.steps = plan.length * 4;
      st.exLoop.timeline.stepOverrides = Object.fromEntries(
        Array.from({ length: st.exLoop.timeline.steps }, (_, j) => [j + 1, { actions: { 0: plan[j % plan.length] } }])
      );
      const steady = analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      const slice = tl.steps.slice(plan.length, 2 * plan.length);
      return { steady, slice };
    };
    const { steady: stIr, slice: slIr } = runSoloCycle(['イレーナ', '紫薔薇の聖女'], ['EX2', '蓄力', 'EX2']);
    assert.equal(stIr.beats.reduce((n, b) => n + b.net, 0), 16, 'Irena steady EX2->蓄力->EX2 net EX = +16');
    assert.equal(slIr.reduce((n, s) => n + s.exActionGain + s.exSkillGain - s.exSpent, 0), 16, 'Irena timeline steady cycle net EX = +16');
    for (const c of [
      ['キサナ', 'マッドクーガー'],
      ['アルテ', '天才美少女藝術家'],
      ['ラファエロ', 'カリスマ藝術家'],
      ['フィオナ', '流星の姫君'],
      ['イレーナ', '紫薔薇の聖女'],
    ]) {
      const { steady, slice } = runSoloCycle(c, ['蓄力', '普攻', '普攻']);
      assert.deepEqual(
        steady.beats.map((b) => b.net),
        slice.map((s) => s.exActionGain + s.exSkillGain - s.exSpent),
        `${c[0]} steady per-beat EX matches timeline (charge consumed on first normal only)`
      );
    }
  }

  // B. Steady enemy-status expiry over long CT intervals (60CT interval expires 40CT 萎縮 & 50CT 百合の蕾)
  {
    const sa = ['サーシャ', '雨のち新春晴れ'];
    for (const card of [
      ['キサナ', 'マッドクーガー'],
      ['ラファエロ', 'カリスマ藝術家'],
    ]) {
      for (const n of [1, 3, 4, 5]) {
        const st = makeParty([card, sa], ['EX1', '普攻']);
        st.raid.enemies = st.damage.enemyCount = n;
        st.exLoop.steady.ctInterval = 10;
        st.exLoop.steady.beats = [
          { name: 'B0', actions: [{ slotIdx: 0, action: 'EX1' }] },
          { name: 'B1', actions: [{ slotIdx: 1, action: '普攻' }] },
          { name: 'B2', actions: [{ slotIdx: 0, action: '普攻' }] },
          { name: 'B3', actions: [{ slotIdx: 1, action: '普攻' }] },
          { name: 'B4', actions: [{ slotIdx: 0, action: '普攻' }] },
          { name: 'B5', actions: [{ slotIdx: 1, action: '普攻' }] },
        ];
        const res = analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
        assert.equal(res.beats[0].actions[0].notesGiven.length, 0, `${card[0]} 60CT interval enemies=${n} has 0 push (expired)`);
      }
    }
    // 10CT interval with 4 enemies keeps Lily alive across cycles -> pushes
    const stShort = makeParty([['ラファエロ', 'カリスマ藝術家'], sa], ['EX1', '普攻']);
    stShort.raid.enemies = stShort.damage.enemyCount = 4;
    stShort.exLoop.steady.ctInterval = 10;
    stShort.exLoop.steady.beats = [
      { name: 'B0', actions: [{ slotIdx: 0, action: 'EX1' }] },
      { name: 'B1', actions: [{ slotIdx: 1, action: '普攻' }] },
    ];
    const resShort = analyzeSteadyLoop(dbIndex, stShort.teams[0], stShort.exLoop, evaluateDamage(dbIndex, stShort), stShort.raid);
    assert.equal(resShort.beats[0].actions[0].notesGiven.length, 1, 'Rafael 20CT interval with 4 enemies sustains >=4 Lily & pushes');
  }

  // C. ラファエロ EX1 Lily>=4 unifies push + extra 3 hits (5->8) + RUSH (+7->+10) + sync parity
  {
    const rf = ['ラファエロ', 'カリスマ藝術家'];
    const sa = ['サーシャ', '雨のち新春晴れ'];
    for (const n of [1, 3, 4, 5]) {
      const st = makeParty([rf, sa], ['EX1', '普攻'], { raidAdvRushOnly: false });
      st.raid.enemies = st.damage.enemyCount = n;
      const { tl, live, manual } = syncCompare(st, 3);
      const st3 = tl.steps[2];
      assert.equal(st3.actions[0].executed, 'EX1');
      assert.deepEqual(
        [st3.actions[0].notesEvents.length, live.charResults[0].skillHits, manual.charResults[0].skillHits, st3.rushAfter - st3.rushBefore],
        n < 4 ? [0, 5, 5, 7] : [1, 8, 8, 10],
        `Rafael 3rd EX1 with ${n} enemies: push/liveHits/manualHits/rushDelta`
      );
    }
  }

  // D. シズハ EX2 confusion>=3 critDmg + EX absorb + 3000% rate (no self-confusion bug on EX2!)
  {
    const sh = ['シズハ', '謹賀の甘酒'];
    const sa = ['サーシャ', '雨のち新春晴れ'];
    for (const n of [1, 2, 3, 5]) {
      const st = makeParty([sh, sa], ['EX2', '普攻'], { initExOverride: 200, raidAdvRushOnly: false });
      st.raid.enemies = st.damage.enemyCount = n;
      const { tl, live, manual } = syncCompare(st, 1);
      assert.equal(tl.steps[0].exSkillGain, 0, `Shizuha first EX2 (enemies=${n}) no confusion -> 0 EX absorb`);
      assert.equal(live.timelineEval.buffInstances.filter((e) => e.type === '暴伤' && e.contrib > 0).length, 0, `Shizuha first EX2 (enemies=${n}) 0 critDmg`);
      assert.equal(live.totals.skillExp, 56297, `Shizuha first EX2 (enemies=${n}) base 2400% rate = 56297`);
      assert.equal(manual.totals.skillExp, live.totals.skillExp, `Shizuha first EX2 (enemies=${n}) manual parity`);
    }
    // After EX1 inflicts confusion on 3 enemies (range 3), step 2 EX2 gets 3*6=18 EX absorb + 50% critDmg + 3000% rate
    const stSeq = makeParty([sh, sa], ['EX2', '普攻'], {
      initExOverride: 400,
      stepOverrides: { 1: { actions: { 0: 'EX1' } }, 2: { actions: { 0: 'EX2' } } },
    });
    stSeq.raid.enemies = stSeq.damage.enemyCount = 3;
    const { tl: tlSeq, live: liveSeq } = syncCompare(stSeq, 2);
    assert.equal(tlSeq.steps[1].exSkillGain, 18, 'Shizuha EX2 after 3-enemy EX1 absorbs 3*6=18 EX');
    assert.equal(liveSeq.timelineEval.buffInstances.filter((e) => e.type === '暴伤' && e.contrib > 0).length, 1, 'Shizuha EX2 after 3-enemy confusion activates +50% critDmg');
    assert.ok(liveSeq.totals.skillExp > 56297 * 1.25, 'Shizuha EX2 after confusion applies both 3000% rate & +50% critDmg');
  }

  // E. Idle Sasha must NOT bypass no-buff sync guard
  {
    const fi = ['フィオナ', '流星の姫君'];
    const sa = ['サーシャ', '雨のち新春晴れ'];
    const an = ['アナ', 'ソルヴアーチャー'];
    for (const partner of [an, sa]) {
      const st = makeParty([fi, partner], ['EX1', '普攻'], { initPositions: [0, 13, 0, 0, 0] });
      for (const val of ['', 0, 3]) {
        st.damage.slots[0].stepExtraHits = val === '' ? {} : { '1': { val, skill: 'EX1' } };
        const { syn } = syncCompare(st, 1);
        const canSync = Boolean(
          syn.exCount ||
            syn.stateLabels.length ||
            syn.sisterLabels.length ||
            syn.damageSnapshot.slots.some((sl) => sl.syncedExtraHits !== '' && sl.syncedExtraHits != null)
        );
        assert.equal(canSync, val !== '', `Fiona + idle ${partner[0]} stepExtraHits=${JSON.stringify(val)} canSync=${val !== ''}`);
        assert.equal(syn.damageSnapshot.slots[1].syncedExtraHits, '', `Idle ${partner[0]} does not emit syncedExtraHits`);
      }
    }
  }

  // F. Buff coverage table separates unmet-condition live instances (アルモタヘル（ちぃ） EX1 FOH=false -> unmetCasts=1, liveContrib=0)
  {
    const al = ['アルモタヘル（ちぃ）', '命脈の幼アバター'];
    const stOff = makeParty([al], ['EX1'], { fohActive: false });
    const { live: liveOff } = syncCompare(stOff, 1);
    const beOff = liveOff.timelineEval.buffEntries.find((b) => b.sourceLabel.includes('アルモタヘル（ちぃ）') && b.type === '易伤');
    assert.ok(beOff, 'Almotaher EX1 buff entry present when FOH=false');
    assert.equal(beOff.liveLayers, 0, 'FOH=false -> liveLayers=0');
    assert.equal(beOff.liveContrib, 0, 'FOH=false -> liveContrib=0');
    assert.equal(beOff.unmetCasts, 1, 'FOH=false -> unmetCasts=1');
    assert.ok(beOff.unmetReason.includes('300%'), `FOH=false unmetReason mentions 300%HP (got ${beOff.unmetReason})`);
    assert.equal(liveOff.timelineEval.unmetBuffCount, 1, 'unmetBuffCount=1 when FOH=false');

    const stOn = makeParty([al], ['EX1'], { fohActive: true });
    const { live: liveOn } = syncCompare(stOn, 1);
    const beOn = liveOn.timelineEval.buffEntries.find((b) => b.sourceLabel.includes('アルモタヘル（ちぃ）') && b.type === '易伤');
    assert.equal(beOn.liveLayers, 1, 'FOH=true -> liveLayers=1');
    assert.equal(beOn.liveContrib, 18.8, 'FOH=true -> liveContrib=18.8');
    assert.equal(beOn.unmetCasts, 0, 'FOH=true -> unmetCasts=0');
    assert.equal(liveOn.timelineEval.unmetBuffCount, 0, 'unmetBuffCount=0 when FOH=true');
  }

  // G. Legacy extraHits notice auto-cleans when resolved (bound/cleared) and stays clean on reload
  {
    const stLegacy = makeParty([['フィオナ', '流星の姫君']], ['EX1']);
    stLegacy.extraHitsMigrationVersion = 2;
    stLegacy.damage.slots[0].stepExtraHits = { '1': 3 };
    const imported = importBackupJson(exportBackupJson(stLegacy), createDefaultState()).state;
    assert.equal(imported._legacyExtraHitsNotice?.length, 1, 'Legacy bare stepExtraHits triggers notice on import');
    // Bind to EX1 and reconcile -> notice disappears
    imported.damage.slots[0].stepExtraHits['1'] = { val: 3, skill: 'EX1' };
    reconcileLegacyExtraHitsNotice(imported);
    assert.equal(imported._legacyExtraHitsNotice, undefined, 'Binding legacy stepExtraHits removes notice');
    // Also verify reload/re-import auto-reconciles stale notice if saved before manual prune
    const stStale = JSON.parse(JSON.stringify(imported));
    stStale._legacyExtraHitsNotice = [{ teamIndex: 0, slotIndex: 0, step: '1', isLegacyStep: true, value: 3 }];
    const reloaded = importBackupJson(exportBackupJson(stStale), createDefaultState()).state;
    assert.equal(reloaded._legacyExtraHitsNotice, undefined, 'Reload/re-import prunes already-resolved legacy notice');
  }
});

test('v3.1.9 Codex re-review fixes (01 steady charge-grant gates, 02 Shizuha confusion upgrade sync, 03 team-clear legacy notice, 04 uneven CT gap closure, 05 empty steady beats guard)', () => {
  const makeParty = (cards, actions, extraTl = {}) => {
    const st = createDefaultState();
    cards.forEach(([char, face], i) => {
      const card = db.cards.find((c) => c.name === char && (!face || c.title === face) && !c.isSister);
      assert.ok(card, `Card exists: ${char}|${face}`);
      const m = st.teams[0].members[i];
      Object.assign(m, { char: card.name, face: card.title, tier: 'C3' });
      hydrateMemberEnchantsFromCard(st, m, card);
    });
    st.exLoop.timeStopReady = true;
    Object.assign(st.exLoop.timeline, {
      steps: 5,
      initExOverride: 400,
      initPositions: [0, 2, 0, 0, 0],
      defaultActions: [...actions, '普攻', '普攻', '普攻', '普攻', '普攻'].slice(0, 5),
      ...extraTl,
    });
    return st;
  };
  const syncCompare = (st, evalStep = 1) => {
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    const syn = buildSyncedSkillRecords(dbIndex, tl, st.skillRecords, 30, evalStep, st.damage);
    const live = evaluateTimelineDamage(dbIndex, st, tl, evalStep, { includeStepSummaries: false });
    const stM = JSON.parse(JSON.stringify(st));
    stM.skillRecords = syn.records;
    stM.damage.sourceMode = 'manual';
    syn.damageSnapshot.slots.forEach((v, j) => Object.assign(stM.damage.slots[j], v));
    Object.assign(stM.damage.unison, { leader: syn.damageSnapshot.unisonLeader, rush: syn.damageSnapshot.unisonRush });
    const manual = evaluateDamage(dbIndex, stM);
    return { tl, syn, live, manual };
  };

  // 01. Steady charge grants match live timeline (トリシャ fire>=3, 閃 unconditional since 2026-12-28, フェリシー overheal, シノ human>=3)
  {
    const ar = ['アルテ', '天才美少女藝術家'];
    const cases = [
      [['閃', '氷剣藤花'], 'EX2', false, 80],
      [['トリシャ', '水着フレンズ'], 'EX2', false, 64],
      [['トリシャ', '水着フレンズ'], 'EX2', true, 64],
      [['フェリシー', '星選の祓魔師'], 'EX1', false, 64],
      [['フェリシー', '星選の祓魔師'], 'EX1', true, 80],
      [['シノ', '若きプリンシパル'], 'EX1', false, 64],
    ];
    for (const [card, act, foh, expGain] of cases) {
      const st = makeParty([card, ar], [act, '普攻'], { fohActive: foh });
      st.exLoop.steady.ctInterval = 5;
      st.exLoop.steady.fohActive = foh;
      st.exLoop.steady.beats = [
        { name: 'B0', actions: [{ slotIdx: 0, action: act }] },
        { name: 'B1', actions: [{ slotIdx: 1, action: '普攻' }] },
      ];
      const q = analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      assert.equal(q.beats[1].actionGain, expGain, `${card[0]} FOH=${foh} steady actionGain`);
      assert.equal(q.beats[1].actionGain, tl.steps[1].exActionGain, `${card[0]} FOH=${foh} steady matches live`);
    }
    // Trisha 2-member cycle net = -14 (not +2), and 3-fire positive control grants charge (+80)
    const stTri2 = makeParty([['トリシャ', '水着フレンズ'], ar], ['EX2', '普攻'], { initExOverride: 300 });
    stTri2.exLoop.steady.ctInterval = 5;
    stTri2.exLoop.steady.beats = [
      { name: 'B0', actions: [{ slotIdx: 0, action: 'EX2' }] },
      { name: 'B1', actions: [{ slotIdx: 1, action: '普攻' }] },
    ];
    const qTri2 = analyzeSteadyLoop(dbIndex, stTri2.teams[0], stTri2.exLoop, evaluateDamage(dbIndex, stTri2), stTri2.raid);
    assert.equal(qTri2.economics.net, -14, 'Trisha 2-member steady net EX = -14');

    const stTri3 = makeParty(
      [['トリシャ', '水着フレンズ'], ar, ['サーシャ', '雨のち新春晴れ'], ['シズハ', '謹賀の甘酒']],
      ['EX2', '普攻', '普攻', '普攻']
    );
    stTri3.exLoop.steady.ctInterval = 5;
    stTri3.exLoop.steady.beats = [
      { name: 'B0', actions: [{ slotIdx: 0, action: 'EX2' }] },
      { name: 'B1', actions: [{ slotIdx: 1, action: '普攻' }] },
    ];
    const qTri3 = analyzeSteadyLoop(dbIndex, stTri3.teams[0], stTri3.exLoop, evaluateDamage(dbIndex, stTri3), stTri3.raid);
    assert.equal(qTri3.beats[1].actionGain, 80, 'Trisha 3-fire positive control grants charge -> 80');
  }

  // 02. シズハ EX2 confusion upgrade sync parity across 1..5 enemies + non-confusion & 30CT expiry controls
  {
    const sh = ['シズハ', '謹賀の甘酒'];
    for (const n of [1, 2, 3, 4, 5]) {
      for (const plan of [
        ['EX1', 'EX2'],
        ['EX2', 'EX2'],
        ['EX1', '普攻', '普攻', '普攻', '普攻', '普攻', 'EX2'],
      ]) {
        const st = makeParty([sh], ['EX1'], {
          steps: plan.length,
          initPositions: [0, 0, 0, 0, 0],
          raidAdvRushOnly: false,
          stepOverrides: Object.fromEntries(plan.map((act, idx) => [idx + 1, { actions: { 0: act } }])),
        });
        st.raid.enemies = st.damage.enemyCount = n;
        const { syn, live, manual } = syncCompare(st, plan.length);
        const expectUpgraded = plan.length === 2 && plan[0] === 'EX1';
        assert.equal(syn.damageSnapshot.slots[0].skill, expectUpgraded ? 'EX2（强化）' : 'EX2', `Shizuha n=${n} ${plan.join('/')} synced variant`);
        assert.equal(manual.totals.skillExp, live.totals.skillExp, `Shizuha n=${n} ${plan.join('/')} manual matches live`);
      }
    }
  }

  // 03. Clearing active team workspace reconciles legacy notice for that team while preserving other teams' notices
  {
    const st = makeParty([['サーシャ', '雨のち新春晴れ']], ['EX1']);
    st.teams[1].members[0].char = 'フィオナ';
    st.teams[1].members[0].face = '流星の姫君';
    st.teams[1].workspace.damage.slots[0].extraHits = 5;
    st.damage.slots[0].extraHits = 7;
    st.extraHitsMigrationVersion = 2;
    const imported = importBackupJson(exportBackupJson(st), createDefaultState()).state;
    assert.equal(imported._legacyExtraHitsNotice?.length, 2, 'Both teams have legacy notices after import');
    imported.teams[0] = createEmptyTeam(imported.teams[0].name);
    resetActiveTeamWorkspace(imported);
    reconcileLegacyExtraHitsNotice(imported);
    assert.equal(imported._legacyExtraHitsNotice?.length, 1, 'Cleared team 0 notice removed, team 1 notice preserved');
    assert.equal(imported._legacyExtraHitsNotice[0].teamIndex, 1, 'Remaining notice belongs to team 1');
  }

  // 04. Steady CT closure evaluates each adjacent action interval (catches uneven 0,0,1,1 @ gap=3; passes even 0,1,0,1 @ gap=3)
  {
    const tri = ['トリシャ', '水着フレンズ'];
    const ar = ['アルテ', '天才美少女藝術家'];
    const runPattern = (gap, indices) => {
      const st = makeParty([tri, ar], ['普攻', '普攻']);
      st.exLoop.steady.ctInterval = gap;
      st.exLoop.steady.beats = indices.map((slotIdx, i) => ({ name: `B${i}`, actions: [{ slotIdx, action: '普攻' }] }));
      return analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    };
    const uneven = runPattern(3, [0, 0, 1, 1]);
    assert.equal(uneven.allCtClosed, false, '0,0,1,1 @ gap=3 fails 5CT closure due to 3CT adjacent gap');
    assert.equal(uneven.members[0].ctSurplus, -2, 'Slot 0 worst gap is 3CT - 5CT = -2CT');
    const even = runPattern(3, [0, 1, 0, 1]);
    assert.equal(even.allCtClosed, true, '0,1,0,1 @ gap=3 closes 5CT (6CT every interval)');
    assert.equal(even.members[0].ctSurplus, 1, 'Slot 0 surplus is 6CT - 5CT = +1CT');
  }

  // 05. Empty steady beats (0 total actions) are never advertised as stable loop
  {
    const stEmpty = makeParty([['トリシャ', '水着フレンズ'], ['アルテ', '天才美少女藝術家']], ['普攻', '普攻']);
    stEmpty.exLoop.steady.beats = [
      { name: '拍 A', actions: [] },
      { name: '拍 B', actions: [] },
    ];
    const res = analyzeSteadyLoop(dbIndex, stEmpty.teams[0], stEmpty.exLoop, evaluateDamage(dbIndex, stEmpty), stEmpty.raid);
    assert.equal(res.hasAnyAction, false, 'Empty beats -> hasAnyAction=false');
    assert.equal(res.allCtClosed, false, 'Empty beats -> allCtClosed=false');
    assert.equal(res.verdictStatus, 'empty', 'Empty beats -> verdictStatus=empty');
    assert.equal(res.verdictLabel.includes('成立'), false, 'Empty beats must NOT advertise loop stability');
  }
});

test('v3.2.0 Codex review-319 fixes: full multi-slot steady sync, manual override preservation, chronological single-use discount, live-engine peak EX & early-return/empty-beat verification, position caveat', () => {
  const makeTeamState = (cards, { timeStopReady = true, steps = 16, ctInterval = 1, beats = [] } = {}) => {
    const st = createDefaultState();
    st.exLoop.timeStopReady = timeStopReady;
    st.exLoop.timeline.steps = steps;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.sisterActiveMode = 'off';
    st.exLoop.timeline.raidAdvRushOnly = false;
    st.exLoop.steady.ctInterval = ctInterval;
    st.exLoop.steady.sisterActiveMode = 'off';
    st.exLoop.steady.beats = beats;
    st.damage.autoSisterPassive = false;
    for (let i = 0; i < cards.length; i++) {
      const [char, face] = cards[i];
      st.teams[0].members[i].char = char;
      st.teams[0].members[i].face = face;
      st.teams[0].members[i].tier = 'C3';
      st.exLoop.members[i].tier = 'C3';
    }
    syncAllTeamsCardEnchants(st, dbIndex);
    return st;
  };

  // A. 5-member multi-action sync completes 100% across both 16 steps (40/40 蓄力) and 60 steps (150/150 蓄力)
  {
    const cards5 = [
      ['梨緒', '霹靂の射手'],
      ['アナ', '賀正ウェルカム'],
      ['ルヴィネ', '新たなる女神の器'],
      ['ネーゼマイン《悪戯》', 'アビストリガー'],
      ['メルエル《極光》', 'サーヴァントノヴァ'],
    ];
    const beats = [
      { name: 'B0', actions: [0, 1, 2, 3, 4].map((slotIdx) => ({ slotIdx, action: '普攻' })) },
      { name: 'B1', actions: [0, 1, 2, 3, 4].map((slotIdx) => ({ slotIdx, action: '蓄力' })) },
    ];
    for (const targetSteps of [16, 60]) {
      const st = makeTeamState(cards5, { timeStopReady: true, steps: targetSteps, ctInterval: 5, beats });
      const plan = buildSteadySyncPlan(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid, {
        targetSteps,
      });
      assert.equal(plan.ok, true);
      assert.equal(plan.complete, true, `5-member ${targetSteps}-step sync must finish with 0 mismatches`);
      assert.equal(plan.remainingMismatches.length, 0);
      assert.equal(plan.expandedActionCount, (targetSteps / 2) * 5, `${targetSteps}-step exact expanded override count`);
      const chargeCount = plan.previewTimeline.steps.reduce(
        (acc, step) => acc + step.actions.filter((a) => a.planned === '蓄力').length,
        0
      );
      assert.equal(chargeCount, (targetSteps / 2) * 5, `${targetSteps}-step preview has exact ${(targetSteps / 2) * 5} 蓄力 actions`);
    }
  }

  // B. Non-action manual overrides (returnCt, leader, stunBreak, sister1Trigger) are preserved during steady sync & conflict reported
  {
    const st = makeTeamState([['イレーナ', '紫薔薇の聖女']], {
      timeStopReady: true,
      steps: 12,
      ctInterval: 5,
      beats: [
        { name: 'B0', actions: [{ slotIdx: 0, action: 'EX2' }] },
        { name: 'B1', actions: [{ slotIdx: 0, action: '蓄力' }] },
        { name: 'B2', actions: [{ slotIdx: 0, action: 'EX2' }] },
      ],
    });
    st.exLoop.timeline.stepOverrides = {
      1: { returnCt: { 0: 12 }, leader: 0, stunBreak: { 0: true }, sister1Trigger: 'on' },
      2: { actions: { 0: '普攻' } },
    };
    const plan = buildSteadySyncPlan(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid, {
      targetSteps: 12,
      preserveManualOverrides: true,
      existingOverrides: st.exLoop.timeline.stepOverrides,
    });
    assert.equal(plan.complete, true);
    assert.equal(plan.preservedManual.returnCtCount, 1);
    assert.equal(plan.preservedManual.leaderCount, 1);
    assert.equal(plan.preservedManual.stunBreakCount, 1);
    assert.equal(plan.preservedManual.sisterTrigCount, 1);
    assert.equal(plan.conflicts.replacedActionCount, 1);
    assert.equal(plan.conflicts.hasAnyUserOverwrite, true);
    assert.equal(plan.nextStepOverrides['1'].returnCt[0], 12, 'returnCt=12 preserved');
    assert.equal(plan.nextStepOverrides['1'].leader, 0, 'leader preserved');
    assert.equal(plan.nextStepOverrides['1'].stunBreak[0], true, 'stunBreak preserved');
    assert.equal(plan.nextStepOverrides['1'].sister1Trigger, 'on', 'sister1Trigger preserved');
    // Confirm steadySyncMeta survives export/import roundtrip
    st.exLoop.timeline.steadySyncMeta = {
      coveredSteps: plan.coveredSteps,
      activeBeatCount: plan.activeBeatCount,
      expandedActionCount: plan.expandedActionCount,
      preservedCount: plan.preservedManual.totalFields,
      emptyBeatCount: 0,
    };
    const reimported = importBackupJson(exportBackupJson(st), createDefaultState()).state;
    assert.equal(reimported.exLoop.timeline.steadySyncMeta?.coveredSteps, 12, 'steadySyncMeta persists cleanly');
  }

  // C. Chronological single-use exCostReduce (シャロン EX1 -> next EX -100, consumed strictly once)
  {
    const runSharon = (seq, gap = 5) => {
      const st = makeTeamState([['シャロン', '純白のシスター']], {
        timeStopReady: true,
        ctInterval: gap,
        beats: seq.map((action, i) => ({ name: `B${i}`, actions: [{ slotIdx: 0, action }] })),
      });
      return analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    };
    const r1 = runSharon(['EX1', 'EX2', 'EX2'], 5);
    assert.deepEqual(r1.beats.map((b) => b.spent), [90, 80, 180], 'EX1/EX2/EX2 applies -100 discount only to first EX2');
    assert.equal(r1.economics.net, -152);
    const r2 = runSharon(['EX1', 'EX2', '普攻'], 5);
    assert.deepEqual(r2.beats.map((b) => b.spent), [90, 80, 0]);
    assert.equal(r2.economics.net, 28);
    assert.equal(r2.verdictStatus, 'stable_1ct');
    const r3 = runSharon(['EX1', '普攻', 'EX2'], 5);
    assert.deepEqual(r3.beats.map((b) => b.spent), [90, 0, 80], 'Middle normal attack does not consume EX discount');
    const r4 = runSharon(['EX2', 'EX1'], 10);
    assert.deepEqual(r4.beats.map((b) => b.spent), [80, 90], 'Cross-cycle wrap-around carries EX1 discount to beat 0 EX2');
  }

  // D. Peak consecutive-cast EX shortfall caught by liveVerification (Irena EEEECC fails, EECEEC passes)
  {
    const runIrena = (pattern) => {
      const st = makeTeamState([['イレーナ', '紫薔薇の聖女']], {
        timeStopReady: true,
        ctInterval: 5,
        beats: [...pattern].map((ch, i) => ({
          name: `B${i}`,
          actions: [{ slotIdx: 0, action: ch === 'E' ? 'EX2' : '蓄力' }],
        })),
      });
      return analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    };
    const bad = runIrena('EEEECC');
    assert.equal(bad.economics.net, 12);
    assert.equal(bad.liveVerification.passed, false, 'EEEECC fails live EX peak check despite +12 cycle net');
    assert.equal(bad.liveVerification.exShortfalls[0].step, 3);
    assert.equal(bad.liveVerification.exShortfalls[0].deficit, 61);
    assert.notEqual(bad.verdictStatus, 'stable_1ct');

    const good = runIrena('EECEEC');
    assert.equal(good.economics.net, 32);
    assert.equal(good.liveVerification.passed, true);
    assert.equal(good.verdictStatus, 'stable_1ct');
  }

  // E. Empty beats and early-returning units colliding with cooldowns are rejected by liveVerification
  {
    const stEmptyBeat = makeTeamState([['シャロン', '純白のシスター']], {
      timeStopReady: true,
      ctInterval: 5,
      beats: [
        { name: 'B0', actions: [{ slotIdx: 0, action: 'EX1' }] },
        { name: 'B1', actions: [] },
        { name: 'B2', actions: [] },
      ],
    });
    const resEmpty = analyzeSteadyLoop(dbIndex, stEmptyBeat.teams[0], stEmptyBeat.exLoop, evaluateDamage(dbIndex, stEmptyBeat), stEmptyBeat.raid);
    assert.equal(resEmpty.emptyBeatCount, 2);
    assert.equal(resEmpty.liveVerification.passed, false);
    assert.notEqual(resEmpty.verdictStatus, 'stable_1ct');

    const stEarly = makeTeamState(
      [
        ['シャロン', '純白のシスター'],
        ['アナ', '賀正ウェルカム'],
        ['アルテ', '天才美少女藝術家'],
      ],
      {
        timeStopReady: true,
        ctInterval: 5,
        beats: [
          { name: 'B0', actions: [{ slotIdx: 0, action: 'EX1' }] },
          { name: 'B1', actions: [{ slotIdx: 1, action: '普攻' }] },
          { name: 'B2', actions: [{ slotIdx: 2, action: '普攻' }] },
        ],
      }
    );
    const resEarly = analyzeSteadyLoop(dbIndex, stEarly.teams[0], stEarly.exLoop, evaluateDamage(dbIndex, stEarly), stEarly.raid);
    assert.equal(resEarly.liveVerification.passed, false, 'Sharon returns at T5 while Ana acts -> cooldown collision');
    assert.ok(resEarly.liveVerification.cooldownBlocks.length > 0);
    assert.equal(resEarly.liveVerification.cooldownBlocks[0].step, 2);
    assert.notEqual(resEarly.verdictStatus, 'stable_1ct');
  }

  // Position-dependent charge caveat is surfaced explicitly in steady.caveats (聖沙 EX2)
  {
    const stSeisha = makeTeamState(
      [
        ['聖沙', 'サマーエクラエル'],
        ['アルテ', '天才美少女藝術家'],
      ],
      {
        timeStopReady: true,
        ctInterval: 5,
        beats: [
          { name: 'B0', actions: [{ slotIdx: 0, action: 'EX2' }] },
          { name: 'B1', actions: [{ slotIdx: 1, action: '普攻' }] },
        ],
      }
    );
    const resSeisha = analyzeSteadyLoop(dbIndex, stSeisha.teams[0], stSeisha.exLoop, evaluateDamage(dbIndex, stSeisha), stSeisha.raid);
    assert.ok(
      resSeisha.caveats.some((c) => c.includes('聖沙') && c.includes('位置相关蓄力')),
      `Expected position-dependent charge caveat for 聖沙 EX2, got: ${JSON.stringify(resSeisha.caveats)}`
    );
  }
});

test('v3.2.0 review-320 hardening: out-of-range override preservation, append-only re-expand, reference verdict parity, timed Heal Drive 60-step check, exact rhythm CT check', () => {
  const makeState = (cards, { steps = 60, ctInterval = 5, beats = [], sister1 = '', initHealDrive = 'auto', sisterActiveMode = 'auto' } = {}) => {
    const st = createDefaultState();
    st.exLoop.timeStopReady = true;
    st.exLoop.timeline.steps = steps;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initRush = 100;
    st.exLoop.timeline.initHealDrive = initHealDrive;
    st.exLoop.timeline.sisterActiveMode = sisterActiveMode === 'off' ? 'off' : 'auto';
    st.exLoop.timeline.raidAdvRushOnly = false;
    st.exLoop.steady.ctInterval = ctInterval;
    st.exLoop.steady.sisterActiveMode = sisterActiveMode;
    st.exLoop.steady.beats = beats;
    st.teams[0].sister1 = sister1;
    st.damage.autoSisterPassive = false;
    for (let i = 0; i < cards.length; i++) {
      const [char, face] = cards[i];
      st.teams[0].members[i].char = char;
      st.teams[0].members[i].face = face;
      st.teams[0].members[i].tier = 'C3';
      st.exLoop.members[i].tier = 'C3';
    }
    syncAllTeamsCardEnchants(st, dbIndex);
    return st;
  };

  // 01. Syncing steps 1..5 preserves actions & non-action fields on steps > 5 (6, 12, 16)
  for (const outStep of [6, 12, 16]) {
    const st = makeState([['イレーナ', '紫薔薇の聖女']], {
      steps: 5,
      ctInterval: 5,
      beats: [
        { name: 'B0', actions: [{ slotIdx: 0, action: 'EX2' }] },
        { name: 'B1', actions: [{ slotIdx: 0, action: '蓄力' }] },
        { name: 'B2', actions: [{ slotIdx: 0, action: 'EX2' }] },
      ],
    });
    st.exLoop.timeline.stepOverrides = {
      [outStep]: { actions: { 0: '普攻' }, returnCt: { 0: 12 } },
    };
    const plan = buildSteadySyncPlan(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid, {
      targetSteps: 5,
      preserveManualOverrides: true,
      existingOverrides: st.exLoop.timeline.stepOverrides,
    });
    assert.equal(plan.complete, true);
    assert.equal(plan.nextStepOverrides[String(outStep)]?.actions?.[0], '普攻', `Out-of-range step #${outStep} action preserved`);
    assert.equal(plan.nextStepOverrides[String(outStep)]?.returnCt?.[0], 12, `Out-of-range step #${outStep} returnCt preserved`);
    assert.equal(plan.conflicts.replacedActionCount, 0, `Out-of-range step #${outStep} not counted as replaced conflict`);
    assert.deepEqual(plan.preservedOutOfRange.steps, [outStep]);
  }

  // 02. Append-only re-expand (appendAfterStep=16 -> 20) preserves post-sync manual edit on step #2 while filling steps 17..20
  {
    const st = makeState([['イレーナ', '紫薔薇の聖女']], {
      steps: 20,
      ctInterval: 5,
      beats: [
        { name: 'B0', actions: [{ slotIdx: 0, action: 'EX2' }] },
        { name: 'B1', actions: [{ slotIdx: 0, action: '蓄力' }] },
        { name: 'B2', actions: [{ slotIdx: 0, action: 'EX2' }] },
      ],
    });
    st.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
    st.exLoop.timeline.initPositions = [0, '', '', '', ''];
    st.exLoop.timeline.stepOverrides = {
      2: { actions: { 0: '普攻' } },
      5: { actions: { 0: '蓄力' } },
      8: { actions: { 0: '蓄力' } },
      11: { actions: { 0: '蓄力' } },
      14: { actions: { 0: '蓄力' } },
    };
    const plan = buildSteadySyncPlan(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid, {
      targetSteps: 20,
      appendAfterStep: 16,
      preserveManualOverrides: true,
      existingOverrides: st.exLoop.timeline.stepOverrides,
    });
    assert.equal(plan.complete, true);
    assert.equal(plan.writeFromStep, 17);
    assert.equal(plan.nextStepOverrides['2']?.actions?.[0], '普攻', 'Manual step #2 edit preserved during append');
    assert.equal(plan.nextStepOverrides['17']?.actions?.[0], '蓄力', 'Step #17 appended cleanly');
    assert.equal(plan.nextStepOverrides['20']?.actions?.[0], '蓄力', 'Step #20 appended cleanly');
    assert.equal(plan.conflicts.replacedActionCount, 0);
  }

  // 04. Failed live verification must NEVER display "实跑 X 步通过" (even under every_cycle with or without Sister)
  {
    const beatsE4C2 = ['EX2', 'EX2', 'EX2', 'EX2', '蓄力', '蓄力'].map((action, i) => ({
      name: `B${i}`,
      actions: [{ slotIdx: 0, action }],
    }));
    const noSis = makeState([['イレーナ', '紫薔薇の聖女']], { ctInterval: 5, beats: beatsE4C2, sisterActiveMode: 'every_cycle' });
    const qNoSis = analyzeSteadyLoop(dbIndex, noSis.teams[0], noSis.exLoop, evaluateDamage(dbIndex, noSis), noSis.raid);
    assert.equal(qNoSis.liveVerification.hasSteadyOnlyManualAssumptions, false, 'No Sister -> every_cycle does not disable live gate');
    assert.equal(qNoSis.liveVerification.passed, false);
    assert.equal(qNoSis.verdictLabel.includes('实跑') && qNoSis.verdictLabel.includes('通过'), false);

    const withSis = makeState([['イレーナ', '紫薔薇の聖女']], {
      ctInterval: 5,
      beats: beatsE4C2,
      sister1: 'ルヴィネ',
      sisterActiveMode: 'every_cycle',
    });
    const qWithSis = analyzeSteadyLoop(dbIndex, withSis.teams[0], withSis.exLoop, evaluateDamage(dbIndex, withSis), withSis.raid);
    assert.equal(qWithSis.liveVerification.hasSteadyOnlyManualAssumptions, true);
    assert.equal(qWithSis.liveVerification.passed, false);
    assert.notEqual(qWithSis.verdictStatus, 'stable_1ct');
    assert.equal(qWithSis.verdictLabel.includes('步通过'), false, 'Failed reference run never advertises passed');
    assert.ok(qWithSis.verdictLabel.includes('未通过'), `Expected explicit reference-fail label, got: ${qWithSis.verdictLabel}`);
  }

  // 05. Timed Heal Drive (auto/on) expires in 60-step run; only 'always' passes 60-step verification
  {
    const anaBeats = ['EX2', 'EX2', '普攻', '普攻'].map((action, i) => ({
      name: `B${i}`,
      actions: [{ slotIdx: 0, action }],
    }));
    for (const mode of ['auto', 'on', 'always', 'off']) {
      const st = makeState([['アナ', '賀正ウェルカム']], { steps: 60, ctInterval: 5, beats: anaBeats, initHealDrive: mode });
      const q = analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      if (mode === 'always') {
        assert.equal(q.verdictStatus, 'stable_1ct', 'HD always passes 60-step steady & live verification');
        assert.equal(q.liveVerification.stepsVerified, 60);
      } else {
        assert.notEqual(q.verdictStatus, 'stable_1ct', `HD ${mode} must not pass 60-step steady verification`);
        assert.equal(q.economics.net, -8, `HD ${mode} steady net does not count expiring 15CT HD as permanent`);
      }
    }
  }

  // 06. Rhythm verification checks actual inter-step CT timing (5CT passes; 6CT/10CT rejected as faster actual 5CT)
  {
    const normBeats = ['普攻', '普攻'].map((action, i) => ({ name: `B${i}`, actions: [{ slotIdx: 0, action }] }));
    for (const gap of [5, 6, 10]) {
      const st = makeState([['イレーナ', '紫薔薇の聖女']], { steps: 16, ctInterval: gap, beats: normBeats });
      const q = analyzeSteadyLoop(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
      if (gap === 5) {
        assert.equal(q.verdictStatus, 'stable_1ct', 'Exact 5CT rhythm passes');
      } else {
        assert.notEqual(q.verdictStatus, 'stable_1ct', `Gap ${gap}CT with actual 5CT must not pass as exact ${gap}CT loop`);
        assert.ok(q.verdictLabel.includes('实际节拍为 5CT'), `Gap ${gap}CT label clarifies actual 5CT: ${q.verdictLabel}`);
      }
    }
  }
});

test('v3.2.1 data update: 003005 ヴィーナス「祝祭のフィクサー」 stats, star ability, TL3 present contact, 聖鐘LV 0..15 gates & 4200% EX2+ upgrade', () => {
  const card = dbIndex.cardByKey.get('ヴィーナス|祝祭のフィクサー');
  assert.ok(card, '003005 card exists in database.json');
  assert.equal(card.no, '003005');
  assert.equal(card.attribute, '雷');
  assert.equal(card.race, '神族');
  assert.equal(card.profession, 'アタック');
  assert.equal(card.attackType, '魔法');
  assert.equal(card.nameZh, '维纳斯');
  assert.equal(card.titleZh, '祝祭调停者');
  assert.equal(card.stats.hp, 13692);
  assert.equal(card.stats.atk, 3129);
  assert.equal(card.accessory.atk, 846);

  const ex2p = dbIndex.skillByKey.get('ヴィーナス|祝祭のフィクサー|EX2+');
  assert.ok(ex2p && ex2p.rate === 3000);
  assert.ok(ex2p.zhText.includes('圣钟LV') && !/[ぁ-んァ-ヶ]/.test(ex2p.zhText), 'EX2+ has clean Chinese translation');
  assert.equal(ex2p.loop.exCostReduce[0]?.gate?.minBellLv, 12, 'EX2+ LV12 EX cost reduction carries minBellLv=12 gate');

  // Star abilities: ★3 (0/0), ★4 (1/1), ★5/C3 (2/3)
  const ua3 = resolveCardStarAbility('ヴィーナス|祝祭のフィクサー', '★3');
  const ua4 = resolveCardStarAbility('ヴィーナス|祝祭のフィクサー', '★4');
  const ua5 = resolveCardStarAbility('ヴィーナス|祝祭のフィクサー', 'C3');
  assert.equal(ua3.initAwakeGauge, 0);
  assert.equal(ua3.startBellLv, 0);
  assert.equal(ua4.initAwakeGauge, 1);
  assert.equal(ua4.startBellLv, 1);
  assert.equal(ua5.initAwakeGauge, 2);
  assert.equal(ua5.startBellLv, 3);

  // Timeline: ★5 Venus starts at 2/3 祝祭ゲージ + 聖鐘LV3.
  // Step 1: Venus + SUP ally unison -> hits 3/3 -> enters 祝祭状態 -> places TL3 presents on non-self lanes.
  // Next step: ATK ally (pos 5 -> 0) and SUP ally (pos 6 -> 1) cross TL3 -> 聖鐘LV rises 3 -> 5, ATK ally gets +100% ATK (20CT), SUP grants +10 EX!
  const team = {
    name: 'FestiveVenusTest',
    autoBaseStats: true,
    members: [
      { char: 'ヴィーナス', face: '祝祭のフィクサー', tier: 'C3' },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' }, // SUP
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // ATK
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tl = simulateTimeline(dbIndex, team, {
    timeStopReady: false,
    members: [
      { tier: 'C3', startAwake: false },
      { tier: 'C3', startAwake: false },
      { tier: 'C3', startAwake: false },
      {},
      {},
    ],
    timeline: {
      steps: 4,
      initExOverride: 200,
      initPositions: [1, 1, 6],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tl.steps[0].uniqueStateAfter[0].active, true, '★5 Venus (2/3 gauge) enters 祝祭状態 after 1 self-unison');
  assert.equal(tl.steps[0].extraStates.bellLv, 3, 'Starts at 聖鐘LV3 at ★5');
  assert.ok(tl.steps[0].awakeEvents.some((e) => e.text.includes('TL3礼物')), 'Entering 祝祭状態 places TL3 presents');
  // Step 2: Meluel moves from pos 5 (after dt=1) -> 0 (dt=5), crossing TL3 at crossDt=2 (3CT elapsed before arrival) -> 聖鐘LV becomes 4 & Meluel has ATK+100% with 17CT remaining!
  assert.equal(tl.steps[1].extraStates.bellLv, 4, 'Non-self ally crossing TL3 present consumes it and raises 聖鐘LV to 4');
  assert.ok(
    tl.steps[1].awakeSnapshot.festivePresentAtkBuffs.some((b) => b.slotIdx === 2 && b.remainingCt === 17),
    'ATK ally crossing TL3 present during natural move receives +100% ATK timed from crossing moment (20 - 3 = 17CT)'
  );

  // Bell LV gates on EX2/EX2+: LV0 vs LV12 (EX reduce -30) vs LV15 (EX2+ rate 4200% vs LV14 3000%)
  const runAtBellLv = (lv) => {
    const st = createDefaultState();
    st.teams[0].members = [
      { char: 'ヴィーナス', face: '祝祭のフィクサー', tier: 'C3', atk: 3129, hp: 13692 },
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3', atk: 2000, hp: 10000 },
      { char: '', face: '', tier: 'C3', atk: 0, hp: 0 },
      { char: '', face: '', tier: 'C3', atk: 0, hp: 0 },
      { char: '', face: '', tier: 'C3', atk: 0, hp: 0 },
    ];
    st.teams[0].sister1 = '';
    st.teams[0].sister2 = '';
    st.damage.sourceMode = 'exloop';
    st.damage.evalStep = 1;
    st.damage.slots[0].skill = 'EX2+';
    st.exLoop.members[0] = { ...st.exLoop.members[0], tier: 'C3', startAwake: true, initCounter: lv };
    st.exLoop.members[1] = { ...st.exLoop.members[1], tier: 'C3', startAwake: false };
    st.exLoop.timeline.steps = 3;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initPositions = [1, 10];
    st.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
    st.exLoop.timeline.stepOverrides = { 1: { actions: ['EX2', null, null, null, null] } };
    const sim = simulateTimeline(dbIndex, st.teams[0], st.exLoop, null, st.raid);
    const dmg = evaluateTimelineDamage(dbIndex, st, sim, 1, { includeStepSummaries: false });
    const synced = buildSyncedSkillRecords(dbIndex, sim, st.skillRecords, 30, 1, st.damage);
    return { sim, dmg, synced };
  };

  const r0 = runAtBellLv(0);
  const r12 = runAtBellLv(12);
  const r14 = runAtBellLv(14);
  const r15 = runAtBellLv(15);

  // LV0 vs LV12 EX cost reduction on Venus's next EX1 (at step #2 or #3 when Venus acts again)
  const nextVenusAct = (res) => res.sim.steps.slice(1).flatMap((s) => s.actions).find((a) => a.slotIdx === 0 && a.executed === 'EX1');
  const a0 = nextVenusAct(r0);
  const a12 = nextVenusAct(r12);
  assert.ok(a0 && a12, 'Venus casts follow-up EX1');
  assert.equal(a0.spent - a12.spent, 30, '聖鐘LV12 grants -30 EX cost reduction to next EX (LV0 does not)');

  // LV0 lacks LV1 ATK+375% and LV5/9 vuln+40%; LV14 has EX2+ 3000%; LV15 upgrades EX2+ to 4200%
  assert.equal(r14.dmg.charResults[0].skillBaseRate, 3000, 'EX2+ at 聖鐘LV14 stays at 3000%');
  assert.equal(r15.dmg.charResults[0].skillBaseRate, 4200, 'EX2+ at 聖鐘LV15 upgrades to 4200%');
  assert.ok(r15.dmg.charResults[0].skillExp > r14.dmg.charResults[0].skillExp * 1.35, 'LV15 damage reflects 4200/3000 (+40%) upgrade');
  assert.ok(r14.dmg.charResults[0].skillExp > r0.dmg.charResults[0].skillExp * 1.5, 'LV14 unlocks LV1 ATK+375% & LV5/9 vuln+40% vs LV0');
  assert.equal(r14.synced.damageSnapshot.slots[0].skill, 'EX2+', 'Sync at LV14 keeps EX2+');
  assert.equal(r15.synced.damageSnapshot.slots[0].skill, 'EX2+（强化）', 'Sync at LV15 upgrades to EX2+（强化）');
});

test('Unicode NFC normalization: zero NFD dakuten in database.json, single ヴィーナス with 4 faces, and seamless legacy NFD save migration', () => {
  // 1. No NFD combining dakuten/handakuten (U+3099 / U+309A) anywhere in card/skill names or keys
  const nfdRe = /[\u3099\u309a]/;
  for (const c of db.cards) {
    assert.ok(!nfdRe.test(c.name) && !nfdRe.test(c.title) && !nfdRe.test(c.key), `Card must be NFC: ${c.key}`);
  }
  for (const s of db.skills) {
    assert.ok(!nfdRe.test(s.name) && !nfdRe.test(s.title) && !nfdRe.test(s.key), `Skill must be NFC: ${s.key}`);
  }

  // 2. Single ヴィーナス entry containing all 4 faces (003001, 003002, 003003, 003005)
  const venusNames = [...dbIndex.cardsByName.keys()].filter((n) => n.normalize('NFC') === 'ヴィーナス');
  assert.deepEqual(venusNames, ['ヴィーナス'], 'Only one normalized ヴィーナス entry should exist in character dropdown');
  const venusFaces = dbIndex.cardsByName.get('ヴィーナス').map((c) => c.title);
  assert.equal(venusFaces.length, 4, 'ヴィーナス should have all 4 card faces');
  for (const face of ['ハローフィクサー', '招福の明星', '夏空の一番星', '祝祭のフィクサー']) {
    assert.ok(venusFaces.includes(face), `ヴィーナス should include face ${face}`);
  }
  assert.ok(dbIndex.cardsByName.has('ヴァレリー'), 'ヴァレリー should exist in NFC form');

  // 3. Legacy v3 save containing NFD ウ\u3099ィーナス & ウ\u3099ァレリー migrates cleanly to NFC without losing data
  const nfdVenus = 'ウ\u3099ィーナス';
  const nfdValerie = 'ウ\u3099ァレリー';
  const legacyDef = createDefaultState();
  const legacyPayload = structuredClone(legacyDef);
  legacyPayload.teams[0].members[0].char = nfdVenus;
  legacyPayload.teams[0].members[0].face = '招福の明星';
  legacyPayload.teams[0].members[1].char = nfdValerie;
  legacyPayload.teams[0].members[1].face = '美の冒涜者';
  legacyPayload.cardEnchants[`${nfdVenus}|招福の明星`] = {
    enchantType: '眩晕',
    enchantVal: 45,
    normalEnchants: [{ type: 'ATK', val: 14 }, { type: 'HP', val: 14 }, { type: '普攻RUSH', val: 80 }],
  };
  legacyPayload.skillRecords = [{ char: nfdVenus, face: '招福の明星', skill: 'EX2', uses: 1, target: '自动', overrides: {} }];

  const imported = importBackupJson(
    JSON.stringify({ format: 'kurusta-web-v3', exportedAt: '2026-12-21T00:00:00Z', state: legacyPayload }),
    legacyDef
  );
  assert.equal(imported.ok, true);
  assert.equal(imported.state.teams[0].members[0].char, 'ヴィーナス', 'Legacy NFD ヴィーナス team member normalized to NFC');
  assert.equal(imported.state.teams[0].members[1].char, 'ヴァレリー', 'Legacy NFD ヴァレリー team member normalized to NFC');
  assert.equal(imported.state.skillRecords[0].char, 'ヴィーナス', 'Legacy NFD skillRecord normalized to NFC');
  assert.ok(
    Object.prototype.hasOwnProperty.call(imported.state.cardEnchants, 'ヴィーナス|招福の明星'),
    'Legacy NFD cardEnchants key migrated to NFC'
  );
  assert.equal(imported.state.cardEnchants['ヴィーナス|招福の明星'].enchantVal, 45, 'Migrated cardEnchants value preserved');
});

test('Unison action (ユニゾンコマンド): wait-to-merge, chained Unison, 5U fallback, Sister ここあ trigger & ATK buff sync, unison_arrive exclusion, Charge preservation, Raid mapping & Steady mode', () => {
  // 1. Solo Unison wait -> parks at 0CT, advances dt=4CT to merge with slot 2 into 2U, 0 EX/RUSH/Sister charge on wait step
  const baseTeam = {
    useStandardEquip: true,
    members: [
      { char: 'フィオナ', face: '初日の出を迎えて', tier: 'C3' },        // SPD
      { char: 'コハルコ', face: '正義のハッカー', tier: 'C3' },          // SUP
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },             // HEAL
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' }, // ATK
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' }, // ATK
    ],
    sister1: 'ヴィーナス', // unison_arrive (ユニゾンコマンドは除く)
    sister2: '',
  };
  const tlWait = simulateTimeline(dbIndex, baseTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 4,
      initExOverride: 200,
      initRush: 10,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [0, 4, 8, 12, 16],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: {
        1: { actions: { 0: 'Unison' } }, // slot 0 waits at 0CT for slot 1 (4CT)
        2: { actions: { 0: 'Unison' } }, // 2U [0,1] waits at 0CT for slot 2 (4CT later) -> 3U!
      },
    },
  });
  const s1 = tlWait.steps[0];
  const s2 = tlWait.steps[1];
  const s3 = tlWait.steps[2];
  assert.equal(s1.isUnisonWaitStep, true, 'Step #1 is Unison wait');
  assert.equal(s1.isWaitStep, true, 'Step #1 sets isWaitStep');
  assert.equal(s1.exSpent, 0);
  assert.equal(s1.exActionGain, 0);
  assert.equal(s1.exUnisonGain, 0);
  assert.equal(s1.exAfter, 200, 'No EX change on Unison wait step');
  assert.equal(s1.rushAfter, 10, 'No RUSH change on Unison wait step');
  assert.deepEqual(s1.posAfter, [0, 4, 8, 12, 16], 'Slot 0 stays parked at 0CT while behind allies wait');
  assert.deepEqual(s1.unisonWaitTargets, [1], 'Wait target is slot 1');
  assert.equal(s1.unisonWaitTargetCt, 4, 'Wait target CT is 4CT');
  assert.equal(s1.sisterEvents.length, 0, 'ヴィーナス (unison_arrive) does NOT fire on Unison wait');

  assert.equal(s2.dt, 4, 'Step #2 advances dt=4CT for slot 1 to reach 0CT');
  assert.equal(s2.totalCt, 4);
  assert.deepEqual(s2.arrived, [0, 1], 'Step #2 merges slots 0 & 1 at 0CT');
  assert.equal(s2.isUnisonWaitStep, true, 'Step #2 chains Unison wait (1 picker holds whole 2U group)');
  assert.equal(s2.actions[0].wasUnisonPicker, true);
  assert.equal(s2.actions[1].executed, 'Unison', 'Teammate in same 2U waits along');
  assert.equal(s2.actions[1].wasUnisonPicker, false);
  assert.deepEqual(s2.posAfter, [0, 0, 4, 8, 12]);

  assert.equal(s3.dt, 4, 'Step #3 advances dt=4CT for slot 2 to reach 0CT');
  assert.equal(s3.totalCt, 8);
  assert.deepEqual(s3.arrived, [0, 1, 2], 'Step #3 unleashes 3U [0, 1, 2]');
  assert.equal(s3.isUnison, true);
  assert.equal(s3.isUnisonWaitStep, undefined);
  assert.equal(
    s3.sisterEvents.some((e) => e.name === 'ヴィーナス'),
    false,
    'ヴィーナス (ユニゾンコマンドは除く) does NOT trigger on arrival formed via Unison wait (only 1 ally newly arrived from track)'
  );
  assert.equal(s3.exUnisonGain, 120, '3U Unison Attack still awards normal 3×40=120 Unison EX');

  // 2. Natural 2U arrival from track (WITHOUT Unison wait) DOES still trigger ヴィーナス
  const tlNat = simulateTimeline(dbIndex, baseTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 1,
      initExOverride: 200,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [2, 2, 8, 12, 16],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(
    tlNat.steps[0].sisterEvents.some((e) => e.name === 'ヴィーナス'),
    true,
    'Natural 2U arrival from track triggers ヴィーナス normally'
  );

  // 3. Full 5U (no behind ally) choosing Unison falls back safely to 普攻 without EX shortfall or infinite dt=0
  const tlFull = simulateTimeline(dbIndex, baseTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 200,
      sisterActiveMode: 'off',
      initPositions: [0, 0, 0, 0, 0],
      defaultActions: ['Unison', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlFull.steps[0].isUnisonWaitStep, undefined, '5U with no behind ally cannot enter Unison wait');
  assert.equal(tlFull.steps[0].actions[0].executed, '普攻', 'Blocked Unison falls back to 普攻');
  assert.equal(tlFull.steps[0].actions[0].unisonBlockedFallback, true, 'Marks unisonBlockedFallback flag');
  assert.equal(tlFull.summary.shortfallSteps, 0, 'Blocked Unison fallback does NOT increment EX shortfall count');

  // 4. Charge state is preserved across a Unison wait step and consumed on the subsequent attack
  const tlChg = simulateTimeline(dbIndex, baseTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 3,
      initExOverride: 100,
      sisterActiveMode: 'off',
      initPositions: [0, 10, 15, 20, 25],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: {
        1: { actions: { 0: '蓄力' } },   // returns at 5CT (timeStop) with Charge
        2: { actions: { 0: 'Unison' } }, // arrives at T=5 while slot 1 is at 5CT -> waits 5CT at 0CT keeping Charge!
      },
    },
  });
  assert.equal(tlChg.steps[0].chargedAfter[0], 'normal', 'Step #1 Charge sets charged state');
  assert.equal(tlChg.steps[1].isUnisonWaitStep, true, 'Step #2 executes Unison wait');
  assert.equal(tlChg.steps[1].chargedAfter[0], 'normal', 'Charge state is preserved across Unison wait step');
  assert.equal(tlChg.steps[2].actions.find((a) => a.slotIdx === 0)?.attackedWithCharge, true, 'Step #3 merged 2U consumes preserved Charge');

  // 5. Sister ここあ: fires ONLY on Unison command (NOT plain 2U attack), warps front-2 to 1CT, and her ATK+150% (10CT) flows into live Damage & manual Sync!
  const stCocoa = createDefaultState();
  stCocoa.teams[0].useStandardEquip = true;
  stCocoa.teams[0].members = [
    { ...stCocoa.teams[0].members[0], char: 'フィオナ', face: '初日の出を迎えて', tier: 'C3' },        // SPD
    { ...stCocoa.teams[0].members[1], char: 'コハルコ', face: '正義のハッカー', tier: 'C3' },          // SUP
    { ...stCocoa.teams[0].members[2], char: 'アナ', face: '賀正ウェルカム', tier: 'C3' },             // HEAL
    { ...stCocoa.teams[0].members[3], char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' }, // ATK (4 distinct professions!)
    { ...stCocoa.teams[0].members[4], char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
  ];
  stCocoa.teams[0].sister1 = 'ここあ';
  stCocoa.teams[0].sister2 = '';
  stCocoa.exLoop.timeStopReady = true;
  stCocoa.exLoop.timeline.steps = 2;
  stCocoa.exLoop.timeline.initExOverride = 400;
  stCocoa.exLoop.timeline.sisterActiveMode = 'auto';
  stCocoa.exLoop.timeline.sisterInitGauge = 100;
  stCocoa.exLoop.timeline.initPositions = [0, 5, 10, 15, 20];
  stCocoa.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
  stCocoa.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'Unison' } } };

  // First verify Sister ここあ does NOT misfire on ordinary 2U attack without Unison command
  const tlNoUniCmd = simulateTimeline(dbIndex, stCocoa.teams[0], {
    ...stCocoa.exLoop,
    timeline: { ...stCocoa.exLoop.timeline, initPositions: [0, 0, 5, 10, 15], stepOverrides: {} },
  });
  assert.equal(
    tlNoUniCmd.steps[0].sisterEvents.some((e) => e.name === 'ここあ'),
    false,
    'Sister ここあ does NOT misfire on normal 2U attack without Unison command'
  );

  // Now with real Unison command on Step #1
  const tlCocoa2 = simulateTimeline(dbIndex, stCocoa.teams[0], stCocoa.exLoop);
  assert.equal(tlCocoa2.steps[0].sisterEvents.some((e) => e.name === 'ここあ'), true, 'Sister ここあ triggers on Unison command');
  assert.equal(tlCocoa2.steps[0].posAfter[1], 1, 'Sister ここあ warps slot 1 from 5CT -> 1CT');
  assert.equal(tlCocoa2.steps[1].dt, 1, 'Step #2 arrives after just 1CT thanks to ここあ warp');
  assert.deepEqual(tlCocoa2.steps[1].arrived, [0, 1], 'Slots 0 & 1 merge on Step #2');

  stCocoa.damage.sourceMode = 'timeline';
  stCocoa.damage.timelineEvalStep = 2;
  const dmgCocoa = evaluateTimelineDamage(dbIndex, stCocoa, tlCocoa2, 2);
  assert.ok(
    dmgCocoa.timelineEval.buffEntries.some((b) => b.sourceLabel.includes('ここあ') && b.sourceLabel.includes('主动') && b.liveContrib === 150),
    'Sister ここあ ATK+150% (10CT) triggered on Unison wait step is live on Step #2 in Damage view'
  );
  const dmgCocoaExpired = evaluateTimelineDamage(dbIndex, stCocoa, tlCocoa2, 5);
  assert.ok(
    dmgCocoaExpired.timelineEval.buffEntries.some((b) => b.sourceLabel.includes('ここあ') && b.sourceLabel.includes('主动') && b.liveLayers === 0 && b.expiredCasts === 1),
    'Sister ここあ ATK+150% (10CT) properly expires by Step #5 (T=11CT)'
  );
  const syncedCocoa = buildSyncedSkillRecords(dbIndex, tlCocoa2, [], 30, 2, stCocoa.damage);
  assert.ok(
    syncedCocoa.records.some((r) => r.char === 'シスター' && r.face === 'ここあ' && r.skill === 'アクティブ' && r.uses >= 1),
    'Sister ここあ active buff from Unison wait step syncs into manual skill records'
  );

  // 6. Raid mapping skips Unison wait step cleanly (0 shield cut on wait CT, valid 2U on next CT)
  const raidMapped = buildRaidRowsFromTimeline(dbIndex, tlCocoa2, 'r1', 2, { shield1Len: 10, anchorMode: 'end' });
  const waitRow = raidMapped.rows.find((r) => r.sourceStep === 1);
  const atkRow = raidMapped.rows.find((r) => r.sourceStep === 2);
  assert.ok(waitRow && waitRow.actions.every((x) => x === ''), 'Unison wait step emits blank Raid actions');
  assert.ok(atkRow && atkRow.actions[0] === '普通攻击' && atkRow.actions[1] === '普通攻击', 'Merged 2U step maps normally to Raid');

  // 7. Steady mode supports Unison beat cleanly (0 EX cost/gain, matches unison_command Sister ここあ)
  const steadyUni = analyzeSteadyLoop(dbIndex, stCocoa.teams[0], {
    ...stCocoa.exLoop,
    steady: {
      ...stCocoa.exLoop.steady,
      beats: [
        { name: '拍 A (合流)', actions: [{ slotIdx: 0, action: 'Unison' }] },
        { name: '拍 B (2U)', actions: [{ slotIdx: 0, action: '普攻' }, { slotIdx: 1, action: '普攻' }] },
      ],
    },
  });
  assert.equal(steadyUni.beats[0].isUnisonCmdBeat, true, 'Steady beat marks isUnisonCmdBeat');
  assert.equal(steadyUni.beats[0].spent, 0);
  assert.equal(steadyUni.beats[0].actionGain, 0);
  assert.equal(steadyUni.beats[0].unisonGain, 0);
});

test('v3.2.1 Codex review-321 fixes (A Sister pull TL3, B exact crossing timing & expiry boundary, C manual sync gift ATK, D steady Unison fallback warning)', () => {
  const makeState = (cards, defaultActions, initPositions) => {
    const st = createDefaultState();
    st.teams[0].useStandardEquip = true;
    cards.forEach(([char, face], idx) => {
      const c = dbIndex.cardByKey.get(`${char}|${face}`);
      assert.ok(c, `Card exists: ${char}|${face}`);
      st.teams[0].members[idx].char = char;
      st.teams[0].members[idx].face = face;
      st.teams[0].members[idx].tier = 'C3';
      hydrateMemberEnchantsFromCard(st, st.teams[0].members[idx], c);
      st.exLoop.members[idx].tier = 'C3';
    });
    st.exLoop.timeline.steps = 8;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initPositions = initPositions;
    st.exLoop.timeline.defaultActions = defaultActions;
    st.exLoop.timeline.raidAdvRushOnly = false;
    return st;
  };

  const ven = ['ヴィーナス', '祝祭のフィクサー'];
  const ru = ['ルヴィネ', '新たなる女神の器'];
  const mel = ['メルエル《極光》', 'サーヴァントノヴァ'];
  const ar = ['アルテ', '天才美少女藝術家'];
  const ir = ['イレーナ', '紫薔薇の聖女'];
  const an = ['アナ', 'ソルヴアーチャー'];

  // A. Sister normal pull crossing TL3 (6->2, 7->3 defer to next CT start; 8->4 triggers on natural move; warp 6->1 never triggers)
  for (const tgt of [ar, ir]) {
    // 6 -> 2 via ヴィーナス【神光】 (+4 pull): does NOT trigger in step 1 (T0); resolves at next CT start (T1 -> rem 19CT at T2)
    const st62 = makeState([ven, tgt], ['EX2', '普攻', '普攻', '普攻', '普攻'], [0, 6, 0, 0, 0]);
    st62.exLoop.members[0].startAwake = true;
    st62.exLoop.members[0].initCounter = 4;
    st62.teams[0].sister1 = 'ヴィーナス【神光】';
    st62.exLoop.timeline.sisterInitGauge = 100;
    const tl62 = simulateTimeline(dbIndex, st62.teams[0], st62.exLoop, evaluateDamage(dbIndex, st62), st62.raid);
    assert.equal(tl62.steps[0].extraStates.bellLv, 4, `A(6->2): In-CT Sister pull does NOT raise bellLv during step 1 for ${tgt[0]}`);
    assert.equal(tl62.steps[1].extraStates.bellLv, 5, `A(6->2): Deferred Sister pull raises bellLv to 5 at next CT start (step 2) for ${tgt[0]}`);
    if (tgt === ar) {
      assert.equal(
        tl62.steps[0].awakeSnapshot.festivePresentAtkBuffs.find((b) => b.slotIdx === 1),
        undefined,
        'A(6->2): ATK ally has no gift buff during step 1 (same CT)'
      );
      assert.equal(
        tl62.steps[1].awakeSnapshot.festivePresentAtkBuffs.find((b) => b.slotIdx === 1)?.remainingCt,
        19,
        'A(6->2): ATK ally gift resolves at T1 (next CT start), leaving 19CT at T2'
      );
    } else {
      assert.equal(
        tl62.steps[0].awakeEvents.some((e) => e.text.includes('行动CT-10%(1次)')),
        false,
        'A(6->2): HEAL ally does not trigger gift during step 1'
      );
      assert.ok(
        tl62.steps[1].awakeEvents.some((e) => e.text.includes('行动CT-10%(1次)')),
        'A(6->2): HEAL ally receives 1-time CT shorten at next CT start (step 2)'
      );
    }
  }
  // 7 -> 3 via ヴィーナス【神光】: deferred to next CT start (T1 -> rem 18CT at T3), consumed strictly once; 8 -> 4 does not queue on step 1
  const st73 = makeState([ven, ar], ['EX2', '普攻', '普攻', '普攻', '普攻'], [0, 7, 0, 0, 0]);
  st73.exLoop.members[0].startAwake = true;
  st73.exLoop.members[0].initCounter = 4;
  st73.teams[0].sister1 = 'ヴィーナス【神光】';
  st73.exLoop.timeline.sisterInitGauge = 100;
  const tl73 = simulateTimeline(dbIndex, st73.teams[0], st73.exLoop, evaluateDamage(dbIndex, st73), st73.raid);
  assert.equal(tl73.steps[0].extraStates.bellLv, 4, 'A(7->3): Landing on TL3 via in-CT Sister pull does not trigger in step 1');
  assert.equal(tl73.steps[1].extraStates.bellLv, 5, 'A(7->3): Triggers once at next CT start (step 2), leaving TL3 does not double-consume');
  assert.equal(tl73.steps[1].awakeSnapshot.festivePresentAtkBuffs.find((b) => b.slotIdx === 1)?.remainingCt, 18, 'A(7->3): Resolves at T1 -> 18CT left at T3');

  const st84 = makeState([ven, ar], ['EX2', '普攻', '普攻', '普攻', '普攻'], [0, 8, 0, 0, 0]);
  st84.exLoop.members[0].startAwake = true;
  st84.exLoop.members[0].initCounter = 4;
  st84.teams[0].sister1 = 'ヴィーナス【神光】';
  st84.exLoop.timeline.sisterInitGauge = 100;
  const tl84 = simulateTimeline(dbIndex, st84.teams[0], st84.exLoop, evaluateDamage(dbIndex, st84), st84.raid);
  assert.equal(tl84.steps[0].extraStates.bellLv, 4, 'A(8->4): Sister pull stopping before TL3 does NOT trigger on step 1');
  assert.equal(tl84.steps[1].extraStates.bellLv, 5, 'A(8->4): Natural move 4->0 on step 2 then triggers present');

  // Warp over TL3 (Sister ここあ warps 6 -> 1 on Unison command) must NOT trigger present
  const stWarp = makeState([ven, ar], ['普攻', '普攻', '普攻', '普攻', '普攻'], [0, 6, 0, 0, 0]);
  stWarp.exLoop.members[0].startAwake = true;
  stWarp.exLoop.members[0].initCounter = 4;
  stWarp.teams[0].sister1 = 'ここあ';
  stWarp.exLoop.timeline.sisterInitGauge = 100;
  stWarp.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'Unison' } } };
  const tlWarp = simulateTimeline(dbIndex, stWarp.teams[0], stWarp.exLoop, evaluateDamage(dbIndex, stWarp), stWarp.raid);
  assert.equal(tlWarp.steps[0].posAfter[1], 1, 'A(warp): ここあ warps slot 1 from 6 -> 1');
  assert.equal(tlWarp.steps[0].extraStates.bellLv, 4, 'A(warp): Warp across TL3 does NOT trigger present');

  // B. Exact TL3 crossing timing (both pos=3 and pos=10 give 17CT at T6 and 0CT at T24)
  for (const fourthPos of [3, 10]) {
    const stB = makeState([ven, ru, mel, ar], ['普攻', '普攻', '普攻', '普攻', '普攻'], [0, 0, 6, fourthPos, 0]);
    stB.exLoop.showStepCt = true;
    const melStep = fourthPos === 3 ? 3 : 2;
    stB.exLoop.timeline.steps = 10;
    stB.exLoop.timeline.stepOverrides = { [melStep]: { returnCt: { 2: 18 } } };
    const tlB = simulateTimeline(dbIndex, stB.teams[0], stB.exLoop, evaluateDamage(dbIndex, stB), stB.raid);
    const stT6 = tlB.steps.find((s) => s.totalCt === 6);
    const stT24 = tlB.steps.find((s) => s.totalCt === 24);
    assert.equal(
      stT6.awakeSnapshot.festivePresentAtkBuffs.find((b) => b.slotIdx === 2)?.remainingCt ?? 0,
      17,
      `B(fourthPos=${fourthPos}): T6 remainingCt must be 17CT`
    );
    assert.equal(
      stT24.awakeSnapshot.festivePresentAtkBuffs.find((b) => b.slotIdx === 2)?.remainingCt ?? 0,
      0,
      `B(fourthPos=${fourthPos}): T24 remainingCt must be 0CT (expired at T23)`
    );
  }

  // B2. Present expires at T30: at T27 (present has 3CT left), ar at pos 5 (crosses TL3 at T29 < 30, arrives T32 -> triggers with 17CT)
  //     vs ar at pos 7 (acts T2->T4 at pos<=2 without crossing TL3, then returns 30CT -> arrives T34, crosses TL3 at T31 > 30 -> does NOT trigger).
  const tlBeforeExp = (() => {
    const stE = makeState([ven, ru, ar], ['普攻', '普攻', '普攻', '普攻', '普攻'], [0, 27, 2, 0, 0]);
    stE.exLoop.showStepCt = true;
    stE.exLoop.members[0].startAwake = true;
    stE.exLoop.members[0].initCounter = 4;
    stE.exLoop.timeline.steps = 5;
    stE.exLoop.timeline.stepOverrides = {
      1: { returnCt: { 0: 30 } }, // T0 ven -> T30
      2: { returnCt: { 2: 30 } }, // T2 ar (pos 2->0, no TL3 cross) -> T32 (crosses TL3 at T29 < 30)
      3: { returnCt: { 1: 30 } }, // T27 ru (crossed TL3 at T24, bellLv 4->5)
    };
    return simulateTimeline(dbIndex, stE.teams[0], stE.exLoop, evaluateDamage(dbIndex, stE), stE.raid);
  })();
  const stBeforeArr = tlBeforeExp.steps.find((s) => s.totalCt === 32);
  assert.ok(stBeforeArr, 'B2: ar arrives at T32');
  assert.equal(stBeforeArr.extraStates.bellLv, 6, 'B2: Crossing TL3 at T29 (<30CT expiry) triggers even when arrival is T32');
  assert.equal(
    stBeforeArr.awakeSnapshot.festivePresentAtkBuffs.find((b) => b.slotIdx === 2)?.remainingCt,
    17,
    'B2: Buff started at T29 has 17CT remaining at T32'
  );

  const tlAfterExp = (() => {
    const stE = makeState([ven, ru, ar], ['普攻', '普攻', '普攻', '普攻', '普攻'], [0, 27, 2, 0, 0]);
    stE.exLoop.showStepCt = true;
    stE.exLoop.members[0].startAwake = true;
    stE.exLoop.members[0].initCounter = 4;
    stE.exLoop.timeline.steps = 6;
    stE.exLoop.timeline.stepOverrides = {
      1: { returnCt: { 0: 30 } }, // T0 ven -> T30
      2: { returnCt: { 2: 2 } },  // T2 ar (pos 2->0) -> T4 (still never crossed TL3!)
      3: { returnCt: { 2: 30 } }, // T4 ar (pos 2->0) -> T34 (crosses TL3 at T31 > 30 expiry!)
      4: { returnCt: { 1: 30 } }, // T27 ru (bellLv 4->5)
    };
    return simulateTimeline(dbIndex, stE.teams[0], stE.exLoop, evaluateDamage(dbIndex, stE), stE.raid);
  })();
  const stAfterArr = tlAfterExp.steps.find((s) => s.totalCt === 34);
  assert.ok(stAfterArr, 'B2: ar arrives at T34');
  assert.equal(stAfterArr.extraStates.bellLv, 5, 'B2: Crossing TL3 at T31 (>30CT expiry) does NOT trigger');

  // C. Manual skill-table sync preserves festive present +100% ATK for exact recipient slot
  for (const pos of [2, 6]) {
    const stC = makeState([ven, ru, mel], ['普攻', '普攻', 'EX1', '普攻', '普攻'], [0, 0, pos, 0, 0]);
    stC.exLoop.timeline.initExOverride = 100;
    const tlC = simulateTimeline(dbIndex, stC.teams[0], stC.exLoop, evaluateDamage(dbIndex, stC), stC.raid);
    const liveC = evaluateTimelineDamage(dbIndex, stC, tlC, 2, { includeStepSummaries: false });
    const synC = buildSyncedSkillRecords(dbIndex, tlC, stC.skillRecords, 30, 2, stC.damage);
    const manState = structuredClone(stC);
    manState.skillRecords = synC.records;
    manState.damage.sourceMode = 'manual';
    synC.damageSnapshot.slots.forEach((v, j) => Object.assign(manState.damage.slots[j], v));
    Object.assign(manState.damage.unison, { leader: synC.damageSnapshot.unisonLeader, rush: synC.damageSnapshot.unisonRush });
    const manC = evaluateDamage(dbIndex, manState);
    assert.equal(manC.totals.skillExp, liveC.totals.skillExp, `C(pos=${pos}): Synced manual skillExp matches live skillExp`);
    if (pos === 6) {
      const giftRec = synC.records.find((r) => r.skill === '祝祭礼物');
      assert.ok(giftRec && giftRec._syncMeta?.slotIdx === 2 && giftRec._syncMeta?.remainingCt === 17, 'C(pos=6): Sync emits 祝祭礼物 record with target slot & remaining CT');
      // Backup round-trip keeps the synced 祝祭礼物 record intact
      const imp = importBackupJson(exportBackupJson(manState), createDefaultState());
      assert.equal(imp.ok, true);
      assert.equal(evaluateDamage(dbIndex, imp.state).totals.skillExp, liveC.totals.skillExp, 'C(pos=6): Backup round-trip preserves 祝祭礼物 manual damage');
    } else {
      assert.equal(synC.records.some((r) => r.skill === '祝祭礼物'), false, 'C(pos=2): No 祝祭礼物 record when present was not contacted');
    }
  }

  // D. Steady quick-check detects Unison blocked fallback instead of reporting green pass
  for (const count of [1, 2]) {
    const stD = makeState([ar, an].slice(0, count), ['普攻', '普攻', '普攻', '普攻', '普攻'], [0, 0, 0, 0, 0]);
    stD.exLoop.timeStopReady = true;
    stD.exLoop.steady.ctInterval = 5;
    stD.exLoop.steady.beats = ['Unison', '普攻'].map((a, idx) => ({
      name: `拍${idx + 1}`,
      actions: Array.from({ length: count }, (_, si) => ({ slotIdx: si, action: si === 0 ? a : '普攻' })),
    }));
    const q = analyzeSteadyLoop(dbIndex, stD.teams[0], stD.exLoop, evaluateDamage(dbIndex, stD), stD.raid);
    assert.notEqual(q.verdictStatus, 'stable_1ct', `D(count=${count}): Must NOT report stable_1ct when Unison falls back to normal attack`);
    assert.equal(q.verdictStatus, 'plan_warn', `D(count=${count}): Reports plan_warn distinguishing resource sustainability vs plan execution`);
    assert.equal(q.liveVerification.passed, false);
    assert.equal(q.liveVerification.resourceSustainable, true);
    assert.equal(q.liveVerification.unisonFallbackStepCount, 30);
    assert.equal(q.liveVerification.firstIssue?.kind, 'unison_fallback');
    assert.equal(q.liveVerification.firstIssue?.step, 1);
  }
});

test('v3.2.1b Codex review-321b fixes (01 Trisha forced pull TL3 gift, 02 Kokoa front-2 ATK target scope, 03 bracketed names gift sync, 04 slot swap/replace/clear binding)', () => {
  const makeState = (cards, defaultActions, initPositions) => {
    const st = createDefaultState();
    st.teams[0].useStandardEquip = true;
    cards.forEach(([char, face], idx) => {
      const c = dbIndex.cardByKey.get(`${char}|${face}`);
      assert.ok(c, `Card exists: ${char}|${face}`);
      st.teams[0].members[idx].char = char;
      st.teams[0].members[idx].face = face;
      st.teams[0].members[idx].tier = 'C3';
      hydrateMemberEnchantsFromCard(st, st.teams[0].members[idx], c);
      st.exLoop.members[idx].tier = 'C3';
    });
    st.exLoop.timeline.steps = 8;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initPositions = initPositions;
    st.exLoop.timeline.defaultActions = defaultActions;
    st.exLoop.timeline.raidAdvRushOnly = false;
    return st;
  };
  const syncAndEval = (st, tl, stepNum) => {
    const syn = buildSyncedSkillRecords(dbIndex, tl, st.skillRecords, 30, stepNum, st.damage);
    const live = evaluateTimelineDamage(dbIndex, st, tl, stepNum, { includeStepSummaries: false });
    const manState = structuredClone(st);
    manState.skillRecords = syn.records;
    manState.damage.sourceMode = 'manual';
    syn.damageSnapshot.slots.forEach((v, j) => Object.assign(manState.damage.slots[j], v));
    Object.assign(manState.damage.unison, { leader: syn.damageSnapshot.unisonLeader, rush: syn.damageSnapshot.unisonRush });
    const man = evaluateDamage(dbIndex, manState);
    return { syn, live, man, manState };
  };

  const ven = ['ヴィーナス', '祝祭のフィクサー'];
  const ru = ['ルヴィネ', '新たなる女神の器'];
  const mel = ['メルエル《極光》', 'サーヴァントノヴァ'];
  const an = ['アナ', 'ソルヴアーチャー'];
  const ar = ['アルテ', '天才美少女藝術家'];
  const ir = ['イレーナ', '紫薔薇の聖女'];
  const lu = ['ルリエル', '加護の角笛'];
  const ri = ['梨緒', '霹靂の射手'];

  // 01. Sister トリシャ forced-move to ACT bar passing TL3 triggers 祝祭礼物 once (all professions) while pos=7 inactive & real warps excluded
  for (const [card, expectEffectText] of [
    [ar, 'ATK+100%(20CT)'],
    [ri, 'ATK+100%(20CT)'],
    [lu, '全队EX+10'],
    [ir, '行动CT-10%(1次)'],
  ]) {
    const st7 = makeState([ven, ru, an, card], Array(5).fill('普攻'), [0, 0, 2, 7, 0]);
    st7.exLoop.members[0].initCounter = 4;
    st7.teams[0].sister1 = 'トリシャ';
    st7.exLoop.timeline.initExOverride = 0;
    st7.exLoop.timeline.sisterInitGauge = 100;
    const tl7 = simulateTimeline(dbIndex, st7.teams[0], st7.exLoop, evaluateDamage(dbIndex, st7), st7.raid);
    assert.equal(tl7.steps[1].sisterEvents.some((e) => e.name === 'トリシャ'), false, `01(pos=7): Trisha inactive for ${card[0]}`);
    assert.equal(tl7.steps[1].extraStates.bellLv, 4, `01(pos=7): bellLv stays 4 for ${card[0]}`);

    const st8 = makeState([ven, ru, an, card], Array(5).fill('普攻'), [0, 0, 2, 8, 0]);
    st8.exLoop.members[0].initCounter = 4;
    st8.teams[0].sister1 = 'トリシャ';
    st8.exLoop.timeline.initExOverride = 0;
    st8.exLoop.timeline.sisterInitGauge = 100;
    const tl8 = simulateTimeline(dbIndex, st8.teams[0], st8.exLoop, evaluateDamage(dbIndex, st8), st8.raid);
    const s2 = tl8.steps[1];
    assert.equal(s2.sisterEvents.some((e) => e.name === 'トリシャ' && e.phase === 'pre'), true, `01(pos=8): Trisha triggers pre-arrival for ${card[0]}`);
    assert.equal(s2.extraStates.bellLv, 5, `01(pos=8): bellLv rises 4->5 via Trisha pull for ${card[0]}`);
    assert.ok(
      s2.awakeEvents.some((e) => e.stateName === '祝祭礼物' && e.text.includes(expectEffectText)),
      `01(pos=8): ${card[0]} receives ${expectEffectText}`
    );
    if (card === ar) {
      // Separate check: Trisha unison +100% ATK applies to both acting allies [2,3], while gift +100% ATK applies ONLY to slot 3 (ar)
      const liveS2 = evaluateTimelineDamage(dbIndex, st8, tl8, 2, { includeStepSummaries: false });
      assert.equal(liveS2.charResults[3].totalAtkPct - liveS2.charResults[2].totalAtkPct, 100, '01: Pulled ATK ally gets +100% gift ATK on top of Trisha unison +100% ATK');
      assert.equal(s2.awakeSnapshot.festivePresentAtkBuffs.find((b) => b.slotIdx === 3)?.remainingCt, 20, '01: Pulled ATK ally has full 20CT at arrival T2');
    }
    if (card === lu) {
      assert.ok(s2.exTrace.some((t) => t.label.includes('礼物接触(SUP)') && t.delta === 10), '01: Pulled SUP ally grants +10 EX in exTrace');
    }
    // Present consumed strictly once: later steps for slot 3 do not re-trigger the same present
    const laterGiftForSlot3 = tl8.steps.slice(2).some((st) => st.awakeEvents.some((e) => e.stateName === '祝祭礼物' && e.text.includes(card[0])));
    assert.equal(laterGiftForSlot3, false, `01: Present for ${card[0]} is never consumed twice`);
  }

  // 02. Sister ここあ active +150% ATK applies ONLY to front-2 allies at trigger time across live & manual + 10CT expiry boundary
  for (const third of [ir, ar]) {
    for (const pos of [
      [0, 6, 10, 8, 0],
      [0, 10, 8, 6, 0],
      [0, 8, 6, 10, 0],
    ]) {
      const stK = makeState([ven, lu, third, ri], ['普攻', '普攻', '普攻', 'EX1', '普攻'], pos);
      stK.exLoop.members[0].initCounter = 4;
      stK.teams[0].sister1 = 'ここあ';
      stK.exLoop.timeline.sisterInitGauge = 100;
      stK.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'Unison' } } };
      const tlK = simulateTimeline(dbIndex, stK.teams[0], stK.exLoop, evaluateDamage(dbIndex, stK), stK.raid);
      const front2Idx = pos.indexOf(6);
      assert.deepEqual(tlK.steps[0].sisterEvents[0]?.targetSlots, [0, front2Idx], `02: Kokoa records exact front-2 slots for pos=${pos}`);

      const { syn, live, man } = syncAndEval(stK, tlK, 1);
      const effKokoa = dbIndex.skillByKey.get('シスター|ここあ|アクティブ').effects[0];
      const savedVal = effKokoa.value;
      effKokoa.value = 0;
      const { live: live0, man: man0 } = syncAndEval(stK, tlK, 1);
      effKokoa.value = savedVal;

      const wantDiff = [0, 1, 2, 3].map((i) => (third === ir && (i === 0 || i === front2Idx) ? 150 : 0));
      const gotLiveDiff = [0, 1, 2, 3].map((i) => live.charResults[i].totalAtkPct - live0.charResults[i].totalAtkPct);
      const gotManDiff = [0, 1, 2, 3].map((i) => man.charResults[i].totalAtkPct - man0.charResults[i].totalAtkPct);
      assert.deepEqual(gotLiveDiff, wantDiff, `02 live(${third[0]} pos=${pos}): Kokoa +150% hits ONLY front-2 when 4 profs`);
      assert.deepEqual(gotManDiff, wantDiff, `02 manual(${third[0]} pos=${pos}): Synced Kokoa +150% hits ONLY front-2 when 4 profs`);

      if (third === ir && pos[1] === 6) {
        // Step 3 (T8): Rio (slot 3, backline) must NOT receive Kokoa +150% ATK (skillExp stays 19,294 with Step 2 unison +1 RUSH -> 107% RUSH mult)
        const liveT8 = evaluateTimelineDamage(dbIndex, stK, tlK, 3, { includeStepSummaries: false });
        assert.equal(liveT8.charResults[3].totalAtkPct, 200, '02(T8): Backline Rio gets 200% (100% passive + 100% gift), NOT +150% Kokoa active');
        assert.equal(liveT8.totals.skillExp, 19294, '02(T8): Backline Rio skillExp is 19,294 without spurious Kokoa active buff');
        // Step 4 (T9, after Rio EX1 +1CT pull): Kokoa 10CT active still has 1CT remaining, scoped strictly to front-2
        const liveT9 = evaluateTimelineDamage(dbIndex, stK, tlK, 4, { includeStepSummaries: false });
        const kokoaActT9 = liveT9.timelineEval.buffEntries.find((b) => b.sourceLabel.includes('ここあ') && b.sourceLabel.includes('主动'));
        assert.ok(kokoaActT9 && kokoaActT9.liveLayers === 1 && kokoaActT9.minRemCt === 1, '02(T9): Kokoa 10CT active has 1CT left at T9');
        assert.deepEqual(kokoaActT9.appliesTo, [true, true, false, false, false], '02(T9): Kokoa active still scoped strictly to front-2');
        // Step 5 (T17): Kokoa 10CT active is strictly expired
        const liveT17 = evaluateTimelineDamage(dbIndex, stK, tlK, 5, { includeStepSummaries: false });
        const kokoaActT17 = liveT17.timelineEval.buffEntries.find((b) => b.sourceLabel.includes('ここあ') && b.sourceLabel.includes('主动'));
        assert.ok(kokoaActT17 && kokoaActT17.liveLayers === 0 && kokoaActT17.expiredCasts >= 1, '02(T17): Kokoa 10CT active expires after 10CT');
        assert.equal(syn.records.some((r) => r.face === 'ここあ' && r._syncMeta?.kind === 'sister_target_slots'), true, '02: Sync stores structured Kokoa targets');
      }
    }
  }

  // 03. All 4 bracketed ATK/SPD cards sync gift +100% ATK accurately (only recipient +100%, backup round-trip + raw string fallback)
  const bracketCards = [
    ['アポロ(大人)', 'グロウンヒーロー'],
    ['メルエル(ちぃ)', '勇恋邁進'],
    ['ヴィーナス(ちぃ)', 'ハロードーター'],
    ['ヘレナ(クルくる)', '夏に咲く二千本桜'],
  ];
  for (const bc of bracketCards) {
    const stBr = makeState([ven, ru, bc], ['普攻', '普攻', 'EX1', '普攻', '普攻'], [0, 0, 6, 0, 0]);
    stBr.exLoop.timeline.initExOverride = 100;
    const tlBr = simulateTimeline(dbIndex, stBr.teams[0], stBr.exLoop, evaluateDamage(dbIndex, stBr), stBr.raid);
    const { live, man, manState } = syncAndEval(stBr, tlBr, 2);
    assert.equal(man.totals.skillExp, live.totals.skillExp, `03(${bc[0]}): Manual synced skillExp matches live`);
    assert.equal(man.charResults[0].totalAtkPct, live.charResults[0].totalAtkPct, `03(${bc[0]}): Slot 0 gets no gift leak`);
    assert.equal(man.charResults[1].totalAtkPct, live.charResults[1].totalAtkPct, `03(${bc[0]}): Slot 1 gets no gift leak`);
    assert.equal(man.charResults[2].totalAtkPct, live.charResults[2].totalAtkPct, `03(${bc[0]}): Recipient slot 2 gets +100% gift ATK`);

    // Backup export -> import round-trip preserves exact manual skillExp
    const imp = importBackupJson(exportBackupJson(manState), createDefaultState());
    assert.equal(imp.ok, true);
    assert.equal(evaluateDamage(dbIndex, imp.state).totals.skillExp, live.totals.skillExp, `03(${bc[0]}): Backup round-trip matches live`);

    // Legacy string fallback without _syncMeta (nested parentheses in cond `槽3(アポロ(大人))`) still works
    const noMetaState = structuredClone(manState);
    const gRec = noMetaState.skillRecords.find((r) => r.skill === '祝祭礼物');
    delete gRec._syncMeta;
    assert.equal(evaluateDamage(dbIndex, noMetaState).totals.skillExp, live.totals.skillExp, `03(${bc[0]}): String cond fallback handles nested parens`);
  }

  // 04. Manual mode slot swap remaps gift & Kokoa target; replacing/clearing recipient invalidates stale gift immediately
  const st04 = makeState([ven, ru, mel], ['普攻', '普攻', 'EX1', '普攻', '普攻'], [0, 0, 6, 0, 0]);
  st04.exLoop.timeline.initExOverride = 100;
  const tl04 = simulateTimeline(dbIndex, st04.teams[0], st04.exLoop, evaluateDamage(dbIndex, st04), st04.raid);
  const { live: live04, man: man04, manState: ms04 } = syncAndEval(st04, tl04, 2);
  assert.equal(man04.totals.skillExp, live04.totals.skillExp);

  // Swap slot 3 (index 2, Meluel) -> slot 2 (index 1)
  moveTeamSlot(ms04, 2, 1);
  const giftAfterSwap = ms04.skillRecords.find((r) => r.skill === '祝祭礼物');
  assert.equal(giftAfterSwap._syncMeta.slotIdx, 1, '04 swap: _syncMeta.slotIdx follows Meluel to index 1');
  assert.equal(giftAfterSwap.overrides[1].cond, '槽2(メルエル《極光》)', '04 swap: cond label updates to 槽2');
  const dmgAfterSwap = evaluateDamage(dbIndex, ms04);
  assert.equal(dmgAfterSwap.totals.skillExp, man04.totals.skillExp, '04 swap: Meluel keeps exact skillExp (1,405,723)');
  assert.equal(dmgAfterSwap.charResults[2].totalAtkPct, 0, '04 swap: Luvine at new slot 3 does NOT receive Meluel gift');

  // Backup round-trip after swap & swap back
  const impSwap = importBackupJson(exportBackupJson(ms04), createDefaultState());
  assert.equal(evaluateDamage(dbIndex, impSwap.state).totals.skillExp, man04.totals.skillExp, '04 swap: Backup preserves remapped gift');
  moveTeamSlot(ms04, 1, 2);
  assert.equal(evaluateDamage(dbIndex, ms04).totals.skillExp, man04.totals.skillExp, '04 swap-back: Exact parity restored');

  // Replace slot 3 (Meluel) with ルリエル「加護の角笛」 -> stale gift MUST invalidate (0% ATK to ルリエル)
  const msRep = structuredClone(ms04);
  msRep.teams[0].members[2].char = lu[0];
  msRep.teams[0].members[2].face = lu[1];
  const invList = reconcileSyncedSkillRecordsWithTeam(msRep);
  assert.equal(invList.length, 1, '04 replace: reconcileSyncedSkillRecordsWithTeam reports invalidated gift');
  const dmgRep = evaluateDamage(dbIndex, msRep);
  const msRepNoGift = structuredClone(msRep);
  msRepNoGift.skillRecords = msRepNoGift.skillRecords.filter((r) => r.skill !== '祝祭礼物');
  const dmgRepNoGift = evaluateDamage(dbIndex, msRepNoGift);
  assert.equal(dmgRep.charResults[2].totalAtkPct, dmgRepNoGift.charResults[2].totalAtkPct, '04 replace: Replacement ルリエル receives 0% from stale Meluel gift');
  assert.equal(dmgRep.charResults[2].normalExp, dmgRepNoGift.charResults[2].normalExp, '04 replace: Replacement normalExp matches gift-deleted baseline');
  assert.equal(dmgRep.evaluatedRecords.find((r) => r.skill === '祝祭礼物')?.invalidated, true, '04 replace: Evaluated record flagged invalidated');

  // Even without calling reconcileSyncedSkillRecordsWithTeam explicitly, evaluateDamage enforces identity check
  const msDirect = structuredClone(ms04);
  msDirect.teams[0].members[2].char = lu[0];
  msDirect.teams[0].members[2].face = lu[1];
  assert.equal(evaluateDamage(dbIndex, msDirect).charResults[2].normalExp, dmgRepNoGift.charResults[2].normalExp, '04 direct-mutate: evaluateDamage blocks stale gift bleed');
});

test('In-game verified CT-start festive present resolution: in-CT skill/Sister pulls defer to next CT start (T+1), Trisha pre-arrival stays immediate, no double-trigger', () => {
  const makeState = (cards, defaultActions, initPositions) => {
    const st = createDefaultState();
    st.teams[0].useStandardEquip = true;
    cards.forEach(([char, face], idx) => {
      const c = dbIndex.cardByKey.get(`${char}|${face}`);
      assert.ok(c, `Card exists: ${char}|${face}`);
      st.teams[0].members[idx].char = char;
      st.teams[0].members[idx].face = face;
      st.teams[0].members[idx].tier = 'C3';
      hydrateMemberEnchantsFromCard(st, st.teams[0].members[idx], c);
      st.exLoop.members[idx].tier = 'C3';
    });
    st.exLoop.timeline.steps = 6;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.initPositions = initPositions;
    st.exLoop.timeline.defaultActions = defaultActions;
    st.exLoop.timeline.raidAdvRushOnly = false;
    return st;
  };

  const ven = ['ヴィーナス', '祝祭のフィクサー'];
  const koh = ['コハルコ', '正義のハッカー'];
  const lu = ['ルリエル', '加護の角笛'];
  const ar = ['アルテ', '天才美少女藝術家'];
  const mel = ['メルエル《極光》', 'サーヴァントノヴァ'];

  // 1. Same-CT skill pull BEFORE Venus EX2+ in a Unison:
  //    Slot 0 (ルリエル EX2, pulls all allies +7) acts first, pulling Slot 2 (メルエル, ATK) from 6 -> 1 and Slot 3 (コハルコ, SUP) from 6 -> 1;
  //    Slot 1 (ヴィーナス, startAwake + bellLv=4) acts second with EX2+ in the SAME CT:
  //    - Neither gift triggers during Step 1 (T0): Venus casts EX2+ at bellLv=4 (NOT 5 or 6), and SUP +10 EX does NOT land in Step 1!
  //    - At Step 2 (T1, dt=1, next CT start): both pending gifts resolve together -> bellLv jumps 4 -> 6, SUP +10 EX lands in Step 2 exTrace, and Meluel has full 20CT ATK+100% at T1!
  const stUni = makeState([lu, ven, mel, koh], ['EX2', 'EX2', '普攻', '普攻', '普攻'], [0, 0, 6, 6, 0]);
  stUni.exLoop.members[1].startAwake = true;
  stUni.exLoop.members[1].initCounter = 4;
  stUni.exLoop.timeline.initExOverride = 400;
  const tlUni = simulateTimeline(dbIndex, stUni.teams[0], stUni.exLoop, evaluateDamage(dbIndex, stUni), stUni.raid);
  const st1 = tlUni.steps[0];
  const st2 = tlUni.steps[1];
  const venAct1 = st1.actions.find((a) => a.slotIdx === 1);
  assert.equal(st1.posAfter[2], 1, 'Slot 2 (Meluel, ATK) pulled from 6 -> 1 during Step 1');
  assert.equal(st1.posAfter[3], 1, 'Slot 3 (Koharuko, SUP) pulled from 6 -> 1 during Step 1');
  assert.equal(venAct1.bellLvAtCast, 4, 'Venus EX2+ in same CT stays at bellLv=4 (in-CT pulls do NOT trigger gifts yet)');
  assert.equal(st1.extraStates.bellLv, 4, 'Step 1 ends at bellLv=4');
  assert.equal(st1.awakeEvents.some((e) => e.stateName === '祝祭礼物'), false, 'Zero gift trigger events during Step 1');
  assert.equal(st1.exTrace.some((t) => t.label.includes('礼物接触(SUP)')), false, 'SUP +10 EX does NOT arrive during Step 1');

  assert.equal(st2.dt, 1, 'Step 2 advances dt=1 to T1');
  assert.equal(st2.extraStates.bellLv, 6, 'Step 2 (next CT start T1) resolves both deferred gifts -> bellLv=6');
  assert.equal(st2.awakeEvents.filter((e) => e.stateName === '祝祭礼物').length, 2, 'Both gifts emit CT-start trigger events at Step 2');
  assert.ok(st2.exTrace.some((t) => t.label.includes('礼物接触(SUP)') && t.delta === 10), 'SUP +10 EX lands at Step 2 CT start');
  assert.equal(
    st2.awakeSnapshot.festivePresentAtkBuffs.find((b) => b.slotIdx === 2)?.remainingCt,
    20,
    'ATK ally pulled to 1CT gets full 20CT ATK+100% starting at T1 (Step 2)'
  );

  // 2. Two pulls crossing/landing on TL3 in the same CT (10 -> 3 via Venus EX1, then 3 -> 1 via Luriel EX2) never double-trigger
  const stDoubleMel = makeState([ven, lu, mel], ['EX1', 'EX2', '普攻', '普攻', '普攻'], [0, 0, 10, 0, 0]);
  stDoubleMel.exLoop.members[0].startAwake = true;
  stDoubleMel.exLoop.members[0].initCounter = 4;
  stDoubleMel.exLoop.timeline.initExOverride = 400;
  const tlDouble = simulateTimeline(dbIndex, stDoubleMel.teams[0], stDoubleMel.exLoop, evaluateDamage(dbIndex, stDoubleMel), stDoubleMel.raid);
  assert.equal(tlDouble.steps[0].posAfter[2], 1, 'Meluel moved 10 -> 3 (Venus EX1) -> 1 (Luriel EX2) in Step 1');
  assert.equal(tlDouble.steps[0].extraStates.bellLv, 4, 'No trigger during Step 1');
  assert.equal(tlDouble.steps[1].extraStates.bellLv, 5, 'Triggered strictly ONCE at Step 2 CT start (bellLv=5, not 6)');
  assert.equal(tlDouble.steps[1].awakeSnapshot.festivePresentAtkBuffs.filter((b) => b.slotIdx === 2).length, 1, 'Only 1 ATK+100% stack granted');
});

test('Full count-limited mechanics audit: Rio vanish/crystal, Summer Rio Star Resonance, Apollo/Libelle/Lilia caps, Estelle/Miu/Himawari/Erdeliese/Jig', () => {
  const mkTeam = (pairs) => ({
    name: 'CountLimitAudit',
    autoBaseStats: true,
    members: [0, 1, 2, 3, 4].map((idx) => {
      const p = pairs[idx];
      return p ? { char: p[0], face: p[1], tier: 'C3' } : { char: '', face: '', tier: 'C3' };
    }),
    sister1: '',
    sister2: '',
  });

  // 1. 梨緒「霹靂の射手」: 2 exits -> 霹靂ゲージ vanishes permanently; manual initCounter=2 starts vanished (blocks startAwake & star init gauge)
  const rioTeam = mkTeam([
    ['梨緒', '霹靂の射手'],
    ['アナ', '賀正ウェルカム'], // right-1 lane EX2 charges Rio +1 per cast
  ]);
  const rioTl = simulateTimeline(dbIndex, rioTeam, {
    timeStopReady: true,
    maxInitCounters: true, // MUST NOT auto-exhaust Rio's 2 exits!
    members: [
      { tier: 'C3', startAwake: true },
      { tier: 'C3' },
      {},
      {},
      {},
    ],
    timeline: {
      steps: 14,
      initExOverride: 400,
      initPositions: [1, 1],
      defaultActions: ['EX2', 'EX2', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(rioTl.steps[0].actions.find((a) => a.slotIdx === 0).executed, 'EX2+', 'Rio starts awake on Step 1 even with maxInitCounters=true');
  assert.equal(rioTl.steps[0].uniqueStateAfter[0].exits, 1, 'Rio exits 1/2 after Step 1 EX2+');
  assert.equal(rioTl.steps[0].uniqueStateAfter[0].vanished, false, 'Rio still has 1 awakening left after 1st exit');
  const rioEx2PlusSteps = rioTl.steps.filter((st) => st.actions.some((a) => a.slotIdx === 0 && a.executed === 'EX2+'));
  assert.equal(rioEx2PlusSteps.length, 2, 'Rio casts EX2+ strictly 2 times across the entire battle');
  const secondExitStep = rioEx2PlusSteps[1];
  assert.equal(secondExitStep.uniqueStateAfter[0].vanished, true, 'Rio gauge vanishes after 2nd exit');
  assert.equal(secondExitStep.uniqueStateAfter[0].exits, 2);
  const afterVanish = rioTl.steps.slice(secondExitStep.step);
  assert.ok(afterVanish.length > 0 && afterVanish.every((st) => st.uniqueStateAfter[0].vanished && st.uniqueStateAfter[0].gauge === 0), 'Rio never recharges or re-enters after 2nd exit');

  const rioPreVanished = simulateTimeline(dbIndex, rioTeam, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: true, initCounter: 2 },
      { tier: 'C3' },
      {},
      {},
      {},
    ],
    timeline: {
      steps: 4,
      initExOverride: 400,
      initPositions: [1, 1],
      defaultActions: ['EX2', 'EX2', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(rioPreVanished.steps[0].uniqueStateAfter[0].vanished, true, 'Manual initCounter=2 starts Rio vanished');
  assert.equal(rioPreVanished.steps[0].actions.find((a) => a.slotIdx === 0).executed, 'EX2', 'Pre-vanished Rio cannot cast EX2+ even if startAwake was checked');
  assert.equal(rioPreVanished.steps[0].extraStates.starCrystalEx, 0, 'Pre-vanished Rio does not grant Star Crystal');

  // 2. 梨緒「清麗なる水着姿」: 星力共鳴[雷] 3 procs per 清麗状態, cleared when exiting 清麗状態, max 2 grants per battle
  const sRioTeam = mkTeam([
    ['梨緒', '清麗なる水着姿'],
    ['ルルカ', '聖夜のキャロル'], // Thunder main attr
    ['ヴィーナス', '祝祭のフィクサー'], // Thunder main attr
  ]);
  // 2A: Leaving 清麗状態 via EX2+ triggers 1 resonance for the EX2+ itself, then clears the remaining 2 resonance charges!
  const sRioExitClear = simulateTimeline(dbIndex, sRioTeam, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: true },
      { tier: 'C3' },
      { tier: 'C3' },
      {},
      {},
    ],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 2, 2],
      defaultActions: ['EX2', 'EX2', 'EX2', '普攻', '普攻'],
    },
  });
  assert.equal(sRioExitClear.steps[0].actions[0].executed, 'EX2+', 'Summer Rio casts EX2+ while in 清麗状態');
  assert.ok(sRioExitClear.steps[0].actions[0].skGainNotes.some((n) => n.startsWith('星共鳴+')), 'Summer Rio own EX2+ triggers 1 resonance proc before exiting');
  assert.equal(sRioExitClear.steps[0].extraStates.starResonanceLeft, 0, 'Remaining 2 resonance procs are cleared upon exiting 清麗状態');
  assert.ok(
    sRioExitClear.steps[0].awakeEvents.some((e) => e.stateName === '星力共鳴[雷]' && e.text.includes('失效')),
    'Exit emits explicit leftover Star Resonance expiry notice'
  );
  assert.equal(
    sRioExitClear.steps[1].actions.some((a) => a.skGainNotes.some((n) => n.startsWith('星共鳴+'))),
    false,
    'Step 2 Thunder allies do NOT proc Star Resonance after 清麗状態 ended'
  );

  // 2B: Manual initCounter=2 (already used 2/2 battle procs) -> entering 清麗状態 grants 0 resonance and logs cap notice
  const sRioCapped = simulateTimeline(dbIndex, sRioTeam, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: true, initCounter: 2 },
      { tier: 'C3' },
      { tier: 'C3' },
      {},
      {},
    ],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 1],
      defaultActions: ['EX1', 'EX2', 'EX2', '普攻', '普攻'],
    },
  });
  assert.equal(sRioCapped.steps[0].extraStates.starResonanceLeft, 0, 'At 2/2 battle limit, Star Resonance is not granted');
  assert.ok(
    sRioCapped.steps[0].awakeEvents.some((e) => e.text.includes('星力共鳴[雷]已达上限(2/2)')),
    'Logs explicit 2/2 Star Resonance cap notice'
  );

  // 3. エステル「穢れなき祈り」EX2: 4回目以降 only grants -40 EX cost reduction (1st..3rd do NOT)
  const estTeam = mkTeam([
    ['エステル', '穢れなき祈り'],
    ['フィオナ', '流星の姫君'],
    ['ヴィーナス', '夏空の一番星'],
    ['コハルコ', '正義のハッカー'],
  ]);
  const estFresh = simulateTimeline(dbIndex, estTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 5,
      initExOverride: 400,
      initPositions: [1, 1, 1, 1],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  // Step 1..4 cast EX2 (#1..#4): only after #4 does Step 5 get -40 EX cost reduction!
  assert.equal(estFresh.steps[1].actions.find((a) => a.slotIdx === 0).spent, 180, 'Estelle 2nd EX2 does NOT get -40 discount from 1st cast');
  assert.equal(estFresh.steps[2].actions.find((a) => a.slotIdx === 0).spent, 180, 'Estelle 3rd EX2 does NOT get -40 discount from 2nd cast');
  assert.equal(estFresh.steps[3].actions.find((a) => a.slotIdx === 0).spent, 180, 'Estelle 4th EX2 does NOT get -40 discount from 3rd cast');
  assert.equal(estFresh.steps[4].actions.find((a) => a.slotIdx === 0).spent, 140, 'Estelle 5th EX2 DOES get -40 discount (180->140) granted by 4th cast');

  // With initCounter=3 (3 prior EX2 casts), Step 1 is already the 4th cast -> Step 2 gets -40!
  const estWarm = simulateTimeline(dbIndex, estTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', initCounter: 3 }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 1, 1],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(estWarm.steps[1].actions.find((a) => a.slotIdx === 0).spent, 140, 'Estelle with initCounter=3 unlocks -40 immediately after Step 1 (4th cast)');

  // 4. ミウ「鋭刃のアサシン」EX2: 1st..3rd casts grant -40 next EX; 4th+ casts drop to -10; manual initCounter=3 starts at -10
  const miuTeam = mkTeam([
    ['ミウ', '鋭刃のアサシン'],
    ['フィオナ', '流星の姫君'],
    ['ヴィーナス', '夏空の一番星'],
    ['コハルコ', '正義のハッカー'],
  ]);
  const miuTl = simulateTimeline(dbIndex, miuTeam, {
    timeStopReady: true,
    maxInitCounters: true, // MUST NOT auto-consume Miu's 3 front-loaded discounts!
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 5,
      initExOverride: 400,
      initPositions: [1, 1, 1, 1],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(miuTl.steps[1].actions.find((a) => a.slotIdx === 0).spent, 140, 'Miu 2nd EX2 gets -40 from 1st cast (even with maxInitCounters=true)');
  assert.equal(miuTl.steps[3].actions.find((a) => a.slotIdx === 0).spent, 140, 'Miu 4th EX2 gets -40 from 3rd cast');
  assert.equal(miuTl.steps[4].actions.find((a) => a.slotIdx === 0).spent, 170, 'Miu 5th EX2 drops to -10 (180->170) from 4th cast');

  const miuUsed3 = simulateTimeline(dbIndex, miuTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', initCounter: 3 }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, {}],
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 1, 1, 1],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(miuUsed3.steps[1].actions.find((a) => a.slotIdx === 0).spent, 170, 'Miu with manual initCounter=3 immediately drops to -10 (180->170)');

  // 5. ヒマワリ「白のエージェント」EX1: 1st..2nd casts shorten self CT 70%, 3rd+ casts drop to 30%
  const himaTeam = mkTeam([['ヒマワリ', '白のエージェント']]);
  const himaUsed2 = simulateTimeline(dbIndex, himaTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3', initCounter: 2 }, {}, {}, {}, {}],
    timeline: {
      steps: 2,
      ctMode: 'min',
      initExOverride: 400,
      initPositions: [1],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const himaFresh = simulateTimeline(dbIndex, himaTeam, {
    timeStopReady: false,
    members: [{ tier: 'C3', initCounter: 0 }, {}, {}, {}, {}],
    timeline: {
      steps: 2,
      ctMode: 'min',
      initExOverride: 400,
      initPositions: [1],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.ok(
    himaUsed2.steps[0].actions[0].returnCt > himaFresh.steps[0].actions[0].returnCt,
    `Himawari 3rd EX1 (30% shorten -> ${himaUsed2.steps[0].actions[0].returnCt}CT) returns slower than 1st EX1 (70% shorten -> ${himaFresh.steps[0].actions[0].returnCt}CT)`
  );

  // 6. ジグ「竜焔の魔剣騎士」EX2+: crit damage scales 20% * transitions (max 60%) & shrinks maxGauge from 3 -> 2 -> 1
  const jigState = createDefaultState();
  jigState.teams[0].members.forEach((m) => { m.char = ''; m.face = ''; });
  jigState.teams[0].members[0].char = 'ジグ';
  jigState.teams[0].members[0].face = '竜焔の魔剣騎士';
  jigState.teams[0].members[0].tier = 'C3';
  jigState.teams[0].sister1 = '';
  jigState.teams[0].sister2 = '';
  jigState.exLoop.timeStopReady = true;
  jigState.exLoop.members[0].tier = 'C3';
  jigState.exLoop.members[0].startAwake = true;
  jigState.exLoop.members[0].initCounter = 3; // 3 transitions -> max 60% crit dmg & maxGauge shrunk to 1
  jigState.exLoop.timeline.steps = 2;
  jigState.exLoop.timeline.initExOverride = 400;
  jigState.exLoop.timeline.initPositions = [1, 5, 5, 5, 5];
  jigState.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
  const jigTl = simulateTimeline(dbIndex, jigState.teams[0], jigState.exLoop, evaluateDamage(dbIndex, jigState), jigState.raid);
  assert.equal(jigTl.steps[0].uniqueStateAfter[0].max, 1, 'Jig maxGauge shrinks to floor 1 after prior transitions');
  const jigDmg = evaluateTimelineDamage(dbIndex, jigState, jigTl, 1);
  const jigSlot2Eff = jigDmg.timelineEval.buffInstances.find((b) => b.skillKey === 'ジグ|竜焔の魔剣騎士|EX2+' && b.effSlot === 2);
  assert.equal(jigSlot2Eff?.contrib, 60, 'Jig EX2+ crit damage scales to 60% at 3 transitions');

  // 7. エルデリーゼ「攻め攻めメイド！」EX2: 1st..3rd casts +80% crit dmg, manual initCounter=3 drops to +40%
  const erdState = createDefaultState();
  erdState.teams[0].members.forEach((m) => { m.char = ''; m.face = ''; });
  const erdFill = [
    ['エルデリーゼ', '攻め攻めメイド！'],
    ['フィオナ', '流星の姫君'],
    ['ヴィーナス', '夏空の一番星'],
  ];
  erdFill.forEach(([ch, fa], idx) => {
    erdState.teams[0].members[idx].char = ch;
    erdState.teams[0].members[idx].face = fa;
    erdState.teams[0].members[idx].tier = 'C3';
    erdState.exLoop.members[idx].tier = 'C3';
  });
  erdState.teams[0].sister1 = '';
  erdState.teams[0].sister2 = '';
  erdState.exLoop.timeStopReady = true;
  erdState.exLoop.timeline.steps = 2;
  erdState.exLoop.timeline.initExOverride = 400;
  erdState.exLoop.timeline.initPositions = [1, 5, 5, 5, 5];
  erdState.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];

  erdState.exLoop.members[0].initCounter = 0;
  const erdTl0 = simulateTimeline(dbIndex, erdState.teams[0], erdState.exLoop, evaluateDamage(dbIndex, erdState), erdState.raid);
  const erdDmg0 = evaluateTimelineDamage(dbIndex, erdState, erdTl0, 1);
  const erdCrit0 = erdDmg0.timelineEval.buffInstances.find((b) => b.skillKey === 'エルデリーゼ|攻め攻めメイド！|EX2' && b.effSlot === 2);
  assert.equal(erdCrit0?.contrib, 80, 'Erdeliese 1st EX2 grants +80% crit damage');

  erdState.exLoop.members[0].initCounter = 3;
  const erdTl3 = simulateTimeline(dbIndex, erdState.teams[0], erdState.exLoop, evaluateDamage(dbIndex, erdState), erdState.raid);
  const erdDmg3 = evaluateTimelineDamage(dbIndex, erdState, erdTl3, 1);
  const erdCrit3 = erdDmg3.timelineEval.buffInstances.find((b) => b.skillKey === 'エルデリーゼ|攻め攻めメイド！|EX2' && b.effSlot === 2);
  assert.equal(erdCrit3?.contrib, 40, 'Erdeliese 4th EX2 (manual initCounter=3) drops to +40% crit damage');
});

test('Raid score default actionCount=70 (preserving legacy backup actionCount=20) & EX step Star Crystal buffer snapshots', () => {
  // 1. Default Raid score actionCount is 70
  const def = createDefaultState();
  assert.equal(def.score.actionCount, 70, 'Fresh default Raid score actionCount is 70');

  // 2. Legacy pre-migration save with user-entered actionCount=20 (or 19/21/42/70) MUST preserve exact original value
  for (const cnt of [19, 20, 21, 42, 70]) {
    const legacyEnv = JSON.parse(exportBackupJson(def));
    delete legacyEnv.state.scoreActionDefaultVersion;
    legacyEnv.state.score.actionCount = cnt;
    legacyEnv.state.teams[0].workspace = { score: { actionCount: cnt } };
    const imported = importBackupJson(JSON.stringify(legacyEnv), createDefaultState()).state;
    assert.equal(imported.score.actionCount, cnt, `Legacy backup actionCount=${cnt} is preserved without silent rewrite`);
    assert.equal(imported.teams[0].workspace.score.actionCount, cnt, `Legacy team workspace actionCount=${cnt} is preserved`);
  }

  // 3. Explicit user actionCount=20 on current schema is preserved
  const explicitEnv = JSON.parse(exportBackupJson(def));
  explicitEnv.state.score.actionCount = 20;
  const importedExplicit = importBackupJson(JSON.stringify(explicitEnv), createDefaultState()).state;
  assert.equal(importedExplicit.score.actionCount, 20, 'Current schema explicit actionCount=20 is preserved');

  // 4. Star Crystal EX buffer snapshots on timeline steps & summary (before/after & consumption)
  const rioTeam = {
    name: 'CrystalDisplayTest',
    autoBaseStats: true,
    members: [
      { char: '梨緒', face: '霹靂の射手', tier: 'C3' },
      { char: 'コハルコ', face: '正義のハッカー', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlKeep = simulateTimeline(dbIndex, rioTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 300,
      initPositions: [1, 5],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlKeep.steps[0].starCrystalBefore, 100, 'Step 1 starts with +100 Star Crystal buffer');
  assert.equal(tlKeep.steps[0].starCrystalAfter, 100, 'Step 1 retains +100 Star Crystal when EX is sufficient');
  assert.equal(tlKeep.summary.finalStarCrystalEx, 100, 'Summary exposes finalStarCrystalEx=100');

  const tlSpend = simulateTimeline(dbIndex, rioTeam, {
    timeStopReady: true,
    members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, {}, {}, {}],
    timeline: {
      steps: 2,
      initExOverride: 10,
      initPositions: [1, 5],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlSpend.steps[0].starCrystalBefore, 100, 'Step 1 starts with +100 Star Crystal');
  assert.equal(tlSpend.steps[0].starCrystalAfter, 0, 'Step 1 consumes Star Crystal to cover EX shortfall');
  assert.equal(tlSpend.summary.finalStarCrystalEx, 0, 'Summary reflects consumed Star Crystal');

  // 5. Festive present trigger count per step (0 on no trigger, 2 when 2 allies cross TL3 simultaneously)
  const giftTeam = {
    name: 'GiftBadgeCountTest',
    autoBaseStats: true,
    members: [
      { char: 'ヴィーナス', face: '祝祭のフィクサー', tier: 'C3' },
      { char: 'コハルコ', face: '正義のハッカー', tier: 'C3' },
      { char: '梨緒', face: '清麗なる水着姿', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const giftTl = simulateTimeline(dbIndex, giftTeam, {
    timeStopReady: true,
    members: [
      { tier: 'C3', startAwake: true, initCounter: 3 },
      { tier: 'C3' },
      { tier: 'C3' },
      {},
      {},
    ],
    timeline: {
      steps: 3,
      initExOverride: 300,
      initPositions: [1, 5, 5],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(giftTl.steps[0].festivePresentTriggerCount, 0, 'Step 1 (T1): allies at pos 4 have not crossed TL3 yet');
  assert.equal(giftTl.steps[1].festivePresentTriggerCount, 2, 'Step 2 (T5): both allies cross TL3 -> triggers 2 presents');
  const step2Triggers = giftTl.steps[1].awakeEvents.filter((e) => e.kind === 'festive_present_trigger');
  assert.equal(step2Triggers.length, 2, 'Step 2 emits 2 structured festive_present_trigger events');
  assert.equal(giftTl.steps[1].extraStates.bellLv, 5, 'Bell LV rises from 3 to 5 on 2 simultaneous gift triggers');
});

test('v3.2.2 Unison Attack +1 RUSH & leader Total War advantage gating (ignoring subAttr/God for 0-RUSH)', () => {
  const mkState = () => {
    const st = createDefaultState();
    st.activeTeamIndex = 0;
    st.teams[0].sister1 = '';
    st.teams[0].sister2 = '';
    st.teams[0].members = [
      { char: '梨緒', face: '霹靂の射手', tier: 'C3' }, // slot 0: 雷 / 人間
      { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' }, // slot 1: 光 / 神族
      { char: 'ウィステリア《怠惰》', face: '闇を支配せし魔将', tier: 'C3' }, // slot 2: 闇 / 魔族
      { char: 'サーシャ', face: '雨のち新春晴れ', tier: 'C3' }, // slot 3: 炎 / 魔族 (rush_per_10 gauge!)
      { char: '', face: '', tier: 'C3' },
    ];
    // Clear enchants so normal attack adds strictly +1 RUSH without normalRushBonus interference
    st.teams[0].members.forEach((m) => {
      m.overEnchant = { type: '无', val: 0 };
      m.normalEnchants = createEmptyNormalEnchants();
    });
    st.exLoop.timeStopReady = true;
    st.exLoop.members.forEach((m) => {
      m.initCounter = 0;
      m.startAwake = false;
      m.initAwakeGauge = 0;
    });
    return st;
  };

  // 1. Standard (no Total War 0-RUSH filter): 3-member normal unison adds 3 normals + 1 unison = 4 RUSH; solo adds 1 + 0 = 1 RUSH
  {
    const st = mkState();
    st.raid.adv1 = '';
    st.raid.adv2 = '';
    st.exLoop.timeline.steps = 3;
    st.exLoop.timeline.initRush = 0;
    st.exLoop.timeline.initPositions = [1, 1, 1, 5, 10];
    st.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    const tl = simulateTimeline(dbIndex, st.teams[0], st.exLoop, evaluateDamage(dbIndex, st), st.raid);
    assert.equal(tl.steps[0].unisonRushGain, 1, '3-member unison adds +1 unison RUSH');
    assert.equal(tl.steps[0].rushAfter, 4, '3 normals (+3) + unison (+1) = 4 RUSH');
    assert.equal(tl.steps[1].unisonRushGain, 0, 'Solo action adds 0 unison RUSH');
    assert.equal(tl.steps[1].rushAfter - tl.steps[1].rushBefore, 1, 'Solo normal attack adds strictly +1 RUSH');
  }

  // 2. Total War 0-RUSH (`adv1='光'`, `raidAdvRushOnly=true`):
  //    (a) Non-adv leader (slot 0 梨緒 雷/人間) + adv ally (slot 1 ルヴィネ 光/神族) -> slot 1 normal (+1), unison (+0)!
  //    (b) Adv leader (slot 1 ルヴィネ 光/神族) + non-adv allies (slot 0 梨緒, slot 2 ウィステリア) -> slot 1 normal (+1) + unison (+1) = 2!
  {
    const stNonAdvLead = mkState();
    stNonAdvLead.raid.adv1 = '光';
    stNonAdvLead.exLoop.timeline.raidAdvRushOnly = true;
    stNonAdvLead.exLoop.timeline.steps = 2;
    stNonAdvLead.exLoop.timeline.initRush = 0;
    stNonAdvLead.exLoop.timeline.initPositions = [1, 1, 1, 10, 10];
    stNonAdvLead.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    stNonAdvLead.exLoop.timeline.stepOverrides = { 1: { leader: 0 } };
    const tlNonAdvLead = simulateTimeline(dbIndex, stNonAdvLead.teams[0], stNonAdvLead.exLoop, evaluateDamage(dbIndex, stNonAdvLead), stNonAdvLead.raid);
    assert.equal(tlNonAdvLead.steps[0].leaderIdx, 0);
    assert.equal(tlNonAdvLead.steps[0].unisonRushGain, 0, 'Non-advantage leader -> unison RUSH is 0 even when ally is 光');
    assert.equal(tlNonAdvLead.steps[0].rushAfter, 1, 'Only 光 ally normal (+1) counts; unison (+0) does not count');

    const stAdvLead = mkState();
    stAdvLead.raid.adv1 = '光';
    stAdvLead.exLoop.timeline.raidAdvRushOnly = true;
    stAdvLead.exLoop.timeline.steps = 2;
    stAdvLead.exLoop.timeline.initRush = 0;
    stAdvLead.exLoop.timeline.initPositions = [1, 1, 1, 10, 10];
    stAdvLead.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    stAdvLead.exLoop.timeline.stepOverrides = { 1: { leader: 1 } };
    const tlAdvLead = simulateTimeline(dbIndex, stAdvLead.teams[0], stAdvLead.exLoop, evaluateDamage(dbIndex, stAdvLead), stAdvLead.raid);
    assert.equal(tlAdvLead.steps[0].leaderIdx, 1);
    assert.equal(tlAdvLead.steps[0].unisonRushGain, 1, 'Advantage 光 leader -> unison RUSH is +1 even with non-adv allies');
    assert.equal(tlAdvLead.steps[0].rushAfter, 2, '光 leader normal (+1) + unison (+1) = 2 RUSH');
  }

  // 3. Leader with ONLY sub-attribute 光 or God attribute 神 still gets 0 unison RUSH under 0-RUSH!
  {
    const stSubGodLead = mkState();
    stSubGodLead.raid.adv1 = '光';
    stSubGodLead.raid.subAttr = ['光', '', '', '', ''];
    stSubGodLead.skillSpecial.subAttrManual = ['光', '', '', '', ''];
    stSubGodLead.skillSpecial.godManual = ['', '', '神', '', ''];
    stSubGodLead.exLoop.timeline.raidAdvRushOnly = true;
    stSubGodLead.exLoop.timeline.steps = 2;
    stSubGodLead.exLoop.timeline.initRush = 0;
    stSubGodLead.exLoop.timeline.initPositions = [1, 1, 1, 10, 10];
    stSubGodLead.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];

    // Leader = slot 0 (subAttr 光)
    stSubGodLead.exLoop.timeline.stepOverrides = { 1: { leader: 0 } };
    const tlSubLead = simulateTimeline(dbIndex, stSubGodLead.teams[0], stSubGodLead.exLoop, evaluateDamage(dbIndex, stSubGodLead), stSubGodLead.raid);
    assert.equal(tlSubLead.steps[0].unisonRushGain, 0, 'Leader with only sub-attribute 光 does NOT count unison RUSH');
    assert.equal(tlSubLead.steps[0].rushAfter, 1, 'Only main-attr 光 ally normal (+1) counts');

    // Leader = slot 2 (God 神)
    stSubGodLead.exLoop.timeline.stepOverrides = { 1: { leader: 2 } };
    const tlGodLead = simulateTimeline(dbIndex, stSubGodLead.teams[0], stSubGodLead.exLoop, evaluateDamage(dbIndex, stSubGodLead), stSubGodLead.raid);
    assert.equal(tlGodLead.steps[0].unisonRushGain, 0, 'Leader with only God attribute 神 does NOT count unison RUSH');
    assert.equal(tlGodLead.steps[0].rushAfter, 1, 'Only main-attr 光 ally normal (+1) counts');
  }

  // 4. All-charge, Unison wait command, and 2-member 1-attack+1-charge do NOT grant unison RUSH;
  //    Unison +1 RUSH crossing a 10-multiple feeds rush_per_10 awake gauge (Sasha 新春ゲージ)!
  {
    const stNoUni = mkState();
    stNoUni.raid.adv1 = '';
    stNoUni.exLoop.timeline.steps = 2;
    stNoUni.exLoop.timeline.initRush = 0;
    stNoUni.exLoop.timeline.initPositions = [1, 1, 10, 10, 10];
    stNoUni.exLoop.timeline.defaultActions = ['蓄力', '蓄力', '普攻', '普攻', '普攻'];
    const tlAllChg = simulateTimeline(dbIndex, stNoUni.teams[0], stNoUni.exLoop, evaluateDamage(dbIndex, stNoUni), stNoUni.raid);
    assert.equal(tlAllChg.steps[0].unisonRushGain, 0, 'All-charge step adds 0 unison RUSH');
    assert.equal(tlAllChg.steps[0].rushAfter, 0);

    stNoUni.exLoop.timeline.defaultActions = ['普攻', '蓄力', '普攻', '普攻', '普攻'];
    const tlOneChg = simulateTimeline(dbIndex, stNoUni.teams[0], stNoUni.exLoop, evaluateDamage(dbIndex, stNoUni), stNoUni.raid);
    assert.equal(tlOneChg.steps[0].unisonRushGain, 0, '2 arrived with 1 charge + 1 attack (attackers < 2) adds 0 unison RUSH');
    assert.equal(tlOneChg.steps[0].rushAfter, 1);

    stNoUni.exLoop.timeline.defaultActions = ['Unison', '普攻', '普攻', '普攻', '普攻'];
    const tlWait = simulateTimeline(dbIndex, stNoUni.teams[0], stNoUni.exLoop, evaluateDamage(dbIndex, stNoUni), stNoUni.raid);
    assert.equal(tlWait.steps[0].isUnisonWaitStep, true);
    assert.equal(tlWait.steps[0].unisonRushGain, 0, 'Unison wait command adds 0 unison RUSH');
    assert.equal(tlWait.steps[0].rushAfter, 0);

    // Unison +1 RUSH pushing 7 -> 10 (2 normals + 1 unison = +3) increments Sasha rush_per_10 gauge!
    const stTen = mkState();
    stTen.raid.adv1 = '';
    stTen.exLoop.timeline.steps = 2;
    stTen.exLoop.timeline.initRush = 7;
    stTen.exLoop.timeline.initPositions = [1, 1, 10, 10, 10];
    stTen.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    const tlTen = simulateTimeline(dbIndex, stTen.teams[0], stTen.exLoop, evaluateDamage(dbIndex, stTen), stTen.raid);
    assert.equal(tlTen.steps[0].rushAfter, 10, '7 + 2 normals + 1 unison = 10 RUSH');
    assert.equal(tlTen.steps[0].uniqueStateAfter[3].gauge, 1, 'Unison +1 RUSH crossing 10 charges Sasha 新春ゲージ +1');
  }
});

test('Mark & enhanced-variant audit (マハムート 帯電, リーエン 炎>=4, アナ/サチ 目标+左右1, ナターシャ EX2强化, ラファエロ 百合, リィベル 魔障) & Sister gauge/triggers', () => {
  const mkParty = (cards, defActs, sister1 = '', sister2 = '') => {
    const st = createDefaultState(dbIndex);
    st.teams[0].members.forEach((m, i) => {
      if (cards[i]) {
        m.char = cards[i][0];
        m.face = cards[i][1];
        m.tier = 'C3';
      } else {
        m.char = '';
        m.face = '';
      }
    });
    st.teams[0].sister1 = sister1;
    st.teams[0].sister2 = sister2;
    st.skillRecords = [];
    st.damage.enemyCount = 5;
    st.damage.target = '敌1';
    st.damage.targetNotes = '';
    st.damage.slots.forEach((ds) => {
      ds.rush = 0;
      ds.skill = 'EX2';
    });
    st.exLoop.timeStopReady = false;
    st.exLoop.timeline.steps = 6;
    st.exLoop.timeline.initExOverride = 400;
    st.exLoop.timeline.sisterInitGauge = 100;
    st.exLoop.timeline.sisterActiveMode = 'auto';
    st.exLoop.timeline.initPositions = cards.map(() => 1);
    st.exLoop.timeline.defaultActions = [...defActs, '普攻', '普攻', '普攻', '普攻', '普攻'].slice(0, 5);
    return st;
  };

  // 1. マハムート「降誕の聖夜竜」: EX2（强化）/EX2+（强化） trigger 帯電 (+20%) even with targetNotes='',
  //    while base EX2/EX2+ require targetNotes >= 23 (and accept numeric string '23')
  {
    const stEnh = mkParty([['マハムート', '降誕の聖夜竜']], ['EX2（强化）'], '煌嶺');
    stEnh.damage.targetNotes = '';
    stEnh.skillRecords = [{ char: 'マハムート', face: '降誕の聖夜竜', skill: 'EX2（强化）', uses: 1, overrides: {} }];
    const dmgEnhManual = evaluateDamage(dbIndex, stEnh);
    assert.equal(dmgEnhManual.enemyMarkTotals[0], 20, 'Enhanced EX2（强化） applies +20% 帯電 even when targetNotes is blank');

    const tlEnh = simulateTimeline(dbIndex, stEnh.teams[0], stEnh.exLoop, dmgEnhManual, stEnh.raid);
    assert.equal(tlEnh.steps[0].sisterEvents.some((e) => e.name === '煌嶺'), true, 'Enhanced EX2（强化） triggers Debuff Sister without targetNotes');
    const liveEnh = evaluateTimelineDamage(dbIndex, stEnh, tlEnh, 1);
    assert.equal(liveEnh.enemyMarkTotals[0], 20, 'Enhanced EX2（强化） applies +20% 帯電 in live timeline');

    const synEnh = buildSyncedSkillRecords(dbIndex, tlEnh, stEnh.skillRecords, 30, 1, stEnh.damage);
    const stEnhSync = structuredClone(stEnh);
    stEnhSync.skillRecords = synEnh.records;
    assert.equal(evaluateDamage(dbIndex, stEnhSync).enemyMarkTotals[0], 20, 'Synced EX2（强化） preserves +20% 帯電');

    // Base EX2+ with blank targetNotes must NOT apply 帯電 (even when RUSH >= 120 enables slot 1),
    // and numeric string '23' must enable it.
    const stBase = mkParty([['マハムート', '降誕の聖夜竜']], ['EX2'], '煌嶺');
    stBase.damage.targetNotes = '';
    stBase.damage.slots[0].rush = 150;
    stBase.skillRecords = [{ char: 'マハムート', face: '降誕の聖夜竜', skill: 'EX2+', uses: 1, overrides: {} }];
    assert.equal(evaluateDamage(dbIndex, stBase).enemyMarkTotals[0], 0, 'Base EX2+ with blank targetNotes gives 0% 帯電');
    stBase.damage.targetNotes = '23';
    assert.equal(evaluateDamage(dbIndex, stBase).enemyMarkTotals[0], 20, 'Base EX2+ with string targetNotes="23" gives +20% 帯電');
  }

  // 2. リーエン「皇妃に仕える剣」EX2: requires 炎 >= 4
  {
    const fire3 = [
      ['リーエン', '皇妃に仕える剣'],
      ['アナ《煌炎》', '煌炎の超天使'],
      ['フィオナ', '流星の姫君'],
    ];
    const st3 = mkParty(fire3, ['EX2', '普攻', '普攻'], '煌嶺');
    st3.skillRecords = [{ char: 'リーエン', face: '皇妃に仕える剣', skill: 'EX2', uses: 1, overrides: {} }];
    assert.equal(evaluateDamage(dbIndex, st3).enemyMarkTotals[0], 0, 'リーエン EX2 with only 2 Fire allies gives 0% 標的');
    const tl3 = simulateTimeline(dbIndex, st3.teams[0], st3.exLoop, evaluateDamage(dbIndex, st3), st3.raid);
    assert.equal(tl3.steps[0].sisterEvents.some((e) => e.name === '煌嶺'), false, 'リーエン EX2 <4 Fire does not trigger Debuff Sister');

    const fireCards = dbIndex.db.cards.filter((c) => !c.isSister && c.attribute === '炎' && c.name !== 'リーエン').slice(0, 3);
    const fire4 = [['リーエン', '皇妃に仕える剣'], ...fireCards.map((c) => [c.name, c.title])];
    const st4 = mkParty(fire4, ['EX2', '普攻', '普攻', '普攻'], '煌嶺');
    st4.skillRecords = [{ char: 'リーエン', face: '皇妃に仕える剣', skill: 'EX2', uses: 1, overrides: {} }];
    assert.equal(evaluateDamage(dbIndex, st4).enemyMarkTotals[0], 50, 'リーエン EX2 with 4 Fire allies gives +50% 標的');
    const tl4 = simulateTimeline(dbIndex, st4.teams[0], st4.exLoop, evaluateDamage(dbIndex, st4), st4.raid);
    assert.equal(tl4.steps[0].sisterEvents.some((e) => e.name === '煌嶺'), true, 'リーエン EX2 with 4 Fire allies triggers Debuff Sister');
  }

  // 3. アナ《煌炎》(融解) & サチ《運命》(聖痕): mark range is 目标+左右1 (NOT all 5 enemies),
  //    and アナ《煌炎》 EX2+ crit-dmg ref clamps to enemyCount=1 instead of hardcoded 5
  {
    const stAna = mkParty([['アナ《煌炎》', '煌炎の超天使']], ['EX2']);
    stAna.damage.enemyCount = 5;
    stAna.damage.target = '敌1';
    stAna.skillRecords = [{ char: 'アナ《煌炎》', face: '煌炎の超天使', skill: 'EX2', uses: 1, overrides: {} }];
    const dmgAna5 = evaluateDamage(dbIndex, stAna);
    assert.ok(dmgAna5.enemyMarkTotals[0] > 0 && dmgAna5.enemyMarkTotals[1] > 0, 'アナ《煌炎》 融解 hits target 敌1 and neighbor 敌2');
    assert.equal(dmgAna5.enemyMarkTotals[2], 0, 'アナ《煌炎》 融解 does NOT hit 敌3 (目标+左右1)');
    assert.equal(dmgAna5.enemyMarkTotals[4], 0, 'アナ《煌炎》 融解 does NOT hit 敌5');

    stAna.damage.enemyCount = 1;
    stAna.skillRecords = [{ char: 'アナ《煌炎》', face: '煌炎の超天使', skill: 'EX2+', uses: 1, overrides: {} }];
    const dmgAna1 = evaluateDamage(dbIndex, stAna);
    const critSlot = dmgAna1.evaluatedRecords[0].slots.find((s) => s.type === '暴伤');
    assert.equal(critSlot.refUsed, 1, 'アナ《煌炎》 EX2+ 融解 crit-dmg ref clamps to 1 when enemyCount=1');

    const stSachi = mkParty([['サチ《運命》', '最幸の真魔法少女']], ['EX2']);
    stSachi.damage.enemyCount = 5;
    stSachi.damage.target = '敌1';
    stSachi.skillRecords = [{ char: 'サチ《運命》', face: '最幸の真魔法少女', skill: 'EX2', uses: 1, overrides: {} }];
    const dmgSachi = evaluateDamage(dbIndex, stSachi);
    assert.ok(dmgSachi.enemyMarkTotals[0] > 0 && dmgSachi.enemyMarkTotals[1] > 0, 'サチ《運命》 聖痕 hits 敌1 & 敌2');
    assert.equal(dmgSachi.enemyMarkTotals[2], 0, 'サチ《運命》 聖痕 does NOT hit 敌3');
  }

  // 4. ナターシャ「シーエージェント」: EX2（强化） gives 60% vuln directly; base EX2 upgrades 40%->60% when 帯電 enemies >= 4
  {
    // Note: ナターシャ EX2 vuln is 敌全体 (40% base, 60% when 帯電 enemies >= 4)
    const stNatEnh = mkParty([['ナターシャ', 'シーエージェント']], ['EX2（强化）']);
    stNatEnh.skillRecords = [{ char: 'ナターシャ', face: 'シーエージェント', skill: 'EX2（强化）', uses: 1, overrides: {} }];
    const dmgNatEnh = evaluateDamage(dbIndex, stNatEnh);
    assert.equal(dmgNatEnh.evaluatedRecords[0].slots[0].contrib, 60, 'ナターシャ EX2（强化） applies 60% vuln directly');

    // Only 1 single-target 帯電 enemy -> ナターシャ base EX2 stays at 40%
    const stNat1 = mkParty(
      [
        ['マハムート', '降誕の聖夜竜'],
        ['ナターシャ', 'シーエージェント'],
      ],
      ['EX2（强化）', 'EX2']
    );
    stNat1.damage.enemyCount = 5;
    const tlNat1 = simulateTimeline(dbIndex, stNat1.teams[0], stNat1.exLoop, evaluateDamage(dbIndex, stNat1), stNat1.raid);
    const liveNat1 = evaluateTimelineDamage(dbIndex, stNat1, tlNat1, 1);
    const natEntry1 = liveNat1.timelineEval.buffEntries.find((b) => b.skillKey === 'ナターシャ|シーエージェント|EX2');
    assert.equal(natEntry1?.liveContrib, 40, 'With only 1 single-target 帯電 enemy, ナターシャ base EX2 stays at 40%');

    // Step 1: ナターシャ EX1 (3 帯電 20CT) -> Step 2 (+5CT): ナターシャ EX1 (+3 -> 5 帯電 capped at enemyCount=5) -> Step 3 (+5CT): base EX2 upgrades to 60%!
    const stNat4 = mkParty([['ナターシャ', 'シーエージェント']], ['EX1']);
    stNat4.damage.enemyCount = 5;
    stNat4.exLoop.timeStopReady = true;
    stNat4.exLoop.timeline.steps = 3;
    stNat4.exLoop.timeline.initExOverride = 400;
    stNat4.exLoop.timeline.stepOverrides = {
      1: { actions: { 0: 'EX1' } },
      2: { actions: { 0: 'EX1' } },
      3: { actions: { 0: 'EX2' } },
    };
    const tlNat4 = simulateTimeline(dbIndex, stNat4.teams[0], stNat4.exLoop, evaluateDamage(dbIndex, stNat4), stNat4.raid);
    const liveNat4 = evaluateTimelineDamage(dbIndex, stNat4, tlNat4, 3);
    const natEntry4 = liveNat4.timelineEval.buffEntries.find((b) => b.skillKey === 'ナターシャ|シーエージェント|EX2');
    assert.equal(natEntry4?.liveContrib, 60, 'With >=4 active 帯電 enemies, ナターシャ base EX2 auto-upgrades to 60%');
    const synNat4 = buildSyncedSkillRecords(dbIndex, tlNat4, [], 30, 3, stNat4.damage);
    const stNat4Sync = structuredClone(stNat4);
    stNat4Sync.skillRecords = synNat4.records;
    const natSyncRec = evaluateDamage(dbIndex, stNat4Sync).evaluatedRecords.find((r) => r.char === 'ナターシャ' && r.skill === 'EX2');
    assert.equal(natSyncRec?.slots?.[0]?.contrib, 60, 'Synced manual ナターシャ EX2 preserves 60% vuln when 帯電>=4');
  }

  // 5. ラファエロ「カリスマ藝術家」: EX1 does NOT inject bogus team-wide +30%/+45% mark;
  //    base EX2/EX2+ scales own skill rate (600->630/660, 750->795/855); EX2+（强化） grants 1CT weakness
  {
    const stRaf = mkParty(
      [
        ['ラファエロ', 'カリスマ藝術家'],
        ['ヴィーナス', '祝祭のフィクサー'],
      ],
      ['EX1', '普攻']
    );
    stRaf.damage.slots.forEach((ds) => { ds.element = '通常'; });
    stRaf.exLoop.timeline.steps = 3;
    stRaf.exLoop.timeline.initPositions = [1, 1];
    stRaf.exLoop.timeline.stepOverrides = {
      1: { actions: { 0: 'EX1', 1: '普攻' } },
      2: { actions: { 0: 'EX2+（强化）', 1: '普攻' } },
    };
    const tlRaf = simulateTimeline(dbIndex, stRaf.teams[0], stRaf.exLoop, evaluateDamage(dbIndex, stRaf), stRaf.raid);
    const liveStep1 = evaluateTimelineDamage(dbIndex, stRaf, tlRaf, 1);
    assert.equal(liveStep1.enemyMarkTotals[0], 0, 'ラファエロ EX1 must NOT inject bogus team-wide independent markPct');

    const stRafManual = mkParty([['ラファエロ', 'カリスマ藝術家']], ['EX2+（强化）']);
    stRafManual.damage.slots[0].element = '通常';
    stRafManual.damage.slots[0].skill = 'EX2+（强化）';
    stRafManual.skillRecords = [{ char: 'ラファエロ', face: 'カリスマ藝術家', skill: 'EX2+（强化）', uses: 1, overrides: {} }];
    const dmgRafEnh = evaluateDamage(dbIndex, stRafManual);
    assert.equal(dmgRafEnh.charResults[0].skillTotalRate, 855, 'ラファエロ EX2+（强化） skill rate is 855%');
    assert.ok(dmgRafEnh.charResults[0].elemPct >= 150, 'ラファエロ EX2+（强化） grants weakness (elemPct >= 150% even in 通常 mode)');
  }

  // 6. リィベル「深淵書庫の管理者」EX1: self 50% CT shorten when 魔障 enemies >= 5
  {
    const stLib = mkParty([['リィベル', '深淵書庫の管理者']], ['EX1']);
    stLib.damage.enemyCount = 5;
    stLib.exLoop.timeline.steps = 3;
    stLib.exLoop.timeline.stepOverrides = {
      1: { actions: { 0: 'EX2' } },
      2: { actions: { 0: 'EX1' } },
    };
    const tlLib = simulateTimeline(dbIndex, stLib.teams[0], stLib.exLoop, evaluateDamage(dbIndex, stLib), stLib.raid);
    const step2Act = tlLib.steps[1].actions[0];
    assert.ok(
      step2Act.returnCt < tlLib.steps[0].actions[0].returnCt || (step2Act.notesEvents || []).some((e) => e.includes('魔障') || e.includes('CT')),
      'リィベル EX1 applies self 50% CT shorten when 5 enemies have 魔障'
    );
  }

  // 7. Sister triggers & gauge rounding: ルルカ【Xmas】 (ex2_used) & ルヴィネ (ex_cross_300_down),
  //    plus 199.5/200 & 249.5/250 never display false 100%
  {
    const stSis = mkParty(
      [
        ['マハムート', '降誕の聖夜竜'],
        ['ヴィーナス', '祝祭のフィクサー'],
      ],
      ['EX2', 'EX1'],
      'ルルカ【Xmas】',
      'ルヴィネ'
    );
    stSis.exLoop.timeline.initExOverride = 350;
    stSis.exLoop.timeline.sisterInitGauge = 100;
    const tlSis = simulateTimeline(dbIndex, stSis.teams[0], stSis.exLoop, evaluateDamage(dbIndex, stSis), stSis.raid);
    assert.equal(tlSis.steps[0].sisterEvents.some((e) => e.name === 'ルルカ【Xmas】'), true, 'ルルカ【Xmas】 triggers on EX2 when full');
    assert.equal(tlSis.steps[0].sisterEvents.some((e) => e.name === 'ルヴィネ'), true, 'ルヴィネ triggers when EX crosses >=300 to <=299');

    // Exact 199.5 / 200 (init 20%=40 + 10*15.5 + 1*4.5 = 199.5): must display pct=99 (isFull=false), NOT false 100%!
    const stHalf = mkParty(
      [
        ['マハムート', '降誕の聖夜竜'],
        ['ヴィーナス', '祝祭のフィクサー'],
      ],
      ['EX1', 'EX1'],
      'ルルカ【Xmas】',
      'ルヴィネ'
    );
    stHalf.exLoop.timeline.steps = 5;
    stHalf.exLoop.timeline.sisterInitGauge = 20;
    stHalf.exLoop.timeline.initPositions = [1, 1];
    // Step 1: 2 actors × (15.5+15.5) + 4.5 = 66.5 -> 106.5; Step 2: +66.5 -> 173; check no step shows pct=100 when val < max
    const tlHalf = simulateTimeline(dbIndex, stHalf.teams[0], stHalf.exLoop, evaluateDamage(dbIndex, stHalf), stHalf.raid);
    for (const s of tlHalf.steps) {
      for (const gi of s.sisterGaugeInfo) {
        if (!gi) continue;
        if (gi.val < gi.max) {
          assert.ok(gi.pct <= 99 && gi.isFull === false, `Unfilled Sister gauge ${gi.val}/${gi.max} must not show 100% (got ${gi.pct}%)`);
        }
      }
    }
  }
});

test('v3.2.3 Sister ヴィーナス【Xmas】 (passive + unison_arrive crit dmg parity) & empty-party summary', () => {
  const sis = dbIndex.sisterByName.get('ヴィーナス【Xmas】');
  assert.ok(sis, 'Sister ヴィーナス【Xmas】 exists in database');
  assert.equal(sis.attribute, '雷');
  assert.equal(sis.race, '神族');
  assert.equal(sis.nameZh, '维纳斯【Xmas】');

  // 1. Base ATK% parsing: +20% all +5% 神族|雷
  const baseAtkSpec = parseSisterBaseAtkSpec(sis);
  assert.equal(baseAtkSpec.globalPct, 20, 'Global base ATK +20%');
  assert.equal(baseAtkSpec.extra?.kind, 'cond_flat', 'Conditional base ATK kind is cond_flat');
  assert.equal(baseAtkSpec.extra?.value, 5, 'Conditional base ATK +5%');
  assert.ok(baseAtkSpec.extra?.tags.includes('神族') && baseAtkSpec.extra?.tags.includes('雷'), 'Conditional tags include 神族 & 雷');

  // 2. Loop trigger spec: unison_arrive (excludes Unison command wait)
  const loopSpec = parseSisterLoopSpec(sis);
  assert.equal(loopSpec.triggerKind, 'unison_arrive', 'Trigger classified as unison_arrive');
  assert.equal(loopSpec.chargeSpeed.maxGauge, 200, 'Default charge gauge 200 when Wiki speed blank');

  const mkTeam = (pairs, acts) => {
    const s = createDefaultState();
    s.teams[0].autoBaseStats = true;
    s.teams[0].useStandardEquip = true;
    s.teams[0].sister1 = 'ヴィーナス【Xmas】';
    s.teams[0].sister2 = '';
    pairs.forEach(([ch, fc], idx) => {
      s.teams[0].members[idx] = { char: ch, face: fc, tier: 'C3', atk: 5000, hp: 20000 };
    });
    s.exLoop.timeline.steps = 6;
    s.exLoop.timeline.initPositions = pairs.map((_, idx) => (idx < 3 ? 1 : 10));
    s.exLoop.timeline.defaultActions = [0, 1, 2, 3, 4].map((i) => acts[i] || '普攻');
    s.exLoop.timeline.initExOverride = 200;
    s.exLoop.timeline.sisterInitGauge = 100;
    return s;
  };

  // 3. Team skill passive: ATK+150%, elem+20% for 神族|雷; stun+15% gated on 神族|雷 >= 5
  const full5 = mkTeam(
    [
      ['ヴィーナス', '祝祭のフィクサー'], // 雷/神族
      ['マハムート', '降誕の聖夜竜'], // 雷/魔族
      ['ヴィーナス《神光》', 'ノヴァゴッデス'], // 光/神族
      ['ルヴィネ', '新たなる女神の器'], // 光/神族
      ['梨緒', '霹靂の射手'], // 雷/人間 (雷 matches 神族|雷)
    ],
    ['普攻', '普攻', '普攻', '普攻', '普攻']
  );
  const dmg5 = evaluateDamage(dbIndex, full5);
  assert.ok(dmg5.charResults[0].skillAtkBuff >= 150, '神族/雷 gets ATK+150%');
  assert.equal(dmg5.charResults[0].elemBuff, 20, '神族/雷 gets elem+20%');
  assert.equal(dmg5.charResults[0].stunBuff, 15, '5 神族/雷 party unlocks stun+15%');

  const partial4 = mkTeam(
    [
      ['ヴィーナス', '祝祭のフィクサー'], // 雷/神族
      ['マハムート', '降誕の聖夜竜'], // 雷/魔族
      ['ヴィーナス《神光》', 'ノヴァゴッデス'], // 光/神族
      ['ルヴィネ', '新たなる女神の器'], // 光/神族
      ['リア', 'トロピカルミエル'], // 光/人間 (neither 雷 nor 神族)
    ],
    ['普攻', '普攻', '普攻', '普攻', '普攻']
  );
  // Zero out over-enchants so stun bonus comes purely from Sister passive
  for (const sl of partial4.teams[0].members) {
    sl.overEnchant = { type: '无', val: 0 };
  }
  const dmg4 = evaluateDamage(dbIndex, partial4);
  assert.equal(dmg4.charResults[0].stunBuff, 0, '4 神族/雷 party does NOT unlock stun+15%');
  assert.equal(dmg4.charResults[4].skillAtkBuff, 0, 'Non-神族/non-雷 slot does NOT get ATK+150%');

  // 4. Active skill: natural 3-unit unison arrival triggers ヴィーナス【Xmas】 (+3*5% = +15% crit dmg -> critPct 165% ONLY to unison slots 0,1,2)
  for (const sl of full5.teams[0].members) {
    sl.overEnchant = { type: '无', val: 0 };
  }
  const tlNat = simulateTimeline(dbIndex, full5.teams[0], full5.exLoop, evaluateDamage(dbIndex, full5), full5.raid);
  assert.equal(tlNat.steps[0].sisterEvents.some((e) => e.name === 'ヴィーナス【Xmas】'), true, 'Triggers on natural 3-unit unison arrival');
  full5.damage.mode = 'timeline';
  const tlDmg = evaluateTimelineDamage(dbIndex, full5, tlNat, 1);
  assert.equal(tlDmg.charResults[0].critPct, 165, 'Unison participant slot 0 gets 150+3×5%=165% critPct');
  assert.equal(tlDmg.charResults[1].critPct, 165, 'Unison participant slot 1 gets 150+3×5%=165% critPct');
  assert.equal(tlDmg.charResults[2].critPct, 165, 'Unison participant slot 2 gets 150+3×5%=165% critPct');
  assert.equal(tlDmg.charResults[3].critPct, 150, 'Non-unison slot 3 stays at base 150% critPct');
  assert.equal(tlDmg.charResults[4].critPct, 150, 'Non-unison slot 4 stays at base 150% critPct');

  // 5. Sync to manual skill records preserves exact unison targets & 3×5%=15% crit dmg even when manual unison checkboxes are off
  const syncRes = buildSyncedSkillRecords(dbIndex, tlNat, [], 30, 1, full5.damage);
  const syncedXmas = syncRes.records.find((r) => r.char === 'シスター' && r.face === 'ヴィーナス【Xmas】' && r.skill === 'アクティブ');
  assert.ok(syncedXmas, 'Synced manual skill record created for ヴィーナス【Xmas】');
  assert.equal(syncedXmas.overrides?.[1]?.ref, 3, 'Synced ref records 3 unison participants');
  assert.equal(syncedXmas._syncMeta?.kind, 'sister_target_slots', 'Synced record carries sister_target_slots metadata');

  const manualState = structuredClone(full5);
  manualState.damage.mode = 'manual';
  manualState.skillRecords = syncRes.records;
  // Turn OFF manual unison participation checkboxes to verify synced targets stay accurate!
  manualState.damage.slots.forEach((ds) => { ds.unison = '无'; });
  const manSyncedDmg = evaluateDamage(dbIndex, manualState);
  assert.equal(manSyncedDmg.charResults[0].critPct, 165, 'Manual synced slot 0 keeps 165% critPct');
  assert.equal(manSyncedDmg.charResults[2].critPct, 165, 'Manual synced slot 2 keeps 165% critPct');
  assert.equal(manSyncedDmg.charResults[3].critPct, 150, 'Manual synced non-participant slot 3 stays 150% critPct');

  // 6. Unison command wait does NOT trigger ヴィーナス【Xmas】 (ユニゾンコマンドは除く)
  const cmdWait = mkTeam(
    [
      ['ヴィーナス', '祝祭のフィクサー'],
      ['マハムート', '降誕の聖夜竜'],
    ],
    ['普攻', '普攻']
  );
  cmdWait.exLoop.timeline.initPositions = [1, 3];
  cmdWait.exLoop.timeline.stepOverrides = { '1:0': 'Unison' };
  const tlWait = simulateTimeline(dbIndex, cmdWait.teams[0], cmdWait.exLoop, evaluateDamage(dbIndex, cmdWait), cmdWait.raid);
  assert.equal(tlWait.steps[0].sisterEvents.some((e) => e.name === 'ヴィーナス【Xmas】'), false, 'Does not fire on Unison command wait step');
  assert.equal(tlWait.steps[1].sisterEvents.some((e) => e.name === 'ヴィーナス【Xmas】'), false, 'Does not fire on Unison-wait-formed arrival step');

  // 7. Empty-party simulateTimeline summary has defined numeric totalSteps / finalRush / finalStarCrystalEx
  const emptySt = createDefaultState();
  const emptyTl = simulateTimeline(dbIndex, emptySt.teams[0], emptySt.exLoop, evaluateDamage(dbIndex, emptySt), emptySt.raid);
  assert.equal(emptyTl.summary.totalSteps, 0);
  assert.equal(emptyTl.summary.finalRush, 0);
  assert.equal(emptyTl.summary.finalStarCrystalEx, 0);
});

test('v3.2.6 full skill & unique-ability audit fixes (Light Libelle subAttr pull/CT/OverRush/rushDouble, enemy CT delays, additive CT shorten & highest_atk, counter-only pulls)', () => {
  // 1. Light Libelle (リィベル|書を照らす光) EX1 pulls BOTH 光 allies AND same-subAttr allies (3x 闇 魔族 -> self 闇 subAttr)
  {
    const s = createDefaultState();
    const darkDemons = db.cards.filter((c) => !c.isSister && c.attribute === '闇' && String(c.race).includes('魔族')).slice(0, 3);
    assert.equal(darkDemons.length, 3);
    s.teams[0].members[0] = { char: 'リィベル', face: '書を照らす光', tier: 'C3', atk: 5000, hp: 20000 }; // 光/魔族
    s.teams[0].members[1] = { char: 'ヴィーナス', face: 'ハローフィクサー', tier: 'C3', atk: 5000, hp: 20000 }; // 光/人間
    darkDemons.forEach((c, idx) => {
      s.teams[0].members[2 + idx] = { char: c.name, face: c.title, tier: 'C3', atk: 5000, hp: 20000 }; // 闇/魔族
    });
    s.exLoop.timeline.steps = 3;
    s.exLoop.timeline.initExOverride = 300;
    s.exLoop.timeline.initPositions = [1, 10, 10, 10, 10];
    s.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
    const tl = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
    const st0 = tl.steps[0];
    assert.equal(st0.subAttrAfter[0], '闇', 'Light Libelle EX1 grants self 闇 subAttr with 3x 闇 魔族');
    assert.deepEqual(st0.posAfter.slice(1), [4, 4, 4, 4], 'Light Libelle EX1 pulls BOTH 光 (slot 1) AND 闇 subAttr-matched (slots 2..4) allies by 5');

    // Light Libelle 竜灯状態 enter_rush_double filter must include 光 AND includeSelfSubAttr=true
    const libCard = dbIndex.cardByKey.get('リィベル|書を照らす光');
    const libSpec = parseUniqueStateSpec(libCard, db.skills.filter((sk) => sk.cardKey === libCard.key));
    const rdEf = libSpec.onEnterEffects.find((e) => e.kind === 'enter_rush_double');
    assert.ok(rdEf, 'Light Libelle has enter_rush_double');
    assert.deepEqual(rdEf.filter, ['光'], 'enter_rush_double filter explicitly includes 光');
    assert.equal(rdEf.includeSelfSubAttr, true, 'enter_rush_double includes self subAttr');

    // Light Libelle オーバーラッシュ applies only to 光/@SUBATTR (NOT unrelated attributes like 炎!)
    const sOr = createDefaultState();
    sOr.teams[0].members[0] = { char: 'リィベル', face: '書を照らす光', tier: 'C3', atk: 5000, hp: 20000 };
    sOr.teams[0].members[1] = { char: 'ヴィーナス', face: 'ハローフィクサー', tier: 'C3', atk: 5000, hp: 20000 }; // 光
    sOr.teams[0].members[2] = { char: 'アナ', face: '賀正ウェルカム', tier: 'C3', atk: 5000, hp: 20000 }; // 炎
    sOr.skillRecords = [{ char: 'リィベル', face: '書を照らす光', skill: 'オーバーラッシュ', uses: 1, target: '自动', overrides: { 1: { ref: 200 } } }];
    const dmgOr = evaluateDamage(dbIndex, sOr);
    assert.equal(dmgOr.charResults[1].jSidePct, 120, '光 ally receives OverRush +20% independent mult');
    assert.equal(dmgOr.charResults[2].jSidePct, 100, 'Non-光/non-subAttr 炎 ally does NOT receive OverRush');
  }

  // 2. Enemy CT delays (セーラ/ナミエル/コハルコ EX1) must NOT delay allies
  for (const [ch, fc] of [
    ['セーラ', 'おちゃめな副会長'],
    ['ナミエル', 'クール＆クリーン'],
    ['コハルコ', '正義のハッカー'],
  ]) {
    const sk = dbIndex.skillByKey.get(`${ch}|${fc}|EX1`);
    assert.equal(sk.loop.ctMods.length, 0, `${sk.key} enemy CT delay must not be parsed as ally CT delay`);
  }

  // 3. Additive "さらに" CT shorten & ルリエル|加護の角笛 EX1 highest_atk single-target
  {
    const s = createDefaultState();
    s.teams[0].autoBaseStats = false;
    s.teams[0].members[0] = { char: 'ルリエル', face: '加護の角笛', tier: 'C3', atk: 3000, hp: 15000 }; // 光
    s.teams[0].members[1] = { char: 'ヴィーナス', face: 'ハローフィクサー', tier: 'C3', atk: 9000, hp: 15000 }; // 光, highest ATK!
    s.teams[0].members[2] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', atk: 4000, hp: 15000 }; // 闇
    s.exLoop.timeline.steps = 3;
    s.exLoop.timeline.initExOverride = 300;
    s.exLoop.timeline.initPositions = [1, 2, 2];
    s.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻'];
    const tl = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
    const step2 = tl.steps[1];
    const venusAct = step2.actions.find((a) => a.slotIdx === 1);
    const fionaAct = step2.actions.find((a) => a.slotIdx === 2);
    assert.ok(Math.abs((venusAct?.shortenPct || 0) - 40.2) < 0.05, `Highest-ATK 光 ally gets 16.8+23.4=40.2% CT shorten (got ${venusAct?.shortenPct})`);
    assert.equal(fionaAct?.shortenPct || 0, 0, 'Non-highest-ATK ally gets 0% CT shorten from ルリエル EX1');
  }

  // 4. コハルコ|正義のハッカー EX2 additive光 CT shorten: 12.3 + 17.6 = 29.9%
  {
    const s = createDefaultState();
    s.teams[0].members[0] = { char: 'コハルコ', face: '正義のハッカー', tier: 'C3', atk: 3000, hp: 15000 }; // 光
    s.teams[0].members[1] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', atk: 4000, hp: 15000 }; // 闇
    s.exLoop.timeline.steps = 3;
    s.exLoop.timeline.initExOverride = 300;
    s.exLoop.timeline.initPositions = [1, 2];
    s.exLoop.timeline.defaultActions = ['EX2', '普攻'];
    const tl = simulateTimeline(dbIndex, s.teams[0], s.exLoop, evaluateDamage(dbIndex, s), s.raid);
    const kAct = tl.steps[0].actions[0];
    const fAct = tl.steps[1].actions.find((a) => a.slotIdx === 1);
    assert.ok(Math.abs((kAct?.shortenPct || 0) - 29.9) < 0.05, `光 ally gets 12.3+17.6=29.9% CT shorten (got ${kAct?.shortenPct})`);
    assert.ok(Math.abs((fAct?.shortenPct || 0) - 12.3) < 0.05, `Non-光 ally gets base 12.3% CT shorten (got ${fAct?.shortenPct})`);
  }

  // 5. Counter-only カウンター[進攻] skills must NOT trigger immediate notesAdvance on cast
  for (const k of [
    'クーシェン|空神メイド化計画|EX2',
    'レミカ(ちぃ)|リトルアーネスト|EX2',
    'マトイ《纏雷》|絶対普遍の守り手|EX2',
    'セナリィ《女帝》|悪即ブーステッド|EX2',
    'ヒルディオーネ|カジノスパイラル|EX2',
    'リーリア|初春プリズム|EX1',
    'トワ先生|恋は黄昏ビギナー|EX1',
  ]) {
    const sk = dbIndex.skillByKey.get(k);
    assert.equal(sk.loop.notesAdvance.length, 0, `${k} counter-only pull must not fire immediately on cast`);
  }
});

test('Total War auto early-break transition directly to post-break & EX-loop shield CT markers (r1/r3, start/end)', () => {
  const s = createDefaultState();
  s.teams[0].members = [
    { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' },
    { char: 'ルヴィネ', face: '新たなる女神の器', tier: 'C3' },
    { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3' },
    { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },
    { char: '梨緒', face: '雷撃の閃光', tier: 'C3' },
  ];
  const team = s.teams[0];
  const dmgEval = evaluateDamage(dbIndex, s);
  const tl = simulateTimeline(dbIndex, team, {
    ...s.exLoop,
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', equipExUp: 250 })),
    timeline: {
      ...s.exLoop.timeline,
      steps: 24,
      initExOverride: 400,
      initPositions: [1, 1, 2, 2, 2],
      defaultActions: ['EX2', 'EX2', 'EX2', 'EX1', 'EX2'],
    },
  });

  // 1. r1 start-anchored: Light team breaks 6000 shield well before 10CT and transitions directly to 盾后 1CT
  const r1Start = resolveRaidTimelinePlan(dbIndex, dmgEval, tl, {
    round: 'r1',
    adv1: '光',
    adv2: '',
    enemies: 5,
    subAttr: ['', '', '', '', ''],
    shield1Len: 10,
    shield2Len: 10,
    anchorMode: 'start',
    anchorStep: 2,
  });
  assert.equal(r1Start.evaluation.shield1Rem, 0, 'r1 start-anchored breaks Shield 1');
  assert.ok(r1Start.earlyBreak1 && r1Start.effectiveShield1Len < 10, `r1 breaks early in ${r1Start.effectiveShield1Len}CT < 10CT`);
  assert.equal(r1Start.evaluation.break1UsedCt, r1Start.effectiveShield1Len, 'Effective shield length matches exact break CT');
  assert.equal(r1Start.evaluation.rows.filter((r) => r.active && r.afterBreak).length, 0, 'Zero wasted post-break rows');
  const r1BreakCt = r1Start.mapped.rows[r1Start.effectiveShield1Len].sourceCt;
  const r1PostCt = r1Start.mapped.rows[11].sourceCt;
  assert.equal(r1PostCt, r1BreakCt + 1, '盾后 1CT immediately follows breaking CT with zero wasted CTs');
  assert.equal(r1Start.ctMarkers.get(r1Start.mapped.rows[0].sourceCt)?.shortTag, '盾前');
  assert.equal(r1Start.ctMarkers.get(r1BreakCt)?.shortTag, '破盾');
  assert.equal(r1Start.ctMarkers.get(r1BreakCt)?.brokeHere, true);
  assert.equal(r1Start.ctMarkers.get(r1PostCt)?.shortTag, '盾后');

  // 2. r1 end-anchored pinned to the exact same post-break step finds minimal valid early-break ending at r1PostCt - 1
  //    and round-trips 100% identically when fed back into start mode!
  const r1PostStep = r1Start.mapped.rows[11].sourceStep;
  const r1End = resolveRaidTimelinePlan(dbIndex, dmgEval, tl, {
    round: 'r1',
    adv1: '光',
    adv2: '',
    enemies: 5,
    subAttr: ['', '', '', '', ''],
    shield1Len: 10,
    shield2Len: 10,
    anchorMode: 'end',
    anchorStep: r1PostStep,
  });
  assert.equal(r1End.evaluation.shield1Rem, 0, 'r1 end-anchored breaks Shield 1');
  assert.equal(r1End.evaluation.break1UsedCt, r1End.effectiveShield1Len, 'r1 end-anchored breaks exactly on final shield CT');
  assert.equal(r1End.mapped.rows[r1End.effectiveShield1Len].sourceCt, r1PostCt - 1, 'r1 end-anchored break CT is immediately before 盾后 1CT');
  assert.equal(r1End.mapped.rows[11].sourceCt, r1PostCt, 'r1 end-anchored 盾后 1CT aligns to pinned step');
  assert.equal(r1End.evaluation.rows.filter((r) => r.active && r.afterBreak).length, 0, 'r1 end-anchored has zero wasted post-break rows');
  const r1EndRoundTrip = resolveRaidTimelinePlan(dbIndex, dmgEval, tl, {
    round: 'r1',
    adv1: '光',
    adv2: '',
    enemies: 5,
    subAttr: ['', '', '', '', ''],
    shield1Len: 10,
    shield2Len: 10,
    anchorMode: 'start',
    anchorStep: r1End.mapped.rows[0].sourceStep,
  });
  assert.equal(r1EndRoundTrip.effectiveShield1Len, r1End.effectiveShield1Len, 'r1 end->start round-trip length matches identically');
  assert.equal(r1EndRoundTrip.mapped.windowEndCt, r1End.mapped.windowEndCt, 'r1 end->start round-trip 盾后 1CT matches identically');

  // 3. r3 dual early-break in start mode & end mode: 盾前 -> 一盾(break) -> 盾间 -> 二盾(break) -> 盾后
  const r3Start = resolveRaidTimelinePlan(dbIndex, dmgEval, tl, {
    round: 'r3',
    adv1: '光',
    adv2: '雷',
    enemies: 5,
    subAttr: ['', '', '', '', ''],
    shield1Len: 10,
    shield2Len: 10,
    anchorMode: 'start',
    anchorStep: 2,
  });
  assert.equal(r3Start.evaluation.shield1Rem, 0);
  assert.equal(r3Start.evaluation.shield2Rem, 0);
  assert.ok(r3Start.earlyBreak1 && r3Start.effectiveShield1Len < 10, `r3 Shield 1 breaks early in ${r3Start.effectiveShield1Len}CT`);
  assert.ok(r3Start.earlyBreak2 && r3Start.effectiveShield2Len < 10, `r3 Shield 2 breaks early in ${r3Start.effectiveShield2Len}CT`);
  assert.equal(r3Start.evaluation.rows.filter((r) => r.active && r.afterBreak).length, 0, 'r3 has zero wasted post-break rows');
  const r3Break1Ct = r3Start.mapped.rows[r3Start.effectiveShield1Len].sourceCt;
  const r3MidCt = r3Start.mapped.rows[11].sourceCt;
  const r3S2FirstCt = r3Start.mapped.rows[12].sourceCt;
  const r3Break2Ct = r3Start.mapped.rows[11 + r3Start.effectiveShield2Len].sourceCt;
  const r3PostCt = r3Start.mapped.rows[22].sourceCt;
  assert.equal(r3MidCt, r3Break1Ct + 1, 'r3 盾间 1CT immediately follows Shield 1 break');
  assert.equal(r3S2FirstCt, r3MidCt + 1, 'r3 Shield 2 immediately follows 盾间 1CT');
  assert.equal(r3PostCt, r3Break2Ct + 1, 'r3 盾后 1CT immediately follows Shield 2 break');
  assert.equal(r3Start.ctMarkers.get(r3Break1Ct)?.shortTag, '1盾破');
  assert.equal(r3Start.ctMarkers.get(r3MidCt)?.shortTag, '盾间');
  assert.equal(r3Start.ctMarkers.get(r3Break2Ct)?.shortTag, '2盾破');
  assert.equal(r3Start.ctMarkers.get(r3PostCt)?.shortTag, '盾后');

  // Verify r3 end-anchored breaks both shields on their exact final CTs and round-trips identically into start mode
  const r3PostStep = r3Start.mapped.rows[22].sourceStep;
  const r3End = resolveRaidTimelinePlan(dbIndex, dmgEval, tl, {
    round: 'r3',
    adv1: '光',
    adv2: '雷',
    enemies: 5,
    subAttr: ['', '', '', '', ''],
    shield1Len: 10,
    shield2Len: 10,
    anchorMode: 'end',
    anchorStep: r3PostStep,
  });
  assert.equal(r3End.evaluation.shield1Rem, 0);
  assert.equal(r3End.evaluation.shield2Rem, 0);
  assert.equal(r3End.evaluation.break1UsedCt, r3End.effectiveShield1Len);
  assert.equal(r3End.evaluation.break2UsedCt, r3End.effectiveShield2Len);
  assert.equal(r3End.evaluation.rows.filter((r) => r.active && r.afterBreak).length, 0);
  const r3EndRoundTrip = resolveRaidTimelinePlan(dbIndex, dmgEval, tl, {
    round: 'r3',
    adv1: '光',
    adv2: '雷',
    enemies: 5,
    subAttr: ['', '', '', '', ''],
    shield1Len: 10,
    shield2Len: 10,
    anchorMode: 'start',
    anchorStep: r3End.mapped.rows[0].sourceStep,
  });
  assert.equal(r3EndRoundTrip.effectiveShield1Len, r3End.effectiveShield1Len, 'r3 end->start round-trip Shield 1 length matches identically');
  assert.equal(r3EndRoundTrip.effectiveShield2Len, r3End.effectiveShield2Len, 'r3 end->start round-trip Shield 2 length matches identically');
  assert.equal(r3EndRoundTrip.mapped.windowEndCt, r3End.mapped.windowEndCt, 'r3 end->start round-trip 盾后 1CT matches identically');

  // 4. Unbroken shield (non-advantage team on r3) stays at full 10CT cap without false truncation
  const r3Unbroken = resolveRaidTimelinePlan(dbIndex, dmgEval, tl, {
    round: 'r3',
    adv1: '炎',
    adv2: '',
    enemies: 1,
    subAttr: ['', '', '', '', ''],
    shield1Len: 10,
    shield2Len: 10,
    anchorMode: 'start',
    anchorStep: 1,
  });
  assert.equal(r3Unbroken.earlyBreak1, false);
  assert.equal(r3Unbroken.effectiveShield1Len, 10);
  assert.ok(r3Unbroken.evaluation.shield1Rem > 0);
});

test('Pull audit v3.2.7: リア|トロピカルミエル EX2/EX2+ target filtering (人間 / 流星学園 vs 流星学園附属 & second race)', () => {
  const team = {
    name: 'LiaPullTest',
    autoBaseStats: true,
    members: [
      { char: 'リア', face: 'トロピカルミエル', tier: 'C3' },            // 光 / 人間 / 流星学園
      { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3' }, // 光 / 人間、神族 / 新星学園 (second race 人間 -> MATCH)
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },              // 光 / 神族 / 流星学園 (belonging 流星学園 -> MATCH)
      { char: 'セシア《前夜》', face: '夜明けにみるユメ', tier: 'C3' },   // 光 / 神族 / 流星学園附属/守護天使 (附属 != 流星学園 -> NO MATCH)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },          // 水 / 魔族 / 新星学園 (NO MATCH)
    ],
    sister1: '',
    sister2: '',
  };

  // EX2 (+7)
  const tlEx2 = simulateTimeline(dbIndex, team, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 300,
      initPositions: [1, 12, 12, 12, 12],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlEx2.steps[0].actions[0].executed, 'EX2');
  assert.deepEqual(tlEx2.steps[0].posAfter.slice(1), [4, 4, 11, 11], 'EX2 pulls 人間(secondRace) & 流星学園 by 7 (11->4), skips 流星学園附属 & 新星学園魔族');

  // EX2+ (+10 when トロピカル状態 active)
  const tlEx2p = simulateTimeline(dbIndex, team, {
    timeStopReady: false,
    members: [{ tier: 'C3', startAwake: true }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }, { tier: 'C3' }],
    timeline: {
      steps: 2,
      initExOverride: 300,
      initPositions: [1, 14, 14, 14, 14],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlEx2p.steps[0].actions[0].executed, 'EX2+');
  assert.deepEqual(tlEx2p.steps[0].posAfter.slice(1), [3, 3, 13, 13], 'EX2+ pulls 人間(secondRace) & 流星学園 by 10 (13->3)');
});

test('Pull audit v3.2.7: AND (かつ) allyCount gate on セシア《前夜》 EX1 & トレジアンナ EX1', () => {
  // 2 Light+God (セシア《前夜》, ルリエル) + 1 Light+Human (リア) + 1 Water+God (ロロット) -> OR count = 4 >= 3, but AND (神族かつ光属性) count = 2 < 3!
  const teamFail = {
    name: 'SesiaAndFail',
    autoBaseStats: true,
    members: [
      { char: 'セシア《前夜》', face: '夜明けにみるユメ', tier: 'C3' }, // 光 + 神族
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },             // 光 + 神族
      { char: 'リア', face: 'トロピカルミエル', tier: 'C3' },           // 光 + 人間 (not God)
      { char: 'ロロット', face: '碧水のミューズ', tier: 'C3' },         // 水 + 神族 (not Light)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },         // 水 + 魔族
    ],
    sister1: '',
    sister2: '',
  };
  const tlFail = simulateTimeline(dbIndex, teamFail, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 300,
      initPositions: [1, 12, 12, 12, 12],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.deepEqual(tlFail.steps[0].posAfter.slice(1), [11, 11, 11, 11], 'セシア《前夜》 EX1 must NOT pull when only 2 allies are BOTH God AND Light');

  // Replace リア with フェニエル (光 + 神族) -> AND count = 3 >= 3 -> pulls God OR Light by 5!
  const teamPass = {
    ...teamFail,
    members: [
      teamFail.members[0],
      teamFail.members[1],
      { char: 'フェニエル', face: 'マッチ売りの天使', tier: 'C3' }, // 光 + 神族 (3rd Light+God!)
      teamFail.members[3],                                          // 水 + 神族 (pulled via OR target!)
      teamFail.members[4],                                          // 水 + 魔族 (not pulled)
    ],
  };
  const tlPass = simulateTimeline(dbIndex, teamPass, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 300,
      initPositions: [1, 12, 12, 12, 12],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.deepEqual(tlPass.steps[0].posAfter.slice(1), [6, 6, 6, 11], 'セシア《前夜》 EX1 pulls all God OR Light allies by 5 once >=3 allies are BOTH God AND Light');
});

test('Pull audit v3.2.7: ネーゼマイン|逆転ダイスロール EX1 sub-attr 4->7, ソフィア|さざ波に揺られて EX1 rightmost post-filter, 聖沙|嵐を翔る射手 EX2 caster-charged', () => {
  // 1. ネーゼマイン|逆転ダイスロール EX1: grants sub-attr to left/right 1 lane before pulling Fire/Water 4 -> 7!
  const teamDice = {
    name: 'DiceSubAttrPull',
    autoBaseStats: true,
    members: [
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },           // slot 0 (left 1 of slot 1, 水 -> gets 炎 subAttr -> pulled 7!)
      { char: 'ネーゼマイン', face: '逆転ダイスロール', tier: 'C3' },     // slot 1 (caster)
      { char: 'フェニエル', face: '蒼炎の雛天使', tier: 'C3' },           // slot 2 (right 1 of slot 1, 炎 -> gets 水 subAttr -> pulled 7!)
      { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3' },             // slot 3 (out of lane range, 水, no subAttr -> pulled 4!)
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },               // slot 4 (光, no subAttr -> NOT pulled)
    ],
    sister1: '',
    sister2: '',
  };
  const tlDice = simulateTimeline(dbIndex, teamDice, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 300,
      initPositions: [12, 1, 12, 12, 12],
      defaultActions: ['普攻', 'EX1', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlDice.steps[0].posAfter[0], 4, 'Left-1 ally gets subAttr before pull -> pulled 7 (11->4)');
  assert.equal(tlDice.steps[0].posAfter[2], 4, 'Right-1 ally gets subAttr before pull -> pulled 7 (11->4)');
  assert.equal(tlDice.steps[0].posAfter[3], 7, 'Out-of-lane Water ally without subAttr -> pulled 4 (11->7)');
  assert.equal(tlDice.steps[0].posAfter[4], 11, 'Non-Fire/Water ally -> not pulled');

  // 2. ソフィア|さざ波に揺られて EX1: rightmost ally is Light/God (slot 4) while slot 3 is Dark/Demon -> MUST NOT fall back to slot 3!
  const teamSofiaMiss = {
    name: 'SofiaRightmostMiss',
    autoBaseStats: true,
    members: [
      { char: 'ソフィア', face: 'さざ波に揺られて', tier: 'C3' },
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },
      { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3' },
      { char: 'サーシャ', face: '夏のお姉ちゃん♪', tier: 'C3' },  // slot 3: Dark/Demon (NOT rightmost!)
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },        // slot 4: Light/God (rightmost, does NOT match Dark/Demon)
    ],
    sister1: '',
    sister2: '',
  };
  const tlSofiaMiss = simulateTimeline(dbIndex, teamSofiaMiss, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 300,
      initPositions: [1, 12, 12, 12, 12],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.deepEqual(tlSofiaMiss.steps[0].posAfter.slice(1), [11, 11, 11, 11], 'Rightmost slot 4 is Light/God -> EX1 pulls nobody (does NOT fall back to slot 3)');

  const teamSofiaHit = {
    ...teamSofiaMiss,
    members: [
      teamSofiaMiss.members[0],
      teamSofiaMiss.members[1],
      teamSofiaMiss.members[2],
      teamSofiaMiss.members[4],
      teamSofiaMiss.members[3], // slot 4: Dark/Demon (rightmost!)
    ],
  };
  const tlSofiaHit = simulateTimeline(dbIndex, teamSofiaHit, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 300,
      initPositions: [1, 12, 12, 12, 12],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.deepEqual(tlSofiaHit.steps[0].posAfter.slice(1), [11, 11, 11, 4], 'Rightmost slot 4 is Dark/Demon -> EX1 pulls slot 4 by 7 (11->4)');

  // 3. 聖沙|嵐を翔る射手 EX2: onCharged checks CASTER charged, NOT target charged!
  const teamSeisha = {
    name: 'SeishaCasterCharged',
    autoBaseStats: true,
    members: [
      { char: '聖沙', face: '嵐を翔る射手', tier: 'C3' },
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  // Step 1: slot 1 charges (`蓄力`, returns at 13CT & holds charge). Step 2: uncharged 聖沙 casts EX2 -> pulls charged slot 1 by 3 (NOT 7!).
  const tlSeisha = simulateTimeline(dbIndex, teamSeisha, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 3,
      initExOverride: 300,
      initPositions: [2, 1, 15],
      defaultActions: ['EX2', '蓄力', '普攻', '普攻', '普攻'],
      stepOverrides: {
        1: { actions: { 1: '蓄力' } },
        2: { actions: { 0: 'EX2' } },
      },
    },
  });
  const s2Seisha = tlSeisha.steps[1];
  const s2PullSlot1 = s2Seisha.actions[0].notesEvents.find((e) => e.slotIdx === 1);
  assert.equal(s2PullSlot1?.amount, 3, 'Uncharged 聖沙 EX2 pulls charged teammate by 3 (not 7)');
});

test('Pull audit v3.2.7: [SIS] アナ【新春】 full-party pull, トリュファイナ EX2 ATKダウン 3->6, post-return Sister pullBackProbs & steady parity', () => {
  // 1. [SIS] アナ【新春】 active pull must target ALL allies (not only HEAL!)
  const anaSpec = parseSisterLoopSpec(dbIndex.sisterByName.get('アナ【新春】'));
  const anaAdv = anaSpec.activeEffects.find((e) => e.kind === 'notes_advance');
  assert.ok(anaAdv, '[SIS] アナ【新春】 has notes_advance');
  assert.equal(anaAdv.cond, null, '[SIS] アナ【新春】 active pull targets full party (cond === null, not ヒール)');

  // 2. トリュファイナ|月下魔弾の魔女兎 EX2: pulls Light allies by 3 normally, and by 6 when enemy has ATKダウン!
  const teamTryph = {
    name: 'TryphAtkDown',
    autoBaseStats: true,
    members: [
      { char: 'トリュファイナ', face: '月下魔弾の魔女兎', tier: 'C3' }, // 光
      { char: 'ヒトリ', face: 'ゴーストネイバー', tier: 'C3' },         // EX2 applies 敵全体 ATKダウン 40CT
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },             // 光 (waiting target)
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlNoDebuff = simulateTimeline(dbIndex, teamTryph, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 400,
      initPositions: [1, 15, 12],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlNoDebuff.steps[0].posAfter[2], 8, 'Without enemy ATKダウン, トリュファイナ EX2 pulls Light ally by 3 (11->8)');

  const tlWithDebuff = simulateTimeline(dbIndex, teamTryph, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 3,
      initExOverride: 400,
      initPositions: [2, 1, 15],
      defaultActions: ['EX2', 'EX2', '普攻', '普攻', '普攻'],
    },
  });
  // Step 1: ヒトリ EX2 applies enemy ATKダウン (40CT). Step 2: トリュファイナ EX2 pulls ルリエル by 6!
  const tryphPull = tlWithDebuff.steps[1].actions[0].notesEvents.find((e) => e.slotIdx === 2);
  assert.equal(tryphPull?.amount, 6, 'With enemy ATKダウン active, トリュファイナ EX2 pulls Light ally by 6');

  // 3. Post-return Sister リィベル (`unison_after`, requires rightmost ally in unison) updates BOTH actor `pulledAfterReturn` AND waiting-slot `pullBackProbs`!
  const teamPostSis = {
    name: 'PostReturnSisPull',
    autoBaseStats: true,
    members: [
      { char: 'ウィステリア', face: '暗闇に呪われし者', tier: 'C3' }, // slot 0: 闇 / 魔法 (waiting slot at 4CT -> pulled 4->1 by リィベル!)
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3' },          // slot 1: 闇 / 魔法 (actor in unison)
      { char: 'コハルコ', face: 'ビーチウィザード', tier: 'C3' },     // slot 2 (rightmost valid!): 闇 / 魔法 (actor in unison)
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: 'リィベル', // unison_after (rightmost in unison): 闇/魔法 +3 pull
    sister2: '',
  };
  const tlPostSis = simulateTimeline(dbIndex, teamPostSis, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    timeline: {
      steps: 2,
      initExOverride: 200,
      sisterActiveMode: 'auto',
      sisterInitGauge: 100,
      initPositions: [5, 1, 1],
      defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  const s1Post = tlPostSis.steps[0];
  assert.ok(s1Post.sisterEvents.some((e) => e.name === 'リィベル'), 'Sister リィベル fires on Step 1 unison_after');
  assert.ok(s1Post.actions[0].pulledAfterReturn, 'Post-return Sister pull records pulledAfterReturn on acting slot 1');
  assert.equal(s1Post.actions[0].pulledAfterReturn.to, s1Post.posAfter[1], 'pulledAfterReturn.to matches final posAfter');
  assert.equal(s1Post.posAfter[0], 1, 'Waiting Dark/Magic slot 0 pulled 4->1 by post-return Sister リィベル');
  assert.equal(s1Post.pullBackProbs[0]?.probTo1, 1, 'pullBackProbs includes post-return Sister pull for waiting slot 0 (probTo1 === 1)');

  // 4. Steady-state Sister CT shorten respects ef.cond (no `ef.scope === 'all'` short-circuit!) & steady stealth pull works!
  const teamSteadyFix = {
    name: 'SteadyFixTest',
    autoBaseStats: true,
    members: [
      { char: 'ヒトリ', face: 'はにかみチシャ猫', tier: 'C3' },   // EX1: right-1 stealth + stealth_allies +7 pull
      { char: 'ルリエル', face: '加護の角笛', tier: 'C3' },       // 光 / 神族 (NOT 雷/魔族 -> must NOT get ルルカ【Xmas】 CT shorten!)
      { char: 'サーシャ', face: 'アイスクイーン', tier: 'C3' },   // 水 / 魔族 (IS 魔族 -> gets ルルカ【Xmas】 CT shorten!)
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: 'ルルカ【Xmas】', // 魔族/雷 CT缩短 5% (5CT) on EX2
    sister2: '',
  };
  const steadyRes = analyzeSteadyLoop(dbIndex, teamSteadyFix, {
    timeStopReady: false,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
    steady: {
      ctInterval: 1,
      rush: 50,
      sisterActiveMode: 'every_cycle',
      beats: [
        { name: '拍1', actions: [{ slotIdx: 0, action: 'EX1' }] },
        { name: '拍2', actions: [{ slotIdx: 1, action: 'EX2' }, { slotIdx: 2, action: '普攻' }] },
      ],
    },
  });
  assert.ok(steadyRes.members[1].skillAdvReceived >= 7, `Steady mode resolves ヒトリ EX1 stealth_allies pull (+7) to right-1 slot 1 (got ${steadyRes.members[1].skillAdvReceived})`);
  assert.equal(steadyRes.members[1].totalShortenPct, 0, 'Steady Sister ルルカ【Xmas】 CT shorten does NOT leak to non-Thunder/non-Demon slot 1');
  assert.ok(steadyRes.members[2].totalShortenPct > 0, 'Steady Sister ルルカ【Xmas】 CT shorten DOES apply to Demon slot 2');
});

test('v3.2.8 deep audit: reactive Rumble Trigger exclusion, RushDouble gates/targets, EX cost reduce gates & filtered Unison', () => {
  const noEnch = { enchantType: '无', enchantVal: 0, normalEnchants: [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }] };
  // 1. クーシェン|空神メイド化計画 EX1: reactive ランブルトリガー[節制] must NOT grant immediate EX cost reduction on cast
  const kushanEx1 = dbIndex.skillByKey.get('クーシェン|空神メイド化計画|EX1');
  assert.ok(kushanEx1, 'クーシェン|空神メイド化計画|EX1 exists');
  assert.equal((kushanEx1.loop?.exCostReduce || []).length, 0, 'Rumble Trigger clause is excluded from immediate on-cast exCostReduce');
  const tlKushan = simulateTimeline(
    dbIndex,
    {
      name: 'KushanRumbleTest',
      autoBaseStats: true,
      members: [
        { char: 'クーシェン', face: '空神メイド化計画', tier: 'C3', ...noEnch },
        { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch },
        { char: '', face: '', tier: 'C3' },
        { char: '', face: '', tier: 'C3' },
        { char: '', face: '', tier: 'C3' },
      ],
      sister1: '',
      sister2: '',
    },
    {
      timeStopReady: true,
      members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', limitBreakReducePct: 0 })),
      timeline: {
        steps: 2,
        initExOverride: 400,
        initPositions: [1, 15],
        defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
      },
    }
  );
  // Step 1 casts EX1 (cost 100); Step 2 casts EX1 again -> MUST still cost 100 (not 96/90 from fake Rumble Trigger)
  assert.equal(tlKushan.steps[1].actions[0].spent, 100, 'クーシェン EX1 does NOT reduce next EX cost via reactive Rumble Trigger');

  // 2. ウルスラ|愛の伝道者 EX1: targets SELF (not left-2) ONLY when left-2 allies exist & share the same profession
  const buildUrsulaTl = (left1Char, left1Face, left2Char, left2Face) =>
    simulateTimeline(
      dbIndex,
      {
        name: 'UrsulaLeft2Prof',
        autoBaseStats: true,
        members: [
          { char: left1Char, face: left1Face, tier: 'C3', ...noEnch },
          { char: left2Char, face: left2Face, tier: 'C3', ...noEnch },
          { char: 'ウルスラ', face: '愛の伝道者', tier: 'C3', ...noEnch },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
        ],
        sister1: '',
        sister2: '',
      },
      {
        timeStopReady: true,
        members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
        timeline: {
          steps: 3,
          initExOverride: 400,
          initRush: 0,
          initPositions: [2, 12, 1],
          defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
          stepOverrides: { '1': { actions: { 2: 'EX1' } } },
        },
      }
    );
  // Same profession on left-2 (both サポート: ルリエル|加護の角笛 & コハルコ|正義のハッカー) -> slot 0 normal adds +1 (NOT doubled!), slot 2 next normal adds +2 (doubled!)
  const tlUrsulaSame = buildUrsulaTl('ルリエル', '加護の角笛', 'コハルコ', '正義のハッカー');
  assert.equal(tlUrsulaSame.steps[1].rushAfter - tlUrsulaSame.steps[1].rushBefore, 1, 'Left-2 ally does NOT receive ウルスラ EX1 rushDouble');
  const tlUrsulaSelfCheck = simulateTimeline(
    dbIndex,
    {
      name: 'UrsulaSelfCheck',
      autoBaseStats: true,
      members: [
        { char: 'ルリエル', face: '加護の角笛', tier: 'C3', ...noEnch },     // サポート
        { char: 'コハルコ', face: '正義のハッカー', tier: 'C3', ...noEnch }, // サポート (same!)
        { char: 'ウルスラ', face: '愛の伝道者', tier: 'C3', ...noEnch },
        { char: '', face: '', tier: 'C3' },
        { char: '', face: '', tier: 'C3' },
      ],
      sister1: '',
      sister2: '',
    },
    {
      timeStopReady: true,
      members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
      timeline: {
        steps: 2,
        initExOverride: 400,
        initRush: 0,
        initPositions: [10, 10, 1],
        defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
        stepOverrides: { '1': { actions: { 2: 'EX1' }, returnCt: { 2: 3 } } },
      },
    }
  );
  assert.equal(tlUrsulaSelfCheck.steps[1].rushAfter - tlUrsulaSelfCheck.steps[1].rushBefore, 2, 'ウルスラ EX1 grants self rushDouble (+2 on normal) when left-2 share same profession');

  const tlUrsulaDiff = simulateTimeline(
    dbIndex,
    {
      name: 'UrsulaDiffProf',
      autoBaseStats: true,
      members: [
        { char: 'ルリエル', face: '加護の角笛', tier: 'C3', ...noEnch },      // サポート
        { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch },      // アタック (different!)
        { char: 'ウルスラ', face: '愛の伝道者', tier: 'C3', ...noEnch },
        { char: '', face: '', tier: 'C3' },
        { char: '', face: '', tier: 'C3' },
      ],
      sister1: '',
      sister2: '',
    },
    {
      timeStopReady: true,
      members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
      timeline: {
        steps: 2,
        initExOverride: 400,
        initRush: 0,
        initPositions: [10, 10, 1],
        defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
        stepOverrides: { '1': { actions: { 2: 'EX1' }, returnCt: { 2: 3 } } },
      },
    }
  );
  assert.equal(tlUrsulaDiff.steps[1].rushAfter - tlUrsulaDiff.steps[1].rushBefore, 1, 'ウルスラ EX1 does NOT grant self rushDouble when left-2 professions differ');

  // 3. グレイス|蝶妖精の蒼騎士 EX1: rushDouble requires pre-cast EX >= 300
  const runGraceTl = (initEx) =>
    simulateTimeline(
      dbIndex,
      {
        name: 'GraceMinEx',
        autoBaseStats: true,
        members: [
          { char: 'グレイス', face: '蝶妖精の蒼騎士', tier: 'C3', ...noEnch },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
        ],
        sister1: '',
        sister2: '',
      },
      {
        timeStopReady: true,
        members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
        timeline: {
          steps: 2,
          initExOverride: initEx,
          initRush: 0,
          initPositions: [1],
          defaultActions: ['普攻', '普攻', '普攻', '普攻', '普攻'],
          stepOverrides: { '1': { actions: { 0: 'EX1' }, returnCt: { 0: 3 } } },
        },
      }
    );
  assert.equal(runGraceTl(150).steps[1].rushAfter - runGraceTl(150).steps[1].rushBefore, 1, 'グレイス EX1 does NOT grant rushDouble when pre-cast EX < 300');
  assert.equal(runGraceTl(350).steps[1].rushAfter - runGraceTl(350).steps[1].rushBefore, 2, 'グレイス EX1 grants rushDouble (+2 on normal) when pre-cast EX >= 300');

  // 4. アナ|賀正ウェルカム EX1: exCostReduce gated by overheal (>100% HP) in Steady mode, and self-heals into overheal in Timeline mode
  const anaTeam = {
    name: 'AnaOverhealGate',
    autoBaseStats: true,
    members: [
      { char: 'アナ', face: '賀正ウェルカム', tier: 'C3', ...noEnch }, // ヒール (1 healer -> -10 EX when overheal)
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const runAnaSteady = (foh) =>
    analyzeSteadyLoop(dbIndex, anaTeam, {
      timeStopReady: true,
      members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', limitBreakReducePct: 0 })),
      timeline: { initHealDrive: 'off' },
      steady: {
        ctInterval: 1,
        fohActive: foh,
        beats: [{ name: '拍1', actions: [{ slotIdx: 0, action: 'EX1' }] }],
      },
    });
  assert.equal(runAnaSteady(false).beats[0].spent, 100, 'Steady mode: アナ|賀正ウェルカム EX1 does NOT reduce next EX cost when overheal/FOH is OFF');
  assert.equal(runAnaSteady(true).beats[0].spent, 90, 'Steady mode: アナ|賀正ウェルカム EX1 reduces next EX cost by 10 (1 healer) when overheal/FOH is ON');
  const tlAnaHealOh = simulateTimeline(dbIndex, anaTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', limitBreakReducePct: 0 })),
    timeline: {
      steps: 2,
      initExOverride: 400,
      fohActive: false,
      initPositions: [1],
      defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlAnaHealOh.steps[1].actions[0].spent, 90, 'Timeline mode: アナ|賀正ウェルカム EX1 Clause-1 heal pushes party >100% HP -> Clause-4 triggers -10 EX');

  // 5. シズル|元気溌剌狐古忍者 EX2: stealth gate + clears stealth on trigger
  const shizuruTeam = {
    name: 'ShizuruStealthGate',
    autoBaseStats: true,
    members: [
      { char: 'シズル', face: '元気溌剌狐古忍者', tier: 'C3', ...noEnch },
      { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
      { char: '', face: '', tier: 'C3' },
    ],
    sister1: '',
    sister2: '',
  };
  const tlShizNoStealth = simulateTimeline(dbIndex, shizuruTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', limitBreakReducePct: 0 })),
    timeline: {
      steps: 2,
      initExOverride: 400,
      fohActive: false,
      initPositions: [1, 15],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
    },
  });
  assert.equal(tlShizNoStealth.steps[1].actions[0].spent, 200, 'シズル EX2 without stealth does NOT grant -20 EX cost reduce');

  const tlShizWithStealth = simulateTimeline(dbIndex, shizuruTeam, {
    timeStopReady: true,
    members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', limitBreakReducePct: 0, extraExUpBuff: 300 })),
    timeline: {
      steps: 4,
      initExOverride: 400,
      fohActive: false,
      initPositions: [1, 25],
      defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
      stepOverrides: { '1': { actions: { 0: 'EX1' } }, '4': { actions: { 0: 'EX1' } } },
    },
  });
  assert.equal(tlShizWithStealth.steps[1].actions[0].spent, 200, 'Step 2 EX2 pays full 200 and banks -20 while clearing stealth');
  assert.equal(tlShizWithStealth.steps[2].actions[0].spent, 180, 'Step 3 EX2 consumes banked -20 (200->180)');
  assert.equal(tlShizWithStealth.steps[3].actions[0].spent, 100, 'Step 4 EX1 pays full 100 (not 80) because Step 2 cleared stealth');

  // 6. ソフィア|温かシーツおばけ EX2 (stunnedEnemies>=1), ジュエリー|日傘の花嫁探偵 EX2 (stunnedEnemies>=2), 舞亜|聖夜パティシエ EX2 (subAttrAllies>=2)
  const runStunExReduce = (char, face, stunnedEnemies) =>
    simulateTimeline(
      dbIndex,
      {
        name: `StunEx_${char}`,
        autoBaseStats: true,
        members: [
          { char, face, tier: 'C3', ...noEnch },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
        ],
        sister1: '',
        sister2: '',
      },
      {
        timeStopReady: true,
        members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', limitBreakReducePct: 0 })),
        timeline: {
          steps: 2,
          initExOverride: 400,
          stunnedEnemies,
          initPositions: [1],
          defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
        },
      }
    );
  assert.equal(runStunExReduce('ソフィア', '温かシーツおばけ', 0).steps[1].actions[0].spent, 200, 'ソフィア|温かシーツおばけ EX2 requires >=1 stunned enemy');
  assert.equal(runStunExReduce('ソフィア', '温かシーツおばけ', 1).steps[1].actions[0].spent, 160, 'ソフィア|温かシーツおばけ EX2 grants -40 when >=1 stunned enemy');
  assert.equal(runStunExReduce('ジュエリー', '日傘の花嫁探偵', 1).steps[1].actions[0].spent, 200, 'ジュエリー|日傘の花嫁探偵 EX2 requires >=2 stunned enemies');
  assert.equal(runStunExReduce('ジュエリー', '日傘の花嫁探偵', 2).steps[1].actions[0].spent, 180, 'ジュエリー|日傘の花嫁探偵 EX2 grants -20 when >=2 stunned enemies');

  const runMaiaSubAttr = (subAttrs) =>
    simulateTimeline(
      dbIndex,
      {
        name: 'MaiaSubAttr',
        autoBaseStats: true,
        members: [
          { char: '舞亜', face: '聖夜パティシエ', tier: 'C3', ...noEnch },
          { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch },
          { char: 'ルリエル', face: '加護の角笛', tier: 'C3', ...noEnch },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
        ],
        sister1: '',
        sister2: '',
      },
      {
        timeStopReady: true,
        members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', limitBreakReducePct: 0 })),
        timeline: {
          steps: 2,
          initExOverride: 400,
          initPositions: [1, 15, 15],
          defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
        },
      },
      { partyMeta: { slots: subAttrs.map((sa) => ({ manualSubAttr: sa })) } },
      null
    );
  assert.equal(runMaiaSubAttr(['炎', '', '', '', '']).steps[1].actions[0].spent, 200, '舞亜|聖夜パティシエ EX2 requires >=2 allies with subAttr');
  assert.equal(runMaiaSubAttr(['炎', '水', '', '', '']).steps[1].actions[0].spent, 180, '舞亜|聖夜パティシエ EX2 grants -20 when >=2 allies have subAttr');

  // 7. Filtered unison gates: トワ先生|聖夜に永遠の愛を EX2 (Thunder 3U) & エルデリーゼ|攻め攻めメイド！ EX1 (Human 2U)
  const runTowaUnison = (thirdChar, thirdFace) =>
    simulateTimeline(
      dbIndex,
      {
        name: 'TowaThunder3U',
        autoBaseStats: true,
        members: [
          { char: 'トワ先生', face: '聖夜に永遠の愛を', tier: 'C3', ...noEnch }, // 雷
          { char: '梨緒', face: '霹靂の射手', tier: 'C3', ...noEnch },            // 雷
          { char: thirdChar, face: thirdFace, tier: 'C3', ...noEnch },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
        ],
        sister1: '',
        sister2: '',
      },
      {
        timeStopReady: true,
        members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3', limitBreakReducePct: 0 })),
        timeline: {
          steps: 2,
          initExOverride: 400,
          initPositions: [1, 1, 1],
          defaultActions: ['EX2', '普攻', '普攻', '普攻', '普攻'],
        },
      }
    );
  assert.equal(runTowaUnison('フィオナ', '流星の姫君').steps[1].actions[0].spent, 200, 'トワ先生 EX2 does NOT trigger -20 on 2 Thunder + 1 Light 3U');
  assert.equal(runTowaUnison('シズル', '元気溌剌狐古忍者').steps[1].actions[0].spent, 180, 'トワ先生 EX2 triggers -20 on 3 Thunder 3U');

  const runErdelieseUnison = (mateChar, mateFace) =>
    simulateTimeline(
      dbIndex,
      {
        name: 'ErdelieseHuman2U',
        autoBaseStats: false,
        members: [
          { char: 'エルデリーゼ', face: '攻め攻めメイド！', tier: 'C3' }, // 人間
          { char: mateChar, face: mateFace, tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
          { char: '', face: '', tier: 'C3' },
        ],
        sister1: '',
        sister2: '',
      },
      {
        timeStopReady: false,
        members: [0, 1, 2, 3, 4].map(() => ({ tier: 'C3' })),
        timeline: {
          steps: 2,
          ctMode: 'max',
          initExOverride: 400,
          initPositions: [1, 1],
          defaultActions: ['EX1', '普攻', '普攻', '普攻', '普攻'],
        },
      }
    );
  const erdNonHuman = runErdelieseUnison('ルリエル', '加護の角笛'); // 神族 (not 人間)
  const erdHuman = runErdelieseUnison('フィオナ', '流星の姫君');    // 人間
  assert.ok(erdHuman.steps[0].posAfter[0] < erdNonHuman.steps[0].posAfter[0], `エルデリーゼ EX1 50% CT shorten triggers on Human 2U (posAfter ${erdHuman.steps[0].posAfter[0]}) but NOT on non-Human 2U (posAfter ${erdNonHuman.steps[0].posAfter[0]})`);

  // 8. damageEngine.js evalFormationPrereqText: supports がN体以上, PROFESSIONS, and generic かつ AND formation counts
  const makePrereqState = (members) => {
    const st = createDefaultState();
    st.activeTeamIndex = 0;
    st.teams[0].autoBaseStats = true;
    st.teams[0].members = members.map((m) => ({
      char: m.char,
      face: m.face,
      tier: 'C3',
      atk: 3000,
      hp: 8000,
      equipAtk: '',
      equipHp: '',
      equipExInit: '',
      equipExUp: '',
      equipCtDelta: '',
      enchantType: '无',
      enchantVal: 0,
      normalEnchants: [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }],
    }));
    st.skillRecords = [
      {
        char: 'シスター',
        face: 'テスト',
        skill: 'テスト',
        uses: 1,
        target: '自动',
        overrides: {},
      },
    ];
    return st;
  };
  // 2 Light+Support (ルリエル|加護の角笛 + コハルコ|正義のハッカー) -> meets AND prereq -> +100% ATK
  const stPrereqPass = makePrereqState([
    { char: 'ルリエル', face: '加護の角笛' },       // 光 + サポート
    { char: 'コハルコ', face: '正義のハッカー' },   // 光 + サポート
    { char: 'ヴィーナス', face: 'ハローフィクサー' }, // 光 + アタック
    { char: '', face: '' },
    { char: '', face: '' },
  ]);
  // 1 Light+Support (ルリエル) + 1 Light+Attack (ヴィーナス) + 1 Fire+Heal (アナ) -> only 1 slot satisfies BOTH 光 AND サポート -> fails AND prereq!
  const stPrereqFail = makePrereqState([
    { char: 'ルリエル', face: '加護の角笛' },         // 光 + サポート (matches both)
    { char: 'ヴィーナス', face: 'ハローフィクサー' }, // 光 + アタック (only Light)
    { char: 'アナ', face: '賀正ウェルカム' },         // 炎 + ヒール (neither)
    { char: '', face: '' },
    { char: '', face: '' },
  ]);
  // Inject a synthetic skill into dbIndex temporarily for evaluating custom caliber
  const synthKey = 'シスター|テスト|テスト';
  dbIndex.skillByKey.set(synthKey, {
    key: synthKey,
    char: 'シスター',
    title: 'テスト',
    skill: 'テスト',
    effects: [{ slot: 1, type: '加攻', value: 100, condition: '全', caliber: '前提:光属性かつサポートタイプの味方が2体以上', refDefault: 1, cap: 0, durationCt: 30, refKind: 'single', refTags: [], dynamicFormula: null }],
  });
  try {
    const resPass = evaluateDamage(dbIndex, stPrereqPass);
    const resFail = evaluateDamage(dbIndex, stPrereqFail);
    assert.equal(resPass.evaluatedRecords[0].slots[0].contrib, 100, 'evalFormationPrereqText matches 光属性かつサポートタイプの味方が2体以上 when 2 slots satisfy both');
    assert.equal(resFail.evaluatedRecords[0].slots[0].contrib, 0, 'evalFormationPrereqText rejects 光属性かつサポートタイプの味方が2体以上 when <2 slots satisfy both');
  } finally {
    dbIndex.skillByKey.delete(synthKey);
  }
});

test('v3.2.9 Codex review-328 fixes (01 same-name raid leader, 02/03 stealth duration/solo/steady, 04 partial stun, 05 Jig sync, 07 Libelle dual counter, 08 anchor fallback)', () => {
  const noEnch = { enchantType: '无', enchantVal: 0, normalEnchants: [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }] };

  // 01. Same-name different-face Raid leader (slot 0 闇 vs slot 1 水) — linked, manual, bulk leader & slot swap
  for (const [adv, leadSlot, expUni] of [
    ['水', 0, 50],
    ['水', 1, 500],
    ['闇', 0, 500],
    ['闇', 1, 50],
  ]) {
    const s01 = createDefaultState();
    s01.teams[0].members[0] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch };       // 闇
    s01.teams[0].members[1] = { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3', ...noEnch };     // 水
    s01.teams[0].members[2] = { char: 'アナ', face: 'ソルヴアーチャー', tier: 'C3', ...noEnch };
    s01.raid.adv1 = adv;
    s01.raid.adv2 = '';
    s01.exLoop.timeline.steps = 5;
    s01.exLoop.timeline.initPositions = [1, 1, 0, 0, 0];
    s01.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    s01.exLoop.timeline.stepOverrides = { 2: { leader: leadSlot } };
    const tl01 = simulateTimeline(dbIndex, s01.teams[0], s01.exLoop, evaluateDamage(dbIndex, s01), s01.raid);
    const dmg01 = evaluateDamage(dbIndex, s01);
    const map01 = buildRaidRowsFromTimeline(dbIndex, tl01, 'r1', 1, { anchorMode: 'start' });
    assert.equal(map01.rows[1].leaderSlot, leadSlot, `01 mapped leaderSlot preserves slot ${leadSlot}`);
    const rr01 = evaluateRaid(dbIndex, dmg01, { ...s01.raid, rows: map01.rows }).rows[1];
    assert.equal(rr01.unisonCut, expUni, `01 adv=${adv} leaderSlot=${leadSlot} unisonCut=${expUni}`);
  }
  // 01B. Manual raid leaderSlot survives moveTeamSlot swap & bulk leader sets leaderSlot
  {
    const sSwap = createDefaultState();
    sSwap.teams[0].members[0] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch };   // 闇
    sSwap.teams[0].members[1] = { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3', ...noEnch }; // 水
    sSwap.raid.linkExLoop = false;
    sSwap.raid.adv1 = '水';
    sSwap.raid.rows[1] = { leader: 'フィオナ', leaderSlot: 1, actions: ['普通攻击', '普通攻击', '', '', ''] };
    const beforeSwap = evaluateRaid(dbIndex, evaluateDamage(dbIndex, sSwap), sSwap.raid).rows[1];
    assert.equal(beforeSwap.unisonCut, 500, '01B manual leaderSlot=1 (Water Fiona) gets 500 unison cut');
    moveTeamSlot(sSwap, 1, 0);
    assert.equal(sSwap.raid.rows[1].leaderSlot, 0, '01B moveTeamSlot remaps leaderSlot 1->0');
    const afterSwap = evaluateRaid(dbIndex, evaluateDamage(dbIndex, sSwap), sSwap.raid).rows[1];
    assert.equal(afterSwap.unisonCut, 500, '01B after swap, Water Fiona at slot 0 still gets 500 unison cut');
    const bulkRes = applyBulkRaidLeader({
      choice: '1',
      slots: evaluateDamage(dbIndex, sSwap).partyMeta.slots,
      raidState: sSwap.raid,
      exTimelineState: sSwap.exLoop.timeline,
      mapped: null,
      dbIndex,
    });
    assert.equal(bulkRes.updatedCount, 1);
    assert.equal(sSwap.raid.rows[1].leaderSlot, 1, '01B applyBulkRaidLeader writes explicit leaderSlot=1');
    assert.equal(evaluateRaid(dbIndex, evaluateDamage(dbIndex, sSwap), sSwap.raid).rows[1].unisonCut, 50, '01B Dark Fiona at slot 1 gets 50 unison cut');
  }

  // 02. Live timeline stealth: solo-party restriction + exact 40CT expiry boundary (T39 active, T40/T41 expired)
  {
    const makeFoxState = (withAlly) => {
      const s = createDefaultState();
      s.teams[0].members[0] = { char: 'シズル', face: '元気溌剌狐古忍者', tier: 'C3', ...noEnch };
      if (withAlly) s.teams[0].members[1] = { char: 'アルテ', face: '天才美少女藝術家', tier: 'C3', ...noEnch };
      s.exLoop.timeStopReady = false;
      s.exLoop.members[0].limitBreakReducePct = 0;
      s.exLoop.timeline.steps = 4;
      s.exLoop.timeline.initExOverride = 400;
      s.exLoop.timeline.fohActive = false;
      s.exLoop.timeline.initPositions = withAlly ? [0, 30, 0, 0, 0] : [0, 0, 0, 0, 0];
      s.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
      return s;
    };
    // Solo party: stealth never activates -> Step 2 EX2 does not grant -20 -> Step 3 EX2 stays 200 (not 180)
    const sSolo = makeFoxState(false);
    sSolo.exLoop.members[0].extraExUpBuff = 300;
    sSolo.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX1' }, returnCt: { 0: 10 } }, 2: { returnCt: { 0: 10 } } };
    const tlSolo = simulateTimeline(dbIndex, sSolo.teams[0], sSolo.exLoop, evaluateDamage(dbIndex, sSolo), sSolo.raid);
    assert.equal(tlSolo.steps[2].actions[0].spent, 200, '02 solo Shizuru cannot gain stealth -> Step 3 EX2 stays 200');

    // Exact 40CT boundary with 2-member party: T0 EX1 grants 40CT stealth
    for (const [tEx2, expNextSpent] of [
      [39, 180], // T39: remainingCt = 40 - 39 = 1 > 0 -> stealth active -> -20 banked
      [40, 200], // T40: remainingCt = 40 - 40 = 0 -> stealth expired -> no -20
      [41, 200], // T41: remainingCt = 0 -> stealth expired -> no -20
    ]) {
      const sB = makeFoxState(true);
      sB.exLoop.showStepCt = true;
      sB.exLoop.members[0].extraExUpBuff = 300;
      sB.exLoop.timeline.initPositions = [0, 99, 0, 0, 0];
      sB.exLoop.timeline.stepOverrides = {
        1: { actions: { 0: 'EX1' }, returnCt: { 0: 20 } },
        2: { actions: { 0: '普攻' }, returnCt: { 0: tEx2 - 20 } },
        3: { actions: { 0: 'EX2' }, returnCt: { 0: 10 } },
        4: { actions: { 0: 'EX2' } },
      };
      const tlB = simulateTimeline(dbIndex, sB.teams[0], sB.exLoop, evaluateDamage(dbIndex, sB), sB.raid);
      assert.equal(tlB.steps[2].totalCt, tEx2, `02 boundary cast occurs exactly at T${tEx2}`);
      assert.equal(tlB.steps[3].actions[0].spent, expNextSpent, `02 Shizuru EX2 at T${tEx2} -> next EX2 spent=${expNextSpent}`);
    }
  }

  // 03. Steady mode beat-by-beat stealth consumption matches live timeline for EX1->EX2->EX2 & EX1->EX2->EX2->EX2
  {
    for (const [seq, expSpents] of [
      [['EX1', 'EX2'], [70, 180]],
      [['EX1', 'EX2', 'EX2'], [90, 180, 160]],
      [['EX1', 'EX2', 'EX2', 'EX2'], [90, 180, 160, 180]],
    ]) {
      const sSt = createDefaultState();
      sSt.teams[0].members[0] = { char: 'シズル', face: '元気溌剌狐古忍者', tier: 'C3', ...noEnch };
      sSt.teams[0].members[1] = { char: 'アルテ', face: '天才美少女藝術家', tier: 'C3', ...noEnch };
      sSt.exLoop.timeStopReady = true;
      sSt.exLoop.steady.ctInterval = 5;
      sSt.exLoop.steady.beats = seq.map((act, bi) => ({
        name: `B${bi + 1}`,
        actions: [{ slotIdx: 0, action: act }, { slotIdx: 1, action: '普攻' }],
      }));
      const stRes = analyzeSteadyLoop(dbIndex, sSt.teams[0], sSt.exLoop, evaluateDamage(dbIndex, sSt), sSt.raid);
      assert.deepEqual(stRes.beats.map((b) => b.spent), expSpents, `03 steady ${seq.join(',')} spent matches ${expSpents.join(',')}`);
    }
  }

  // 04. Partial stunnedEnemies (global & per-step override) + usesStunnedCostReduce metadata on ソフィア & ジュエリー
  {
    const sStun = createDefaultState();
    sStun.teams[0].members[0] = { char: 'ジュエリー', face: '日傘の花嫁探偵', tier: 'C3', ...noEnch };
    sStun.raid.enemies = 2;
    sStun.damage.enemyCount = 2;
    sStun.exLoop.timeStopReady = true;
    sStun.exLoop.members[0].limitBreakReducePct = 0;
    sStun.exLoop.members[0].extraExUpBuff = 300;
    sStun.exLoop.timeline.steps = 3;
    sStun.exLoop.timeline.initExOverride = 400;
    sStun.exLoop.timeline.stunnedEnemies = 1; // global 1 stunned (<2) -> Step 2 pays full 200
    sStun.exLoop.timeline.initPositions = [1, 0, 0, 0, 0];
    sStun.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
    sStun.exLoop.timeline.stepOverrides = { 2: { stunnedEnemies: 2 }, 3: { actions: { 0: 'EX1' } } }; // Step 2 overridden to 2 stunned -> Step 3 EX1 gets -20 (100->80)!
    const tlStun = simulateTimeline(dbIndex, sStun.teams[0], sStun.exLoop, evaluateDamage(dbIndex, sStun), sStun.raid);
    assert.equal(tlStun.steps[0].actions[0].usesStunnedCostReduce, true, '04 ジュエリー EX2 flags usesStunnedCostReduce');
    assert.equal(tlStun.steps[0].actions[0].stunnedEnemiesUsed, 1, '04 Step 1 uses global stunnedEnemies=1');
    assert.equal(tlStun.steps[1].actions[0].spent, 200, '04 Step 2 pays full 200 (Step 1 had only 1 stunned)');
    assert.equal(tlStun.steps[1].actions[0].stunnedEnemiesUsed, 2, '04 Step 2 uses per-step override stunnedEnemies=2');
    assert.equal(tlStun.steps[2].actions[0].spent, 80, '04 Step 3 EX1 consumes -20 from Step 2 (100->80)');
  }

  // 05. ジグ|竜焔の魔剣騎士 EX2+ crit damage (20% * transitions, max 60%) syncs accurately to manual skill records
  {
    for (const priorTrans of [0, 1, 2, 3]) {
      const sJig = createDefaultState();
      sJig.teams[0].members[0] = { char: 'ジグ', face: '竜焔の魔剣騎士', tier: 'C3' };
      hydrateMemberEnchantsFromCard(sJig, sJig.teams[0].members[0], dbIndex.cardByKey.get('ジグ|竜焔の魔剣騎士'));
      sJig.exLoop.members[0].initCounter = priorTrans;
      sJig.exLoop.timeline.steps = 4;
      sJig.exLoop.timeline.initExOverride = 400;
      sJig.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
      sJig.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
      sJig.exLoop.timeline.raidAdvRushOnly = false;
      const tlJig = simulateTimeline(dbIndex, sJig.teams[0], sJig.exLoop, evaluateDamage(dbIndex, sJig), sJig.raid);
      const ex2PlusStep = tlJig.steps.find((st) => st.actions[0]?.executed === 'EX2+');
      assert.ok(ex2PlusStep, `05 Jig priorTrans=${priorTrans} reaches EX2+`);
      const liveDmg = evaluateTimelineDamage(dbIndex, sJig, tlJig, ex2PlusStep.step, { includeStepSummaries: false });
      const synced = buildSyncedSkillRecords(dbIndex, tlJig, sJig.skillRecords, 30, ex2PlusStep.step, sJig.damage);
      const sMan = structuredClone(sJig);
      sMan.skillRecords = synced.records;
      sMan.damage.sourceMode = 'manual';
      synced.damageSnapshot.slots.forEach((v, j) => Object.assign(sMan.damage.slots[j], v));
      Object.assign(sMan.damage.unison, { leader: synced.damageSnapshot.unisonLeader, rush: synced.damageSnapshot.unisonRush });
      const manDmg = evaluateDamage(dbIndex, sMan);
      assert.equal(manDmg.charResults[0].critPct, liveDmg.charResults[0].critPct, `05 Jig priorTrans=${priorTrans} manual critPct matches live`);
      assert.equal(manDmg.totals.skillExp, liveDmg.totals.skillExp, `05 Jig priorTrans=${priorTrans} manual skillExp matches live`);
    }
  }

  // 07. リィベル|書を照らす光 separates primary initCounter (prior EX1 uses -> 5 vs 8 hits) from secondary initBonusProcs (3x RUSH×2 cap)
  {
    const libCard = dbIndex.cardByKey.get('リィベル|書を照らす光');
    const libSkills = dbIndex.skillsByCard.get(libCard.key) || [];
    const primarySpec = getMemberCounterSpec(libCard, libSkills, 'C3');
    const bonusSpec = getMemberBonusProcSpec(libCard, libSkills, 'C3');
    assert.equal(primarySpec?.kind, 'self_ex1_uses', '07 Light Libelle primary counter is self_ex1_uses');
    assert.equal(bonusSpec?.kind, 'awake_bonus_procs', '07 Light Libelle secondary counter is awake_bonus_procs');
    assert.equal(bonusSpec?.effectKind, 'enter_rush_double', '07 Light Libelle secondary counter tracks enter_rush_double');

    const runLibelleEx1 = (priorEx1, priorProcs = 0) => {
      const sL = createDefaultState();
      sL.teams[0].members[0] = { char: 'リィベル', face: '書を照らす光', tier: 'C3', ...noEnch };
      sL.exLoop.maxInitCounters = false;
      sL.exLoop.members[0].initCounter = priorEx1;
      sL.exLoop.members[0].initBonusProcs = priorProcs;
      sL.exLoop.timeline.steps = 3;
      sL.exLoop.timeline.initExOverride = 400;
      sL.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
      sL.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
      const tlL = simulateTimeline(dbIndex, sL.teams[0], sL.exLoop, evaluateDamage(dbIndex, sL), sL.raid);
      return [1, 2, 3].map((stNum) => evaluateTimelineDamage(dbIndex, sL, tlL, stNum, { includeStepSummaries: false }).charResults[0].skillHits);
    };
    assert.deepEqual(runLibelleEx1(0), [5, 5, 8], '07 Libelle priorEx1=0 -> hits [5, 5, 8]');
    assert.deepEqual(runLibelleEx1(1), [5, 8, 8], '07 Libelle priorEx1=1 -> hits [5, 8, 8]');
    assert.deepEqual(runLibelleEx1(2), [8, 8, 8], '07 Libelle priorEx1=2 (legacy backup) -> hits [8, 8, 8]');
  }

  // 08. Raid anchorStep out-of-bounds reports anchorFallback=true while preserving requestedAnchorStep, and recovers when expanded
  {
    const s08 = createDefaultState();
    s08.teams[0].members[0] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch };
    s08.exLoop.timeline.steps = 5;
    s08.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
    const tl5 = simulateTimeline(dbIndex, s08.teams[0], s08.exLoop, evaluateDamage(dbIndex, s08), s08.raid);
    const mapStart = buildRaidRowsFromTimeline(dbIndex, tl5, 'r1', 12, { anchorMode: 'start' });
    assert.equal(mapStart.anchorFallback, true, '08 start mode flags anchorFallback when step 12 > 5');
    assert.equal(mapStart.requestedAnchorStep, 12);
    assert.equal(mapStart.anchorStepNum, 1, '08 start mode falls back to step #1');
    const mapEnd = buildRaidRowsFromTimeline(dbIndex, tl5, 'r1', 12, { anchorMode: 'end' });
    assert.equal(mapEnd.anchorFallback, true, '08 end mode flags anchorFallback when step 12 > 5');
    assert.equal(mapEnd.anchorStepNum, 5, '08 end mode falls back to step #5');

    s08.exLoop.timeline.steps = 16;
    const tl16 = simulateTimeline(dbIndex, s08.teams[0], s08.exLoop, evaluateDamage(dbIndex, s08), s08.raid);
    const mapRecovered = buildRaidRowsFromTimeline(dbIndex, tl16, 'r1', 12, { anchorMode: 'start' });
    assert.equal(mapRecovered.anchorFallback, false, '08 expanding back to 16 clears anchorFallback');
    assert.equal(mapRecovered.anchorStepNum, 12, '08 expanding back to 16 restores step #12');
  }
});

test('v3.3.0 Codex 3.2.9 re-review & skill-text audit fixes (01/03/04/07/09/10/11/12/13/14/15/16 + enhanced triggers)', () => {
  const noEnch = {
    enchantType: '无',
    enchantVal: 0,
    normalEnchants: [
      { type: '无', val: 0 },
      { type: '无', val: 0 },
      { type: '无', val: 0 },
    ],
  };

  // 01. Same-name manual Raid leaderSlot persists across team switch, backup round-trip & slot reorder
  {
    const s01 = createDefaultState();
    s01.teams[0].members[0] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch }; // 闇 (non-adv vs 水)
    s01.teams[0].members[1] = { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3', ...noEnch }; // 水 (adv vs 水)
    s01.raid.adv1 = '水';
    s01.raid.adv2 = '';
    s01.raid.linkExLoop = false;
    s01.raid.rows[1] = {
      leader: 'フィオナ',
      leaderSlot: 1,
      actions: ['普通攻击', '普通攻击', '', '', ''],
      stepSubAttrs: ['', '', '', '', ''],
      stepGodFlags: [false, false, false, false, false],
    };
    const evalR01 = (st) => evaluateRaid(dbIndex, evaluateDamage(dbIndex, st), st.raid).rows[1].cut;
    assert.equal(evalR01(s01), 610, '01 manual leaderSlot=1 yields 610 cut');

    // Switch team 0 -> 1 -> 0
    switchActiveTeam(s01, 1);
    switchActiveTeam(s01, 0);
    assert.equal(s01.raid.rows[1].leaderSlot, 1, '01 leaderSlot survives team switch 0->1->0');
    assert.equal(evalR01(s01), 610, '01 cut stays 610 after team switch');

    // Export & import JSON backup round-trip
    const json01 = exportBackupJson(s01);
    const imp01 = importBackupJson(json01, createDefaultState());
    assert.equal(imp01.ok, true, '01 backup import succeeds');
    assert.equal(imp01.state.raid.rows[1].leaderSlot, 1, '01 leaderSlot survives backup export/import');
    assert.equal(evalR01(imp01.state), 610, '01 cut stays 610 after backup import');

    // Reorder slots 1 -> 0
    moveTeamSlot(imp01.state, 1, 0);
    assert.equal(imp01.state.raid.rows[1].leaderSlot, 0, '01 moveTeamSlot remaps leaderSlot 1->0');
    assert.equal(evalR01(imp01.state), 610, '01 cut stays 610 after slot swap');
  }

  // 03. Steady-state beat-by-beat stealth pulls (Shizuru EX1->EX2->Hitori EX1; Mineko uncharged vs charged EX1->Hitori EX1)
  {
    const sSh = createDefaultState();
    sSh.teams[0].members[0] = { char: 'シズル', face: '元気溌剌狐古忍者', tier: 'C3', ...noEnch };
    sSh.teams[0].members[1] = { char: 'ヒトリ', face: 'はにかみチシャ猫', tier: 'C3', ...noEnch };
    sSh.teams[0].members[2] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch };
    sSh.exLoop.timeStopReady = true;
    sSh.exLoop.steady.ctInterval = 5;
    sSh.exLoop.steady.beats = [
      { name: 'B1', actions: [{ slotIdx: 0, action: 'EX1' }] },
      { name: 'B2', actions: [{ slotIdx: 0, action: 'EX2' }] },
      { name: 'B3', actions: [{ slotIdx: 1, action: 'EX1' }] },
      { name: 'B4', actions: [{ slotIdx: 2, action: '普攻' }] },
    ];
    const stSh = analyzeSteadyLoop(dbIndex, sSh.teams[0], sSh.exLoop, evaluateDamage(dbIndex, sSh), sSh.raid);
    const b3Pulls = (stSh.beats[2].actions[0]?.notesGiven || []).map((p) => p.to);
    assert.deepEqual(b3Pulls, [2], '03 Shizuru EX2 clears stealth so Hitori EX1 pulls only slot 2 (Fiona), NOT slot 0 (Shizuru)');

    for (const charged of [false, true]) {
      const sMi = createDefaultState();
      sMi.teams[0].members[0] = { char: 'ミネコ', face: '星選の大怪盗', tier: 'C3', ...noEnch };
      sMi.teams[0].members[1] = { char: 'ヒトリ', face: 'はにかみチシャ猫', tier: 'C3', ...noEnch };
      sMi.teams[0].members[2] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch };
      sMi.exLoop.timeStopReady = true;
      sMi.exLoop.steady.ctInterval = 5;
      sMi.exLoop.steady.beats = [
        { name: 'B1', actions: [{ slotIdx: 0, action: 'EX1' }] },
        { name: 'B2', actions: [{ slotIdx: 1, action: 'EX1' }] },
        { name: 'B3', actions: [{ slotIdx: 2, action: '普攻' }] },
        { name: 'B4', actions: [{ slotIdx: 0, action: charged ? '蓄力' : '普攻' }] },
      ];
      const stMi = analyzeSteadyLoop(dbIndex, sMi.teams[0], sMi.exLoop, evaluateDamage(dbIndex, sMi), sMi.raid);
      const pulls = (stMi.beats[1].actions[0]?.notesGiven || []).map((p) => p.to);
      assert.deepEqual(
        pulls,
        charged ? [0, 2] : [2],
        `03 Mineko charged=${charged} steady Hitori EX1 pulls ${charged ? '[0,2]' : '[2]'}`,
      );
    }
  }

  // 04. Low-EX Meruel Aurora EX2+ downgraded to 普攻 still sets usesStunnedCostReduce=true so UI exposes per-step stunned selector
  {
    const s04 = createDefaultState();
    s04.teams[0].members[0] = { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3', ...noEnch };
    s04.raid.enemies = 5;
    s04.damage.enemyCount = 5;
    s04.exLoop.members[0].startAwake = true;
    s04.exLoop.members[0].limitBreakReducePct = 10;
    s04.exLoop.timeline.steps = 2;
    s04.exLoop.timeline.initExOverride = 150;
    s04.exLoop.timeline.stunnedEnemies = 0;
    s04.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
    s04.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
    const tlLow = simulateTimeline(dbIndex, s04.teams[0], s04.exLoop, evaluateDamage(dbIndex, s04), s04.raid);
    assert.equal(tlLow.steps[0].actions[0].executed, '普攻', '04 EX=150 with stunned=0 downgrades EX2+ (180) to 普攻');
    assert.equal(tlLow.steps[0].actions[0].usesStunnedCostReduce, true, '04 downgraded EX2+ still flags usesStunnedCostReduce=true');

    s04.exLoop.timeline.stepOverrides = { 1: { stunnedEnemies: 3 } };
    const tlStun3 = simulateTimeline(dbIndex, s04.teams[0], s04.exLoop, evaluateDamage(dbIndex, s04), s04.raid);
    assert.equal(tlStun3.steps[0].actions[0].executed, 'EX2+', '04 overriding Step 1 stunnedEnemies=3 restores EX2+');
    assert.equal(tlStun3.steps[0].actions[0].spent, 150, '04 EX2+ costs 150 EX at 3 stunned enemies');
  }

  // 07. v3.2.1 vs v3.2.8 リィベル|書を照らす光 initCounter -> initBonusProcs migration (active + inactive teams) & v3.3.0 round-trip
  {
    // Legacy v3.2.1 backup: scoreActionDefaultVersion absent -> initCounter='2' stays initCounter='2' (8 hits)
    const raw321 = JSON.parse(exportBackupJson(createDefaultState()));
    delete raw321.state.scoreActionDefaultVersion;
    delete raw321.state.counterSemanticVersion;
    raw321.state.teams[0].members[0] = { char: 'リィベル', face: '書を照らす光', tier: 'C3', ...noEnch };
    raw321.state.exLoop.members[0].initCounter = 2;
    raw321.state.exLoop.members[0].initBonusProcs = '';
    const imp321 = importBackupJson(JSON.stringify(raw321), createDefaultState());
    assert.equal(imp321.ok, true);
    assert.equal(imp321.state.exLoop.members[0].initCounter, 2, '07 v3.2.1 backup keeps initCounter=2');
    assert.equal(imp321.state.exLoop.members[0].initBonusProcs, '', '07 v3.2.1 backup keeps initBonusProcs empty');

    // v3.2.8 backup: scoreActionDefaultVersion===1, counterSemanticVersion absent -> migrates active & inactive teams
    const raw328 = JSON.parse(exportBackupJson(createDefaultState()));
    raw328.state.scoreActionDefaultVersion = 1;
    delete raw328.state.counterSemanticVersion;
    raw328.state.teams[0].members[0] = { char: 'リィベル', face: '書を照らす光', tier: 'C3', ...noEnch };
    raw328.state.exLoop.members[0].initCounter = 2;
    raw328.state.exLoop.members[0].initBonusProcs = '';
    raw328.state.teams[1].members[2] = { char: 'リィベル', face: '書を照らす光', tier: 'C3', ...noEnch };
    raw328.state.teams[1].workspace = structuredClone(raw328.state.teams[0].workspace || {
      skillRecords: [],
      skillSpecial: raw328.state.skillSpecial,
      damage: raw328.state.damage,
      raid: raw328.state.raid,
      exLoop: structuredClone(raw328.state.exLoop),
    });
    raw328.state.teams[1].workspace.exLoop.members[2].initCounter = 3;
    raw328.state.teams[1].workspace.exLoop.members[2].initBonusProcs = '';
    const imp328 = importBackupJson(JSON.stringify(raw328), createDefaultState());
    assert.equal(imp328.ok, true);
    assert.equal(imp328.state.counterSemanticVersion, 1, '07 migrated backup gets counterSemanticVersion=1');
    assert.equal(imp328.state.exLoop.members[0].initCounter, '', '07 v3.2.8 active team initCounter migrated to empty');
    assert.equal(imp328.state.exLoop.members[0].initBonusProcs, 2, '07 v3.2.8 active team initCounter=2 migrated to initBonusProcs=2');
    assert.equal(imp328.state.teams[1].workspace.exLoop.members[2].initCounter, '', '07 v3.2.8 inactive team initCounter migrated to empty');
    assert.equal(imp328.state.teams[1].workspace.exLoop.members[2].initBonusProcs, 3, '07 v3.2.8 inactive team initCounter=3 migrated to initBonusProcs=3');

    // v3.3.0 round-trip: explicit initCounter=2 + initBonusProcs=1 preserved untouched
    imp328.state.exLoop.members[0].initCounter = 2;
    imp328.state.exLoop.members[0].initBonusProcs = 1;
    const rt330 = importBackupJson(exportBackupJson(imp328.state), createDefaultState());
    assert.equal(rt330.state.exLoop.members[0].initCounter, 2, '07 v3.3.0 round-trip preserves initCounter=2');
    assert.equal(rt330.state.exLoop.members[0].initBonusProcs, 1, '07 v3.3.0 round-trip preserves initBonusProcs=1');
  }

  // 09. Manual Raid copied from EX freezes stepSubAttrs/stepGodFlags (immune to damage evalStep drift, persists & reorders)
  {
    const s09 = createDefaultState();
    s09.teams[0].members[0] = { char: 'アナ', face: 'ソルヴアーチャー', tier: 'C3', ...noEnch }; // 炎
    s09.teams[0].members[1] = { char: 'メルエル(ちぃ)', face: '勇恋邁進', tier: 'C3', ...noEnch }; // 水 -> gets 光 subAttr on EX1
    s09.raid.adv1 = '光';
    s09.raid.adv2 = '';
    s09.raid.linkExLoop = true;
    s09.exLoop.timeline.steps = 4;
    s09.exLoop.timeline.initExOverride = 400;
    s09.exLoop.timeline.initPositions = [0, 1, 0, 0, 0];
    s09.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    s09.exLoop.timeline.stepOverrides = { 2: { actions: { 1: 'EX1' } } };
    const tl09 = simulateTimeline(dbIndex, s09.teams[0], s09.exLoop, evaluateDamage(dbIndex, s09), s09.raid);
    const linkedRows = buildRaidRowsFromTimeline(dbIndex, tl09, 'r1', 1, { anchorMode: 'start' }).rows;
    assert.equal(linkedRows[1].stepSubAttrs[1], '光', '09 linked row records light subAttr for slot 1 at Step 2');

    // Copy to manual Raid table
    s09.raid.linkExLoop = false;
    s09.raid.rows = linkedRows.map((r) => ({
      leader: r.leader || '',
      leaderSlot: Number.isInteger(r.leaderSlot) ? r.leaderSlot : null,
      actions: [...r.actions],
      stepSubAttrs: Array.isArray(r.stepSubAttrs) ? [...r.stepSubAttrs] : ['', '', '', '', ''],
      stepGodFlags: Array.isArray(r.stepGodFlags) ? [...r.stepGodFlags] : [false, false, false, false, false],
    }));

    const evalR09 = (st) => evaluateRaid(dbIndex, evaluateDamage(dbIndex, st), st.raid).rows[1].cut;
    const cutBefore = evalR09(s09);
    assert.equal(cutBefore, 200, '09 Step 2 manual copied Raid cut is 200 (light subAttr active)');
    // Changing Damage tab subAttr or evalStep must NOT mutate manual row's frozen stepSubAttrs
    s09.damage.timelineEvalStep = 1;
    s09.damage.slots[1].subAttr = 'なし';
    const cutAfter = evalR09(s09);
    assert.equal(cutAfter, 200, '09 manual copied Raid cut does not drift when Damage subAttr/evalStep changes');

    // Survives team switch, backup round-trip, and slot swap
    switchActiveTeam(s09, 1);
    switchActiveTeam(s09, 0);
    assert.equal(s09.raid.rows[1].stepSubAttrs[1], '光', '09 stepSubAttrs survives team switch');
    const imp09 = importBackupJson(exportBackupJson(s09), createDefaultState());
    assert.equal(imp09.state.raid.rows[1].stepSubAttrs[1], '光', '09 stepSubAttrs survives backup round-trip');
    moveTeamSlot(imp09.state, 1, 2);
    assert.equal(imp09.state.raid.rows[1].stepSubAttrs[2], '光', '09 moveTeamSlot permutes stepSubAttrs 1->2');
    assert.equal(evalR09(imp09.state), 200, '09 cut preserved after slot swap');
  }

  // 10. ヒトリ|はにかみチシャ猫 EX1 (ATK) & EX2 (crit) strictly target stealthed allies only (incl. solo=0) in live & manual
  {
    const s10 = createDefaultState();
    s10.teams[0].members[0] = { char: 'ヒトリ', face: 'はにかみチシャ猫', tier: 'C3', ...noEnch };
    s10.teams[0].members[1] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch };
    s10.teams[0].members[2] = { char: 'シズル', face: '元気溌剌狐古忍者', tier: 'C3', ...noEnch };
    s10.teams[0].autoBaseStats = false;
    s10.exLoop.timeline.steps = 2;
    s10.exLoop.timeline.initExOverride = 400;
    s10.exLoop.timeline.initPositions = [1, 5, 0, 0, 0];
    s10.exLoop.timeline.defaultActions = ['EX1', '普攻', 'EX1', '普攻', '普攻'];
    const tl10 = simulateTimeline(dbIndex, s10.teams[0], s10.exLoop, evaluateDamage(dbIndex, s10), s10.raid);
    // Step 1: シズル EX1 (stealths slot 2); Step 2: ヒトリ EX1 (stealths right-1 = slot 1 -> stealthed = [1, 2], NOT slot 0!)
    const live10 = evaluateTimelineDamage(dbIndex, s10, tl10, 2, { includeStepSummaries: false });
    assert.deepEqual(
      [0, 1, 2].map((i) => live10.charResults[i].totalAtkPct),
      [0, 100, 100],
      '10 Hitori EX1 buffs only stealthed slots [1,2] -> [0, 100, 100] in live timeline',
    );
    const syn10 = buildSyncedSkillRecords(dbIndex, tl10, [], 30, 2, s10.damage);
    const s10Man = structuredClone(s10);
    s10Man.skillRecords = syn10.records;
    s10Man.damage.sourceMode = 'manual';
    const man10 = evaluateDamage(dbIndex, s10Man);
    assert.deepEqual(
      [0, 1, 2].map((i) => man10.charResults[i].totalAtkPct),
      [0, 100, 100],
      '10 Hitori EX1 synced manual records match [0, 100, 100]',
    );

    // Solo Hitori EX2: stealth cannot trigger solo -> 0% crit bonus (critPct = 150%) in live & manual
    const s10Solo = createDefaultState();
    s10Solo.teams[0].members[0] = { char: 'ヒトリ', face: 'はにかみチシャ猫', tier: 'C3', ...noEnch };
    s10Solo.teams[0].autoBaseStats = false;
    s10Solo.exLoop.timeline.steps = 2;
    s10Solo.exLoop.timeline.initExOverride = 400;
    s10Solo.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
    s10Solo.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
    const tlSolo = simulateTimeline(dbIndex, s10Solo.teams[0], s10Solo.exLoop, evaluateDamage(dbIndex, s10Solo), s10Solo.raid);
    const liveSolo = evaluateTimelineDamage(dbIndex, s10Solo, tlSolo, 2, { includeStepSummaries: false });
    assert.equal(liveSolo.charResults[0].critPct, 150, '10 solo Hitori EX2 grants 0% crit bonus (150%) in live mode');
    s10Solo.skillRecords = [{ char: 'ヒトリ', face: 'はにかみチシャ猫', skill: 'EX2', uses: 1, target: '自动', overrides: {} }];
    assert.equal(evaluateDamage(dbIndex, s10Solo).charResults[0].critPct, 150, '10 solo Hitori EX2 grants 0% crit bonus in manual mode');
  }

  // 11. クーシェン|空神メイド化計画|EX2 reactive barrier-hit ATK buff: 0% before hit, durationCt=30, not synced to manual
  {
    const s11 = createDefaultState();
    s11.teams[0].members[0] = { char: 'クーシェン', face: '空神メイド化計画', tier: 'C3', ...noEnch };
    s11.teams[0].autoBaseStats = false;
    s11.exLoop.timeline.steps = 2;
    s11.exLoop.timeline.initExOverride = 400;
    s11.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
    s11.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
    const tl11 = simulateTimeline(dbIndex, s11.teams[0], s11.exLoop, evaluateDamage(dbIndex, s11), s11.raid);
    const live11 = evaluateTimelineDamage(dbIndex, s11, tl11, 2, { includeStepSummaries: false });
    assert.equal(live11.charResults[0].totalAtkPct, 0, '11 Kushan EX2 reactive ATK buff contributes 0% before barrier hit');
    const kushBuff = (live11.timelineEval.buffInstances || []).find((b) => b.sourceLabel.includes('クーシェン') && b.type === '加攻');
    assert.equal(kushBuff?.durationCt, 30, '11 Kushan EX2 ATK buff durationCt is 30CT');
    const syn11 = buildSyncedSkillRecords(dbIndex, tl11, [], 30, 2, s11.damage);
    const kushRec = syn11.records.find((r) => r.char === 'クーシェン' && r.skill === 'EX2');
    assert.equal(kushRec, undefined, '11 Kushan EX2 reactive ATK buff is not synced as active ATK in manual records');
  }

  // 12 + Stage-1 bonus: Charged リーナ|ズタズタシスター EX2 (330% x 10 + RUSH+2), リーナ|バキバキシスター EX2 subAttr>=2, ルネア|創世のアストレア EX2+ EX>=300
  {
    const runRina = (act1, act2) => {
      const sR = createDefaultState();
      sR.teams[0].members[0] = { char: 'リーナ', face: 'ズタズタシスター', tier: 'C3', ...noEnch };
      sR.teams[0].autoBaseStats = false;
      sR.exLoop.timeline.steps = 2;
      sR.exLoop.timeline.initExOverride = 400;
      sR.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
      sR.exLoop.timeline.raidAdvRushOnly = false;
      sR.exLoop.timeline.stepOverrides = { 1: { actions: { 0: act1 } }, 2: { actions: { 0: act2 } } };
      const tlR = simulateTimeline(dbIndex, sR.teams[0], sR.exLoop, evaluateDamage(dbIndex, sR), sR.raid);
      const liveR = evaluateTimelineDamage(dbIndex, sR, tlR, 2, { includeStepSummaries: false });
      const synR = buildSyncedSkillRecords(dbIndex, tlR, [], 30, 2, sR.damage);
      const smR = structuredClone(sR);
      smR.skillRecords = synR.records;
      smR.damage.sourceMode = 'manual';
      synR.damageSnapshot.slots.forEach((v, j) => Object.assign(smR.damage.slots[j], v));
      const manR = evaluateDamage(dbIndex, smR);
      return {
        rush: tlR.steps[1].rushAfter,
        liveRate: liveR.charResults[0].skillBaseRate,
        liveHits: liveR.charResults[0].skillHits,
        liveExp: liveR.charResults[0].skillExp,
        manRate: manR.charResults[0].skillBaseRate,
        manHits: manR.charResults[0].skillHits,
        manExp: manR.charResults[0].skillExp,
      };
    };
    const rUnch = runRina('普攻', 'EX2');
    assert.deepEqual([rUnch.liveRate, rUnch.liveHits, rUnch.manRate, rUnch.manHits], [300, 8, 300, 8], '12 uncharged Rina EX2 is 300% x 8');
    const rChBase = runRina('蓄力', 'EX2');
    const rChEnh = runRina('蓄力', 'EX2（强化）');
    assert.deepEqual([rChBase.liveRate, rChBase.liveHits, rChBase.rush], [330, 10, 11], '12 charged Rina base EX2 upgrades to 330% x 10 and +10 RUSH (1 normal + 10 hits = 11)');
    assert.equal(rChBase.rush, rChEnh.rush, '12 charged Rina base EX2 matches EX2（强化） RUSH');
    assert.equal(rChBase.liveExp, rChEnh.liveExp, '12 charged Rina base EX2 matches EX2（强化） skillExp');
    assert.equal(rChBase.manExp, rChBase.liveExp, '12 charged Rina base EX2 synced manual matches live skillExp');

    // Stage-1 bonus A: リーナ|バキバキシスター EX2 upgrades 675% -> 750% when >=2 allies have subAttr
    const sBaki = createDefaultState();
    sBaki.teams[0].members[0] = { char: 'リーナ', face: 'バキバキシスター', tier: 'C3', ...noEnch };
    sBaki.teams[0].members[1] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch };
    sBaki.damage.slots[0].skill = 'EX2';
    sBaki.skillSpecial.subAttrManual = ['炎', '', '', '', ''];
    assert.equal(evaluateDamage(dbIndex, sBaki).charResults[0].skillBaseRate, 675, 'Bonus A: Rina Bakibaki EX2 stays 675% with 1 subAttr ally');
    sBaki.skillSpecial.subAttrManual = ['炎', '水', '', '', ''];
    assert.equal(evaluateDamage(dbIndex, sBaki).charResults[0].skillBaseRate, 750, 'Bonus A: Rina Bakibaki EX2 upgrades to 750% with 2 subAttr allies');

    // Stage-1 bonus B: ルネア|創世のアストレア EX2+ Clause-2 upgrades 72% -> 84% when EX >= 300 in timeline & synced manual
    const runLunea = (initEx) => {
      const sLun = createDefaultState();
      sLun.teams[0].members[0] = { char: 'ルネア', face: '創世のアストレア', tier: 'C3', ...noEnch };
      sLun.exLoop.members[0].startAwake = true;
      sLun.exLoop.timeline.steps = 1;
      sLun.exLoop.timeline.initExOverride = initEx;
      sLun.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
      sLun.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
      const tlLun = simulateTimeline(dbIndex, sLun.teams[0], sLun.exLoop, evaluateDamage(dbIndex, sLun), sLun.raid);
      const liveLun = evaluateTimelineDamage(dbIndex, sLun, tlLun, 1, { includeStepSummaries: false });
      const synLun = buildSyncedSkillRecords(dbIndex, tlLun, [], 30, 1, sLun.damage);
      return { liveRate: liveLun.charResults[0].skillBaseRate, synSkill: synLun.damageSnapshot.slots[0].skill };
    };
    assert.deepEqual(runLunea(250), { liveRate: 72, synSkill: 'EX2+' }, 'Bonus B: Lunea EX2+ stays 72% / EX2+ at EX=250');
    assert.deepEqual(runLunea(300), { liveRate: 84, synSkill: 'EX2+（强化）' }, 'Bonus B: Lunea EX2+ upgrades to 84% / EX2+（强化） at EX=300');
  }

  // 13 & 14. メルエル【極光】 & イクシリオン【チョコ】 Sister actives use trigger-time stunnedEnemies & 神族/水 targeting
  {
    const runStunSis = (sisName, stunnedVal) => {
      const sS = createDefaultState();
      sS.teams[0].sister1 = sisName;
      sS.teams[0].sister2 = '';
      sS.teams[0].autoBaseStats = false;
      sS.teams[0].members[0] = { char: 'アルテ', face: '天才美少女藝術家', tier: 'C3', ...noEnch }; // 炎/人間
      sS.teams[0].members[1] = { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', tier: 'C3', ...noEnch }; // 光/神族・魔族
      sS.teams[0].members[2] = { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3', ...noEnch }; // 水/人間
      sS.raid.enemies = 5;
      sS.damage.enemyCount = 5;
      sS.exLoop.timeline.steps = 2;
      sS.exLoop.timeline.initExOverride = 400;
      sS.exLoop.timeline.stunnedEnemies = stunnedVal;
      sS.exLoop.timeline.sisterInitGauge = 100;
      sS.exLoop.timeline.initPositions = [0, 5, 5, 0, 0];
      sS.exLoop.timeline.defaultActions = ['EX1', '普攻', '普攻', '普攻', '普攻'];
      sS.exLoop.timeline.stepOverrides = { 1: { stunBreak: { 0: true } } };
      const tlS = simulateTimeline(dbIndex, sS.teams[0], sS.exLoop, evaluateDamage(dbIndex, sS), sS.raid);
      const liveS = evaluateTimelineDamage(dbIndex, sS, tlS, 1, { includeStepSummaries: false });
      const activeInst = (liveS.timelineEval.buffInstances || []).find((b) => b.skillKey?.includes('アクティブ') && b.type === '加攻');
      return {
        val: activeInst?.value,
        targets: activeInst?.appliesTo?.slice(0, 3),
      };
    };
    const mer1 = runStunSis('メルエル【極光】', 1);
    const mer3 = runStunSis('メルエル【極光】', 3);
    assert.equal(mer1.val, 150, '13 Meruel Sister at 1 stunned gives +150%');
    assert.equal(mer3.val, 250, '13 Meruel Sister at 3 stunned gives +250%');
    assert.deepEqual(mer3.targets, [false, true, false], '13 Meruel Sister targets only 神族 (slot 1)');

    const ix1 = runStunSis('イクシリオン【チョコ】', 1);
    const ix5 = runStunSis('イクシリオン【チョコ】', 5);
    assert.equal(ix1.val, 180, '13/14 Ixion Choco Sister at 1 stunned gives +180%');
    assert.equal(ix5.val, 300, '13/14 Ixion Choco Sister at 5 stunned gives +300%');
    assert.deepEqual(ix5.targets, [false, true, true], '14 Ixion Choco Sister strictly targets 神族/水 ([false, true, true])');
  }

  // 15 & 16. イレーナ【Xmas】 trigger gating + one-time +30% ATK & +30% remaining CT enhancement (live + synced manual)
  {
    // 15: ヴィーナス《神光》 EX2+ ATK buff requires 人間/神族>=3 -> triggers 0 / 0 / 1 for 1 / 2 / 3 members
    for (const [cnt, expTrig] of [[1, 0], [2, 0], [3, 1]]) {
      const s15 = createDefaultState();
      s15.teams[0].sister1 = 'イレーナ【Xmas】';
      s15.teams[0].sister2 = '';
      s15.teams[0].members[0] = { char: 'ヴィーナス《神光》', face: 'ノヴァゴッデス', tier: 'C3', ...noEnch }; // 神族
      if (cnt >= 2) s15.teams[0].members[1] = { char: 'フィオナ', face: '流星の姫君', tier: 'C3', ...noEnch }; // 人間
      if (cnt >= 3) s15.teams[0].members[2] = { char: 'アルテ', face: '天才美少女藝術家', tier: 'C3', ...noEnch }; // 人間
      s15.exLoop.members[0].startAwake = true;
      s15.exLoop.timeline.steps = 1;
      s15.exLoop.timeline.initExOverride = 400;
      s15.exLoop.timeline.sisterInitGauge = 100;
      s15.exLoop.timeline.initPositions = [0, 5, 5, 0, 0];
      s15.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
      const tl15 = simulateTimeline(dbIndex, s15.teams[0], s15.exLoop, evaluateDamage(dbIndex, s15), s15.raid);
      assert.equal(tl15.steps[0].sisterEvents.length, expTrig, `15 Irena Xmas triggers ${expTrig} times with ${cnt} Human/God allies`);
    }

    // 15: クーシェン EX2 reactive barrier buff does NOT trigger イレーナ【Xmas】
    const s15K = createDefaultState();
    s15K.teams[0].sister1 = 'イレーナ【Xmas】';
    s15K.teams[0].sister2 = '';
    s15K.teams[0].members[0] = { char: 'クーシェン', face: '空神メイド化計画', tier: 'C3', ...noEnch };
    s15K.exLoop.timeline.steps = 1;
    s15K.exLoop.timeline.initExOverride = 400;
    s15K.exLoop.timeline.sisterInitGauge = 100;
    s15K.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
    s15K.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
    const tl15K = simulateTimeline(dbIndex, s15K.teams[0], s15K.exLoop, evaluateDamage(dbIndex, s15K), s15K.raid);
    assert.equal(tl15K.steps[0].sisterEvents.length, 0, '15 Kushan EX2 reactive barrier buff does NOT trigger Irena Xmas');

    // 16: Pre-existing & same-step Fiona EX2 enhanced +30% ATK (327->357) & +30% remCT (21->27, 40->52), once per layer, live == synced manual
    const s16 = createDefaultState();
    s16.teams[0].sister1 = 'イレーナ【Xmas】';
    s16.teams[0].sister2 = '';
    s16.teams[0].autoBaseStats = false;
    s16.teams[0].members[0] = { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3', atk: 3500, hp: 10000, ...noEnch };
    s16.exLoop.timeline.steps = 4;
    s16.exLoop.timeline.initExOverride = 400;
    s16.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
    s16.exLoop.timeline.defaultActions = ['普攻', '普攻', '普攻', '普攻', '普攻'];
    s16.exLoop.timeline.stepOverrides = { 1: { actions: { 0: 'EX2' }, sister1Trigger: 'off' }, 2: { actions: { 0: 'EX2' }, sister1Trigger: 'auto' } };
    s16.exLoop.timeline.sisterInitGauge = 100; // Step 1 (T0) off -> no trigger; Step 2 (T19) auto -> triggers & enhances BOTH T0 (21->27) & T19 (40->52)
    const tl16 = simulateTimeline(dbIndex, s16.teams[0], s16.exLoop, evaluateDamage(dbIndex, s16), s16.raid);
    assert.equal(tl16.steps[0].sisterEvents.length, 0, '16 Step 1 (T0) does not trigger Irena yet');
    assert.equal(tl16.steps[1].sisterEvents.length, 1, '16 Step 2 (T19) triggers Irena');
    const dmgT19 = evaluateTimelineDamage(dbIndex, s16, tl16, 2, { includeStepSummaries: false });
    const fionaBuffsT19 = dmgT19.timelineEval.buffInstances.filter((b) => b.sourceLabel === 'フィオナ EX2').map((b) => [b.value, b.remainingCt]);
    assert.deepEqual(fionaBuffsT19, [[357, 27], [357, 52]], '16 T19 trigger enhances both T0 (357/27) and T19 (357/52)');

    // Step 3 (T38, 普攻): live & synced manual normalExp match exactly!
    const dmgT38 = evaluateTimelineDamage(dbIndex, s16, tl16, 3, { includeStepSummaries: false });
    const synT38 = buildSyncedSkillRecords(dbIndex, tl16, [], 30, 3, s16.damage);
    const smT38 = structuredClone(s16);
    smT38.skillRecords = synT38.records;
    smT38.damage.sourceMode = 'manual';
    synT38.damageSnapshot.slots.forEach((v, j) => Object.assign(smT38.damage.slots[j], v));
    assert.equal(evaluateDamage(dbIndex, smT38).charResults[0].normalExp, dmgT38.charResults[0].normalExp, '16 Step 3 synced manual matches live normalExp');

    // Step 4 (T57, 普攻): T0 layer expired (27+19=46 <= 57), T19 layer alive (52+19=71 > 57 -> 14CT left), live == synced manual!
    const dmgT57 = evaluateTimelineDamage(dbIndex, s16, tl16, 4, { includeStepSummaries: false });
    const fionaBuffsT57 = dmgT57.timelineEval.buffInstances.filter((b) => b.sourceLabel === 'フィオナ EX2').map((b) => [b.value, b.remainingCt]);
    assert.deepEqual(fionaBuffsT57, [[357, 0], [357, 14]], '16 at T57 T0 layer expired (0) while T19 layer still has 14CT left');
    const synT57 = buildSyncedSkillRecords(dbIndex, tl16, [], 30, 4, s16.damage);
    const smT57 = structuredClone(s16);
    smT57.skillRecords = synT57.records;
    smT57.damage.sourceMode = 'manual';
    synT57.damageSnapshot.slots.forEach((v, j) => Object.assign(smT57.damage.slots[j], v));
    assert.equal(evaluateDamage(dbIndex, smT57).charResults[0].normalExp, dmgT57.charResults[0].normalExp, '16 Step 4 synced manual matches live normalExp');
  }
});

test('Kourei New Year EX2+ cuts one target shield at its variable rate, EX1 and EX2 only count the normal attack', () => {
  const state = createDefaultState();
  Object.assign(state.teams[0].members[0], { char: '煌嶺', face: '女帝新春モード', tier: 'C3' });
  state.damage.slots[0].skill = 'EX2+';
  const dmg = evaluateDamage(dbIndex, state);
  assert.equal(dmg.charResults[0].skillTotalRate, 3000);
  const rows = [null, ...['EX1', 'EX2', 'EX2+'].map(action => ({ actions: [action] }))];
  for (const [adv1, mult] of [['', 1], ['水', 10]]) {
    const raid = evaluateRaid(dbIndex, dmg, { round: 'r1', adv1, adv2: '', enemies: 5, rows });
    assert.deepEqual(raid.rows.slice(1, 4).map(r => r.perChar[0]), [10, 10, 20].map(cut => cut * mult));
  }
});

test('v3.3.1 data update (2026-12-28): 081002 グロリア「大胆な晴れ着姿？」 & 115002 シノ「楚々として艶やか」', () => {
  const noEnch = {
    enchantType: '无',
    enchantVal: 0,
    normalEnchants: [
      { type: '无', val: 0 },
      { type: '无', val: 0 },
      { type: '无', val: 0 },
    ],
  };

  // 1. Card & Lv60 accessory integrity
  const gloria = dbIndex.cardByKey.get('グロリア|大胆な晴れ着姿？');
  const shino = dbIndex.cardByKey.get('シノ|楚々として艶やか');
  assert.ok(gloria && shino, 'Both new cards exist in database.json');
  assert.equal(gloria.stats.hp, 17001);
  assert.equal(gloria.stats.atk, 2500);
  assert.equal(gloria.stats.exUp, 152);
  assert.equal(gloria.accessory.exUp, 35);
  assert.equal(gloria.accessory.ctDelta, -2);
  assert.equal(shino.stats.hp, 4199);
  assert.equal(shino.stats.atk, 2010);
  assert.equal(shino.stats.exUp, 85);
  assert.equal(shino.accessory.atk, 846);

  // 2. Gloria EX1 reactive カウンター[節制] must NOT grant proactive EX cost reduction; EX2 gives 45%x9=405% ATK to 水/神族 & pulls 5 notes
  const glEx1 = dbIndex.skillByKey.get('グロリア|大胆な晴れ着姿？|EX1');
  const glEx2 = dbIndex.skillByKey.get('グロリア|大胆な晴れ着姿？|EX2');
  assert.equal(glEx1.loop.exCostReduce.length, 0, 'Gloria EX1 reactive counter[節制] is excluded from proactive EX cost reduce');
  assert.equal(glEx2.loop.notesAdvance.length, 1, 'Gloria EX2 has 5-note pull for 水/神族');
  assert.deepEqual(glEx2.loop.notesAdvance[0].target.filter.slice().sort(), ['水', '神族']);
  {
    const sGl = createDefaultState();
    sGl.teams[0].members[0] = { char: 'グロリア', face: '大胆な晴れ着姿？', tier: 'C3', ...noEnch }; // 水/神族
    sGl.teams[0].members[1] = { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3', ...noEnch }; // 水/人間
    sGl.teams[0].members[2] = { char: 'アルテ', face: '天才美少女藝術家', tier: 'C3', ...noEnch }; // 炎/人間
    sGl.teams[0].autoBaseStats = false;
    sGl.skillRecords = [{ char: 'グロリア', face: '大胆な晴れ着姿？', skill: 'EX2', uses: 1, target: '自动', overrides: {} }];
    const dGl = evaluateDamage(dbIndex, sGl);
    assert.deepEqual(
      [0, 1, 2].map((i) => dGl.charResults[i].totalAtkPct),
      [405, 405, 0],
      'Gloria EX2 grants 45%x9=405% ATK strictly to 水/神族 allies',
    );
  }

  // 3. Shino 祝砲状態 + 星力共鳴[水] (7% EX refund x3 while active, max 2x/battle, clears leftover procs on EX2+ exit)
  {
    const spec = parseUniqueStateSpec(shino);
    assert.ok(spec && spec.name === '祝砲状態' && spec.maxGauge === 10, 'Shino unique state parses as 祝砲状態 maxGauge=10');
    assert.equal(spec.chargeRule.kind, 'filtered_ex_1_2');
    assert.deepEqual(spec.chargeRule.filter, ['水']);
    const srEf = spec.onEnterEffects.find((e) => e.kind === 'star_resonance_water');
    assert.ok(srEf && srEf.attr === '水' && srEf.pct === 7 && srEf.uses === 3 && srEf.maxProcs === 2 && srEf.clearOnExit);

    const sSh = createDefaultState();
    sSh.teams[0].members[0] = { char: 'シノ', face: '楚々として艶やか', tier: 'C3', ...noEnch }; // 水/人間
    sSh.teams[0].members[1] = { char: 'フィオナ', face: '渚の星徒会長', tier: 'C3', ...noEnch }; // 水/人間
    sSh.teams[0].members[2] = { char: 'アルテ', face: '天才美少女藝術家', tier: 'C3', ...noEnch }; // 炎/人間
    sSh.exLoop.members[0].startAwake = true; // enters 祝砲状態 -> grants 星力共鳴[水] x3 (1/2)
    sSh.exLoop.members[0].limitBreakReducePct = 0;
    sSh.exLoop.members[1].limitBreakReducePct = 0;
    sSh.exLoop.members[2].limitBreakReducePct = 0;
    sSh.exLoop.timeline.steps = 4;
    sSh.exLoop.timeline.initExOverride = 400;
    sSh.exLoop.timeline.initPositions = [5, 0, 1, 0, 0];
    sSh.exLoop.timeline.defaultActions = ['普攻', 'EX2', 'EX2', '普攻', '普攻'];
    // Step 1: Water Fiona EX2 (200 EX -> +14 EX refund, 2 left)
    // Step 2: Fire Arte EX2 (non-Water -> 0 refund, still 2 left!)
    // Step 3: Shino EX2+ (200 EX -> +14 EX refund, 1 left -> exits 祝砲状態 -> remaining 1 proc cleared to 0!)
    sSh.exLoop.timeline.stepOverrides = { 3: { actions: { 0: 'EX2' } } };
    const tlSh = simulateTimeline(dbIndex, sSh.teams[0], sSh.exLoop, evaluateDamage(dbIndex, sSh), sSh.raid);
    assert.equal(tlSh.steps[0].extraStates.starResonanceByAttr['水']?.left, 2, 'Water EX2 consumes 1 proc of 星力共鳴[水] (3->2)');
    assert.ok((tlSh.steps[0].exTrace || []).some((t) => String(t.detail || '').includes('星共鳴+14(水余2)')), 'Water 200 EX refunds +14 EX');
    assert.equal(tlSh.steps[1].extraStates.starResonanceByAttr['水']?.left, 2, 'Fire EX2 does NOT consume 星力共鳴[水]');
    assert.equal(tlSh.steps[2].actions[0].executed, 'EX2+', 'Shino executes EX2+ in 祝砲状態');
    assert.equal(tlSh.steps[2].extraStates.starResonanceByAttr['水']?.left, 0, 'Exiting 祝砲状態 clears remaining 星力共鳴[水] procs to 0');
  }

  // 4. Shino EX2 / EX2+ Unison>=2 神族/魔族 crit bonuses (+10% each, Water-only) & EX2+ Unison>=3 self-only +50% stun (live & synced manual)
  {
    const runShinoUnison = (partnerCards, skill = 'EX2+') => {
      const sU = createDefaultState();
      sU.teams[0].members[0] = { char: 'シノ', face: '楚々として艶やか', tier: 'C3', ...noEnch }; // 水/人間
      partnerCards.forEach(([ch, fa], idx) => {
        sU.teams[0].members[idx + 1] = { char: ch, face: fa, tier: 'C3', ...noEnch };
      });
      sU.teams[0].autoBaseStats = false;
      sU.exLoop.members[0].startAwake = skill === 'EX2+';
      sU.exLoop.timeline.steps = 2;
      sU.exLoop.timeline.initExOverride = 400;
      sU.exLoop.timeline.initPositions = [0, 0, 0, 0, 0];
      sU.exLoop.timeline.defaultActions = ['EX2', '普攻', '普攻', '普攻', '普攻'];
      const tlU = simulateTimeline(dbIndex, sU.teams[0], sU.exLoop, evaluateDamage(dbIndex, sU), sU.raid);
      const liveU = evaluateTimelineDamage(dbIndex, sU, tlU, 1, { includeStepSummaries: false });
      const synU = buildSyncedSkillRecords(dbIndex, tlU, [], 30, 1, sU.damage);
      const smU = structuredClone(sU);
      smU.skillRecords = synU.records;
      smU.damage.sourceMode = 'manual';
      synU.damageSnapshot.slots.forEach((v, j) => Object.assign(smU.damage.slots[j], v));
      const manU = evaluateDamage(dbIndex, smU);
      return {
        liveCrit: [0, 1, 2].map((i) => liveU.charResults[i].critPct),
        manCrit: [0, 1, 2].map((i) => manU.charResults[i].critPct),
        liveStun: [0, 1, 2].map((i) => liveU.charResults[i].stunPct),
        manStun: [0, 1, 2].map((i) => manU.charResults[i].stunPct),
      };
    };

    // Solo Shino EX2+: no Unison>=2 -> crit +60% (210%), stun +0% (200%)
    const solo = runShinoUnison([]);
    assert.equal(solo.liveCrit[0], 210, 'Solo Shino EX2+ gets base +60% crit (210%)');
    assert.equal(solo.manCrit[0], 210, 'Solo Shino EX2+ synced manual matches 210% crit');
    assert.equal(solo.liveStun[0], 200, 'Solo Shino EX2+ gets 0% stun bonus (200%)');

    // 2-unit Unison with 水/神族 (グロリア): 神族 present -> Water gets 60+10=70% (220%), still <3 Unison -> stun 200%
    const uniGod = runShinoUnison([['グロリア', '大胆な晴れ着姿？']]);
    assert.deepEqual(uniGod.liveCrit.slice(0, 2), [220, 220], '2-Unison with 神族 gives Water allies 220% crit');
    assert.deepEqual(uniGod.manCrit.slice(0, 2), [220, 220], '2-Unison with 神族 synced manual matches 220% crit');
    assert.equal(uniGod.liveStun[0], 200, '2-Unison does NOT trigger 3-Unison stun bonus');

    // 3-unit Unison with 水/神族 (グロリア) + 雷/魔族 (アニマ): 神族+魔族 BOTH present -> Water gets 60+10+10=80% (230%), non-Water gets 150%, Shino ONLY gets +50% stun (250% vs 200%)!
    const uniBoth = runShinoUnison([
      ['グロリア', '大胆な晴れ着姿？'], // 水/神族
      ['アニマ', '救世の錬金術師'], // 雷/魔族 (non-Water!)
    ]);
    assert.deepEqual(uniBoth.liveCrit, [230, 230, 150], '3-Unison with 神族+魔族 gives Water 230% crit and non-Water 150%');
    assert.deepEqual(uniBoth.manCrit, [230, 230, 150], '3-Unison with 神族+魔族 synced manual matches [230, 230, 150]');
    assert.deepEqual(uniBoth.liveStun, [250, 200, 200], '3-Unison EX2+ grants +50% stun strictly to Shino self (250%), NOT Water teammate');
    assert.deepEqual(uniBoth.manStun, [250, 200, 200], '3-Unison EX2+ synced manual stun matches [250, 200, 200]');
  }
});
