import {
  GROWTH_TIER_KEYS, NORMAL_ENCHANT_BY_ID, OVER_ENCHANT_BY_ID, ROCKET_START_ADVANCE,
  getAvailableNormalEnchants, getDefaultEnchantsForProfession, getOverEnchantsForProfession,
} from '../engine/constants.js';
import { FULL_R2_PAIRS } from '../engine/fullPresets.js';
import {
  applyFullOpening, createFullPlan, createFullSampler, createR2Plan, defaultBattleGates,
  filterFullOpenings, simulateFullBattle,
} from '../engine/fullBattle.js';
import { createDefaultDamageSlot, createDefaultLoopConfig, createEmptyTeam, normalizeFullBattle } from '../state.js';
import { openSisterPicker, renderSisterPickerButton } from './sisterPicker.js';

const fbEscape = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const fbNumber = v => Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '—';
const fbCt = v => v == null ? '—' : `CT ${v}`;
const fbVector = values => values?.map(v => v == null || v === '' ? '–' : fbNumber(v)).join(' / ') || '—';
const fbPercent = value => `${Number((value * 100).toFixed(2))}%`;
const fbSlots = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const fbVal = (p, path) => path.split('.').reduce((o, key) => o?.[key], p);
const fbEnemyList = p => fbSlots(p.raid.enemies, i => `敌${i + 1}`);
const fbOpt = (options, v) => options.map(option => {
  const [val, label] = Array.isArray(option) ? option : [option, option];
  return `<option value="${fbEscape(val)}"${String(v ?? '') === String(val) ? ' selected' : ''}>${fbEscape(label)}</option>`;
}).join('');
const fbId = path => `id="fb-${path.replaceAll('.', '-')}" data-full-field="${path}"`;
const fbLabel = (name, control) => !name ? control : `<label class="fb-label"><span>${fbEscape(name)}</span>${control}</label>`;
const fbSelect = (p, path, name, options, fallback = '', attrs = '') => fbLabel(name,
  `<select class="sel-sm" ${fbId(path)} ${attrs}>${fbOpt(options, fbVal(p, path) ?? fallback)}</select>`);
const fbInput = (p, path, name, min = 0, max = 999, hint = '自动', step = 1, attrs = '') => fbLabel(name,
  `<input class="num-sm" type="number" min="${min}" max="${max}" step="${step}" ${fbId(path)} ${attrs}
    value="${fbEscape(fbVal(p, path))}" placeholder="${fbEscape(hint)}">`);
const fbToggle = (p, path, name, fallback = false, attrs = '') =>
  `<label class="fb-toggle"><input type="checkbox" ${fbId(path)} ${attrs} ${fbVal(p, path) ?? fallback ? 'checked' : ''}>${fbEscape(name)}</label>`;
const fbButton = (key, label, style = '', attrs = '') =>
  `<button type="button" class="btn btn-sm ${style}" data-full-do="${key}" ${attrs}>${label}</button>`;
const fbTabs = (items, selected, attr) => `<div class="tabs fb-tabs">${items.map(([key, label]) =>
  `<button type="button" class="tab-btn${key === selected ? ' active' : ''}" ${attr}="${key}"
    aria-pressed="${key === selected}">${label}</button>`).join('')}</div>`;
const fbPanel = (title, body, action = '', cls = '') =>
  `<section class="card fb-panel ${cls}"><div class="card-header"><h3 class="card-title">${title}</h3>${action}</div>${body}</section>`;
const fbLine = (key, value, tone = '') => `<div class="fb-line"><span>${key}</span><b class="${tone}">${value}</b></div>`;
const fbPolicy = p => p.battle.openingMode === 'zero'
  ? (p.battle.openingStun === 'reference' ? '前段计零 · 不计遗留晕增伤' : '前段计零 · 保留晕增伤')
  : p.battle.openingMode === 'observed' ? `前段校准 ${fbNumber(p.battle.openingDamage)}` : '全程计血';

export function renderAxisModeSwitch(state) {
  return `<div class="fb-mode">${fbTabs([['quick', '快捷排轴'], ['full', '完整推演']],
    state.fullBattle?.mode || 'quick', 'data-axis-mode')}</div>`;
}

function fbHeader(state, p, ui) {
  const ws = state.fullBattle;
  return `<section class="card fb-head">
    <div class="fb-toolbar">
      <select id="sel-active-team" class="sel-sm" aria-label="所属阵容">${fbOpt(state.teams.map((t, i) => [i, t.name]), state.activeTeamIndex)}</select>
      <select id="sel-full-plan" class="sel-sm" aria-label="当前推演方案">${fbOpt(ws.plans.map((t, i) => [i, t.name]), ws.active)}</select>
      ${fbButton('clone', '复制分支', 'btn-primary', 'id="btn-full-clone"')}
      ${fbButton('from-team', '从本队新建', '', 'id="btn-full-new"')}
      <div class="fb-load">
        <select id="sel-full-pair" class="sel-sm" aria-label="R2 水队 Sister 组合">${fbOpt(Object.entries(FULL_R2_PAIRS).map(([key, pair]) => [key, pair[0]]), ui.pair)}</select>
        ${fbButton('r2', '载入 R2 水队', 'btn-gold', 'id="btn-full-r2"')}
      </div>
    </div>
    <div class="fb-toolbar fb-nav">${fbTabs([['axis', '推演轴'], ['stage', '关卡与事件'], ['team', '阵容与初动'], ['compare', '比较与筛选']], ui.tab, 'data-full-tab')}
      <span class="fb-note">本队 ${ws.plans.length} 个独立方案 · 加载均新建</span>
    </div>
  </section>`;
}

function fbSummary(p, result) {
  const { summary: s, warnings } = result;
  const b = p.battle, main = b.opening.length > 0;
  const kpi = (label, value, detail, cls = '') => `<div class="fb-kpi ${cls}"><span>${label}</span><strong>${value}</strong><small>${detail}</small></div>`;
  const mark = v => v.length ? v.map(fbCt).join(' / ') : '—';
  const pc = 100 * s.remainingHp / s.totalHp;
  const info = main ? `<div class="fb-policy ${b.openingMode !== 'actual' ? 'fb-caution' : ''}">
      <strong>${fbPolicy(p)}</strong>
      <span>开局理论 ${fbNumber(s.openingTheory)}${result.handoff ? ` · ${fbCt(result.handoff.ct)} 进入主轴` : ''}</span>
      ${fbSelect(p, 'battle.openingMode', '', [['actual', '全程计血'], ['zero', '前段计零'], ['observed', '前段校准']], 'actual', 'aria-label="前段计血"')}
      ${b.openingMode === 'zero' ? fbSelect(p, 'battle.openingStun', '', [['reference', '旧参考 · 忽略遗留晕增伤'], ['carry', '保留遗留晕增伤']], 'carry', 'aria-label="开局拼刀眩晕"') : ''}
      ${b.openingMode === 'observed' ? fbInput(p, 'battle.openingDamage', '前段实扣', 0, 1e15, 0) : ''}
      ${b.reference === 'R2 Perfect' ? `<details data-full-details="policy"><summary>R2 计血说明</summary><small>默认全程计血。选择前段计零、忽略遗留晕增伤可复现旧参考。前段校准预填 130,710 仅来自满专饰记录，与本套装备不同。</small></details>` : ''}
    </div>` : '';
  return `<section class="card fb-overview">
    ${info}
    <div class="fb-kpis">
      ${kpi('敌方剩余 HP', fbNumber(s.remainingHp), `累计实扣 ${fbNumber(s.actual)}`, 'fb-hp')}
      ${kpi('进盾', mark(s.entries), s.margin != null ? `${fbCt(s.watchCt)} 余量 ${fbNumber(s.margin)}` : `剩余护盾 ${fbNumber(s.shield)}`)}
      ${kpi('破盾', mark(s.breaks), s.expired.length ? '有盾超时' : `最长合击 ${s.unisonMembers} 人`)}
      ${kpi(s.killCt != null ? '击杀' : '当前进度', fbCt(s.killCt ?? s.lastCt), s.failed ? '我方战败' : `最高 RUSH ${s.maxRush}`)}
      ${kpi('预计得分', fbNumber(s.score), s.score == null ? '尚未击杀' : `过杀 ${fbNumber(s.overkill)}`, 'fb-score')}
    </div>
    <div class="fb-meter" aria-label="剩余 HP ${pc.toFixed(1)}%"><i style="width:${pc}%"></i>${b.gates.map(g => {
      const pct = g.hp === '' || g.hp == null ? Number(g.pct) : Number(g.hp) / s.totalHp * 100;
      return Number.isFinite(pct) && pct > 0 && pct < 100 && g.shield ? `<b style="left:${pct}%"></b>` : '';
    }).join('')}</div>
    ${warnings.length ? `<details class="fb-warning"${warnings.length < 3 ? ' open' : ''}><summary>${fbEscape(warnings[0])}${warnings.length > 1 ? `　另 ${warnings.length - 1} 条` : ''}</summary>${warnings.slice(1).map(msg => `<div>${fbEscape(msg)}</div>`).join('')}</details>` : ''}
  </section>`;
}

const fbKinds = { start: '开局', attack: '攻击', wait: '等合击', charge: '蓄力', hit: '受击', rumble: '拼刀',
  tick: '护盾计时', calibrate: '校准', limit: '时间上限' };
const fbRowKey = row => row.axisStep ? `a${row.axisStep}` : `${row.kind}-${row.ct}`;
const fbStepText = row => row.step == null ? fbKinds[row.kind] : row.opening ? `前 ${row.axisStep}` : `#${row.step}`;
const fbPhase = row => row.killed ? ['击杀', 'good'] : row.broke ? [row.unisonBreak ? '合击破盾' : '破盾', 'good']
  : row.entered ? ['进盾', 'warn'] : row.expired ? ['超时', 'bad'] : row.phase === 'shield' ? ['护盾', 'shield']
  : row.phase === 'stun' ? ['全晕', 'stun'] : row.kind === 'hit' ? ['受击', 'bad']
  : row.kind === 'rumble' ? [row.won ? '拼胜' : '拼败', row.won ? 'good' : 'bad']
  : row.opening ? ['开局', 'muted'] : ['输出', 'muted'];
const fbOrderPath = row => row.opening ? `battle.opening.${row.axisStep - 1}` : `exLoop.timeline.stepOverrides.${row.step}`;
const fbSkillOptions = m => ['普攻', ...(m?.skills || []).map(s => s.skill).filter(k => k.startsWith('EX')), '蓄力', ['Unison', '等合击']];
const fbShort = a => a === 'Unison' ? '等' : a === '蓄力' ? '蓄' : a === '普攻' ? '普' : a;
const fbNames = (idx, p) => (p.team.members.map((m, i) => [i, `${i + 1} ${idx.getCharZh(m.char) || m.char || '空位'}`]));

function fbTimeline(result, selected) {
  return `<div class="fb-track" id="full-track" data-scroll-preserve="fb-track">
    <div class="fb-strip fb-strip-head"><span>CT</span><span>阶段</span><span>行动 · 按槽号</span><span>RUSH</span><span>EX</span><span>实扣 / 削盾</span><span>剩余 HP / 盾</span></div>
    ${result.rows.map((r, i) => {
      const [phase, tone] = fbPhase(r);
      const action = r.actions.length ? r.actions.map(a => `<i class="${a.failReason ? 'fb-danger' : ''}">${a.slotIdx + 1}<b>${fbEscape(fbShort(a.executed))}</b>${a.critical ? '✦' : ''}${a.normalRushProc ? '↑' : ''}</i>`).join('')
        : r.kind === 'hit' ? `敌${r.opponents.map(j => j + 1).join('/')} → ${r.target + 1}号 · −${fbNumber(r.taken)}`
        : r.kind === 'rumble' ? `${r.actors.map(j => j + 1).join('/')}号 vs 敌${r.opponents.map(j => j + 1).join('/')}`
        : fbKinds[r.kind];
      const shield = r.shieldBefore > 0;
      return `<button type="button" class="fb-strip${selected === i ? ' selected' : ''}${r.entered || r.broke ? ' edge' : ''}"
        data-full-do="select-row" data-full-index="${i}" data-full-ct="${r.ct}" data-full-kind="${r.kind}" ${r.axisStep ? `data-full-step="${r.step}"` : ''}
        aria-pressed="${selected === i}" title="${fbCt(r.ct)} · ${fbStepText(r)} · 理论 ${fbNumber(r.theory)} · 累计实扣 ${fbNumber(r.cumulative)}">
        <span>${r.ct}<small>${fbStepText(r)}</small></span>
        <span><i class="fb-chip ${tone}">${phase}</i></span>
        <span class="fb-actions">${action}${r.notices?.length ? '<b class="fb-danger">!</b>' : ''}</span>
        <span>${r.rushAfter}</span><span>${fbNumber(r.exAfter)}</span>
        <span class="${shield ? 'fb-blue' : ''}">${shield ? `盾 −${fbNumber(r.cut)}` : fbNumber(r.actual)}</span>
        <span>${shield ? `盾 ${fbNumber(r.shieldAfter)}` : fbNumber(r.hpAfter)}</span>
      </button>`;
    }).join('')}
  </div>`;
}

function fbOrders(ctx, p, r, result) {
  const path = fbOrderPath(r);
  const names = fbNames(ctx.dbIndex, p);
  const raw = fbVal(p, path) || {};
  const members = result.timeline.members;
  const order = `<div class="fb-fields">
    ${fbSelect(p, path + '.leader', '领队', [['', '自动'], ...names.filter(([i]) => members[i]?.valid)], '', 'data-fb-index')}
    ${fbSelect(p, path + '.target', '目标', [['', `跟随 ${fbEscape(p.damage.target)}`], ...fbEnemyList(p)])}
    ${fbSelect(p, path + '.all', '统一指令', [['', '逐人指定'], ['普攻', '普攻'], ['蓄力', '蓄力'], ['Unison', '等合击']])}
  </div>`;
  const entries = r.actions.map(a => {
    const i = a.slotIdx, m = members[i], detail = r.parts?.[i];
    const pathTo = k => `${path}.${k}.${i}`;
    const defaultAction = raw.all || p.exLoop.timeline.defaultActions[i] || '普攻';
    const rush = m.enchantNormalRushProb > 0;
    const info = [
      `实出 ${a.executed === 'Unison' ? '等合击' : a.executed}`,
      a.rushAtSkill != null ? `RUSH ${a.rushAtSkill}` : '',
      a.spent > 0 ? `耗 ${fbNumber(a.spent)} EX` : '',
      a.returnCt != null ? `回条 ${a.returnCt}` : '',
      detail?.normal ? `普攻 ${fbNumber(detail.normal)}` : '',
      detail?.skill ? `技能 ${fbNumber(detail.skill)}` : '',
      r.perChar?.[i] ? `削盾 ${r.perChar[i]}` : '',
    ].filter(Boolean).join(' · ');
    return `<div class="fb-actor">
      <div class="fb-actor-inputs">
        <b title="${fbEscape(`${m.char} · ${m.face}`)}">${fbEscape(names[i][1])}</b>
        ${fbSelect(p, pathTo('actions'), '', [['', `默认 · ${fbShort(defaultAction)}`], ...fbSkillOptions(m)], '',
          `data-full-action="${i}" aria-label="槽${i + 1}动作"`)}
        ${fbToggle(p, pathTo('crit'), '暴击', !!a.critical, `data-full-crit="${i}"`)}
        ${fbToggle(p, pathTo('normalRush'), 'RUSH', !!a.normalRushProc,
          `data-full-rush="${i}" ${rush ? '' : 'disabled'} title="${rush ? `普攻 RUSH +1 · 附魔 ${m.enchantNormalRushProb}%` : '未装备普攻 RUSH 附魔'}"`)}
        ${fbInput(p, pathTo('returnCt'), '', 1, 30, a.autoReturnCt ?? '回条', 1, `aria-label="槽${i + 1}回条" title="手填回条 CT，清空恢复自动"`)}
      </div>
      <small class="fb-note">${fbEscape(info)}</small>
    </div>`;
  }).join('');
  const triggers = [['', '跟随设置'], ['on', '强制触发'], ['off', '本步停用']];
  return `${order}${entries}
    ${r.notices?.map(text => `<div class="fb-warning">${fbEscape(text)}</div>`).join('') || ''}
    <details class="fb-details" data-full-details="order"><summary>本步校准与 Sister</summary>
      <div class="fb-fields">${fbSelect(p, path + '.sister1Trigger', 'S1', triggers)}${fbSelect(p, path + '.sister2Trigger', 'S2', triggers)}
      ${fbInput(p, path + '.damageOverride', '实测伤害', 0, 1e15, '按理论')}</div>
      <div class="fb-fields">${fbSlots(p.raid.enemies, i => fbInput(p, `${path}.push.${i}`, `敌${i + 1}击退`, 0, 100, r.push?.[i] ?? '自动')).join('')}</div>
      <p class="fb-note">输入 0 也会覆盖。清空恢复计算。实测伤害参与进盾、过杀与计分，盾内只削盾。统一指令会清除本步逐人动作。</p>
      ${fbButton('reset-order', '恢复本步默认', '', `data-path="${path}"`)}
    </details>`;
}

function fbInspector(ctx, p, result, selected) {
  const row = result.rows[selected];
  const step = row.axisStep ? fbOrders(ctx, p, row, result) : '';
  const event = row.kind === 'rumble' ? `我方 ${fbNumber(row.allyPower)} 对敌方 ${fbNumber(row.enemyPower)} · ${row.won ? '胜' : '负'} · 承伤 ${fbNumber(row.taken)}`
    : row.kind === 'hit' ? `${row.target + 1} 号承伤 ${fbNumber(row.taken)} · 击退 ${row.push} 格`
    : row.kind === 'start' ? `初抽 ${fbVector(result.initial.map(o => o?.roll))}`
    : row.kind === 'tick' ? '没有出手，护盾时间照常流逝。' : '';
  const values = [
    ['理论伤害', fbNumber(row.theory)], ['实际扣血', fbNumber(row.actual)],
    ['累计实扣', fbNumber(row.cumulative)], ['敌方 HP', fbNumber(row.hpAfter)],
    ['RUSH', `${row.rushBefore ?? '–'} → ${row.rushAfter}`], ['EX', `${fbNumber(row.exBefore)} → ${fbNumber(row.exAfter)}`],
    ['我方 HP', `${fbNumber(row.partyHp)} · ${fbNumber(row.partyHpPct)}%`],
    ['S1 / S2', fbVector(row.sisterGauges)],
  ];
  if (row.entered) values.push(['未截断累计', fbNumber(row.projected)], ['进入护盾', fbNumber(row.shieldAfter)]);
  if (row.shieldBefore > 0) values.push(['本次削盾', `${fbNumber(row.cut)} · 合击 ${fbNumber(row.unisonCut || 0)}`],
    ['盾余 / 截止', `${fbNumber(row.shieldAfter)} / ${fbCt(row.until)}`]);
  if (row.unison) values.push(['合击理论', fbNumber(row.unison)]);
  if (row.killed) values.push(['过杀', fbNumber(result.summary.overkill)]);
  const status = row.states.map((u, i) => !u ? '' : `${i + 1} ${u.name} ${u.gauge}/${u.max}${u.active ? ' 已启动' : ''}${u.renki != null ? ` · 练气 ${u.renki}` : ''}`).filter(Boolean);
  if (row.inkZone) status.push(`墨染 Lv.${row.inkZone.lv} · ${row.inkZone.remainingCt} CT`);
  if (row.flameZone) status.push(`焔界 · ${row.flameZone.remainingCt} CT`);
  return `<section class="card fb-panel fb-inspector" id="full-inspector">
    <div class="card-header"><h3 class="card-title">${fbCt(row.ct)}　${fbKinds[row.kind]} ${row.axisStep ? fbStepText(row) : ''}</h3>
      <div class="fb-buttons">${fbButton('select-row', '上一步', '', `data-full-index="${selected - 1}" ${selected === 0 ? 'disabled' : ''}`)}
      ${fbButton('select-row', '下一步', '', `data-full-index="${selected + 1}" ${selected === result.rows.length - 1 ? 'disabled' : ''}`)}
      ${fbButton('back-to-track', '回到轴', 'fb-mobile')}</div></div>
    ${event ? `<p class="fb-note">${event}</p>` : ''}
    ${step}
    <div class="fb-stats">${values.map(([k,v]) => fbLine(k,v)).join('')}</div>
    ${fbLine('出手后我方', fbVector(row.positions))}
    ${fbLine('出手后敌方', fbVector(row.enemyPositions))}
    ${fbLine('敌方眩晕剩余 CT', fbVector(row.enemyDown))}
    ${row.stunLanes?.some(Boolean) ? fbLine('本次眩晕增伤', row.stunLanes.flatMap((n,i) => n ? [`敌${i + 1}`] : []).join('、'), 'fb-green') : ''}
    ${row.sisterEvents?.length ? fbLine('Sister 发动', fbEscape(row.sisterEvents.map(e => e.name).join('、'))) : ''}
    ${status.length ? `<p class="fb-note">${fbEscape(status.join('　'))}</p>` : ''}
    <div class="fb-buttons">${fbButton('calibrate', '在此 CT 校准', '', `data-ct="${row.ct}" data-kind="calibrate"`)}
    ${['hit','rumble'].includes(row.kind) ? fbButton('calibrate', row.kind === 'hit' ? '校准受击' : '校准拼刀', '', `data-ct="${row.ct}" data-kind="${row.kind}"`) : ''}</div>
  </section>`;
}

function fbAxis(ctx, p, result, ui) {
  const { summary: s, rows } = result;
  if (!rows.length) return fbPanel('还没有出战角色', `<p class="fb-note">选择本方案的角色，或从上方载入 R2 水队示例。快捷排轴的编队和技能登记会保留。</p>
    ${fbButton('team', '编辑阵容', 'btn-primary')}`);
  const selected = Math.max(0, rows.findIndex(r => ui.key ? fbRowKey(r) === ui.key : r.step === 1));
  ui.key = fbRowKey(rows[selected]);
  const roster = p.team.members.map((m, i) => !m.char ? '' : `<span>${i + 1} ${fbEscape(ctx.dbIndex.getCharZh(m.char) || m.char)}</span>`).join('');
  return `${fbSummary(p, result)}
    <div class="fb-workbench">
      ${fbPanel('战斗时间轴', `<div class="fb-roster">${roster}</div>${fbTimeline(result, selected)}
        <p class="fb-note">选中一行编辑　✦ 暴击　↑ 附魔 RUSH +1　盾内显示削盾量。未排到的后续指令会保留。</p>`,
        fbInput(p, 'exLoop.timeline.steps', '主轴步数', 1, 80, 16), 'fb-track-panel')}
      ${fbInspector(ctx, p, result, selected)}
    </div>
    ${fbPanel('计分明细', `<div class="fb-score-list">
      ${s.details.items.map(it => fbLine(fbEscape(it.label), fbNumber(it.value))).join('')}</div>
      <p class="fb-note">${s.score == null ? '尚未完成击杀，以下按当前进度预览。' : ''}${p.battle.clearSec !== '' ? '手填用时' : '按 CT 估秒'} ${s.details.args.clearSec}s · 我方出手 ${s.actionCount} 次 · 拼刀 ${s.rumbleWins} 胜 ${s.rumbleLosses} 负 · 全程理论 ${fbNumber(s.theory)} · 最高单次 ${fbNumber(s.maxDamage)} · 承伤 ${fbNumber(s.taken)}</p>`,
       fbButton('stage', '调整关卡与计分'))}`;
}

function fbEvents(ctx, p) {
  const names = fbNames(ctx.dbIndex, p);
  const kinds = [['calibrate', '状态校准'], ['hit', '受击'], ['rumble', '拼刀']];
  return fbPanel('按 CT 校准', `<p class="fb-note">到达指定 CT 时依次执行，再判断自然到线。受击会重置该敌位置。拼刀需要我方到线，对手优先用实际到线的敌人，无敌到线时才用指定敌号。校准项留空保留当时的值，填 0 也生效。</p>
    ${p.battle.events.map((ev, j) => {
      const path = `battle.events.${j}`;
      const f = (k, label, max = 999) => fbInput(p, `${path}.${k}`, label, 0, max, '不变');
      const enemy = fbSelect(p, path + '.enemy', '敌方', fbEnemyList(p).map((v, i) => [i, v]), 0, 'data-fb-index');
      return `<div class="fb-item" id="fb-event-${j}"><div class="fb-toolbar">
        <b>事件 ${j + 1}</b>${fbInput(p, path + '.ct', '时点 CT', 0, 999, '未启用')}
        ${fbSelect(p, path + '.kind', '事件类型', kinds)}
        ${fbButton('remove-event', '移除', '', `data-index="${j}"`)}</div>
        <div class="fb-fields">${ev.kind === 'hit' ? `${enemy}${fbSelect(p, path + '.slot', '承伤槽', [['','最前方'], ...names], '', 'data-fb-index')}
          ${fbInput(p, path + '.taken', '承伤', 0, 1e12)}${fbInput(p, path + '.push', '击退我方', 0, 100)}`
        : ev.kind === 'rumble' ? `${enemy}${fbSelect(p, path + '.winner', '我方胜负', [['power','比力量'],['win','胜'],['loss','负']], 'power')}
          ${fbInput(p, path + '.damage', '胜时伤害', 0, 1e15)}${fbInput(p, path + '.taken', '败时承伤', 0, 1e12)}${fbInput(p, path + '.retreat', '我方回条', 1, 100)}`
        : `${f('ex','EX',400)}${f('rush','RUSH',9999)}${f('hpPct','我方 HP %',300)}${f('damage','额外扣血',1e15)}${f('sisterGauges.0','S1',250)}${f('sisterGauges.1','S2',250)}
          </div><div class="fb-fields">${fbSlots(5,i => f(`positions.${i}`, `我方 ${i+1} 起点`, 100)).join('')}</div>
          <div class="fb-fields">${fbSlots(p.raid.enemies,i => f(`enemyPositions.${i}`, `敌 ${i+1} 起点`, 100)).join('')}`}</div></div>`;
    }).join('')}`, fbButton('add-event', '＋ 添加事件', '', `id="btn-full-event" ${p.battle.events.length >= 256 ? 'disabled' : ''}`));
}

function fbStage(ctx, p) {
  const b = p.battle;
  const adv = [['','不限'],'光','闇','炎','水','雷','人間','神族','魔族'];
  const stage = fbPanel('敌方 HP 与护盾', `<div class="fb-fields">
    ${fbSelect(p, 'raid.round', '轮次', [['r1','R1'], ['r2','R2'], ['r3','R3']])}
    ${fbSelect(p, 'raid.enemies', '敌方人数', [1,2,3,4,5], 5, 'data-fb-index')}
    ${fbSelect(p, 'raid.adv1', '有利 1', adv)}${fbSelect(p, 'raid.adv2', '有利 2', adv)}
    ${fbInput(p, 'battle.totalHp', '总 HP', 1, 1e15, 90000000)}
    ${fbInput(p, 'battle.remainingHp', '剩余 HP', 0, 1e15, '满血')}
    ${fbInput(p, 'battle.stunCt', '破盾全晕 CT', 1, 100, 9)}
  </div>
  ${b.gates.map((g, i) => `<div class="fb-toolbar fb-item"><b>护盾 ${i+1}</b>
    ${fbInput(p, `battle.gates.${i}.pct`, '剩余 HP %', 0, 100, 50, .01)}
    ${fbInput(p, `battle.gates.${i}.hp`, '或指定 HP', 0, 1e15, '优先用此值')}
    ${fbInput(p, `battle.gates.${i}.shield`, '护盾值', 0, 1e9, 0)}
    ${fbInput(p, `battle.gates.${i}.window`, '削盾时限 CT', 1, 100, 10)}
    ${fbButton('remove-gate','移除', '', `data-index="${i}"`)}</div>`).join('')}
  <p class="fb-note">按剩余 HP 从高至低触发。指定 HP 优先，起始已低于门槛时跳过。进盾当步截断伤害，从下一 CT 起削盾，破盾后的攻击强制全晕。超时移除盾，不送眩晕。轮次只影响机制与分数，点“本轮默认”才替换自设护盾。</p>`,
    `<div class="fb-buttons">${fbButton('gates', '本轮默认')}${fbButton('add-gate','＋ 添加护盾','',b.gates.length >= 2 ? 'disabled' : '')}</div>`);
  const enemies = fbPanel('敌方行动', `<div class="fb-fields">
    ${fbSelect(p, 'battle.enemyMode','自动行动', [['auto','全程'], ['opening','开局至主轴前'], ['manual','仅手动事件']])}
    ${fbSelect(p, 'battle.rumble','拼刀结果', [['power','按基础 ATK 比较'], ['win','我方胜'], ['loss','我方负']])}
    ${fbSelect(p, 'damage.target','默认目标', fbEnemyList(p))}
    ${fbInput(p, 'battle.maxCt', 'CT 上限', 1, 999, 180)}
  </div>
  ${fbSlots(p.raid.enemies, i => {
    const n = (k, l, min, max, value) => fbInput(p, `battle.enemies.${i}.${k}`, l, min, max, value);
    return `<div class="fb-item fb-fields"><b>敌 ${i+1}</b>${n('pos','初位',0,100,20)}${n('ct','行动 CT',1,100,15)}
      ${n('weight','重量',1,999,80)}${n('atk','攻击力',0,1e9,500)}${n('loseCt','拼败回条',1,100,4)}${n('down','初始晕 CT',0,100,0)}</div>`;
  }).join('')}
  <p class="fb-note">敌方普攻优先最前方，按重量与属性估算击退。敌方攻击、拼刀伤害及敌方特殊行动未经逐关复原，受击和控制请按实测在下方校准。敌方眩晕中暂停移动。</p>`);
  const score = fbPanel('控血与计分', `<div class="fb-fields">
    ${fbInput(p,'battle.watch.step','检查主轴步号',1,80,'不检查')}
    ${fbInput(p,'battle.watch.margin','距首次进盾预警 HP',0,1e15,0)}
    ${fbInput(p,'score.challenges','挑战次数',1,999,1)}
    ${fbInput(p,'battle.secondsPerCt','每 CT 秒数',.01,100,1,.01)}
    ${fbInput(p,'battle.clearSec','实测秒数',1,99999,'按 CT 估秒')}
  </div>
  <p class="fb-note">检查步结束前已进盾会预警。实测秒数优先，未填按击杀 CT × 秒数取整，含开局。分数跟随本方案，实际游戏用时可能不同。</p>`);
  return stage + enemies + score + fbEvents(ctx, p);
}

function fbMember(ctx, p, i, result) {
  const db = ctx.dbIndex, member = p.team.members[i], m = result.timeline.members?.[i];
  const root = `team.members.${i}`, loop = `exLoop.members.${i}`;
  const card = db.cardByKey.get(`${member.char}|${member.face}`);
  const chars = [['', '空位'], ...Array.from(db.cardsByName.keys(), k => [k, db.formatCharLabelCompact(k)])];
  const faces = (db.cardsByName.get(member.char) || []).map(c => [c.title, c.titleZh ? `${c.title}（${c.titleZh}）` : c.title]);
  const roll = result.initial[i];
  const head = `<div class="fb-members-head"><b>${i + 1}</b>
    ${fbSelect(p, root + '.char', '角色', chars)}
    ${fbSelect(p, root + '.face', '卡面', faces.length ? faces : [['','未选择']])}
    ${fbSelect(p, root + '.tier', '星级', GROWTH_TIER_KEYS)}
    ${fbSelect(p, `damage.slots.${i}.element`, '属性关系', ['有利','通常','不利'])}
    ${fbSelect(p, `exLoop.timeline.defaultActions.${i}`, '默认行动', fbSkillOptions(m))}</div>`;
  if (!card || !roll) return `<div class="fb-item">${head}</div>`;
  const basic = (key, label, min = 0, max = 999999) => fbInput(p, `${root}.${key}`, label, min, max);
  const ex = (key, label, min = 0, max = 999) => fbInput(p, `${loop}.${key}`, label, min, max);
  const bonus = getOverEnchantsForProfession(card.profession, member.enchantType);
  const combo = (k, v, label, specs, spec) => `<div class="fb-pair">
    ${fbSelect(p, k, label, specs.map(e => [e.id, e.label]))}${fbInput(p, v, '', 0, spec?.max || 0, '', 1, `aria-label="${label}数值"`)}</div>`;
  const chips = [roll.fastest ? '取最快' : '', `抽 ${roll.roll}`, `起跑 −${roll.rocket}`,
    roll.accessory ? `专饰 ${roll.accessory}` : '', roll.sister ? `Sister ${roll.sister}` : '', roll.manual ? '手填覆盖' : ''].filter(Boolean);
  return `<div class="fb-item">${head}
    <div class="fb-fields">
      ${fbInput(p, `battle.rolls.${i}`, `初抽 ${roll.low}–${roll.high}`, roll.low, roll.high, roll.roll, 1, roll.fastest ? 'disabled' : '')}
      ${fbInput(p, `exLoop.timeline.initPositions.${i}`, '起点覆盖', 0, 100, roll.position)}
      ${fbInput(p, `battle.weights.${i}`, '重量', 1, 999, card.stats?.weight || 30)}
      <span class="fb-result">${chips.join(' · ')} → <b>${roll.position} 格</b></span>
    </div>
    <details class="fb-details" data-full-details="slot-${i}"><summary>角色面板、装备与初始状态</summary>
      <div class="fb-fields">
        ${fbToggle(p, root + '.customStats', '手填面板')}
        ${basic('atk', '基础攻击')}${basic('hp', '基础 HP')}${basic('equipAtk', '装备攻击')}${basic('equipHp', '装备 HP')}
        ${basic('equipCritDmg', '装备暴伤 %')}${basic('equipExInit','装备初 EX')}${basic('equipExUp','装备 EX 上升')}
        ${basic('equipCtDelta','装备 CT ±',-99,99)}${basic('extraCtShortenPct','额外缩短 %',0,100)}
        ${basic('limitBreakReducePct','限突减费 %',0,100)}
      </div>
      <div class="fb-fields">${ex('ctMinOverride','基础最小 CT',1)}${ex('ctMaxOverride','基础最大 CT',1)}
        ${ex('exInitOverride','基础初 EX')}${ex('exUpOverride','基础 EX 上升')}${ex('extraExUpBuff','额外 EX 上升')}
        ${ex('initAwakeGauge','固有槽')}${ex('initCounter','初始计数')}${ex('initBonusProcs','副计数')}
        ${fbToggle(p, loop + '.startAwake', '开局觉醒')}${fbToggle(p, loop + '.withered', '萎缩')}
      </div>
      <div class="fb-fields">${['magicBroom','critArmor'].map(k => fbSelect(p, root + '.' + k, k === 'magicBroom' ? '魔扫' : '暴伤防具',
        [['','自动'],['true','装备'],['false','不装备']], '', 'data-fb-tri')).join('')}</div>
      <div class="fb-fields">${combo(root + '.enchantType', root + '.enchantVal','超附魔', bonus, OVER_ENCHANT_BY_ID[member.enchantType])}
        ${fbSlots(3, j => {
          const path = `${root}.normalEnchants.${j}`;
          return combo(path + '.type', path + '.val', `通常附魔 ${j+1}`, getAvailableNormalEnchants(member.normalEnchants, j),
            NORMAL_ENCHANT_BY_ID[member.normalEnchants?.[j]?.type]);
        }).join('')}</div>
    </details></div>`;
}

function fbTeam(ctx, p, result) {
  const db = ctx.dbIndex;
  const sisters = [['', '不编入'], ...Array.from(db.sisterByName.keys(), name => [name, db.formatSisterLabelCompact(name)])];
  const root = 'exLoop.timeline.';
  const team = fbPanel('初动与资源', `<div class="fb-fields">
    ${fbSelect(p, root + 'rocketStart','起跑', Object.entries(ROCKET_START_ADVANCE).map(([k,n]) => [k, `${k} −${n}`]))}
    ${fbSelect(p, root + 'ctMode','默认抽值', [['min','最快'],['avg','中间'],['max','最慢']])}
    ${fbInput(p, root + 'initExOverride','初始 EX',0,400,result.rows[0]?.exAfter)}
    ${fbInput(p, root + 'initRush','初始 RUSH',0,9999,0)}
    ${fbInput(p, 'battle.startHpPct','初始 HP %',0,300,'自动',.01)}
    ${fbToggle(p, root + 'autoDowngradeOnLowEx','缺 EX 自动降级')}
    ${fbToggle(p, root + 'raidAdvRushOnly','仅有利方增加 RUSH')}
    ${fbToggle(p, 'exLoop.maxInitCounters','初始计数拉满')}
  </div>
  <div class="fb-fields">
    ${['sister1', 'sister2'].map((k,i) => `<div class="fb-pair fb-sister">${fbSelect(p, 'team.' + k, 'S' + (i+1), sisters)}${renderSisterPickerButton(k)}</div>`).join('')}
    ${fbSelect(p, root + 'sisterActiveMode','主动技能',[['auto','自动充能'],['manual','仅手动'],['off','关闭']])}
    ${fbInput(p,root + 'sisterInitGauge','初始充能 %',0,100,20)}
    ${fbSlots(2,i => fbInput(p,root + 'sisterInitTriggers.' + i,`S${i+1} 已触发`,0,999,0)).join('')}
  </div>
  <p class="fb-note">初抽按装备后的 CT 范围取整，起跑、专饰与 Sister 初回修正仅叠一次，最低 0。起点覆盖优先，留空恢复自动。初始 HP 留空按 100% 加开场过量恢复。</p>`);
  const lineup = fbPanel('独立编队', `<div class="fb-buttons">${fbToggle(p, 'team.autoBaseStats','自动面板',true)}
    ${fbToggle(p, 'team.useStandardEquip','标准装备',true)}
    <span class="fb-note">更换角色重置此槽装备、专属手填和逐步动作。其他方案与快捷排轴不变。</span></div>
    ${fbSlots(5,i => fbMember(ctx,p,i,result)).join('')}`);
  const opening = fbPanel('主轴前的行动', `<p class="fb-note">仅我方主动指令占一步，受击与拼刀不占。开局结束后接主轴第 1 步。每步的领队、技能、回条与目标在推演轴编辑。</p>
    ${p.battle.opening.map((o,j) => `<div class="fb-toolbar fb-item"><b>前 ${j+1}</b>
      ${fbSelect(p, `battle.opening.${j}.all`, '统一指令', [['','逐人指定'],['蓄力','蓄力'],['Unison','等合击'],['普攻','普攻']])}
      ${fbButton('insert-opening','在前面插入','',`data-index="${j}" ${p.battle.opening.length >= 20 ? 'disabled' : ''}`)}
      ${fbButton('remove-opening','移除','',`data-index="${j}"`)}</div>`).join('')}`,
    fbButton('insert-opening','＋ 追加指令','',p.battle.opening.length >= 20 ? 'disabled' : ''));
  return team + lineup + opening;
}

function fbSampleReport(sample) {
  if (!sample) return '';
  return `<div class="fb-item">
    <div class="fb-meter"><i style="width:${100 * sample.tested / sample.samples}%"></i></div>
    <div class="fb-stats">
      ${fbLine(`命中目标 ${sample.successes} / ${sample.tested}`, fbPercent(sample.rate), 'fb-green')}
      ${fbLine('完成样本', `${sample.tested} / ${sample.samples}`)}
      ${fbLine('击杀 / 全部破盾', `${sample.clears} / ${sample.breaks}`)}
      ${fbLine('提前进盾 / 失败', `${sample.early} / ${sample.failures}`)}
      ${fbLine('击杀均分', fbNumber(sample.meanScore))}
      ${fbLine('最高分', fbNumber(sample.maxScore))}
    </div></div>`;
}

function fbCompare(ctx, p, ui, evaluate) {
  const ws = ctx.state.fullBattle;
  const selected = evaluate(p).summary.score;
  const plans = fbPanel('分支对比', `<div class="table-wrap" data-scroll-preserve="fb-plans">
    <table class="data-table fb-table"><thead><tr><th>方案 / 计血</th><th>控血余量</th><th>进盾</th><th>破盾</th><th>击杀</th><th>余血</th><th>最高 RUSH</th><th>得分</th><th>与当前分差</th></tr></thead><tbody>
    ${ws.plans.map((other, i) => {
      const s = evaluate(other).summary;
      const delta = s.score != null && selected != null ? s.score - selected : null;
      const cls = delta == null || !delta ? '' : delta > 0 ? 'fb-green' : 'fb-danger';
      return `<tr><td>${fbButton('view-plan', fbEscape(other.name), i === ws.active ? 'btn-primary' : '', `data-index="${i}"`)}
        <small>${fbPolicy(other)}</small></td><td>${fbNumber(s.margin)}</td><td>${s.entries.join('/') || '—'}</td>
        <td>${s.breaks.join('/') || '—'}</td><td>${fbCt(s.killCt)}</td><td>${fbNumber(s.remainingHp)}</td>
        <td>${s.maxRush}</td><td>${fbNumber(s.score)}</td><td class="${cls}">${delta > 0 ? '+' : ''}${fbNumber(delta)}</td></tr>`;
    }).join('')}</tbody></table></div>
    <div class="fb-toolbar fb-item">
      <label class="fb-label"><span>当前方案名称</span><input type="text" maxlength="48" ${fbId('name')} value="${fbEscape(p.name)}"></label>
      ${fbButton('export', '导出本方案', '', 'id="btn-full-export"')}
      ${fbButton('import', '导入为新方案', '', 'id="btn-full-import"')}
      <input type="file" hidden id="fb-import" accept=".json,application/json">
      ${fbButton('delete', '删除本方案', 'btn-danger')}
    </div>
    <p class="fb-note">点方案名称回到推演轴。分支按所属阵容独立保存，资料库的整份备份也会包含这些方案。</p>`);
  const names = fbNames(ctx.dbIndex,p);
  const matches = ui.matches;
  const start = ui.page * 8;
  const filter = fbPanel('初动组合筛选', `<div class="fb-fields">
    ${fbInput(p,'battle.filter.chargeCt','集体蓄力 CT',0,100,3)}
    ${fbInput(p,'battle.filter.meetCt','后续到线 CT',0,100,10)}</div>
    <div class="fb-buttons"><span class="fb-note">蓄力组</span>${names.map(([i, name]) => !p.team.members[i].char ? '' :
      `<label class="fb-toggle"><input type="checkbox" data-full-group="${i}" ${p.battle.filter?.chargeSlots?.includes(i) ? 'checked' : ''}>${fbEscape(name)}</label>`).join('')}</div>
    <p class="fb-note">按角色各档初抽等概率枚举，手填起点锁定。蓄力组等到指定 CT 同时蓄力，其余人先后到线，最晚一人到达后续时点。无蓄力组时直接等齐。只筛初位，敌我实际行动以套用后的推演为准。</p>
    ${matches ? `<div class="fb-policy"><strong>命中 ${matches.count} / ${fbNumber(matches.total)} · ${fbPercent(matches.rate)}</strong>
      ${matches.error || (!matches.count ? '没有满足条件的初抽，请调整时间或蓄力组。' : '')}
      ${matches.count > 8 ? `<div class="fb-buttons">${fbButton('prev','上一页','',start === 0 ? 'disabled' : '')}
        ${ui.page + 1} / ${Math.ceil(matches.count / 8)}
        ${fbButton('next','下一页','',start + 8 >= matches.count ? 'disabled' : '')}</div>` : ''}</div>` : ''}
    ${matches?.count ? `<div class="table-wrap"><table class="data-table fb-table"><thead><tr><th>初抽</th><th>起点</th><th>等合击 CT</th><th>含蓄力 / 等待指令</th></tr></thead>
      <tbody>${matches.matches.slice(start,start + 8).map((m,j) => `<tr><td>${fbVector(m.rolls)}</td><td>${fbVector(m.positions)}</td>
        <td>${m.waits.join(' / ') || '无'}</td><td>${fbButton('apply', '套用为新分支', '', `data-index="${start + j}"`)}</td></tr>`).join('')}</tbody></table></div>` : ''}`,
    fbButton('filter','筛选初抽','btn-primary','id="btn-full-filter"'));
  const members = evaluate(p).timeline.members || [];
  const estimate = fbPanel('随机触发试算', `<div class="fb-fields">
    ${fbInput(p,'battle.samples','样本数',1,1000,50)}${fbInput(p,'battle.seed','随机种子',0,4294967295,42)}
    ${fbInput(p,'battle.minScore','最低分',0,1e9,'不限')}${fbInput(p,'battle.killBy','最迟击杀 CT',1,999,'不限')}
    ${fbToggle(p,'battle.randomRush','随机普攻 RUSH',true)}${fbToggle(p,'battle.randomCrit','随机暴击')}
  </div>
  <div class="fb-fields">${members.map((m,i) => m.valid ? fbInput(p, `battle.critRates.${i}`, `${names[i][1]} 暴击 %`,0,100,m.card.stats?.crit || 0,.1) : '').join('')}</div>
  <p class="fb-note">固定开局、CT 与指令，仅随机主轴勾选的触发种类。普攻按附魔独立抽取，暴击率可手填，留空用卡面基础值，不含临时增益。成功要求击杀、无施放失败、所有触发的盾均击破，且通过检查步控血和指定分数、时限。试算只反映此组假设。</p>
  <div id="full-sample" aria-live="polite">${fbSampleReport(ui.sample)}</div>`,
    fbButton('estimate','估算成功率','btn-primary','id="btn-full-estimate"'));
  return plans + filter + estimate;
}

export function renderFullBattlePage(ctx, ui, evaluate) {
  const ws = ctx.state.fullBattle;
  const p = ws.plans[ws.active];
  if (!p) return '';
  const result = evaluate(p);
  const page = ui.tab === 'stage' ? fbStage(ctx,p) : ui.tab === 'team' ? fbTeam(ctx,p,result)
    : ui.tab === 'compare' ? fbCompare(ctx,p,ui,evaluate) : fbAxis(ctx,p,result,ui);
  return `<div class="fb" id="full-battle">${fbHeader(ctx.state,p,ui)}${page}</div>`;
}

function fbSet(p, path, value) {
  const keys = path.split('.');
  if (keys.some(k => !/^[a-zA-Z0-9]+$/.test(k) || ['constructor','prototype'].includes(k))) return;
  let node = p;
  for (const k of keys.slice(0, -1)) node = node[k] ??= {};
  const last = keys.at(-1);
  if (value === undefined) delete node[last];
  else node[last] = value;
}

function fbReplaceCard(db, plan, i) {
  const prev = plan.team.members[i];
  const card = db.cardByKey.get(`${prev.char}|${prev.face}`) || db.cardsByName.get(prev.char)?.[0];
  const member = createEmptyTeam('').members[i];
  if (card) Object.assign(member, getDefaultEnchantsForProfession(card.profession), { char: card.name, face: card.title });
  plan.team.members[i] = member;
  plan.exLoop.members[i] = createDefaultLoopConfig().members[i];
  plan.damage.slots[i] = createDefaultDamageSlot(i);
  const tl = plan.exLoop.timeline;
  tl.initPositions[i] = plan.battle.rolls[i] = plan.battle.weights[i] = plan.battle.critRates[i] = '';
  tl.defaultActions[i] = '普攻';
  if (plan.raid.subAttr) plan.raid.subAttr[i] = '';
  for (const row of [...plan.battle.opening, ...Object.values(tl.stepOverrides)]) {
    for (const key of ['actions','returnCt','crit','normalRush']) if (row[key]) delete row[key][i];
  }
}

function fbEdit(db, p, el) {
  const path = el.dataset.fullField;
  const keys = path.split('.');
  let value = el.value;
  if (el.type === 'number') {
    if (value !== '') {
      value = Math.max(Number(el.min), Math.min(Number(el.max), Number(value)));
      if (el.step === '1') value = Math.floor(value);
    }
  } else if (el.type === 'checkbox') value = el.checked;
  else if (el.hasAttribute('data-fb-index')) value = value === '' ? undefined : Number(value);
  else if (el.hasAttribute('data-fb-tri')) value = value === '' ? null : value === 'true';
  if (path === 'name') value = value.trim().slice(0,48) || '未命名方案';
  fbSet(p, path, value);
  if (path === 'raid.enemies') {
    p.damage.enemyCount = value;
  } else if (path === 'raid.round') {
    p.score.round = value;
  } else if (path.endsWith('.all')) {
    fbSet(p, path.slice(0,-3) + 'actions', {});
  } else if (keys[0] === 'team' && keys[1] === 'members') {
    const i = Number(keys[2]);
    const m = p.team.members[i];
    if (keys[3] === 'char' || keys[3] === 'face') {
      if (keys[3] === 'char') m.face = '';
      fbReplaceCard(db,p,i);
    } else if (keys[3] === 'enchantType') {
      m.enchantVal = OVER_ENCHANT_BY_ID[value]?.def ?? 0;
    } else if (keys.at(-1) === 'type') {
      fbSet(p, path.slice(0,-4) + 'val', NORMAL_ENCHANT_BY_ID[value]?.def ?? 0);
    }
  }
}

function fbDownload(plan) {
  const content = JSON.stringify({ format: 'kurusta-full-plan-v1', plan }, null, 2);
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${plan.name.replace(/[\\/:*?"<>|]/g,'_')}-推演.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createFullBattleUi(db, getState, render, persist, notify) {
  const cache = new WeakMap();
  const evaluate = p => {
    if (!cache.has(p)) cache.set(p, simulateFullBattle(db, p));
    return cache.get(p);
  };
  const ui = { tab: 'axis', key: null, pair: 'tr', matches: null, page: 0, sample: null };
  const workspace = () => getState().fullBattle;
  const active = () => workspace()?.plans[workspace().active];
  let last = null, run = 0, pending = null;
  const reset = () => {
    run++;
    ui.running = false;
    ui.matches = ui.sample = null;
    ui.page = 0;
  };
  const invalidate = p => { cache.delete(p); reset(); };
  const current = () => getState().activePage === 'exloop' && workspace().mode === 'full';
  const redraw = (tab, focus) => {
    clearTimeout(pending);
    pending = null;
    const open = [...document.querySelectorAll('details[data-full-details][open]')].map(d => d.dataset.fullDetails);
    if (tab) ui.tab = tab;
    render();
    document.querySelectorAll('details[data-full-details]').forEach(el => { if (open.includes(el.dataset.fullDetails)) el.open = true; });
    if (focus) requestAnimationFrame(() => {
      if (!current()) return;
      const el = document.getElementById(focus);
      el?.scrollIntoView({ block: 'nearest' });
    });
  };
  const select = (index, tab = 'axis') => {
    workspace().active = index;
    workspace().mode = 'full';
    last = active();
    reset();
    ui.key = null;
    redraw(tab);
    const node = document.getElementById('full-track');
    if (node) node.scrollTop = 0;
  };
  const add = (p, tab) => select(workspace().plans.push(p) - 1, tab);
  const importPlan = async file => {
    if (!file) return;
    const ws = workspace();
    try {
      const payload = JSON.parse(await file.text());
      const p = normalizeFullBattle({ plans: [payload.plan] }).plans[0];
      if (!p || payload.format !== 'kurusta-full-plan-v1') throw new Error('请选择本页导出的单方案 JSON，整份备份请在资料库导入。');
      evaluate(p);
      if (!current() || workspace() !== ws) return;
      add(p);
      notify('已导入为独立方案');
    } catch (err) { notify(`方案导入失败 · ${err.message}`); }
  };
  const estimate = async (p, button) => {
    if (ui.running) {
      run++;
      ui.running = false;
      button.textContent = '重新估算';
      return;
    }
    const task = ++run;
    const sampler = createFullSampler(db, p);
    const box = document.getElementById('full-sample');
    ui.running = true;
    button.textContent = '停止试算';
    try {
      do {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (run !== task || p !== active() || !box.isConnected || !current()) return;
        ui.sample = sampler.advance();
        box.innerHTML = fbSampleReport(ui.sample);
      } while (ui.sample.tested < sampler.samples);
    } catch (err) { notify(`试算中止 · ${err.message}`); }
    finally {
      if (run === task) {
        ui.running = false;
        button.textContent = '重新估算';
      }
    }
  };
  function page(ctx) {
    if (last !== active()) {
      reset();
      last = active();
      ui.key = null;
      ui.tab = 'axis';
    }
    if (ui.running) { run++; ui.running = false; }
    try {
      return renderFullBattlePage(ctx,ui,evaluate);
    } catch (err) {
      return `<div class="fb">${fbHeader(ctx.state,active(),ui)}${fbPanel('当前方案无法推演', `<p class="fb-warning">${fbEscape(err.message)}</p>
        ${fbButton('export','导出本方案')} ${fbButton('delete','删除本方案','btn-danger')}`)}</div>`;
    }
  }
  function change(el) {
    if (!current()) return false;
    const p = active();
    if (el.id === 'sel-full-plan') { select(Number(el.value)); return true; }
    if (el.id === 'sel-full-pair') { ui.pair = el.value; return true; }
    if (el.id === 'fb-import') { importPlan(el.files[0]); el.value = ''; return true; }
    if (el.dataset.fullGroup != null) {
      p.battle.filter ??= { chargeCt: 3, meetCt: 10 };
      p.battle.filter.chargeSlots = [...document.querySelectorAll('[data-full-group]:checked')].map(x => +x.dataset.fullGroup);
    } else if (el.dataset.fullField) fbEdit(db,p,el);
    else return false;
    invalidate(p);
    if (el.type === 'number' || el.type === 'text') {
      // Commit before blur. Let the next pointer click or Tab land on the
      // existing control, and never redraw another team from a detached field.
      persist();
      clearTimeout(pending);
      pending = setTimeout(() => {
        if (el.isConnected && current() && active() === p) redraw();
      }, 100);
    } else redraw();
    return true;
  }
  function click(button) {
    const { axisMode, fullTab, fullDo: op } = button.dataset;
    const ws = workspace();
    if (axisMode) {
      if (axisMode === 'full' && !ws.plans.length) add(createFullPlan(getState()));
      else if (axisMode !== ws.mode) { ws.mode = axisMode; redraw(); }
      return true;
    }
    if (button.dataset.sisterPicker && button.closest('#full-battle')) {
      const field = button.dataset.sisterPicker;
      const owner = active();
      clearTimeout(pending);
      openSisterPicker(db,field,owner.team[field],name => {
        if (!current() || active() !== owner || !button.isConnected) return;
        owner.team[field] = name;
        invalidate(owner);
        redraw();
        document.querySelector(`#full-battle [data-sister-picker="${field}"]`)?.focus({ preventScroll: true });
      });
      return true;
    }
    if (!current() || (!op && !fullTab)) return false;
    const p = active();
    if (fullTab) { redraw(fullTab); return true; }
    const b = p.battle;
    const idx = Number(button.dataset.index);
    switch (op) {
      case 'clone': add({ ...JSON.parse(JSON.stringify(p)), name: `${p.name.slice(0,39)} · 分支 ${ws.plans.length + 1}` }); return true;
      case 'from-team': add(createFullPlan(getState(), `${getState().teams[getState().activeTeamIndex].name} · ${ws.plans.length + 1}`)); return true;
      case 'r2': {
        const preset = createR2Plan(db,ui.pair);
        preset.battle.openingMode = 'actual';
        add(preset);
        return true;
      }
      case 'team': case 'stage': redraw(op); return true;
      case 'view-plan': select(idx); return true;
      case 'export': fbDownload(p); return true;
      case 'import': document.getElementById('fb-import').click(); return true;
      case 'delete':
        if (!window.confirm(`删除「${p.name}」？仅删除此独立方案。`)) return true;
        ws.plans.splice(ws.active,1);
        if (ws.plans.length) select(Math.min(ws.active,ws.plans.length - 1),'compare');
        else { ws.active = 0; ws.mode = 'quick'; redraw(); }
        return true;
      case 'select-row': {
        const row = evaluate(p).rows[Number(button.dataset.fullIndex)];
        if (!row) return true;
        ui.key = fbRowKey(row);
        const inTrack = !!button.closest('#full-track');
        redraw('axis');
        requestAnimationFrame(() => {
          const target = document.querySelector(inTrack && window.matchMedia('(max-width: 1199px)').matches
            ? '#full-inspector' : '#full-track .selected');
          target?.scrollIntoView({ block: target.id === 'full-inspector' ? 'start' : 'nearest' });
        });
        return true;
      }
      case 'back-to-track': document.querySelector('#full-track .selected')?.scrollIntoView({ block: 'center' }); return true;
      case 'reset-order': fbSet(p,button.dataset.path,button.dataset.path.startsWith('battle') ? { all: '普攻' } : undefined); break;
      case 'add-gate': b.gates.push({ pct: b.gates.length ? 25 : 50, window: 10, shield: 6000 }); break;
      case 'remove-gate': b.gates.splice(idx,1); break;
      case 'gates': b.gates = defaultBattleGates(p.raid.round); break;
      case 'insert-opening': b.opening.splice(Number.isInteger(idx) ? idx : b.opening.length,0,{ all:'普攻' }); ui.key = null; break;
      case 'remove-opening': b.opening.splice(idx,1); ui.key = null; break;
      case 'add-event': case 'calibrate': {
        const ct = button.dataset.ct == null ? '' : +button.dataset.ct;
        const kind = button.dataset.kind || 'calibrate';
        let j = ct === '' ? -1 : b.events.findIndex(e => e.ct === ct && e.kind === kind);
        if (j < 0) {
          if (b.events.length >= 256) { notify('本方案已达 256 条事件'); return true; }
          const row = ct === '' ? null : evaluate(p).rows.find(r => r.ct === ct && r.kind === kind);
          j = b.events.push({ ct, kind, ...(row?.opponents ? { enemy: row.opponents[0] } : {}),
            ...(row?.kind === 'hit' ? { slot: row.target } : {}),
            ...(row?.kind === 'rumble' ? { winner: row.won ? 'win' : 'loss' } : {}) }) - 1;
        }
        invalidate(p);
        redraw('stage',`fb-event-${j}`);
        return true;
      }
      case 'remove-event': b.events.splice(idx,1); break;
      case 'filter': ui.matches = filterFullOpenings(db,p); ui.page = 0; redraw(); return true;
      case 'prev': case 'next': ui.page += op === 'prev' ? -1 : 1; redraw(); return true;
      case 'apply': {
        if (!ui.matches?.matches[idx]) { notify('输入已变化，请重新筛选'); return true; }
        const clone = JSON.parse(JSON.stringify(p));
        applyFullOpening(clone,ui.matches.matches[idx]);
        if (clone.battle.opening.length > 20) { notify('开局指令超过 20 步，请先精简'); return true; }
        clone.name = `初抽 ${clone.battle.rolls.join('/')} · ${p.name}`.slice(0,48);
        add(clone); return true;
      }
      case 'estimate': estimate(p,button); return true;
      default: return false;
    }
    invalidate(p);
    redraw();
    return true;
  }
  return { page, change, click };
}
