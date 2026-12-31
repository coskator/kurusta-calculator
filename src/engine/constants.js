// Core Twinkle Star Knights (クルスタ) game mechanics constants
// Verified against Wiki (戦闘の手引き / CT・重さ・ノックバック) & Excel v2.1.5

export const APP_AUTHOR = '科斯卡特';
export const APP_AUTHOR_HANDLE = 'Coskat';
export const APP_VERSION = '3.3.4';
export const DATA_DATE = '2027-01-01';

export const ATTRIBUTES = ['炎', '水', '雷', '光', '闇'];
export const RACES = ['人間', '神族', '魔族'];
export const PROFESSIONS = ['アタック', 'ディフェンス', 'ヒール', 'スピード', 'サポート'];
export const ATTACK_TYPES = ['斬撃', '打撃', '魔法'];
export const BELONGINGS = [
  '新星学園', '流星学園', '流星学園附属', '守護天使', 'ネビュラ', 'コラプサー', '極星学園',
];

export const MARK_CLASSES = [
  '標的', '融解', '極冷', '帯電', '聖痕', '審判',
  '裂傷', '破砕', '魔障', '崩壊', '制圧', '百合の蕾', '百合の花', '混沌',
];

export const EFFECT_TYPES = [
  '加攻', '暴伤', '易伤', '标记', '属性伤害', '眩晕加算',
  '被伤减免', '别枠被伤', '别枠乘算', 'BOOST', '属性计数', '合击增幅', '不使用',
];

// Accessory Normal Enchant (通常エンチャント, 3 slots) & Over-Enchant (オーバーエンチャント, 1 slot) specs
// Verified against Kurusta Wiki (エンチャント / オーバーエンチャント GOD max values across all 5 professions)
export const NORMAL_ENCHANT_SPECS = [
  { id: '无', label: '无词条', max: 0, def: 0, unit: '', desc: '未选择普通词条' },
  { id: 'ATK', label: '基础ATK%', max: 14, def: 14, unit: '%', desc: 'ATKアップ（单槽GOD满14%，通常3槽不可重复；与超附魔叠加最高34%）' },
  { id: 'HP', label: '基础HP%', max: 14, def: 14, unit: '%', desc: 'HPアップ（单槽GOD满14%，通常3槽不可重复；与超附魔叠加最高34%）' },
  { id: '初期EX', label: '初期EX+', max: 28, def: 28, unit: '', desc: 'EXアップ（战斗开始EX，单槽GOD满+28；与超附魔叠加最高+68）' },
  { id: '普攻RUSH', label: '普攻RUSH+1', max: 80, def: 80, unit: '%', desc: '通常攻撃ラッシュ+1確率（单槽GOD满80%，通常3槽不可重复）' },
  { id: '暴击率', label: '暴击率%', max: 14, def: 14, unit: '%', desc: 'クリティカルアップ（单槽GOD满14%，通常3槽不可重复）' },
  { id: '被伤减免', label: '被伤减免%', max: 14, def: 14, unit: '%', desc: '被ダメージ軽減（单槽GOD满14%，通常3槽不可重复）' },
];

export const NORMAL_ENCHANT_BY_ID = Object.fromEntries(NORMAL_ENCHANT_SPECS.map((s) => [s.id, s]));

export function getAvailableNormalEnchants(normalSlots, slotIdx) {
  const usedByOthers = new Set(
    (normalSlots || [])
      .map((s, idx) => (idx !== slotIdx && s && s.type && s.type !== '无' ? s.type : null))
      .filter(Boolean)
  );
  return NORMAL_ENCHANT_SPECS.filter((sp) => sp.id === '无' || !usedByOthers.has(sp.id));
}

export const OVER_ENCHANT_SPECS = [
  { id: '无', label: '无超附魔', scope: '全', area: 'none', max: 0, def: 0, unit: '', desc: '未装备超附魔' },
  // ATK 专用
  { id: '眩晕', label: '眩晕伤+%', scope: 'ATK', area: 'damage', max: 50, def: 50, unit: '%', desc: '相手スタン時ダメージ倍率アップ（ATK专用，GOD满50%）' },
  { id: '暴伤', label: '暴击伤+%', scope: 'ATK', area: 'damage', max: 50, def: 50, unit: '%', desc: 'クリティカルダメージ倍率アップ（ATK专用，GOD满50%）' },
  // SUP 专用
  { id: 'EX减费', label: 'EX消费-', scope: 'SUP', area: 'loop', max: 10, def: 10, unit: '', desc: 'EXスキル消費EX量減少（SUP专用，GOD满-10）' },
  { id: '合击EX', label: '合击EX+', scope: 'SUP', area: 'loop', max: 15, def: 15, unit: '', desc: 'ユニゾンアタック時EX増加（SUP专用，GOD满+15，合击全员叠加）' },
  // SPD 专用
  { id: '开局RUSH', label: '开局RUSH+', scope: 'SPD', area: 'loop', max: 10, def: 10, unit: '', desc: '出撃時ラッシュ数増加（SPD专用，GOD满+10，全队叠加）' },
  { id: '最速CT', label: '最速CT抽選', scope: 'SPD', area: 'loop', max: 100, def: 100, unit: '%', desc: '行動CT最速値抽選（SPD专用，GOD满100%，排轴按最小CT计）' },
  // HEAL 专用
  { id: '开局OH', label: '开局过量治疗%', scope: 'HEAL', area: 'util', max: 150, def: 150, unit: '%', desc: '出撃時オーバーヒール（HEAL专用，GOD满150%）' },
  { id: '合击回血', label: '合击回血%', scope: 'HEAL', area: 'util', max: 30, def: 30, unit: '%', desc: 'ユニゾンアタック時HP回復（HEAL专用，GOD满30%）' },
  // DEF 专用
  { id: '受击EX', label: '受击EX+', scope: 'DEF', area: 'loop', max: 10, def: 10, unit: '', desc: '被ダメージ時EX増加（DEF专用，GOD满+10）' },
  { id: '受击加攻', label: '受击ATK+%', scope: 'DEF', area: 'damage', max: 60, def: 60, unit: '%', desc: '被ダメージ時ATKアップ20CT（DEF专用，GOD满60%）' },
  // 全职业共通超附魔
  { id: '克制', label: '有利属+%', scope: '全', area: 'damage', max: 35, def: 35, unit: '%', desc: '有利属性ダメージ倍率アップ（全职业，GOD满35%）' },
  { id: '合击', label: '合击伤+%', scope: '全', area: 'damage', max: 300, def: 300, unit: '%', desc: 'ユニゾンアタックダメージ倍率アップ（全职业，GOD满300%，全员叠加）' },
  { id: '3合缩CT', label: '3合缩CT%', scope: '全', area: 'loop', max: 20, def: 20, unit: '%', desc: '3体以上ユニゾン後行動CT短縮(1CT)（全职业，GOD满20%，不低于5CT）' },
  { id: '蓄攻EX', label: '蓄攻EX+', scope: '全', area: 'loop', max: 10, def: 10, unit: '', desc: 'チャージ攻撃時EX増加（全职业，GOD满+10 EX）' },
  { id: '超HP', label: '超·基础HP%', scope: '全', area: 'stat', max: 20, def: 20, unit: '%', desc: 'オーバーエンチャント HPアップ（全职业，GOD满20%，与通常槽叠加最高34%）' },
  { id: '超ATK', label: '超·基础ATK%', scope: '全', area: 'stat', max: 20, def: 20, unit: '%', desc: 'オーバーエンチャント ATKアップ（全职业，GOD满20%，与通常槽叠加最高34%）' },
  { id: '超EX', label: '超·初期EX+', scope: '全', area: 'loop', max: 40, def: 40, unit: '', desc: 'オーバーエンチャント EXアップ（全职业，GOD满+40，与通常槽叠加最高+68）' },
  { id: '超普攻RUSH', label: '超·普攻RUSH+1', scope: '全', area: 'loop', max: 100, def: 100, unit: '%', desc: 'オーバーエンチャント 通常攻撃ラッシュ+1確率（全职业，GOD满100%）' },
  { id: '超暴击率', label: '超·暴击率%', scope: '全', area: 'stat', max: 20, def: 20, unit: '%', desc: 'オーバーエンチャント クリティカルアップ（全职业，GOD满20%）' },
  { id: '超减伤', label: '超·被伤减免%', scope: '全', area: 'stat', max: 20, def: 20, unit: '%', desc: 'オーバーエンチャント 被ダメージ軽減（全职业，GOD满20%）' },
  { id: '乱斗EX', label: '乱斗胜利EX+', scope: '全', area: 'loop', max: 30, def: 30, unit: '', desc: 'ランブル勝利時EX増加（全职业，GOD满+30）' },
];

export const OVER_ENCHANT_BY_ID = Object.fromEntries(OVER_ENCHANT_SPECS.map((s) => [s.id, s]));

const PROF_TO_SCOPE = {
  アタック: 'ATK',
  ATK: 'ATK',
  スピード: 'SPD',
  SPD: 'SPD',
  サポート: 'SUP',
  SUP: 'SUP',
  ヒール: 'HEAL',
  HEAL: 'HEAL',
  ディフェンス: 'DEF',
  DEF: 'DEF',
};

export function getOverEnchantsForProfession(profession, currentId = '无') {
  const scope = PROF_TO_SCOPE[profession];
  if (!scope) return OVER_ENCHANT_SPECS;
  const filtered = OVER_ENCHANT_SPECS.filter((sp) => sp.scope === '全' || sp.scope === scope);
  if (currentId && currentId !== '无' && !filtered.some((sp) => sp.id === currentId)) {
    const cur = OVER_ENCHANT_BY_ID[currentId];
    if (cur) return [filtered[0], { ...cur, offProfession: true }, ...filtered.slice(1)];
  }
  return filtered;
}

/**
 * Default GOD-max accessory enchants by profession:
 * - ATK : 眩晕增伤(50%) + ATK(14%) + HP(14%) + 普攻RUSH(80%)
 * - SPD : 克制倍率(35%) + ATK(14%) + HP(14%) + 普攻RUSH(80%)
 * - SUP : EX减费(10)    + ATK(14%) + HP(14%) + 普攻RUSH(80%)
 * - HEAL: 超HP(20%)     + HP(14%)  + ATK(14%) + 普攻RUSH(80%)
 * - DEF : 克制倍率(35%) + ATK(14%) + HP(14%) + 普攻RUSH(80%)
 */
export function getDefaultEnchantsForProfession(profession) {
  const scope = PROF_TO_SCOPE[profession];
  if (!scope) {
    return {
      enchantType: '无',
      enchantVal: 0,
      normalEnchants: [
        { type: '无', val: 0 },
        { type: '无', val: 0 },
        { type: '无', val: 0 },
      ],
    };
  }
  if (scope === 'ATK') {
    return {
      enchantType: '眩晕',
      enchantVal: 50,
      normalEnchants: [
        { type: 'ATK', val: 14 },
        { type: 'HP', val: 14 },
        { type: '普攻RUSH', val: 80 },
      ],
    };
  }
  if (scope === 'SUP') {
    return {
      enchantType: 'EX减费',
      enchantVal: 10,
      normalEnchants: [
        { type: 'ATK', val: 14 },
        { type: 'HP', val: 14 },
        { type: '普攻RUSH', val: 80 },
      ],
    };
  }
  if (scope === 'HEAL') {
    return {
      enchantType: '超HP',
      enchantVal: 20,
      normalEnchants: [
        { type: 'HP', val: 14 },
        { type: 'ATK', val: 14 },
        { type: '普攻RUSH', val: 80 },
      ],
    };
  }
  // SPD & DEF
  return {
    enchantType: '克制',
    enchantVal: 35,
    normalEnchants: [
      { type: 'ATK', val: 14 },
      { type: 'HP', val: 14 },
      { type: '普攻RUSH', val: 80 },
    ],
  };
}

/**
 * Aggregate a character slot's 3 Normal Enchants + 1 Over-Enchant into concrete stat, damage, and loop modifiers.
 * Supports both new 3-slot `normalEnchants` array and legacy flat fields (`enchantAtkPct`, `enchantHpPct`, etc.).
 */
export function resolveMemberEnchants(member = {}, damageSlot = null, loopMemberCfg = null) {
  const m = member || {};
  const ds = damageSlot || {};
  const cfg = loopMemberCfg || {};

  // Normalize 3 normal enchant slots (game rule: the 3 normal slots CANNOT have duplicate types!)
  let normalSlots;
  if (Array.isArray(m.normalEnchants)) {
    const seenTypes = new Set();
    normalSlots = [0, 1, 2].map((idx) => {
      const s = m.normalEnchants[idx] || {};
      let type = s.type || '无';
      if (type !== '无' && seenTypes.has(type)) {
        type = '无';
      } else if (type !== '无') {
        seenTypes.add(type);
      }
      const spec = NORMAL_ENCHANT_BY_ID[type];
      const rawVal = s.val !== '' && s.val != null ? Number(s.val) : spec ? spec.def : 0;
      const val = type === '无' ? 0 : Math.max(0, Math.min(spec ? spec.max : 999, Number.isFinite(rawVal) ? rawVal : 0));
      return { type, val };
    });
  } else {
    normalSlots = [
      { type: '无', val: 0 },
      { type: '无', val: 0 },
      { type: '无', val: 0 },
    ];
  }

  let atkPct = 0;
  let hpPct = 0;
  let exInit = 0;
  let critRatePct = 0;
  let dmgCutPct = 0;
  let normalRushProb = 0;

  if (Array.isArray(m.normalEnchants)) {
    for (const s of normalSlots) {
      if (s.type === 'ATK') atkPct += s.val;
      else if (s.type === 'HP') hpPct += s.val;
      else if (s.type === '初期EX') exInit += s.val;
      else if (s.type === '普攻RUSH') normalRushProb += s.val;
      else if (s.type === '暴击率') critRatePct += s.val;
      else if (s.type === '被伤减免') dmgCutPct += s.val;
    }
  } else {
    // Backward compatibility with flat legacy fields
    atkPct = Math.max(0, Math.min(14, Number(m.enchantAtkPct) || 0));
    hpPct = Math.max(0, Math.min(14, Number(m.enchantHpPct) || 0));
    exInit = Math.max(0, Math.min(28, Number(m.enchantExInit ?? cfg.enchantExInit) || 0));
    if (m.enchantNormalRush ?? cfg.enchantNormalRush) normalRushProb = 80;
  }

  // Over-Enchant (1 slot)
  // Once a team member explicitly defines `enchantType` (including '无'), NEVER fall back to
  // legacy global `damageSlot.enchantType` (prevents cross-team enchant leakage across slots).
  // Only fall back when `m.enchantType === undefined` (e.g. legacy v2.1.5 Oracle fixtures).
  const hasExplicitMemberOver = Object.prototype.hasOwnProperty.call(m, 'enchantType') && m.enchantType !== undefined;
  const hasCfgOver = cfg.enchantType && cfg.enchantType !== '无';
  const overType = hasExplicitMemberOver
    ? m.enchantType || '无'
    : hasCfgOver
    ? cfg.enchantType
    : ds.enchantType || '无';
  const overSpec = OVER_ENCHANT_BY_ID[overType];
  const rawOverVal = hasExplicitMemberOver
    ? m.enchantVal
    : hasCfgOver
    ? cfg.enchantVal
    : ds.enchantVal;
  const overVal =
    overType === '无'
      ? 0
      : Math.max(
          0,
          Math.min(
            overSpec ? overSpec.max : 300,
            rawOverVal !== '' && rawOverVal != null && Number.isFinite(Number(rawOverVal))
              ? Number(rawOverVal)
              : overSpec
              ? overSpec.def
              : 0
          )
        );

  // Merge common stat/loop Over-Enchants into unified totals
  if (overType === '超ATK') atkPct += overVal;
  if (overType === '超HP') hpPct += overVal;
  if (overType === '超EX') exInit += overVal;
  if (overType === '超普攻RUSH') normalRushProb += overVal;
  if (overType === '超暴击率') critRatePct += overVal;
  if (overType === '超减伤') dmgCutPct += overVal;

  normalRushProb = Math.min(100, normalRushProb);

  return {
    normalSlots,
    overType,
    overVal,
    atkPct: Math.min(34, atkPct),
    hpPct: Math.min(34, hpPct),
    exInit: Math.min(68, exInit),
    critRatePct: Math.min(34, critRatePct),
    dmgCutPct: Math.min(34, dmgCutPct),
    normalRushProb,
    normalRushBonus: normalRushProb >= 50 ? 1 : 0,
    // Damage Over-Enchants
    critDmgPct: overType === '暴伤' ? overVal : 0,
    elemDmgPct: overType === '克制' ? overVal : 0,
    stunDmgPct: overType === '眩晕' ? overVal : 0,
    unisonDmgPct: overType === '合击' ? overVal : 0,
    // Loop Over-Enchants (All / SPD / SUP / DEF / HEAL)
    unison3CtPct: overType === '3合缩CT' ? overVal : 0,
    chargedAtkEx: overType === '蓄攻EX' ? overVal : 0,
    startRush: overType === '开局RUSH' ? overVal : 0,
    fastestCt: overType === '最速CT' && overVal > 0,
    exCostReduce: overType === 'EX减费' ? overVal : 0,
    unisonExGain: overType === '合击EX' ? overVal : 0,
    startOverhealPct: overType === '开局OH' ? overVal : 0,
    unisonHealPct: overType === '合击回血' ? overVal : 0,
    defHitExGain: overType === '受击EX' ? overVal : 0,
    defHitAtkPct: overType === '受击加攻' ? overVal : 0,
    rumbleWinEx: overType === '乱斗EX' ? overVal : 0,
  };
}

// Cards whose unique accessory grants 属性カウント+1 without team prerequisite
// Verified directly against Wiki「装飾品一覧」
export const ACC_ATTR_COUNT_CARDS = [
  'ルヴィネ|新たなる女神の器',          // ルヴィネの首飾り
  'フェニエル《鳳凰》|阿吽の不死鳥',     // フェニエルの胸飾り
  'リア|トロピカルミエル',              // リアのプルメリア
  '聖沙|サマーエクラエル',              // 聖沙のハイビスカス
  '梨緒|霹靂の射手',                    // 梨緒のヘッドガード
  'アニマ《極天》|極天アルケミスト',     // アニマの帽子
  'アポロ|流星ライダー',                // アポロのベルト
  'アポロ|プリティドール',              // アポロの鹿角カチューシャ
  'ヒルディオーネ《螺旋》|千変超化の戦姫', // ヒルディオーネのティアラ
];

export function countAccessoryAttrBonus(slotsOrMembers) {
  const seen = new Set();
  const cards = [];
  for (const s of slotsOrMembers || []) {
    if (!s || s.validCard === false || s.valid === false) continue;
    const key = s.cardKey || (s.char && s.face ? `${s.char}|${s.face}` : '');
    if (key && ACC_ATTR_COUNT_CARDS.includes(key) && !seen.has(key)) {
      seen.add(key);
      cards.push({ key, char: s.char || key.split('|')[0], face: s.face || key.split('|')[1] || '' });
    }
  }
  return { count: seen.size, cards };
}

// Unison attack damage headcount correction (2..5 participants)
export const UNISON_DMG_MULT = { 0: 0, 1: 0, 2: 1.1, 3: 1.2, 4: 1.3, 5: 1.5 };

// EX Gauge & Action CT Mechanics (Wiki verified)
export const EX_GAUGE_MAX = 400;
export const EX_UP_SKILL_CAP = 300; // Skill buff EX上昇 cap; base + equip are uncapped
export const CT_SHORTEN_FLOOR = 5;  // Minimum action CT after % shortening
export const NOTES_ADVANCE_FLOOR = 1; // Notes advance cannot push past 1CT

// Action EX gain divisor: gain = Math.ceil((100 + effectiveExUp) / divisor)
export const EX_ACTION_DIVISOR = {
  normal: 3.75,        // 通常攻撃
  charge: 1.5,         // チャージ選択
  chargedNormal: 3.0,  // チャージ状態の通常攻撃 (+25% over normal)
  rumbleWin: 5.0,      // ランブル勝利
  hitTaken: 10.0,      // 被ダメージ (非DEF)
};

export const UNISON_EX_PER_MEMBER = 40; // 2人+80 / 3人+120 / 4人+160 / 5人+200

// Base charge return CT by profession
export const CHARGE_BASE_CT = {
  'ディフェンス': 7,
  'DEF': 7,
  'ヒール': 8,
  'HEAL': 8,
  'アタック': 9,
  'ATK': 9,
  'サポート': 10,
  'SUP': 10,
  'スピード': 12,
  'SPD': 12,
};

// Rocket Start opening notes advance
export const ROCKET_START_ADVANCE = {
  PERFECT: 10,
  GOOD: 6,
  OK: 3,
  NONE: 0,
};

// Official growth tiers (Lv100, 親愛度LV30) verified from Wiki 星騎士強化 & 301-card MAX tables
// Star multipliers relative to ★5 base: HP/ATK ★3=1.4/2.5 (0.56), ★4=1.95/2.5 (0.78, predicted), ★5~C3=1.0
// EX & EX上昇 multipliers relative to ★5 base: ★3=3/4 (0.75), ★4=3.5/4 (0.875, predicted), ★5~C3=1.0
export const GROWTH_TIER_KEYS = ['★3', '★4', '★5', 'C1', 'C2', 'C3'];

export const GROWTH_TIERS = {
  '★3': { label: '★3 (Lv100)', starStatMult: 1.4 / 2.5, starExMult: 3 / 4, exCostReducePct: 0, atkPct: 0, spdExUp: 0, supExInit: 0, healHpPct: 0, defDmgCut: 0, defStunCut: 0, predicted: false },
  '★4': { label: '★4 (Lv100·推算)', starStatMult: 1.95 / 2.5, starExMult: 3.5 / 4, exCostReducePct: 5, atkPct: 2, spdExUp: 2, supExInit: 5, healHpPct: 5, defDmgCut: 2, defStunCut: 1, predicted: true },
  '★5': { label: '★5 (Lv100)', starStatMult: 1.0, starExMult: 1.0, exCostReducePct: 10, atkPct: 5, spdExUp: 5, supExInit: 10, healHpPct: 10, defDmgCut: 4, defStunCut: 2, predicted: false },
  C1:   { label: '★5 + C1', starStatMult: 1.0, starExMult: 1.0, exCostReducePct: 10, atkPct: 10, spdExUp: 10, supExInit: 15, healHpPct: 15, defDmgCut: 7, defStunCut: 3, predicted: false },
  C2:   { label: '★5 + C2', starStatMult: 1.0, starExMult: 1.0, exCostReducePct: 10, atkPct: 15, spdExUp: 15, supExInit: 20, healHpPct: 20, defDmgCut: 10, defStunCut: 4, predicted: false },
  C3:   { label: '★5 + C3 (满练)', starStatMult: 1.0, starExMult: 1.0, exCostReducePct: 10, atkPct: 25, spdExUp: 25, supExInit: 30, healHpPct: 30, defDmgCut: 15, defStunCut: 5, predicted: false },
};

/**
 * Compute/predict a character card's Lv100 (親愛度LV30, no equipment/accessory) stats
 * for any growth tier: ★3 / ★4 / ★5 / C1 / C2 / C3.
 * Anchored directly to Wiki MAX (LV100 + 親愛度LV30 + C3)实测值.
 */
export function resolveCardTierStats(card, tierKey = 'C3') {
  const tier = GROWTH_TIERS[tierKey] || GROWTH_TIERS.C3;
  const c3 = GROWTH_TIERS.C3;
  const st = card && card.stats;
  if (!st) {
    return {
      tier: tierKey,
      hp: 0,
      atk: 0,
      exInit: 40,
      exUp: 100,
      ctMin: 15,
      ctMax: 19,
      crit: 6.0,
      exCostReducePct: tier.exCostReducePct,
      predicted: tier.predicted,
    };
  }

  const prof = card.profession || '';
  const isAtk = prof === 'アタック' || prof === 'ATK';
  const isSpd = prof === 'スピード' || prof === 'SPD';
  const isSup = prof === 'サポート' || prof === 'SUP';
  const isHeal = prof === 'ヒール' || prof === 'HEAL';

  if (tierKey === 'C3') {
    const c3HpMult = 1 + 0.1 + (isHeal ? c3.healHpPct / 100 : 0);
    const c3AtkMult = 1 + 0.1 + (isAtk ? c3.atkPct / 100 : 0);
    return {
      tier: 'C3',
      hp: st.hp,
      atk: st.atk,
      hpRawBase: st.hp / c3HpMult,
      hpMultBase: c3HpMult,
      atkRawBase: st.atk / c3AtkMult,
      atkMultBase: c3AtkMult,
      exInit: st.exInit,
      exUp: st.exUp,
      ctMin: st.ctMin,
      ctMax: st.ctMax,
      crit: st.crit,
      exCostReducePct: c3.exCostReducePct,
      predicted: false,
    };
  }

  // Strip C3 ability & affection (+10%) from Wiki MAX (C3) to recover pure ★5 Lv100 base
  const c3HpMult = 1 + 0.1 + (isHeal ? c3.healHpPct / 100 : 0);
  const c3AtkMult = 1 + 0.1 + (isAtk ? c3.atkPct / 100 : 0);
  const hp5Base = st.hp / c3HpMult;
  const atk5Base = st.atk / c3AtkMult;

  const exInit5Base = Math.max(0, st.exInit - (isSup ? c3.supExInit : 0));
  const exUp5Base = Math.max(0, st.exUp - (isSpd ? c3.spdExUp : 0));

  // Scale to target star tier, then apply affection (+10%) + target tier's profession ability
  const targetHpMult = 1 + 0.1 + (isHeal ? tier.healHpPct / 100 : 0);
  const targetAtkMult = 1 + 0.1 + (isAtk ? tier.atkPct / 100 : 0);

  const hpRawBase = hp5Base * tier.starStatMult;
  const atkRawBase = atk5Base * tier.starStatMult;
  const hp = Math.round(hpRawBase * targetHpMult);
  const atk = Math.round(atkRawBase * targetAtkMult);
  const exInit = Math.round(exInit5Base * tier.starExMult) + (isSup ? tier.supExInit : 0);
  const exUp = Math.round(exUp5Base * tier.starExMult) + (isSpd ? tier.spdExUp : 0);

  return {
    tier: tierKey,
    hp,
    atk,
    hpRawBase,
    hpMultBase: targetHpMult,
    atkRawBase,
    atkMultBase: targetAtkMult,
    exInit,
    exUp,
    ctMin: st.ctMin,
    ctMax: st.ctMax,
    crit: st.crit,
    exCostReducePct: tier.exCostReducePct,
    predicted: tier.predicted,
  };
}

// Standard maxed Weapon (ATK+648, EX上昇+30) & Armor (HP+2073, EX上昇+30) defaults
export const DEFAULT_WEAPON_STATS = Object.freeze({
  label: '默认武器 (648ATK/+30上昇)',
  atk: 648,
  exUp: 30,
});

export const DEFAULT_ARMOR_STATS = Object.freeze({
  label: '默认防具 (2073HP/+30上昇)',
  hp: 2073,
  exUp: 30,
});

export const MAGIC_BROOM_STATS = Object.freeze({ atk: 864, exUp: 0, crit: 16 });
export const CRIT_ARMOR_STATS = Object.freeze({ hp: 2764, exUp: 20, critDmg: 10 });

export function formatAccessoryStatTags(acc) {
  if (!acc) return [];
  const tags = [];
  if (acc.atk) tags.push(`ATK+${acc.atk}`);
  if (acc.hp) tags.push(`HP+${acc.hp}`);
  if (acc.exInit) tags.push(`初EX+${acc.exInit}`);
  if (acc.exUp) tags.push(`EX上昇+${acc.exUp}`);
  if (acc.ctDelta) tags.push(`CT${acc.ctDelta}`);
  if (acc.firstCtDelta) tags.push(`首CT${acc.firstCtDelta}`);
  if (acc.crit) tags.push(`暴率+${acc.crit}%`);
  return tags;
}

/**
 * Resolve effective equipment totals (ATK / HP / 初期EX / EX上昇 / 行動CT / 初回行動CT) for a slot.
 * When `team.useStandardEquip === true` and a field is blank (`''` / `null` / `undefined`),
 * automatically applies Standard Weapon (648 ATK + 30 EX上昇) + Standard Armor (2073 HP + 30 EX上昇)
 * + Character's Wiki Lv50 MAX Unique Accessory (`card.accessory`).
 * Any explicitly typed number (including `0`) overrides that specific field cleanly.
 */
export function resolveMemberEquipment(card, member = {}, loopMemberCfg = null, team = null) {
  const m = member || {};
  const cfg = loopMemberCfg || {};
  const useStd = Boolean(team?.useStandardEquip) && Boolean(card);
  const acc = card?.accessory || null;

  const accAtk = useStd ? Number(acc?.atk) || 0 : 0;
  const accHp = useStd ? Number(acc?.hp) || 0 : 0;
  const accExInit = useStd ? Number(acc?.exInit) || 0 : 0;
  const accExUp = useStd ? Number(acc?.exUp) || 0 : 0;
  const accCtDelta = useStd ? Number(acc?.ctDelta) || 0 : 0;
  const accFirstCtDelta = useStd ? Number(acc?.firstCtDelta) || 0 : 0;
  const accCrit = useStd ? Number(acc?.crit) || 0 : 0;

  // Older backups stored only equipment totals, sometimes without a crit damage field.
  // Require a matching EX total as well as ATK or HP, including the accessory.
  const hasVal = (v) => v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v));
  const magic = card?.attackType === '魔法';
  const legacyBroom = magic && useStd && Number(m.equipAtk) === MAGIC_BROOM_STATS.atk + accAtk;
  const legacyArmor = useStd && Number(m.equipHp) === CRIT_ARMOR_STATS.hp + accHp &&
    (!hasVal(m.equipCritDmg) || Number(m.equipCritDmg) === CRIT_ARMOR_STATS.critDmg);
  const legacyMatch = hasVal(m.equipExUp) && Number(m.equipExUp) === accExUp +
    (legacyBroom ? MAGIC_BROOM_STATS : DEFAULT_WEAPON_STATS).exUp +
    (legacyArmor ? CRIT_ARMOR_STATS : DEFAULT_ARMOR_STATS).exUp;
  const magicBroom = magic && (m.magicBroom ?? (legacyMatch && legacyBroom)) === true;
  const critArmor = !!card && (m.critArmor ?? (legacyMatch && legacyArmor)) === true;
  const weapon = magicBroom ? MAGIC_BROOM_STATS : useStd ? DEFAULT_WEAPON_STATS : null;
  const armor = critArmor ? CRIT_ARMOR_STATS : useStd ? DEFAULT_ARMOR_STATS : null;
  const weaponAtk = weapon?.atk || 0;
  const weaponExUp = weapon?.exUp || 0;
  const armorHp = armor?.hp || 0;
  const armorExUp = armor?.exUp || 0;
  const auto = {
    atk: weaponAtk + accAtk,
    hp: armorHp + accHp,
    critDmg: armor?.critDmg || 0,
    exInit: accExInit,
    exUp: weaponExUp + armorExUp + accExUp,
    ctDelta: accCtDelta,
    firstCtDelta: accFirstCtDelta,
  };

  const atkOvr = hasVal(m.equipAtk);
  const hpOvr = hasVal(m.equipHp);
  const critOvr = hasVal(m.equipCritDmg) && Number(m.equipCritDmg) !== auto.critDmg;
  const equipAtk = atkOvr ? Number(m.equipAtk) : auto.atk;
  const equipHp = hpOvr ? Number(m.equipHp) : auto.hp;

  const resolveExField = (field, autoVal) => {
    if (hasVal(m[field])) return { val: Number(m[field]), ovr: true };
    if (m[field] === '') return { val: autoVal, ovr: false };
    if (hasVal(cfg[field])) return { val: Number(cfg[field]), ovr: true };
    return { val: autoVal, ovr: false };
  };

  const exInitR = resolveExField('equipExInit', auto.exInit);
  const exUpR = resolveExField('equipExUp', auto.exUp);
  const ctDeltaR = resolveExField('equipCtDelta', auto.ctDelta);

  return {
    useStandardEquip: useStd,
    magicBroom,
    critArmor,
    weapon: { atk: weaponAtk, exUp: weaponExUp, crit: weapon?.crit || 0 },
    armor: { hp: armorHp, exUp: armorExUp, critDmg: auto.critDmg },
    equipCritRate: accCrit + (weapon?.crit || 0),
    equipCritDmg: critOvr ? Math.max(0, Number(m.equipCritDmg)) : auto.critDmg,
    accessory: acc,
    accStats: { atk: accAtk, hp: accHp, exInit: accExInit, exUp: accExUp, ctDelta: accCtDelta, firstCtDelta: accFirstCtDelta, crit: accCrit },
    auto,
    equipAtk,
    equipHp,
    equipExInit: exInitR.val,
    equipExUp: exUpR.val,
    equipCtDelta: ctDeltaR.val,
    equipFirstCtDelta: auto.firstCtDelta,
    accCrit,
    overridden: {
      atk: atkOvr,
      hp: hpOvr,
      exInit: exInitR.ovr,
      exUp: exUpR.ovr,
      ctDelta: ctDeltaR.ovr,
      critDmg: critOvr,
      any: atkOvr || hpOvr || critOvr || exInitR.ovr || exUpR.ovr || ctDeltaR.ovr,
    },
  };
}

// Apply only the difference between items. Preserve the accessory and manual stat adjustments.
export function setGearPreset(card, m, cfg, team, field, checked) {
  if (!card || !m || !['magicBroom', 'critArmor'].includes(field)) return false;
  if (field === 'magicBroom' && card.attackType !== '魔法') return false;
  const old = resolveMemberEquipment(card, m, cfg, team);
  if (old[field] === !!checked) return false;
  Object.assign(m, { magicBroom: old.magicBroom, critArmor: old.critArmor, [field]: !!checked });
  const next = resolveMemberEquipment(card, m, cfg, team);
  for (const [key, stat] of [['equipAtk', 'atk'], ['equipHp', 'hp'], ['equipExUp', 'exUp'], ['equipCritDmg', 'critDmg']]) {
    if (old.auto[stat] === next.auto[stat]) continue;
    const offset = old[key] - old.auto[stat];
    m[key] = offset === 0 ? '' : Math.max(0, next.auto[stat] + offset);
  }
  if (cfg) cfg.equipExUp = m.equipExUp;
  return true;
}

/**
 * Official Kurusta pre-battle stat formula (wikiru.jp):
 *   preBattleAtk = rawBaseAtk * (1 + affection + atkAbility + sisterBaseAtk% + enchantAtk%) + equipAtk
 *   preBattleHp  = rawBaseHp  * (1 + affection + healAbility + enchantHp%) + equipHp
 */
export function computePreBattleStats(card, tierKey = 'C3', opts = {}) {
  const ts = resolveCardTierStats(card, tierKey);
  const sisterBaseAtkPct = Number(opts.sisterBaseAtkPct) || 0;
  const enchantAtkPct = Math.max(0, Math.min(34, Number(opts.enchantAtkPct) || 0));
  const enchantHpPct = Math.max(0, Math.min(34, Number(opts.enchantHpPct) || 0));
  const equipAtk = Number(opts.equipAtk) || 0;
  const equipHp = Number(opts.equipHp) || 0;

  const baseAtkBonusPct = sisterBaseAtkPct + enchantAtkPct;
  const atkFromCard =
    baseAtkBonusPct !== 0 && ts.atkRawBase
      ? Math.ceil(ts.atkRawBase * (ts.atkMultBase + baseAtkBonusPct / 100) - 1e-9)
      : ts.atk;
  const hpFromCard =
    enchantHpPct !== 0 && ts.hpRawBase
      ? Math.ceil(ts.hpRawBase * (ts.hpMultBase + enchantHpPct / 100) - 1e-9)
      : ts.hp;

  return {
    tierStats: ts,
    sisterBaseAtkPct,
    enchantAtkPct,
    enchantHpPct,
    equipAtk,
    equipHp,
    atk: atkFromCard + equipAtk,
    hp: hpFromCard + equipHp,
  };
}

function extractBaseAtkCondTags(text) {
  const tags = [];
  if (!text) return tags;
  for (const attr of ATTRIBUTES) if (text.includes(`${attr}属性`)) tags.push(attr);
  for (const race of RACES) if (text.includes(race)) tags.push(race);
  for (const atk of ATTACK_TYPES) if (text.includes(atk)) tags.push(atk);
  for (const bel of BELONGINGS) {
    if (text.includes(bel)) {
      if (bel === '流星学園' && text.includes('流星学園附属')) continue;
      tags.push(bel);
    }
  }
  return [...new Set(tags)];
}

function slotMatchesAnyTag(slot, tags) {
  if (!slot || !tags || tags.length === 0) return true;
  const race = String(slot.race || '');
  const bel = String(slot.belonging || '');
  const belParts = bel.split('/');
  for (const tag of tags) {
    if (ATTRIBUTES.includes(tag)) {
      if (slot.attribute === tag || slot.effectiveSubAttr === tag || slot.effectiveGod) return true;
    } else if (RACES.includes(tag)) {
      if (race.includes(tag)) return true;
    } else if (ATTACK_TYPES.includes(tag)) {
      if (slot.attackType === tag) return true;
    } else if (belParts.includes(tag)) {
      return true;
    }
  }
  return false;
}

/**
 * Parse a Sister's formation (チームスキル) 基礎ATK% bonuses (e.g. 全体20% + 〔緑〕光属性5% or 異なるメイン属性×1%).
 */
export function parseSisterBaseAtkSpec(sis) {
  if (!sis || !sis.passiveText) return { globalPct: 0, extra: null };
  const clauses = String(sis.passiveText)
    .split(/[\n/／]/)
    .map((s) => s.trim())
    .filter((s) => s.includes('基礎ATK'));

  let globalPct = 0;
  let extra = null;

  for (const cl of clauses) {
    const mGlobal = cl.match(/^味方全体の基礎ATK(\d+(?:\.\d+)?)[％%]アップ/);
    if (mGlobal) {
      globalPct += Number(mGlobal[1]);
      continue;
    }
    const mDynDist = cl.match(/基礎ATKをチーム内の異なるメイン属性の数×(\d+(?:\.\d+)?)[％%]アップ/);
    if (mDynDist) {
      const targetTags = cl.includes('味方全体') ? [] : extractBaseAtkCondTags(cl.split('の基礎ATK')[0]);
      extra = { kind: 'distinct_main_attr', coef: Number(mDynDist[1]), tags: targetTags, raw: cl };
      continue;
    }
    const mDynMagic = cl.match(/基礎ATKをチーム内の攻撃タイプ魔法の数×(\d+(?:\.\d+)?)[％%]アップ/);
    if (mDynMagic) {
      extra = { kind: 'magic_count', coef: Number(mDynMagic[1]), tags: [], raw: cl };
      continue;
    }
    const mCond = cl.match(/基礎ATK(\d+(?:\.\d+)?)[％%]アップ/);
    if (mCond) {
      const targetTags = extractBaseAtkCondTags(cl.split('の基礎ATK')[0]);
      extra = { kind: 'cond_flat', value: Number(mCond[1]), tags: targetTags, raw: cl };
    }
  }
  return { globalPct, extra };
}

/**
 * Evaluate total Sister formation 基礎ATK% for a given member slot across equipped Sisters (up to 2).
 */
export function evalSisterBaseAtkForSlot(sisterObjs, slot, allValidSlots, opts = {}) {
  if (!slot || !sisterObjs || sisterObjs.length === 0) return { totalPct: 0, breakdown: [] };
  const valid = (allValidSlots || []).filter((s) => s && s.validCard !== false && s.attribute && s.attribute !== '无');
  const autoDistinctMain = new Set(valid.map((s) => s.attribute)).size;
  const distinctMain =
    opts.effectiveMainAttrCount != null && Number.isFinite(Number(opts.effectiveMainAttrCount))
      ? Math.max(0, Math.min(5, Number(opts.effectiveMainAttrCount)))
      : autoDistinctMain;
  const magicCnt = valid.filter((s) => s.attackType === '魔法').length;

  let totalPct = 0;
  const breakdown = [];

  for (const sis of sisterObjs) {
    if (!sis) continue;
    const spec = parseSisterBaseAtkSpec(sis);
    let pct = spec.globalPct;
    if (spec.extra) {
      const targetOk = spec.extra.tags.length === 0 || slotMatchesAnyTag(slot, spec.extra.tags);
      if (targetOk) {
        if (spec.extra.kind === 'cond_flat') pct += spec.extra.value;
        else if (spec.extra.kind === 'distinct_main_attr') pct += spec.extra.coef * distinctMain;
        else if (spec.extra.kind === 'magic_count') pct += spec.extra.coef * magicCnt;
      }
    }
    if (pct > 0) {
      totalPct += pct;
      breakdown.push({ name: sis.name, pct });
    }
  }
  return { totalPct, breakdown };
}

/**
 * Format an accurate, live-computed formation 基礎ATK% badge label for a Sister based on the current party.
 */
export function formatSisterBaseAtkBadge(sis, allValidSlots, opts = {}) {
  const spec = parseSisterBaseAtkSpec(sis);
  if (!spec.globalPct && !spec.extra) return '';
  const valid = (allValidSlots || []).filter((s) => s && s.validCard !== false && s.attribute && s.attribute !== '无');
  const autoDistinctMain = new Set(valid.map((s) => s.attribute)).size;
  const distinctMain =
    opts.effectiveMainAttrCount != null && Number.isFinite(Number(opts.effectiveMainAttrCount))
      ? Math.max(0, Math.min(5, Number(opts.effectiveMainAttrCount)))
      : autoDistinctMain;
  const magicCnt = valid.filter((s) => s.attackType === '魔法').length;

  if (!spec.extra) return `全队基礎ATK+${spec.globalPct}%`;
  const tagText = spec.extra.tags.length > 0 ? spec.extra.tags.join('/') : '';
  if (spec.extra.kind === 'distinct_main_attr') {
    const dynBonus = spec.extra.coef * distinctMain;
    if (!tagText) {
      return `全队基礎ATK+${spec.globalPct + dynBonus}% (${spec.globalPct}%+${distinctMain}主属×${spec.extra.coef}%)`;
    }
    return `全队基礎ATK+${spec.globalPct}% (+${tagText} ${distinctMain}主属×${spec.extra.coef}%=${dynBonus}%)`;
  }
  if (spec.extra.kind === 'magic_count') {
    const dynBonus = spec.extra.coef * magicCnt;
    return `全队基礎ATK+${spec.globalPct + dynBonus}% (${spec.globalPct}%+${magicCnt}魔法×${spec.extra.coef}%)`;
  }
  return `全队基礎ATK+${spec.globalPct}% (+${tagText || '条件'}${spec.extra.value}%)`;
}

// Raid shield defaults
export const RAID_SHIELDS = {
  r1: [6000],
  r2: [8500],
  r3: [7000, 9000],
};

// RUSH damage correction % (capped at RUSH 101 in base damage formula)
export function calcRushPercent(rush) {
  const n = Math.min(Math.max(Number(rush) || 1, 1), 101);
  const m = Math.floor(n / 10);
  return 100 + (n - 1) + m * n - 5 * m * m - 4 * m;
}

export function roundUp(val) {
  if (!Number.isFinite(val) || val <= 0) return 0;
  // Avoid floating point epsilon noise like 100.00000000000001 -> 101
  const eps = 1e-9;
  const r = Math.ceil(val - eps);
  return r === 0 ? 0 : r;
}

export function floorSafe(val) {
  if (!Number.isFinite(val)) return 0;
  return Math.floor(val + 1e-9);
}

// ============================================================
// Star-level Unique Abilities (ユニークアビリティ: ★3 / ★4 / ★5)
// Coverage is checked against data/wiki_unique_abilities.json, including クロト《厄災》 LV1 sub-race.
// NOTE: Existing database.json `[EX]` skill/state values already assume ★5 + maxed accessory + Lv10 skills.
// Therefore `deltaFrom5` arrays are indexed by starIndex = star - 3: [★3, ★4, ★5] where ★5 = 0.
// ============================================================

export function getEffectiveStar(tierKey = 'C3') {
  if (tierKey === '★3' || tierKey === 3) return 3;
  if (tierKey === '★4' || tierKey === 4) return 4;
  return 5; // ★5, C1, C2, C3 all have 5★ Unique Ability active
}

export const STAR_UNIQUE_ABILITIES = Object.freeze({
  'フィオナ|初日の出を迎えて': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['EX2', 'EX2+'], slots: [1, 2], deltaFrom5: [-20, -10, 0] },
    ],
    labels: [
      ['EX2/2+ 人/光加攻 300%(基)'],
      ['EX2/2+ 人/光加攻 +10%(310%)'],
      ['EX2/2+ 人/光加攻 +20%(320%)'],
    ],
  },
  'フィオナ《魔王》|星を見るもの': {
    hasScaling: true,
    subRace: '人間',
    initAwakeGauge: [0, 1, 2],
    stateDurationDeltas: { normalRushBonus: [-5, -3, 0] },
    labels: [
      ['副种族:人間', '魔王普攻RUSH+2(10CT)'],
      ['初期固有槽+1', '魔王普攻RUSH+2(12CT)', '副种族:人間'],
      ['初期固有槽+2', '魔王普攻RUSH+2(15CT)', '副种族:人間'],
    ],
  },
  'サーシャ|雨のち新春晴れ': {
    hasScaling: true,
    startSashaMochi: [0, 1, 2],
    skillEffectDeltas: [
      { skills: ['EX1'], slots: [1], deltaFrom5: [-6, -3, 0] },
    ],
    labels: [
      ['开局晴餅+0', 'EX1自加攻 45%×人数'],
      ['开局晴餅+1', 'EX1自加攻 +3%/人(48%)'],
      ['开局晴餅+2', 'EX1自加攻 +6%/人(51%)'],
    ],
  },
  'ヴィーナス|招福の明星': {
    hasScaling: true,
    skillRateDeltas: [
      { skills: ['EX2'], deltaFrom5: [-200, -100, 0] },
    ],
    labels: [
      ['EX2倍率 300%(基)'],
      ['EX2倍率 +100%(400%)'],
      ['EX2倍率 +200%(500%)'],
    ],
  },
  'ヴィーナス《神光》|ノヴァゴッデス': {
    hasScaling: true,
    subRace: '人間',
    initAwakeGauge: [0, 1, 2],
    stateDurationDeltas: { godAttr: [-5, -3, 0] },
    labels: [
      ['副种族:人間', '神属性10CT'],
      ['初期固有槽+1', '神属性12CT(+2CT)', '副种族:人間'],
      ['初期固有槽+2', '神属性15CT(+5CT)', '副种族:人間'],
    ],
  },
  'ヴィーナス|祝祭のフィクサー': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    startBellLv: [0, 1, 3],
    labels: [
      ['开局聖鐘LV+0'],
      ['初期固有槽+1', '开局聖鐘LV+1'],
      ['初期固有槽+2', '开局聖鐘LV+3'],
    ],
  },
  'アポロ|流星ライダー': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['EX2+'], slots: [2], deltaFrom5: [-10, -5, 0] },
    ],
    labels: [
      ['EX2+自暴伤 40%(基)'],
      ['EX2+自暴伤 +5%(45%)'],
      ['EX2+自暴伤 +10%(50%)'],
    ],
  },
  'アナ|賀正ウェルカム': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    stateDurationDeltas: { healDrive: [-5, -3, 0] },
    labels: [
      ['ヒールドライブ10CT'],
      ['初期固有槽+1', 'ヒールドライブ12CT(+2CT)'],
      ['初期固有槽+2', 'ヒールドライブ15CT(+5CT)'],
    ],
  },
  'リーリア《彩愛》|青春レインボー': {
    hasScaling: true,
    skillHitsDeltas: [
      { skills: ['EX2', 'EX2（强化）'], deltaFrom5: [-2, -1, 0] },
    ],
    labels: [
      ['EX2段数 8回(基)'],
      ['EX2段数 +1回(9回)'],
      ['EX2段数 +2回(10回)'],
    ],
  },
  'ネーゼマイン《悪戯》|アビストリガー': {
    hasScaling: true,
    subRace: '人間',
    initAwakeGauge: [0, 1, 2],
    abyssBombPushDelta: [-2, -1, 0],
    labels: [
      ['副种族:人間', '炸弹移动2/4'],
      ['初期固有槽+1', '炸弹移动+1(3/5)', '副种族:人間'],
      ['初期固有槽+2', '炸弹移动+2(4/6)', '副种族:人間'],
    ],
  },
  'メルエル《極光》|サーヴァントノヴァ': {
    hasScaling: true,
    subRace: '魔族',
    initAwakeGauge: [0, 1, 2],
    startEnlightenmentLv: [0, 1, 2],
    labels: [
      ['副种族:魔族', '开局天啓+0'],
      ['初期固有槽+1', '开局天啓+1', '副种族:魔族'],
      ['初期固有槽+2', '开局天啓+2', '副种族:魔族'],
    ],
  },
  'マハムート《超竜》|畏怖たる寵妃': {
    hasScaling: true,
    skillDurationDeltas: [
      { skills: ['EX1', 'EX2'], types: ['加攻'], deltaFrom5: [-10, -5, 0] },
    ],
    labels: [
      ['EX1/2加攻 30CT(基)'],
      ['EX1/2加攻 +5CT(35CT)'],
      ['EX1/2加攻 +10CT(40CT)'],
    ],
  },
  'クラウディア|生誕祭の聖衣': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    stateDurationDeltas: { glory: [-10, -5, 0] },
    labels: [
      ['威光30CT(基)'],
      ['初期固有槽+1', '威光35CT(+5CT)'],
      ['初期固有槽+2', '威光40CT(+10CT)'],
    ],
  },
  'ヘレナ|舞うは九浄の桜花': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['EX2'], slots: [1], deltaFrom5: [-4, -2, 0] },
    ],
    labels: [
      ['EX2人間加攻 60%×异属'],
      ['EX2人間加攻 +2%/异属(62%)'],
      ['EX2人間加攻 +4%/异属(64%)'],
    ],
  },
  '聖沙|サマーエクラエル': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    stateDurationDeltas: { suppression: [-10, -5, 0] },
    labels: [
      ['制圧20CT(基)'],
      ['初期固有槽+1', '制圧25CT(+5CT)'],
      ['初期固有槽+2', '制圧30CT(+10CT)'],
    ],
  },
  'リア|トロピカルミエル': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    stateTransitionCostReduceDelta: {
      skills: ['EX2', 'EX2+'],
      coefDelta: [-2, -1, 0],
      capDelta: [-6, -3, 0],
    },
    labels: [
      ['EX2/2+移行减费 6/8(上限18/24)'],
      ['初期固有槽+1', 'EX2/2+移行减费+1(上限+3)'],
      ['初期固有槽+2', 'EX2/2+移行减费+2(上限+6)'],
    ],
  },
  '蘭美|バニーサンタ': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['EX1'], slots: [1], deltaFrom5: [-20, -10, 0] },
    ],
    labels: [
      ['EX1自加攻 150%(基)'],
      ['EX1自加攻 +10%(160%)'],
      ['EX1自加攻 +20%(170%)'],
    ],
  },
  'オオヒメ|天恵の守護天使': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    stateDurationDeltas: { rushDouble: [-6, -3, 0] },
    labels: [
      ['天恵RUSH×2 10CT(基)'],
      ['初期固有槽+1', '天恵RUSH×2 13CT(+3CT)'],
      ['初期固有槽+2', '天恵RUSH×2 16CT(+6CT)'],
    ],
  },
  '梨緒|霹靂の射手': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    labels: [
      ['初期固有槽+0'],
      ['初期固有槽+1'],
      ['初期固有槽+2'],
    ],
  },
  'ナナカ|ソードマスター': {
    hasScaling: true,
    subRace: '人間',
    skillEffectDeltas: [
      { skills: ['烈火状態'], slots: [1], deltaFrom5: [-100, -50, 0] },
    ],
    awakeCritDelta: [-20, -10, 0],
    labels: [
      ['副种族:人間', '烈火ATK+100%/暴30%'],
      ['烈火ATK+150%/暴40%', '副种族:人間'],
      ['烈火ATK+200%/暴50%', '副种族:人間'],
    ],
  },
  'ロロット|碧水のミューズ': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['EX2', 'EX2+'], slots: [1], deltaFrom5: [-4, -2, 0] },
    ],
    labels: [
      ['EX2/2+神/水加攻 60%×人数'],
      ['EX2/2+神/水加攻 +2%/人(62%)'],
      ['EX2/2+神/水加攻 +4%/人(64%)'],
    ],
  },
  'アルテ|天才美少女藝術家': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['EX1'], slots: [1], deltaFrom5: [-20, -10, 0] },
    ],
    labels: [
      ['EX1自加攻 186%(基)'],
      ['EX1自加攻 +10%(196%)'],
      ['EX1自加攻 +20%(206%)'],
    ],
  },
  'プトラ|蒼海の国の元気娘': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['元気溌剌状態'], slots: [1], deltaFrom5: [-100, -50, 0] },
    ],
    awakeCtShortenDelta: [-10, -5, 0],
    labels: [
      ['元気溌剌 ATK+100%/CT-20%'],
      ['元気溌剌 ATK+150%/CT-25%'],
      ['元気溌剌 ATK+200%/CT-30%'],
    ],
  },
  'レイラ|最後のコラプサー': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    stateDurationDeltas: { collapse: [-10, -5, 0] },
    labels: [
      ['崩壊20CT(基)'],
      ['初期固有槽+1', '崩壊25CT(+5CT)'],
      ['初期固有槽+2', '崩壊30CT(+10CT)'],
    ],
  },
  'アポロ(大人)|グロウンヒーロー': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['インフィニティ状態'], slots: [1], deltaFrom5: [-100, -50, 0] },
    ],
    exAbsorbRecoveryDelta: { skills: ['EX2+'], absorbAmount: 400, deltaPct: [-10, -5, 0] },
    labels: [
      ['EX2+吸EX15%(60)', '状态ATK+100%'],
      ['EX2+吸EX20%(80)', '状态ATK+150%'],
      ['EX2+吸EX25%(100)', '状态ATK+200%'],
    ],
  },
  'リィベル|書を照らす光': {
    hasScaling: true,
    loopExUpDurationDelta: [{ skills: ['EX1'], deltaFrom5: [-10, -5, 0] }],
    stateDurationDeltas: { overRush: [-10, -5, 0] },
    labels: [
      ['EX1上昇25CT', 'オーバーラッシュ15CT'],
      ['EX1上昇30CT(+5CT)', 'オーバーラッシュ20CT(+5CT)'],
      ['EX1上昇35CT(+10CT)', 'オーバーラッシュ25CT(+10CT)'],
    ],
  },
  'ルネア|創世のアストレア': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    stateDurationDeltas: { godAttr: [-5, -3, 0] },
    labels: [
      ['神属性10CT(基)'],
      ['初期固有槽+1', '神属性12CT(+2CT)'],
      ['初期固有槽+2', '神属性15CT(+5CT)'],
    ],
  },
  'いろは|Magica2026': {
    hasScaling: true,
    initAwakeGauge: [0, 5, 10],
    labels: [['初期固有槽+0'], ['初期固有槽+5'], ['初期固有槽+10']],
  },
  '花織|Magica2026': {
    hasScaling: true,
    initAwakeGauge: [0, 5, 10],
    labels: [['初期固有槽+0'], ['初期固有槽+5'], ['初期固有槽+10']],
  },
  '陽彩|Magica2026': {
    hasScaling: false,
    subRace: '魔族',
    labels: [['副种族:魔族'], ['副种族:魔族'], ['副种族:魔族']],
  },
  'ここあ|Magica2026': {
    hasScaling: true,
    initAwakeGauge: [0, 5, 10],
    labels: [['初期固有槽+0'], ['初期固有槽+5'], ['初期固有槽+10']],
  },
  'ルルゥ|炎宿せし宝石': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    skillDurationDeltas: [
      { skills: ['EX2', 'EX2+'], types: ['加攻'], deltaFrom5: [-10, -5, 0] },
    ],
    labels: [
      ['EX2/2+加攻 20CT(基)'],
      ['初期固有槽+1', 'EX2/2+加攻 25CT(+5CT)'],
      ['初期固有槽+2', 'EX2/2+加攻 30CT(+10CT)'],
    ],
  },
  'ノルトハウゼン|星降らしの魔法使い': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    skillEffectDeltas: [
      { skills: ['花火状態'], slots: [1], deltaFrom5: [-100, -50, 0] },
    ],
    labels: [
      ['花火移行ATK+100%(基)'],
      ['初期固有槽+1', '花火移行ATK+150%(+50%)'],
      ['初期固有槽+2', '花火移行ATK+200%(+100%)'],
    ],
  },
  'ステラ|家族愛の象徴': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    skillDurationDeltas: [
      { skills: ['EX2', 'EX2+'], types: ['加攻'], deltaFrom5: [-10, -5, 0] },
    ],
    labels: [
      ['EX2/2+加攻 30CT(基)'],
      ['初期固有槽+1', 'EX2/2+加攻 35CT(+5CT)'],
      ['初期固有槽+2', 'EX2/2+加攻 40CT(+10CT)'],
    ],
  },
  'ラファエロ|カリスマ藝術家': {
    hasScaling: true,
    skillEffectDeltas: [
      { skills: ['カリスマ状態'], slots: [1], deltaFrom5: [-20, -10, 0] },
    ],
    awakeCritPerStrikeDelta: [-2, -1, 0],
    labels: [
      ['状态ATK 30%×打撃/暴4%'],
      ['状态ATK 40%×打撃/暴5%'],
      ['状态ATK 50%×打撃/暴6%'],
    ],
  },
  'ラクシャ|円環の守護天使': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    loopExUpDurationDelta: [{ skills: ['EX1'], deltaFrom5: [-10, -5, 0] }],
    labels: [
      ['EX1上昇25CT(基)'],
      ['初期固有槽+1', 'EX1上昇30CT(+5CT)'],
      ['初期固有槽+2', 'EX1上昇35CT(+10CT)'],
    ],
  },
  'ルヴィネ|新たなる女神の器': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    starMarkInitSeals: [0, 1, 2],
    labels: [
      ['星紋初始印+0'],
      ['初期固有槽+1', '星紋初始印+1'],
      ['初期固有槽+2', '星紋初始印+2'],
    ],
  },
  '煌嶺|大欲の女帝': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    flameZoneInitFrontLine: [20, 17, 14],
    labels: [
      ['焔界初始TL20~末'],
      ['初期固有槽+1', '焔界初始TL17~末(+3)'],
      ['初期固有槽+2', '焔界初始TL14~末(+6)'],
    ],
  },
  'パテル|死神の謹賀新年': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    inkZoneInitFrontLine: [20, 18, 16],
    labels: [
      ['墨染从第 20 格开始'],
      ['初期固有槽+1', '墨染从第 18 格开始'],
      ['初期固有槽+2', '墨染从第 16 格开始'],
    ],
  },
  '煌嶺|女帝新春モード': {
    hasScaling: true,
    initAwakeGauge: [0, 1, 2],
    startRenki: [0, 10, 20],
    labels: [
      ['初始练气 0'],
      ['初期固有槽+1', '初始练气 10'],
      ['初期固有槽+2', '初始练气 20'],
    ],
  },
  'クロト《厄災》|最後の魔王': {
    hasScaling: false,
    subRace: '魔族',
    labels: [['副种族:魔族(覚醒LV1)'], ['副种族:魔族(覚醒LV1)'], ['副种族:魔族(覚醒LV1)']],
  },
});

// Normalized lookup supporting both NFD and NFC dakuten (e.g. U+30A6+U+3099 vs U+30F4)
const STAR_UA_BY_NFC = new Map(
  Object.entries(STAR_UNIQUE_ABILITIES).map(([k, v]) => [k.normalize('NFC'), v])
);

export function getStarAbilitySpec(cardKey) {
  if (!cardKey) return null;
  return STAR_UNIQUE_ABILITIES[cardKey] || STAR_UA_BY_NFC.get(String(cardKey).normalize('NFC')) || null;
}

/**
 * Resolve concrete star-level Unique Ability deltas & bonuses for a card at `tierKey` (★3 / ★4 / ★5 / C1 / C2 / C3).
 * Returns null if the card has no Unique Ability.
 */
export function resolveCardStarAbility(cardKey, tierKey = 'C3') {
  const spec = getStarAbilitySpec(cardKey);
  if (!spec) return null;
  const star = getEffectiveStar(tierKey);
  const idx = star - 3; // 0 = ★3, 1 = ★4, 2 = ★5..C3
  const pick = (arr, def = 0) => (Array.isArray(arr) ? arr[idx] ?? def : def);

  const stateDurationDeltas = {};
  if (spec.stateDurationDeltas) {
    for (const [k, arr] of Object.entries(spec.stateDurationDeltas)) {
      stateDurationDeltas[k] = pick(arr, 0);
    }
  }

  return {
    cardKey,
    star,
    tierKey,
    hasScaling: Boolean(spec.hasScaling),
    subRace: spec.subRace || '',
    initAwakeGauge: pick(spec.initAwakeGauge, 0),
    startSashaMochi: pick(spec.startSashaMochi, 0),
    startEnlightenmentLv: pick(spec.startEnlightenmentLv, 0),
    startBellLv: pick(spec.startBellLv, 0),
    abyssBombPushDelta: pick(spec.abyssBombPushDelta, 0),
    awakeCtShortenDelta: pick(spec.awakeCtShortenDelta, 0),
    awakeCritDelta: pick(spec.awakeCritDelta, 0),
    awakeCritPerStrikeDelta: pick(spec.awakeCritPerStrikeDelta, 0),
    starMarkInitSeals: pick(spec.starMarkInitSeals, 0),
    flameZoneInitFrontLine: spec.flameZoneInitFrontLine ? pick(spec.flameZoneInitFrontLine, 14) : null,
    inkZoneInitFrontLine: pick(spec.inkZoneInitFrontLine, null),
    startRenki: pick(spec.startRenki, null),
    stateDurationDeltas,
    skillEffectDeltas: (spec.skillEffectDeltas || []).map((d) => ({
      skills: d.skills,
      slots: d.slots || null,
      types: d.types || null,
      deltaFrom5: pick(d.deltaFrom5, 0),
    })),
    skillRateDeltas: (spec.skillRateDeltas || []).map((d) => ({
      skills: d.skills,
      deltaFrom5: pick(d.deltaFrom5, 0),
    })),
    skillHitsDeltas: (spec.skillHitsDeltas || []).map((d) => ({
      skills: d.skills,
      deltaFrom5: pick(d.deltaFrom5, 0),
    })),
    skillDurationDeltas: (spec.skillDurationDeltas || []).map((d) => ({
      skills: d.skills,
      types: d.types || null,
      deltaFrom5: pick(d.deltaFrom5, 0),
    })),
    loopExUpDurationDelta: (spec.loopExUpDurationDelta || []).map((d) => ({
      skills: d.skills,
      deltaFrom5: pick(d.deltaFrom5, 0),
    })),
    exAbsorbRecoveryDelta: spec.exAbsorbRecoveryDelta
      ? {
          skills: spec.exAbsorbRecoveryDelta.skills,
          absorbAmount: spec.exAbsorbRecoveryDelta.absorbAmount,
          deltaPct: pick(spec.exAbsorbRecoveryDelta.deltaPct, 0),
        }
      : null,
    stateTransitionCostReduceDelta: spec.stateTransitionCostReduceDelta
      ? {
          skills: spec.stateTransitionCostReduceDelta.skills,
          coefDelta: pick(spec.stateTransitionCostReduceDelta.coefDelta, 0),
          capDelta: pick(spec.stateTransitionCostReduceDelta.capDelta, 0),
        }
      : null,
    summary: (spec.labels && spec.labels[idx]) || [],
  };
}
