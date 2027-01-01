import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { APP_VERSION, DATA_DATE } from '../src/engine/constants.js';
import { CHANGELOG_ENTRIES } from '../src/changelog.js';
import { buildDbIndex } from '../src/engine/damageEngine.js';
import { createDefaultState } from '../src/state.js';
import { renderLibraryPage } from '../src/ui/raidLibView.js';

const read = file => JSON.parse(fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
const db = read('data/database.json');
const tr = read('data/skill_translations_zh.json');
const chars = db.cards.filter(c => !c.isSister);
const skills = new Map(db.skills.map(s => [s.key, s]));

test('Web metadata, release notes and cache provenance agree', () => {
  assert.equal(db.version, read('package.json').version);
  assert.equal(db.version, APP_VERSION);
  assert.equal(db.dataDate, DATA_DATE);
  assert.deepEqual(CHANGELOG_ENTRIES.filter(e => e.latest), [CHANGELOG_ENTRIES[0]]);
  assert.equal(CHANGELOG_ENTRIES[0].version, db.version);
  assert.equal(CHANGELOG_ENTRIES[0].date, db.builtAt);
  assert.match(db.sources.excelBaseline, /^クルスタ伤害计算器ver\d+\.\d+\.\d+\.xlsx$/);
  const roster = read('data/wiki_char_stats.json');
  const panels = read('data/wiki_char_max_stats.json');
  assert.equal(db.sources.wikiStats, roster.source);
  assert.equal(db.sources.wikiStatsCount, Object.keys(roster.byNo).length);
  assert.equal(db.sources.wikiMaxStatsCount, Object.keys(panels.byKey).length);
  assert.equal(db.sources.wikiMaxUniqueNos, Object.keys(panels.byNo).length);
  assert.equal(panels.total, db.sources.wikiMaxStatsCount);
  assert.equal(panels.wikiMaxCount, chars.length);
  assert.equal(new Set(chars.map(c => c.wikiNo)).size, db.sources.wikiMaxUniqueNos);
  assert.deepEqual(chars.filter(c => c.wikiNo === '006001').map(c => c.key),
    ['クロト|未完の魔王', 'クロト《厄災》|最後の魔王']);
  assert.equal(db.sources.wikiCostCards, Object.keys(read('data/wiki_skill_costs.json')).length);
  assert.equal(db.sources.wikiCostCards + db.sources.webCostCards, chars.length);
});

test('Web identities are unique, normalized, linked and in stable display order', () => {
  for (const [items, field] of [[db.cards, 'key'], [db.skills, 'key'], [db.skills, 'id'], [db.sisters, 'name']]) {
    const ids = items.map(record => record[field]);
    assert.ok(ids.every(key => key && key.normalize('NFC') === key));
    assert.equal(new Set(ids).size, ids.length);
  }
  const cards = new Map(db.cards.map(c => [c.key, c]));
  assert.deepEqual(new Set(db.skills.map(s => s.cardKey)), new Set(cards.keys()));
  assert.deepEqual(new Set(db.cards.filter(c => c.isSister).map(c => c.title)), new Set(db.sisters.map(s => s.name)));
  assert.deepEqual(chars.map(c => c.no), chars.map(c => c.no).sort());
  assert.deepEqual(db.cards.slice(0, chars.length), chars);
  const firstSister = db.skills.findIndex(s => s.isSister);
  assert.ok(firstSister > 0 && db.skills.slice(firstSister).every(s => s.isSister));
  for (const s of db.skills) {
    const c = cards.get(s.cardKey);
    assert.equal(s.key, [c.name, c.title, s.skill].join('|'));
    assert.deepEqual([s.isSister, s.nameZh, s.titleZh], [c.isSister, c.nameZh, c.titleZh]);
  }
  for (const [key, after] of [
    ['ナターシャ|シーエージェント|EX2（强化）', 'ナターシャ|シーエージェント|EX2'],
    ['ヴィーナス|祝祭のフィクサー|EX1', 'セシア《前夜》|夜明けにみるユメ|EX2（强化）'],
    ['シスター|ヴィーナス【Xmas】|チームスキル', 'シスター|ナターシャ【HW】|アクティブ'],
  ]) assert.equal(db.skills[db.skills.findIndex(s => s.key === key) - 1]?.key, after);
});

test('Summary counts final nonempty effect lists once per skill and every localized record', () => {
  const count = field => db.skills.filter(s => Array.isArray(s.loop[field]) && s.loop[field].length > 0).length;
  const translated = db.skills.filter(s => s.zhText.trim()).length;
  const sisters = db.sisters.filter(s =>
    [s.nameZh, s.passiveZh, s.activeZh, s.activeTargetZh, s.triggerZh].every(t => t.trim())).length;
  assert.deepEqual(db.summary, {
    totalCards: db.cards.length, charCards: chars.length, sisterCards: db.sisters.length,
    wikiStatsMatched: chars.filter(c => c.wikiNo && c.stats.source === 'wiki_max_core3').length,
    totalSkills: db.skills.length,
    loopCoverage: {
      notes: count('notesAdvance'), ct: count('ctMods'), exUp: count('exUp'), exGain: count('exGain'),
      exReduce: count('exCostReduce'), charge: count('chargeGrant'), trMatched: translated,
    },
    translationCoverage: {
      cards: db.cards.filter(c => c.nameZh.trim() && c.titleZh.trim()).length, skills: translated, sisters,
    },
  });
  assert.equal(db.summary.wikiStatsMatched, chars.length);
  assert.equal(db.summary.translationCoverage.cards, db.cards.length);
  assert.equal(translated, db.skills.length);
  assert.equal(sisters, db.sisters.length);
});

test('Translation cache has exact keys, complete localized text and every reviewed correction', () => {
  assert.equal(tr.skillCount, Object.keys(tr.skills).length);
  assert.equal(tr.sisterCount, Object.keys(tr.sisters).length);
  assert.deepEqual(tr.skills, Object.fromEntries(db.skills.map(s => [s.key, s.zhText])));
  assert.deepEqual(tr.sisters, Object.fromEntries(db.sisters.map(({name, passiveZh, triggerZh, activeTargetZh, activeZh}) =>
    [name, { passiveZh, triggerZh, activeTargetZh, activeZh }])));
  const reviewed = read('data/translation_overrides.json');
  for (const [group, index] of [['skills', skills], ['sisters', new Map(db.sisters.map(s => [s.name, s]))]]) {
    for (const [key, patch] of Object.entries(reviewed[group])) {
      for (const [field, source] of Object.entries(patch.source)) assert.equal(index.get(key)[field], source, key);
      assert.deepEqual(tr[group][key], patch.translation);
    }
  }
  for (const text of [...Object.values(tr.skills), ...Object.values(tr.sisters).flatMap(s => Object.values(s))]) {
    assert.ok(text.trim());
    assert.doesNotMatch(text, /[ぁ-んァ-ヶー]/u);
  }
  const base = 'ナターシャ|シーエージェント|EX2';
  const enhanced = base + '（强化）';
  assert.ok(Object.hasOwn(tr.skills, enhanced));
  assert.equal(skills.get(base).effects[0].value, 40);
  assert.equal(skills.get(enhanced).effects[0].value, 60);
  assert.equal(skills.get(enhanced).id, 'skill:11300202:enh');
});

test('Web-only mechanics, labels and case-sensitive Xmas IDs survive workbook refreshes', () => {
  const loop = key => skills.get(key).loop;
  const team = skills.get('シスター|ヴィーナス【Xmas】|チームスキル');
  const active = skills.get('シスター|ヴィーナス【Xmas】|アクティブ');
  assert.equal(team.id, 'sister:ヴィーナス_Xmas:skill:チームスキル');
  assert.equal(active.id, 'sister:ヴィーナス_Xmas:skill:アクティブ');
  assert.equal(team.effects[2].value, 15);
  assert.equal(active.effects[0].refKind, 'unison_count');
  assert.equal(active.effects[0].refDefault, 2);
  assert.equal(skills.get('グロリア|大胆な晴れ着姿？|EX2').titleZh, '大胆的晴着装扮？');
  assert.equal(skills.get('シノ|楚々として艶やか|EX2').titleZh, '楚楚动人');
  assert.equal(loop('オオヒメ(ちぃ)|天恵の幼アバター|EX2').exGain[0].gate.minRush, 50);
  assert.equal(loop('ルリエル|加護の角笛|EX1').ctMods[0].target.scope, 'highest_atk');
  assert.equal(loop('ルリエル|加護の角笛|EX1').ctMods[0].condBonus.additive, true);
  assert.equal(loop('リィベル|書を照らす光|EX1').notesAdvance[0].target.includeSelfSubAttr, true);
  assert.deepEqual(loop('グレイス|蝶妖精の蒼騎士|EX1').rushGain[0].gate, { minEx: 300 });
  assert.deepEqual(loop('ウルスラ|愛の伝道者|EX1').rushGain[0].gate, { left2SameProf: true });
  assert.equal(skills.get('クーシェン|空神メイド化計画|EX2').effects[0].durationCt, 30);
  assert.equal(skills.get('リーエン|皇妃に仕える剣|EX2').effects[0].condition, '@G炎N4/@MK_標的');
  assert.equal(skills.get('シスター|イクシリオン【チョコ】|アクティブ').effects[0].condition, '神族/水');
});

test('New Year Sisters keep the Lv10 notice, localized skill text, targeting and gated slots together', () => {
  const source = read('data/new_sisters_20270101.json');
  const cases = [
    ['パテル【新春】', '帕提尔【新春】', '神族', 'ATK', '27010115'],
    ['煌嶺【新春】', '煌岭【新春】', '魔族', 'SUP', '27010116'],
  ];
  assert.deepEqual(source.sisters.map(s => s.name), cases.map(c => c[0]));
  for (const [name, zh, race, type, id] of cases) {
    const row = source.sisters.find(r => r.name === name);
    const s = db.sisters.find(r => r.name === name);
    const team = skills.get('シスター|' + name + '|チームスキル');
    const active = skills.get('シスター|' + name + '|アクティブ');
    assert.equal(db.sources.newSisters20270101[name], row.notice);
    assert.equal(new URL(row.notice).searchParams.get('info_id'), id);
    assert.deepEqual([s.nameZh, s.attribute, s.race, s.type, s.chargeSpeed], [zh, '水', race, type, '']);
    assert.equal(s.releaseDate.replaceAll('/', '-'), source.date);
    assert.equal(s.trigger + 'に発動', row.trigger);
    assert.equal(s.activeText, row.active);
    assert.equal(s.passiveText, row.baseAtk + '/〔緑〕' + row.limitBreak + '\n' + row.passive + '\n〔赤〕' + row.awaken);
    for (const [skill, field, label] of [[team, 'passive', row.teamSkill], [active, 'active', row.activeSkill]]) {
      assert.equal(skill.skillName, label);
      assert.equal(skill.fullText, s[field + 'Text']);
      assert.equal(skill.zhText, s[field + 'Zh']);
      assert.deepEqual(skill.loop, s[field + 'Loop']);
      for (const e of skill.effects) assert.equal(e.condition, e.type === '易伤' ? '' : '水/' + race);
    }
    assert.deepEqual(team.effects.slice(0, 2).map(e => [e.slot, e.type, e.value]), [[1, '加攻', 100], [2, '属性伤害', 20]]);
    const effects = active.effects.map(e => [e.slot, e.type, e.value, e.durationCt, e.refDefault]);
    if (type === 'ATK') {
      assert.equal(team.effects.length, 2);
      assert.deepEqual(effects, [[1, '加攻', 150, 15, 1], [2, '暴伤', 10, 10, 1], [3, '加攻', 100, 15, 0]]);
      assert.match(active.effects[2].caliber, /敌方眩晕槽归零累计次数≥5/);
    } else {
      const stack = team.effects[2];
      assert.deepEqual([stack.slot, stack.type, stack.value, stack.refDefault, stack.cap], [3, '眩晕加算', 5, 0, 15]);
      assert.equal(stack.caliber, '每数·累加型·自身のアクティブスキルが2回目以降');
      assert.deepEqual(effects, [[1, '易伤', 3, 10, 1], [2, '加攻', 100, 15, 1]]);
      assert.equal(active.range, '单体');
      assert.equal(active.effects[0].caliber, '每数·異なるタイプの味方の数');
    }
  }
});

test('Cumulative skill search returns only Kourei’s passive for the New Year Sister', () => {
  const state = createDefaultState();
  Object.assign(state.library, { tab: 'skills', query: '煌岭【新春】', loopTag: 'cumulative' });
  const html = renderLibraryPage({ state, dbIndex: buildDbIndex(db) });
  assert.equal(html.split('class="lib-zh-text"').length - 1, 1);
  assert.match(html, /煌嶺【新春】/);
  assert.match(html, /📈累加型/);
  assert.match(html, /自身のアクティブスキルが2回目以降/);
});
