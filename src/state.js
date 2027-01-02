// Application state, defaults (5 clean empty teams), persistence & backup import/export
import { NORMAL_ENCHANT_BY_ID, OVER_ENCHANT_BY_ID, getDefaultEnchantsForProfession, getOverEnchantsForProfession } from './engine/constants.js';
import { parseEnemyTarget, resolveEnemyTargets } from './engine/enemyNotes.js';

const STORAGE_KEY = 'kurusta_calc_v3_state';

// Signatures of legacy seeded demo teams (used ONLY for safe one-time auto-cleanup of unmodified demo teams)
const LEGACY_DEMO_TEAM_SIGNATURES = [
  {
    name: '阵容1 · 光神演示',
    keys: [
      '聖沙|サマーエクラエル',
      'リア|トロピカルミエル',
      'ロロット|碧水のミューズ',
      'ヴィーナス《神光》|ノヴァゴッデス',
      'ルヴィネ|新たなる女神の器',
    ],
  },
  {
    name: '阵容2 · EX循环演示',
    keys: [
      'ヴィーナス《神光》|ノヴァゴッデス',
      'フィオナ|初日の出を迎えて',
      'コハルコ|正義のハッカー',
      'ルリエル|加護の角笛',
      'メルエル《極光》|サーヴァントノヴァ',
    ],
  },
  {
    name: '阵容3 · 2.1.5基线',
    keys: [
      '梨緒|霹靂の射手',
      'アナ|賀正ウェルカム',
      'ルヴィネ|新たなる女神の器',
      'ネーゼマイン《悪戯》|アビストリガー',
      'メルエル《極光》|サーヴァントノヴァ',
    ],
  },
];

function isLegacyDemoTeam(team, idx) {
  const sig = LEGACY_DEMO_TEAM_SIGNATURES[idx];
  if (!sig || !team || !Array.isArray(team.members) || team.members.length < 5) return false;
  // 1. Exact demo name still present (even if user reordered/tweaked slots during earlier testing)
  if (team.name === sig.name) return true;
  // 2. Exact 5-member roster match
  if (sig.keys.every((k, mi) => `${team.members[mi]?.char || ''}|${team.members[mi]?.face || ''}` === k)) return true;
  // 3. Default generic name '阵容2' carrying >=3 members of old demo Team 2
  if (idx === 1 && team.name === '阵容2') {
    const sigSet = new Set(sig.keys);
    const hits = team.members.filter((m) => sigSet.has(`${m?.char || ''}|${m?.face || ''}`)).length;
    if (hits >= 3) return true;
  }
  return false;
}

function isLegacyDemoSkillRecords(records) {
  if (!Array.isArray(records) || records.length !== 8) return false;
  const expected = [
    'シスター|ルヴィネ|チームスキル',
    'シスター|ルヴィネ|アクティブ',
    '梨緒|霹靂の射手|EX2',
    'アナ|賀正ウェルカム|EX2',
    'ルヴィネ|新たなる女神の器|EX1',
    'ルヴィネ|新たなる女神の器|EX2',
    'ネーゼマイン《悪戯》|アビストリガー|EX2',
    'メルエル《極光》|サーヴァントノヴァ|EX1',
  ];
  return expected.every((k, i) => `${records[i]?.char || ''}|${records[i]?.face || ''}|${records[i]?.skill || ''}` === k);
}

export function createEmptyNormalEnchants() {
  return [
    { type: '无', val: 0 },
    { type: '无', val: 0 },
    { type: '无', val: 0 },
  ];
}

function nfcStr(v) {
  return typeof v === 'string' && v ? v.normalize('NFC') : v;
}

export function getCardEnchantKey(char, face) {
  return char && face ? `${nfcStr(char)}|${nfcStr(face)}` : '';
}

export function normalizeCardEnchantRecord(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const overType = src.enchantType && OVER_ENCHANT_BY_ID[src.enchantType] ? src.enchantType : '无';
  const overSpec = OVER_ENCHANT_BY_ID[overType];
  const rawOverVal = src.enchantVal !== '' && src.enchantVal != null ? Number(src.enchantVal) : overSpec ? overSpec.def : 0;
  const enchantVal =
    overType === '无'
      ? 0
      : Math.max(0, Math.min(overSpec ? overSpec.max : 300, Number.isFinite(rawOverVal) ? rawOverVal : overSpec ? overSpec.def : 0));

  const seenTypes = new Set();
  const srcNorms = Array.isArray(src.normalEnchants) ? src.normalEnchants : [];
  const normalEnchants = [0, 1, 2].map((idx) => {
    const s = srcNorms[idx] && typeof srcNorms[idx] === 'object' ? srcNorms[idx] : {};
    let type = s.type && NORMAL_ENCHANT_BY_ID[s.type] ? s.type : '无';
    if (type !== '无' && seenTypes.has(type)) {
      type = '无';
    } else if (type !== '无') {
      seenTypes.add(type);
    }
    const spec = NORMAL_ENCHANT_BY_ID[type];
    const rawVal = s.val !== '' && s.val != null ? Number(s.val) : spec ? spec.def : 0;
    const val = type === '无' ? 0 : Math.max(0, Math.min(spec ? spec.max : 999, Number.isFinite(rawVal) ? rawVal : spec ? spec.def : 0));
    return { type, val };
  });

  return { enchantType: overType, enchantVal, normalEnchants };
}

function isEmptyCardEnchantRecord(rec) {
  if (!rec) return true;
  if (rec.enchantType && rec.enchantType !== '无') return false;
  return !(Array.isArray(rec.normalEnchants) && rec.normalEnchants.some((s) => s && s.type && s.type !== '无'));
}

function applyEnchantRecordToMember(member, rec) {
  if (!member || typeof member !== 'object') return;
  const norm = normalizeCardEnchantRecord(rec);
  member.enchantType = norm.enchantType;
  member.enchantVal = norm.enchantVal;
  member.normalEnchants = norm.normalEnchants.map((s) => ({ type: s.type, val: s.val }));
}

// Built-in profession map for the 15 demo team cards so createDefaultState() works identically before dbIndex loads
const DEMO_CARD_PROFESSIONS = {
  '聖沙|サマーエクラエル': 'アタック',
  'リア|トロピカルミエル': 'サポート',
  'ロロット|碧水のミューズ': 'ヒール',
  'ヴィーナス《神光》|ノヴァゴッデス': 'アタック',
  'ルヴィネ|新たなる女神の器': 'アタック',
  'フィオナ|初日の出を迎えて': 'スピード',
  'コハルコ|正義のハッカー': 'サポート',
  'ルリエル|加護の角笛': 'サポート',
  'メルエル《極光》|サーヴァントノヴァ': 'アタック',
  '梨緒|霹靂の射手': 'スピード',
  'アナ|賀正ウェルカム': 'ヒール',
  'ネーゼマイン《悪戯》|アビストリガー': 'サポート',
};

function resolveDefaultEnchantForMember(member, dbIndex = null) {
  const key = getCardEnchantKey(member?.char, member?.face);
  if (!key) return null;
  const card = dbIndex?.cardByKey?.get(key);
  const prof = card?.profession || DEMO_CARD_PROFESSIONS[key] || '';
  return prof ? getDefaultEnchantsForProfession(prof) : null;
}

/**
 * Sync every member across all teams from `state.cardEnchants` keyed by `char|face`.
 * Cards without a custom entry in `state.cardEnchants` automatically receive their profession's
 * GOD-max default enchants (ATK/SPD/SUP/HEAL/DEF). Explicit user overrides (including cleared '无')
 * stay persisted in `state.cardEnchants` and mirror identically across all teams.
 */
export function syncAllTeamsCardEnchants(state, dbIndex = null) {
  if (!state || typeof state !== 'object') return;
  if (!isPlainObject(state.cardEnchants)) state.cardEnchants = {};
  const map = state.cardEnchants;
  for (const tm of state.teams || []) {
    if (!Array.isArray(tm?.members)) continue;
    for (const m of tm.members) {
      if (!m || typeof m !== 'object') continue;
      const key = getCardEnchantKey(m.char, m.face);
      if (key && Object.prototype.hasOwnProperty.call(map, key)) {
        applyEnchantRecordToMember(m, map[key]);
      } else if (key) {
        const profDef = resolveDefaultEnchantForMember(m, dbIndex);
        if (profDef) applyEnchantRecordToMember(m, profDef);
        else if (!m.enchantType) applyEnchantRecordToMember(m, null);
      } else {
        applyEnchantRecordToMember(m, null);
      }
    }
  }
}

/**
 * Save enchants for a specific character card (`char|face`) into `state.cardEnchants`
 * and immediately mirror them onto every matching member across ALL teams.
 * Preserves explicit '无' clears in `state.cardEnchants` so cleared cards don't snap back to profession defaults.
 */
export function setCardEnchants(state, char, face, nextRec) {
  if (!state || typeof state !== 'object') return null;
  if (!isPlainObject(state.cardEnchants)) state.cardEnchants = {};
  const key = getCardEnchantKey(char, face);
  const norm = normalizeCardEnchantRecord(nextRec);
  if (!key) return norm;
  state.cardEnchants[key] = norm;
  for (const tm of state.teams || []) {
    if (!Array.isArray(tm?.members)) continue;
    for (const m of tm.members) {
      if (m && getCardEnchantKey(m.char, m.face) === key) {
        applyEnchantRecordToMember(m, norm);
      }
    }
  }
  return norm;
}

/**
 * Reset a specific character card back to its profession default enchants across all teams.
 */
export function resetCardEnchantsToDefault(state, char, face, profession) {
  if (!state || typeof state !== 'object') return null;
  if (!isPlainObject(state.cardEnchants)) state.cardEnchants = {};
  const key = getCardEnchantKey(char, face);
  if (key) delete state.cardEnchants[key];
  const profDef = normalizeCardEnchantRecord(getDefaultEnchantsForProfession(profession));
  for (const tm of state.teams || []) {
    if (!Array.isArray(tm?.members)) continue;
    for (const m of tm.members) {
      if (m && getCardEnchantKey(m.char, m.face) === key) {
        applyEnchantRecordToMember(m, profDef);
      }
    }
  }
  return profDef;
}

/**
 * Reset ALL cards back to their profession's GOD-max defaults across every team.
 */
export function resetAllCardEnchantsToDefault(state, dbIndex = null) {
  if (!state || typeof state !== 'object') return;
  state.cardEnchants = {};
  state.enchantDefaultVersion = 3;
  syncAllTeamsCardEnchants(state, dbIndex);
}

/**
 * Upgrade legacy pre-v3 `cardEnchants` entries using full `dbIndex` (all 302 cards):
 * - Completely empty legacy entries -> removed so card inherits full profession GOD defaults.
 * - Entries with over-enchant set but all 3 normal slots empty -> backfill profession default 3 normal slots.
 * - Entries with over-enchant empty but normal slots set -> backfill profession default over-enchant.
 * - If the upgraded result equals the profession default exactly, remove the override key cleanly.
 */
export function upgradeLegacyCardEnchants(state, dbIndex = null) {
  if (!state || typeof state !== 'object') return;
  if (!isPlainObject(state.cardEnchants)) state.cardEnchants = {};
  if (Number(state.enchantDefaultVersion || 0) >= 3) {
    syncAllTeamsCardEnchants(state, dbIndex);
    return;
  }
  const map = state.cardEnchants;
  for (const cardKey of Object.keys(map)) {
    const norm = normalizeCardEnchantRecord(map[cardKey]);
    const card = dbIndex?.cardByKey?.get(cardKey);
    const prof = card?.profession || DEMO_CARD_PROFESSIONS[cardKey] || '';
    if (isEmptyCardEnchantRecord(norm)) {
      delete map[cardKey];
      continue;
    }
    if (!prof) continue;
    const profDef = normalizeCardEnchantRecord(getDefaultEnchantsForProfession(prof));
    const hasOver = norm.enchantType && norm.enchantType !== '无';
    const hasNorm = norm.normalEnchants.some((s) => s.type !== '无');
    if (!hasOver) {
      norm.enchantType = profDef.enchantType;
      norm.enchantVal = profDef.enchantVal;
    }
    if (!hasNorm) {
      norm.normalEnchants = profDef.normalEnchants.map((s) => ({ type: s.type, val: s.val }));
    }
    const matchesDefault =
      norm.enchantType === profDef.enchantType &&
      norm.enchantVal === profDef.enchantVal &&
      norm.normalEnchants.every((s, idx) => s.type === profDef.normalEnchants[idx].type && s.val === profDef.normalEnchants[idx].val);
    if (matchesDefault) {
      delete map[cardKey];
    } else {
      map[cardKey] = norm;
    }
  }
  if (dbIndex) {
    state.enchantDefaultVersion = 3;
  }
  syncAllTeamsCardEnchants(state, dbIndex);
}

/**
 * Hydrate a team member slot's enchants from `state.cardEnchants` after selecting/switching a character card.
 * If the newly chosen card has no custom override yet, automatically fills its profession's GOD-max defaults!
 */
export function hydrateMemberEnchantsFromCard(state, member, cardObj = null) {
  if (!member || typeof member !== 'object') return;
  const key = getCardEnchantKey(member.char, member.face);
  if (!key) {
    applyEnchantRecordToMember(member, null);
    return;
  }
  const hasSaved = isPlainObject(state?.cardEnchants) && Object.prototype.hasOwnProperty.call(state.cardEnchants, key);
  const rawRec = hasSaved
    ? state.cardEnchants[key]
    : getDefaultEnchantsForProfession(cardObj?.profession || DEMO_CARD_PROFESSIONS[key] || '');
  const norm = normalizeCardEnchantRecord(rawRec);
  if (cardObj && norm.enchantType !== '无') {
    const allowed = getOverEnchantsForProfession(cardObj.profession, '无');
    if (!allowed.some((sp) => sp.id === norm.enchantType)) {
      norm.enchantType = '无';
      norm.enchantVal = 0;
      if (hasSaved) setCardEnchants(state, member.char, member.face, norm);
    }
  }
  applyEnchantRecordToMember(member, norm);
}

function clonePlain(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function createDefaultDamageState() {
  const damageSlots = [0, 1, 2, 3, 4].map((i) => {
    const ds = createDefaultDamageSlot(i);
    ds.enchantType = '无';
    ds.enchantVal = 0;
    return ds;
  });
  return {
    sourceMode: 'timeline', // 'timeline' (EX轴实时CT与Buff覆盖) | 'manual' (手动技能表 Excel 2.1.5)
    timelineEvalStep: '',   // '' = 自动取EX轴最后一步，或指定步号 1..N
    showBuffCoverage: true,
    showAxisOverview: false,
    enemyCount: 5,
    target: '敌3',
    enemyNotes: ['', '', '', '', ''],
    inkAssumeInside: false,
    zonePriority: 'flame',
    autoSisterPassive: true,
    autoRaidMechCut: true,
    mechCutDefaultVersion: 2,
    slots: damageSlots,
    unison: {
      leader: 1,
      rush: 101,
      enemies: [0, 1, 2, 3, 4].map(() => ({ element: '跟随领队', stun: '跟随领队', mechCut: '' })),
    },
    showAdvanced: false,
    showDetails: false,
  };
}

export function createDefaultSkillSpecialState() {
  return {
    attrCountManual: '',
    autoPrereq: '是',
    godManual: ['', '', '', '', ''],
    subAttrManual: ['', '', '', '', ''],
    healDriveCap: '',
    enemyExGauge: 0,
    showAllCharsInSkillReg: false, // 默认技能登记固定为当前阵容 5 人 + 2 名 Sister
  };
}

export function fullTeamInputs(team) {
  const { name, members, sister1, sister2, autoBaseStats = true, useStandardEquip = true } = team;
  return { name, members, sister1, sister2, autoBaseStats, useStandardEquip };
}

// Plans are saved inputs, never a team workspace or a computed timeline.
// Taking only these keys also prevents recursive copies after a backup import.
export function normalizeFullBattle(raw) {
  const plans = [];
  const list = (items, max, check = isPlainObject) => Array.isArray(items) && items.length <= max && items.every(check);
  const five = items => list(items, 5) && items.length === 5;
  const slots = items => Array.isArray(items) && items.length === 5;
  const command = row => isPlainObject(row) && (!row.all || typeof row.all === 'string') &&
    ['actions', 'returnCt', 'crit', 'normalRush', 'push'].every(k => row[k] == null || isPlainObject(row[k]) || Array.isArray(row[k])) &&
    Object.values(row.actions || {}).every(v => v == null || typeof v === 'string');
  let active = 0;
  for (const [index, entry] of (Array.isArray(raw?.plans) ? raw.plans : []).entries()) {
    const b = entry?.battle, tl = entry?.exLoop?.timeline;
    if (!isPlainObject(b) || !five(entry.team?.members) || !five(entry.exLoop?.members) ||
        !five(entry.damage?.slots) || !five(entry.damage.unison?.enemies) ||
        !isPlainObject(tl) || !slots(tl.initPositions) || !slots(tl.defaultActions) ||
        !tl.defaultActions.every(v => typeof v === 'string') || !isPlainObject(tl.stepOverrides) ||
        !Object.values(tl.stepOverrides).every(command) || !list(b.opening, 20, command) ||
        !list(b.events, 256) || !list(b.gates, 2) || !five(b.enemies) || !slots(b.rolls) ||
        !slots(b.weights) || !slots(b.critRates) || !isPlainObject(b.watch) ||
        (b.filter != null && !Array.isArray(b.filter?.chargeSlots)) ||
        !isPlainObject(entry.raid) || !isPlainObject(entry.score)) continue;
    if (index === Number(raw?.active)) active = plans.length;
    plans.push({
      name: String(entry.name || `方案 ${plans.length + 1}`).slice(0, 48),
      team: fullTeamInputs(entry.team),
      damage: entry.damage, exLoop: entry.exLoop, raid: entry.raid, score: entry.score, battle: entry.battle,
    });
  }
  return { mode: raw?.mode === 'full' && plans.length ? 'full' : 'quick', active, plans };
}

export function createDefaultTeamWorkspace() {
  return {
    fullBattle: normalizeFullBattle(),
    damage: createDefaultDamageState(),
    skillRecords: [],
    skillSpecial: createDefaultSkillSpecialState(),
    exLoop: createDefaultLoopConfig(),
    raid: createDefaultRaidState(),
    score: createDefaultScoreState(),
  };
}

function syncExLoopMembersFromTeam(exLoop, team) {
  if (!exLoop || !Array.isArray(exLoop.members) || !Array.isArray(team?.members)) return;
  for (let i = 0; i < 5; i++) {
    const exm = exLoop.members[i];
    const tm = team.members[i];
    if (!exm || !tm) continue;
    exm.tier = tm.tier || 'C3';
    exm.equipExInit = tm.equipExInit ?? '';
    exm.equipExUp = tm.equipExUp ?? '';
    exm.equipCtDelta = tm.equipCtDelta ?? '';
    exm.extraCtShortenPct = Number(tm.extraCtShortenPct) || 0;
    exm.limitBreakReducePct = tm.limitBreakReducePct ?? '';
  }
}

function normalizeSkillRecordSyncMeta(meta) {
  if (!isPlainObject(meta)) return undefined;
  const out = { ...meta };
  if (typeof out.char === 'string') out.char = nfcStr(out.char);
  if (typeof out.face === 'string') out.face = nfcStr(out.face);
  if (Array.isArray(out.targets)) {
    out.targets = out.targets
      .filter(isPlainObject)
      .map((t) => ({
        ...t,
        char: typeof t.char === 'string' ? nfcStr(t.char) : '',
        face: typeof t.face === 'string' ? nfcStr(t.face) : '',
      }));
  }
  return out;
}

function normalizeSkillRecordEntry(rec) {
  const out = {
    ...rec,
    char: nfcStr(rec.char || ''),
    face: nfcStr(rec.face || ''),
  };
  if (rec._syncMeta !== undefined) {
    const nm = normalizeSkillRecordSyncMeta(rec._syncMeta);
    if (nm) out._syncMeta = nm;
    else delete out._syncMeta;
  }
  return out;
}

function normalizeDamageTargets(damage, source) {
  // Read before merging the blank default array or clamping the saved target.
  const { enemyCountGlobal, targetGlobalNum, enemyNotes } = resolveEnemyTargets(source || damage, { importing: true });
  damage.enemyCount = enemyCountGlobal;
  damage.target = `敌${targetGlobalNum}`;
  const syncedTarget = parseEnemyTarget(source?.syncedTarget);
  if (syncedTarget) damage.syncedTarget = `敌${syncedTarget}`;
  else delete damage.syncedTarget;
  damage.enemyNotes = enemyNotes;
  damage.inkAssumeInside = damage.inkAssumeInside === true;
  damage.zonePriority = damage.zonePriority === 'ink' ? 'ink' : 'flame';
  delete damage.targetNotes;
}

function normalizeTimelineOverrides(timeline) {
  if (!isPlainObject(timeline.stepOverrides)) timeline.stepOverrides = {};
  for (const [step, ovr] of Object.entries(timeline.stepOverrides)) {
    if (!isPlainObject(ovr)) {
      delete timeline.stepOverrides[step];
      continue;
    }
    const target = parseEnemyTarget(ovr.target);
    if (target) ovr.target = `敌${target}`;
    else delete ovr.target;
    if (isPlainObject(ovr.actions)) {
      for (const [sk, sv] of Object.entries(ovr.actions)) {
        if (sv === '待機') delete ovr.actions[sk];
      }
    }
  }
}

function sanitizeTeamWorkspace(rawWs, rawSrcForCompat = null) {
  const defWs = createDefaultTeamWorkspace();
  const src = isPlainObject(rawWs) ? rawWs : {};
  const ws = {
    fullBattle: normalizeFullBattle(src.fullBattle),
    damage: isPlainObject(src.damage) ? deepMergeDefaults(defWs.damage, src.damage) : defWs.damage,
    skillRecords: Array.isArray(src.skillRecords)
      ? src.skillRecords.filter(isPlainObject).slice(0, 30).map(normalizeSkillRecordEntry)
      : [],
    skillSpecial: isPlainObject(src.skillSpecial) ? deepMergeDefaults(defWs.skillSpecial, src.skillSpecial) : defWs.skillSpecial,
    exLoop: isPlainObject(src.exLoop) ? deepMergeDefaults(defWs.exLoop, src.exLoop) : defWs.exLoop,
    raid: isPlainObject(src.raid) ? deepMergeDefaults(defWs.raid, src.raid) : defWs.raid,
    score: isPlainObject(src.score) ? deepMergeDefaults(defWs.score, src.score) : defWs.score,
  };

  // Normalize damage
  ws.damage.sourceMode = ws.damage.sourceMode === 'manual' ? 'manual' : 'timeline';
  ws.damage.showBuffCoverage = ws.damage.showBuffCoverage !== false;
  ws.damage.showAxisOverview = Boolean(ws.damage.showAxisOverview);
  if (ws.damage.timelineEvalStep !== '' && ws.damage.timelineEvalStep != null) {
    const sn = Math.floor(Number(ws.damage.timelineEvalStep));
    ws.damage.timelineEvalStep = Number.isFinite(sn) && sn >= 1 ? sn : '';
  } else {
    ws.damage.timelineEvalStep = '';
  }
  ws.damage.slots = [0, 1, 2, 3, 4].map((i) => {
    const baseS = defWs.damage.slots[i];
    const sl = Array.isArray(ws.damage.slots) && isPlainObject(ws.damage.slots[i])
      ? deepMergeDefaults(baseS, ws.damage.slots[i])
      : baseS;
    sl.enchantType = '无';
    sl.enchantVal = 0;
    if (sl.manualExtraHits === undefined) sl.manualExtraHits = '';
    if (!isPlainObject(sl.stepExtraHits)) sl.stepExtraHits = {};
    if (sl.syncedExtraHitsMeta != null && !isPlainObject(sl.syncedExtraHitsMeta)) {
      sl.syncedExtraHitsMeta = null;
    } else if (isPlainObject(sl.syncedExtraHitsMeta) && typeof sl.syncedExtraHitsMeta.cardKey === 'string') {
      sl.syncedExtraHitsMeta.cardKey = nfcStr(sl.syncedExtraHitsMeta.cardKey);
    }
    return sl;
  });
  normalizeDamageTargets(ws.damage, src.damage);
  if (!isPlainObject(ws.damage.unison)) ws.damage.unison = defWs.damage.unison;
  if (!Array.isArray(ws.damage.unison.enemies) || ws.damage.unison.enemies.length < 5) {
    ws.damage.unison.enemies = defWs.damage.unison.enemies;
  }

  // Normalize skillSpecial 5-slot arrays
  if (!Array.isArray(ws.skillSpecial.godManual) || ws.skillSpecial.godManual.length < 5) {
    ws.skillSpecial.godManual = ['', '', '', '', ''];
  }
  if (!Array.isArray(ws.skillSpecial.subAttrManual) || ws.skillSpecial.subAttrManual.length < 5) {
    ws.skillSpecial.subAttrManual = ['', '', '', '', ''];
  }

  // Normalize exLoop
  delete ws.exLoop.retryNMode; // Retired Abyss gauge setting in older team backups
  if (rawSrcForCompat && isPlainObject(ws.exLoop.timeline)) {
    const rawVer = Number(rawSrcForCompat?.exLoop?.timeline?.stunBreakDefaultVersion || 0);
    if (rawVer < 2) {
      ws.exLoop.timeline.assumeStunBreak = false;
      ws.exLoop.timeline.stunBreakDefaultVersion = 2;
    }
    const rawStunVer = Number(rawSrcForCompat?.exLoop?.timeline?.stunnedEnemiesDefaultVersion || 0);
    if (rawStunVer < 2) {
      ws.exLoop.timeline.stunnedEnemies = 5;
      ws.exLoop.timeline.stunnedEnemiesDefaultVersion = 2;
      if (isPlainObject(ws.exLoop.steady)) ws.exLoop.steady.stunnedEnemies = 5;
    }
  }
  ws.exLoop.members = [0, 1, 2, 3, 4].map((i) => {
    const baseM = defWs.exLoop.members[i];
    return Array.isArray(ws.exLoop.members) && isPlainObject(ws.exLoop.members[i])
      ? deepMergeDefaults(baseM, ws.exLoop.members[i])
      : baseM;
  });
  if (!Array.isArray(ws.exLoop.timeline?.initPositions) || ws.exLoop.timeline.initPositions.length < 5) {
    ws.exLoop.timeline.initPositions = ['', '', '', '', ''];
  }
  if (!Array.isArray(ws.exLoop.timeline?.defaultActions) || ws.exLoop.timeline.defaultActions.length < 5) {
    ws.exLoop.timeline.defaultActions = ['EX1', 'EX1', 'EX2', 'EX1', '普攻'];
  } else {
    ws.exLoop.timeline.defaultActions = ws.exLoop.timeline.defaultActions.map((a) => (a === '待機' ? '普攻' : a));
  }
  normalizeTimelineOverrides(ws.exLoop.timeline);
  if (ws.exLoop.timeline) {
    const sm = ws.exLoop.timeline.steadySyncMeta;
    if (isPlainObject(sm) && Number(sm.coveredSteps) >= 5) {
      const outSteps = Array.isArray(sm.preservedOutOfRangeSteps)
        ? sm.preservedOutOfRangeSteps.map((n) => Math.floor(Number(n))).filter((n) => Number.isInteger(n) && n >= 1 && n <= 80)
        : [];
      ws.exLoop.timeline.steadySyncMeta = {
        coveredSteps: Math.max(5, Math.min(80, Math.floor(Number(sm.coveredSteps)))),
        activeBeatCount: Math.max(0, Math.floor(Number(sm.activeBeatCount) || 0)),
        expandedActionCount: Math.max(0, Math.floor(Number(sm.expandedActionCount) || 0)),
        preservedCount: Math.max(0, Math.floor(Number(sm.preservedCount) || 0)),
        emptyBeatCount: Math.max(0, Math.floor(Number(sm.emptyBeatCount) || 0)),
        preservedOutOfRangeCount: Math.max(0, Math.floor(Number(sm.preservedOutOfRangeCount) || 0)),
        preservedOutOfRangeSteps: outSteps,
      };
    } else {
      ws.exLoop.timeline.steadySyncMeta = null;
    }
  }

  // Normalize raid
  ws.raid.anchorMode = ws.raid.anchorMode === 'start' ? 'start' : 'end';
  const normShieldLen = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(1, Math.min(10, Math.floor(n))) : 10;
  };
  ws.raid.shield1Len = normShieldLen(ws.raid.shield1Len);
  ws.raid.shield2Len = normShieldLen(ws.raid.shield2Len);
  if (!Array.isArray(ws.raid.subAttr) || ws.raid.subAttr.length < 5) ws.raid.subAttr = ['', '', '', '', ''];
  ws.raid.rows = Array.from({ length: 23 }, (_, rIdx) => {
    const srcRow = Array.isArray(ws.raid.rows) && isPlainObject(ws.raid.rows[rIdx]) ? ws.raid.rows[rIdx] : null;
    const acts = srcRow && Array.isArray(srcRow.actions) ? [0, 1, 2, 3, 4].map((ci) => String(srcRow.actions[ci] ?? '')) : ['', '', '', '', ''];
    const rawLs = srcRow?.leaderSlot;
    const parsedLs = rawLs !== '' && rawLs !== null && rawLs !== undefined ? Number(rawLs) : NaN;
    const leaderSlot = Number.isInteger(parsedLs) && parsedLs >= 0 && parsedLs < 5 ? parsedLs : null;
    const rowOut = { leader: srcRow ? String(srcRow.leader ?? '') : '', leaderSlot, actions: acts };
    if (srcRow && Array.isArray(srcRow.stepSubAttrs) && srcRow.stepSubAttrs.length >= 5) {
      rowOut.stepSubAttrs = [0, 1, 2, 3, 4].map((ci) => String(srcRow.stepSubAttrs[ci] ?? ''));
    }
    if (srcRow && Array.isArray(srcRow.stepGodFlags) && srcRow.stepGodFlags.length >= 5) {
      rowOut.stepGodFlags = [0, 1, 2, 3, 4].map((ci) => Boolean(srcRow.stepGodFlags[ci]));
    }
    return rowOut;
  });

  return ws;
}

export function captureActiveTeamWorkspace(state) {
  if (!state || !Array.isArray(state.teams)) return;
  const team = state.teams[state.activeTeamIndex];
  if (!team || typeof team !== 'object') return;
  team.workspace = clonePlain({
    fullBattle: state.fullBattle,
    damage: state.damage,
    skillRecords: state.skillRecords,
    skillSpecial: state.skillSpecial,
    exLoop: state.exLoop,
    raid: state.raid,
    score: state.score,
  });
}

function applyWorkspaceToTopLevel(state, ws) {
  const clean = clonePlain(ws);
  state.fullBattle = clean.fullBattle;
  state.damage = clean.damage;
  state.skillRecords = clean.skillRecords;
  state.skillSpecial = clean.skillSpecial;
  state.exLoop = clean.exLoop;
  state.raid = clean.raid;
  state.score = clean.score;
}

/**
 * Atomically switch the active team:
 * 1) Persist the outgoing team's live EX-loop / skillRecords / skillSpecial / raid / damage / score into its own `team.workspace`.
 * 2) Restore the target team's independent `team.workspace` (or initialize a clean default workspace if absent).
 * 3) Keep per-card global enchants (`cardEnchants`) synced across all teams and team-owned equips/tiers synced into `exLoop.members`.
 */
export function switchActiveTeam(state, nextTeamIndex, dbIndex = null) {
  if (!state || !Array.isArray(state.teams) || state.teams.length === 0) return false;
  const nextIdx = Number(nextTeamIndex);
  if (!Number.isInteger(nextIdx) || nextIdx < 0 || nextIdx >= state.teams.length) return false;
  if (nextIdx === state.activeTeamIndex) {
    syncAllTeamsCardEnchants(state, dbIndex);
    return false;
  }

  captureActiveTeamWorkspace(state);
  state.activeTeamIndex = nextIdx;

  const nextTeam = state.teams[nextIdx];
  const nextWs = sanitizeTeamWorkspace(nextTeam?.workspace, null);
  applyWorkspaceToTopLevel(state, nextWs);
  syncExLoopMembersFromTeam(state.exLoop, nextTeam);
  syncAllTeamsCardEnchants(state, dbIndex);
  captureActiveTeamWorkspace(state);
  return true;
}

export function resetActiveTeamWorkspace(state) {
  if (!state || !Array.isArray(state.teams)) return;
  const fresh = createDefaultTeamWorkspace();
  // Clearing the quick formation must leave its independent battle plans intact.
  fresh.fullBattle = normalizeFullBattle(state.fullBattle);
  applyWorkspaceToTopLevel(state, fresh);
  const team = state.teams[state.activeTeamIndex];
  if (team) {
    syncExLoopMembersFromTeam(state.exLoop, team);
    captureActiveTeamWorkspace(state);
  }
}

export function createEmptyTeam(name) {
  return {
    name,
    autoBaseStats: true,
    useStandardEquip: true,
    members: [0, 1, 2, 3, 4].map(() => ({
      char: '',
      face: '',
      tier: 'C3',
      customStats: false,
      atk: 0,
      hp: 0,
      equipAtk: '',
      equipHp: '',
      magicBroom: null,
      critArmor: null,
      equipCritDmg: '',
      equipExInit: '',
      equipExUp: '',
      equipCtDelta: '',
      extraCtShortenPct: 0,
      limitBreakReducePct: '',
      enchantType: '无',
      enchantVal: 0,
      normalEnchants: [
        { type: '无', val: 0 },
        { type: '无', val: 0 },
        { type: '无', val: 0 },
      ],
    })),
    sister1: '',
    sister2: '',
    workspace: createDefaultTeamWorkspace(),
  };
}

export function createDefaultDamageSlot(index) {
  return {
    acting: '是',
    skill: 'EX2',
    rush: 101,
    crit: '是',
    element: '有利',
    stun: '是',
    unisonBonus: 0,
    selfAtkBuff: 0,
    charge: '无',
    burstLv: 0,
    inkLv: '',
    inkFronts: null,
    renki: '',
    swordDance: false,
    manualExtraHits: '',
    extraHits: '',
    syncedExtraHits: '',
    syncedExtraHitsMeta: null,
    stepExtraHits: {},
    overheal: 200,
    consumedEx: 500,
    useCount: 3,
    enchantType: '无',
    enchantVal: 50,
    mechCut: '',
    enemyReduction: 0,
    position: index + 1,
    enemyOverride: '',
  };
}

export function createDefaultLoopConfig() {
  return {
    retryBomb: 'all', // Abyss EX2+ post-step refund estimate, 'off' disables it
    subTab: 'timeline', // 'timeline' (一体化排轴工作台) | 'steady' (稳态周期快检)
    timeStopReady: false, // 时停暖机已完成：固定所有单位行动 CT 为 5
    maxInitCounters: false, // 实战后半轴专用：将累加型技能/新春晴餅/爆裂LV/各觉醒计数/Sister累计初始值拉满
    showAdvancedMembers: false, // 是否展开角色高级参数（装CT/额外缩短/附魔）
    collapsePartyStrip: false, // 是否折叠顶部编队配置条以全屏专注排轴
    showStepDetails: false, // 是否在排轴表内展开扣费/拉条/槽位明细（默认关闭=清爽Excel模式）
    showStepCt: false, // 是否开启单步返回CT编辑与拉回1CT概率显示（默认关闭=清爽填表模式）
    members: [0, 1, 2, 3, 4].map(() => ({
      tier: 'C3',          // '★3' | '★4' | '★5' | 'C1' | 'C2' | 'C3'
      startAwake: false,   // 开局即处于觉醒/固有状态（用于跳过暖机直接测试觉醒态）
      initAwakeGauge: '',  // 开局固有槽初始值（留空=0，填满 maxGauge 自动视为开局觉醒）
      initCounter: '',     // 开局专属计数初始值（晴餅/爆裂LV/天啓LV/輪廻LV/妄想LV/渇望LV/威光/制圧/崩壊/累加已施放数等；留空=随「初始计数拉满」自动）
      initBonusProcs: '',  // 双计数卡副计数（如 リィベル|書を照らす光 1战限3回 RUSH×2 历史触发数，与 EX1 已用数分离保存）
      exInitOverride: '',
      equipExInit: '',     // Blank = auto (Wiki accessory EX); number = manual override
      exUpOverride: '',
      equipExUp: '',       // Blank = auto (Weapon+30 + Armor+30 + Wiki accessory EX上昇); number = manual override
      equipCtDelta: '',    // Blank = auto (Wiki accessory CT); number = manual override
      ctMinOverride: '',
      ctMaxOverride: '',
      limitBreakReducePct: '', // Blank = auto from tier (★3=0%, ★4=5%, ★5~C3=10%)
      extraCtShortenPct: 0,
      extraExUpBuff: 0,
      withered: false,
    })),
    steady: {
      ctMode: 'max',
      ctInterval: 1,
      globalCtShortenPct: 0,
      globalSkillExUp: 0,
      steadyRush: 100,
      fohActive: true,
      stunnedEnemies: 5,
      sisterUnisonExPct: '',
      sisterCycleEx: 0,
      sisterActiveMode: 'auto', // 'auto' | 'every_cycle' | 'off'
      sisterSlotOverrides: [
        { enabled: true, triggersPerCycle: '' },
        { enabled: true, triggersPerCycle: '' },
      ],
      beats: [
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
      ],
    },
    timeline: {
      steps: 16,
      ctMode: 'max',
      rocketStart: 'PERFECT',
      autoDowngradeOnLowEx: true,
      fohActive: true,
      assumeStunBreak: false, // 默认不假定破韧技能击晕敌人（避免 メルエル《極光》/蘭美/アルテ EX1 误触发自退1CT与吸EX；可全局开启或在单步格子点击切换）
      stunBreakDefaultVersion: 2,
      raidAdvRushOnly: true, // 总力战规则：非有利单位攻击不提供 RUSH（仅按主属性/种族判定；副属性与神属性仅影响总力战削盾）
      initStarMarkLv: 'auto', // 'auto'(时停自动LV4+) | '0' | '1' | '4' | '6'
      initHealDrive: 'auto', // 'auto'(时停或开局觉醒自动15CT) | 'on'(15CT) | 'always'(常驻) | 'off'
      stunnedEnemies: 5,
      stunnedEnemiesDefaultVersion: 2,
      sisterActiveMode: 'auto', // 'auto' | 'manual' | 'off'
      sisterInitGauge: 20,
      sisterInitTriggers: ['', ''], // 累计型Sister(ルルカ【Xmas】/ラクシャ)开局前已触发次数（留空=随「初始计数拉满」自动）
      sisterUnisonExPct: '',
      initExOverride: '',
      initRush: 0,
      initPositions: ['', '', '', '', ''],
      defaultActions: ['EX1', 'EX1', 'EX2', 'EX1', '普攻'],
      stepOverrides: {},
      steadySyncMeta: null,
    },
  };
}

export function createDefaultRaidState() {
  return {
    round: 'r1',
    adv1: '光',
    adv2: '',
    enemies: 5,
    linkExLoop: true, // 默认实时引用 EX 循环排轴
    anchorMode: 'end', // 'end'（对齐盾后 1CT）| 'start'（对齐盾前 1CT）
    anchorStep: '',   // 空=默认末步(end)或首步#1(start)，也可手填步号如 14
    shield1Len: 10,   // 一盾削盾轴长（1~10 CT，默认满盾 10CT；提前破盾可调短）
    shield2Len: 10,   // r3 二盾削盾轴长（1~10 CT，默认满盾 10CT；提前破盾可调短）
    subAttr: ['', '', '', '', ''],
    rows: Array.from({ length: 23 }, () => ({ leader: '', leaderSlot: null, actions: ['', '', '', '', ''] })),
  };
}

export function createDefaultScoreState() {
  return {
    round: 'r1',
    clearSec: 60,
    maxRush: 100,
    rocketStart: 1,
    unisonMembers: 5,
    rumbleWins: 5,
    breakCount: '',
    challenges: 1,
    overheal: 0,
    actionCount: 70,
    maxDmgOverride: '',
    overkillOverride: '',
  };
}

export function createDefaultState() {
  const teams = [1, 2, 3, 4, 5].map((n) => createEmptyTeam(`阵容${n}`));
  const initWs = createDefaultTeamWorkspace();

  // Per-card global enchant overrides (empty by default: every card automatically gets its profession's GOD-max defaults!)
  const cardEnchants = {};

  const stateObj = {
    schemaVersion: 3,
    equipDefaultVersion: 2,
    enchantDefaultVersion: 3,
    demoTeamsClearedVersion: 2,
    extraHitsMigrationVersion: 3,
    scoreActionDefaultVersion: 2,
    counterSemanticVersion: 1,
    theme: 'dark',
    activePage: 'team',
    activeTeamIndex: 0,
    teams,
    cardEnchants,
    fullBattle: initWs.fullBattle,
    damage: initWs.damage,
    skillRecords: initWs.skillRecords,
    skillSpecial: initWs.skillSpecial,
    exLoop: initWs.exLoop,
    raid: initWs.raid,
    score: initWs.score,
    teamFilter: {
      attr: '',
      race: '',
      prof: '',
      attackType: '',
    },
    library: {
      tab: 'cards', // 'cards' | 'skills' | 'sisters' | 'help' | 'changelog'
      changelogKind: '',
      query: '',
      attr: '',
      race: '',
      prof: '',
      attackType: '',
      belonging: '',
      trait: '',
      sortBy: 'no',
      tier: 'C3',
      skillSlot: '',
      effectType: '',
      loopTag: '',
      sisSpeed: '',
      sisTag: '',
      page: 1,
      pageSize: 50,
    },
  };
  syncAllTeamsCardEnchants(stateObj);
  captureActiveTeamWorkspace(stateObj);
  return stateObj;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Strictly validate an imported v3 state payload BEFORE merging or persisting.
 * Throws a clear error if any structural field is missing or corrupted (e.g. `teams: [null]`).
 */
export function validateV3StateStructure(raw) {
  if (!isPlainObject(raw)) throw new Error('配置根节点必须是对象');
  if (raw.teams !== undefined) {
    if (!Array.isArray(raw.teams) || raw.teams.length === 0) {
      throw new Error('teams 必须是非空数组');
    }
    for (let ti = 0; ti < raw.teams.length; ti++) {
      const tm = raw.teams[ti];
      if (!isPlainObject(tm)) throw new Error(`teams[${ti}] 不是有效队伍对象`);
      if (tm.members !== undefined) {
        if (!Array.isArray(tm.members) || tm.members.length < 5) {
          throw new Error(`teams[${ti}].members 必须是包含 5 名角色的数组`);
        }
        for (let mi = 0; mi < 5; mi++) {
          if (!isPlainObject(tm.members[mi])) {
            throw new Error(`teams[${ti}].members[${mi}] 不是有效角色对象`);
          }
        }
      }
      if (tm.workspace !== undefined && !isPlainObject(tm.workspace)) {
        throw new Error(`teams[${ti}].workspace 必须是对象`);
      }
    }
  }
  if (raw.activeTeamIndex !== undefined) {
    const idx = Number(raw.activeTeamIndex);
    const maxLen = Array.isArray(raw.teams) ? raw.teams.length : 5;
    if (!Number.isInteger(idx) || idx < 0 || idx >= maxLen) {
      throw new Error(`activeTeamIndex(${raw.activeTeamIndex}) 超出队伍范围`);
    }
  }
  if (raw.damage !== undefined) {
    if (!isPlainObject(raw.damage)) throw new Error('damage 必须是对象');
    if (raw.damage.slots !== undefined) {
      if (!Array.isArray(raw.damage.slots) || raw.damage.slots.length < 5 || !raw.damage.slots.slice(0, 5).every(isPlainObject)) {
        throw new Error('damage.slots 必须是包含 5 个槽位对象的数组');
      }
    }
    if (raw.damage.unison !== undefined && !isPlainObject(raw.damage.unison)) {
      throw new Error('damage.unison 必须是对象');
    }
  }
  if (raw.exLoop !== undefined) {
    if (!isPlainObject(raw.exLoop)) throw new Error('exLoop 必须是对象');
    if (raw.exLoop.members !== undefined) {
      if (!Array.isArray(raw.exLoop.members) || raw.exLoop.members.length < 5 || !raw.exLoop.members.slice(0, 5).every(isPlainObject)) {
        throw new Error('exLoop.members 必须是包含 5 个成员对象的数组');
      }
    }
    if (raw.exLoop.timeline !== undefined && !isPlainObject(raw.exLoop.timeline)) {
      throw new Error('exLoop.timeline 必须是对象');
    }
    if (raw.exLoop.steady !== undefined && !isPlainObject(raw.exLoop.steady)) {
      throw new Error('exLoop.steady 必须是对象');
    }
  }
  if (raw.skillRecords !== undefined) {
    if (!Array.isArray(raw.skillRecords) || !raw.skillRecords.every(isPlainObject)) {
      throw new Error('skillRecords 必须是技能记录对象数组');
    }
  }
  if (raw.raid !== undefined) {
    if (!isPlainObject(raw.raid)) throw new Error('raid 必须是对象');
    if (raw.raid.rows !== undefined) {
      if (!Array.isArray(raw.raid.rows) || !raw.raid.rows.every((r) => isPlainObject(r) && (r.actions === undefined || Array.isArray(r.actions)))) {
        throw new Error('raid.rows 包含无效行结构');
      }
    }
  }
  if (raw.cardEnchants !== undefined && !isPlainObject(raw.cardEnchants)) {
    throw new Error('cardEnchants 必须是对象');
  }
  if (raw.score !== undefined && !isPlainObject(raw.score)) {
    throw new Error('score 必须是对象');
  }
}

// Sanitize a merged state so every fixed-length array and index is guaranteed valid for rendering
function sanitizeMergedState(def, merged, rawSrc = null) {
  const out = merged;
  out.fullBattle = normalizeFullBattle(rawSrc?.fullBattle ?? rawSrc?.teams?.[rawSrc?.activeTeamIndex]?.workspace?.fullBattle);
  if (!Array.isArray(out.teams) || out.teams.length === 0) out.teams = def.teams;
  out.teams = out.teams.map((tm, ti) => {
    const baseTeam = def.teams[ti] || createEmptyTeam(`阵容${ti + 1}`);
    const tObj = isPlainObject(tm) ? deepMergeDefaults(baseTeam, tm) : baseTeam;
    if (!Array.isArray(tObj.members) || tObj.members.length < 5) {
      tObj.members = baseTeam.members;
    } else {
      tObj.members = [0, 1, 2, 3, 4].map((mi) => {
        const baseM = baseTeam.members[mi] || createEmptyTeam('').members[mi];
        const mObj = isPlainObject(tObj.members[mi]) ? deepMergeDefaults(baseM, tObj.members[mi]) : baseM;
        mObj.char = nfcStr(mObj.char || '');
        mObj.face = nfcStr(mObj.face || '');
        return mObj;
      });
    }
    tObj.sister1 = nfcStr(tObj.sister1 || '');
    tObj.sister2 = nfcStr(tObj.sister2 || '');
    return tObj;
  });
  const activeIdx = Number(out.activeTeamIndex);
  out.activeTeamIndex = Number.isInteger(activeIdx) && activeIdx >= 0 && activeIdx < out.teams.length ? activeIdx : 0;

  // Normalize damage.slots (5 objects) & enemyCount/target consistency
  if (!isPlainObject(out.damage)) out.damage = def.damage;
  out.damage.sourceMode = out.damage.sourceMode === 'manual' ? 'manual' : 'timeline';
  out.damage.showBuffCoverage = out.damage.showBuffCoverage !== false;
  out.damage.showAxisOverview = Boolean(out.damage.showAxisOverview);
  if (out.damage.timelineEvalStep !== '' && out.damage.timelineEvalStep != null) {
    const sn = Math.floor(Number(out.damage.timelineEvalStep));
    out.damage.timelineEvalStep = Number.isFinite(sn) && sn >= 1 ? sn : '';
  } else {
    out.damage.timelineEvalStep = '';
  }
  out.damage.slots = [0, 1, 2, 3, 4].map((i) => {
    const baseS = def.damage.slots[i];
    const sl = Array.isArray(out.damage.slots) && isPlainObject(out.damage.slots[i])
      ? deepMergeDefaults(baseS, out.damage.slots[i])
      : baseS;
    if (isPlainObject(sl.syncedExtraHitsMeta) && typeof sl.syncedExtraHitsMeta.cardKey === 'string') {
      sl.syncedExtraHitsMeta.cardKey = nfcStr(sl.syncedExtraHitsMeta.cardKey);
    }
    return sl;
  });
  normalizeDamageTargets(out.damage, rawSrc?.damage);
  if (!isPlainObject(out.damage.unison)) out.damage.unison = def.damage.unison;
  if (!Array.isArray(out.damage.unison.enemies) || out.damage.unison.enemies.length < 5) {
    out.damage.unison.enemies = def.damage.unison.enemies;
  }
  // One-time migration (mechCutDefaultVersion < 2): convert legacy untouched all-zero mechCut into '' (auto Total War gimmick reduction)
  if (rawSrc && Number(rawSrc?.damage?.mechCutDefaultVersion || 0) < 2) {
    out.damage.autoRaidMechCut = true;
    out.damage.mechCutDefaultVersion = 2;
    const allZero = out.damage.slots.every((s) => s.mechCut === 0 || s.mechCut === '0' || s.mechCut === '' || s.mechCut == null);
    if (allZero) {
      for (const s of out.damage.slots) s.mechCut = '';
    }
  }

  // Normalize exLoop.members (5 objects) & migrate old default assumeStunBreak=true -> false once
  if (!isPlainObject(out.exLoop)) out.exLoop = def.exLoop;
  delete out.exLoop.retryNMode;
  if (rawSrc && isPlainObject(out.exLoop.timeline)) {
    const rawVer = Number(rawSrc?.exLoop?.timeline?.stunBreakDefaultVersion || 0);
    if (rawVer < 2) {
      out.exLoop.timeline.assumeStunBreak = false;
      out.exLoop.timeline.stunBreakDefaultVersion = 2;
    }
    const rawStunVer = Number(rawSrc?.exLoop?.timeline?.stunnedEnemiesDefaultVersion || 0);
    if (rawStunVer < 2) {
      out.exLoop.timeline.stunnedEnemies = 5;
      out.exLoop.timeline.stunnedEnemiesDefaultVersion = 2;
      if (isPlainObject(out.exLoop.steady)) out.exLoop.steady.stunnedEnemies = 5;
    }
  }
  out.exLoop.members = [0, 1, 2, 3, 4].map((i) => {
    const baseM = def.exLoop.members[i];
    return Array.isArray(out.exLoop.members) && isPlainObject(out.exLoop.members[i])
      ? deepMergeDefaults(baseM, out.exLoop.members[i])
      : baseM;
  });
  if (Array.isArray(out.exLoop.timeline?.defaultActions)) {
    out.exLoop.timeline.defaultActions = out.exLoop.timeline.defaultActions.map((a) => (a === '待機' ? '普攻' : a));
  }
  normalizeTimelineOverrides(out.exLoop.timeline);

  // Migrate legacy exLoop.members EX equip fields into active team.members once when team lacks them
  const rawActiveTeam = Array.isArray(rawSrc?.teams) ? rawSrc.teams[out.activeTeamIndex] : null;
  const activeTeamObj = out.teams[out.activeTeamIndex];
  if (rawSrc && activeTeamObj?.members && Array.isArray(rawSrc?.exLoop?.members)) {
    const exFields = ['equipExInit', 'equipExUp', 'equipCtDelta', 'extraCtShortenPct', 'limitBreakReducePct'];
    for (let i = 0; i < 5; i++) {
      const rawTm = rawActiveTeam?.members?.[i];
      const rawEx = rawSrc.exLoop.members[i];
      const dstTm = activeTeamObj.members[i];
      if (!dstTm || !isPlainObject(rawEx)) continue;
      for (const f of exFields) {
        if (rawTm?.[f] === undefined && rawEx[f] !== undefined) {
          dstTm[f] = rawEx[f];
        }
      }
    }
  }

  // One-time migration (equipDefaultVersion < 2): enable standard Weapon (648ATK/+30上昇) + Armor (2073HP/+30上昇) + Wiki Accessory,
  // converting legacy default `0` equip fields into `''` (auto) while preserving any non-zero custom overrides!
  if (rawSrc && Number(rawSrc.equipDefaultVersion || 0) < 2) {
    const eqAutoFields = ['equipAtk', 'equipHp', 'equipExInit', 'equipExUp', 'equipCtDelta'];
    for (let ti = 0; ti < out.teams.length; ti++) {
      const tm = out.teams[ti];
      const rawTm = Array.isArray(rawSrc.teams) ? rawSrc.teams[ti] : null;
      if (rawTm?.useStandardEquip !== false) tm.useStandardEquip = true;
      for (let mi = 0; mi < 5; mi++) {
        const m = tm.members[mi];
        if (!m) continue;
        for (const f of eqAutoFields) {
          if (m[f] === 0 || m[f] === '0') m[f] = '';
        }
      }
    }
    for (let mi = 0; mi < 5; mi++) {
      const exm = out.exLoop.members[mi];
      if (!exm) continue;
      for (const f of ['equipExInit', 'equipExUp', 'equipCtDelta']) {
        if (exm[f] === 0 || exm[f] === '0') exm[f] = '';
      }
    }
    out.equipDefaultVersion = 2;
  }

  // Normalize skillRecords (and NFC-normalize legacy NFD char/face names & structured _syncMeta)
  out.skillRecords = Array.isArray(out.skillRecords)
    ? out.skillRecords.filter(isPlainObject).slice(0, 30).map(normalizeSkillRecordEntry)
    : def.skillRecords;

  // Normalize raid.rows (23 rows) & shield axis length settings
  if (!isPlainObject(out.raid)) out.raid = def.raid;
  out.raid.anchorMode = out.raid.anchorMode === 'start' ? 'start' : 'end';
  const normShieldLen = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(1, Math.min(10, Math.floor(n))) : 10;
  };
  out.raid.shield1Len = normShieldLen(out.raid.shield1Len);
  out.raid.shield2Len = normShieldLen(out.raid.shield2Len);
  if (!Array.isArray(out.raid.subAttr) || out.raid.subAttr.length < 5) out.raid.subAttr = ['', '', '', '', ''];
  out.raid.rows = Array.from({ length: 23 }, (_, rIdx) => {
    const srcRow = Array.isArray(out.raid.rows) && isPlainObject(out.raid.rows[rIdx]) ? out.raid.rows[rIdx] : null;
    const acts = srcRow && Array.isArray(srcRow.actions) ? [0, 1, 2, 3, 4].map((ci) => String(srcRow.actions[ci] ?? '')) : ['', '', '', '', ''];
    const rawLs = srcRow?.leaderSlot;
    const parsedLs = rawLs !== '' && rawLs !== null && rawLs !== undefined ? Number(rawLs) : NaN;
    const leaderSlot = Number.isInteger(parsedLs) && parsedLs >= 0 && parsedLs < 5 ? parsedLs : null;
    const rowOut = { leader: srcRow ? String(srcRow.leader ?? '') : '', leaderSlot, actions: acts };
    if (srcRow && Array.isArray(srcRow.stepSubAttrs) && srcRow.stepSubAttrs.length >= 5) {
      rowOut.stepSubAttrs = [0, 1, 2, 3, 4].map((ci) => String(srcRow.stepSubAttrs[ci] ?? ''));
    }
    if (srcRow && Array.isArray(srcRow.stepGodFlags) && srcRow.stepGodFlags.length >= 5) {
      rowOut.stepGodFlags = [0, 1, 2, 3, 4].map((ci) => Boolean(srcRow.stepGodFlags[ci]));
    }
    return rowOut;
  });

  // Normalize per-card global enchant memory (`cardEnchants`) & migrate legacy saves once
  const nextCardEnchants = {};
  const oldEnchVer = rawSrc ? Number(rawSrc.enchantDefaultVersion || 0) : 3;
  if (rawSrc && isPlainObject(rawSrc.cardEnchants)) {
    for (const [cardKey, rec] of Object.entries(rawSrc.cardEnchants)) {
      if (!cardKey || !cardKey.includes('|') || !isPlainObject(rec)) continue;
      const nfcKey = nfcStr(cardKey);
      const norm = normalizeCardEnchantRecord(rec);
      if (oldEnchVer < 3 && isEmptyCardEnchantRecord(norm)) continue;
      if (!nextCardEnchants[nfcKey] || cardKey === nfcKey) {
        nextCardEnchants[nfcKey] = norm;
      }
    }
  } else if (rawSrc) {
    // One-time migration from pre-cardEnchants v3 save: harvest explicit user enchants
    const teamOrder = [
      out.activeTeamIndex,
      ...out.teams.map((_, idx) => idx).filter((idx) => idx !== out.activeTeamIndex),
    ];
    for (const ti of teamOrder) {
      const tm = out.teams[ti];
      const rawTm = Array.isArray(rawSrc.teams) ? rawSrc.teams[ti] : null;
      if (!Array.isArray(tm?.members)) continue;
      for (let mi = 0; mi < 5; mi++) {
        const m = tm.members[mi];
        const key = getCardEnchantKey(m?.char, m?.face);
        if (!key) continue;
        const rawM = isPlainObject(rawTm?.members?.[mi]) ? rawTm.members[mi] : {};
        let overType = rawM.enchantType && rawM.enchantType !== '无' ? rawM.enchantType : '无';
        let overVal = rawM.enchantVal;
        if (overType === '无' && ti === out.activeTeamIndex) {
          const rawDs = Array.isArray(rawSrc.damage?.slots) && isPlainObject(rawSrc.damage.slots[mi]) ? rawSrc.damage.slots[mi] : null;
          if (rawDs?.enchantType && rawDs.enchantType !== '无') {
            overType = rawDs.enchantType;
            overVal = rawDs.enchantVal;
          }
        }
        const normFromSlot = normalizeCardEnchantRecord({
          enchantType: overType,
          enchantVal: overVal,
          normalEnchants: rawM.normalEnchants,
        });
        if (isEmptyCardEnchantRecord(normFromSlot)) continue;
        if (!nextCardEnchants[key]) {
          nextCardEnchants[key] = normFromSlot;
        } else {
          const existing = nextCardEnchants[key];
          if (existing.enchantType === '无' && normFromSlot.enchantType !== '无') {
            existing.enchantType = normFromSlot.enchantType;
            existing.enchantVal = normFromSlot.enchantVal;
          }
          const existingHasNorm = existing.normalEnchants.some((s) => s.type !== '无');
          const slotHasNorm = normFromSlot.normalEnchants.some((s) => s.type !== '无');
          if (!existingHasNorm && slotHasNorm) {
            existing.normalEnchants = normFromSlot.normalEnchants;
          }
        }
      }
    }
  } else if (isPlainObject(out.cardEnchants)) {
    for (const [cardKey, rec] of Object.entries(out.cardEnchants)) {
      if (!cardKey || !cardKey.includes('|') || !isPlainObject(rec)) continue;
      const nfcKey = nfcStr(cardKey);
      if (!nextCardEnchants[nfcKey] || cardKey === nfcKey) {
        nextCardEnchants[nfcKey] = normalizeCardEnchantRecord(rec);
      }
    }
  }
  out.cardEnchants = nextCardEnchants;
  // Keep oldEnchVer (< 3) until upgradeLegacyCardEnchants(out, dbIndex) completes with full 302-card profession lookup
  out.enchantDefaultVersion = oldEnchVer >= 3 ? 3 : oldEnchVer;
  upgradeLegacyCardEnchants(out, null);
  // Ensure every team has standard weapon+armor+Lv60 accessory enabled by default
  for (const tm of out.teams) {
    if (tm && tm.useStandardEquip === undefined) tm.useStandardEquip = true;
  }
  // Clear legacy global damage.slots enchant fields so they can never leak across teams
  for (let i = 0; i < 5; i++) {
    if (out.damage?.slots?.[i]) {
      out.damage.slots[i].enchantType = '无';
      out.damage.slots[i].enchantVal = 0;
    }
  }

  // One-time cleanup: clear legacy seeded demo teams (阵容1·光神演示 / 阵容2·EX循环演示 / 阵容3·2.1.5基线)
  // including demo teams whose slots were reordered/tweaked during testing, while preserving user-renamed custom teams!
  if (rawSrc && Number(rawSrc.demoTeamsClearedVersion || 0) < 2) {
    let clearedTeam3 = false;
    let clearedActive = false;
    for (let ti = 0; ti < Math.min(3, out.teams.length); ti++) {
      if (isLegacyDemoTeam(out.teams[ti], ti)) {
        out.teams[ti] = createEmptyTeam(`阵容${ti + 1}`);
        if (ti === 2) clearedTeam3 = true;
        if (ti === out.activeTeamIndex) clearedActive = true;
      }
    }
    if (clearedTeam3 && isLegacyDemoSkillRecords(out.skillRecords)) {
      out.skillRecords = [];
    }
    if (clearedActive) {
      const firstPopulated = out.teams.findIndex((t) => Array.isArray(t?.members) && t.members.some((m) => m?.char));
      out.activeTeamIndex = firstPopulated >= 0 ? firstPopulated : 0;
    }
    out.demoTeamsClearedVersion = 2;
  }

  // Normalize per-team independent workspaces (`teams[ti].workspace`) so each team keeps its own
  // EX-loop (defaultActions, initPositions, steps, initRush, stepOverrides, timeStopReady, steady),
  // skillRecords, skillSpecial, raid, damage & score independently!
  for (let ti = 0; ti < out.teams.length; ti++) {
    const tm = out.teams[ti];
    if (!tm || typeof tm !== 'object') continue;
    const rawTm = Array.isArray(rawSrc?.teams) && isPlainObject(rawSrc.teams[ti]) ? rawSrc.teams[ti] : null;
    if (ti === out.activeTeamIndex) {
      syncExLoopMembersFromTeam(out.exLoop, tm);
      captureActiveTeamWorkspace(out);
    } else if (rawTm && isPlainObject(rawTm.workspace)) {
      const cleanWs = sanitizeTeamWorkspace(rawTm.workspace, rawTm.workspace);
      syncExLoopMembersFromTeam(cleanWs.exLoop, tm);
      tm.workspace = cleanWs;
    } else if (isPlainObject(tm.workspace)) {
      const cleanWs = sanitizeTeamWorkspace(tm.workspace, null);
      syncExLoopMembersFromTeam(cleanWs.exLoop, tm);
      tm.workspace = cleanWs;
    } else {
      const freshWs = createDefaultTeamWorkspace();
      syncExLoopMembersFromTeam(freshWs.exLoop, tm);
      tm.workspace = freshWs;
    }
  }

  if (!isPlainObject(out.library)) out.library = def.library;
  const libPage = Math.floor(Number(out.library.page) || 1);
  out.library.page = Number.isFinite(libPage) && libPage >= 1 ? libPage : 1;
  const libSize = Math.floor(Number(out.library.pageSize));
  out.library.pageSize = [0, 30, 50, 100].includes(libSize) ? libSize : 50;
  if (!isPlainObject(out.teamFilter)) out.teamFilter = def.teamFilter;

  // Detect legacy pre-3.1.7 saves (including v3.1.5 with migrationVersion=2) that may carry:
  // 1) legacy global `extraHits` (stored before `manualExtraHits` was split out), or
  // 2) legacy unscoped bare-number `stepExtraHits[step]` (stored without skill tag before v3.1.6).
  // Do NOT delete user values automatically; tag/wrap safely and surface a non-destructive notice.
  if (rawSrc && Number(rawSrc.extraHitsMigrationVersion || 0) < 3) {
    const legacyHits = [];
    for (let ti = 0; ti < out.teams.length; ti++) {
      const tm = out.teams[ti];
      const dmgSlots = ti === out.activeTeamIndex ? out.damage?.slots : tm?.workspace?.damage?.slots;
      if (!Array.isArray(dmgSlots)) continue;
      for (let si = 0; si < 5; si++) {
        const sl = dmgSlots[si];
        const m = tm?.members?.[si];
        if (!sl) continue;
        if (sl.extraHits !== '' && sl.extraHits != null) {
          sl._isLegacyExtraHits = true;
          legacyHits.push({
            teamIndex: ti,
            teamName: tm?.name || `阵容${ti + 1}`,
            slotIndex: si,
            char: m?.char || `槽${si + 1}`,
            face: m?.face || '',
            value: sl.extraHits,
            isSyncProneCard: m?.face === '雨のち新春晴れ' || m?.face === '円環の守護天使',
          });
        }
        if (isPlainObject(sl.stepExtraHits)) {
          for (const [stepKey, rawStepVal] of Object.entries(sl.stepExtraHits)) {
            if (rawStepVal === '' || rawStepVal == null || isPlainObject(rawStepVal)) continue;
            const parsed = Number(rawStepVal);
            if (!Number.isInteger(parsed) || parsed < 0) continue;
            sl.stepExtraHits[stepKey] = { val: parsed, skill: '', legacyUnscoped: true };
            legacyHits.push({
              teamIndex: ti,
              teamName: tm?.name || `阵容${ti + 1}`,
              slotIndex: si,
              char: m?.char || `槽${si + 1}`,
              face: m?.face || '',
              value: parsed,
              step: stepKey,
              isLegacyStep: true,
              isSyncProneCard: false,
            });
          }
        }
      }
    }
    if (legacyHits.length > 0) {
      out._legacyExtraHitsNotice = legacyHits;
    }
    captureActiveTeamWorkspace(out);
  }
  out.extraHitsMigrationVersion = 3;
  reconcileLegacyExtraHitsNotice(out);

  // Preserve legacy Raid Score actionCount on import (do not silently overwrite user-entered 20 -> 70;
  // newly created teams default to 70 via createEmptyScore()).
  // Also migrate v3.2.2–v3.2.8 (scoreActionDefaultVersion === 1 && counterSemanticVersion < 1)
  // リィベル|書を照らす光 initCounter -> initBonusProcs (RUSH×2 procs), while preserving
  // v3.2.1 (scoreActionDefaultVersion === 0) initCounter as prior EX1 uses across ALL teams!
  if (rawSrc && Number(rawSrc.scoreActionDefaultVersion || 0) === 1 && Number(rawSrc.counterSemanticVersion || 0) < 1) {
    const migrateLibelleMembers = (teamObj, exLoopObj) => {
      if (!teamObj?.members || !exLoopObj?.members) return;
      for (let si = 0; si < 5; si++) {
        const tm = teamObj.members[si];
        const em = exLoopObj.members[si];
        if (!tm || !em) continue;
        if (tm.char === 'リィベル' && tm.face === '書を照らす光') {
          const hasOldCounter = em.initCounter !== '' && em.initCounter !== null && em.initCounter !== undefined;
          const hasNewBonus = em.initBonusProcs !== '' && em.initBonusProcs !== null && em.initBonusProcs !== undefined;
          if (hasOldCounter && !hasNewBonus) {
            em.initBonusProcs = em.initCounter;
            em.initCounter = '';
          }
        }
      }
    };
    migrateLibelleMembers(out.teams[out.activeTeamIndex], out.exLoop);
    for (let ti = 0; ti < out.teams.length; ti++) {
      if (ti === out.activeTeamIndex) continue;
      if (out.teams[ti]?.workspace?.exLoop) {
        migrateLibelleMembers(out.teams[ti], out.teams[ti].workspace.exLoop);
      }
    }
    captureActiveTeamWorkspace(out);
  }
  out.scoreActionDefaultVersion = 2;
  out.counterSemanticVersion = 1;

  return out;
}

/**
 * Reconcile `state._legacyExtraHitsNotice` against actual remaining unresolved legacy extra-hits entries.
 * Removes any entry that has already been bound to a skill, restored, cleared, overwritten, or swapped away,
 * and deletes `state._legacyExtraHitsNotice` once no unresolved items remain.
 */
export function reconcileLegacyExtraHitsNotice(state) {
  if (!state || typeof state !== 'object') return [];
  if (!Array.isArray(state._legacyExtraHitsNotice) || state._legacyExtraHitsNotice.length === 0) {
    delete state._legacyExtraHitsNotice;
    return [];
  }
  const kept = [];
  for (const item of state._legacyExtraHitsNotice) {
    if (!item || typeof item !== 'object') continue;
    const ti = Number(item.teamIndex);
    const si = Number(item.slotIndex);
    const tm = Array.isArray(state.teams) ? state.teams[ti] : null;
    const dmgSlots = ti === state.activeTeamIndex ? state.damage?.slots : tm?.workspace?.damage?.slots;
    const sl = Array.isArray(dmgSlots) ? dmgSlots[si] : null;
    if (!sl) continue;
    if (item.isLegacyStep) {
      const sk = String(item.step ?? '');
      const cur = sk && isPlainObject(sl.stepExtraHits) ? sl.stepExtraHits[sk] : null;
      if (isPlainObject(cur) && cur.legacyUnscoped) {
        kept.push(item);
      }
    } else {
      if (sl.extraHits !== '' && sl.extraHits != null && sl._isLegacyExtraHits) {
        kept.push(item);
      }
    }
  }
  if (kept.length > 0) {
    state._legacyExtraHitsNotice = kept;
  } else {
    delete state._legacyExtraHitsNotice;
  }
  return kept;
}

let lastCorruptedSavedRaw = null;
let lastCorruptedSavedReason = '';

export function getCorruptedSavedBackup() {
  return lastCorruptedSavedRaw ? { raw: lastCorruptedSavedRaw, reason: lastCorruptedSavedReason } : null;
}

export function clearCorruptedSavedBackup() {
  lastCorruptedSavedRaw = null;
  lastCorruptedSavedReason = '';
}

export function loadSavedState() {
  const def = createDefaultState();
  lastCorruptedSavedRaw = null;
  lastCorruptedSavedReason = '';
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      // Seamless upgrade path from legacy Android 1.0.x (`kurusta.inputs.v1`)
      const legacyRaw = localStorage.getItem('kurusta.inputs.v1');
      if (legacyRaw) {
        try {
          const mig = importBackupJson(legacyRaw, def);
          if (mig?.ok && mig.state) return mig.state;
        } catch {
          // Ignore incompatible legacy storage and start clean
        }
      }
      return def;
    }
    const parsed = JSON.parse(raw);
    validateV3StateStructure(parsed);
    const merged = deepMergeDefaults(def, parsed);
    return sanitizeMergedState(def, merged, parsed);
  } catch (err) {
    try {
      lastCorruptedSavedRaw = localStorage.getItem(STORAGE_KEY);
    } catch {
      lastCorruptedSavedRaw = null;
    }
    lastCorruptedSavedReason = err?.message || '本地存档格式损坏';
    return def;
  }
}

export function saveState(state) {
  try {
    captureActiveTeamWorkspace(state);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: err?.message || '浏览器存储写入失败（可能处于无痕模式或空间已满）' };
  }
}

function deepMergeDefaults(def, src) {
  if (Array.isArray(def)) {
    return Array.isArray(src) ? clonePlain(src) : clonePlain(def);
  }
  if (def && typeof def === 'object') {
    const out = { ...def };
    if (src && typeof src === 'object') {
      for (const k of Object.keys(src)) {
        if (k in def) out[k] = deepMergeDefaults(def[k], src[k]);
        else out[k] = src[k] && typeof src[k] === 'object' ? clonePlain(src[k]) : src[k];
      }
    }
    return out;
  }
  return src !== undefined ? src : def;
}

/**
 * Detect enemy-count mismatches (`damage.enemyCount` vs `raid.enemies`) across all 5 teams
 * (e.g. when loading/importing legacy v3.1.1 / v2.0.x backups where the two pages were decoupled).
 * Preserves existing values without silently overwriting them so the user can choose which side to unify to.
 */
export function detectEnemyCountConflicts(state) {
  if (!state || !Array.isArray(state.teams)) return [];
  const conflicts = [];
  for (let ti = 0; ti < state.teams.length; ti++) {
    const tm = state.teams[ti];
    if (!tm || typeof tm !== 'object') continue;
    const isActive = ti === state.activeTeamIndex;
    const dmgObj = isActive ? state.damage : tm.workspace?.damage;
    const raidObj = isActive ? state.raid : tm.workspace?.raid;
    const dEc = Math.max(1, Math.min(5, Math.floor(Number(dmgObj?.enemyCount) || 5)));
    const rEc = Math.max(1, Math.min(5, Math.floor(Number(raidObj?.enemies) || 5)));
    if (dEc !== rEc) {
      conflicts.push({
        teamIndex: ti,
        teamName: tm.name || `阵容${ti + 1}`,
        isActive,
        damageEnemies: dEc,
        raidEnemies: rEc,
      });
    }
  }
  return conflicts;
}

/**
 * Resolve enemy-count mismatches across all conflicting teams (or one teamIndex) by unifying to either
 * `'damage'` or `'raid'`, clamping `damage.target` and `exLoop` stunned-enemy counts accordingly.
 */
export function resolveEnemyCountConflicts(state, preferSource = 'damage', onlyTeamIndex = null) {
  if (!state || !Array.isArray(state.teams)) return 0;
  let fixed = 0;
  const applyToPair = (dmgObj, raidObj, nextEc) => {
    if (dmgObj) {
      dmgObj.enemyCount = nextEc;
      const mTgt = String(dmgObj.target || '敌1').match(/敌(\d+)/);
      const curTgt = mTgt ? Number(mTgt[1]) : 1;
      if (curTgt > nextEc) dmgObj.target = `敌${nextEc}`;
    }
    if (raidObj) {
      raidObj.enemies = nextEc;
    }
    // Note: Do NOT permanently overwrite exLoop.timeline.stunnedEnemies / steady.stunnedEnemies!
    // The EX-loop engine dynamically clamps stunnedEnemies to <= raid.enemies at runtime,
    // so temporarily unifying to 1 enemy won't permanently cap future 5-enemy calculations.
  };
  for (let ti = 0; ti < state.teams.length; ti++) {
    if (onlyTeamIndex != null && ti !== onlyTeamIndex) continue;
    const tm = state.teams[ti];
    if (!tm || typeof tm !== 'object') continue;
    const isActive = ti === state.activeTeamIndex;
    const dmgObj = isActive ? state.damage : tm.workspace?.damage;
    const raidObj = isActive ? state.raid : tm.workspace?.raid;
    const dEc = Math.max(1, Math.min(5, Math.floor(Number(dmgObj?.enemyCount) || 5)));
    const rEc = Math.max(1, Math.min(5, Math.floor(Number(raidObj?.enemies) || 5)));
    if (dEc === rEc) continue;
    const nextEc = preferSource === 'raid' ? rEc : dEc;
    applyToPair(dmgObj, raidObj, nextEc);
    if (isActive) {
      captureActiveTeamWorkspace(state);
    }
    fixed++;
  }
  return fixed;
}

// Reorder all per-slot (0..4) structures atomically according to `newOrder` where `newOrder[newIdx] = oldIdx`.
// Preserves character stats, equips, enchants, timeline overrides/leaders, steady beats, damage slots & raid rows.
export function reorderTeamSlots(state, newOrder) {
  if (!Array.isArray(newOrder) || newOrder.length !== 5) return false;
  const seen = new Set(newOrder.map((n) => Number(n)));
  if (seen.size !== 5 || ![0, 1, 2, 3, 4].every((i) => seen.has(i))) return false;
  const order = newOrder.map((n) => Number(n));
  if (order.every((v, i) => v === i)) return false;

  const oldToNew = [0, 0, 0, 0, 0];
  order.forEach((oldIdx, newIdx) => {
    oldToNew[oldIdx] = newIdx;
  });
  const permArr = (arr) => (Array.isArray(arr) && arr.length >= 5 ? order.map((oldIdx) => arr[oldIdx]) : arr);

  // 1. Active team members
  const team = state.teams?.[state.activeTeamIndex];
  if (team && Array.isArray(team.members) && team.members.length >= 5) {
    team.members = permArr(team.members);
  }

  // 2. EX-Loop member configs, timeline positions/defaults/overrides, steady beats
  if (state.exLoop) {
    if (Array.isArray(state.exLoop.members)) {
      state.exLoop.members = permArr(state.exLoop.members);
    }
    const tl = state.exLoop.timeline;
    if (tl) {
      if (Array.isArray(tl.initPositions)) tl.initPositions = permArr(tl.initPositions);
      if (Array.isArray(tl.defaultActions)) tl.defaultActions = permArr(tl.defaultActions);
      if (tl.stepOverrides && typeof tl.stepOverrides === 'object') {
        const nextOvr = {};
        for (const [stepKey, ovr] of Object.entries(tl.stepOverrides)) {
          if (!ovr || typeof ovr !== 'object') {
            nextOvr[stepKey] = ovr;
            continue;
          }
          const copy = { ...ovr };
          if (copy.leader != null && copy.leader !== '' && Number.isFinite(Number(copy.leader))) {
            const oldL = Number(copy.leader);
            if (oldL >= 0 && oldL < 5) copy.leader = oldToNew[oldL];
          }
          if (copy.actions && typeof copy.actions === 'object') {
            const remappedActs = {};
            for (const [oldSlotKey, actVal] of Object.entries(copy.actions)) {
              const oldS = Number(oldSlotKey);
              if (Number.isInteger(oldS) && oldS >= 0 && oldS < 5) {
                remappedActs[oldToNew[oldS]] = actVal;
              } else {
                remappedActs[oldSlotKey] = actVal;
              }
            }
            copy.actions = remappedActs;
          }
          if (copy.stunBreak && typeof copy.stunBreak === 'object') {
            const remappedStun = {};
            for (const [oldSlotKey, stunVal] of Object.entries(copy.stunBreak)) {
              const oldS = Number(oldSlotKey);
              if (Number.isInteger(oldS) && oldS >= 0 && oldS < 5) {
                remappedStun[oldToNew[oldS]] = stunVal;
              } else {
                remappedStun[oldSlotKey] = stunVal;
              }
            }
            copy.stunBreak = remappedStun;
          }
          if (copy.returnCt && typeof copy.returnCt === 'object') {
            const remappedRetCt = {};
            for (const [oldSlotKey, ctVal] of Object.entries(copy.returnCt)) {
              const oldS = Number(oldSlotKey);
              if (Number.isInteger(oldS) && oldS >= 0 && oldS < 5) {
                remappedRetCt[oldToNew[oldS]] = ctVal;
              } else {
                remappedRetCt[oldSlotKey] = ctVal;
              }
            }
            copy.returnCt = remappedRetCt;
          }
          nextOvr[stepKey] = copy;
        }
        tl.stepOverrides = nextOvr;
      }
    }
    const beats = state.exLoop.steady?.beats;
    if (Array.isArray(beats)) {
      for (const b of beats) {
        if (!Array.isArray(b?.actions)) continue;
        b.actions = b.actions
          .map((a) => ({ ...a, slotIdx: a.slotIdx >= 0 && a.slotIdx < 5 ? oldToNew[a.slotIdx] : a.slotIdx }))
          .sort((a, b2) => a.slotIdx - b2.slotIdx);
      }
    }
  }

  // 3. Damage slots & 1-based unison leader
  if (state.damage) {
    if (Array.isArray(state.damage.slots) && state.damage.slots.length >= 5) {
      state.damage.slots = permArr(state.damage.slots).map((sl, newIdx) => ({ ...sl, position: newIdx + 1 }));
      for (const ds of state.damage.slots) {
        delete ds.syncedInk;
        if (Array.isArray(ds.syncedLily?.beforeSlots)) {
          ds.syncedLily.beforeSlots = ds.syncedLily.beforeSlots.map((i) => oldToNew[i]);
        }
      }
    }
    if (state.damage.unison && state.damage.unison.leader != null) {
      const oldLeaderIdx = Math.max(0, Math.min(4, Math.floor(Number(state.damage.unison.leader) || 1) - 1));
      state.damage.unison.leader = oldToNew[oldLeaderIdx] + 1;
    }
  }

  // 4. Skill special per-slot manual states
  if (state.skillSpecial) {
    if (Array.isArray(state.skillSpecial.godManual)) state.skillSpecial.godManual = permArr(state.skillSpecial.godManual);
    if (Array.isArray(state.skillSpecial.subAttrManual)) state.skillSpecial.subAttrManual = permArr(state.skillSpecial.subAttrManual);
  }

  // 5. Total War Raid sub-attributes, manual row actions & slot-indexed leaders
  if (state.raid) {
    if (Array.isArray(state.raid.subAttr)) state.raid.subAttr = permArr(state.raid.subAttr);
    if (state.raid.bulkLeaderChoice != null && state.raid.bulkLeaderChoice !== '__auto_adv__') {
      const oldBulk = Number(state.raid.bulkLeaderChoice);
      if (Number.isInteger(oldBulk) && oldBulk >= 0 && oldBulk < 5) {
        state.raid.bulkLeaderChoice = String(oldToNew[oldBulk]);
      }
    }
    if (Array.isArray(state.raid.rows)) {
      for (const row of state.raid.rows) {
        if (!row) continue;
        if (Array.isArray(row.actions) && row.actions.length >= 5) {
          row.actions = permArr(row.actions);
        }
        if (Array.isArray(row.stepSubAttrs) && row.stepSubAttrs.length >= 5) {
          row.stepSubAttrs = permArr(row.stepSubAttrs);
        }
        if (Array.isArray(row.stepGodFlags) && row.stepGodFlags.length >= 5) {
          row.stepGodFlags = permArr(row.stepGodFlags);
        }
        if (row.leaderSlot !== '' && row.leaderSlot !== null && row.leaderSlot !== undefined) {
          const oldLs = Number(row.leaderSlot);
          if (Number.isInteger(oldLs) && oldLs >= 0 && oldLs < 5) {
            row.leaderSlot = oldToNew[oldLs];
          }
        }
      }
    }
  }

  // 6. Remap active-team legacy extraHits notice slot indices
  if (Array.isArray(state._legacyExtraHitsNotice)) {
    for (const item of state._legacyExtraHitsNotice) {
      if (item && Number(item.teamIndex) === state.activeTeamIndex && Number.isInteger(item.slotIndex) && item.slotIndex >= 0 && item.slotIndex < 5) {
        item.slotIndex = oldToNew[item.slotIndex];
      }
    }
  }

  // 7. Remap structured slot-targeted skill records (e.g. 祝祭礼物 & ここあ front-2 targets) so buffs follow their original card across swaps
  if (Array.isArray(state.skillRecords)) {
    for (const rec of state.skillRecords) {
      const meta = rec && isPlainObject(rec._syncMeta) ? rec._syncMeta : null;
      if (!meta || meta.invalidated) continue;
      if (meta.kind === 'festive_present') {
        const oldIdx = Number(meta.slotIdx);
        if (Number.isInteger(oldIdx) && oldIdx >= 0 && oldIdx < 5) {
          const newIdx = oldToNew[oldIdx];
          meta.slotIdx = newIdx;
          if (rec.overrides?.[1] && typeof rec.overrides[1].cond === 'string' && /^槽(?:位)?\d+/.test(rec.overrides[1].cond)) {
            rec.overrides[1].cond = `槽${newIdx + 1}(${meta.char || ''})`;
          }
        }
      } else if (meta.kind === 'sister_target_slots' && Array.isArray(meta.targets)) {
        const activeParts = [];
        for (const t of meta.targets) {
          if (!isPlainObject(t)) continue;
          const oldIdx = Number(t.slotIdx);
          if (!t.invalidated && Number.isInteger(oldIdx) && oldIdx >= 0 && oldIdx < 5) {
            t.slotIdx = oldToNew[oldIdx];
            activeParts.push(`槽${t.slotIdx + 1}(${t.char || ''})`);
          }
        }
        if (rec.overrides?.[1] && typeof rec.overrides[1].cond === 'string' && activeParts.length > 0) {
          rec.overrides[1].cond = activeParts.join('/');
        }
      }
    }
  }

  return true;
}

/**
 * Reconcile structured slot-bound manual skill records (祝祭礼物 & ここあ front-2 targets)
 * after replacing, changing face, or clearing a party slot. Marks mismatched bindings as invalidated
 * so stale buffs never bleed onto replacement characters, and returns a summary list for UI notifications.
 */
export function reconcileSyncedSkillRecordsWithTeam(state) {
  const invalidatedList = [];
  const team = state?.teams?.[state?.activeTeamIndex];
  const members = Array.isArray(team?.members) ? team.members : [];
  if (!Array.isArray(state?.skillRecords)) return invalidatedList;

  for (const rec of state.skillRecords) {
    const meta = rec && isPlainObject(rec._syncMeta) ? rec._syncMeta : null;
    if (!meta || meta.invalidated) continue;
    if (meta.kind === 'festive_present') {
      const idx = Number(meta.slotIdx);
      const cur = Number.isInteger(idx) && idx >= 0 && idx < 5 ? members[idx] : null;
      const ok = Boolean(
        cur &&
          cur.char &&
          (!meta.char || cur.char === meta.char) &&
          (!meta.face || cur.face === meta.face)
      );
      if (!ok) {
        meta.invalidated = true;
        meta.invalidReason = cur?.char
          ? `槽${idx + 1}已更换为 ${cur.char}，原受礼人 ${meta.char || ''} 已离队，请重新同步`
          : `槽${idx + 1}已清空，原受礼人 ${meta.char || ''} 已离队，请重新同步`;
        invalidatedList.push({ kind: 'festive_present', char: meta.char || '', slotIdx: idx, reason: meta.invalidReason });
      }
    } else if (meta.kind === 'sister_target_slots' && Array.isArray(meta.targets)) {
      let newlyChanged = false;
      const aliveParts = [];
      const lostNames = [];
      for (const t of meta.targets) {
        if (!isPlainObject(t)) continue;
        if (t.invalidated) continue;
        const idx = Number(t.slotIdx);
        const cur = Number.isInteger(idx) && idx >= 0 && idx < 5 ? members[idx] : null;
        const ok = Boolean(
          cur &&
            cur.char &&
            (!t.char || cur.char === t.char) &&
            (!t.face || cur.face === t.face)
        );
        if (!ok) {
          t.invalidated = true;
          newlyChanged = true;
          lostNames.push(t.char || `槽${idx + 1}`);
        } else {
          aliveParts.push(`槽${idx + 1}(${t.char || ''})`);
        }
      }
      if (newlyChanged) {
        if (rec.overrides?.[1]) {
          rec.overrides[1].cond = aliveParts.length > 0 ? aliveParts.join('/') : '无匹配';
        }
        if (aliveParts.length === 0) {
          meta.invalidated = true;
          meta.invalidReason = `原同步目标（${lostNames.join('、')}）已离队，请重新同步`;
        }
        invalidatedList.push({
          kind: 'sister_target_slots',
          char: lostNames.join('、'),
          reason: aliveParts.length === 0 ? meta.invalidReason : `Sister ${rec.face} 原目标 ${lostNames.join('、')} 已离队（其余目标保留，建议重新同步）`,
        });
      }
    }
  }
  return invalidatedList;
}

// Move slot `fromIdx` to `toIdx` (adjacent move = swap; multi-slot move = smooth slide insert)
export function moveTeamSlot(state, fromIdx, toIdx) {
  const f = Number(fromIdx);
  const t = Number(toIdx);
  if (!Number.isInteger(f) || !Number.isInteger(t) || f < 0 || f > 4 || t < 0 || t > 4 || f === t) return false;
  const order = [0, 1, 2, 3, 4];
  const [moved] = order.splice(f, 1);
  order.splice(t, 0, moved);
  return reorderTeamSlots(state, order);
}

// Export JSON backup string
export function exportBackupJson(state) {
  captureActiveTeamWorkspace(state);
  return JSON.stringify(
    {
      format: 'kurusta-web-v3',
      exportedAt: new Date().toISOString(),
      state,
    },
    null,
    2
  );
}

// Import v3 backup or migrate legacy v2 HTML/Android backup (`overrides` or `edits`)
export function importBackupJson(jsonText, currentDef) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('JSON 解析失败，文件不是合法的 JSON 文本');
  }
  if (!isPlainObject(parsed)) {
    throw new Error('备份文件根节点必须是对象');
  }

  // v3 native format
  if (parsed.format === 'kurusta-web-v3') {
    validateV3StateStructure(parsed.state);
    const merged = deepMergeDefaults(currentDef, parsed.state);
    const clean = sanitizeMergedState(currentDef, merged, parsed.state);
    return { ok: true, migrated: false, state: clean, report: null };
  }

  // Legacy v2 HTML/Android backup: real 2.0.3 HTML exports `overrides`, older alias uses `edits`
  const legacyMap = isPlainObject(parsed.overrides)
    ? parsed.overrides
    : isPlainObject(parsed.edits)
    ? parsed.edits
    : null;
  if (legacyMap) {
    const st = structuredClone(currentDef);
    const usedKeys = new Set();
    let migratedCells = 0;
    const take = (key) => {
      if (Object.prototype.hasOwnProperty.call(legacyMap, key)) {
        usedKeys.add(key);
        migratedCells++;
        return { has: true, val: legacyMap[key] };
      }
      return { has: false, val: undefined };
    };

    // 1. 阵容表 blocks (5 teams, starting rows 3, 9, 15, 21, 27; cols B..F)
    const cols = ['B', 'C', 'D', 'E', 'F'];
    for (let bi = 0; bi < 5; bi++) {
      const baseR = 3 + bi * 6;
      let hasManualStats = false;
      const titleHit = take(`阵容表!B${baseR}`);
      if (titleHit.has && titleHit.val) st.teams[bi].name = String(titleHit.val);
      for (let ci = 0; ci < 5; ci++) {
        const c = cols[ci];
        const ch = take(`阵容表!${c}${baseR + 1}`);
        const fa = take(`阵容表!${c}${baseR + 2}`);
        const atk = take(`阵容表!${c}${baseR + 3}`);
        const hp = take(`阵容表!${c}${baseR + 4}`);
        if (ch.has) st.teams[bi].members[ci].char = String(ch.val || '');
        if (fa.has) st.teams[bi].members[ci].face = String(fa.val || '');
        if (atk.has) {
          st.teams[bi].members[ci].atk = Number(atk.val) || 0;
          hasManualStats = true;
        }
        if (hp.has) {
          st.teams[bi].members[ci].hp = Number(hp.val) || 0;
          hasManualStats = true;
        }
      }
      if (hasManualStats) st.teams[bi].autoBaseStats = false;
      const s1 = take(`阵容表!B${baseR + 5}`);
      const s2 = take(`阵容表!E${baseR + 5}`);
      if (s1.has) st.teams[bi].sister1 = String(s1.val || '');
      if (s2.has) st.teams[bi].sister2 = String(s2.val || '');
    }

    // 2. 伤害表 global & slot inputs
    const teamPick = take('伤害表!B2');
    if (teamPick.has) {
      const mNum = String(teamPick.val || '').match(/(\d+)/);
      if (mNum) {
        const ti = Number(mNum[1]) - 1;
        if (ti >= 0 && ti < st.teams.length) st.activeTeamIndex = ti;
      }
    }
    const ecHit = take('伤害表!D2');
    if (ecHit.has) {
      const ec = Math.max(1, Math.min(5, Math.floor(Number(ecHit.val) || 5)));
      st.damage.enemyCount = ec;
    }
    const tgtHit = take('伤害表!E5');
    if (tgtHit.has && tgtHit.val) st.damage.target = String(tgtHit.val);

    const dmgCols = ['C', 'D', 'E', 'F', 'G'];
    for (let ci = 0; ci < 5; ci++) {
      const c = dmgCols[ci];
      const sl = st.damage.slots[ci];
      const mapFields = [
        [6, 'acting', (v) => (v === '否' ? '否' : '是')],
        [7, 'skill', (v) => String(v || 'EX2')],
        [8, 'rush', (v) => (Number.isFinite(Number(v)) ? Number(v) : sl.rush)],
        [9, 'crit', (v) => (v === '否' ? '否' : '是')],
        [10, 'element', (v) => String(v || '有利')],
        [11, 'stun', (v) => (v === '否' ? '否' : '是')],
        [26, 'selfAtkBuff', (v) => Number(v) || 0],
        [27, 'charge', (v) => (v === '有' ? '有' : '无')],
        [30, 'overheal', (v) => Number(v) || 0],
        [31, 'consumedEx', (v) => Number(v) || 0],
        [32, 'useCount', (v) => Number(v) || 0],
        [33, 'mechCut', (v) => Number(v) || 0],
        [34, 'enemyReduction', (v) => Number(v) || 0],
      ];
      for (const [rowNum, field, conv] of mapFields) {
        const hit = take(`伤害表!${c}${rowNum}`);
        if (hit.has) sl[field] = conv(hit.val);
      }
    }

    // 3. 技能表 records (rows 4..23, cols B=char, C=face, D=skill, E=uses, F=target)
    const migratedSkills = [];
    let hasAnySkillOverride = false;
    for (let r = 4; r <= 23; r++) {
      const ch = take(`技能表!B${r}`);
      const fa = take(`技能表!C${r}`);
      const sk = take(`技能表!D${r}`);
      const us = take(`技能表!E${r}`);
      const tg = take(`技能表!F${r}`);
      if (ch.has || fa.has || sk.has || us.has || tg.has) {
        hasAnySkillOverride = true;
        const cStr = String(ch.val || '');
        if (cStr) {
          migratedSkills.push({
            char: cStr,
            face: String(fa.val || ''),
            skill: String(sk.val || ''),
            uses: Math.max(1, Number(us.val) || 1),
            target: String(tg.val || '自动'),
            overrides: {},
          });
        }
      }
    }
    if (hasAnySkillOverride) st.skillRecords = migratedSkills;

    // 4. 总力战 & 总力战分数
    const rRound = take('总力战!B2');
    if (rRound.has && ['r1', 'r2', 'r3'].includes(String(rRound.val))) st.raid.round = String(rRound.val);
    const rAdv1 = take('总力战!F2');
    if (rAdv1.has) st.raid.adv1 = String(rAdv1.val || '');
    const rAdv2 = take('总力战!H2');
    if (rAdv2.has) st.raid.adv2 = String(rAdv2.val || '');
    const rEn = take('总力战!J2');
    if (rEn.has) st.raid.enemies = Math.max(1, Math.min(5, Number(rEn.val) || 5));

    const scoreCells = [
      ['C4', 'round', (v) => String(v || '')],
      ['C5', 'clearSec', (v) => (v === '' || v == null ? '' : Number(v))],
      ['C6', 'maxRush', (v) => (v === '' || v == null ? '' : Number(v))],
      ['C7', 'rocketStart', (v) => (Number(v) === 1 ? 1 : 0)],
      ['C8', 'unisonMembers', (v) => (v === '' || v == null ? '' : Number(v))],
      ['C9', 'rumbleWins', (v) => (v === '' || v == null ? '' : Number(v))],
      ['C10', 'breakCount', (v) => (v === '' || v == null ? '' : Number(v))],
      ['C11', 'challenges', (v) => (v === '' || v == null ? '' : Number(v))],
      ['C12', 'overheal', (v) => (Number(v) === 1 ? 1 : 0)],
      ['C13', 'actionCount', (v) => (v === '' || v == null ? '' : Number(v))],
      ['C17', 'overkillOverride', (v) => (v === '' || v == null ? '' : Number(v))],
    ];
    for (const [cell, field, conv] of scoreCells) {
      const hit = take(`总力战分数!${cell}`);
      if (hit.has) st.score[field] = conv(hit.val);
    }

    const unmappedKeys = Object.keys(legacyMap).filter((k) => !usedKeys.has(k));
    const clean = sanitizeMergedState(currentDef, st);
    return {
      ok: true,
      migrated: true,
      state: clean,
      report: {
        sourceVersion: String(parsed.version || '2.0.x'),
        migratedCells,
        unmappedKeys,
      },
    };
  }

  throw new Error('无法识别的备份文件格式（仅支持 v3 备份或 2.0.x overrides/edits 备份）');
}
