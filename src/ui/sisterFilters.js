// Shared, read-only Sister search for the library and the two formation views.
import { parseSisterLoopSpec } from '../engine/exLoopEngine.js';

export const SISTER_SPEED_OPTIONS = [
  ['', '全部充能速度'], ['fast6', '极快 · 6'], ['mid9', '快 · 09～10'],
  ['std12', '标准 · 12～13'], ['slow15', '慢 · 15～16'], ['unknown', '未标注'],
];

export const SISTER_EFFECT_OPTIONS = [
  ['', '全部效果'], ['notes', '我方拉条 / 移位'], ['ct', '行动 CT 缩短'],
  ['exGain', '回 EX / EX 上升'], ['exCost', 'EX 减费'], ['uniEx', '合击 EX / 增幅'],
  ['atk', '主动加攻'], ['attrDmg', '属性增伤'], ['crit', '暴击 / 暴伤'],
  ['vuln', '敌方易伤'], ['charge', '蓄力相关'], ['heal', 'HP 回复'],
  ['cumulative', '累加 / RUSH 相关'],
];

// Nicknames are search-only. Never rewrite the Japanese key used in saves.
const SISTER_VARIANTS = {
  Xmas: ['圣诞', '聖誕', '圣诞节', 'クリスマス', 'Christmas'],
  HW: ['万圣', '萬聖', '万圣节', 'ハロウィン', 'Halloween'],
  新春: ['新年', '正月'], 水着: ['泳衣', '夏日'], チョコ: ['巧克力', '情人'],
  悪戯: ['恶作剧', '悪戯', '恶戏'], バニー: ['兔女郎', '兔装'],
};
const SISTER_NICKNAMES = {
  ネーゼマイン: ['麦因', '麦茵', '奈泽麦因'],
  ヴィーナス: ['Venus', '維納斯'], フィオナ: ['菲欧娜', 'Fiona'],
  ステラ: ['斯特拉'],
};

function foldSisterSearch(text) {
  return String(text || '').normalize('NFKC').toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/[\s【】《》「」()[\]・·]/g, '')
    .replace(/ex(?:技能|すきる)(?=[12])/g, 'ex');
}

function sisterNameTerms(s) {
  const [jp, variant] = s.name.split(/[【】《》]/);
  const [zh, variantZh] = (s.nameZh || '').split(/[【】《》]/);
  const names = [jp, zh, ...(SISTER_NICKNAMES[jp] || [])].filter(Boolean);
  const variants = [variant, variantZh, ...(SISTER_VARIANTS[variant] || [])].filter(Boolean);
  return [s.name, s.nameZh, ...names, ...variants.flatMap((v) => names.flatMap((n) => [v + n, n + v]))];
}

function sisterEffectTags(s, loopSpec, tsSkill, actSkill) {
  const tags = new Set();
  const { passives, activeEffects } = loopSpec;
  const effects = [...(tsSkill?.effects || []), ...(actSkill?.effects || [])];
  const types = new Set(effects.map((e) => e.type));
  const active = new Set(activeEffects.map((e) => e.kind));
  const text = `${s.passiveText || ''}\n${s.activeText || ''}`;
  // The manual Rumble assist moves an ally to 0, outside ordinary timeline moves.
  const rumbleMove = /味方/.test(s.activeTarget) && /[0０]位置に強制移動/.test(s.activeText);
  if (rumbleMove || active.has('notes_advance') || activeEffects.some((e) => e.kind.startsWith('warp_'))) tags.add('notes');
  if (passives.firstCtDelta.length || passives.permCtDelta.length || active.has('ct_shorten')) tags.add('ct');
  if (passives.initExBonus || passives.exUp.length || active.has('ex_instant') || active.has('ex_up')) tags.add('exGain');
  if (passives.firstExCostReduce.length) tags.add('exCost');
  if (active.has('unison_ex_pct') || types.has('合击增幅')) tags.add('uniEx');
  // Every Sister grants base ATK. Filter for the additional active buff.
  if (actSkill?.effects?.some((e) => e.type === '加攻')) tags.add('atk');
  if (types.has('属性伤害')) tags.add('attrDmg');
  if (types.has('暴伤') || /クリティカル/.test(text)) tags.add('crit');
  if (types.has('易伤')) tags.add('vuln');
  if (/チャージ/.test(text + '\n' + s.trigger)) tags.add('charge');
  if (active.has('heal_hp')) tags.add('heal');
  if (effects.some((e) => /累加|RUSH/i.test(e.caliber)) || /ラッシュ|RUSH|発動する(?:度|たび)/i.test(text + '\n' + s.trigger)) {
    tags.add('cumulative');
  }
  return tags;
}

export function buildSisterCandidates(dbIndex) {
  return dbIndex.db.sisters.map((s) => {
    const loopSpec = parseSisterLoopSpec(s);
    const tsSkill = dbIndex.skillByKey.get(`シスター|${s.name}|チームスキル`);
    const actSkill = dbIndex.skillByKey.get(`シスター|${s.name}|アクティブ`);
    const tags = sisterEffectTags(s, loopSpec, tsSkill, actSkill);
    const { estimated, min } = loopSpec.chargeSpeed;
    const speed = estimated ? 'unknown' : ({ 6: 'fast6', 9: 'mid9', 12: 'std12', 15: 'slow15' })[min];
    const terms = [
      ...sisterNameTerms(s), `${s.attribute}属性`, s.attribute === '闇' && '暗属性', s.attribute === '炎' && '火属性',
      s.race, s.race === '人間' ? '人族' : '',
      s.passiveText, s.passiveZh, s.activeText, s.activeZh, s.trigger, s.triggerZh, s.activeTarget, s.activeTargetZh,
      ...loopSpec.passiveTags, ...loopSpec.activeTags,
      ...[...(tsSkill?.effects || []), ...(actSkill?.effects || [])].map((e) => e.type),
      tags.has('notes') && '拉条 前进 移位', tags.has('ct') && '缩CT 减CT CT缩短 行动加速',
      tags.has('exCost') && '减费 降费', tags.has('attrDmg') && '属性增伤',
      tags.has('heal') && '回血 治疗 HP回复', tags.has('crit') && '暴击',
      /発動する(?:度|たび)/.test(s.passiveText + s.activeText) && '累加',
      loopSpec.activeEffects.some((e) => e.kind === 'ex_instant') && '回费 回EX 回复EX',
    ];
    const search = terms.filter(Boolean).map(foldSisterSearch).join('\n');
    return { s, loopSpec, tsSkill, actSkill, tags, speed, search };
  });
}

export function filterSisterCandidates(candidates, filters) {
  const words = String(filters.query || '').trim().split(/\s+/).map(foldSisterSearch).filter(Boolean);
  return candidates.filter(({ s, tags, speed, search }) =>
    (!filters.attr || filters.attr === s.attribute) &&
    (!filters.race || s.race.includes(filters.race)) &&
    (!filters.sisSpeed || filters.sisSpeed === speed) &&
    (!filters.sisTag || tags.has(filters.sisTag)) &&
    words.every((word) => search.includes(word)));
}
