import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildDbIndex } from '../src/engine/damageEngine.js';
import { buildSisterCandidates, filterSisterCandidates, SISTER_EFFECT_OPTIONS, SISTER_SPEED_OPTIONS } from '../src/ui/sisterFilters.js';
import { renderSisterCandidate, renderSisterPickerButton } from '../src/ui/sisterPicker.js';
import { bindSearchInput } from '../src/ui/searchInput.js';

const db = JSON.parse(readFileSync(new URL('../data/database.json', import.meta.url), 'utf8'));
const before = structuredClone(db.sisters);
const rows = buildSisterCandidates(buildDbIndex(db));
const names = (filters) => filterSisterCandidates(rows, filters).map(({ s }) => s.name);
const search = (query) => names({ query });
const tagged = (sisTag) => names({ sisTag });
const fromSource = (predicate) => db.sisters.filter(predicate).map((s) => s.name);

// The same event controller drives the debounced page fields and the live Sister picker.
function searchField(initial = '', delay = 0) {
  const el = Object.assign(new EventTarget(), { value: initial, isConnected: true });
  const commits = [], results = [];
  const control = bindSearchInput(el, value => results.push(value), { delay, onCommit: value => commits.push(value) });
  function send(type, value = el.value, isComposing = false) {
    el.value = value;
    el.dispatchEvent(Object.assign(new Event(type), { isComposing }));
  }
  return { el, send, control, commits, results };
}

const settleSearch = () => new Promise(resolve => setTimeout(resolve, 15));

test('page search cancels an earlier debounce during composition and ignores false composing flags before end', async () => {
  const { send, commits, results, control } = searchField('', 5);
  send('input', '维');
  send('compositionstart');
  send('input', '维na', true);
  send('input', '维nasi', false);
  await settleSearch();
  assert.equal(control.composing, true);
  assert.deepEqual(commits, ['维']);
  assert.deepEqual(results, []);
  send('compositionend', '维纳斯');
  assert.deepEqual(commits, ['维', '维纳斯']);
  send('input', '维纳斯');
  await settleSearch();
  assert.deepEqual(results, ['维纳斯']);
});

test('immediate Sister search waits for the final field, supports consecutive conversions, cancellation and reset', async () => {
  const { send, commits, results, el, control } = searchField('圣诞');
  send('compositionstart');
  send('input', '圣诞wei', true);
  send('compositionend', '圣诞维');
  send('compositionstart');
  send('input', '圣诞维na', true);
  await settleSearch();
  assert.deepEqual(results, []);
  send('input', '圣诞维纳', true);
  send('compositionend');
  await settleSearch();
  assert.deepEqual(results, ['圣诞维纳']);
  send('compositionstart');
  send('input', '圣诞维纳si', true);
  send('compositionend', '圣诞维纳');
  await settleSearch();
  assert.deepEqual(commits, ['圣诞维', '圣诞维纳']);
  assert.deepEqual(results, ['圣诞维纳']);
  send('compositionstart');
  el.value = '';
  control.reset();
  send('input', '麦因');
  send('input', '');
  assert.deepEqual(results, ['圣诞维纳', '麦因', '']);
});

test('commit is available immediately for navigation, while detached or disposed inputs cannot affect a new page', async () => {
  for (const detach of [true, false]) {
    const { el, send, commits, results, control } = searchField('夏日X姐', 5);
    send('compositionstart');
    send('input', '夏日jie姐', true);
    send('compositionend', '夏日姐姐');
    assert.deepEqual(commits, ['夏日姐姐']);
    if (detach) el.isConnected = false;
    else control.dispose();
    send('compositionend', '旧词');
    send('input', 'late-detached');
    await settleSearch();
    assert.deepEqual(commits, ['夏日姐姐']);
    assert.deepEqual(results, []);
  }
});

test('pending page search flushes just once on picker launch, never forwarding an IME draft', async () => {
  const { send, commits, results, control } = searchField('', 5);
  send('input', '入力', true);
  control.flush();
  assert.deepEqual(commits, []);
  send('input', 'サーシャ');
  control.flush();
  assert.deepEqual(results, ['サーシャ']);
  await settleSearch();
  assert.deepEqual(results, ['サーシャ']);
});

test('Sister picker preserves the original order, distinct variants and data', () => {
  assert.deepEqual(names({}), before.map((s) => s.name));
  assert.equal(new Set(names({})).size, before.length);
  for (const s of before) {
    assert.ok(search(s.name).includes(s.name), s.name);
    assert.ok(search(s.nameZh).includes(s.name), s.nameZh);
  }
  assert.deepEqual(db.sisters, before);
});

test('Sister queries support nicknames, variant order and mixed Japanese, Chinese and full-width forms', () => {
  for (const query of ['维纳斯【Xmas】', '圣诞维纳斯', 'ヴィーナス 圣诞', 'ＸＭＡＳ　ｳﾞｨｰﾅｽ', 'クリスマスゔぃーなす']) {
    assert.deepEqual(search(query), ['ヴィーナス【Xmas】'], query);
  }
  assert.deepEqual(search('暗 恶戏麦因'), ['ネーゼマイン【悪戯】']);
  assert.deepEqual(search('暗属性 麦茵'), ['ネーゼマイン【悪戯】']);
  assert.deepEqual(search('万圣麦因'), ['ネーゼマイン【HW】']);
  assert.deepEqual(search('泳装圣沙'), ['聖沙【水着】']);
  assert.deepEqual(search('百可花'), ['ステラ']);
  assert.deepEqual(search('维纳斯 EX2+'), ['ヴィーナス【神光】']);
  assert.deepEqual(search('维纳斯 新年 ＥＸ１'), ['ヴィーナス【新春】']);
  assert.deepEqual(search('新春帕提尔 300'), ['パテル【新春】']);
  assert.deepEqual(search('正月煌岭 EX2+'), ['煌嶺【新春】']);
  assert.deepEqual(names({ attr: '水', race: '魔族', sisTag: 'vuln', query: '新年煌嶺' }), ['煌嶺【新春】']);
  assert.ok(search('拼刀参与者').includes('フィオナ'));
  assert.ok(search('行動CT短縮').includes('フィオナ'));
});

test('All Sister filters and query terms intersect, clearing restores all candidates', () => {
  const filter = { attr: '雷', race: '神族', sisSpeed: 'mid9', sisTag: 'notes', query: '万圣 拉条' };
  assert.deepEqual(names(filter), ['ネーゼマイン【HW】']);
  for (const [key, value] of Object.entries({ attr: '炎', race: '人間', sisSpeed: 'fast6', sisTag: 'exCost', query: '万圣 圣诞' })) {
    assert.deepEqual(names({ ...filter, [key]: value }), [], key);
  }
  assert.deepEqual(search('  '), names({}));
  assert.deepEqual(search('没有这样的角色-X999'), []);
  for (const [value] of SISTER_EFFECT_OPTIONS) assert.ok(tagged(value).length, value);
});

test('Sister speed buckets cover each record exactly once and exclude estimates from 12–13', () => {
  const buckets = SISTER_SPEED_OPTIONS.slice(1).map(([sisSpeed]) => names({ sisSpeed }));
  assert.deepEqual(buckets.map((names) => names.length), [2, 21, 30, 22, 5]);
  assert.deepEqual(buckets.flat().sort(), names({}).sort());
  assert.deepEqual(names({ sisSpeed: 'unknown' }), [
    'キサナ', 'ルルカ【Xmas】', 'ヴィーナス【Xmas】', 'パテル【新春】', '煌嶺【新春】',
  ]);
  for (const row of rows.filter((r) => r.speed === 'unknown')) {
    assert.match(renderSisterCandidate(row, 'S1', ''), /充能未标注.*槽 200（估）/);
  }
});

test('EX gain, action CT, vulnerability, healing and unison use real effects, not blank arrays or triggers', () => {
  assert.deepEqual(tagged('exGain'), ['ヴィーナス', 'パテル', 'アナ【新春】', 'せつな【開花】', 'ウィステリア【怠惰】']);
  assert.deepEqual(tagged('exCost'), ['花織']);
  assert.deepEqual(tagged('uniEx'), ['ヴィーナス', 'フィオナ【魔王】', 'ステラ']);
  assert.deepEqual(tagged('heal'), ['マグダレナ', 'トワ先生']);
  assert.ok(tagged('ct').includes('キサナ'));
  assert.ok(tagged('ct').includes('ロロット'));
  assert.ok(tagged('ct').includes('フィオナ'));
  assert.ok(!tagged('ct').includes('アム'));
  assert.ok(tagged('vuln').includes('聖沙'));
  assert.ok(!tagged('vuln').includes('ウィステリア【怠惰】'));
});

test('Sister critical bonuses include rate additions and damage, RUSH includes conditions and accumulation', () => {
  const crit = fromSource((s) => /クリティカル/.test(s.passiveText + s.activeText));
  const rush = fromSource((s) => /ラッシュ|RUSH|発動する(?:度|たび)/i.test(s.passiveText + s.trigger + s.activeText));
  assert.equal(crit.length, 61);
  assert.equal(rush.length, 15);
  assert.deepEqual(tagged('crit'), crit);
  assert.deepEqual(search('暴击'), crit);
  assert.deepEqual(tagged('cumulative'), rush);
  for (const name of ['ルルカ【Xmas】', 'メルエル', 'ヴィーナス【新春】']) assert.ok(crit.includes(name));
  for (const name of ['梨緒', 'アルモタヘル', 'アム', 'いろは', 'リィベル', 'サーシャ【新春】']) assert.ok(rush.includes(name));
  assert.deepEqual(search('累加'), ['ラクシャ', 'ルルカ【Xmas】', '煌嶺【新春】']);
});

test('Ally movement includes Rumble warp without matching enemy moves or resistance', () => {
  const notes = tagged('notes');
  assert.equal(notes.length, 16);
  assert.deepEqual(search('拉条'), notes);
  for (const name of ['ナミエル', 'トリシャ', 'ステラ', 'ネーゼマイン【悪戯】']) assert.ok(notes.includes(name));
  for (const name of ['マハムート', 'ウズメイア', 'シノ', 'マトイ']) assert.ok(!notes.includes(name));
});

test('Both slots show translated effects, trigger and original text, and preserve current selections', () => {
  const row = rows.find(({ s }) => s.name === 'ヴィーナス【Xmas】');
  for (const n of [1, 2]) {
    assert.ok(renderSisterPickerButton(`sister${n}`).includes(`筛选 S${n} Sister`));
    const html = renderSisterCandidate(row, `S${n}`, row.s.name);
    for (const text of [row.s.name, row.s.nameZh, row.s.passiveZh, row.s.triggerZh, row.s.activeZh, row.s.activeText]) assert.ok(html.includes(text));
    assert.match(html, /disabled>已选/);
    assert.doesNotMatch(renderSisterCandidate(row, `S${n}`, ''), /disabled/);
  }
  const unsafe = { ...row, s: { ...row.s, name: '"><img src=x>', nameZh: '<script>', triggerZh: '<b>unsafe</b>' } };
  assert.doesNotMatch(renderSisterCandidate(unsafe, 'S2', ''), /<img|<script|<b>unsafe/);
});
