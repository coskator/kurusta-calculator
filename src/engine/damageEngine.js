// Native Kurusta Damage & Skill Evaluation Engine (aligned 1:1 with Excel v2.1.5)
import {
  ACC_ATTR_COUNT_CARDS,
  ATTRIBUTES,
  MARK_CLASSES,
  RACES,
  UNISON_DMG_MULT,
  calcRushPercent,
  computePreBattleStats,
  countAccessoryAttrBonus,
  evalSisterBaseAtkForSlot,
  floorSafe,
  getEffectiveStar,
  resolveCardStarAbility,
  resolveMemberEnchants,
  resolveMemberEquipment,
  roundUp,
} from './constants.js';
import { FLAME_KOUREI, attackZones, isFlameRecord, needsFlameEnemies, resolveInkCoverage } from './inkZone.js';
import { parseEnemyTarget, resolveEnemyTargets } from './enemyNotes.js';

export const NEW_YEAR_PATER = 'パテル|死神の謹賀新年';
export const NEW_YEAR_KOUREI = '煌嶺|女帝新春モード';
export const PATER_SISTER = 'パテル【新春】';
export const KOUREI_SISTER = '煌嶺【新春】';

// Both cards start at 0/10/20. For パテル that's 0/2/4 covered cells per lane.
export function newYearStartLevel(cardKey, tier) {
  const ua = resolveCardStarAbility(cardKey, tier);
  if (cardKey === NEW_YEAR_PATER) return (20 - ua.inkZoneInitFrontLine) * 5;
  return ua?.startRenki ?? 0;
}

export function clampBattleLevel(raw, fallback = 0) {
  if (raw === '' || raw == null) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.floor(n))) : 0;
}

// Five lanes exist even with fewer enemies. Only tiles 0..19 count towards LV.
// In a partial-battle preset with just LV, spread coverage evenly, left to right.
// Live snapshots preserve the real, often asymmetric, five fronts.
export function inkFrontsForLevel(level) {
  const lv = clampBattleLevel(level);
  return Array.from({ length: 5 }, (_, i) => 20 - Math.floor(lv / 5) - (i < lv % 5 ? 1 : 0));
}

export function inkLevel(fronts) {
  return fronts.reduce((total, front) => total + 20 - front, 0);
}

export function newYearEffectValue(sk, eff, inkLv, renki) {
  if (eff.refKind !== 'single') return eff.value;
  if (sk.cardKey === NEW_YEAR_PATER && sk.skill.startsWith('EX2') && eff.type === '加攻') {
    return inkLv >= 30 ? eff.value : 0;
  }
  if (sk.cardKey === NEW_YEAR_KOUREI) {
    if (sk.skill === 'EX1' && eff.type === '加攻') return renki >= 50 ? 375 : eff.value;
    if (sk.skill.startsWith('EX2')) {
      if (eff.type === '加攻' && renki < 25) return 0;
      if (eff.type === '暴伤' && renki < 50) return 0;
    }
  }
  return eff.value;
}

function swordDanceStats(renki, active) {
  return {
    renki, active,
    atk: active && renki >= 50 ? 300 : 0,
    critChance: active && renki >= 80 ? 30 : 0,
    ctShorten: active && renki >= 25 ? 20 : 0,
  };
}

function validInkFronts(fronts) {
  return Array.isArray(fronts) && fronts.length === 5 && fronts.every((n) => Number.isInteger(n) && n >= 0 && n <= 20);
}

function manualInkZone(slot, ds) {
  if (!slot) return null;
  // An empty timeline snapshot is distinct from an active ★3 LV0 deployment.
  if (ds.inkInactive === true && ds.inkLv === 0 && ds.inkFronts == null) return null;
  const initial = newYearStartLevel(slot.cardKey, slot.tier) + (slot.activeSkill?.skill === 'EX2+' ? 20 : 0);
  const lv = clampBattleLevel(ds.inkLv, initial);
  const exact = validInkFronts(ds.inkFronts) && inkLevel(ds.inkFronts) === lv;
  return { ownerIdx: slot.index, lv, fronts: exact ? [...ds.inkFronts] : inkFrontsForLevel(lv) };
}

// A single manual level cannot describe both sides of パテル's post-cast expansion.
// Validate all bindings on import as well as when using the UI to edit the snapshot.
function syncedInkMoments(zone, slots, ds, target) {
  const sync = ds?.syncedInk;
  if (!zone || !sync || sync.target !== target || !validInkFronts(sync.fronts) ||
      !validInkFronts(ds.inkFronts) || ds.inkLv !== zone.lv ||
      !sync.fronts.every((n, i) => n === zone.fronts[i] && n === ds.inkFronts[i]) ||
      !Array.isArray(sync.casts) || !validInkFronts(sync.unison)) return null;
  const casts = [];
  for (const slot of slots) {
    const entry = sync.casts[slot.index];
    if (entry?.key !== slot.cardKey || entry?.skill !== (slot.activeSkill?.skill || '') ||
        entry?.acting !== Boolean(slot.validCard && slot.acting) || !validInkFronts(entry?.fronts)) return null;
    casts.push({ fronts: entry.fronts, lv: inkLevel(entry.fronts), beforePater: entry.beforePater === true });
  }
  return { casts, unison: { fronts: sync.unison, lv: inkLevel(sync.unison) } };
}

export function newYearTarget(damageSlot, targetEnemy) {
  const override = Math.floor(Number(damageSlot?.enemyOverride));
  return override > 0 ? Math.min(override, targetEnemy) : targetEnemy;
}

export function normalizeExtraHitsSkillTag(skillName) {
  return String(skillName || '')
    .replace(/（强化）$/, '')
    .trim();
}

export function resolveStepExtraHitsEntry(ds, evalStep, activeSkillName = '') {
  const stepMap = ds?.stepExtraHits && typeof ds.stepExtraHits === 'object' ? ds.stepExtraHits : null;
  const key = evalStep !== '' && evalStep != null ? String(evalStep) : '';
  if (!stepMap || !key || !Object.prototype.hasOwnProperty.call(stepMap, key)) {
    return { present: false, applied: false, value: '', invalid: false, mismatch: null };
  }
  const raw = stepMap[key];
  if (raw === '' || raw == null) {
    return { present: false, applied: false, value: '', invalid: false, mismatch: null };
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rawVal = raw.val;
    if (rawVal === '' || rawVal == null) {
      return { present: false, applied: false, value: '', invalid: false, mismatch: null, legacyUnscoped: null };
    }
    if (raw.legacyUnscoped) {
      return {
        present: true,
        applied: false,
        value: '',
        invalid: false,
        mismatch: null,
        legacyUnscoped: { val: rawVal },
      };
    }
    const origSkill = String(raw.skill || '').trim();
    if (
      origSkill &&
      activeSkillName &&
      normalizeExtraHitsSkillTag(origSkill) !== normalizeExtraHitsSkillTag(activeSkillName)
    ) {
      return {
        present: true,
        applied: false,
        value: '',
        invalid: false,
        mismatch: { origSkill, val: rawVal },
        legacyUnscoped: null,
      };
    }
    const parsed = Number(rawVal);
    if (Number.isInteger(parsed) && parsed >= 0) {
      return { present: true, applied: true, value: parsed, invalid: false, mismatch: null, legacyUnscoped: null };
    }
    return { present: true, applied: false, value: rawVal, invalid: true, mismatch: null, legacyUnscoped: null };
  }
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed >= 0) {
    return { present: true, applied: true, value: parsed, invalid: false, mismatch: null, legacyUnscoped: null };
  }
  return { present: true, applied: false, value: raw, invalid: true, mismatch: null, legacyUnscoped: null };
}

export function buildDbIndex(db) {
  const cardByKey = new Map();
  const cardsByName = new Map();
  const skillByKey = new Map();
  const skillsByCard = new Map();
  const sisterByName = new Map();
  const charZhByName = new Map();
  const sisterZhByName = new Map();

  for (const c of db.cards) {
    cardByKey.set(c.key, c);
    if (!cardsByName.has(c.name)) cardsByName.set(c.name, []);
    cardsByName.get(c.name).push(c);
    if (!c.isSister && c.nameZh && !charZhByName.has(c.name)) {
      charZhByName.set(c.name, c.nameZh);
    }
  }
  for (const s of db.skills) {
    skillByKey.set(s.key, s);
    if (!skillsByCard.has(s.cardKey)) skillsByCard.set(s.cardKey, []);
    skillsByCard.get(s.cardKey).push(s);
  }
  for (const sis of db.sisters || []) {
    const norm = String(sis.name || '').replace(/\s+/g, '');
    sisterByName.set(sis.name, sis);
    if (norm && norm !== sis.name) sisterByName.set(norm, sis);
    if (sis.nameZh) {
      sisterZhByName.set(sis.name, sis.nameZh);
      if (norm && norm !== sis.name) sisterZhByName.set(norm, sis.nameZh);
    }
  }

  const getCharZh = (name) => (name === 'シスター' ? 'Sister' : charZhByName.get(name) || '');
  const getSisterZh = (name) => sisterZhByName.get(name) || '';
  const stripVariantTag = (s) =>
    String(s || '')
      .replace(/[《⟪【（(][^》⟫】）)]*[》⟫】）)]/g, '')
      .trim();
  const hasVariantTag = (s) => /[《⟪【（(][^》⟫】）)]+[》⟫】）)]/.test(String(s || ''));
  const formatCharLabel = (name) => {
    if (!name) return '';
    const zh = getCharZh(name);
    if (!zh || zh === name) return name;
    return `${name}（${zh}）`;
  };
  const formatCharLabelCompact = (name) => {
    if (!name) return '';
    const zh = getCharZh(name);
    if (!zh || zh === name) return name;
    if (hasVariantTag(name) && hasVariantTag(zh)) {
      const baseZh = stripVariantTag(zh);
      if (baseZh && baseZh !== stripVariantTag(name)) return `${name}（${baseZh}）`;
    }
    return `${name}（${zh}）`;
  };
  const formatSisterLabel = (name) => {
    if (!name) return '';
    const zh = getSisterZh(name);
    if (!zh || zh === name) return name;
    return `${name}（${zh}）`;
  };
  const formatSisterLabelCompact = (name) => {
    if (!name) return '';
    const zh = getSisterZh(name);
    if (!zh || zh === name) return name;
    if (hasVariantTag(name) && hasVariantTag(zh)) {
      const baseZh = stripVariantTag(zh);
      if (baseZh && baseZh !== stripVariantTag(name)) return `${name}（${baseZh}）`;
    }
    return `${name}（${zh}）`;
  };

  return {
    db,
    cardByKey,
    cardsByName,
    skillByKey,
    skillsByCard,
    sisterByName,
    charZhByName,
    sisterZhByName,
    getCharZh,
    getSisterZh,
    formatCharLabel,
    formatCharLabelCompact,
    formatSisterLabel,
    formatSisterLabelCompact,
  };
}

function splitBelonging(bel) {
  if (!bel || bel === '无' || bel === '所属なし') return ['无', '无'];
  const parts = String(bel).split('/');
  return [parts[0] || '无', parts[1] || '无'];
}

function splitRace(race) {
  if (!race || race === '无') return ['无', '无'];
  const parts = String(race).split('、');
  return [parts[0] || '无', parts[1] || '无'];
}

/**
 * Determine whether a party slot matches Total War advantage (有利属性/种族: adv1 or adv2, including subAttr / raidSubAttr / God).
 * When neither adv1 nor adv2 is configured, returns true (no non-advantage penalty).
 */
export function isSlotRaidAdvantage(slot, raidConfig, slotIdx = 0) {
  if (!slot?.validCard) return false;
  const adv1 = raidConfig?.adv1 || '';
  const adv2 = raidConfig?.adv2 || '';
  if (!adv1 && !adv2) return true;
  const raidSubAttr = Array.isArray(raidConfig?.subAttr) ? raidConfig.subAttr[slotIdx] || '' : '';
  const matchesCond = (cond) => {
    if (!cond) return false;
    if (ATTRIBUTES.includes(cond)) {
      return (
        slot.attribute === cond ||
        slot.effectiveSubAttr === cond ||
        raidSubAttr === cond ||
        Boolean(slot.effectiveGod)
      );
    }
    if (RACES.includes(cond)) {
      return String(slot.race || '').includes(cond);
    }
    return false;
  };
  return matchesCond(adv1) || matchesCond(adv2);
}

/**
 * Compute default Total War gimmick damage reduction (%):
 *   - r1 / r2: non-advantage attribute/race = 90%, advantage = 0%
 *   - r3:      non-advantage single-target = 100%, non-advantage AoE = 90%,
 *              advantage single-target = 50%, advantage AoE = 0%
 */
export function calcAutoRaidMechCut(slot, raidConfig, slotIdx = 0, attackKind = 'aoe') {
  const round = raidConfig?.round || 'r1';
  const isAdv = isSlotRaidAdvantage(slot, raidConfig, slotIdx);
  const isSingle = attackKind === 'single';
  if (round === 'r3') {
    if (!isAdv) return isSingle ? 100 : 90;
    return isSingle ? 50 : 0;
  }
  return isAdv ? 0 : 90;
}

function resolveSlotMechCut(ds, slot, raidConfig, slotIdx, skillRange, autoRaidMechCut) {
  const hasManual = ds?.mechCut !== '' && ds?.mechCut != null && Number.isFinite(Number(ds.mechCut));
  const isRaidAdv = isSlotRaidAdvantage(slot, raidConfig, slotIdx);
  if (hasManual) {
    const v = Math.max(0, Math.min(100, Number(ds.mechCut)));
    return {
      skillMechCut: v,
      normalMechCut: v,
      unisonMechCut: v,
      mechCutSource: 'manual',
      isRaidAdv,
    };
  }
  if (autoRaidMechCut && raidConfig && slot?.validCard) {
    const skillKind = resolveSkillMechCutKind(skillRange);
    return {
      skillMechCut: calcAutoRaidMechCut(slot, raidConfig, slotIdx, skillKind),
      normalMechCut: calcAutoRaidMechCut(slot, raidConfig, slotIdx, 'single'),
      unisonMechCut: calcAutoRaidMechCut(slot, raidConfig, slotIdx, 'aoe'),
      mechCutSource: 'auto',
      isRaidAdv,
    };
  }
  return {
    skillMechCut: 0,
    normalMechCut: 0,
    unisonMechCut: 0,
    mechCutSource: 'none',
    isRaidAdv,
  };
}

// Classify skill attack range into 'single' vs 'aoe' for R3 gimmick reduction so it stays
// strictly aligned with hit-range semantics (ノーツ范围/レーン/全体/左右 are AoE; unknown falls back to single like calcHitMask).
export function resolveSkillMechCutKind(rangeStr) {
  const r = String(rangeStr || '单体').trim();
  if (!r || r === '无' || r === '单体') return 'single';
  if (r.includes('全体') || r.includes('敌全') || r.includes('全敌') || r.includes('ノーツ范围') || r.includes('レーン')) return 'aoe';
  if (/左右\d+|周边\d+|\d+格|左右|邻接|左\d+|右\d+/.test(r)) return 'aoe';
  return 'single';
}

export function isKnownAttackRange(rangeStr) {
  const r = String(rangeStr || '单体').trim();
  if (!r || r === '无' || r === '单体' || r.includes('全体') || r.includes('敌全') || r.includes('全敌')) return true;
  if (/左右\d+|周边\d+|\d+格|左右|邻接|左\d+|右\d+/.test(r)) return true;
  return false;
}

// Evaluate hit mask for enemy k (1..5) given attack range, target enemy, and enemy count
export function calcHitMask(rangeStr, targetEnemy, enemyCount, k) {
  if (targetEnemy < 1 || enemyCount < 1 || k > enemyCount || targetEnemy > enemyCount) return 0;
  const r = String(rangeStr || '单体').trim();
  if (r.includes('全体') || r.includes('敌全') || r.includes('全敌')) return 1;
  const mBoth = r.match(/(?:左右|周边)(\d+)|(\d+)格/);
  if (mBoth) {
    const span = Number(mBoth[1] || mBoth[2]) || 0;
    return Math.abs(k - targetEnemy) <= span ? 1 : 0;
  }
  if (r.includes('左右') || r.includes('邻接')) {
    return Math.abs(k - targetEnemy) <= 1 ? 1 : 0;
  }
  const mLeft = r.match(/左(\d+)/);
  if (mLeft) {
    const span = Number(mLeft[1]) || 0;
    return k <= targetEnemy && k >= targetEnemy - span ? 1 : 0;
  }
  const mRight = r.match(/右(\d+)/);
  if (mRight) {
    const span = Number(mRight[1]) || 0;
    return k >= targetEnemy && k <= targetEnemy + span ? 1 : 0;
  }
  return k === targetEnemy ? 1 : 0;
}

// Only genuine EX snapshots have a lane set, including an empty one.
// A manually selected strengthened skill without a snapshot keeps its preset.
function lilyLaneStatus(lanes, enemyNotes, enemy) {
  if (!lanes.includes(enemy)) return 'none';
  return enemyNotes[enemy - 1] >= 12 ? 'flower' : 'bud';
}

function lilyWeakEnemies(skill, lanes, enemyNotes, count) {
  if (!skill?.startsWith('EX2+') || !Array.isArray(lanes)) return [];
  return lanes.filter((enemy) => enemy <= count && lilyLaneStatus(lanes, enemyNotes, enemy) === 'flower');
}

// Manual and EX use the same hit mask, per-lane rate and rounding. The headline
// multiplier follows the slot's actual target after its enemy-count override.
function calculateSkillByEnemy({
  skill, skillRange, skillHits, rate, varBonus, tgtNum, enemyCount, enemyNotes,
  effAtk, otherMult, mechCut, enemyRed, effectAt, laneMults, lilyLanes,
}) {
  const rule = skill?.notesRate;
  const lilyRates = skill?.cardKey === 'ラファエロ|カリスマ藝術家' && skill.skill.startsWith('EX2') && Array.isArray(lilyLanes)
    ? skill.skill.startsWith('EX2+') ? { none: 750, bud: 795, flower: 855 } : { none: 600, bud: 630, flower: 660 }
    : null;
  const perEnemy = [];
  let skillBaseRate = rate;
  let rawSkillSum = 0;
  for (let k = 1; k <= 5; k++) {
    const hitMask = skill ? calcHitMask(skillRange, tgtNum, enemyCount, k) : 0;
    const notes = enemyNotes[k - 1];
    const notesBoosted = Boolean(hitMask && rule && notes !== '' && notes <= rule.maxNotes);
    const lilyStatus = hitMask && lilyRates ? lilyLaneStatus(lilyLanes, enemyNotes, k) : null;
    const baseRate = lilyStatus ? lilyRates[lilyStatus] : notesBoosted ? rule.rate : rate;
    if (k === tgtNum) skillBaseRate = baseRate;
    const skillRate = hitMask ? baseRate + varBonus : 0;
    const markPct = effectAt('标记', k - 1);
    const vulnPct = effectAt('易伤', k - 1) - enemyRed;
    const debuffMultPct = ((100 + markPct) / 100) * ((100 + vulnPct) / 100) * 100;
    const lane = laneMults?.(k);
    const perHitRaw = effAtk * (skillRate / 100) * (lane?.otherMult ?? otherMult) * (debuffMultPct / 100);
    const perHitAfterCut = perHitRaw <= 0 ? 0 : mechCut >= 100 ? 1 : (perHitRaw * (100 - mechCut)) / 100;
    const dmgRaw = perHitAfterCut * skillHits * hitMask;
    rawSkillSum += dmgRaw;
    perEnemy.push({ enemy: k, hitMask, notes, notesBoosted, skillRate, markPct, vulnPct, debuffMultPct, dmgRaw,
      ...(lilyStatus ? { lilyStatus } : {}),
      ...(lane ? { inkBonus: lane.inkBonus, inkStatus: lane.inkStatus, stunPct: lane.stunPct, elemPct: lane.elemPct } : {}),
    });
  }
  const skillMin = roundUp(rawSkillSum);
  const skillExp = mechCut >= 100 ? skillMin : roundUp(rawSkillSum * 1.005);
  const skillMax = mechCut >= 100 ? skillMin : roundUp(rawSkillSum * 1.01);
  return { skillBaseRate, skillTotalRate: skillBaseRate + varBonus, skillMin, skillExp, skillMax, perEnemy };
}

// Resolve debuff/mark enemy range when the debuff clause range differs from the skill's attack range
// (e.g. アナ《煌炎》/サチ《運命》 EX2 attack=全体 but 融解/聖痕=対象とその左右1レーン;
//  ヒルディオーネ/クラウディア/エンジュ/クーシェン/ケイティ/ジグ/ラクシャ/煌嶺 EX1 attack=单体 but 易伤=敵全体;
//  リップル EX1 attack=目标+左右1 but 易伤=敵単体).
export function resolveEffectDebuffRange(sk, eff, condStr = '') {
  const baseRange = sk?.range || '单体';
  const cond = String(condStr || eff?.condition || '');
  if (cond.includes('@ALL')) return '全体';
  // The generated state entries omit the target clause from 聖沙's awakening text.
  // All three 制圧 levels cover every enemy. The attacker filter still applies.
  if (eff?.type === '标记' && sk?.cardKey === '聖沙|サマーエクラエル' && /^制圧LV[123]$/.test(sk.skill)) return '全体';
  const txt = String(sk?.fullText || sk?.effectText || '');
  if (!txt) return baseRange;
  const clauses = txt.split(/[\/／\n]/).map((s) => s.trim()).filter(Boolean);
  if (eff?.type === '标记') {
    const mMark = cond.match(/@MK_([^/\s]+)/);
    const markWord = mMark ? mMark[1] : '';
    const hit = clauses.find(
      (c) =>
        (markWord ? c.includes(markWord) : /付与/.test(c)) &&
        /付与/.test(c) &&
        !/解除|耐性|無効|付与されている/.test(c)
    );
    if (hit) {
      if (hit.includes('対象とその左右1レーン') || hit.includes('左右1レーンにいる敵')) return '目标+左右1';
      if (hit.includes('敵全体')) return '全体';
      if (hit.includes('敵単体')) return '单体';
    }
  } else if (eff?.type === '易伤' || eff?.type === '别枠被伤') {
    const hit = clauses.find((c) => /被ダメージを?[^/。\n]*?増加/.test(c) && !/^※/.test(c));
    if (hit) {
      if (hit.includes('敵全体')) return '全体';
      if (hit.includes('対象とその左右1レーン') || hit.includes('左右1レーンにいる敵')) return '目标+左右1';
      if (hit.includes('敵単体')) return '单体';
    }
  }
  return baseRange;
}

function calcSkillEnemyHitCount(rangeStr, enemyCount) {
  const ec = Math.max(1, Math.min(5, Math.floor(Number(enemyCount) || 5)));
  const r = String(rangeStr || '单体');
  if (r === '全体') return ec;
  if (r.includes('左右1') || r.includes('3')) return Math.min(ec, 3);
  if (r.includes('左右2')) return Math.min(ec, 5);
  return 1;
}

// Determine which enemies a debuff / mark effect hits (returns boolean[5] for enemy 1..5)
function resolveDebuffEnemyMask(effectTargetStr, defaultTargetNum, enemyCount, rangeStr) {
  const mask = [false, false, false, false, false];
  const raw = String(effectTargetStr || '').trim();
  const ec = Math.max(1, Math.min(5, Number(enemyCount) || 5));

  if (raw && raw !== '自动') {
    if (raw === '全体' || raw === '全敌' || raw === '敌全体') {
      for (let i = 0; i < ec; i++) mask[i] = true;
      return mask;
    }
    const mSpread = raw.match(/敌(\d+)\s*[+＋]\s*左右(\d+)/);
    if (mSpread) {
      const center = Number(mSpread[1]);
      const span = Number(mSpread[2]);
      for (let k = 1; k <= ec; k++) {
        if (Math.abs(k - center) <= span) mask[k - 1] = true;
      }
      return mask;
    }
    const mList = [...raw.matchAll(/敌(\d+)/g)].map((m) => Number(m[1]));
    if (mList.length > 0) {
      for (const k of mList) {
        if (k >= 1 && k <= ec) mask[k - 1] = true;
      }
      return mask;
    }
  }

  // Fallback to skill's attack range around default target
  const tgt = defaultTargetNum || 1;
  for (let k = 1; k <= ec; k++) {
    if (calcHitMask(rangeStr, tgt, ec, k)) mask[k - 1] = true;
  }
  return mask;
}

// Extract mark class name from condition or text
function extractMarkClass(condition, caliber, fullText, skillKey) {
  const condStr = String(condition || '');
  const mTok = condStr.match(/@MK_([^/\s|]+)/);
  if (mTok) return mTok[1];
  if (skillKey && skillKey.includes('百合の蕾')) return '百合の蕾';
  if (skillKey && skillKey.includes('百合の花')) return '百合の花';
  const searchPool = `${caliber || ''} ${fullText || ''}`;
  for (const mk of MARK_CLASSES) {
    if (searchPool.includes(mk)) return mk;
  }
  return '';
}

// Parse exact HP recovery percentage spec for HEAL-type EX skills (used by Heal Drive ×1.5 ATK conversion)
// Supports both half-width '+' and full-width '＋', decimals, [通]...[EX]... pairs, affiliations & distinct-attr scaling.
export function resolveSkillHealSpec(sk) {
  if (!sk) return null;
  const txt = String(sk.fullText || '');
  // Skip Heal-over-Time regen skills (1CT経過ごとに...回復); Heal Drive triggers on direct HP recovery EX skills
  if (txt.includes('1CT経過ごとに') && !/味方のHPを(?:\[通\][\d.]+％)?(?:\[EX\])?[\d.]+％/.test(txt)) {
    return null;
  }
  // Handle 舞亜|聖夜パティシエ & any skill scaling by 異なる属性の味方の数
  const normTxt = txt
    .replace(/\[通\]\s*(\d+(?:\.\d+)?)％\s*\[EX\]\s*(\d+(?:\.\d+)?)％/g, '$2％')
    .replace(/\[EX\]\s*(\d+(?:\.\d+)?)％/g, '$1％')
    .replace(/\[通\]\s*(\d+(?:\.\d+)?)％/g, '$1％');

  const mAttrScale = normTxt.match(
    /(?:味方の)?HP(?:を)?(\d+(?:\.\d+)?)％\s*[+＋]\s*異なる属性の味方の数×(\d+(?:\.\d+)?)％回復/
  );
  if (mAttrScale) {
    return {
      base: Number(mAttrScale[1]) || 0,
      coef: Number(mAttrScale[2]) || 0,
      tag1: '',
      tag2: '',
      byDistinctAttr: true,
    };
  }

  // If database already has a populated heal spec with valid tags (or no tag-scaling clause), trust it
  if (sk.heal && (sk.heal.base > 0 || (sk.heal.base === 0 && sk.heal.coef > 0))) {
    const hasTag = Boolean(sk.heal.tag1 || sk.heal.tag2);
    if (hasTag || !(sk.heal.coef > 0)) {
      return { ...sk.heal, byDistinctAttr: false };
    }
  }

  // General fallback parser for all HEAL-type recovery EX skills (including full-width ＋ & affiliations)
  const mFull = normTxt.match(
    /(?:味方の)?HP(?:を)?(\d+(?:\.\d+)?)％\s*(?:[+＋]\s*([^/。]+?)の味方の数×(\d+(?:\.\d+)?)％)?回復/
  );
  if (mFull) {
    const base = Number(mFull[1]) || 0;
    const coef = Number(mFull[3]) || 0;
    const grp = mFull[2] || '';
    const tags = [];
    for (const b of ['流星学園附属', '新星学園', '流星学園', '守護天使', 'コラプサー', '極星学園', 'ネビュラ']) {
      if (grp.includes(b)) {
        if (b === '流星学園' && grp.includes('流星学園附属')) continue;
        tags.push(b);
      }
    }
    for (const r of ['人間', '神族', '魔族']) if (grp.includes(r)) tags.push(r);
    for (const a of ATTRIBUTES) if (grp.includes(`${a}属性`) || grp === a) tags.push(a);
    const uniq = [...new Set(tags)];
    if (base > 0) {
      return { base, coef, tag1: uniq[0] || '', tag2: uniq[1] || '', byDistinctAttr: false };
    }
  }

  // Pure tag-count recovery without base (e.g. レミカ|電撃熱唱の歌姫 EX1)
  const mTagOnly = normTxt.match(/(?:味方の)?HP(?:を)?([^/。]+?)の味方の数×(\d+(?:\.\d+)?)％回復/);
  if (mTagOnly) {
    const grp = mTagOnly[1] || '';
    const coef = Number(mTagOnly[2]) || 0;
    const tags = [];
    for (const r of ['人間', '神族', '魔族']) if (grp.includes(r)) tags.push(r);
    for (const a of ATTRIBUTES) if (grp.includes(`${a}属性`)) tags.push(a);
    const uniq = [...new Set(tags)];
    if (coef > 0 && uniq.length > 0) {
      return { base: 0, coef, tag1: uniq[0] || '', tag2: uniq[1] || '', byDistinctAttr: false };
    }
  }

  if (sk.heal && sk.heal.base > 0) return { ...sk.heal, byDistinctAttr: false };
  return null;
}

// Compute per-cast heal percentage from a resolved heal spec
function calcPerCastHealPct(healSpec, slots, totalAttrCount) {
  if (!healSpec) return 0;
  if (healSpec.byDistinctAttr) {
    return (Number(healSpec.base) || 0) + (Number(healSpec.coef) || 0) * Math.max(0, Number(totalAttrCount) || 0);
  }
  const tags = [healSpec.tag1, healSpec.tag2].filter(Boolean);
  const tagCnt = tags.length > 0 ? countMatchingMembers(slots, tags, false) : 0;
  return (Number(healSpec.base) || 0) + (Number(healSpec.coef) || 0) * tagCnt;
}

// Parse ALL 15 sub-attribute granting skills directly from skill fullText (cached per skill key)
const SUB_ATTR_GRANT_CACHE = new Map();

export function parseSubAttrGrants(sk) {
  if (!sk) return [];
  const cacheKey = sk.key || `${sk.name}|${sk.title}|${sk.skill}`;
  if (SUB_ATTR_GRANT_CACHE.has(cacheKey)) return SUB_ATTR_GRANT_CACHE.get(cacheKey);

  const txt = String(sk.fullText || '');
  const grants = [];
  if (!txt.includes('サブ属性') || !txt.includes('を付与')) {
    SUB_ATTR_GRANT_CACHE.set(cacheKey, grants);
    return grants;
  }

  const clauses = txt.split(/[\n/]/).map((s) => s.trim()).filter(Boolean);
  for (const cl of clauses) {
    if (!cl.includes('サブ属性') || !cl.includes('を付与')) continue;
    const mDur = cl.match(/[（(](\d+)CT[）)]/);
    const durationCt = mDur ? Number(mDur[1]) : 40;

    // Optional formation prerequisite (e.g. コラプサーの味方を3体以上編成している時 / 攻撃タイプ魔法の味方を3体以上編成している時)
    let prereq = null;
    const mPreAtk = cl.match(/攻撃タイプ(斬撃|打撃|魔法)の味方を(\d+)体以上編成している時/);
    const mPreGen = cl.match(/([^\s、。（）()]{2,8})の味方を(\d+)体以上編成している時/);
    if (mPreAtk) {
      prereq = { tag: mPreAtk[1], count: Number(mPreAtk[2]) };
    } else if (mPreGen) {
      prereq = { tag: mPreGen[1], count: Number(mPreGen[2]) };
    }

    // 1. Copy left-N lane ally's main attribute to self (アポロ EX1, 舞亜 EX1, アニュラス EX1)
    const mLeftCopy = cl.match(/自身に自身の左(\d+)レーンの味方のメイン属性と同じ[「『]?サブ属性/);
    if (mLeftCopy) {
      grants.push({ kind: 'self_copy_left', dist: Number(mLeftCopy[1]), durationCt, prereq });
      continue;
    }

    // 2. Same-main-attr race >= N -> self gets that attribute (リィベル|書を照らす光 EX1)
    const mSame = cl.match(/同じメイン属性の([^\s、。（）()]{2,6})の味方が(\d+)体以上いる時、自身にその属性の[「『]?サブ属性/);
    if (mSame) {
      grants.push({ kind: 'self_same_main', tag: mSame[1], count: Number(mSame[2]), durationCt, prereq });
      continue;
    }

    // 3. Self AND relative lane allies with specific main attr -> target attr (レイラ|潮騒 EX1, メルエル(ちぃ) EX1)
    const mSelfLane = cl.match(/自身と自身の(左右|左|右)(\d+)レーンのメイン属性が([炎水雷光闇])(?:属性)?の味方に([炎水雷光闇])(?:属性)?の?[「『]?サブ属性/);
    if (mSelfLane) {
      grants.push({ kind: 'self', attr: mSelfLane[4], durationCt, prereq });
      grants.push({
        kind: 'lane',
        dir: mSelfLane[1],
        dist: Number(mSelfLane[2]),
        mainAttrFilter: mSelfLane[3],
        attr: mSelfLane[4],
        durationCt,
        prereq,
      });
      continue;
    }

    // 4. Relative lane allies with mainAttr/attr filter -> target attr (ネーゼマイン|逆転ダイスロール EX1, ジャクリーヌ EX1)
    const mLane = cl.match(/自身の(左右|左|右)(\d+)レーンの(メイン属性が)?([炎水雷光闇])(?:属性)?の味方に([炎水雷光闇])(?:属性)?の?[「『]?サブ属性/);
    if (mLane) {
      grants.push({
        kind: 'lane',
        dir: mLane[1],
        dist: Number(mLane[2]),
        mainAttrFilter: mLane[3] ? mLane[4] : null,
        attrFilter: mLane[3] ? null : mLane[4],
        attr: mLane[5],
        durationCt,
        prereq,
      });
      continue;
    }

    // 5. Profession allies -> target attr (アナ|賀正ウェルカム EX1: ヒールタイプの味方に炎属性のサブ属性)
    const mProf = cl.match(/(アタック|サポート|スピード|ヒール|ディフェンス)タイプの味方に([炎水雷光闇])(?:属性)?の?[「『]?サブ属性/);
    if (mProf) {
      grants.push({ kind: 'profession', profession: mProf[1], attr: mProf[2], durationCt, prereq });
      continue;
    }

    // 6. Belonging allies (optionally excluding an attr) -> target attr (レイラ|最後のコラプサー EX1)
    const mBel = cl.match(/([^\s、。（）()]{2,8})の味方(?:[（(]([炎水雷光闇])属性を除く[）)])?に([炎水雷光闇])(?:属性)?の?[「『]?サブ属性/);
    if (mBel && !cl.includes('自身に')) {
      grants.push({
        kind: 'belonging',
        belonging: mBel[1],
        excludeMainAttr: mBel[2] || null,
        attr: mBel[3],
        durationCt,
        prereq,
      });
      continue;
    }

    // 7. Direct self fixed sub-attr (キサナ EX1, リーナ EX1, シズハ EX1, シズハ《心願》 EX1, プリムラ《セカンド》 セカンドの恩寵)
    const mSelf = cl.match(/自身に([炎水雷光闇])(?:属性)?の?[「『]?サブ属性/);
    if (mSelf) {
      grants.push({ kind: 'self', attr: mSelf[1], durationCt, prereq });
      continue;
    }
    const mGraceSelf = cl.match(/※[^：:]+[：:]\s*([炎水雷光闇])(?:属性)?の?[「『]?サブ属性/);
    if (mGraceSelf && txt.includes('自身に')) {
      grants.push({ kind: 'self', attr: mGraceSelf[1], durationCt, prereq });
    }
  }

  SUB_ATTR_GRANT_CACHE.set(cacheKey, grants);
  return grants;
}

// Helper: check if a slot matches a base tag (using main attr / race / atkType / profession / belonging / god)
function slotMatchesBaseTag(s, tag) {
  if (!s || (s.validCard === false) || (s.valid === false)) return false;
  const r1 = s.race1 || (String(s.race || '').split('、')[0] || '');
  const r2 = s.race2 || (String(s.race || '').split('、')[1] || '');
  const b1 = s.bel1 || (String(s.belonging || '').split('/')[0] || '');
  const b2 = s.bel2 || (String(s.belonging || '').split('/')[1] || '');
  return (
    s.attribute === tag ||
    r1 === tag ||
    r2 === tag ||
    s.attackType === tag ||
    s.profession === tag ||
    b1 === tag ||
    b2 === tag ||
    (ATTRIBUTES.includes(tag) && Boolean(s.effectiveGod || s.god))
  );
}

// Apply parsed sub-attribute grants from `casterIdx` onto `slots`, returning array of { slotIdx, attr, durationCt }
export function resolveSubAttrGrantTargets(grants, casterIdx, slots, autoPrereqOn = true) {
  const out = [];
  if (!grants || grants.length === 0 || casterIdx < 0 || !slots[casterIdx]) return out;
  const caster = slots[casterIdx];
  const validSlots = slots.filter((s) => s && s.validCard !== false && s.valid !== false);
  const posOf = (s) => (s.position != null ? Number(s.position) : (s.index != null ? s.index : s.slotIdx) + 1);
  const idxOf = (s) => (s.index != null ? s.index : s.slotIdx);
  const cPos = posOf(caster);

  for (const g of grants) {
    if (autoPrereqOn && g.prereq) {
      const cnt = validSlots.filter((s) => slotMatchesBaseTag(s, g.prereq.tag)).length;
      if (cnt < g.prereq.count) continue;
    }

    if (g.kind === 'self') {
      out.push({ slotIdx: casterIdx, attr: g.attr, durationCt: g.durationCt });
    } else if (g.kind === 'self_copy_left') {
      const leftSlot = validSlots.find((s) => posOf(s) === cPos - g.dist);
      if (leftSlot && ATTRIBUTES.includes(leftSlot.attribute)) {
        out.push({ slotIdx: casterIdx, attr: leftSlot.attribute, durationCt: g.durationCt });
      }
    } else if (g.kind === 'self_same_main') {
      const byAttr = new Map();
      for (const s of validSlots) {
        if (slotMatchesBaseTag(s, g.tag) && ATTRIBUTES.includes(s.attribute)) {
          byAttr.set(s.attribute, (byAttr.get(s.attribute) || 0) + 1);
        }
      }
      for (const [attr, cnt] of byAttr.entries()) {
        if (cnt >= g.count) {
          out.push({ slotIdx: casterIdx, attr, durationCt: g.durationCt });
          break;
        }
      }
    } else if (g.kind === 'lane') {
      for (const s of validSlots) {
        const si = idxOf(s);
        if (si === casterIdx) continue;
        const diff = posOf(s) - cPos;
        const inLane =
          (g.dir === '左' && diff < 0 && -diff <= g.dist) ||
          (g.dir === '右' && diff > 0 && diff <= g.dist) ||
          (g.dir === '左右' && diff !== 0 && Math.abs(diff) <= g.dist);
        if (!inLane) continue;
        if (g.mainAttrFilter && s.attribute !== g.mainAttrFilter) continue;
        if (g.attrFilter && s.attribute !== g.attrFilter && s.effectiveSubAttr !== g.attrFilter && !s.effectiveGod && !s.god) continue;
        out.push({ slotIdx: si, attr: g.attr, durationCt: g.durationCt });
      }
    } else if (g.kind === 'profession') {
      for (const s of validSlots) {
        if (s.profession === g.profession) {
          out.push({ slotIdx: idxOf(s), attr: g.attr, durationCt: g.durationCt });
        }
      }
    } else if (g.kind === 'belonging') {
      for (const s of validSlots) {
        const b1 = s.bel1 || (String(s.belonging || '').split('/')[0] || '');
        const b2 = s.bel2 || (String(s.belonging || '').split('/')[1] || '');
        if (b1 !== g.belonging && b2 !== g.belonging) continue;
        if (g.excludeMainAttr && s.attribute === g.excludeMainAttr) continue;
        out.push({ slotIdx: idxOf(s), attr: g.attr, durationCt: g.durationCt });
      }
    }
  }
  return out;
}

// Check if a team prerequisite token like @G魔法N3, @G炎N5, @G人間N3, @SUBCNT2, @SUBKIND1..5 is satisfied
function checkTeamPrerequisites(condStr, partyMeta) {
  if (!condStr) return true;
  // @G<tag>N<num> (includes sub-attribute AND 神属性 for element tags!)
  const gMatches = [...condStr.matchAll(/@G([^/\s|@]+?)N(\d+)/g)];
  for (const m of gMatches) {
    const tag = m[1];
    const req = Number(m[2]);
    let count = 0;
    for (const p of partyMeta.slots) {
      if (!p.validCard) continue;
      if (
        p.attribute === tag ||
        p.effectiveSubAttr === tag ||
        p.race1 === tag ||
        p.race2 === tag ||
        p.attackType === tag ||
        p.profession === tag ||
        p.bel1 === tag ||
        p.bel2 === tag ||
        ((tag === '神' || ATTRIBUTES.includes(tag)) && p.effectiveGod)
      ) {
        count++;
      }
    }
    if (count < req) return false;
  }
  // @SUB<num> or @SUBCNT<num> (sub-attributed allies >= num)
  const subMatches = [...condStr.matchAll(/@SUB(?:CNT)?(\d+)/g)];
  for (const m of subMatches) {
    if (partyMeta.subAttrCount < Number(m[1])) return false;
  }
  // @SUBKIND<1..5> (at least 1 ally has sub-attribute 炎/水/雷/光/闇)
  const subKindMatches = [...condStr.matchAll(/@SUBKIND([1-5])/g)];
  for (const m of subKindMatches) {
    const reqAttr = ATTRIBUTES[Number(m[1]) - 1];
    if (!partyMeta.slots.some((p) => p.validCard && p.effectiveSubAttr === reqAttr)) return false;
  }
  // @DIST<num> (distinct main attributes >= num)
  const distMatches = [...condStr.matchAll(/@DIST(\d+)/g)];
  for (const m of distMatches) {
    if (partyMeta.distinctMainAttrs < Number(m[1])) return false;
  }
  // @SAME_MAIN<num> (at least <num> allies sharing the same main attribute)
  const sameMainMatches = [...condStr.matchAll(/@SAME_MAIN(\d+)/g)];
  for (const m of sameMainMatches) {
    if ((partyMeta.maxSameMainAttrCount || 0) < Number(m[1])) return false;
  }
  return true;
}

// Check whether an effect condition string applies to a specific attacker slot (0..4)
function checkConditionAppliesToSlot(condRaw, slot, casterSlotIndices, partyMeta, effectType, opts = null) {
  const raw = String(condRaw || '').trim();
  if (!raw || raw === '无条件' || raw === '全体' || raw === '全队' || raw === '味方全体') {
    return true;
  }

  // @SELFSUB: CASTER prerequisite gate (caster must have a sub-attribute; does NOT restrict target to caster!)
  if (raw.includes('@SELFSUB')) {
    const casterHasSub = casterSlotIndices.some((ci) => partyMeta.slots[ci]?.hasSubAttr);
    if (!casterHasSub) return false;
  }

  // @OH / @FOH: Overheal / Full-Overheal prerequisite gate (Heal Drive guarantees both!)
  // Note: legacy Excel v2.1.5 had an OR quirk where @OH/@FOH expanded target to whole party;
  // real-game mode strictly enforces target filters (e.g. アナ EX2 炎/神族/@OH only buffs 炎 or 神族).
  if (raw.includes('@OH') || raw.includes('@FOH')) {
    if (opts?.excelLegacyOhCompat) return true;
    const hdOn = Boolean(opts?.healDriveActive ?? partyMeta.healDriveActive);
    if (raw.includes('@FOH')) {
      const fohOk = hdOn || (opts?.fohActive != null ? Boolean(opts.fohActive) : (opts?.slotOverheal ?? 200) >= 200);
      if (!fohOk) return false;
    } else if (raw.includes('@OH')) {
      const ohOk = hdOn || (opts?.ohActive != null ? Boolean(opts.ohActive) : (opts?.slotOverheal ?? 200) > 0);
      if (!ohOk) return false;
    }
  }

  // @CHARGED: target must currently be in Charge / Super Charge state (e.g. Sister ヘレナ / 聖沙【水着】 / リア【水着】)
  if (raw.includes('@CHARGED')) {
    const slotCharged = Boolean(slot.timelineAction?.wasCharged || opts?.slotCharge === '有');
    if (!slotCharged) return false;
  }

  // @ALL alone / with debuff target expansion
  if (raw === '@ALL') return true;

  // Strip prerequisite / mark metadata tokens (keep @SUBATTR as an OR target token!)
  let cleaned = raw
    .replace(/@G[^/\s|@]+?N\d+/g, '')
    .replace(/@SUB(?:CNT)?\d+/g, '')
    .replace(/@SUBKIND[1-5]/g, '')
    .replace(/@SELFSUB\b/g, '')
    .replace(/@CHARGED\b/g, '')
    .replace(/@DIST\d+/g, '')
    .replace(/@SAME_MAIN\d+/g, '')
    .replace(/@MK_[^/\s|@]+/g, '')
    .replace(/@FOH\b/g, '')
    .replace(/@OH\b/g, '')
    .replace(/@ALL\b/g, '')
    .replace(/\|除[^\s/]+/g, '')
    .replace(/^\/+|\/+$/g, '')
    .trim();

  if (!cleaned) return true;

  // Handle "除X" exclusion suffix if present (main attribute exclusion)
  const exMatch = raw.match(/除([炎水雷光闇])/);
  if (exMatch && slot.attribute === exMatch[1]) return false;

  // Split OR groups by "/"
  const tokens = cleaned.split('/').map((t) => t.trim()).filter(Boolean);
  if (tokens.length === 0) return true;

  for (const tok of tokens) {
    if (tok === '无条件' || tok === '全队' || tok === '味方全体' || tok === '全体' || tok === '全') return true;

    // @SUBATTR: OR target matching allies whose attribute equals the CASTER's effective sub-attribute
    // (e.g. リィベル|書を照らす光 EX2: 光/@SUBATTR = 光 OR same attribute as リィベル's sub-attribute)
    if (tok === '@SUBATTR') {
      const casterSubAttrs = casterSlotIndices
        .map((ci) => partyMeta.slots[ci]?.effectiveSubAttr)
        .filter((a) => ATTRIBUTES.includes(a));
      if (
        casterSubAttrs.some(
          (ca) => slot.attribute === ca || slot.effectiveSubAttr === ca || slot.effectiveGod
        )
      ) {
        return true;
      }
      continue;
    }

    // Self-only
    if (tok === '自己' || tok === '自身') {
      if (casterSlotIndices.includes(slot.index)) return true;
      continue;
    }

    // Position-based: 位置1..5
    const posM = tok.match(/^位置(\d+)$/);
    if (posM) {
      if (slot.position === Number(posM[1])) return true;
      continue;
    }

    // Slot-index based: 槽1..5 / 槽位1..5 / 槽3(角色名，兼容含半角或全角括号的名称如 アポロ(大人))
    const slotM = tok.match(/^槽(?:位)?(\d+)(?:[(（].*[)）])?$/);
    if (slotM) {
      if (slot.index === Number(slotM[1]) - 1) return true;
      continue;
    }

    // Left / Right relative to caster: 右1, 左2, 左右2
    const relM = tok.match(/^(左|右|左右)(\d+)$/);
    if (relM) {
      const dir = relM[1];
      const dist = Number(relM[2]);
      for (const ci of casterSlotIndices) {
        const cPos = partyMeta.slots[ci].position;
        const diff = slot.position - cPos;
        if (dir === '左' && diff < 0 && -diff <= dist) return true;
        if (dir === '右' && diff > 0 && diff <= dist) return true;
        if (dir === '左右' && diff !== 0 && Math.abs(diff) <= dist) return true;
      }
      continue;
    }

    // Sub-attributed target
    if (tok === '有副属性' || tok === '副属性' || tok === '限副属性') {
      if (slot.hasSubAttr) return true;
      continue;
    }

    // Limit-tag prefixes (for marks / debuffs like 限炎属性攻击, 限神族攻击, 限魔法攻击, 限斬撃攻击, 限打撃攻击, 限人間攻击)
    const limAttr = tok.match(/限([炎水雷光闇])属性/);
    if (limAttr) {
      const a = limAttr[1];
      if (slot.attribute === a || slot.effectiveSubAttr === a || slot.effectiveGod) return true;
      continue;
    }
    const limRace = tok.match(/限(人間|神族|魔族)/);
    if (limRace) {
      if (slot.race1 === limRace[1] || slot.race2 === limRace[1]) return true;
      continue;
    }
    const limAtk = tok.match(/限(斬撃|打撃|魔法)/);
    if (limAtk) {
      if (slot.attackType === limAtk[1]) return true;
      continue;
    }

    // Direct attribute match (includes sub-attribute AND 神属性 for attribute buffs!)
    if (ATTRIBUTES.includes(tok)) {
      if (slot.attribute === tok || slot.effectiveSubAttr === tok || slot.effectiveGod) return true;
      continue;
    }
    // Main attribute only
    const mainAttrM = tok.match(/^主属性([炎水雷光闇])$/);
    if (mainAttrM) {
      if (slot.attribute === mainAttrM[1]) return true;
      continue;
    }

    // Race
    if (tok === '人間' || tok === '神族' || tok === '魔族') {
      if (slot.race1 === tok || slot.race2 === tok) return true;
      continue;
    }

    // Attack type
    if (tok === '斬撃' || tok === '打撃' || tok === '魔法') {
      if (slot.attackType === tok) return true;
      continue;
    }

    // Profession
    if (['アタック', 'ディフェンス', 'ヒール', 'スピード', 'サポート'].includes(tok)) {
      if (slot.profession === tok) return true;
      continue;
    }

    // Belonging (exact match so 流星学園 doesn't accidentally match 流星学園附属)
    if (slot.bel1 === tok || slot.bel2 === tok) return true;
  }

  return false;
}

// Count party members matching tags (optionally restricted to acting/unison members)
function countMatchingMembers(slots, tags, activeOnly = false) {
  let cnt = 0;
  for (const s of slots) {
    if (!s.validCard) continue;
    if (activeOnly && !s.isUnisonParticipant) continue;
    const hit = tags.some(
      (tag) =>
        s.attribute === tag ||
        s.effectiveSubAttr === tag ||
        s.race1 === tag ||
        s.race2 === tag ||
        s.attackType === tag ||
        s.profession === tag ||
        s.bel1 === tag ||
        s.bel2 === tag ||
        (ATTRIBUTES.includes(tag) && s.effectiveGod)
    );
    if (hit) cnt++;
  }
  return cnt;
}

function effectPerCast(skill, eff, value, ref) {
  // The reference is a battle-wide count at this trigger, not a multiplier or a count of currently stunned enemies.
  if (skill.title === PATER_SISTER && skill.skill === 'アクティブ' && eff.slot === 3) {
    return ref >= 5 ? value : 0;
  }
  const total = value * ref;
  return eff.cap > 0 ? Math.min(total, eff.cap) : total;
}

// Compute effective dynamic rule adjustments matching v2.1.5 battle_conditions.py / enju_unison.py / player_inputs.py / fix_ixion_gate.py
function evaluateDynamicEffectParams(skillObj, eff, slotIndex, partyMeta, damageState) {
  let value = eff.value;
  let refDefault = eff.refDefault;
  let condition = eff.condition;

  const title = skillObj.title;
  const baseSkill = skillObj.skill.split('（')[0];
  const isBaseVariant = skillObj.skill === baseSkill;
  const text = skillObj.fullText || '';

  // Determine caster's RUSH (first valid slot matching card; fallback 101)
  let casterRush = 101;
  let casterActive = false;
  const casterSlots = [];
  for (const s of partyMeta.slots) {
    if (s.validCard && s.char === skillObj.name && s.face === skillObj.title) {
      casterSlots.push(s.index);
      if (s.isUnisonParticipant) casterActive = true;
    }
  }
  // Left-most valid non-negative integer RUSH among matching cards; for Sisters use active party max RUSH or unison RUSH
  if (casterSlots.length > 0) {
    for (const s of partyMeta.slots) {
      if (s.validCard && s.char === skillObj.name && s.face === skillObj.title) {
        const r = damageState.slots[s.index]?.rush;
        if (Number.isInteger(r) && r >= 0) {
          casterRush = r;
          break;
        }
      }
    }
  } else if (skillObj.name === 'シスター') {
    const activeRushes = partyMeta.slots
      .filter((s) => s.validCard && s.acting)
      .map((s) => Number(damageState.slots[s.index]?.rush))
      .filter((r) => Number.isFinite(r) && r >= 0);
    if (activeRushes.length > 0) {
      casterRush = Math.max(...activeRushes);
    } else if (Number.isFinite(Number(damageState.unison?.rush)) && Number(damageState.unison?.rush) >= 0) {
      casterRush = Number(damageState.unison.rush);
    }
  }

  // Reference defaults for dynamic calibers (supports both simplified & traditional kanji + refKind)
  const cal = String(eff.caliber || '');
  if (cal.includes('每数·RUSH数') || eff.refKind === 'rush_count') {
    refDefault = casterRush;
  } else if (
    cal.includes('主属性异色数') ||
    cal.includes('主属性異色数') ||
    eff.refKind === 'main_attribute_count'
  ) {
    refDefault = partyMeta.effectiveMainAttrCount;
  } else if (
    cal.includes('异属性数') ||
    cal.includes('異属性数') ||
    eff.refKind === 'attribute_count' ||
    eff.refKind === 'distinct_attr'
  ) {
    refDefault = partyMeta.totalAttrCount;
    if (
      cal.includes('チーム内に異なるメイン属性の味方が3体以上いる時') &&
      partyMeta.autoPrereqOn !== false &&
      partyMeta.effectiveMainAttrCount < 3
    ) {
      value = 0;
    }
  } else if (/[基础自身]ATK[÷\/]200/.test(cal)) {
    const ci = casterSlots[0];
    if (ci != null) refDefault = Math.floor((partyMeta.slots[ci].baseAtk || 0) / 200);
  } else if (/自身HP[÷\/]2000/.test(cal) || eff.refKind === 'self_hp_ratio') {
    const ci = casterSlots[0];
    if (ci != null) refDefault = Math.floor((partyMeta.slots[ci].hp || 0) / 2000);
  } else if (cal.includes('EX消耗·減25%')) {
    refDefault = ((Number(damageState.enemyExGauge) || 0) * 25) / 100;
  } else if (cal.includes('每数·敌EX槽')) {
    refDefault = Number(damageState.enemyExGauge) || 0;
  } else if (cal.includes('每数·OH割合') || eff.refKind === 'overheal_ratio') {
    const activeOh = partyMeta.slots
      .filter((s) => s.validCard && s.acting)
      .map((s) => Number(damageState.slots[s.index]?.overheal))
      .filter((v) => Number.isFinite(v) && v >= 0);
    if (activeOh.length > 0) refDefault = Math.max(...activeOh);
  } else if (cal.includes('異なるタイプの味方の数')) {
    refDefault = partyMeta.distinctProfessions || 0;
  } else if (cal.includes('人数:') || eff.refKind === 'team_count') {
    let tags = Array.isArray(eff.refTags) && eff.refTags.length > 0 ? eff.refTags : [];
    if (tags.length === 0) {
      const mCnt = cal.match(/人数:([^·（(]+)/);
      if (mCnt) tags = mCnt[1].split(/[\/、・或]/).filter(Boolean);
    }
    if (tags.length > 0) {
      refDefault = countMatchingMembers(partyMeta.slots, tags, false);
    }
  }

  // Generic formation prerequisite evaluation from caliber (`前提:` and `前提切替:`) when autoPrereq is enabled
  if (partyMeta.autoPrereqOn !== false && (cal.includes('前提:') || cal.includes('前提切替:'))) {
    const evalFormationPrereqText = (pTxt) => {
      if (!pTxt) return null;
      const mUniRace = pTxt.match(/自身を含む(\d+)体以上ユニゾン時[（(]ユニゾン参加者に(神族|魔族|人間)含む[）)]/);
      if (mUniRace) {
        const reqN = Number(mUniRace[1]);
        const reqRace = mUniRace[2];
        return (
          casterActive &&
          (partyMeta.unisonCount || 0) >= reqN &&
          partyMeta.slots.some((sl) => sl.validCard && sl.isUnisonParticipant && (sl.race1 === reqRace || sl.race2 === reqRace))
        );
      }
      const mUniSelf = pTxt.match(/自身を含む(\d+)体以上ユニゾン時/);
      if (mUniSelf) {
        return casterActive && (partyMeta.unisonCount || 0) >= Number(mUniSelf[1]);
      }
      const mDiffProf = pTxt.match(/異なるタイプの味方(?:を|が)(\d+)体以上/);
      if (mDiffProf) return (partyMeta.distinctProfessions || 0) >= Number(mDiffProf[1]);
      const mSameDemon = pTxt.match(/同じメイン属性の魔族の味方が(\d+)体以上/);
      if (mSameDemon) {
        const byAttr = new Map();
        for (const sl of partyMeta.slots) {
          if (sl.validCard && (sl.race1 === '魔族' || sl.race2 === '魔族') && ATTRIBUTES.includes(sl.attribute)) {
            byAttr.set(sl.attribute, (byAttr.get(sl.attribute) || 0) + 1);
          }
        }
        const best = byAttr.size > 0 ? Math.max(...byAttr.values()) : 0;
        return best >= Number(mSameDemon[1]);
      }
      const mDiffMain = pTxt.match(/異なるメイン属性の味方が(\d+)体以上/);
      if (mDiffMain) return (partyMeta.effectiveMainAttrCount || 0) >= Number(mDiffMain[1]);
      const mCnt = pTxt.match(/(?:自身を含む)?(.+?)の味方(?:を|が)(\d+)体以上/);
      if (mCnt) {
        const rawGrp = mCnt[1];
        const reqN = Number(mCnt[2]);
        const tags = [];
        for (const a of ATTRIBUTES) if (rawGrp.includes(`${a}属性`)) tags.push(a);
        for (const r of ['人間', '神族', '魔族']) if (rawGrp.includes(r)) tags.push(r);
        for (const [pNorm, pAlias] of [
          ['アタック', 'アタックタイプ'],
          ['ディフェンス', 'ディフェンスタイプ'],
          ['ヒール', 'ヒールタイプ'],
          ['スピード', 'スピードタイプ'],
          ['サポート', 'サポートタイプ'],
        ]) {
          if (rawGrp.includes(pAlias)) tags.push(pNorm);
        }
        for (const atk of ['斬撃', '打撃', '魔法']) if (rawGrp.includes(atk)) tags.push(atk);
        for (const b of ['流星学園附属', '新星学園', '流星学園', '守護天使', 'コラプサー', '極星学園', 'ネビュラ']) {
          if (rawGrp.includes(b)) {
            if (b === '流星学園' && rawGrp.includes('流星学園附属')) continue;
            tags.push(b);
          }
        }
        if (tags.length > 0) {
          const isAnd = rawGrp.includes('かつ') && tags.length >= 2;
          const ok = isAnd
            ? partyMeta.slots.filter((sl) => sl.validCard && tags.every((t) => countMatchingMembers([sl], [t], false) > 0)).length >= reqN
            : countMatchingMembers(partyMeta.slots, tags, false) >= reqN;
          // フィオナ|初日の出: "光5体以上編成しているまたは自身を含む異なる属性の味方を5体以上編成している時"
          if (!ok && pTxt.includes('または自')) {
            return (partyMeta.totalAttrCount || 0) >= reqN;
          }
          return ok;
        }
      }
      return null;
    };

    const mSw = cal.match(/前提切替:([^、,]+)[、,]\s*(\d+(?:\.\d+)?)[％%]/);
    if (mSw) {
      const ok = evalFormationPrereqText(mSw[1]);
      if (ok === true) value = Number(mSw[2]);
    } else if (cal.includes('前提:')) {
      const pTxt = cal.split('前提:')[1].split('·')[0];
      const ok = evalFormationPrereqText(pTxt);
      if (ok === false) value = 0;
    }
  }

  // v2.1.5 special battle_conditions gates
  const uniCount = partyMeta.unisonCount;
  const distinctUniMain = partyMeta.unisonDistinctMainAttrs;
  const uniPositions = partyMeta.slots
    .filter((s) => s.isUnisonParticipant)
    .map((s) => `位置${s.position}`)
    .join('/');
  const unionCond = (ok) => casterActive && ok;

  // Sister passive (チームスキル) dynamic rules
  if (skillObj.name === 'シスター' && skillObj.skill === 'チームスキル') {
    if ((title === PATER_SISTER || title === KOUREI_SISTER) && eff.slot === 1) {
      const race = title === PATER_SISTER ? '神族' : '魔族';
      value += 20 * countMatchingMembers(partyMeta.slots, ['水', race]);
    }
    if (title === PATER_SISTER && eff.slot === 2 && partyMeta.distinctProfessions >= 4) value += 15;
    if (title === KOUREI_SISTER && eff.slot === 3) {
      // Timeline stacks are applied at the exact trigger time below, including any pre-battle history.
      const uses = damageState.isTimelineMode ? 0 : damageState.sisterActiveManualUses?.[title] || 0;
      refDefault = Math.max(0, Math.min(3, uses - 1));
    }
    // シスター|ルルカ【Xmas】|チームスキル slot 2: 有利属性ダメージ倍率20%加算 + 2回目以降のアクティブ発動毎に+5% (合計最大35%)
    // Timeline mode applies base 20% at step 0 and chronologically adds permanent +5% stacks on active triggers #2/#3/#4.
    // Manual mode derives cumulative value from registered `シスター|ルルカ【Xmas】|アクティブ` uses (or explicit ovr.val).
    if (title === 'ルルカ【Xmas】' && eff.slot === 2 && !damageState.isTimelineMode) {
      const actUses = Math.max(0, Number(damageState.sisterActiveManualUses?.['ルルカ【Xmas】']) || 0);
      value = Math.min(35, 20 + Math.max(0, actUses - 1) * 5);
    }
  }

  // Sister dynamic gates
  if (skillObj.name === 'シスター' && skillObj.skill === 'アクティブ') {
    if (title === 'フィオナ【魔王】' && eff.slot === 2) {
      condition = uniPositions || '无匹配';
    }
    if ((title === 'トリシャ' || title === 'フィオナ【魔王】' || title === 'ノルトハウゼン') && eff.slot === 1) {
      condition = uniPositions || '无匹配';
      if (uniCount < 2) value = 0;
    }
    if (title === 'ヴィーナス【Xmas】' && eff.slot === 1) {
      condition = uniPositions || '无匹配';
      refDefault = uniCount >= 2 ? uniCount : 0;
      if (uniCount < 2 && !damageState.hasSyncedSisterTargets) value = 0;
    }
    if (title === 'ノルトハウゼン' && eff.slot === 2) {
      condition = (uniPositions ? `${uniPositions}/` : '') + '@G魔法N3';
      const magicCnt = countMatchingMembers(partyMeta.slots, ['魔法'], false);
      if (!(uniCount >= 2 && magicCnt >= 3)) value = 0;
    }
    // シスター|ナナカ|アクティブ: 異なる属性の味方の数×2%増加
    if (title === 'ナナカ' && eff.slot === 1 && text.includes('異なる属性')) {
      refDefault = partyMeta.totalAttrCount;
    }
    // シスター|フェニエル|アクティブ slot 2: チーム内の異なる属性が5種類以上の時、さらに神族の味方のATK100%アップ
    if (title === 'フェニエル' && eff.slot === 2 && partyMeta.autoPrereqOn !== false) {
      if ((partyMeta.totalAttrCount || 0) < 5) value = 0;
    }
    // シスター|アナ【新春】|アクティブ: ATKを100%+ヒールタイプの数×50%アップ(15CT)
    if (title === 'アナ【新春】' && eff.slot === 1) {
      const healCnt = countMatchingMembers(partyMeta.slots, ['ヒール'], false);
      value = 100 + healCnt * 50;
      refDefault = 1;
    }
    // シスター|イクシリオン【チョコ】|アクティブ: 神族/水 ATK150%+スタンしている敵の数×30%アップ(15CT)
    if (title === 'イクシリオン【チョコ】' && eff.slot === 1) {
      if (!condition) condition = '神族/水';
      const rawStun =
        damageState.castStunnedEnemies != null
          ? Number(damageState.castStunnedEnemies)
          : Number(damageState.enemyCount) || 5;
      const stunnedCnt = Math.max(0, Math.min(5, Number.isFinite(rawStun) ? rawStun : 5));
      value = 150 + stunnedCnt * 30;
      refDefault = 1;
    }
    // シスター|聖沙|アクティブ: 被ダメージをチャージ状態の味方の数×3%増加(8CT)
    if (title === '聖沙' && eff.slot === 1) {
      const chargedCnt = partyMeta.slots.filter(
        (s) => s.validCard && (damageState.slots?.[s.index]?.charge === '有' || s.timelineAction?.wasCharged)
      ).length;
      refDefault = chargedCnt;
    }
    // シスター|蘭美【Xmas】|アクティブ: ユニゾン3体以上ATK+100%, 4体以上さらに+150%
    if (title === '蘭美【Xmas】' && partyMeta.autoPrereqOn !== false) {
      if (eff.slot === 1 && uniCount < 3) value = 0;
      if (eff.slot === 2 && uniCount < 4) value = 0;
    }
    // シスター|ここあ|アクティブ: 異なるタイプの味方を4体以上編成している時、前から2番目以前の味方のATK150%アップ
    if (title === 'ここあ' && partyMeta.autoPrereqOn !== false && eff.slot === 1) {
      if ((partyMeta.distinctProfessions || 0) < 4) value = 0;
    }
    // シスター|ソフィア【HW】|アクティブ: 闇1体以上ATK+100%, 3体以上暴伤3%×闇数
    if (title === 'ソフィア【HW】' && partyMeta.autoPrereqOn !== false) {
      const darkCnt = countMatchingMembers(partyMeta.slots, ['闇'], false);
      if (eff.slot === 1 && darkCnt < 1) value = 0;
      if (eff.slot === 2 && darkCnt < 3) value = 0;
    }
    // シスター|リーリア|アクティブ: 雷属性の味方のATK100%+ラッシュ数×1%アップ(15CT)(最大250%)
    if (title === 'リーリア' && eff.slot === 1) {
      value = Math.min(250, 100 + Math.max(0, casterRush));
      refDefault = 1;
    }
    // シスター|ラクシャ|アクティブ: 神族/雷 ATK150% + 2回目以降のアクティブ発動毎に+50% (15CT)(合計最大250%)
    if (title === 'ラクシャ' && eff.slot === 2) {
      condition = '雷/神族';
      if (damageState.castSeqNum != null) {
        const seqNum = Math.max(1, Number(damageState.castSeqNum) || 1);
        value = seqNum >= 2 ? Math.min(100, (seqNum - 1) * 50) : 0;
      } else {
        const u = Math.max(0, Number(damageState.recordUses) || 0);
        if (u <= 1) {
          value = 0;
        } else {
          let bonusSum = 0;
          for (let k = 1; k <= u; k++) bonusSum += k >= 2 ? Math.min(100, (k - 1) * 50) : 0;
          value = Math.round((bonusSum / u) * 10000) / 10000;
        }
      }
    }
    // シスター|煌嶺|アクティブ slot 1: 魔族または炎属性の味方のATK150%アップ(15CT)
    if (title === '煌嶺' && eff.slot === 1 && !condition) {
      condition = '炎/魔族';
    }
    // シスター|リィベル|アクティブ: 闇/魔法 ATK 150% -> RUSH>=100 250%
    if (title === 'リィベル' && eff.slot === 1) {
      value = casterRush >= 100 ? 250 : 150;
    }
    // シスター|メルエル【極光】|アクティブ: 神族/魔族 ATK 150% -> stunned enemies >= 3: 250%; slot 2 暴伤+10% also 神族/魔族
    if (title === 'メルエル【極光】' && eff.slot === 1) {
      const rawStun =
        damageState.castStunnedEnemies != null
          ? Number(damageState.castStunnedEnemies)
          : Number(damageState.enemyCount) || 5;
      const stunnedCnt = Math.max(0, Math.min(5, Number.isFinite(rawStun) ? rawStun : 5));
      value = stunnedCnt >= 3 ? 250 : 150;
    }
    if (title === 'メルエル【極光】' && eff.slot === 2 && !condition) {
      condition = '神族/魔族';
    }
    // Charge-target Sisters: ヘレナ / 聖沙【水着】 / リア【水着】 buff ONLY charged allies (not the whole party!)
    if ((title === 'ヘレナ' || title === '聖沙【水着】' || title === 'リア【水着】') && !damageState.excelLegacyOhCompat && !condition) {
      condition = '@CHARGED';
    }
  }

  // Awake-state self-only buff target fix: アポロ|ナギサフォーム|ナギサ状態 暴伤+40% is self-only!
  if (title === 'ナギサフォーム' && baseSkill === 'ナギサ状態' && eff.slot === 1 && !condition) {
    condition = '自己';
  }

  // Character skill dynamic gates (exact mirror of battle_conditions.py + enju_unison.py + fix_ixion_gate.py + sub-attr/distinct-attr fixes)
  if (skillObj.skill.startsWith('EX')) {
    const ciFirst = casterSlots[0];
    const casterChargedNow =
      ciFirst != null &&
      (damageState.isTimelineMode
        ? Boolean(partyMeta.slots[ciFirst]?.timelineAction?.wasCharged)
        : damageState.slots?.[ciFirst]?.charge === '有' || Boolean(partyMeta.slots[ciFirst]?.timelineAction?.wasCharged));
    const castExBefore = damageState.castExBefore != null ? Number(damageState.castExBefore) : null;
    const castSeqNum = damageState.castSeqNum != null ? Number(damageState.castSeqNum) : null;
    const castSelfEx1Uses = damageState.castSelfEx1Uses != null ? Number(damageState.castSelfEx1Uses) : null;
    const castAwakeTransitions = damageState.castAwakeTransitions != null ? Number(damageState.castAwakeTransitions) : null;
    const castSashaMochi = damageState.castSashaMochi != null ? Number(damageState.castSashaMochi) : null;
    const castBurstLv = damageState.castBurstLv != null ? Number(damageState.castBurstLv) : null;
    const castBellLv = damageState.castBellLv != null ? Number(damageState.castBellLv) : null;
    const castReincarnationLv = damageState.castReincarnationLv != null ? Number(damageState.castReincarnationLv) : null;
    const castDelusionLv = damageState.castDelusionLv != null ? Number(damageState.castDelusionLv) : null;
    const castCravingLv = damageState.castCravingLv != null ? Number(damageState.castCravingLv) : null;

    // External-counter 累加型 skills in timeline mode (live EX1 count, awake transitions, 爆裂LV)
    if (damageState.isTimelineMode && cal.includes('累加型') && !cal.includes('基准') && !cal.includes('自発動')) {
      if (cal.includes('EX1使用回数') && castSelfEx1Uses != null) {
        refDefault = Math.max(0, castSelfEx1Uses);
      } else if (cal.includes('状態移行回数') && castAwakeTransitions != null) {
        refDefault = Math.max(0, castAwakeTransitions);
      } else if (cal.includes('爆裂LV') && castBurstLv != null) {
        refDefault = Math.max(0, castBurstLv);
      }
    }

    // サーシャ|雨のち新春晴れ EX2/EX2+: 新春晴餅 gates (slot 2 >= 3, slot 3 >= 5)
    if (title === '雨のち新春晴れ' && baseSkill.startsWith('EX2') && castSashaMochi != null) {
      if (eff.slot === 2 && castSashaMochi < 3) value = 0;
      if (eff.slot === 3 && castSashaMochi < 5) value = 0;
    }
    // ネーゼマイン《悪戯》|アビストリガー EX1 slot 1 & EX2+ slot 4: require 爆裂LV >= 5
    if (title === 'アビストリガー' && castBurstLv != null) {
      if (baseSkill === 'EX1' && eff.slot === 1 && castBurstLv < 5) value = 0;
      if (baseSkill === 'EX2+' && eff.slot === 4 && castBurstLv < 5) value = 0;
    }
    // ヴィーナス|祝祭のフィクサー EX2/EX2+: 聖鐘LV gates (slot 3 >= 1, slot 4 >= 5, slot 5 >= 9)
    if (title === '祝祭のフィクサー' && baseSkill.startsWith('EX2') && castBellLv != null) {
      if (eff.slot === 3 && castBellLv < 1) value = 0;
      if (eff.slot === 4 && castBellLv < 5) value = 0;
      if (eff.slot === 5 && castBellLv < 9) value = 0;
    }
    // ラクシャ|円環の守護天使 EX2/EX2+: 輪廻LV gates (slot 1 LV3 -> 80%, slot 3 >= 1, slot 4 >= 2)
    if (title === '円環の守護天使' && baseSkill.startsWith('EX2') && castReincarnationLv != null) {
      if (eff.slot === 1) value = castReincarnationLv >= 3 ? 80 : 50;
      if (eff.slot === 3 && castReincarnationLv < 1) value = 0;
      if (eff.slot === 4 && castReincarnationLv < 2) value = 0;
    }
    // カティア《強欲》|野望を抱く魔将 EX2/EX2+:
    //  - slot 1 加攻 = min(400, enemyExGauge) * 1% (requires 渇望LV >= 1 in timeline mode)
    //  - slot 2 眩晕加算 50% = 自己 only (NOT 闇 whole party!), requires 渇望LV >= 4 in timeline mode
    if (title === '野望を抱く魔将' && baseSkill.startsWith('EX2')) {
      if (eff.slot === 1) {
        refDefault = Math.min(400, Math.max(0, Number(damageState.enemyExGauge) || 0));
        if (castCravingLv != null && castCravingLv < 1) value = 0;
      }
      if (eff.slot === 2) {
        condition = '自己';
        if (castCravingLv != null && castCravingLv < 4) value = 0;
      }
    }

    // アニュラス|祝宴の始まり EX2: 8% -> 10% when 2+ allies have sub-attribute
    if (title === '祝宴の始まり' && baseSkill === 'EX2' && eff.slot === 1) {
      value = (partyMeta.subAttrCount || 0) >= 2 ? 10 : 8;
    }
    // ナナカ|ソードマスター EX1: 8% -> 10% when caster is charged
    if (title === 'ソードマスター' && baseSkill === 'EX1' && eff.slot === 1) {
      value = casterChargedNow ? 10 : 8;
    }
    // 聖沙|サマーエクラエル EX2 / EX2+: 125% -> 137.5% when caster is charged
    if (title === 'サマーエクラエル' && baseSkill.startsWith('EX2') && eff.slot === 1) {
      value = casterChargedNow ? 137.5 : 125;
    }
    // ヘレナ(クルくる)|夏に咲く二千本桜 EX1: 45% -> 52.5% when caster is charged
    if (title === '夏に咲く二千本桜' && baseSkill === 'EX1' && eff.slot === 1) {
      value = casterChargedNow ? 52.5 : 45;
    }
    // メルエル《極光》|サーヴァントノヴァ EX1: 30% -> 50% when 天啓LV >= 5 (default LV10)
    if (title === 'サーヴァントノヴァ' && baseSkill === 'EX1' && eff.slot === 1 && !damageState.excelLegacyOhCompat) {
      if ((partyMeta.enlightenmentLv ?? 0) >= 5) {
        value = 50;
      }
    }
    // General rightmost-ally ATK buff fix (covers all 13 EX1s: ソフィア, ルルカ, ヨミ, コハルコ《光誕》, シャルレーヌ, ネーゼマイン, マハムート《超竜》, ジュエリー《究明》, メイプル, ミルフィー, ミウ, シュティレ, ツェツィーリエ, 狛里)
    if (eff.type === '加攻' && !condition && text.includes('一番右に配置されている味方のATK')) {
      const validSlots = partyMeta.slots.filter((s) => s.validCard);
      const rightmost = validSlots.reduce((best, cur) => (!best || cur.position > best.position ? cur : best), null);
      if (rightmost) condition = `位置${rightmost.position}`;
    }
    // Positional / self-only / tag-restricted buffs whose Excel condition was blank or "全":
    // - ウィステリア|司書の夏休み EX1, ミルフィー|《境界》の従者 EX1, トリシャ|おみくじどうぞ EX1: 自身の右1レーン ATK+150%
    if ((title === '司書の夏休み' || title === '《境界》の従者' || title === 'おみくじどうぞ') && baseSkill === 'EX1' && eff.slot === 1 && !condition) {
      condition = '右1';
    }
    // - プリムラ《セカンド》 EX1, フェニエル|蒼炎 EX1, イクシリオン|想贈 EX1/EX2, イングリット|最強狙う水着剣士 EX2, メルエル|一途アイドル EX2: self-only!
    if (
      ((title === '破滅の第二局' || title === '蒼炎の雛天使' || title === '想贈エクスタシー') && baseSkill === 'EX1' && eff.slot === 1) ||
      (title === '想贈エクスタシー' && baseSkill === 'EX2' && (eff.slot === 1 || eff.slot === 2)) ||
      (title === '最強狙う水着剣士' && baseSkill === 'EX2' && eff.slot === 1) ||
      (title === '一途アイドル' && baseSkill === 'EX2' && eff.slot === 1)
    ) {
      if (!condition) condition = '自己';
    }
    // - イレーナ|永遠のティアーモ EX2 #2 眩晕加算 & メテオラ|爆砕 EX2 #2 暴伤: self-only (NOT whole party!)
    if (title === '永遠のティアーモ' && baseSkill === 'EX2' && eff.slot === 2) {
      condition = '自己/@OH';
    }
    if (title === '爆砕★破壊天使' && baseSkill === 'EX2' && eff.slot === 2) {
      condition = '自己/@FOH';
    }
    // - イングリット|渇望の武闘天使 EX2 #1 (200% OH) & #2 (400% FOH): self-only AND mutually exclusive (FOH suppresses OH!)
    if (title === '渇望の武闘天使' && baseSkill === 'EX2') {
      if (eff.slot === 1) {
        condition = '自己/@OH';
        if (!damageState.excelLegacyOhCompat) {
          const slotOhValIng = Number(damageState.slots?.[ciFirst ?? 0]?.overheal ?? 200);
          const isFohIng = Boolean(partyMeta.healDriveActive) || slotOhValIng >= 200;
          if (isFohIng) value = 0; // ※フルオーバーヒール時の効果が発動した時、オーバーヒール時の効果は発動しない
        }
      } else if (eff.slot === 2) {
        condition = '自己/@FOH';
      }
    }
    // - ミルフィー|《境界》の従者 EX2 #1 暴伤: 神族 only!
    if (title === '《境界》の従者' && baseSkill === 'EX2' && eff.slot === 1 && !condition) {
      condition = '神族';
    }
    // - ステラ|家族愛の象徴 EX2/EX2+ #3 暴伤: 光/打撃 only!
    if (title === '家族愛の象徴' && baseSkill.startsWith('EX2') && eff.slot === 3 && !condition) {
      condition = '光/打撃';
    }
    // - ヒトリ|はにかみチシャ猫 EX1 (右1 stealth + ATK100%) & EX2 (自己/右1 stealth + 暴伤50%)
    //   Kurusta stealth rule: cannot activate when party has only 1 valid member!
    if (title === 'はにかみチシャ猫') {
      const validPartyCnt = partyMeta.slots.filter((sl) => sl.validCard).length;
      if ((baseSkill === 'EX1' && eff.slot === 1) || (baseSkill === 'EX2' && eff.slot === 3)) {
        if (validPartyCnt < 2 && !damageState.isTimelineMode) {
          value = 0;
        } else if (!condition) {
          condition = baseSkill === 'EX1' ? '右1' : '自己/右1';
        }
      }
    }
    // - Charge-gated EX effects: ヘレナ|輝きは白波 EX2/2+ #3 暴伤, リア|トロピカルミエル EX2 #4 暴伤, アルテ|天才美少女 EX2/2+ #2 易伤
    if (partyMeta.autoPrereqOn !== false) {
      if (title === '輝きは白波の如く' && baseSkill.startsWith('EX2') && eff.slot === 3 && !casterChargedNow) value = 0;
      if (title === 'トロピカルミエル' && baseSkill === 'EX2' && eff.slot === 4 && !casterChargedNow) value = 0;
      if (title === '天才美少女藝術家' && baseSkill.startsWith('EX2') && eff.slot === 2 && !casterChargedNow) value = 0;
    }
    // - ベアトリス|ヴァンプキャット EX2 #1 眩晕加算: 50% + RUSH * 0.3% (max 80%), NOT 50 * RUSH!
    //   and #2 加攻 400%: requires EX1 uses >= 4 (in timeline mode)
    if (title === 'ヴァンプキャット' && baseSkill === 'EX2') {
      if (eff.slot === 1 && eff.type === '眩晕加算') {
        value = Math.min(80, Math.round((50 + Math.max(0, casterRush) * 0.3) * 100) / 100);
        refDefault = 1;
      }
      if (eff.slot === 2 && castSelfEx1Uses != null && castSelfEx1Uses < 4) {
        value = 0;
      }
    }
    // - EX-gauge-gated upgrades & buffs (in timeline mode with exact castExBefore):
    if (castExBefore != null) {
      if (title === 'ダークトレジャー' && baseSkill === 'EX1' && eff.slot === 1) {
        value = castExBefore >= 300 ? 10 : 8;
      }
      if (title === 'ビーチバスター' && isBaseVariant && baseSkill === 'EX1' && eff.slot === 1) {
        value = castExBefore >= 200 ? 10 : 8;
      }
      if (title === '極星の一番槍' && baseSkill === 'EX2' && eff.slot === 2 && castExBefore < 300) {
        value = 0;
      }
    }
    // - ジグ|竜焔の魔剣騎士 EX2+ #2 暴伤: 1バトル中、竜焔状態に移行する度に+20% (最大60%)
    if (title === '竜焔の魔剣騎士' && baseSkill === 'EX2+' && eff.slot === 2 && eff.type === '暴伤') {
      if (castAwakeTransitions != null) {
        value = Math.min(60, Math.max(0, castAwakeTransitions) * 20);
      } else {
        value = 20;
      }
    }
    // - Use-count-gated base skills in timeline mode (exact castSeqNum):
    if (castSeqNum != null && isBaseVariant) {
      if (title === '攻め攻めメイド！' && baseSkill === 'EX2' && eff.slot === 2) {
        value = castSeqNum <= 3 ? 80 : 40;
      } else if (title === '攻め攻めメイド！' && baseSkill === 'EX2+' && eff.slot === 2) {
        value = castSeqNum <= 3 ? 100 : 50;
      } else if ((title === '蒼海の国の元気娘' || title === 'お日様ヴァンプ') && baseSkill === 'EX1' && eff.slot === 1) {
        const effEx1 = castSelfEx1Uses != null ? Math.max(castSeqNum, castSelfEx1Uses) : castSeqNum;
        value = effEx1 >= 3 ? 10 : 8;
      }
    }
    // - OH%-scaled additions missing from single-slot Excel entries (real-game mode):
    if (!damageState.excelLegacyOhCompat) {
      const slotOhVal2 = Number(damageState.slots?.[ciFirst ?? 0]?.overheal ?? 200);
      const effOhPct = partyMeta.healDriveActive ? 200 : Math.max(0, Math.min(200, slotOhVal2));
      // サラン《暴食》 EX2/EX2+ #3 暴伤: 30% + OH% * 0.15% (max 60% at FOH 200%)
      if (title === '甘い幸せの魔将' && baseSkill.startsWith('EX2') && eff.slot === 3) {
        value = Math.round((30 + effOhPct * 0.15) * 100) / 100;
      }
      // ロロット|碧水のミューズ EX2+ #2 加攻: 100% + OH% * 1% (max 300% at FOH 200%)
      if (title === '碧水のミューズ' && baseSkill === 'EX2+' && eff.slot === 2) {
        value = Math.round((100 + effOhPct) * 100) / 100;
      }
    }
    // イクシリオン《色欲》|営みを愛する魔将 EX2/EX2+:
    //  - slot 2 暴伤 requires 異なる攻撃タイプが3種類 (斬撃+打撃+魔法)
    //  - slot 3 加攻 scales by 異なる攻撃タイプの種類の数 (1..3, not hardcoded 5!)
    if (skillObj.name === 'イクシリオン《色欲》' && baseSkill.startsWith('EX2')) {
      if (eff.type === '暴伤' && (partyMeta.distinctAttackTypes || 0) < 3) value = 0;
      if (eff.slot === 3 && eff.type === '加攻') {
        refDefault = partyMeta.distinctAttackTypes || 0;
        if (castDelusionLv != null && castDelusionLv < 1) value = 0;
      }
    }
    // いろは|Magica2026 EX2/EX2+: slot 2 加攻 & slot 3 暴伤 scale by 異なるタイプの味方の数 (distinctProfessions, not hardcoded 5!)
    if (title === 'Magica2026' && skillObj.name === 'いろは' && baseSkill.startsWith('EX2')) {
      if (eff.slot === 2) {
        refDefault = partyMeta.distinctProfessions || 0;
        if (!condition) condition = '炎/人間';
      }
      if (eff.slot === 3) {
        refDefault = partyMeta.distinctProfessions || 0;
      }
    }
    // ヒルディオーネ|カジノスパイラル EX1 slot 2: +2% extra vuln applies to ALL attackers whenever party has >=1 炎 ally (not restricted to 炎 attackers!)
    if (title === 'カジノスパイラル' && baseSkill === 'EX1' && eff.slot === 2) {
      condition = '全/@G炎N1/@ALL';
      if (partyMeta.autoPrereqOn !== false && countMatchingMembers(partyMeta.slots, ['炎'], false) < 1) value = 0;
    }
    // OH/FOH tiered value upgrades (do NOT block base 8% when not OH/FOH!)
    if (!damageState.excelLegacyOhCompat) {
      const ciOh = casterSlots[0];
      const slotOhVal = Number(damageState.slots?.[ciOh ?? 0]?.overheal ?? 200);
      const isFohNow = Boolean(partyMeta.healDriveActive) || slotOhVal >= 200;
      const isOhNow = isFohNow || slotOhVal > 0;
      // せつな|桜花・紫桜忍軍 EX2 & イレーナ|永遠のティアーモ EX2: 8% -> OH 12% -> FOH 16%
      if ((title === '桜花・紫桜忍軍' || title === '永遠のティアーモ') && baseSkill === 'EX2' && eff.slot === 1) {
        value = isFohNow ? 16 : isOhNow ? 12 : 8;
        condition = condition.replace(/\/?@FOH/g, '').replace(/^\/|\/$/g, '') || '全/@ALL';
      }
      // ケイティ|聖域の制圧天使 EX1: 8% -> FOH 10%
      if (title === '聖域の制圧天使' && baseSkill === 'EX1' && eff.slot === 1) {
        value = isFohNow ? 10 : 8;
        condition = condition.replace(/\/?@FOH/g, '').replace(/^\/|\/$/g, '') || '全/@ALL';
      }
      // トリシャ|道士のオトモダチ EX1: 8% -> FOH 9%
      if (title === '道士のオトモダチ' && baseSkill === 'EX1' && eff.slot === 1) {
        value = isFohNow ? 9 : 8;
        condition = condition.replace(/\/?@FOH/g, '').replace(/^\/|\/$/g, '') || '自己';
      }
    }
    // 7× RUSH≥30 EX1 tier upgrades (マハムート, アルモタヘル(ちぃ), ベアトリス, ナターシャ, クーシェン, ラファエロ, ラクシャ(お祭り))
    if (baseSkill === 'EX1' && eff.slot === 1) {
      if (
        ['降誕の聖夜竜', 'きゃぷちゃーみー', '聖庭園の刺客', '斉天大聖', 'カリスマ藝術家', 'お祭り天使の舞台'].includes(title)
      ) {
        value = casterRush >= 30 ? 10 : 8;
      } else if (title === 'ヴァンプキャット') {
        value = casterRush >= 30 ? 50 : 40;
      }
    }
    // スタン中の敵の数 (ウズメイア EX2 #2, ヴィーナス(ちぃ) EX2 #3, 蘭美|白うさぎの純情 EX2 #1/#2)
    if (cal.includes('スタン中の敵の数') || (title === '白うさぎの純情' && baseSkill === 'EX2')) {
      refDefault = Math.max(1, Math.min(5, Number(damageState.enemyCount) || 5));
    }

    // エンジュ「ビーチバスター」EX2 chaos mark (requires >=3 魔族 or 水 unison participants)
    if (title === 'ビーチバスター' && baseSkill.startsWith('EX2') && eff.type === '标记') {
      const qualified = countMatchingMembers(partyMeta.slots, ['魔族', '水'], true);
      refDefault = unionCond(qualified >= 3) ? 1 : 0;
      condition = '魔族/@MK_混沌';
    }

    if ((title === '星を見るもの' || title === 'ノヴァゴッデス') && baseSkill.startsWith('EX2')) {
      if (eff.slot === 3 && !unionCond(countMatchingMembers(partyMeta.slots, ['人間'], true) >= 2)) value = 0;
      const race2 = title === '星を見るもの' ? '魔族' : '神族';
      if (eff.slot === 4 && !unionCond(countMatchingMembers(partyMeta.slots, [race2], true) >= 2)) value = 0;
    }

    if ((title === 'ナギサフォーム' || title === 'さざ波に揺られて') && baseSkill.startsWith('EX2') && text.includes('3体以上ユニゾン')) {
      const tags = title === 'ナギサフォーム' ? ['人間', '雷'] : ['魔族', '闇'];
      if ((eff.slot === 3 || eff.slot === 4) && !unionCond(countMatchingMembers(partyMeta.slots, tags, true) >= 3)) value = 0;
    }

    if (title === '巫女狐の嫁入り' && baseSkill.startsWith('EX2') && eff.slot === 5) {
      if (!unionCond(uniCount >= 3)) value = 0;
    }
    if (title === '渚のボムシェル' && baseSkill.startsWith('EX2') && eff.slot === 3) {
      if (!unionCond(uniCount >= 3)) value = 0;
    }
    if (title === '道士のオトモダチ' && baseSkill.startsWith('EX2') && eff.slot === 2) {
      if (!unionCond(uniCount >= 3)) value = 0;
    }
    if (title === 'サマーエクラエル' && baseSkill.startsWith('EX2') && eff.slot === 2) {
      if (!unionCond(distinctUniMain >= 2)) value = 0;
    }
    if (title === 'カジノスパイラル' && baseSkill === 'EX1' && eff.slot === 3) {
      if (!unionCond(uniCount === 3 || uniCount === 5)) value = 0;
    }
    if (title === 'スイートサマー' && baseSkill === 'EX2' && eff.slot === 1) {
      if (!unionCond(uniCount >= 2)) value = 0;
    }
    if (['バニーサンタ', 'ソードマスター', '星選の大怪盗'].includes(title) && text.includes('ユニゾン') && baseSkill.startsWith('EX2') && eff.slot === 1) {
      refDefault = unionCond(uniCount >= 2) ? uniCount : 0;
    }
    if (title === '最強狙う水着剣士' && baseSkill === 'EX1' && eff.slot === 2) {
      if (!unionCond(countMatchingMembers(partyMeta.slots, ['コラプサー'], true) >= 2)) value = 0;
      condition = '自己';
    }
    if (title === '小さき復讐者' && baseSkill === 'EX1' && eff.slot === 1) {
      value = unionCond(countMatchingMembers(partyMeta.slots, ['コラプサー'], true) >= 2) ? 10 : 8;
    }
    if (title === '星と花の騎士' && baseSkill === 'EX2' && eff.slot === 1) {
      value = unionCond(uniCount >= 3) ? 10 : 8;
    }
    if (text.includes('ユニゾン参加者のATK') && (title === '最後の魔王' || title === '鶴のチアエール')) {
      const targetSlot = title === '最後の魔王' ? 2 : 1;
      if (eff.slot === targetSlot) {
        if (!unionCond(uniCount >= 2)) value = 0;
        condition = uniPositions || '无匹配';
      }
      if (title === '最後の魔王' && eff.slot === 3) {
        value = unionCond(uniCount >= 2) ? 100 : 0;
        condition = uniPositions || '无匹配';
      }
    }

    // マハムート「降誕の聖夜竜」EX2 / EX2+ 帯電:
    // Enhanced variants (`EX2（强化）` / `EX2+（强化）`) assume 帯電 triggers directly without needing static targetNotes;
    // base `EX2` / `EX2+` check targetNotes >= 23.
    if (title === '降誕の聖夜竜' && baseSkill.startsWith('EX2') && eff.slot === 2) {
      if (isBaseVariant) {
        const tNotes = damageState.targetNotes;
        if (!(tNotes != null && tNotes >= 23)) {
          value = 0;
        }
      }
    }

    // リーエン「皇妃に仕える剣」EX2 標的: requires >= 4 Fire allies (including sub-attribute grants)
    if (title === '皇妃に仕える剣' && baseSkill.startsWith('EX2') && eff.type === '标记') {
      if (countMatchingMembers(partyMeta.slots, ['炎'], false) < 4) value = 0;
    }

    // アナ《煌炎》「煌炎の超天使」EX2+ slot 2 暴伤: 融解が付与されている敵の数 × 10%
    if (title === '煌炎の超天使' && baseSkill === 'EX2+' && eff.slot === 2 && eff.type === '暴伤') {
      const ecNow = Math.max(1, Math.min(5, Math.floor(Number(damageState.enemyCount) || 5)));
      if (damageState.castEnemyStatusCounts && damageState.castEnemyStatusCounts.融解 != null) {
        refDefault = Math.max(0, Math.min(ecNow, Number(damageState.castEnemyStatusCounts.融解) || 0));
      } else {
        refDefault = Math.min(ecNow, calcSkillEnemyHitCount('目标+左右1', ecNow));
      }
    }

    // ナターシャ「シーエージェント」EX2 (base): auto-upgrade 40% -> 60% when >= 4 enemies have 帯電 in timeline
    if (title === 'シーエージェント' && isBaseVariant && baseSkill === 'EX2' && eff.slot === 1 && eff.type === '易伤') {
      if (damageState.castEnemyStatusCounts && (damageState.castEnemyStatusCounts.帯電 || 0) >= 4) {
        value = 60;
      }
    }

    if (title === 'きゃぷちゃーみー' && baseSkill.startsWith('EX2') && eff.slot === 2) {
      if (countMatchingMembers(partyMeta.slots, ['守護天使'], false) < 3) value = 0;
    }
    if (title === 'ハニーフロスティ' && baseSkill.startsWith('EX2') && eff.slot === 2) {
      if (countMatchingMembers(partyMeta.slots, ['打撃'], false) < 3) value = 0;
    }
    if (title === 'すこっぷりちぃ' && baseSkill.startsWith('EX2')) {
      const guardCnt = countMatchingMembers(partyMeta.slots, ['守護天使'], false);
      if (eff.slot === 1 && eff.type === '易伤' && guardCnt < 2) value = 0;
      if (eff.slot === 2 && eff.type === '标记' && guardCnt < 5) value = 0;
    }
    if (title === '謹賀の甘酒' && baseSkill.startsWith('EX2') && eff.slot === 1) {
      const ecNow = Math.max(1, Math.min(5, Math.floor(Number(damageState.enemyCount) || 5)));
      if (ecNow < 3) {
        value = 0;
      } else if (damageState.castEnemyStatusCounts) {
        if ((damageState.castEnemyStatusCounts.混乱 || 0) < 3) value = 0;
      }
    }
    if (title === 'でんでん神楽' && baseSkill.startsWith('EX2')) {
      if (eff.slot === 3 && casterRush < 30) value = 0;
      if (eff.slot === 4 && casterRush < 50) value = 0;
    }
    if (title === '瞬影トリックバニー' && baseSkill.startsWith('EX2') && eff.slot === 3) {
      if (casterRush < 30) value = 0;
    }
    if (title === 'フカヒレライダー' && baseSkill === 'EX1' && (eff.slot === 1 || eff.slot === 2)) {
      if (casterRush < 30) value = 0;
    }
    if (title === '蝶妖精の蒼騎士' && baseSkill.startsWith('EX2')) {
      if (eff.slot === 3 && casterRush < 80) value = 0;
      if (eff.slot === 4 && casterRush < 120) value = 0;
    }
    if (title === '爆誕見習いメイド' && baseSkill.startsWith('EX2')) {
      if (eff.slot === 3 && partyMeta.distinctProfessions < 4) value = 0;
      if (eff.slot === 4 && casterRush < 120) value = 0;
    }
    if (isBaseVariant) {
      if ((title === '夏の白き閃光' || title === '禁言の陰陽師') && baseSkill === 'EX2' && eff.slot === 1) {
        value = casterRush >= 100 ? 16 : casterRush >= 50 ? 12 : 8;
      }
      if (title === '豪快フィッシャー' && baseSkill === 'EX2' && eff.slot === 3) {
        value = casterRush >= 100 ? 80 : casterRush >= 50 ? 60 : casterRush >= 30 ? 40 : 0;
      }
    }
  }

  if (skillObj.cardKey === NEW_YEAR_PATER || skillObj.cardKey === NEW_YEAR_KOUREI) {
    const caster = partyMeta.slots[casterSlots[0]];
    value = newYearEffectValue(skillObj, eff, damageState.castInkLv ?? 0,
      damageState.castRenki ?? caster?.swordDance?.renki ?? 0);
  }

  // Star-level Unique Ability effect value scaling (DB baseline = ★5; ★3/★4 subtract deltaFrom5)
  if (!damageState.excelLegacyOhCompat && !skillObj.isSister && value > 0 && casterSlots.length > 0) {
    const casterSlot = partyMeta.slots[casterSlots[0]];
    const ua = casterSlot?.starAbility;
    if (ua && ua.skillEffectDeltas && ua.skillEffectDeltas.length > 0) {
      for (const d of ua.skillEffectDeltas) {
        if (!d.deltaFrom5) continue;
        if (!d.skills.includes(skillObj.skill) && !d.skills.includes(baseSkill)) continue;
        if (d.slots && !d.slots.includes(eff.slot)) continue;
        if (d.types && !d.types.includes(eff.type)) continue;
        value = Math.max(0, Math.round((value + d.deltaFrom5) * 1000) / 1000);
      }
    }
  }

  return { value, refDefault, condition, casterRush };
}

// Dynamic skill rate check for base variants with automatic strengthened triggers
function evaluateDynamicSkillRate(skillObj, partyMeta, damageState, dbIndex) {
  let rate = skillObj.rate;
  const title = skillObj.title;
  const baseSkill = skillObj.skill.split('（')[0];

  // Check caster RUSH, active, charge, stun & timeline cast context
  let casterRush = 101;
  let casterActive = false;
  let casterSlotIdx = -1;
  for (const s of partyMeta.slots) {
    if (s.validCard && s.char === skillObj.name && s.face === skillObj.title) {
      if (casterSlotIdx < 0) casterSlotIdx = s.index;
      if (s.isUnisonParticipant) casterActive = true;
      const r = damageState.slots[s.index]?.rush;
      if (Number.isInteger(r) && r >= 0) {
        casterRush = r;
        break;
      }
    }
  }
  const casterCharged =
    casterSlotIdx >= 0 &&
    (damageState.isTimelineMode
      ? Boolean(partyMeta.slots[casterSlotIdx]?.timelineAction?.wasCharged)
      : damageState.slots?.[casterSlotIdx]?.charge === '有' || Boolean(partyMeta.slots[casterSlotIdx]?.timelineAction?.wasCharged));
  const casterStunOn = casterSlotIdx >= 0 && damageState.slots?.[casterSlotIdx]?.stun === '是';
  const casterOhVal = Number(damageState.slots?.[casterSlotIdx >= 0 ? casterSlotIdx : 0]?.overheal ?? 200);
  const fohNow = Boolean(partyMeta.healDriveActive) || casterOhVal >= 200;

  if (skillObj.cardKey === NEW_YEAR_PATER && baseSkill.startsWith('EX2') && damageState.castInkLv >= 60) {
    return baseSkill === 'EX2+' ? 4200 : 3000;
  }
  if (skillObj.cardKey === NEW_YEAR_KOUREI && baseSkill === 'EX2+') {
    return clampBattleLevel(damageState.castRenki) * 60;
  }
  if (title === '爆誕見習いメイド' && baseSkill === 'EX2') {
    return casterRush >= 80 ? rate : 0;
  }

  if (skillObj.skill === baseSkill) {
    const stronger = dbIndex.skillByKey.get(`${skillObj.key}（强化）`);
    if (stronger && stronger.rate !== rate) {
      const clauses = (skillObj.fullText || '').split('/');
      const first = clauses.find((cl) => cl.includes('ダメージ')) || clauses[0] || '';
      const mRush = first.match(/ラッシュ(\d+)以上/);
      const mUni = first.match(/自身を含む(?:味方)?(\d+)体以上ユニゾン/);
      const mExGauge = first.match(/EXゲージが(\d+)以上の状態で使用した時/);
      const mEx1Min = first.match(/自身のEXスキル1の使用が(\d+)回目以降の時/);
      const mEx2Max = first.match(/自身のEXスキル2の使用が(\d+)回目以下の時/);
      const mSubAttr = first.match(/サブ属性が付与されている味方が(\d+)体以上の時/);
      let triggered = false;
      if (mRush) triggered = casterRush >= Number(mRush[1]);
      else if (mUni) triggered = casterActive && partyMeta.unisonCount >= Number(mUni[1]);
      else if (mExGauge && damageState.castExBefore != null) triggered = Number(damageState.castExBefore) >= Number(mExGauge[1]);
      else if (mEx1Min && damageState.castSelfEx1Uses != null) triggered = Number(damageState.castSelfEx1Uses) >= Number(mEx1Min[1]);
      else if (mEx2Max && damageState.castSelfEx2Uses != null) triggered = Number(damageState.castSelfEx2Uses) <= Number(mEx2Max[1]);
      else if (mSubAttr) triggered = partyMeta.slots.filter((sl) => sl.validCard && Boolean(sl.effectiveSubAttr)).length >= Number(mSubAttr[1]);
      else if (first.includes('チャージ状態の時') && damageState.isTimelineMode) triggered = casterCharged;
      else if (first.includes('フルオーバーヒール状態') && damageState.isTimelineMode) triggered = fohNow;
      else if (first.includes('スタン状態の相手の場合') && damageState.isTimelineMode) triggered = casterStunOn;
      else if (title === 'サマーエクラエル') triggered = casterActive && partyMeta.unisonDistinctMainAttrs >= 3;
      else if (title === 'スイートサマー') triggered = casterActive && partyMeta.unisonCount >= 3;
      else if ((title === '瞬影トリックバニー' || title === 'でんでん神楽') && (skillObj.fullText || '').includes('100以上')) {
        triggered = casterRush >= 100;
      } else if (title === '営みを愛する魔将' && damageState.castDelusionLv != null) {
        triggered = Number(damageState.castDelusionLv) >= 7;
      } else if (title === '野望を抱く魔将' && damageState.castCravingLv != null) {
        triggered = Number(damageState.castCravingLv) >= 7;
      } else if (title === '祝祭のフィクサー' && baseSkill === 'EX2+' && damageState.castBellLv != null) {
        triggered = Number(damageState.castBellLv) >= 15;
      } else if (title === '謹賀の甘酒' && baseSkill === 'EX2' && damageState.castEnemyStatusCounts) {
        triggered = Number(damageState.castEnemyStatusCounts.混乱 || 0) >= 1;
      }
      if (triggered) rate = stronger.rate;
    }
  }
  // Star-level Unique Ability rate scaling (e.g. ヴィーナス|招福の明星 EX2: ★3=300%, ★4=400%, ★5=500%)
  if (!damageState.excelLegacyOhCompat && !skillObj.isSister && rate > 0 && casterSlotIdx >= 0) {
    const ua = partyMeta.slots[casterSlotIdx]?.starAbility;
    if (ua && ua.skillRateDeltas && ua.skillRateDeltas.length > 0) {
      for (const d of ua.skillRateDeltas) {
        if (!d.deltaFrom5) continue;
        if (d.skills.includes(skillObj.skill) || d.skills.includes(baseSkill)) {
          rate = Math.max(0, Math.round((rate + d.deltaFrom5) * 1000) / 1000);
        }
      }
    }
  }
  return rate;
}

/**
 * Resolve a skill's base attack hits adjusted for caster star-level Unique Ability
 * (e.g. リーリア《彩愛》|青春レインボー EX2: ★3=8 hits, ★4=9 hits, ★5=10 hits).
 */
export function resolveEffectiveBaseHits(skillObj, casterSlot = null) {
  if (!skillObj) return 0;
  let hits = Number(skillObj.hits) || 0;
  if (hits <= 0 || skillObj.isSister) return hits;
  const ua = casterSlot?.starAbility || (casterSlot?.cardKey && casterSlot?.tier ? resolveCardStarAbility(casterSlot.cardKey, casterSlot.tier) : null);
  if (ua && ua.skillHitsDeltas && ua.skillHitsDeltas.length > 0) {
    const baseSkill = String(skillObj.skill || '').split('（')[0];
    for (const d of ua.skillHitsDeltas) {
      if (!d.deltaFrom5) continue;
      if (d.skills.includes(skillObj.skill) || d.skills.includes(baseSkill)) {
        hits = Math.max(1, hits + d.deltaFrom5);
      }
    }
  }
  return hits;
}

// Helper: verify a skill's raw text actually grants a sub-attribute (blocks data-level false positives on skills that merely require an existing sub-attribute)
export function skillHasExplicitSubAttrGrant(skillObj) {
  const txt = String(skillObj?.fullText || '');
  return /サブ属性[」」]?を付与|サブ属性[」」]?に付与|メイン属性と同じ「サブ属性」|コピーし/.test(txt);
}

// Compute automatic extra attack hits from skill text when user leaves manual `extraHits` blank:
// covers Charged (+2 hits: 聖沙|サマーエクラエル EX1 / 聖沙|嵐を翔る射手 EX1),
// Overheal (+2 hits: ヘレナ|輝きは白波 EX1 / イングリット EX1 / レイラ EX1),
// and 3rd+ EX1 cast (+2/+3 hits: サラン / サチ / トリシャ / アルモタヘル / リィベル / チナ / いろは / グレイス EX1).
export function resolveAutoExtraHits(skillObj, ctx = {}) {
  if (!skillObj) return 0;
  // サーシャ|雨のち新春晴れ: live 新春晴餅 count (0..10) overrides static extraHitsDefault=10 in timeline mode
  if (skillObj.title === '雨のち新春晴れ' && ctx.sashaMochi != null) {
    return Math.max(0, Math.min(10, Number(ctx.sashaMochi) || 0));
  }
  // ラクシャ|円環の守護天使 EX1: 輪廻LV1 -> +2 hits, 輪廻LV2+ -> +5 hits
  if (skillObj.title === '円環の守護天使' && String(skillObj.skill || '').startsWith('EX1') && ctx.reincarnationLv != null) {
    const lv = Math.max(0, Number(ctx.reincarnationLv) || 0);
    return lv >= 2 ? 5 : lv >= 1 ? 2 : 0;
  }
  // リーナ|ズタズタシスター base EX2: チャージ状態の時 300%×8 -> 330%×10 (+2 hits & +2 RUSH!)
  if (skillObj.title === 'ズタズタシスター' && skillObj.skill === 'EX2' && ctx.wasCharged) {
    return (skillObj.extraHitsDefault || 0) + 2;
  }
  let extra = skillObj.extraHitsDefault || 0;
  const first = String(skillObj.fullText || '').split('/')[0];
  if (!first.includes('攻撃回数')) return extra;

  const mCharge = first.match(/(?:自身が)?チャージ状態の時[、，\s]*攻撃回数(\d+)回増加/);
  if (mCharge && ctx.wasCharged) {
    extra += Number(mCharge[1]) || 0;
  }
  const mOh = first.match(/オーバーヒール状態(?:[（(][^）)]*[）)])?の時[、，\s]*攻撃回数(\d+)回増加/);
  if (mOh && (ctx.overheal > 0 || ctx.healDriveActive)) {
    extra += Number(mOh[1]) || 0;
  }
  const mEx1 = first.match(/自身のEXスキル1の使用が(\d+)回目以降の時[、，\s]*攻撃回数(\d+)回増加/);
  if (mEx1 && ctx.castSelfEx1Uses != null && Number(ctx.castSelfEx1Uses) >= Number(mEx1[1])) {
    extra += Number(mEx1[2]) || 0;
  }
  const mEnemyStHits = first.match(/([^/。\n（(]+?)が付与されている敵が(\d+)体以上の時[、，\s]*攻撃回数(\d+)回増加/);
  if (mEnemyStHits && ctx.enemyStatusCounts) {
    const desc = mEnemyStHits[1];
    let statusKey = null;
    if (desc.includes('百合の蕾') || desc.includes('百合の花')) statusKey = '百合';
    else if (desc.includes('萎縮')) statusKey = '萎縮';
    else if (desc.includes('混乱')) statusKey = '混乱';
    if (statusKey && Number(ctx.enemyStatusCounts[statusKey] || 0) >= Number(mEnemyStHits[2])) {
      extra += Number(mEnemyStHits[3]) || 0;
    }
  }
  return extra;
}

/**
 * Full damage calculation entry point (native v2.1.5+ engine)
 * @param {object} dbIndex - built via buildDbIndex(database)
 * @param {object} state - full app state { teams, activeTeamIndex, damage, skillRecords, skillSpecial }
 */
export function evaluateDamage(dbIndex, state) {
  const team = state.teams[state.activeTeamIndex] || state.teams[0];
  const { enemyCountGlobal, defaultTargetNum, targetGlobalNum, targetClampedFrom, enemyNotes, targetNotes } =
    resolveEnemyTargets(state.damage, { override: state.damage.sourceMode === 'timeline' ? null : state.damage.syncedTarget });
  const dmg = { ...state.damage, targetNotes };
  const sp = state.skillSpecial || {};
  const records = state.skillRecords || [];

  // 1. Resolve 5 party member identities & basic metadata
  const slots = [];
  for (let i = 0; i < 5; i++) {
    const m = team.members[i] || {};
    const ds = dmg.slots[i] || {};
    const charName = m.char || '';
    const faceName = m.face || '';
    const cardKey = charName && faceName ? `${charName}|${faceName}` : '';
    const card = cardKey ? dbIndex.cardByKey.get(cardKey) : null;
    const validCard = Boolean(card && !card.isSister);

    const acting = ds.acting !== '否';
    const rawSkill = cardKey === NEW_YEAR_KOUREI && ds.swordDance === true && ds.skill === 'EX2' ? 'EX2+' : ds.skill || '';
    const isNormalOnly = !acting || rawSkill === '仅普攻' || rawSkill === '';
    const activeSkillKey = !isNormalOnly && validCard ? `${cardKey}|${rawSkill}` : '';
    const activeSkill = activeSkillKey ? dbIndex.skillByKey.get(activeSkillKey) : null;
    const invalidSkill = Boolean(!isNormalOnly && validCard && rawSkill && !activeSkill);

    const [race1, race2] = splitRace(validCard ? card.race : '无');
    const [bel1, bel2] = splitBelonging(validCard ? card.belonging : '无');

    slots.push({
      index: i,
      position: Number(ds.position) || i + 1,
      char: charName,
      face: faceName,
      cardKey,
      card,
      validCard,
      acting,
      isUnisonParticipant: acting && validCard,
      rawSkill,
      activeSkill,
      invalidSkill,
      baseAtk: Number(m.atk) || 0,
      hp: Number(m.hp) || 0,
      attribute: validCard ? card.attribute : '无',
      race: validCard ? card.race : '无',
      race1,
      race2,
      profession: validCard ? card.profession : '无',
      attackType: validCard ? card.attackType : '无',
      belonging: validCard ? card.belonging : '无',
      bel1,
      bel2,
      autoGod: validCard ? Boolean(card.autoGod) : false,
      effectiveGod: false,
      effectiveSubAttr: '',
      hasSubAttr: false,
    });
  }

  // 2. Resolve effective God attribute & Sub-attribute (auto from card/all 15 granting skills + manual override)
  const manualGod = sp.godManual || ['', '', '', '', ''];
  const manualSub = sp.subAttrManual || ['', '', '', '', ''];
  const autoPrereqOn = sp.autoPrereq !== '否';

  for (const s of slots) {
    const mg = String(manualGod[s.index] || '').trim();
    s.manualGod = mg;
    if (mg === '神') s.effectiveGod = true;
    else if (mg === '无' || mg === '否') s.effectiveGod = false;
    else s.effectiveGod = s.validCard && s.autoGod;
  }

  // Auto-resolve ALL 15 sub-attribute granting skills (self, left-1 copy, lane, profession, belonging, same-main-attr)
  const autoSubBySlot = ['', '', '', '', ''];
  for (const rec of records) {
    const uses = rec.uses === '' || rec.uses == null ? 1 : Number(rec.uses);
    if (!rec.char || !rec.face || !rec.skill || !(uses > 0)) continue;
    const sk = dbIndex.skillByKey.get(`${rec.char}|${rec.face}|${rec.skill}`);
    if (!sk) continue;
    const casterIdx = slots.findIndex((s) => s.validCard && s.char === rec.char && s.face === rec.face);
    if (casterIdx < 0) continue;
    const grants = parseSubAttrGrants(sk);
    if (grants.length > 0) {
      const targets = resolveSubAttrGrantTargets(grants, casterIdx, slots, autoPrereqOn);
      for (const t of targets) {
        if (t.slotIdx >= 0 && t.slotIdx < 5 && ATTRIBUTES.includes(t.attr)) {
          autoSubBySlot[t.slotIdx] = t.attr;
        }
      }
    } else if (sk.subAttrSelf && ATTRIBUTES.includes(sk.subAttrSelf) && skillHasExplicitSubAttrGrant(sk)) {
      autoSubBySlot[casterIdx] = sk.subAttrSelf;
    }
  }
  for (const s of slots) {
    const ms = String(manualSub[s.index] || '').trim();
    s.manualSubAttr = ATTRIBUTES.includes(ms) ? ms : '';
    s.effectiveSubAttr = s.manualSubAttr || autoSubBySlot[s.index] || '';
    s.hasSubAttr = Boolean(s.effectiveSubAttr && ATTRIBUTES.includes(s.effectiveSubAttr));
  }

  // 2B. Compute distinct main attributes & same-main-attribute counts before resolving Sister formation 基礎ATK%
  const mainAttrCountMap = new Map();
  for (const s of slots) {
    if (s.validCard && ATTRIBUTES.includes(s.attribute)) {
      mainAttrCountMap.set(s.attribute, (mainAttrCountMap.get(s.attribute) || 0) + 1);
    }
  }
  const actualMainAttrCount = mainAttrCountMap.size;
  const maxSameMainAttrCount = mainAttrCountMap.size > 0 ? Math.max(...mainAttrCountMap.values()) : 0;
  const hasManualMainAttr =
    sp.attrCountManual !== '' && sp.attrCountManual != null && Number.isFinite(Number(sp.attrCountManual));
  const autoMainAttrCount = actualMainAttrCount === 0 ? 5 : actualMainAttrCount;
  const effectiveMainAttrCount = hasManualMainAttr ? Number(sp.attrCountManual) : autoMainAttrCount;
  const sisterBaseMainAttrCount = hasManualMainAttr ? Number(sp.attrCountManual) : actualMainAttrCount;

  // 2C. Resolve equipped Sisters' formation 基礎ATK% and each slot's accessory enchantments
  const equippedSisters = [team.sister1, team.sister2]
    .filter(Boolean)
    .map((nm) => dbIndex.sisterByName.get(nm))
    .filter(Boolean);

  for (let i = 0; i < 5; i++) {
    const s = slots[i];
    const m = team.members[i] || {};
    const ds = dmg.slots[i] || {};
    const sisAtkInfo = s.validCard
      ? evalSisterBaseAtkForSlot(equippedSisters, s, slots, { effectiveMainAttrCount: sisterBaseMainAttrCount })
      : { totalPct: 0, breakdown: [] };
    s.sisterBaseAtkPct = sisAtkInfo.totalPct;
    s.sisterBaseAtkBreakdown = sisAtkInfo.breakdown;

    const ench = resolveMemberEnchants(m, ds, state.exLoop?.members?.[i]);
    s.enchants = ench;
    s.enchantAtkPct = ench.atkPct;
    s.enchantHpPct = ench.hpPct;
    s.enchantExInit = ench.exInit;
    s.enchantNormalRush = ench.normalRushBonus > 0;
    s.effectiveOverEnchant = ench.overType;
    s.effectiveOverEnchantVal = ench.overVal;

    const eqInfo = resolveMemberEquipment(s.card, m, state.exLoop?.members?.[i], team);
    s.equipInfo = eqInfo;

    // Always attach tier / effective star / star-level Unique Ability regardless of customStats
    const slotTier = m.tier || state.exLoop?.members?.[i]?.tier || 'C3';
    s.tier = slotTier;
    s.star = getEffectiveStar(slotTier);
    s.starAbility = s.validCard ? resolveCardStarAbility(s.cardKey, slotTier) : null;
    if (s.validCard && s.cardKey === NEW_YEAR_KOUREI) {
      const active = ds.swordDance === true || s.activeSkill?.skill === 'EX2+';
      const renki = clampBattleLevel(ds.renki, newYearStartLevel(s.cardKey, slotTier) + (active ? 30 : 0));
      s.swordDance = swordDanceStats(renki, active);
    }

    // When team uses autoBaseStats (and slot does not opt into direct custom final stats),
    // compute pre-battle ATK/HP from tier + Sister 基礎ATK% + normal/over enchant ATK/HP% + equip (Weapon+Armor+Wiki Accessory).
    // Otherwise use direct custom final m.atk & m.hp as-is with NO extra calculations!
    s.usingCustomStats = !team.autoBaseStats || Boolean(m.customStats);
    if (!s.usingCustomStats && s.validCard) {
      const pre = computePreBattleStats(s.card, slotTier, {
        sisterBaseAtkPct: s.sisterBaseAtkPct,
        enchantAtkPct: s.enchantAtkPct,
        enchantHpPct: s.enchantHpPct,
        equipAtk: eqInfo.equipAtk,
        equipHp: eqInfo.equipHp,
      });
      s.baseAtk = pre.atk;
      s.hp = pre.hp;
      s.autoComputedStats = pre;
    }
  }

  // 3. Party aggregate counters (attribute counts, professions, sub-attr count, unison count)

  // Attribute count bonuses: from skill records + active skills + accessories
  let attrCountFromSkills = 0;
  const countedSkillKeys = new Set();
  for (const rec of records) {
    const uses = rec.uses === '' || rec.uses == null ? 1 : Number(rec.uses);
    if (!rec.char || !rec.face || !rec.skill || !(uses > 0)) continue;
    const skKey = `${rec.char}|${rec.face}|${rec.skill}`;
    const sk = dbIndex.skillByKey.get(skKey);
    if (!sk) continue;
    countedSkillKeys.add(skKey);
    for (const ef of sk.effects) {
      if (ef.type === '属性计数') attrCountFromSkills += ef.value;
    }
  }
  const seenActiveAttrCnt = new Set();
  let attrCountFromActive = 0;
  for (const s of slots) {
    if (s.activeSkill && s.activeSkill.attrCountValue > 0) {
      if (!countedSkillKeys.has(s.activeSkill.key) && !seenActiveAttrCnt.has(s.activeSkill.key)) {
        seenActiveAttrCnt.add(s.activeSkill.key);
        attrCountFromActive += s.activeSkill.attrCountValue;
      }
    }
  }
  const accAttrInfo = countAccessoryAttrBonus(slots);
  const attrCountFromAcc = accAttrInfo.count;
  const skillAttrAddAllowed = !autoPrereqOn || effectiveMainAttrCount >= 3;
  // Wiki-verified rule: distinct attributes (異なる属性の数) includes union of main attrs + effective sub-attrs!
  const unionAttrSet = new Set();
  for (const s of slots) {
    if (!s.validCard) continue;
    if (ATTRIBUTES.includes(s.attribute)) unionAttrSet.add(s.attribute);
    if (s.hasSubAttr && ATTRIBUTES.includes(s.effectiveSubAttr)) unionAttrSet.add(s.effectiveSubAttr);
  }
  const subAttrAddedCount = hasManualMainAttr ? 0 : Math.max(0, unionAttrSet.size - actualMainAttrCount);
  const baseDistinctAttrCount = hasManualMainAttr
    ? Number(sp.attrCountManual)
    : actualMainAttrCount === 0
    ? 5
    : unionAttrSet.size;
  const effectiveSkillAttrBonus = skillAttrAddAllowed ? attrCountFromSkills + attrCountFromActive : 0;
  const totalAttrCount = Math.min(6, baseDistinctAttrCount + effectiveSkillAttrBonus + attrCountFromAcc);

  const subAttrCount = slots.filter((s) => s.hasSubAttr).length;
  const unisonCount = slots.filter((s) => s.isUnisonParticipant).length;
  const unisonMainAttrs = new Set(
    slots.filter((s) => s.isUnisonParticipant && ATTRIBUTES.includes(s.attribute)).map((s) => s.attribute)
  );
  const distinctProfessions = new Set(slots.filter((s) => s.validCard && s.profession !== '无').map((s) => s.profession)).size;
  const distinctAttackTypes = new Set(slots.filter((s) => s.validCard && s.attackType && s.attackType !== '无').map((s) => s.attackType)).size;

  const pater = slots.find((s) => s.validCard && s.cardKey === NEW_YEAR_PATER);
  const recordUses = (rec) => {
    const n = rec.uses === '' || rec.uses == null ? 1 : Number(rec.uses);
    return Number.isInteger(n) && n >= 0 ? n : 0;
  };
  // Only one valid 焔界 row can supply the zone. A later empty/expired row
  // must neither hide a valid deployment nor cancel an active 墨染.
  let flameIndex = -1;
  records.forEach((r, i) => {
    if (!isFlameRecord(r) || !recordUses(r)) return;
    const { cap, val, ref } = r.overrides?.[1] || {};
    if (cap != null && cap !== '' && Number.isFinite(Number(cap)) && Number(cap) < 1) return;
    if (val != null && val !== '' && Number(val) <= 0) return;
    if (ref != null && ref !== '' && !(Number(ref) > 0)) return;
    flameIndex = i;
  });
  const inkCandidate = manualInkZone(pater, dmg.slots[pater?.index]);
  const zoneConflict = Boolean(inkCandidate && flameIndex >= 0);
  const flameOwner = slots.find((s) => s.validCard && s.cardKey === FLAME_KOUREI);
  const flameZone = flameIndex >= 0 && !(zoneConflict && dmg.zonePriority === 'ink')
    ? { ownerIdx: flameOwner?.index ?? -1, recordIndex: flameIndex }
    : null;
  const inkZone = flameZone ? null : inkCandidate;
  const flameCount = flameZone ? newYearTarget(dmg.slots[flameOwner?.index], enemyCountGlobal) : 0;
  const inkTarget = pater ? newYearTarget(dmg.slots[pater.index], targetGlobalNum) : null;
  const syncedInk = syncedInkMoments(inkZone, slots, dmg.slots[pater?.index], inkTarget);
  const unisonInkZone = syncedInk?.unison ?? inkZone;
  const lilyCaster = slots.find((s) => {
    if (!s.acting || s.cardKey !== 'ラファエロ|カリスマ藝術家' || !s.activeSkill?.skill.startsWith('EX2')) return false;
    const meta = dmg.slots[s.index].syncedLily;
    return meta?.skill === s.activeSkill.skill && Array.isArray(meta.lanes) && meta.lanes.length <= 5 &&
      meta.lanes.every((v) => Number.isInteger(v) && v >= 1 && v <= 5) && Array.isArray(meta.beforeSlots);
  });
  const syncedLily = lilyCaster ? dmg.slots[lilyCaster.index].syncedLily : null;
  const lilyWeak = syncedLily ? lilyWeakEnemies(syncedLily.skill, syncedLily.lanes, enemyNotes,
    newYearTarget(dmg.slots[lilyCaster.index], enemyCountGlobal)) : [];
  dmg.castInkLv = inkZone?.lv ?? 0;
  const weakTarget = pater && distinctProfessions >= 4 && (
    pater.activeSkill?.skill === 'EX2+' ||
    records.some((r) => r.char === pater.char && r.face === pater.face && r.skill === 'EX2+' &&
      r._syncSource !== 'exloop' && recordUses(r) > 0)
  ) ? newYearTarget(dmg.slots[pater.index], targetGlobalNum) : 0;

  // 4. Heal Drive calculation (automatic when アナ「賀正ウェルカム」in team + 賀正状態 registered)
  // Wiki & Excel verified: HEAL-type recovery EX converts full-overheal excess heal% × 1.5 into team ATK% (25CT)
  const hasNewYearAna = slots.some((s) => s.validCard && s.char === 'アナ' && s.face === '賀正ウェルカム');
  const hasNewYearState = records.some(
    (r) =>
      r.char === 'アナ' &&
      r.face === '賀正ウェルカム' &&
      r.skill === '賀正状態' &&
      (r.uses === '' || r.uses == null || Number(r.uses) > 0)
  );
  const healDriveOn = hasNewYearAna && hasNewYearState;
  const healCapPerSkill =
    sp.healDriveCap !== '' && sp.healDriveCap != null && Number.isFinite(Number(sp.healDriveCap))
      ? Math.max(0, Number(sp.healDriveCap))
      : 25;

  let healDriveTotalHeal = 0;
  let healDriveTotalLayers = 0;
  const healUsedBySkill = new Map();
  if (hasNewYearAna) {
    for (const rec of records) {
      if (!rec.char || !rec.face || !rec.skill) continue;
      // 25CT ATK layers can outlast 賀正状態, and a mixed skill's own ATK
      // buff may remain after its Heal Drive layers have expired. Manual
      // edits clear _syncSource, restoring the ordinary state + uses rule.
      const syncedLayers = rec._syncSource === 'exloop' ? rec._syncMeta?.healDriveUses : null;
      const hasSyncedLayers = Number.isInteger(syncedLayers) && syncedLayers >= 0;
      if (hasSyncedLayers ? syncedLayers === 0 : !healDriveOn) continue;
      const casterSlot = slots.find((s) => s.validCard && s.char === rec.char && s.face === rec.face);
      if (!casterSlot || casterSlot.profession !== 'ヒール') continue;
      const skKey = `${rec.char}|${rec.face}|${rec.skill}`;
      const sk = dbIndex.skillByKey.get(skKey);
      const healSpec = resolveSkillHealSpec(sk);
      if (!healSpec) continue;
      const uses = rec.uses === '' || rec.uses == null ? 1 : Math.max(0, Number(rec.uses) || 0);
      if (uses <= 0) continue;
      const prior = healUsedBySkill.get(skKey) || 0;
      const layers = Math.min(uses, hasSyncedLayers ? syncedLayers : uses, Math.max(0, healCapPerSkill - prior));
      healUsedBySkill.set(skKey, prior + layers);
      if (layers <= 0) continue;
      const perCastHeal = calcPerCastHealPct(healSpec, slots, totalAttrCount);
      if (perCastHeal <= 0) continue;
      healDriveTotalHeal += perCastHeal * layers;
      healDriveTotalLayers += layers;
    }
  }
  const healDriveAtk = Math.round(healDriveTotalHeal * 1.5 * 100) / 100;

  // メルエル《極光》 天啓LV default 10 (unless manually overridden via 天啓LV* record — uses=0 explicitly forces LV0 — or legacy v2.1.5 Excel Oracle mode)
  const meruelSlot = slots.find((s) => s.validCard && s.char === 'メルエル《極光》' && s.face === 'サーヴァントノヴァ');
  let manualEnlightenmentLv = null;
  for (const rec of records) {
    if (rec.char === 'メルエル《極光》' && rec.face === 'サーヴァントノヴァ') {
      const mEnl = String(rec.skill || '').match(/^天啓LV(\d+)$/);
      if (mEnl) {
        const u = rec.uses === '' || rec.uses == null ? 1 : Number(rec.uses);
        if (u > 0) {
          manualEnlightenmentLv = Math.max(manualEnlightenmentLv ?? 0, Number(mEnl[1]));
        } else if (u === 0 && manualEnlightenmentLv == null) {
          manualEnlightenmentLv = 0;
        }
      }
    }
  }
  const enlightenmentLv =
    manualEnlightenmentLv != null
      ? manualEnlightenmentLv
      : !dmg.excelLegacyOhCompat && meruelSlot
      ? 10
      : 0;

  const partyMeta = {
    slots,
    autoMainAttrCount,
    actualMainAttrCount,
    effectiveMainAttrCount,
    sisterBaseMainAttrCount,
    maxSameMainAttrCount,
    autoPrereqOn,
    baseDistinctAttrCount,
    subAttrAddedCount,
    attrCountFromAcc,
    accAttrCards: accAttrInfo.cards,
    attrCountFromSkills: effectiveSkillAttrBonus,
    totalAttrCount,
    subAttrCount,
    unisonCount,
    unisonDistinctMainAttrs: unisonMainAttrs.size,
    distinctProfessions,
    distinctAttackTypes,
    distinctMainAttrs: effectiveMainAttrCount,
    healDriveActive: healDriveOn,
    enlightenmentLv,
  };

  // 5. Expand all registered skill records + auto-applied Sister formation (チームスキル) buffs into flat effect instances
  const expandedEffects = [];
  const evaluatedRecords = [];
  const autoSisterEffects = [];

  const autoSisterPassiveOn = dmg.autoSisterPassive !== false;
  const manuallyRegisteredSisterTeamSkills = new Set();
  const sisterActiveManualUses = {};
  for (const rec of records) {
    const u = rec.uses === '' || rec.uses == null ? 1 : Number(rec.uses);
    if (rec.char === 'シスター' && rec.face && u > 0) {
      if (rec.skill === 'チームスキル') {
        manuallyRegisteredSisterTeamSkills.add(rec.face);
      } else if (rec.skill === 'アクティブ' && Number.isInteger(u)) {
        sisterActiveManualUses[rec.face] = (sisterActiveManualUses[rec.face] || 0) + u;
      }
    }
  }

  const expandOneSkillRecord = (rec, ri, targetSummaryArr, isAutoSister = false) => {
    const recSummary = { index: ri, valid: false, isAutoSister, char: rec.char, face: rec.face, skill: rec.skill, slots: [] };
    targetSummaryArr.push(recSummary);

    if (!rec.char || !rec.face || !rec.skill) return;
    const skKey = `${rec.char}|${rec.face}|${rec.skill}`;
    let sk = dbIndex.skillByKey.get(skKey);
    if (!sk && rec.char === 'ヴィーナス' && rec.face === '祝祭のフィクサー' && rec.skill === '祝祭礼物') {
      const targetCond =
        rec._syncMeta && rec._syncMeta.slotIdx != null
          ? `槽${rec._syncMeta.slotIdx + 1}(${rec._syncMeta.char || ''})`
          : '全队';
      sk = {
        key: skKey,
        name: rec.char,
        title: rec.face,
        skill: '祝祭礼物',
        isSister: false,
        range: '我方单体',
        fullText: '祝祭状態 TL3礼物接触：ATK+100%（20CT）',
        effects: [
          {
            slot: 1,
            type: '加攻',
            value: 100,
            caliber: '单个',
            refDefault: 1,
            cap: 0,
            condition: targetCond,
            durationCt: 20,
          },
        ],
      };
    }
    if (!sk) return;

    // Validate uses: non-negative integer; blank defaults to 1
    const uses = recordUses(rec);
    recSummary.valid = true;

    const casterSlotIndices = slots
      .filter((s) => s.validCard && s.char === rec.char && s.face === rec.face)
      .map((s) => s.index);

    // Validate structured sync metadata bindings against current party slots (handles bracketed names, slot swaps & member replacements)
    const syncMeta = rec._syncMeta && typeof rec._syncMeta === 'object' ? rec._syncMeta : null;
    let structuredFestiveTarget = null; // null = not applicable, -1 = invalidated, 0..4 = valid slotIdx
    if (rec.char === 'ヴィーナス' && rec.face === '祝祭のフィクサー' && rec.skill === '祝祭礼物' && syncMeta?.kind === 'festive_present') {
      const idx = Number(syncMeta.slotIdx);
      const curSlot = Number.isInteger(idx) && idx >= 0 && idx < 5 ? slots[idx] : null;
      const matchesCard = Boolean(
        !syncMeta.invalidated &&
          curSlot?.validCard &&
          (!syncMeta.char || curSlot.char === syncMeta.char) &&
          (!syncMeta.face || curSlot.face === syncMeta.face)
      );
      if (matchesCard) {
        structuredFestiveTarget = idx;
      } else {
        structuredFestiveTarget = -1;
        recSummary.invalidated = true;
        recSummary.invalidReason =
          syncMeta.invalidReason ||
          (curSlot?.validCard
            ? `槽${idx + 1}已更换为 ${curSlot.char}，原受礼人 ${syncMeta.char || ''} 已离队，请重新同步`
            : `原受礼人 ${syncMeta.char || ''} 已离队，请重新同步`);
      }
    }

    let structuredSisterTargetSet = null; // null = not applicable, Set<number> = valid target slot indices
    if (rec.char === 'シスター' && rec.skill === 'アクティブ' && syncMeta?.kind === 'sister_target_slots' && Array.isArray(syncMeta.targets)) {
      structuredSisterTargetSet = new Set();
      if (!syncMeta.invalidated) {
        for (const t of syncMeta.targets) {
          if (!t || t.invalidated) continue;
          const idx = Number(t.slotIdx);
          const curSlot = Number.isInteger(idx) && idx >= 0 && idx < 5 ? slots[idx] : null;
          if (curSlot?.validCard && (!t.char || curSlot.char === t.char) && (!t.face || curSlot.face === t.face)) {
            structuredSisterTargetSet.add(idx);
          }
        }
      }
      if (structuredSisterTargetSet.size === 0) {
        recSummary.invalidated = true;
        recSummary.invalidReason = syncMeta.invalidReason || '原同步定向目标均已离队或变更，请重新同步';
      }
    }

    const syncedEnemy = rec._syncSource === 'exloop' ? parseEnemyTarget(rec.target) : null;
    for (const eff of sk.effects) {
      const ovr = (rec.overrides && rec.overrides[eff.slot]) || {};
      const dyn = evaluateDynamicEffectParams(sk, eff, eff.slot, partyMeta, {
        ...dmg,
        targetNotes: syncedEnemy ? enemyNotes[syncedEnemy - 1] : targetNotes,
        enemyExGauge: sp.enemyExGauge,
        sisterActiveManualUses,
        recordUses: uses,
        hasSyncedSisterTargets: structuredSisterTargetSet !== null && structuredSisterTargetSet.size > 0,
      });

      const effType = eff.type;
      let val = dyn.value;
      if (ovr.val !== '' && ovr.val != null && Number.isFinite(Number(ovr.val))) {
        val = Math.max(0, Number(ovr.val));
      }
      const caliber = eff.caliber || '';
      const recCasterSlot = !sk.isSister
        ? slots.find((sl) => sl.validCard && sl.char === sk.name && sl.face === sk.title) || null
        : null;
      const baseDurMeta = resolveEffectDurationMeta(sk, eff, recCasterSlot);
      const durCt =
        baseDurMeta.kind === 'ct' && baseDurMeta.durationCt > 0
          ? baseDurMeta.durationCt
          : eff.durationCt || 0;
      const capVal = eff.cap || 0;

      // Ref value: manual override wins if valid non-negative number
      let refVal = dyn.refDefault;
      if (ovr.ref !== '' && ovr.ref != null) {
        const n = Number(ovr.ref);
        refVal = Number.isFinite(n) && n >= 0 ? n : 0;
      }

      // Threshold switching in caliber: e.g. "≥30⇒50"
      const swM = caliber.match(/≥(\d+(?:\.\d+)?)⇒(\d+(?:\.\d+)?)/);
      if (swM && refVal >= Number(swM[1])) {
        val = Number(swM[2]);
      }

      // Condition: manual override (blank/undefined -> default; "全队" -> unconditional; "自动" -> default)
      let cond = dyn.condition;
      if (ovr.cond != null && ovr.cond !== '' && ovr.cond !== '自动') {
        cond = ovr.cond === '无条件' || ovr.cond === '全队' ? '' : ovr.cond;
      }

      // Stack cap override (explicit 0 = expired / 0 alive layers, e.g. synced from EX Loop when a sub-effect expired)
      const hasManualCap = ovr.cap !== '' && ovr.cap != null && Number.isFinite(Number(ovr.cap));
      const maxLayersRaw = hasManualCap ? Math.max(0, Math.floor(Number(ovr.cap))) : durCt;

      // A separate timed buff survives replacement if the timeline actually
      // granted it. A raw manual EX registration is checked against this zone.
      const synced = rec._syncSource === 'exloop';
      const isFlame = isFlameRecord(rec);
      const blockedByZone =
        (isFlame && ri !== flameZone?.recordIndex) ||
        (needsFlameEnemies(sk, eff) && flameCount < 3 && !(synced && rec._syncMeta?.flameChecked)) ||
        (sk.cardKey === NEW_YEAR_PATER && sk.skill.startsWith('EX2') && eff.slot === 3 &&
          dmg.castInkLv < 30 && !(synced && Number(ovr.val) > 0));
      const isFixedOne = isFlame || effType === '标记' || effType === '别枠乘算' || effType === '属性计数';
      const layers =
        blockedByZone || uses === 0 || (hasManualCap && maxLayersRaw === 0)
          ? 0
          : isFixedOne
          ? 1
          : Math.min(uses, Math.max(1, maxLayersRaw));

      // Self-triggered cumulative growth vs normal per-cast * layers
      const isAcc = caliber.includes('累加型') && !caliber.includes('基准') && caliber.includes('自発動');
      const hasManualValOvr = ovr.val !== '' && ovr.val != null && Number.isFinite(Number(ovr.val));
      let contrib = 0;
      if (effType === '不使用' || !effType || uses === 0 || layers === 0) {
        contrib = 0;
      } else if (isAcc) {
        if (hasManualValOvr) {
          // Exact per-layer average synced from EX Loop when earlier casts already expired
          contrib = val * layers;
        } else if (dmg.excelLegacyOhCompat) {
          const m = Math.max(0, uses - 2);
          const k = capVal > 0 && val > 0 ? Math.floor(capVal / val) : m;
          const sumFree = (val * m * (m + 1)) / 2;
          const sumCap = (val * k * (k + 1)) / 2 + capVal * (m - k);
          const accSum = m <= k ? sumFree : sumCap;
          contrib = capVal > 0 ? Math.min(accSum, capVal * Math.max(1, maxLayersRaw)) : sumFree;
        } else {
          // Real Kurusta rule: 2nd cast gives +1*val, 3rd gives +2*val, ... (each cast capped at capVal), summed over surviving last `layers` casts
          const startSeq = Math.max(1, uses - layers + 1);
          let accSum = 0;
          for (let seq = startSeq; seq <= uses; seq++) {
            const stepRaw = val * Math.max(0, seq - 1);
            accSum += capVal > 0 ? Math.min(stepRaw, capVal) : stepRaw;
          }
          contrib = accSum;
        }
      } else if (effType === '属性计数') {
        contrib = layers > 0 ? val : 0;
      } else {
        contrib = effectPerCast(sk, eff, val, refVal) * layers;
      }

      // Team prerequisites check & structured sync target invalidation
      if (!checkTeamPrerequisites(cond, partyMeta)) {
        contrib = 0;
      }
      if (structuredFestiveTarget === -1 || (structuredSisterTargetSet !== null && eff.slot === 1 && structuredSisterTargetSet.size === 0)) {
        contrib = 0;
      }
      contrib = Math.round(contrib * 10000) / 10000;

      const markClass = effType === '标记' ? extractMarkClass(cond, caliber, sk.fullText, sk.key) : '';
      const debuffRange =
        effType === '标记' || effType === '易伤' || effType === '别枠被伤'
          ? resolveEffectDebuffRange(sk, eff, cond)
          : sk.range;
      const enemyMask =
        effType === '标记' || effType === '易伤' || effType === '别枠被伤'
          ? resolveDebuffEnemyMask(rec.target, targetGlobalNum, enemyCountGlobal, debuffRange)
          : [true, true, true, true, true];

      const appliesTo =
        structuredFestiveTarget !== null
          ? slots.map((s) => Boolean(s.validCard && structuredFestiveTarget >= 0 && s.index === structuredFestiveTarget))
          : structuredSisterTargetSet !== null && eff.slot === 1
          ? slots.map((s) => Boolean(s.validCard && structuredSisterTargetSet.has(s.index)))
          : slots.map((s) =>
              s.validCard
                ? checkConditionAppliesToSlot(cond, s, casterSlotIndices, partyMeta, effType, {
                    healDriveActive: healDriveOn,
                    slotOverheal: Number(dmg.slots?.[s.index]?.overheal ?? 200),
                    slotCharge: dmg.slots?.[s.index]?.charge || '无',
                    excelLegacyOhCompat: Boolean(dmg.excelLegacyOhCompat),
                  })
                : false
            );

      const effectiveLayers =
        structuredFestiveTarget === -1 || (structuredSisterTargetSet !== null && eff.slot === 1 && structuredSisterTargetSet.size === 0)
          ? 0
          : layers;
      recSummary.slots.push({
        slot: eff.slot,
        type: effType,
        value: val,
        refDefault: dyn.refDefault,
        refUsed: refVal,
        conditionDefault: dyn.condition,
        conditionUsed: cond,
        layers: effectiveLayers,
        contrib,
        markClass,
      });

      if (contrib !== 0) {
        expandedEffects.push({
          recordIndex: ri,
          isAutoSister,
          skillKey: sk.key,
          type: effType,
          contrib,
          markClass,
          enemyMask,
          appliesTo,
        });
        // モネ|水着サンタ！？ EX1: 150% -> 225% (+75% bonus) for ディフェンス targets within 自己/右1
        if (sk.title === '水着サンタ！？' && sk.skill === 'EX1' && eff.slot === 1 && !dmg.excelLegacyOhCompat) {
          const defBonusApplies = slots.map((s, si) => Boolean(appliesTo[si] && s.profession === 'ディフェンス'));
          if (defBonusApplies.some(Boolean)) {
            expandedEffects.push({
              recordIndex: ri,
              isAutoSister,
              skillKey: sk.key,
              type: effType,
              contrib: 75 * layers,
              markClass,
              enemyMask,
              appliesTo: defBonusApplies,
            });
          }
        }
      }
    }
  };

  for (let ri = 0; ri < records.length; ri++) {
    expandOneSkillRecord(records[ri], ri, evaluatedRecords, false);
  }

  // Automatically apply equipped Sister 1 & 2 formation (チームスキル) buffs unless already manually registered in skillRecords
  if (autoSisterPassiveOn) {
    const seenAutoSis = new Set();
    for (const sis of equippedSisters) {
      if (seenAutoSis.has(sis.name) || manuallyRegisteredSisterTeamSkills.has(sis.name)) continue;
      seenAutoSis.add(sis.name);
      expandOneSkillRecord(
        { char: 'シスター', face: sis.name, skill: 'チームスキル', uses: 1, target: '自动', overrides: {} },
        -1,
        autoSisterEffects,
        true
      );
    }
  }

  // Automatically apply メルエル《極光》 天啓LV10 (+50% stun dmg) when in party & not manually overridden (skip in v2.1.5 Excel Oracle mode)
  let autoEnlightenment = null;
  if (!dmg.excelLegacyOhCompat && meruelSlot && manualEnlightenmentLv == null) {
    const tmpEnl = [];
    expandOneSkillRecord(
      { char: 'メルエル《極光》', face: 'サーヴァントノヴァ', skill: '天啓LV10', uses: 1, target: '自动', overrides: {} },
      -2,
      tmpEnl,
      false
    );
    if (tmpEnl.length > 0) {
      autoEnlightenment = { lv: 10, stunBonus: 50, char: meruelSlot.char, face: meruelSlot.face };
    }
  }

  // Helper to sum effects of a given type for a given slot (and optional enemy index 0..4)
  function sumEffect(type, slotIdx, enemyIdx = null) {
    if (type === '标记') {
      // Same enemy + same mark class -> take MAX; different classes -> SUM; unnamed marks -> SUM
      const bestByClass = new Map();
      let unnamedSum = 0;
      for (const e of expandedEffects) {
        if (e.type !== '标记') continue;
        if (!e.appliesTo[slotIdx]) continue;
        if (enemyIdx != null && !e.enemyMask[enemyIdx]) continue;
        if (e.markClass) {
          const prev = bestByClass.get(e.markClass) || 0;
          if (e.contrib > prev) bestByClass.set(e.markClass, e.contrib);
        } else {
          unnamedSum += e.contrib;
        }
      }
      let total = unnamedSum;
      for (const v of bestByClass.values()) total += v;
      return total;
    }

    let total = 0;
    for (const e of expandedEffects) {
      if (e.type !== type) continue;
      if (!e.appliesTo[slotIdx]) continue;
      if (enemyIdx != null && !e.enemyMask[enemyIdx]) continue;
      total += e.contrib;
    }
    return total;
  }

  // Enemy-wide mark summary (ignoring attacker filter, for skill sheet preview)
  const enemyMarkTotals = [0, 1, 2, 3, 4].map((ei) => {
    const best = new Map();
    let unnamed = 0;
    for (const e of expandedEffects) {
      if (e.type !== '标记' || !e.enemyMask[ei]) continue;
      if (e.markClass) best.set(e.markClass, Math.max(best.get(e.markClass) || 0, e.contrib));
      else unnamed += e.contrib;
    }
    let s = unnamed;
    for (const v of best.values()) s += v;
    return s;
  });

  // 6. Per-character damage evaluation
  const charResults = [];
  for (let i = 0; i < 5; i++) {
    const s = slots[i];
    const ds = dmg.slots[i] || {};
    const enemyCount =
      ds.enemyOverride !== '' && ds.enemyOverride != null && Number.isFinite(Number(ds.enemyOverride))
        ? Math.max(1, Math.min(5, Math.floor(Number(ds.enemyOverride))))
        : enemyCountGlobal;
    const tgtNum = s.acting ? Math.min(enemyCount, targetGlobalNum) : 0;

    const baseAtk = roundUp(s.baseAtk); // tok=0 in v2.x
    const skillAtkBuff = sumEffect('加攻', i) + healDriveAtk + (s.swordDance?.atk || 0);
    const selfAtkAdd = Number(ds.selfAtkBuff) || 0;
    const chargeAdd = ds.charge === '有' ? 50 : 0;
    const totalAtkPct = selfAtkAdd + chargeAdd + skillAtkBuff;
    const atkMult = 1 + totalAtkPct / 100;
    const effAtk = roundUp(baseAtk * atkMult);

    // Skill multiplier & variable bonus
    let rate = 0;
    let varBonus = 0;
    let skillHits = 0;
    let skillRange = '无';
    if (s.activeSkill) {
      rate = evaluateDynamicSkillRate(s.activeSkill, partyMeta, s.swordDance ? { ...dmg, castRenki: s.swordDance.renki } : dmg, dbIndex);
      const vt = s.activeSkill.varType;
      if (vt && s.activeSkill.varCoef) {
        const refInput =
          vt === 'OH'
            ? Number(ds.overheal) || 0
            : vt === 'EX'
            ? Number(ds.consumedEx) || 0
            : vt === 'USE'
            ? Number(ds.useCount) || 0
            : Number(ds.rush) || 0;
        const rawVar = s.activeSkill.varCoef * refInput;
        varBonus = s.activeSkill.varCap > 0 ? Math.min(rawVar, s.activeSkill.varCap) : rawVar;
      }
      let extraHits = resolveAutoExtraHits(s.activeSkill, {
        wasCharged: ds.charge === '有',
        overheal: Number(ds.overheal) || 0,
        healDriveActive: healDriveOn,
        castSelfEx1Uses: s.activeSkill.skill.startsWith('EX1') ? Number(ds.useCount) || 1 : null,
      });
      let extraHitsInvalid = false;
      let syncedApplied = false;
      let effManualExtraHits = '';
      if (ds.manualExtraHits !== '' && ds.manualExtraHits != null) {
        effManualExtraHits = ds.manualExtraHits;
      } else {
        if (ds.syncedExtraHits !== '' && ds.syncedExtraHits != null) {
          const meta = ds.syncedExtraHitsMeta;
          const metaMatch = meta
            ? meta.char === s.char &&
              meta.face === s.face &&
              normalizeExtraHitsSkillTag(meta.skill) === normalizeExtraHitsSkillTag(s.activeSkill.skill)
            : s.face === '雨のち新春晴れ' || (s.face === '円環の守護天使' && String(s.activeSkill.skill || '').startsWith('EX1'));
          if (metaMatch) {
            effManualExtraHits = ds.syncedExtraHits;
            syncedApplied = true;
          }
        }
        if (effManualExtraHits === '' && ds.extraHits !== '' && ds.extraHits != null) {
          effManualExtraHits = ds.extraHits;
        }
      }
      if (effManualExtraHits !== '') {
        const parsedEh = Number(effManualExtraHits);
        if (Number.isInteger(parsedEh) && parsedEh >= 0) {
          extraHits = parsedEh;
        } else {
          extraHitsInvalid = true;
        }
      }
      s._syncedExtraHitsApplied = syncedApplied;
      skillHits = resolveEffectiveBaseHits(s.activeSkill, dmg.excelLegacyOhCompat ? null : s) + extraHits;
      let resolvedRange = s.activeSkill.range || '单体';
      if (resolvedRange === 'レーン' && s.activeSkill.fullText) {
        const mLane = s.activeSkill.fullText.match(/対象とその左右(\d+)レーン/);
        if (mLane) resolvedRange = `目标+左右${mLane[1]}`;
      }
      skillRange = resolvedRange;
      s._extraHitsInvalid = extraHitsInvalid;
      s._unknownRange = s.activeSkill.rate > 0 && !isKnownAttackRange(skillRange);
    }

    // Multipliers (including all damage Over-Enchants: 暴伤+50%, 克制+35%, 眩晕+50%, 合击+300%)
    const rushPct = calcRushPercent(ds.rush ?? 101);
    const accType = s.effectiveOverEnchant || '无';
    const accVal = Math.max(0, Number(s.effectiveOverEnchantVal) || 0);
    const accCrit = accType === '暴伤' ? Math.min(accVal, 50) : 0;
    const accElem = accType === '克制' ? Math.min(accVal, 35) : 0;
    const accStun = accType === '眩晕' ? Math.min(accVal, 50) : 0;
    const accUnison = accType === '合击' ? Math.min(accVal, 300) : 0;

    const critBuff = sumEffect('暴伤', i);
    // Equipment crit damage is additive and independent of the over-enchant slot.
    const gearCrit = s.equipInfo?.equipCritDmg || 0;
    const critPct = ds.crit === '是' ? 150 + critBuff + accCrit + gearCrit : 100;

    const elemBuff = sumEffect('属性伤害', i);
    const hasManualWeaknessGrant = !syncedLily && (
      (s.face === 'カリスマ藝術家' && s.activeSkill?.skill === 'EX2+（强化）') ||
      evaluatedRecords.some((er) => er.valid && er.face === 'カリスマ藝術家' && er.skill === 'EX2+（强化）'));
    const baseElemPct =
      ds.element === '有利' || s.effectiveGod || hasManualWeaknessGrant
        ? 150 + elemBuff + accElem
        : ds.element === '不利'
        ? 50
        : 100;

    const baseStunBuff = sumEffect('眩晕加算', i);
    const boostPct = 100 + sumEffect('BOOST', i);
    const indepMult = 100 + sumEffect('别枠乘算', i);
    const indepTaken = 100 + sumEffect('别枠被伤', i);
    const jSidePct = (indepMult * indepTaken) / 100;

    const castInk = syncedInk?.casts[i] ?? inkZone;
    const isWeakAt = (enemy, normal = false) =>
      (enemy === weakTarget && weakTarget > 0 && !castInk?.beforePater && !(normal && syncedInk && i === pater.index)) ||
      (lilyWeak.includes(enemy) && !syncedLily.beforeSlots.includes(i) && !(normal && s === lilyCaster));
    const laneMults = (enemy) => {
      const coverage = resolveInkCoverage(castInk, enemyNotes, enemy, dmg.inkAssumeInside);
      const inkBonus = ds.stun === '是' ? coverage.bonus : 0;
      const stunBuff = baseStunBuff + coverage.bonus;
      const stunPct = ds.stun === '是' ? 200 + stunBuff + accStun : 100;
      const elemPct = isWeakAt(enemy) ? 150 + elemBuff + accElem : baseElemPct;
      const otherMult = (rushPct / 100) * (critPct / 100) * (elemPct / 100) * (stunPct / 100) *
        (boostPct / 100) * (jSidePct / 100);
      return { inkBonus, inkStatus: coverage.status, stunBuff, stunPct, elemPct, otherMult };
    };
    const { stunBuff, stunPct, elemPct, otherMult } = laneMults(tgtNum);

    const mcInfo = resolveSlotMechCut(ds, s, state.raid, i, skillRange, dmg.autoRaidMechCut !== false);
    const mechCut = mcInfo.skillMechCut;
    const normalMechCut = mcInfo.normalMechCut;
    const unisonMechCut = mcInfo.unisonMechCut;
    const enemyRed = Number(ds.enemyReduction) || 0;

    const { skillBaseRate, skillTotalRate, skillMin, skillExp, skillMax, perEnemy } = calculateSkillByEnemy({
      skill: s.activeSkill, skillRange, skillHits, rate, varBonus, tgtNum, enemyCount, enemyNotes,
      effAtk, otherMult, mechCut, enemyRed, effectAt: (type, enemy) => sumEffect(type, i, enemy),
      laneMults: inkZone || weakTarget || syncedLily ? laneMults : null,
      lilyLanes: s === lilyCaster ? syncedLily.lanes : null,
    });

    // Normal attack expected damage (always single-target for auto gimmick reduction)
    let normalExp = 0;
    if (s.acting && s.validCard && tgtNum >= 1 && tgtNum <= enemyCount) {
      const paDeb = perEnemy[tgtNum - 1]?.debuffMultPct ?? 100;
      const normalMult = isWeakAt(tgtNum) && !isWeakAt(tgtNum, true) ? otherMult * baseElemPct / elemPct : otherMult;
      const paPer = effAtk * 1 * normalMult * (paDeb / 100);
      if (paPer > 0) {
        normalExp = normalMechCut >= 100 ? 1 : roundUp(((paPer * (100 - normalMechCut)) / 100) * 1.005);
      }
    }

    // Unison bonus from skill effects + Over-Enchant (合击+300%) + manual input
    const autoUniBonus = s.isUnisonParticipant && unisonCount >= 2 ? sumEffect('合击增幅', i) + accUnison : 0;
    const manualUniBonus = Number(ds.unisonBonus) || 0;

    charResults.push({
      index: i,
      slot: s,
      baseAtk,
      skillAtkBuff,
      totalAtkPct,
      atkMult,
      effAtk,
      skillBaseRate,
      varBonus,
      skillTotalRate,
      skillHits,
      skillRange,
      rushPct,
      critPct,
      elemBuff,
      elemPct,
      stunBuff,
      stunPct,
      boostPct,
      jSidePct,
      otherMult,
      mechCut,
      normalMechCut,
      unisonMechCut,
      mechCutSource: mcInfo.mechCutSource,
      isRaidAdv: mcInfo.isRaidAdv,
      enemyRed,
      enemyCount,
      targetEnemy: tgtNum,
      perEnemy,
      skillMin,
      skillExp,
      skillMax,
      normalExp,
      autoUniBonus,
      accUnison,
      accCrit,
      accElem,
      accStun,
      manualUniBonus,
      totalUniBonus: s.isUnisonParticipant ? autoUniBonus + manualUniBonus : 0,
    });
  }

  // 7. Unison Attack Calculation
  const leaderSlotNum = Math.max(1, Math.min(5, Math.floor(Number(dmg.unison?.leader) || 1)));
  const leaderIdx = leaderSlotNum - 1;
  const leaderRes = charResults[leaderIdx];
  const anyInvalidParticipant = charResults.some((c) => c.slot.isUnisonParticipant && c.slot.invalidSkill);

  let unisonStatus = '可计算';
  if (unisonCount < 2) unisonStatus = '请选择至少两名参与者';
  else if (!leaderRes.slot.isUnisonParticipant) unisonStatus = '领队必须参与合击';
  else if (anyInvalidParticipant) unisonStatus = '请检查技能选择';

  const uniTotalAtk = charResults.reduce((acc, c) => acc + (c.slot.isUnisonParticipant ? c.effAtk : 0), 0);
  const uniHeadMult = UNISON_DMG_MULT[Math.min(5, unisonCount)] || 0;
  const uniRushPct = calcRushPercent(dmg.unison?.rush ?? 101);
  const uniBonusSum = charResults.reduce((acc, c) => acc + c.totalUniBonus, 0);
  const uniBonusMult = 1 + uniBonusSum / 100;

  const leaderAccType = leaderRes.slot.effectiveOverEnchant || '无';
  const leaderAccVal = Math.max(0, Number(leaderRes.slot.effectiveOverEnchantVal) || 0);
  const leaderAccElem = leaderAccType === '克制' ? Math.min(leaderAccVal, 35) : 0;
  const leaderAccStun = leaderAccType === '眩晕' ? Math.min(leaderAccVal, 50) : 0;

  const unisonEnemies = [];
  let uniMin = 0;
  let uniExp = 0;
  let uniMax = 0;

  for (let k = 0; k < 5; k++) {
    const ue = (dmg.unison?.enemies && dmg.unison.enemies[k]) || {};
    const markPct = leaderRes.perEnemy[k].markPct;
    const vulnPct = leaderRes.perEnemy[k].vulnPct;

    const uElemChoice = ue.element || '跟随领队';
    const weakOnUnison = weakTarget === k + 1 || lilyWeak.includes(k + 1);
    const elemPct =
      uElemChoice === '跟随领队'
        ? weakOnUnison ? 150 + leaderRes.elemBuff + leaderAccElem : leaderRes.perEnemy[k].elemPct ?? leaderRes.elemPct
        : uElemChoice === '有利' || leaderRes.slot.effectiveGod || weakOnUnison
        ? 150 + leaderRes.elemBuff + leaderAccElem
        : uElemChoice === '不利'
        ? 50
        : 100;

    const uStunChoice = ue.stun || '跟随领队';
    const stunned = uStunChoice === '跟随领队' ? dmg.slots[leaderIdx]?.stun === '是' : uStunChoice === '是';
    const ink = resolveInkCoverage(unisonInkZone, enemyNotes, k + 1, dmg.inkAssumeInside);
    const stunPct = stunned
      ? 200 + sumEffect('眩晕加算', leaderIdx) + ink.bonus + leaderAccStun
      : 100;

    const cut =
      ue.mechCut !== '' && ue.mechCut != null && Number.isFinite(Number(ue.mechCut))
        ? Number(ue.mechCut)
        : leaderRes.unisonMechCut ?? leaderRes.mechCut;

    let raw = 0;
    if (unisonStatus === '可计算' && k + 1 <= enemyCountGlobal) {
      const per =
        ((uniTotalAtk * uniHeadMult) / enemyCountGlobal) *
        uniBonusMult *
        (uniRushPct / 100) *
        (leaderRes.boostPct / 100) *
        (leaderRes.jSidePct / 100) *
        (elemPct / 100) *
        (stunPct / 100) *
        (1 + markPct / 100) *
        (1 + vulnPct / 100);
      raw = per <= 0 ? 0 : cut >= 100 ? 1 : per * (1 - cut / 100);
    }

    const mn = cut >= 100 ? raw : roundUp(raw * 1);
    const ex = cut >= 100 ? raw : roundUp(raw * 1.005);
    const mx = cut >= 100 ? raw : roundUp(raw * 1.01);

    uniMin += mn;
    uniExp += ex;
    uniMax += mx;

    unisonEnemies.push({
      enemy: k + 1,
      ...(unisonInkZone ? { inkBonus: stunned ? ink.bonus : 0, inkStatus: ink.status } : {}),
      markPct,
      vulnPct,
      elemPct,
      stunPct,
      cut,
      min: mn,
      exp: ex,
      max: mx,
    });
  }

  const totalSkillExp = charResults.reduce((a, c) => a + c.skillExp, 0);
  const totalNormalExp = charResults.reduce((a, c) => a + c.normalExp, 0);
  const grandTotalExp = totalSkillExp + totalNormalExp + uniExp;
  const partyHpSum = slots.reduce((a, s) => a + (s.validCard ? s.hp : 0), 0);

  return {
    partyMeta,
    enemyCountGlobal,
    defaultTargetNum,
    targetGlobalNum,
    targetClampedFrom,
    enemyNotes,
    targetNotes,
    inkZone,
    flameZone,
    zoneConflict,
    inkTarget,
    syncedInk,
    healDrive: {
      active: healDriveOn || healDriveTotalLayers > 0,
      layers: healDriveTotalLayers,
      totalHeal: healDriveTotalHeal,
      atkBonus: healDriveAtk,
    },
    enemyMarkTotals,
    evaluatedRecords,
    autoSisterEffects,
    autoSisterPassiveOn,
    autoEnlightenment,
    charResults,
    unison: {
      status: unisonStatus,
      count: unisonCount,
      leaderIndex: leaderIdx,
      leaderName: leaderRes.slot.char,
      totalAtk: uniTotalAtk,
      headMult: uniHeadMult,
      bonusSum: uniBonusSum,
      enemies: unisonEnemies,
      min: uniMin,
      exp: uniExp,
      max: uniMax,
    },
    totals: {
      skillExp: totalSkillExp,
      normalExp: totalNormalExp,
      unisonExp: uniExp,
      grandTotalExp,
      partyHpSum,
    },
  };
}

// ============================================================
// Timeline-CT Real Buff Duration & Coverage Damage Evaluator
// ============================================================

export function resolveEffectDurationMeta(sk, eff, casterSlot = null) {
  if (!sk || !eff) return { kind: 'permanent', durationCt: 0, label: '常驻' };
  if (sk.isSister && sk.skill === 'チームスキル') {
    return { kind: 'permanent', durationCt: 0, label: '常驻' };
  }
  let starDurDelta = 0;
  if (!sk.isSister && casterSlot) {
    const ua = casterSlot.starAbility || (casterSlot.cardKey && casterSlot.tier ? resolveCardStarAbility(casterSlot.cardKey, casterSlot.tier) : null);
    if (ua && ua.skillDurationDeltas && ua.skillDurationDeltas.length > 0) {
      const baseSkill = String(sk.skill || '').split('（')[0];
      for (const sd of ua.skillDurationDeltas) {
        if (!sd.deltaFrom5) continue;
        if (!sd.skills.includes(sk.skill) && !sd.skills.includes(baseSkill)) continue;
        if (sd.types && !sd.types.includes(eff.type)) continue;
        starDurDelta += sd.deltaFrom5;
      }
    }
  }
  const d = Number(eff.durationCt) || 0;
  if (d > 0) {
    const adj = Math.max(1, d + starDurDelta);
    return { kind: 'ct', durationCt: adj, label: `${adj}CT` };
  }
  const txt = String(sk.fullText || '');
  if (txt.includes('各対象の行動終了1回まで')) {
    return { kind: 'until_target_acts', durationCt: 0, label: '各人1次行动' };
  }
  if (sk.isSister && sk.skill === 'アクティブ' && eff.type === '合击增幅') {
    return { kind: 'next_unison', durationCt: 0, label: '1次合击' };
  }
  if (sk.rate > 0 && eff.type === '暴伤' && d === 0) {
    return { kind: 'instant_cast', durationCt: 0, label: '当次技能' };
  }
  // Explicit CT inside fullText for the few skills whose parsed durationCt was 0 (e.g. シスター|ジュリエッテ 15CT, シスター|ラクシャ 15CT, ラファエロ 百合の花 50CT)
  const mCt = txt.match(/[（(](\d+)CT[）)]/);
  if (mCt && Number(mCt[1]) > 0) {
    const ct = Math.max(1, Number(mCt[1]) + starDurDelta);
    return { kind: 'ct', durationCt: ct, label: `${ct}CT` };
  }
  if (String(sk.skill || '').endsWith('状態') && !['賀正状態', '神楽状態', '花火状態', '暴食状態'].includes(sk.skill)) {
    return { kind: 'while_awake', durationCt: 0, label: '觉醒期间' };
  }
  return { kind: 'permanent', durationCt: 0, label: '常驻' };
}

function formatConditionShortLabel(cond, effType) {
  const raw = String(cond || '').trim();
  if (!raw || raw === '全' || raw === '@ALL' || raw === '全/@ALL' || raw === '无条件' || raw === '全队') {
    return effType === '标记' || effType === '易伤' || effType === '别枠被伤' ? '敌方' : '全队';
  }
  return raw
    .replace(/@OH\b/g, '过量治疗')
    .replace(/@FOH\b/g, '满过量')
    .replace(/@CHARGED\b/g, '蓄力中')
    .replace(/@ALL\b/g, '全体')
    .replace(/@UNI\d*/g, '合击')
    .replace(/@G[^/\s|@]+?N\d+/g, '')
    .replace(/@MK_[^/\s|@]+/g, '')
    .replace(/^\/+|\/+$/g, '')
    .trim() || '全队';
}

function evaluateTimelineStepCore(dbIndex, state, timelineResult, targetStepNum) {
  const team = state.teams[state.activeTeamIndex] || state.teams[0];
  const sp = state.skillSpecial || {};
  const steps = Array.isArray(timelineResult?.steps) ? timelineResult.steps : [];

  if (steps.length === 0) {
    return {
      ...evaluateDamage(dbIndex, state),
      sourceMode: 'timeline',
      timelineEval: null,
    };
  }

  let evalIdx = steps.length - 1;
  if (targetStepNum != null && targetStepNum !== '' && Number.isFinite(Number(targetStepNum))) {
    const wanted = Math.floor(Number(targetStepNum));
    const found = steps.findIndex((s) => s.step === wanted);
    if (found >= 0) evalIdx = found;
    else evalIdx = Math.max(0, Math.min(steps.length - 1, wanted - 1));
  }
  const evalSt = steps[evalIdx];
  const evalStep = evalSt.step;
  const evalCt = evalSt.totalCt;
  const { enemyCountGlobal, defaultTargetNum, targetGlobalNum, targetClampedFrom, enemyNotes, targetNotes } =
    resolveEnemyTargets(evalSt.enemyNotes ? { ...state.damage, enemyNotes: evalSt.enemyNotes } : state.damage,
      { override: evalSt.targetOverride ?? evalSt.targetEnemy });
  const dmg = { ...state.damage, targetNotes };

  // Action map on the evaluated step S
  const actOnEvalBySlot = new Map();
  for (const a of evalSt.actions || []) {
    actOnEvalBySlot.set(a.slotIdx, a);
  }

  // 1. Resolve 5 party member identities & step-S acting skills
  const slots = [];
  for (let i = 0; i < 5; i++) {
    const m = team.members[i] || {};
    const ds = dmg.slots[i] || {};
    const charName = m.char || '';
    const faceName = m.face || '';
    const cardKey = charName && faceName ? `${charName}|${faceName}` : '';
    const card = cardKey ? dbIndex.cardByKey.get(cardKey) : null;
    const validCard = Boolean(card && !card.isSister);

    const actObj = actOnEvalBySlot.get(i) || null;
    const acting = Boolean(validCard && actObj && actObj.executed !== '待機' && actObj.executed !== 'Unison');
    const isChargeAct = Boolean(actObj && actObj.executed === '蓄力');
    const rawSkill = acting ? (actObj.executed === '普攻' || isChargeAct ? '仅普攻' : actObj.executed) : '';
    const isNormalOnly = !acting || rawSkill === '仅普攻' || rawSkill === '';
    const activeSkillKey = !isNormalOnly && validCard ? `${cardKey}|${rawSkill}` : '';
    const activeSkill = activeSkillKey ? dbIndex.skillByKey.get(activeSkillKey) : null;
    const invalidSkill = Boolean(!isNormalOnly && validCard && rawSkill && !activeSkill);

    const [race1, race2] = splitRace(validCard ? card.race : '无');
    const [bel1, bel2] = splitBelonging(validCard ? card.belonging : '无');

    slots.push({
      index: i,
      position: Number(ds.position) || i + 1,
      char: charName,
      face: faceName,
      cardKey,
      card,
      validCard,
      acting,
      isChargeAct,
      orderPos: actObj ? actObj.orderPos : -1,
      timelineAction: actObj,
      isUnisonParticipant: acting && validCard && !isChargeAct,
      rawSkill,
      activeSkill,
      invalidSkill,
      baseAtk: Number(m.atk) || 0,
      hp: Number(m.hp) || 0,
      attribute: validCard ? card.attribute : '无',
      race: validCard ? card.race : '无',
      race1,
      race2,
      profession: validCard ? card.profession : '无',
      attackType: validCard ? card.attackType : '无',
      belonging: validCard ? card.belonging : '无',
      bel1,
      bel2,
      autoGod: validCard ? Boolean(card.autoGod) : false,
      effectiveGod: false,
      effectiveSubAttr: '',
      hasSubAttr: false,
    });
  }

  // 2. Resolve God attribute & Sub-attribute at step S (live 40CT sub-attr grants + live God CT + manual overrides)
  const manualGod = sp.godManual || ['', '', '', '', ''];
  const manualSub = sp.subAttrManual || ['', '', '', '', ''];
  const autoPrereqOn = sp.autoPrereq !== '否';
  const tlFohDefault = state.exLoop?.timeline?.fohActive !== false;

  // Helper to resolve live God state for slot i on a given timeline step (manual override > live timeline God CT > autoGod fallback)
  const resolveGodOnStep = (slotObj, stObj, actObjForSlot = null) => {
    const mg = String(manualGod[slotObj.index] || '').trim();
    if (mg === '神') return true;
    if (mg === '无' || mg === '否') return false;
    if (!slotObj.validCard || !slotObj.autoGod) return false;
    if (actObjForSlot && typeof actObjForSlot.wasGodAtCast === 'boolean') return actObjForSlot.wasGodAtCast;
    if (Array.isArray(stObj?.godActiveAfter)) return Boolean(stObj.godActiveAfter[slotObj.index]);
    return Boolean(slotObj.autoGod);
  };

  for (const s of slots) {
    s.effectiveGod = resolveGodOnStep(s, evalSt, s.timelineAction);
  }

  // Chronologically track 40CT sub-attribute grants from steps 1..S (later cast overwrites earlier on same slot)
  const subGrantBySlotAtEval = [null, null, null, null, null]; // { attr, castCt, durationCt }
  for (let si = 0; si <= evalIdx; si++) {
    const st = steps[si];
    if (st.isWaitStep) continue;
    for (const a of st.actions || []) {
      if (!a.executed || ['普攻', '蓄力', '待機', 'Unison'].includes(a.executed)) continue;
      const sl = slots[a.slotIdx];
      if (!sl?.validCard) continue;
      const sk = dbIndex.skillByKey.get(`${sl.cardKey}|${a.executed}`);
      if (!sk) continue;
      const grants = parseSubAttrGrants(sk);
      if (grants.length > 0) {
        const targets = resolveSubAttrGrantTargets(grants, a.slotIdx, slots, autoPrereqOn);
        for (const t of targets) {
          if (t.slotIdx >= 0 && t.slotIdx < 5 && ATTRIBUTES.includes(t.attr)) {
            subGrantBySlotAtEval[t.slotIdx] = { attr: t.attr, castCt: st.totalCt, durationCt: t.durationCt || 40 };
          }
        }
      } else if (sk.subAttrSelf && ATTRIBUTES.includes(sk.subAttrSelf) && skillHasExplicitSubAttrGrant(sk)) {
        subGrantBySlotAtEval[a.slotIdx] = { attr: sk.subAttrSelf, castCt: st.totalCt, durationCt: 40 };
      }
    }
  }
  for (const s of slots) {
    const ms = String(manualSub[s.index] || '').trim();
    s.manualSubAttr = ATTRIBUTES.includes(ms) ? ms : '';
    s.manualGod = String(manualGod[s.index] || '').trim();
    const g = subGrantBySlotAtEval[s.index];
    const liveAttr = g && g.durationCt - (evalCt - g.castCt) > 0 ? g.attr : '';
    s.effectiveSubAttr = s.manualSubAttr || liveAttr || '';
    s.hasSubAttr = Boolean(s.effectiveSubAttr && ATTRIBUTES.includes(s.effectiveSubAttr));
  }

  // 2B & 2C. Distinct main attrs, Sister formation 基礎ATK%, accessory enchants & pre-battle stats
  const mainAttrCountMap = new Map();
  for (const s of slots) {
    if (s.validCard && ATTRIBUTES.includes(s.attribute)) {
      mainAttrCountMap.set(s.attribute, (mainAttrCountMap.get(s.attribute) || 0) + 1);
    }
  }
  const actualMainAttrCount = mainAttrCountMap.size;
  const maxSameMainAttrCount = mainAttrCountMap.size > 0 ? Math.max(...mainAttrCountMap.values()) : 0;
  const hasManualMainAttr =
    sp.attrCountManual !== '' && sp.attrCountManual != null && Number.isFinite(Number(sp.attrCountManual));
  const autoMainAttrCount = actualMainAttrCount === 0 ? 5 : actualMainAttrCount;
  const effectiveMainAttrCount = hasManualMainAttr ? Number(sp.attrCountManual) : autoMainAttrCount;
  const sisterBaseMainAttrCount = hasManualMainAttr ? Number(sp.attrCountManual) : actualMainAttrCount;

  const equippedSisters = [team.sister1, team.sister2]
    .filter(Boolean)
    .map((nm) => dbIndex.sisterByName.get(nm))
    .filter(Boolean);

  for (let i = 0; i < 5; i++) {
    const s = slots[i];
    const m = team.members[i] || {};
    const ds = dmg.slots[i] || {};
    const sisAtkInfo = s.validCard
      ? evalSisterBaseAtkForSlot(equippedSisters, s, slots, { effectiveMainAttrCount: sisterBaseMainAttrCount })
      : { totalPct: 0, breakdown: [] };
    s.sisterBaseAtkPct = sisAtkInfo.totalPct;
    s.sisterBaseAtkBreakdown = sisAtkInfo.breakdown;

    const ench = resolveMemberEnchants(m, ds, state.exLoop?.members?.[i]);
    s.enchants = ench;
    s.enchantAtkPct = ench.atkPct;
    s.enchantHpPct = ench.hpPct;
    s.enchantExInit = ench.exInit;
    s.enchantNormalRush = ench.normalRushBonus > 0;
    s.effectiveOverEnchant = ench.overType;
    s.effectiveOverEnchantVal = ench.overVal;

    const eqInfo = resolveMemberEquipment(s.card, m, state.exLoop?.members?.[i], team);
    s.equipInfo = eqInfo;

    const slotTier = m.tier || state.exLoop?.members?.[i]?.tier || 'C3';
    s.tier = slotTier;
    s.star = getEffectiveStar(slotTier);
    s.starAbility = s.validCard ? resolveCardStarAbility(s.cardKey, slotTier) : null;

    s.usingCustomStats = !team.autoBaseStats || Boolean(m.customStats);
    if (!s.usingCustomStats && s.validCard) {
      const pre = computePreBattleStats(s.card, slotTier, {
        sisterBaseAtkPct: s.sisterBaseAtkPct,
        enchantAtkPct: s.enchantAtkPct,
        enchantHpPct: s.enchantHpPct,
        equipAtk: eqInfo.equipAtk,
        equipHp: eqInfo.equipHp,
      });
      s.baseAtk = pre.atk;
      s.hp = pre.hp;
      s.autoComputedStats = pre;
    }
  }

  // 3. Party aggregate counters at step S (including all 9 accessory cards + live sub-attr union + live 40CT skill +1/+2!)
  const snap = evalSt.awakeSnapshot || {};
  const { inkZone, flameZone } = attackZones(snap);
  let liveAttrCountFromSkills = 0;
  const countedLiveAttrKeys = new Set();
  for (let si = 0; si <= evalIdx; si++) {
    const st = steps[si];
    const elapsed = evalCt - st.totalCt;
    for (const a of st.actions || []) {
      if (!a.executed || ['普攻', '蓄力', '待機', 'Unison'].includes(a.executed)) continue;
      const sl = slots[a.slotIdx];
      if (!sl?.validCard) continue;
      const sk = dbIndex.skillByKey.get(`${sl.cardKey}|${a.executed}`);
      if (!sk || countedLiveAttrKeys.has(sk.key)) continue;
      for (const ef of sk.effects || []) {
        if (ef.type === '属性计数') {
          const dm = resolveEffectDurationMeta(sk, ef);
          if (dm.kind !== 'ct' || dm.durationCt - elapsed > 0) {
            countedLiveAttrKeys.add(sk.key);
            liveAttrCountFromSkills += ef.value;
          }
        }
      }
    }
  }
  if (snap.luvineAttrBonusCt > 0 && liveAttrCountFromSkills === 0) {
    liveAttrCountFromSkills = 1;
  }
  const accAttrInfo = countAccessoryAttrBonus(slots);
  const attrCountFromAcc = accAttrInfo.count;
  const skillAttrAddAllowed = !autoPrereqOn || effectiveMainAttrCount >= 3;
  const unionAttrSetEval = new Set();
  for (const s of slots) {
    if (!s.validCard) continue;
    if (ATTRIBUTES.includes(s.attribute)) unionAttrSetEval.add(s.attribute);
    if (s.hasSubAttr && ATTRIBUTES.includes(s.effectiveSubAttr)) unionAttrSetEval.add(s.effectiveSubAttr);
  }
  const subAttrAddedCount = hasManualMainAttr ? 0 : Math.max(0, unionAttrSetEval.size - actualMainAttrCount);
  const baseDistinctAttrCount = hasManualMainAttr
    ? Number(sp.attrCountManual)
    : actualMainAttrCount === 0
    ? 5
    : unionAttrSetEval.size;
  const effectiveSkillAttrBonus = skillAttrAddAllowed ? liveAttrCountFromSkills : 0;
  const totalAttrCount = Math.min(6, baseDistinctAttrCount + effectiveSkillAttrBonus + attrCountFromAcc);

  const subAttrCount = slots.filter((s) => s.hasSubAttr).length;
  const unisonCount = slots.filter((s) => s.isUnisonParticipant).length;
  const unisonMainAttrs = new Set(
    slots.filter((s) => s.isUnisonParticipant && ATTRIBUTES.includes(s.attribute)).map((s) => s.attribute)
  );
  const distinctProfessions = new Set(slots.filter((s) => s.validCard && s.profession !== '无').map((s) => s.profession)).size;
  const distinctAttackTypes = new Set(slots.filter((s) => s.validCard && s.attackType && s.attackType !== '无').map((s) => s.attackType)).size;

  const meruelTlSlot = slots.find((s) => s.validCard && s.char === 'メルエル《極光》' && s.face === 'サーヴァントノヴァ');
  const tlEnlightenmentLv = snap.enlightenment != null ? snap.enlightenment.lv : meruelTlSlot ? 10 : 0;

  const partyMeta = {
    slots,
    autoMainAttrCount,
    actualMainAttrCount,
    effectiveMainAttrCount,
    sisterBaseMainAttrCount,
    maxSameMainAttrCount,
    autoPrereqOn,
    baseDistinctAttrCount,
    subAttrAddedCount,
    attrCountFromAcc,
    accAttrCards: accAttrInfo.cards,
    attrCountFromSkills: effectiveSkillAttrBonus,
    totalAttrCount,
    subAttrCount,
    unisonCount,
    unisonDistinctMainAttrs: unisonMainAttrs.size,
    distinctProfessions,
    distinctAttackTypes,
    distinctMainAttrs: effectiveMainAttrCount,
    healDriveActive: Boolean(snap.healDrive),
    enlightenmentLv: tlEnlightenmentLv,
  };

  // Helper: build a damage-state view with live RUSH, cast EX, cast OH%, live charge (NEVER leaking manual ds.charge!),
  // and cast use-count injected for a specific cast moment
  const makeCastDmgCtx = (castRush, extra = null) => ({
    ...dmg,
    targetNotes: (extra?.castNotes ?? enemyNotes)[(extra?.castTarget ?? targetGlobalNum) - 1],
    enemyExGauge: sp.enemyExGauge,
    isTimelineMode: true,
    castExBefore: extra?.castExBefore ?? null,
    castSeqNum: extra?.castSeqNum ?? null,
    castSelfEx1Uses: extra?.castSelfEx1Uses ?? null,
    castSelfEx2Uses: extra?.castSelfEx2Uses ?? null,
    castAwakeTransitions: extra?.castAwakeTransitions ?? null,
    castSashaMochi: extra?.castSashaMochi ?? null,
    castInkLv: extra?.castInkLv ?? 0,
    castRenki: extra?.castRenki ?? 0,
    castBurstLv: extra?.castBurstLv ?? null,
    castBellLv: extra?.castBellLv ?? null,
    castReincarnationLv: extra?.castReincarnationLv ?? null,
    castDelusionLv: extra?.castDelusionLv ?? null,
    castCravingLv: extra?.castCravingLv ?? null,
    castEnemyStatusCounts: extra?.castEnemyStatusCounts ?? null,
    castStunnedEnemies: extra?.castStunnedEnemies ?? null,
    slots: (dmg.slots || []).map((ds, idx) => ({
      ...ds,
      rush: castRush,
      charge:
        extra?.castChargeBySlot && extra.castChargeBySlot[idx] != null
          ? extra.castChargeBySlot[idx]
            ? '有'
            : '无'
          : slots[idx]?.timelineAction?.wasCharged
          ? '有'
          : '无',
      overheal: extra?.castOverheal != null ? extra.castOverheal : 0,
      position: Number(ds?.position) || idx + 1,
    })),
    unison: { ...(dmg.unison || {}), rush: castRush },
  });

  // Helper: build a cast-time partyMeta snapshot with EXACT cast-step unison participants, live charged state, live sub-attrs, live God, and live 40CT skill attr bonuses at `castCt`
  const buildCastPartyMeta = (castCt, liveSubGrants, liveSkillAttrMap, stForCast) => {
    const castSlots = slots.map((s) => {
      const ms = String(manualSub[s.index] || '').trim();
      const g = liveSubGrants[s.index];
      const liveSub = g && g.durationCt - (castCt - g.castCt) > 0 ? g.attr : '';
      const effSub = ms || liveSub || '';
      const actOnSt = stForCast ? (stForCast.actions || []).find((x) => x.slotIdx === s.index) || null : s.timelineAction;
      const effGod = stForCast ? resolveGodOnStep(s, stForCast, actOnSt) : s.effectiveGod;
      const actingOnSt = stForCast ? Boolean(actOnSt && actOnSt.executed !== '待機' && actOnSt.executed !== 'Unison') : s.acting;
      const isChargeOnSt = stForCast ? Boolean(actOnSt && actOnSt.executed === '蓄力') : s.isChargeAct;
      const isUniOnSt = stForCast ? Boolean(actingOnSt && s.validCard && !isChargeOnSt) : s.isUnisonParticipant;
      return {
        ...s,
        acting: actingOnSt,
        isChargeAct: isChargeOnSt,
        isUnisonParticipant: isUniOnSt,
        timelineAction: actOnSt,
        effectiveGod: effGod,
        effectiveSubAttr: effSub,
        hasSubAttr: Boolean(effSub && ATTRIBUTES.includes(effSub)),
      };
    });
    const uSet = new Set();
    for (const cs of castSlots) {
      if (!cs.validCard) continue;
      if (ATTRIBUTES.includes(cs.attribute)) uSet.add(cs.attribute);
      if (cs.hasSubAttr && ATTRIBUTES.includes(cs.effectiveSubAttr)) uSet.add(cs.effectiveSubAttr);
    }
    const baseDist = hasManualMainAttr ? Number(sp.attrCountManual) : actualMainAttrCount === 0 ? 5 : uSet.size;
    let liveSkAdd = 0;
    for (const info of liveSkillAttrMap.values()) {
      if (info.durationCt - (castCt - info.castCt) > 0) liveSkAdd += info.val;
    }
    const castTotalAttr = Math.min(6, baseDist + (skillAttrAddAllowed ? liveSkAdd : 0) + attrCountFromAcc);
    const castUniCount = castSlots.filter((cs) => cs.isUnisonParticipant).length;
    const castUniMainAttrs = new Set(
      castSlots.filter((cs) => cs.isUnisonParticipant && ATTRIBUTES.includes(cs.attribute)).map((cs) => cs.attribute)
    );
    return {
      ...partyMeta,
      slots: castSlots,
      totalAttrCount: castTotalAttr,
      subAttrCount: castSlots.filter((cs) => cs.hasSubAttr).length,
      unisonCount: castUniCount,
      unisonDistinctMainAttrs: castUniMainAttrs.size,
      healDriveActive: Boolean(stForCast?.awakeSnapshot?.healDrive || stForCast?.extraStates?.healDriveRemainingCt > 0),
      enlightenmentLv: stForCast?.awakeSnapshot?.enlightenment != null ? stForCast.awakeSnapshot.enlightenment.lv : tlEnlightenmentLv,
    };
  };

  // 4. Collect ALL buff instances chronologically from step #1 through step S (both alive & expired)
  const initCounters = timelineResult?.initCounters || null;
  const maxInitCounters = Boolean(initCounters?.maxInitCounters || timelineResult?.maxInitCounters || state?.exLoop?.maxInitCounters);
  const buffInstances = [];
  const autoSisterEffects = [];
  const autoSisterPassiveOn = dmg.autoSisterPassive !== false;

  const pushSkillEffectsAsInstances = (sk, meta) => {
    const {
      phase,
      step,
      castTarget = targetGlobalNum,
      castEnemyCount = enemyCountGlobal,
      castCt,
      orderPos,
      castRush,
      sourceLabel,
      casterSlotIndices,
      castSeqNum = 1,
      forcedRemainingCt = null,
      forcedDurationLabel = null,
      forcedAlive = null,
      isAutoSister = false,
      refOverrides = {},
      castPartyMeta = partyMeta,
      healDriveAtCast = false,
      castExBefore = null,
      castSelfEx1Uses = null,
      castSelfEx2Uses = null,
      castAwakeTransitions = null,
      castSashaMochi = null,
      castInkLv = 0,
      castRenki = 0,
      castBurstLv = null,
      castBellLv = null,
      castReincarnationLv = null,
      castDelusionLv = null,
      castCravingLv = null,
      castEnemyStatusCounts = null,
      castStunnedEnemies = null,
      castHpPct = null,
      targetSlotIndices = null,
      stealthAlliesAtCast = null,
    } = meta;

    const liveHpAtCast = castHpPct != null ? Number(castHpPct) : tlFohDefault ? 300 : 100;
    const liveOhAtCast = Math.max(0, liveHpAtCast - 100);
    const summarySlots = [];
    for (const eff of sk.effects || []) {
      const effType = eff.type;
      if (!effType || effType === '不使用') continue;
      if (needsFlameEnemies(sk, eff) && (!meta.castFlameZone || castEnemyCount < 3)) continue;

      const dyn = evaluateDynamicEffectParams(
        sk,
        eff,
        eff.slot,
        castPartyMeta,
        makeCastDmgCtx(castRush, {
          castTarget,
          castExBefore,
          castSeqNum,
          castSelfEx1Uses,
          castSelfEx2Uses,
          castAwakeTransitions,
          castSashaMochi,
          castInkLv,
          castRenki,
          castBurstLv,
          castBellLv,
          castReincarnationLv,
          castDelusionLv,
          castCravingLv,
          castEnemyStatusCounts,
          castStunnedEnemies,
          castOverheal: liveOhAtCast,
        })
      );
      let val = dyn.value;
      const caliber = eff.caliber || '';
      const capVal = eff.cap || 0;
      let refVal = refOverrides[eff.slot] != null ? refOverrides[eff.slot] : dyn.refDefault;

      const swM = caliber.match(/≥(\d+(?:\.\d+)?)⇒(\d+(?:\.\d+)?)/);
      if (swM && refVal >= Number(swM[1])) {
        val = Number(swM[2]);
      }

      const cond = dyn.condition;
      const effCasterSlot =
        !sk.isSister && Array.isArray(casterSlotIndices) && casterSlotIndices.length > 0
          ? castPartyMeta.slots[casterSlotIndices[0]] || null
          : !sk.isSister
          ? castPartyMeta.slots.find((sl) => sl.validCard && sl.char === sk.name && sl.face === sk.title) || null
          : null;
      let durMeta = resolveEffectDurationMeta(sk, eff, effCasterSlot);
      // レティシア|紫炎の呪剣士 EX1: 20CT -> 30CT when 神族/極星学園 >= 3
      if (sk.title === '紫炎の呪剣士' && sk.skill === 'EX1' && eff.slot === 1) {
        const dCt = countMatchingMembers(castPartyMeta.slots, ['神族', '極星学園'], false) >= 3 ? 30 : 20;
        durMeta = { kind: 'ct', durationCt: dCt, label: `${dCt}CT` };
      }
      let alive = true;
      let remainingCt = null;
      let aliveForSlot = null;

      if (forcedAlive !== null) {
        alive = Boolean(forcedAlive);
        remainingCt = forcedRemainingCt;
      } else if (durMeta.kind === 'ct') {
        const elapsed = evalCt - castCt;
        remainingCt = Math.max(0, durMeta.durationCt - elapsed);
        alive = remainingCt > 0;
      } else if (durMeta.kind === 'until_target_acts') {
        // Alive for slot ti iff ti did NOT act in any step strictly between `step` and `evalStep`
        aliveForSlot = [0, 1, 2, 3, 4].map((ti) => {
          for (let k = 0; k < evalIdx; k++) {
            const stMid = steps[k];
            if (stMid.step <= step) continue;
            if ((stMid.actions || []).some((a) => a.slotIdx === ti && a.executed !== '待機' && a.executed !== 'Unison')) {
              return false;
            }
          }
          return true;
        });
        alive = aliveForSlot.some(Boolean);
        remainingCt = null;
      } else if (durMeta.kind === 'next_unison') {
        let consumed = false;
        for (let k = 0; k < evalIdx; k++) {
          const stMid = steps[k];
          if (stMid.step <= step) continue;
          if (stMid.isUnison && !stMid.isWaitStep) {
            consumed = true;
            break;
          }
        }
        alive = !consumed;
        remainingCt = null;
      } else if (durMeta.kind === 'instant_cast') {
        alive = step === evalStep;
        remainingCt = alive ? 1 : 0;
      } else if (durMeta.kind === 'while_awake') {
        alive = true;
        remainingCt = null;
      } else {
        alive = true;
        remainingCt = null;
      }

      const isAcc = caliber.includes('累加型') && !caliber.includes('基准') && caliber.includes('自発動');
      let contrib = 0;
      if (effType === '属性计数') {
        contrib = val;
      } else if (isAcc) {
        const ci0 = casterSlotIndices?.[0];
        const priorAcc = ci0 != null ? initCounters?.perSlot?.[ci0]?.priorAccSeq || 0 : maxInitCounters ? 10 : 0;
        const effSeq = castSeqNum + priorAcc;
        const idxStep = Math.max(0, effSeq - 1);
        const rawStepVal = val * idxStep;
        contrib = capVal > 0 ? Math.min(rawStepVal, capVal) : rawStepVal;
      } else {
        contrib = effectPerCast(sk, eff, val, refVal);
      }
      if (!checkTeamPrerequisites(cond, castPartyMeta)) {
        contrib = 0;
      }
      contrib = Math.round(contrib * 10000) / 10000;

      const markClass = effType === '标记' ? extractMarkClass(cond, caliber, sk.fullText, sk.key) : '';
      const debuffRange =
        effType === '标记' || effType === '易伤' || effType === '别枠被伤'
          ? resolveEffectDebuffRange(sk, eff, cond)
          : sk.range;
      const enemyMask =
        effType === '标记' || effType === '易伤' || effType === '别枠被伤'
          ? resolveDebuffEnemyMask('自动', castTarget,
              debuffRange === '全体' ? enemyCountGlobal : Math.min(enemyCountGlobal, castEnemyCount), debuffRange)
          : [true, true, true, true, true];

      const fohOkNow = Boolean(healDriveAtCast) || Boolean(castPartyMeta.healDriveActive) || liveHpAtCast >= 300;
      const ohOkNow = fohOkNow || liveHpAtCast > 100;
      // EX1 grants the critical damage bonus to the same backmost group as
      // the CT reduction, including all tied allies in a full unison.
      const useCastTargets =
        Array.isArray(targetSlotIndices) && eff.slot === 1 &&
        ((sk.name === 'シスター' && sk.title === 'ここあ' && sk.skill === 'アクティブ') ||
          (sk.key === 'ネーゼマイン《悪戯》|アビストリガー|EX1' && effType === '暴伤'));
      // ヒトリ|はにかみチシャ猫 EX1 #1 (ATK) & EX2 #3 (暴伤): apply to actual stealth allies at cast time
      const useStealthTargets =
        Array.isArray(stealthAlliesAtCast) &&
        sk.title === 'はにかみチシャ猫' &&
        ((sk.skill === 'EX1' && eff.slot === 1) || (sk.skill === 'EX2' && eff.slot === 3));
      const explicitTargets = useCastTargets ? targetSlotIndices : useStealthTargets ? stealthAlliesAtCast : null;
      const appliesTo = explicitTargets
        ? castPartyMeta.slots.map((s) => Boolean(s.validCard && explicitTargets.includes(s.index)))
        : castPartyMeta.slots.map((s) =>
            s.validCard
              ? checkConditionAppliesToSlot(cond, s, casterSlotIndices, castPartyMeta, effType, {
                  healDriveActive: Boolean(healDriveAtCast || castPartyMeta.healDriveActive),
                  fohActive: fohOkNow,
                  ohActive: ohOkNow,
                  slotOverheal: liveOhAtCast,
                  slotCharge: s.timelineAction?.wasCharged ? '有' : '无',
                })
              : false
          );
      const resolvedCondLabel = explicitTargets
        ? explicitTargets
            .filter((ti) => castPartyMeta.slots[ti]?.validCard)
            .map((ti) => castPartyMeta.slots[ti].char)
            .join('/') || '无匹配'
        : formatConditionShortLabel(cond, effType);

      // Reactive barrier-hit ATK buff (クーシェン|空神メイド化計画 EX2 #1): does NOT trigger immediately on cast (0% until barrier hit; 30CT when triggered)
      const isReactiveBarrierBuff = sk.title === '空神メイド化計画' && sk.skill === 'EX2' && eff.slot === 1;
      if (isReactiveBarrierBuff) {
        contrib = 0;
        alive = false;
        remainingCt = 0;
      }

      if (isAutoSister) {
        summarySlots.push({
          slot: eff.slot,
          type: effType,
          value: val,
          refDefault: dyn.refDefault,
          refUsed: refVal,
          conditionDefault: dyn.condition,
          conditionUsed: cond,
          layers: 1,
          contrib,
          markClass,
        });
      }

      if (contrib !== 0 || isReactiveBarrierBuff) {
        const instObj = {
          groupKey: `${sk.key}#${eff.slot}`,
          skillKey: sk.key,
          effSlot: eff.slot,
          sourceLabel,
          phase,
          step,
          castCt,
          orderPos,
          type: effType,
          value: val,
          refUsed: refVal,
          contrib,
          markClass,
          enemyMask,
          appliesTo,
          durationKind: durMeta.kind,
          durationCt: durMeta.durationCt,
          durationLabel: isReactiveBarrierBuff ? `${durMeta.durationCt}CT(护盾被削触发)` : forcedDurationLabel || durMeta.label,
          remainingCt,
          alive,
          aliveForSlot,
          conditionLabel: resolvedCondLabel,
          rawCondition: cond,
          isFixedOne: effType === '标记' || effType === '别枠乘算' || effType === '属性计数',
          isAutoSister,
          isReactivePending: isReactiveBarrierBuff,
        };
        buffInstances.push(instObj);
        // モネ|水着サンタ！？ EX1: 150% -> 225% (+75% bonus) for ディフェンス targets within 自己/右1
        if (sk.title === '水着サンタ！？' && sk.skill === 'EX1' && eff.slot === 1) {
          const defBonusApplies = castPartyMeta.slots.map((s, si) => Boolean(appliesTo[si] && s.profession === 'ディフェンス'));
          if (defBonusApplies.some(Boolean)) {
            buffInstances.push({
              ...instObj,
              groupKey: `${sk.key}#${eff.slot}_def`,
              value: 75,
              contrib: 75,
              appliesTo: defBonusApplies,
              conditionLabel: '自己/右1·DEF',
            });
          }
        }
      }
    }

    if (isAutoSister) {
      autoSisterEffects.push({
        index: -1,
        valid: true,
        isAutoSister: true,
        char: sk.name,
        face: sk.title,
        skill: sk.skill,
        slots: summarySlots,
      });
    }
  };

  // 4A. Sister Passive (チームスキル) — evaluated against live step-S partyMeta
  if (autoSisterPassiveOn) {
    const seenSis = new Set();
    for (const sis of equippedSisters) {
      if (seenSis.has(sis.name)) continue;
      seenSis.add(sis.name);
      const sk = dbIndex.skillByKey.get(`シスター|${sis.name}|チームスキル`);
      if (sk) {
        pushSkillEffectsAsInstances(sk, {
          phase: 'passive',
          step: 0,
          castCt: 0,
          orderPos: -2,
          castRush: evalSt.rushAfter ?? 101,
          sourceLabel: `Sister被动 · ${sis.name}`,
          casterSlotIndices: [],
          isAutoSister: true,
          castPartyMeta: partyMeta,
        });
      }
    }
  }

  // 4B. Chronological EX skill casts, Sister active triggers, 40CT sub-attr/attrCount & Heal Drive 25CT stacks across steps 1..S
  const castSeqBySkillKey = new Map();
  const castEx1BySlot = [0, 1, 2, 3, 4].map((i) => initCounters?.perSlot?.[i]?.priorEx1 ?? (maxInitCounters ? 6 : 0));
  const castEx2BySlot = [0, 1, 2, 3, 4].map((i) => initCounters?.perSlot?.[i]?.priorEx2 ?? (maxInitCounters ? 6 : 0));
  const sisTriggerSeqByName = new Map();
  const priorRakSis = initCounters?.sisterPriorTriggers?.['ラクシャ'] ?? (maxInitCounters ? 2 : 0);
  if (priorRakSis > 0) {
    sisTriggerSeqByName.set('ラクシャ', priorRakSis);
  }
  const chronoSubGrants = [null, null, null, null, null];
  const chronoSkillAttrMap = new Map();
  const healDriveCapPerSkill =
    sp.healDriveCap !== '' && sp.healDriveCap != null && Number.isFinite(Number(sp.healDriveCap))
      ? Math.max(0, Number(sp.healDriveCap))
      : 25;
  const hasNewYearAna = slots.some((s) => s.validCard && s.char === 'アナ' && s.face === '賀正ウェルカム');
  const liveHealDriveCountsBySkill = new Map();
  let healDriveTotalHeal = 0;
  let healDriveTotalLayers = 0;
  let healDriveAtk = 0;
  let lastRafaelEx1Step = null;
  let lastRafaelEx1Ct = -999;
  let hasRafaelEx2Plus = false;
  const weaknessGrants = []; // { step, castCt, orderPos } e.g. サーシャ|雨のち新春晴れ EX2+ (mochi>=7, 1CT)
  // Both passives gain a permanent +5% on triggers 2, 3 and 4. Keep their type,
  // beneficiaries and displayed totals attached to the equipped team skill's own slot.
  const stackingPassives = new Map();
  for (const ae of autoSisterEffects) {
    const slotNo = ae.face === 'ルルカ【Xmas】' ? 2 : ae.face === KOUREI_SISTER ? 3 : null;
    const slot = ae.slots.find((sl) => sl.slot === slotNo);
    if (slot) stackingPassives.set(ae.face, slot);
  }
  const pushSisterPassiveStack = (name, seq, stepNum, castCtNum, phaseStr, orderPosNum) => {
    const slot = stackingPassives.get(name);
    if (!slot || seq < 2 || seq > 4) return;
    const skillKey = `シスター|${name}|チームスキル`;
    const condition = slot.conditionDefault;
    const appliesTo = partyMeta.slots.map((s) =>
      s.validCard ? checkConditionAppliesToSlot(condition, s, [], partyMeta, slot.type, {}) : false
    );
    slot.contrib += 5;
    if (name === KOUREI_SISTER) {
      slot.refDefault = slot.refUsed = seq - 1;
    } else {
      slot.value = slot.contrib;
    }
    buffInstances.push({
      groupKey: `${skillKey}#${slot.slot}_passive_stack`,
      skillKey,
      effSlot: slot.slot,
      sourceLabel: `Sister被动叠层 · ${name}`,
      phase: phaseStr,
      displayPhase: 'passive_stack',
      step: stepNum,
      castCt: castCtNum,
      orderPos: orderPosNum,
      type: slot.type,
      value: 5,
      refUsed: 1,
      contrib: 5,
      markClass: '',
      enemyMask: [true, true, true, true, true],
      appliesTo,
      durationKind: 'permanent',
      durationCt: 0,
      durationLabel: '永续',
      remainingCt: null,
      alive: true,
      aliveForSlot: null,
      conditionLabel: condition,
      isFixedOne: false,
      isAutoSister: true,
    });
  };
  for (const name of stackingPassives.keys()) {
    const prior = initCounters?.sisterPriorTriggers?.[name] ?? (maxInitCounters ? 4 : 0);
    sisTriggerSeqByName.set(name, prior);
    for (let seq = 2; seq <= Math.min(4, prior); seq++) {
      pushSisterPassiveStack(name, seq, 0, 0, 'passive', -2);
    }
  }

  // Sister イレーナ【Xmas】 active: enhance surviving ATK buff layers (+30% value & +30% remaining CT, once per layer)
  const applyIrenaXmasEnhancement = (triggerStep, triggerCt, triggerOrdPos) => {
    for (const b of buffInstances) {
      if (b.type !== '加攻' || b.isAutoSister || b.irenaXmasEnhanced || b.isReactivePending) continue;
      if (b.durationKind !== 'ct' || !(b.durationCt > 0)) continue;
      if (b.contrib === 0 || !b.appliesTo?.some(Boolean)) continue;
      if (b.step > triggerStep) continue;
      if (b.step === triggerStep && b.orderPos > triggerOrdPos) continue;
      const elapsedAtTrigger = triggerCt - b.castCt;
      const remAtTrigger = b.durationCt - elapsedAtTrigger;
      if (remAtTrigger <= 0) continue;
      const addCt = Math.round(remAtTrigger * 0.3);
      const nextDurCt = b.durationCt + addCt;
      const nextRemCt = Math.max(0, nextDurCt - (evalCt - b.castCt));
      b.irenaXmasEnhanced = true;
      b.durationCt = nextDurCt;
      b.durationLabel = `${nextDurCt}CT(+30%)`;
      b.remainingCt = nextRemCt;
      b.alive = nextRemCt > 0;
      b.value = Math.round(((Number(b.value) || 0) + 30) * 10000) / 10000;
      b.contrib = Math.round(((Number(b.contrib) || 0) + 30) * 10000) / 10000;
    }
  };

  const applySisterEvent = (ev, st) => {
    let phase = ev.phase || 'post';
    if (ev.name === PATER_SISTER) {
      // EX gained by the normal attack can buff its follow-up EX, but not that normal attack.
      if (phase === 'post' && ev.beforeEx === true) {
        const action = st.actions?.find((a) => a.orderPos === ev.triggerOrderPos);
        if (action?.executed?.startsWith('EX')) phase = 'cast';
      }
      // Unison EX is credited after the attack, so this crossing cannot buff the unison itself.
      if (phase === 'pre_return') phase = 'post_unison';
    }
    const pre = phase === 'pre';
    const orderPos = ev.triggerOrderPos ?? (pre ? -1 : st.execOrder?.length ?? 0);
    if (ev.name === 'イレーナ【Xmas】') {
      applyIrenaXmasEnhancement(st.step, st.totalCt, orderPos);
      return;
    }
    const sk = dbIndex.skillByKey.get(`シスター|${ev.name}|アクティブ`);
    if (!sk) return;
    const seq = (sisTriggerSeqByName.get(ev.name) || 0) + 1;
    sisTriggerSeqByName.set(ev.name, seq);
    pushSkillEffectsAsInstances(sk, {
      phase,
      step: st.step,
      castTarget: ev.targetEnemy ?? st.targetEnemy,
      castNotes: st.enemyNotes,
      castCt: st.totalCt,
      orderPos,
      castRush: ev.rushAtTrigger ?? (pre ? st.rushBefore : st.rushAfter) ?? 0,
      castStunnedEnemies: ev.stunnedEnemiesAtTrigger ?? null,
      refOverrides: ev.name === PATER_SISTER ? { 3: ev.stunBreaksAtTrigger ?? 0 } : {},
      sourceLabel: `Sister主动 · ${ev.name}`,
      casterSlotIndices: [],
      castSeqNum: seq,
      castPartyMeta: buildCastPartyMeta(st.totalCt, chronoSubGrants, chronoSkillAttrMap, st),
      targetSlotIndices: Array.isArray(ev.targetSlots) ? ev.targetSlots : null,
    });
    pushSisterPassiveStack(ev.name, seq, st.step, st.totalCt, phase, orderPos);
  };

  for (let si = 0; si <= evalIdx; si++) {
    const st = steps[si];
    if (st.isWaitStep && !st.isUnisonWaitStep) continue;

    // Pre-action Sister triggers (including Sister ここあ triggered on a Unison command step!)
    for (const ev of st.sisterEvents || []) {
      if (ev.phase === 'pre') applySisterEvent(ev, st);
    }

    if (st.isWaitStep) continue;

    // EX skill casts in exact intra-unison orderPos
    for (const a of st.actions || []) {
      if (!a.executed || ['普攻', '蓄力', '待機', 'Unison'].includes(a.executed)) continue;
      const slot = slots[a.slotIdx];
      if (!slot?.validCard) continue;
      const sk = dbIndex.skillByKey.get(`${slot.cardKey}|${a.executed}`);
      if (!sk) continue;

      const rawSeq = (castSeqBySkillKey.get(sk.key) || 0) + 1;
      castSeqBySkillKey.set(sk.key, rawSeq);
      const slotPriorCnt = initCounters?.perSlot?.[a.slotIdx] || null;
      const priorForLimited =
        slotPriorCnt?.kind === 'limited_ex2_uses'
          ? a.executed.startsWith('EX2+')
            ? slotPriorCnt.priorEx2Plus || 0
            : a.executed.startsWith('EX2')
            ? slotPriorCnt.priorEx2 || 0
            : 0
          : 0;
      const seq = rawSeq + priorForLimited;
      if (a.executed.startsWith('EX1')) castEx1BySlot[a.slotIdx] += 1;
      else if (a.executed.startsWith('EX2')) castEx2BySlot[a.slotIdx] += 1;

      // Apply priority-activated sub-attribute grants & 属性カウント+1/+2 BEFORE evaluating this skill's own effects
      // (Wiki verified: e.g. アポロ EX1 grants self sub-attr before its own sub-attr ATK buff!)
      const preCastMeta = buildCastPartyMeta(st.totalCt, chronoSubGrants, chronoSkillAttrMap, st);
      const grants = parseSubAttrGrants(sk);
      if (grants.length > 0) {
        const targets = resolveSubAttrGrantTargets(grants, a.slotIdx, preCastMeta.slots, autoPrereqOn);
        for (const t of targets) {
          if (t.slotIdx >= 0 && t.slotIdx < 5 && ATTRIBUTES.includes(t.attr)) {
            chronoSubGrants[t.slotIdx] = { attr: t.attr, castCt: st.totalCt, durationCt: t.durationCt || 40 };
          }
        }
      } else if (sk.subAttrSelf && ATTRIBUTES.includes(sk.subAttrSelf) && skillHasExplicitSubAttrGrant(sk)) {
        chronoSubGrants[a.slotIdx] = { attr: sk.subAttrSelf, castCt: st.totalCt, durationCt: 40 };
      }
      for (const ef of sk.effects || []) {
        if (ef.type === '属性计数' && ef.value > 0) {
          const dm = resolveEffectDurationMeta(sk, ef);
          chronoSkillAttrMap.set(sk.key, { val: ef.value, castCt: st.totalCt, durationCt: dm.durationCt || 40 });
        }
      }
      const liveCastMeta = buildCastPartyMeta(st.totalCt, chronoSubGrants, chronoSkillAttrMap, st);

      if (slot.char === 'ラファエロ' && slot.face === 'カリスマ藝術家') {
        if (a.executed === 'EX1') {
          lastRafaelEx1Step = st.step;
          lastRafaelEx1Ct = st.totalCt;
        } else if (a.executed.startsWith('EX2+')) {
          hasRafaelEx2Plus = true;
        }
      }

      pushSkillEffectsAsInstances(sk, {
        phase: 'cast',
        step: st.step,
        castTarget: a.targetEnemy ?? st.targetEnemy,
        castNotes: st.enemyNotes,
        castEnemyCount: a.enemyCount,
        castCt: st.totalCt,
        orderPos: a.orderPos != null ? a.orderPos : 0,
        castRush: a.rushAtSkill != null ? a.rushAtSkill : st.rushAfter ?? 0,
        sourceLabel: `${slot.char} ${a.executed}`,
        casterSlotIndices: [a.slotIdx],
        castSeqNum: seq,
        castPartyMeta: liveCastMeta,
        targetSlotIndices: a.backmostCritTargets,
        stealthAlliesAtCast: Array.isArray(a.stealthAlliesAtCast) ? a.stealthAlliesAtCast : null,
        healDriveAtCast: Boolean(a.healDriveActiveAtCast),
        castExBefore: a.exBeforeAction != null ? a.exBeforeAction : st.exBefore,
        castSelfEx1Uses: castEx1BySlot[a.slotIdx],
        castSelfEx2Uses: castEx2BySlot[a.slotIdx],
        castAwakeTransitions: a.awakeTransitionsAtCast ?? null,
        castSashaMochi: a.sashaMochiAtCast ?? null,
        castInkLv: a.inkLvAtCast ?? 0,
        castFlameZone: a.flameZoneAtCast,
        castRenki: a.renkiAtCast ?? 0,
        castBurstLv: a.burstLvAtCast ?? null,
        castBellLv: a.bellLvAtCast ?? null,
        castReincarnationLv: a.reincarnationLvAtCast ?? null,
        castDelusionLv: a.delusionLvAtCast ?? null,
        castCravingLv: a.cravingLvAtCast ?? null,
        castEnemyStatusCounts: a.enemyStatusAtCast || null,
        castHpPct: a.partyHpPctBeforeCast != null ? a.partyHpPctBeforeCast : st.partyHpPctAfter,
      });
      if (slot.cardKey === NEW_YEAR_PATER && a.executed === 'EX2+' && distinctProfessions >= 4) {
        weaknessGrants.push({ step: st.step, castCt: st.totalCt, orderPos: a.orderPos ?? 0,
          enemy: a.targetEnemy ?? a.inkTarget ?? newYearTarget(dmg.slots[a.slotIdx], st.targetEnemy ?? targetGlobalNum) });
      }
      if (slot.face === '雨のち新春晴れ' && a.executed === 'EX2+' && (a.sashaMochiAtCast || 0) >= 7) {
        weaknessGrants.push({ step: st.step, castCt: st.totalCt, orderPos: a.orderPos != null ? a.orderPos : 0 });
      }
      if (slot.cardKey === 'ラファエロ|カリスマ藝術家' && a.executed.startsWith('EX2+')) {
        for (const enemy of lilyWeakEnemies(a.executed, a.lilyEnemiesAtCast, st.enemyNotes ?? enemyNotes, a.enemyCount ?? enemyCountGlobal)) {
          weaknessGrants.push({ step: st.step, castCt: st.totalCt, orderPos: a.orderPos ?? 0, enemy });
        }
      }
      // Special: 蘭美|バニーサンタ EX2 2回目以降 self ATK+300% (1CT) when timeline casts base EX2 >= 2 times (including prior EX2 count)
      if (slot.face === 'バニーサンタ' && a.executed === 'EX2' && castEx2BySlot[a.slotIdx] >= 2) {
        const sk2 = dbIndex.skillByKey.get(`${slot.cardKey}|EX2（2回目以降）`);
        const eff2 = sk2?.effects?.find((e) => e.slot === 2);
        if (eff2) {
          buffInstances.push({
            groupKey: `${sk.key}#2_use2`,
            skillKey: sk.key,
            effSlot: 2,
            sourceLabel: `${slot.char} EX2(2回目以降)`,
            phase: 'cast',
            step: st.step,
            castCt: st.totalCt,
            orderPos: a.orderPos != null ? a.orderPos : 0,
            type: '加攻',
            value: 300,
            refUsed: 1,
            contrib: 300,
            markClass: '',
            enemyMask: [true, true, true, true, true],
            appliesTo: slots.map((sl) => sl.index === a.slotIdx),
            durationKind: 'ct',
            durationCt: 1,
            durationLabel: '1CT',
            remainingCt: Math.max(0, 1 - (evalCt - st.totalCt)),
            alive: evalCt - st.totalCt < 1,
            aliveForSlot: null,
            conditionLabel: '自己',
            isFixedOne: false,
            isAutoSister: false,
          });
        }
      }

      // Heal Drive 25CT per-cast team ATK buff (×1.5 of heal%) when HEAL ally casts a heal EX while Heal Drive is active
      const healSpec = slot.profession === 'ヒール' ? resolveSkillHealSpec(sk) : null;
      if (hasNewYearAna && a.healDriveActiveAtCast && a.isHealEx && healSpec) {
        const elapsed = evalCt - st.totalCt;
        const remCt = Math.max(0, 25 - elapsed);
        const alive = remCt > 0;
        const perCastHeal = calcPerCastHealPct(healSpec, liveCastMeta.slots, liveCastMeta.totalAttrCount);
        const perCastAtk = Math.round(perCastHeal * 1.5 * 100) / 100;
        if (perCastAtk > 0) {
          let countedAlive = alive;
          if (alive) {
            const prevCnt = liveHealDriveCountsBySkill.get(sk.key) || 0;
            if (prevCnt >= healDriveCapPerSkill) {
              countedAlive = false;
            } else {
              liveHealDriveCountsBySkill.set(sk.key, prevCnt + 1);
              healDriveTotalHeal += perCastHeal;
              healDriveTotalLayers += 1;
              healDriveAtk = Math.round((healDriveAtk + perCastAtk) * 100) / 100;
            }
          }
          buffInstances.push({
            groupKey: `HD|${sk.key}`,
            skillKey: 'アナ|賀正ウェルカム|賀正状態',
            effSlot: 1,
            sourceLabel: `ヒールドライブ (${slot.char} ${a.executed})`,
            phase: 'cast',
            step: st.step,
            castCt: st.totalCt,
            orderPos: a.orderPos != null ? a.orderPos : 0,
            type: '加攻',
            contrib: perCastAtk,
            markClass: '',
            enemyMask: [true, true, true, true, true],
            appliesTo: slots.map((sl) => sl.validCard),
            durationKind: 'ct',
            durationCt: 25,
            durationLabel: '25CT',
            remainingCt: remCt,
            alive: countedAlive,
            aliveForSlot: null,
            conditionLabel: '全队',
            isFixedOne: false,
            isAutoSister: false,
          });
        }
      }
    }

    // Post-action & post-unison Sister active triggers
    for (const ev of st.sisterEvents || []) {
      if (ev.phase !== 'pre') applySisterEvent(ev, st);
    }
  }

  // 4C. Active Awake / Star Mark / Zone / Level states at step S
  const pushStateSkill = (ownerSlot, skillName, extraMeta = {}) => {
    if (!ownerSlot?.validCard) return;
    const sk = dbIndex.skillByKey.get(`${ownerSlot.cardKey}|${skillName}`);
    if (!sk) return;
    pushSkillEffectsAsInstances(sk, {
      phase: 'state',
      step: 0,
      castCt: evalCt,
      orderPos: -1,
      castRush: evalSt.rushAfter ?? 0,
      sourceLabel: `${ownerSlot.char} ${skillName}`,
      casterSlotIndices: [ownerSlot.index],
      ...extraMeta,
    });
  };

  if (snap.starMark && snap.starMark.lv > 0) {
    const owner = slots[snap.starMark.ownerIdx] || slots.find((s) => s.validCard && s.char === 'ルヴィネ' && s.face === '新たなる女神の器');
    pushStateSkill(owner, `元素の星紋LV${snap.starMark.lv}`, {
      forcedAlive: true,
      forcedRemainingCt: snap.starMark.remainingCt,
      forcedDurationLabel: '40CT',
    });
  }
  if (snap.enlightenment && snap.enlightenment.lv > 0) {
    const owner = slots[snap.enlightenment.ownerIdx] || slots.find((s) => s.validCard && s.char === 'メルエル《極光》' && s.face === 'サーヴァントノヴァ');
    pushStateSkill(owner, `天啓LV${snap.enlightenment.lv}`, { forcedAlive: true, forcedRemainingCt: null, forcedDurationLabel: '常驻累加' });
  }
  if (snap.glory && snap.glory.lv > 0) {
    const owner = slots[snap.glory.ownerIdx] || slots.find((s) => s.validCard && s.char === 'クラウディア' && s.face === '生誕祭の聖衣');
    pushStateSkill(owner, `威光LV${snap.glory.lv}`, { forcedAlive: true, forcedRemainingCt: snap.glory.remainingCt, forcedDurationLabel: '40CT' });
  }
  if (snap.suppression && snap.suppression.lv > 0) {
    const owner = slots[snap.suppression.ownerIdx] || slots.find((s) => s.validCard && s.char === '聖沙' && s.face === 'サマーエクラエル');
    pushStateSkill(owner, `制圧LV${snap.suppression.lv}`, { forcedAlive: true, forcedRemainingCt: snap.suppression.remainingCt, forcedDurationLabel: '30CT' });
  }
  if (snap.collapse && snap.collapse.lv > 0) {
    const owner = slots[snap.collapse.ownerIdx] || slots.find((s) => s.validCard && s.char === 'レイラ' && s.face === '最後のコラプサー');
    pushStateSkill(owner, `崩壊LV${snap.collapse.lv}`, { forcedAlive: true, forcedRemainingCt: snap.collapse.remainingCt, forcedDurationLabel: '30CT' });
  }
  if (snap.overRush) {
    const owner = slots[snap.overRush.ownerIdx] || slots.find((s) => s.validCard && s.char === 'リィベル' && s.face === '書を照らす光');
    const r = evalSt.rushAfter ?? 0;
    pushStateSkill(owner, 'オーバーラッシュ', {
      forcedAlive: true,
      forcedRemainingCt: snap.overRush.remainingCt,
      forcedDurationLabel: '25CT',
      refOverrides: r > 100 ? { 1: Math.min(200, r - 100) } : {},
    });
  }
  if (flameZone) {
    const owner = slots[flameZone.ownerIdx] || slots.find((s) => s.validCard && s.cardKey === FLAME_KOUREI);
    pushStateSkill(owner, '焔界', { forcedAlive: true, forcedRemainingCt: flameZone.remainingCt, forcedDurationLabel: '40CT' });
  }
  if (snap.gluttonyFeast && snap.gluttonyFeast.stackCount > 0) {
    const owner = slots[snap.gluttonyFeast.ownerIdx] || slots.find((s) => s.validCard && s.char === 'サラン《暴食》' && s.face === '甘い幸せの魔将');
    for (let gi = 0; gi < snap.gluttonyFeast.stackCount; gi++) {
      pushStateSkill(owner, '暴食状態', { forcedAlive: true, forcedRemainingCt: snap.gluttonyFeast.remainingCt || 10, forcedDurationLabel: '10CT' });
    }
  }
  for (const tb of snap.timedAwakeBuffStacks || []) {
    const owner = slots[tb.slotIdx];
    pushStateSkill(owner, tb.skillName, { forcedAlive: true, forcedRemainingCt: tb.remainingCt, forcedDurationLabel: '20CT' });
  }
  for (let fi = 0; fi < (snap.festivePresentAtkBuffs || []).length; fi++) {
    const fb = snap.festivePresentAtkBuffs[fi];
    const targetSlot = slots[fb.slotIdx];
    if (!targetSlot?.validCard) continue;
    buffInstances.push({
      groupKey: `festive_present_atk_${fb.slotIdx}_${fi}`,
      skillKey: 'ヴィーナス|祝祭のフィクサー|祝祭状態',
      effSlot: 1,
      sourceLabel: `ヴィーナス 祝祭礼物(${targetSlot.char})`,
      phase: 'state',
      step: evalStep,
      castCt: evalCt,
      orderPos: -1,
      type: '加攻',
      value: 100,
      refUsed: 1,
      contrib: 100,
      markClass: '',
      enemyMask: [true, true, true, true, true],
      appliesTo: slots.map((sl) => sl.index === fb.slotIdx),
      durationKind: 'ct',
      durationCt: 20,
      durationLabel: '20CT',
      remainingCt: fb.remainingCt,
      alive: fb.remainingCt > 0,
      aliveForSlot: null,
      conditionLabel: `${targetSlot.char}(礼物接触)`,
      isFixedOne: false,
      isAutoSister: false,
    });
  }
  // Permanent while-awake state buffs (e.g. サーヴァント状態 ATK+300%, 怠惰状態, ナギサ状態, 烈火状態, etc.)
  for (let i = 0; i < 5; i++) {
    const uAfter = evalSt.uniqueStateAfter?.[i];
    if (!uAfter || !slots[i]?.validCard) continue;
    const stateName = uAfter.name;
    if (['神楽状態', '花火状態', '賀正状態', '暴食状態'].includes(stateName)) continue;
    const actOnS = actOnEvalBySlot.get(i);
    const awakeForBurst = actOnS ? Boolean(actOnS.wasAwakeAtCast) : Boolean(uAfter.active);
    if (awakeForBurst) {
      pushStateSkill(slots[i], stateName, { forcedAlive: true, forcedRemainingCt: null, forcedDurationLabel: '觉醒中' });
    }
  }
  // Note: ラファエロ EX1 百合の蕾 / 百合の花 only boosts ラファエロ's own EX2/EX2+ skill rate (600->630/660%, 750->795/855%)
  // and EX2+ weakness grant — it is NOT a team-wide independent mark vulnerability, so we do NOT push it as a 标记 buff.

  // 5. Moment-aware effect aggregator (respects CT expiration AND exact intra-unison orderPos!)
  function isVisibleAt(inst, slotIdx, moment) {
    if (!inst.alive) return false;
    if (inst.aliveForSlot && !inst.aliveForSlot[slotIdx]) return false;
    if (inst.skillKey === `${FLAME_KOUREI}|焔界` && (moment.kind === 'normal' || moment.kind === 'skill')) {
      return Boolean(actOnEvalBySlot.get(slotIdx)?.flameZoneAtCast);
    }
    if (inst.phase === 'passive' || inst.phase === 'state' || inst.step < evalStep) return true;
    // Same step (inst.step === evalStep)
    if (inst.phase === 'pre') return true;
    if (inst.phase === 'cast') {
      if (inst.durationKind === 'instant_cast') {
        return moment.kind === 'skill' && inst.orderPos === moment.orderPos;
      }
      if (moment.kind === 'normal') return inst.orderPos < moment.orderPos;
      if (moment.kind === 'skill') return inst.orderPos <= moment.orderPos;
      return true; // unison / standing
    }
    if (inst.phase === 'post') {
      if (moment.kind === 'normal' || moment.kind === 'skill') return inst.orderPos < moment.orderPos;
      return true; // unison / standing
    }
    if (inst.phase === 'post_unison') {
      return moment.kind === 'standing';
    }
    return true;
  }

  function sumEffectAt(type, slotIdx, moment, enemyIdx = null) {
    if (type === '标记') {
      const bestByClass = new Map();
      let unnamedSum = 0;
      for (const e of buffInstances) {
        if (e.type !== '标记') continue;
        if (!isVisibleAt(e, slotIdx, moment)) continue;
        if (!e.appliesTo[slotIdx]) continue;
        if (enemyIdx != null && !e.enemyMask[enemyIdx]) continue;
        if (e.markClass) {
          const prev = bestByClass.get(e.markClass) || 0;
          if (e.contrib > prev) bestByClass.set(e.markClass, e.contrib);
        } else {
          unnamedSum += e.contrib;
        }
      }
      let total = unnamedSum;
      for (const v of bestByClass.values()) total += v;
      return total;
    }

    if (type === '别枠乘算') {
      const bestByGroup = new Map();
      for (const e of buffInstances) {
        if (e.type !== '别枠乘算') continue;
        if (!isVisibleAt(e, slotIdx, moment)) continue;
        if (!e.appliesTo[slotIdx]) continue;
        if (enemyIdx != null && !e.enemyMask[enemyIdx]) continue;
        bestByGroup.set(e.groupKey, Math.max(bestByGroup.get(e.groupKey) || 0, e.contrib));
      }
      let total = 0;
      for (const v of bestByGroup.values()) total += v;
      return total;
    }

    let total = 0;
    for (const e of buffInstances) {
      if (e.type !== type) continue;
      if (!isVisibleAt(e, slotIdx, moment)) continue;
      if (!e.appliesTo[slotIdx]) continue;
      if (enemyIdx != null && !e.enemyMask[enemyIdx]) continue;
      total += e.contrib;
    }
    return total;
  }

  const enemyMarkTotals = [0, 1, 2, 3, 4].map((ei) => {
    const best = new Map();
    let unnamed = 0;
    for (const e of buffInstances) {
      if (e.type !== '标记' || !e.alive || !e.enemyMask[ei]) continue;
      if (e.markClass) best.set(e.markClass, Math.max(best.get(e.markClass) || 0, e.contrib));
      else unnamed += e.contrib;
    }
    let s = unnamed;
    for (const v of best.values()) s += v;
    return s;
  });

  // 6. Per-character damage evaluation at exact intra-unison orderPos
  const leaderIdx =
    evalSt.leaderIdx != null && evalSt.leaderIdx >= 0 && evalSt.leaderIdx < 5
      ? evalSt.leaderIdx
      : (evalSt.actions && evalSt.actions.length > 0 && evalSt.actions[0].slotIdx >= 0 && evalSt.actions[0].slotIdx < 5)
      ? evalSt.actions[0].slotIdx
      : 0;
  const charResults = [];
  for (let i = 0; i < 5; i++) {
    const s = slots[i];
    const ds = dmg.slots[i] || {};
    const actObj = s.timelineAction;
    const enemyCount =
      ds.enemyOverride !== '' && ds.enemyOverride != null && Number.isFinite(Number(ds.enemyOverride))
        ? Math.max(1, Math.min(5, Math.floor(Number(ds.enemyOverride))))
        : enemyCountGlobal;
    const tgtNum = s.acting && !s.isChargeAct ? Math.min(enemyCount, targetGlobalNum) : 0;

    const skillMoment = s.acting ? { kind: 'skill', orderPos: s.orderPos } : { kind: 'standing' };
    const normalMoment = s.acting ? { kind: 'normal', orderPos: s.orderPos } : { kind: 'standing' };
    const unisonMoment = { kind: 'unison' };

    const baseAtk = roundUp(s.baseAtk);
    const selfAtkAdd = Number(ds.selfAtkBuff) || 0;
    const chargeAdd = actObj
      ? actObj.wasSuperCharged
        ? 200
        : actObj.wasCharged
        ? 50
        : 0
      : 0;
    const normalChargeAdd = actObj
      ? actObj.attackedWithSuperCharge
        ? 200
        : actObj.attackedWithCharge
        ? 50
        : 0
      : 0;

    if (s.validCard && s.cardKey === NEW_YEAR_KOUREI) {
      const us = evalSt.uniqueStateAfter?.[i];
      s.swordDance = swordDanceStats(actObj?.renkiAtCast ?? us?.renki ?? 0, Boolean(actObj?.wasAwakeAtCast ?? us?.active));
    }
    const swordAtk = s.swordDance?.atk || 0;
    const skillAtkBuff = sumEffectAt('加攻', i, skillMoment) + swordAtk;
    const totalAtkPct = selfAtkAdd + chargeAdd + skillAtkBuff;
    const atkMult = 1 + totalAtkPct / 100;
    const effAtk = roundUp(baseAtk * atkMult);

    const normalAtkBuff = sumEffectAt('加攻', i, normalMoment) + swordAtk;
    const normalEffAtk = roundUp(baseAtk * (1 + (selfAtkAdd + normalChargeAdd + normalAtkBuff) / 100));

    const swordAfter = s.swordDance && actObj
      ? swordDanceStats(actObj.renkiAfterSkill ?? s.swordDance.renki, actObj.swordDanceAfterSkill ?? s.swordDance.active)
      : null;
    const unisonAtkBuff = sumEffectAt('加攻', i, unisonMoment) + (swordAfter?.atk ?? swordAtk);
    const unisonEffAtk = roundUp(baseAtk * (1 + (selfAtkAdd + chargeAdd + unisonAtkBuff) / 100));

    // Real-time RUSH from timeline at skill & normal moments
    const liveSkillRush = actObj ? actObj.rushAtSkill ?? evalSt.rushAfter ?? 0 : evalSt.rushAfter ?? 0;
    const liveNormalRush = actObj ? actObj.rushBeforeAction ?? evalSt.rushBefore ?? 0 : evalSt.rushBefore ?? 0;

    let rate = 0;
    let varBonus = 0;
    let skillHits = 0;
    let skillRange = '无';
    const liveSkillHpPct =
      actObj?.partyHpPctBeforeCast != null
        ? Number(actObj.partyHpPctBeforeCast)
        : evalSt?.partyHpPctAfter != null
        ? Number(evalSt.partyHpPctAfter)
        : tlFohDefault
        ? 300
        : 100;
    const liveSkillOh = Math.max(0, liveSkillHpPct - 100);
    if (s.activeSkill) {
      const liveDelusionLv = actObj?.delusionLvAtCast ?? evalSt?.extraStates?.delusionLv ?? null;
      const liveCravingLv = actObj?.cravingLvAtCast ?? evalSt?.extraStates?.cravingLv ?? null;
      const liveBellLv = actObj?.bellLvAtCast ?? evalSt?.extraStates?.bellLv ?? null;
      rate = evaluateDynamicSkillRate(
        s.activeSkill,
        partyMeta,
        makeCastDmgCtx(liveSkillRush, {
          castTarget: tgtNum,
          castExBefore: actObj?.exBeforeAction ?? evalSt.exBefore,
          castSeqNum: castSeqBySkillKey.get(s.activeSkill.key) || 1,
          castSelfEx1Uses: castEx1BySlot[i],
          castSelfEx2Uses: castEx2BySlot[i],
          castDelusionLv: liveDelusionLv,
          castInkLv: actObj?.inkLvAtCast,
          castRenki: actObj?.renkiAtCast,
          castCravingLv: liveCravingLv,
          castBellLv: liveBellLv,
          castEnemyStatusCounts: actObj?.enemyStatusAtCast || null,
          castOverheal: liveSkillOh,
        }),
        dbIndex
      );
      const vt = s.activeSkill.varType;
      if (vt && s.activeSkill.varCoef) {
        const refInput =
          vt === 'OH'
            ? liveSkillOh
            : vt === 'EX'
            ? actObj?.spent ?? 0
            : vt === 'USE'
            ? s.activeSkill.title === '星降らしの魔法使い' && s.activeSkill.skill === 'EX2+' && actObj?.awakeTransitionsAtCast != null
              ? Math.max(1, actObj.awakeTransitionsAtCast)
              : (castSeqBySkillKey.get(s.activeSkill.key) || 1) + (initCounters?.perSlot?.[i]?.priorAccSeq || 0)
            : liveSkillRush;
        const rawVar = s.activeSkill.varCoef * refInput;
        varBonus = s.activeSkill.varCap > 0 ? Math.min(rawVar, s.activeSkill.varCap) : rawVar;
      }
      let extraHits = resolveAutoExtraHits(s.activeSkill, {
        wasCharged: Boolean(actObj?.wasCharged),
        overheal: liveSkillOh,
        healDriveActive: Boolean(actObj?.healDriveActiveAtCast || partyMeta.healDriveActive),
        castSelfEx1Uses: castEx1BySlot[i],
        sashaMochi: actObj?.sashaMochiAtCast ?? evalSt?.extraStates?.sashaMochi ?? null,
        reincarnationLv: actObj?.reincarnationLvAtCast ?? evalSt?.extraStates?.reincarnationLv ?? null,
        enemyStatusCounts: actObj?.enemyStatusAtCast || null,
      });
      let extraHitsInvalid = false;
      let stepEhMismatch = null;
      let stepEhLegacyUnscoped = null;
      const stepEhRes = resolveStepExtraHitsEntry(ds, evalStep, s.activeSkill.skill);
      if (stepEhRes.applied) {
        extraHits = stepEhRes.value;
      } else if (stepEhRes.invalid) {
        extraHitsInvalid = true;
      } else if (stepEhRes.mismatch) {
        stepEhMismatch = stepEhRes.mismatch;
      } else if (stepEhRes.legacyUnscoped) {
        stepEhLegacyUnscoped = stepEhRes.legacyUnscoped;
      } else if (ds.extraHits !== '' && ds.extraHits != null) {
        const parsedEh = Number(ds.extraHits);
        if (Number.isInteger(parsedEh) && parsedEh >= 0) extraHits = parsedEh;
        else extraHitsInvalid = true;
      }
      s._stepExtraHitsMismatch = stepEhMismatch;
      s._stepExtraHitsLegacyUnscoped = stepEhLegacyUnscoped;
      skillHits = resolveEffectiveBaseHits(s.activeSkill, s) + extraHits;
      let resolvedRange = s.activeSkill.range || '单体';
      if (resolvedRange === 'レーン' && s.activeSkill.fullText) {
        const mLane = s.activeSkill.fullText.match(/対象とその左右(\d+)レーン/);
        if (mLane) resolvedRange = `目标+左右${mLane[1]}`;
      }
      skillRange = resolvedRange;
      s._extraHitsInvalid = extraHitsInvalid;
      s._unknownRange = s.activeSkill.rate > 0 && !isKnownAttackRange(skillRange);
    }

    const accType = s.effectiveOverEnchant || '无';
    const accVal = Math.max(0, Number(s.effectiveOverEnchantVal) || 0);
    const accCrit = accType === '暴伤' ? Math.min(accVal, 50) : 0;
    const accElem = accType === '克制' ? Math.min(accVal, 35) : 0;
    const accStun = accType === '眩晕' ? Math.min(accVal, 50) : 0;
    const accUnison = accType === '合击' ? Math.min(accVal, 300) : 0;

    const calcMultsAt = (moment, rushVal, enemy = tgtNum) => {
      const rushPct = calcRushPercent(rushVal);
      const critBuff = sumEffectAt('暴伤', i, moment);
      const gearCrit = s.equipInfo?.equipCritDmg || 0;
      const critical = actObj?.critical ?? (ds.crit === '是');
      const critPct = critical ? 150 + critBuff + accCrit + gearCrit : 100;
      const elemBuff = sumEffectAt('属性伤害', i, moment);
      const hasWeaknessGrantNow = weaknessGrants.some((wg) => {
        if (wg.enemy && wg.enemy !== enemy) return false;
        if (evalCt - wg.castCt >= 1) return false;
        if (wg.step < evalStep) return true;
        if (moment.kind === 'normal') return wg.orderPos < moment.orderPos;
        if (moment.kind === 'skill') return wg.orderPos <= moment.orderPos;
        return true;
      });
      const elemPct =
        ds.element === '有利' || s.effectiveGod || hasWeaknessGrantNow
          ? 150 + elemBuff + accElem
          : ds.element === '不利'
          ? 50
          : 100;
      const zone = moment.kind === 'unison' ? inkZone : actObj?.inkZoneAtCast;
      const coverage = resolveInkCoverage(zone, enemyNotes, enemy, dmg.inkAssumeInside);
      // The full simulation knows each enemy's status at impact. Quick mode
      // keeps its original slot flag and independent unison overrides.
      const stunned = evalSt.stunLanes?.[enemy - 1] ?? (ds.stun === '是');
      const inkBonus = stunned ? coverage.bonus : 0;
      const stunBuff = sumEffectAt('眩晕加算', i, moment) + coverage.bonus;
      const stunPct = stunned ? 200 + stunBuff + accStun : 100;
      const boostPct = 100 + sumEffectAt('BOOST', i, moment);
      const indepMult = 100 + sumEffectAt('别枠乘算', i, moment);
      const indepTaken = 100 + sumEffectAt('别枠被伤', i, moment);
      const jSidePct = (indepMult * indepTaken) / 100;
      const otherMult =
        (rushPct / 100) * (critPct / 100) * (elemPct / 100) * (stunPct / 100) * (boostPct / 100) * (jSidePct / 100);
      return { rushPct, critBuff, critPct, elemBuff, elemPct, inkBonus, inkStatus: coverage.status,
        inkPotential: coverage.bonus, stunBuff, stunPct, boostPct, jSidePct, otherMult };
    };

    const skM = calcMultsAt(skillMoment, liveSkillRush);
    const nmM = calcMultsAt(normalMoment, liveNormalRush);
    const uniM = calcMultsAt(unisonMoment, evalSt.rushAfter ?? 0);
    const laneWeakness = weaknessGrants.some((wg) => wg.enemy && evalCt - wg.castCt < 1);
    if (leaderIdx === i && (inkZone || laneWeakness || evalSt.stunLanes)) {
      uniM.lanes = enemyNotes.map((_, k) => calcMultsAt(unisonMoment, evalSt.rushAfter ?? 0, k + 1));
    }

    const mcInfo = resolveSlotMechCut(ds, s, state.raid, i, skillRange, dmg.autoRaidMechCut !== false);
    const mechCut = mcInfo.skillMechCut;
    const normalMechCut = mcInfo.normalMechCut;
    const unisonMechCut = mcInfo.unisonMechCut;
    const enemyRed = Number(ds.enemyReduction) || 0;

    const { skillBaseRate, skillTotalRate, skillMin, skillExp, skillMax, perEnemy } = calculateSkillByEnemy({
      skill: s.activeSkill, skillRange, skillHits, rate, varBonus, tgtNum, enemyCount, enemyNotes,
      effAtk, otherMult: skM.otherMult, mechCut, enemyRed,
      laneMults: actObj?.inkZoneAtCast || laneWeakness || actObj?.lilyEnemiesAtCast || evalSt.stunLanes
        ? (k) => calcMultsAt(skillMoment, liveSkillRush, k) : null,
      lilyLanes: actObj?.lilyEnemiesAtCast,
      effectAt: (type, enemy) => sumEffectAt(type, i, skillMoment, enemy),
    });

    let normalExp = 0;
    if (s.acting && !s.isChargeAct && s.validCard && tgtNum >= 1 && tgtNum <= enemyCount) {
      const nmMark = sumEffectAt('标记', i, normalMoment, tgtNum - 1);
      const nmVuln = sumEffectAt('易伤', i, normalMoment, tgtNum - 1) - enemyRed;
      const nmDeb = ((100 + nmMark) / 100) * ((100 + nmVuln) / 100) * 100;
      const paPer = normalEffAtk * 1 * nmM.otherMult * (nmDeb / 100);
      if (paPer > 0) {
        normalExp = normalMechCut >= 100 ? 1 : roundUp(((paPer * (100 - normalMechCut)) / 100) * 1.005);
      }
    }

    const autoUniBonus = s.isUnisonParticipant && unisonCount >= 2 ? sumEffectAt('合击增幅', i, unisonMoment) + accUnison : 0;
    const manualUniBonus = Number(ds.unisonBonus) || 0;

    charResults.push({
      index: i,
      slot: s,
      baseAtk,
      skillAtkBuff,
      totalAtkPct,
      atkMult,
      effAtk,
      normalEffAtk,
      unisonEffAtk,
      liveSkillRush,
      liveNormalRush,
      skillBaseRate,
      varBonus,
      skillTotalRate,
      skillHits,
      skillRange,
      rushPct: skM.rushPct,
      critPct: skM.critPct,
      elemBuff: skM.elemBuff,
      elemPct: skM.elemPct,
      stunBuff: skM.stunBuff,
      stunPct: skM.stunPct,
      boostPct: skM.boostPct,
      jSidePct: skM.jSidePct,
      otherMult: skM.otherMult,
      unisonMults: uniM,
      mechCut,
      normalMechCut,
      unisonMechCut,
      mechCutSource: mcInfo.mechCutSource,
      isRaidAdv: mcInfo.isRaidAdv,
      enemyRed,
      enemyCount,
      targetEnemy: tgtNum,
      perEnemy,
      skillMin,
      skillExp,
      skillMax,
      normalExp,
      autoUniBonus,
      accUnison,
      accCrit,
      accElem,
      accStun,
      manualUniBonus,
      totalUniBonus: s.isUnisonParticipant ? autoUniBonus + manualUniBonus : 0,
    });
  }

  // 7. Unison Attack Calculation on step S (uses real step leader, unison participants, unison-moment buffs & step-end RUSH!)
  const leaderRes = charResults[leaderIdx];
  const anyInvalidParticipant = charResults.some((c) => c.slot.isUnisonParticipant && c.slot.invalidSkill);

  let unisonStatus = '可计算';
  if (unisonCount < 2) unisonStatus = '本步非合击（单人行动）';
  else if (!leaderRes.slot.isUnisonParticipant) unisonStatus = '领队未参与合击';
  else if (anyInvalidParticipant) unisonStatus = '请检查技能选择';

  const uniTotalAtk = charResults.reduce((acc, c) => acc + (c.slot.isUnisonParticipant ? c.unisonEffAtk : 0), 0);
  const uniHeadMult = UNISON_DMG_MULT[Math.min(5, unisonCount)] || 0;
  const uniRushVal = evalSt.rushAfter ?? 0;
  const uniRushPct = calcRushPercent(uniRushVal);
  const uniBonusSum = charResults.reduce((acc, c) => acc + c.totalUniBonus, 0);
  const uniBonusMult = 1 + uniBonusSum / 100;

  const leaderAccType = leaderRes.slot.effectiveOverEnchant || '无';
  const leaderAccVal = Math.max(0, Number(leaderRes.slot.effectiveOverEnchantVal) || 0);
  const leaderAccElem = leaderAccType === '克制' ? Math.min(leaderAccVal, 35) : 0;
  const leaderAccStun = leaderAccType === '眩晕' ? Math.min(leaderAccVal, 50) : 0;

  const unisonEnemies = [];
  let uniMin = 0;
  let uniExp = 0;
  let uniMax = 0;

  for (let k = 0; k < 5; k++) {
    const ue = (dmg.unison?.enemies && dmg.unison.enemies[k]) || {};
    const markPct = sumEffectAt('标记', leaderIdx, { kind: 'unison' }, k);
    const leaderUniM = leaderRes.unisonMults.lanes?.[k] ?? leaderRes.unisonMults;
    const vulnPct = sumEffectAt('易伤', leaderIdx, { kind: 'unison' }, k) - leaderRes.enemyRed;

    const uElemChoice = ue.element || '跟随领队';
    const elemPct =
      uElemChoice === '跟随领队'
        ? leaderUniM.elemPct
        : uElemChoice === '有利' || leaderRes.slot.effectiveGod ||
          weaknessGrants.some((wg) => wg.enemy === k + 1 && evalCt - wg.castCt < 1)
        ? 150 + leaderUniM.elemBuff + leaderAccElem
        : uElemChoice === '不利'
        ? 50
        : 100;

    const uStunChoice = evalSt.stunLanes ? '跟随领队' : (ue.stun || '跟随领队');
    const stunPct =
      uStunChoice === '跟随领队'
        ? leaderUniM.stunPct
        : uStunChoice === '是'
        ? 200 + leaderUniM.stunBuff + leaderAccStun
        : 100;

    const cut =
      ue.mechCut !== '' && ue.mechCut != null && Number.isFinite(Number(ue.mechCut))
        ? Number(ue.mechCut)
        : leaderRes.unisonMechCut ?? leaderRes.mechCut;

    let raw = 0;
    if (unisonStatus === '可计算' && k + 1 <= enemyCountGlobal) {
      const per =
        ((uniTotalAtk * uniHeadMult) / enemyCountGlobal) *
        uniBonusMult *
        (uniRushPct / 100) *
        (leaderUniM.boostPct / 100) *
        (leaderUniM.jSidePct / 100) *
        (elemPct / 100) *
        (stunPct / 100) *
        (1 + markPct / 100) *
        (1 + vulnPct / 100);
      raw = per <= 0 ? 0 : cut >= 100 ? 1 : per * (1 - cut / 100);
    }

    const mn = cut >= 100 ? raw : roundUp(raw * 1);
    const ex = cut >= 100 ? raw : roundUp(raw * 1.005);
    const mx = cut >= 100 ? raw : roundUp(raw * 1.01);

    uniMin += mn;
    uniExp += ex;
    uniMax += mx;

    unisonEnemies.push({
      enemy: k + 1,
      ...(inkZone ? {
        inkBonus: uStunChoice === '跟随领队' ? leaderUniM.inkBonus : uStunChoice === '是' ? leaderUniM.inkPotential : 0,
        inkStatus: leaderUniM.inkStatus,
      } : {}),
      markPct,
      vulnPct,
      elemPct,
      stunPct,
      cut,
      min: mn,
      exp: ex,
      max: mx,
    });
  }

  // 8. Aggregate Buff Coverage & Real Duration Report grouped by (groupKey)
  const groupedBuffMap = new Map();
  for (const inst of buffInstances) {
    let g = groupedBuffMap.get(inst.groupKey);
    if (!g) {
      g = {
        groupKey: inst.groupKey,
        skillKey: inst.skillKey,
        sourceLabel: inst.sourceLabel,
        phase: inst.displayPhase || inst.phase,
        type: inst.type,
        durationKind: inst.durationKind,
        durationCt: inst.durationCt,
        durationLabel: inst.durationLabel,
        conditionLabel: inst.conditionLabel,
        isFixedOne: inst.isFixedOne,
        isAutoSister: inst.isAutoSister,
        appliesTo: inst.appliesTo,
        totalCasts: 0,
        liveLayers: 0,
        unmetCasts: 0,
        unmetReason: '',
        expiredCasts: 0,
        liveContrib: 0,
        samplePerCast: inst.contrib,
        sampleVal: inst.value,
        sampleRef: inst.refUsed,
        minRemCt: null,
        maxRemCt: null,
        lastCastStep: inst.step,
        lastCastCt: inst.castCt,
      };
      groupedBuffMap.set(inst.groupKey, g);
    }
    g.totalCasts += 1;
    g.samplePerCast = inst.contrib;
    g.lastCastStep = Math.max(g.lastCastStep, inst.step);
    g.lastCastCt = Math.max(g.lastCastCt, inst.castCt);
    const hasApplicableTarget = Array.isArray(inst.appliesTo) ? inst.appliesTo.some(Boolean) : true;
    if (inst.alive && hasApplicableTarget) {
      g.liveLayers += 1;
      if (inst.isFixedOne) g.liveContrib = Math.max(g.liveContrib, inst.contrib);
      else g.liveContrib = Math.round((g.liveContrib + inst.contrib) * 100) / 100;
      if (inst.remainingCt != null) {
        g.minRemCt = g.minRemCt == null ? inst.remainingCt : Math.min(g.minRemCt, inst.remainingCt);
        g.maxRemCt = g.maxRemCt == null ? inst.remainingCt : Math.max(g.maxRemCt, inst.remainingCt);
      }
    } else if (inst.alive && !hasApplicableTarget) {
      g.unmetCasts += 1;
      const rc = String(inst.rawCondition || '');
      if (rc.includes('@FOH')) g.unmetReason = '需满过量治疗(300%HP)';
      else if (rc.includes('@OH')) g.unmetReason = '需过量治疗(>100%HP)';
      else if (rc.includes('@CHARGED') || rc.includes('@CHG')) g.unmetReason = '需蓄力状态';
      else if (!g.unmetReason) g.unmetReason = '当前无适用目标';
      if (inst.remainingCt != null && g.liveLayers === 0) {
        g.minRemCt = g.minRemCt == null ? inst.remainingCt : Math.min(g.minRemCt, inst.remainingCt);
        g.maxRemCt = g.maxRemCt == null ? inst.remainingCt : Math.max(g.maxRemCt, inst.remainingCt);
      }
    } else {
      g.expiredCasts += 1;
    }
  }
  const buffEntries = [...groupedBuffMap.values()].sort((a, b) => {
    const rankA = a.liveLayers > 0 ? 0 : a.unmetCasts > 0 ? 1 : 2;
    const rankB = b.liveLayers > 0 ? 0 : b.unmetCasts > 0 ? 1 : 2;
    if (rankA !== rankB) return rankA - rankB;
    const phaseRank = { cast: 0, post: 1, pre: 1, post_unison: 1, state: 2, passive_stack: 3, passive: 3 };
    const pa = phaseRank[a.phase] ?? 2;
    const pb = phaseRank[b.phase] ?? 2;
    if (pa !== pb) return pa - pb;
    return b.liveContrib - a.liveContrib;
  });

  const liveBuffCount = buffEntries.filter((e) => e.liveLayers > 0).length;
  const unmetBuffCount = buffEntries.filter((e) => e.liveLayers === 0 && e.unmetCasts > 0).length;
  const expiredBuffCount = buffEntries.filter((e) => e.liveLayers === 0 && e.unmetCasts === 0 && e.expiredCasts > 0).length;

  const totalSkillExp = charResults.reduce((a, c) => a + c.skillExp, 0);
  const totalNormalExp = charResults.reduce((a, c) => a + c.normalExp, 0);
  const grandTotalExp = totalSkillExp + totalNormalExp + uniExp;
  const partyHpSum = slots.reduce((a, s) => a + (s.validCard ? s.hp : 0), 0);

  return {
    sourceMode: 'timeline',
    partyMeta,
    inkZone,
    flameZone,
    stepEndInkZone: snap.inkZone ?? null,
    stepEndFlameZone: snap.flameZone ?? null,
    enemyCountGlobal,
    defaultTargetNum,
    targetGlobalNum,
    targetClampedFrom,
    enemyNotes,
    targetNotes,
    healDrive: {
      active: Boolean(snap.healDrive || healDriveTotalLayers > 0),
      layers: healDriveTotalLayers,
      totalHeal: healDriveTotalHeal,
      atkBonus: healDriveAtk,
    },
    enemyMarkTotals,
    evaluatedRecords: [],
    autoSisterEffects,
    autoSisterPassiveOn,
    charResults,
    unison: {
      status: unisonStatus,
      count: unisonCount,
      leaderIndex: leaderIdx,
      leaderName: leaderRes.slot.char,
      rush: uniRushVal,
      totalAtk: uniTotalAtk,
      headMult: uniHeadMult,
      bonusSum: uniBonusSum,
      enemies: unisonEnemies,
      min: uniMin,
      exp: uniExp,
      max: uniMax,
    },
    totals: {
      skillExp: totalSkillExp,
      normalExp: totalNormalExp,
      unisonExp: uniExp,
      grandTotalExp,
      partyHpSum,
    },
    timelineEval: {
      evalStep,
      evalCt,
      targetOverride: evalSt.targetOverride ?? null,
      totalSteps: steps.length,
      totalAxisCt: steps[steps.length - 1]?.totalCt ?? evalCt,
      execOrder: evalSt.execOrder || [],
      leaderIdx,
      rushBefore: evalSt.rushBefore ?? 0,
      rushAfter: evalSt.rushAfter ?? 0,
      liveBuffCount,
      unmetBuffCount,
      expiredBuffCount,
      buffEntries,
      buffInstances,
    },
  };
}

export function evaluateTimelineDamage(dbIndex, state, timelineResult, evalStep = null, opts = {}) {
  const res = evaluateTimelineStepCore(dbIndex, state, timelineResult, evalStep);
  if (opts.includeStepSummaries !== false && timelineResult?.steps?.length > 0 && res.timelineEval) {
    const stepSummaries = [];
    let axisGrandTotal = 0;
    let peakStep = null;
    for (const st of timelineResult.steps) {
      const sub = st.step === res.timelineEval.evalStep ? res : evaluateTimelineStepCore(dbIndex, state, timelineResult, st.step);
      const summary = {
        step: st.step,
        targetEnemy: sub.targetGlobalNum,
        totalCt: st.totalCt,
        dt: st.dt,
        rushAfter: st.rushAfter ?? 0,
        isUnison: Boolean(st.isUnison && !st.isWaitStep),
        actionsLabel: (st.actions || []).map((a) => `${a.char}:${a.executed}`).join(' / ') || '待機',
        liveBuffCount: sub.timelineEval?.liveBuffCount || 0,
        skillExp: sub.totals.skillExp,
        normalExp: sub.totals.normalExp,
        unisonExp: sub.totals.unisonExp,
        grandTotalExp: sub.totals.grandTotalExp,
        peakAtkPct: Math.max(...sub.charResults.map((c) => (c.slot.acting ? Math.round(c.atkMult * 100) : 0)), 0),
      };
      stepSummaries.push(summary);
      axisGrandTotal += summary.grandTotalExp;
      if (!peakStep || summary.grandTotalExp > peakStep.grandTotalExp) peakStep = summary;
    }
    res.timelineEval.stepSummaries = stepSummaries;
    res.timelineEval.axisGrandTotal = axisGrandTotal;
    res.timelineEval.peakStep = peakStep;
  }
  return res;
}
