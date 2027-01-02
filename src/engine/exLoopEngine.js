// Dual-Mode EX-Loop & CT/Notes Timeline Simulation Engine for Twinkle Star Knights
// Mode 1: Steady-state 1CT / EX-loop diagnostic & equipment gap solver
// Mode 2: Discrete-event CT / Notes timeline simulator with real buff durations, Sister gauge/active triggers & EX curve
import {
  ATTRIBUTES,
  CHARGE_BASE_CT,
  CT_SHORTEN_FLOOR,
  EX_ACTION_DIVISOR,
  EX_GAUGE_MAX,
  EX_UP_SKILL_CAP,
  NOTES_ADVANCE_FLOOR,
  ROCKET_START_ADVANCE,
  UNISON_EX_PER_MEMBER,
  countAccessoryAttrBonus,
  floorSafe,
  getEffectiveStar,
  resolveCardStarAbility,
  resolveCardTierStats,
  resolveMemberEnchants,
  resolveMemberEquipment,
} from './constants.js';
import {
  NEW_YEAR_KOUREI,
  NEW_YEAR_PATER,
  KOUREI_SISTER,
  PATER_SISTER,
  calcHitMask,
  inkFrontsForLevel,
  inkLevel,
  newYearEffectValue,
  newYearStartLevel,
  parseSubAttrGrants,
  resolveAutoExtraHits,
  resolveEffectDebuffRange,
  resolveEffectDurationMeta,
  resolveEffectiveBaseHits,
  resolveSkillHealSpec,
  resolveStepExtraHitsEntry,
  resolveSubAttrGrantTargets,
  skillHasExplicitSubAttrGrant,
} from './damageEngine.js';
import { parseEnemyTarget, resolveEnemyTargets } from './enemyNotes.js';
import { FLAME_KOUREI, attackZones, isFlameRecord, needsFlameEnemies } from './inkZone.js';

// ============================================================
// 1. Core Formula Primitives (Wiki-verified)
// ============================================================

export function isAbyssMember(m) {
  return m?.char === 'ネーゼマイン《悪戯》' && m.face === 'アビストリガー';
}

// The estimate assumes one full 30 EX drain per target, with 20% returned to the party.
export function estimateAbyssRefund(enemies) {
  return Math.min(5, Math.max(1, Math.floor(Number(enemies) || 5))) * 6;
}

export function calcEffectiveExUp(baseExUp, equipExUp = 0, skillBuffExUp = 0) {
  const base = Number(baseExUp) || 0;
  const equip = Number(equipExUp) || 0;
  const skill = Math.min(EX_UP_SKILL_CAP, Number(skillBuffExUp) || 0);
  return Math.max(0, base + equip + skill);
}

export function calcActionExGain(effectiveExUp, actionKind = 'normal', withered = false) {
  const div = EX_ACTION_DIVISOR[actionKind] || EX_ACTION_DIVISOR.normal;
  const raw = Math.ceil((100 + Math.max(0, effectiveExUp)) / div - 1e-9);
  return withered ? Math.floor(raw * 0.6) : raw;
}

export function calcUnisonExBonus(memberCount, sisterUnisonExPct = 0) {
  if (memberCount < 2) return 0;
  const base = memberCount * UNISON_EX_PER_MEMBER;
  return Math.round(base * (1 + (Number(sisterUnisonExPct) || 0) / 100));
}

export function calcEffectiveActionCt(baseCt, shortenPct = 0, delayPct = 0) {
  const ct = Math.max(1, Number(baseCt) || 15);
  const netShorten = (Number(shortenPct) || 0) - (Number(delayPct) || 0);
  const scaled = floorSafe((ct * (100 - netShorten)) / 100);
  return Math.max(CT_SHORTEN_FLOOR, scaled);
}

// Compute exact discrete probability distribution of effective return CT over uniform raw CT integers [rawMin..rawMax]
export function buildReturnCtDistribution(rawMin, rawMax, awakeCtDelta = 0, shortenPct = 0, delayPct = 0) {
  const lo = Math.max(1, Math.round(Number(rawMin) || 15));
  const hi = Math.max(lo, Math.round(Number(rawMax) || lo));
  const count = hi - lo + 1;
  const byCt = new Map();
  for (let c = lo; c <= hi; c++) {
    const bCt = Math.max(CT_SHORTEN_FLOOR, c + (Number(awakeCtDelta) || 0));
    const rCt = calcEffectiveActionCt(bCt, shortenPct, delayPct);
    const cur = byCt.get(rCt);
    if (cur) {
      cur.count += 1;
      cur.rawCts.push(c);
    } else {
      byCt.set(rCt, { ct: rCt, count: 1, rawCts: [c] });
    }
  }
  return [...byCt.values()]
    .sort((a, b) => a.ct - b.ct)
    .map((e) => ({ ct: e.ct, prob: e.count / count, count: e.count, total: count, rawCts: e.rawCts }));
}

export function calcChargeReturnCt(professions, shortenCt = 0) {
  if (!professions || professions.length === 0) return 9;
  const sum = professions.reduce((acc, p) => acc + (CHARGE_BASE_CT[p] ?? 9), 0);
  const avg = Math.floor(sum / professions.length);
  return Math.max(1, avg - (Number(shortenCt) || 0));
}

// Verified Sister Gauge mechanics (note.com empirical data + Wiki):
// Max gauge by Wiki chargeSpeed: 6 -> 100, 9~10 -> 150, 12~13 -> 200, 15~16 -> 250
// Per-event gain: Normal attack ~15.5 (15~16), EX skill ~15.5 (independent from normal attack!), Unison ~4.5 (0~9)
export const SISTER_CHARGE_NORMAL = 15.5;
export const SISTER_CHARGE_EX = 15.5;
export const SISTER_CHARGE_UNISON = 4.5;

// Parse skill reuse cooldown (`再使用時間 X CT`) from fullText (e.g. アポロ EX1 4CT, マトイ EX1 60CT, シャロン/セシア/サラン/プリムラ EX1 12CT, etc.)
export function parseSkillCooldownCt(skillObj) {
  if (!skillObj || !skillObj.fullText) return 0;
  const m = String(skillObj.fullText).match(/再使用時間\s*[：:]?\s*(\d+)\s*CT/);
  return m ? Math.max(0, Number(m[1]) || 0) : 0;
}

function getCooldownBaseSlot(skillName) {
  const s = String(skillName || '');
  if (s.startsWith('EX1')) return 'EX1';
  if (s.startsWith('EX2')) return 'EX2';
  return '';
}

export function calcSkillExCostDetailed(skillObj, opts = {}) {
  const {
    limitBreakReducePct = 0,
    // Backward-compatible flat/pct reduce (treated as self if separated fields not provided)
    skillFlatReduce = 0,
    skillPctReduce = 0,
    selfBuffFlatReduce = null,
    selfBuffPctReduce = null,
    otherBuffFlatReduce = 0,
    otherBuffPctReduce = 0,
    exPctIncrease = 0,
    rush = 0,
    selfEx1Uses = 0,
    exCastBySlot = null,
    members = null,
    fohActive = true,
    stunnedEnemies = 0,
    stateTransitions = 0,
    allyStunLoss = 0,
    ex2BlessingPerEx1 = 0,
    ex2BlessingFloor = 0,
    casterStarAbility = null,
    currentEx = EX_GAUGE_MAX,
    costOverride = null,
  } = opts;

  if (costOverride !== null && costOverride !== '' && Number.isFinite(Number(costOverride))) {
    const v = Math.max(0, Math.round(Number(costOverride)));
    return { cost: v, base: v, summary: `手动覆写 ${v}` };
  }
  if (!skillObj || !skillObj.loop) {
    return { cost: 0, base: 0, summary: '0' };
  }

  if (skillObj.loop.consumeAll) {
    const v = Math.max(skillObj.loop.minExReq || 100, Math.floor(currentEx));
    return { cost: v, base: v, summary: `全消耗(最低${skillObj.loop.minExReq || 100}) = ${v}` };
  }
  const base = Number(skillObj.loop.exCost) || 0;
  if (base <= 0) return { cost: 0, base: 0, summary: '0' };

  const immuneOther = Boolean(skillObj.loop.immuneOtherExReduce);
  const selfFlat = selfBuffFlatReduce !== null ? Number(selfBuffFlatReduce) || 0 : Number(skillFlatReduce) || 0;
  const selfPct = selfBuffPctReduce !== null ? Number(selfBuffPctReduce) || 0 : Number(skillPctReduce) || 0;
  const otherFlat = immuneOther ? 0 : Number(otherBuffFlatReduce) || 0;
  const otherPct = immuneOther ? 0 : Number(otherBuffPctReduce) || 0;
  const immuneSkipped = immuneOther && ((Number(otherBuffFlatReduce) || 0) > 0 || (Number(otherBuffPctReduce) || 0) > 0);

  const lbPct = Number(limitBreakReducePct) || 0;
  const incPct = Math.max(0, Number(exPctIncrease) || 0);
  const totalPct = Math.min(80, Math.max(-50, lbPct + selfPct + otherPct - incPct));
  const afterPct = Math.round(base * (1 - totalPct / 100));

  // Skill-local independent EX cost reduction (e.g. ラクシャ EX2 -RUSH×1, お祭りラクシャ -EX1×5, クラウディア, オオヒメ, メルエル, ルルゥ, リア)
  let selfDynReduce = 0;
  const dynNotes = [];
  for (const sr of skillObj.loop.selfExReduce || []) {
    let r = 0;
    if (sr.kind === 'rush') {
      r = Math.max(0, Math.floor(Number(rush) || 0)) * sr.coef;
      if (r > 0) dynNotes.push(`RUSH减-${r}`);
    } else if (sr.kind === 'self_ex1_uses') {
      r = Math.max(0, Number(selfEx1Uses) || 0) * sr.coef;
      if (r > 0) dynNotes.push(`EX1次数减-${r}`);
    } else if (sr.kind === 'filtered_ex_uses') {
      let cnt = 0;
      if (Array.isArray(members) && Array.isArray(exCastBySlot)) {
        for (let i = 0; i < members.length; i++) {
          if (members[i]?.valid && memberMatchesFilter(members[i], sr.filter)) {
            cnt += exCastBySlot[i] || 0;
          }
        }
      }
      r = cnt * sr.coef;
      if (r > 0) dynNotes.push(`条件EX次数减-${r}`);
    } else if (sr.kind === 'ally_count') {
      if (!sr.requireFoh || fohActive) {
        let cnt = 0;
        if (Array.isArray(members)) {
          for (const mem of members) {
            if (mem?.valid && memberMatchesFilter(mem, sr.filter)) cnt++;
          }
        }
        r = cnt * sr.coef;
        if (r > 0) dynNotes.push(`人数减-${r}`);
      }
    } else if (sr.kind === 'stunned_enemies') {
      r = Math.max(0, Number(stunnedEnemies) || 0) * sr.coef;
      if (r > 0) dynNotes.push(`眩晕敌减-${r}`);
    } else if (sr.kind === 'state_transitions') {
      let trCoef = sr.coef;
      let trCap = sr.cap || 0;
      const trDelta = casterStarAbility?.stateTransitionCostReduceDelta;
      if (trDelta && (trDelta.skills.includes(skillObj.skill) || trDelta.skills.includes(String(skillObj.skill || '').split('（')[0]))) {
        trCoef = Math.max(0, trCoef + (trDelta.coefDelta || 0));
        if (trCap > 0) trCap = Math.max(0, trCap + (trDelta.capDelta || 0));
      }
      r = Math.max(0, Number(stateTransitions) || 0) * trCoef;
      if (trCap > 0) r = Math.min(trCap, r);
      if (r > 0) dynNotes.push(`状态移行减-${r}`);
    } else if (sr.kind === 'ally_stun_loss') {
      r = Math.max(0, Number(allyStunLoss) || 0) * sr.coef;
      if (r > 0) dynNotes.push(`味方晕槽减-${r}`);
    }
    if (sr.kind !== 'state_transitions' && sr.cap > 0) r = Math.min(sr.cap, r);
    selfDynReduce += r;
  }

  // Permanent EX2 blessing from own EX1 (e.g. セシア《前夜》 万成の恩寵: EX1 uses * 20, floor 150)
  let blessingReduce = 0;
  const isEx2Skill = String(skillObj.skill || '').startsWith('EX2');
  if (isEx2Skill && ex2BlessingPerEx1 > 0 && selfEx1Uses > 0) {
    blessingReduce = selfEx1Uses * ex2BlessingPerEx1;
    dynNotes.push(`万成恩寵减-${blessingReduce}`);
  }

  const buffFlatUsed = selfFlat + otherFlat;
  const rawFinal = afterPct - buffFlatUsed - selfDynReduce - blessingReduce;
  const effFloor = Math.max(Number(skillObj.loop.minExFloor) || 0, isEx2Skill ? Number(ex2BlessingFloor) || 0 : 0);
  const floorApplied = effFloor > 0 && rawFinal < effFloor;
  const cost = Math.max(effFloor, Math.max(0, Math.round(rawFinal)));

  const parts = [`基${base}`];
  if (totalPct > 0) parts.push(`-${totalPct}%(${afterPct})`);
  else if (totalPct < 0) parts.push(`+${-totalPct}%(${afterPct})`);
  if (buffFlatUsed > 0) parts.push(`Buff-${buffFlatUsed}`);
  if (dynNotes.length > 0) parts.push(dynNotes.join('+'));
  if (floorApplied) parts.push(`下限${effFloor}`);
  if (immuneSkipped) parts.push(`免疫他星骑士减费`);

  return {
    cost,
    base,
    afterPct,
    selfDynReduce: selfDynReduce + blessingReduce,
    buffFlatUsed,
    immuneOther,
    immuneSkipped,
    minFloor: effFloor,
    floorApplied,
    summary: `${parts.join(' → ')} = ${cost}`,
  };
}

export function calcSkillExCost(skillObj, opts = {}) {
  return calcSkillExCostDetailed(skillObj, opts).cost;
}

function memberMatchesSingleTag(member, tag) {
  if (!member || !member.valid) return false;
  if (ATTRIBUTES.includes(tag)) {
    return member.attribute === tag || member.subAttr === tag || member.god;
  }
  if (member.race && member.race.includes(tag)) return true;
  if (member.profession === tag) return true;
  if (member.attackType === tag) return true;
  if (member.belonging && member.belonging.split('/').includes(tag)) return true;
  return false;
}

// Check if member satisfies filter tags (OR logic, used by character skills)
export function memberMatchesFilter(member, filterTags) {
  if (!filterTags || filterTags.length === 0) return true;
  return filterTags.some((tag) => memberMatchesSingleTag(member, tag));
}

function getExUpValue(effect, members) {
  if (!effect.perAlly) return effect.value;
  return effect.value * members.filter((m) => m?.valid && memberMatchesFilter(m, effect.perAlly)).length;
}

// Check if member satisfies structured condition { allOf?: string[], anyOf?: string[] } (supports AND "かつ" and OR "または")
export function memberMatchesCondition(member, cond) {
  if (!member || !member.valid) return false;
  if (!cond) return true;
  if (cond.allOf && cond.allOf.length > 0) {
    if (!cond.allOf.every((tag) => memberMatchesSingleTag(member, tag))) return false;
  }
  if (cond.anyOf && cond.anyOf.length > 0) {
    if (!cond.anyOf.some((tag) => memberMatchesSingleTag(member, tag))) return false;
  }
  return true;
}

// Resolve target indices (0..4) for a parsed loop effect clause
export function resolveLoopTargets(targetSpec, casterIdx, members, positions, activeIndices = [], extraCtx = null) {
  const validIndices = members.map((m, i) => (m && m.valid ? i : -1)).filter((i) => i >= 0);
  if (!targetSpec || validIndices.length === 0) return [];
  const { scope, filter = [], lanes = 1, rank = 1, includeSelfSubAttr = false } = targetSpec;
  const effFilter = [...filter];
  if (includeSelfSubAttr) {
    const casterSub = members[casterIdx]?.subAttr;
    if (casterSub && ATTRIBUTES.includes(casterSub) && !effFilter.includes(casterSub)) {
      effFilter.push(casterSub);
    }
  }

  const byFilter = (list) => list.filter((i) => memberMatchesFilter(members[i], effFilter));

  switch (scope) {
    case 'self':
      return members[casterIdx]?.valid ? [casterIdx] : [];
    case 'all_allies':
      return byFilter(validIndices);
    case 'allies_except_self':
      return byFilter(validIndices.filter((i) => i !== casterIdx));
    case 'filtered_allies':
      return byFilter(validIndices);
    case 'unison':
      return byFilter(activeIndices.filter((i) => members[i]?.valid));
    case 'subattr_allies':
      return byFilter(validIndices.filter((i) => Boolean(members[i]?.subAttr)));
    case 'stealth_allies': {
      const stArr = extraCtx?.stealth;
      return byFilter(validIndices.filter((i) => Boolean(stArr ? stArr[i] : false)));
    }
    case 'self_and_right': {
      const cPos = members[casterIdx]?.position ?? casterIdx + 1;
      const right = byFilter(
        validIndices.filter((i) => {
          const d = (members[i].position ?? i + 1) - cPos;
          return d > 0 && d <= lanes;
        })
      );
      const out = members[casterIdx]?.valid ? [casterIdx] : [];
      for (const r of right) if (!out.includes(r)) out.push(r);
      return out;
    }
    case 'self_and_left': {
      const cPos = members[casterIdx]?.position ?? casterIdx + 1;
      const left = byFilter(
        validIndices.filter((i) => {
          const d = cPos - (members[i].position ?? i + 1);
          return d > 0 && d <= lanes;
        })
      );
      const out = members[casterIdx]?.valid ? [casterIdx] : [];
      for (const l of left) if (!out.includes(l)) out.push(l);
      return out;
    }
    case 'left_self': {
      const cPos = members[casterIdx]?.position ?? casterIdx + 1;
      return byFilter(
        validIndices.filter((i) => {
          const d = cPos - (members[i].position ?? i + 1);
          return d > 0 && d <= lanes;
        })
      );
    }
    case 'right_self': {
      const cPos = members[casterIdx]?.position ?? casterIdx + 1;
      return byFilter(
        validIndices.filter((i) => {
          const d = (members[i].position ?? i + 1) - cPos;
          return d > 0 && d <= lanes;
        })
      );
    }
    case 'around_self': {
      const cPos = members[casterIdx]?.position ?? casterIdx + 1;
      return byFilter(
        validIndices.filter((i) => {
          const d = Math.abs((members[i].position ?? i + 1) - cPos);
          return d > 0 && d <= lanes;
        })
      );
    }
    case 'frontmost': {
      const pool = validIndices.filter((i) => i !== casterIdx && positions[i] != null && positions[i] > 0);
      if (pool.length === 0) return [];
      const minPos = Math.min(...pool.map((i) => positions[i]));
      return byFilter(pool.filter((i) => positions[i] === minPos));
    }
    case 'lowest_atk': {
      const pool = byFilter(validIndices.filter((i) => positions[i] != null && positions[i] > 0));
      const src = pool.length > 0 ? pool : byFilter(validIndices);
      if (src.length === 0) return [];
      const sorted = [...src].sort(
        (a, b) => (members[a]?.tierStats?.atk || 0) - (members[b]?.tierStats?.atk || 0) || a - b
      );
      return [sorted[0]];
    }
    case 'highest_atk': {
      const src = byFilter(validIndices);
      if (src.length === 0) return [];
      const getAtk = (idx) => Number(members[idx]?.baseAtk || members[idx]?.tierStats?.atk || 0);
      const sorted = [...src].sort((a, b) => getAtk(b) - getAtk(a) || a - b);
      return [sorted[0]];
    }
    case 'has_unique_gauge': {
      return byFilter(validIndices.filter((i) => Boolean(members[i]?.uniqueState)));
    }
    case 'slowest_ct': {
      // アナ EX1 targets one off-bar ally. Keep that same ally after the warp changes the CT tiebreaker.
      if (extraCtx?.preWarpSlowest != null) return byFilter(extraCtx.preWarpSlowest);
      const pool = validIndices.filter((i) => !activeIndices.includes(i) && positions[i] > 0);
      pool.sort((a, b) => members[b].ctMax - members[a].ctMax || positions[b] - positions[a]);
      return byFilter(pool.slice(0, 1));
    }
    case 'backmost': {
      // If a backmost warp already ran in this skill, inherited backmost buffs target the exact pre-warp backmost group!
      if (extraCtx?.preWarpBackmost && extraCtx.preWarpBackmost.length > 0) {
        return byFilter(extraCtx.preWarpBackmost);
      }
      const pool = validIndices.filter((i) => positions[i] != null);
      if (pool.length === 0) return [];
      const maxPos = Math.max(...pool.map((i) => positions[i]));
      return byFilter(pool.filter((i) => positions[i] === maxPos));
    }
    case 'front_nth': {
      // Kurusta official rule: rank by DISTINCT CT coordinates (ACT bar 0CT = rank 1, next distinct CT = rank 2, etc.);
      // all allies sharing the rank-th CT coordinate are targeted together!
      const distinctCts = [...new Set(validIndices.map((i) => positions[i]).filter((p) => p != null))].sort((a, b) => a - b);
      const targetCt = distinctCts[rank - 1];
      if (targetCt == null) return [];
      return byFilter(validIndices.filter((i) => positions[i] === targetCt));
    }
    case 'front_from': {
      const distinctCts = [...new Set(validIndices.map((i) => positions[i]).filter((p) => p != null))].sort((a, b) => a - b);
      const minCt = distinctCts[rank - 1];
      if (minCt == null) return [];
      return byFilter(validIndices.filter((i) => positions[i] != null && positions[i] >= minCt));
    }
    case 'rightmost_n': {
      // Pick the rightmost `lanes` allies FIRST, then apply any post-selection filter (e.g. ソフィア|さざ波に揺られて EX1:
      // "一番右に配置されている味方のATK... / 対象が魔族または闇属性の場合、ノーツを7前方に移動" — never fall back to slot 4!).
      const cand = [...validIndices].sort((a, b) => (members[b].position ?? b + 1) - (members[a].position ?? a + 1));
      return byFilter(cand.slice(0, Math.max(1, lanes)));
    }
    case 'leftmost_n': {
      const cand = [...validIndices].sort((a, b) => (members[a].position ?? a + 1) - (members[b].position ?? b + 1));
      return byFilter(cand.slice(0, Math.max(1, lanes)));
    }
    default:
      return byFilter(validIndices);
  }
}

// ============================================================
// 2. Sister Passive & Active EX-Loop / Notes-Advance Parser
// ============================================================

const PROFESSION_ALIASES = [
  ['アタック', 'アタックタイプ'],
  ['ディフェンス', 'ディフェンスタイプ'],
  ['ヒール', 'ヒールタイプ'],
  ['スピード', 'スピードタイプ'],
  ['サポート', 'サポートタイプ'],
];

const BELONGING_TAGS = ['流星学園附属', '流星学園', '新星学園', '守護天使', 'ネビュラ', 'コラプサー', '極星学園'];

function extractConditionTags(text) {
  const tags = [];
  if (!text) return tags;
  for (const attr of ATTRIBUTES) {
    if (text.includes(`${attr}属性`)) tags.push(attr);
  }
  for (const race of ['人間', '神族', '魔族']) {
    if (text.includes(race)) tags.push(race);
  }
  for (const [norm, alias] of PROFESSION_ALIASES) {
    if (text.includes(alias)) tags.push(norm);
  }
  for (const atk of ['斬撃', '打撃', '魔法']) {
    if (text.includes(atk)) tags.push(atk);
  }
  for (const bel of BELONGING_TAGS) {
    if (text.includes(bel)) {
      if (bel === '流星学園' && text.includes('流星学園附属')) continue;
      tags.push(bel);
    }
  }
  return [...new Set(tags)];
}

function parseSisterCondition(text) {
  const tags = extractConditionTags(text);
  if (tags.length === 0) return null;
  if (text.includes('かつ')) {
    return { allOf: tags, label: tags.join('&') };
  }
  return { anyOf: tags, label: tags.join('/') };
}

function parseSisterChargeSpeed(raw) {
  const s = String(raw || '').trim();
  const mapMaxGauge = (avg) => {
    if (avg <= 7) return 100;
    if (avg <= 10.5) return 150;
    if (avg <= 13.5) return 200;
    return 250;
  };
  const mRange = s.match(/(\d+)\s*[～〜~\-]\s*(\d+)/);
  if (mRange) {
    const min = Number(mRange[1]);
    const max = Number(mRange[2]);
    const avg = (min + max) / 2;
    return { min, max, avg, maxGauge: mapMaxGauge(avg), raw: s, estimated: false };
  }
  const mSingle = s.match(/(\d+)/);
  if (mSingle) {
    const v = Number(mSingle[1]);
    return { min: v, max: v, avg: v, maxGauge: mapMaxGauge(v), raw: s, estimated: false };
  }
  return { min: 12, max: 13, avg: 12.5, maxGauge: 200, raw: '12～13(估)', estimated: true };
}

/**
 * Parse a Sister entry from database.json into structured EX-loop, CT, and Notes-advance mechanics.
 */
export function parseSisterLoopSpec(sis) {
  if (!sis) return null;
  const name = String(sis.name || '').replace(/\s+/g, '');
  const passiveText = String(sis.passiveText || '');
  const triggerText = String(sis.trigger || '').replace(/;&br/g, '\n');
  const activeTargetText = String(sis.activeTarget || '');
  const activeText = String(sis.activeText || '');
  const chargeSpeed = parseSisterChargeSpeed(sis.chargeSpeed);

  const mInitG = passiveText.match(/初期シスターゲージ\+(\d+)[％%]/);
  const initGaugePct = mInitG ? Number(mInitG[1]) : 20;

  const passives = {
    exUp: [],
    permCtDelta: [],
    firstCtDelta: [],
    firstExCostReduce: [],
    firstChargeShorten: [],
    firstRushDouble: [],
    normalUniqueGaugeBonus: [],
    initExBonus: 0,
  };

  // Split passive text into clauses
  const pClauses = passiveText
    .split(/[\n/／]/)
    .map((c) => c.trim())
    .filter(Boolean);

  for (const cl of pClauses) {
    // 1. Passive EX上昇アップ (e.g. パテル 闇&SPD+20, アナ【新春】 HEAL+15, せつな【開花】 雷&SPD+20)
    const mExUp = cl.match(/EX上昇を(\d+)アップ/);
    if (mExUp) {
      const cond = parseSisterCondition(cl);
      passives.exUp.push({
        cond,
        value: Number(mExUp[1]),
        label: `${cond ? cond.label : '全体'} EX上昇+${mExUp[1]}`,
      });
    }
    // 2. Passive initial action CT reduction (e.g. イレーナ【Xmas】, リップル, ここあ, キサナ)
    const mFirstCt = cl.match(/初回行動CT-(\d+)/);
    if (mFirstCt) {
      const cond = parseSisterCondition(cl);
      const fastestRoll = passiveText.includes('初回行動CT最速値抽選100%');
      passives.firstCtDelta.push({
        cond,
        delta: -Number(mFirstCt[1]),
        fastestRoll,
        label: `${cond ? cond.label : '全体'} 初回CT-${mFirstCt[1]}${fastestRoll ? '(必最速)' : ''}`,
      });
    } else {
      // 3. Permanent action CT reduction (e.g. ロロット 神族&HEAL -1, ルルゥ 魔族&HEAL -1)
      const mPermCt = cl.match(/行動CT-(\d+)/);
      if (mPermCt) {
        const cond = parseSisterCondition(cl);
        passives.permCtDelta.push({
          cond,
          delta: -Number(mPermCt[1]),
          label: `${cond ? cond.label : '全体'} 常驻CT-${mPermCt[1]}`,
        });
      }
    }
    // 4. One-shot EX cost reduction (花織)
    const mExRed = cl.match(/EX消費量(\d+)[％%]減少/);
    if (mExRed) {
      const cond = parseSisterCondition(cl);
      passives.firstExCostReduce.push({
        cond,
        pct: Number(mExRed[1]),
        uses: 1,
        label: `${cond ? cond.label : '全体'} 首技EX耗-${mExRed[1]}%`,
      });
    }
    // 5. One-shot charge return shorten (陽彩)
    const mChgS = cl.match(/チャージ時の戻り量を(\d+)[％%]短縮/);
    if (mChgS) {
      const cond = parseSisterCondition(cl);
      passives.firstChargeShorten.push({
        cond,
        pct: Number(mChgS[1]),
        uses: 1,
        label: `${cond ? cond.label : '全体'} 首蓄回弹-${mChgS[1]}%`,
      });
    }
    // 6. One-shot rush double (いろは)
    if (cl.includes('ラッシュ増加数が倍')) {
      const cond = parseSisterCondition(cl);
      passives.firstRushDouble.push({
        cond,
        uses: 1,
        label: `${cond ? cond.label : '全体'} 首动RUSH×2`,
      });
    }
    // 7. Battle start EX bonus (future-proof)
    const mInitEx = cl.match(/戦闘開始時.*?EXゲージ(?:を)?(\d+)/);
    if (mInitEx) {
      passives.initExBonus += Number(mInitEx[1]);
    }
    // 8. Normal attack unique gauge bonus (フィオナ【新春】: 光属性の通常攻撃のノックバック量2増加/「固有ゲージ」を1増加する)
    if (cl.includes('固有ゲージ') && cl.includes('増加')) {
      const mUg = cl.match(/(\d+)増加/);
      const prevLine = passiveText.split('固有ゲージ')[0].split('\n').pop() || '';
      const cond = parseSisterCondition(cl) || parseSisterCondition(prevLine);
      passives.normalUniqueGaugeBonus.push({
        cond,
        value: mUg ? Number(mUg[1]) : 1,
        label: `${cond ? cond.label : '全体'} 普攻固有槽+${mUg ? mUg[1] : 1}`,
      });
    }
  }

  // Classify active skill trigger
  let triggerKind = 'manual_only';
  let triggerCond = null;
  let triggerLabel = triggerText.split('\n')[0].trim();

  if (triggerText.includes('タイムライン6以上')) {
    triggerKind = 'trisha_pull';
  } else if (triggerText.includes('ユニゾン状態でACTバー')) {
    triggerKind = 'unison_arrive';
  } else if (triggerText.includes('ユニゾンコマンドを選択')) {
    triggerKind = 'unison_command';
  } else if (triggerText.includes('ユニゾンアタック後')) {
    triggerKind = 'unison_after';
    if (triggerText.includes('一番右')) triggerCond = { ...(triggerCond || {}), rightmostInUnison: true };
    if (triggerText.includes('フルオーバーヒール')) triggerCond = { ...(triggerCond || {}), requireFoh: true };
  } else if (triggerText.includes('EXスキル2')) {
    triggerKind = 'ex2_used';
  } else if (triggerText.includes('EXスキル1')) {
    triggerKind = 'ex1_used';
  } else if (triggerText.includes('HP回復系のEXスキル')) {
    triggerKind = 'heal_ex_used';
  } else if (triggerText.includes('ノックバック、または強制移動')) {
    triggerKind = 'knockback_ex';
  } else if (triggerText.includes('EXスキル使用時')) {
    triggerKind = 'any_ex_used';
    triggerCond = parseSisterCondition(triggerText);
  } else if (triggerText.includes('クリティカルが発生する直前')) {
    triggerKind = 'crit_attack';
  } else if (triggerText.includes('ラッシュ数が30の倍数')) {
    triggerKind = 'rush_30';
  } else if (triggerText.includes('デバフ・状態異常') && triggerText.includes('敵に味方から')) {
    triggerKind = 'debuff_or_ailment_applied';
  } else if (triggerText.includes('デバフ') && triggerText.includes('敵に味方から')) {
    triggerKind = 'debuff_applied';
  } else if (triggerText.includes('チャージ状態になった際')) {
    triggerKind = 'charge_gained';
  } else if (triggerText.includes('チャージ状態の味方がACTバー到達時')) {
    triggerKind = 'charged_arrive';
  } else if (triggerText.includes('299以下から300以上')) {
    triggerKind = 'ex_cross_300_up';
  } else if (triggerText.includes('300以上から299以下')) {
    triggerKind = 'ex_cross_300_down';
  } else if (triggerText.includes('いずれかの味方がACTバー到達時')) {
    triggerKind = 'any_ally_arrive';
  } else if (triggerText.includes('いずれかの味方の行動終了後')) {
    triggerKind = 'any_ally_action_end';
  } else if (triggerText.includes('EXスキル発動時にATKアップを付与')) {
    triggerKind = 'atk_buff_ex_used';
  } else if (triggerText.includes('状態移行した時')) {
    triggerKind = 'state_transition';
  } else if (triggerText.includes('いずれかの敵がスタンした時') || triggerText.includes('敵のスタンゲージが0になった直後')) {
    triggerKind = 'enemy_stunned';
  } else if (triggerText.includes('火傷を付与した時')) {
    triggerKind = 'burn_applied';
  } else if (triggerText.includes('状態異常効果が付与された際') && triggerText.includes('敵に味方から')) {
    triggerKind = 'ailment_applied';
  } else {
    triggerKind = 'manual_only';
  }

  // Parse active skill loop / notes / CT / EX effects
  const activeEffects = [];
  const aClauses = activeText
    .split(/[\n/／]/)
    .map((c) => c.trim())
    .filter(Boolean);

  // Inherit default condition from activeTarget / preceding clause (ignoring enemy targets)
  const allyTargetLines = activeTargetText
    .split(/[\n/／]/)
    .map((s) => s.trim())
    .filter((s) => s && !s.includes('敵'));
  const defaultTargetText = allyTargetLines.join(' ');
  const defaultTargetCond = defaultTargetText.includes('味方全体')
    ? null
    : parseSisterCondition(defaultTargetText);
  let lastClauseCond = defaultTargetCond;

  const isEnemyOnlyActive =
    activeTargetText.includes('敵') && !activeTargetText.includes('味方') && !activeTargetText.includes('ユニゾン') && !activeTargetText.includes('チャージ') && !activeTargetText.includes('ランブル') && !activeTargetText.includes('魔法') && !activeTargetText.includes('コラプサー');

  for (const cl of aClauses) {
    if (cl.startsWith('※')) continue;
    // Strip count-scaling expressions like `ヒールタイプの数×50%` so they never hijack `lastClauseCond` (e.g. [SIS] アナ【新春】).
    const clForCond = cl.replace(/[^/。、×+＋]*?(?:の味方)?の数×/g, '');
    const clCond = clForCond.includes('味方全体') ? null : parseSisterCondition(clForCond);
    if (clForCond.includes('味方全体')) lastClauseCond = null;
    else if (clCond) lastClauseCond = clCond;

    // 1. Direct EX gauge gain (ヴィーナス: EXゲージ100増加)
    const mExGain = cl.match(/EXゲージ(?:を)?(\d+)増加/);
    if (mExGain && !cl.includes('敵のEX')) {
      activeEffects.push({
        kind: 'ex_instant',
        value: Number(mExGain[1]),
        label: `EX +${mExGain[1]}`,
      });
    }

    // 2. Unison EX gain +% (ヴィーナス: ユニゾンアタック時のEX増加量50%アップ)
    const mUniPct = cl.match(/ユニゾンアタック時のEX(?:ゲージ)?(?:増加量|獲得量).*?(\d+)[％%]アップ/);
    if (mUniPct) {
      activeEffects.push({
        kind: 'unison_ex_pct',
        value: Number(mUniPct[1]),
        label: `合击 EX +${mUniPct[1]}%`,
      });
    }

    // 3. Active EX上昇 buff (ウィステリア【怠惰】: EX上昇30アップ(3CT))
    const mExUp = cl.match(/EX上昇(\d+)アップ(?:[（(](\d+)CT[）)])?/);
    if (mExUp) {
      const cond = cl.includes('味方全体') ? null : clCond || lastClauseCond;
      const dur = mExUp[2] ? Number(mExUp[2]) : 3;
      activeEffects.push({
        kind: 'ex_up',
        cond,
        value: Number(mExUp[1]),
        durationCt: dur,
        label: `${cond ? cond.label : '全体'} EX上昇+${mExUp[1]}(${dur}CT)`,
      });
    }

    // 4. Special warp / positional pull mechanics (トリシャ, ステラ, ここあ)
    if (cl.includes('前から2番目の味方をACTバーに強制移動')) {
      activeEffects.push({
        kind: 'warp_front2_to_act',
        label: '前2位拉至ACTバー强制合击',
      });
      continue;
    }
    if (cl.includes('前から2番目の味方をタイムライン上1の位置にする')) {
      activeEffects.push({
        kind: 'warp_front2_to_1',
        label: '前2位拉至1CT位置',
      });
      continue;
    }
    if (cl.includes('一番後方の味方のノーツを前から2番目の味方と同じ位置に移動')) {
      const reqCond = parseSisterCondition(cl);
      const mReq = cl.match(/(\d+)体以上編成/);
      activeEffects.push({
        kind: 'warp_backmost_to_front2',
        reqCond,
        reqCount: mReq ? Number(mReq[1]) : 0,
        label: `${reqCond ? reqCond.label + '≥' + (mReq ? mReq[1] : 3) + '时 ' : ''}最后方拉至前2位同格`,
      });
      continue;
    }

    // 5. Ally Notes advance (前方に移動)
    if (!isEnemyOnlyActive && cl.includes('前方に移動') && !cl.includes('敵のノーツ')) {
      const scope = cl.includes('一番後方の味方') ? 'backmost' : 'all';
      const cond = scope === 'backmost' ? null : cl.includes('味方全体') ? null : clCond || lastClauseCond;

      // Check conditional higher advance e.g. ネーゼマイン【HW】 15(15以上 -> 20) or ラクシャ 3～3(ラッシュ100以上 -> 5～5) or 陽彩 (最大3)
      const mMain = cl.match(/ノーツを(\d+)(?:[～〜~](\d+))?/);
      const mMaxOnly = cl.match(/最大(\d+)/);
      const mRush100 = cl.match(/ラッシュ100以上の時[、,]?\s*(\d+)/);
      const mPos15 = cl.match(/ノーツが15以上だった場合[、,]?\s*(\d+)/);
      const amount = mMain ? Number(mMain[1]) : mMaxOnly ? Number(mMaxOnly[1]) : 0;
      if (amount > 0) {
        const rush100Amount = mRush100 ? Number(mRush100[1]) : null;
        const pos15Amount = mPos15 ? Number(mPos15[1]) : null;
        const targetDesc = scope === 'backmost' ? '最后方' : cond ? cond.label : '全体';
        const extraDesc = rush100Amount ? `(R100+:${rush100Amount})` : pos15Amount ? `(≥15CT:${pos15Amount})` : '';
        activeEffects.push({
          kind: 'notes_advance',
          scope,
          cond,
          amount,
          rush100Amount,
          pos15Amount,
          label: `${targetDesc} 拉条+${amount}${extraDesc}`,
        });
      }
    }

    // 6. Ally Action CT shorten (行動CT短縮20%(4CT) / 行動CT15%短縮(1CT) / 行動CT10%短縮(1回まで))
    if (!isEnemyOnlyActive && !cl.includes('敵の行動CT')) {
      const mCtS = cl.match(/行動CT(?:短縮)?(\d+)[％%](?:短縮)?(?:[（(]([^）)]+)[）)])?/);
      if (mCtS) {
        const pct = Number(mCtS[1]);
        const paren = mCtS[2] || '';
        const mDur = paren.match(/(\d+)CT/);
        const once = paren.includes('1回まで');
        const durationCt = mDur ? Number(mDur[1]) : once ? 1 : 5;
        let scope = 'all';
        let cond = cl.includes('味方全体') ? null : clCond || lastClauseCond;
        if (cl.includes('ユニゾン参加者') || activeTargetText.includes('ユニゾン参加者')) {
          scope = 'unison';
          cond = null;
        } else if (cl.includes('チャージ状態') || activeTargetText.includes('チャージ状態')) {
          scope = 'charged';
          cond = null;
        } else if (activeTargetText.includes('ランブル参加者')) {
          scope = 'unison';
          cond = null;
        } else if (activeTargetText.includes('一番後方の味方') && !clCond) {
          scope = 'backmost';
          cond = null;
        }
        const scopeDesc =
          scope === 'unison' ? '合击者' : scope === 'charged' ? '蓄力者' : scope === 'backmost' ? '最后方' : cond ? cond.label : '全体';
        activeEffects.push({
          kind: 'ct_shorten',
          scope,
          cond,
          pct,
          durationCt,
          once,
          label: `${scopeDesc} CT缩短${pct}%(${once ? '1次' : durationCt + 'CT'})`,
        });
      }
    }

    // 7. Ally RUSH gain (リィベル【中華】: 味方のラッシュ数を5増加)
    const mRush = cl.match(/味方のラッシュ数を(\d+)増加/);
    if (mRush) {
      activeEffects.push({
        kind: 'rush_gain',
        value: Number(mRush[1]),
        label: `RUSH +${mRush[1]}`,
      });
    }

    // 8. Active HP heal (マグダレナ +50%, トワ先生 +30%)
    const mSisHeal = cl.match(/HPを?(\d+)[％%]回復/);
    if (mSisHeal) {
      activeEffects.push({
        kind: 'heal_hp',
        value: Number(mSisHeal[1]),
        label: `HP+${mSisHeal[1]}%`,
      });
    }
  }

  const passiveTags = [
    ...passives.exUp.map((x) => `被动:${x.label}`),
    ...passives.permCtDelta.map((x) => `被动:${x.label}`),
    ...passives.firstCtDelta.map((x) => `被动:${x.label}`),
    ...passives.firstExCostReduce.map((x) => `被动:${x.label}`),
    ...passives.firstChargeShorten.map((x) => `被动:${x.label}`),
    ...passives.firstRushDouble.map((x) => `被动:${x.label}`),
    ...passives.normalUniqueGaugeBonus.map((x) => `被动:${x.label}`),
  ];
  const activeTags = activeEffects.map((x) => x.label);
  const hasPassiveImpact = passiveTags.length > 0 || passives.initExBonus > 0;
  const hasActiveImpact = activeEffects.length > 0;

  return {
    name,
    attribute: sis.attribute || '',
    type: sis.type || '',
    race: sis.race || '',
    chargeSpeed,
    initGaugePct,
    triggerText,
    triggerLabel,
    triggerKind,
    triggerCond,
    activeTargetText,
    activeText,
    passiveText,
    passives,
    activeEffects,
    passiveTags,
    activeTags,
    summaryTags: [...passiveTags, ...activeTags],
    hasPassiveImpact,
    hasActiveImpact,
    hasLoopImpact: hasPassiveImpact || hasActiveImpact,
  };
}

// Inspect selected Sisters (Sister 1 & Sister 2) for all passive & active EX-loop / notes-advance mechanics
export function extractSisterLoopProfile(team, dbIndex) {
  const slotNames = [team?.sister1 || '', team?.sister2 || ''];
  const names = slotNames.filter(Boolean);
  const slots = [];
  let unisonExPct = 0;
  let unisonTriggerEx = 0;
  let initExBonus = 0;
  const notes = [];

  for (let si = 0; si < 2; si++) {
    const rawName = slotNames[si];
    if (!rawName) {
      slots.push(null);
      continue;
    }
    const norm = String(rawName).replace(/\s+/g, '');
    const sis = dbIndex.sisterByName.get(rawName) || dbIndex.sisterByName.get(norm);
    if (!sis) {
      slots.push(null);
      continue;
    }
    const spec = parseSisterLoopSpec(sis);
    slots.push({ slotIndex: si, ...spec });

    initExBonus += spec.passives.initExBonus;
    for (const ef of spec.activeEffects) {
      if (ef.kind === 'unison_ex_pct') unisonExPct += ef.value;
      if (ef.kind === 'ex_instant') unisonTriggerEx += ef.value;
    }
    if (spec.summaryTags.length > 0) {
      notes.push(`S${si + 1} ${spec.name}: ${spec.summaryTags.join(' / ')}`);
    }
  }

  return { names, slots, unisonExPct, unisonTriggerEx, initExBonus, notes };
}

// ============================================================
// 2B. Character Awake / Unique State (覚醒状態 / XX状態) Parser
// ============================================================

export function parseUniqueStateSpec(card) {
  if (!card || card.isSister) return null;
  const name = String(card.uniqueName || '').trim();
  const normalRaw = String(card.normalState || '').trim();
  const awakeRaw = String(card.awakeState || '').trim();
  if (!name || (!normalRaw && !awakeRaw)) return null;

  // Strip [通]x[EX]y -> y (EX-accelerated)
  const cleanEx = (s) =>
    s
      .replace(/\[通\][^\[/（）()、。\s]*\[EX\]/g, '')
      .replace(/\[EX\]/g, '')
      .replace(/\[通\]/g, '');
  const normal = cleanEx(normalRaw);
  const awake = cleanEx(awakeRaw);
  const cardKey = card.key || `${card.name}|${card.title}`;
  const swordDance = cardKey === NEW_YEAR_KOUREI;

  const mMax = normal.match(/ゲージが(?:最大（初期)?「(\d+)」(?:）まで)?溜まると/);
  const maxGauge = mMax ? Number(mMax[1]) : 3;
  const shrinkMaxOnExit = awake.includes('ゲージの最大値が「1」減少');
  const mVanish = awake.match(/(一度|(\d+)回)、[^\n。]*?通常状態に戻ると、[^\n。]*?ゲージが消滅/);
  const maxExitsBeforeVanish = mVanish ? (mVanish[2] ? Number(mVanish[2]) : 1) : 0;
  // Note: "1バトル中、N回まで" in awakeState restricts only the specific on-enter bonus effect (not re-entering awake state!)
  const mBonusMaxProcs = awake.match(/1バトル中、(\d+)回まで/);
  const bonusEffectMaxProcs = mBonusMaxProcs ? Number(mBonusMaxProcs[1]) : 0;

  // Parse charge rule in normal state (covers all 68 unique-state cards accurately!)
  let chargeRule = { kind: 'self_action', amount: 1 };
  if (swordDance) {
    chargeRule = { kind: 'lead_unison', amount: 1 };
  } else if (normal.includes('1CT経過ごとに') && normal.includes('ユニゾンアタック時に')) {
    const mUni = normal.match(/ユニゾンアタック時に.*?「(\d+)」/);
    chargeRule = { kind: 'ct_1_unison_4', ctGain: 1, unisonGain: mUni ? Number(mUni[1]) : 4 };
  } else if (/(\d+)CT経過ごとに/.test(normal)) {
    const mCtN = normal.match(/(\d+)CT経過ごとに/);
    chargeRule = { kind: 'ct_per_n', intervalCt: Number(mCtN[1]), amount: 1 };
  } else if (normal.includes('ラッシュ数が10ごとに')) {
    chargeRule = { kind: 'rush_per_10', step: 10, amount: 1 };
  } else if (normal.includes('自身の右1レーンの味方がEXスキル2')) {
    chargeRule = { kind: 'right1_ex2', amount: 1 };
  } else if (normal.includes('ヒールタイプの味方がHP回復系のEXスキル')) {
    chargeRule = { kind: 'ally_heal_ex', amount: 1 };
  } else if (normal.includes('自身を含む味方がEXスキル1') && normal.includes('EXスキル2')) {
    // e.g. ルヴィネ ポラリス状態: any ally EX1 +1, EX2 +2
    const m1 = normal.match(/EXスキル1[^「]*「(\d+)」/);
    const m2 = normal.match(/EXスキル2[^「]*「(\d+)」/);
    chargeRule = { kind: 'all_ally_ex_1_2', ex1: m1 ? Number(m1[1]) : 1, ex2: m2 ? Number(m2[1]) : 2 };
  } else if (normal.includes('の味方がEXスキル1') && normal.includes('EXスキル2')) {
    const mCond = normal.match(/通常状態中、([^、]+?)の味方がEXスキル1/);
    const m1 = normal.match(/EXスキル1[^「]*「(\d+)」/);
    const m2 = normal.match(/EXスキル2[^「]*「(\d+)」/);
    chargeRule = {
      kind: 'filtered_ex_1_2',
      filter: extractConditionTags(mCond ? mCond[1] : ''),
      ex1: m1 ? Number(m1[1]) : 1,
      ex2: m2 ? Number(m2[1]) : 2,
    };
  } else if (normal.includes('の味方がEXスキル2')) {
    const mCond = normal.match(/通常状態中、([^、]+?)の味方がEXスキル2/);
    chargeRule = { kind: 'filtered_ex2_1', filter: extractConditionTags(mCond ? mCond[1] : ''), amount: 1 };
  } else if (normal.includes('の味方がEXスキルを使用すると')) {
    const mCond = normal.match(/通常状態中、([^、]+?)の味方がEXスキル/);
    chargeRule = { kind: 'filtered_ex_1', filter: extractConditionTags(mCond ? mCond[1] : ''), amount: 1 };
  } else if (normal.includes('自身をユニゾンに含んだ状態でユニゾンアタック')) {
    chargeRule = { kind: 'self_unison', amount: 1 };
  } else if (normal.includes('味方のユニゾンアタック時')) {
    // e.g. イレーナ 魅惑チョコラート
    chargeRule = { kind: 'any_ally_unison', amount: 1 };
  } else if (normal.includes('自身を含む味方の行動終了後')) {
    chargeRule = { kind: 'any_ally_action', amount: 1 };
  } else if (normal.includes('自身がチャージ状態で通常攻撃')) {
    chargeRule = { kind: 'self_charged_normal', amount: 1 };
  } else if (normal.includes('自身以外のチャージ状態の味方が通常攻撃')) {
    chargeRule = { kind: 'self_normal_or_other_charged', amount: 1 };
  } else if (normal.includes('自身の通常攻撃でクリティカル')) {
    chargeRule = { kind: 'self_normal_crit', amount: 1 };
  } else if (normal.includes('EXスキル1を使用すると') && normal.includes('EXスキル2を使用すると')) {
    // Dynamically read amounts (e.g. ラクシャ EX1=+1, EX2=+3!)
    const m1 = normal.match(/EXスキル1を使用すると[^「]*「(\d+)」/);
    const m2 = normal.match(/EXスキル2を使用すると[^「]*「(\d+)」/);
    chargeRule = { kind: 'self_ex1_1_ex2_2', ex1: m1 ? Number(m1[1]) : 1, ex2: m2 ? Number(m2[1]) : 2 };
  } else if (normal.includes('EXスキル1、または、EXスキル2を使用すると')) {
    chargeRule = { kind: 'self_ex1_or_ex2', amount: 1 };
  } else if (normal.includes('EXスキル1を使用すると')) {
    // e.g. ヴィーナス(ちぃ) ハロードーター
    chargeRule = { kind: 'self_ex1', amount: 1 };
  } else if (normal.includes('EXスキル2を使用すると')) {
    chargeRule = { kind: 'self_ex2', amount: 1 };
  } else if (normal.includes('自身の行動終了後')) {
    chargeRule = { kind: 'self_action', amount: 1 };
  }

  const upgradeEx1 = awake.includes('「EXスキル1」が「EXスキル1＋」') || awake.includes('「EXスキル1」が「EXスキル1+」');
  const upgradeEx2 = /EX(?:スキル)?2[＋+]/.test(awake);
  const exitOnEx2Plus = !swordDance && /EX(?:スキル)?2[＋+]を使用すると/.test(awake);
  const decOnNormal = awake.includes('自身が通常攻撃を行った行動終了後') && awake.includes('ゲージが「1」減少');

  const onEnterEffects = [];
  const whileActiveEffects = [];
  if (swordDance) {
    onEnterEffects.push({ kind: 'sword_dance', label: '领队合击+1，入剣舞时練気+30，EX2+耗1槽，退态練気−50' });
    whileActiveEffects.push({ kind: 'renki_ct', pct: 20, label: '練気25/50/80 时自身 CT−20% / ATK+300% / 暴击率+30%' });
  }
  if (cardKey === NEW_YEAR_PATER) {
    onEnterEffects.push({ kind: 'enter_ink_zone', durationCt: 40, label: '墨染全线前扩4格，刷新40CT' });
  }

  // --- While-active permanent effects ---
  const mExUpActive = awake.match(/状態中、.*?EX上昇(?:を)?(\d+)アップ/);
  if (mExUpActive) {
    whileActiveEffects.push({ kind: 'self_ex_up', value: Number(mExUpActive[1]), label: `状态中 EX上昇+${mExUpActive[1]}` });
  }
  const mCtShortActive = awake.match(/状態中、.*?行動CT(\d+)[％%]短縮/);
  if (mCtShortActive && !swordDance) {
    whileActiveEffects.push({ kind: 'self_ct_shorten', pct: Number(mCtShortActive[1]), label: `状态中 CT-${mCtShortActive[1]}%` });
  }
  const mCtDeltaActive = awake.match(/行動CT:(-?\d+)/);
  if (mCtDeltaActive) {
    whileActiveEffects.push({ kind: 'self_ct_delta', delta: Number(mCtDeltaActive[1]), label: `状态中 CT${mCtDeltaActive[1]}` });
  }

  // --- On-enter effects ---
  // 1. Heal Drive (アナ 賀正状態)
  if (awake.includes('ヒールドライブ状態にする')) {
    const mDur = awake.match(/ヒールドライブ状態にする（(\d+)CT）/);
    onEnterEffects.push({ kind: 'heal_drive', durationCt: mDur ? Number(mDur[1]) : 15, exPerHeal: 10, label: `ヒールドライブ(${mDur ? mDur[1] : 15}CT:回复EX+10)` });
  }
  // 1B. Elemental Star Mark (ルヴィネ ポラリス状態 -> 元素の星紋 LV1..LV6, unlocks EX2/EX2+ EX recovery at LV4!)
  if (awake.includes('チーム効果：元素の星紋')) {
    onEnterEffects.push({ kind: 'enter_star_mark', durationCt: 40, label: '元素の星紋(LV4解锁EX2回EX)' });
  }
  // 1B2. Enlightenment LV (メルエル《極光》 サーヴァント状態 -> 天啓LV+1, max 10)
  if (awake.includes('天啓LVが1上昇')) {
    onEnterEffects.push({ kind: 'enlightenment_lv', maxLv: 10, label: '天啓LV+1(晕伤+5%/LV)' });
  }
  // 1B2a. Sasha New Year Mochi (サーシャ|雨のち新春晴れ 新春状態 -> 新春晴餅+3, max 10)
  if (awake.includes('自身の新春晴餅を')) {
    const mMo = awake.match(/自身の新春晴餅を(\d+)増加/);
    onEnterEffects.push({ kind: 'sasha_mochi', delta: mMo ? Number(mMo[1]) : 3, maxVal: 10, label: `新春晴餅+${mMo ? mMo[1] : 3}(段数+N,最大10)` });
  }
  // 1B2b. Abyss Share Heart Bomber (ネーゼマイン《悪戯》 アビス状態 -> シェアハートボンバー 30CT, 爆裂LV max 10)
  if (awake.includes('シェアハートボンバーを設置')) {
    const mDur = awake.match(/シェアハートボンバーを設置（(\d+)CT）/);
    onEnterEffects.push({ kind: 'abyss_bomb', durationCt: mDur ? Number(mDur[1]) : 30, label: '爆弾設置(爆裂LV最大10)' });
  }
  // 1B2b2. Festive Present & Holy Bell LV (ヴィーナス|祝祭のフィクサー 祝祭状態 -> TL3 プレゼント 30CT, 聖鐘LV max 15)
  if (awake.includes('タイムライン上3の位置にプレゼントを設置')) {
    const mDur = awake.match(/プレゼントを設置（(\d+)CT）/);
    onEnterEffects.push({ kind: 'festive_present', durationCt: mDur ? Number(mDur[1]) : 30, pos: 3, maxLv: 15, label: '礼物設置(TL3/30CT,聖鐘LV最大15)' });
  }
  // 1B2c. Reincarnation LV (ラクシャ|円環の守護天使 円環状態 -> 輪廻LV+1, max 3)
  if (awake.includes('輪廻LVが1上昇')) {
    onEnterEffects.push({ kind: 'reincarnation_lv', maxLv: 3, label: '輪廻LV+1(最大3)' });
  }
  // 1B2d. Delusion LV (イクシリオン《色欲》 色欲状態 -> 妄想LV+1, max 7; also +1 on other allies' awake transitions)
  if (awake.includes('妄想LVが1上昇')) {
    onEnterEffects.push({ kind: 'delusion_lv', maxLv: 7, label: '妄想LV+1(最大7)' });
  }
  // 1B2e. Craving LV (カティア《強欲》 強欲状態 -> 渇望LV+1, max 7; also +1 per 20 RUSH gained)
  if (awake.includes('渇望LVが1上昇')) {
    onEnterEffects.push({ kind: 'craving_lv', maxLv: 7, label: '渇望LV+1(最大7)' });
  }
  // 1B3. Glory LV1..3 (クラウディア 聖衣状態 -> 威光LV1 40CT, +30/+60 RUSH -> LV2/LV3)
  if (awake.includes('威光LV1を付与')) {
    const mDur = awake.match(/威光LV1を付与（(?:\[通\]\d+\[EX\])?(\d+)CT）/);
    onEnterEffects.push({ kind: 'enter_glory', durationCt: mDur ? Number(mDur[1]) : 40, label: '威光(属伤+10~30%)' });
  }
  // 1B4. Suppression LV1..3 (聖沙 エクラエル状態 -> 制圧LV1 30CT, re-enter LV+1 max 3)
  if (awake.includes('制圧LV1を付与')) {
    const mDur = awake.match(/制圧LV1を付与（(?:\[通\]\d+\[EX\])?(\d+)CT）/);
    onEnterEffects.push({ kind: 'enter_suppression', durationCt: mDur ? Number(mDur[1]) : 30, label: '制圧(人間标记+10~30%)' });
  }
  // 1B5. Collapse LV1..3 (レイラ 特異点状態 -> 崩壊LV1 30CT, +30/+60 RUSH -> LV2/LV3)
  if (awake.includes('崩壊LV1を付与')) {
    const mDur = awake.match(/崩壊LV1を付与（(?:\[通\]\d+\[EX\])?(\d+)CT）/);
    onEnterEffects.push({ kind: 'enter_collapse', durationCt: mDur ? Number(mDur[1]) : 30, label: '崩壊(闇标记+10~30%)' });
  }
  // 1B6. Over Rush (リィベル 竜灯状態 -> オーバーラッシュ 25CT)
  if (awake.includes('オーバーラッシュを付与')) {
    const mDur = awake.match(/オーバーラッシュを付与（(?:\[通\]\d+\[EX\])?(\d+)CT）/);
    onEnterEffects.push({ kind: 'enter_over_rush', durationCt: mDur ? Number(mDur[1]) : 25, label: 'オーバーラッシュ(别枠乘算)' });
  }
  // 1B7. Flame Zone (煌嶺 炎帝状態 -> ゾーン効果：焔界 40CT)
  if (awake.includes('ゾーン効果：焔界')) {
    const mDur = awake.match(/を展開（(?:\[通\]\d+\[EX\])?(\d+)CT）/);
    onEnterEffects.push({ kind: 'enter_flame_zone', durationCt: mDur ? Number(mDur[1]) : 40, label: '焔界(别枠被伤+30%)' });
  }
  // 1B8. Timed awake-enter ATK buffs (ルリエル 神楽状態 20CT, ノルトハウゼン 花火状態 20CT, サラン《暴食》 暴食の饗宴 10CT)
  if (name === '神楽状態' || name === '花火状態') {
    const mDur = awake.match(/アップ（(\d+)CT）/);
    onEnterEffects.push({ kind: 'enter_timed_awake_buff', skillName: name, durationCt: mDur ? Number(mDur[1]) : 20, label: `${name}加攻(${mDur ? mDur[1] : 20}CT)` });
  }
  if (awake.includes('暴食の饗宴')) {
    const mDur = awake.match(/「暴食の饗宴」を付与（(\d+)CT）/);
    onEnterEffects.push({ kind: 'enter_gluttony_feast', durationCt: mDur ? Number(mDur[1]) : 10, label: '暴食の饗宴(回血全队ATK+20%)' });
  }
  // 1B9. God Attribute on enter (ヴィーナス《神光》 神光状態 / ルネア 創世状態: 15CT at ★5+, -3CT per re-enter, min 5CT)
  if (awake.includes('神属性') && awake.includes('を付与')) {
    onEnterEffects.push({
      kind: 'god_attr',
      baseDurationCt: 15,
      decayPerEnter: 3,
      minDurationCt: 5,
      label: '神属性(全弱点/全属性对象)',
    });
  }
  // 1C. Sister gauge boost (ルルカ 聖夜のキャロル: 30% -> 15% -> 7.5% -> min 5%)
  if (awake.includes('編成しているシスターのゲージが')) {
    const mSg = awake.match(/シスターのゲージが(\d+)[％%]溜まる/);
    onEnterEffects.push({
      kind: 'enter_sister_gauge_pct',
      initPct: mSg ? Number(mSg[1]) : 30,
      minPct: 5,
      label: `Sister槽+${mSg ? mSg[1] : 30}%(半减)`,
    });
  }
  // 1D. Unison flat EX bonus (イレーナ +10 x3 self-unison only, ノルトハウゼン +7 x1 any unison)
  const mUniFlat = awake.match(/ユニゾンアタック時のEX増加量(\d+)アップ（(\d+)回まで）/);
  if (mUniFlat) {
    const requireSelf = awake.includes('自身のユニゾンアタック時のEX増加量');
    onEnterEffects.push({
      kind: 'enter_unison_ex_flat',
      value: Number(mUniFlat[1]),
      uses: Number(mUniFlat[2]),
      requireSelf,
      label: `${requireSelf ? '自参' : ''}合击EX+${mUniFlat[1]}(${mUniFlat[2]}次)`,
    });
  }
  // 1E. Pull front-2+ matching allies to front-1 position (フィオナ《魔王》)
  if (awake.includes('前から2番目以降にいる') && awake.includes('1番目の味方と同じ位置に移動')) {
    const mPF = awake.match(/前から2番目以降にいる([^の]+)の味方/);
    onEnterEffects.push({
      kind: 'enter_pull_to_front1',
      filter: extractConditionTags(mPF ? mPF[1] : ''),
      label: '全人/魔拉齐至第1位同格',
    });
  }
  // 2. Star Crystal +100 EX buffer (梨緒 霹靂状態)
  if (awake.includes('星力結晶を付与')) {
    onEnterEffects.push({ kind: 'star_crystal', value: 100, label: '星力結晶(+100EX缓冲)' });
  }
  // 3. Star Resonance [Thunder / Water / ...] 7% EX refund x3 (梨緒 水着 清麗状態 / シノ 新春 祝砲状態, limited to 2x per battle, cleared on exit)
  const mStarRes = awake.match(/星力共鳴\[(炎|水|雷|光|闇)\]を付与/);
  if (mStarRes) {
    const srAttr = mStarRes[1];
    const srKind = srAttr === '雷' ? 'star_resonance_thunder' : srAttr === '水' ? 'star_resonance_water' : `star_resonance_${srAttr}`;
    const srMax = bonusEffectMaxProcs || 2;
    const mSrUses = awake.match(/星力共鳴\[(?:炎|水|雷|光|闇)\]を付与（(\d+)回発動まで）/);
    const mSrPct = awake.match(/EX消費量の(\d+)[％%]増加/);
    const srUses = mSrUses ? Number(mSrUses[1]) : 3;
    const srPct = mSrPct ? Number(mSrPct[1]) : 7;
    onEnterEffects.push({
      kind: srKind,
      attr: srAttr,
      pct: srPct,
      uses: srUses,
      maxProcs: srMax,
      clearOnExit: awake.includes(`${name}中`) || awake.includes('状態中'),
      label: `星力共鳴[${srAttr}](${srUses}次返耗${srPct}%EX/限${srMax}回)`,
    });
  }
  // 3B. Limited-proc team barrier on enter (リーリア 初春プリズム: 7-hit barrier 7CT, 1x per battle)
  if (awake.includes('回の攻撃を無効化するバリア') && bonusEffectMaxProcs > 0) {
    const mBar = awake.match(/(\d+)回の攻撃を無効化するバリアを張る（(\d+)CT）/);
    onEnterEffects.push({
      kind: 'enter_barrier',
      hits: mBar ? Number(mBar[1]) : 7,
      durationCt: mBar ? Number(mBar[2]) : 7,
      maxProcs: bonusEffectMaxProcs,
      label: `${mBar ? mBar[1] : 7}回屏障(${mBar ? mBar[2] : 7}CT/限${bonusEffectMaxProcs}回)`,
    });
  }
  // 4. Magic Trick +6 EX per normal attack (Magica2026)
  if (awake.includes('マギトリックを付与')) {
    const mDur = awake.match(/マギトリックを付与（(\d+)CT）/);
    onEnterEffects.push({ kind: 'magic_trick', exPerNormal: 6, durationCt: mDur ? Number(mDur[1]) : 40, label: 'マギトリック(普攻吸+6EX)' });
  }
  // 5. Left-2 allies return to 1CT (フィオナ《魔王》)
  if (awake.includes('左2レーンにいる') && awake.includes('ノーツ戻り位置をタイムライン上1の位置')) {
    const mF = awake.match(/左2レーンにいる([^の]+)の味方/);
    onEnterEffects.push({
      kind: 'left2_return_to_one',
      filter: extractConditionTags(mF ? mF[1] : ''),
      lanes: 2,
      label: '左2格人/魔下次退回1CT',
    });
  }
  // 6. Normal attack RUSH +2 (フィオナ《魔王》)
  if (awake.includes('自身の通常攻撃のラッシュ増加数が2増加')) {
    const mDur = awake.match(/ラッシュ増加数が2増加する（(\d+)CT）/);
    onEnterEffects.push({ kind: 'normal_rush_bonus', value: 2, durationCt: mDur ? Number(mDur[1]) : 15, label: '普攻RUSH+2' });
  }
  // 7. EX cost reduction / increase on enter (クロト《厄災》 -20, モネ《傲慢》 自-50%/他+10%, 美鶴 打撃-15)
  const mEnterRed = awake.match(/移行直後、([^\n。]*?)EX消費量(\d+)([％%]?)減少/);
  if (mEnterRed) {
    const prefix = mEnterRed[1];
    const val = Number(mEnterRed[2]);
    const unit = mEnterRed[3] ? 'pct' : 'flat';
    const filter = prefix.includes('自身の') ? null : extractConditionTags(prefix);
    onEnterEffects.push({
      kind: 'enter_ex_reduce',
      scope: prefix.includes('自身の') ? 'self' : 'filtered',
      filter: filter || [],
      value: val,
      unit,
      label: `${prefix.includes('自身の') ? '自' : (filter || []).join('/')}EX耗-${val}${unit === 'pct' ? '%' : ''}(1次)`,
    });
  }
  const mEnterInc = awake.match(/自身以外の味方のEX消費量(\d+)([％%]?)増加/);
  if (mEnterInc) {
    onEnterEffects.push({
      kind: 'enter_other_ex_increase',
      value: Number(mEnterInc[1]),
      label: `队友EX耗+${mEnterInc[1]}%(1次)`,
    });
  }
  // 8. Instant EX gauge gain on enter (アポロ プリティドール 副属性×10 [1x/battle], レイラ 潮騒 コラプサー×7, ステラ 家族愛×5, リア トロピカル)
  if (awake.includes('サブ属性が付与されている味方の数×10の味方のEXゲージを回復')) {
    const subExMax = bonusEffectMaxProcs || 1;
    onEnterEffects.push({
      kind: 'enter_ex_by_subattr',
      coef: 10,
      maxProcs: subExMax,
      label: `移行回EX(副属性×10/限${subExMax}回)`,
    });
  }
  const mEnterExCol = awake.match(/味方のEXゲージを([^\n×]+?)味方の数×(\d+)増加/);
  if (mEnterExCol) {
    const condTxt = mEnterExCol[1];
    const coef = Number(mEnterExCol[2]);
    const filter = condTxt.includes('家族の絆') ? [] : extractConditionTags(condTxt);
    onEnterEffects.push({ kind: 'enter_ex_by_ally', filter, coef, label: `移行回EX(${filter.length ? filter.join('/') : '全队'}×${coef})` });
  }
  if (awake.includes('トロピカル状態への移行回数×10（最大30まで）吸収')) {
    onEnterEffects.push({ kind: 'enter_tropical_absorb', label: '移行吸敌EX(回2~6)' });
  }
  // 9. Action CT shorten on enter (パテル 守護天使20%, シズハ 魔法20%)
  const mEnterCt = awake.match(/移行直後、([^\n。]*?)行動CT(\d+)[％%]短縮/);
  if (mEnterCt) {
    const filter = extractConditionTags(mEnterCt[1]);
    onEnterEffects.push({
      kind: 'enter_ct_shorten',
      filter,
      pct: Number(mEnterCt[2]),
      once: awake.includes('1回まで'),
      label: `${filter.join('/') || '全队'}CT-${mEnterCt[2]}%(1次)`,
    });
  }
  // 10. RUSH double on enter (マハムート, オオヒメ, リィベル×2)
  if (awake.includes('ラッシュ増加数が倍になる')) {
    const mDur = awake.match(/ラッシュ増加数が倍になる（(?:\[通\]\d+\[EX\])?(\d+)CT）/);
    const once = awake.includes('行動終了1回まで');
    const selfOnly = awake.includes('自身の通常攻撃・EXスキルによるラッシュ増加数が倍');
    const includeSelfSubAttr = awake.includes('自身に付与されたサブ属性と同じ属性');
    const mF = awake.match(/移行直後、([^\n。]+?)の味方[のに]/);
    const filter = selfOnly ? [] : extractConditionTags(mF ? mF[1] : '');
    const rdMaxProcs = bonusEffectMaxProcs > 0 ? bonusEffectMaxProcs : once ? 3 : 0;
    onEnterEffects.push({
      kind: 'enter_rush_double',
      scope: selfOnly ? 'self' : 'filtered',
      filter,
      includeSelfSubAttr,
      durationCt: mDur ? Number(mDur[1]) : 10,
      once,
      maxProcs: rdMaxProcs,
      label: `${selfOnly ? '自' : filter.join('/') || '光'}${includeSelfSubAttr ? '+自副属' : ''}RUSH×2${rdMaxProcs ? `(限${rdMaxProcs}回)` : ''}`,
    });
  }

  const summaryTags = [
    ...whileActiveEffects.map((e) => e.label),
    ...onEnterEffects.map((e) => e.label),
    ...(maxExitsBeforeVanish > 0 ? [`限${maxExitsBeforeVanish}次消滅`] : []),
    ...(upgradeEx2 ? ['EX2→EX2+'] : []),
  ];

  return {
    name,
    maxGauge,
    shrinkMaxOnExit,
    maxExitsBeforeVanish,
    bonusEffectMaxProcs,
    chargeRule,
    upgradeEx1,
    upgradeEx2,
    exitOnEx2Plus,
    decOnEx2Plus: swordDance,
    decOnNormal,
    onEnterEffects,
    whileActiveEffects,
    hasLoopImpact: onEnterEffects.length > 0 || whileActiveEffects.length > 0,
    summaryTags,
  };
}

// ============================================================
// 3. Party Member Builder (Tier-resolved Lv100 + Manual Equip + Sister Passives)
// ============================================================

export function getSisterCounterSpec(sisName) {
  if (sisName === PATER_SISTER) {
    return {
      kind: 'enemy_stun_breaks',
      label: '已破晕',
      max: 5,
      defaultOff: 0,
      tip: '本轴开始前敌方眩晕槽累计归零次数（0～5）。轴内每次破晕继续累计，主动触发时满5次额外加攻100%。留空跟随「初始计数拉满」。',
    };
  }
  if (sisName === KOUREI_SISTER) {
    return {
      kind: 'sister_triggers',
      label: '已触发',
      max: 4,
      defaultOff: 0,
      tip: '本轴开始前主动触发次数（0～4）。第2次起每次眩晕加算提升5%，最高15%。留空跟随「初始计数拉满」。',
    };
  }
  if (sisName === 'ルルカ【Xmas】') {
    return {
      kind: 'sister_triggers',
      label: '已触发',
      max: 4,
      defaultOff: 0,
      tip: '开局前已触发主动次数 (0~4；0/1次=20%，2次=25%，3次=30%，4次=35%；留空随「初始计数拉满」自动)',
    };
  }
  if (sisName === 'ラクシャ') {
    return {
      kind: 'sister_triggers',
      label: '已触发',
      max: 2,
      defaultOff: 0,
      tip: '开局前已触发主动次数 (0~2；0次→下次150%，1次→下次200%，2次→下次250%；留空随「初始计数拉满」自动)',
    };
  }
  return null;
}

export function getMemberCounterSpec(card, skills = [], tierKey = 'C3') {
  if (!card || card.isSister) return null;
  const title = card.title || '';
  const name = card.name || '';
  const key = card.key || `${name}|${title}`;
  if (key === NEW_YEAR_PATER) {
    const lv = newYearStartLevel(key, tierKey);
    return { kind: 'ink_lv', label: '墨染LV', short: '初墨', max: 100, defaultOff: lv,
      tip: `初始墨染LV（★${getEffectiveStar(tierKey)} 默认${lv}）。留空时开局淘春再前扩4格。手填为入场后等级，五路均分，余格从敌1起分配。` };
  }
  if (key === NEW_YEAR_KOUREI) {
    const lv = newYearStartLevel(key, tierKey);
    return { kind: 'renki', label: '練気', short: '初气', max: 100, defaultOff: lv,
      tip: `初始練気（★${getEffectiveStar(tierKey)} 默认${lv}）。留空时开局剣舞另加30。手填为入场后的实际值。` };
  }
  if (name === 'サーシャ' && title === '雨のち新春晴れ') {
    const ua = resolveCardStarAbility(card.key || `${name}|${title}`, tierKey);
    const startMochi = ua?.startSashaMochi || 0;
    return { kind: 'sasha_mochi', label: '新春晴餅', short: '初餅', max: 10, defaultOff: startMochi, tip: `开局新春晴餅初始数量 (0~10；当前星级自带+${startMochi}，EX段数+N，3/5/7饼解锁强化；留空随星级/「初始计数拉满」自动)` };
  }
  if (name === 'ネーゼマイン《悪戯》' && title === 'アビストリガー') {
    return { kind: 'burst_lv', label: '爆裂LV', short: '初爆', max: 10, defaultOff: 0, tip: '开局爆裂LV初始值 (0~10；EX2易伤30+5×LV%，LV5解锁EX1/EX2+强化；留空随「初始计数拉满」自动)' };
  }
  if (name === 'ヴィーナス' && title === '祝祭のフィクサー') {
    const ua = resolveCardStarAbility(card.key || `${name}|${title}`, tierKey);
    const startBell = ua?.startBellLv || 0;
    return { kind: 'bell_lv', label: '聖鐘LV', short: '初鐘', max: 15, defaultOff: startBell, tip: `开局聖鐘LV初始值 (0~15；当前星级自带+${startBell}；LV1全队ATK+375%，LV5/9各+20%单体易伤，LV12自EX减耗30，LV15 EX2+强化至4200%；留空随星级/「初始计数拉满」自动)` };
  }
  if (name === 'メルエル《極光》' && title === 'サーヴァントノヴァ') {
    return { kind: 'enlightenment_lv', label: '天啓LV', short: '初啓', max: 10, defaultOff: 10, tip: '开局天啓LV初始值 (0~10；留空默认按暖机LV10开局，会覆盖星级原文的开局+0/+1/+2；可手填0~10，每级晕伤+5%、LV5+EX1加攻50%)' };
  }
  if (name === 'ラクシャ' && title === '円環の守護天使') {
    return { kind: 'reincarnation_lv', label: '輪廻LV', short: '初輪', max: 3, defaultOff: 0, tip: '开局輪廻LV初始值 (0~3；EX1段数5→7→10，EX2/EX2+ 1/2/3级解锁；留空随「初始计数拉满」自动)' };
  }
  if (name === 'イクシリオン《色欲》' && title === '営みを愛する魔将') {
    return { kind: 'delusion_lv', label: '妄想LV', short: '初妄', max: 7, defaultOff: 0, tip: '开局妄想LV初始值 (0~7；LV1解锁异攻击类型加攻，LV7倍率强化；留空随「初始计数拉满」自动)' };
  }
  if (name === 'カティア《強欲》' && title === '野望を抱く魔将') {
    return { kind: 'craving_lv', label: '渇望LV', short: '初渇', max: 7, defaultOff: 0, tip: '开局渇望LV初始值 (0~7；LV1吸EX加攻，LV4晕伤+50%，LV7倍率强化；留空随「初始计数拉满」自动)' };
  }
  if (name === 'クラウディア' && title === '生誕祭の聖衣') {
    return { kind: 'glory_lv', label: '威光LV', short: '初威', max: 3, defaultOff: 0, tip: '开局威光LV初始值 (0=无，1~3=开局40CT威光LV1~3，有利+10~30%；留空随「初始计数拉满」自动)' };
  }
  if (name === '聖沙' && title === 'サマーエクラエル') {
    return { kind: 'suppression_lv', label: '制圧LV', short: '初制', max: 3, defaultOff: 0, tip: '开局制圧LV初始值 (0=无，1~3=开局30CT制圧LV1~3，人間标记+10~30%；留空随「初始计数拉满」自动)' };
  }
  if (name === 'レイラ' && title === '最後のコラプサー') {
    return { kind: 'collapse_lv', label: '崩壊LV', short: '初崩', max: 3, defaultOff: 0, tip: '开局崩壊LV初始值 (0=无，1~3=开局30CT崩壊LV1~3，闇标记+10~30%；留空随「初始计数拉满」自动)' };
  }
  // Limited-exit vanishing unique states (梨緒 霹靂状態 2x, クラウディア《黄昏》 黄昏状態 1x)
  const uSpecForCounter = parseUniqueStateSpec(card);
  if (uSpecForCounter && uSpecForCounter.maxExitsBeforeVanish > 0) {
    const maxEx = uSpecForCounter.maxExitsBeforeVanish;
    const shortName = uSpecForCounter.name.replace(/状態$/, '');
    return {
      kind: 'awake_exits',
      label: `已退${shortName}`,
      short: '已退',
      max: maxEx,
      defaultOff: 0,
      autoMaxOnWarmup: false,
      tip: `开局前已退出「${uSpecForCounter.name}」的次数 (0~${maxEx}；退出满 ${maxEx} 次后固有槽永久消滅，无法再攒槽或施放 EX2+；留空默认 0，不随「初始计数拉满」自动耗尽)`,
    };
  }
  // Limited battle-proc awake on-enter bonuses (梨緒 水着 星力共鳴 2x, アポロ プリティドール 回EX 1x, リィベル 書を照らす光 RUSH×2 3x, リーリア 初春プリズム 屏障 1x)
  const limitedBonusEf = uSpecForCounter?.onEnterEffects?.find((e) => e.maxProcs > 0);
  const hasPrimarySkillUseCounter = (skills || []).some((sk) => {
    const t = String(sk.fullText || '');
    if (/EXスキル1の使用が(\d+)回目以降/.test(t)) return true;
    return (sk.effects || []).some((e) => {
      const c = String(e.caliber || '');
      return c.includes('EX1使用回数') || (c.includes('累加型') && !c.includes('基准') && c.includes('自発動'));
    });
  });
  if (limitedBonusEf && !hasPrimarySkillUseCounter) {
    return buildLimitedBonusProcSpec(limitedBonusEf);
  }
  // Awake-transition scaling cards (モネ《傲慢》, イレーナ|魅惑チョコラート, ノルトハウゼン|星降らしの魔法使い, ジグ|竜焔の魔剣騎士)
  const hasTransEff = (skills || []).some(
    (sk) =>
      (sk.effects || []).some((e) => String(e.caliber || '').includes('状態移行回数')) ||
      (sk.title === '星降らしの魔法使い' && sk.skill === 'EX2+') ||
      (sk.title === '竜焔の魔剣騎士' && sk.skill === 'EX2+')
  );
  if (hasTransEff) {
    const maxT = title === '星降らしの魔法使い' || title === '竜焔の魔剣騎士' ? 3 : 4;
    return {
      kind: 'awake_transitions',
      label: '移行回数',
      short: '初移',
      max: maxT,
      defaultOff: 0,
      tip: `开局前已进入固有状态的次数 (0~${maxT}；驱动累加易伤/花火EX2+倍率/竜焔暴伤与槽上限缩减；留空随「初始计数拉满」自动)`,
    };
  }
  // Front-loaded limited-use bonus cards (前N次强化、第N+1次起衰减；留空默认 0，不随「初始计数拉满」自动消耗)
  if (title === '鋭刃のアサシン') {
    return {
      kind: 'limited_ex2_uses',
      label: '已用EX2',
      short: '限E2',
      max: 3,
      defaultOff: 0,
      autoMaxOnWarmup: false,
      tip: '开局前已施放 EX2 次数 (0~3；1战前3次EX2减耗40，第4次起降为减耗10；留空默认 0，不随「初始计数拉满」自动耗尽)',
    };
  }
  if (title === '白のエージェント') {
    return {
      kind: 'limited_ex1_uses',
      label: '已用EX1',
      short: '限E1',
      max: 2,
      defaultOff: 0,
      autoMaxOnWarmup: false,
      tip: '开局前已施放 EX1 次数 (0~2；1战前2次EX1缩短自身CT 70%，第3次起降为30%；留空默认 0，不随「初始计数拉满」自动耗尽)',
    };
  }
  if (title === '攻め攻めメイド！') {
    return {
      kind: 'limited_ex2_uses',
      label: '已用EX2/2+',
      short: '限E2',
      max: 3,
      defaultOff: 0,
      autoMaxOnWarmup: false,
      tip: '开局前已施放 EX2 / EX2+ 次数 (0~3；1战前3次暴伤+80%/+100%，第4次起降为+40%/+50%；留空默认 0，不随「初始计数拉满」自动耗尽)',
    };
  }
  if (title === '穢れなき祈り') {
    return {
      kind: 'self_ex2_uses',
      label: '已用EX2',
      short: '初E2',
      max: 3,
      defaultOff: 0,
      tip: '开局前已施放 EX2 次数 (0~3；第4次起解锁自身EX消费-40，填3即第1次施放起触发；留空随「初始计数拉满」自动)',
    };
  }
  // Self-triggered 累加型 skills (トワ先生, ナミエル, 紅明, アム, トリシャ, トリュファイナ, シュティレ, ベアトリス, ナターシャ)
  for (const sk of skills || []) {
    const accEff = (sk.effects || []).find((e) => {
      const c = String(e.caliber || '');
      return c.includes('累加型') && !c.includes('基准') && c.includes('自発動');
    });
    if (accEff) {
      const stepsNeeded = accEff.cap > 0 && accEff.value > 0 ? Math.ceil(accEff.cap / accEff.value) : 5;
      const maxPrior = Math.max(1, stepsNeeded);
      const accSkill = String(sk.skill || '').startsWith('EX1') ? 'EX1' : 'EX2';
      return {
        kind: 'self_acc_uses',
        accSkill,
        label: `已用${accSkill}`,
        short: '初累',
        max: maxPrior,
        defaultOff: 0,
        tip: `开局前已施放 ${accSkill} 的次数 (0~${maxPrior}；填 ${maxPrior} 即第1次施放起吃满累加；留空随「初始计数拉满」自动)`,
      };
    }
  }
  // USE-scaled EX2+ (ヴィーナス《神光》) or repeated EX2 (蘭美|バニーサンタ)
  if (title === 'ノヴァゴッデス') {
    return { kind: 'self_acc_uses', accSkill: 'EX2+', label: '已用EX2+', short: '初累', max: 2, defaultOff: 0, tip: '开局前已施放 EX2+ 次数 (0~2；填2即第1次EX2+达满倍率4200%；留空随「初始计数拉满」自动)' };
  }
  if (title === 'バニーサンタ') {
    return { kind: 'self_acc_uses', accSkill: 'EX2', label: '已用EX2', short: '初E2', max: 1, defaultOff: 0, tip: '开局前已施放 EX2 次数 (0~1；填1即第1次EX2触发2回目以降ATK+300%；留空随「初始计数拉满」自动)' };
  }
  // Prior EX1 cast count cards (グレイス, セシア《前夜》, レティシア, ベアトリス, プトラ, サラン, サチ, トリシャ, アルモタヘル, リィベル, チナ, いろは, イレーナ)
  let maxEx1Req = 0;
  for (const sk of skills || []) {
    const t = String(sk.fullText || '');
    if ((sk.effects || []).some((e) => String(e.caliber || '').includes('EX1使用回数'))) {
      maxEx1Req = Math.max(maxEx1Req, 3);
    }
    const mReq = t.match(/EXスキル1の使用が(\d+)回目以降/);
    if (mReq) maxEx1Req = Math.max(maxEx1Req, Number(mReq[1]) || 0);
  }
  if (maxEx1Req > 0) {
    return {
      kind: 'self_ex1_uses',
      label: '已用EX1',
      short: '初E1',
      max: maxEx1Req,
      defaultOff: 0,
      tip: `开局前已施放 EX1 次数 (0~${maxEx1Req}；驱动累加易伤/额外段数/${maxEx1Req}回目以降强化；留空随「初始计数拉满」自动)`,
    };
  }
  return null;
}

function buildLimitedBonusProcSpec(limitedBonusEf) {
  const maxP = limitedBonusEf.maxProcs;
  const lblMap = {
    star_resonance_thunder: '已触星共鳴',
    star_resonance_water: '已触星共鳴',
    enter_ex_by_subattr: '已触回EX',
    enter_rush_double: '已触R×2',
    enter_barrier: '已触屏障',
  };
  const descMap = {
    star_resonance_thunder: '星力共鳴[雷]（每次清麗状態最多触发3发，1战限2回，退出清麗状態时未用完的共鸣失效）',
    star_resonance_water: '星力共鳴[水]（每次祝砲状態最多触发3发，1战限2回，退出祝砲状態时未用完的共鸣失效）',
    enter_ex_by_subattr: '移行直后副属性回EX（1战限1回）',
    enter_rush_double: '移行直后RUSH×2（1战限3回）',
    enter_barrier: '移行直后7回屏障（1战限1回）',
  };
  return {
    kind: 'awake_bonus_procs',
    effectKind: limitedBonusEf.kind,
    label: lblMap[limitedBonusEf.kind] || '已触限次',
    short: '限次',
    max: maxP,
    defaultOff: 0,
    autoMaxOnWarmup: false,
    tip: `开局前已触发「${descMap[limitedBonusEf.kind] || limitedBonusEf.label}」的次数 (0~${maxP}；填 ${maxP} 表示本战已达上限不再触发；留空默认 0，不随「初始计数拉满」自动耗尽)`,
  };
}

/**
 * Secondary counter spec for cards that have BOTH a primary skill-use counter (e.g. リィベル|書を照らす光 EX1 uses)
 * AND a battle-limited awake on-enter bonus (e.g. 竜灯状態 enter_rush_double 3x/battle), keeping both fields independent.
 */
export function getMemberBonusProcSpec(card, skills = [], tier = 'C3') {
  if (!card) return null;
  const primary = getMemberCounterSpec(card, skills, tier);
  if (primary?.kind === 'awake_bonus_procs') return null;
  const uSpec = parseUniqueStateSpec(card);
  const limitedBonusEf = uSpec?.onEnterEffects?.find((e) => e.maxProcs > 0);
  return limitedBonusEf ? buildLimitedBonusProcSpec(limitedBonusEf) : null;
}

export function buildLoopMembers(dbIndex, team, loopConfig, damageEval = null, precomputedSisterProfile = null) {
  const memberConfigs = (loopConfig && loopConfig.members) || [];
  const sisterProfile = precomputedSisterProfile || extractSisterLoopProfile(team, dbIndex);
  const members = [];

  for (let i = 0; i < 5; i++) {
    const tm = (team && team.members && team.members[i]) || {};
    const cfg = memberConfigs[i] || {};
    const charName = tm.char || '';
    const faceName = tm.face || '';
    const cardKey = charName && faceName ? `${charName}|${faceName}` : '';
    const card = cardKey ? dbIndex.cardByKey.get(cardKey) : null;
    const valid = Boolean(card && !card.isSister);
    const tier = tm.tier || cfg.tier || 'C3';
    const tierStats = resolveCardTierStats(valid ? card : null, tier);
    const dmgSlot = damageEval?.partyMeta?.slots?.[i];
    const rawManualSub = dmgSlot
      ? Object.prototype.hasOwnProperty.call(dmgSlot, 'manualSubAttr')
        ? dmgSlot.manualSubAttr
        : dmgSlot.effectiveSubAttr
      : '';
    const manualSub = rawManualSub && ATTRIBUTES.includes(rawManualSub) ? rawManualSub : '';
    const mg = String(dmgSlot?.manualGod || '').trim();
    const resolvedGod = mg === '神' ? true : mg === '无' || mg === '否' ? false : Boolean(card?.autoGod);

    const memberObj = {
      index: i,
      position: i + 1,
      valid,
      tier,
      star: getEffectiveStar(tier),
      starAbility: valid ? resolveCardStarAbility(cardKey, tier) : null,
      tierStats,
      char: charName,
      face: faceName,
      cardKey,
      card,
      attribute: valid ? card.attribute : '',
      // Strictly read ONLY explicit user manual sub-attribute override (never manual skillRecords auto-derived sub-attr!)
      subAttr: manualSub,
      god: resolvedGod,
      race: valid ? card.race : '',
      profession: valid ? card.profession : 'アタック',
      attackType: valid ? card.attackType : '',
      belonging: valid ? card.belonging : '',
      skills: valid ? dbIndex.skillsByCard.get(cardKey) || [] : [],
      uniqueState: valid ? parseUniqueStateSpec(card) : null,
      counterSpec: valid ? getMemberCounterSpec(card, dbIndex.skillsByCard.get(cardKey) || [], tier) : null,
      bonusProcSpec: valid ? getMemberBonusProcSpec(card, dbIndex.skillsByCard.get(cardKey) || [], tier) : null,
      startAwake: Boolean(cfg.startAwake),
      initAwakeGauge:
        cfg.initAwakeGauge !== '' && cfg.initAwakeGauge != null && Number.isFinite(Number(cfg.initAwakeGauge))
          ? Math.max(0, Math.floor(Number(cfg.initAwakeGauge)))
          : null,
      initCounter:
        cfg.initCounter !== '' && cfg.initCounter != null && Number.isFinite(Number(cfg.initCounter))
          ? Math.max(0, Math.floor(Number(cfg.initCounter)))
          : null,
      initBonusProcs:
        cfg.initBonusProcs !== '' && cfg.initBonusProcs != null && Number.isFinite(Number(cfg.initBonusProcs))
          ? Math.max(0, Math.floor(Number(cfg.initBonusProcs)))
          : null,
    };

    // Apply Sister passive bonuses matching this member
    let sisterExUp = 0;
    let sisterPermCtDelta = 0;
    let sisterFirstCtDelta = 0;
    let sisterFirstFastest = false;
    let sisterFirstExCostReducePct = 0;
    let sisterFirstChargeShortenPct = 0;
    let sisterFirstRushDouble = false;
    let sisterNormalUniqueGaugeBonus = 0;
    const sisterPassiveTags = [];

    if (valid && sisterProfile && sisterProfile.slots) {
      for (const sSpec of sisterProfile.slots) {
        if (!sSpec) continue;
        for (const p of sSpec.passives.exUp) {
          if (memberMatchesCondition(memberObj, p.cond)) {
            sisterExUp += p.value;
            sisterPassiveTags.push(`${sSpec.name}:EX上昇+${p.value}`);
          }
        }
        for (const p of sSpec.passives.permCtDelta) {
          if (memberMatchesCondition(memberObj, p.cond)) {
            sisterPermCtDelta += p.delta;
            sisterPassiveTags.push(`${sSpec.name}:CT${p.delta}`);
          }
        }
        for (const p of sSpec.passives.firstCtDelta) {
          if (memberMatchesCondition(memberObj, p.cond)) {
            sisterFirstCtDelta += p.delta;
            if (p.fastestRoll) sisterFirstFastest = true;
            sisterPassiveTags.push(`${sSpec.name}:初回CT${p.delta}${p.fastestRoll ? '最速' : ''}`);
          }
        }
        for (const p of sSpec.passives.firstExCostReduce) {
          if (memberMatchesCondition(memberObj, p.cond)) {
            sisterFirstExCostReducePct += p.pct;
            sisterPassiveTags.push(`${sSpec.name}:首技耗-${p.pct}%`);
          }
        }
        for (const p of sSpec.passives.firstChargeShorten) {
          if (memberMatchesCondition(memberObj, p.cond)) {
            sisterFirstChargeShortenPct = Math.max(sisterFirstChargeShortenPct, p.pct);
            sisterPassiveTags.push(`${sSpec.name}:首蓄-${p.pct}%`);
          }
        }
        for (const p of sSpec.passives.firstRushDouble) {
          if (memberMatchesCondition(memberObj, p.cond)) {
            sisterFirstRushDouble = true;
            sisterPassiveTags.push(`${sSpec.name}:首RUSH×2`);
          }
        }
        for (const p of sSpec.passives.normalUniqueGaugeBonus || []) {
          if (memberMatchesCondition(memberObj, p.cond)) {
            sisterNormalUniqueGaugeBonus += p.value;
            sisterPassiveTags.push(`${sSpec.name}:普攻固有+${p.value}`);
          }
        }
      }
    }

    // Accessory Normal (3-slot) & Over-Enchant (all 5 professions incl. SUP EX减费/合击EX, 超HP/超ATK/超EX)
    const ench = resolveMemberEnchants(tm, null, cfg);
    const enchantExInit = ench.exInit;
    const enchantNormalRush = ench.normalRushBonus > 0;
    const overType = ench.overType;
    const overVal = ench.overVal;
    const enchantUnison3CtPct = ench.unison3CtPct;
    const enchantChargedAtkEx = ench.chargedAtkEx;
    const enchantStartRush = ench.startRush;
    const enchantFastestCt = ench.fastestCt;
    const enchantExCostReduce = ench.exCostReduce;
    const enchantUnisonExGain = ench.unisonExGain;
    const enchantStartOverhealPct = ench.startOverhealPct || 0;
    const enchantUnisonHealPct = ench.unisonHealPct || 0;
    const enchantLoopTags = [];
    if (enchantExInit > 0) enchantLoopTags.push(`附魔EX+${enchantExInit}`);
    if (ench.normalRushProb > 0) enchantLoopTags.push(`普攻RUSH+1(${ench.normalRushProb}%)`);
    if (enchantExCostReduce > 0) enchantLoopTags.push(`EX消费-${enchantExCostReduce}`);
    if (enchantUnisonExGain > 0) enchantLoopTags.push(`合击EX+${enchantUnisonExGain}`);
    if (enchantUnison3CtPct > 0) enchantLoopTags.push(`3合缩CT-${enchantUnison3CtPct}%`);
    if (enchantChargedAtkEx > 0) enchantLoopTags.push(`蓄攻EX+${enchantChargedAtkEx}`);
    if (enchantStartRush > 0) enchantLoopTags.push(`开局RUSH+${enchantStartRush}`);
    if (enchantStartOverhealPct > 0) enchantLoopTags.push(`开局OH+${enchantStartOverhealPct}%`);
    if (enchantUnisonHealPct > 0) enchantLoopTags.push(`合击回血+${enchantUnisonHealPct}%`);
    if (enchantFastestCt) enchantLoopTags.push('最速CT抽選');

    const pickNum = (tmVal, cfgVal) =>
      tmVal !== undefined && tmVal !== '' && tmVal !== null ? Number(tmVal) || 0 : Number(cfgVal) || 0;
    const eqInfo = resolveMemberEquipment(card, tm, cfg, team);
    const equipExInit = eqInfo.equipExInit;
    const equipExUp = eqInfo.equipExUp;
    const equipCtDelta = eqInfo.equipCtDelta;
    const equipFirstCtDelta = eqInfo.equipFirstCtDelta;
    const extraCtShortenPct = pickNum(tm.extraCtShortenPct, cfg.extraCtShortenPct);
    const totalCtDelta = equipCtDelta + sisterPermCtDelta;
    const ctMin = Math.max(
      CT_SHORTEN_FLOOR,
      (cfg.ctMinOverride !== '' && cfg.ctMinOverride != null ? Number(cfg.ctMinOverride) : tierStats.ctMin) + totalCtDelta
    );
    const ctMax = Math.max(
      ctMin,
      (cfg.ctMaxOverride !== '' && cfg.ctMaxOverride != null ? Number(cfg.ctMaxOverride) : tierStats.ctMax) + totalCtDelta
    );
    const baseExInit = cfg.exInitOverride !== '' && cfg.exInitOverride != null ? Number(cfg.exInitOverride) : tierStats.exInit;
    const baseExUp = cfg.exUpOverride !== '' && cfg.exUpOverride != null ? Number(cfg.exUpOverride) : tierStats.exUp;
    const rawLbOvr =
      tm.limitBreakReducePct !== undefined && tm.limitBreakReducePct !== '' && tm.limitBreakReducePct != null
        ? tm.limitBreakReducePct
        : tm.limitBreakReducePct === ''
        ? ''
        : cfg.limitBreakReducePct;
    const limitBreakReducePct =
      rawLbOvr !== '' && rawLbOvr != null ? Number(rawLbOvr) : tierStats.exCostReducePct;

    members.push({
      ...memberObj,
      accessory: card?.accessory || null,
      equipInfo: eqInfo,
      baseExInit: Number(baseExInit) || 0,
      equipExInit,
      baseExUp: Number(baseExUp) || 0,
      equipExUp,
      sisterExUp,
      equipCtDelta,
      equipFirstCtDelta,
      sisterPermCtDelta,
      sisterFirstCtDelta,
      sisterFirstFastest,
      sisterFirstExCostReducePct,
      sisterFirstChargeShortenPct,
      sisterFirstRushDouble,
      sisterNormalUniqueGaugeBonus,
      sisterPassiveTags,
      enchantExInit,
      enchantNormalRush,
      overEnchantType: overType,
      overEnchantVal: overVal,
      enchantUnison3CtPct,
      enchantChargedAtkEx,
      enchantStartRush,
      enchantFastestCt,
      enchantExCostReduce,
      enchantUnisonExGain,
      enchantStartOverhealPct,
      enchantUnisonHealPct,
      enchantNormalRushProb: ench.normalRushProb,
      enchantNormalSlots: ench.normalSlots,
      enchantLoopTags,
      ctMin: Number(ctMin) || 15,
      ctMax: Number(ctMax) || 19,
      limitBreakReducePct: Number(limitBreakReducePct) || 0,
      extraCtShortenPct,
      extraExUpBuff: Number(cfg.extraExUpBuff) || 0,
      withered: Boolean(cfg.withered),
    });
  }
  return members;
}

function evalLoopClauseGate(gate, ctx) {
  if (!gate) return true;
  const {
    members = [],
    active = [],
    casterIdx = -1,
    rush = 0,
    activeCount = 1,
    fohActive = true,
    overhealActive = true,
    healDriveActive = false,
    distinctAttrCount = 0,
    wasCharged = false,
    wasStealth = false,
    wasAwake = false,
    skillUseCount = 1,
    assumeStunBreak = false,
    stunnedEnemies = null,
    starMarkLv = 0,
    bellLv = null,
    preCastEx = null,
  } = ctx || {};
  if (gate.foh && !fohActive) return false;
  if (gate.overheal && !overhealActive) return false;
  if (gate.healDrive && !healDriveActive) return false;
  if (gate.awake && !wasAwake) return false;
  if (gate.minRush != null && rush < gate.minRush) return false;
  if (gate.minUnison != null) {
    if (Array.isArray(gate.unisonFilter) && gate.unisonFilter.length > 0 && Array.isArray(active) && active.length > 0) {
      const matchUni = active.filter((idx) => members[idx]?.valid && memberMatchesFilter(members[idx], gate.unisonFilter)).length;
      if (matchUni < gate.minUnison) return false;
    } else if (activeCount < gate.minUnison) {
      return false;
    }
  }
  if (gate.minUnisonDistinctAttr != null) {
    const uniAttrs = new Set(
      (active || [])
        .map((idx) => members[idx]?.attribute)
        .filter((a) => a && ATTRIBUTES.includes(a))
    );
    if (uniAttrs.size < gate.minUnisonDistinctAttr) return false;
  }
  if (gate.partySubAttr) {
    const hasSub = members.some((m) => m?.valid && m.subAttr === gate.partySubAttr);
    if (!hasSub) return false;
  }
  if (gate.minSubAttrAllies != null) {
    const subCnt = members.filter((m) => m?.valid && Boolean(m.subAttr)).length;
    if (subCnt < gate.minSubAttrAllies) return false;
  }
  if (gate.charged && !wasCharged) return false;
  if (gate.stealth && !wasStealth) return false;
  if (gate.minEx != null && preCastEx != null && preCastEx < gate.minEx) return false;
  if (gate.minSkillUse != null && skillUseCount < gate.minSkillUse) return false;
  if (gate.onEnemyStun && !assumeStunBreak) return false;
  if (gate.minStunnedEnemies != null) {
    const stCnt = stunnedEnemies != null ? Number(stunnedEnemies) : assumeStunBreak ? 5 : 0;
    if (stCnt < gate.minStunnedEnemies) return false;
  }
  if (gate.minStarMarkLv != null && starMarkLv < gate.minStarMarkLv) return false;
  if (gate.minBellLv != null && (bellLv == null || bellLv < gate.minBellLv)) return false;
  if (gate.darkDistinctProfessions != null) {
    const darkProfs = new Set(
      (members || [])
        .filter((m) => m?.valid && (m.attribute === '闇' || m.subAttr === '闇' || m.god) && m.profession)
        .map((m) => m.profession)
    );
    if (darkProfs.size < gate.darkDistinctProfessions) return false;
  }
  if (gate.left2SameProf) {
    const cPos = casterIdx >= 0 ? members[casterIdx]?.position ?? casterIdx + 1 : -1;
    const left1 = members.find((m, idx) => m?.valid && (m.position ?? idx + 1) === cPos - 1);
    const left2 = members.find((m, idx) => m?.valid && (m.position ?? idx + 1) === cPos - 2);
    if (!left1 || !left2 || !left1.profession || left1.profession !== left2.profession) return false;
  }
  if (gate.minDistinctAttr != null && distinctAttrCount < gate.minDistinctAttr) return false;
  if (gate.minDistinctProf != null) {
    const profs = new Set(members.filter((m) => m?.valid && m.profession).map((m) => m.profession));
    if (profs.size < gate.minDistinctProf) return false;
  }
  if (gate.allyCount) {
    const flt = gate.allyCount.filter || [];
    const cnt = members.filter((m) =>
      m?.valid && (gate.allyCount.matchAll ? flt.every((tag) => memberMatchesSingleTag(m, tag)) : memberMatchesFilter(m, flt))
    ).length;
    if (cnt < gate.allyCount.min) return false;
  }
  return true;
}

function evalNotesAdvanceExtraGate(sk, adv, gateCtx) {
  if (!sk || !adv || !gateCtx) return true;
  const raw = String(adv.raw || '');
  const title = sk.title || '';
  const baseSk = String(sk.skill || '').replace(/（强化）$/, '');
  const validMembers = (gateCtx.members || []).filter((m) => m?.valid);

  // マグダレナ（ちぃ）|すこっぷりちぃ EX2: ・3体以上：神族の味方のノーツを5～5前方に移動 (requires >=3 守護天使)
  if (title === 'すこっぷりちぃ' && baseSk.startsWith('EX2') && raw.includes('3体以上')) {
    const guardCnt = validMembers.filter((m) => memberMatchesSingleTag(m, '守護天使')).length;
    if (guardCnt < 3) return false;
  }

  // Enemy status count gates (e.g. キサナ 萎縮>=3, シズハ 混乱>=3, ラファエロ 百合の蕾/百合の花>=4)
  const mEnemyStatus = raw.match(/([^/。\n]+?)が付与されている敵が(\d+)体以上/);
  if (mEnemyStatus) {
    const reqEnemies = Number(mEnemyStatus[2]) || 0;
    const enemyCount = Math.max(1, Number(gateCtx.enemyCount ?? 5));
    if (enemyCount < reqEnemies) return false;
    const statusDesc = mEnemyStatus[1];
    let statusKey = null;
    if (statusDesc.includes('百合の蕾') || statusDesc.includes('百合の花')) statusKey = '百合';
    else if (statusDesc.includes('萎縮')) statusKey = '萎縮';
    else if (statusDesc.includes('混乱')) statusKey = '混乱';
    if (statusKey) {
      if (typeof gateCtx.getEnemyStatusCount === 'function') {
        if (gateCtx.getEnemyStatusCount(statusKey) < reqEnemies) return false;
      } else if (gateCtx.steadyEnemyStatusProviders instanceof Set) {
        if (!gateCtx.steadyEnemyStatusProviders.has(statusKey)) return false;
      }
    }
  }
  return true;
}

function resolveClauseEnemyHitCount(cl, fallbackRange, enemyCount) {
  if (cl.includes('対象とその左右1レーン') || cl.includes('左右1レーンにいる敵')) {
    return calcSkillRangeTargetCount('目标+左右1', enemyCount);
  }
  if (cl.includes('敵全体')) return calcSkillRangeTargetCount('全体', enemyCount);
  if (cl.includes('敵単体')) return calcSkillRangeTargetCount('单体', enemyCount);
  return calcSkillRangeTargetCount(fallbackRange, enemyCount);
}

function collectSkillEnemyStatusGrants(sk, enemyCount, castCtx = null) {
  if (!sk) return [];
  const clauses = extractSkillEffectClauses(sk);
  const title = sk.title || '';
  const isEnhancedVariant = String(sk.skill || '').endsWith('（强化）');
  const grants = [];
  for (const cl of clauses) {
    if (/解除|無効|耐性|回復/.test(cl) && !/付与/.test(cl)) continue;
    if (isSelfOrAllyDebuffClause(cl)) continue;
    const clHitCount = resolveClauseEnemyHitCount(cl, sk.range, enemyCount);
    if (/(?:確率で)?萎縮(?:状態)?(?:を|に)付与(?!されて)/.test(cl)) {
      const mDur = cl.match(/萎縮[^/。\n]*?[（(](\d+)CT[）)]/);
      grants.push({ key: '萎縮', enemiesAdded: clHitCount, durationCt: mDur ? Number(mDur[1]) : 40 });
    }
    if (/(?:確率で)?混乱(?:状態)?(?:を|に)付与(?!されて)/.test(cl)) {
      const mDur = cl.match(/混乱[^/。\n]*?[（(](\d+)CT[）)]/);
      grants.push({ key: '混乱', enemiesAdded: clHitCount, durationCt: mDur ? Number(mDur[1]) : 30 });
    }
    if (/百合の蕾(?:を|に)付与(?!されて)/.test(cl)) {
      const mDur = cl.match(/百合の蕾[^/。\n]*?[（(](\d+)CT[）)]/);
      grants.push({ key: '百合', enemiesAdded: clHitCount, durationCt: mDur ? Number(mDur[1]) : 50 });
    }
    if (/融解(?:を|に)付与(?!されて)/.test(cl)) {
      const mDur = cl.match(/融解[^/。\n]*?[（(](\d+)CT[）)]/);
      grants.push({ key: '融解', enemiesAdded: clHitCount, durationCt: mDur ? Number(mDur[1]) : 20 });
    }
    if (/魔障(?:を|に)付与(?!されて)/.test(cl)) {
      const mDur = cl.match(/魔障[^/。\n]*?[（(](\d+)CT[）)]/);
      grants.push({ key: '魔障', enemiesAdded: clHitCount, durationCt: mDur ? Number(mDur[1]) : 20 });
    }
    if (/帯電(?:を|に)付与(?!されて)/.test(cl)) {
      let ok = true;
      if (title === '降誕の聖夜竜' && !isEnhancedVariant) {
        const tnRaw = castCtx?.targetNotes;
        const tnNum = tnRaw === '' || tnRaw == null ? null : Number(tnRaw);
        ok = tnNum != null && Number.isFinite(tnNum) && tnNum >= 23;
      }
      if (ok) {
        const mDur = cl.match(/帯電[^/。\n]*?[（(](\d+)CT[）)]/);
        grants.push({ key: '帯電', enemiesAdded: clHitCount, durationCt: mDur ? Number(mDur[1]) : 20 });
      }
    }
    if (/ATK[^/。\n]*?ダウン/.test(cl) && !/ATKダウンを付与されている/.test(cl) && !/自身のATK/.test(cl)) {
      let ok = true;
      const mReqUse = cl.match(/自身のEXスキル1の使用が(\d+)回目以降/);
      if (mReqUse) {
        const curUses = Number(castCtx?.selfEx1Uses ?? 0);
        if (curUses < Number(mReqUse[1])) ok = false;
      }
      if (ok) {
        const mDur = cl.match(/ダウン[^/。\n]*?[（(](?:\[通\]\d+(?:CT)?\[EX\])?(\d+)CT[）)]/);
        grants.push({ key: 'ATKダウン', enemiesAdded: clHitCount, durationCt: mDur ? Number(mDur[1]) : 40 });
      }
    }
  }
  return grants;
}

function getNotesAdvanceValue(advEntry, targetMember, mode = 'min', casterMember = null, rush = 0, extraCtx = null) {
  let vmin = advEntry.min;
  let vmax = advEntry.max;
  if (Array.isArray(advEntry.hpThresholds) && advEntry.hpThresholds.length > 0 && extraCtx?.partyHpPct != null) {
    const hpNow = Number(extraCtx.partyHpPct);
    const sortedHp = [...advEntry.hpThresholds].sort((a, b) => a.maxHpPct - b.maxHpPct);
    for (const t of sortedHp) {
      if (hpNow <= t.maxHpPct) {
        vmin = t.min;
        vmax = t.max;
        break;
      }
    }
  }
  if (advEntry.subAttrUpgrade && Array.isArray(extraCtx?.members)) {
    const reqAttr = advEntry.subAttrUpgrade.attr;
    if (extraCtx.members.some((mm) => mm?.valid && mm.subAttr === reqAttr)) {
      vmin = advEntry.subAttrUpgrade.min;
      vmax = advEntry.subAttrUpgrade.max;
    }
  }
  if (advEntry.unisonUpgrade && Number(extraCtx?.activeCount || 0) >= Number(advEntry.unisonUpgrade.minUnison || 3)) {
    vmin = advEntry.unisonUpgrade.min;
    vmax = advEntry.unisonUpgrade.max;
  }
  if (advEntry.raw) {
    const mRushAdv = String(advEntry.raw).match(/ラッシュ(\d+)以上の時[、,]?\s*(\d+)[～〜~-](\d+)/);
    if (mRushAdv && rush >= Number(mRushAdv[1])) {
      vmin = Number(mRushAdv[2]);
      vmax = Number(mRushAdv[3]);
    }
  }
  if (advEntry.condBonus) {
    const cb = advEntry.condBonus;
    const matchDiffMain =
      cb.diffMainAttr &&
      casterMember &&
      targetMember &&
      casterMember.attribute &&
      targetMember.attribute &&
      casterMember.attribute !== targetMember.attribute;
    const matchDiffAtk =
      cb.diffAttackType &&
      casterMember &&
      targetMember &&
      casterMember.attackType &&
      targetMember.attackType &&
      casterMember.attackType !== targetMember.attackType;
    const matchSubAttr = cb.hasSubAttr && Boolean(targetMember?.subAttr);
    const matchFoh = cb.onFoh && Boolean(extraCtx?.fohActive);
    const matchOh = cb.onOverheal && Boolean(extraCtx?.overhealActive);
    const matchHd = cb.onHealDrive && Boolean(extraCtx?.healDriveActive);
    // In Kurusta (e.g. 聖沙|嵐を翔る射手 EX2), `チャージ状態の時` checks CASTER's charged state, not target's!
    const matchChg = cb.onCharged && Boolean(extraCtx?.casterCharged);
    const matchEnemyAtkDown = cb.onEnemyAtkDown && Number(extraCtx?.enemyAtkDownCount || 0) >= 1;
    const matchRush = cb.minRush > 0 && rush >= cb.minRush;
    const matchFilter =
      !cb.diffMainAttr &&
      !cb.diffAttackType &&
      !cb.hasSubAttr &&
      !cb.onFoh &&
      !cb.onOverheal &&
      !cb.onHealDrive &&
      !cb.onCharged &&
      !cb.onEnemyAtkDown &&
      !cb.onTargetStunned &&
      !cb.minRush &&
      cb.filter &&
      cb.filter.length > 0 &&
      memberMatchesFilter(targetMember, cb.filter);
    if (matchDiffMain || matchDiffAtk || matchSubAttr || matchFoh || matchOh || matchHd || matchChg || matchEnemyAtkDown || matchRush || matchFilter) {
      vmin = cb.min;
      vmax = cb.max;
    }
  }
  if (mode === 'max') return vmax;
  if (mode === 'avg') return (vmin + vmax) / 2;
  return vmin;
}

function evaluateExGainEntry(eg, ctx) {
  const { members, casterIdx = -1, distinctAttrCount = 5 } = ctx;
  if (eg.gate && !evalLoopClauseGate(eg.gate, ctx)) return 0;
  if (eg.kind === 'absorb_atk_scaled') {
    const caster = casterIdx >= 0 ? members?.[casterIdx] : null;
    const baseAtk = Number(caster?.tierStats?.atk || caster?.baseAtk || 0);
    const step = Number(eg.stepAtk) || 150;
    const raw = Math.min(Number(eg.cap) || 80, (Number(eg.base) || 0) + Math.floor(baseAtk / step) * (Number(eg.coef) || 0));
    return Math.round((raw * (Number(eg.recoveryPct) || 100)) / 100);
  }
  if (eg.kind === 'absorb_distinct_attr') {
    const raw = distinctAttrCount * (Number(eg.coef) || 0);
    return Math.round((raw * (Number(eg.recoveryPct) || 100)) / 100);
  }
  if (eg.kind === 'absorb_ally_count') {
    const cnt = members.filter((m) => m?.valid && memberMatchesFilter(m, eg.filter || [])).length;
    const raw = cnt * (Number(eg.coef) || 0);
    return Math.round((raw * (Number(eg.recoveryPct) || 100)) / 100);
  }
  if (eg.kind === 'instant' || eg.kind === 'absorb') {
    let val = Number(eg.value) || 0;
    if (eg.kind === 'absorb' && ctx.skillObj && casterIdx >= 0) {
      const ua = members?.[casterIdx]?.starAbility;
      const absDelta = ua?.exAbsorbRecoveryDelta;
      const skName = ctx.skillObj.skill || '';
      const baseSk = String(skName).split('（')[0];
      if (absDelta && absDelta.deltaPct && (absDelta.skills.includes(skName) || absDelta.skills.includes(baseSk))) {
        val = Math.max(0, Math.round(val + (absDelta.absorbAmount * absDelta.deltaPct) / 100));
      }
    }
    return val;
  }
  return 0;
}

function calcSkillRangeTargetCount(rangeStr, enemyCount = 5) {
  const ec = Math.max(1, Math.min(5, Number(enemyCount) || 5));
  const r = String(rangeStr || '单体');
  if (r.includes('全体') || r.includes('敌全') || r.includes('全敌')) return ec;
  if (r.includes('左右2') || r.includes('周边2') || r.includes('2格')) return Math.min(ec, 5);
  if (r.includes('左右1') || r.includes('左右') || r.includes('邻接') || r.includes('1格')) return Math.min(ec, 3);
  if (r.includes('左2') || r.includes('右2')) return Math.min(ec, 3);
  if (r.includes('左1') || r.includes('右1')) return Math.min(ec, 2);
  return 1;
}

function isHealSkill(sk) {
  if (!sk) return false;
  if (resolveSkillHealSpec(sk)) return true;
  if (sk.heal && sk.heal.base > 0) return true;
  const txt = sk.fullText || '';
  if (txt.includes('1CT経過ごとに') && !/味方のHPを(?:\[通\][\d.]+％)?(?:\[EX\])?[\d.]+％/.test(txt)) return false;
  return /HPを?\d+[％%]回復|味方.*HP.*回復/.test(txt);
}

function extractSkillEffectClauses(sk) {
  const txt = String(sk?.fullText || '');
  if (!txt) return [];
  const body = txt
    .split(/\r?\n/)
    .filter((line) => !/^\s*※/.test(line))
    .join('\n');
  return body
    .split(/[/／\n]/)
    .map((c) => c.trim())
    .filter((c) => c && !/^※/.test(c));
}

function isSelfOrAllyDebuffClause(cl) {
  return /^(?:このEXスキル使用後[、，\s]*)?(?:自身|味方|[^/。\n]*?味方(?:全体|の)?|一番[左右前後][^/。\n]*?味方)/.test(cl);
}

function evalStructuredDebuffEffectGate(sk, e, runtimeCtx) {
  if (!runtimeCtx) return true;
  const title = sk.title || '';
  const baseSk = String(sk.skill || '').replace(/（强化）$/, '');
  const condStr = String(e.condition || e.cond || '');
  const calStr = String(e.caliber || '');
  const fullTxt = String(sk.fullText || '');
  const members = Array.isArray(runtimeCtx.members) ? runtimeCtx.members : [];
  const validMembers = members.filter((m) => m?.valid);
  const active = Array.isArray(runtimeCtx.active) ? runtimeCtx.active : null;
  const unisonMembers = active ? active.map((idx) => members[idx]).filter((m) => m?.valid) : [];
  const unisonCount = runtimeCtx.unisonCount ?? (active ? active.length : 1);
  const unisonDistinctMainAttrs =
    runtimeCtx.unisonDistinctMainAttrs ??
    (unisonMembers.length > 0 ? new Set(unisonMembers.map((m) => m.attribute).filter(Boolean)).size : 1);
  const rush = Number(runtimeCtx.rush ?? 0);
  const wasCharged = Boolean(runtimeCtx.wasCharged);
  const fohActive = runtimeCtx.fohActive !== false;
  const overhealActive = Boolean(runtimeCtx.overhealActive);
  const sashaMochi = Number(runtimeCtx.sashaMochi ?? 0);
  const reincarnationLv = Number(runtimeCtx.reincarnationLv ?? 0);
  const burstLv = Number(runtimeCtx.burstLv ?? 0);
  const bellLv = Number(runtimeCtx.bellLv ?? 0);
  const delusionLv = Number(runtimeCtx.delusionLv ?? 0);
  const cravingLv = Number(runtimeCtx.cravingLv ?? 0);
  const targetNotes =
    typeof runtimeCtx.targetNotes === 'number' && Number.isFinite(runtimeCtx.targetNotes)
      ? runtimeCtx.targetNotes
      : runtimeCtx.targetNotes !== '' && runtimeCtx.targetNotes != null && Number.isFinite(Number(runtimeCtx.targetNotes))
      ? Number(runtimeCtx.targetNotes)
      : null;

  const countPartyTag = (tag) => validMembers.filter((m) => memberMatchesSingleTag(m, tag)).length;
  const countUnisonTag = (tag) =>
    unisonMembers.length > 0 ? unisonMembers.filter((m) => memberMatchesSingleTag(m, tag)).length : 0;

  // Card-specific structured debuff/mark gates (1:1 aligned with damageEngine.js)
  if (title === '雨のち新春晴れ' && baseSk.startsWith('EX2') && e.type === '易伤' && sashaMochi < 5) {
    return false;
  }
  if (title === '円環の守護天使' && baseSk.startsWith('EX2') && e.type === '易伤' && reincarnationLv < 2) {
    return false;
  }
  if (title === '祝祭のフィクサー' && baseSk.startsWith('EX2')) {
    if (e.slot === 3 && bellLv < 1) return false;
    if (e.slot === 4 && bellLv < 5) return false;
    if (e.slot === 5 && bellLv < 9) return false;
  }
  if (title === 'サマーエクラエル' && baseSk.startsWith('EX2') && e.type === '易伤') {
    if (unisonCount < 2 || unisonDistinctMainAttrs < 2) return false;
  }
  if (title === '星を見るもの' && baseSk.startsWith('EX2') && e.type === '易伤') {
    if (unisonCount < 2) return false;
    if (e.slot === 3 && active && countUnisonTag('人間') < 2) return false;
    if (e.slot === 4 && active && countUnisonTag('魔族') < 2) return false;
  }
  if (title === '星選の大怪盗' && baseSk.startsWith('EX2') && unisonCount < 2) {
    return false;
  }
  if (title === '天才美少女藝術家' && baseSk.startsWith('EX2') && (e.type === '易伤' || e.type === '敌被伤') && !wasCharged) {
    return false;
  }
  if (title === 'ビーチバスター' && baseSk.startsWith('EX2') && e.type === '标记') {
    if (unisonCount < 3) return false;
    if (active) {
      const qual = unisonMembers.filter((m) => memberMatchesSingleTag(m, '魔族') || memberMatchesSingleTag(m, '水')).length;
      if (qual < 3) return false;
    }
  }
  if (title === '道士のオトモダチ' && baseSk.startsWith('EX2') && e.type === '标记' && unisonCount < 3) {
    return false;
  }
  if (title === '降誕の聖夜竜' && baseSk.startsWith('EX2') && e.type === '标记') {
    const isEnh = String(sk.skill || '').endsWith('（强化）');
    if (!isEnh) {
      const tnNum = targetNotes === '' || targetNotes == null ? null : Number(targetNotes);
      if (!(tnNum != null && Number.isFinite(tnNum) && tnNum >= 23)) return false;
    }
  }
  if (title === '皇妃に仕える剣' && baseSk.startsWith('EX2') && e.type === '标记' && validMembers.length > 0) {
    if (countPartyTag('炎') < 4) return false;
  }
  if (title === 'ハニーフロスティ' && baseSk.startsWith('EX2') && e.type === '标记' && validMembers.length > 0) {
    if (countPartyTag('打撃') < 3) return false;
  }
  if (title === 'きゃぷちゃーみー' && baseSk.startsWith('EX2') && e.type === '标记' && validMembers.length > 0) {
    if (countPartyTag('守護天使') < 3) return false;
  }
  if (title === 'すこっぷりちぃ' && baseSk.startsWith('EX2') && validMembers.length > 0) {
    if (e.type === '易伤' && countPartyTag('守護天使') < 2) return false;
    if (e.type === '标记' && countPartyTag('守護天使') < 5) return false;
  }
  if (title === 'カジノスパイラル' && baseSk.startsWith('EX1') && validMembers.length > 0) {
    if (e.slot === 1 && countPartyTag('水') < 1) return false;
    if (e.slot === 2 && (countPartyTag('水') < 1 || countPartyTag('炎') < 1)) return false;
  }
  if (e.refKind === 'rush_count' && rush <= 0) {
    return false;
  }

  // Generic condition/caliber prerequisites (reading actual `e.condition` field)
  if (validMembers.length > 0) {
    const gMatches = condStr.matchAll(/@G([^\s@\/N]+)N(\d+)/g);
    for (const gm of gMatches) {
      if (countPartyTag(gm[1]) < Number(gm[2])) return false;
    }
    const mCalParty = calStr.match(/前提:([^·]+?)の味方を(\d+)体以上編成している時/);
    if (mCalParty) {
      const rawTag = mCalParty[1]
        .replace(/^攻撃タイプ/, '')
        .replace(/属性$/, '')
        .trim();
      if (rawTag && countPartyTag(rawTag) < Number(mCalParty[2])) return false;
    }
  }
  const rCond = condStr.match(/@R(\d+)/);
  if (rCond && rush < Number(rCond[1])) return false;
  if ((condStr.includes('@CHG') || calStr.includes('チャージ状態')) && !wasCharged) return false;
  // Preserve base debuff for HP-scaling skills (e.g. せつな / イレーナ / ケイティ: base 8%, FOH upgrades to 10%/16%)
  const isHpScalingBaseDebuff =
    calStr.includes('条件時最大') || /被ダメージを[^/。\n]*[（(][^）)]*オーバーヒール/.test(fullTxt);
  if (condStr.includes('@FOH') && !isHpScalingBaseDebuff && !fohActive) return false;
  if (condStr.includes('@OH') && !condStr.includes('@FOH') && !isHpScalingBaseDebuff && !overhealActive && !fohActive) return false;

  const mUni = calStr.match(/(\d+)体以上ユニゾン/);
  if (mUni && unisonCount < Number(mUni[1])) return false;
  if (calStr.includes('ユニゾン')) {
    const mAttr = calStr.match(/(\d+)属性以上/);
    if (mAttr && unisonDistinctMainAttrs < Number(mAttr[1])) return false;
  }
  const mCalRush = calStr.match(/ラッシュ(\d+)以上/);
  if (mCalRush && rush < Number(mCalRush[1])) return false;
  const mCalDel = calStr.match(/妄想LV(\d+)以上/);
  if (mCalDel && delusionLv < Number(mCalDel[1])) return false;
  const mCalCrav = calStr.match(/渇望LV(\d+)以上/);
  if (mCalCrav && cravingLv < Number(mCalCrav[1])) return false;
  const mCalBurst = calStr.match(/爆裂LV(\d+)以上/);
  if (mCalBurst && burstLv < Number(mCalBurst[1])) return false;
  const mCalReinc = calStr.match(/輪廻LV(\d+)以上/);
  if (mCalReinc && reincarnationLv < Number(mCalReinc[1])) return false;

  return true;
}

function evalClauseRuntimeGate(cl, sk, runtimeCtx) {
  if (!runtimeCtx) return true;
  const rush = Number(runtimeCtx.rush ?? 0);
  const unisonCount = Number(runtimeCtx.unisonCount ?? 1);
  const wasCharged = Boolean(runtimeCtx.wasCharged);
  const delusionLv = Number(runtimeCtx.delusionLv ?? 0);
  const cravingLv = Number(runtimeCtx.cravingLv ?? 0);
  const reincarnationLv = Number(runtimeCtx.reincarnationLv ?? 0);
  const burstLv = Number(runtimeCtx.burstLv ?? 0);
  const bellLv = Number(runtimeCtx.bellLv ?? 0);
  const sashaMochi = Number(runtimeCtx.sashaMochi ?? 0);
  const selfEx1Uses = Number(runtimeCtx.selfEx1Uses ?? 0);

  const mDel = cl.match(/妄想LV(\d+)以上/);
  if (mDel && delusionLv < Number(mDel[1])) return false;
  const mCrav = cl.match(/渇望LV(\d+)以上/);
  if (mCrav && cravingLv < Number(mCrav[1])) return false;
  const mReinc = cl.match(/輪廻LV(\d+)以上/);
  if (mReinc && reincarnationLv < Number(mReinc[1])) return false;
  const mBurst = cl.match(/爆裂LV(\d+)以上/);
  if (mBurst && burstLv < Number(mBurst[1])) return false;
  const mBell = cl.match(/・LV(\d+)以上[：:]/);
  if (mBell && String(sk?.fullText || '').includes('聖鐘LV') && bellLv < Number(mBell[1])) return false;
  const mRush = cl.match(/ラッシュ(\d+)以上/);
  if (mRush && rush < Number(mRush[1])) return false;
  const mUni = cl.match(/(\d+)体以上ユニゾン/);
  if (mUni && unisonCount < Number(mUni[1])) return false;
  const mUniBullet = cl.match(/・(\d+)体[：:]/);
  if (mUniBullet && unisonCount < Number(mUniBullet[1])) return false;
  if (/チャージ状態(?:の時|なら)/.test(cl) && !wasCharged) return false;
  const mEx1 = cl.match(/EXスキル1を(\d+)回以上/);
  if (mEx1 && selfEx1Uses < Number(mEx1[1])) return false;
  const mBullet = cl.match(/・(\d+)以上[：:]/);
  if (mBullet) {
    const req = Number(mBullet[1]);
    const fullTxt = String(sk?.fullText || '');
    if (fullTxt.includes('晴餅')) {
      if (sashaMochi < req) return false;
    } else if (fullTxt.includes('ラッシュ')) {
      if (rush < req) return false;
    }
  }
  return true;
}

function isDebuffSkill(sk, runtimeCtx = null) {
  if (!sk) return false;
  const hasStructuredVulnOrMark =
    Array.isArray(sk.effects) &&
    sk.effects.some((e) => e.type === '易伤' || e.type === '敌被伤' || e.type === '标记');
  const hasStructuredEnemyAtkDown =
    Array.isArray(sk.effects) && sk.effects.some((e) => e.type === '敌减攻');

  // 1. Check structured enemy debuff effects (respecting full cast-time gates when runtimeCtx is given)
  if (Array.isArray(sk.effects)) {
    for (const e of sk.effects) {
      if (e.type !== '易伤' && e.type !== '敌被伤' && e.type !== '标记' && e.type !== '敌减攻') continue;
      if (evalStructuredDebuffEffectGate(sk, e, runtimeCtx)) {
        return true;
      }
    }
  }
  // 2. Check non-comment effect clauses for enemy-directed debuffs (CT delay, DEF/ATK/weight/resist down, explicit debuff)
  //    CRITICAL: When structured vuln/mark/enemy-ATK-down entries exist, never allow raw-text fallback to bypass their failed gates.
  const clauses = extractSkillEffectClauses(sk);
  for (const cl of clauses) {
    if (/解除|無効|耐性を\d+段階アップ|付与されているデバフ|相手スタン時のダメージ倍率|スタン中の敵|スタン状態の相手|スタンゲージ/.test(cl)) {
      continue;
    }
    if (isSelfOrAllyDebuffClause(cl)) continue;
    if (!evalClauseRuntimeGate(cl, sk, runtimeCtx)) continue;
    if (/行動CT[^/。\n]*遅延/.test(cl)) return true;
    if (!hasStructuredVulnOrMark && /(?:敵[^/。\n]*)?被ダメージを?[^/。\n]*増加/.test(cl)) return true;
    if (/(?:敵[^/。\n]*)?(?:DEF|重さ|全属性耐性|(?:炎|水|雷|光|闇)属性耐性|クリティカル|回避|EX上昇)[^/。\n]*ダウン/.test(cl)) {
      return true;
    }
    if (!hasStructuredEnemyAtkDown && /(?:敵[^/。\n]*)?ATK[^/。\n]*ダウン/.test(cl)) return true;
    if (/デバフ(?:効果)?を付与/.test(cl)) return true;
  }
  return false;
}

function isKnockbackSkill(sk) {
  if (!sk) return false;
  // Share structured knockback/forced_move records with Skill Library
  if (Array.isArray(sk.loop?.knockback)) {
    return sk.loop.knockback.length > 0;
  }
  const clauses = extractSkillEffectClauses(sk);
  return clauses.some(
    (cl) =>
      !/ノックバック(?:を)?無効|強制移動は除く|強制移動無効対象外/.test(cl) &&
      /(?:ノックバック|後方に強制移動)/.test(cl)
  );
}

function isAtkBuffSkill(sk, runtimeCtx = null) {
  if (!sk) return false;
  const atkEffs = (sk.effects || []).filter((e) => e.type === '加攻' && (Number(e.value) || 0) > 0);
  if (atkEffs.length > 0) {
    if (!runtimeCtx) return true;
    const validMembers = (runtimeCtx.members || []).filter((m) => m?.valid);
    for (const e of atkEffs) {
      // Reactive barrier-hit ATK buff (クーシェン|空神メイド化計画 EX2 #1) does not apply immediately on EX cast
      if (sk.title === '空神メイド化計画' && sk.skill === 'EX2' && e.slot === 1) continue;
      if (!evalStructuredDebuffEffectGate(sk, e, runtimeCtx)) continue;
      // ヒトリ|はにかみチシャ猫 EX1: requires >=1 actual stealth ally after priority stealth grant
      if (sk.title === 'はにかみチシャ猫' && sk.skill === 'EX1' && e.slot === 1) {
        if (Array.isArray(runtimeCtx.stealthAlliesAtCast) && runtimeCtx.stealthAlliesAtCast.length === 0) continue;
      }
      // Verify at least 1 valid party member matches target condition (strip @G/@R/@FOH/@OH/@CHG/@ALL gate tags)
      const rawCond = String(e.condition || '');
      const targetPart = rawCond
        .split('/')
        .map((t) => t.trim())
        .filter((t) => t && !t.startsWith('@') && t !== '全');
      if (targetPart.length > 0 && validMembers.length > 0) {
        const casterIdx = runtimeCtx.casterIdx ?? -1;
        const anyHit = validMembers.some((m) => {
          const slotIdx = (runtimeCtx.members || []).indexOf(m);
          return targetPart.some((tag) => {
            if (tag === '自己' || tag === '自身') return slotIdx === casterIdx;
            if (tag === '左1') return casterIdx >= 0 && slotIdx === casterIdx - 1;
            if (tag === '右1') return casterIdx >= 0 && slotIdx === casterIdx + 1;
            if (tag === '左右1') return casterIdx >= 0 && Math.abs(slotIdx - casterIdx) === 1;
            if (tag === '左2') return casterIdx >= 0 && slotIdx < casterIdx && slotIdx >= casterIdx - 2;
            if (tag === '右2') return casterIdx >= 0 && slotIdx > casterIdx && slotIdx <= casterIdx + 2;
            if (tag === '味方' || tag === '全') return true;
            return memberMatchesSingleTag(m, tag);
          });
        });
        if (!anyHit) continue;
      }
      return true;
    }
    return false;
  }
  if (sk.title === '空神メイド化計画' && sk.skill === 'EX2') return false;
  return /ATKを?[^/。\n]*アップ/.test(sk.fullText || '');
}

function isBurnSkill(sk) {
  if (!sk) return false;
  const clauses = extractSkillEffectClauses(sk);
  return clauses.some(
    (cl) => !/耐性|無効|解除|回復/.test(cl) && /(?:確率で)?火傷(?:【[^】]+】)?(?:状態)?(?:を|に)付与/.test(cl)
  );
}

function isAilmentSkill(sk, runtimeCtx = null) {
  if (!sk) return false;
  const clauses = extractSkillEffectClauses(sk);
  const ailmentGrantRe =
    /(?:火傷|凍傷|麻痺|毒|暗闇|封印|萎縮|感電|出血|魅了|混乱)(?:【[^】]+】)?(?:状態)?(?:を|に)付与|確率で(?:火傷|凍傷|麻痺|毒|暗闇|封印|萎縮|感電|出血|魅了|混乱)|強制スタン|スタンゲージを全減少させてスタン状態にし/;
  const excludeRe =
    /無効|解除|耐性|ダメージ倍率|味方のスタン|スタン状態を回復|スタンゲージを(?:\d+|最大まで)回復|状態異常[^/。\n]*回復/;
  return clauses.some(
    (cl) =>
      !excludeRe.test(cl) &&
      !isSelfOrAllyDebuffClause(cl) &&
      ailmentGrantRe.test(cl) &&
      evalClauseRuntimeGate(cl, sk, runtimeCtx)
  );
}

function resolveSlotInitialCounters(members, loopConfig) {
  const maxInitCounters = Boolean(loopConfig?.maxInitCounters);
  return members.map((m) => {
    const spec = m?.counterSpec || null;
    if (!spec) {
      return {
        kind: null,
        value: 0,
        priorExits: 0,
        priorBonusProcs: 0,
        bonusEffectKind: null,
        priorEx1: maxInitCounters ? 6 : 0,
        priorEx2: maxInitCounters ? 6 : 0,
        priorEx2Plus: maxInitCounters ? 6 : 0,
        priorAccSeq: maxInitCounters ? 6 : 0,
        priorTransitions: maxInitCounters ? 5 : 0,
      };
    }
    const rawManual = m.initCounter;
    const autoWarmup = maxInitCounters && spec.autoMaxOnWarmup !== false;
    const effVal =
      rawManual !== null && rawManual !== undefined
        ? Math.max(0, Math.min(spec.max, rawManual))
        : autoWarmup
        ? spec.max
        : spec.defaultOff ?? 0;
    const isLimitedEx1 = spec.kind === 'limited_ex1_uses';
    const isLimitedEx2 = spec.kind === 'limited_ex2_uses';
    const secSpec = m.bonusProcSpec || null;
    const secVal =
      secSpec && m.initBonusProcs !== null && m.initBonusProcs !== undefined
        ? Math.max(0, Math.min(secSpec.max, m.initBonusProcs))
        : 0;
    return {
      kind: spec.kind,
      accSkill: spec.accSkill || null,
      bonusEffectKind: spec.kind === 'awake_bonus_procs' ? spec.effectKind || null : secSpec?.effectKind || null,
      value: effVal,
      priorExits: spec.kind === 'awake_exits' ? effVal : 0,
      priorBonusProcs: spec.kind === 'awake_bonus_procs' ? effVal : secSpec ? secVal : 0,
      priorEx1:
        isLimitedEx1 || spec.kind === 'self_ex1_uses' || (spec.kind === 'self_acc_uses' && spec.accSkill === 'EX1')
          ? effVal
          : maxInitCounters
          ? 6
          : 0,
      priorEx2:
        isLimitedEx2 || spec.kind === 'self_ex2_uses' || (spec.kind === 'self_acc_uses' && spec.accSkill === 'EX2')
          ? effVal
          : maxInitCounters
          ? 6
          : 0,
      priorEx2Plus:
        isLimitedEx2 || (spec.kind === 'self_acc_uses' && spec.accSkill === 'EX2+')
          ? effVal
          : maxInitCounters
          ? 6
          : 0,
      priorAccSeq: spec.kind === 'self_acc_uses' ? effVal : maxInitCounters ? 6 : 0,
      priorTransitions: spec.kind === 'awake_transitions' ? effVal : maxInitCounters ? 5 : 0,
    };
  });
}

function resolvePermanentEx2Blessings(dbIndex, members, priorEx1BySlot) {
  const perEx1 = [0, 0, 0, 0, 0];
  const floor = [0, 0, 0, 0, 0];
  for (let i = 0; i < 5; i++) {
    if ((priorEx1BySlot[i] || 0) <= 0 || !members[i]?.valid) continue;
    for (const skName of ['EX1', 'EX1+']) {
      const sk1 = dbIndex.skillByKey.get(`${members[i].cardKey}|${skName}`);
      for (const er of sk1?.loop?.exCostReduce || []) {
        if (er.kind === 'ex2_per_ex1_use') {
          perEx1[i] = Math.max(perEx1[i], er.value);
          floor[i] = Math.max(floor[i], er.minFloor || 150);
        }
      }
    }
  }
  return { perEx1, floor };
}

function formatSisterActiveEventText(sSpec, loopEvents = []) {
  if (loopEvents && loopEvents.length > 0) return loopEvents.join(' / ');
  const cleaned = String(sSpec?.activeText || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('※'))
    .join(' / ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '主动触发';
  return cleaned.length > 90 ? `${cleaned.slice(0, 89)}…` : cleaned;
}

// Evaluate a parsed exCostReduce entry (gate + multiplier) to concrete flat/pct value
function evalExCostReduceEntry(er, ctx) {
  const { members, activeCount = 1, enemyCount = 5, skillUseCount = 1 } = ctx;
  if (er.gate && !evalLoopClauseGate(er.gate, ctx)) return 0;
  if (er.kind === 'ally_count') {
    const cnt = members.filter((m) => m?.valid && memberMatchesFilter(m, er.countFilter || [])).length;
    return er.value * cnt;
  }
  if (er.kind === 'enemy_count') {
    // Old 煌嶺 EX1 grants a one-use discount only while 焔界 is active.
    if (members[ctx.casterIdx]?.cardKey === FLAME_KOUREI && !ctx.flameActive) return 0;
    return er.value * Math.max(1, Number(enemyCount) || 5);
  }
  if (er.exactUnison2Value != null && activeCount === 2) {
    return Number(er.exactUnison2Value) || 0;
  }
  if (er.maxSkillUsesCond && skillUseCount <= er.maxSkillUsesCond.maxUses) {
    return Number(er.maxSkillUsesCond.value) || 0;
  }
  return Number(er.value) || 0;
}

// ============================================================
// 4. Mode 1: Steady-State 1CT / EX-Loop Diagnostic Engine
// ============================================================

function simulateSteadyChargedByBeat(beats, members, dbIndex, steadyChargeCtx = null) {
  const chargeUses = [0, 0, 0, 0, 0];
  const dummyPos = [1, 2, 3, 4, 5];
  const beatCasterCharged = beats.map(() => [false, false, false, false, false]);
  const beatStartCharged = beats.map(() => [false, false, false, false, false]);
  const beatChargeGranted = beats.map(() => false);
  const positionCaveatsSet = new Set();
  const totalPasses = 3;

  for (let pass = 0; pass < totalPasses; pass++) {
    const isRecordPass = pass === totalPasses - 1;
    for (let bi = 0; bi < beats.length; bi++) {
      const beat = beats[bi];
      const activeIndices = beat.actions.map((a) => a.slotIdx);
      if (isRecordPass) {
        for (let si = 0; si < 5; si++) beatStartCharged[bi][si] = chargeUses[si] > 0;
      }
      const grantedEndOfBeat = [];
      let anyGrantedThisBeat = false;
      for (const act of beat.actions) {
        const si = act.slotIdx;
        if (!members[si]?.valid) continue;
        if (act.action === '蓄力') {
          grantedEndOfBeat.push({ ti: si, uses: 1 });
          anyGrantedThisBeat = true;
          continue;
        }
        if (act.action === 'Unison') {
          continue;
        }
        const sk = act.action === '普攻' ? null : dbIndex.skillByKey.get(`${members[si].cardKey}|${act.action}`);
        const buildCgGateCtx = (wasChg) => ({
          members,
          active: activeIndices,
          rush: steadyChargeCtx?.rush ?? 100,
          activeCount: activeIndices.length,
          fohActive: steadyChargeCtx?.fohActive ?? true,
          overhealActive: steadyChargeCtx?.overhealActive ?? (steadyChargeCtx?.fohActive ?? true),
          healDriveActive: Boolean(steadyChargeCtx?.healDriveActive),
          distinctAttrCount: steadyChargeCtx?.distinctAttrCount ?? 0,
          wasCharged: wasChg,
          wasAwake: Boolean(members[si].startAwake || members[si].uniqueState),
        });
        const preCharged = chargeUses[si] > 0;
        if (sk?.loop?.chargeGrant?.length) {
          for (const cg of sk.loop.chargeGrant.filter((x) => x.priority)) {
            if (cg.gate && !evalLoopClauseGate(cg.gate, buildCgGateCtx(preCharged))) continue;
            const scope = cg.target?.scope || '';
            if (scope === 'backmost' || scope === 'front_2' || scope === 'front_3') {
              if (isRecordPass) {
                const scopeLabel = scope === 'backmost' ? '最后方队友' : scope === 'front_2' ? '前2位队友' : '前3位队友';
                positionCaveatsSet.add(`${members[si].char} ${act.action}（位置相关蓄力：${scopeLabel}）`);
              }
              continue;
            }
            const tgts = resolveLoopTargets(cg.target, si, members, dummyPos, activeIndices);
            const grantUses = cg.uses || (cg.isSuperCharge ? 2 : 1);
            for (const ti of tgts) {
              chargeUses[ti] = Math.max(chargeUses[ti], grantUses);
              anyGrantedThisBeat = true;
            }
          }
        }
        const wasChargedNow = chargeUses[si] > 0;
        if (isRecordPass) {
          beatCasterCharged[bi][si] = wasChargedNow;
        }
        // Normal attack or EX skill consumes 1 charge action (same as live timeline)
        if (chargeUses[si] > 0) chargeUses[si] -= 1;
        if (!sk?.loop?.chargeGrant?.length) continue;
        const postGateCtx = buildCgGateCtx(wasChargedNow);
        for (const cg of sk.loop.chargeGrant.filter((x) => !x.priority)) {
          if (cg.gate && !evalLoopClauseGate(cg.gate, postGateCtx)) continue;
          const scope = cg.target?.scope || '';
          // Position-dependent scopes (backmost / front_2 / front_3) have no deterministic slot in steady mode
          if (scope === 'backmost' || scope === 'front_2' || scope === 'front_3') {
            if (isRecordPass) {
              const scopeLabel = scope === 'backmost' ? '最后方队友' : scope === 'front_2' ? '前2位队友' : '前3位队友';
              positionCaveatsSet.add(`${members[si].char} ${act.action}（位置相关蓄力：${scopeLabel}）`);
            }
            continue;
          }
          const tgts = resolveLoopTargets(cg.target, si, members, dummyPos, activeIndices);
          const grantUses = cg.uses || (cg.isSuperCharge ? 2 : 1);
          for (const ti of tgts) {
            anyGrantedThisBeat = true;
            if (ti === si) {
              grantedEndOfBeat.push({ ti, uses: grantUses });
            } else {
              chargeUses[ti] = Math.max(chargeUses[ti], grantUses);
            }
          }
        }
      }
      for (const g of grantedEndOfBeat) {
        chargeUses[g.ti] = Math.max(chargeUses[g.ti], g.uses);
      }
      if (isRecordPass) {
        beatChargeGranted[bi] = anyGrantedThisBeat;
      }
    }
  }
  return { beatCasterCharged, beatStartCharged, beatChargeGranted, positionChargeCaveats: [...positionCaveatsSet] };
}

function simulateSteadyExCostReduceByBeat(beats, members, dbIndex, ctInterval, ctx = null) {
  const costBuffs = [[], [], [], [], []];
  const stealthRemainingCt = [0, 0, 0, 0, 0];
  const stealthFlags = [false, false, false, false, false];
  const validCount = members.filter((m) => m?.valid).length;
  const dummyPos = [1, 2, 3, 4, 5];
  const numBeats = Math.max(1, beats.length);
  const cycleCt = Math.max(1, numBeats * Math.max(1, ctInterval));
  const warmupCycles = Math.min(20, Math.ceil(60 / cycleCt) + 2);
  const totalPasses = warmupCycles + 1;
  const beatCostBuffs = beats.map(() => [null, null, null, null, null]);
  const beatStealthAtAction = beats.map(() => [null, null, null, null, null]);
  const positionCostCaveatsSet = new Set();

  const rush = ctx?.rush ?? 100;
  const fohActive = ctx?.fohActive ?? true;
  const raidEnemies = ctx?.raidEnemies ?? 5;
  const beatCasterCharged = ctx?.beatCasterCharged || [];
  const initCounters = ctx?.initCounters || null;
  const stunnedEnemies = ctx?.stunnedEnemies ?? 0;

  const grantSteadyStealth = (ti, durCt = 40) => {
    if (validCount < 2 || ti < 0 || ti >= 5) return;
    stealthRemainingCt[ti] = Math.max(stealthRemainingCt[ti], Math.max(1, Number(durCt) || 40));
    stealthFlags[ti] = true;
  };

  for (let pass = 0; pass < totalPasses; pass++) {
    const isRecordPass = pass === totalPasses - 1;
    for (let bi = 0; bi < beats.length; bi++) {
      if (!(pass === 0 && bi === 0)) {
        for (let si = 0; si < 5; si++) {
          costBuffs[si] = costBuffs[si]
            .map((b) => (b.remainingCt != null ? { ...b, remainingCt: b.remainingCt - ctInterval } : b))
            .filter((b) => (b.remainingCt == null || b.remainingCt > 0) && (b.usesLeft == null || b.usesLeft > 0));
          if (stealthRemainingCt[si] > 0) {
            stealthRemainingCt[si] = Math.max(0, stealthRemainingCt[si] - ctInterval);
            if (stealthRemainingCt[si] <= 0) stealthFlags[si] = false;
          }
        }
      }
      const beat = beats[bi];
      const activeIndices = beat.actions.map((a) => a.slotIdx);
      for (const act of beat.actions) {
        const si = act.slotIdx;
        const m = members[si];
        if (!m?.valid) continue;
        if (act.action === '普攻' || act.action === '蓄力' || act.action === 'Unison') continue;
        const sk = dbIndex.skillByKey.get(`${m.cardKey}|${act.action}`);
        if (!sk?.loop) continue;

        const wasStealthAtCast = stealthRemainingCt[si] > 0;
        const selfFlat = costBuffs[si].filter((b) => b.kind === 'exFlatReduce' && !b.fromOtherAlly).reduce((a, b) => a + b.value, 0);
        const otherFlat = costBuffs[si].filter((b) => b.kind === 'exFlatReduce' && b.fromOtherAlly).reduce((a, b) => a + b.value, 0);
        const selfPct = costBuffs[si].filter((b) => b.kind === 'exPctReduce' && !b.fromOtherAlly).reduce((a, b) => a + b.value, 0);
        const otherPct = costBuffs[si].filter((b) => b.kind === 'exPctReduce' && b.fromOtherAlly).reduce((a, b) => a + b.value, 0);

        if (isRecordPass) {
          beatCostBuffs[bi][si] = { selfFlat, otherFlat, selfPct, otherPct };
        }

        // Consume active usesLeft on EX cast (mirrors simulateTimeline lines 5271-5277)
        const immuneOther = Boolean(sk.loop.immuneOtherExReduce);
        for (const b of costBuffs[si]) {
          if (b.usesLeft != null) {
            if (immuneOther && b.fromOtherAlly) continue;
            b.usesLeft -= 1;
          }
        }
        costBuffs[si] = costBuffs[si].filter((b) => (b.remainingCt == null || b.remainingCt > 0) && (b.usesLeft == null || b.usesLeft > 0));

        // Track beat-by-beat stealth grants (with duration & >=2-member rule)
        if (sk.loop.grantsStealth && !(sk.loop.stealthGrant || []).some((sg) => sg.target?.scope === 'self')) {
          grantSteadyStealth(si, 40);
        }
        for (const sg of sk.loop.stealthGrant || []) {
          const sgGateOk =
            !sg.gate ||
            evalLoopClauseGate(sg.gate, {
              members,
              active: activeIndices,
              casterIdx: si,
              rush,
              activeCount: activeIndices.length,
              fohActive,
              overhealActive: fohActive,
              wasCharged: Boolean(beatCasterCharged[bi]?.[si]),
              wasStealth: wasStealthAtCast,
              stunnedEnemies,
            });
          if (!sgGateOk) continue;
          const sTgts = resolveLoopTargets(sg.target, si, members, dummyPos, activeIndices, { stealth: stealthFlags });
          for (const ti of sTgts) grantSteadyStealth(ti, sg.durationCt || 40);
        }
        if (isRecordPass) {
          beatStealthAtAction[bi][si] = [...stealthFlags];
        }

        // Grant new exCostReduce buffs AFTER cast (so self "next EX" never applies to this same cast)
        if (sk.cardKey === NEW_YEAR_KOUREI && sk.skill.startsWith('EX2') && ctx.newYearLevels[si] >= 80) {
          costBuffs[si].push({ kind: 'exFlatReduce', value: sk.skill === 'EX2+' ? 50 : 30,
            fromOtherAlly: false, remainingCt: null, usesLeft: 1 });
        }
        for (const er of sk.loop.exCostReduce || []) {
          if (er.kind === 'ex2_per_ex1_use') continue;
          const scope = er.target?.scope || '';
          if (scope === 'backmost' || scope === 'front_2' || scope === 'front_3' || scope === 'front_nth') {
            if (isRecordPass) {
              positionCostCaveatsSet.add(`${m.char} ${act.action}（位置相关减费：${er.raw || scope}）`);
            }
            continue;
          }
          const slotInit = initCounters?.[si] || null;
          const steadySkillUseCount = act.action.startsWith('EX1')
            ? Math.max(4, (slotInit?.priorEx1 || 0) + 4)
            : Math.max(4, (slotInit?.priorEx2 || 0) + 4);
          const val = evalExCostReduceEntry(er, {
            members,
            active: activeIndices,
            casterIdx: si,
            rush,
            activeCount: activeIndices.length,
            fohActive,
            overhealActive: fohActive,
            enemyCount: raidEnemies,
            flameActive: ctx?.openingFlame,
            skillUseCount: steadySkillUseCount,
            wasCharged: Boolean(beatCasterCharged[bi]?.[si]),
            wasStealth: wasStealthAtCast,
            stunnedEnemies,
            bellLv: slotInit?.kind === 'bell_lv' ? slotInit.value : (m.starAbility?.startBellLv ?? 0),
          });
          if (val <= 0) continue;
          if (er.gate?.stealth && String(er.raw || '').includes('ステルス状態を解除')) {
            stealthRemainingCt[si] = 0;
            stealthFlags[si] = false;
          }
          const tgts = resolveLoopTargets(er.target, si, members, dummyPos, activeIndices);
          for (const ti of tgts) {
            costBuffs[ti].push({
              kind: er.unit === 'flat' ? 'exFlatReduce' : 'exPctReduce',
              value: val,
              fromOtherAlly: ti !== si,
              remainingCt: er.durationCt > 0 ? er.durationCt : null,
              usesLeft: er.uses || 1,
            });
          }
        }
      }
    }
  }
  return { beatCostBuffs, beatStealthAtAction, positionCostCaveats: [...positionCostCaveatsSet] };
}

/**
 * Pure, testable steady-to-timeline sync planner.
 * - Expands ALL multi-action slots across the entire `targetSteps` window (no steps*2+4 truncation).
 * - Preserves non-action manual stepOverrides (returnCt, leader, stunBreak, sister triggers).
 * - Runs a final full-grid verification pass so partial/incomplete syncs are never reported as complete.
 */
export function buildSteadySyncPlan(dbIndex, team, loopConfig, damageEval = null, raidConfig = null, opts = {}) {
  const steady = (loopConfig && loopConfig.steady) || {};
  const timelineCfg = (loopConfig && loopConfig.timeline) || {};
  const ctInt = Math.max(1, Number(steady.ctInterval) || 1);
  const totalSteps = Math.max(5, Math.min(80, Math.floor(Number(opts.targetSteps ?? timelineCfg.steps) || 16)));
  const preserveManualOverrides = opts.preserveManualOverrides !== false;
  const preserveExistingOutsideRange = opts.preserveExistingOutsideRange !== false;
  const rawAppendAfter = Math.max(0, Math.floor(Number(opts.appendAfterStep) || 0));
  const appendAfterStep = rawAppendAfter > 0 && rawAppendAfter < totalSteps ? rawAppendAfter : 0;
  const effectiveFromStep = appendAfterStep > 0 ? appendAfterStep + 1 : 1;
  const existingOverrides = opts.existingOverrides ?? timelineCfg.stepOverrides ?? {};

  const validSlots = (team?.members || []).map((m) => Boolean(m?.char && m?.face));
  const rawBeats = Array.isArray(steady.beats) ? steady.beats : [];
  const normalizedBeats = rawBeats.map((b, bi) => ({
    index: bi,
    name: b?.name || `拍 ${bi + 1}`,
    actions: (b?.actions || []).filter((a) => validSlots[a.slotIdx] && a.action && a.action !== '不行动'),
  }));
  const activeBeats = normalizedBeats.filter((b) => b.actions.length > 0);
  const emptyBeatCount = normalizedBeats.length - activeBeats.length;

  if (activeBeats.length === 0) {
    return {
      ok: false,
      complete: false,
      reason: 'empty',
      coveredSteps: totalSteps,
      writeFromStep: effectiveFromStep,
      writeToStep: totalSteps,
      activeBeatCount: 0,
      emptyBeatCount,
      expandedActionCount: 0,
      remainingMismatches: [],
      nextDefaultActions: [...(timelineCfg.defaultActions || ['普攻', '普攻', '普攻', '普攻', '普攻'])],
      nextInitPositions: [...(timelineCfg.initPositions || ['', '', '', '', ''])],
      nextCtMode: steady.ctMode || timelineCfg.ctMode || 'max',
      nextStepOverrides: existingOverrides,
      preservedManual: { returnCtCount: 0, leaderCount: 0, stunBreakCount: 0, sisterTrigCount: 0, totalFields: 0 },
      preservedOutOfRange: { stepCount: 0, actionCount: 0, steps: [] },
      preservedPrefix: { stepCount: 0, actionCount: 0, steps: [] },
      conflicts: {
        replacedActionCount: 0,
        replacedActions: [],
        initPosChanged: false,
        defaultActChanged: false,
        ctModeChanged: false,
        hasAnyUserOverwrite: false,
        details: [],
      },
      previewTimeline: null,
    };
  }

  const steadyDefActs = ['普攻', '普攻', '普攻', '普攻', '普攻'];
  const steadyInitPos = ['', '', '', '', ''];
  const slotActionSeq = [[], [], [], [], []];
  activeBeats.forEach((b, bi) => {
    for (const a of b.actions) {
      slotActionSeq[a.slotIdx].push(a.action);
      if (steadyInitPos[a.slotIdx] === '') steadyInitPos[a.slotIdx] = bi * ctInt;
    }
  });

  let hasMultiActionSlot = false;
  for (let si = 0; si < 5; si++) {
    const seq = slotActionSeq[si];
    if (seq.length === 0) continue;
    const freq = new Map();
    for (const act of seq) freq.set(act, (freq.get(act) || 0) + 1);
    let bestAct = seq[0];
    let bestCnt = 0;
    for (const [act, cnt] of freq.entries()) {
      if (cnt > bestCnt) {
        bestAct = act;
        bestCnt = cnt;
      }
    }
    steadyDefActs[si] = bestAct;
    if (freq.size > 1) hasMultiActionSlot = true;
  }

  const prevInit = Array.isArray(timelineCfg.initPositions) ? timelineCfg.initPositions : ['', '', '', '', ''];
  const prevDefs = Array.isArray(timelineCfg.defaultActions) ? timelineCfg.defaultActions : ['普攻', '普攻', '普攻', '普攻', '普攻'];
  const isAppendMode = appendAfterStep > 0;
  const defActs = isAppendMode
    ? [0, 1, 2, 3, 4].map((si) => prevDefs[si] || steadyDefActs[si] || '普攻')
    : steadyDefActs;
  const initPos = isAppendMode
    ? [0, 1, 2, 3, 4].map((si) => (prevInit[si] !== '' && prevInit[si] != null ? prevInit[si] : steadyInitPos[si]))
    : steadyInitPos;
  const nextCtMode = isAppendMode ? timelineCfg.ctMode || steady.ctMode || 'max' : steady.ctMode || timelineCfg.ctMode || 'max';
  const needActionExpansion = hasMultiActionSlot || (isAppendMode && [0, 1, 2, 3, 4].some((si) => slotActionSeq[si].length > 0));

  // Split existing stepOverrides by write range [effectiveFromStep, totalSteps]:
  // - Outside range (> totalSteps): keep entire record untouched (including actions) when preserveExistingOutsideRange
  // - Prefix (< effectiveFromStep, append mode): keep entire record untouched (preserving user post-sync edits)
  // - Inside write range: strip actions for clean regeneration, preserve non-action manual fields
  const baseOverrides = {};
  let returnCtCount = 0;
  let leaderCount = 0;
  let stunBreakCount = 0;
  let sisterTrigCount = 0;
  const inRangeOldActions = [];
  const preservedOutOfRangeSteps = [];
  let preservedOutOfRangeActionCount = 0;
  const preservedPrefixSteps = [];
  let preservedPrefixActionCount = 0;

  for (const [stepKey, ovr] of Object.entries(existingOverrides || {})) {
    if (!ovr || typeof ovr !== 'object') continue;
    const stepNum = Number(stepKey);
    const isValidStepNum = Number.isInteger(stepNum) && stepNum >= 1;
    const isAfterRange = isValidStepNum && stepNum > totalSteps;
    const isBeforeRange = isValidStepNum && stepNum < effectiveFromStep;

    if (isBeforeRange || (isAfterRange && preserveExistingOutsideRange)) {
      baseOverrides[stepKey] = JSON.parse(JSON.stringify(ovr));
      const keptActCount = ovr.actions && typeof ovr.actions === 'object' ? Object.keys(ovr.actions).length : 0;
      if (isAfterRange && keptActCount > 0) {
        preservedOutOfRangeSteps.push(stepNum);
        preservedOutOfRangeActionCount += keptActCount;
      } else if (isBeforeRange && keptActCount > 0) {
        preservedPrefixSteps.push(stepNum);
        preservedPrefixActionCount += keptActCount;
      }
      if (preserveManualOverrides) {
        if (ovr.returnCt && typeof ovr.returnCt === 'object') returnCtCount += Object.keys(ovr.returnCt).length;
        if (ovr.leader !== undefined && ovr.leader !== null && ovr.leader !== '') leaderCount += 1;
        if (ovr.stunBreak && typeof ovr.stunBreak === 'object') stunBreakCount += Object.keys(ovr.stunBreak).length;
        if (ovr.sister1Trigger !== undefined && ovr.sister1Trigger !== null && ovr.sister1Trigger !== '') sisterTrigCount += 1;
        if (ovr.sister2Trigger !== undefined && ovr.sister2Trigger !== null && ovr.sister2Trigger !== '') sisterTrigCount += 1;
      }
      continue;
    }

    if (ovr.actions && typeof ovr.actions === 'object') {
      for (const [slotKey, oldAction] of Object.entries(ovr.actions)) {
        const si = Number(slotKey);
        if (Number.isInteger(si) && si >= 0 && si < 5 && oldAction) {
          inRangeOldActions.push({ step: stepNum, slotIdx: si, oldAction });
        }
      }
    }
    if (!preserveManualOverrides) continue;
    const kept = {};
    let hasKept = false;
    for (const [k, v] of Object.entries(ovr)) {
      if (k === 'actions') continue;
      if (v === undefined || v === null || v === '') continue;
      if (typeof v === 'object' && Object.keys(v).length === 0) continue;
      kept[k] = typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
      hasKept = true;
      if (k === 'returnCt') returnCtCount += Object.keys(v).length;
      else if (k === 'leader') leaderCount += 1;
      else if (k === 'stunBreak') stunBreakCount += Object.keys(v).length;
      else if (k === 'sister1Trigger' || k === 'sister2Trigger') sisterTrigCount += 1;
    }
    if (hasKept) baseOverrides[stepKey] = kept;
  }
  preservedOutOfRangeSteps.sort((a, b) => a - b);
  preservedPrefixSteps.sort((a, b) => a - b);

  const nextStepOverrides = JSON.parse(JSON.stringify(baseOverrides));
  const candidateLoopCfg = {
    ...loopConfig,
    timeline: {
      ...timelineCfg,
      steps: totalSteps,
      defaultActions: defActs,
      initPositions: initPos,
      stepOverrides: nextStepOverrides,
      ctMode: nextCtMode,
    },
  };

  const setStepSlotAction = (stepNum, si, act) => {
    const sk = String(stepNum);
    if (act === defActs[si]) {
      if (nextStepOverrides[sk]?.actions) {
        delete nextStepOverrides[sk].actions[si];
        if (Object.keys(nextStepOverrides[sk].actions).length === 0) delete nextStepOverrides[sk].actions;
        if (Object.keys(nextStepOverrides[sk]).length === 0) delete nextStepOverrides[sk];
      }
      return;
    }
    if (!nextStepOverrides[sk]) nextStepOverrides[sk] = {};
    if (!nextStepOverrides[sk].actions) nextStepOverrides[sk].actions = {};
    nextStepOverrides[sk].actions[si] = act;
  };

  const collectMismatches = (tl) => {
    const occBySlot = [0, 0, 0, 0, 0];
    const mismatches = [];
    for (const st of tl?.steps || []) {
      for (const a of st.actions || []) {
        const si = a.slotIdx;
        const seq = slotActionSeq[si];
        if (!seq || seq.length === 0) continue;
        const expectedAct = seq[occBySlot[si] % seq.length];
        occBySlot[si] += 1;
        if (st.step < effectiveFromStep || st.step > totalSteps) continue;
        if (seq.length <= 1 && expectedAct === defActs[si]) continue;
        if (a.planned !== expectedAct) {
          mismatches.push({ step: st.step, slotIdx: si, char: a.char, planned: a.planned, expected: expectedAct });
        }
      }
    }
    return mismatches;
  };

  const pruneStaleActions = (tl) => {
    const arrivedByStep = new Map();
    for (const st of tl?.steps || []) {
      arrivedByStep.set(String(st.step), new Set((st.actions || []).map((a) => a.slotIdx)));
    }
    for (const [sk, ovr] of Object.entries(nextStepOverrides)) {
      const stepNum = Number(sk);
      if (!Number.isInteger(stepNum) || stepNum < effectiveFromStep || stepNum > totalSteps) continue;
      if (!ovr?.actions) continue;
      const arrived = arrivedByStep.get(sk);
      for (const slotKey of Object.keys(ovr.actions)) {
        const si = Number(slotKey);
        if (!arrived || !arrived.has(si) || ovr.actions[slotKey] === defActs[si]) {
          delete ovr.actions[slotKey];
        }
      }
      if (Object.keys(ovr.actions).length === 0) delete ovr.actions;
      if (Object.keys(ovr).length === 0) delete nextStepOverrides[sk];
    }
  };

  let finalTl = simulateTimeline(dbIndex, team, candidateLoopCfg, damageEval, raidConfig);
  if (needActionExpansion) {
    const seenHashes = new Set();
    let stepByStepMode = false;
    const maxPasses = Math.max(totalSteps * 3 + 12, 120);
    for (let pass = 0; pass < maxPasses; pass++) {
      const mismatches = collectMismatches(finalTl);
      if (mismatches.length === 0) break;
      const stateHash = JSON.stringify(
        Object.entries(nextStepOverrides)
          .filter(([k, v]) => {
            const sn = Number(k);
            return Number.isInteger(sn) && sn >= effectiveFromStep && sn <= totalSteps && v?.actions;
          })
          .map(([k, v]) => [k, v.actions])
      );
      if (seenHashes.has(stateHash) || pass >= 4) {
        stepByStepMode = true;
      }
      seenHashes.add(stateHash);

      if (stepByStepMode) {
        // Lock prefix step-by-step: fix ALL mismatched slots on the earliest mismatched step in one shot
        const earliestStep = mismatches[0].step;
        for (const mm of mismatches) {
          if (mm.step !== earliestStep) break;
          setStepSlotAction(mm.step, mm.slotIdx, mm.expected);
        }
      } else {
        // Fast batch pass: apply all currently observed mismatches at once (converges in 1-2 passes for fixed-CT cycles)
        for (const mm of mismatches) {
          setStepSlotAction(mm.step, mm.slotIdx, mm.expected);
        }
      }
      finalTl = simulateTimeline(dbIndex, team, candidateLoopCfg, damageEval, raidConfig);
      pruneStaleActions(finalTl);
    }
    // Always re-simulate once after final prune for clean verification
    finalTl = simulateTimeline(dbIndex, team, candidateLoopCfg, damageEval, raidConfig);
  }

  const remainingMismatches = needActionExpansion ? collectMismatches(finalTl) : [];
  let expandedActionCount = 0;
  for (const [sk, ovr] of Object.entries(nextStepOverrides)) {
    const sn = Number(sk);
    if (Number.isInteger(sn) && sn >= 1 && sn <= totalSteps) {
      expandedActionCount += Object.keys(ovr?.actions || {}).length;
    }
  }

  // Compute precise per-step action conflicts within [effectiveFromStep, totalSteps]
  const replacedActions = [];
  for (const oldEntry of inRangeOldActions) {
    const sk = String(oldEntry.step);
    const newAction = nextStepOverrides[sk]?.actions?.[oldEntry.slotIdx] ?? defActs[oldEntry.slotIdx];
    if (newAction !== oldEntry.oldAction) {
      replacedActions.push({
        step: oldEntry.step,
        slotIdx: oldEntry.slotIdx,
        char: team?.members?.[oldEntry.slotIdx]?.char || `位置${oldEntry.slotIdx + 1}`,
        oldAction: oldEntry.oldAction,
        newAction,
      });
    }
  }
  replacedActions.sort((a, b) => a.step - b.step || a.slotIdx - b.slotIdx);
  const replacedActionCount = replacedActions.length;

  const conflictDetails = [];
  const initPosChanged = !isAppendMode && prevInit.some((v, idx) => String(v ?? '') !== '' && String(v ?? '') !== String(initPos[idx] ?? ''));
  const defaultActChanged = !isAppendMode && validSlots.some((ok, idx) => ok && prevDefs[idx] && prevDefs[idx] !== defActs[idx]);
  const ctModeChanged = !isAppendMode && Boolean(timelineCfg.ctMode && timelineCfg.ctMode !== nextCtMode);
  if (replacedActionCount > 0) {
    const previewItems = replacedActions
      .slice(0, 6)
      .map((it) => `第 #${it.step} 步 ${it.char}：${it.oldAction} → ${it.newAction}`);
    const moreSuffix = replacedActionCount > 6 ? ` 等共 ${replacedActionCount} 条` : '';
    conflictDetails.push(`将替换第 ${effectiveFromStep}~${totalSteps} 步内 ${replacedActionCount} 条手动动作：${previewItems.join('；')}${moreSuffix}`);
  }
  if (initPosChanged) conflictDetails.push('将更新已手填的起跑初位');
  if (defaultActChanged) conflictDetails.push('将更新默认施放动作');
  if (ctModeChanged) conflictDetails.push(`将切换 CT 口径（${timelineCfg.ctMode} → ${nextCtMode}）`);

  const preservedTotal = returnCtCount + leaderCount + stunBreakCount + sisterTrigCount;
  return {
    ok: true,
    complete: remainingMismatches.length === 0,
    remainingMismatches,
    coveredSteps: totalSteps,
    writeFromStep: effectiveFromStep,
    writeToStep: totalSteps,
    activeBeatCount: activeBeats.length,
    emptyBeatCount,
    expandedActionCount,
    slotActionSeq,
    activeBeats,
    nextDefaultActions: defActs,
    nextInitPositions: initPos,
    nextCtMode,
    nextStepOverrides,
    preservedManual: {
      returnCtCount,
      leaderCount,
      stunBreakCount,
      sisterTrigCount,
      totalFields: preservedTotal,
    },
    preservedOutOfRange: {
      stepCount: preservedOutOfRangeSteps.length,
      actionCount: preservedOutOfRangeActionCount,
      steps: preservedOutOfRangeSteps,
    },
    preservedPrefix: {
      stepCount: preservedPrefixSteps.length,
      actionCount: preservedPrefixActionCount,
      steps: preservedPrefixSteps,
    },
    conflicts: {
      replacedActionCount,
      replacedActions,
      initPosChanged,
      defaultActChanged,
      ctModeChanged,
      hasAnyUserOverwrite: replacedActionCount > 0 || initPosChanged,
      details: conflictDetails,
    },
    previewTimeline: finalTl,
  };
}

function simulateSteadyEnemyStatusByBeat(beats, members, dbIndex, ctInterval, raidEnemies, priorEx1BySlot = null) {
  const apps = { 萎縮: [], 混乱: [], 百合: [], 融解: [], 魔障: [], 帯電: [], ATKダウン: [] };
  const numBeats = Math.max(1, beats.length);
  const cycleCt = Math.max(1, numBeats * Math.max(1, ctInterval));
  // Warm up enough cycles to cover max enemy-status duration (50CT+) so steady counts converge across wrap-around
  const warmupCycles = Math.min(60, Math.ceil(120 / cycleCt) + 1);
  const totalPasses = warmupCycles + 1;
  const beatStatusAfter = beats.map(() => [null, null, null, null, null]);
  const ex1Uses = [0, 1, 2, 3, 4].map((i) => Number(priorEx1BySlot?.[i] || 0));

  const countKey = (k) => {
    const arr = apps[k];
    if (!arr || arr.length === 0) return 0;
    let sum = 0;
    for (const item of arr) {
      if (item.remainingCt > 0) sum += item.enemiesAdded;
    }
    return Math.min(raidEnemies, sum);
  };

  for (let pass = 0; pass < totalPasses; pass++) {
    for (let bi = 0; bi < beats.length; bi++) {
      if (!(pass === 0 && bi === 0)) {
        for (const k of Object.keys(apps)) {
          apps[k] = apps[k]
            .map((it) => ({ ...it, remainingCt: it.remainingCt - ctInterval }))
            .filter((it) => it.remainingCt > 0);
        }
      }
      const beat = beats[bi];
      for (const act of beat.actions) {
        if (act.action === '普攻' || act.action === '蓄力' || act.action === 'Unison') continue;
        const m = members[act.slotIdx];
        if (!m?.valid) continue;
        const sk = dbIndex.skillByKey.get(`${m.cardKey}|${act.action}`);
        if (!sk) continue;
        if (act.action.startsWith('EX1')) ex1Uses[act.slotIdx] += 1;
        for (const g of collectSkillEnemyStatusGrants(sk, raidEnemies, { selfEx1Uses: ex1Uses[act.slotIdx] })) {
          if (!apps[g.key]) apps[g.key] = [];
          apps[g.key].push({ enemiesAdded: g.enemiesAdded, remainingCt: g.durationCt });
        }
        if (pass === totalPasses - 1) {
          beatStatusAfter[bi][act.slotIdx] = {
            萎縮: countKey('萎縮'),
            混乱: countKey('混乱'),
            百合: countKey('百合'),
            融解: countKey('融解'),
            魔障: countKey('魔障'),
            帯電: countKey('帯電'),
            ATKダウン: countKey('ATKダウン'),
          };
        }
      }
    }
  }
  return beatStatusAfter;
}

function checkSteadySisterTriggerable(sSpec, beats, members, dbIndex, steadyCtx = null) {
  const validIndices = members.map((m, i) => (m.valid ? i : -1)).filter((i) => i >= 0);
  const rightmostIdx = validIndices.length > 0 ? validIndices[validIndices.length - 1] : 4;
  let matchingBeats = 0;

  const initCounters = steadyCtx?.initCounters || null;
  const fallbackChargeSim =
    steadyCtx?.beatCasterCharged && steadyCtx?.beatStartCharged && steadyCtx?.beatChargeGranted
      ? null
      : simulateSteadyChargedByBeat(beats, members, dbIndex, steadyCtx);
  const beatCasterCharged = steadyCtx?.beatCasterCharged || fallbackChargeSim.beatCasterCharged;
  const beatStartCharged = steadyCtx?.beatStartCharged || fallbackChargeSim.beatStartCharged;
  const beatChargeGranted = steadyCtx?.beatChargeGranted || fallbackChargeSim.beatChargeGranted;

  for (let bi = 0; bi < beats.length; bi++) {
    const beat = beats[bi];
    const activeIndices = beat.actions.map((a) => a.slotIdx);
    const isUnison = activeIndices.length >= 2;
    const isAllCharge = activeIndices.length > 0 && beat.actions.every((a) => a.action === '蓄力');
    const isUnisonCmdBeat = activeIndices.length > 0 && beat.actions.some((a) => a.action === 'Unison');
    const skillsInBeat = isUnisonCmdBeat
      ? []
      : beat.actions
          .filter((a) => a.action !== '普攻' && a.action !== '蓄力' && a.action !== 'Unison')
          .map((a) => ({ slotIdx: a.slotIdx, act: a.action, sk: dbIndex.skillByKey.get(`${members[a.slotIdx].cardKey}|${a.action}`) }))
          .filter((x) => x.sk);

    const buildBeatSkillCtx = (x) => {
      const slotInit = initCounters?.[x.slotIdx] || null;
      return {
        members,
        active: activeIndices,
        casterIdx: x.slotIdx,
        rush: steadyCtx?.rush ?? 100,
        wasCharged: Boolean(beatCasterCharged[bi]?.[x.slotIdx]),
        fohActive: steadyCtx?.fohActive !== false,
        overhealActive: steadyCtx?.fohActive !== false,
        unisonCount: activeIndices.length,
        unisonDistinctMainAttrs: new Set(activeIndices.map((ai) => members[ai]?.attribute).filter(Boolean)).size,
        sashaMochi: slotInit?.kind === 'sasha_mochi' ? slotInit.value : 0,
        reincarnationLv: slotInit?.kind === 'reincarnation_lv' ? slotInit.value : 0,
        burstLv: slotInit?.kind === 'burst_lv' ? slotInit.value : 0,
        bellLv: slotInit?.kind === 'bell_lv' ? slotInit.value : 0,
        delusionLv: slotInit?.kind === 'delusion_lv' ? slotInit.value : 0,
        cravingLv: slotInit?.kind === 'craving_lv' ? slotInit.value : 0,
        selfEx1Uses: slotInit?.priorEx1 ?? 0,
        targetNotes: steadyCtx?.targetNotes ?? null,
      };
    };

    let ok = false;
    switch (sSpec.triggerKind) {
      case 'unison_arrive':
      case 'trisha_pull':
        ok = isUnison && !isAllCharge && !isUnisonCmdBeat;
        break;
      case 'unison_command':
        ok = isUnisonCmdBeat;
        break;
      case 'unison_after':
        ok = isUnison && !isAllCharge && !isUnisonCmdBeat && (!sSpec.triggerCond?.rightmostInUnison || activeIndices.includes(rightmostIdx));
        break;
      case 'ex2_used':
        ok = skillsInBeat.some((x) => x.act.startsWith('EX2'));
        break;
      case 'ex1_used':
        ok = skillsInBeat.some((x) => x.act.startsWith('EX1'));
        break;
      case 'heal_ex_used':
        ok = skillsInBeat.some((x) => isHealSkill(x.sk));
        break;
      case 'debuff_applied':
        ok = skillsInBeat.some((x) => isDebuffSkill(x.sk, buildBeatSkillCtx(x)));
        break;
      case 'debuff_or_ailment_applied':
        ok = skillsInBeat.some((x) => {
          const ctx = buildBeatSkillCtx(x);
          return isDebuffSkill(x.sk, ctx) || isAilmentSkill(x.sk, ctx);
        });
        break;
      case 'knockback_ex':
        ok = skillsInBeat.some((x) => isKnockbackSkill(x.sk));
        break;
      case 'atk_buff_ex_used':
        ok = skillsInBeat.some((x) => isAtkBuffSkill(x.sk));
        break;
      case 'burn_applied':
        ok = skillsInBeat.some((x) => isBurnSkill(x.sk));
        break;
      case 'ailment_applied':
        ok = skillsInBeat.some((x) => isAilmentSkill(x.sk, buildBeatSkillCtx(x)));
        break;
      case 'any_ex_used':
        ok = skillsInBeat.some((x) => !sSpec.triggerCond || memberMatchesCondition(members[x.slotIdx], sSpec.triggerCond));
        break;
      case 'crit_attack':
      case 'any_ally_arrive':
      case 'any_ally_action_end':
      case 'rush_30':
      case 'ex_cross_300_up':
      case 'ex_cross_300_down':
        ok = beat.actions.length > 0 && !isAllCharge && !isUnisonCmdBeat;
        break;
      case 'state_transition':
        ok = members.some((m) => m?.valid && m.uniqueState);
        break;
      case 'enemy_stunned':
        ok = skillsInBeat.length > 0;
        break;
      case 'charge_gained':
        ok = Boolean(beatChargeGranted[bi]);
        break;
      case 'charged_arrive':
        ok = activeIndices.some((si) => Boolean(beatStartCharged[bi]?.[si] || beatCasterCharged[bi]?.[si]));
        break;
      default:
        ok = false; // manual_only (enemy hit / rumble / ally stun)
    }
    if (ok) matchingBeats++;
  }
  return matchingBeats;
}

export function analyzeSteadyLoop(dbIndex, team, loopConfig, damageEval = null, raidConfig = null) {
  const sisterProfile = extractSisterLoopProfile(team, dbIndex);
  const members = buildLoopMembers(dbIndex, team, loopConfig, damageEval, sisterProfile);
  const steady = (loopConfig && loopConfig.steady) || {};
  const timeStopReady = Boolean(loopConfig && loopConfig.timeStopReady);

  const ctMode = steady.ctMode || 'max';
  const ctInterval = Math.max(1, Number(steady.ctInterval) || 1);
  const globalCtShorten = Number(steady.globalCtShortenPct) || 0;
  const globalSkillExUp = Number(steady.globalSkillExUp) || 0;
  const sisterActiveMode = steady.sisterActiveMode || 'auto'; // 'auto' | 'every_cycle' | 'off'
  const sisterSlotOverrides = Array.isArray(steady.sisterSlotOverrides) ? steady.sisterSlotOverrides : [];
  const sisterCycleExManual = Number(steady.sisterCycleEx) || 0;

  const rawBeats =
    Array.isArray(steady.beats) && steady.beats.length > 0
      ? steady.beats
      : [
          {
            name: '拍 A (左2人)',
            actions: [
              { slotIdx: 0, action: 'EX1' },
              { slotIdx: 1, action: 'EX1' },
            ],
          },
          {
            name: '拍 B (右3人)',
            actions: [
              { slotIdx: 2, action: 'EX2' },
              { slotIdx: 3, action: 'EX1' },
              { slotIdx: 4, action: '普攻' },
            ],
          },
        ];

  const beats = rawBeats.map((b, bi) => ({
    index: bi,
    name: b.name || `拍 ${bi + 1}`,
    actions: (b.actions || []).filter((a) => members[a.slotIdx]?.valid && a.action && a.action !== '不行动'),
  }));

  const numBeats = Math.max(1, beats.length);
  const cycleCt = numBeats * ctInterval;
  const totalActionsInCycle = beats.reduce((acc, b) => acc + b.actions.length, 0);
  const unisonBeatsCount = beats.filter(
    (b) => b.actions.length >= 2 && !b.actions.every((a) => a.action === '蓄力') && !b.actions.some((a) => a.action === 'Unison')
  ).length;
  const steadyRush = Number(steady.steadyRush ?? 100);
  const fohActive = steady.fohActive !== false;
  const raidEnemies = Math.max(1, Math.min(5, Number(raidConfig?.enemies) || 5));
  const rawSteadyStunned =
    steady.stunnedEnemies !== undefined && steady.stunnedEnemies !== '' && steady.stunnedEnemies !== null
      ? Number(steady.stunnedEnemies)
      : raidEnemies;
  const stunnedEnemies = Math.max(0, Math.min(raidEnemies, Math.floor(rawSteadyStunned)));

  // Accurate empirical Sister gauge gain per cycle:
  // Each non-charge action triggers normal attack (+15.5); each EX skill cast adds another +15.5; each unison adds +4.5
  let cycleSisterChargePts = 0;

  const validIndices = members.map((m, i) => (m.valid ? i : -1)).filter((i) => i >= 0);
  // Pre-apply steady-cycle EX sub-attribute grants (e.g. リィベル|書を照らす光 EX1 3x same-main-attr demon -> self subAttr)
  // so steady CT/notes-advance target resolution (includeSelfSubAttr) matches live timeline behavior.
  for (const b of beats) {
    for (const a of b.actions || []) {
      const m = members[a.slotIdx];
      if (!m?.valid || a.action === '普攻' || a.action === '蓄力' || a.action === 'Unison') continue;
      const sk = dbIndex.skillByKey.get(`${m.cardKey}|${a.action}`);
      if (!sk) continue;
      const subGrants = parseSubAttrGrants(sk);
      if (subGrants.length > 0) {
        const subTargets = resolveSubAttrGrantTargets(subGrants, a.slotIdx, members, true);
        for (const stg of subTargets) {
          if (stg.slotIdx >= 0 && stg.slotIdx < 5 && ATTRIBUTES.includes(stg.attr) && !members[stg.slotIdx].subAttr) {
            members[stg.slotIdx].subAttr = stg.attr;
          }
        }
      } else if (sk.subAttrSelf && ATTRIBUTES.includes(sk.subAttrSelf) && !members[a.slotIdx].subAttr) {
        members[a.slotIdx].subAttr = sk.subAttrSelf;
      }
    }
  }
  const distinctMainAttrs = new Set(validIndices.map((i) => members[i].attribute).filter(Boolean)).size;
  const baseAttrSet = new Set();
  for (const i of validIndices) {
    if (members[i].attribute) baseAttrSet.add(members[i].attribute);
    if (members[i].subAttr) baseAttrSet.add(members[i].subAttr);
  }
  const accAttrBonusSteady = countAccessoryAttrBonus(members).count;
  let skillAttrBonusSteady = 0;
  if (distinctMainAttrs >= 3) {
    const seenAttrSk = new Set();
    for (const b of beats) {
      for (const a of b.actions || []) {
        const m = members[a.slotIdx];
        if (!m?.valid || a.action === '普攻' || a.action === '蓄力' || a.action === 'Unison') continue;
        const sk = dbIndex.skillByKey.get(`${m.cardKey}|${a.action}`);
        if (!sk || seenAttrSk.has(sk.key)) continue;
        if (sk.attrCountValue > 0) {
          seenAttrSk.add(sk.key);
          skillAttrBonusSteady += sk.attrCountValue;
        } else if (sk.fullText && (sk.fullText.includes('属性カウント+1') || sk.fullText.includes('属性カウントを1増加'))) {
          seenAttrSk.add(sk.key);
          skillAttrBonusSteady += 1;
        }
      }
    }
  }
  const distinctAttrCount = Math.min(6, baseAttrSet.size + accAttrBonusSteady + skillAttrBonusSteady);
  const tlInitStar = loopConfig?.timeline?.initStarMarkLv ?? 'auto';
  const tlInitHd = loopConfig?.timeline?.initHealDrive ?? 'auto';
  const hasStarMarkMember = members.some((m) => m.valid && m.uniqueState?.onEnterEffects.some((e) => e.kind === 'enter_star_mark'));
  const steadyStarMarkLv = !hasStarMarkMember
    ? 0
    : tlInitStar === '0' || tlInitStar === '1'
    ? Number(tlInitStar)
    : tlInitStar === '4' || tlInitStar === '6'
    ? Number(tlInitStar)
    : 4;

  // Heal Drive (ヒールドライブ, 15CT) is a timed on-enter effect: only treat as permanent in steady theory when
  // the user explicitly selects 'always'. Timed modes ('auto'/'on') expire in long timelines and are tracked by live verification.
  const hasHealDriveMember = members.some((m) => m.valid && m.uniqueState?.onEnterEffects.some((e) => e.kind === 'heal_drive'));
  const steadyHealDriveOn = hasHealDriveMember && tlInitHd === 'always';
  const hasTimedHealDrive = hasHealDriveMember && tlInitHd !== 'always' && tlInitHd !== 'off';

  const steadyChargeCtx = {
    rush: steadyRush,
    fohActive: fohActive || steadyHealDriveOn,
    overhealActive: fohActive || steadyHealDriveOn,
    healDriveActive: steadyHealDriveOn,
    distinctAttrCount,
  };
  const { beatCasterCharged, beatStartCharged, beatChargeGranted, positionChargeCaveats } = simulateSteadyChargedByBeat(
    beats,
    members,
    dbIndex,
    steadyChargeCtx
  );
  const steadyInitCounters = resolveSlotInitialCounters(members, loopConfig);
  // A theoretical repeating beat has no CT history of its own. Freeze only the
  // configured opening resources here; live verification still plays every cast.
  // Ink deploys before initial awakenings. The last awakened zone owner wins,
  // in the same slot order as triggerUniqueStateEnter in simulateTimeline.
  const startsAwake = (m) => m.startAwake || (m.uniqueState && m.initAwakeGauge >= m.uniqueState.maxGauge);
  const openingFlame = members.filter((m) => m.valid && startsAwake(m) &&
    (m.cardKey === FLAME_KOUREI || m.cardKey === NEW_YEAR_PATER)).at(-1)?.cardKey === FLAME_KOUREI;
  const newYearLevels = steadyInitCounters.map((counter, i) => {
    const m = members[i];
    if (openingFlame && m.cardKey === NEW_YEAR_PATER) return 0;
    if (!startsAwake(m) || m.initCounter != null) return counter.value;
    const bonus = counter.kind === 'renki' ? 30 : counter.kind === 'ink_lv' ? 20 : 0;
    return Math.min(100, counter.value + bonus);
  });
  const { beatCostBuffs, beatStealthAtAction, positionCostCaveats } = simulateSteadyExCostReduceByBeat(beats, members, dbIndex, ctInterval, {
    newYearLevels,
    openingFlame,
    rush: steadyRush,
    fohActive: fohActive || steadyHealDriveOn,
    raidEnemies,
    stunnedEnemies,
    beatCasterCharged,
    initCounters: steadyInitCounters.perSlot,
  });
  const beatEnemyStatusAfter = simulateSteadyEnemyStatusByBeat(
    beats,
    members,
    dbIndex,
    ctInterval,
    raidEnemies,
    steadyInitCounters.map((c) => c.priorEx1)
  );

  for (const beat of beats) {
    const isAllChg = beat.actions.length > 0 && beat.actions.every((a) => a.action === '蓄力');
    const isUniCmd = beat.actions.length > 0 && beat.actions.some((a) => a.action === 'Unison');
    if (isAllChg || isUniCmd) continue;
    for (const act of beat.actions) {
      if (act.action === '蓄力' || act.action === 'Unison') continue;
      cycleSisterChargePts += SISTER_CHARGE_NORMAL;
      if (act.action !== '普攻') cycleSisterChargePts += SISTER_CHARGE_EX;
    }
    if (beat.actions.length >= 2) cycleSisterChargePts += SISTER_CHARGE_UNISON;
  }

  // Evaluate Sister active trigger frequency per cycle
  const sisterSlotReports = [];
  let sisterAutoExGain = 0;
  let sisterAutoUnisonExPctEffective = 0;
  const memberSisterAdvance = [0, 0, 0, 0, 0];
  const sisterAutoCtShorten = [0, 0, 0, 0, 0];
  const sisterAutoExUp = [0, 0, 0, 0, 0];

  const steadySisterCtx = {
    rush: steadyRush,
    fohActive: fohActive || steadyHealDriveOn,
    overhealActive: fohActive || steadyHealDriveOn,
    healDriveActive: steadyHealDriveOn,
    distinctAttrCount,
    initCounters: steadyInitCounters,
    targetNotes: damageEval?.enemyNotes?.[damageEval.defaultTargetNum - 1] ?? damageEval?.targetNotes ?? null,
    beatCasterCharged,
    beatStartCharged,
    beatChargeGranted,
  };

  for (let si = 0; si < 2; si++) {
    const sSpec = sisterProfile.slots[si];
    if (!sSpec) {
      sisterSlotReports.push(null);
      continue;
    }
    const ovr = sisterSlotOverrides[si] || {};
    const enabled = ovr.enabled !== false && sisterActiveMode !== 'off';
    const matchingBeats = checkSteadySisterTriggerable(sSpec, beats, members, dbIndex, steadySisterCtx);
    const hasManualTrig = ovr.triggersPerCycle !== '' && ovr.triggersPerCycle != null && Number.isFinite(Number(ovr.triggersPerCycle));

    const maxGauge = sSpec.chargeSpeed.maxGauge || 200;
    const estFillsPerCycle =
      cycleSisterChargePts > 0
        ? Math.min(Math.max(1, matchingBeats), Math.round((cycleSisterChargePts / maxGauge) * 100) / 100)
        : 0;

    let triggersPerCycle = 0;
    let triggerNote = '';
    if (!enabled) {
      triggersPerCycle = 0;
      triggerNote = '已关闭主动技能';
    } else if (hasManualTrig) {
      triggersPerCycle = Math.max(0, Number(ovr.triggersPerCycle));
      triggerNote = `手填每周期 ${triggersPerCycle} 次`;
    } else if (sisterActiveMode === 'every_cycle') {
      triggersPerCycle = sSpec.triggerKind === 'manual_only' ? 0 : matchingBeats > 0 ? 1 : 0;
      triggerNote =
        triggersPerCycle > 0
          ? '按每周期触发 1 次计入'
          : sSpec.triggerKind === 'manual_only'
          ? '敌方/受击触发类（需手填次数）'
          : '本周期无满足条件的行动';
    } else {
      if (matchingBeats > 0) {
        triggersPerCycle = estFillsPerCycle;
        triggerNote = `槽上限 ${maxGauge}（每周期充能 +${Math.round(cycleSisterChargePts)}），约每 ${(1 / Math.max(0.05, triggersPerCycle)).toFixed(2)} 周期触发 1 次`;
      } else {
        triggersPerCycle = 0;
        triggerNote = sSpec.triggerKind === 'manual_only' ? '敌方/受击触发类（默认不计，可手填）' : '本周期无满足条件的行动';
      }
    }

    let slotExGain = 0;
    let slotAdvAvg = 0;
    let slotCtShortenDesc = '';

    if (triggersPerCycle > 0 && sSpec.hasActiveImpact) {
      for (const ef of sSpec.activeEffects) {
        if (ef.kind === 'ex_instant') {
          slotExGain += ef.value * triggersPerCycle;
          sisterAutoExGain += ef.value * triggersPerCycle;
        } else if (ef.kind === 'unison_ex_pct') {
          // Covers up to `triggersPerCycle` unison beats out of `unisonBeatsCount`
          const coverage = unisonBeatsCount > 0 ? Math.min(1, triggersPerCycle / unisonBeatsCount) : 0;
          sisterAutoUnisonExPctEffective += ef.value * coverage;
        } else if (ef.kind === 'ex_up') {
          const cov = Math.min(1, ((ef.durationCt || 3) / Math.max(1, cycleCt)) * triggersPerCycle);
          for (const ti of validIndices) {
            if (memberMatchesCondition(members[ti], ef.cond)) {
              sisterAutoExUp[ti] += ef.value * cov;
            }
          }
        } else if (ef.kind === 'ct_shorten') {
          const cov = ef.once ? Math.min(1, triggersPerCycle) : Math.min(1, ((ef.durationCt || 5) / Math.max(1, cycleCt)) * triggersPerCycle);
          if (ef.scope === 'backmost') {
            const slowest = [...validIndices].sort((a, b) => members[b].ctMax - members[a].ctMax)[0];
            if (slowest != null) sisterAutoCtShorten[slowest] += ef.pct * cov;
          } else {
            for (const ti of validIndices) {
              if (ef.scope === 'unison' || ef.scope === 'charged' || (ef.scope === 'all' && memberMatchesCondition(members[ti], ef.cond))) {
                sisterAutoCtShorten[ti] += ef.pct * cov;
              }
            }
          }
          slotCtShortenDesc = `${ef.pct}%×${Math.round(cov * 100)}%`;
        } else if (ef.kind === 'notes_advance') {
          const amt = ef.rush100Amount && steadyRush >= 100 ? ef.rush100Amount : ef.amount;
          const advPerCycle = amt * triggersPerCycle;
          if (ef.scope === 'backmost') {
            // Apply to the slowest valid member in cycle
            const slowest = [...validIndices].sort((a, b) => members[b].ctMax - members[a].ctMax)[0];
            if (slowest != null) {
              memberSisterAdvance[slowest] += advPerCycle;
              slotAdvAvg = advPerCycle;
            }
          } else {
            let hitCount = 0;
            for (const ti of validIndices) {
              if (memberMatchesCondition(members[ti], ef.cond)) {
                memberSisterAdvance[ti] += advPerCycle;
                hitCount++;
              }
            }
            if (hitCount > 0) slotAdvAvg = advPerCycle;
          }
        }
      }
    }

    sisterSlotReports.push({
      slotIndex: si,
      name: sSpec.name,
      chargeSpeed: sSpec.chargeSpeed,
      triggerLabel: sSpec.triggerLabel,
      triggerKind: sSpec.triggerKind,
      passiveTags: sSpec.passiveTags,
      activeTags: sSpec.activeTags,
      hasLoopImpact: sSpec.hasLoopImpact,
      enabled,
      matchingBeats,
      estFillsPerCycle,
      triggersPerCycle: Math.round(triggersPerCycle * 100) / 100,
      triggerNote,
      slotExGain: Math.round(slotExGain * 10) / 10,
      slotAdvAvg: Math.round(slotAdvAvg * 100) / 100,
      slotCtShortenDesc,
    });
  }

  const sisterUnisonExPct =
    steady.sisterUnisonExPct !== '' && steady.sisterUnisonExPct != null
      ? Number(steady.sisterUnisonExPct)
      : Math.round(sisterAutoUnisonExPctEffective * 10) / 10;

  // Pass 1: Aggregate steady-state buffs produced by skills within the repeating cycle
  const autoCtShorten = [...sisterAutoCtShorten];
  const autoCtDelay = [0, 0, 0, 0, 0];
  const autoExUpBuff = [...sisterAutoExUp];
  const autoCtFlatDelta = [0, 0, 0, 0, 0];
  for (let i = 0; i < 5; i++) {
    const m = members[i];
    if (!m.valid || !m.uniqueState || !(m.startAwake || (m.cardKey === NEW_YEAR_KOUREI && m.initAwakeGauge >= 3))) continue;
    for (const ef of m.uniqueState.whileActiveEffects) {
      if (ef.kind === 'self_ex_up') autoExUpBuff[i] += ef.value;
      else if (ef.kind === 'renki_ct' && newYearLevels[i] >= 25) autoCtShorten[i] += ef.pct;
      else if (ef.kind === 'self_ct_shorten') autoCtShorten[i] += ef.pct;
      else if (ef.kind === 'self_ct_delta') autoCtFlatDelta[i] += ef.delta;
    }
  }
  const steadyPriorEx1 = steadyInitCounters.map((c) => c.priorEx1);
  const steadyBlessings = resolvePermanentEx2Blessings(dbIndex, members, steadyPriorEx1);
  const autoSelfExFlatReduce = [0, 0, 0, 0, 0];
  const autoSelfExPctReduce = [0, 0, 0, 0, 0];
  const autoOtherExFlatReduce = [0, 0, 0, 0, 0];
  const autoOtherExPctReduce = [0, 0, 0, 0, 0];
  const autoEx2Blessing = [...steadyBlessings.perEx1];
  const autoEx2BlessingFloor = [...steadyBlessings.floor];
  const dummyPos = [1, 2, 3, 4, 5];
  const steadyEx1Count = [0, 0, 0, 0, 0];
  const steadyExCastCount = [0, 0, 0, 0, 0];

  for (let bi = 0; bi < beats.length; bi++) {
    const beat = beats[bi];
    const isUniCmdBeat = beat.actions.some((a) => a.action === 'Unison');
    if (isUniCmdBeat) continue;
    const activeIndices = beat.actions.map((a) => a.slotIdx);
    for (const act of beat.actions) {
      const m = members[act.slotIdx];
      if (!m || !m.valid) continue;
      if (act.action === '普攻' || act.action === '蓄力' || act.action === 'Unison') continue;
      const sk = dbIndex.skillByKey.get(`${m.cardKey}|${act.action}`);
      if (!sk || !sk.loop) continue;

      steadyExCastCount[act.slotIdx] += 1;
      if (act.action.startsWith('EX1')) steadyEx1Count[act.slotIdx] += 1;

      const steadyGateCtx = {
        members,
        active: activeIndices,
        rush: steadyRush,
        activeCount: activeIndices.length,
        fohActive: fohActive || steadyHealDriveOn,
        overhealActive: fohActive || steadyHealDriveOn,
        healDriveActive: steadyHealDriveOn,
        distinctAttrCount,
        wasCharged: Boolean(beatCasterCharged[bi]?.[act.slotIdx]),
        wasAwake: Boolean(m.startAwake || m.uniqueState),
      };
      for (const cm of sk.loop.ctMods) {
        if (cm.gate && !evalLoopClauseGate(cm.gate, steadyGateCtx)) continue;
        const basePct = cm.perDistinctMainAttr ? cm.perDistinctMainAttr * distinctMainAttrs : cm.pct;
        if (!basePct && !cm.condBonus) continue;
        const tgts = resolveLoopTargets(cm.target, act.slotIdx, members, dummyPos, activeIndices);
        const effDur = sk.cardKey === NEW_YEAR_KOUREI && sk.skill === 'EX1' && newYearLevels[act.slotIdx] >= 25
          ? 10 : cm.exDurationBonus ? Math.max(cm.durationCt || cycleCt, cm.exDurationBonus.durationCt) : cm.durationCt || cycleCt;
        const stacks = cm.once ? 1 : Math.max(1, Math.min(5, Math.floor(effDur / Math.max(1, cycleCt))));
        for (const ti of tgts) {
          let effPct = basePct;
          if (cm.condBonus) {
            const cb = cm.condBonus;
            const isAdditive = Boolean(cb.additive) || String(cb.raw || '').includes('さらに');
            if (cb.filter && cb.filter.length > 0 && memberMatchesFilter(members[ti], cb.filter)) {
              effPct = isAdditive ? Math.round((basePct + cb.pct) * 1000) / 1000 : cb.pct;
            }
          }
          if (!effPct) continue;
          if (cm.mode === 'shorten') autoCtShorten[ti] += effPct * stacks;
          else autoCtDelay[ti] += effPct * stacks;
        }
      }
      for (const eu of sk.loop.exUp) {
        if (eu.gate && !evalLoopClauseGate(eu.gate, steadyGateCtx)) continue;
        const value = getExUpValue(eu, members);
        const tgts = resolveLoopTargets(eu.target, act.slotIdx, members, dummyPos, activeIndices);
        const stacks = Math.max(1, Math.min(5, Math.floor((eu.durationCt || cycleCt) / Math.max(1, cycleCt))));
        for (const ti of tgts) {
          autoExUpBuff[ti] += value * stacks;
        }
      }
      // Dynamic CT shorten & EX上昇 / EX absorb not encoded in static loop fields (audit batch)
      if (sk.fullText) {
        const ft = sk.fullText;
        const darkDistinctProfs = new Set(
          members.filter((mm) => mm?.valid && (mm.attribute === '闇' || mm.subAttr === '闇' || mm.god) && mm.profession).map((mm) => mm.profession)
        ).size;
        if (ft.includes('闇属性の異なるタイプの数×6％短縮')) {
          autoCtShorten[act.slotIdx] += darkDistinctProfs * 6;
        } else if (ft.includes('闇属性の異なるタイプの数×3％短縮')) {
          for (const ti of validIndices) {
            if (memberMatchesFilter(members[ti], ['闇'])) autoCtShorten[ti] += darkDistinctProfs * 3;
          }
        } else if (ft.includes('ネビュラの味方の数×3％短縮')) {
          const nebCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['ネビュラ'])).length;
          for (const ti of validIndices) {
            if (memberMatchesFilter(members[ti], ['魔族'])) autoCtShorten[ti] += nebCnt * 3;
          }
        } else if (ft.includes('流星学園附属の味方の数×')) {
          const ryuCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['流星学園附属'])).length;
          const mR = ft.match(/流星学園附属の味方の数×(?:\[通\]\d+％)?(?:\[EX\])?(\d+)％短縮/);
          if (mR) autoCtShorten[act.slotIdx] += ryuCnt * Number(mR[1]);
        }
        // Dynamic EX上昇 scaled by 異なる属性の数 / 味方の数 / EX1使用回数
        if (ft.includes('EX上昇')) {
          const mDynExUp = ft.match(/自身のEX上昇をチーム内の異なる属性の数×(\d+)アップ(?:[（(](\d+)CT[）)])?/);
          if (mDynExUp) {
            const perAttr = Number(mDynExUp[1]) || 0;
            const dur = Number(mDynExUp[2]) || 25;
            const stacks = Math.max(1, Math.min(5, Math.floor(dur / Math.max(1, cycleCt))));
            autoExUpBuff[act.slotIdx] += perAttr * distinctAttrCount * stacks;
          } else if (ft.includes('光属性または闇属性の味方の数×8')) {
            const ldCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['光', '闇'])).length;
            const colCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['コラプサー'])).length;
            const stacks = Math.max(1, Math.min(5, Math.floor(25 / Math.max(1, cycleCt))));
            autoExUpBuff[act.slotIdx] += ldCnt * (colCnt >= 3 ? 12 : 8) * stacks;
          } else if (ft.includes('チーム内の神族の数×8') && steadyRush >= 30) {
            const godCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['神族'])).length;
            const gaCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['守護天使'])).length;
            const stacks = Math.max(1, Math.min(5, Math.floor(25 / Math.max(1, cycleCt))));
            autoExUpBuff[act.slotIdx] += godCnt * (gaCnt >= 3 ? 12 : 8) * stacks;
          } else if (ft.includes('自身のEX上昇を40（炎属性または極星学園')) {
            const fkCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['炎', '極星学園'])).length;
            const stacks = Math.max(1, Math.min(5, Math.floor(25 / Math.max(1, cycleCt))));
            autoExUpBuff[act.slotIdx] += (fkCnt >= 3 ? 60 : 40) * stacks;
          } else if (ft.includes('EX上昇を自身のEXスキル1の使用回数×20アップ')) {
            const stacks = Math.max(1, Math.min(5, Math.floor(25 / Math.max(1, cycleCt))));
            autoExUpBuff[act.slotIdx] += Math.min(60, Math.max(1, steadyPriorEx1[act.slotIdx] + steadyEx1Count[act.slotIdx]) * 20) * stacks;
          } else if (ft.includes('自身のEX上昇30ダウン')) {
            autoExUpBuff[act.slotIdx] -= 30;
          }
        }
      }
      for (const er of sk.loop.exCostReduce) {
        if (er.kind === 'ex2_per_ex1_use') {
          autoEx2Blessing[act.slotIdx] = Math.max(autoEx2Blessing[act.slotIdx], er.value);
          autoEx2BlessingFloor[act.slotIdx] = Math.max(autoEx2BlessingFloor[act.slotIdx], er.minFloor || 150);
          continue;
        }
        // Single-use / limited-use exCostReduce buffs are simulated chronologically per beat via beatCostBuffs
      }
    }
  }

  // Pass 2: Evaluate per-beat EX economics and per-member CT / Notes closure
  const beatReports = [];
  const memberAdvanceReceived = [0, 0, 0, 0, 0];
  const beatAdvanceToSlot = beats.map(() => [0, 0, 0, 0, 0]);
  const memberBeatIndices = [[], [], [], [], []];

  let cycleSpent = 0;
  let cycleActionGain = 0;
  let cycleUnisonGain = 0;
  let cycleSkillGain = 0;

  const initEx = Math.min(
    EX_GAUGE_MAX,
    members.reduce((acc, m) => acc + (m.valid ? m.baseExInit + m.equipExInit + m.enchantExInit : 0), 0) + sisterProfile.initExBonus
  );

  // Accessory Over-Enchant: 3体以上ユニゾン後行動CT短縮
  for (const beat of beats) {
    const isAllChg = beat.actions.length > 0 && beat.actions.every((a) => a.action === '蓄力');
    const isUniCmd = beat.actions.length > 0 && beat.actions.some((a) => a.action === 'Unison');
    if (!isAllChg && !isUniCmd && beat.actions.length >= 3) {
      for (const a of beat.actions) {
        const m = members[a.slotIdx];
        if (m?.valid && m.enchantUnison3CtPct > 0) {
          autoCtShorten[a.slotIdx] += m.enchantUnison3CtPct;
        }
      }
    }
  }

  const steadyPartyHpPct = fohActive || steadyHealDriveOn ? 300 : 100;

  for (const beat of beats) {
    const activeIndices = beat.actions.map((a) => a.slotIdx);
    const activeCount = activeIndices.length;
    const isUnisonCmdBeat = activeCount > 0 && beat.actions.some((a) => a.action === 'Unison');
    const isUnison = activeCount >= 2 && !isUnisonCmdBeat;
    const isAllCharge = activeCount > 0 && beat.actions.every((a) => a.action === '蓄力');

    let beatSpent = 0;
    let beatActionGain = 0;
    let beatSkillGain = 0;
    const actionDetails = [];

    for (const act of beat.actions) {
      const m = members[act.slotIdx];
      if (!isUnisonCmdBeat) memberBeatIndices[act.slotIdx].push(beat.index);

      const totalSkillExUp = autoExUpBuff[act.slotIdx] + globalSkillExUp + m.extraExUpBuff;
      // Sister passive EX上昇 is additive with base/equip (does not consume 300 skill cap)
      const effExUp = calcEffectiveExUp(m.baseExUp + m.sisterExUp, m.equipExUp, totalSkillExUp);

      let spent = 0;
      let costDetail = null;
      let actGain = 0;
      let skGain = 0;
      const notesGiven = [];

      const isCasterCharged = Boolean(beatCasterCharged[beat.index]?.[act.slotIdx]);
      if (isUnisonCmdBeat || act.action === 'Unison') {
        actGain = 0;
      } else if (act.action === '蓄力') {
        actGain = calcActionExGain(effExUp, 'charge', m.withered);
      } else if (act.action === '普攻') {
        const kind = isCasterCharged ? 'chargedNormal' : 'normal';
        actGain = calcActionExGain(effExUp, kind, m.withered) + (isCasterCharged ? m.enchantChargedAtkEx : 0);
      } else {
        const sk = dbIndex.skillByKey.get(`${m.cardKey}|${act.action}`);
        const kind = isCasterCharged ? 'chargedNormal' : 'normal';
        actGain = calcActionExGain(effExUp, kind, m.withered) + (isCasterCharged ? m.enchantChargedAtkEx : 0);
        if (sk) {
          const cbNow = beatCostBuffs[beat.index]?.[act.slotIdx] || null;
          costDetail = calcSkillExCostDetailed(sk, {
            limitBreakReducePct: m.limitBreakReducePct,
            selfBuffFlatReduce: (cbNow?.selfFlat || 0) + (m.enchantExCostReduce || 0),
            selfBuffPctReduce: cbNow?.selfPct || 0,
            otherBuffFlatReduce: cbNow?.otherFlat || 0,
            otherBuffPctReduce: cbNow?.otherPct || 0,
            rush: steadyRush,
            selfEx1Uses: steadyPriorEx1[act.slotIdx] + steadyEx1Count[act.slotIdx] * 3,
            exCastBySlot: steadyExCastCount.map((c) => c * 3),
            members,
            fohActive,
            stunnedEnemies,
            ex2BlessingPerEx1: autoEx2Blessing[act.slotIdx],
            ex2BlessingFloor: autoEx2BlessingFloor[act.slotIdx],
            casterStarAbility: m.starAbility,
            costOverride: act.costOverride,
          });
          spent = costDetail.cost;
          if (sk.cardKey === NEW_YEAR_PATER && sk.skill.startsWith('EX2') && newYearLevels[act.slotIdx] >= 90) {
            skGain += sk.skill === 'EX2+' ? 40 : 20;
          }
          for (const eg of sk.loop.exGain) {
            if (eg.kind === 'ex_refund') {
              if (eg.gate?.minRush != null && steadyRush < eg.gate.minRush) continue;
              skGain += Math.round(eg.value * 0.5);
            } else {
              skGain += evaluateExGainEntry(eg, {
                members,
                active: activeIndices,
                activeCount,
                casterIdx: act.slotIdx,
                skillObj: sk,
                rush: steadyRush,
                fohActive: fohActive || steadyHealDriveOn,
                overhealActive: fohActive || steadyHealDriveOn,
                healDriveActive: steadyHealDriveOn,
                wasCharged: isCasterCharged,
                wasStealth: Boolean(beatStealthAtAction[beat.index]?.[act.slotIdx]?.[act.slotIdx]),
                skillUseCount: 4,
                assumeStunBreak: Boolean(steady.assumeStunBreak),
                stunnedEnemies,
                starMarkLv: steadyStarMarkLv,
                distinctAttrCount,
              });
            }
          }
          if (steadyHealDriveOn && m.profession === 'ヒール' && isHealSkill(sk)) {
            skGain += 10;
          }
          const beatEnemyCounts = beatEnemyStatusAfter[beat.index]?.[act.slotIdx] || null;
          if (sk.title === '謹賀の甘酒' && String(sk.skill || '').startsWith('EX2') && (beatEnemyCounts?.混乱 || 0) > 0) {
            skGain += beatEnemyCounts.混乱 * 6;
          }
          const steadyAdvGateCtx = {
            members,
            active: activeIndices,
            rush: steadyRush,
            activeCount,
            fohActive: fohActive || steadyHealDriveOn,
            overhealActive: fohActive || steadyHealDriveOn,
            healDriveActive: steadyHealDriveOn,
            distinctAttrCount,
            wasCharged: isCasterCharged,
            wasAwake: Boolean(m.startAwake || m.uniqueState),
            enemyCount: raidEnemies,
            getEnemyStatusCount: (k) => beatEnemyCounts?.[k] ?? 0,
          };
          for (const adv of sk.loop.notesAdvance) {
            if (adv.gate && !evalLoopClauseGate(adv.gate, steadyAdvGateCtx)) continue;
            if (!evalNotesAdvanceExtraGate(sk, adv, steadyAdvGateCtx)) continue;
            const effTarget = adv.chargedAllAllies && isCasterCharged ? { scope: 'all_allies', filter: [] } : adv.target;
            const liveBeatStealth = beatStealthAtAction[beat.index]?.[act.slotIdx] || [false, false, false, false, false];
            let tgts = resolveLoopTargets(effTarget, act.slotIdx, members, dummyPos, activeIndices, { stealth: liveBeatStealth });
            if (adv.raw && String(adv.raw).includes('サブ属性が付与されている味方')) {
              tgts = tgts.filter((ti) => Boolean(members[ti]?.subAttr));
            }
            for (const ti of tgts) {
              if (ti === act.slotIdx) continue;
              const advVal = getNotesAdvanceValue(
                adv,
                members[ti],
                ctMode === 'max' ? 'min' : ctMode === 'min' ? 'max' : 'avg',
                m,
                steadyRush,
                {
                  members,
                  activeCount,
                  fohActive: steadyAdvGateCtx.fohActive,
                  overhealActive: steadyAdvGateCtx.overhealActive,
                  healDriveActive: steadyAdvGateCtx.healDriveActive,
                  targetCharged: Boolean(beatStartCharged[beat.index]?.[ti]),
                  casterCharged: isCasterCharged,
                  partyHpPct: steadyPartyHpPct,
                  enemyAtkDownCount: beatEnemyCounts?.ATKダウン ?? 0,
                }
              );
              if (!activeIndices.includes(ti)) {
                memberAdvanceReceived[ti] += advVal;
                beatAdvanceToSlot[beat.index][ti] += advVal;
                notesGiven.push({ to: ti, name: members[ti].char, amount: advVal });
              }
            }
          }
          // Estimate steady-cycle elevator / warp (allyWarp) pull for the slowest/backmost non-acting ally
          for (const aw of sk.loop.allyWarp || []) {
            // With only one ally off the action bar, アナ can shorten CT but cannot move the ally any closer.
            if (aw.who === 'slowest_ct' && validIndices.length - activeIndices.length < 2) continue;
            const [slowest] = resolveLoopTargets({ scope: 'slowest_ct' }, act.slotIdx, members, dummyPos, activeIndices);
            if (slowest != null) {
              const estWarpGain = Math.max(1, Math.min(8, Math.round((members[slowest].ctMax - CT_SHORTEN_FLOOR) * 0.5)));
              memberAdvanceReceived[slowest] += estWarpGain;
              beatAdvanceToSlot[beat.index][slowest] += estWarpGain;
              notesGiven.push({ to: slowest, name: `${members[slowest].char}(电梯估)`, amount: estWarpGain });
            }
          }
        }
      }

      beatSpent += spent;
      beatActionGain += actGain;
      beatSkillGain += skGain;
      actionDetails.push({
        slotIdx: act.slotIdx,
        char: m.char,
        action: act.action,
        effExUp,
        spent,
        costDetail,
        actGain,
        skGain,
        notesGiven,
      });
    }

    const enchBeatUniBonus =
      !isAllCharge && isUnison ? activeIndices.reduce((acc, si) => acc + (members[si]?.enchantUnisonExGain || 0), 0) : 0;
    const beatUniGain = (!isAllCharge && isUnison ? calcUnisonExBonus(activeCount, sisterUnisonExPct) : 0) + enchBeatUniBonus;
    const beatNet = beatActionGain + beatUniGain + beatSkillGain - beatSpent;

    cycleSpent += beatSpent;
    cycleActionGain += beatActionGain;
    cycleUnisonGain += beatUniGain;
    cycleSkillGain += beatSkillGain;

    beatReports.push({
      index: beat.index,
      name: beat.name,
      activeCount,
      isUnison,
      isUnisonCmdBeat,
      spent: beatSpent,
      actionGain: beatActionGain,
      unisonGain: beatUniGain,
      skillGain: beatSkillGain,
      net: beatNet,
      actions: actionDetails,
    });
  }

  const cycleSisterGain = Math.round(sisterAutoExGain + sisterCycleExManual);
  cycleSkillGain += cycleSisterGain;
  const cycleTotalGain = cycleActionGain + cycleUnisonGain + cycleSkillGain;
  const cycleNet = cycleTotalGain - cycleSpent;

  // Pass 3: Per-member CT & Notes Closure Evaluation
  const memberReports = members.map((m, i) => {
    if (!m.valid) {
      return { index: i, valid: false, char: '', activeInCycle: false };
    }
    const baseCt = Math.max(
      CT_SHORTEN_FLOOR,
      (m.enchantFastestCt || ctMode === 'min' ? m.ctMin : ctMode === 'max' ? m.ctMax : Math.round((m.ctMin + m.ctMax) / 2)) + autoCtFlatDelta[i]
    );
    const totalShorten = autoCtShorten[i] + globalCtShorten + m.extraCtShortenPct;
    const calcCt = calcEffectiveActionCt(baseCt, totalShorten, autoCtDelay[i]);
    const effCt = timeStopReady ? CT_SHORTEN_FLOOR : calcCt;
    const activeInCycle = memberBeatIndices[i].length > 0;
    const totalSkillExUp = autoExUpBuff[i] + globalSkillExUp + m.extraExUpBuff;
    const effExUp = calcEffectiveExUp(m.baseExUp + m.sisterExUp, m.equipExUp, totalSkillExUp);

    // Evaluate every adjacent action-to-action interval (including wrap-around) so uneven spacing
    // (e.g. consecutive beats with 3CT gap followed by 9CT gap) is never masked by cycle averaging.
    const uniqIdxs = [...new Set(memberBeatIndices[i])].sort((a, b) => a - b);
    let naturalElapsed = cycleCt;
    let skillAdv = 0;
    let sisAdv = 0;
    let advReceived = 0;
    let ctSurplus = 0;
    let ctClosed = true;
    let worstGapLabel = '';
    let hasUnevenGaps = false;

    if (uniqIdxs.length > 0) {
      let worst = null;
      const gapSpans = [];
      for (let k = 0; k < uniqIdxs.length; k++) {
        const startBi = uniqIdxs[k];
        const endBi = k + 1 < uniqIdxs.length ? uniqIdxs[k + 1] : uniqIdxs[0] + numBeats;
        const spanBeats = endBi - startBi;
        gapSpans.push(spanBeats);
        const gapNatural = spanBeats * ctInterval;
        let gapSkillAdv = 0;
        for (let stepBi = startBi + 1; stepBi < endBi; stepBi++) {
          gapSkillAdv += beatAdvanceToSlot[stepBi % numBeats][i] || 0;
        }
        const gapSisAdv = memberSisterAdvance[i] * (spanBeats / numBeats);
        const gapAdv = gapSkillAdv + gapSisAdv;
        const gapSurplus = gapNatural + gapAdv - effCt;
        if (
          !worst ||
          gapSurplus < worst.surplus - 1e-9 ||
          (Math.abs(gapSurplus - worst.surplus) <= 1e-9 && gapNatural < worst.natural)
        ) {
          worst = {
            startBi,
            endBi,
            natural: gapNatural,
            skillAdv: gapSkillAdv,
            sisAdv: gapSisAdv,
            adv: gapAdv,
            surplus: gapSurplus,
          };
        }
      }
      hasUnevenGaps = gapSpans.length >= 2 && new Set(gapSpans).size > 1;
      naturalElapsed = worst.natural;
      skillAdv = worst.skillAdv;
      sisAdv = worst.sisAdv;
      advReceived = worst.adv;
      ctSurplus = worst.surplus;
      ctClosed = ctSurplus >= 0;
      if (uniqIdxs.length >= 2) {
        const fromName = beats[worst.startBi]?.name || `拍${worst.startBi + 1}`;
        const toBi = worst.endBi % numBeats;
        const toName = beats[toBi]?.name || `拍${toBi + 1}`;
        worstGapLabel = `${fromName}→${toName}`;
      }
    }

    return {
      index: i,
      valid: true,
      char: m.char,
      face: m.face,
      attribute: m.attribute,
      profession: m.profession,
      ctMin: m.ctMin,
      ctMax: m.ctMax,
      baseCt,
      totalShortenPct: Math.round(totalShorten * 10) / 10,
      calcCt,
      effCt,
      timeStopForced: timeStopReady,
      atCtFloor: effCt <= CT_SHORTEN_FLOOR,
      baseExUp: m.baseExUp,
      sisterExUp: m.sisterExUp,
      equipExUp: m.equipExUp,
      skillExUpRaw: Math.round(totalSkillExUp),
      skillExUpCapped: Math.min(EX_UP_SKILL_CAP, Math.round(totalSkillExUp)),
      effExUp,
      normalExGain: calcActionExGain(effExUp, 'normal', m.withered),
      chargeExGain: calcActionExGain(effExUp, 'charge', m.withered),
      activeInCycle,
      naturalElapsed,
      skillAdvReceived: Math.round(skillAdv * 100) / 100,
      sisterAdvReceived: Math.round(sisAdv * 100) / 100,
      advReceived: Math.round(advReceived * 100) / 100,
      ctSurplus: Math.round(ctSurplus * 100) / 100,
      ctClosed,
      gapCount: uniqIdxs.length,
      hasUnevenGaps,
      worstGapLabel,
      sisterPassiveTags: m.sisterPassiveTags,
    };
  });

  // Check intra-cycle EX minimum dip
  let runningEx = Math.max(initEx, 200);
  let minDipEx = runningEx;
  let maxPeakEx = runningEx;
  let overflowDetected = false;
  const sisterExPerBeat = cycleSisterGain / numBeats;
  for (let pass = 0; pass < 2; pass++) {
    for (const br of beatReports) {
      const afterSpend = runningEx - br.spent;
      if (afterSpend < minDipEx) minDipEx = afterSpend;
      const afterGain = afterSpend + br.actionGain + br.unisonGain + br.skillGain + sisterExPerBeat;
      if (afterGain > EX_GAUGE_MAX) overflowDetected = true;
      runningEx = Math.min(EX_GAUGE_MAX, afterGain);
      if (runningEx > maxPeakEx) maxPeakEx = runningEx;
    }
  }

  // Check skill reuse cooldowns (`再使用時間 X CT`) across intra-cycle & wrap-around intervals per slot & base skill (EX1/EX2)
  const cooldownViolations = [];
  const steadyCdTrack = new Map(); // `${slotIdx}|${cdBase}` -> { slotIdx, char, cdBase, maxCdCt, skillLabels: Set, beatIndices: number[] }
  beats.forEach((beat, bi) => {
    for (const act of beat.actions || []) {
      const m = members[act.slotIdx];
      if (!m?.valid || act.action === '普攻' || act.action === '蓄力' || act.action === 'Unison') continue;
      const sk = dbIndex.skillByKey.get(`${m.cardKey}|${act.action}`);
      if (!sk) continue;
      const cdCt = parseSkillCooldownCt(sk);
      const cdBase = getCooldownBaseSlot(act.action);
      if (cdCt > 0 && cdBase) {
        const key = `${act.slotIdx}|${cdBase}`;
        if (!steadyCdTrack.has(key)) {
          steadyCdTrack.set(key, { slotIdx: act.slotIdx, char: m.char, cdBase, maxCdCt: cdCt, skillLabels: new Set(), beatIndices: [] });
        }
        const entry = steadyCdTrack.get(key);
        entry.maxCdCt = Math.max(entry.maxCdCt, cdCt);
        entry.skillLabels.add(act.action);
        entry.beatIndices.push(bi);
      }
    }
  });
  for (const entry of steadyCdTrack.values()) {
    const idxs = [...entry.beatIndices].sort((a, b) => a - b);
    let minIntervalCt = cycleCt;
    if (idxs.length >= 2) {
      for (let k = 0; k < idxs.length; k++) {
        const nextIdx = k + 1 < idxs.length ? idxs[k + 1] : idxs[0] + numBeats;
        const gapCt = (nextIdx - idxs[k]) * ctInterval;
        if (gapCt < minIntervalCt) minIntervalCt = gapCt;
      }
    }
    if (minIntervalCt < entry.maxCdCt) {
      cooldownViolations.push({
        slotIdx: entry.slotIdx,
        char: entry.char,
        skill: [...entry.skillLabels].join('/'),
        cdBase: entry.cdBase,
        cooldownCt: entry.maxCdCt,
        intervalCt: minIntervalCt,
        deficitCt: entry.maxCdCt - minIntervalCt,
      });
    }
  }

  const hasAnyAction = totalActionsInCycle > 0;
  const activeBeatsForLive = beats.filter((b) => b.actions.length > 0);
  const emptyBeatCount = beats.length - activeBeatsForLive.length;
  const allCtClosed = hasAnyAction && memberReports.filter((r) => r.valid && r.activeInCycle).every((r) => r.ctClosed);
  const exPositive = cycleNet >= 0;
  const allCooldownOk = cooldownViolations.length === 0;

  // Live Verification via the actual discrete-event timeline engine (covers at least 60 steps and user's selected timeline steps)
  // Catches peak consecutive-cast EX shortfalls (e.g. EEEECC), expiring timed buffs (e.g. 15CT Heal Drive),
  // empty-beat dry-wait illusions, cooldown collisions, and rhythm/timing deviations.
  const hasAnySister = sisterProfile.slots.some(Boolean);
  const hasSteadyOnlyManualAssumptions =
    globalCtShorten !== 0 ||
    globalSkillExUp !== 0 ||
    sisterCycleExManual !== 0 ||
    (hasAnySister && sisterActiveMode === 'every_cycle') ||
    sisterSlotOverrides.some(
      (o, si) => Boolean(sisterProfile.slots[si]) && o && (o.enabled === false || (o.triggersPerCycle !== '' && o.triggersPerCycle != null))
    );

  const liveVerification = {
    ran: false,
    stepsVerified: 0,
    passed: true,
    resourceSustainable: true,
    planExecutable: true,
    loopDetectedAt: null,
    hasSteadyOnlyManualAssumptions,
    emptyBeatCount,
    exShortfalls: [],
    cooldownBlocks: [],
    unisonFallbacks: [],
    unisonFallbackCount: 0,
    unisonFallbackStepCount: 0,
    rhythmDeviations: [],
    timingDeviations: [],
    minExObserved: EX_GAUGE_MAX,
    firstIssue: null,
  };

  if (hasAnyAction && activeBeatsForLive.length > 0) {
    const requestedTimelineSteps = Math.max(16, Math.min(80, Number(loopConfig?.timeline?.steps) || 60));
    const verifySteps = Math.min(80, Math.max(60, requestedTimelineSteps, activeBeatsForLive.length * 4));
    const verifyLoopCfg = {
      ...loopConfig,
      timeStopReady,
      steady: { ...steady, beats },
      timeline: {
        ...(loopConfig?.timeline || {}),
        steps: verifySteps,
        ctMode,
        initExOverride: EX_GAUGE_MAX,
        initRush: steadyRush,
        fohActive,
        assumeStunBreak: Boolean(steady.assumeStunBreak),
        sisterActiveMode: sisterActiveMode === 'off' ? 'off' : 'auto',
        autoDowngradeOnLowEx: true,
        stepOverrides: {},
      },
    };
    const syncPlan = buildSteadySyncPlan(dbIndex, team, verifyLoopCfg, damageEval, raidConfig, {
      targetSteps: verifySteps,
      preserveManualOverrides: false,
      preserveExistingOutsideRange: false,
      existingOverrides: {},
    });
    const tlVer = syncPlan.previewTimeline;
    if (tlVer && Array.isArray(tlVer.steps)) {
      liveVerification.ran = true;
      liveVerification.stepsVerified = tlVer.steps.length;
      liveVerification.minExObserved = tlVer.summary?.minEx ?? EX_GAUGE_MAX;
      liveVerification.loopDetectedAt = tlVer.summary?.loopDetectedAt || null;
      for (let idx = 0; idx < tlVer.steps.length; idx++) {
        const st = tlVer.steps[idx];
        const expBeat = activeBeatsForLive[idx % activeBeatsForLive.length];
        const expSlots = expBeat.actions.map((a) => a.slotIdx).sort((a, b) => a - b);
        const actSlots = (st.arrived || []).slice().sort((a, b) => a - b);

        // Check cooldown blocks and EX shortfalls / downgrades
        for (const a of st.actions || []) {
          if (a.cooldownBlocked) {
            liveVerification.cooldownBlocks.push({
              step: st.step,
              totalCt: st.totalCt,
              slotIdx: a.slotIdx,
              char: a.char,
              planned: a.planned,
              cooldownRem: a.cooldownRem,
              cooldownUntil: a.cooldownUntil,
            });
          } else if (a.unisonBlockedFallback) {
            liveVerification.unisonFallbacks.push({
              step: st.step,
              totalCt: st.totalCt,
              slotIdx: a.slotIdx,
              char: a.char,
              planned: a.planned,
              executed: a.executed,
              reason: a.failReason || '全员已在场，无后方队友可合流，改普攻',
            });
          } else {
            const isUpgrade =
              a.planned !== a.executed &&
              ((a.planned.startsWith('EX2') && !a.planned.startsWith('EX2+') && a.executed.startsWith('EX2+')) ||
                (a.planned.startsWith('EX1') && !a.planned.startsWith('EX1+') && a.executed.startsWith('EX1+')));
            const isNotAwakeFallback =
              a.planned !== a.executed &&
              ((a.planned.startsWith('EX2+') && a.executed.startsWith('EX2') && !a.executed.startsWith('EX2+')) ||
                (a.planned.startsWith('EX1+') && a.executed.startsWith('EX1') && !a.executed.startsWith('EX1+')));
            const isExFail =
              !a.unisonBlockedFallback &&
              (Boolean(a.failReason && (a.failReason.includes('EX不足') || a.failReason.includes('断档'))) ||
                (a.planned !== a.executed && !isUpgrade && !isNotAwakeFallback && a.executed === '普攻'));
            if (isExFail) {
              const mDef = String(a.failReason || '').match(/\((\d+)(?:\+结\d+)?<(\d+)\)/);
              const have = mDef ? Number(mDef[1]) : a.exBeforeAction ?? st.exBefore;
              const need = mDef ? Number(mDef[2]) : a.costDetail?.cost ?? 0;
              const deficit = Math.max(0, need - have);
              liveVerification.exShortfalls.push({
                step: st.step,
                totalCt: st.totalCt,
                slotIdx: a.slotIdx,
                char: a.char,
                planned: a.planned,
                have,
                need,
                deficit,
                reason: a.failReason || 'EX不足降为普攻',
              });
            }
          }
        }

        // Check beat arrival rhythm match (catches early-returning units intruding on another beat)
        const extraArrivals = actSlots.filter((si) => !expSlots.includes(si));
        const missingArrivals = expSlots.filter((si) => !actSlots.includes(si));
        const prevTotalCt = idx > 0 ? tlVer.steps[idx - 1].totalCt : 0;
        const actualDelta = idx > 0 ? st.totalCt - prevTotalCt : 0;
        const expectedTotalCt = idx * ctInterval;
        const timingMismatch = idx > 0 && (actualDelta !== ctInterval || st.totalCt !== expectedTotalCt);

        if (extraArrivals.length > 0 || missingArrivals.length > 0) {
          const extraNames = extraArrivals.map((si) => members[si]?.char || `槽${si + 1}`).join('、');
          const expNames = expSlots.map((si) => members[si]?.char || `槽${si + 1}`).join('、');
          const missNames = missingArrivals.map((si) => members[si]?.char || `槽${si + 1}`).join('、');
          const summary =
            extraArrivals.length > 0
              ? `原计划 ${expNames}，但 ${extraNames} 提前回场并额外行动`
              : `原计划 ${expNames}，但 ${missNames} 未能按时到场`;
          liveVerification.rhythmDeviations.push({
            step: st.step,
            totalCt: st.totalCt,
            expectedSlots: expSlots,
            actualSlots: actSlots,
            extraArrivals,
            missingArrivals,
            timingOnly: false,
            actualDelta,
            expectedDelta: ctInterval,
            expectedTotalCt,
            summary,
          });
        } else if (timingMismatch) {
          const faster = actualDelta < ctInterval;
          const summary = faster
            ? `设定间隔 ${ctInterval}CT，但实际第 #${st.step} 步在 T${st.totalCt} 出手（实际节拍 ${actualDelta}CT，快于设定）`
            : `设定间隔 ${ctInterval}CT，但实际第 #${st.step} 步在 T${st.totalCt} 出手（实际节拍 ${actualDelta}CT，慢于设定）`;
          const dev = {
            step: st.step,
            totalCt: st.totalCt,
            expectedSlots: expSlots,
            actualSlots: actSlots,
            extraArrivals: [],
            missingArrivals: [],
            timingOnly: true,
            fasterThanTarget: faster,
            actualDelta,
            expectedDelta: ctInterval,
            expectedTotalCt,
            summary,
          };
          liveVerification.timingDeviations.push(dev);
          liveVerification.rhythmDeviations.push(dev);
        }
      }

      liveVerification.unisonFallbackCount = liveVerification.unisonFallbacks.length;
      liveVerification.unisonFallbackStepCount = new Set(liveVerification.unisonFallbacks.map((u) => u.step)).size;

      if (liveVerification.cooldownBlocks.length > 0) {
        const cb = liveVerification.cooldownBlocks[0];
        liveVerification.firstIssue = {
          kind: 'cooldown',
          step: cb.step,
          totalCt: cb.totalCt,
          text: `第 #${cb.step} 步(T${cb.totalCt}) ${cb.char} ${cb.planned} 撞冷却（余 ${cb.cooldownRem}CT，T≥${cb.cooldownUntil}可用）`,
        };
      } else if (liveVerification.exShortfalls.length > 0) {
        const sf = liveVerification.exShortfalls[0];
        liveVerification.firstIssue = {
          kind: 'ex_shortfall',
          step: sf.step,
          totalCt: sf.totalCt,
          text: `第 #${sf.step} 步(T${sf.totalCt}) ${sf.char} ${sf.planned} 选技缺 ${sf.deficit} EX（${sf.have} < ${sf.need}）`,
        };
      } else if (emptyBeatCount > 0) {
        liveVerification.firstIssue = {
          kind: 'empty_beats',
          step: 1,
          totalCt: 0,
          text: `含 ${emptyBeatCount} 个空拍：时间轴不会原地空等，同步后将按真实 CT 直接推进`,
        };
      } else if (liveVerification.unisonFallbacks.length > 0) {
        const uf = liveVerification.unisonFallbacks[0];
        liveVerification.firstIssue = {
          kind: 'unison_fallback',
          step: uf.step,
          totalCt: uf.totalCt,
          count: liveVerification.unisonFallbackCount,
          stepCount: liveVerification.unisonFallbackStepCount,
          text: `指令回退 ${liveVerification.unisonFallbackStepCount} 步（首次第 #${uf.step} 步 T${uf.totalCt} ${uf.char} Unison 满位改普）`,
        };
      } else if (liveVerification.rhythmDeviations.length > 0) {
        const rd = liveVerification.rhythmDeviations[0];
        liveVerification.firstIssue = {
          kind: rd.timingOnly ? 'timing' : 'rhythm',
          step: rd.step,
          totalCt: rd.totalCt,
          text: rd.timingOnly ? rd.summary : `第 #${rd.step} 步(T${rd.totalCt}) ${rd.summary}`,
        };
      }
      liveVerification.resourceSustainable =
        liveVerification.cooldownBlocks.length === 0 && liveVerification.exShortfalls.length === 0;
      liveVerification.passed =
        liveVerification.resourceSustainable &&
        emptyBeatCount === 0 &&
        liveVerification.unisonFallbacks.length === 0 &&
        liveVerification.rhythmDeviations.length === 0;
      liveVerification.planExecutable = liveVerification.passed;
    }
  }

  const caveats = [];
  if (positionChargeCaveats.length > 0) {
    caveats.push(`位置相关蓄力未计入快检估算：${positionChargeCaveats.join('、')}（稳态不含实时站位排序，请以实时排轴为准）。`);
  }
  if (positionCostCaveats.length > 0) {
    caveats.push(`位置相关减费未计入快检估算：${positionCostCaveats.join('、')}（请以实时排轴为准）。`);
  }
  if (hasTimedHealDrive) {
    caveats.push(
      `ヒールドライブ（15CT）在「${tlInitHd === 'on' ? '开局15CT' : '自动'}」模式下为限时效果，到期后不再提供额外 +10 EX，理论周期不按常驻计入（已由 ${liveVerification.stepsVerified || 60} 步实跑逐拍追踪）。`
    );
  }
  if (members.some((m) => m.valid && [NEW_YEAR_PATER, NEW_YEAR_KOUREI, FLAME_KOUREI].includes(m.cardKey))) {
    caveats.push('稳态快检按开局区域和練気估算。墨染与焔界仅最后展开者生效。逐步扩张、40CT 到期、剣舞退态及实际减费请查看实时排轴。墨染 LV90 吸收按敌方可吸满 100 EX 估算。');
  }
  const vanishAwakeInCycle = members
    .filter((m, idx) => m?.valid && m.uniqueState?.maxExitsBeforeVanish > 0 && memberBeatIndices[idx].length > 0)
    .map((m) => `${m.char}「${m.uniqueState.name}」限${m.uniqueState.maxExitsBeforeVanish}次消滅`);
  if (vanishAwakeInCycle.length > 0) {
    caveats.push(
      `限次固有状态提醒：${vanishAwakeInCycle.join('、')}，退出满次数后固有槽消滅且无法继续施放 EX2+，长期循环请以实时时间轴为准。`
    );
  }
  const limitedBonusInCycle = members
    .filter((m, idx) => m?.valid && m.uniqueState?.onEnterEffects?.some((e) => e.maxProcs > 0) && memberBeatIndices[idx].length > 0)
    .map((m) => {
      const ef = m.uniqueState.onEnterEffects.find((e) => e.maxProcs > 0);
      return `${m.char}「${ef.label}」`;
    });
  if (limitedBonusInCycle.length > 0) {
    caveats.push(
      `限次觉醒特效提醒：${limitedBonusInCycle.join('、')} 为 1 战斗限次效果，超出上限后不再触发（实时时间轴已逐次计数）。`
    );
  }
  if (hasSteadyOnlyManualAssumptions) {
    caveats.push('当前使用了仅稳态页生效的手填假设（全局缩短/全局EX上昇/每周期固定Sister或手填次数），实跑验算按时间轴默认真实引擎执行。');
  }

  const liveGateActive = liveVerification.ran && !hasSteadyOnlyManualAssumptions;
  const liveOk = !liveGateActive || liveVerification.passed;

  let verdictStatus = 'unstable';
  let verdictLabel = '❌ 循环未闭合（CT 与 EX 均存在缺口）';
  const tsTag = timeStopReady ? '（时停固定5CT）' : '';
  if (!hasAnyAction) {
    verdictStatus = 'empty';
    verdictLabel = '⚠️ 请至少安排一次有效行动（当前周期内无有效行动）';
  } else if (!allCooldownOk) {
    verdictStatus = 'unstable';
    const firstV = cooldownViolations[0];
    const extraNote = cooldownViolations.length > 1 ? ` 等 ${cooldownViolations.length} 项` : '';
    verdictLabel = `❌ 技能冷却冲突：${firstV.char} ${firstV.skill} 需 ${firstV.cooldownCt}CT，当前间隔 ${firstV.intervalCt}CT（缺 ${firstV.deficitCt}CT${extraNote}）`;
  } else if (allCtClosed && exPositive) {
    if (!liveOk && liveVerification.cooldownBlocks.length > 0) {
      const cb = liveVerification.cooldownBlocks[0];
      verdictStatus = 'unstable';
      verdictLabel = `❌ 实跑触发冷却拦截：第 #${cb.step} 步(T${cb.totalCt}) ${cb.char} ${cb.planned} 余 ${cb.cooldownRem}CT 冷却（实际排轴无法按拍执行）`;
    } else if (!liveOk && liveVerification.exShortfalls.length > 0) {
      const sf = liveVerification.exShortfalls[0];
      verdictStatus = 'ct_ok_ex_short';
      verdictLabel = `❌ 峰值 EX 断档：理论每周期净 +${cycleNet}，但满槽实跑第 #${sf.step} 步(T${sf.totalCt}) ${sf.char} ${sf.planned} 缺 ${sf.deficit} EX（${sf.have} < ${sf.need}）`;
    } else if (!liveOk && emptyBeatCount > 0) {
      verdictStatus = 'unstable';
      verdictLabel = `⚠️ 含 ${emptyBeatCount} 个空拍：时间轴不会原地干等，理论收支 +${cycleNet} 但无法按空拍节奏执行`;
    } else if (!liveOk && liveVerification.unisonFallbacks.length > 0) {
      const uf = liveVerification.unisonFallbacks[0];
      verdictStatus = 'plan_warn';
      verdictLabel = `⚠️ 资源可持续（理论每周期净 +${cycleNet}），但原动作未按计划执行：实跑 ${liveVerification.stepsVerified} 步发生 ${liveVerification.unisonFallbackStepCount} 次 Unison 指令回退（首次第 #${uf.step} 步 T${uf.totalCt} ${uf.char} 满位改普）`;
    } else if (!liveOk && liveVerification.rhythmDeviations.length > 0) {
      const rd = liveVerification.rhythmDeviations[0];
      verdictStatus = 'ex_ok_ct_short';
      if (rd.timingOnly && rd.fasterThanTarget) {
        verdictLabel = `⚠️ 满足 ${ctInterval}CT 上限，但实际节拍为 ${rd.actualDelta}CT（第 #${rd.step} 步 T${rd.totalCt} 出手，建议改为 ${rd.actualDelta}CT 核对 Buff 持续时间）`;
      } else if (rd.timingOnly) {
        verdictLabel = `⚠️ 实际节拍偏慢：${rd.summary}`;
      } else {
        verdictLabel = `⚠️ 理论间隔足够，但实跑节奏偏离：第 #${rd.step} 步(T${rd.totalCt}) ${rd.summary}`;
      }
    } else if (hasSteadyOnlyManualAssumptions && liveVerification.ran && !liveVerification.passed) {
      verdictStatus = 'ct_ok_ex_short';
      verdictLabel = `⚠️ 理论可行（含稳态手填假设，每周期净 EX +${cycleNet}），但参考实跑 ${liveVerification.stepsVerified} 步未通过：${liveVerification.firstIssue?.text || '存在冲突'}`;
    } else {
      verdictStatus = 'stable_1ct';
      const passTag =
        liveVerification.ran && liveVerification.passed
          ? ` · ${hasSteadyOnlyManualAssumptions ? '参考' : ''}实跑 ${liveVerification.stepsVerified} 步通过`
          : '';
      verdictLabel =
        ctInterval === 1
          ? `✅ 1CT 永动循环成立${tsTag}（每周期净 EX +${cycleNet}${passTag}）`
          : `✅ ${ctInterval}CT 稳态循环成立${tsTag}（每周期净 EX +${cycleNet}${passTag}）`;
    }
  } else if (allCtClosed && !exPositive) {
    verdictStatus = 'ct_ok_ex_short';
    verdictLabel = `⚠️ 行动链闭环成立${tsTag}，但 EX 每周期净缺口 ${cycleNet}`;
  } else if (!allCtClosed && exPositive) {
    verdictStatus = 'ex_ok_ct_short';
    verdictLabel = `⚠️ EX 収支为正 (+${cycleNet})，但部分角色ノーツ前进/CT缩短不足`;
  }

  const recommendations = [];
  if (!hasAnyAction) {
    recommendations.push('当前稳态拍中未勾选任何角色行动，请至少安排一次有效行动后再评估 CT 闭环、EX 收支与同步排轴。');
  } else {
    for (const cv of cooldownViolations) {
      recommendations.push(
        `⏳ 技能冷却冲突：${cv.char} 的 ${cv.skill} 再使用时间为 ${cv.cooldownCt}CT，当前稳态相邻施放间隔仅 ${cv.intervalCt}CT（缺 ${cv.deficitCt}CT），无法按此节奏循环；请增大间隔 CT、插入普攻/其他技能拍，或在时间轴中交替释放。`
      );
    }
    if (liveVerification.ran && liveVerification.cooldownBlocks.length > 0) {
      const cb = liveVerification.cooldownBlocks[0];
      recommendations.push(
        `⏳ 实跑冷却拦截（共 ${liveVerification.cooldownBlocks.length} 次）：首次出现在第 #${cb.step} 步(T${cb.totalCt})，${cb.char} 提前回场尝试施放 ${cb.planned} 时仍余 ${cb.cooldownRem}CT 冷却（T≥${cb.cooldownUntil}可用）。时间轴不会原地干等空拍，请在中间拍安排普攻/蓄力或调整排轴。`
      );
    }
    if (liveVerification.ran && liveVerification.exShortfalls.length > 0) {
      const sf = liveVerification.exShortfalls[0];
      recommendations.push(
        `⚡ 连续高费峰值断档（共 ${liveVerification.exShortfalls.length} 次）：即便从 400 满槽起跑，第 #${sf.step} 步 ${sf.char} 施放 ${sf.planned} 时仅剩 ${sf.have} EX < 所需 ${sf.need} EX（差 ${sf.deficit} EX）；请打散连续高费技能（如将蓄力/回EX插在连续 EX2 之间）。`
      );
    }
    if (emptyBeatCount > 0) {
      recommendations.push(
        `⚠️ 当前编排包含 ${emptyBeatCount} 个空拍：实时战斗与排轴工作台会立刻推进到下一位到场角色，不会按空拍干等 ${emptyBeatCount * ctInterval}CT；请删除空拍或明确安排普攻/蓄力。`
      );
    }
    if (liveVerification.ran && liveVerification.unisonFallbacks.length > 0) {
      const uf = liveVerification.unisonFallbacks[0];
      recommendations.push(
        `🤝 Unison 指令回退（共 ${liveVerification.unisonFallbackStepCount} 步 / ${liveVerification.unisonFallbackCount} 人次）：首次出现在第 #${uf.step} 步(T${uf.totalCt}) ${uf.char}。因当时已无后方队友在赛道上可等待，Unison 自动回退为普攻（实际额外产 EX，与快检按等待零收益的估算不同）；若需合流等待请保证后方存在未到场队友，否则请直接改为普攻/蓄力。`
      );
    }
    if (liveVerification.ran && liveVerification.rhythmDeviations.length > 0) {
      const rd = liveVerification.rhythmDeviations[0];
      recommendations.push(
        `🔀 实跑节奏偏离：${rd.summary}（理论最短间隔足够仅表示不会迟到，若角色 CT 短于拍间隔则会提前回场并打乱轮换）。`
      );
    }
    if (!exPositive) {
      const deficit = -cycleNet;
      const neededTotalExUp = Math.ceil(deficit * 3.75);
      const perMemberExUp = Math.ceil(neededTotalExUp / Math.min(5, Math.max(1, totalActionsInCycle)));
      recommendations.push(
        `EX 每周期缺口 ${deficit}：若靠装备补足，全队合计需再增加约 +${neededTotalExUp} EX 上升（平均每人约 +${perMemberExUp}），或减少 1 个高耗 EX2 改为 EX1/普攻，或编入シスター・ヴィーナス。`
      );
    }
    for (const mr of memberReports) {
      if (mr.valid && mr.activeInCycle && !mr.ctClosed) {
        const gap = Math.ceil(-mr.ctSurplus);
        const gapHint = mr.worstGapLabel ? `（最紧间隔 ${mr.worstGapLabel}，自然流逝 ${mr.naturalElapsed}CT）` : '';
        if (!mr.atCtFloor && !timeStopReady) {
          const targetCt = Math.max(CT_SHORTEN_FLOOR, mr.effCt - gap);
          const reqPct = Math.ceil((1 - targetCt / mr.baseCt) * 100);
          recommendations.push(
            `${mr.char}（当前有效 ${mr.effCt}CT，缺口 ${gap}CT）${gapHint}：需将 CT 缩短提升至约 ${reqPct}%（当前 ${mr.totalShortenPct}%），或由该区间内的他拍技能/拉条 Sister 提供额外 +${gap} ノーツ前进（若实战先暖机叠满时停，可勾选顶部「时停已完成」）。`
          );
        } else {
          recommendations.push(
            `${mr.char} 已达 5CT 下限${timeStopReady ? '（时停模式）' : ''}，仍差 ${gap}CT${gapHint}：需要该区间内的他拍技能或拉条 Sister（如 ヴィーナス【神光】/ アナ【新春】/ ネーゼマイン【悪戯】等）提供额外 +${gap} ノーツ前进，或拉大相邻出手间隔。`
          );
        }
      }
    }
    for (const cav of caveats) {
      recommendations.push(`ℹ️ ${cav}`);
    }
    if (overflowDetected && exPositive && liveOk) {
      recommendations.push(`检测到周期内 EX 槽可能触顶 400 产生溢出浪费，可尝试将部分普攻/EX1 升级为 EX2 以提高输出或 Buff 覆盖率。`);
    }
    if (recommendations.length === 0) {
      recommendations.push(
        `当前配置在「${timeStopReady ? '时停已完成(固定5CT)' : ctMode === 'max' ? '最坏最大CT' : ctMode === 'avg' ? '均值CT' : '最小CT'}」口径下理论与实跑 ${liveVerification.stepsVerified} 步均稳定通过，可点击「同步到主排轴工作台」展开逐 CT 实况。`
      );
    }
  }

  return {
    timeStopReady,
    ctMode,
    ctInterval,
    cycleCt,
    totalActionsInCycle,
    hasAnyAction,
    emptyBeatCount,
    initEx,
    sisterProfile,
    sisterActiveMode,
    sisterSlotReports,
    effectiveSisterUnisonExPct: sisterUnisonExPct,
    members: memberReports,
    beats: beatReports,
    economics: {
      spent: cycleSpent,
      actionGain: cycleActionGain,
      unisonGain: cycleUnisonGain,
      skillGain: cycleSkillGain,
      sisterGain: cycleSisterGain,
      totalGain: cycleTotalGain,
      net: cycleNet,
      netPerCt: Math.round((cycleNet / cycleCt) * 10) / 10,
      minDipEx: Math.round(liveVerification.ran ? Math.min(minDipEx, liveVerification.minExObserved) : minDipEx),
      overflowDetected,
    },
    allCtClosed,
    exPositive,
    allCooldownOk,
    cooldownViolations,
    liveVerification,
    caveats,
    verdictStatus,
    verdictLabel,
    recommendations,
  };
}

// ============================================================
// 5. Mode 2: Interactive Discrete-Event CT / Notes Timeline Simulator
// ============================================================

function applySisterActiveEffectsInTimeline(sSpec, ctx) {
  const { members, positions, active, buffs, rush, validIndices } = ctx;
  const events = [];
  let exGain = 0;
  let unisonExPct = 0;
  let rushDelta = 0;
  let healPct = 0;
  let pulledToAct = [];
  let buffTargetSlots = null;
  const pullEvents = [];

  // Snapshot pre-move backmost group so Sister skills with BOTH backmost pull & backmost CT shorten (ネーゼマイン【HW】) hit the exact same group!
  const sisValidPos = validIndices.filter((i) => positions[i] != null);
  const sisMaxPos = sisValidPos.length > 0 ? Math.max(...sisValidPos.map((i) => positions[i])) : null;
  const sisBackmostGroup = sisMaxPos != null ? sisValidPos.filter((i) => positions[i] === sisMaxPos) : [];

  for (const ef of sSpec.activeEffects) {
    if (ef.kind === 'ex_instant') {
      exGain += ef.value;
      events.push(`EX +${ef.value}`);
    } else if (ef.kind === 'unison_ex_pct') {
      unisonExPct += ef.value;
      events.push(`合击EX +${ef.value}%`);
    } else if (ef.kind === 'ex_up') {
      const hitNames = [];
      for (const ti of validIndices) {
        if (memberMatchesCondition(members[ti], ef.cond)) {
          buffs[ti].push({
            kind: 'exUp',
            value: ef.value,
            remainingCt: ef.durationCt || 3,
            source: `Sister ${sSpec.name}`,
          });
          hitNames.push(members[ti].char);
        }
      }
      if (hitNames.length) events.push(`EX上昇+${ef.value}(${ef.durationCt}CT)`);
    } else if (ef.kind === 'ct_shorten') {
      if (sSpec.activeText && sSpec.activeText.includes('フルオーバーヒール') && !ctx.fohActive) continue;
      let tgts = [];
      if (ef.scope === 'unison') {
        tgts = active.filter((i) => members[i]?.valid);
      } else if (ef.scope === 'charged') {
        tgts = validIndices.filter((i) => ctx.wasChargedMap?.[i] || ctx.charged?.[i]);
      } else if (ef.scope === 'backmost') {
        tgts = [...sisBackmostGroup];
      } else {
        tgts = validIndices.filter((i) => memberMatchesCondition(members[i], ef.cond));
      }
      for (const ti of tgts) {
        buffs[ti].push({
          kind: 'ctShorten',
          value: ef.pct,
          remainingCt: ef.once ? 99 : ef.durationCt || 5,
          usesLeft: ef.once ? 1 : null,
          source: `Sister ${sSpec.name}`,
        });
      }
      if (tgts.length) events.push(`CT缩短${ef.pct}%×${tgts.length}人`);
    } else if (ef.kind === 'notes_advance') {
      const moved = [];
      if (ef.scope === 'backmost') {
        for (const ti of sisBackmostGroup) {
          if (positions[ti] == null || positions[ti] <= 0) continue;
          const amt = ef.pos15Amount && positions[ti] >= 15 ? ef.pos15Amount : ef.amount;
          const beforeP = positions[ti];
          positions[ti] = Math.max(NOTES_ADVANCE_FLOOR, positions[ti] - amt);
          if (positions[ti] !== beforeP) {
            moved.push(`${members[ti].char} ${beforeP}→${positions[ti]}`);
            pullEvents.push({ slotIdx: ti, to: members[ti].char, from: beforeP, after: positions[ti], amount: amt, minAmt: amt, maxAmt: amt, by: `S:${sSpec.name}` });
            if (ctx.onNotesMove) ctx.onNotesMove(ti, beforeP, positions[ti], false);
          }
        }
      } else {
        const amt = ef.rush100Amount && rush >= 100 ? ef.rush100Amount : ef.amount;
        for (const ti of validIndices) {
          if (positions[ti] == null || positions[ti] <= 0) continue; // skip actors currently at ACT bar
          if (!memberMatchesCondition(members[ti], ef.cond)) continue;
          const beforeP = positions[ti];
          positions[ti] = Math.max(NOTES_ADVANCE_FLOOR, positions[ti] - amt);
          if (positions[ti] !== beforeP) {
            moved.push(`${members[ti].char} ${beforeP}→${positions[ti]}`);
            pullEvents.push({ slotIdx: ti, to: members[ti].char, from: beforeP, after: positions[ti], amount: amt, minAmt: amt, maxAmt: amt, by: `S:${sSpec.name}` });
            if (ctx.onNotesMove) ctx.onNotesMove(ti, beforeP, positions[ti], false);
          }
        }
      }
      if (moved.length) events.push(`拉条: ${moved.join(', ')}`);
      else events.push(`拉条触发(赛道无待推进目标)`);
    } else if (ef.kind === 'warp_backmost_to_front2') {
      // Sister ステラ: active triggers on EX used (acting units at 0CT = rank 1),
      // so 前から2番目 is the 1st distinct on-track CT (distinctOnTrack[0]), and ALL units tied at maxPos warp to it!
      const qualified = ef.reqCond ? validIndices.filter((i) => memberMatchesCondition(members[i], ef.reqCond)).length : validIndices.length;
      if (qualified >= (ef.reqCount || 0)) {
        const distinctOnTrack = [...new Set(validIndices.map((i) => positions[i]).filter((p) => p != null && p > 0))].sort((a, b) => a - b);
        if (distinctOnTrack.length >= 2) {
          const front2Pos = Math.max(NOTES_ADVANCE_FLOOR, distinctOnTrack[0]);
          const maxPos = distinctOnTrack[distinctOnTrack.length - 1];
          const moved = [];
          for (const ti of validIndices) {
            if (positions[ti] === maxPos && positions[ti] > front2Pos) {
              const beforeP = positions[ti];
              positions[ti] = front2Pos;
              moved.push(`${members[ti].char} ${beforeP}→${front2Pos}`);
              pullEvents.push({ slotIdx: ti, to: members[ti].char, from: beforeP, after: front2Pos, isWarp: true, warpTo: front2Pos, by: `S:${sSpec.name}` });
            }
          }
          if (moved.length) events.push(`拉最后方至前2位: ${moved.join('、')}`);
        }
      }
    } else if (ef.kind === 'warp_front2_to_1') {
      // Sister ここあ: triggers on unison_command (ACT bar at 0CT = rank 1),
      // so 前から2番目 is ALL on-track units sharing the smallest pos > 0 (distinctOnTrack[0])!
      // Record "前から2番目以前" (rank 1 at 0CT + rank 2 at distinctOnTrack[0]) BEFORE moving so ATK+150% buffs ONLY them!
      const distinctAll = [...new Set(validIndices.map((i) => positions[i]).filter((p) => p != null))].sort((a, b) => a - b);
      if (distinctAll.length >= 1) {
        const front2Cutoff = distinctAll.length >= 2 ? distinctAll[1] : distinctAll[0];
        buffTargetSlots = validIndices.filter((i) => positions[i] != null && positions[i] <= front2Cutoff);
      }
      const distinctOnTrack = [...new Set(validIndices.map((i) => positions[i]).filter((p) => p != null && p > 0))].sort((a, b) => a - b);
      if (distinctOnTrack.length >= 1) {
        const front2Pos = distinctOnTrack[0];
        const moved = [];
        for (const ti of validIndices) {
          if (positions[ti] === front2Pos) {
            const beforeP = positions[ti];
            positions[ti] = NOTES_ADVANCE_FLOOR;
            moved.push(`${members[ti].char} ${beforeP}→1CT`);
            pullEvents.push({ slotIdx: ti, to: members[ti].char, from: beforeP, after: NOTES_ADVANCE_FLOOR, isWarp: true, warpTo: NOTES_ADVANCE_FLOOR, by: `S:${sSpec.name}` });
          }
        }
        if (moved.length) events.push(`前2位拉1CT: ${moved.join('、')}`);
      }
    } else if (ef.kind === 'warp_front2_to_act') {
      // Sister トリシャ: forced-move ALL allies tied at 前から2番目 (smallest pos > 0) to ACT bar (0CT)!
      // In-game verified: 強制移動 passing TL3 triggers 祝祭礼物 (distinct from ワープ).
      const distinctOnTrack = [...new Set(validIndices.map((i) => positions[i]).filter((p) => p != null && p > 0))].sort((a, b) => a - b);
      if (distinctOnTrack.length >= 1) {
        const front2Pos = distinctOnTrack[0];
        const moved = [];
        for (const ti of validIndices) {
          if (positions[ti] === front2Pos) {
            const beforeP = positions[ti];
            positions[ti] = 0;
            pulledToAct.push(ti);
            moved.push(`${members[ti].char}(${beforeP}CT→0CT)`);
            if (ctx.onNotesMove) ctx.onNotesMove(ti, beforeP, 0, false);
          }
        }
        if (moved.length) events.push(`强制拉 ${moved.join('、')} 合击`);
      }
    } else if (ef.kind === 'rush_gain') {
      rushDelta += ef.value;
      events.push(`RUSH +${ef.value}`);
    } else if (ef.kind === 'heal_hp') {
      healPct += ef.value;
      events.push(`HP +${ef.value}%`);
    }
  }

  return { exGain, unisonExPct, rushDelta, healPct, pulledToAct, buffTargetSlots, pullEvents, events };
}

/**
 * Determine whether a member counts as Total War advantage for the 0-RUSH rule (`raidAdvRushOnly`).
 * Sub-attribute and God attribute ONLY affect Total War shield cutting (`raidEngine.js`),
 * NOT 0-RUSH: only the card's main attribute or race satisfies adv1/adv2 for RUSH gain.
 */
function isMemberRaidRushAdv(member, advCond) {
  if (!member?.valid || !advCond) return false;
  if (ATTRIBUTES.includes(advCond)) {
    return member.attribute === advCond;
  }
  if (['人間', '神族', '魔族'].includes(advCond)) {
    return String(member.race || '').includes(advCond);
  }
  return false;
}

export function simulateTimeline(dbIndex, team, loopConfig, damageEval = null, raidConfig = null, battle = null) {
  const sisterProfile = extractSisterLoopProfile(team, dbIndex);
  const members = buildLoopMembers(dbIndex, team, loopConfig, damageEval, sisterProfile);
  const tl = (loopConfig && loopConfig.timeline) || {};
  const timeStopReady = Boolean(loopConfig && loopConfig.timeStopReady);
  const enableStepCtOverride = loopConfig?.showStepCt !== false;

  const maxSteps = battle ? battle.maxSteps : Math.max(5, Math.min(80, Number(tl.steps) || 16));
  const ctMode = tl.ctMode || 'max';
  const rocketStart = tl.rocketStart || 'PERFECT';
  const rocketAdv = ROCKET_START_ADVANCE[rocketStart] ?? 10;
  const autoDowngradeOnLowEx = tl.autoDowngradeOnLowEx !== false;
  const fohActive = tl.fohActive !== false;
  const raidAdv1 = raidConfig?.adv1 || '';
  const raidAdv2 = raidConfig?.adv2 || '';
  const raidEnemies = Math.max(1, Math.min(5, Number(raidConfig?.enemies) || 5));
  const rawStunnedEnemies =
    tl.stunnedEnemies !== undefined && tl.stunnedEnemies !== '' && tl.stunnedEnemies !== null
      ? Number(tl.stunnedEnemies)
      : raidEnemies;
  const stunnedEnemies = Math.max(0, Math.min(raidEnemies, Math.floor(rawStunnedEnemies)));
  const assumeStunBreak = Boolean(tl.assumeStunBreak);
  const raidRushFilterActive = Boolean(tl.raidAdvRushOnly && (raidAdv1 || raidAdv2));
  const isMemberRaidAdvNow = (idx) => {
    if (!raidRushFilterActive) return true;
    const mm = members[idx];
    if (!mm?.valid) return false;
    return isMemberRaidRushAdv(mm, raidAdv1) || isMemberRaidRushAdv(mm, raidAdv2);
  };
  const sisterActiveMode = tl.sisterActiveMode || 'auto'; // 'auto' | 'manual' | 'off'
  const sisterInitGaugePct = tl.sisterInitGauge !== '' && tl.sisterInitGauge != null ? Math.max(0, Math.min(100, Number(tl.sisterInitGauge))) : 20;
  const manualSisterUnisonExPct =
    tl.sisterUnisonExPct !== '' && tl.sisterUnisonExPct != null ? Number(tl.sisterUnisonExPct) : null;

  // Initial positions (respects manual overrides including 0CT = immediate ACT bar, Sister first-turn CT passives, and timeStopReady compact start)
  const initPosInput = tl.initPositions || [];
  const positions = members.map((m, i) => {
    if (!m.valid) return null;
    if (initPosInput[i] !== '' && initPosInput[i] != null && Number.isFinite(Number(initPosInput[i]))) {
      return Math.max(0, Number(initPosInput[i]));
    }
    const baseRaw =
      m.sisterFirstFastest || m.enchantFastestCt
        ? m.ctMin
        : ctMode === 'min'
        ? m.ctMin
        : ctMode === 'avg'
        ? Math.round((m.ctMin + m.ctMax) / 2)
        : m.ctMax;
    const afterPassive = baseRaw + (m.sisterFirstCtDelta || 0) + (m.equipFirstCtDelta || 0) - rocketAdv;
    const clamped = Math.max(1, afterPassive);
    return timeStopReady ? Math.min(CT_SHORTEN_FLOOR, clamped) : clamped;
  });

  // Active timed/one-shot buffs per member
  const buffs = [[], [], [], [], []];
  const charged = [false, false, false, false, false];
  const chargeUses = [0, 0, 0, 0, 0];
  const superCharged = [false, false, false, false, false];
  const stealthRemainingCt = [0, 0, 0, 0, 0];
  const stealth = [false, false, false, false, false];
  const firstChargeShortenUsed = [false, false, false, false, false];

  const grantStealthTo = (ti, durCt = 40) => {
    // Kurusta rule: ※ステルス状態：味方が1人だけの状態では発動しない
    if (validIndices.length < 2 || ti < 0 || ti >= 5) return;
    stealthRemainingCt[ti] = Math.max(stealthRemainingCt[ti], Math.max(1, Number(durCt) || 40));
    stealth[ti] = true;
  };
  const clearStealthAt = (ti) => {
    if (ti < 0 || ti >= 5) return;
    stealthRemainingCt[ti] = 0;
    stealth[ti] = false;
  };

  const grantChargeState = (ti, uses = 1, isSuper = false) => {
    if (ti < 0 || ti >= 5) return;
    if (isSuper) {
      chargeUses[ti] = Math.max(chargeUses[ti], Math.max(1, Number(uses) || 2));
      superCharged[ti] = true;
      charged[ti] = true;
    } else {
      chargeUses[ti] = Math.max(chargeUses[ti], Math.max(1, Number(uses) || 1));
      charged[ti] = true;
    }
  };
  const consumeOneChargeAction = (ti) => {
    if (ti < 0 || ti >= 5) return;
    if (chargeUses[ti] > 0) {
      chargeUses[ti] -= 1;
      if (chargeUses[ti] <= 0) {
        chargeUses[ti] = 0;
        superCharged[ti] = false;
      }
      charged[ti] = chargeUses[ti] > 0;
    } else {
      charged[ti] = false;
      superCharged[ti] = false;
    }
  };

  // Seed one-shot Sister passives (花織 EX cost -20%, いろは RUSH x2)
  for (let i = 0; i < 5; i++) {
    const m = members[i];
    if (!m.valid) continue;
    if (m.sisterFirstExCostReducePct > 0) {
      buffs[i].push({
        kind: 'exPctReduce',
        value: m.sisterFirstExCostReducePct,
        remainingCt: null,
        usesLeft: 1,
        source: 'Sister被动(首技减耗)',
      });
    }
    if (m.sisterFirstRushDouble) {
      buffs[i].push({
        kind: 'rushDouble',
        value: 2,
        remainingCt: null,
        usesLeft: 1,
        source: 'Sister被动(首动RUSH×2)',
      });
    }
  }

  // Sister gauges in real point units (0..maxGauge where maxGauge is 100/150/200/250)
  const sisterMaxGauges = sisterProfile.slots.map((s) => (s ? s.chargeSpeed.maxGauge || 200 : 200));
  const sisterGauges = sisterProfile.slots.map((s, idx) => (s ? (sisterMaxGauges[idx] * sisterInitGaugePct) / 100 : 0));
  const calcSisterGaugePct = (g, max) => (g >= max - 1e-6 ? 100 : Math.min(99, Math.round((g / max) * 100)));
  const formatSisterGaugeInfo = () =>
    sisterProfile.slots.map((s, idx) => {
      if (!s) return null;
      const max = sisterMaxGauges[idx];
      const raw = sisterGauges[idx];
      const isFull = raw >= max - 1e-6;
      const val = isFull ? max : Math.round(raw) >= max ? Math.round(raw * 10) / 10 : Math.round(raw);
      return { val, max, isFull, pct: calcSisterGaugePct(raw, max) };
    });

  // Per-slot cumulative EX cast counters & resolved initial counters (manual `initCounter` wins over `maxInitCounters`)
  const maxInitCounters = Boolean(loopConfig?.maxInitCounters);
  const resolvedInitCounters = resolveSlotInitialCounters(members, loopConfig);
  const sisterPriorTriggers = {};
  const rawSisInitTrigs = Array.isArray(tl.sisterInitTriggers) ? tl.sisterInitTriggers : ['', ''];
  for (let si = 0; si < 2; si++) {
    const spSlot = sisterProfile.slots[si];
    if (!spSlot) continue;
    const sSpec = getSisterCounterSpec(spSlot.name);
    if (!sSpec) continue;
    const rawV = rawSisInitTrigs[si];
    const hasManual = rawV !== '' && rawV != null && Number.isFinite(Number(rawV));
    const val = hasManual
      ? Math.max(0, Math.min(sSpec.max, Math.floor(Number(rawV))))
      : maxInitCounters
      ? sSpec.max
      : sSpec.defaultOff;
    sisterPriorTriggers[spSlot.name] = Math.max(sisterPriorTriggers[spSlot.name] || 0, val);
  }
  // パテル uses the Sister counter input for prior enemy breaks, independent of her active casts.
  let enemyStunBreaks = sisterPriorTriggers[PATER_SISTER] ?? 0;
  const selfEx1Uses = resolvedInitCounters.map((c) => c.priorEx1);
  const selfEx2Uses = resolvedInitCounters.map((c) => c.priorEx2);
  const selfEx2PlusUses = resolvedInitCounters.map((c) => c.priorEx2Plus || 0);
  const getLiveSkillUseCount = (slotIdx, skObj, execName) => {
    const base = String(execName || skObj?.skill || '');
    if (base.startsWith('EX1')) return Math.max(1, selfEx1Uses[slotIdx] || 0);
    if (base.startsWith('EX2+')) return Math.max(1, selfEx2PlusUses[slotIdx] || 0);
    if (base.startsWith('EX2')) return Math.max(1, selfEx2Uses[slotIdx] || 0);
    return skillUseCountsByKey[skObj?.key] || 1;
  };
  const exCastBySlot = [0, 0, 0, 0, 0];
  const tlBlessings = resolvePermanentEx2Blessings(dbIndex, members, selfEx1Uses);
  const ex2BlessingPerEx1 = [...tlBlessings.perEx1];
  const ex2BlessingFloor = [...tlBlessings.floor];

  // Character awake / unique states (all 69 unique-gauge cards!)
  const uniqueStates = members.map((m, idx) => {
    if (!m.valid || !m.uniqueState) return null;
    const u = m.uniqueState;
    const rc = resolvedInitCounters[idx] || {};
    const priorExits = u.maxExitsBeforeVanish > 0 ? Math.max(0, Math.min(u.maxExitsBeforeVanish, rc.priorExits || 0)) : 0;
    const initVanished = u.maxExitsBeforeVanish > 0 && priorExits >= u.maxExitsBeforeVanish;
    const rawInit = m.initAwakeGauge != null ? Math.max(0, Math.min(u.maxGauge, m.initAwakeGauge)) : null;
    const initActive = !initVanished && (Boolean(m.startAwake) || (rawInit !== null && rawInit >= u.maxGauge));
    const priorTr = rc.priorTransitions || 0;
    const shrinkPriorExits = u.shrinkMaxOnExit && priorTr > 0 ? Math.max(0, priorTr - (initActive ? 1 : 0)) : 0;
    const effMaxGauge = u.shrinkMaxOnExit ? Math.max(1, u.maxGauge - shrinkPriorExits) : u.maxGauge;
    const starInitGauge = initVanished ? 0 : Math.max(0, Math.min(effMaxGauge, m.starAbility?.initAwakeGauge || 0));
    const initGauge = initVanished
      ? 0
      : initActive
      ? effMaxGauge
      : rawInit !== null
      ? Math.min(effMaxGauge, rawInit)
      : starInitGauge;
    const initEffectProcs = {};
    if (rc.bonusEffectKind && rc.priorBonusProcs > 0) {
      initEffectProcs[rc.bonusEffectKind] = rc.priorBonusProcs;
    }
    return {
      spec: u,
      gauge: initGauge,
      ...(m.cardKey === NEW_YEAR_KOUREI ? { renki: rc.value } : {}),
      starInitGauge,
      maxGauge: effMaxGauge,
      active: initActive,
      transitions: Math.max(initActive ? 1 : 0, priorTr),
      exits: priorExits + shrinkPriorExits,
      vanished: initVanished,
      procs: 0,
      ctAccum: 0,
      sisterBoostCount: 0,
      rushDoubleProcs: rc.bonusEffectKind === 'enter_rush_double' ? rc.priorBonusProcs || 0 : 0,
      effectProcs: initEffectProcs,
    };
  });
  let healDriveRemainingCt = 0;
  let healDriveOwnerIdx = -1;
  // Real-time Party HP% tracker (100%..300%):
  // - When `fohActive` checkbox is ON: starts at 300% (assumes warmup full overheal)
  // - When `fohActive` checkbox is OFF: starts at 100% + sum(开局OH enchants), dynamically heals up to 300% via heal EX / HoT / 合击回血 / Sister heals!
  const initOverhealFromEnchants = members.reduce((acc, m) => acc + (m?.valid ? m.enchantStartOverhealPct || 0 : 0), 0);
  let partyHpPct = fohActive ? 300 : Math.min(300, 100 + initOverhealFromEnchants);
  let hotHealPctPerCt = 0;
  let hotRemainingCt = 0;
  // Opening FOH starts partyHpPct at 300%, and real-time OH consumption (プリムラ / イングリット / サラン《暴食》)
  // still drops partyHpPct to 100% until healed back up (unless Heal Drive is actively guaranteeing OH/FOH).
  const isFohLive = () => healDriveRemainingCt > 0 || partyHpPct >= 300;
  const isOverhealLive = () => healDriveRemainingCt > 0 || partyHpPct > 100;
  // Track per-slot base EX cooldown (`再使用時間 X CT`): next totalCt when EX1 / EX2 can be used again (-1 = ready)
  const skillCooldownUntilCt = [0, 1, 2, 3, 4].map(() => ({ EX1: -1, EX2: -1 }));
  const applyPartyHealPct = (pct) => {
    if (pct > 0) partyHpPct = Math.min(300, partyHpPct + pct);
  };
  const calcSkillHealPct = (sk) => {
    const spec = resolveSkillHealSpec(sk);
    if (!spec) return 0;
    let total = Number(spec.base) || 0;
    if (spec.coef > 0) {
      if (spec.byDistinctAttr) {
        total += spec.coef * getDistinctAttrCount();
      } else {
        const flt = [spec.tag1, spec.tag2].filter(Boolean);
        const cnt = flt.length
          ? validIndices.filter((ti) => memberMatchesFilter(members[ti], flt)).length
          : validIndices.length;
        total += spec.coef * cnt;
      }
    }
    return total;
  };
  const parseHotHealSpec = (sk) => {
    const txt = String(sk?.fullText || '');
    if (!txt.includes('1CT経過ごとに')) return null;
    const norm = txt
      .replace(/\[通\]\s*(\d+(?:\.\d+)?)％\s*\[EX\]\s*(\d+(?:\.\d+)?)％/g, '$2％')
      .replace(/\[EX\]\s*(\d+(?:\.\d+)?)％/g, '$1％')
      .replace(/\[通\]\s*(\d+(?:\.\d+)?)％/g, '$1％');
    const mHot = norm.match(/1CT経過ごとに([^/。]+?)の味方の数×(\d+(?:\.\d+)?)％回復(?:[（(](\d+)CT[）)])?/);
    if (!mHot) return null;
    const flt = extractConditionTags(mHot[1]);
    const cnt = flt.length ? validIndices.filter((ti) => memberMatchesFilter(members[ti], flt)).length : validIndices.length;
    return { pctPerCt: cnt * (Number(mHot[2]) || 0), durationCt: Number(mHot[3]) || 20 };
  };
  let starCrystalEx = 0;
  let starResonanceLeft = 0;
  let starResonanceOwnerIdx = -1;
  const starResonanceByAttr = {};
  const syncStarResonanceTotal = () => {
    starResonanceLeft = Object.values(starResonanceByAttr).reduce((s, e) => s + (e.left || 0), 0);
  };
  let luvineAttrBonusCt = 0;
  let liliaAttrBonusCt = 0;
  const godRemainingCt = [0, 0, 0, 0, 0];
  const godEnterCount = [0, 0, 0, 0, 0];
  const baseManualSubAttrs = members.map((m) => (m?.valid && ATTRIBUTES.includes(m.subAttr) ? m.subAttr : ''));
  const liveSubAttrSlots = [null, null, null, null, null]; // { attr, remainingCt }
  const reAdventCharges = [0, 0, 0, 0, 0];
  const starMark = { active: false, lv: 0, remainingCt: 0, seals: new Set(), rainbowCount: 0, ownerIdx: -1 };
  const enlightenment = { lv: 0, ownerIdx: -1 };
  const sashaMochi = {
    count: 0,
    max: 10,
    ownerIdx: members.findIndex((m) => m?.valid && m.char === 'サーシャ' && m.face === '雨のち新春晴れ'),
  };
  const abyssBomb = {
    lv: 0,
    maxLv: 10,
    active: false,
    remainingCt: 0,
    pos: 0,
    swept: false,
    ownerIdx: members.findIndex((m) => m?.valid && isAbyssMember(m)),
  };
  const festiveBell = {
    lv: 0,
    maxLv: 15,
    ownerIdx: members.findIndex((m) => m?.valid && m.char === 'ヴィーナス' && m.face === '祝祭のフィクサー'),
    presents: [null, null, null, null, null], // per-lane { pos: 3, remainingCt }
    pendingContacts: [], // { slotIdx, fromPos, toPos } queued by in-CT pulls; resolved at next CT start (dt >= 1)
    atkBuffs: [], // { slotIdx, remainingCt } (+100% ATK 20CT on ATK/SPD present contact)
  };
  const reincarnation = {
    lv: 0,
    maxLv: 3,
    ownerIdx: members.findIndex((m) => m?.valid && m.char === 'ラクシャ' && m.face === '円環の守護天使'),
  };
  const delusion = {
    lv: 0,
    maxLv: 7,
    ownerIdx: members.findIndex((m) => m?.valid && m.char === 'イクシリオン《色欲》' && m.face === '営みを愛する魔将'),
  };
  const craving = {
    lv: 0,
    maxLv: 7,
    rushAccum: 0,
    ownerIdx: members.findIndex((m) => m?.valid && m.char === 'カティア《強欲》' && m.face === '野望を抱く魔将'),
  };
  const glory = { active: false, lv: 0, val: 0, remainingCt: 0, ownerIdx: -1 };
  const suppression = { active: false, lv: 0, remainingCt: 0, ownerIdx: -1 };
  const collapse = { active: false, lv: 0, val: 0, remainingCt: 0, ownerIdx: -1 };
  const overRush = { active: false, remainingCt: 0, ownerIdx: -1 };
  // One battlefield, one expiry. Only deployment history survives replacement.
  const flameZone = { ownerIdx: -1, frontLine: 14, procs: 0 };
  const inkOwner = members.findIndex((m) => m?.valid && m.cardKey === NEW_YEAR_PATER);
  const inkFronts = inkOwner < 0 ? null : inkFrontsForLevel(resolvedInitCounters[inkOwner].value);
  let activeZone = inkOwner < 0 ? null : 'ink';
  let zoneRemainingCt = activeZone ? 40 : 0;
  const snapshotInk = () => activeZone === 'ink'
    ? { ownerIdx: inkOwner, remainingCt: zoneRemainingCt, fronts: [...inkFronts], lv: inkLevel(inkFronts) }
    : null;
  const snapshotFlame = () => activeZone === 'flame'
    ? { ownerIdx: flameZone.ownerIdx, remainingCt: zoneRemainingCt, frontLine: flameZone.frontLine }
    : null;
  // The manual sheet may be a copy of a specific step. Only the player's
  // global choice feeds the axis. Apply each actor's enemy-count limit last.
  const enemyCountGlobal = damageEval?.enemyCountGlobal ?? raidEnemies;
  const defaultTargetNum = Math.min(enemyCountGlobal, damageEval?.defaultTargetNum ?? damageEval?.targetGlobalNum ?? 3);
  const actorEnemyCounts = members.map((_, i) => damageEval?.charResults?.[i]?.enemyCount ?? enemyCountGlobal);
  const targetNotesOf = (enemy) => damageEval?.enemyNotes?.[enemy - 1] ??
    (enemy === defaultTargetNum ? damageEval?.targetNotes ?? '' : '');
  const renkiOwner = members.findIndex((m) => m?.valid && m.cardKey === NEW_YEAR_KOUREI);
  const gluttonyFeast = { active: false, remainingCt: 0, ownerIdx: -1, stacks: [] }; // stacks: remainingCt[]
  const timedAwakeBuffStacks = []; // { slotIdx, skillName, remainingCt }
  const castEx2PlusCount = [0, 0, 0, 0, 0];
  let castEx2PlusOnLastStep = [false, false, false, false, false];
  const sisterActiveTriggerCounts = {}; // sisterName -> count
  const unisonExFlatBuffs = [];
  const pendingExRefunds = [];
  const skillUseCountsByKey = {};
  const initAwakeEvents = [];
  const enemyStatusApplications = { 萎縮: [], 混乱: [], 百合: [], 融解: [], 魔障: [], 帯電: [], ATKダウン: [] };
  const currentLilyLanes = () => [...new Set(enemyStatusApplications.百合.flatMap((g) => g.lanes))].sort((a, b) => a - b);
  const getEnemyStatusCount = (statusKey) => {
    const arr = enemyStatusApplications[statusKey];
    if (!arr || arr.length === 0) return 0;
    // Unpinned legacy EX1 loops estimate successive waves covering new enemies.
    // With explicit EX1 targeting the actual union controls the four-enemy gate.
    if (statusKey === '百合' && arr.some((g) => g.pinned)) return currentLilyLanes().length;
    let sum = 0;
    for (const item of arr) {
      if (item.remainingCt > 0) sum += item.enemiesAdded;
    }
    return Math.min(raidEnemies, sum);
  };

  const syncLiveMemberAttrStates = () => {
    for (let idx = 0; idx < 5; idx++) {
      if (!members[idx]?.valid) continue;
      const gSub = liveSubAttrSlots[idx];
      members[idx].subAttr = (gSub && gSub.remainingCt > 0 ? gSub.attr : '') || baseManualSubAttrs[idx] || '';
      const hasGodOnEnter = Boolean(uniqueStates[idx]?.spec?.onEnterEffects.some((e) => e.kind === 'god_attr'));
      if (hasGodOnEnter) {
        members[idx].god = godRemainingCt[idx] > 0;
      }
    }
  };

  const advanceGlobalTimedStates = (deltaCt) => {
    if (deltaCt <= 0) return;
    if (hotRemainingCt > 0 && hotHealPctPerCt > 0) {
      const hotTicks = Math.min(deltaCt, hotRemainingCt);
      applyPartyHealPct(hotTicks * hotHealPctPerCt);
      hotRemainingCt = Math.max(0, hotRemainingCt - deltaCt);
      if (hotRemainingCt <= 0) hotHealPctPerCt = 0;
    }
    if (healDriveRemainingCt > 0) healDriveRemainingCt = Math.max(0, healDriveRemainingCt - deltaCt);
    if (luvineAttrBonusCt > 0) luvineAttrBonusCt = Math.max(0, luvineAttrBonusCt - deltaCt);
    if (liliaAttrBonusCt > 0) liliaAttrBonusCt = Math.max(0, liliaAttrBonusCt - deltaCt);
    for (const key of Object.keys(enemyStatusApplications)) {
      enemyStatusApplications[key] = enemyStatusApplications[key]
        .map((it) => ({ ...it, remainingCt: it.remainingCt - deltaCt }))
        .filter((it) => it.remainingCt > 0);
    }
    for (let idx = 0; idx < 5; idx++) {
      if (godRemainingCt[idx] > 0) godRemainingCt[idx] = Math.max(0, godRemainingCt[idx] - deltaCt);
      if (stealthRemainingCt[idx] > 0) {
        stealthRemainingCt[idx] = Math.max(0, stealthRemainingCt[idx] - deltaCt);
        if (stealthRemainingCt[idx] <= 0) stealth[idx] = false;
      }
      if (liveSubAttrSlots[idx]) {
        liveSubAttrSlots[idx].remainingCt = Math.max(0, liveSubAttrSlots[idx].remainingCt - deltaCt);
        if (liveSubAttrSlots[idx].remainingCt <= 0) liveSubAttrSlots[idx] = null;
      }
    }
    syncLiveMemberAttrStates();
    if (starMark.active) {
      starMark.remainingCt = Math.max(0, starMark.remainingCt - deltaCt);
      if (starMark.remainingCt <= 0) {
        starMark.active = false;
        starMark.lv = 0;
        starMark.seals.clear();
        starMark.rainbowCount = 0;
      }
    }
    if (glory.active) {
      glory.remainingCt = Math.max(0, glory.remainingCt - deltaCt);
      if (glory.remainingCt <= 0) {
        glory.active = false;
        glory.lv = 0;
        glory.val = 0;
      }
    }
    if (suppression.active) {
      suppression.remainingCt = Math.max(0, suppression.remainingCt - deltaCt);
      if (suppression.remainingCt <= 0) {
        suppression.active = false;
        suppression.lv = 0;
      }
    }
    if (collapse.active) {
      collapse.remainingCt = Math.max(0, collapse.remainingCt - deltaCt);
      if (collapse.remainingCt <= 0) {
        collapse.active = false;
        collapse.lv = 0;
        collapse.val = 0;
      }
    }
    if (overRush.active) {
      overRush.remainingCt = Math.max(0, overRush.remainingCt - deltaCt);
      if (overRush.remainingCt <= 0) overRush.active = false;
    }
    if (gluttonyFeast.active) {
      gluttonyFeast.remainingCt = Math.max(0, gluttonyFeast.remainingCt - deltaCt);
      if (gluttonyFeast.remainingCt <= 0) gluttonyFeast.active = false;
    }
    for (let k = gluttonyFeast.stacks.length - 1; k >= 0; k--) {
      gluttonyFeast.stacks[k] -= deltaCt;
      if (gluttonyFeast.stacks[k] <= 0) gluttonyFeast.stacks.splice(k, 1);
    }
    for (let k = timedAwakeBuffStacks.length - 1; k >= 0; k--) {
      timedAwakeBuffStacks[k].remainingCt -= deltaCt;
      if (timedAwakeBuffStacks[k].remainingCt <= 0) timedAwakeBuffStacks.splice(k, 1);
    }
    if (abyssBomb.active) {
      abyssBomb.pos += deltaCt;
      abyssBomb.remainingCt = Math.max(0, abyssBomb.remainingCt - deltaCt);
      if (!abyssBomb.swept && abyssBomb.pos >= 5) {
        abyssBomb.swept = true;
        abyssBomb.lv = Math.min(abyssBomb.maxLv, abyssBomb.lv + raidEnemies);
      }
      if (abyssBomb.remainingCt <= 0 || abyssBomb.pos >= 30) {
        abyssBomb.active = false;
      }
    }
    for (let k = festiveBell.atkBuffs.length - 1; k >= 0; k--) {
      festiveBell.atkBuffs[k].remainingCt -= deltaCt;
      if (festiveBell.atkBuffs[k].remainingCt <= 0) festiveBell.atkBuffs.splice(k, 1);
    }
  };

  // Advance surviving (unconsumed) TL3 festive presents AFTER checking mid-step natural-move contacts
  // so a unit crossing TL3 before a present expires still triggers it even if the step ends after expiration.
  const advanceFestivePresents = (deltaCt) => {
    if (!(deltaCt > 0)) return;
    for (let pi = 0; pi < 5; pi++) {
      if (festiveBell.presents[pi]) {
        festiveBell.presents[pi].remainingCt = Math.max(0, festiveBell.presents[pi].remainingCt - deltaCt);
        if (festiveBell.presents[pi].remainingCt <= 0) festiveBell.presents[pi] = null;
      }
    }
  };

  const applyFestivePresentTrigger = (slotIdx, awakeEventsBag, exRef, opts = null) => {
    festiveBell.lv = Math.min(festiveBell.maxLv, festiveBell.lv + 1);
    const elapsedAfterContact = Math.max(0, Number(opts?.elapsedAfterContact) || 0);
    const tm = members[slotIdx];
    const prof = tm?.profession || '';
    let effectTxt = '';
    if (prof === 'アタック' || prof === 'スピード') {
      const remCt = Math.round(Math.max(0, 20 - elapsedAfterContact) * 10000) / 10000;
      if (remCt > 0) {
        festiveBell.atkBuffs.push({ slotIdx, remainingCt: remCt });
        effectTxt = elapsedAfterContact > 0 ? `${tm.char} ATK+100%(20CT,余${remCt}CT)` : `${tm.char} ATK+100%(20CT)`;
      } else {
        effectTxt = `${tm.char} ATK+100%(20CT,到场前已到期)`;
      }
    } else if (prof === 'サポート') {
      if (exRef?.addEx) exRef.addEx(10, '礼物接触(SUP)', `${tm.char} 接触礼物 → EX+10`);
      effectTxt = '全队EX+10';
    } else if (prof === 'ディフェンス' || prof === 'ヒール') {
      buffs[slotIdx].push({
        kind: 'ctShorten',
        value: 10,
        remainingCt: null,
        usesLeft: 1,
        source: 'ヴィーナス 礼物',
      });
      effectTxt = `${tm.char} 行动CT-10%(1次)`;
    }
    if (awakeEventsBag) {
      const deferTag = opts?.fromPending ? '(CT开始结算)' : '';
      awakeEventsBag.push({
        slotIdx: festiveBell.ownerIdx,
        char: members[festiveBell.ownerIdx]?.char || 'ヴィーナス',
        stateName: '祝祭礼物',
        kind: 'festive_present_trigger',
        targetSlotIdx: slotIdx,
        targetChar: tm?.char || `槽${slotIdx + 1}`,
        fromPending: Boolean(opts?.fromPending),
        bellLvAfter: festiveBell.lv,
        effectTxt,
        text: `${tm?.char || `槽${slotIdx + 1}`} 接触TL3礼物${deferTag} → 聖鐘LV${festiveBell.lv}${effectTxt ? ` · ${effectTxt}` : ''}`,
      });
    }
  };

  const checkFestivePresentContact = (slotIdx, oldPos, newPos, isWarp, awakeEventsBag, exRef, opts = null) => {
    if (isWarp || festiveBell.ownerIdx < 0 || slotIdx === festiveBell.ownerIdx) return;
    const pres = festiveBell.presents[slotIdx];
    if (!pres || pres.remainingCt <= 0) return;
    const targetPos = pres.pos ?? 3;
    const lo = Math.min(oldPos, newPos);
    const hi = Math.max(oldPos, newPos);
    if (oldPos === newPos || lo > targetPos || hi < targetPos) return;
    if (opts?.presentRemAtContact != null && opts.presentRemAtContact <= 0) return;
    // Consume present on lane (strictly once); in-CT pulls defer resolution until the start of the next CT!
    festiveBell.presents[slotIdx] = null;
    if (opts?.deferToNextCtStart) {
      festiveBell.pendingContacts.push({ slotIdx, fromPos: oldPos, toPos: newPos });
      return;
    }
    applyFestivePresentTrigger(slotIdx, awakeEventsBag, exRef, opts);
  };

  const formatExtraStates = () => {
    const srOwner = members.findIndex((m) =>
      m?.valid && m.uniqueState?.onEnterEffects?.some((e) => String(e.kind || '').startsWith('star_resonance_'))
    );
    const srUs = srOwner >= 0 ? uniqueStates[srOwner] : null;
    const srSpec = srUs?.spec?.onEnterEffects?.find((e) => String(e.kind || '').startsWith('star_resonance_')) || null;
    const srByAttrSnap = {};
    for (const [attr, e] of Object.entries(starResonanceByAttr)) {
      const ownerUs = e.ownerIdx >= 0 ? uniqueStates[e.ownerIdx] : null;
      const ownerSpec = ownerUs?.spec?.onEnterEffects?.find((ef) => ef.kind === e.kind) || null;
      srByAttrSnap[attr] = {
        left: e.left || 0,
        procs: ownerUs ? ownerUs.effectProcs?.[e.kind] || 0 : 0,
        maxProcs: ownerSpec ? ownerSpec.maxProcs || 2 : 2,
        stateName: e.stateName || '',
        char: e.ownerIdx >= 0 ? members[e.ownerIdx]?.char || '' : '',
      };
    }
    return {
      enlightenmentLv: enlightenment.ownerIdx >= 0 ? enlightenment.lv : 0,
      sashaMochi: sashaMochi.ownerIdx >= 0 ? sashaMochi.count : null,
      burstLv: abyssBomb.ownerIdx >= 0 ? abyssBomb.lv : null,
      bellLv: festiveBell.ownerIdx >= 0 ? festiveBell.lv : null,
      reincarnationLv: reincarnation.ownerIdx >= 0 ? reincarnation.lv : 0,
      delusionLv: delusion.ownerIdx >= 0 ? delusion.lv : 0,
      cravingLv: craving.ownerIdx >= 0 ? craving.lv : 0,
      glory: glory.active ? { lv: glory.lv, val: glory.val, remainingCt: glory.remainingCt } : null,
      suppression: suppression.active ? { lv: suppression.lv, remainingCt: suppression.remainingCt } : null,
      collapse: collapse.active ? { lv: collapse.lv, val: collapse.val, remainingCt: collapse.remainingCt } : null,
      overRush: overRush.active ? { remainingCt: overRush.remainingCt } : null,
      flameZone: snapshotFlame(),
      inkZone: snapshotInk(),
      renki: uniqueStates[renkiOwner]?.renki ?? null,
      healDriveRemainingCt,
      gluttonyFeastStacks: gluttonyFeast.stacks.length,
      starCrystalEx,
      starResonanceLeft,
      starResonanceByAttr: srByAttrSnap,
      starResonanceProcs: srUs && srSpec ? srUs.effectProcs?.[srSpec.kind] || 0 : 0,
      starResonanceMaxProcs: srSpec ? srSpec.maxProcs || 2 : 0,
    };
  };

  const validIndices = members.map((m, i) => (m.valid ? i : -1)).filter((i) => i >= 0);
  const rightmostValidIdx = validIndices.length > 0 ? validIndices[validIndices.length - 1] : 4;
  const distinctMainAttrs = new Set(validIndices.map((i) => members[i].attribute).filter(Boolean)).size;
  const accAttrInfoTl = countAccessoryAttrBonus(members);
  const accAttrBonusTl = accAttrInfoTl.count;
  const getDistinctAttrCount = () => {
    syncLiveMemberAttrStates();
    const s = new Set();
    for (const i of validIndices) {
      if (members[i].attribute && ATTRIBUTES.includes(members[i].attribute)) s.add(members[i].attribute);
      if (members[i].subAttr && ATTRIBUTES.includes(members[i].subAttr)) s.add(members[i].subAttr);
    }
    const skBonus = (luvineAttrBonusCt > 0 ? 1 : 0) + (liliaAttrBonusCt > 0 ? 2 : 0);
    return Math.min(6, s.size + accAttrBonusTl + skBonus);
  };
  // Initialize member god flags to false for auto-god awake units until they enter 神光/創世状態 (unless init awake)
  syncLiveMemberAttrStates();

  // Helper: pull front-2+ matching on-track allies to the front-1 ally's position (e.g. フィオナ《魔王》 魔王状態)
  const applyPullToFront1 = (ef, m, u) => {
    const onTrack = validIndices.filter((ti) => positions[ti] != null && positions[ti] > 0);
    if (onTrack.length < 2) return { pulledEvents: [], targetPos: null };
    const minPos = Math.min(...onTrack.map((ti) => positions[ti]));
    const targetPos = Math.max(NOTES_ADVANCE_FLOOR, minPos);
    const pulledEvents = [];
    for (const ti of onTrack) {
      if (positions[ti] <= targetPos) continue;
      if (ef.filter.length > 0 && !memberMatchesFilter(members[ti], ef.filter)) continue;
      const bp = positions[ti];
      positions[ti] = targetPos;
      pulledEvents.push({
        slotIdx: ti,
        to: members[ti].char,
        from: bp,
        after: targetPos,
        by: `${m.char}「${u.name}」`,
      });
    }
    return { pulledEvents, targetPos };
  };

  // Helper to apply on-enter effects when member `idx` transitions into their awake/unique state
  const triggerUniqueStateEnter = (idx, eventBag, exRef, isInit = false, postReturnPullBag = null) => {
    const us = uniqueStates[idx];
    if (!us) return;
    const m = members[idx];
    const u = us.spec;
    us.procs += 1;
    const notes = [];
    const deferredPulls = [];

    const sd = m.starAbility?.stateDurationDeltas || {};

    for (const ef of u.onEnterEffects) {
      if (ef.maxProcs && (us.effectProcs[ef.kind] || 0) >= ef.maxProcs) {
        const capNameMap = {
          star_resonance_thunder: '星力共鳴[雷]',
          star_resonance_water: '星力共鳴[水]',
          enter_ex_by_subattr: '副属性回EX',
          enter_rush_double: 'RUSH×2',
          enter_barrier: `${ef.hits || 7}回屏障`,
        };
        notes.push(`${capNameMap[ef.kind] || ef.label}已达上限(${ef.maxProcs}/${ef.maxProcs})`);
        continue;
      }
      if (ef.kind === 'heal_drive') {
        const hdDur = Math.max(1, (ef.durationCt || 15) + (sd.healDrive || 0));
        healDriveRemainingCt = Math.max(healDriveRemainingCt, hdDur);
        healDriveOwnerIdx = idx;
        notes.push(`ヒールドライブ(${hdDur}CT)`);
      } else if (ef.kind === 'god_attr') {
        const baseDur = Math.max(1, (ef.baseDurationCt || 15) + (sd.godAttr || 0));
        const dur = Math.max(ef.minDurationCt || 5, baseDur - (ef.decayPerEnter || 3) * godEnterCount[idx]);
        godEnterCount[idx] += 1;
        godRemainingCt[idx] = Math.max(godRemainingCt[idx], dur);
        syncLiveMemberAttrStates();
        notes.push(`✨神属性(${dur}CT)`);
      } else if (ef.kind === 'enter_star_mark') {
        const initSeals = Math.max(0, m.starAbility?.starMarkInitSeals || 0);
        if (!starMark.active) {
          starMark.active = true;
          starMark.lv = isInit && timeStopReady ? 4 : 1;
          starMark.seals.clear();
          starMark.rainbowCount = initSeals;
        }
        starMark.ownerIdx = idx;
        starMark.remainingCt = ef.durationCt || 40;
        notes.push(`元素の星紋 LV${starMark.lv}(${starMark.remainingCt}CT${initSeals > 0 ? `,初始印+${initSeals}` : ''})`);
      } else if (ef.kind === 'enlightenment_lv') {
        enlightenment.ownerIdx = idx;
        enlightenment.lv = Math.min(ef.maxLv || 10, enlightenment.lv + 1);
        notes.push(`天啓LV${enlightenment.lv}`);
      } else if (ef.kind === 'sasha_mochi') {
        sashaMochi.ownerIdx = idx;
        sashaMochi.count = Math.min(ef.maxVal || 10, sashaMochi.count + (ef.delta || 3));
        notes.push(`新春晴餅+${ef.delta || 3}→${sashaMochi.count}`);
      } else if (ef.kind === 'abyss_bomb') {
        abyssBomb.ownerIdx = idx;
        abyssBomb.active = true;
        abyssBomb.remainingCt = ef.durationCt || 30;
        abyssBomb.pos = 0;
        abyssBomb.swept = false;
        notes.push(`設置シェアハートボンバー(${abyssBomb.remainingCt}CT, 爆裂LV${abyssBomb.lv})`);
      } else if (ef.kind === 'festive_present') {
        festiveBell.ownerIdx = idx;
        const pDur = ef.durationCt || 30;
        const pPos = ef.pos || 3;
        const placedNames = [];
        for (const oi of validIndices) {
          if (oi === idx) continue;
          festiveBell.presents[oi] = { pos: pPos, remainingCt: pDur };
          placedNames.push(members[oi].char);
        }
        notes.push(`設置TL${pPos}礼物(${pDur}CT, ${placedNames.length}轨, 聖鐘LV${festiveBell.lv})`);
      } else if (ef.kind === 'reincarnation_lv') {
        reincarnation.ownerIdx = idx;
        reincarnation.lv = Math.min(ef.maxLv || 3, reincarnation.lv + 1);
        notes.push(`輪廻LV${reincarnation.lv}`);
      } else if (ef.kind === 'delusion_lv') {
        delusion.ownerIdx = idx;
        delusion.lv = Math.min(ef.maxLv || 7, delusion.lv + 1);
        notes.push(`妄想LV${delusion.lv}`);
      } else if (ef.kind === 'craving_lv') {
        craving.ownerIdx = idx;
        craving.lv = Math.min(ef.maxLv || 7, craving.lv + 1);
        notes.push(`渇望LV${craving.lv}`);
      } else if (ef.kind === 'enter_glory') {
        const gDur = Math.max(1, (ef.durationCt || 40) + (sd.glory || 0));
        glory.ownerIdx = idx;
        if (!glory.active) {
          glory.active = true;
          glory.val = 0;
          glory.lv = 1;
          glory.remainingCt = gDur;
        }
        notes.push(`威光LV${glory.lv}(${glory.remainingCt}CT)`);
      } else if (ef.kind === 'enter_suppression') {
        const sDur = Math.max(1, (ef.durationCt || 30) + (sd.suppression || 0));
        suppression.ownerIdx = idx;
        suppression.active = true;
        suppression.lv = Math.min(3, suppression.lv + 1);
        suppression.remainingCt = sDur;
        notes.push(`制圧LV${suppression.lv}(${suppression.remainingCt}CT)`);
      } else if (ef.kind === 'enter_collapse') {
        const cDur = Math.max(1, (ef.durationCt || 30) + (sd.collapse || 0));
        collapse.ownerIdx = idx;
        if (!collapse.active) {
          collapse.active = true;
          collapse.val = 0;
          collapse.lv = 1;
          collapse.remainingCt = cDur;
        }
        notes.push(`崩壊LV${collapse.lv}(${collapse.remainingCt}CT)`);
      } else if (ef.kind === 'enter_over_rush') {
        const orDur = Math.max(1, (ef.durationCt || 25) + (sd.overRush || 0));
        overRush.ownerIdx = idx;
        overRush.active = true;
        overRush.remainingCt = orDur;
        notes.push(`オーバーラッシュ(${overRush.remainingCt}CT)`);
      } else if (ef.kind === 'sword_dance') {
        if (!isInit || m.initCounter == null) us.renki = Math.min(100, us.renki + 30);
        notes.push(`練気${us.renki}`);
      } else if (ef.kind === 'enter_ink_zone') {
        activeZone = 'ink';
        if (!isInit || m.initCounter == null) {
          for (let k = 0; k < inkFronts.length; k++) inkFronts[k] = Math.max(0, inkFronts[k] - 4);
        }
        zoneRemainingCt = ef.durationCt || 40;
        notes.push(`墨染LV${inkLevel(inkFronts)}（${zoneRemainingCt}CT）`);
      } else if (ef.kind === 'enter_flame_zone') {
        activeZone = 'flame';
        const initFront = m.starAbility?.flameZoneInitFrontLine ?? 14;
        flameZone.ownerIdx = idx;
        flameZone.frontLine = Math.max(5, initFront - flameZone.procs * 4);
        flameZone.procs += 1;
        zoneRemainingCt = ef.durationCt || 40;
        notes.push(`焔界(TL${flameZone.frontLine}~末,${zoneRemainingCt}CT)`);
      } else if (ef.kind === 'enter_timed_awake_buff') {
        timedAwakeBuffStacks.push({ slotIdx: idx, skillName: ef.skillName, remainingCt: ef.durationCt || 20 });
        notes.push(ef.label);
      } else if (ef.kind === 'enter_gluttony_feast') {
        gluttonyFeast.ownerIdx = idx;
        gluttonyFeast.active = true;
        gluttonyFeast.remainingCt = ef.durationCt || 10;
        notes.push(`暴食の饗宴(${gluttonyFeast.remainingCt}CT)`);
      } else if (ef.kind === 'enter_sister_gauge_pct') {
        const pct = Math.max(ef.minPct || 5, ef.initPct / Math.pow(2, us.sisterBoostCount));
        us.sisterBoostCount += 1;
        const boosted = [];
        for (let si = 0; si < 2; si++) {
          if (!sisterProfile.slots[si]) continue;
          const addPts = (sisterMaxGauges[si] * pct) / 100;
          sisterGauges[si] = Math.min(sisterMaxGauges[si], sisterGauges[si] + addPts);
          boosted.push(`S${si + 1}+${Math.round(pct * 10) / 10}%`);
        }
        if (boosted.length) notes.push(`Sister槽(${boosted.join('/')})`);
      } else if (ef.kind === 'enter_unison_ex_flat') {
        unisonExFlatBuffs.push({
          value: ef.value,
          usesLeft: ef.uses,
          ownerIdx: idx,
          requireSelf: Boolean(ef.requireSelf),
          source: `${m.char} ${u.name}`,
        });
        notes.push(ef.label);
      } else if (ef.kind === 'enter_pull_to_front1') {
        if (postReturnPullBag) {
          // Defer until Step 6 finishes placing acting units back on the timeline,
          // so all 5 units (including those who just acted) are pulled into one unison line!
          deferredPulls.push({ idx, m, u, ef });
        } else {
          const { pulledEvents } = applyPullToFront1(ef, m, u);
          if (pulledEvents.length) {
            notes.push(`拉齐1位(一线): ${pulledEvents.map((pe) => `${pe.to} ${pe.from}→${pe.after}`).join('、')}`);
          }
        }
      } else if (ef.kind === 'star_crystal') {
        starCrystalEx = Math.max(starCrystalEx, ef.value);
        const enterNum = Math.min(u.maxExitsBeforeVanish || 2, us.exits + 1);
        notes.push(
          `星力結晶(+${ef.value}EX缓冲${u.maxExitsBeforeVanish ? ` · 限${u.maxExitsBeforeVanish}次第${enterNum}回` : ''})`
        );
      } else if (String(ef.kind || '').startsWith('star_resonance_')) {
        const srAttr = ef.attr || (ef.kind === 'star_resonance_water' ? '水' : '雷');
        us.effectProcs[ef.kind] = (us.effectProcs[ef.kind] || 0) + 1;
        starResonanceByAttr[srAttr] = {
          left: ef.uses || 3,
          ownerIdx: idx,
          pct: ef.pct || 7,
          stateName: u.name,
          kind: ef.kind,
        };
        starResonanceOwnerIdx = idx;
        syncStarResonanceTotal();
        notes.push(`星力共鳴[${srAttr}]×${ef.uses || 3}(${us.effectProcs[ef.kind]}/${ef.maxProcs || 2})`);
      } else if (ef.kind === 'enter_barrier') {
        us.effectProcs[ef.kind] = (us.effectProcs[ef.kind] || 0) + 1;
        notes.push(`${ef.hits || 7}回屏障(${ef.durationCt || 7}CT, ${us.effectProcs[ef.kind]}/${ef.maxProcs || 1})`);
      } else if (ef.kind === 'magic_trick') {
        buffs[idx] = buffs[idx].filter((b) => b.kind !== 'magicTrick');
        buffs[idx].push({ kind: 'magicTrick', value: ef.exPerNormal, remainingCt: ef.durationCt, source: u.name });
        notes.push(`マギトリック(+${ef.exPerNormal}EX/普攻)`);
      } else if (ef.kind === 'left2_return_to_one') {
        const tgts = resolveLoopTargets({ scope: 'left_self', lanes: ef.lanes, filter: ef.filter }, idx, members, positions, []);
        for (const ti of tgts) {
          buffs[ti].push({ kind: 'returnToOne', value: 1, remainingCt: null, usesLeft: 1, source: `${m.char} ${u.name}` });
        }
        if (tgts.length) notes.push(`左2格(${tgts.map((t) => members[t].char).join('/')})下次退1CT`);
      } else if (ef.kind === 'normal_rush_bonus') {
        const nrDur = Math.max(1, (ef.durationCt || 15) + (sd.normalRushBonus || 0));
        buffs[idx].push({ kind: 'normalRushBonus', value: ef.value, remainingCt: nrDur, source: u.name });
        notes.push(`普攻RUSH+${ef.value}(${nrDur}CT)`);
      } else if (ef.kind === 'enter_ex_reduce') {
        const tgts =
          ef.scope === 'self'
            ? [idx]
            : validIndices.filter((ti) => memberMatchesFilter(members[ti], ef.filter));
        for (const ti of tgts) {
          buffs[ti].push({
            kind: ef.unit === 'pct' ? 'exPctReduce' : 'exFlatReduce',
            value: ef.value,
            fromOtherAlly: ti !== idx,
            remainingCt: null,
            usesLeft: 1,
            source: `${m.char} ${u.name}`,
          });
        }
        notes.push(ef.label);
      } else if (ef.kind === 'enter_other_ex_increase') {
        for (const ti of validIndices) {
          if (ti === idx) continue;
          buffs[ti].push({ kind: 'exPctIncrease', value: ef.value, remainingCt: null, usesLeft: 1, source: `${m.char} ${u.name}` });
        }
        notes.push(ef.label);
      } else if (ef.kind === 'enter_ex_by_subattr') {
        us.effectProcs[ef.kind] = (us.effectProcs[ef.kind] || 0) + 1;
        const cnt = validIndices.filter((ti) => Boolean(members[ti].subAttr)).length;
        const g = cnt * ef.coef;
        if (g > 0 && exRef) {
          exRef.addEx(g, `${m.char} ${u.name}`, `副属性×${cnt}`);
          notes.push(`回EX+${g}(${us.effectProcs[ef.kind]}/${ef.maxProcs || 1})`);
        } else {
          notes.push(`副属性回EX+0(${us.effectProcs[ef.kind]}/${ef.maxProcs || 1})`);
        }
      } else if (ef.kind === 'enter_ex_by_ally') {
        const cnt = ef.filter.length
          ? validIndices.filter((ti) => memberMatchesFilter(members[ti], ef.filter)).length
          : validIndices.length;
        const g = cnt * ef.coef;
        if (g > 0 && exRef) {
          exRef.addEx(g, `${m.char} ${u.name}`, `符合队友×${cnt}`);
          notes.push(`回EX+${g}`);
        }
      } else if (ef.kind === 'enter_tropical_absorb') {
        const absorbed = Math.min(30, us.transitions * 10);
        const g = Math.round(absorbed * 0.2);
        if (g > 0 && exRef) {
          exRef.addEx(g, `${m.char} ${u.name}`, `吸收${absorbed}的20%`);
          notes.push(`吸EX+${g}`);
        }
      } else if (ef.kind === 'enter_ct_shorten') {
        const tgts = validIndices.filter((ti) => memberMatchesFilter(members[ti], ef.filter));
        for (const ti of tgts) {
          buffs[ti].push({
            kind: 'ctShorten',
            value: ef.pct,
            remainingCt: ef.once ? 99 : 10,
            usesLeft: ef.once ? 1 : null,
            source: `${m.char} ${u.name}`,
          });
        }
        if (tgts.length) notes.push(ef.label);
      } else if (ef.kind === 'enter_rush_double') {
        const effFilter = [...(ef.filter || [])];
        if (ef.includeSelfSubAttr && members[idx]?.subAttr && !effFilter.includes(members[idx].subAttr)) {
          effFilter.push(members[idx].subAttr);
        }
        const tgts =
          ef.scope === 'self'
            ? [idx]
            : validIndices.filter((ti) => !effFilter.length || memberMatchesFilter(members[ti], effFilter));
        const rdDur = ef.once ? null : Math.max(1, (ef.durationCt || 10) + (sd.rushDouble || 0));
        for (const ti of tgts) {
          // ※この効果は重複しない: replace existing rushDouble from this source instead of stacking duplicates
          buffs[ti] = buffs[ti].filter((b) => !(b.kind === 'rushDouble' && b.source === `${m.char} ${u.name}`));
          buffs[ti].push({
            kind: 'rushDouble',
            value: 2,
            remainingCt: rdDur,
            usesLeft: ef.once ? 1 : null,
            source: `${m.char} ${u.name}`,
          });
        }
        us.effectProcs[ef.kind] = (us.effectProcs[ef.kind] || 0) + 1;
        us.rushDoubleProcs = us.effectProcs[ef.kind];
        const procTag = ef.maxProcs ? `(${us.effectProcs[ef.kind]}/${ef.maxProcs})` : '';
        notes.push(ef.once ? `${ef.label}${procTag}` : `${ef.label}(${rdDur}CT)${procTag}`);
      }
    }
    for (const we of u.whileActiveEffects) {
      notes.push(we.label);
    }
    const eventObj = { slotIdx: idx, char: m.char, stateName: u.name, text: notes.join(' / ') || 'EX2→EX2+' };
    eventBag.push(eventObj);
    if (postReturnPullBag && deferredPulls.length > 0) {
      for (const dp of deferredPulls) {
        postReturnPullBag.push({ ...dp, eventObj });
      }
    }
    // イクシリオン《色欲》 passive: whenever any OTHER party member with a unique gauge enters awake state, 妄想LV+1 (max 7)
    if (!isInit && delusion.ownerIdx >= 0 && idx !== delusion.ownerIdx && delusion.lv < delusion.maxLv) {
      delusion.lv = Math.min(delusion.maxLv, delusion.lv + 1);
      eventBag.push({
        slotIdx: delusion.ownerIdx,
        char: members[delusion.ownerIdx]?.char || 'イクシリオン《色欲》',
        stateName: '妄想',
        text: `队友进入固有状态，妄想LV→${delusion.lv}`,
      });
    }
  };

  const addUniqueGauge = (idx, delta, eventBag, exRef, postReturnPullBag = null) => {
    const us = uniqueStates[idx];
    if (!us || us.active || us.vanished || delta <= 0) return;
    us.gauge = Math.min(us.maxGauge, us.gauge + delta);
    if (us.gauge >= us.maxGauge) {
      us.active = true;
      us.transitions += 1;
      triggerUniqueStateEnter(idx, eventBag, exRef, false, postReturnPullBag);
    }
  };

  const formatUniqueStateAfter = () =>
    uniqueStates.map((us) => {
      if (!us) return null;
      const limEf = us.spec.onEnterEffects.find((e) => e.maxProcs > 0) || null;
      return {
        name: us.spec.name,
        gauge: us.gauge,
        ...(us.renki != null ? { renki: us.renki } : {}),
        max: us.maxGauge,
        active: us.active,
        vanished: us.vanished,
        exits: us.exits,
        maxExits: us.spec.maxExitsBeforeVanish || 0,
        bonusProcs: limEf ? us.effectProcs[limEf.kind] || 0 : 0,
        bonusMaxProcs: limEf ? limEf.maxProcs : 0,
        bonusKind: limEf ? limEf.kind : null,
      };
    });

  const initStarMarkOpt = tl.initStarMarkLv != null && tl.initStarMarkLv !== '' ? String(tl.initStarMarkLv) : 'auto';
  const initHealDriveOpt = tl.initHealDrive != null && tl.initHealDrive !== '' ? String(tl.initHealDrive) : 'auto';
  const healDriveAlwaysOn = initHealDriveOpt === 'always';

  // Default メルエル《極光》 天啓LV to resolvedInitCounters (defaults to 10; supports manual member.initCounter & legacy tl.initEnlightenmentLv)
  const enlightenmentOwnerIdx = validIndices.find((i) => uniqueStates[i]?.spec?.onEnterEffects.some((e) => e.kind === 'enlightenment_lv'));
  if (enlightenmentOwnerIdx != null) {
    const rawInitEnl = tl.initEnlightenmentLv;
    const hasLegacyEnl = rawInitEnl !== '' && rawInitEnl != null && Number.isFinite(Number(rawInitEnl));
    const initEnlLv = hasLegacyEnl
      ? Math.max(0, Math.min(10, Math.floor(Number(rawInitEnl))))
      : resolvedInitCounters[enlightenmentOwnerIdx]?.value ?? 10;
    enlightenment.ownerIdx = enlightenmentOwnerIdx;
    enlightenment.lv = initEnlLv;
  }

  // Apply per-slot resolved initial counters BEFORE startAwake triggers (or set exact manual initial level)
  if (sashaMochi.ownerIdx >= 0) {
    sashaMochi.count = resolvedInitCounters[sashaMochi.ownerIdx]?.value ?? 0;
  }
  if (abyssBomb.ownerIdx >= 0) {
    abyssBomb.lv = resolvedInitCounters[abyssBomb.ownerIdx]?.value ?? 0;
  }
  if (festiveBell.ownerIdx >= 0) {
    festiveBell.lv = resolvedInitCounters[festiveBell.ownerIdx]?.value ?? (members[festiveBell.ownerIdx]?.starAbility?.startBellLv || 0);
  }
  if (reincarnation.ownerIdx >= 0) {
    reincarnation.lv = resolvedInitCounters[reincarnation.ownerIdx]?.value ?? 0;
  }
  if (delusion.ownerIdx >= 0) {
    delusion.lv = resolvedInitCounters[delusion.ownerIdx]?.value ?? 0;
  }
  if (craving.ownerIdx >= 0) {
    craving.lv = resolvedInitCounters[craving.ownerIdx]?.value ?? 0;
    craving.rushAccum = craving.lv * 20;
  }

  // Trigger initial on-enter effects for any member configured with `startAwake: true` (or record pre-vanished state)
  for (let i = 0; i < 5; i++) {
    if (uniqueStates[i]?.vanished) {
      initAwakeEvents.push({
        slotIdx: i,
        char: members[i].char,
        stateName: uniqueStates[i].spec.name,
        text: `开局已达上限(${uniqueStates[i].exits}/${uniqueStates[i].spec.maxExitsBeforeVanish}次)，固有槽已消滅`,
      });
    } else if (uniqueStates[i]?.active) {
      triggerUniqueStateEnter(i, initAwakeEvents, null, true);
    }
  }

  // Preserve exact manual override if user explicitly typed a number for startAwake counter cards
  if (sashaMochi.ownerIdx >= 0 && members[sashaMochi.ownerIdx]?.initCounter != null) {
    sashaMochi.count = resolvedInitCounters[sashaMochi.ownerIdx].value;
  }
  if (festiveBell.ownerIdx >= 0 && members[festiveBell.ownerIdx]?.initCounter != null) {
    festiveBell.lv = resolvedInitCounters[festiveBell.ownerIdx].value;
  }
  if (reincarnation.ownerIdx >= 0 && members[reincarnation.ownerIdx]?.initCounter != null) {
    reincarnation.lv = resolvedInitCounters[reincarnation.ownerIdx].value;
  }
  if (delusion.ownerIdx >= 0 && members[delusion.ownerIdx]?.initCounter != null) {
    delusion.lv = resolvedInitCounters[delusion.ownerIdx].value;
  }
  if (craving.ownerIdx >= 0 && members[craving.ownerIdx]?.initCounter != null) {
    craving.lv = resolvedInitCounters[craving.ownerIdx].value;
    craving.rushAccum = craving.lv * 20;
  }

  // Apply initial Glory / Suppression / Collapse LV (from manual `initCounter` or `maxInitCounters`)
  const gloryOwnerIdx = validIndices.find((i) => uniqueStates[i]?.spec?.onEnterEffects.some((e) => e.kind === 'enter_glory'));
  if (gloryOwnerIdx != null) {
    const gInit = resolvedInitCounters[gloryOwnerIdx]?.value || 0;
    if (gInit > 0) {
      const gDur = Math.max(1, 40 + (members[gloryOwnerIdx]?.starAbility?.stateDurationDeltas?.glory || 0));
      glory.ownerIdx = gloryOwnerIdx;
      glory.active = true;
      glory.lv = gInit;
      glory.val = gInit >= 3 ? 60 : gInit === 2 ? 30 : 0;
      glory.remainingCt = gDur;
    }
  }
  const suppOwnerIdx = validIndices.find((i) => uniqueStates[i]?.spec?.onEnterEffects.some((e) => e.kind === 'enter_suppression'));
  if (suppOwnerIdx != null) {
    const sInit = resolvedInitCounters[suppOwnerIdx]?.value || 0;
    if (sInit > 0) {
      const sDur = Math.max(1, 30 + (members[suppOwnerIdx]?.starAbility?.stateDurationDeltas?.suppression || 0));
      suppression.ownerIdx = suppOwnerIdx;
      suppression.active = true;
      suppression.lv = sInit;
      suppression.remainingCt = sDur;
    }
  }
  const colOwnerIdx = validIndices.find((i) => uniqueStates[i]?.spec?.onEnterEffects.some((e) => e.kind === 'enter_collapse'));
  if (colOwnerIdx != null) {
    const cInit = resolvedInitCounters[colOwnerIdx]?.value || 0;
    if (cInit > 0) {
      const cDur = Math.max(1, 30 + (members[colOwnerIdx]?.starAbility?.stateDurationDeltas?.collapse || 0));
      collapse.ownerIdx = colOwnerIdx;
      collapse.active = true;
      collapse.lv = cInit;
      collapse.val = cInit >= 3 ? 60 : cInit === 2 ? 30 : 0;
      collapse.remainingCt = cDur;
    }
  }

  // Apply explicit or timeStopReady/maxInitCounters warmup initial states for 元素の星紋 (ルヴィネ) & ヒールドライブ (アナ)
  const starMarkOwnerIdx = validIndices.find((i) => uniqueStates[i]?.spec?.onEnterEffects.some((e) => e.kind === 'enter_star_mark'));
  if (starMarkOwnerIdx != null) {
    if (initStarMarkOpt === '0') {
      starMark.active = false;
      starMark.lv = 0;
      starMark.remainingCt = 0;
      starMark.seals.clear();
      starMark.rainbowCount = 0;
    } else if (['1', '4', '6'].includes(initStarMarkOpt)) {
      const lv = Number(initStarMarkOpt);
      starMark.active = true;
      starMark.lv = lv;
      starMark.ownerIdx = starMarkOwnerIdx;
      starMark.remainingCt = 40;
      starMark.seals.clear();
      starMark.rainbowCount = 0;
    } else if (initStarMarkOpt === 'auto' && maxInitCounters) {
      starMark.active = true;
      starMark.lv = 6;
      starMark.ownerIdx = starMarkOwnerIdx;
      starMark.remainingCt = 40;
      starMark.seals.clear();
      starMark.rainbowCount = 0;
      initAwakeEvents.push({
        slotIdx: starMarkOwnerIdx,
        char: members[starMarkOwnerIdx].char,
        stateName: '元素の星紋',
        text: '初始计数拉满继承 LV6(40CT，有利+30%/解锁吸EX)',
      });
    } else if (initStarMarkOpt === 'auto' && timeStopReady && !starMark.active) {
      // Time-stop warmup completed: 元素の星紋 is already stacked to LV4+ even without forcing step-1 EX2+
      starMark.active = true;
      starMark.lv = 4;
      starMark.ownerIdx = starMarkOwnerIdx;
      starMark.remainingCt = 40;
      starMark.seals.clear();
      starMark.rainbowCount = 0;
      initAwakeEvents.push({
        slotIdx: starMarkOwnerIdx,
        char: members[starMarkOwnerIdx].char,
        stateName: '元素の星紋',
        text: '时停暖机继承 LV4(40CT，已解锁EX2/EX2+吸EX)',
      });
    }
  }

  const hdOwnerIdx = validIndices.find((i) => uniqueStates[i]?.spec?.onEnterEffects.some((e) => e.kind === 'heal_drive'));
  if (hdOwnerIdx != null) {
    if (initHealDriveOpt === 'off') {
      healDriveRemainingCt = 0;
    } else if (initHealDriveOpt === 'always') {
      healDriveRemainingCt = 999;
      healDriveOwnerIdx = hdOwnerIdx;
    } else if (initHealDriveOpt === 'on' || (initHealDriveOpt === 'auto' && timeStopReady && healDriveRemainingCt <= 0)) {
      healDriveRemainingCt = Math.max(healDriveRemainingCt, 15);
      healDriveOwnerIdx = hdOwnerIdx;
      if (!uniqueStates[hdOwnerIdx]?.active) {
        initAwakeEvents.push({
          slotIdx: hdOwnerIdx,
          char: members[hdOwnerIdx].char,
          stateName: 'ヒールドライブ',
          text: `${initHealDriveOpt === 'on' ? '开局启用' : '时停暖机继承'}(15CT:回复EX+10)`,
        });
      }
    }
  }

  const defaultActions = tl.defaultActions || ['EX1', 'EX1', 'EX2', 'EX1', '普攻'];
  const stepOverrides = tl.stepOverrides || {};

  let exGauge = Math.min(
    EX_GAUGE_MAX,
    tl.initExOverride !== '' && tl.initExOverride != null
      ? Number(tl.initExOverride)
      : members.reduce((a, m) => a + (m.valid ? m.baseExInit + m.equipExInit + m.enchantExInit : 0), 0) + sisterProfile.initExBonus
  );
  const initRushFromEnchants = members.reduce((a, m) => a + (m.valid ? m.enchantStartRush : 0), 0);
  let totalCt = 0;
  let rush = (Number(tl.initRush) || 0) + initRushFromEnchants;

  if (validIndices.length === 0) {
    return {
      timeStopReady,
      initEx: 0,
      sisterProfile,
      steps: [],
      summary: { totalSteps: 0, totalCt: 0, finalEx: 0, finalRush: rush, finalStarCrystalEx: 0, minEx: 0, totalOverflow: 0, shortfallSteps: 0, cooldownBlockedSteps: 0, maxOneCtStreak: 0, sisterTriggers: 0, loopDetectedAt: null },
      skillCastCounts: {},
    };
  }

  const steps = [];
  const skillCastCounts = {};
  let minEx = exGauge;
  let totalOverflow = 0;
  let shortfallSteps = 0;
  let cooldownBlockedSteps = 0;
  let currentOneCtStreak = 0;
  let maxOneCtStreak = 0;
  let sisterTriggerTotal = 0;
  let loopDetectedAt = null;
  let positionRepeatAt = null;
  const stateSignatures = new Map();
  const unisonWaiting = new Set();

  // The full battle shares the same CT clock, buffs, unique states, EX and
  // Sister pools. Enemy-only events consume time, never an ally command.
  const field = battle && {
    members, steps, positions, unisonWaiting, validIndices, charged, chargeUses,
    sisterGauges, sisterMaxGauges, sisterProfile,
    initCounters: { maxInitCounters, perSlot: resolvedInitCounters, sisterPriorTriggers },
    states: formatUniqueStateAfter, ink: snapshotInk, flame: snapshotFlame,
    hitExUp(i) {
      const m = members[i], us = uniqueStates[i];
      const awake = us?.active ? us.spec.whileActiveEffects : [];
      const extra = awake.reduce((n, e) => n + (e.kind === 'self_ex_up' ? e.value : 0), m.extraExUpBuff);
      return calcEffectiveExUp(m.baseExUp + m.sisterExUp, m.equipExUp,
        buffs[i].reduce((n, b) => n + (b.kind === 'exUp' ? b.value : 0), extra));
    },
    get ct() { return totalCt; },
    get ex() { return exGauge; },
    set ex(value) { exGauge = Math.min(EX_GAUGE_MAX, Math.max(0, value)); },
    get rush() { return rush; },
    set rush(value) { rush = Math.max(0, value); },
    get hpPct() { return partyHpPct; },
    set hpPct(value) { partyHpPct = Math.min(300, Math.max(0, value)); },
  };
  if (battle) battle.start(field);
  for (let step = 1; step <= maxSteps; step++) {
    // 1. Advance time to next arrival (respecting per-CT movement speed bonuses like ヒルディオーネ《螺旋》 +1, クーシェン +2)
    // Units waiting at ACT bar (0CT) from a previous Unison command stay parked at 0CT while behind allies advance!
    const getStepSpeed = (idx) =>
      battle?.blocked(idx) ? 0 : 1 + buffs[idx].filter((b) => b.kind === 'moveSpeedBonus').reduce((a, b) => a + (b.value || 0), 0);
    const stepSpeedsSnapshot = members.map((m, idx) => (m.valid ? getStepSpeed(idx) : 1));
    let dt = Infinity;
    for (const i of validIndices) {
      if (unisonWaiting.has(i) && positions[i] <= 0) continue;
      const spd = getStepSpeed(i);
      const tArrive = spd <= 0 ? Infinity : positions[i] <= 0 ? 0 : Math.ceil(positions[i] / spd);
      if (tArrive < dt) dt = tArrive;
    }
    if (!Number.isFinite(dt) && !battle) {
      unisonWaiting.clear();
      dt = 0;
    }
    if (battle) dt = battle.nextDelta(field, dt);
    if (dt < 0) break;

    const hadUnisonWaiters = unisonWaiting.size > 0;
    let newlyArrivingFromTrack = 0;
    for (const i of validIndices) {
      if (unisonWaiting.has(i) && positions[i] <= 0) continue;
      const spd = getStepSpeed(i);
      if (positions[i] > 0 && Math.max(0, positions[i] - dt * spd) === 0) {
        newlyArrivingFromTrack++;
      }
    }

    totalCt += dt;
    zoneRemainingCt = Math.max(0, zoneRemainingCt - dt);
    if (!zoneRemainingCt) activeZone = null;
    // Do not expire pre-battle initial buffs (e.g. 15CT Heal Drive) before step #1 even arrives;
    // advance global timed states on subsequent steps (step > 1) and keep 'always' Heal Drive permanently active.
    if (step > 1 || battle) advanceGlobalTimedStates(dt);
    if (healDriveAlwaysOn && hdOwnerIdx != null) {
      healDriveRemainingCt = 999;
      healDriveOwnerIdx = hdOwnerIdx;
    }
    const awakeEvents = step === 1 ? [...initAwakeEvents] : [];
    const pendingPostReturnPulls = [];
    const awakePullEvents = [];
    const exTrace = [];
    const exBeforeTick = exGauge;
    const starCrystalBefore = starCrystalEx;
    let preStepCrossed300Up = false;
    const stepExRef = {
      addEx: (amt, label = '觉醒回EX', detail = '') => {
        if (amt <= 0) return;
        const before = exGauge;
        const r = exGauge + amt;
        let ovf = 0;
        if (r > EX_GAUGE_MAX) {
          ovf = r - EX_GAUGE_MAX;
          stepOverflow += ovf;
          exGauge = EX_GAUGE_MAX;
        } else {
          exGauge = r;
        }
        if (before < 300 && exGauge >= 300) {
          preStepCrossed300Up = true;
        }
        stepSkillGain += amt;
        exTrace.push({
          kind: 'awake',
          slotIdx: -1,
          label,
          short: `觉+${amt}`,
          delta: amt,
          before,
          after: exGauge,
          overflow: ovf,
          detail,
        });
      },
    };
    let stepOverflow = 0;
    let stepSkillGain = 0;

    const ctStartPresentTriggers = [];
    if (dt > 0 && festiveBell.pendingContacts.length > 0) {
      const elapsedFromNextCtStart = Math.max(0, dt - 1);
      for (const pc of festiveBell.pendingContacts) {
        ctStartPresentTriggers.push({
          kind: 'pending',
          slotIdx: pc.slotIdx,
          contactDt: 1,
          elapsedAfterContact: elapsedFromNextCtStart,
        });
      }
      festiveBell.pendingContacts = [];
    }
    for (const i of validIndices) {
      const spd = getStepSpeed(i);
      if (unisonWaiting.has(i) && positions[i] <= 0) {
        positions[i] = 0;
      } else {
        const oldPosMove = positions[i];
        positions[i] = Math.max(0, positions[i] - dt * spd);
        const pres = festiveBell.ownerIdx >= 0 && i !== festiveBell.ownerIdx ? festiveBell.presents[i] : null;
        if (dt > 0 && pres && pres.remainingCt > 0 && oldPosMove !== positions[i]) {
          const targetPos = pres.pos ?? 3;
          const lo = Math.min(oldPosMove, positions[i]);
          const hi = Math.max(oldPosMove, positions[i]);
          if (lo <= targetPos && hi >= targetPos) {
            const contactDt = spd > 0 ? Math.max(1, Math.min(dt, Math.ceil((oldPosMove - targetPos) / spd))) : 1;
            const presentRemAtContact = pres.remainingCt - contactDt;
            const elapsedAfterContact = Math.max(0, dt - contactDt);
            ctStartPresentTriggers.push({
              kind: 'natural',
              slotIdx: i,
              oldPos: oldPosMove,
              newPos: positions[i],
              contactDt,
              presentRemAtContact,
              elapsedAfterContact,
            });
          }
        }
      }
      buffs[i] = buffs[i]
        .map((b) => (b.remainingCt != null ? { ...b, remainingCt: b.remainingCt - dt } : b))
        .filter((b) => (b.remainingCt == null || b.remainingCt > 0) && (b.usesLeft == null || b.usesLeft > 0));
      // CT-based unique gauge accumulation (Magica2026: +1/CT, サラン《暴食》: +1/5CT)
      if (uniqueStates[i] && !uniqueStates[i].active && !uniqueStates[i].vanished) {
        const cr = uniqueStates[i].spec.chargeRule;
        if (cr.kind === 'ct_1_unison_4') {
          addUniqueGauge(i, dt * cr.ctGain, awakeEvents, stepExRef);
        } else if (cr.kind === 'ct_per_n' && cr.intervalCt > 0) {
          uniqueStates[i].ctAccum += dt;
          const procs = Math.floor(uniqueStates[i].ctAccum / cr.intervalCt);
          if (procs > 0) {
            uniqueStates[i].ctAccum -= procs * cr.intervalCt;
            addUniqueGauge(i, procs, awakeEvents, stepExRef);
          }
        }
      }
    }
    if (ctStartPresentTriggers.length > 0) {
      ctStartPresentTriggers.sort(
        (a, b) => a.contactDt - b.contactDt || (a.kind === 'pending' ? 0 : 1) - (b.kind === 'pending' ? 0 : 1) || a.slotIdx - b.slotIdx
      );
      for (const trig of ctStartPresentTriggers) {
        if (trig.kind === 'pending') {
          applyFestivePresentTrigger(trig.slotIdx, awakeEvents, stepExRef, {
            elapsedAfterContact: trig.elapsedAfterContact,
            fromPending: true,
          });
        } else {
          checkFestivePresentContact(trig.slotIdx, trig.oldPos, trig.newPos, false, awakeEvents, stepExRef, {
            elapsedAfterContact: trig.elapsedAfterContact,
            presentRemAtContact: trig.presentRemAtContact,
          });
        }
      }
    }
    if (dt > 0) advanceFestivePresents(dt);
    if (battle && !battle.arrive(field, dt, step)) {
      if (battle.ended) break;
      step--;
      continue;
    }
    unisonWaiting.clear();

    const posBefore = positions.map((p) => (p == null ? null : p));
    let arrived = validIndices.filter((i) => positions[i] === 0);
    const ovr = battle ? battle.order(field, step) : stepOverrides[step] || {};
    const targetOverride = parseEnemyTarget(ovr.target);
    const targetEnemy = Math.min(enemyCountGlobal, targetOverride ?? defaultTargetNum);
    const inkTarget = Math.min(targetEnemy, actorEnemyCounts[inkOwner] ?? enemyCountGlobal);
    const stepStunnedEnemies =
      ovr.stunnedEnemies !== undefined && ovr.stunnedEnemies !== '' && ovr.stunnedEnemies !== null
        ? Math.max(0, Math.min(raidEnemies, Math.floor(Number(ovr.stunnedEnemies) || 0)))
        : stunnedEnemies;

    const sisterTriggeredThisStep = [false, false];
    const sisterEvents = [];
    let stepSisterExGain = 0;
    let stepSisterUnisonExPct = 0;

    // Helper to check whether Sister slot `si` is permitted/forced to fire on this step
    const getSisterPolicy = (si) => {
      const key = si === 0 ? 'sister1Trigger' : 'sister2Trigger';
      if (ovr[key] === 'on') return 'force_on';
      if (ovr[key] === 'off') return 'force_off';
      if (ovr.sisterTrigger && si === 0) return 'force_on'; // backward compatibility
      if (sisterActiveMode === 'off') return 'force_off';
      if (sisterActiveMode === 'manual') return 'force_off';
      return 'auto';
    };

    // Pre-arrival Sister trigger: トリシャ (pulls front-2 ally onto ACT bar when everyone else >= 6)
    let trishaPulledThisStep = false;
    for (let si = 0; si < 2; si++) {
      const sSpec = sisterProfile.slots[si];
      if (!sSpec || sSpec.triggerKind !== 'trisha_pull') continue;
      const pol = getSisterPolicy(si);
      const behind = validIndices.filter((i) => positions[i] > 0);
      const condOk = arrived.length === 1 && behind.length > 0 && behind.every((i) => positions[i] >= 6);
      if (pol === 'force_on' || (pol === 'auto' && sisterGauges[si] >= sisterMaxGauges[si] - 1e-6 && condOk)) {
        const res = applySisterActiveEffectsInTimeline(sSpec, {
          members,
          positions,
          active: arrived,
          buffs,
          rush,
          validIndices,
          wasChargedMap: {},
          onNotesMove: (slotIdx, beforeP, afterP, isWarp) =>
            checkFestivePresentContact(slotIdx, beforeP, afterP, isWarp, awakeEvents, stepExRef, { deferToNextCtStart: false }),
        });
        if (res.pulledToAct.length > 0) {
          arrived = validIndices.filter((i) => positions[i] === 0);
          trishaPulledThisStep = true;
        }
        sisterTriggeredThisStep[si] = true;
        sisterGauges[si] = 0;
        sisterTriggerTotal++;
        sisterActiveTriggerCounts[sSpec.name] = (sisterActiveTriggerCounts[sSpec.name] || 0) + 1;
        sisterEvents.push({
          slotIndex: si,
          name: sSpec.name,
          phase: 'pre',
          triggerOrderPos: -1,
          rushAtTrigger: rush,
          stunnedEnemiesAtTrigger: stepStunnedEnemies,
          stunBreaksAtTrigger: enemyStunBreaks,
          text: res.events.join(' / ') || '主动触发',
        });
      }
    }

    // Re-advent (再臨 — ルヴィネ EX2+): when any different-main-attr ally arrives at ACT bar, warp self to 0CT to act again!
    let reAdventTriggered = false;
    for (const ri of validIndices) {
      if (reAdventCharges[ri] > 0 && positions[ri] > 0) {
        const diffArrived = arrived.some((ai) => members[ai].attribute && members[ri].attribute && members[ai].attribute !== members[ri].attribute);
        if (diffArrived) {
          const fromPos = positions[ri];
          positions[ri] = 0;
          reAdventCharges[ri] -= 1;
          reAdventTriggered = true;
          awakeEvents.push({
            slotIdx: ri,
            char: members[ri].char,
            stateName: '再臨',
            text: `异属队友到达ACT条，瞬移再临(${fromPos}→0CT，余${reAdventCharges[ri]}次)`,
          });
        }
      }
    }
    if (reAdventTriggered) {
      arrived = validIndices.filter((i) => positions[i] === 0);
    }

    // 2. Determine Leader & Execution Order: Leader first, then remaining arrived left-to-right!
    const active = arrived;
    const isUnison = active.length >= 2;
    let leaderIdx = active[0];
    if (ovr.leader != null && active.includes(Number(ovr.leader))) {
      leaderIdx = Number(ovr.leader);
    }
    const execOrder = [leaderIdx, ...active.filter((i) => i !== leaderIdx).sort((a, b) => a - b)];

    const exBefore = exBeforeTick;
    const rushBefore = rush;
    let stepSpent = 0;
    let stepActionGain = 0;
    const warnings = [];
    const actionLogs = [];

    const plannedMap = {};
    for (const i of execOrder) {
      const rawOvrAct = ovr.actions && ovr.actions[i];
      const rawDefAct = defaultActions[i];
      const pick = rawOvrAct && rawOvrAct !== '待機' ? rawOvrAct : rawDefAct && rawDefAct !== '待機' ? rawDefAct : '普攻';
      plannedMap[i] = pick;
    }
    const allCharge = execOrder.length > 0 && execOrder.every((i) => plannedMap[i] === '蓄力');
    const hasBehindAlly = validIndices.some((i) => positions[i] > 0);
    const unisonPickers = execOrder.filter((i) => plannedMap[i] === 'Unison');
    const isUnisonCmdStep = unisonPickers.length > 0 && hasBehindAlly;
    const isNaturalUnisonArrival =
      isUnison && !allCharge && !isUnisonCmdStep && (!hadUnisonWaiters || newlyArrivingFromTrack >= 2 || reAdventTriggered || trishaPulledThisStep);
    const wasChargedMap = {};
    for (const i of execOrder) wasChargedMap[i] = charged[i];

    // Helper to charge Sister slots incrementally as actions happen (including slots that ALREADY triggered earlier
    // in this same CT — after resetting to 0 on trigger, subsequent normal/EX/unison actions continue recharging!),
    // mark trigger readiness, fire mid-step Sister actives immediately when triggered, and track live 300-crossings.
    const postTriggerReady = [false, false];
    const postTriggerOrderPos = [-1, -1];
    const postTriggerBreaks = [null, null];
    let currentExecOrderPos = -1;
    let crossed300Up = false;
    let crossed300Down = false;
    const chargeSisterSlots = (pts) => {
      if (!(pts > 0)) return;
      for (let si = 0; si < 2; si++) {
        const sp = sisterProfile.slots[si];
        if (!sp) continue;
        sisterGauges[si] = Math.min(sisterMaxGauges[si], sisterGauges[si] + pts);
      }
    };
    // A forced active may ignore gauge readiness. If its real trigger occurs, keep
    // that action's target and break count even when later actors share the CT.
    const forceAtTrigger = (si, sp) =>
      (sp.name === PATER_SISTER || sp.name === KOUREI_SISTER) && getSisterPolicy(si) === 'force_on';
    const markSisterTrigger = (kind, extraCondFn = null) => {
      for (let si = 0; si < 2; si++) {
        const sp = sisterProfile.slots[si];
        if (!sp || sisterTriggeredThisStep[si] || sp.triggerKind !== kind) continue;
        if (sisterGauges[si] < sisterMaxGauges[si] - 1e-6 && !forceAtTrigger(si, sp)) continue;
        if (extraCondFn && !extraCondFn(sp)) continue;
        if (!postTriggerReady[si]) {
          postTriggerOrderPos[si] = currentExecOrderPos;
          postTriggerBreaks[si] = enemyStunBreaks;
        }
        postTriggerReady[si] = true;
      }
    };
    const setExGauge = (nextVal) => {
      const prev = exGauge;
      exGauge = nextVal;
      if (prev < 300 && exGauge >= 300) {
        crossed300Up = true;
        markSisterTrigger('ex_cross_300_up');
      }
      if (prev >= 300 && exGauge < 300) {
        crossed300Down = true;
        markSisterTrigger('ex_cross_300_down');
      }
    };
    const addExCapped = (amt, traceMeta = null) => {
      if (amt <= 0) return;
      const before = exGauge;
      const raw = exGauge + amt;
      let ovf = 0;
      if (raw > EX_GAUGE_MAX) {
        ovf = raw - EX_GAUGE_MAX;
        stepOverflow += ovf;
        setExGauge(EX_GAUGE_MAX);
      } else {
        setExGauge(raw);
      }
      if (traceMeta) {
        exTrace.push({
          kind: traceMeta.kind || 'skill',
          slotIdx: traceMeta.slotIdx ?? -1,
          label: traceMeta.label || '',
          short: traceMeta.short || `+${amt}`,
          delta: amt,
          before,
          after: exGauge,
          overflow: ovf,
          detail: traceMeta.detail || '',
        });
      }
    };
    const fireSisterSlot = (si, sSpec, phase = 'post', beforeEx = false) => {
      const res = applySisterActiveEffectsInTimeline(sSpec, {
        members,
        positions,
        active,
        buffs,
        rush,
        validIndices,
        wasChargedMap,
        charged,
        fohActive: isFohLive(),
        onNotesMove: (slotIdx, beforeP, afterP, isWarp) =>
          checkFestivePresentContact(slotIdx, beforeP, afterP, isWarp, awakeEvents, stepExRef, { deferToNextCtStart: true }),
      });
      if (res.healPct > 0) {
        applyPartyHealPct(res.healPct);
      }
      if (res.pullEvents && res.pullEvents.length > 0) {
        for (const pe of res.pullEvents) {
          awakePullEvents.push({ ...pe, phase });
          if (phase === 'post_return') {
            const aLog = actionLogs.find((a) => a.slotIdx === pe.slotIdx);
            if (aLog) {
              const prevFrom = aLog.pulledAfterReturn ? aLog.pulledAfterReturn.from : pe.from;
              aLog.pulledAfterReturn = { from: prevFrom, to: pe.after, by: pe.by };
            }
          }
        }
      }
      if (res.exGain > 0) {
        addExCapped(res.exGain, {
          kind: 'sister',
          slotIdx: -1,
          label: `S${si + 1} ${sSpec.name}`,
          short: `S${si + 1}+${res.exGain}`,
          detail: 'Sister主动技回EX',
        });
        stepSisterExGain += res.exGain;
        stepSkillGain += res.exGain;
      }
      stepSisterUnisonExPct += res.unisonExPct;
      if (res.rushDelta > 0) {
        const rPrev = rush;
        rush += res.rushDelta;
        if (Math.floor(rush / 30) > Math.floor(rPrev / 30)) markSisterTrigger('rush_30');
      }
      const trigPos = phase === 'pre' ? -1 : phase === 'post_return' || phase === 'pre_return' || phase === 'post_unison' ? execOrder.length : postTriggerOrderPos[si] >= 0 ? postTriggerOrderPos[si] : execOrder.length;
      sisterTriggeredThisStep[si] = true;
      postTriggerReady[si] = false;
      postTriggerOrderPos[si] = -1;
      sisterGauges[si] = 0;
      sisterTriggerTotal++;
      sisterActiveTriggerCounts[sSpec.name] = (sisterActiveTriggerCounts[sSpec.name] || 0) + 1;
      sisterEvents.push({
        slotIndex: si,
        name: sSpec.name,
        phase,
        triggerOrderPos: trigPos,
        rushAtTrigger: rush,
        stunnedEnemiesAtTrigger: stepStunnedEnemies,
        stunBreaksAtTrigger: postTriggerBreaks[si] ?? enemyStunBreaks,
        ...(beforeEx && sSpec.name === PATER_SISTER ? { beforeEx: true } : {}),
        ...(sSpec.name === KOUREI_SISTER
          ? { targetEnemy: Math.min(targetEnemy, actorEnemyCounts[execOrder[trigPos]] ?? enemyCountGlobal) }
          : {}),
        targetSlots: Array.isArray(res.buffTargetSlots) ? [...res.buffTargetSlots] : null,
        text: formatSisterActiveEventText(sSpec, res.events),
      });
    };
    // Fire any mid-step auto-triggered Sister right when her trigger resolves (excluding post-return Sisters),
    // resetting her gauge to 0 immediately so subsequent actions in this same CT continue recharging her gauge!
    const flushReadyMidStepSisters = (phase = 'post', { beforeEx = false } = {}) => {
      for (let si = 0; si < 2; si++) {
        const sSpec = sisterProfile.slots[si];
        if (!sSpec || sisterTriggeredThisStep[si]) continue;
        if (sSpec.triggerKind === 'unison_after' || sSpec.triggerKind === 'any_ally_action_end') continue;
        const pol = getSisterPolicy(si);
        if (postTriggerReady[si] && (pol === 'auto' || forceAtTrigger(si, sSpec))) {
          fireSisterSlot(si, sSpec, phase, beforeEx);
        }
      }
    };
    const resolvePendingExRefunds = (fallbackSlotIdx = 0) => {
      for (let ri = pendingExRefunds.length - 1; ri >= 0; ri--) {
        if (rush >= pendingExRefunds[ri].targetRush) {
          const rf = pendingExRefunds.splice(ri, 1)[0];
          addExCapped(rf.value, {
            kind: 'refund',
            slotIdx: fallbackSlotIdx,
            label: `${rf.source} EX還元`,
            short: `还+${rf.value}`,
            detail: `RUSH达${rf.targetRush}`,
          });
          stepSkillGain += rf.value;
          awakeEvents.push({
            slotIdx: fallbackSlotIdx,
            char: rf.source,
            stateName: 'EX還元',
            text: `达成 RUSH ${rf.targetRush}，返还 EX+${rf.value}`,
          });
        }
      }
    };

    // Pre-action Sister triggers on ACT bar arrival (ヴィーナス, ルリエル, フィオナ【魔王】, 聖沙【水着】, アルテ, ラファエロ, シノ, サーシャ, 蘭美【Xmas】, ノルトハウゼン, ここあ, etc.)
    // Also honor CT-start awake/present EX gain crossing 299 -> 300+ for `ex_cross_300_up` Sisters!
    if (preStepCrossed300Up) {
      markSisterTrigger('ex_cross_300_up');
      flushReadyMidStepSisters('pre');
    }
    for (let si = 0; si < 2; si++) {
      const sSpec = sisterProfile.slots[si];
      if (!sSpec || sisterTriggeredThisStep[si]) continue;
      if (!['unison_arrive', 'charged_arrive', 'unison_command', 'any_ally_arrive'].includes(sSpec.triggerKind)) continue;
      const pol = getSisterPolicy(si);
      let condOk = false;
      if (sSpec.triggerKind === 'unison_arrive') {
        // Explicit game rule: (ユニゾンコマンドは除く) — does NOT fire on Unison command wait or Unison-wait-formed arrivals!
        condOk = isNaturalUnisonArrival;
      } else if (sSpec.triggerKind === 'unison_command') {
        // Sister ここあ: いずれかの味方がユニゾンコマンドを選択した際
        condOk = isUnisonCmdStep;
      } else if (sSpec.triggerKind === 'charged_arrive') {
        condOk = execOrder.some((i) => wasChargedMap[i]);
      } else if (sSpec.triggerKind === 'any_ally_arrive') {
        condOk = execOrder.length > 0;
      }
      if (pol === 'force_on' || (pol === 'auto' && sisterGauges[si] >= sisterMaxGauges[si] - 1e-6 && condOk)) {
        fireSisterSlot(si, sSpec, 'pre');
      }
    }

    // 2A. Unison Command (ユニゾンコマンド): hold ALL arrived allies at ACT bar (0CT) to merge with the next behind ally(s)!
    // No attack, no EX spent/gained, no RUSH, no Charge consumption, no Sister gauge charge; triggers `unison_command` Sister (ここあ) above.
    if (isUnisonCmdStep) {
      // Honor any manual force_on Sister on this step even if its triggerKind is post-action
      for (let si = 0; si < 2; si++) {
        const sSpec = sisterProfile.slots[si];
        if (!sSpec || sisterTriggeredThisStep[si]) continue;
        if (getSisterPolicy(si) === 'force_on') {
          fireSisterSlot(si, sSpec, 'pre');
        }
      }
      const behindAfterSis = validIndices.filter((idx) => positions[idx] > 0);
      const nextTargetCt = behindAfterSis.length > 0 ? Math.min(...behindAfterSis.map((idx) => positions[idx])) : 0;
      const waitTargets = behindAfterSis.filter((idx) => positions[idx] === nextTargetCt);
      for (let orderPos = 0; orderPos < execOrder.length; orderPos++) {
        const i = execOrder[orderPos];
        const m = members[i];
        const us = uniqueStates[i];
        positions[i] = 0;
        unisonWaiting.add(i);
        actionLogs.push({
          orderPos,
          slotIdx: i,
          targetEnemy: 0,
          targetNotes: '',
          char: m.char,
          face: m.face,
          planned: plannedMap[i],
          executed: 'Unison',
          wasUnisonPicker: plannedMap[i] === 'Unison',
          unisonWaitTargets: waitTargets,
          unisonWaitTargetCt: nextTargetCt,
          effExUp: calcEffectiveExUp(m.baseExUp + m.sisterExUp, m.equipExUp, m.extraExUpBuff),
          spent: 0,
          costDetail: null,
          gain: 0,
          skGain: 0,
          skGainNotes: [],
          exBeforeAction: exGauge,
          exAfterNormal: exGauge,
          exAfterCost: exGauge,
          exAfterAction: exGauge,
          rushBeforeAction: rush,
          rushAtSkill: rush,
          wasAwakeAtCast: Boolean(us && us.active),
          wasGodAtCast: Boolean(m.god),
          awakeTransitionsAtCast: us ? us.transitions : 0,
          sashaMochiAtCast: i === sashaMochi.ownerIdx ? sashaMochi.count : null,
          burstLvAtCast: i === abyssBomb.ownerIdx ? abyssBomb.lv : null,
          bellLvAtCast: i === festiveBell.ownerIdx ? festiveBell.lv : null,
          reincarnationLvAtCast: i === reincarnation.ownerIdx ? reincarnation.lv : null,
          delusionLvAtCast: i === delusion.ownerIdx ? delusion.lv : null,
          cravingLvAtCast: i === craving.ownerIdx ? craving.lv : null,
          enemyStatusAtCast: null,
          wasCharged: Boolean(charged[i]),
          wasSuperCharged: Boolean(superCharged[i]),
          attackedWithCharge: false,
          attackedWithSuperCharge: false,
          chargeGrantedTo: [],
          healDriveActiveAtCast: healDriveRemainingCt > 0,
          isHealEx: false,
          partyHpPctBeforeCast: Math.round(partyHpPct),
          partyHpPctAfterCast: Math.round(partyHpPct),
          failReason: '',
          cooldownRem: 0,
          cooldownUntil: -1,
          cooldownBlocked: false,
          exShortfallBlocked: false,
          returnCt: 0,
          autoReturnCt: 0,
          isManualReturnCt: false,
          manualRollProb: null,
          returnCtDist: [{ ct: 0, prob: 1, count: 1, total: 1, rawCts: [0] }],
          returnCtMin: 0,
          returnCtMax: 0,
          rawCtMin: m.ctMin,
          rawCtMax: m.enchantFastestCt ? m.ctMin : m.ctMax,
          returnNote: '合流等待',
          hasOnEnemyStun: false,
          didStunBreak: false,
          usesStunnedCostReduce: false,
          stunnedEnemiesUsed: null,
          shortenPct: 0,
          notesEvents: [],
        });
      }
      totalOverflow += stepOverflow;
      if (stepOverflow > 0) warnings.push(`EX 溢出浪费 +${stepOverflow}（上限 400）`);
      if (exGauge < minEx) minEx = exGauge;
      if (step > 1) currentOneCtStreak = 0;

      steps.push({
        step,
        targetEnemy,
        targetOverride,
        dt,
        totalCt,
        arrived: [...active],
        leaderIdx,
        execOrder,
        isUnison: false,
        isWaitStep: true,
        isUnisonWaitStep: true,
        unisonWaitTargets: waitTargets,
        unisonWaitTargetCt: nextTargetCt,
        exBefore,
        starCrystalBefore,
        exSpent: 0,
        exActionGain: 0,
        exUnisonGain: 0,
        exSkillGain: stepSkillGain,
        exSisterGain: stepSisterExGain,
        exOverflow: stepOverflow,
        exAfter: exGauge,
        starCrystalAfter: starCrystalEx,
        rushBefore,
        rushAfter: rush,
        unisonRushGain: 0,
        partyHpPctAfter: Math.round(partyHpPct),
        posBefore,
        posAfter: [...positions],
        stepSpeeds: stepSpeedsSnapshot,
        actions: actionLogs,
        exTrace,
        sisterEvents,
        awakeEvents,
        festivePresentTriggerCount: awakeEvents.filter((e) => e.kind === 'festive_present_trigger').length,
        awakePullEvents,
        uniqueStateAfter: formatUniqueStateAfter(),
        godActiveAfter: members.map((mm, idx) => Boolean(mm?.valid && (godRemainingCt[idx] > 0 || mm.god))),
        subAttrAfter: members.map((mm) => (mm?.valid ? mm.subAttr || '' : '')),
        distinctAttrCountAfter: getDistinctAttrCount(),
        starMark: starMark.active ? { lv: starMark.lv, seals: starMark.seals.size + starMark.rainbowCount, remainingCt: starMark.remainingCt } : null,
        extraStates: formatExtraStates(),
        awakeSnapshot: {
          starMark: starMark.active ? { lv: starMark.lv, remainingCt: starMark.remainingCt, ownerIdx: starMark.ownerIdx } : null,
          enlightenment: enlightenment.ownerIdx >= 0 ? { lv: enlightenment.lv, ownerIdx: enlightenment.ownerIdx } : null,
          sashaMochi: sashaMochi.ownerIdx >= 0 ? { count: sashaMochi.count, ownerIdx: sashaMochi.ownerIdx } : null,
          burstLv: abyssBomb.ownerIdx >= 0 ? { lv: abyssBomb.lv, bombActive: abyssBomb.active, ownerIdx: abyssBomb.ownerIdx } : null,
          bellLv: festiveBell.ownerIdx >= 0 ? { lv: festiveBell.lv, ownerIdx: festiveBell.ownerIdx } : null,
          festivePresentAtkBuffs: festiveBell.atkBuffs.map((b) => ({ ...b })),
          reincarnation: reincarnation.ownerIdx >= 0 ? { lv: reincarnation.lv, ownerIdx: reincarnation.ownerIdx } : null,
          delusion: delusion.ownerIdx >= 0 ? { lv: delusion.lv, ownerIdx: delusion.ownerIdx } : null,
          craving: craving.ownerIdx >= 0 ? { lv: craving.lv, rushAccum: craving.rushAccum, ownerIdx: craving.ownerIdx } : null,
          glory: glory.active ? { lv: glory.lv, val: glory.val, remainingCt: glory.remainingCt, ownerIdx: glory.ownerIdx } : null,
          suppression: suppression.active ? { lv: suppression.lv, remainingCt: suppression.remainingCt, ownerIdx: suppression.ownerIdx } : null,
          collapse: collapse.active ? { lv: collapse.lv, val: collapse.val, remainingCt: collapse.remainingCt, ownerIdx: collapse.ownerIdx } : null,
          overRush: overRush.active ? { remainingCt: overRush.remainingCt, ownerIdx: overRush.ownerIdx } : null,
          flameZone: snapshotFlame(),
          inkZone: snapshotInk(),
          healDrive: healDriveRemainingCt > 0 ? { remainingCt: healDriveRemainingCt, ownerIdx: healDriveOwnerIdx } : null,
          gluttonyFeast:
            gluttonyFeast.active || gluttonyFeast.stacks.length > 0
              ? { active: gluttonyFeast.active, remainingCt: gluttonyFeast.remainingCt, stackCount: gluttonyFeast.stacks.length, ownerIdx: gluttonyFeast.ownerIdx }
              : null,
          timedAwakeBuffStacks: timedAwakeBuffStacks.map((b) => ({ ...b })),
          luvineAttrBonusCt,
        },
        reAdventCharges: [...reAdventCharges],
        chargedAfter: charged.map((c, idx) => (c ? (superCharged[idx] ? 'super' : 'normal') : '')),
        chargeUsesAfter: [...chargeUses],
        sisterGaugesAfter: sisterGauges.map((g, idx) => calcSisterGaugePct(g, sisterMaxGauges[idx])),
        sisterGaugeInfo: formatSisterGaugeInfo(),
        warnings,
        _hasShortfall: false,
      });
      if (battle) battle.finish(field, steps.at(-1), ovr);
      continue;
    }

    // Track flags produced during actions for post-action Sister triggers
    let usedEx1 = false;
    let usedEx2 = false;
    let usedHealEx = false;
    let usedDebuffEx = false;
    let usedKnockbackEx = false;
    let gainedCharge = false;
    let hadCritAttack = false;
    const exSkillCasters = [];

    // 2B. Resolve awake-state skill mapping (EX2->EX2+ / non-awake EX2+->EX2) for each arrived actor.
    // Exact Kurusta rule: during a unison, EX sufficiency is checked per-actor right BEFORE that actor's own
    // normal attack (using the live EX gauge left by preceding actors in the unison). If preceding actors dropped
    // EX below the current actor's skill cost (e.g. 115 < 180), this actor CANNOT select the EX skill even if
    // her own normal attack would raise EX >= 180!
    const selectedActionMap = {};
    const unisonBlockedFallbackMap = {};
    for (const i of execOrder) {
      const m = members[i];
      let chosen = plannedMap[i];
      if (chosen === 'Unison') {
        warnings.push(`全员已在 ACT 条，${m.char} 无法选择 Unison 等待合流，已自动改为普攻`);
        chosen = '普攻';
        unisonBlockedFallbackMap[i] = true;
      }
      const us = uniqueStates[i];
      if (us) {
        if (us.active) {
          if ((chosen === 'EX2' || chosen === 'EX2（强化）') && us.spec.upgradeEx2) {
            if (chosen === 'EX2（强化）' && dbIndex.skillByKey.has(`${m.cardKey}|EX2+（强化）`)) chosen = 'EX2+（强化）';
            else if (dbIndex.skillByKey.has(`${m.cardKey}|EX2+`)) chosen = 'EX2+';
            else if (dbIndex.skillByKey.has(`${m.cardKey}|EX2+（强化）`)) chosen = 'EX2+（强化）';
          } else if ((chosen === 'EX1' || chosen === 'EX1（强化）') && us.spec.upgradeEx1) {
            if (chosen === 'EX1（强化）' && dbIndex.skillByKey.has(`${m.cardKey}|EX1+（强化）`)) chosen = 'EX1+（强化）';
            else if (dbIndex.skillByKey.has(`${m.cardKey}|EX1+`)) chosen = 'EX1+';
          }
        } else {
          if (chosen.startsWith('EX2+') && us.spec.upgradeEx2) {
            if (chosen.includes('强化') && dbIndex.skillByKey.has(`${m.cardKey}|EX2（强化）`)) chosen = 'EX2（强化）';
            else if (dbIndex.skillByKey.has(`${m.cardKey}|EX2`)) chosen = 'EX2';
          } else if (chosen.startsWith('EX1+') && us.spec.upgradeEx1) {
            if (chosen.includes('强化') && dbIndex.skillByKey.has(`${m.cardKey}|EX1（强化）`)) chosen = 'EX1（强化）';
            else if (dbIndex.skillByKey.has(`${m.cardKey}|EX1`)) chosen = 'EX1';
          }
        }
      }

      if (chosen !== '普攻' && chosen !== '蓄力' && chosen !== '待機') {
        const sk = dbIndex.skillByKey.get(`${m.cardKey}|${chosen}`);
        if (!sk) {
          warnings.push(`${m.char} 没有技能「${chosen}」，已自动改为普攻`);
          chosen = '普攻';
        }
      }
      selectedActionMap[i] = chosen;
    }

    // 3. Execute each acting character sequentially in exact Kurusta order (Leader first -> left-to-right):
    // Per actor: (a) Live EX command-selection gate BEFORE normal attack -> (b) Normal attack (+EX capped at 400) -> (c) Cast EX skill (-cost, +skill EX capped at 400)
    const stepExSkillCasts = []; // { slotIdx, action, sk, orderPos }
    const exitedAwakeOrderPos = [-1, -1, -1, -1, -1];
    const stepCastEx2Plus = [false, false, false, false, false];
    for (let orderPos = 0; orderPos < execOrder.length; orderPos++) {
      currentExecOrderPos = orderPos;
      const i = execOrder[orderPos];
      const m = members[i];
      const planned = plannedMap[i];
      const actorTarget = Math.min(targetEnemy, actorEnemyCounts[i]);
      const normalRushProc = battle ? m.enchantNormalRushProb > 0 && Boolean(ovr.normalRush?.[i]) : m.enchantNormalRush;
      const critical = battle ? Boolean(ovr.crit?.[i]) : true;
      let executed = selectedActionMap[i];
      const us = uniqueStates[i];
      const wasAwakeAtCast = Boolean(us && us.active);
      const renkiAtCast = us?.renki ?? null;
      const inkZoneAtCast = snapshotInk();
      const flameZoneAtCast = snapshotFlame();
      const inkLvAtCast = inkZoneAtCast?.lv ?? 0;
      const wasGodAtCast = Boolean(m.god);
      const awakeTransitionsAtCast = us ? us.transitions : 0;
      const sashaMochiAtCast = i === sashaMochi.ownerIdx ? sashaMochi.count : null;
      const burstLvAtCast = i === abyssBomb.ownerIdx ? abyssBomb.lv : null;
      const bellLvAtCast = i === festiveBell.ownerIdx ? festiveBell.lv : null;
      const reincarnationLvAtCast = i === reincarnation.ownerIdx ? reincarnation.lv : null;
      const delusionLvAtCast = i === delusion.ownerIdx ? delusion.lv : null;
      const cravingLvAtCast = i === craving.ownerIdx ? craving.lv : null;
      const exBeforeAction = exGauge;
      const rushBeforeAction = rush;
      let rushAtSkill = rush;
      let enemyStatusAtCast = null;
      let lilyEnemiesAtCast = null;
      const healDriveActiveAtCast = healDriveRemainingCt > 0;
      let didCastHealEx = false;

      // Active awake-state permanent buffs (サチ EX上昇+150, プトラ CT-20~30%, アポロ CT-5)
      let awakeExUp = 0;
      let awakeCtShorten = 0;
      let awakeCtDelta = 0;
      if (us && us.active) {
        for (const we of us.spec.whileActiveEffects) {
          if (we.kind === 'self_ex_up') awakeExUp += we.value;
          else if (we.kind === 'renki_ct' && renkiAtCast >= 25) awakeCtShorten += we.pct;
          else if (we.kind === 'self_ct_shorten') {
            awakeCtShorten += Math.max(0, we.pct + (m.starAbility?.awakeCtShortenDelta || 0));
          } else if (we.kind === 'self_ct_delta') awakeCtDelta += we.delta;
        }
      }

      const curSkillExUp =
        m.extraExUpBuff +
        awakeExUp +
        buffs[i].filter((b) => b.kind === 'exUp').reduce((a, b) => a + b.value, 0);
      const curSelfFlatRed = buffs[i].filter((b) => b.kind === 'exFlatReduce' && !b.fromOtherAlly).reduce((a, b) => a + b.value, 0);
      const curOtherFlatRed = buffs[i].filter((b) => b.kind === 'exFlatReduce' && b.fromOtherAlly).reduce((a, b) => a + b.value, 0);
      const curSelfPctRed = buffs[i].filter((b) => b.kind === 'exPctReduce' && !b.fromOtherAlly).reduce((a, b) => a + b.value, 0);
      const curOtherPctRed = buffs[i].filter((b) => b.kind === 'exPctReduce' && b.fromOtherAlly).reduce((a, b) => a + b.value, 0);
      const curPctInc = buffs[i].filter((b) => b.kind === 'exPctIncrease').reduce((a, b) => a + b.value, 0);
      const hasRushDouble = buffs[i].some((b) => b.kind === 'rushDouble');
      const normalRushBonus = buffs[i].filter((b) => b.kind === 'normalRushBonus').reduce((a, b) => a + b.value, 0);
      const magicTrickGain = buffs[i].filter((b) => b.kind === 'magicTrick').reduce((a, b) => a + b.value, 0);

      const effExUp = calcEffectiveExUp(m.baseExUp + m.sisterExUp, m.equipExUp, curSkillExUp);
      let spent = 0;
      let costDetail = null;
      let gain = 0;
      let skGain = 0;
      const skGainNotes = [];
      let exAfterNormal = exGauge;
      let exAfterCost = exGauge;
      let partyHpPctBeforeCast = Math.round(partyHpPct);
      let failReason = '';
      let cooldownRem = 0;
      let cooldownUntil = -1;
      let cooldownBlocked = false;
      let exShortfallBlocked = false;
      const notesEvents = [];
      let didNormalAttack = false;
      const wasChargedNow = charged[i];
      const wasSuperChargedNow = superCharged[i];
      let skillWasCharged = wasChargedNow;
      let skillWasSuperCharged = wasSuperChargedNow;
      let prioritySelfChargeGranted = false;
      const chargeGrantedTo = [];
      let backmostCritTargets = null;
      let stealthAlliesAtCast = null;
      const wasStealthNow = stealth[i];
      let skillReturnPos = null;
      let hasOnEnemyStun = false;
      let didStunBreak = false;
      let usesStunnedCostReduce = false;

      if (executed === '蓄力') {
        gain = calcActionExGain(effExUp, 'charge', m.withered);
        addExCapped(gain, {
          kind: 'charge',
          slotIdx: i,
          label: `${m.char} 蓄力`,
          short: `+${gain}`,
          detail: `有效EX上昇 ${effExUp}${m.withered ? ' (萎縮×0.6)' : ''}`,
        });
        exAfterNormal = exGauge;
        exAfterCost = exGauge;
        grantChargeState(i, 1, false);
        gainedCharge = true;
        markSisterTrigger('charge_gained');
        flushReadyMidStepSisters('post');
      } else {
        // Step (a0): Enforce skill reuse cooldown (`再使用時間 X CT`) as a HARD game rule BEFORE EX checks!
        // A skill on cooldown can NEVER be executed regardless of `autoDowngradeOnLowEx`, and is counted separately from EX shortfall.
        let selFailedNow = false;
        if (executed !== '普攻' && executed !== '待機') {
          const cdSlot = getCooldownBaseSlot(executed);
          const cdUntilNow = cdSlot ? skillCooldownUntilCt[i][cdSlot] : -1;
          if (cdUntilNow > totalCt) {
            cooldownRem = cdUntilNow - totalCt;
            cooldownUntil = cdUntilNow;
            cooldownBlocked = true;
            selFailedNow = true;
            cooldownBlockedSteps++;
            failReason = `技能冷却中(余${cooldownRem}CT,T≥${cdUntilNow}可用)`;
            exTrace.push({
              kind: 'fail',
              slotIdx: i,
              label: `${m.char} ${executed}冷却中`,
              short: `冷${cooldownRem}`,
              delta: 0,
              before: exGauge,
              after: exGauge,
              overflow: 0,
              detail: `再使用时间未满（余 ${cooldownRem}CT，下次可用 T=${cdUntilNow}CT，已强制改为普攻）`,
            });
            warnings.push(`⏳ 冷却中（余 ${cooldownRem}CT，T=${cdUntilNow}CT可用），${m.char} 的 ${executed} 无法施放，改为普攻`);
            executed = '普攻';
          }
        }
        // Step (a): Per-actor command-selection EX gate BEFORE this actor's normal attack!
        // Uses the live EX gauge left by preceding actors in the unison (plus live RUSH & buffs).
        // If current EX < skill cost right when this actor's turn starts (e.g. 115 < 180), the EX skill
        // cannot be selected even if her own normal attack would later push EX >= 180!
        if (executed !== '普攻' && executed !== '待機') {
          const preSk = dbIndex.skillByKey.get(`${m.cardKey}|${executed}`);
          if (preSk) {
            if (
              (preSk.loop.selfExReduce || []).some((sr) => sr.kind === 'stunned_enemies') ||
              (preSk.loop.exCostReduce || []).some((er) => er.gate?.minStunnedEnemies != null)
            ) {
              usesStunnedCostReduce = true;
            }
            const preAvailEx = exGauge + starCrystalEx;
            const preCost = calcSkillExCostDetailed(preSk, {
              limitBreakReducePct: m.limitBreakReducePct,
              selfBuffFlatReduce: curSelfFlatRed + (m.enchantExCostReduce || 0),
              selfBuffPctReduce: curSelfPctRed,
              otherBuffFlatReduce: curOtherFlatRed,
              otherBuffPctReduce: curOtherPctRed,
              exPctIncrease: curPctInc,
              rush,
              selfEx1Uses: selfEx1Uses[i],
              exCastBySlot,
              members,
              fohActive: isFohLive(),
              stunnedEnemies: stepStunnedEnemies,
              stateTransitions: us ? us.transitions : 0,
              ex2BlessingPerEx1: ex2BlessingPerEx1[i],
              ex2BlessingFloor: ex2BlessingFloor[i],
              casterStarAbility: m.starAbility,
              currentEx: preAvailEx,
            });
            const preMinReq = preSk.loop.consumeAll ? preSk.loop.minExReq : preCost.cost;
            if (preAvailEx < preMinReq) {
              selFailedNow = true;
              shortfallSteps++;
              failReason = `选技EX不足(${exGauge}${starCrystalEx ? `+结${starCrystalEx}` : ''}<${preMinReq})`;
              exTrace.push({
                kind: 'fail',
                slotIdx: i,
                label: `${m.char} 选技${executed}失败`,
                short: '',
                delta: 0,
                before: exGauge,
                after: exGauge,
                overflow: 0,
                detail: `${failReason}${autoDowngradeOnLowEx ? ' → 改普攻' : '（计划缺口，实际不触发技能）'}`,
              });
              if (autoDowngradeOnLowEx) {
                warnings.push(`选技 EX 不足（轮到行动时 ${exGauge}${starCrystalEx ? `+结晶${starCrystalEx}` : ''} < 释放标准 ${preMinReq}），${m.char} 无法选择 ${executed}，改为普攻`);
                executed = '普攻';
              } else {
                exShortfallBlocked = true;
                warnings.push(`⚠️ 选技 EX 断档：轮到 ${m.char} 时仅 ${exGauge}${starCrystalEx ? `+结晶${starCrystalEx}` : ''} < 施放 ${executed} 需 ${preMinReq}（已保留计划EX缺口，实际不计入技能伤害/次数）`);
              }
            }
          }
        }

        // Step (b): Normal attack executes FIRST and adds EX immediately (capped at 400)!
        // Refresh wasChargedMap[i] with live charged state (reflects same-unison Charge grants by earlier actors!)
        wasChargedMap[i] = wasChargedNow;
        const atkKind = wasChargedNow ? 'chargedNormal' : 'normal';
        gain = calcActionExGain(effExUp, atkKind, m.withered) + (wasChargedNow ? m.enchantChargedAtkEx : 0);
        // Normal attack charges Sister gauge (+15.5) right as it executes, before this actor's EX skill!
        if (!allCharge) chargeSisterSlots(SISTER_CHARGE_NORMAL);
        addExCapped(gain, {
          kind: 'normal',
          slotIdx: i,
          label: `${m.char} ${wasSuperChargedNow ? '超蓄普攻' : wasChargedNow ? '蓄力普攻' : '普攻'}`,
          short: `+${gain}`,
          detail: `有效EX上昇 ${effExUp}${wasChargedNow ? ' (蓄力÷3.0)' : ''}${wasChargedNow && m.enchantChargedAtkEx ? ` +附魔${m.enchantChargedAtkEx}` : ''}${m.withered ? ' (萎縮×0.6)' : ''}`,
        });
        if (magicTrickGain > 0) {
          skGain += magicTrickGain;
          addExCapped(magicTrickGain, {
            kind: 'skill',
            slotIdx: i,
            label: `${m.char} マギトリック`,
            short: `+${magicTrickGain}`,
            detail: '普攻额外回EX',
          });
        }
        exAfterNormal = exGauge;
        exAfterCost = exGauge;
        consumeOneChargeAction(i);
        didNormalAttack = true;
        if (critical) {
          hadCritAttack = true;
          markSisterTrigger('crit_attack');
        }
        if (isMemberRaidAdvNow(i)) {
          const rushBeforeNormal = rush;
          rush += (1 + normalRushBonus + (normalRushProc ? 1 : 0)) * (hasRushDouble ? 2 : 1);
          if (Math.floor(rush / 30) > Math.floor(rushBeforeNormal / 30)) markSisterTrigger('rush_30');
        }
        resolvePendingExRefunds(i);
        // Fire any Sister triggered by this normal attack (crit_attack / rush_30 / ex_cross_300_up) right now
        // so her gauge resets to 0 and this actor's EX skill + trailing allies continue recharging her this CT!
        flushReadyMidStepSisters('post', { beforeEx: true });
        // Snapshot exact party HP% right before this actor's EX skill deals damage (after earlier actors & normal-attack Sister heals,
        // before this actor's own skill heal or OH drain such as プリムラ / マグダレナ（ちぃ） / サラン《暴食》).
        partyHpPctBeforeCast = Math.round(partyHpPct);

        // Elemental Star Mark (元素の星紋): normal attacks accumulate main-attr seals (Luvine adds rainbow seal); 5 seals -> LV+1 (max 6)
        if (starMark.active && starMark.lv < 6) {
          if (i === starMark.ownerIdx) {
            starMark.rainbowCount += 1;
          } else if (m.attribute) {
            starMark.seals.add(m.attribute);
          }
          if (starMark.seals.size + starMark.rainbowCount >= 5) {
            starMark.lv = Math.min(6, starMark.lv + 1);
            starMark.seals.clear();
            starMark.rainbowCount = 0;
            const ownerIdx = starMark.ownerIdx >= 0 ? starMark.ownerIdx : i;
            awakeEvents.push({
              slotIdx: ownerIdx,
              char: members[ownerIdx].char,
              stateName: '元素の星紋',
              text: `刻印满5枚升级至 LV${starMark.lv}${starMark.lv >= 4 ? '（已解锁EX2/EX2+回EX）' : ''}`,
            });
          }
        }

        // Step (c): Release EX skill AFTER normal attack (check mid-unison EX >= current skill cost!)
        if (executed !== '普攻' && executed !== '待機') {
          const sk = dbIndex.skillByKey.get(`${m.cardKey}|${executed}`);
          if (!sk) {
            warnings.push(`${m.char} 没有技能「${executed}」，已自动改为普攻`);
            executed = '普攻';
          } else {
            if (
              (sk.loop.selfExReduce || []).some((sr) => sr.kind === 'stunned_enemies') ||
              (sk.loop.exCostReduce || []).some((er) => er.gate?.minStunnedEnemies != null)
            ) {
              usesStunnedCostReduce = true;
            }
            costDetail = calcSkillExCostDetailed(sk, {
              limitBreakReducePct: m.limitBreakReducePct,
              selfBuffFlatReduce: curSelfFlatRed + (m.enchantExCostReduce || 0),
              selfBuffPctReduce: curSelfPctRed,
              otherBuffFlatReduce: curOtherFlatRed,
              otherBuffPctReduce: curOtherPctRed,
              exPctIncrease: curPctInc,
              rush,
              selfEx1Uses: selfEx1Uses[i],
              exCastBySlot,
              members,
              fohActive: isFohLive(),
              stunnedEnemies: stepStunnedEnemies,
              stateTransitions: us ? us.transitions : 0,
              ex2BlessingPerEx1: ex2BlessingPerEx1[i],
              ex2BlessingFloor: ex2BlessingFloor[i],
              casterStarAbility: m.starAbility,
              currentEx: exGauge + starCrystalEx,
            });
            const needed = costDetail.cost;
            const minReq = sk.loop.consumeAll ? sk.loop.minExReq : needed;
            const availEx = exGauge + starCrystalEx;
            if (availEx < minReq || exShortfallBlocked) {
              if (!selFailedNow) {
                shortfallSteps++;
                failReason = `中途EX不足(普攻后${exGauge}${starCrystalEx ? `+结${starCrystalEx}` : ''}<${minReq})`;
              }
              if (autoDowngradeOnLowEx) {
                if (!selFailedNow) {
                  warnings.push(`中途 EX 不足（普攻后 ${exGauge}${starCrystalEx ? `+结晶${starCrystalEx}` : ''} < 消耗 ${minReq}），${m.char} 的 ${executed} 无法开出`);
                }
                executed = '普攻';
              } else {
                exShortfallBlocked = true;
                if (!selFailedNow) {
                  warnings.push(`⚠️ 中途 EX 断档：${m.char} 普攻后仅 ${exGauge} < 施放 ${executed} 需 ${minReq}（已保留计划EX缺口，实际不计入技能伤害/次数）`);
                }
                // Preserve planned EX deficit on the gauge for gap estimation, but do NOT execute the invalid skill (no damage/buffs/shield/cooldown reset/cast count or false ex_cross_300_down Sister trigger)!
                spent = needed;
                const beforeSpend = exGauge;
                exGauge = exGauge - spent;
                exTrace.push({
                  kind: 'cost',
                  slotIdx: i,
                  label: `${m.char} ${executed}(缺口)`,
                  short: `-${spent}`,
                  delta: -spent,
                  before: beforeSpend,
                  after: exGauge,
                  overflow: 0,
                  detail: `${costDetail?.summary || `计划扣费 ${spent}`} (EX断档·未实发)`,
                });
                executed = '普攻';
              }
            } else {
              spent = needed;
              const beforeSpend = exGauge;
              // EX skill charges Sister gauge (+15.5) as it activates, before checking EX-triggered Sister cut-ins
              if (!allCharge) chargeSisterSlots(SISTER_CHARGE_EX);
              if (exGauge >= spent) {
                setExGauge(exGauge - spent);
                if (spent > 0) {
                  exTrace.push({
                    kind: 'cost',
                    slotIdx: i,
                    label: `${m.char} ${executed}`,
                    short: `-${spent}`,
                    delta: -spent,
                    before: beforeSpend,
                    after: exGauge,
                    overflow: 0,
                    detail: costDetail?.summary || `扣费 ${spent}`,
                  });
                }
              } else {
                // Consume Star Crystal buffer to cover shortfall (crystal vanishes once used >= 1)
                const deficit = spent - exGauge;
                setExGauge(0);
                starCrystalEx = 0;
                exTrace.push({
                  kind: 'cost',
                  slotIdx: i,
                  label: `${m.char} ${executed}`,
                  short: `-${spent}`,
                  delta: -(beforeSpend),
                  before: beforeSpend,
                  after: exGauge,
                  overflow: 0,
                  detail: `${costDetail?.summary || `扣费 ${spent}`}（星力結晶补足 ${deficit}）`,
                });
                awakeEvents.push({ slotIdx: i, char: m.char, stateName: '星力結晶', text: `补足EX缺口 ${deficit} 后消滅` });
              }
            }
            exAfterCost = exGauge;
            if (exGauge < minEx) minEx = exGauge;

            if (executed !== '普攻') {
              let skillOnlyExGain = 0;
              const immuneOther = Boolean(sk.loop.immuneOtherExReduce);
              for (const b of buffs[i]) {
                if ((b.kind === 'exFlatReduce' || b.kind === 'exPctReduce' || b.kind === 'exPctIncrease') && b.usesLeft != null) {
                  if (immuneOther && b.fromOtherAlly && b.kind !== 'exPctIncrease') continue;
                  b.usesLeft--;
                }
              }
              skillCastCounts[sk.key] = (skillCastCounts[sk.key] || 0) + 1;
              skillUseCountsByKey[sk.key] = (skillUseCountsByKey[sk.key] || 0) + 1;
              // Record reuse cooldown (`再使用時間 X CT`) for this slot's base EX skill (EX1/EX2 shared across +/強化 variants)
              const cdCt = parseSkillCooldownCt(sk);
              const cdBase = getCooldownBaseSlot(executed);
              if (cdCt > 0 && cdBase) {
                skillCooldownUntilCt[i][cdBase] = totalCt + cdCt;
              }
              exSkillCasters.push(i);
              exCastBySlot[i] += 1;
              stepExSkillCasts.push({ slotIdx: i, action: executed, sk, orderPos });
              // Track 属性カウント+1 (ルヴィネ EX1) & 属性カウント+2 (リーリア《彩愛》 EX1) for 40CT when main attrs >= 3
              if (distinctMainAttrs >= 3) {
                if (sk.attrCountValue >= 2 || (sk.fullText && sk.fullText.includes('属性カウント＋2'))) {
                  liliaAttrBonusCt = Math.max(liliaAttrBonusCt, 40);
                } else if (sk.attrCountValue === 1 || (sk.fullText && (sk.fullText.includes('属性カウント+1') || sk.fullText.includes('属性カウントを1増加')))) {
                  luvineAttrBonusCt = Math.max(luvineAttrBonusCt, 40);
                }
              }
              // Track live 40CT sub-attribute grants for ALL 15 sub-attribute granting skills
              const subGrantsNow = parseSubAttrGrants(sk);
              if (subGrantsNow.length > 0) {
                const subTargets = resolveSubAttrGrantTargets(subGrantsNow, i, members, true);
                for (const stg of subTargets) {
                  if (stg.slotIdx >= 0 && stg.slotIdx < 5 && ATTRIBUTES.includes(stg.attr)) {
                    liveSubAttrSlots[stg.slotIdx] = { attr: stg.attr, remainingCt: stg.durationCt || 40 };
                  }
                }
                syncLiveMemberAttrStates();
              } else if (sk.subAttrSelf && ATTRIBUTES.includes(sk.subAttrSelf) && skillHasExplicitSubAttrGrant(sk)) {
                liveSubAttrSlots[i] = { attr: sk.subAttrSelf, remainingCt: 40 };
                syncLiveMemberAttrStates();
              }
              if (sk.loop.reAdvent) {
                reAdventCharges[i] = sk.loop.reAdvent.uses;
                awakeEvents.push({
                  slotIdx: i,
                  char: m.char,
                  stateName: '再臨',
                  text: `获得再臨×${sk.loop.reAdvent.uses}（异属队友到ACT条时瞬移再动）`,
                });
              }
              const stepStunOverride =
                ovr.stunBreak && Object.prototype.hasOwnProperty.call(ovr.stunBreak, i)
                  ? Boolean(ovr.stunBreak[i])
                  : null;
              const paterEx1 = m.cardKey === NEW_YEAR_PATER && executed === 'EX1';
              hasOnEnemyStun = Boolean(
                paterEx1 ||
                sk.loop.returnPos?.gate?.onEnemyStun ||
                  (sk.loop.exGain || []).some((eg) => eg.gate?.onEnemyStun) ||
                  (sk.fullText && sk.fullText.includes('減少したスタンゲージ数×12の味方のEXゲージを回復'))
              );
              const stunBreakNow = stepStunOverride !== null ? stepStunOverride : assumeStunBreak;
              didStunBreak = hasOnEnemyStun && stunBreakNow;
              if (didStunBreak) enemyStunBreaks++;
              if (paterEx1 && didStunBreak) skillReturnPos = { kind: 'match_front2' };
              if (sk.loop.returnPos) {
                const rg = sk.loop.returnPos.gate;
                let rpOk = true;
                if (rg) {
                  if (rg.minUnison != null && active.length < rg.minUnison) rpOk = false;
                  if (rg.onEnemyStun && !stunBreakNow) rpOk = false;
                  if (rg.stealth && !wasStealthNow) rpOk = false;
                }
                if (rpOk) {
                  skillReturnPos = sk.loop.returnPos;
                  if (rg?.stealth) clearStealthAt(i);
                }
              }
              // Heal EX skills resolve HP recovery BEFORE evaluating OH/FOH-gated effects (notesAdvance, ctMods, exCostReduce, exGain)!
              const skillHealPctNow = calcSkillHealPct(sk);
              if (skillHealPctNow > 0) {
                applyPartyHealPct(skillHealPctNow);
              }
              const hotSpecNow = parseHotHealSpec(sk);
              if (hotSpecNow && hotSpecNow.pctPerCt > 0) {
                hotHealPctPerCt = hotSpecNow.pctPerCt;
                hotRemainingCt = hotSpecNow.durationCt;
              }
              const baseLoopGateCtx = {
                members,
                active,
                rush,
                activeCount: active.length,
                fohActive: isFohLive(),
                overhealActive: isOverhealLive(),
                healDriveActive: healDriveRemainingCt > 0,
                distinctAttrCount: getDistinctAttrCount(),
                wasCharged: skillWasCharged,
                wasStealth: wasStealthNow,
                wasAwake: wasAwakeAtCast,
              };
              const applyChargeGrants = (phase, gateCtx, ctx) => {
                for (const cg of sk.loop.chargeGrant || []) {
                  // 聖沙 EX2 / EX2+ charges everyone tied for last before the selective pull splits them.
                  const beforeAdvance = cg.target?.scope === 'backmost' && sk.loop.notesAdvance.length > 0;
                  const timing = cg.priority ? 'priority' : beforeAdvance ? 'beforeAdvance' : 'normal';
                  if (timing !== phase || (cg.gate && !evalLoopClauseGate(cg.gate, gateCtx))) continue;
                  const tgts = resolveLoopTargets(cg.target, i, members, positions, active, ctx);
                  for (const ti of tgts) {
                    // The rear tie is resolved before the pull, but an earlier actor in this
                    // same Unison cannot carry 聖沙's charge into the next action.
                    if (cg.target?.scope === 'backmost' && m.char === '聖沙' && m.face === 'サマーエクラエル'
                      && actionLogs.some((prev) => prev.slotIdx === ti)) continue;
                    grantChargeState(ti, cg.uses || (cg.isSuperCharge ? 2 : 1), Boolean(cg.isSuperCharge));
                    gainedCharge = true;
                    markSisterTrigger('charge_gained');
                    chargeGrantedTo.push(`${members[ti].char}${cg.isSuperCharge ? '(超蓄)' : ''}`);
                    if (cg.priority && ti === i) {
                      skillWasCharged = true;
                      if (cg.isSuperCharge) skillWasSuperCharged = true;
                      prioritySelfChargeGranted = true;
                    }
                  }
                }
              };
              // Priority self Super Charge also affects this cast.
              applyChargeGrants('priority', baseLoopGateCtx, { stealth });
              const preStealthGateCtx = { ...baseLoopGateCtx, wasCharged: skillWasCharged };
              if (sk.loop.grantsStealth && !(sk.loop.stealthGrant || []).some((sg) => sg.target?.scope === 'self')) {
                grantStealthTo(i, 40);
              }
              for (const sg of sk.loop.stealthGrant || []) {
                if (sg.gate && !evalLoopClauseGate(sg.gate, preStealthGateCtx)) continue;
                const sTgts = resolveLoopTargets(sg.target, i, members, positions, active, { stealth });
                for (const ti of sTgts) grantStealthTo(ti, sg.durationCt || 40);
              }
              stealthAlliesAtCast = validIndices.filter((ti) => stealth[ti]);
              for (const grp of sk.loop.grantReturnPos || []) {
                const tgts = resolveLoopTargets(grp.target, i, members, positions, active).filter((ti) =>
                  grp.target?.mainAttrOnly && grp.target?.filter?.length
                    ? grp.target.filter.includes(members[ti]?.attribute)
                    : true
                );
                for (const ti of tgts) {
                  buffs[ti].push({
                    kind: 'returnToOne',
                    value: 1,
                    minUnison: grp.gate?.minUnison || 0,
                    remainingCt: 99,
                    usesLeft: grp.uses || 1,
                    source: `${m.char} ${grp.label || executed}`,
                  });
                }
              }
              if (executed.startsWith('EX2+')) {
                castEx2PlusCount[i] += 1;
                selfEx2PlusUses[i] += 1;
                stepCastEx2Plus[i] = true;
              } else if (executed.startsWith('EX2')) {
                selfEx2Uses[i] += 1;
              }
              if (executed.startsWith('EX2')) {
                usedEx2 = true;
                markSisterTrigger('ex2_used');
              }
              if (executed.startsWith('EX1')) {
                usedEx1 = true;
                selfEx1Uses[i] += 1;
                markSisterTrigger('ex1_used');
              }
              markSisterTrigger('any_ex_used', (sp) => !sp.triggerCond || memberMatchesCondition(m, sp.triggerCond));
              if (isBurnSkill(sk)) markSisterTrigger('burn_applied');
              const castEffectCtx = {
                members,
                active,
                casterIdx: i,
                rush,
                wasCharged: skillWasCharged,
                fohActive: isFohLive(),
                overhealActive: isOverhealLive(),
                sashaMochi: sashaMochiAtCast,
                reincarnationLv: reincarnationLvAtCast,
                burstLv: burstLvAtCast,
                bellLv: bellLvAtCast,
                delusionLv: delusionLvAtCast,
                cravingLv: cravingLvAtCast,
                selfEx1Uses: selfEx1Uses[i],
                unisonCount: active.length,
                unisonDistinctMainAttrs: new Set(active.map((ai) => members[ai]?.attribute).filter(Boolean)).size,
                targetNotes: targetNotesOf(actorTarget),
                stealthAlliesAtCast,
              };
              if (isAtkBuffSkill(sk, castEffectCtx)) markSisterTrigger('atk_buff_ex_used');
              const didApplyAilment = isAilmentSkill(sk, castEffectCtx);
              if (didApplyAilment) {
                markSisterTrigger('ailment_applied');
                markSisterTrigger('debuff_or_ailment_applied');
              }
              if (didStunBreak) markSisterTrigger('enemy_stunned');
              // メルエル《極光》 天啓LV+1 when enemy stun gauge breaks (only when this EX actually broke enemy stun!)
              if (didStunBreak && members.some((mm) => mm?.valid && mm.char === 'メルエル《極光》' && mm.face === 'サーヴァントノヴァ')) {
                const mIdx = members.findIndex((mm) => mm?.valid && mm.char === 'メルエル《極光》' && mm.face === 'サーヴァントノヴァ');
                if (mIdx >= 0 && enlightenment.lv < 10) {
                  enlightenment.ownerIdx = mIdx;
                  enlightenment.lv = Math.min(10, enlightenment.lv + 1);
                }
              }
              if (isHealSkill(sk)) {
                usedHealEx = true;
                didCastHealEx = true;
                markSisterTrigger('heal_ex_used');
                // Heal Drive (アナ 賀正状態): HEAL ally using heal EX grants +10 EX!
                if (healDriveRemainingCt > 0 && m.profession === 'ヒール') {
                  skillOnlyExGain += 10;
                  skGainNotes.push('HD+10');
                }
                // 暴食の饗宴 (サラン《暴食》): any ally HP heal grants team ATK+20% (10CT)
                if (gluttonyFeast.active) {
                  gluttonyFeast.stacks.push(10);
                }
              }
              // Star Resonance [Attr] (梨緒 水着 清麗状態 [雷] / シノ 新春 祝砲状態 [水]): main-attr matching EX refunds pct% of spent EX
              if (spent > 0) {
                for (const [srAttr, srEntry] of Object.entries(starResonanceByAttr)) {
                  if (srEntry.left > 0 && (m.attribute === srAttr || m.god)) {
                    const refEx = Math.round(spent * ((srEntry.pct || 7) / 100));
                    srEntry.left--;
                    syncStarResonanceTotal();
                    skillOnlyExGain += refEx;
                    skGainNotes.push(`星共鳴+${refEx}(${srAttr}余${srEntry.left})`);
                  }
                }
              }
              if (isDebuffSkill(sk, castEffectCtx)) {
                usedDebuffEx = true;
                markSisterTrigger('debuff_applied');
                markSisterTrigger('debuff_or_ailment_applied');
              }
              if (isKnockbackSkill(sk)) {
                usedKnockbackEx = true;
                markSisterTrigger('knockback_ex');
              }
              for (const g of collectSkillEnemyStatusGrants(sk, raidEnemies, castEffectCtx)) {
                if (!enemyStatusApplications[g.key]) enemyStatusApplications[g.key] = [];
                const grant = { enemiesAdded: g.enemiesAdded, remainingCt: g.durationCt };
                // Grants expire separately. A repeat hit refreshes the lane
                // without extending the other lanes from the earlier cast.
                if (g.key === '百合') {
                  grant.pinned = targetOverride != null;
                  grant.lanes = [1, 2, 3, 4, 5].filter((k) => calcHitMask(sk.range, actorTarget, actorEnemyCounts[i], k));
                }
                enemyStatusApplications[g.key].push(grant);
              }
              enemyStatusAtCast = {
                萎縮: getEnemyStatusCount('萎縮'),
                混乱: getEnemyStatusCount('混乱'),
                百合: getEnemyStatusCount('百合'),
                融解: getEnemyStatusCount('融解'),
                魔障: getEnemyStatusCount('魔障'),
                帯電: getEnemyStatusCount('帯電'),
                ATKダウン: getEnemyStatusCount('ATKダウン'),
              };
              if (m.cardKey === 'ラファエロ|カリスマ藝術家') lilyEnemiesAtCast = currentLilyLanes();
              // リィベル|深淵書庫の管理者 EX1: 魔障が付与されている敵が5体以上の場合、自身の行動CT50％短縮（1CT）
              if (sk.title === '深淵書庫の管理者' && String(sk.skill || '').startsWith('EX1') && (enemyStatusAtCast.魔障 || 0) >= 5) {
                buffs[i].push({ kind: 'ctShorten', value: 50, remainingCt: 1, source: `${m.char} ${executed}(魔障≥5)` });
              }
              // シズハ|謹賀の甘酒 EX2: absorb 6 EX per confused enemy (100% recovered to party EX)
              if (sk.title === '謹賀の甘酒' && String(sk.skill || '').startsWith('EX2')) {
                const confCnt = enemyStatusAtCast.混乱 || 0;
                if (confCnt > 0) {
                  const confEx = confCnt * 6;
                  skillOnlyExGain += confEx;
                  skGainNotes.push(`混乱吸EX+${confEx}`);
                }
              }
              const extraHitsForRush = resolveAutoExtraHits(sk, {
                wasCharged: skillWasCharged,
                overheal: Math.max(0, partyHpPctBeforeCast - 100),
                healDriveActive: healDriveRemainingCt > 0,
                castSelfEx1Uses: selfEx1Uses[i],
                sashaMochi: sashaMochiAtCast,
                reincarnationLv: reincarnationLvAtCast,
                enemyStatusCounts: enemyStatusAtCast,
              });
              const effectiveHitsForRush = resolveEffectiveBaseHits(sk, m) + extraHitsForRush;
              if (effectiveHitsForRush > 0 && isMemberRaidAdvNow(i)) {
                const rushBeforeExHits = rush;
                rush += effectiveHitsForRush * (hasRushDouble ? 2 : 1);
                if (Math.floor(rush / 30) > Math.floor(rushBeforeExHits / 30)) markSisterTrigger('rush_30');
              }
              rushAtSkill = rush;

              const loopGateCtx = {
                members,
                active,
                casterIdx: i,
                rush,
                activeCount: active.length,
                fohActive: isFohLive(),
                overhealActive: isOverhealLive(),
                healDriveActive: healDriveRemainingCt > 0,
                distinctAttrCount: getDistinctAttrCount(),
                wasCharged: skillWasCharged,
                wasStealth: wasStealthNow,
                wasAwake: wasAwakeAtCast,
                stunnedEnemies: stepStunnedEnemies,
                preCastEx: exGauge + spent,
                enemyCount: raidEnemies,
                getEnemyStatusCount,
              };

              applyChargeGrants('beforeAdvance', loopGateCtx, { stealth });
              for (const adv of sk.loop.notesAdvance) {
                if (adv.gate && !evalLoopClauseGate(adv.gate, loopGateCtx)) continue;
                if (!evalNotesAdvanceExtraGate(sk, adv, loopGateCtx)) continue;
                const effAdvTarget =
                  adv.chargedAllAllies && skillWasCharged ? { scope: 'all_allies', filter: [] } : adv.target;
                let tgts = resolveLoopTargets(effAdvTarget, i, members, positions, active, { stealth });
                if (adv.raw && String(adv.raw).includes('サブ属性が付与されている味方')) {
                  tgts = tgts.filter((ti) => Boolean(members[ti]?.subAttr));
                }
                for (const ti of tgts) {
                  if (positions[ti] == null || positions[ti] <= 0) continue;
                  const advExtraCtx = {
                    members,
                    activeCount: active.length,
                    fohActive: loopGateCtx.fohActive,
                    overhealActive: loopGateCtx.overhealActive,
                    healDriveActive: loopGateCtx.healDriveActive,
                    targetCharged: Boolean(charged[ti]),
                    casterCharged: skillWasCharged,
                    partyHpPct: Math.round(partyHpPct),
                    enemyAtkDownCount: enemyStatusAtCast?.ATKダウン || 0,
                  };
                  const amt = getNotesAdvanceValue(
                    adv,
                    members[ti],
                    ctMode === 'max' ? 'min' : ctMode === 'min' ? 'max' : 'avg',
                    m,
                    rush,
                    advExtraCtx
                  );
                  const minAmt = getNotesAdvanceValue(adv, members[ti], 'min', m, rush, advExtraCtx);
                  const maxAmt = getNotesAdvanceValue(adv, members[ti], 'max', m, rush, advExtraCtx);
                  const beforeP = positions[ti];
                  positions[ti] = Math.max(NOTES_ADVANCE_FLOOR, positions[ti] - amt);
                  checkFestivePresentContact(ti, beforeP, positions[ti], false, awakeEvents, stepExRef, { deferToNextCtStart: true });
                  notesEvents.push({ slotIdx: ti, to: members[ti].char, amount: amt, minAmt, maxAmt, from: beforeP, after: positions[ti] });
                }
              }
              // Ally elevator / warp to front-2 ally position (ネーゼマイン《悪戯》 EX1, 聖沙 EX1, ルルカ EX1, アポロ|ナギサ, アナ|水着, etc.)
              // Snapshot the selected units even when they already stand at the warp destination.
              let preWarpBackmost = null;
              let preWarpSlowest = null;
              for (const aw of sk.loop.allyWarp || []) {
                const validPosAll = validIndices.filter((ti) => positions[ti] != null);
                const maxPosAll = validPosAll.length > 0 ? Math.max(...validPosAll.map((ti) => positions[ti])) : null;
                if (aw.who === 'backmost' && maxPosAll != null) {
                  preWarpBackmost = validPosAll.filter((ti) => positions[ti] === maxPosAll);
                } else if (aw.who === 'slowest_ct') {
                  preWarpSlowest = resolveLoopTargets({ scope: aw.who }, i, members, positions, active);
                }
                const distinctOnTrack = [...new Set(validIndices.map((ti) => positions[ti]).filter((p) => p != null && p > 0))].sort((a, b) => a - b);
                if (distinctOnTrack.length < 2) continue;
                const front2Pos = Math.max(NOTES_ADVANCE_FLOOR, distinctOnTrack[0]);
                let pickList = [];
                if (aw.who === 'front_3') {
                  const front3Pos = distinctOnTrack[1];
                  pickList = validIndices.filter((ti) => positions[ti] === front3Pos);
                } else if (aw.who === 'slowest_ct') {
                  pickList = preWarpSlowest;
                } else {
                  const maxOnTrack = distinctOnTrack[distinctOnTrack.length - 1];
                  pickList = validIndices.filter((ti) => positions[ti] === maxOnTrack);
                }
                for (const pickIdx of pickList) {
                  if (positions[pickIdx] > front2Pos) {
                    const beforeP = positions[pickIdx];
                    positions[pickIdx] = front2Pos;
                    notesEvents.push({
                      slotIdx: pickIdx,
                      to: members[pickIdx].char,
                      amount: beforeP - front2Pos,
                      minAmt: beforeP - front2Pos,
                      maxAmt: beforeP - front2Pos,
                      from: beforeP,
                      after: front2Pos,
                      isWarp: true,
                      warpTo: front2Pos,
                    });
                  }
                }
              }
              const targetCtx = { stealth, preWarpBackmost, preWarpSlowest };
              for (const cm of sk.loop.ctMods) {
                if (cm.minEx && exGauge + spent < cm.minEx) continue;
                if (cm.gate && !evalLoopClauseGate(cm.gate, loopGateCtx)) continue;
                const basePct = cm.perDistinctMainAttr ? cm.perDistinctMainAttr * distinctMainAttrs : cm.pct;
                const tgts = resolveLoopTargets(cm.target, i, members, positions, active, targetCtx);
                if (sk.key === 'ネーゼマイン《悪戯》|アビストリガー|EX1' && cm.target?.scope === 'backmost') {
                  backmostCritTargets = [...tgts];
                }
                const distinctProfsNow = new Set(validIndices.map((vi) => members[vi].profession).filter(Boolean)).size;
                const skUseCnt = getLiveSkillUseCount(i, sk, executed);
                const hitEnemiesEst = calcSkillRangeTargetCount(sk.range, raidEnemies);
                for (const ti of tgts) {
                  // ラクシャ|円環の守護天使 EX1 CT shorten (10%, 20CT) requires 輪廻LV >= 1
                  if (m.face === '円環の守護天使' && executed.startsWith('EX1') && (reincarnationLvAtCast || 0) < 1) {
                    continue;
                  }
                  let effPct = basePct;
                  if (cm.condBonus) {
                    const cb = cm.condBonus;
                    if (cb.reducePerHitEnemy) {
                      effPct = Math.max(0, effPct - cb.reducePerHitEnemy * hitEnemiesEst);
                    } else if (cb.onCharged && skillWasCharged) {
                      effPct = cb.pct;
                    } else if (cb.filter && cb.filter.length > 0 && memberMatchesFilter(members[ti], cb.filter)) {
                      const isAdditive = Boolean(cb.additive) || String(cb.raw || '').includes('さらに');
                      effPct = isAdditive ? Math.round((basePct + cb.pct) * 1000) / 1000 : cb.pct;
                    } else if (cb.minDistinctProf != null && distinctProfsNow >= cb.minDistinctProf) {
                      effPct = cb.pct;
                    } else if (m.face === '雨のち新春晴れ' && executed.startsWith('EX1') && String(cb.raw || '').includes('新春晴餅')) {
                      if ((sashaMochiAtCast || 0) >= 5) effPct = cb.pct;
                    } else if (cb.maxSkillUses != null && skUseCnt <= cb.maxSkillUses) {
                      effPct = cb.pct;
                    } else if (cb.minSkillUses != null && skUseCnt >= cb.minSkillUses) {
                      effPct = cb.pct;
                    }
                  }
                  if (!effPct) continue;
                  const ctDur =
                    m.cardKey === NEW_YEAR_KOUREI && executed === 'EX1' && renkiAtCast >= 25
                      ? 10
                      : cm.exDurationBonus && exGauge + spent >= cm.exDurationBonus.minEx
                      ? cm.exDurationBonus.durationCt
                      : cm.durationCt || 10;
                  buffs[ti].push({
                    kind: cm.mode === 'shorten' ? 'ctShorten' : 'ctDelay',
                    value: effPct,
                    remainingCt: cm.once ? 99 : ctDur,
                    usesLeft: cm.once ? 1 : null,
                    source: `${m.char} ${executed}`,
                  });
                }
              }
              for (const crs of sk.loop.chargeReturnShorten || []) {
                const tgts = resolveLoopTargets(crs.target, i, members, positions, active, targetCtx);
                for (const ti of tgts) {
                  buffs[ti].push({
                    kind: 'chargeReturnShorten',
                    value: crs.pct,
                    remainingCt: crs.once ? null : crs.durationCt || 30,
                    usesLeft: crs.once ? 1 : null,
                    source: `${m.char} ${executed}`,
                  });
                }
              }
              for (const msm of sk.loop.moveSpeedMod || []) {
                if (msm.gate && !evalLoopClauseGate(msm.gate, loopGateCtx)) continue;
                const tgts = resolveLoopTargets(msm.target, i, members, positions, active, targetCtx);
                for (const ti of tgts) {
                  buffs[ti] = buffs[ti].filter((b) => b.kind !== 'moveSpeedBonus');
                  buffs[ti].push({
                    kind: 'moveSpeedBonus',
                    value: msm.bonus,
                    remainingCt: msm.durationCt || 10,
                    source: `${m.char} ${executed}(移速+${msm.bonus})`,
                  });
                }
              }
              for (const eu of sk.loop.exUp) {
                if (eu.gate && !evalLoopClauseGate(eu.gate, loopGateCtx)) continue;
                const value = getExUpValue(eu, members);
                if (!value) continue;
                const mEuRush = eu.raw && String(eu.raw).match(/ラッシュ(\d+)以上の時/);
                if (mEuRush && rush < Number(mEuRush[1])) continue;
                let euDur = eu.durationCt || 25;
                if (m.starAbility?.loopExUpDurationDelta?.length) {
                  const baseEx = String(sk.skill || '').split('（')[0];
                  for (const d of m.starAbility.loopExUpDurationDelta) {
                    if (d.deltaFrom5 && (d.skills.includes(sk.skill) || d.skills.includes(baseEx))) {
                      euDur = Math.max(1, euDur + d.deltaFrom5);
                    }
                  }
                }
                const tgts = resolveLoopTargets(eu.target, i, members, positions, active, targetCtx);
                for (const ti of tgts) {
                  buffs[ti].push({
                    kind: 'exUp',
                    value,
                    remainingCt: euDur,
                    source: `${m.char} ${executed}`,
                  });
                }
              }
              // Extra runtime loop mechanics parsed from fullText (audit batch: CT shorten, EX上昇, 纏雷の恩寵, 葬礼の呪縛, ラファエロ EX1 pull)
              if (sk.fullText) {
                const ft = sk.fullText;
                // 1. Dynamic CT shorten (ソフィア|温かシーツおばけ EX1, セーラ EX1, マリオン《葬礼》 EX1, レミカ(ちぃ) EX1)
                if (ft.includes('闇属性の異なるタイプの数×6％短縮')) {
                  const darkProfs = new Set(
                    validIndices
                      .filter((ti) => memberMatchesFilter(members[ti], ['闇']) && members[ti].profession)
                      .map((ti) => members[ti].profession)
                  ).size;
                  if (darkProfs > 0) {
                    buffs[i].push({ kind: 'ctShorten', value: darkProfs * 6, remainingCt: 1, source: `${m.char} ${executed}` });
                  }
                } else if (ft.includes('闇属性の異なるタイプの数×3％短縮')) {
                  const darkProfs = new Set(
                    validIndices
                      .filter((ti) => memberMatchesFilter(members[ti], ['闇']) && members[ti].profession)
                      .map((ti) => members[ti].profession)
                  ).size;
                  if (darkProfs > 0) {
                    for (const ti of validIndices) {
                      if (memberMatchesFilter(members[ti], ['闇'])) {
                        buffs[ti].push({ kind: 'ctShorten', value: darkProfs * 3, remainingCt: 5, source: `${m.char} ${executed}` });
                      }
                    }
                  }
                } else if (ft.includes('ネビュラの味方の数×3％短縮')) {
                  const nebCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['ネビュラ'])).length;
                  if (nebCnt > 0) {
                    for (const ti of validIndices) {
                      if (memberMatchesFilter(members[ti], ['魔族'])) {
                        buffs[ti].push({ kind: 'ctShorten', value: nebCnt * 3, remainingCt: 5, source: `${m.char} ${executed}` });
                      }
                    }
                  }
                } else if (ft.includes('流星学園附属の味方の数×')) {
                  const ryuCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['流星学園附属'])).length;
                  const mR = ft.match(/流星学園附属の味方の数×(?:\[通\]\d+％)?(?:\[EX\])?(\d+)％短縮/);
                  const pct = mR ? ryuCnt * Number(mR[1]) : 0;
                  if (pct > 0) {
                    const r1 = resolveLoopTargets({ scope: 'right_self', lanes: 1, filter: [] }, i, members, positions, active);
                    const targets = r1.length > 0 ? r1 : [i];
                    for (const ti of targets) {
                      buffs[ti].push({ kind: 'ctShorten', value: pct, remainingCt: 30, source: `${m.char} ${executed}` });
                    }
                  }
                }

                // 2. マトイ《纏雷》 EX1: 纏雷の恩寵 is structurally parsed into loop.notesAdvance & loop.chargeGrant.
                // 3. ラファエロ|カリスマ藝術家 EX1: Lily pull is handled once by sk.loop.notesAdvance + evalNotesAdvanceExtraGate (no duplicate push).

                // 4. Dynamic EX上昇 (アニュラス EX1, キサナ浜辺 EX1, マグダレナ(ちぃ) EX1, ベアトリス EX1, ヴィーナス(ちぃ) EX1, ウィステリア《怠惰》 EX1)
                if (ft.includes('EX上昇')) {
                  const mDynExUp = ft.match(/自身のEX上昇をチーム内の異なる属性の数×(\d+)アップ(?:[（(](\d+)CT[）)])?/);
                  if (mDynExUp) {
                    const perAttr = Number(mDynExUp[1]) || 0;
                    const dur = Number(mDynExUp[2]) || 25;
                    const distNow = getDistinctAttrCount();
                    if (perAttr * distNow > 0) {
                      buffs[i].push({ kind: 'exUp', value: perAttr * distNow, remainingCt: dur, source: `${m.char} ${executed}(${distNow}异属)` });
                    }
                  } else if (ft.includes('光属性または闇属性の味方の数×8')) {
                    const ldCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['光', '闇'])).length;
                    const colCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['コラプサー'])).length;
                    const v = ldCnt * (colCnt >= 3 ? 12 : 8);
                    if (v > 0) buffs[i].push({ kind: 'exUp', value: v, remainingCt: 25, source: `${m.char} ${executed}` });
                  } else if (ft.includes('チーム内の神族の数×8')) {
                    if (rush >= 30) {
                      const godCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['神族'])).length;
                      const gaCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['守護天使'])).length;
                      const v = godCnt * (gaCnt >= 3 ? 12 : 8);
                      if (v > 0) buffs[i].push({ kind: 'exUp', value: v, remainingCt: 25, source: `${m.char} ${executed}` });
                    }
                  } else if (ft.includes('自身のEX上昇を40（炎属性または極星学園')) {
                    const fkCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['炎', '極星学園'])).length;
                    buffs[i].push({ kind: 'exUp', value: fkCnt >= 3 ? 60 : 40, remainingCt: 25, source: `${m.char} ${executed}` });
                  } else if (ft.includes('EX上昇を自身のEXスキル1の使用回数×20アップ')) {
                    const v = Math.min(60, Math.max(1, selfEx1Uses[i]) * 20);
                    buffs[i].push({ kind: 'exUp', value: v, remainingCt: 25, source: `${m.char} ${executed}` });
                  } else if (ft.includes('自身のEX上昇30ダウン')) {
                    buffs[i].push({ kind: 'exUp', value: -30, remainingCt: 20, source: `${m.char} ${executed}(降EX上昇)` });
                  } else if (ft.includes('EX上昇ダウンをすべて解除')) {
                    buffs[i] = buffs[i].filter((b) => !(b.kind === 'exUp' && b.value < 0));
                  }
                }

                // 5. マリオン《葬礼》 EX2: 葬礼の呪縛 (ネビュラ数×16 EX absorb, 100% recovery)
                if (ft.includes('葬礼の呪縛') && ft.includes('ネビュラの味方の数×16')) {
                  const nebCnt = validIndices.filter((ti) => memberMatchesFilter(members[ti], ['ネビュラ'])).length;
                  const g = nebCnt * 16;
                  if (g > 0) {
                    skillOnlyExGain += g;
                    skGainNotes.push(`葬礼吸EX+${g}`);
                  }
                }

                // 6. アポロ|流星ライダー EX2: スタンゲージを全減少させてスタン状態にし、減少したスタンゲージ数×12の味方のEXゲージを回復
                if (didStunBreak && ft.includes('減少したスタンゲージ数×12の味方のEXゲージを回復')) {
                  const stunEx = 5 * 12; // standard boss 5-bar stun gauge break -> +60 EX
                  skillOnlyExGain += stunEx;
                  skGainNotes.push(`破晕回EX+${stunEx}`);
                }
              }
              for (const er of sk.loop.exCostReduce) {
                if (er.kind === 'ex2_per_ex1_use') {
                  ex2BlessingPerEx1[i] = Math.max(ex2BlessingPerEx1[i], er.value);
                  ex2BlessingFloor[i] = Math.max(ex2BlessingFloor[i], er.minFloor || 150);
                  continue;
                }
                const val = evalExCostReduceEntry(er, {
                  members,
                  active,
                  casterIdx: i,
                  rush,
                  activeCount: active.length,
                  fohActive: isFohLive(),
                  overhealActive: isOverhealLive(),
                  healDriveActive: healDriveRemainingCt > 0,
                  enemyCount: raidEnemies,
                  flameActive: Boolean(flameZoneAtCast),
                  skillUseCount: getLiveSkillUseCount(i, sk, executed),
                  wasCharged: skillWasCharged,
                  wasStealth: wasStealthNow,
                  stunnedEnemies: stepStunnedEnemies,
                  preCastEx: exGauge + spent,
                  bellLv: bellLvAtCast,
                });
                if (val <= 0) continue;
                if (er.gate?.stealth && String(er.raw || '').includes('ステルス状態を解除')) {
                  clearStealthAt(i);
                }
                const tgts = resolveLoopTargets(er.target, i, members, positions, active);
                for (const ti of tgts) {
                  buffs[ti].push({
                    kind: er.unit === 'flat' ? 'exFlatReduce' : 'exPctReduce',
                    value: val,
                    fromOtherAlly: ti !== i,
                    remainingCt: er.durationCt || null,
                    usesLeft: er.uses || 1,
                    source: `${m.char} ${executed}`,
                  });
                }
              }
              // The current cast has already consumed its discounts. A new one
              // survives normal/charge turns until the next successful EX.
              if (m.cardKey === NEW_YEAR_KOUREI && executed.startsWith('EX2') && renkiAtCast >= 80) {
                const value = executed === 'EX2+' ? 50 : 30;
                buffs[i].push({ kind: 'exFlatReduce', value, fromOtherAlly: false, remainingCt: null,
                  usesLeft: 1, source: `${m.char} ${executed}` });
                skGainNotes.push(`下次EX减费${value}`);
              }
              if (m.cardKey === NEW_YEAR_PATER && executed.startsWith('EX2') && inkLvAtCast >= 90) {
                const gainInk = executed === 'EX2+' ? 40 : 20;
                skillOnlyExGain += gainInk;
                skGainNotes.push(`墨染LV${inkLvAtCast} 吸EX+${gainInk}`);
              }
              applyChargeGrants('normal', loopGateCtx, targetCtx);
              // Priority self Super Charge (e.g. 聖沙|サマーエクラエル `2回行動まで・優先発動`) consumes 1 action at the end of this casting turn, leaving 1 action for next turn!
              if (prioritySelfChargeGranted) {
                consumeOneChargeAction(i);
              }
              for (const eg of sk.loop.exGain) {
                if (eg.kind === 'ex_refund') {
                  if (eg.gate?.minRush != null && rush < eg.gate.minRush) continue;
                  const rfSrc = `${m.char} ${executed}`;
                  // 1回発動まで: do not stack duplicate EX還元 from the same caster; preserve existing progress if already pending
                  const existIdx = pendingExRefunds.findIndex((p) => p.ownerIdx === i);
                  if (existIdx < 0) {
                    pendingExRefunds.push({
                      ownerIdx: i,
                      targetRush: rush + (eg.rushThreshold || 30),
                      value: eg.value,
                      source: rfSrc,
                    });
                    awakeEvents.push({
                      slotIdx: i,
                      char: m.char,
                      stateName: 'EX還元',
                      text: `待RUSH达${rush + (eg.rushThreshold || 30)}(+${eg.rushThreshold || 30})返还EX+${eg.value}`,
                    });
                  }
                } else {
                  const curDistAttr = getDistinctAttrCount();
                  const g = evaluateExGainEntry(eg, {
                    members,
                    active,
                    activeCount: active.length,
                    casterIdx: i,
                    skillObj: sk,
                    rush,
                    fohActive: isFohLive(),
                    overhealActive: isOverhealLive(),
                    healDriveActive: healDriveRemainingCt > 0,
                    wasCharged: skillWasCharged,
                    wasStealth: wasStealthNow,
                    skillUseCount: getLiveSkillUseCount(i, sk, executed),
                    assumeStunBreak: stunBreakNow,
                    stunnedEnemies: stepStunnedEnemies,
                    starMarkLv: starMark.active ? starMark.lv : 0,
                    bellLv: bellLvAtCast,
                    preCastEx: exGauge + spent,
                    distinctAttrCount: curDistAttr,
                  });
                  if (g > 0) {
                    skillOnlyExGain += g;
                    if (eg.kind === 'absorb_distinct_attr') {
                      const accTag = accAttrBonusTl > 0 ? `,含饰品+${accAttrBonusTl}` : '';
                      skGainNotes.push(`星紋吸EX+${g}(${curDistAttr}异属${accTag})`);
                    } else if (eg.kind === 'absorb') skGainNotes.push(`吸EX+${g}`);
                    else skGainNotes.push(`技回+${g}`);
                  }
                }
              }
              for (const rg of sk.loop.rushGain) {
                if (rg.gate && !evalLoopClauseGate(rg.gate, loopGateCtx)) continue;
                if (rg.mode === 'flat') {
                  const rPrev = rush;
                  rush += rg.value;
                  if (Math.floor(rush / 30) > Math.floor(rPrev / 30)) markSisterTrigger('rush_30');
                } else if (rg.mode === 'double') {
                  const rTgts = resolveLoopTargets(rg.target || { scope: 'self', filter: [] }, i, members, positions, active, { stealth });
                  for (const ti of rTgts) {
                    buffs[ti].push({ kind: 'rushDouble', value: 2, remainingCt: rg.durationCt || 5, source: `${m.char} ${executed}` });
                  }
                }
              }
              // Add EX skill's own EX recovery/absorb strictly AFTER EX cost deduction (capped at 400) so trailing unison allies can use it!
              if (skillOnlyExGain > 0) {
                skGain += skillOnlyExGain;
                addExCapped(skillOnlyExGain, {
                  kind: 'skill',
                  slotIdx: i,
                  label: `${m.char} 技回`,
                  short: `+${skillOnlyExGain}`,
                  detail: skGainNotes.join(' + '),
                });
              }
              // Post-skill counter updates:
              if (m.cardKey === NEW_YEAR_KOUREI) {
                us.renki = Math.min(100, renkiAtCast + (executed === 'EX1' ? 5 : 10));
              }
              if (m.cardKey === NEW_YEAR_PATER && inkZoneAtCast) {
                const lane = inkTarget - 1;
                inkFronts[lane] = Math.max(0, inkFronts[lane] - (executed === 'EX2+' ? 8 : 5));
              }
              // 1) サーシャ|雨のち新春晴れ: EX1/EX2 -> 新春晴餅+1 (max 10); EX2+ -> 新春晴餅-3 (min 0)
              if (i === sashaMochi.ownerIdx) {
                if (executed.startsWith('EX2+')) {
                  sashaMochi.count = Math.max(0, sashaMochi.count - 3);
                } else if (executed.startsWith('EX1') || executed.startsWith('EX2')) {
                  sashaMochi.count = Math.min(sashaMochi.max, sashaMochi.count + 1);
                }
              }
              // 2) ネーゼマイン《悪戯》: EX1 (+2/+3/+4) / EX2 / EX2+ (+4/+5/+6) pushes active シェアハートボンバー backward across enemies -> 爆裂LV +enemyCount (max 10)
              if (i === abyssBomb.ownerIdx && abyssBomb.active) {
                const pushDelta = m.starAbility?.abyssBombPushDelta || 0;
                const basePush = executed.startsWith('EX1') ? 4 : executed.startsWith('EX2') ? 6 : 0;
                const pushAmt = basePush > 0 ? Math.max(1, basePush + pushDelta) : 0;
                if (pushAmt > 0) {
                  abyssBomb.pos += pushAmt;
                  if (!abyssBomb.swept && abyssBomb.pos >= 4) {
                    abyssBomb.swept = true;
                    abyssBomb.lv = Math.min(abyssBomb.maxLv, abyssBomb.lv + raidEnemies);
                  }
                  if (abyssBomb.pos >= 30) abyssBomb.active = false;
                }
              }
              // Resolve EX還元 immediately after skill cost deduction & RUSH hits
              resolvePendingExRefunds(i);
              // Fire any Sister triggered during this EX skill immediately so her gauge resets to 0 and
              // subsequent actors' Normal/EX + Unison Attack continue recharging her during this same CT!
              flushReadyMidStepSisters('post');
            }
          }
        }
        // Consume one-shot rushDouble passive after actor's action
        for (const b of buffs[i]) {
          if (b.kind === 'rushDouble' && b.usesLeft != null) b.usesLeft--;
        }
      }

      if (exGauge < minEx) minEx = exGauge;
      stepSpent += spent;
      stepActionGain += gain;
      stepSkillGain += skGain;

      // Calculate return CT for this actor (including awake state CT shorten/delta, 3+ unison Over-Enchant & returnToOne!)
      const uni3EnchShorten = !allCharge && active.length >= 3 && m.enchantUnison3CtPct > 0 ? m.enchantUnison3CtPct : 0;
      const finalShorten =
        m.extraCtShortenPct +
        awakeCtShorten +
        uni3EnchShorten +
        buffs[i].filter((b) => b.kind === 'ctShorten').reduce((a, b) => a + b.value, 0);
      const finalDelay = buffs[i].filter((b) => b.kind === 'ctDelay').reduce((a, b) => a + b.value, 0);
      const baseCt = Math.max(
        CT_SHORTEN_FLOOR,
        (m.enchantFastestCt || ctMode === 'min' ? m.ctMin : ctMode === 'avg' ? Math.round((m.ctMin + m.ctMax) / 2) : m.ctMax) + awakeCtDelta
      );
      const matchedReturnToOneBuffs = buffs[i].filter(
        (b) => b.kind === 'returnToOne' && (b.usesLeft == null || b.usesLeft > 0) && (!b.minUnison || active.length >= b.minUnison)
      );
      const matchedReturnToOneBuff = matchedReturnToOneBuffs[0] || null;
      const hasReturnToOne = Boolean(matchedReturnToOneBuff);

      // プリムラ / イングリット / サラン《暴食》 EX2/EX2+: consumes all overheal HP back to 100% after skill effects finish
      // (even when opening FOH was checked — unless Heal Drive is actively guaranteeing OH/FOH!)
      if (healDriveRemainingCt <= 0 && executed !== '普攻' && executed !== '蓄力' && executed !== '待機') {
        const skEnd = dbIndex.skillByKey.get(`${m.cardKey}|${executed}`);
        if (skEnd?.fullText && skEnd.fullText.includes('オーバーヒール分のHPを全て消費') && partyHpPct > 100) {
          partyHpPct = 100;
        }
      }

      let returnCt;
      let returnNote = '';
      let deferMatchFront2 = false;
      let returnCtDist = null;
      const rawCtMin = m.ctMin;
      const rawCtMax = m.enchantFastestCt ? m.ctMin : m.ctMax;
      // Priority: active `returnToOne` buff (e.g. フィオナ《魔王》 魔王状態 觉退1 / ミルフィー 激励退1) takes precedence
      // over skill `match_front2` (e.g. ルルゥ EX1) and is always consumed at the end of this action so it never leaks!
      if (hasReturnToOne) {
        returnCt = 1;
        returnNote = matchedReturnToOneBuff.source?.includes('激励') ? '激励退1' : '觉退1';
        returnCtDist = [{ ct: 1, prob: 1, count: 1, total: 1, rawCts: [1] }];
        for (const rb of matchedReturnToOneBuffs) {
          if (rb.usesLeft != null) rb.usesLeft--;
        }
      } else if (skillReturnPos) {
        if (skillReturnPos.kind === 'fixed_1') {
          returnCt = 1;
          returnNote = '技退1';
          returnCtDist = [{ ct: 1, prob: 1, count: 1, total: 1, rawCts: [1] }];
        } else if (skillReturnPos.kind === 'match_front2') {
          // Defer evaluation until after all skills in this Unison have finished pulling allies!
          deferMatchFront2 = true;
          returnCt = timeStopReady ? CT_SHORTEN_FLOOR : calcEffectiveActionCt(baseCt, finalShorten, finalDelay);
          returnCtDist = timeStopReady
            ? [{ ct: CT_SHORTEN_FLOOR, prob: 1, count: 1, total: 1, rawCts: [CT_SHORTEN_FLOOR] }]
            : buildReturnCtDistribution(rawCtMin, rawCtMax, awakeCtDelta, finalShorten, finalDelay);
        }
      } else if (timeStopReady) {
        // Time-stop warmup completed: all units fixed at 5CT return
        returnCt = CT_SHORTEN_FLOOR;
        returnCtDist = [{ ct: CT_SHORTEN_FLOOR, prob: 1, count: 1, total: 1, rawCts: [CT_SHORTEN_FLOOR] }];
      } else if (allCharge || executed === '蓄力') {
        let chgCt = allCharge
          ? calcChargeReturnCt(execOrder.map((idx) => members[idx].profession))
          : calcChargeReturnCt([m.profession]);
        let chgShortenPct = 0;
        if (m.sisterFirstChargeShortenPct > 0 && !firstChargeShortenUsed[i]) {
          chgShortenPct += m.sisterFirstChargeShortenPct;
          firstChargeShortenUsed[i] = true;
        }
        for (const b of buffs[i]) {
          if (b.kind === 'chargeReturnShorten' && (b.usesLeft == null || b.usesLeft > 0)) {
            chgShortenPct += b.value;
            if (b.usesLeft != null) b.usesLeft--;
          }
        }
        if (chgShortenPct > 0) {
          chgCt = Math.max(1, floorSafe(chgCt * Math.max(0, 1 - chgShortenPct / 100)));
        }
        returnCt = chgCt;
        returnCtDist = [{ ct: chgCt, prob: 1, count: 1, total: 1, rawCts: [chgCt] }];
      } else {
        returnCt = calcEffectiveActionCt(baseCt, finalShorten, finalDelay);
        returnCtDist = buildReturnCtDistribution(rawCtMin, rawCtMax, awakeCtDelta, finalShorten, finalDelay);
      }

      const autoReturnCt = returnCt;
      let isManualReturnCt = false;
      let manualRollProb = null;
      const manualRetRaw =
        enableStepCtOverride && ovr.returnCt && Object.prototype.hasOwnProperty.call(ovr.returnCt, i)
          ? ovr.returnCt[i]
          : '';
      if (manualRetRaw !== '' && manualRetRaw != null && Number.isFinite(Number(manualRetRaw))) {
        const manualVal = Math.max(1, Math.min(30, Math.round(Number(manualRetRaw))));
        returnCt = manualVal;
        isManualReturnCt = true;
        deferMatchFront2 = false;
        returnNote = returnNote ? `手改/${returnNote}` : '手改';
        manualRollProb = returnCtDist.reduce((acc, e) => acc + (e.ct <= manualVal ? e.prob : 0), 0);
      }
      const returnCtMin = returnCtDist[0]?.ct ?? autoReturnCt;
      const returnCtMax = returnCtDist[returnCtDist.length - 1]?.ct ?? autoReturnCt;

      // Check awake/unique state exit (EX2+ used or normal attack decrements gauge to 0)
      if (us && us.active) {
        let shouldExit = false;
        if (us.spec.decOnEx2Plus && executed.startsWith('EX2+')) {
          us.gauge = Math.max(0, us.gauge - 1);
          shouldExit = us.gauge === 0;
          if (shouldExit) us.renki = Math.max(0, us.renki - 50);
        } else if (us.spec.exitOnEx2Plus && executed.startsWith('EX2+')) {
          shouldExit = true;
        } else if (us.spec.decOnNormal && didNormalAttack) {
          us.gauge = Math.max(0, us.gauge - 1);
          if (us.gauge <= 0) shouldExit = true;
        }
        if (shouldExit) {
          us.active = false;
          us.gauge = 0;
          us.ctAccum = 0;
          us.exits += 1;
          exitedAwakeOrderPos[i] = orderPos;
          markSisterTrigger('state_transition');
          // サラン《暴食》: returning from 暴食状態 heals party HP 100%, which also procs 暴食の饗宴 if active
          if (us.spec.name === '暴食状態' && gluttonyFeast.active) {
            gluttonyFeast.stacks.push(10);
          }
          // 星力共鳴[雷/水]: granted while awake state active; clear any leftover procs when exiting that state
          for (const [srAttr, srEntry] of Object.entries(starResonanceByAttr)) {
            if (
              srEntry.ownerIdx === i &&
              srEntry.left > 0 &&
              us.spec.onEnterEffects.some((e) => e.kind === srEntry.kind && e.clearOnExit)
            ) {
              const lost = srEntry.left;
              srEntry.left = 0;
              syncStarResonanceTotal();
              awakeEvents.push({
                slotIdx: i,
                char: m.char,
                stateName: `星力共鳴[${srAttr}]`,
                text: `${srEntry.stateName || us.spec.name}解除，剩余 ${lost} 次星力共鳴失效`,
              });
            }
          }
          if (us.spec.shrinkMaxOnExit) us.maxGauge = Math.max(1, us.maxGauge - 1);
          if (us.spec.maxExitsBeforeVanish) {
            if (us.exits >= us.spec.maxExitsBeforeVanish) {
              us.vanished = true;
              awakeEvents.push({
                slotIdx: i,
                char: m.char,
                stateName: us.spec.name,
                text: `达到上限(${us.exits}/${us.spec.maxExitsBeforeVanish}次)，固有槽消滅`,
              });
            } else {
              awakeEvents.push({
                slotIdx: i,
                char: m.char,
                stateName: us.spec.name,
                text: `退出${us.spec.name}(${us.exits}/${us.spec.maxExitsBeforeVanish}，余${us.spec.maxExitsBeforeVanish - us.exits}次)`,
              });
            }
          }
        }
      }

      // Consume one-shot CT shorten buffs (e.g. せつな【チョコ】, 聖沙【水着】, マトイ)
      for (const b of buffs[i]) {
        if (b.kind === 'ctShorten' && b.usesLeft != null) b.usesLeft--;
      }

      actionLogs.push({
        orderPos,
        slotIdx: i,
        targetEnemy: didNormalAttack ? actorTarget : 0,
        targetNotes: didNormalAttack ? targetNotesOf(actorTarget) : '',
        enemyCount: actorEnemyCounts[i],
        char: m.char,
        face: m.face,
        planned,
        executed,
        effExUp,
        spent,
        costDetail,
        gain,
        skGain,
        skGainNotes,
        exBeforeAction,
        exAfterNormal,
        exAfterCost,
        exAfterAction: exGauge,
        rushBeforeAction,
        rushAtSkill: executed !== '普攻' && executed !== '蓄力' && executed !== '待機' ? rushAtSkill : rush,
        wasAwakeAtCast,
        ...(inkOwner >= 0 ? { inkZoneAtCast, inkLvAtCast, inkTarget } : {}),
        ...(battle ? { critical, normalRushProc: Boolean(didNormalAttack && normalRushProc && isMemberRaidAdvNow(i)) } : {}),
        flameZoneAtCast,
        ...(renkiAtCast != null ? { renkiAtCast, renkiAfterSkill: us.renki, swordDanceAfterSkill: us.active } : {}),
        wasGodAtCast,
        awakeTransitionsAtCast,
        sashaMochiAtCast,
        burstLvAtCast,
        bellLvAtCast,
        reincarnationLvAtCast,
        delusionLvAtCast,
        cravingLvAtCast,
        enemyStatusAtCast,
        ...(lilyEnemiesAtCast ? { lilyEnemiesAtCast } : {}),
        wasCharged: skillWasCharged,
        wasSuperCharged: skillWasSuperCharged,
        attackedWithCharge: wasChargedNow,
        attackedWithSuperCharge: wasSuperChargedNow,
        chargeGrantedTo,
        ...(backmostCritTargets ? { backmostCritTargets } : {}),
        ...(stealthAlliesAtCast ? { stealthAlliesAtCast } : {}),
        healDriveActiveAtCast,
        isHealEx: didCastHealEx,
        partyHpPctBeforeCast,
        partyHpPctAfterCast: Math.round(partyHpPct),
        failReason,
        cooldownRem,
        cooldownUntil,
        cooldownBlocked,
        exShortfallBlocked,
        unisonBlockedFallback: Boolean(unisonBlockedFallbackMap[i]),
        returnCt,
        autoReturnCt,
        isManualReturnCt,
        manualRollProb,
        returnCtDist,
        returnCtMin,
        returnCtMax,
        rawCtMin,
        rawCtMax,
        returnNote,
        _deferMatchFront2: deferMatchFront2,
        hasOnEnemyStun,
        didStunBreak,
        usesStunnedCostReduce,
        stunnedEnemiesUsed: usesStunnedCostReduce ? stepStunnedEnemies : null,
        shortenPct: Math.round(finalShorten * 10) / 10,
        notesEvents,
      });
    }
    currentExecOrderPos = execOrder.length;

    // 3A2. Resolve deferred `match_front2` (贴2位) return positions AFTER all Unison skills have finished pulling,
    // and BEFORE Step 3B awake gauge accumulation (so next-turn awake buffs like フィオナ《魔王》 觉退1 are NOT consumed on the awakening step!).
    // Also honors any `returnToOne` buff granted later in this same Unison (e.g. ミルフィー 激励 on a leader who acted earlier).
    for (const log of actionLogs) {
      if (log.isManualReturnCt) {
        delete log._deferMatchFront2;
        continue;
      }
      const lateRetBuffs = buffs[log.slotIdx].filter(
        (b) => b.kind === 'returnToOne' && (b.usesLeft == null || b.usesLeft > 0) && (!b.minUnison || active.length >= b.minUnison)
      );
      if (lateRetBuffs.length > 0 && log.returnCt !== 1) {
        log.returnCt = 1;
        log.autoReturnCt = 1;
        log.returnCtDist = [{ ct: 1, prob: 1, count: 1, total: 1, rawCts: [1] }];
        log.returnCtMin = 1;
        log.returnCtMax = 1;
        log.returnNote = lateRetBuffs[0].source?.includes('激励') ? '激励退1' : '觉退1';
        for (const rb of lateRetBuffs) {
          if (rb.usesLeft != null) rb.usesLeft--;
        }
        delete log._deferMatchFront2;
        continue;
      }
      if (!log._deferMatchFront2) continue;
      const onTrack = validIndices
        .filter((ti) => ti !== log.slotIdx && positions[ti] != null && positions[ti] > 0)
        .sort((a, b) => positions[a] - positions[b] || a - b);
      if (onTrack.length > 0) {
        const f2 = Math.max(1, positions[onTrack[0]]);
        log.returnCt = f2;
        log.autoReturnCt = f2;
        log.returnCtDist = [{ ct: f2, prob: 1, count: 1, total: 1, rawCts: [f2] }];
        log.returnCtMin = f2;
        log.returnCtMax = f2;
        log.returnNote = '贴2位';
      }
      delete log._deferMatchFront2;
    }

    // 3A2. Unison Attack RUSH (+1 flat; under Total War 0-RUSH rule, counted strictly by whether leader is advantageous!)
    const unisonAttackCount = actionLogs.filter(
      (a) => a.executed !== '蓄力' && a.executed !== '待機' && a.executed !== 'Unison'
    ).length;
    const didUnisonAttack = !allCharge && isUnison && unisonAttackCount >= 2;
    const unisonInkZone = snapshotInk();
    const unisonFlameZone = snapshotFlame();
    let stepUnisonRushGain = 0;
    if (didUnisonAttack && isMemberRaidAdvNow(leaderIdx)) {
      const rushBeforeUnison = rush;
      rush += 1;
      stepUnisonRushGain = 1;
      if (Math.floor(rush / 30) > Math.floor(rushBeforeUnison / 30)) markSisterTrigger('rush_30');
    }

    // 3B. Accumulate awake/unique state gauges for all party members after actions complete
    // Important Kurusta rule: a character who JUST exited awake state in this step (e.g. cast EX2+)
    // remains in exit transition until the whole unison/CT action finishes — so NO gauge is charged
    // during that CT (neither from self nor from later allies in the same unison); next CT starts strictly at 0!
    const rushTensGained = Math.floor(rush / 10) - Math.floor(rushBefore / 10);
    for (const ui of validIndices) {
      const us = uniqueStates[ui];
      if (!us || us.active || us.vanished) continue;
      if (exitedAwakeOrderPos[ui] >= 0) continue;
      const cr = us.spec.chargeRule;
      const uPos = members[ui].position ?? ui + 1;
      let delta = 0;

      if (cr.kind === 'rush_per_10') {
        delta = Math.max(0, rushTensGained);
      } else if (cr.kind === 'ct_1_unison_4') {
        if (isUnison && !allCharge) delta = cr.unisonGain;
      } else if (cr.kind === 'lead_unison') {
        if (didUnisonAttack && leaderIdx === ui && actionLogs.some((a) => a.slotIdx === ui &&
          a.executed !== '蓄力' && a.executed !== '待機' && a.executed !== 'Unison')) delta = 1;
      } else if (cr.kind === 'self_unison') {
        if (isUnison && !allCharge && active.includes(ui)) delta = 1;
      } else if (cr.kind === 'any_ally_unison') {
        if (isUnison && !allCharge) delta = 1;
      } else if (cr.kind === 'all_ally_ex_1_2') {
        for (const c of stepExSkillCasts) {
          if (c.action.startsWith('EX2')) delta += cr.ex2;
          else if (c.action.startsWith('EX1')) delta += cr.ex1;
        }
      } else if (cr.kind === 'self_ex1') {
        if (stepExSkillCasts.some((c) => c.slotIdx === ui && c.action.startsWith('EX1'))) delta = 1;
      } else if (cr.kind === 'self_action') {
        if (actionLogs.some((a) => a.slotIdx === ui && a.executed !== '待機')) delta = 1;
      } else if (cr.kind === 'any_ally_action') {
        delta = actionLogs.filter((a) => a.executed !== '待機').length;
      } else if (cr.kind === 'self_normal_crit') {
        if (actionLogs.some((a) => a.slotIdx === ui && a.critical !== false && a.executed !== '蓄力' && a.executed !== '待機')) delta = 1;
      } else if (cr.kind === 'self_charged_normal') {
        if (wasChargedMap[ui] && actionLogs.some((a) => a.slotIdx === ui && a.executed !== '蓄力' && a.executed !== '待機')) delta = 1;
      } else if (cr.kind === 'self_normal_or_other_charged') {
        if (actionLogs.some((a) => a.slotIdx === ui && a.executed !== '蓄力' && a.executed !== '待機')) delta += 1;
        for (const a of actionLogs) {
          if (a.slotIdx !== ui && wasChargedMap[a.slotIdx] && a.executed !== '蓄力' && a.executed !== '待機') delta += 1;
        }
      } else if (cr.kind === 'self_ex1_or_ex2') {
        if (stepExSkillCasts.some((c) => c.slotIdx === ui && (c.action.startsWith('EX1') || c.action.startsWith('EX2')))) delta = 1;
      } else if (cr.kind === 'self_ex1_1_ex2_2') {
        for (const c of stepExSkillCasts) {
          if (c.slotIdx !== ui) continue;
          if (!c.action.startsWith('EX2+') && c.action.startsWith('EX2')) delta += cr.ex2;
          else if (!c.action.startsWith('EX1+') && c.action.startsWith('EX1')) delta += cr.ex1;
        }
      } else if (cr.kind === 'self_ex2') {
        if (stepExSkillCasts.some((c) => c.slotIdx === ui && !c.action.startsWith('EX2+') && c.action.startsWith('EX2'))) delta = 1;
      } else if (cr.kind === 'right1_ex2') {
        for (const c of stepExSkillCasts) {
          const cPos = members[c.slotIdx].position ?? c.slotIdx + 1;
          if (cPos - uPos === 1 && c.action.startsWith('EX2')) delta += 1;
        }
      } else if (cr.kind === 'ally_heal_ex') {
        for (const c of stepExSkillCasts) {
          if (members[c.slotIdx].profession === 'ヒール' && isHealSkill(c.sk)) delta += 1;
        }
      } else if (cr.kind === 'filtered_ex_1_2') {
        for (const c of stepExSkillCasts) {
          if (!memberMatchesFilter(members[c.slotIdx], cr.filter)) continue;
          if (c.action.startsWith('EX2')) delta += cr.ex2;
          else if (c.action.startsWith('EX1')) delta += cr.ex1;
        }
      } else if (cr.kind === 'filtered_ex2_1') {
        for (const c of stepExSkillCasts) {
          if (memberMatchesFilter(members[c.slotIdx], cr.filter) && c.action.startsWith('EX2')) delta += 1;
        }
      } else if (cr.kind === 'filtered_ex_1') {
        for (const c of stepExSkillCasts) {
          if (memberMatchesFilter(members[c.slotIdx], cr.filter)) delta += 1;
        }
      }

      // Sister passive: フィオナ【新春】 grants +1 unique gauge on Light ally normal attack (only while in normal state)
      if (members[ui].sisterNormalUniqueGaugeBonus > 0 && actionLogs.some((a) => a.slotIdx === ui && a.executed !== '蓄力' && a.executed !== '待機')) {
        delta += members[ui].sisterNormalUniqueGaugeBonus;
      }

      if (delta > 0) {
        const wasActiveBefore = us.active;
        addUniqueGauge(ui, delta, awakeEvents, stepExRef, pendingPostReturnPulls);
        if (!wasActiveBefore && us.active) markSisterTrigger('state_transition');
      }
    }

    // 4. Mid/Post-skill Sisters (ex2_used, heal_ex_used, rush_30, debuff_applied, etc. — fire while actors are finishing)
    // Note: `unison_after` & `any_ally_action_end` Sisters (e.g. リィベル, ルルゥ, マハムート) fire in Step 6C AFTER actors return to timeline!
    for (let si = 0; si < 2; si++) {
      const sSpec = sisterProfile.slots[si];
      if (!sSpec || sisterTriggeredThisStep[si]) continue;
      if (sSpec.triggerKind === 'unison_after' || sSpec.triggerKind === 'any_ally_action_end') continue;
      const pol = getSisterPolicy(si);
      if (pol === 'force_on' || (pol === 'auto' && postTriggerReady[si])) {
        fireSisterSlot(si, sSpec, 'post');
      }
    }

    // 4A2. Update RUSH-accumulated level states (クラウディア 威光LV1..3, レイラ 崩壊LV1..3)
    const stepRushDelta = Math.max(0, rush - rushBefore);
    if (stepRushDelta > 0) {
      if (glory.active) {
        const prevLv = glory.lv;
        glory.val += stepRushDelta;
        glory.lv = glory.val >= 60 ? 3 : glory.val >= 30 ? 2 : 1;
        if (glory.lv > prevLv && glory.ownerIdx >= 0) {
          awakeEvents.push({ slotIdx: glory.ownerIdx, char: members[glory.ownerIdx].char, stateName: '威光', text: `威光值 ${glory.val}，升级至 LV${glory.lv}` });
        }
      }
      if (collapse.active) {
        const prevLv = collapse.lv;
        collapse.val += stepRushDelta;
        collapse.lv = collapse.val >= 60 ? 3 : collapse.val >= 30 ? 2 : 1;
        if (collapse.lv > prevLv && collapse.ownerIdx >= 0) {
          awakeEvents.push({ slotIdx: collapse.ownerIdx, char: members[collapse.ownerIdx].char, stateName: '崩壊', text: `崩壊值 ${collapse.val}，升级至 LV${collapse.lv}` });
        }
      }
      if (craving.ownerIdx >= 0) {
        const prev20 = Math.floor(craving.rushAccum / 20);
        craving.rushAccum += stepRushDelta;
        const gained = Math.floor(craving.rushAccum / 20) - prev20;
        if (gained > 0 && craving.lv < craving.maxLv) {
          craving.lv = Math.min(craving.maxLv, craving.lv + gained);
          awakeEvents.push({ slotIdx: craving.ownerIdx, char: members[craving.ownerIdx].char, stateName: '渇望', text: `累计RUSH+${craving.rushAccum}，渇望LV${craving.lv}` });
        }
      }
    }
    castEx2PlusOnLastStep = stepCastEx2Plus;

    // 4B. Resolve any remaining pending EX還元 triggers (e.g. if Sister active added RUSH)
    resolvePendingExRefunds(execOrder[0] ?? 0);

    // 5. Unison EX bonus (+40 * count * (1 + sisterUnisonExPct/100) + awake flat unison EX buffs + SUP Over-Enchant 合击EX+15)
    const effUnisonExPct = manualSisterUnisonExPct !== null ? manualSisterUnisonExPct : stepSisterUnisonExPct;
    let flatUnisonBonus = 0;
    if (!allCharge && isUnison) {
      for (const ai of active) {
        if (members[ai]?.enchantUnisonExGain > 0) flatUnisonBonus += members[ai].enchantUnisonExGain;
        if (members[ai]?.enchantUnisonHealPct > 0) applyPartyHealPct(members[ai].enchantUnisonHealPct);
      }
      if (unisonExFlatBuffs.length > 0) {
        for (let bi = unisonExFlatBuffs.length - 1; bi >= 0; bi--) {
          const ub = unisonExFlatBuffs[bi];
          if (ub.requireSelf && !active.includes(ub.ownerIdx)) continue;
          flatUnisonBonus += ub.value;
          ub.usesLeft -= 1;
          if (ub.usesLeft <= 0) unisonExFlatBuffs.splice(bi, 1);
        }
      }
    }
    const baseUnisonEx = !allCharge && isUnison ? calcUnisonExBonus(active.length, effUnisonExPct) : 0;
    const stepUnisonGain = !allCharge && isUnison ? baseUnisonEx + flatUnisonBonus : 0;
    // Unison Attack charges Sister gauge (+4.5) right as the Unison Attack resolves — including Sisters that already
    // triggered earlier in this CT, and BEFORE ex_cross_300_up / unison_after / any_ally_action_end checks!
    if (!allCharge && isUnison) {
      chargeSisterSlots(SISTER_CHARGE_UNISON);
    }
    if (stepUnisonGain > 0) {
      const uniDetailParts = [`${active.length}×${UNISON_EX_PER_MEMBER}`];
      if (effUnisonExPct > 0) uniDetailParts.push(`×${100 + effUnisonExPct}%(Sis)=${baseUnisonEx}`);
      if (flatUnisonBonus > 0) uniDetailParts.push(`+附魔/觉醒${flatUnisonBonus}`);
      addExCapped(stepUnisonGain, {
        kind: 'unison',
        slotIdx: -1,
        label: `${active.length}人合击`,
        short: `合+${stepUnisonGain}`,
        detail: uniDetailParts.join(' '),
      });
    }
    // 5B. Post-unison check (BEFORE actors return to timeline): if Unison EX bonus pushed EX 299 -> 300+, fire any full-gauge ex_cross_300_up Sister
    for (let si = 0; si < 2; si++) {
      const sSpec = sisterProfile.slots[si];
      if (!sSpec || sisterTriggeredThisStep[si]) continue;
      const pol = getSisterPolicy(si);
      if (pol === 'auto' && postTriggerReady[si]) {
        fireSisterSlot(si, sSpec, 'pre_return');
      }
    }

    // 6. Place acting members back at their return CT positions
    for (const log of actionLogs) {
      positions[log.slotIdx] = log.returnCt;
    }

    // 6C. Post-return Sisters (`unison_after` like リィベル / ルルゥ, `any_ally_action_end` like マハムート)
    // Fire AFTER acting members return from ACT bar to their CT positions so pulls/CT-mods target them properly!
    if (isUnison && !allCharge) {
      markSisterTrigger(
        'unison_after',
        (sp) =>
          (!sp.triggerCond?.rightmostInUnison || active.includes(rightmostValidIdx)) &&
          (!sp.triggerCond?.requireFoh || isFohLive())
      );
    }
    if (actionLogs.some((a) => a.executed !== '待機')) {
      markSisterTrigger('any_ally_action_end');
    }
    for (let si = 0; si < 2; si++) {
      const sSpec = sisterProfile.slots[si];
      if (!sSpec || sisterTriggeredThisStep[si]) continue;
      if (sSpec.triggerKind !== 'unison_after' && sSpec.triggerKind !== 'any_ally_action_end') continue;
      const pol = getSisterPolicy(si);
      if (pol === 'force_on' || (pol === 'auto' && postTriggerReady[si])) {
        fireSisterSlot(si, sSpec, 'post_return');
      }
    }

    // 6B. Post-return awake pull effects (e.g. フィオナ《魔王》 魔王状態:
    // after all acting units return from ACT bar to the timeline, pull front-2+ matching allies
    // to the front-1 ally's position so the party aligns into a full 5U line before left-2 return-to-1 triggers!)
    for (const dp of pendingPostReturnPulls) {
      const { pulledEvents, targetPos } = applyPullToFront1(dp.ef, dp.m, dp.u);
      if (pulledEvents.length > 0) {
        for (const pe of pulledEvents) {
          awakePullEvents.push({ ...pe, phase: 'post_return', isWarp: true, warpTo: pe.after });
          const aLog = actionLogs.find((a) => a.slotIdx === pe.slotIdx);
          if (aLog) {
            aLog.pulledAfterReturn = { from: pe.from, to: pe.after, by: pe.by };
          }
        }
        const pullTxt = `拉齐1位(一线): ${pulledEvents.map((pe) => `${pe.to} ${pe.from}→${pe.after}`).join('、')}`;
        if (dp.eventObj) {
          dp.eventObj.text = dp.eventObj.text ? `${pullTxt} / ${dp.eventObj.text}` : pullTxt;
        }
      } else if (targetPos != null && dp.eventObj) {
        const alignTxt = `全员已同格(${targetPos}CT一线)`;
        dp.eventObj.text = dp.eventObj.text ? `${alignTxt} / ${dp.eventObj.text}` : alignTxt;
      }
    }

    // (Normal +15.5, EX +15.5, and Unison +4.5 were all charged live at their exact chronological moments above,
    // allowing Sisters that fired earlier in this CT to immediately continue recharging in the same CT!)

    // Assume one full drain per enemy. This is a post-step estimate, after
    // Unison and Sister effects, so it cannot fund a skill in the current step.
    const nBombBefore = exGauge;
    const bombCast = abyssBomb.ownerIdx >= 0 && loopConfig.retryBomb !== 'off' &&
      actionLogs.some((a) => a.slotIdx === abyssBomb.ownerIdx && a.executed.startsWith('EX2+'));
    const nBombEX = bombCast ? estimateAbyssRefund(raidEnemies) : 0;
    if (nBombEX) {
      stepSkillGain += nBombEX;
      addExCapped(nBombEX, {
        kind: 'skill', slotIdx: abyssBomb.ownerIdx, label: '恶戏麦因 · 回合后回费',
        short: `麦因 +${nBombEX}`,
        detail: `EX2+ 后按 ${raidEnemies} 名敌人各回 6 EX 估算，下一步可用。`,
      });
    }
    totalOverflow += stepOverflow;
    if (stepOverflow > 0) warnings.push(`EX 溢出浪费 +${stepOverflow}（上限 400）`);

    // Track 1CT streak
    if (step > 1 && dt === 1) {
      currentOneCtStreak++;
      if (currentOneCtStreak > maxOneCtStreak) maxOneCtStreak = currentOneCtStreak;
    } else if (step > 1) {
      currentOneCtStreak = 0;
    }

    // Build step snapshot first, then verify strict sustained 1CT cycle convergence vs plain position repeat
    const curActionsSig = actionLogs.map((a) => `${a.slotIdx}:${a.executed}`).join('|');
    const curLimitedUseSig = members
      .map((mm, idx) => {
        if (!mm?.valid) return '-';
        if (mm.face === '鋭刃のアサシン') return `m${Math.min(4, selfEx2Uses[idx])}`;
        if (mm.face === '白のエージェント') return `h${Math.min(3, selfEx1Uses[idx])}`;
        if (mm.face === '穢れなき祈り') return `e${Math.min(4, selfEx2Uses[idx])}`;
        return '-';
      })
      .join(',');
    const curAwakeSig =
      uniqueStates
        .map((u, i) => {
          if (!u) return '-';
          if (i === inkOwner) return `i${+u.active}:${u.gauge}:${activeZone === 'ink' ? zoneRemainingCt : 0}:${inkFronts.join(',')}`;
          if (members[i].cardKey === FLAME_KOUREI) {
            const discount = buffs[i].filter((b) => b.kind === 'exFlatReduce' && b.usesLeft > 0).reduce((n, b) => n + b.value, 0);
            return `f${+u.active}:${u.gauge}:${activeZone === 'flame' ? zoneRemainingCt : 0}:${flameZone.procs ? flameZone.frontLine : '-'}:${discount}`;
          }
          if (u.renki != null) {
            const discount = buffs[i].filter((b) => b.kind === 'exFlatReduce' && b.usesLeft > 0).reduce((n, b) => n + b.value, 0);
            return `k${+u.active}:${u.gauge}:${u.renki}:${discount}`;
          }
          const limEf = u.spec.onEnterEffects.find((e) => e.maxProcs > 0);
          const procSig = limEf ? `p${Math.min(limEf.maxProcs, u.effectProcs[limEf.kind] || 0)}` : '';
          const exitSig = u.spec.maxExitsBeforeVanish ? `x${u.exits}` : '';
          const maxSig = u.spec.shrinkMaxOnExit ? `m${u.maxGauge}` : '';
          return `${u.vanished ? 'V' : u.active ? '1' : '0'}${exitSig}${procSig}${maxSig}`;
        })
        .join('') +
      `|c${starCrystalEx > 0 ? 1 : 0}r${Object.entries(starResonanceByAttr).sort().map(([a, e]) => `${a}${e.left}`).join(',') || starResonanceLeft}|${curLimitedUseSig}`;
    const curCooldownSig = skillCooldownUntilCt
      .map((c) => `${Math.max(0, c.EX1 - totalCt)}/${Math.max(0, c.EX2 - totalCt)}`)
      .join('|');
    const curSisGaugesSnapshot = [...sisterGauges];
    const stepHasShortfall = actionLogs.some((a) => Boolean(a.failReason));

    const stepRecord = {
      nBombBefore,
      nBombEX,
      step,
      targetEnemy,
      targetOverride,
      dt,
      totalCt,
      arrived: [...active],
      leaderIdx,
      execOrder,
      isUnison,
      isWaitStep: false,
      exBefore,
      starCrystalBefore,
      exSpent: stepSpent,
      exActionGain: stepActionGain,
      exUnisonGain: stepUnisonGain,
      exSkillGain: stepSkillGain,
      exSisterGain: stepSisterExGain,
      exOverflow: stepOverflow,
      exAfter: exGauge,
      starCrystalAfter: starCrystalEx,
      rushBefore,
      rushAfter: rush,
      unisonRushGain: stepUnisonRushGain,
      partyHpPctAfter: Math.round(partyHpPct),
      posBefore,
      posAfter: [...positions],
      stepSpeeds: stepSpeedsSnapshot,
      actions: actionLogs,
      exTrace,
      sisterEvents,
      awakeEvents,
      festivePresentTriggerCount: awakeEvents.filter((e) => e.kind === 'festive_present_trigger').length,
      awakePullEvents,
      uniqueStateAfter: formatUniqueStateAfter(),
      godActiveAfter: members.map((mm, idx) => Boolean(mm?.valid && (godRemainingCt[idx] > 0 || mm.god))),
      subAttrAfter: members.map((mm) => (mm?.valid ? mm.subAttr || '' : '')),
      distinctAttrCountAfter: getDistinctAttrCount(),
      starMark: starMark.active ? { lv: starMark.lv, seals: starMark.seals.size + starMark.rainbowCount, remainingCt: starMark.remainingCt } : null,
      extraStates: formatExtraStates(),
      awakeSnapshot: {
        starMark: starMark.active ? { lv: starMark.lv, remainingCt: starMark.remainingCt, ownerIdx: starMark.ownerIdx } : null,
        enlightenment: enlightenment.ownerIdx >= 0 ? { lv: enlightenment.lv, ownerIdx: enlightenment.ownerIdx } : null,
        sashaMochi: sashaMochi.ownerIdx >= 0 ? { count: sashaMochi.count, ownerIdx: sashaMochi.ownerIdx } : null,
        burstLv: abyssBomb.ownerIdx >= 0 ? { lv: abyssBomb.lv, bombActive: abyssBomb.active, ownerIdx: abyssBomb.ownerIdx } : null,
        bellLv: festiveBell.ownerIdx >= 0 ? { lv: festiveBell.lv, ownerIdx: festiveBell.ownerIdx } : null,
        festivePresentAtkBuffs: festiveBell.atkBuffs.map((b) => ({ ...b })),
        reincarnation: reincarnation.ownerIdx >= 0 ? { lv: reincarnation.lv, ownerIdx: reincarnation.ownerIdx } : null,
        delusion: delusion.ownerIdx >= 0 ? { lv: delusion.lv, ownerIdx: delusion.ownerIdx } : null,
        craving: craving.ownerIdx >= 0 ? { lv: craving.lv, rushAccum: craving.rushAccum, ownerIdx: craving.ownerIdx } : null,
        glory: glory.active ? { lv: glory.lv, val: glory.val, remainingCt: glory.remainingCt, ownerIdx: glory.ownerIdx } : null,
        suppression: suppression.active ? { lv: suppression.lv, remainingCt: suppression.remainingCt, ownerIdx: suppression.ownerIdx } : null,
        collapse: collapse.active ? { lv: collapse.lv, val: collapse.val, remainingCt: collapse.remainingCt, ownerIdx: collapse.ownerIdx } : null,
        overRush: overRush.active ? { remainingCt: overRush.remainingCt, ownerIdx: overRush.ownerIdx } : null,
        flameZone: snapshotFlame(),
        inkZone: snapshotInk(),
        unisonInkZone,
        unisonFlameZone,
        healDrive: healDriveRemainingCt > 0 ? { remainingCt: healDriveRemainingCt, ownerIdx: healDriveOwnerIdx } : null,
        gluttonyFeast:
          gluttonyFeast.active || gluttonyFeast.stacks.length > 0
            ? { active: gluttonyFeast.active, remainingCt: gluttonyFeast.remainingCt, stackCount: gluttonyFeast.stacks.length, ownerIdx: gluttonyFeast.ownerIdx }
            : null,
        timedAwakeBuffStacks: timedAwakeBuffStacks.map((b) => ({ ...b })),
        luvineAttrBonusCt,
      },
      reAdventCharges: [...reAdventCharges],
      chargedAfter: charged.map((c, idx) => (c ? (superCharged[idx] ? 'super' : 'normal') : '')),
      chargeUsesAfter: [...chargeUses],
      sisterGaugesAfter: sisterGauges.map((g, idx) => calcSisterGaugePct(g, sisterMaxGauges[idx])),
      sisterGaugeInfo: formatSisterGaugeInfo(),
      warnings,
      _actionsSig: curActionsSig,
      _awakeSig: curAwakeSig,
      _cooldownSig: curCooldownSig,
      _sisterGaugesRaw: curSisGaugesSnapshot,
      _hasShortfall: stepHasShortfall,
    };
    steps.push(stepRecord);
    if (battle) battle.finish(field, stepRecord, ovr);

    // Strict sustained 1CT convergence check across the full candidate cycle (prevIdx+1 .. current):
    // 1) Every step in the cycle must be 1CT (dt === 1) and non-wait with zero EX shortfalls
    // 2) Cross-cycle EX must be non-decreasing (exAfter >= prev.exAfter)
    // 3) Executed actions & awake active flags match, and Sister gauges (for active-impact Sisters) are non-decreasing
    if (step >= 4) {
      const sig = `${active.join(',')}|${positions.join(',')}`;
      const prevList = stateSignatures.get(sig) || [];
      if (prevList.length > 0 && loopDetectedAt === null) {
        for (let pi = prevList.length - 1; pi >= 0; pi--) {
          const prevIdx = prevList[pi];
          const prevSt = steps[prevIdx];
          if (!prevSt || prevSt.isWaitStep) continue;
          const cycleSlice = steps.slice(prevIdx + 1);
          if (cycleSlice.length === 0) continue;
          const allOneCt = cycleSlice.every((s) => !s.isWaitStep && s.dt === 1);
          const noShortfall = cycleSlice.every((s) => !s._hasShortfall);
          const exSustained = exGauge >= prevSt.exAfter;
          const actionsMatch = curActionsSig === prevSt._actionsSig;
          const awakeMatch = curAwakeSig === prevSt._awakeSig;
          const cooldownMatch = curCooldownSig === prevSt._cooldownSig;
          const sisOk = [0, 1].every((si) => {
            const sp = sisterProfile.slots[si];
            if (!sp || !sp.hasActiveImpact || sisterActiveMode === 'off') return true;
            return curSisGaugesSnapshot[si] >= (prevSt._sisterGaugesRaw?.[si] ?? 0) - 1e-6;
          });
          if (allOneCt && noShortfall && exSustained && actionsMatch && awakeMatch && cooldownMatch && sisOk) {
            loopDetectedAt = { step, totalCt, repeatOfStep: prevSt.step, cycleLength: cycleSlice.length };
            break;
          } else if (positionRepeatAt === null) {
            const reasons = [];
            if (!allOneCt) reasons.push('周期内含非1CT间隔');
            if (!noShortfall) reasons.push('周期内有EX断档或冷却冲突');
            if (!exSustained) reasons.push(`跨周期EX净降(${prevSt.exAfter}→${exGauge})`);
            if (!actionsMatch || !awakeMatch) reasons.push('动作/觉醒状态未完全一致');
            if (!cooldownMatch) reasons.push('技能冷却未回平');
            if (!sisOk) reasons.push('Sister槽未回平');
            positionRepeatAt = {
              step,
              totalCt,
              repeatOfStep: prevSt.step,
              cycleLength: cycleSlice.length,
              allOneCt,
              exDelta: exGauge - prevSt.exAfter,
              reason: reasons.join('、'),
            };
          }
        }
      }
      prevList.push(steps.length - 1);
      stateSignatures.set(sig, prevList);
    }
  }

  // Post-validate candidate 1CT convergence across the ENTIRE remaining simulated tail:
  // If any later step in the simulated horizon breaks 1CT (dt !== 1 / wait) or hits an EX shortfall,
  // revoke loopDetectedAt and report the exact first counterexample instead of claiming sustained 1CT!
  if (loopDetectedAt !== null) {
    const tailAfterLoop = steps.slice(loopDetectedAt.step);
    const badStep = tailAfterLoop.find((s) => s.isWaitStep || s.dt !== 1 || s._hasShortfall);
    if (badStep) {
      const badReason = badStep._hasShortfall
        ? `第#${badStep.step}步(T=${badStep.totalCt}CT)出现EX断档`
        : `第#${badStep.step}步(T=${badStep.totalCt}CT)间隔${badStep.dt}CT非1CT`;
      positionRepeatAt = {
        step: loopDetectedAt.step,
        totalCt: loopDetectedAt.totalCt,
        repeatOfStep: loopDetectedAt.repeatOfStep,
        cycleLength: loopDetectedAt.cycleLength,
        allOneCt: false,
        exDelta: 0,
        brokenAtStep: badStep.step,
        brokenAtCt: badStep.totalCt,
        reason: `后续第#${badStep.step}步打破1CT(${badReason})`,
      };
      loopDetectedAt = null;
    } else {
      loopDetectedAt.verifiedThroughStep = steps[steps.length - 1]?.step ?? loopDetectedAt.step;
    }
  }

  // Exact discrete probability propagation over random CT draws (`ctMin..ctMax`) & random-range pulls (`min..max`)
  // Computes per-waiting-cell probability of being pulled back to 1CT (`st.pullBackProbs[slotIdx]`),
  // per-action `nextPullBack` checkpoint, and overall chain probability (`summary.chainPullBackProb`).
  const addProb = (map, key, p) => {
    if (p <= 0) return;
    map.set(key, (map.get(key) || 0) + p);
  };
  const applyPullEventToDist = (distMap, ev) => {
    const next = new Map();
    if (ev.isWarp && ev.warpTo != null) {
      const target = Math.max(NOTES_ADVANCE_FLOOR, Number(ev.warpTo) || NOTES_ADVANCE_FLOOR);
      for (const [pos, p] of distMap.entries()) {
        addProb(next, pos > target ? target : pos, p);
      }
      return next;
    }
    const lo = Math.max(0, Math.round(Number(ev.minAmt ?? ev.amount ?? 0)));
    const hi = Math.max(lo, Math.round(Number(ev.maxAmt ?? ev.amount ?? lo)));
    if (hi <= 0) return distMap;
    const span = hi - lo + 1;
    for (const [pos, p] of distMap.entries()) {
      for (let k = lo; k <= hi; k++) {
        addProb(next, Math.max(NOTES_ADVANCE_FLOOR, pos - k), p / span);
      }
    }
    return next;
  };
  const slotDist = members.map((m, idx) => {
    if (!m.valid) return null;
    const d = new Map();
    const hasManualInit = initPosInput[idx] !== '' && initPosInput[idx] != null && Number.isFinite(Number(initPosInput[idx]));
    if (hasManualInit || timeStopReady || m.sisterFirstFastest || m.enchantFastestCt || m.ctMin === m.ctMax) {
      const p0 = hasManualInit
        ? Math.max(0, Math.round(Number(initPosInput[idx])))
        : Math.max(1, (m.sisterFirstFastest || m.enchantFastestCt ? m.ctMin : m.ctMax) + (m.sisterFirstCtDelta || 0) + (m.equipFirstCtDelta || 0) - rocketAdv);
      d.set(timeStopReady && !hasManualInit ? Math.min(CT_SHORTEN_FLOOR, p0) : p0, 1);
    } else {
      const span = m.ctMax - m.ctMin + 1;
      for (let c = m.ctMin; c <= m.ctMax; c++) {
        const p0 = Math.max(1, c + (m.sisterFirstCtDelta || 0) + (m.equipFirstCtDelta || 0) - rocketAdv);
        addProb(d, p0, 1 / span);
      }
    }
    return d;
  });
  const slotMeta = members.map((m, idx) => {
    if (!m.valid) return null;
    const hasManualInit = initPosInput[idx] !== '' && initPosInput[idx] != null && Number.isFinite(Number(initPosInput[idx]));
    const isRandInit = !hasManualInit && !timeStopReady && !m.sisterFirstFastest && !m.enchantFastestCt && m.ctMin < m.ctMax;
    return {
      sourceStep: 0,
      sourceLog: null,
      rawMin: m.ctMin,
      rawMax: m.enchantFastestCt ? m.ctMin : m.ctMax,
      naturalMin: Math.min(...slotDist[idx].keys()),
      naturalMax: Math.max(...slotDist[idx].keys()),
      isRandomSource: isRandInit,
      isManualSource: false,
      manualCt: null,
    };
  });

  for (const st of steps) {
    const arrivedSet = new Set(st.arrived || []);
    const pullBackProbs = [null, null, null, null, null];
    // Collect pre-return pull/warp events on this step by target slot
    const prePullsBySlot = [[], [], [], [], []];
    const postPullsBySlot = [[], [], [], [], []];
    for (const a of st.actions || []) {
      for (const ne of a.notesEvents || []) {
        const ti = Number.isInteger(ne.slotIdx) ? ne.slotIdx : -1;
        if (ti >= 0 && ti < 5) prePullsBySlot[ti].push(ne);
      }
    }
    for (const pe of st.awakePullEvents || []) {
      const ti = Number.isInteger(pe.slotIdx) ? pe.slotIdx : -1;
      if (ti < 0 || ti >= 5) continue;
      // Post-return pulls (Step 6B awake align / Step 6C post-return Sisters like リィベル & ネーゼマイン【HW】)
      // affect BOTH newly-returned acting slots (postPullsBySlot) AND waiting on-track slots (prePullsBySlot)!
      if (pe.phase === 'post_return' || pe.phase === 'post_unison') {
        if (arrivedSet.has(ti)) postPullsBySlot[ti].push(pe);
        else prePullsBySlot[ti].push(pe);
      } else {
        prePullsBySlot[ti].push(pe);
      }
    }

    // 1) Update non-acting slots: advance by dt * spd, then apply pre-return pulls/warps
    for (const i of validIndices) {
      if (arrivedSet.has(i) || !slotDist[i]) continue;
      const spd = st.stepSpeeds?.[i] || 1;
      const advMap = new Map();
      for (const [pos, p] of slotDist[i].entries()) {
        addProb(advMap, Math.max(0, pos - st.dt * spd), p);
      }
      let curDist = advMap;
      const pEvents = prePullsBySlot[i];
      let hasRandomPull = false;
      for (const ev of pEvents) {
        if (!ev.isWarp && ev.minAmt != null && ev.maxAmt != null && ev.maxAmt > ev.minAmt) hasRandomPull = true;
        curDist = applyPullEventToDist(curDist, ev);
      }
      slotDist[i] = curDist;

      let probTo1 = 0;
      let minPos = Infinity;
      let maxPos = -Infinity;
      const distEntries = [...curDist.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([pos, prob]) => {
          if (pos <= 1) probTo1 += prob;
          if (pos < minPos) minPos = pos;
          if (pos > maxPos) maxPos = pos;
          return { pos, prob: Math.round(prob * 10000) / 10000 };
        });
      probTo1 = Math.min(1, Math.max(0, Math.round(probTo1 * 10000) / 10000));
      const meta = slotMeta[i];
      const isUncertain = minPos < maxPos || Boolean(meta?.isRandomSource) || hasRandomPull;
      const isManualSource = Boolean(meta?.isManualSource);
      const hasPull = pEvents.length > 0;
      const pAfterSim = st.posAfter?.[i];
      const showBadge = Boolean(
        (isUncertain && probTo1 > 0 && probTo1 < 1) ||
          (isManualSource && (pAfterSim === 1 || hasPull) && probTo1 < 1) ||
          (isUncertain && probTo1 === 1 && hasPull)
      );
      const info = {
        slotIdx: i,
        step: st.step,
        probTo1,
        pct: Math.round(probTo1 * 1000) / 10,
        minPos,
        maxPos,
        distEntries,
        hasPull,
        isUncertain,
        isManualSource,
        manualCt: meta?.manualCt ?? null,
        sourceStep: meta?.sourceStep ?? 0,
        naturalMin: meta?.naturalMin ?? minPos,
        naturalMax: meta?.naturalMax ?? maxPos,
        rawMin: meta?.rawMin ?? 0,
        rawMax: meta?.rawMax ?? 0,
        showBadge,
      };
      pullBackProbs[i] = info;
      // Back-annotate the originating action with its latest/most informative waiting checkpoint before next action
      if (meta?.sourceLog) {
        if (!meta.sourceLog.nextPullBack || hasPull || pAfterSim === 1 || probTo1 > meta.sourceLog.nextPullBack.probTo1) {
          meta.sourceLog.nextPullBack = {
            atStep: st.step,
            probTo1,
            pct: info.pct,
            minPos,
            maxPos,
            distEntries,
            hasPull,
            isUncertain,
            pAfterSim,
          };
        }
      }
    }
    st.pullBackProbs = pullBackProbs;

    // 2) Seed acting slots with their natural return-CT distribution, then apply post-return pulls/warps
    for (const a of st.actions || []) {
      const si = a.slotIdx;
      const d = new Map();
      const srcDist = a.returnCtDist && a.returnCtDist.length > 0 ? a.returnCtDist : [{ ct: a.autoReturnCt ?? a.returnCt, prob: 1 }];
      for (const e of srcDist) addProb(d, e.ct, e.prob);
      let curDist = d;
      for (const ev of postPullsBySlot[si]) {
        curDist = applyPullEventToDist(curDist, ev);
      }
      slotDist[si] = curDist;
      const keys = [...curDist.keys()];
      slotMeta[si] = {
        sourceStep: st.step,
        sourceLog: a,
        rawMin: a.rawCtMin ?? members[si].ctMin,
        rawMax: a.rawCtMax ?? members[si].ctMax,
        naturalMin: keys.length ? Math.min(...keys) : a.returnCt,
        naturalMax: keys.length ? Math.max(...keys) : a.returnCt,
        isRandomSource: srcDist.length > 1 || keys.length > 1,
        isManualSource: Boolean(a.isManualReturnCt),
        manualCt: a.isManualReturnCt ? a.returnCt : null,
      };
    }
  }

  // Summarize probabilistic checkpoints across the simulated axis
  const probCheckpoints = [];
  let chainPullBackProb = 1;
  for (const st of steps) {
    for (const a of st.actions || []) {
      const np = a.nextPullBack;
      if (!np) continue;
      const relevant = (np.isUncertain && np.probTo1 < 1 && (np.probTo1 > 0 || np.pAfterSim === 1)) || (a.isManualReturnCt && np.probTo1 < 1 && np.pAfterSim === 1);
      if (relevant) {
        probCheckpoints.push({
          sourceStep: st.step,
          atStep: np.atStep,
          slotIdx: a.slotIdx,
          char: a.char,
          probTo1: np.probTo1,
          pct: np.pct,
        });
        chainPullBackProb *= np.probTo1;
      }
    }
  }
  chainPullBackProb = probCheckpoints.length > 0 ? Math.round(chainPullBackProb * 10000) / 10000 : 1;

  return {
    timeStopReady,
    maxInitCounters,
    initCounters: {
      maxInitCounters,
      perSlot: resolvedInitCounters,
      sisterPriorTriggers,
    },
    enemyCountGlobal,
    defaultTargetNum,
    initEx: steps[0]?.exBefore ?? exGauge,
    initRushFromEnchants,
    raidAdvRushInfo: {
      enabled: raidRushFilterActive,
      adv1: raidAdv1,
      adv2: raidAdv2,
      enemies: raidEnemies,
      memberIsAdv: members.map((_, idx) => isMemberRaidAdvNow(idx)),
    },
    sisterProfile,
    attrCountInfo: {
      distinctMainAttrs,
      accBonus: accAttrBonusTl,
      accCards: accAttrInfoTl.cards,
      finalDistinctAttr: getDistinctAttrCount(),
    },
    members,
    steps,
    skillCastCounts,
    sisterActiveTriggerCounts,
    awakeStateSnapshot: {
      uniqueStates: uniqueStates.map((us, idx) =>
        us
          ? {
              slotIdx: idx,
              name: us.spec.name,
              active: us.active,
              transitions: us.transitions,
              castEx2PlusCount: castEx2PlusCount[idx],
              castEx2PlusOnLastStep: castEx2PlusOnLastStep[idx],
            }
          : null
      ),
      starMark: starMark.active ? { lv: starMark.lv, remainingCt: starMark.remainingCt, ownerIdx: starMark.ownerIdx } : null,
      enlightenment: enlightenment.ownerIdx >= 0 ? { lv: enlightenment.lv, ownerIdx: enlightenment.ownerIdx } : null,
      sashaMochi: sashaMochi.ownerIdx >= 0 ? { count: sashaMochi.count, ownerIdx: sashaMochi.ownerIdx } : null,
      burstLv: abyssBomb.ownerIdx >= 0 ? { lv: abyssBomb.lv, bombActive: abyssBomb.active, ownerIdx: abyssBomb.ownerIdx } : null,
      bellLv: festiveBell.ownerIdx >= 0 ? { lv: festiveBell.lv, ownerIdx: festiveBell.ownerIdx } : null,
      festivePresentAtkBuffs: festiveBell.atkBuffs.map((b) => ({ ...b })),
      reincarnation: reincarnation.ownerIdx >= 0 ? { lv: reincarnation.lv, ownerIdx: reincarnation.ownerIdx } : null,
      delusion: delusion.ownerIdx >= 0 ? { lv: delusion.lv, ownerIdx: delusion.ownerIdx } : null,
      craving: craving.ownerIdx >= 0 ? { lv: craving.lv, rushAccum: craving.rushAccum, ownerIdx: craving.ownerIdx } : null,
      glory: glory.active ? { lv: glory.lv, val: glory.val, remainingCt: glory.remainingCt, ownerIdx: glory.ownerIdx } : null,
      suppression: suppression.active ? { lv: suppression.lv, remainingCt: suppression.remainingCt, ownerIdx: suppression.ownerIdx } : null,
      collapse: collapse.active ? { lv: collapse.lv, val: collapse.val, remainingCt: collapse.remainingCt, ownerIdx: collapse.ownerIdx } : null,
      overRush: overRush.active ? { remainingCt: overRush.remainingCt, ownerIdx: overRush.ownerIdx } : null,
      flameZone: snapshotFlame(),
      inkZone: snapshotInk(),
      healDrive: healDriveRemainingCt > 0 ? { remainingCt: healDriveRemainingCt, ownerIdx: healDriveOwnerIdx } : null,
      gluttonyFeast:
        gluttonyFeast.active || gluttonyFeast.stacks.length > 0
          ? { active: gluttonyFeast.active, remainingCt: gluttonyFeast.remainingCt, stackCount: gluttonyFeast.stacks.length, ownerIdx: gluttonyFeast.ownerIdx }
          : null,
      timedAwakeBuffStacks: timedAwakeBuffStacks.map((b) => ({ ...b })),
    },
    summary: {
      totalSteps: steps.length,
      totalCt,
      finalEx: exGauge,
      finalStarCrystalEx: starCrystalEx,
      minEx,
      totalOverflow,
      shortfallSteps,
      cooldownBlockedSteps,
      maxOneCtStreak,
      finalRush: rush,
      sisterTriggers: sisterTriggerTotal,
      loopDetectedAt,
      positionRepeatAt,
      probCheckpoints,
      chainPullBackProb,
    },
  };
}

/**
 * Build skill registration records synced from an EX-loop timeline simulation at `targetStepNum` (default: final step):
 * strictly filters out expired EX skills, expired Sister actives, and exited awake/zone states by each effect's real CT
 * duration, and sets per-effect `overrides[slot].cap` when sub-effects of the same skill have different surviving layer counts
 * (including `cap: 0` when one sub-effect has expired while another is still alive).
 */
export function buildSyncedSkillRecords(dbIndex, tlRes, existingRecords = [], maxRecords = 30, targetStepNum = null, damageStateOpt = null) {
  const defaults = resolveEnemyTargets(damageStateOpt);
  const nextRecs = [];
  const seenKeys = new Set();
  const stateLabels = [];
  const sisterLabels = [];
  let exCount = 0;
  let expiredSkipped = 0;
  let truncated = false;

  const steps = Array.isArray(tlRes?.steps) ? tlRes.steps : [];
  let evalIdx = steps.length - 1;
  if (steps.length > 0 && targetStepNum != null && targetStepNum !== '' && Number.isFinite(Number(targetStepNum))) {
    const wanted = Math.floor(Number(targetStepNum));
    const found = steps.findIndex((s) => s.step === wanted);
    if (found >= 0) evalIdx = found;
    else evalIdx = Math.max(0, Math.min(steps.length - 1, wanted - 1));
  }
  const evalSt = evalIdx >= 0 ? steps[evalIdx] : null;
  const evalTarget = evalSt?.targetEnemy ?? defaults.targetGlobalNum;
  const globalEnemies = tlRes?.enemyCountGlobal ?? defaults.enemyCountGlobal;
  const evalStep = evalSt?.step ?? 0;
  const evalCt = evalSt?.totalCt ?? 0;
  const members = tlRes?.members || [];
  const maxInitCounters = Boolean(tlRes?.maxInitCounters);
  const initCounters = tlRes?.initCounters || null;
  const validSlotIndices = members.map((m, idx) => (m?.valid ? idx : -1)).filter((idx) => idx >= 0);

  // A manual row has one enemy mask. Split only skills with directed enemy
  // effects; keep all-enemy effects and ordinary party buffs aggregated.
  const groupCastsByTarget = (sk, casts) => {
    const effect = sk?.effects?.find((e) => ['标记', '易伤', '别枠被伤'].includes(e.type));
    const range = effect && resolveEffectDebuffRange(sk, effect);
    if (!range || range === '全体') return new Map([['自动', casts]]);
    const groups = new Map();
    for (const cast of casts) {
      const enemyCount = Math.min(globalEnemies, cast.enemyCount ?? globalEnemies);
      const target = [1, 2, 3, 4, 5].filter((k) => calcHitMask(range, cast.targetEnemy, enemyCount, k))
        .map((k) => `敌${k}`).join('/');
      if (!groups.has(target)) groups.set(target, []);
      groups.get(target).push(cast);
    }
    return groups;
  };

  const pushRec = (char, face, skill, uses = 1, overrides = {}, kind = 'ex', syncMeta = null, target = '自动') => {
    const k = `${char}|${face}|${skill}`;
    if (!dbIndex.skillByKey.has(k)) return false;
    const rowKey = target === '自动' ? k : `${k}|${target}`;
    if (seenKeys.has(rowKey)) return false;
    if (nextRecs.length >= maxRecords) {
      truncated = true;
      return false;
    }
    seenKeys.add(rowKey);
    nextRecs.push({ char, face, skill, uses, target, overrides, _syncSource: 'exloop', ...(syncMeta ? { _syncMeta: syncMeta } : {}) });
    if (kind === 'state') stateLabels.push(uses === 0 && /^天啓LV\d+$/.test(skill) ? '天啓LV0' : skill);
    else if (kind === 'sister') sisterLabels.push(`${face}(主动×${uses})`);
    else if (kind === 'sister_passive') sisterLabels.push(`${face}(被动累计)`);
    else if (kind === 'ex') exCount++;
    return true;
  };

  // Pre-collect Sister イレーナ【Xmas】 trigger timestamps up to evalIdx so synced ATK buffs preserve +30% CT & +30% value
  const irenaXmasTriggers = [];
  for (let si = 0; si <= evalIdx; si++) {
    const st = steps[si];
    if (!st || (st.isWaitStep && !st.isUnisonWaitStep)) continue;
    for (const ev of st.sisterEvents || []) {
      if (ev?.name === 'イレーナ【Xmas】') {
        irenaXmasTriggers.push({
          step: st.step,
          ct: st.totalCt,
          orderPos: ev.triggerOrderPos != null ? ev.triggerOrderPos : (st.execOrder?.length ?? 0),
        });
      }
    }
  }
  const getIrenaEnhancement = (sk, eff, castStep, castCt, castOrderPos, baseDurCt) => {
    if (!irenaXmasTriggers.length || sk?.isSister || eff?.type !== '加攻' || !(baseDurCt > 0)) {
      return { enhanced: false, durationCt: baseDurCt };
    }
    for (const trig of irenaXmasTriggers) {
      if (trig.step < castStep) continue;
      if (trig.step === castStep && trig.orderPos < (castOrderPos ?? 0)) continue;
      const remAtTrig = baseDurCt - (trig.ct - castCt);
      if (remAtTrig > 0) {
        return { enhanced: true, durationCt: baseDurCt + Math.round(remAtTrig * 0.3) };
      }
    }
    return { enhanced: false, durationCt: baseDurCt };
  };

  // Exact effect-level liveness check at (evalIdx, evalStep, evalCt) matching evaluateTimelineDamage
  const isCastEffectAlive = (sk, eff, castIdx, castStep, castCt, casterSlotIdx, castOrderPos = 0) => {
    const casterMem = casterSlotIdx >= 0 ? members[casterSlotIdx] || null : null;
    const dm = resolveEffectDurationMeta(sk, eff, casterMem);
    const elapsed = evalCt - castCt;
    if (dm.kind === 'ct') {
      const enh = getIrenaEnhancement(sk, eff, castStep, castCt, castOrderPos, dm.durationCt);
      return elapsed >= 0 && elapsed < enh.durationCt;
    }
    if (dm.kind === 'instant_cast' || dm.kind === 'next_unison') {
      return castStep === evalStep;
    }
    if (dm.kind === 'until_target_acts') {
      const actedAfter = new Set();
      for (let si = castIdx + 1; si <= evalIdx; si++) {
        for (const a of steps[si]?.actions || []) {
          if (a.executed !== '待機') actedAfter.add(a.slotIdx);
        }
      }
      return validSlotIndices.some((idx) => !actedAfter.has(idx));
    }
    if (dm.kind === 'while_awake') {
      const uAfter = evalSt?.uniqueStateAfter?.[casterSlotIdx];
      const actOnEval = (evalSt?.actions || []).find((a) => a.slotIdx === casterSlotIdx);
      return Boolean(uAfter?.active || (actOnEval?.wasAwakeAtCast && String(actOnEval.executed || '').startsWith('EX2+')));
    }
    return true; // 'permanent'
  };

  // Evaluate whether a specific cast-time buff effect slot actually activated (matching evaluateDynamicEffectParams gates!)
  const isCastEffectConditionMet = (sk, eff, cast) => {
    if (needsFlameEnemies(sk, eff)) return Boolean(cast.flameZone && (cast.enemyCount ?? globalEnemies) >= 3);
    if (sk.cardKey === NEW_YEAR_PATER || sk.cardKey === NEW_YEAR_KOUREI) {
      return newYearEffectValue(sk, eff, cast.inkLv, cast.renki) > 0;
    }
    const title = sk.title || '';
    const baseSkill = String(sk.skill || '').replace(/（强化）$/, '');
    if (title === PATER_SISTER && baseSkill === 'アクティブ' && eff.slot === 3) {
      return cast.stunBreaksAtTrigger >= 5;
    }
    if (title === 'ヴァンプキャット' && baseSkill === 'EX2' && eff.slot === 2) {
      return (cast.selfEx1Uses || 0) >= 4;
    }
    if (title === '極星の一番槍' && baseSkill === 'EX2' && eff.slot === 2) {
      return (cast.exBefore ?? 0) >= 300;
    }
    if (
      (title === '輝きは白波の如く' && baseSkill.startsWith('EX2') && eff.slot === 3) ||
      (title === 'トロピカルミエル' && baseSkill === 'EX2' && eff.slot === 4) ||
      (title === '天才美少女藝術家' && baseSkill.startsWith('EX2') && eff.slot === 2)
    ) {
      return Boolean(cast.wasCharged);
    }
    if (title === '渇望の武闘天使' && baseSkill === 'EX2') {
      const hp = cast.hpPctBefore ?? 300;
      const isFoh = hp >= 300 || Boolean(cast.healDriveActive);
      const isOh = hp > 100 || Boolean(cast.healDriveActive);
      if (eff.slot === 1) return isOh && !isFoh;
      if (eff.slot === 2) return isFoh;
    }
    const rAtCast = Number(cast.rushAtSkill ?? 0);
    if (title === 'フカヒレライダー' && baseSkill === 'EX1' && (eff.slot === 1 || eff.slot === 2)) {
      return rAtCast >= 30;
    }
    if (title === '瞬影トリックバニー' && baseSkill.startsWith('EX2') && eff.slot === 3) {
      return rAtCast >= 30;
    }
    if (title === 'でんでん神楽' && baseSkill.startsWith('EX2')) {
      if (eff.slot === 3) return rAtCast >= 30;
      if (eff.slot === 4) return rAtCast >= 50;
    }
    if (title === '蝶妖精の蒼騎士' && baseSkill.startsWith('EX2')) {
      if (eff.slot === 3) return rAtCast >= 80;
      if (eff.slot === 4) return rAtCast >= 120;
    }
    if (title === '爆誕見習いメイド' && baseSkill.startsWith('EX2') && eff.slot === 4) {
      return rAtCast >= 120;
    }
    if (title === '豪快フィッシャー' && baseSkill === 'EX2' && eff.slot === 3) {
      return rAtCast >= 30;
    }
    if (title === '空神メイド化計画' && baseSkill === 'EX2' && eff.slot === 1) {
      return false; // Reactive barrier-hit ATK buff: not active immediately on cast
    }
    if (title === '月下魔弾の魔女兎' && baseSkill === 'EX1' && eff.slot === 2) {
      return (cast.selfEx1Uses || 0) >= 2;
    }
    if (title === '雨のち新春晴れ' && baseSkill.startsWith('EX2') && cast.sashaMochi != null) {
      if (eff.slot === 2) return cast.sashaMochi >= 3;
      if (eff.slot === 3) return cast.sashaMochi >= 5;
    }
    if (title === 'アビストリガー' && cast.burstLv != null) {
      if (baseSkill === 'EX1' && eff.slot === 1) return cast.burstLv >= 5;
      if (baseSkill === 'EX2+' && eff.slot === 4) return cast.burstLv >= 5;
    }
    if (title === '祝祭のフィクサー' && baseSkill.startsWith('EX2') && cast.bellLv != null) {
      if (eff.slot === 3) return cast.bellLv >= 1;
      if (eff.slot === 4) return cast.bellLv >= 5;
      if (eff.slot === 5) return cast.bellLv >= 9;
    }
    if (title === '円環の守護天使' && baseSkill.startsWith('EX2') && cast.reincarnationLv != null) {
      if (eff.slot === 3) return cast.reincarnationLv >= 1;
      if (eff.slot === 4) return cast.reincarnationLv >= 2;
    }
    if (title === '営みを愛する魔将' && baseSkill.startsWith('EX2') && cast.delusionLv != null) {
      if (eff.slot === 3) return cast.delusionLv >= 1;
    }
    if (title === '野望を抱く魔将' && baseSkill.startsWith('EX2') && cast.cravingLv != null) {
      if (eff.slot === 1) return cast.cravingLv >= 1;
      if (eff.slot === 2) return cast.cravingLv >= 4;
    }
    if (title === '謹賀の甘酒' && baseSkill.startsWith('EX2') && eff.slot === 1) {
      return (cast.enemyStatusAtCast?.混乱 || 0) >= 3;
    }
    if (title === '降誕の聖夜竜' && baseSkill.startsWith('EX2') && eff.slot === 2) {
      const rawIsEnh = String(cast.rawExecuted || sk.skill || '').endsWith('（强化）');
      if (rawIsEnh) return true;
      return cast.targetNotes !== '' && cast.targetNotes >= 23;
    }
    if (title === '皇妃に仕える剣' && baseSkill.startsWith('EX2') && eff.type === '标记') {
      const validMembers = members.filter((mm) => mm?.valid);
      const fireCnt = validMembers.filter((mm) => memberMatchesSingleTag(mm, '炎')).length;
      return fireCnt >= 4;
    }
    if (title === 'ビーチバスター' && baseSkill.startsWith('EX2') && eff.type === '标记') {
      const uniIds = Array.isArray(cast.unisonSlotIndices) ? cast.unisonSlotIndices : [];
      if (uniIds.length < 3) return false;
      const qual = uniIds.filter((si) => {
        const mm = members[si];
        return mm?.valid && (memberMatchesSingleTag(mm, '魔族') || memberMatchesSingleTag(mm, '水'));
      }).length;
      return qual >= 3;
    }
    if (title === '道士のオトモダチ' && baseSkill.startsWith('EX2') && eff.type === '标记') {
      return (cast.unisonSlotIndices?.length || 0) >= 3;
    }
    if (title === 'ハニーフロスティ' && baseSkill.startsWith('EX2') && eff.type === '标记') {
      return members.filter((mm) => mm?.valid && memberMatchesSingleTag(mm, '打撃')).length >= 3;
    }
    if (title === 'きゃぷちゃーみー' && baseSkill.startsWith('EX2') && eff.type === '标记') {
      return members.filter((mm) => mm?.valid && memberMatchesSingleTag(mm, '守護天使')).length >= 3;
    }
    if (title === 'すこっぷりちぃ' && baseSkill.startsWith('EX2')) {
      const gCnt = members.filter((mm) => mm?.valid && memberMatchesSingleTag(mm, '守護天使')).length;
      if (eff.slot === 1 && eff.type === '易伤') return gCnt >= 2;
      if (eff.slot === 2 && eff.type === '标记') return gCnt >= 5;
    }
    if (title === '楚々として艶やか' && baseSkill.startsWith('EX2')) {
      const uniIds = Array.isArray(cast.unisonSlotIndices) ? cast.unisonSlotIndices : [];
      const cal = String(eff.caliber || '');
      const mUniRace = cal.match(/自身を含む(\d+)体以上ユニゾン時[（(]ユニゾン参加者に(神族|魔族|人間)含む[）)]/);
      if (mUniRace) {
        const reqN = Number(mUniRace[1]);
        const reqRace = mUniRace[2];
        return uniIds.length >= reqN && uniIds.some((si) => members[si]?.valid && memberMatchesSingleTag(members[si], reqRace));
      }
      const mUniSelf = cal.match(/自身を含む(\d+)体以上ユニゾン時/);
      if (mUniSelf) return uniIds.length >= Number(mUniSelf[1]);
    }
    return true;
  };

  // Compute surviving uses + per-slot `cap`/`val`/`ref` overrides for a list of chronological casts of skill `sk`
  const computeAliveSkillSpec = (sk, casts, healDriveUses = 0) => {
    const activeEffs = (sk?.effects || []).filter((e) => e.type && e.type !== '不使用');
    const subGrants = parseSubAttrGrants(sk);
    const hasSubGrant =
      subGrants.length > 0 ||
      Boolean(sk?.subAttrSelf && ATTRIBUTES.includes(sk.subAttrSelf) && skillHasExplicitSubAttrGrant(sk));
    const subGrantDur = subGrants.length > 0 ? Math.max(...subGrants.map((g) => g.durationCt || 40)) : 40;
    const subGrantAlive = hasSubGrant && casts.some((c) => evalCt - c.ct >= 0 && evalCt - c.ct < subGrantDur);

    const alivePerSlot = [];
    for (const eff of activeEffs) {
      const aliveCasts = [];
      for (const c of casts) {
        if (isCastEffectAlive(sk, eff, c.stepIdx, c.step, c.ct, c.slotIdx, c.orderPos ?? 0) && isCastEffectConditionMet(sk, eff, c)) {
          aliveCasts.push(c);
        }
      }
      const aliveCnt = aliveCasts.length;
      const isFixedOne = eff.type === '标记' || eff.type === '别枠乘算' || eff.type === '属性计数';
      const firstCastSlot = casts[0]?.slotIdx >= 0 ? members[casts[0].slotIdx] || null : null;
      const resolvedDurMeta = resolveEffectDurationMeta(sk, eff, firstCastSlot);
      const resolvedDur = resolvedDurMeta.kind === 'ct' ? resolvedDurMeta.durationCt : Number(eff.durationCt) || 0;
      const durCap = resolvedDur > 0 ? resolvedDur : aliveCnt;
      const effectiveAlive = aliveCnt === 0 ? 0 : isFixedOne ? 1 : Math.min(aliveCnt, Math.max(1, durCap));
      alivePerSlot.push({ slot: eff.slot, eff, aliveCnt: effectiveAlive, aliveCasts: aliveCasts.slice(-effectiveAlive), isFixedOne });
    }
    const maxAlive = alivePerSlot.reduce((mx, x) => Math.max(mx, x.aliveCnt), 0);
    const finalMaxAlive = Math.max(maxAlive, subGrantAlive ? 1 : 0, healDriveUses);
    if (finalMaxAlive <= 0) return { maxAlive: 0, overrides: {}, hasEffects: activeEffs.length > 0 || hasSubGrant };
    const overrides = {};
    for (const x of alivePerSlot) {
      // Only attach explicit `cap` override when this effect slot has fewer surviving layers than `finalMaxAlive`
      // (including 0 when this sub-effect already expired or its cast condition was NOT met!)
      if (x.aliveCnt === 0 || (!x.isFixedOne && x.aliveCnt < finalMaxAlive)) {
        overrides[x.slot] = { ...(overrides[x.slot] || {}), cap: x.aliveCnt };
      }
      if (sk.title === PATER_SISTER && sk.skill === 'アクティブ' && x.slot === 3) {
        // One row may include triggers on both sides of the fifth break.
        overrides[x.slot] = { ref: x.aliveCnt > 0 ? 5 : 0, cap: x.aliveCnt };
      }
      if (x.aliveCasts.length > 0) {
        const cal = String(x.eff.caliber || '');
        const isAutoAcc = cal.includes('累加型') && !cal.includes('基准') && cal.includes('自発動');
        const slotPriorAcc = x.aliveCasts[0]?.slotIdx >= 0 ? initCounters?.perSlot?.[x.aliveCasts[0].slotIdx]?.priorAccSeq || 0 : 0;
        if ((sk.cardKey === NEW_YEAR_PATER || sk.cardKey === NEW_YEAR_KOUREI) && x.eff.refKind === 'single') {
          // Preserve the actual eligible casts, including EX1 layers on either side of 練気50.
          const sum = x.aliveCasts.reduce((n, c) => n + newYearEffectValue(sk, x.eff, c.inkLv, c.renki), 0);
          overrides[x.slot] = { ...overrides[x.slot], val: sum / x.aliveCasts.length };
        } else if (isAutoAcc && (slotPriorAcc > 0 || (x.aliveCasts[0].seq || 1) > 1)) {
          const capV = x.eff.cap || 0;
          const sumInc = x.aliveCasts.reduce((acc, c) => {
            const effSeq = (c.seq || 1) + slotPriorAcc;
            const raw = x.eff.value * Math.max(0, effSeq - 1);
            return acc + (capV > 0 ? Math.min(raw, capV) : raw);
          }, 0);
          const avgInc = Math.round((sumInc / x.aliveCasts.length) * 10000) / 10000;
          overrides[x.slot] = { ...(overrides[x.slot] || {}), val: avgInc };
        } else if (cal.includes('累加型') && !cal.includes('基准') && !cal.includes('自発動')) {
          let sumRef = null;
          if (cal.includes('EX1使用回数')) {
            sumRef = x.aliveCasts.reduce((a, c) => a + Math.max(0, c.selfEx1Uses || 0), 0);
          } else if (cal.includes('状態移行回数')) {
            sumRef = x.aliveCasts.reduce((a, c) => a + Math.max(0, c.awakeTransitions || 0), 0);
          } else if (cal.includes('爆裂LV')) {
            sumRef = x.aliveCasts.reduce((a, c) => a + Math.max(0, c.burstLv || 0), 0);
          }
          if (sumRef != null) {
            // Keep the full average until the damage engine multiplies it by the stack count.
            const avgRef = sumRef / x.aliveCasts.length;
            overrides[x.slot] = { ...(overrides[x.slot] || {}), ref: avgRef };
          }
        } else if (sk.title === '円環の守護天使' && String(sk.skill || '').startsWith('EX2') && x.slot === 1) {
          const avgStun = x.aliveCasts.reduce((a, c) => a + ((c.reincarnationLv || 0) >= 3 ? 80 : 50), 0) / x.aliveCasts.length;
          if (avgStun !== 50) {
            overrides[x.slot] = { ...(overrides[x.slot] || {}), val: Math.round(avgStun * 10000) / 10000 };
          }
        } else if (sk.title === '煌炎の超天使' && String(sk.skill || '').startsWith('EX2+') && x.slot === 2) {
          const lastMelt = x.aliveCasts[x.aliveCasts.length - 1]?.enemyStatusAtCast?.融解;
          if (lastMelt != null) {
            overrides[x.slot] = { ...(overrides[x.slot] || {}), ref: Math.max(0, Math.min(5, Number(lastMelt) || 0)) };
          }
        } else if (sk.title === 'シーエージェント' && sk.skill === 'EX2' && x.slot === 1) {
          const avgVuln = x.aliveCasts.reduce((a, c) => a + ((c.enemyStatusAtCast?.帯電 || 0) >= 4 ? 60 : 40), 0) / x.aliveCasts.length;
          if (avgVuln !== 40) {
            overrides[x.slot] = { ...(overrides[x.slot] || {}), val: Math.round(avgVuln * 10000) / 10000 };
          }
        } else if (sk.title === '竜焔の魔剣騎士' && String(sk.skill || '').startsWith('EX2+') && x.slot === 2) {
          const avgCrit =
            x.aliveCasts.reduce((a, c) => a + Math.min(60, Math.max(0, c.awakeTransitions || 0) * 20), 0) / x.aliveCasts.length;
          overrides[x.slot] = { ...(overrides[x.slot] || {}), val: Math.round(avgCrit * 10000) / 10000 };
        } else if (sk.title === 'はにかみチシャ猫' && ((sk.skill === 'EX1' && x.slot === 1) || (sk.skill === 'EX2' && x.slot === 3))) {
          const lastCast = x.aliveCasts[x.aliveCasts.length - 1];
          if (Array.isArray(lastCast?.stealthAlliesAtCast)) {
            const validT = lastCast.stealthAlliesAtCast.filter((ti) => members[ti]?.valid);
            const condStr = validT.length > 0 ? validT.map((ti) => `槽${ti + 1}(${members[ti].char || ''})`).join('/') : '无匹配';
            overrides[x.slot] = { ...(overrides[x.slot] || {}), cond: condStr };
          }
        }
        // Apply Sister イレーナ【Xmas】 +30% ATK enhancement onto synced manual records for affected surviving layers
        if (irenaXmasTriggers.length > 0 && !sk.isSister && x.eff.type === '加攻') {
          const casterMem = x.aliveCasts[0]?.slotIdx >= 0 ? members[x.aliveCasts[0].slotIdx] || null : null;
          const dm = resolveEffectDurationMeta(sk, x.eff, casterMem);
          if (dm.kind === 'ct' && dm.durationCt > 0) {
            const enhCnt = x.aliveCasts.filter(
              (c) => getIrenaEnhancement(sk, x.eff, c.step, c.ct, c.orderPos ?? 0, dm.durationCt).enhanced
            ).length;
            if (enhCnt > 0) {
              const addAvg = Math.round(((30 * enhCnt) / x.aliveCasts.length) * 10000) / 10000;
              let baseVal = overrides[x.slot]?.val != null ? Number(overrides[x.slot].val) : Number(x.eff.value) || 0;
              if (overrides[x.slot]?.val == null && casterMem?.starAbility?.skillEffectDeltas?.length) {
                const baseSk = String(sk.skill || '').split('（')[0];
                for (const d of casterMem.starAbility.skillEffectDeltas) {
                  if (!d.deltaFrom5) continue;
                  if (!d.skills.includes(sk.skill) && !d.skills.includes(baseSk)) continue;
                  if (d.slots && !d.slots.includes(x.eff.slot)) continue;
                  if (d.types && !d.types.includes(x.eff.type)) continue;
                  baseVal = Math.max(0, Math.round((baseVal + d.deltaFrom5) * 1000) / 1000);
                }
              }
              if (x.eff.refKind === 'single' || !x.eff.refKind) {
                overrides[x.slot] = { ...(overrides[x.slot] || {}), val: Math.round((baseVal + addAvg) * 10000) / 10000 };
              } else if (x.eff.refKind === 'team_count') {
                const mTag = String(x.eff.caliber || '').match(/人数:([^\s·]+)/);
                const refCnt = mTag
                  ? members.filter((mm) => mm?.valid && memberMatchesSingleTag(mm, mTag[1])).length
                  : 0;
                if (refCnt > 0) {
                  overrides[x.slot] = { ...(overrides[x.slot] || {}), val: Math.round((baseVal + addAvg / refCnt) * 10000) / 10000 };
                }
              }
            }
          }
        }
      }
    }
    return { maxAlive: finalMaxAlive, overrides, hasEffects: true };
  };

  // Resolve whether a base EX1/EX2 skill upgraded to its `（强化）` variant at cast time
  const resolveUpgradedSkillVariant = (sk, cast, stObj, dmgStateOpt = null) => {
    if (!sk || String(sk.skill || '').endsWith('（强化）')) return sk?.skill || '';
    const strongerKey = `${sk.key}（强化）`;
    const stronger = dbIndex.skillByKey.get(strongerKey);
    if (!stronger) return sk.skill;
    const title = sk.title || '';
    const clauses = String(sk.fullText || '').split('/');
    const first = clauses.find((cl) => cl.includes('ダメージ')) || clauses[0] || '';
    const full = String(sk.fullText || '');
    const mRush = first.match(/ラッシュ(\d+)以上/);
    const mUni = first.match(/自身を含む(?:味方)?(\d+)体以上ユニゾン/);
    const mExGauge = (['ビーチバスター', 'ダークトレジャー'].includes(title) ? full : first).match(/EXゲージが(\d+)以上の状態で使用した時/);
    const mEx1Min = first.match(/自身のEXスキル1の使用が(\d+)回目以降の時/);
    const mEx2Max = first.match(/自身のEXスキル2の使用が(\d+)回目以下の時/);
    const mSubAttr = first.match(/サブ属性が付与されている味方が(\d+)体以上の時/);
    const actingMembers = (stObj?.actions || []).filter((a) => a.executed !== '待機' && a.executed !== '蓄力' && a.executed !== 'Unison');
    const uniCount = actingMembers.length;
    const uniAttrs = new Set(actingMembers.map((a) => members[a.slotIdx]?.attribute).filter(Boolean)).size;
    const hp = cast.hpPctBefore ?? stObj?.partyHpPctAfter ?? 300;
    const fohNow = hp >= 300 || Boolean(cast.healDriveActive);
    const stunOn = dmgStateOpt?.slots?.[cast.slotIdx]?.stun !== '否';

    let upgraded = false;
    if (mRush) upgraded = (cast.rushAtSkill ?? stObj?.rushAfter ?? 0) >= Number(mRush[1]);
    else if (mUni) upgraded = uniCount >= Number(mUni[1]);
    else if (mExGauge) upgraded = (cast.exBefore ?? 0) >= Number(mExGauge[1]);
    else if (mEx1Min) upgraded = (cast.selfEx1Uses ?? 0) >= Number(mEx1Min[1]);
    else if (mEx2Max) upgraded = (cast.selfEx2Uses ?? 0) <= Number(mEx2Max[1]);
    else if (mSubAttr) {
      const subCntNow = (stObj?.subAttrAfter || []).filter((sa, idx) => members[idx]?.valid && Boolean(sa || members[idx]?.subAttr)).length;
      upgraded = subCntNow >= Number(mSubAttr[1]);
    }
    else if (first.includes('自身がチャージ状態の時') || first.includes('チャージ状態の時')) upgraded = Boolean(cast.wasCharged);
    else if (first.includes('フルオーバーヒール状態')) upgraded = fohNow;
    else if (first.includes('スタン状態の相手の場合')) upgraded = stunOn;
    else if (first.includes('混乱状態の相手の場合')) upgraded = (cast.enemyStatusAtCast?.混乱 || 0) >= 1;
    else if (title === 'サマーエクラエル') upgraded = uniAttrs >= 3;
    else if (title === 'スイートサマー') upgraded = uniCount >= 3;
    else if ((title === '瞬影トリックバニー' || title === 'でんでん神楽') && full.includes('100以上')) {
      upgraded = (cast.rushAtSkill ?? stObj?.rushAfter ?? 0) >= 100;
    } else if (title === '営みを愛する魔将' && cast.delusionLv != null) {
      upgraded = cast.delusionLv >= 7;
    } else if (title === '野望を抱く魔将' && cast.cravingLv != null) {
      upgraded = cast.cravingLv >= 7;
    } else if (title === '祝祭のフィクサー' && sk.skill === 'EX2+' && cast.bellLv != null) {
      upgraded = cast.bellLv >= 15;
    }
    return upgraded ? `${sk.skill}（强化）` : sk.skill;
  };

  // Collect chronological Sister active triggers & EX skill casts across steps[0 .. evalIdx]
  const sisTriggerCasts = new Map(); // sisName -> [{ stepIdx, step, ct, slotIdx: -1 }]
  const exSkillCasts = new Map(); // skillKey -> [{ stepIdx, step, ct, slotIdx, ... }]
  const slotEx1Seen = [0, 1, 2, 3, 4].map((i) => initCounters?.perSlot?.[i]?.priorEx1 || 0);
  const slotEx2Seen = [0, 1, 2, 3, 4].map((i) => initCounters?.perSlot?.[i]?.priorEx2 || 0);
  let lastRafaelEx1Ct = -9999;
  let hasRafaelEx2Plus = false;

  for (let si = 0; si <= evalIdx; si++) {
    const st = steps[si];
    if (!st) continue;
    if (st.isWaitStep && !st.isUnisonWaitStep) continue;
    for (const ev of st.sisterEvents || []) {
      if (!ev?.name) continue;
      if (!sisTriggerCasts.has(ev.name)) sisTriggerCasts.set(ev.name, []);
      const list = sisTriggerCasts.get(ev.name);
      const stepUniSlots = (st.actions || [])
        .filter((ac) => ac.executed !== '待機' && ac.executed !== '蓄力' && ac.executed !== 'Unison')
        .map((ac) => ac.slotIdx);
      list.push({
        stepIdx: si,
        step: st.step,
        targetEnemy: ev.targetEnemy ?? st.targetEnemy ?? defaults.targetGlobalNum,
        ct: st.totalCt,
        slotIdx: -1,
        seq: list.length + 1,
        stunnedEnemiesAtTrigger: ev.stunnedEnemiesAtTrigger != null ? ev.stunnedEnemiesAtTrigger : null,
        stunBreaksAtTrigger: ev.stunBreaksAtTrigger ?? 0,
        targetSlots: Array.isArray(ev.targetSlots) ? [...ev.targetSlots] : null,
        unisonSlotIndices: stepUniSlots,
      });
    }
    if (st.isWaitStep) continue;
    for (const a of st.actions || []) {
      if (!a || a.executed === '普攻' || a.executed === '蓄力' || a.executed === '待機' || a.executed === 'Unison') continue;
      const m = members[a.slotIdx];
      if (!m?.valid) continue;
      if (String(a.executed).startsWith('EX1')) slotEx1Seen[a.slotIdx] += 1;
      else if (String(a.executed).startsWith('EX2')) slotEx2Seen[a.slotIdx] += 1;
      const activeUnisonSlots = (st.actions || [])
        .filter((ac) => ac.executed !== '待機' && ac.executed !== '蓄力')
        .map((ac) => ac.slotIdx);
      const castMeta = {
        stepIdx: si,
        step: st.step,
        targetEnemy: a.targetEnemy ?? st.targetEnemy ?? defaults.targetGlobalNum,
        targetNotes: a.targetNotes ?? defaults.enemyNotes[(a.targetEnemy ?? st.targetEnemy ?? defaults.targetGlobalNum) - 1],
        enemyCount: a.enemyCount,
        ct: st.totalCt,
        orderPos: a.orderPos != null ? a.orderPos : 0,
        slotIdx: a.slotIdx,
        rawExecuted: a.executed,
        unisonSlotIndices: activeUnisonSlots,
        exBefore: a.exBeforeAction != null ? a.exBeforeAction : st.exBefore,
        wasCharged: Boolean(a.wasCharged),
        selfEx1Uses: slotEx1Seen[a.slotIdx],
        selfEx2Uses: slotEx2Seen[a.slotIdx],
        awakeTransitions: a.awakeTransitionsAtCast ?? 0,
        sashaMochi: a.sashaMochiAtCast ?? null,
        inkLv: a.inkLvAtCast ?? 0,
        flameZone: a.flameZoneAtCast,
        renki: a.renkiAtCast ?? 0,
        burstLv: a.burstLvAtCast ?? null,
        bellLv: a.bellLvAtCast ?? null,
        reincarnationLv: a.reincarnationLvAtCast ?? null,
        delusionLv: a.delusionLvAtCast ?? null,
        cravingLv: a.cravingLvAtCast ?? null,
        enemyStatusAtCast: a.enemyStatusAtCast || null,
        hpPctBefore: a.partyHpPctBeforeCast != null ? a.partyHpPctBeforeCast : st.partyHpPctAfter,
        healDriveActive: Boolean(a.healDriveActiveAtCast),
        isHealEx: Boolean(a.isHealEx),
        rushAtSkill: a.rushAtSkill ?? st.rushAfter ?? 0,
        stealthAlliesAtCast: Array.isArray(a.stealthAlliesAtCast) ? [...a.stealthAlliesAtCast] : null,
      };
      const baseSk = dbIndex.skillByKey.get(`${m.cardKey}|${a.executed}`);
      // Upgrade buff-bearing EX1/EX2 (e.g. エンジュ EX1 EX>=200 暴伤 8%->10%) or repeated-use variant keys
      // (`蘭美|バニーサンタ|EX2（2回目以降）`, `プトラ|蒼海の国の元気娘|EX1（3回目以降）`, `ベアトリス|お日様ヴァンプ|EX1（3回目以降）`)
      let resolvedSkillName =
        baseSk && !String(a.executed).endsWith('（强化）') && ['ビーチバスター', 'ダークトレジャー'].includes(baseSk.title)
          ? resolveUpgradedSkillVariant(baseSk, castMeta, st, damageStateOpt)
          : a.executed;
      if (m.char === '蘭美' && m.face === 'バニーサンタ' && resolvedSkillName === 'EX2' && castMeta.selfEx2Uses >= 2) {
        if (dbIndex.skillByKey.has(`${m.cardKey}|EX2（2回目以降）`)) resolvedSkillName = 'EX2（2回目以降）';
      } else if (
        (m.face === '蒼海の国の元気娘' || m.face === 'お日様ヴァンプ') &&
        resolvedSkillName === 'EX1' &&
        castMeta.selfEx1Uses >= 3
      ) {
        if (dbIndex.skillByKey.has(`${m.cardKey}|EX1（3回目以降）`)) resolvedSkillName = 'EX1（3回目以降）';
      }
      const key = `${m.cardKey}|${resolvedSkillName}`;
      if (!exSkillCasts.has(key)) exSkillCasts.set(key, []);
      const exList = exSkillCasts.get(key);
      castMeta.seq = exList.length + 1;
      exList.push(castMeta);
      if (m.char === 'ラファエロ' && m.face === 'カリスマ藝術家') {
        if (a.executed === 'EX1') lastRafaelEx1Ct = st.totalCt;
        else if (String(a.executed).startsWith('EX2+')) hasRafaelEx2Plus = true;
      }
    }
  }

  // 1. Preserve ONLY manually-entered Sister skill records (drop previously auto-synced `_syncSource: 'exloop'` rows)
  //    and sync ONLY Sister actives that still have >= 1 alive buff effect at evalCt!
  const aliveSisMap = new Map();
  for (const [sisName, casts] of sisTriggerCasts.entries()) {
    const sk = dbIndex.skillByKey.get(`シスター|${sisName}|アクティブ`);
    if (!sk) continue;
    const spec = computeAliveSkillSpec(sk, casts);
    if (spec.maxAlive > 0) {
      const groups = groupCastsByTarget(sk, casts);
      if (!groups.has('自动')) {
        spec.groupedEntries = [];
        for (const [target, group] of groups) {
          const alive = computeAliveSkillSpec(sk, group);
          if (alive.maxAlive > 0) spec.groupedEntries.push({ target, uses: alive.maxAlive, overrides: alive.overrides });
        }
      }
      // Preserve exact per-layer cumulative bonus when earlier ラクシャ triggers expired (or prior trigger count > 0)
      if (sisName === 'ラクシャ') {
        const aliveCasts = casts.filter((c) => evalCt - c.ct >= 0 && evalCt - c.ct < 15);
        const priorRak = initCounters?.sisterPriorTriggers?.['ラクシャ'] || 0;
        if (aliveCasts.length > 0) {
          let bonusSum = 0;
          for (const c of aliveCasts) {
            const effSeq = c.seq + priorRak;
            bonusSum += effSeq >= 2 ? Math.min(100, (effSeq - 1) * 50) : 0;
          }
          const avgBonus = Math.round((bonusSum / aliveCasts.length) * 10000) / 10000;
          spec.overrides = { ...(spec.overrides || {}), 2: { ...(spec.overrides?.[2] || {}), val: avgBonus } };
        }
      }
      // Preserve exact trigger-time stunned enemy count for Sister イクシリオン【チョコ】 & メルエル【極光】 (15CT)
      if (sisName === 'イクシリオン【チョコ】' || sisName === 'メルエル【極光】') {
        const aliveCasts = casts.filter((c) => evalCt - c.ct >= 0 && evalCt - c.ct < 15 && c.stunnedEnemiesAtTrigger != null);
        if (aliveCasts.length > 0) {
          const sumVal = aliveCasts.reduce((acc, c) => {
            const stN = Math.max(0, Math.min(5, Number(c.stunnedEnemiesAtTrigger) || 0));
            return acc + (sisName === 'メルエル【極光】' ? (stN >= 3 ? 250 : 150) : 150 + stN * 30);
          }, 0);
          const avgVal = Math.round((sumVal / aliveCasts.length) * 10000) / 10000;
          spec.overrides = { ...(spec.overrides || {}), 1: { ...(spec.overrides?.[1] || {}), val: avgVal } };
        }
      }
      // Preserve exact per-trigger front-2 target slot list for Sister ここあ (10CT)
      if (sisName === 'ここあ') {
        const aliveCasts = casts.filter((c) => evalCt - c.ct >= 0 && evalCt - c.ct < 10);
        const groups = new Map();
        for (const c of aliveCasts) {
          const slotsList = Array.isArray(c.targetSlots) ? [...new Set(c.targetSlots)].sort((a, b) => a - b) : null;
          const gk = slotsList ? slotsList.join(',') : 'ALL';
          if (!groups.has(gk)) groups.set(gk, { targetSlots: slotsList, count: 0 });
          groups.get(gk).count += 1;
        }
        const groupedSpecs = [];
        for (const g of groups.values()) {
          if (g.targetSlots) {
            const validTargets = g.targetSlots
              .filter((ti) => members[ti]?.valid)
              .map((ti) => ({ slotIdx: ti, char: members[ti].char || '', face: members[ti].face || '' }));
            const condStr = validTargets.length > 0 ? validTargets.map((t) => `槽${t.slotIdx + 1}(${t.char})`).join('/') : '无匹配';
            groupedSpecs.push({
              uses: g.count,
              overrides: { ...(spec.overrides || {}), 1: { ...(spec.overrides?.[1] || {}), cond: condStr } },
              syncMeta: { kind: 'sister_target_slots', targets: validTargets },
            });
          } else {
            groupedSpecs.push({ uses: g.count, overrides: { ...(spec.overrides || {}) }, syncMeta: null });
          }
        }
        if (groupedSpecs.length > 0) {
          spec.groupedEntries = groupedSpecs;
        }
      }
      // Preserve exact per-trigger unison participant list & count for Sister ヴィーナス【Xmas】 (10CT)
      if (sisName === 'ヴィーナス【Xmas】') {
        const aliveCasts = casts.filter((c) => evalCt - c.ct >= 0 && evalCt - c.ct < 10);
        const groups = new Map();
        for (const c of aliveCasts) {
          const slotsList = Array.isArray(c.unisonSlotIndices)
            ? [...new Set(c.unisonSlotIndices)].filter((ti) => members[ti]?.valid).sort((a, b) => a - b)
            : [];
          if (slotsList.length < 2) continue;
          const gk = slotsList.join(',');
          if (!groups.has(gk)) groups.set(gk, { targetSlots: slotsList, count: 0 });
          groups.get(gk).count += 1;
        }
        const groupedSpecs = [];
        for (const g of groups.values()) {
          const validTargets = g.targetSlots.map((ti) => ({
            slotIdx: ti,
            char: members[ti].char || '',
            face: members[ti].face || '',
          }));
          const condStr = validTargets.map((t) => `槽${t.slotIdx + 1}(${t.char})`).join('/');
          groupedSpecs.push({
            uses: g.count,
            overrides: {
              ...(spec.overrides || {}),
              1: { ...(spec.overrides?.[1] || {}), ref: validTargets.length, cond: condStr },
            },
            syncMeta: { kind: 'sister_target_slots', targets: validTargets },
          });
        }
        if (groupedSpecs.length > 0) {
          spec.groupedEntries = groupedSpecs;
        }
      }
      aliveSisMap.set(sisName, spec);
    } else if (spec.hasEffects) expiredSkipped++;
  }

  for (const r of existingRecords || []) {
    if (r.char !== 'シスター' || !r.face || !r.skill) continue;
    if (r._syncSource === 'exloop') continue;
    const k = `${r.char}|${r.face}|${r.skill}`;
    if (seenKeys.has(k)) continue;
    if (nextRecs.length >= maxRecords) {
      truncated = true;
      continue;
    }
    if (r.skill === 'アクティブ' && aliveSisMap.has(r.face)) {
      const spec = aliveSisMap.get(r.face);
      seenKeys.add(k);
      if (Array.isArray(spec.groupedEntries) && spec.groupedEntries.length > 0) {
        const firstG = spec.groupedEntries[0];
        const firstRec = { ...r, uses: firstG.uses, overrides: { ...(r.overrides || {}), ...firstG.overrides } };
        if (firstG.target) firstRec.target = firstG.target;
        if (firstG.syncMeta) firstRec._syncMeta = firstG.syncMeta;
        nextRecs.push(firstRec);
        for (let gi = 1; gi < spec.groupedEntries.length; gi++) {
          if (nextRecs.length >= maxRecords) {
            truncated = true;
            break;
          }
          const g = spec.groupedEntries[gi];
          const extraRec = {
            char: 'シスター',
            face: r.face,
            skill: 'アクティブ',
            uses: g.uses,
            target: g.target || '自动',
            overrides: g.overrides,
            _syncSource: 'exloop',
          };
          if (g.syncMeta) extraRec._syncMeta = g.syncMeta;
          nextRecs.push(extraRec);
        }
        sisterLabels.push(`${r.face}(主动×${spec.maxAlive})`);
      } else {
        nextRecs.push({ ...r, uses: spec.maxAlive, overrides: { ...(r.overrides || {}), ...spec.overrides } });
        sisterLabels.push(`${r.face}(主动×${spec.maxAlive})`);
      }
    } else {
      seenKeys.add(k);
      nextRecs.push(r);
    }
  }
  for (const [sisName, spec] of aliveSisMap.entries()) {
    const k = `シスター|${sisName}|アクティブ`;
    if (seenKeys.has(k)) continue;
    if (Array.isArray(spec.groupedEntries) && spec.groupedEntries.length > 0) {
      if (!dbIndex.skillByKey.has(k)) continue;
      seenKeys.add(k);
      let pushedAny = false;
      for (const g of spec.groupedEntries) {
        if (nextRecs.length >= maxRecords) {
          truncated = true;
          break;
        }
        const recObj = {
          char: 'シスター',
          face: sisName,
          skill: 'アクティブ',
          uses: g.uses,
          target: g.target || '自动',
          overrides: g.overrides,
          _syncSource: 'exloop',
        };
        if (g.syncMeta) recObj._syncMeta = g.syncMeta;
        nextRecs.push(recObj);
        pushedAny = true;
      }
      if (pushedAny) sisterLabels.push(`${sisName}(主动×${spec.maxAlive})`);
    } else {
      pushRec('シスター', sisName, 'アクティブ', spec.maxAlive, spec.overrides, 'sister');
    }
  }
  // Preserve ルルカ【Xmas】 permanent passive (+5% per active trigger from 2nd trigger, max 35%) when earlier 15CT actives expired (or prior trigger count > 0)
  const lulukaCasts = sisTriggerCasts.get('ルルカ【Xmas】') || [];
  const priorLuluka = initCounters?.sisterPriorTriggers?.['ルルカ【Xmas】'] || 0;
  const totalLulukaTriggers = priorLuluka + lulukaCasts.length;
  if (totalLulukaTriggers >= 2 && damageStateOpt?.autoSisterPassive !== false) {
    const targetElemVal = Math.min(35, 20 + (totalLulukaTriggers - 1) * 5);
    const aliveUses = aliveSisMap.get('ルルカ【Xmas】')?.maxAlive || 0;
    const manualFromAlive = Math.min(35, 20 + Math.max(0, aliveUses - 1) * 5);
    if (targetElemVal > manualFromAlive) {
      pushRec('シスター', 'ルルカ【Xmas】', 'チームスキル', 1, { 2: { val: targetElemVal } }, 'sister_passive');
    }
  }

  // 煌嶺's permanent stun bonus survives the active's 10CT vulnerability and 15CT ATK layers.
  const koureiTriggers = (initCounters?.sisterPriorTriggers?.[KOUREI_SISTER] ?? 0) + (sisTriggerCasts.get(KOUREI_SISTER)?.length ?? 0);
  const koureiStacks = Math.min(3, Math.max(0, koureiTriggers - 1));
  const koureiLiveUses = aliveSisMap.get(KOUREI_SISTER)?.maxAlive ?? 0;
  if (damageStateOpt?.autoSisterPassive !== false && koureiStacks > Math.max(0, koureiLiveUses - 1)) {
    pushRec('シスター', KOUREI_SISTER, 'チームスキル', 1, { 3: { ref: koureiStacks } }, 'sister_passive');
  }

  // 2. Sync ONLY EX skills that still have >= 1 surviving buff effect at evalCt (zero expired EX buffs!)
  for (const [key, casts] of exSkillCasts.entries()) {
    const sk = dbIndex.skillByKey.get(key);
    if (!sk) continue;
    // Heal Drive gives each eligible cast its own 25CT ATK layer. It can outlive 賀正状態
    // and can expire before the skill's other effects. Keep both counts on a single row.
    const isHeal = members[casts[0]?.slotIdx]?.profession === 'ヒール' && resolveSkillHealSpec(sk);
    for (const [target, group] of groupCastsByTarget(sk, casts)) {
      const healDriveUses = isHeal
        ? group.filter((c) => c.isHealEx && c.healDriveActive && evalCt - c.ct >= 0 && evalCt - c.ct < 25).length
        : 0;
      const spec = computeAliveSkillSpec(sk, group, healDriveUses);
      if (spec.maxAlive > 0) {
        const [char, face, skill] = key.split('|');
        const syncMeta = isHeal ? { healDriveUses }
          : sk.cardKey === FLAME_KOUREI && skill.startsWith('EX2') ? { flameChecked: true } : null;
        pushRec(char, face, skill, spec.maxAlive, spec.overrides, 'ex', syncMeta, target);
      } else if (spec.hasEffects) {
        expiredSkipped++;
      }
    }
  }

  // 3. Sync awake / star-mark / level / zone states strictly alive AT evalStep (from evalSt.awakeSnapshot)
  const snap = evalSt?.awakeSnapshot || tlRes?.awakeStateSnapshot;
  const { inkZone, flameZone } = attackZones(snap);
  if (snap) {
    // 3A. 元素の星紋 LV1..LV6 (ルヴィネ — only if active/non-expired at evalStep)
    if (snap.starMark && snap.starMark.lv > 0 && (snap.starMark.remainingCt == null || snap.starMark.remainingCt > 0)) {
      const m = members[snap.starMark.ownerIdx] || members.find((mm) => mm?.valid && mm.char === 'ルヴィネ' && mm.face === '新たなる女神の器');
      if (m) pushRec(m.char, m.face, `元素の星紋LV${snap.starMark.lv}`, 1, {}, 'state');
    }

    // 3B. 天啓 LV0..LV10 (メルエル《極光》 — preserve explicit LV0 as uses=0 so manual mode won't fallback to LV10)
    if (snap.enlightenment != null) {
      const m = members[snap.enlightenment.ownerIdx] || members.find((mm) => mm?.valid && mm.char === 'メルエル《極光》' && mm.face === 'サーヴァントノヴァ');
      if (m) {
        if (snap.enlightenment.lv > 0) {
          pushRec(m.char, m.face, `天啓LV${snap.enlightenment.lv}`, 1, {}, 'state');
        } else {
          pushRec(m.char, m.face, '天啓LV1', 0, {}, 'state');
        }
      }
    }

    // 3C. 威光 LV1..LV3 (クラウディア 生誕祭の聖衣)
    if (snap.glory && snap.glory.lv > 0 && (snap.glory.remainingCt == null || snap.glory.remainingCt > 0)) {
      const m = members[snap.glory.ownerIdx] || members.find((mm) => mm?.valid && mm.char === 'クラウディア' && mm.face === '生誕祭の聖衣');
      if (m) pushRec(m.char, m.face, `威光LV${snap.glory.lv}`, 1, {}, 'state');
    }

    // 3D. 制圧 LV1..LV3 (聖沙 サマーエクラエル)
    if (snap.suppression && snap.suppression.lv > 0 && (snap.suppression.remainingCt == null || snap.suppression.remainingCt > 0)) {
      const m = members[snap.suppression.ownerIdx] || members.find((mm) => mm?.valid && mm.char === '聖沙' && mm.face === 'サマーエクラエル');
      if (m) pushRec(m.char, m.face, `制圧LV${snap.suppression.lv}`, 1, {}, 'state');
    }

    // 3E. 崩壊 LV1..LV3 (レイラ 最後のコラプサー)
    if (snap.collapse && snap.collapse.lv > 0 && (snap.collapse.remainingCt == null || snap.collapse.remainingCt > 0)) {
      const m = members[snap.collapse.ownerIdx] || members.find((mm) => mm?.valid && mm.char === 'レイラ' && mm.face === '最後のコラプサー');
      if (m) pushRec(m.char, m.face, `崩壊LV${snap.collapse.lv}`, 1, {}, 'state');
    }

    // 3F. オーバーラッシュ (リィベル 書を照らす光)
    if (snap.overRush && (snap.overRush.remainingCt == null || snap.overRush.remainingCt > 0)) {
      const m = members[snap.overRush.ownerIdx] || members.find((mm) => mm?.valid && mm.char === 'リィベル' && mm.face === '書を照らす光');
      const rushAtEval = evalSt?.rushAfter ?? tlRes?.summary?.finalRush ?? 0;
      const ovr = rushAtEval > 100 ? { 1: { ref: Math.min(200, rushAtEval - 100) } } : {};
      if (m) pushRec(m.char, m.face, 'オーバーラッシュ', 1, ovr, 'state');
    }

    // 3G. 焔界 (煌嶺 大欲の女帝)
    if (flameZone && (flameZone.remainingCt == null || flameZone.remainingCt > 0)) {
      const m = members[flameZone.ownerIdx] || members.find((mm) => mm?.valid && mm.cardKey === FLAME_KOUREI);
      if (m) pushRec(m.char, m.face, '焔界', 1, {}, 'state');
    }

    // 3H. 賀正状態 / ヒールドライブ (アナ 賀正ウェルカム)
    if (snap.healDrive && (snap.healDrive.remainingCt == null || snap.healDrive.remainingCt > 0)) {
      const m = members[snap.healDrive.ownerIdx] || members.find((mm) => mm?.valid && mm.char === 'アナ' && mm.face === '賀正ウェルカム');
      if (m) pushRec(m.char, m.face, '賀正状態', 1, {}, 'state');
    }

    // 3I. 暴食状態 / 暴食の饗宴 (サラン《暴食》)
    if (snap.gluttonyFeast && (snap.gluttonyFeast.active || (snap.gluttonyFeast.stackCount || 0) > 0)) {
      const m = members[snap.gluttonyFeast.ownerIdx] || members.find((mm) => mm?.valid && mm.char === 'サラン《暴食》' && mm.face === '甘い幸せの魔将');
      if (m) pushRec(m.char, m.face, '暴食状態', Math.max(1, snap.gluttonyFeast.stackCount || 1), {}, 'state');
    }

    // 3J. Timed awake-enter buff stacks (神楽状態 / 花火状態 — already filtered to remainingCt > 0 at evalSt)
    const timedCounts = new Map();
    for (const tb of snap.timedAwakeBuffStacks || []) {
      if (tb.remainingCt != null && tb.remainingCt <= 0) continue;
      const m = members[tb.slotIdx];
      if (!m?.valid) continue;
      const k = `${m.char}|${m.face}|${tb.skillName}`;
      timedCounts.set(k, (timedCounts.get(k) || 0) + 1);
    }
    for (const [k, cnt] of timedCounts.entries()) {
      const [char, face, skill] = k.split('|');
      pushRec(char, face, skill, cnt, {}, 'state');
    }

    // 3K. While-awake state buffs: match evaluateTimelineDamage 1-to-1:
    //     if this slot acted on evalStep, use `actOnEval.wasAwakeAtCast` (never a state entered AFTER attacking in Step 3B!);
    //     otherwise use `us.active` at evalStep!
    const uList = evalSt?.uniqueStateAfter || snap.uniqueStates || [];
    for (let ui = 0; ui < uList.length; ui++) {
      const us = uList[ui];
      if (!us) continue;
      const slotIdx = us.slotIdx != null ? us.slotIdx : ui;
      const m = members[slotIdx];
      if (!m?.valid) continue;
      const k = `${m.char}|${m.face}|${us.name}`;
      if (!dbIndex.skillByKey.has(k)) continue;
      if (['神楽状態', '花火状態', '賀正状態', '暴食状態'].includes(us.name)) continue;
      const actOnEval = (evalSt?.actions || []).find((a) => a.slotIdx === slotIdx);
      const activeAtEval = actOnEval ? Boolean(actOnEval.wasAwakeAtCast) : Boolean(us.active);
      if (activeAtEval) {
        pushRec(m.char, m.face, us.name, 1, {}, 'state');
      }
    }
    // 3L-gift. 祝祭礼物接触加攻 (+100% ATK, 20CT, per-recipient slot)
    const festiveOwner =
      (snap.bellLv?.ownerIdx != null ? members[snap.bellLv.ownerIdx] : null) ||
      members.find((mm) => mm?.valid && mm.char === 'ヴィーナス' && mm.face === '祝祭のフィクサー');
    const festiveGroups = new Map();
    for (const fb of snap.festivePresentAtkBuffs || []) {
      if (!(fb && fb.remainingCt > 0)) continue;
      const tm = members[fb.slotIdx];
      if (!tm?.valid) continue;
      if (!festiveGroups.has(fb.slotIdx)) {
        festiveGroups.set(fb.slotIdx, { slotIdx: fb.slotIdx, char: tm.char, face: tm.face || '', count: 0, maxRemCt: 0, remCts: [] });
      }
      const g = festiveGroups.get(fb.slotIdx);
      g.count += 1;
      g.maxRemCt = Math.max(g.maxRemCt, fb.remainingCt);
      g.remCts.push(fb.remainingCt);
    }
    for (const g of festiveGroups.values()) {
      if (nextRecs.length >= maxRecords) {
        truncated = true;
        break;
      }
      const ownerChar = festiveOwner?.char || 'ヴィーナス';
      const ownerFace = festiveOwner?.face || '祝祭のフィクサー';
      const condLabel = `槽${g.slotIdx + 1}(${g.char})`;
      nextRecs.push({
        char: ownerChar,
        face: ownerFace,
        skill: '祝祭礼物',
        uses: g.count,
        target: '自动',
        overrides: { 1: { cond: condLabel, val: 100 } },
        _syncSource: 'exloop',
        _syncMeta: {
          kind: 'festive_present',
          slotIdx: g.slotIdx,
          char: g.char,
          face: g.face,
          remainingCt: g.maxRemCt,
          remainingCts: g.remCts,
        },
      });
      stateLabels.push(`祝祭礼物(${g.char} +${g.count * 100}%ATK 余${g.maxRemCt}CT)`);
    }
  }

  // 3L. ラファエロ EX1 百合の蕾 / 百合の花 only affects ラファエロ's own EX2/EX2+ skill rate & weakness grant,
  //     NOT a team-wide independent mark vulnerability; do NOT push 百合の蕾 as a 标记 skill record.

  // 4. Build exact 5-slot & Unison damage snapshot at evalStep so switching to manual mode matches EX-axis parameters!
  const damageSnapshot = evalSt
    ? {
        evalStep,
        evalCt,
        target: `敌${evalTarget}`,
        unisonLeader: (evalSt.leaderIdx != null ? evalSt.leaderIdx : 0) + 1,
        unisonRush: evalSt.rushAfter ?? 0,
        slots: [0, 1, 2, 3, 4].map((si) => {
          const m = members[si];
          const act = (evalSt.actions || []).find((a) => a.slotIdx === si) || null;
          const acting = Boolean(m?.valid && act && act.executed !== '待機' && act.executed !== '蓄力' && act.executed !== 'Unison');
          let skill =
            acting && act.executed && act.executed !== '普攻'
              ? act.executed
              : '仅普攻';
          const hpAtCast = act?.partyHpPctBeforeCast != null ? act.partyHpPctBeforeCast : evalSt.partyHpPctAfter ?? 300;
          if (acting && skill !== '仅普攻' && m?.valid) {
            const baseSk = dbIndex.skillByKey.get(`${m.cardKey}|${skill}`);
            if (baseSk) {
              skill = resolveUpgradedSkillVariant(
                baseSk,
                {
                  slotIdx: si,
                  exBefore: act.exBeforeAction != null ? act.exBeforeAction : evalSt.exBefore,
                  wasCharged: Boolean(act.wasCharged),
                  selfEx1Uses: slotEx1Seen[si],
                  selfEx2Uses: slotEx2Seen[si],
                  delusionLv: act.delusionLvAtCast ?? evalSt.extraStates?.delusionLv ?? null,
                  cravingLv: act.cravingLvAtCast ?? evalSt.extraStates?.cravingLv ?? null,
                  bellLv: act.bellLvAtCast ?? evalSt.extraStates?.bellLv ?? null,
                  hpPctBefore: hpAtCast,
                  healDriveActive: Boolean(act.healDriveActiveAtCast),
                  rushAtSkill: act.rushAtSkill ?? evalSt.rushAfter ?? 0,
                  enemyStatusAtCast: act.enemyStatusAtCast || null,
                },
                evalSt,
                damageStateOpt
              );
            }
          }
          const skKey = m?.valid && skill !== '仅普攻' ? `${m.cardKey}|${skill}` : '';
          let castCnt = 1;
          if (m?.face === '星降らしの魔法使い' && skill === 'EX2+' && act?.awakeTransitionsAtCast != null) {
            castCnt = Math.max(1, act.awakeTransitionsAtCast);
          } else if (m?.face === 'ノヴァゴッデス' && skill === 'EX2+') {
            const priorAcc = initCounters?.perSlot?.[si]?.priorAccSeq || 0;
            castCnt = Math.max(1, (exSkillCasts.get(skKey)?.length || 1) + priorAcc);
          } else if (skill.startsWith('EX1')) {
            castCnt = Math.max(1, slotEx1Seen[si] || exSkillCasts.get(skKey)?.length || 1);
          } else if (skill.startsWith('EX2')) {
            castCnt = Math.max(1, slotEx2Seen[si] || exSkillCasts.get(skKey)?.length || 1);
          } else if (skKey) {
            castCnt = Math.max(1, exSkillCasts.get(skKey)?.length || 1);
          }
          let syncedExtraHits = '';
          let fromStepManual = false;
          if (acting && skill !== '仅普攻') {
            const stepEhRes = resolveStepExtraHitsEntry(damageStateOpt?.slots?.[si], evalStep, skill);
            if (stepEhRes.applied) {
              syncedExtraHits = stepEhRes.value;
              fromStepManual = true;
            } else if (m?.face === '雨のち新春晴れ') {
              syncedExtraHits = act?.sashaMochiAtCast != null ? act.sashaMochiAtCast : evalSt.extraStates?.sashaMochi ?? 0;
            } else if (m?.face === '円環の守護天使' && skill.startsWith('EX1')) {
              const rLv = act?.reincarnationLvAtCast ?? evalSt.extraStates?.reincarnationLv ?? 0;
              syncedExtraHits = rLv >= 2 ? 5 : rLv >= 1 ? 2 : 0;
            } else if (m?.face === 'カリスマ藝術家' && skill.startsWith('EX1') && (act?.enemyStatusAtCast?.百合 || 0) >= 4) {
              syncedExtraHits = 3;
            }
          }
          const ink = act && 'inkZoneAtCast' in act ? act.inkZoneAtCast : inkZone;
          const us = evalSt.uniqueStateAfter?.[si];
          return {
            acting: acting ? '是' : '否',
            ...(Array.isArray(act?.lilyEnemiesAtCast) && skill.startsWith('EX2') ? {
              syncedLily: { skill, lanes: [...act.lilyEnemiesAtCast],
                beforeSlots: evalSt.actions.filter((a) => a.orderPos < act.orderPos).map((a) => a.slotIdx) },
            } : {}),
            ...(m?.cardKey === NEW_YEAR_PATER ? {
              inkLv: ink?.lv ?? 0, inkFronts: ink ? [...ink.fronts] : null, inkInactive: !ink, syncedInk: null,
            } : {}),
            ...(m?.cardKey === NEW_YEAR_KOUREI ? {
              renki: act?.renkiAtCast ?? us?.renki ?? 0, swordDance: Boolean(act?.wasAwakeAtCast ?? us?.active),
            } : {}),
            skill,
            rush: act?.rushAtSkill ?? evalSt.rushAfter ?? 0,
            overheal: Math.max(0, Math.round(hpAtCast - 100)),
            consumedEx: act?.spent ?? 0,
            useCount: castCnt,
            syncedExtraHits,
            syncedExtraHitsMeta:
              syncedExtraHits !== ''
                ? { char: m?.char || '', face: m?.face || '', skill, step: evalStep, fromStepManual }
                : null,
            charge: act?.wasCharged ? '有' : '无',
          };
        }),
      }
    : null;

  // The leader, later allies and the unison may attack different ink coverage.
  // Store the five fronts at each moment, never the player's enemy notes.
  if (damageSnapshot && inkZone) {
    const pater = evalSt.actions.find((a) => a.inkZoneAtCast && members[a.slotIdx]?.cardKey === NEW_YEAR_PATER);
    if (pater) {
      const ink = pater.inkZoneAtCast;
      damageSnapshot.slots[pater.slotIdx].syncedInk = {
        target: pater.inkTarget, fronts: [...ink.fronts],
        unison: [...inkZone.fronts],
        casts: damageSnapshot.slots.map((slot, i) => {
          const a = evalSt.actions.find((x) => x.slotIdx === i);
          return { key: members[i]?.cardKey || '', acting: slot.acting === '是',
            skill: slot.skill === '仅普攻' ? '' : slot.skill, beforePater: a?.orderPos < pater.orderPos,
            fronts: [...(a?.inkZoneAtCast ?? ink).fronts] };
        }),
      };
    }
  }

  // A damage-only notesRate cast has no Buff record. Sync its actual action snapshot
  // without erasing the player's own entries or treating idle/failed EX steps as casts.
  const notesRateOnly = Boolean(damageSnapshot && !evalSt.isWaitStep && !exCount && !stateLabels.length && !sisterLabels.length &&
    damageSnapshot.slots.some((slot, i) => slot.acting === '是' && dbIndex.skillByKey.get(`${members[i].cardKey}|${slot.skill}`)?.notesRate));
  const inkOnly = Boolean(damageSnapshot && !evalSt.isWaitStep && !exCount && !stateLabels.length && !sisterLabels.length &&
    damageSnapshot.slots.some((slot, i) => slot.acting === '是' && members[i].cardKey === NEW_YEAR_PATER && slot.skill === 'EX1'));
  const targetOnly = Boolean(damageSnapshot && evalSt.targetOverride && !evalSt.isWaitStep && !exCount &&
    !stateLabels.length && !sisterLabels.length && !notesRateOnly && !inkOnly &&
    evalSt.actions.some((a) => a.targetEnemy > 0 && !a.failReason));
  // A regular attack can be the first one after a zone expires, or the last
  // one before replacement. Sync even an explicit absence without resurrecting
  // a manual 焔界 row. Preserve unrelated manual rows for damage-only syncs.
  const zoneParty = members.some((m) => m?.valid && (m.cardKey === NEW_YEAR_PATER || m.cardKey === FLAME_KOUREI));
  const zoneOnly = Boolean(zoneParty && damageSnapshot && !evalSt.isWaitStep && !exCount &&
    !stateLabels.length && !sisterLabels.length && !notesRateOnly && !inkOnly && !targetOnly &&
    evalSt.actions.some((a) => !a.failReason && (a.executed === '普攻' || a.executed?.startsWith('EX'))));
  const records = notesRateOnly || inkOnly || targetOnly || zoneOnly
    ? (existingRecords || []).filter((r) => r._syncSource !== 'exloop' && !(zoneParty && isFlameRecord(r))).slice(0, maxRecords)
    : nextRecs;
  return { records, exCount, stateLabels, sisterLabels, truncated, evalStep, evalCt, expiredSkipped, damageSnapshot, notesRateOnly, inkOnly, targetOnly, zoneOnly };
}
