// Pure-Canvas Offline EX-Loop Axis Image Exporter (Zero External Dependencies)
// Works 100% offline under file://, desktop browsers, and mobile WebViews.
import {
  APP_AUTHOR,
  APP_VERSION,
  DATA_DATE,
  EX_GAUGE_MAX,
  formatSisterBaseAtkBadge,
} from '../engine/constants.js';
import { evaluateTimelineDamage } from '../engine/damageEngine.js';
import { resolveEnemyTargets } from '../engine/enemyNotes.js';
import { buildLoopMembers, isAbyssMember, simulateTimeline } from '../engine/exLoopEngine.js';
import { evaluateRaidScore, resolveRaidTimelinePlan } from '../engine/raidEngine.js';

const AXIS_EXP_CIRCLED_NUMS = ['①', '②', '③', '④', '⑤'];
const AXIS_EXP_PROF_SHORT = { アタック: 'ATK', ディフェンス: 'DEF', ヒール: 'HEAL', スピード: 'SPD', サポート: 'SUP' };

const AXIS_EXP_FONT_SANS = '"Segoe UI", "PingFang SC", "Microsoft YaHei", "Hiragino Sans", "Yu Gothic UI", -apple-system, BlinkMacSystemFont, sans-serif';
const AXIS_EXP_FONT_MONO = '"Cascadia Code", "JetBrains Mono", "Consolas", "Microsoft YaHei", monospace';

const AXIS_EXP_PALETTES = {
  dark: {
    bgPage: '#080d1a',
    bgCard: '#10182b',
    bgSub: '#141e35',
    bgRowEven: '#0e1628',
    bgRowOdd: '#121c32',
    bgHeader: '#13203b',
    bgHeadGradA: '#132140',
    bgHeadGradB: '#191938',
    bgLoopHit: 'rgba(56, 211, 159, 0.11)',
    bgUnisonWait: 'rgba(56, 201, 224, 0.09)',
    bgRaidS1: 'rgba(99, 144, 255, 0.07)',
    bgRaidS2: 'rgba(157, 123, 255, 0.08)',
    bgRaidBreak: 'rgba(56, 211, 159, 0.13)',
    border: '#1e2d4d',
    borderStrong: '#2c4170',
    borderSubtle: 'rgba(99, 144, 255, 0.14)',
    text: '#e8edf8',
    textSub: '#b6c4df',
    textMuted: '#7e90b3',
    accent: '#6390ff',
    accentSoft: 'rgba(99, 144, 255, 0.18)',
    accentBorder: 'rgba(99, 144, 255, 0.42)',
    gold: '#f6c756',
    goldSoft: 'rgba(246, 199, 86, 0.17)',
    goldBorder: 'rgba(246, 199, 86, 0.42)',
    purple: '#a688ff',
    purpleSoft: 'rgba(157, 123, 255, 0.19)',
    purpleBorder: 'rgba(157, 123, 255, 0.44)',
    green: '#38d39f',
    greenSoft: 'rgba(56, 211, 159, 0.16)',
    greenBorder: 'rgba(56, 211, 159, 0.42)',
    red: '#ff6b7a',
    redSoft: 'rgba(255, 107, 122, 0.17)',
    redBorder: 'rgba(255, 107, 122, 0.42)',
    amber: '#f5a623',
    amberSoft: 'rgba(245, 166, 35, 0.18)',
    amberBorder: 'rgba(245, 166, 35, 0.42)',
    cyan: '#38c9e0',
    cyanSoft: 'rgba(56, 201, 224, 0.16)',
    cyanBorder: 'rgba(56, 201, 224, 0.42)',
    mutedSoft: 'rgba(126, 144, 179, 0.14)',
    mutedBorder: 'rgba(126, 144, 179, 0.30)',
    el: {
      炎: { fg: '#ff7b7b', bg: 'rgba(255,118,118,0.16)', bd: 'rgba(255,118,118,0.42)' },
      水: { fg: '#5bbcff', bg: 'rgba(79,184,255,0.16)', bd: 'rgba(79,184,255,0.42)' },
      雷: { fg: '#ffd452', bg: 'rgba(255,212,82,0.16)', bd: 'rgba(255,212,82,0.42)' },
      光: { fg: '#fff0a6', bg: 'rgba(255,240,166,0.16)', bd: 'rgba(255,240,166,0.42)' },
      闇: { fg: '#c88cff', bg: 'rgba(200,140,255,0.16)', bd: 'rgba(200,140,255,0.42)' },
    },
  },
  light: {
    bgPage: '#eef2fa',
    bgCard: '#ffffff',
    bgSub: '#f4f7fc',
    bgRowEven: '#ffffff',
    bgRowOdd: '#f7f9fd',
    bgHeader: '#eaf0fb',
    bgHeadGradA: '#e8effd',
    bgHeadGradB: '#f1ecfd',
    bgLoopHit: 'rgba(10, 150, 105, 0.10)',
    bgUnisonWait: 'rgba(11, 132, 158, 0.08)',
    bgRaidS1: 'rgba(47, 98, 230, 0.07)',
    bgRaidS2: 'rgba(111, 71, 230, 0.08)',
    bgRaidBreak: 'rgba(10, 150, 105, 0.12)',
    border: '#cdd7ea',
    borderStrong: '#aebed8',
    borderSubtle: 'rgba(47, 98, 230, 0.12)',
    text: '#141d30',
    textSub: '#354563',
    textMuted: '#5f6f8e',
    accent: '#2f62e6',
    accentSoft: 'rgba(47, 98, 230, 0.11)',
    accentBorder: 'rgba(47, 98, 230, 0.34)',
    gold: '#a66d04',
    goldSoft: 'rgba(180, 121, 8, 0.12)',
    goldBorder: 'rgba(180, 121, 8, 0.34)',
    purple: '#6f47e6',
    purpleSoft: 'rgba(111, 71, 230, 0.12)',
    purpleBorder: 'rgba(111, 71, 230, 0.34)',
    green: '#0a8f63',
    greenSoft: 'rgba(10, 150, 105, 0.11)',
    greenBorder: 'rgba(10, 150, 105, 0.34)',
    red: '#d12c3f',
    redSoft: 'rgba(209, 44, 63, 0.11)',
    redBorder: 'rgba(209, 44, 63, 0.34)',
    amber: '#b96507',
    amberSoft: 'rgba(185, 101, 7, 0.12)',
    amberBorder: 'rgba(185, 101, 7, 0.34)',
    cyan: '#0b7e96',
    cyanSoft: 'rgba(11, 132, 158, 0.11)',
    cyanBorder: 'rgba(11, 132, 158, 0.34)',
    mutedSoft: 'rgba(95, 111, 142, 0.11)',
    mutedBorder: 'rgba(95, 111, 142, 0.28)',
    el: {
      炎: { fg: '#c7343e', bg: 'rgba(209,56,74,0.10)', bd: 'rgba(209,56,74,0.32)' },
      水: { fg: '#1570c9', bg: 'rgba(21,112,201,0.10)', bd: 'rgba(21,112,201,0.32)' },
      雷: { fg: '#9c6c00', bg: 'rgba(166,115,0,0.11)', bd: 'rgba(166,115,0,0.34)' },
      光: { fg: '#8f6c00', bg: 'rgba(154,116,0,0.11)', bd: 'rgba(154,116,0,0.34)' },
      闇: { fg: '#783bc7', bg: 'rgba(120,59,199,0.10)', bd: 'rgba(120,59,199,0.32)' },
    },
  },
};

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function axisExpFmtInt(n) {
  if (n == null || !Number.isFinite(Number(n))) return '-';
  return Math.round(Number(n)).toLocaleString('en-US');
}

function axisExpFmtDmg(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '-';
  const abs = Math.abs(v);
  if (abs >= 1e12) return `${(v / 1e12).toFixed(2)}兆`;
  if (abs >= 1e8) return `${(v / 1e8).toFixed(2)}亿`;
  if (abs >= 1e4) return `${(v / 1e4).toFixed(1)}万`;
  return Math.round(v).toLocaleString('en-US');
}

export function sanitizeAxisFilename(teamName, steps) {
  const safeTeam = String(teamName || 'team')
    .trim()
    .replace(/[\\/:*?"<>|\s]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32) || 'team';
  const stepCount = Math.max(1, Number(steps) || 0);
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  return `kurusta-ex-axis-${safeTeam}-${stepCount}步-${stamp}.png`;
}

function axisExpToneColors(pal, tone) {
  switch (tone) {
    case 'gold':
      return { fg: pal.gold, bg: pal.goldSoft, bd: pal.goldBorder };
    case 'purple':
      return { fg: pal.purple, bg: pal.purpleSoft, bd: pal.purpleBorder };
    case 'green':
      return { fg: pal.green, bg: pal.greenSoft, bd: pal.greenBorder };
    case 'red':
      return { fg: pal.red, bg: pal.redSoft, bd: pal.redBorder };
    case 'amber':
      return { fg: pal.amber, bg: pal.amberSoft, bd: pal.amberBorder };
    case 'cyan':
      return { fg: pal.cyan, bg: pal.cyanSoft, bd: pal.cyanBorder };
    case 'blue':
    case 'accent':
      return { fg: pal.accent, bg: pal.accentSoft, bd: pal.accentBorder };
    default:
      return { fg: pal.textMuted, bg: pal.mutedSoft, bd: pal.mutedBorder };
  }
}

export function buildExAxisExportModel({ dbIndex, state, evalBase, members: preMembers, timeline: preTimeline, options = {} }) {
  const team = state.teams[state.activeTeamIndex] || state.teams[0];
  const loopCfg = state.exLoop;
  const tl = loopCfg.timeline;
  const members = preMembers || buildLoopMembers(dbIndex, team, loopCfg, evalBase);
  const timeline = preTimeline || simulateTimeline(dbIndex, team, loopCfg, evalBase, state.raid);
  const sum = timeline.summary || {};
  const enemies = resolveEnemyTargets(state.damage);
  const raidPlan = state.raid?.linkExLoop && evalBase?.partyMeta ? resolveRaidTimelinePlan(dbIndex, evalBase, timeline, state.raid) : null;
  const raidStepMarkers = raidPlan?.stepMarkers || null;
  const hasInk = members.some((m) => m.valid && m.counterSpec?.kind === 'ink_lv');
  const raidEnemiesNow = Math.max(1, Math.min(5, Number(state.raid?.enemies) || 5));
  const globalStunnedNow =
    tl.stunnedEnemies !== undefined && tl.stunnedEnemies !== '' && tl.stunnedEnemies !== null
      ? Math.max(0, Math.min(raidEnemiesNow, Math.floor(Number(tl.stunnedEnemies) || 0)))
      : raidEnemiesNow;
  const timeStopReady = Boolean(loopCfg.timeStopReady);
  const maxInitCounters = Boolean(loopCfg.maxInitCounters);
  const includeDetails = options.includeDetails != null ? Boolean(options.includeDetails) : Boolean(loopCfg.showStepDetails);
  const includeParty = options.includeParty !== false;
  const includeChart = options.includeChart !== false;
  const includeDamageScore = options.includeDamageScore !== false;
  const theme = options.theme === 'light' || options.theme === 'dark' ? options.theme : state.theme === 'light' ? 'light' : 'dark';

  const raidAdvInfo = timeline.raidAdvRushInfo || { enabled: false, adv1: '', adv2: '', memberIsAdv: [true, true, true, true, true] };
  const hasRaidAdvRule = Boolean(raidAdvInfo.adv1 || raidAdvInfo.adv2);
  const raidAdvLabel = [raidAdvInfo.adv1, raidAdvInfo.adv2].filter(Boolean).join('/');
  const memberIsRushAdvList = [0, 1, 2, 3, 4].map((si) => {
    const m = members[si];
    if (!m || !m.valid || !hasRaidAdvRule) return true;
    return [raidAdvInfo.adv1, raidAdvInfo.adv2].filter(Boolean).some((c) => m.attribute === c || m.race === c);
  });
  const memberIsShieldAdvList = [0, 1, 2, 3, 4].map((si) => {
    const m = members[si];
    if (!m || !m.valid || !hasRaidAdvRule) return true;
    return [raidAdvInfo.adv1, raidAdvInfo.adv2].filter(Boolean).some((c) => m.attribute === c || m.subAttribute === c || m.race === c || Boolean(m.god));
  });

  // Condition chips for the header
  const conditions = [
    `起跑 ${tl.rocketStart || 'PERFECT'}`,
    `初EX ${timeline.initEx}`,
    `初RUSH ${tl.initRush || 0}`,
    tl.fohActive !== false ? 'FOH 300%' : '动态HP',
    `敌数 ${raidEnemiesNow}`,
    `全局敌${enemies.defaultTargetNum}`,
  ];
  if (globalStunnedNow > 0) conditions.push(`已晕 ${globalStunnedNow}`);
  if (tl.assumeStunBreak) conditions.push('默认破晕');
  if (timeStopReady) conditions.push('时停就绪');
  if (maxInitCounters) conditions.push('初值拉满');
  if (tl.raidAdvRushOnly) conditions.push(`总力非有利0R${raidAdvLabel ? `(${raidAdvLabel})` : ''}`);
  if (tl.sisterActiveMode === 'manual') conditions.push('Sister仅手动');
  else if (tl.sisterActiveMode === 'off') conditions.push('Sister关闭');
  else conditions.push(`Sister初槽${tl.sisterInitGauge ?? 20}%`);
  const filledNotes = enemies.enemyNotes
    .slice(0, enemies.enemyCountGlobal)
    .map((v, idx) => (v !== '' ? `敌${idx + 1}:${v}` : ''))
    .filter(Boolean);
  if (filledNotes.length > 0) conditions.push(`ノーツ ${filledNotes.join(' ')}`);

  // Raid summary banner text
  let raidSummary = '';
  if (raidPlan?.evaluation && raidPlan?.mapped?.windowStartCt != null) {
    const rEval = raidPlan.evaluation;
    const rMap = raidPlan.mapped;
    const rRound = String(state.raid?.round || 'r1').toUpperCase();
    const s1Txt =
      rEval.break1UsedCt != null
        ? `${rEval.round === 'r3' ? '一盾' : '护盾'} ${rEval.break1UsedCt}CT破${raidPlan.earlyBreak1 ? '(提前直转)' : ''}`
        : `${rEval.round === 'r3' ? '一盾' : '护盾'}未破(余${rEval.shield1Rem})`;
    const s2Txt =
      rEval.round === 'r3'
        ? rEval.break2UsedCt != null
          ? ` · 二盾 ${rEval.break2UsedCt}CT破${raidPlan.earlyBreak2 ? '(提前直转)' : ''}`
          : ` · 二盾未破(余${rEval.shield2Rem})`
        : '';
    raidSummary = `总力 ${rRound} (T${rMap.windowStartCt}~T${rMap.windowEndCt}): ${s1Txt}${s2Txt}`;
  }

  // 4 KPI boxes
  const kpis = [
    {
      label: `1CT 循环收敛${timeStopReady ? ' · 时停' : ''}`,
      value: sum.loopDetectedAt
        ? `#${sum.loopDetectedAt.step} 步起 1CT 闭环`
        : sum.positionRepeatAt?.brokenAtStep
        ? `#${sum.positionRepeatAt.brokenAtStep} 步打破 1CT`
        : `连动 ${sum.maxOneCtStreak || 0} 步`,
      sub: sum.loopDetectedAt
        ? `T=${sum.loopDetectedAt.totalCt}CT 起重复 #${sum.loopDetectedAt.repeatOfStep}，维持至 #${sum.loopDetectedAt.verifiedThroughStep || sum.totalSteps || 0} 步`
        : `总计 ${sum.totalSteps ?? 0} 步 / ${sum.totalCt ?? 0} CT`,
      tone: sum.loopDetectedAt ? 'green' : (sum.maxOneCtStreak || 0) >= 3 ? 'accent' : 'amber',
    },
    {
      label: `EX 最低谷 / 断档${sum.cooldownBlockedSteps > 0 ? ' · 冷却' : ''}`,
      value: `${sum.minEx ?? 0} / ${sum.shortfallSteps ?? 0} 次${sum.cooldownBlockedSteps > 0 ? ` · 冷${sum.cooldownBlockedSteps}` : ''}`,
      sub: `初 ${timeline.initEx} → 终 ${sum.finalEx ?? 0}${sum.finalStarCrystalEx > 0 ? ` (+${sum.finalStarCrystalEx})` : ''} · 溢 +${sum.totalOverflow ?? 0}`,
      tone: sum.shortfallSteps === 0 ? (sum.cooldownBlockedSteps > 0 ? 'amber' : 'green') : 'red',
    },
    {
      label: 'Sister 实际触发',
      value: `${sum.sisterTriggers || 0} 次`,
      sub: `S1/S2 充能模式: ${tl.sisterActiveMode === 'manual' ? '仅手动' : tl.sisterActiveMode === 'off' ? '关闭' : '自动'}`,
      tone: 'gold',
    },
    {
      label: '终末 RUSH',
      value: `${sum.finalRush ?? 0}`,
      sub: `初 ${tl.initRush || 0}${timeline.initRushFromEnchants ? `+附魔${timeline.initRushFromEnchants}` : ''} · 步数 ${sum.totalSteps ?? 0}`,
      tone: 'accent',
    },
  ];

  // Party cards
  const memberCards = [0, 1, 2, 3, 4].map((si) => {
    const m = members[si];
    const mCfg = loopCfg.members?.[si] || {};
    if (!m || !m.valid) {
      return { slotIdx: si, slotLabel: AXIS_EXP_CIRCLED_NUMS[si], valid: false };
    }
    const nameZh = m.card?.nameZh || (dbIndex.getCharZh ? dbIndex.getCharZh(m.char) : '') || '';
    const titleZh = m.card?.titleZh || '';
    const profShort = AXIS_EXP_PROF_SHORT[m.profession] || m.profession || '';
    const ctRange = m.ctMin === m.ctMax ? `${m.ctMin}` : `${m.ctMin}~${m.ctMax}`;
    const initCtText = mCfg.startCt !== '' && mCfg.startCt != null ? `初CT:${mCfg.startCt}` : '初CT:自动';
    const counterTags = [];
    if (m.uniqueState) {
      const gVal = mCfg.initUniqueGauge !== '' && mCfg.initUniqueGauge != null ? Number(mCfg.initUniqueGauge) : maxInitCounters ? m.uniqueState.maxGauge : 0;
      const aOn = mCfg.initAwakeActive !== undefined && mCfg.initAwakeActive !== '' ? Boolean(mCfg.initAwakeActive) : maxInitCounters;
      if (aOn) counterTags.push(`${m.uniqueState.name.slice(0, 4)}开`);
      else if (gVal > 0) counterTags.push(`槽${gVal}/${m.uniqueState.maxGauge}`);
    }
    if (m.counterSpec) {
      const rawC = mCfg.initCounter;
      const effC = rawC !== '' && rawC != null ? Number(rawC) : maxInitCounters ? m.counterSpec.max : m.counterSpec.defaultOff ?? 0;
      counterTags.push(`${m.counterSpec.label}${effC}`);
    }
    let advTag = null;
    if (hasRaidAdvRule) {
      if (memberIsRushAdvList[si]) advTag = { text: '★有利', tone: 'gold' };
      else if (memberIsShieldAdvList[si]) advTag = { text: raidAdvInfo.enabled ? '盾有利·0R' : '盾有利', tone: raidAdvInfo.enabled ? 'muted' : 'amber' };
      else advTag = { text: raidAdvInfo.enabled ? '非有利·0R' : '非有利', tone: 'muted' };
    }
    return {
      slotIdx: si,
      slotLabel: AXIS_EXP_CIRCLED_NUMS[si],
      valid: true,
      char: m.char,
      nameZh,
      face: m.face,
      titleZh,
      tier: m.tier || mCfg.tier || 'C3',
      attribute: m.attribute,
      race: m.race,
      attackType: m.attackType,
      profShort,
      ctText: `CT:${ctRange}`,
      exUpText: `上升:${m.baseExUp}${m.equipExUp ? `(+${m.equipExUp})` : ''}`,
      defaultAction: mCfg.defaultAction || 'EX1',
      initCtText,
      counterTags,
      advTag,
    };
  });

  // Sisters
  const sisSlots = timeline.sisterProfile?.slots || [null, null];
  const sisPartySlots = evalBase?.partyMeta?.slots || [];
  const sisBaseMainCount = evalBase?.partyMeta?.mainAttrCounts || null;
  const sisterCards = [0, 1].map((si) => {
    const field = si === 0 ? 'sister1' : 'sister2';
    const curVal = team[field] || '';
    const sp = sisSlots[si];
    const sisObj = curVal ? dbIndex.sisterByName.get(curVal) : null;
    if (!sisObj) {
      return { slot: `S${si + 1}`, valid: false };
    }
    const nameZh = sisObj.nameZh || (dbIndex.getSisterZh ? dbIndex.getSisterZh(sisObj.name) : '') || '';
    const baseAtkBadge = formatSisterBaseAtkBadge(sisObj, sisPartySlots, { effectiveMainAttrCount: sisBaseMainCount });
    const trigRaw = (sisObj.triggerZh || sp?.triggerLabel || sisObj.trigger || '手动触发').replace(/;&br/g, ' / ').trim();
    const gaugeText = sp ? `槽${sp.chargeSpeed.maxGauge}${sp.chargeSpeed.raw ? ` · ${sp.chargeSpeed.raw}` : ''}` : '';
    const passiveShort = (sisObj.passiveZh || sisObj.passiveText || '')
      .replace(/;&br/g, ' · ')
      .replace(/^我方全体的基础ATK提升20%[^·\n]*[·\n]?/, '')
      .trim();
    const activeShort = (sisObj.activeZh || sisObj.activeText || '').replace(/;&br/g, ' · ').trim();
    return {
      slot: `S${si + 1}`,
      valid: true,
      name: sisObj.name,
      nameZh,
      attribute: sisObj.attribute,
      gaugeText,
      baseAtkBadge,
      passiveShort,
      activeShort,
      triggerText: trigRaw,
    };
  });

  // Chart points
  const chartPoints = [
    { label: '初', ex: timeline.initEx, crystal: 0, isOneCt: false, hasSis: false, warn: false, overflow: 0 },
    ...(timeline.steps || []).map((st) => ({
      label: `#${st.step}`,
      ex: st.exAfter,
      crystal: Number(st.starCrystalAfter ?? st.extraStates?.starCrystalEx ?? 0),
      isOneCt: st.step > 1 && st.dt === 1 && !st.isUnisonWaitStep,
      hasSis: (st.sisterEvents || []).length > 0,
      warn: (st.warnings || []).some((w) => !w.includes('溢出')),
      overflow: st.exOverflow || 0,
    })),
  ];

  // Step rows (ALL steps)
  const rows = (timeline.steps || []).map((st) => {
    const raidMark = raidStepMarkers ? raidStepMarkers.get(st.step) || null : null;
    const isOneCt = st.step > 1 && st.dt === 1 && !st.isUnisonWaitStep;
    const isLoopHit = Boolean(sum.loopDetectedAt && sum.loopDetectedAt.step === st.step);
    const targetPinned = st.targetOverride != null;
    const targetClamped = targetPinned && st.targetOverride !== st.targetEnemy;
    const targetText = `敌${st.targetEnemy}${targetClamped ? '*' : ''}`;

    const actBySlot = new Map();
    const pullBySlot = new Map();
    for (const a of st.actions || []) {
      actBySlot.set(a.slotIdx, a);
      for (const ne of a.notesEvents || []) {
        const ti = Number.isInteger(ne.slotIdx) ? ne.slotIdx : members.findIndex((mm) => mm.valid && mm.char === ne.to);
        if (ti >= 0) {
          const prev = pullBySlot.get(ti);
          pullBySlot.set(ti, { from: prev ? prev.from : ne.from, after: ne.after, by: a.char });
        }
      }
    }
    for (const pe of st.awakePullEvents || []) {
      if (pe.slotIdx >= 0 && !actBySlot.has(pe.slotIdx)) {
        const prev = pullBySlot.get(pe.slotIdx);
        pullBySlot.set(pe.slotIdx, { from: prev ? prev.from : pe.from, after: pe.after, by: pe.by });
      }
    }
    const reAdventSet = new Set((st.awakeEvents || []).filter((e) => e.stateName === '再臨' && e.text.includes('瞬移')).map((e) => e.slotIdx));

    const cells = [0, 1, 2, 3, 4].map((si) => {
      const m = members[si];
      if (!m || !m.valid) return { kind: 'empty', text: '-' };
      const a = actBySlot.get(si);
      if (a) {
        const isUnisonWaitAct = a.executed === 'Unison';
        const isUnisonBlocked = Boolean(a.unisonBlockedFallback);
        const upgraded =
          a.planned !== a.executed &&
          ((a.planned.startsWith('EX2') && !a.planned.startsWith('EX2+') && a.executed.startsWith('EX2+')) ||
            (a.planned.startsWith('EX1') && !a.planned.startsWith('EX1+') && a.executed.startsWith('EX1+')));
        const notAwakeFallback =
          a.planned !== a.executed &&
          ((a.planned.startsWith('EX2+') && a.executed.startsWith('EX2') && !a.executed.startsWith('EX2+')) ||
            (a.planned.startsWith('EX1+') && a.executed.startsWith('EX1') && !a.executed.startsWith('EX1+')));
        const downgraded = a.planned !== a.executed && !upgraded && !notAwakeFallback && !isUnisonWaitAct && !isUnisonBlocked;
        const hasFail = Boolean(a.failReason);
        const style =
          downgraded || hasFail
            ? 'down'
            : isUnisonWaitAct
            ? 'unison'
            : a.executed.startsWith('EX2')
            ? 'ex2'
            : a.executed.startsWith('EX1')
            ? 'ex1'
            : a.executed === '蓄力'
            ? 'charge'
            : 'normal';
        const tags = [];
        if (a.wasSuperCharged) tags.push({ text: '超蓄', tone: 'gold' });
        else if (a.attackedWithCharge) tags.push({ text: '蓄', tone: 'amber' });
        if (a.cooldownBlocked) tags.push({ text: '冷', tone: 'amber' });
        else if (downgraded) tags.push({ text: '降', tone: 'red' });
        else if (notAwakeFallback) tags.push({ text: `实${a.executed}`, tone: 'amber' });
        else if (upgraded) tags.push({ text: a.executed.startsWith('EX2+') ? '2+' : '1+', tone: 'gold' });
        else if (reAdventSet.has(si)) tags.push({ text: '再', tone: 'green' });
        else if (a.returnNote) tags.push({ text: `退${a.returnCt}`, tone: 'blue' });
        if (a.stunBreakApplied) tags.push({ text: '破晕', tone: 'green' });

        let sub = '';
        if (includeDetails) {
          if (isUnisonWaitAct) {
            const wtNums = (a.unisonWaitTargets || []).map((ti) => AXIS_EXP_CIRCLED_NUMS[ti]).join('');
            sub = `留0CT${wtNums ? `·等${wtNums}` : ''}`;
          } else {
            const deltaPart = `${a.spent ? `-${a.spent}` : ''}${a.gain + a.skGain ? ` +${a.gain + a.skGain}` : ''}`.trim();
            const retPart = a.pulledAfterReturn ? `退${a.returnCt}→${a.pulledAfterReturn.to}` : `退${a.returnCt}`;
            sub = deltaPart ? `${deltaPart} · ${retPart}` : retPart;
          }
        }
        const targetSub = a.targetEnemy && a.targetEnemy !== st.targetEnemy ? `本槽敌${a.targetEnemy}` : '';
        return {
          kind: 'act',
          label: isUnisonWaitAct ? 'Unison' : a.executed,
          style,
          tags,
          sub,
          targetSub,
        };
      }

      const pAfter = st.posAfter[si];
      const pullInfo = pullBySlot.get(si);
      const chgAfter = st.chargedAfter?.[si] || '';
      return {
        kind: 'wait',
        text: includeDetails && pullInfo ? `${pullInfo.from}→${pAfter}` : `${pAfter}`,
        isNextUp: pAfter === 1,
        isPulled: Boolean(pullInfo),
        charge: chgAfter,
      };
    });

    // EX cell
    const shortWarn = (st.warnings || []).filter((w) => !w.includes('溢出'));
    const crystalAfter = Number(st.starCrystalAfter ?? st.extraStates?.starCrystalEx ?? 0);
    const exTone = shortWarn.length > 0 || st.exAfter + crystalAfter < 100 ? 'red' : st.exOverflow > 0 ? 'gold' : 'green';
    const exSub = includeDetails ? `-${st.exSpent}/+${st.exActionGain + st.exSkillGain + st.exUnisonGain}` : '';

    // Sisters & Status badges (exact match to exLoopView.js rightmost RUSH / Sister column)
    const sisBadges = sisSlots
      .map((sp, si) => {
        if (!sp) return null;
        const fired = (st.sisterEvents || []).some((e) => e.slotIndex === si);
        const gInfo = st.sisterGaugeInfo?.[si];
        const label = fired
          ? gInfo && gInfo.pct > 0
            ? `S${si + 1} 触发·${gInfo.pct}%`
            : `S${si + 1} 触发`
          : gInfo
          ? `S${si + 1} ${gInfo.pct}%`
          : `S${si + 1} 0%`;
        return { text: label, fired };
      })
      .filter(Boolean);

    const badges = [];
    if (st.extraStates?.renki != null) {
      const before = st.actions.find((a) => a.renkiAtCast != null)?.renkiAtCast;
      const after = st.extraStates.renki;
      badges.push({ text: `気${before != null && before !== after ? `${before}→` : ''}${after}`, tone: 'gold' });
    }
    if (hasInk) {
      const inkAfterZone = st.awakeSnapshot?.inkZone || null;
      const inkBefore = (st.actions || []).find((a) => a.inkLvAtCast != null)?.inkLvAtCast;
      const inkAfter = inkAfterZone?.lv ?? 0;
      const inkChanged = inkBefore != null && inkBefore !== inkAfter;
      badges.push({ text: `墨${inkChanged ? `${inkBefore}→` : ''}${inkAfter}`, tone: inkAfterZone ? 'purple' : 'muted' });
    }
    if (st.starMark) badges.push({ text: `星LV${st.starMark.lv}`, tone: 'gold' });
    if ((tl.fohActive === false || (st.partyHpPctAfter != null && st.partyHpPctAfter < 300)) && st.partyHpPctAfter != null) {
      const hp = st.partyHpPctAfter;
      badges.push({
        text: hp >= 300 ? 'FOH' : hp > 100 ? `OH${hp}%` : 'HP100%',
        tone: hp >= 300 ? 'green' : hp > 100 ? 'blue' : 'muted',
      });
    }
    if (st.extraStates?.healDriveRemainingCt > 0) {
      badges.push({ text: st.extraStates.healDriveRemainingCt >= 900 ? 'HD∞' : `HD${st.extraStates.healDriveRemainingCt}`, tone: 'green' });
    }
    if (st.extraStates?.enlightenmentLv > 0) badges.push({ text: `啓${st.extraStates.enlightenmentLv}`, tone: 'gold' });
    if (st.extraStates?.sashaMochi != null) badges.push({ text: `餅${st.extraStates.sashaMochi}`, tone: 'gold' });
    if (st.extraStates?.burstLv != null) badges.push({ text: `爆${st.extraStates.burstLv}`, tone: 'red' });
    if (st.extraStates?.bellLv != null) badges.push({ text: `鐘${st.extraStates.bellLv}`, tone: 'gold' });
    const presentTriggerEvs = (st.awakeEvents || []).filter((e) => e.kind === 'festive_present_trigger' || e.stateName === '祝祭礼物');
    if (presentTriggerEvs.length > 0) badges.push({ text: `礼×${presentTriggerEvs.length}`, tone: 'purple' });
    if (st.extraStates?.reincarnationLv > 0) badges.push({ text: `輪${st.extraStates.reincarnationLv}`, tone: 'blue' });
    if (st.extraStates?.delusionLv > 0) badges.push({ text: `妄${st.extraStates.delusionLv}`, tone: 'blue' });
    if (st.extraStates?.cravingLv > 0) badges.push({ text: `渇${st.extraStates.cravingLv}`, tone: 'blue' });
    if (st.extraStates?.glory) badges.push({ text: `威${st.extraStates.glory.lv}`, tone: 'gold' });
    if (st.extraStates?.suppression) badges.push({ text: `制${st.extraStates.suppression.lv}`, tone: 'blue' });
    if (st.extraStates?.collapse) badges.push({ text: `崩${st.extraStates.collapse.lv}`, tone: 'blue' });
    if (st.extraStates?.flameZone) badges.push({ text: '焔界', tone: 'red' });
    if (st.extraStates?.overRush) badges.push({ text: '超R', tone: 'green' });
    const srMap = st.extraStates?.starResonanceByAttr || {};
    const srActiveEntries = Object.entries(srMap).filter(([, info]) => (info?.left || 0) > 0);
    if (srActiveEntries.length > 0) {
      for (const [attr, info] of srActiveEntries) {
        badges.push({ text: `${attr}共鳴×${info.left}`, tone: 'cyan' });
      }
    } else if (st.extraStates?.starResonanceLeft > 0) {
      badges.push({ text: `共鳴×${st.extraStates.starResonanceLeft}`, tone: 'cyan' });
    }
    (st.uniqueStateAfter || []).forEach((ua, idx) => {
      const unit = members[idx];
      const seisha = unit?.char === '聖沙' && unit.face === 'サマーエクラエル';
      if (ua && (seisha || isAbyssMember(unit))) {
        const pre = timeline.steps[st.step - 2]?.uniqueStateAfter?.[idx]?.gauge;
        badges.push({ text: `${seisha ? '圣' : '麦'}${pre == null ? '' : `${pre}→`}${ua.gauge}`, tone: ua.active ? 'green' : 'blue' });
      }
      if (ua?.vanished) {
        badges.push({ text: `${(members[idx]?.char || '').slice(0, 2)}槽滅`, tone: 'red' });
      }
    });
    (st.reAdventCharges || []).forEach((cnt) => {
      if (cnt > 0) badges.push({ text: `再×${cnt}`, tone: 'green' });
    });
    if (shortWarn.length > 0) badges.push({ text: '断档', tone: 'red' });
    if (isLoopHit) badges.push({ text: '闭环', tone: 'green' });

    const detailLines = [];
    if (includeDetails) {
      for (const a of st.actions || []) {
        if (a.notesEvents?.length) {
          detailLines.push({
            text: `拉条 ${a.char}: ${a.notesEvents.map((e) => `${e.to} ${e.from}→${e.after}`).join('、')}`,
            tone: 'accent',
          });
        }
      }
      for (const e of st.sisterEvents || []) {
        detailLines.push({ text: `S${e.slotIndex + 1} ${e.name}: ${e.text}`, tone: 'gold' });
      }
      for (const e of st.awakeEvents || []) {
        detailLines.push({ text: `${e.char}「${e.stateName}」: ${e.text}`, tone: 'purple' });
      }
      for (const w of st.warnings || []) {
        detailLines.push({ text: w, tone: w.includes('溢出') ? 'gold' : 'red' });
      }
    }

    const leaderText = st.isUnisonWaitStep
      ? '合流等待'
      : st.arrived.length >= 2
      ? `${AXIS_EXP_CIRCLED_NUMS[st.leaderIdx] || ''}${members[st.leaderIdx]?.char || ''}`
      : AXIS_EXP_CIRCLED_NUMS[st.leaderIdx] || '-';

    return {
      step: st.step,
      totalCt: st.totalCt,
      dt: st.dt,
      isOneCt,
      isUnisonWait: Boolean(st.isUnisonWaitStep),
      isLoopHit,
      raidTag: raidMark ? { text: raidMark.shortTag, cls: raidMark.tagClass } : null,
      targetText,
      targetPinned,
      leaderText,
      isUnison: st.arrived.length >= 2,
      cells,
      ex: {
        value: st.exAfter,
        crystal: crystalAfter,
        overflow: st.exOverflow > 0,
        tone: exTone,
        sub: exSub,
        nBomb: st.nBombEX ? `麦+${st.exAfter - st.nBombBefore}` : '',
      },
      rushText: `R${st.rushAfter}`,
      sisBadges,
      badges,
      detailLines,
    };
  });

  // Live Expected Damage & Raid Score Preview (exact same engines as Damage & Score pages)
  let damagePreview = null;
  let scorePreview = null;
  if (includeDamageScore && rows.length > 0) {
    const liveDamageEval = evaluateTimelineDamage(dbIndex, state, timeline, state.damage?.timelineEvalStep, {
      includeStepSummaries: true,
    });
    const tlEval = liveDamageEval?.timelineEval || {};
    const totals = liveDamageEval?.totals || {};
    const actors = (liveDamageEval?.charResults || [])
      .filter((c) => c?.slot?.validCard && (c.slot.acting || c.skillExp > 0 || c.normalExp > 0))
      .map((c) => ({
        slotLabel: AXIS_EXP_CIRCLED_NUMS[c.index] || '',
        char: c.slot.char || '',
        skill: c.slot.rawSkill || c.slot.timelineAction || '普攻',
        skillExp: c.skillExp || 0,
        normalExp: c.normalExp || 0,
        totalExp: (c.skillExp || 0) + (c.normalExp || 0),
        atkPct: Math.round((c.atkMult || 0) * 100),
        critDmgPct: Math.round(c.critPct || 0),
      }));
    const peakStep = tlEval.peakStep
      ? {
          step: tlEval.peakStep.step,
          totalCt: tlEval.peakStep.totalCt,
          grandTotalExp: tlEval.peakStep.grandTotalExp || 0,
        }
      : null;

    damagePreview = {
      evalStep: tlEval.evalStep ?? rows[rows.length - 1].step,
      evalCt: tlEval.evalCt ?? rows[rows.length - 1].totalCt,
      targetEnemy: liveDamageEval?.targetGlobalNum ?? enemies.defaultTargetNum,
      grandTotalExp: totals.grandTotalExp || 0,
      skillExp: totals.skillExp || 0,
      normalExp: totals.normalExp || 0,
      unisonExp: totals.unisonExp || 0,
      axisGrandTotal: tlEval.axisGrandTotal || 0,
      peakStep,
      liveBuffCount: tlEval.liveBuffCount || 0,
      actors,
    };

    const sc = state.score || {};
    const scoreRes = evaluateRaidScore(liveDamageEval, sc);
    const byKey = new Map((scoreRes.items || []).map((it) => [it.key, it.value]));
    const sumVals = (keys) => {
      let s = 0;
      for (const k of keys) {
        const v = byKey.get(k);
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        s += v;
      }
      return s;
    };
    const roundLabel = (sc.round || state.raid?.round || 'r1').toUpperCase();
    const paramTags = [
      roundLabel,
      `过关 ${sc.clearSec ?? '-'}s`,
      `MaxRush ${sc.maxRush ?? 0}`,
      `行动 ${sc.actionCount ?? '-'}`,
      `Break ×${scoreRes.breakCount ?? '-'}`,
      `OH ${Number(sc.overheal) === 1 ? '×3' : '×1'}`,
    ];
    if (sc.maxDmgOverride !== '' && sc.maxDmgOverride != null) {
      paramTags.push('手动最大伤');
    }
    scorePreview = {
      round: roundLabel,
      total: scoreRes.total,
      validRound: scoreRes.validRound,
      error: scoreRes.errors?.[0] || (!scoreRes.validRound ? '分数 Round 未设置' : ''),
      hpSum: scoreRes.hpSum || 0,
      maxDmg: scoreRes.maxDmg,
      overkillDmg: scoreRes.overkillDmg,
      paramTags,
      breakdown: [
        { label: '最大伤害分', value: byKey.get('maxDmg') ?? null, tone: 'gold' },
        { label: 'Overkill 分', value: byKey.get('overkill') ?? null, tone: 'purple' },
        { label: 'HP 分数', value: byKey.get('hp') ?? null, tone: 'green' },
        { label: 'Break 分', value: byKey.get('break') ?? null, tone: 'blue' },
        { label: '基础+挑战', value: sumVals(['base', 'challenges']), tone: 'muted' },
        { label: '时间/Rush/行动等', value: sumVals(['time', 'rush', 'rocket', 'unison', 'rumble', 'actions']), tone: 'muted' },
      ],
    };
  }

  return {
    meta: {
      teamName: team.name || '当前阵容',
      version: APP_VERSION,
      dataDate: DATA_DATE,
      author: APP_AUTHOR,
      totalSteps: sum.totalSteps ?? rows.length,
      totalCt: sum.totalCt ?? 0,
      conditions,
      raidSummary,
      filename: sanitizeAxisFilename(team.name, sum.totalSteps ?? rows.length),
    },
    options: { theme, includeParty, includeChart, includeDetails, includeDamageScore },
    kpis,
    damagePreview,
    scorePreview,
    members: memberCards,
    sisters: sisterCards,
    chart: { initEx: timeline.initEx, points: chartPoints },
    rows,
  };
}

// ---------- Canvas 2D Drawing Primitives ----------

function drawRoundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function truncateText(ctx, text, maxW) {
  const str = String(text ?? '');
  if (ctx.measureText(str).width <= maxW) return str;
  const ell = '…';
  let lo = 0;
  let hi = str.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(str.slice(0, mid) + ell).width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return str.slice(0, Math.max(0, lo)) + ell;
}

function measurePillWidth(ctx, text, padX = 6) {
  return Math.ceil(ctx.measureText(text).width) + padX * 2;
}

function drawPill(ctx, x, y, h, text, colors, { font, padX = 6, radius = 5 } = {}) {
  if (font) ctx.font = font;
  const w = measurePillWidth(ctx, text, padX);
  drawRoundRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = colors.bg;
  ctx.fill();
  if (colors.bd) {
    ctx.strokeStyle = colors.bd;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = colors.fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + padX, y + h / 2 + 0.5);
  return w;
}

function layoutFlowItems(ctx, items, maxW, gapX, lineH, gapY) {
  const placed = [];
  let cx = 0;
  let cy = 0;
  for (const item of items) {
    const w = item.width;
    if (cx > 0 && cx + w > maxW) {
      cx = 0;
      cy += lineH + gapY;
    }
    placed.push({ ...item, x: cx, y: cy });
    cx += w + gapX;
  }
  const totalH = placed.length > 0 ? cy + lineH : lineH;
  return { placed, totalH };
}

function wrapDetailLines(ctx, detailLines, maxW, maxLinesPerItem = 2) {
  const out = [];
  for (const item of detailLines) {
    const str = String(item.text || '');
    if (ctx.measureText(str).width <= maxW) {
      out.push({ text: str, tone: item.tone });
      continue;
    }
    let start = 0;
    let lines = 0;
    while (start < str.length && lines < maxLinesPerItem) {
      let lo = start + 1;
      let hi = str.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ctx.measureText(str.slice(start, mid)).width <= maxW) lo = mid;
        else hi = mid - 1;
      }
      if (lines === maxLinesPerItem - 1 && lo < str.length) {
        out.push({ text: truncateText(ctx, str.slice(start), maxW), tone: item.tone });
        break;
      }
      out.push({ text: str.slice(start, lo), tone: item.tone });
      start = lo;
      lines += 1;
    }
  }
  return out;
}

export function renderExAxisToCanvas(model, canvasEl) {
  const { options, meta, kpis, damagePreview, scorePreview, members, sisters, chart, rows } = model;
  const pal = AXIS_EXP_PALETTES[options.theme === 'light' ? 'light' : 'dark'];
  const includeParty = options.includeParty !== false;
  const includeChart = options.includeChart !== false;
  const includeDetails = Boolean(options.includeDetails);
  const hasDamageScore = Boolean(options.includeDamageScore !== false && damagePreview && scorePreview);

  const logicalW = includeDetails ? 1520 : 1280;
  const pad = 26;
  const innerW = logicalW - pad * 2;
  const gapSec = 14;

  // Column widths for the timeline table
  const colStep = 112;
  const colLeader = 92;
  const colChar = 130;
  const colEx = 78;
  const colDetail = includeDetails ? 268 : 0;
  const colStatus = innerW - colStep - colLeader - colChar * 5 - colEx - colDetail;

  // Use a temporary measurement pass on the canvas context
  const mCtx = canvasEl.getContext('2d');

  // 1. Measure header conditions flow
  mCtx.font = `600 11px ${AXIS_EXP_FONT_SANS}`;
  const condItems = meta.conditions.map((txt) => ({ text: txt, width: measurePillWidth(mCtx, txt, 8) }));
  const condLayout = layoutFlowItems(mCtx, condItems, innerW - 36, 6, 22, 5);
  const headerH = 56 + condLayout.totalH + (meta.raidSummary ? 28 : 0) + 14;

  // 2. KPI strip height
  const kpiH = 66;

  // 2.5 Expected Damage & Raid Score dual preview section height
  let dmgScoreSectionH = 0;
  let scoreParamLayout = null;
  const dmgCardW = Math.round((innerW - 12) * 0.54);
  const scoreCardW = innerW - 12 - dmgCardW;
  if (hasDamageScore) {
    mCtx.font = `600 10px ${AXIS_EXP_FONT_SANS}`;
    const spItems = scorePreview.paramTags.map((txt) => ({ text: txt, width: measurePillWidth(mCtx, txt, 6) }));
    scoreParamLayout = layoutFlowItems(mCtx, spItems, scoreCardW - 28, 5, 18, 4);
    const dmgActorsCount = Math.max(1, Math.min(5, damagePreview.actors.length));
    const dmgNeedH = 98 + dmgActorsCount * 22 + 12;
    const scoreNeedH = 82 + scoreParamLayout.totalH + 10 + 3 * 22 + 14;
    dmgScoreSectionH = Math.max(dmgNeedH, scoreNeedH);
  }

  // 3. Party & Sister strip height
  const hasAnySister = sisters.some((s) => s.valid);
  const partyCardsH = 104;
  const sisterBarH = hasAnySister ? 54 : 0;
  const partySectionH = includeParty ? partyCardsH + (sisterBarH ? 8 + sisterBarH : 0) : 0;

  // 4. EX Chart height
  const chartSectionH = includeChart ? 148 : 0;

  // 5. Measure each timeline row dynamically so status badges / details never clip
  const tableHeadH = 38;
  const badgeFont = `700 10.5px ${AXIS_EXP_FONT_MONO}`;
  const detailFont = `500 10.5px ${AXIS_EXP_FONT_SANS}`;
  const measuredRows = rows.map((r) => {
    mCtx.font = `700 11px ${AXIS_EXP_FONT_MONO}`;
    const rushW = Math.ceil(mCtx.measureText(r.rushText).width) + 4;
    mCtx.font = badgeFont;
    const flowItems = [
      { kind: 'rush', text: r.rushText, width: rushW },
      ...r.sisBadges.map((sb) => ({ kind: 'sis', text: sb.text, fired: sb.fired, width: measurePillWidth(mCtx, sb.text, 6) })),
      ...r.badges.map((b) => ({ kind: 'badge', text: b.text, tone: b.tone, width: measurePillWidth(mCtx, b.text, 6) })),
    ];
    const flow = layoutFlowItems(mCtx, flowItems, colStatus - 16, 4, 19, 4);

    let wrappedDetails = [];
    if (includeDetails && r.detailLines.length > 0) {
      mCtx.font = detailFont;
      wrappedDetails = wrapDetailLines(mCtx, r.detailLines, colDetail - 16, 2);
    }

    const hasSubInActs = r.cells.some((c) => c.kind === 'act' && (c.sub || c.targetSub));
    const baseRowH = hasSubInActs ? 48 : 38;
    const stepNeedH = r.raidTag ? 48 : 38;
    const statusNeedH = flow.totalH + 14;
    const detailNeedH = wrappedDetails.length > 0 ? wrappedDetails.length * 15 + 14 : 38;
    const rowH = Math.max(baseRowH, stepNeedH, statusNeedH, detailNeedH);

    return { row: r, flow, wrappedDetails, rowH };
  });

  const tableBodyH = measuredRows.length > 0 ? measuredRows.reduce((acc, mr) => acc + mr.rowH, 0) : 56;
  const tableSectionH = tableHeadH + tableBodyH;
  const footerH = 34;

  const totalLogicalH =
    pad +
    headerH +
    gapSec +
    kpiH +
    (dmgScoreSectionH ? gapSec + dmgScoreSectionH : 0) +
    (partySectionH ? gapSec + partySectionH : 0) +
    (chartSectionH ? gapSec + chartSectionH : 0) +
    gapSec +
    tableSectionH +
    12 +
    footerH +
    pad;

  // High-DPI scale (2x default, gracefully clamped for very long 60-step sheets)
  const MAX_CANVAS_H = 14000;
  const dpr = Math.min(2, Math.max(1, Math.floor((MAX_CANVAS_H / totalLogicalH) * 100) / 100));
  const pixelW = Math.round(logicalW * dpr);
  const pixelH = Math.round(totalLogicalH * dpr);

  canvasEl.width = pixelW;
  canvasEl.height = pixelH;
  const ctx = canvasEl.getContext('2d');
  ctx.save();
  ctx.scale(dpr, dpr);

  // Page Background
  ctx.fillStyle = pal.bgPage;
  ctx.fillRect(0, 0, logicalW, totalLogicalH);

  let y = pad;

  // ==================== 1. HEADER BANNER ====================
  drawRoundRect(ctx, pad, y, innerW, headerH, 14);
  const hGrad = ctx.createLinearGradient(pad, y, pad + innerW, y + headerH);
  hGrad.addColorStop(0, pal.bgHeadGradA);
  hGrad.addColorStop(1, pal.bgHeadGradB);
  ctx.fillStyle = hGrad;
  ctx.fill();
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  ctx.stroke();

  // Top accent bar on header
  ctx.save();
  drawRoundRect(ctx, pad, y, innerW, headerH, 14);
  ctx.clip();
  const topBarGrad = ctx.createLinearGradient(pad, y, pad + innerW, y);
  topBarGrad.addColorStop(0, pal.accent);
  topBarGrad.addColorStop(0.55, pal.purple);
  topBarGrad.addColorStop(1, pal.green);
  ctx.fillStyle = topBarGrad;
  ctx.fillRect(pad, y, innerW, 3);
  ctx.restore();

  // Brand icon box
  const ix = pad + 18;
  const iy = y + 14;
  drawRoundRect(ctx, ix, iy, 32, 32, 9);
  const iconGrad = ctx.createLinearGradient(ix, iy, ix + 32, iy + 32);
  iconGrad.addColorStop(0, pal.accent);
  iconGrad.addColorStop(1, pal.purple);
  ctx.fillStyle = iconGrad;
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = `800 16px ${AXIS_EXP_FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('★', ix + 16, iy + 16.5);

  // Title & team badge
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = pal.text;
  ctx.font = `800 18px ${AXIS_EXP_FONT_SANS}`;
  const mainTitle = `クルスタ EX 循环排轴图 · ${meta.teamName}`;
  const maxTitleW = innerW - 310;
  ctx.fillText(truncateText(ctx, mainTitle, maxTitleW), ix + 44, iy + 16);

  // Right watermark pill
  ctx.font = `600 11px ${AXIS_EXP_FONT_MONO}`;
  const verTxt = `v${meta.version} · 数据 ${meta.dataDate}`;
  const verW = measurePillWidth(ctx, verTxt, 9);
  drawPill(ctx, pad + innerW - 18 - verW, iy + 5, 22, verTxt, axisExpToneColors(pal, 'accent'), {
    font: `600 11px ${AXIS_EXP_FONT_MONO}`,
    padX: 9,
    radius: 11,
  });

  // Condition chips
  const condY = y + 56;
  ctx.font = `600 11px ${AXIS_EXP_FONT_SANS}`;
  for (const ci of condLayout.placed) {
    drawPill(ctx, pad + 18 + ci.x, condY + ci.y, 22, ci.text, {
      fg: pal.textSub,
      bg: pal.bgCard,
      bd: pal.border,
    }, { font: `600 11px ${AXIS_EXP_FONT_SANS}`, padX: 8, radius: 6 });
  }

  // Optional Raid Summary line
  if (meta.raidSummary) {
    const ry = condY + condLayout.totalH + 6;
    drawPill(ctx, pad + 18, ry, 22, meta.raidSummary, axisExpToneColors(pal, 'green'), {
      font: `700 11px ${AXIS_EXP_FONT_SANS}`,
      padX: 9,
      radius: 6,
    });
  }

  y += headerH + gapSec;

  // ==================== 2. KPI STRIP ====================
  const kpiGap = 10;
  const kpiW = (innerW - kpiGap * 3) / 4;
  kpis.forEach((k, idx) => {
    const kx = pad + idx * (kpiW + kpiGap);
    const tc = axisExpToneColors(pal, k.tone);
    drawRoundRect(ctx, kx, y, kpiW, kpiH, 10);
    ctx.fillStyle = pal.bgCard;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Accent top stroke
    ctx.save();
    drawRoundRect(ctx, kx, y, kpiW, kpiH, 10);
    ctx.clip();
    ctx.fillStyle = tc.fg;
    ctx.fillRect(kx, y, kpiW, 2.5);
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.textMuted;
    ctx.font = `600 11px ${AXIS_EXP_FONT_SANS}`;
    ctx.fillText(truncateText(ctx, k.label, kpiW - 24), kx + 12, y + 17);

    ctx.fillStyle = tc.fg;
    ctx.font = `800 16px ${AXIS_EXP_FONT_MONO}`;
    ctx.fillText(truncateText(ctx, k.value, kpiW - 24), kx + 12, y + 38);

    ctx.fillStyle = pal.textMuted;
    ctx.font = `500 10.5px ${AXIS_EXP_FONT_SANS}`;
    ctx.fillText(truncateText(ctx, k.sub, kpiW - 24), kx + 12, y + 55);
  });

  y += kpiH + gapSec;

  // ==================== 2.5 EXPECTED DAMAGE & RAID SCORE PREVIEW ====================
  if (hasDamageScore) {
    const dx = pad;
    const sx = pad + dmgCardW + 12;

    // --- Left Card: Expected Damage Preview ---
    drawRoundRect(ctx, dx, y, dmgCardW, dmgScoreSectionH, 11);
    ctx.fillStyle = pal.bgCard;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.save();
    drawRoundRect(ctx, dx, y, dmgCardW, dmgScoreSectionH, 11);
    ctx.clip();
    const dmgBarGrad = ctx.createLinearGradient(dx, y, dx + dmgCardW, y);
    dmgBarGrad.addColorStop(0, pal.accent);
    dmgBarGrad.addColorStop(1, pal.purple);
    ctx.fillStyle = dmgBarGrad;
    ctx.fillRect(dx, y, dmgCardW, 2.5);
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.text;
    ctx.font = `700 12.5px ${AXIS_EXP_FONT_SANS}`;
    ctx.fillText('期望伤害预览（实时CT）', dx + 14, y + 19);

    const evalTag = `评估步 #${damagePreview.evalStep} · T${damagePreview.evalCt} · 敌${damagePreview.targetEnemy}`;
    ctx.font = `600 10px ${AXIS_EXP_FONT_MONO}`;
    const evalTagW = measurePillWidth(ctx, evalTag, 7);
    drawPill(ctx, dx + dmgCardW - 14 - evalTagW, y + 10, 18, evalTag, axisExpToneColors(pal, 'purple'), {
      font: `600 10px ${AXIS_EXP_FONT_MONO}`,
      padX: 7,
      radius: 9,
    });

    // Hero damage number + breakdown pills
    ctx.fillStyle = pal.accent;
    ctx.font = `800 22px ${AXIS_EXP_FONT_MONO}`;
    const dmgHeroStr = axisExpFmtDmg(damagePreview.grandTotalExp);
    ctx.fillText(dmgHeroStr, dx + 14, y + 48);
    const dmgHeroW = ctx.measureText(dmgHeroStr).width;

    let dpx = dx + 24 + dmgHeroW;
    const dmgSplitPills = [
      { text: `技能 ${axisExpFmtDmg(damagePreview.skillExp)}`, tone: 'purple' },
      { text: `普攻 ${axisExpFmtDmg(damagePreview.normalExp)}`, tone: 'blue' },
    ];
    if (damagePreview.unisonExp > 0) {
      dmgSplitPills.push({ text: `合击 ${axisExpFmtDmg(damagePreview.unisonExp)}`, tone: 'gold' });
    }
    for (const sp of dmgSplitPills) {
      ctx.font = `700 10px ${AXIS_EXP_FONT_MONO}`;
      const sw = measurePillWidth(ctx, sp.text, 6);
      if (dpx + sw <= dx + dmgCardW - 12) {
        dpx += drawPill(ctx, dpx, y + 39, 19, sp.text, axisExpToneColors(pal, sp.tone), {
          font: `700 10px ${AXIS_EXP_FONT_MONO}`,
          padX: 6,
          radius: 5,
        }) + 5;
      }
    }

    // Axis total + peak step subtitle
    ctx.fillStyle = pal.textMuted;
    ctx.font = `500 10.5px ${AXIS_EXP_FONT_SANS}`;
    const peakTxt = damagePreview.peakStep
      ? `峰值 #${damagePreview.peakStep.step}(T${damagePreview.peakStep.totalCt}): ${axisExpFmtDmg(damagePreview.peakStep.grandTotalExp)}`
      : '';
    const dmgMetaLine = [
      `精确 ${axisExpFmtInt(damagePreview.grandTotalExp)}`,
      `全轴累计 ${axisExpFmtDmg(damagePreview.axisGrandTotal)}`,
      peakTxt,
      `Buff ${damagePreview.liveBuffCount}层`,
    ]
      .filter(Boolean)
      .join(' ｜ ');
    ctx.fillText(truncateText(ctx, dmgMetaLine, dmgCardW - 28), dx + 14, y + 73);

    // Subtle divider before acting breakdown
    ctx.strokeStyle = pal.borderSubtle;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(dx + 14, y + 87);
    ctx.lineTo(dx + dmgCardW - 14, y + 87);
    ctx.stroke();

    // Per-acting-slot expected damage rows
    const actList = damagePreview.actors.slice(0, 5);
    if (actList.length === 0) {
      ctx.fillStyle = pal.textMuted;
      ctx.font = `500 11px ${AXIS_EXP_FONT_SANS}`;
      ctx.fillText('评估步暂无出伤行动', dx + 14, y + 106);
    } else {
      actList.forEach((a, ai) => {
        const ay = y + 96 + ai * 22;
        drawRoundRect(ctx, dx + 14, ay, dmgCardW - 28, 19, 5);
        ctx.fillStyle = pal.bgSub;
        ctx.fill();

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = pal.text;
        ctx.font = `700 11px ${AXIS_EXP_FONT_SANS}`;
        const namePart = `${a.slotLabel} ${a.char}`;
        ctx.fillText(truncateText(ctx, namePart, 130), dx + 20, ay + 9.5);

        const skTone = a.skill.startsWith('EX2') ? 'purple' : a.skill.startsWith('EX1') ? 'blue' : 'muted';
        drawPill(ctx, dx + 154, ay + 2, 15, a.skill, axisExpToneColors(pal, skTone), {
          font: `700 9.5px ${AXIS_EXP_FONT_MONO}`,
          padX: 5,
          radius: 4,
        });

        ctx.fillStyle = pal.textMuted;
        ctx.font = `500 10px ${AXIS_EXP_FONT_MONO}`;
        ctx.fillText(`ATK ${a.atkPct}% · 暴伤 ${a.critDmgPct}%`, dx + 212, ay + 9.5);

        ctx.textAlign = 'right';
        ctx.fillStyle = pal.text;
        ctx.font = `700 11px ${AXIS_EXP_FONT_MONO}`;
        const dmgStr =
          a.skillExp > 0 && a.normalExp > 0
            ? `${axisExpFmtDmg(a.totalExp)} (技${axisExpFmtDmg(a.skillExp)}+普${axisExpFmtDmg(a.normalExp)})`
            : axisExpFmtDmg(a.totalExp);
        ctx.fillText(truncateText(ctx, dmgStr, dmgCardW - 380), dx + dmgCardW - 20, ay + 9.5);
      });
    }

    // --- Right Card: Expected Raid Score Preview ---
    drawRoundRect(ctx, sx, y, scoreCardW, dmgScoreSectionH, 11);
    ctx.fillStyle = pal.bgCard;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.save();
    drawRoundRect(ctx, sx, y, scoreCardW, dmgScoreSectionH, 11);
    ctx.clip();
    const scBarGrad = ctx.createLinearGradient(sx, y, sx + scoreCardW, y);
    scBarGrad.addColorStop(0, pal.gold);
    scBarGrad.addColorStop(1, pal.amber);
    ctx.fillStyle = scBarGrad;
    ctx.fillRect(sx, y, scoreCardW, 2.5);
    ctx.restore();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.text;
    ctx.font = `700 12.5px ${AXIS_EXP_FONT_SANS}`;
    ctx.fillText('期望总力战分数预览', sx + 14, y + 19);

    const roundPill = `${scorePreview.round} · 实时联动`;
    ctx.font = `700 10px ${AXIS_EXP_FONT_MONO}`;
    const roundPillW = measurePillWidth(ctx, roundPill, 7);
    drawPill(ctx, sx + scoreCardW - 14 - roundPillW, y + 10, 18, roundPill, axisExpToneColors(pal, 'gold'), {
      font: `700 10px ${AXIS_EXP_FONT_MONO}`,
      padX: 7,
      radius: 9,
    });

    // Hero Score
    ctx.textAlign = 'left';
    ctx.fillStyle = scorePreview.total != null ? pal.gold : pal.red;
    ctx.font = `800 22px ${AXIS_EXP_FONT_MONO}`;
    const scoreHeroStr = scorePreview.total != null ? axisExpFmtInt(scorePreview.total) : scorePreview.error || '参数不完整';
    ctx.fillText(truncateText(ctx, scoreHeroStr, scoreCardW - 28), sx + 14, y + 48);

    ctx.fillStyle = pal.textMuted;
    ctx.font = `500 10.5px ${AXIS_EXP_FONT_SANS}`;
    const scMetaStr = `联动伤害 ${axisExpFmtDmg(scorePreview.maxDmg)} ｜ 5人基础HP和 ${axisExpFmtInt(scorePreview.hpSum)}`;
    ctx.fillText(truncateText(ctx, scMetaStr, scoreCardW - 28), sx + 14, y + 71);

    // Score param pills
    const spY = y + 83;
    ctx.font = `600 10px ${AXIS_EXP_FONT_SANS}`;
    for (const pi of scoreParamLayout.placed) {
      drawPill(ctx, sx + 14 + pi.x, spY + pi.y, 18, pi.text, {
        fg: pal.textSub,
        bg: pal.bgSub,
        bd: pal.border,
      }, { font: `600 10px ${AXIS_EXP_FONT_SANS}`, padX: 6, radius: 5 });
    }

    // 2x3 Score breakdown mini-grid
    const gridTop = spY + scoreParamLayout.totalH + 8;
    const cellGapX = 8;
    const cellW = (scoreCardW - 28 - cellGapX) / 2;
    scorePreview.breakdown.forEach((it, bi) => {
      const col = bi % 2;
      const row = Math.floor(bi / 2);
      const bx = sx + 14 + col * (cellW + cellGapX);
      const by = gridTop + row * 22;
      drawRoundRect(ctx, bx, by, cellW, 19, 5);
      ctx.fillStyle = pal.bgSub;
      ctx.fill();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = pal.textMuted;
      ctx.font = `600 10px ${AXIS_EXP_FONT_SANS}`;
      ctx.fillText(it.label, bx + 7, by + 9.5);

      ctx.textAlign = 'right';
      ctx.fillStyle = it.value != null ? axisExpToneColors(pal, it.tone).fg : pal.red;
      ctx.font = `700 10.5px ${AXIS_EXP_FONT_MONO}`;
      ctx.fillText(it.value != null ? axisExpFmtInt(it.value) : '-', bx + cellW - 7, by + 9.5);
    });

    y += dmgScoreSectionH + gapSec;
  }

  // ==================== 3. PARTY & SISTER STRIP ====================
  if (includeParty) {
    const cardGap = 9;
    const cardW = (innerW - cardGap * 4) / 5;
    members.forEach((m, idx) => {
      const cx = pad + idx * (cardW + cardGap);
      drawRoundRect(ctx, cx, y, cardW, partyCardsH, 10);
      ctx.fillStyle = pal.bgCard;
      ctx.fill();
      ctx.strokeStyle = m.valid ? pal.border : pal.borderSubtle;
      ctx.lineWidth = 1;
      ctx.stroke();

      if (!m.valid) {
        ctx.fillStyle = pal.textMuted;
        ctx.font = `600 12px ${AXIS_EXP_FONT_SANS}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${m.slotLabel} 空位`, cx + cardW / 2, y + partyCardsH / 2);
        return;
      }

      // Row 1: Slot + Char Name + Tier
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = `700 10.5px ${AXIS_EXP_FONT_MONO}`;
      const tierW = measurePillWidth(ctx, m.tier, 5);
      drawPill(ctx, cx + cardW - 10 - tierW, y + 10, 18, m.tier, axisExpToneColors(pal, 'accent'), {
        font: `700 10.5px ${AXIS_EXP_FONT_MONO}`,
        padX: 5,
        radius: 5,
      });

      ctx.fillStyle = pal.text;
      ctx.font = `700 13px ${AXIS_EXP_FONT_SANS}`;
      const titleStr = `${m.slotLabel} ${m.char}`;
      ctx.fillText(truncateText(ctx, titleStr, cardW - tierW - 26), cx + 10, y + 19);

      // Row 2: Subtitle (Zh name + Face)
      ctx.fillStyle = pal.textMuted;
      ctx.font = `500 10.5px ${AXIS_EXP_FONT_SANS}`;
      const subName = m.nameZh && m.nameZh !== m.char ? `${m.nameZh} · ${m.titleZh || m.face}` : m.titleZh || m.face;
      ctx.fillText(truncateText(ctx, subName, cardW - 20), cx + 10, y + 36);

      // Row 3: Element / Race / Prof / Adv pills
      let px = cx + 10;
      const py = y + 48;
      const elCol = pal.el[m.attribute] || axisExpToneColors(pal, 'muted');
      px += drawPill(ctx, px, py, 17, m.attribute, elCol, { font: `700 10px ${AXIS_EXP_FONT_SANS}`, padX: 5, radius: 4 }) + 4;
      px += drawPill(ctx, px, py, 17, m.race, axisExpToneColors(pal, 'muted'), { font: `600 10px ${AXIS_EXP_FONT_SANS}`, padX: 5, radius: 4 }) + 4;
      if (m.profShort) {
        px += drawPill(ctx, px, py, 17, m.profShort, axisExpToneColors(pal, 'blue'), { font: `700 10px ${AXIS_EXP_FONT_MONO}`, padX: 5, radius: 4 }) + 4;
      }
      if (m.advTag && px + 44 < cx + cardW - 6) {
        drawPill(ctx, px, py, 17, m.advTag.text, axisExpToneColors(pal, m.advTag.tone), { font: `700 9.5px ${AXIS_EXP_FONT_SANS}`, padX: 4, radius: 4 });
      }

      // Row 4: CT + EX Up
      ctx.fillStyle = pal.textSub;
      ctx.font = `500 10.5px ${AXIS_EXP_FONT_MONO}`;
      ctx.fillText(truncateText(ctx, `${m.ctText}  ${m.exUpText}`, cardW - 20), cx + 10, y + 76);

      // Row 5: Default action + init CT + counter
      let bx = cx + 10;
      const by = y + 84;
      const actTone = m.defaultAction.startsWith('EX2') ? 'purple' : m.defaultAction.startsWith('EX1') ? 'blue' : 'muted';
      bx += drawPill(ctx, bx, by, 16, `默:${m.defaultAction}`, axisExpToneColors(pal, actTone), { font: `700 9.5px ${AXIS_EXP_FONT_MONO}`, padX: 5, radius: 4 }) + 4;
      bx += drawPill(ctx, bx, by, 16, m.initCtText, axisExpToneColors(pal, 'muted'), { font: `600 9.5px ${AXIS_EXP_FONT_MONO}`, padX: 4, radius: 4 }) + 4;
      for (const ct of m.counterTags) {
        ctx.font = `700 9.5px ${AXIS_EXP_FONT_SANS}`;
        const cw = measurePillWidth(ctx, ct, 4);
        if (bx + cw <= cx + cardW - 8) {
          bx += drawPill(ctx, bx, by, 16, ct, axisExpToneColors(pal, 'gold'), { font: `700 9.5px ${AXIS_EXP_FONT_SANS}`, padX: 4, radius: 4 }) + 4;
        }
      }
    });

    y += partyCardsH;

    if (hasAnySister) {
      y += 8;
      const sisGap = 10;
      const sisW = (innerW - sisGap) / 2;
      sisters.forEach((s, idx) => {
        const sx = pad + idx * (sisW + sisGap);
        drawRoundRect(ctx, sx, y, sisW, sisterBarH, 10);
        ctx.fillStyle = pal.bgCard;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1;
        ctx.stroke();

        const tagW = drawPill(ctx, sx + 10, y + 9, 18, s.slot, axisExpToneColors(pal, 'accent'), {
          font: `800 10.5px ${AXIS_EXP_FONT_MONO}`,
          padX: 6,
          radius: 5,
        });
        if (!s.valid) {
          ctx.fillStyle = pal.textMuted;
          ctx.font = `500 11.5px ${AXIS_EXP_FONT_SANS}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText('未编入 Sister', sx + 18 + tagW, y + 18);
          return;
        }

        const elCol = pal.el[s.attribute] || axisExpToneColors(pal, 'muted');
        let nx = sx + 16 + tagW;
        nx += drawPill(ctx, nx, y + 9, 18, s.attribute, elCol, { font: `700 10px ${AXIS_EXP_FONT_SANS}`, padX: 5, radius: 4 }) + 6;

        ctx.font = `600 10px ${AXIS_EXP_FONT_MONO}`;
        const gW = s.gaugeText ? measurePillWidth(ctx, s.gaugeText, 6) : 0;
        if (s.gaugeText) {
          drawPill(ctx, sx + sisW - 10 - gW, y + 9, 18, s.gaugeText, axisExpToneColors(pal, 'muted'), {
            font: `600 10px ${AXIS_EXP_FONT_MONO}`,
            padX: 6,
            radius: 9,
          });
        }

        ctx.fillStyle = pal.text;
        ctx.font = `700 12px ${AXIS_EXP_FONT_SANS}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const sisLabel = s.nameZh && s.nameZh !== s.name ? `${s.name}（${s.nameZh}）` : s.name;
        ctx.fillText(truncateText(ctx, sisLabel, sisW - (nx - sx) - gW - 18), nx, y + 18);

        ctx.fillStyle = pal.textMuted;
        ctx.font = `500 10.5px ${AXIS_EXP_FONT_SANS}`;
        const desc = [s.baseAtkBadge, s.activeShort ? `主动: ${s.activeShort}` : '', `触发: ${s.triggerText}`].filter(Boolean).join(' ｜ ');
        ctx.fillText(truncateText(ctx, desc, sisW - 22), sx + 11, y + 40);
      });
      y += sisterBarH;
    }

    y += gapSec;
  }

  // ==================== 4. EX CURVE CHART ====================
  if (includeChart && chart.points.length > 1) {
    drawRoundRect(ctx, pad, y, innerW, chartSectionH, 11);
    ctx.fillStyle = pal.bgCard;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = pal.text;
    ctx.font = `700 12px ${AXIS_EXP_FONT_SANS}`;
    ctx.fillText(`EX 槽实时曲线（上限 ${EX_GAUGE_MAX}）`, pad + 14, y + 18);

    ctx.textAlign = 'right';
    ctx.fillStyle = pal.textMuted;
    ctx.font = `500 10.5px ${AXIS_EXP_FONT_SANS}`;
    ctx.fillText('绿点 = 1CT连动 ｜ 金圈 = Sister触发 ｜ 红点 = 断档', pad + innerW - 14, y + 18);

    const pL = pad + 44;
    const pR = pad + innerW - 22;
    const pT = y + 34;
    const pB = y + chartSectionH - 24;
    const plotW = pR - pL;
    const plotH = pB - pT;
    const pts = chart.points;
    const xOf = (i) => pL + (pts.length <= 1 ? 0 : (i / (pts.length - 1)) * plotW);
    const yOf = (val) => pT + plotH - (Math.max(0, Math.min(EX_GAUGE_MAX, val)) / EX_GAUGE_MAX) * plotH;

    // Horizontal grid lines (400 / 200 / 0)
    [
      { v: 400, color: pal.borderStrong, dash: [4, 4], txtColor: pal.textMuted },
      { v: 200, color: pal.border, dash: [3, 4], txtColor: pal.textMuted },
      { v: 0, color: pal.redBorder, dash: [], txtColor: pal.red },
    ].forEach((g) => {
      const gy = yOf(g.v);
      ctx.save();
      ctx.strokeStyle = g.color;
      ctx.lineWidth = 1;
      ctx.setLineDash(g.dash);
      ctx.beginPath();
      ctx.moveTo(pL, gy);
      ctx.lineTo(pR, gy);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = g.txtColor;
      ctx.font = `600 10px ${AXIS_EXP_FONT_MONO}`;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(g.v), pL - 7, gy);
    });

    // Area gradient
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = xOf(idx);
      const py = yOf(p.ex);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.lineTo(xOf(pts.length - 1), pB);
    ctx.lineTo(xOf(0), pB);
    ctx.closePath();
    const areaGrad = ctx.createLinearGradient(0, pT, 0, pB);
    areaGrad.addColorStop(0, pal.accentSoft);
    areaGrad.addColorStop(1, 'rgba(99, 144, 255, 0.01)');
    ctx.fillStyle = areaGrad;
    ctx.fill();

    // Line
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const px = xOf(idx);
      const py = yOf(p.ex);
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    // Points & X-axis labels
    const labelEvery = pts.length > 32 ? 4 : pts.length > 18 ? 2 : 1;
    pts.forEach((p, idx) => {
      const px = xOf(idx);
      const py = yOf(p.ex);
      if (p.hasSis) {
        ctx.beginPath();
        ctx.arc(px, py, 6.2, 0, Math.PI * 2);
        ctx.strokeStyle = pal.gold;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(px, py, p.warn ? 4 : 3.2, 0, Math.PI * 2);
      ctx.fillStyle = p.warn ? pal.red : p.isOneCt ? pal.green : pal.accent;
      ctx.fill();

      if (idx === 0 || idx === pts.length - 1 || idx % labelEvery === 0) {
        ctx.fillStyle = pal.textMuted;
        ctx.font = `600 9.5px ${AXIS_EXP_FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(p.label, px, pB + 5);
      }
    });

    y += chartSectionH + gapSec;
  }

  // ==================== 5. FULL TIMELINE TABLE ====================
  drawRoundRect(ctx, pad, y, innerW, tableSectionH, 12);
  ctx.fillStyle = pal.bgCard;
  ctx.fill();
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.save();
  drawRoundRect(ctx, pad, y, innerW, tableSectionH, 12);
  ctx.clip();

  // Table column X offsets
  const xStep = pad;
  const xLeader = xStep + colStep;
  const xChars = [0, 1, 2, 3, 4].map((i) => xLeader + colLeader + i * colChar);
  const xEx = xChars[4] + colChar;
  const xStatus = xEx + colEx;
  const xDetail = xStatus + colStatus;

  // Table Header
  ctx.fillStyle = pal.bgHeader;
  ctx.fillRect(pad, y, innerW, tableHeadH);
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(pad, y + tableHeadH);
  ctx.lineTo(pad + innerW, y + tableHeadH);
  ctx.stroke();

  ctx.fillStyle = pal.textSub;
  ctx.font = `700 11.5px ${AXIS_EXP_FONT_SANS}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('步 / CT / 目标', xStep + colStep / 2, y + tableHeadH / 2);
  ctx.fillText('领队', xLeader + colLeader / 2, y + tableHeadH / 2);
  members.forEach((m, si) => {
    const cx = xChars[si] + colChar / 2;
    if (!m.valid) {
      ctx.fillStyle = pal.textMuted;
      ctx.font = `600 11px ${AXIS_EXP_FONT_SANS}`;
      ctx.fillText(`${m.slotLabel} 空位`, cx, y + tableHeadH / 2);
    } else {
      ctx.fillStyle = pal.text;
      ctx.font = `700 11.5px ${AXIS_EXP_FONT_SANS}`;
      ctx.fillText(truncateText(ctx, `${m.slotLabel} ${m.char}`, colChar - 10), cx, y + 13);
      ctx.fillStyle = (pal.el[m.attribute] || axisExpToneColors(pal, 'muted')).fg;
      ctx.font = `600 9.5px ${AXIS_EXP_FONT_SANS}`;
      ctx.fillText(`${m.attribute} · ${m.race}${m.profShort ? ` · ${m.profShort}` : ''}`, cx, y + 27);
    }
  });
  ctx.fillStyle = pal.textSub;
  ctx.font = `700 11.5px ${AXIS_EXP_FONT_SANS}`;
  ctx.textAlign = 'right';
  ctx.fillText('EX', xEx + colEx - 10, y + tableHeadH / 2);
  ctx.textAlign = 'left';
  ctx.fillText('RUSH / Sister / 实时状态', xStatus + 10, y + tableHeadH / 2);
  if (includeDetails) {
    ctx.fillText('步末事件与明细', xDetail + 10, y + tableHeadH / 2);
  }

  // Table Rows
  let ry = y + tableHeadH;
  if (measuredRows.length === 0) {
    ctx.fillStyle = pal.bgRowEven;
    ctx.fillRect(pad, ry, innerW, 56);
    ctx.fillStyle = pal.textMuted;
    ctx.font = `600 12px ${AXIS_EXP_FONT_SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('暂无可导出的排轴步骤（请先在阵容中编入至少 1 名角色）', pad + innerW / 2, ry + 28);
  }
  measuredRows.forEach((mr, rowIdx) => {
    const { row: r, flow, wrappedDetails, rowH } = mr;
    // Base zebra fill
    ctx.fillStyle = rowIdx % 2 === 0 ? pal.bgRowEven : pal.bgRowOdd;
    ctx.fillRect(pad, ry, innerW, rowH);

    // Semantic row highlight
    if (r.isLoopHit) {
      ctx.fillStyle = pal.bgLoopHit;
      ctx.fillRect(pad, ry, innerW, rowH);
    } else if (r.isUnisonWait) {
      ctx.fillStyle = pal.bgUnisonWait;
      ctx.fillRect(pad, ry, innerW, rowH);
    } else if (r.raidTag) {
      ctx.fillStyle = r.raidTag.cls === 'break' ? pal.bgRaidBreak : r.raidTag.cls === 's2' ? pal.bgRaidS2 : pal.bgRaidS1;
      ctx.fillRect(pad, ry, innerW, rowH);
    }

    // Left bar indicator (1CT green / Unison cyan)
    if (r.isOneCt) {
      ctx.fillStyle = pal.green;
      ctx.fillRect(pad, ry, 3.5, rowH);
    } else if (r.isUnisonWait) {
      ctx.fillStyle = pal.cyan;
      ctx.fillRect(pad, ry, 3.5, rowH);
    }

    // Bottom divider
    ctx.strokeStyle = pal.borderSubtle;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, ry + rowH);
    ctx.lineTo(pad + innerW, ry + rowH);
    ctx.stroke();

    // Vertical subtle column lines
    ctx.strokeStyle = pal.borderSubtle;
    [xLeader, ...xChars, xEx, xStatus, ...(includeDetails ? [xDetail] : [])].forEach((vx) => {
      ctx.beginPath();
      ctx.moveTo(vx, ry);
      ctx.lineTo(vx, ry + rowH);
      ctx.stroke();
    });

    const midY = ry + rowH / 2;

    // Col 1: Step / CT / Target / Raid tag
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const stepTopY = r.raidTag ? midY - 9 : midY;
    ctx.fillStyle = pal.text;
    ctx.font = `800 11.5px ${AXIS_EXP_FONT_MONO}`;
    const stepLabel = `#${r.step}`;
    const stepNumW = ctx.measureText(stepLabel).width;
    ctx.fillText(stepLabel, xStep + 9, stepTopY);
    ctx.fillStyle = pal.textMuted;
    ctx.font = `600 10.5px ${AXIS_EXP_FONT_MONO}`;
    ctx.fillText(`T${r.totalCt}`, xStep + 14 + stepNumW, stepTopY);

    // Target pill on right side of step cell
    const tgtTone = r.targetPinned ? 'purple' : 'muted';
    ctx.font = `700 9.5px ${AXIS_EXP_FONT_SANS}`;
    const tgtW = measurePillWidth(ctx, r.targetText, 4);
    drawPill(ctx, xStep + colStep - 6 - tgtW, stepTopY - 8.5, 17, r.targetText, axisExpToneColors(pal, tgtTone), {
      font: `700 9.5px ${AXIS_EXP_FONT_SANS}`,
      padX: 4,
      radius: 4,
    });

    if (r.raidTag) {
      const rtTone = r.raidTag.cls === 'break' ? 'green' : r.raidTag.cls === 's2' ? 'purple' : 'blue';
      drawPill(ctx, xStep + 9, midY + 4, 15, r.raidTag.text, axisExpToneColors(pal, rtTone), {
        font: `700 9px ${AXIS_EXP_FONT_SANS}`,
        padX: 5,
        radius: 4,
      });
    }

    // Col 2: Leader
    if (r.isUnisonWait) {
      ctx.font = `700 10px ${AXIS_EXP_FONT_SANS}`;
      const uw = measurePillWidth(ctx, '合流等待', 6);
      drawPill(ctx, xLeader + (colLeader - uw) / 2, midY - 9.5, 19, '合流等待', axisExpToneColors(pal, 'cyan'), {
        font: `700 10px ${AXIS_EXP_FONT_SANS}`,
        padX: 6,
        radius: 5,
      });
    } else if (r.isUnison) {
      ctx.fillStyle = pal.text;
      ctx.font = `700 11px ${AXIS_EXP_FONT_SANS}`;
      ctx.textAlign = 'center';
      ctx.fillText(truncateText(ctx, r.leaderText, colLeader - 10), xLeader + colLeader / 2, midY);
    } else {
      ctx.fillStyle = pal.textMuted;
      ctx.font = `600 11.5px ${AXIS_EXP_FONT_MONO}`;
      ctx.textAlign = 'center';
      ctx.fillText(r.leaderText, xLeader + colLeader / 2, midY);
    }

    // Cols 3..7: 5 Character action/wait cells
    r.cells.forEach((cell, si) => {
      const cx = xChars[si];
      if (cell.kind === 'empty') {
        ctx.fillStyle = pal.textMuted;
        ctx.font = `500 11px ${AXIS_EXP_FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText('-', cx + colChar / 2, midY);
        return;
      }

      if (cell.kind === 'wait') {
        ctx.fillStyle = cell.isNextUp ? pal.green : cell.isPulled ? pal.cyan : pal.textMuted;
        ctx.font = cell.isNextUp ? `800 12px ${AXIS_EXP_FONT_MONO}` : `600 11.5px ${AXIS_EXP_FONT_MONO}`;
        ctx.textAlign = 'center';
        const waitTxt = `${cell.text}${cell.charge ? (cell.charge === 'super' ? ' ✦' : ' ⚡') : ''}`;
        ctx.fillText(waitTxt, cx + colChar / 2, midY);
        return;
      }

      // Acting cell: styled capsule
      const actTone =
        cell.style === 'down'
          ? 'red'
          : cell.style === 'unison'
          ? 'cyan'
          : cell.style === 'ex2'
          ? 'purple'
          : cell.style === 'ex1'
          ? 'blue'
          : cell.style === 'charge'
          ? 'amber'
          : 'muted';
      const ac = axisExpToneColors(pal, actTone);
      const hasSub = Boolean(cell.sub || cell.targetSub);
      const boxH = hasSub ? 22 : 24;
      const boxY = hasSub ? ry + 5 : midY - boxH / 2;
      drawRoundRect(ctx, cx + 6, boxY, colChar - 12, boxH, 6);
      ctx.fillStyle = ac.bg;
      ctx.fill();
      ctx.strokeStyle = ac.bd;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Action text on left + tags on right inside capsule
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = cell.style === 'normal' ? pal.text : ac.fg;
      ctx.font = `800 11px ${AXIS_EXP_FONT_MONO}`;
      ctx.fillText(truncateText(ctx, cell.label, colChar - 24), cx + 12, boxY + boxH / 2 + 0.5);

      let tx = cx + colChar - 10;
      for (let ti = cell.tags.length - 1; ti >= 0; ti--) {
        const tg = cell.tags[ti];
        ctx.font = `700 9px ${AXIS_EXP_FONT_SANS}`;
        const tw = measurePillWidth(ctx, tg.text, 4);
        if (tx - tw < cx + 52) break;
        tx -= tw;
        drawPill(ctx, tx, boxY + (boxH - 15) / 2, 15, tg.text, axisExpToneColors(pal, tg.tone), {
          font: `700 9px ${AXIS_EXP_FONT_SANS}`,
          padX: 4,
          radius: 4,
        });
        tx -= 3;
      }

      if (hasSub) {
        ctx.fillStyle = pal.textMuted;
        ctx.font = `500 9.5px ${AXIS_EXP_FONT_MONO}`;
        ctx.textAlign = 'center';
        ctx.fillText(truncateText(ctx, [cell.sub, cell.targetSub].filter(Boolean).join(' · '), colChar - 10), cx + colChar / 2, boxY + boxH + 10);
      }
    });

    // Col 8: EX
    const exCol = axisExpToneColors(pal, r.ex.tone);
    const hasExSub = Boolean(r.ex.sub || r.ex.nBomb);
    const exMainY = hasExSub ? midY - 7 : midY;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const exMainStr = `${r.ex.value}${r.ex.crystal > 0 ? `+${r.ex.crystal}` : ''}${r.ex.overflow ? '▲' : ''}`;
    ctx.fillStyle = exCol.fg;
    ctx.font = `800 12.5px ${AXIS_EXP_FONT_MONO}`;
    ctx.fillText(exMainStr, xEx + colEx - 10, exMainY);
    if (hasExSub) {
      ctx.fillStyle = r.ex.nBomb ? pal.green : pal.textMuted;
      ctx.font = `600 9.5px ${AXIS_EXP_FONT_MONO}`;
      ctx.fillText(r.ex.nBomb || r.ex.sub, xEx + colEx - 10, midY + 9);
    }

    // Col 9: RUSH / Sister / Live Status Badges
    const statusStartY = ry + Math.max(7, (rowH - flow.totalH) / 2);
    for (const item of flow.placed) {
      const ix = xStatus + 8 + item.x;
      const iy = statusStartY + item.y;
      if (item.kind === 'rush') {
        ctx.fillStyle = pal.textMuted;
        ctx.font = `700 11px ${AXIS_EXP_FONT_MONO}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.text, ix, iy + 9.5);
      } else if (item.kind === 'sis') {
        const sCol = item.fired
          ? axisExpToneColors(pal, 'gold')
          : { fg: pal.textSub, bg: pal.bgSub, bd: pal.border };
        drawPill(ctx, ix, iy, 19, item.text, sCol, { font: badgeFont, padX: 6, radius: 5 });
      } else {
        drawPill(ctx, ix, iy, 19, item.text, axisExpToneColors(pal, item.tone), { font: badgeFont, padX: 6, radius: 5 });
      }
    }

    // Optional Col 10: Details
    if (includeDetails && wrappedDetails.length > 0) {
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.font = detailFont;
      const dStartY = ry + Math.max(9, (rowH - wrappedDetails.length * 15) / 2) + 7;
      wrappedDetails.forEach((dl, di) => {
        ctx.fillStyle = axisExpToneColors(pal, dl.tone).fg;
        ctx.fillText(dl.text, xDetail + 8, dStartY + di * 15);
      });
    }

    ry += rowH;
  });

  ctx.restore();
  y += tableSectionH + 12;

  // ==================== 6. FOOTER ====================
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = pal.textMuted;
  ctx.font = `600 11px ${AXIS_EXP_FONT_SANS}`;
  ctx.fillText(`クルスタ伤害计算器 v${meta.version} · 作者: ${meta.author} · 本地离线导出`, pad + 4, y + footerH / 2);

  ctx.textAlign = 'right';
  ctx.fillText('绿纵条 = 1CT连动 ｜ 青纵条 = Unison合流 ｜ 绿底 = 1CT稳态闭环', pad + innerW - 4, y + footerH / 2);

  ctx.restore();

  return {
    logicalWidth: logicalW,
    logicalHeight: Math.round(totalLogicalH),
    pixelWidth: pixelW,
    pixelHeight: pixelH,
    dpr,
  };
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('无法生成 PNG 图像'));
      }, 'image/png');
      return;
    }
    try {
      const dataUrl = canvas.toDataURL('image/png');
      const bin = atob(dataUrl.split(',')[1] || '');
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      resolve(new Blob([bytes], { type: 'image/png' }));
    } catch (err) {
      reject(err);
    }
  });
}

export function closeExAxisExportModal() {
  const dialog = document.querySelector('dialog.axis-export-modal[open]');
  if (!dialog) return false;
  dialog.close();
  return true;
}

export function openExAxisExportModal({ dbIndex, state, evalBase, showToast }) {
  closeExAxisExportModal();

  const opts = {
    theme: state.theme === 'light' ? 'light' : 'dark',
    includeDamageScore: true,
    includeParty: true,
    includeChart: true,
    includeDetails: Boolean(state.exLoop?.showStepDetails),
  };

  const dialog = document.createElement('dialog');
  dialog.className = 'axis-export-modal';
  dialog.setAttribute('aria-labelledby', 'axis-export-title');
  dialog.innerHTML = `<header class="axis-exp-head">
    <div class="axis-exp-title-row">
      <span class="ex-sis-slot-tag">PNG</span>
      <h2 id="axis-export-title">导出 EX 循环轴图</h2>
      <span class="sis-pick-cur-pill" id="axis-exp-meta-pill">正在渲染...</span>
    </div>
    <button class="btn btn-sm" type="button" data-axis-exp-close>关闭</button>
  </header>
  <div class="axis-exp-controls">
    <div class="axis-exp-opts">
      <label class="axis-exp-check"><input type="checkbox" name="includeDamageScore" ${opts.includeDamageScore ? 'checked' : ''}><span>含期望伤害与总力分数</span></label>
      <label class="axis-exp-check"><input type="checkbox" name="includeParty" ${opts.includeParty ? 'checked' : ''}><span>含阵容与 Sister</span></label>
      <label class="axis-exp-check"><input type="checkbox" name="includeChart" ${opts.includeChart ? 'checked' : ''}><span>含 EX 曲线</span></label>
      <label class="axis-exp-check"><input type="checkbox" name="includeDetails" ${opts.includeDetails ? 'checked' : ''}><span>含步末明细</span></label>
      <label class="axis-exp-theme"><span>主题</span>
        <select class="sel-sm" name="theme">
          <option value="dark" ${opts.theme === 'dark' ? 'selected' : ''}>暗夜星穹</option>
          <option value="light" ${opts.theme === 'light' ? 'selected' : ''}>清爽亮色</option>
        </select>
      </label>
    </div>
    <div class="axis-exp-actions">
      <button class="btn btn-sm" type="button" id="btn-axis-exp-copy">复制图片</button>
      <button class="btn btn-sm btn-primary" type="button" id="btn-axis-exp-download">下载 PNG</button>
    </div>
  </div>
  <div class="axis-exp-preview-wrap">
    <canvas id="axis-exp-canvas" class="axis-exp-canvas"></canvas>
  </div>`;

  const canvas = dialog.querySelector('#axis-exp-canvas');
  const metaPill = dialog.querySelector('#axis-exp-meta-pill');
  const btnCopy = dialog.querySelector('#btn-axis-exp-copy');
  const btnDownload = dialog.querySelector('#btn-axis-exp-download');
  let latestModel = null;

  function rerenderCanvas() {
    latestModel = buildExAxisExportModel({ dbIndex, state, evalBase, options: opts });
    const dim = renderExAxisToCanvas(latestModel, canvas);
    metaPill.textContent = `${latestModel.meta.totalSteps} 步 · ${dim.pixelWidth}×${dim.pixelHeight}px (${dim.dpr}x)`;
  }

  dialog.addEventListener('change', (ev) => {
    const t = ev.target;
    if (t.name === 'includeDamageScore') opts.includeDamageScore = Boolean(t.checked);
    else if (t.name === 'includeParty') opts.includeParty = Boolean(t.checked);
    else if (t.name === 'includeChart') opts.includeChart = Boolean(t.checked);
    else if (t.name === 'includeDetails') opts.includeDetails = Boolean(t.checked);
    else if (t.name === 'theme') opts.theme = t.value === 'light' ? 'light' : 'dark';
    else return;
    rerenderCanvas();
  });

  dialog.addEventListener('click', async (ev) => {
    if (ev.target === dialog || ev.target.closest('[data-axis-exp-close]')) {
      dialog.close();
      return;
    }
    if (ev.target.closest('#btn-axis-exp-download')) {
      if (!latestModel) return;
      btnDownload.disabled = true;
      try {
        const blob = await canvasToPngBlob(canvas);
        const filename = latestModel.meta.filename;
        if (window.Android && typeof window.Android.exportImage === 'function') {
          const dataUrl = canvas.toDataURL('image/png');
          window.Android.exportImage(filename, dataUrl);
        } else {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1500);
        }
        showToast?.(`已导出高清轴图：${filename}`);
      } catch (err) {
        showToast?.(`导出图片失败：${err?.message || '未知错误'}`);
      } finally {
        btnDownload.disabled = false;
      }
      return;
    }
    if (ev.target.closest('#btn-axis-exp-copy')) {
      btnCopy.disabled = true;
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof window.ClipboardItem !== 'function') {
          showToast?.('当前浏览器环境不支持剪贴板写入图片，请点击「下载 PNG」保存');
          return;
        }
        const blob = await canvasToPngBlob(canvas);
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
        showToast?.('已复制高清轴图到剪贴板，可直接粘贴发送');
      } catch {
        showToast?.('剪贴板写入被当前环境限制（如 file://），请直接点击「下载 PNG」保存');
      } finally {
        btnCopy.disabled = false;
      }
    }
  });

  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.appendChild(dialog);
  dialog.showModal();
  rerenderCanvas();
  return dialog;
}
