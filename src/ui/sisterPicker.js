import { ATTRIBUTES, RACES } from '../engine/constants.js';
import { bindSearchInput } from './searchInput.js';
import { buildSisterCandidates, filterSisterCandidates, SISTER_EFFECT_OPTIONS, SISTER_SPEED_OPTIONS } from './sisterFilters.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

export function renderSisterPickerButton(field) {
  return `<button type="button" class="btn btn-xs sis-pick-open" data-sister-picker="${field}" aria-haspopup="dialog" aria-label="筛选 S${field.slice(-1)} Sister">
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 2.5h13L10 8v4.2L6 14V8z"/></svg><span>筛选</span></button>`;
}

export function renderSisterFilterOptions(options, selected = '') {
  return options.map(([key, label]) =>
    `<option value="${esc(key)}"${key === selected ? ' selected' : ''}>${esc(label)}</option>`).join('');
}

function sisterBrief(text) {
  return String(text || '').replace(/;&br/g, '\n')
    .replace(/※即使同时满足2项条件，效果也不会重复叠加/g, '')
    .split('\n').map((line) => line.trim()).filter(Boolean).join(' · ');
}

export function renderSisterCandidate({ s, loopSpec }, slot, current) {
  const selected = s.name === current;
  const label = s.nameZh || s.name;
  const speed = loopSpec.chargeSpeed;
  const passive = s.passiveZh || s.passiveText;
  // Keep the common base ATK and starting gauge lines in the full text below.
  const brief = sisterBrief(passive.replace(/^我方全体的基础ATK提升20%[^\n]*\n/, '')
    .replace(/【强化】自身的初期Sister槽\+20%\s*$/, '')) || sisterBrief(passive);
  const active = s.activeZh || s.activeText;
  const trigger = sisterBrief(s.triggerZh || s.trigger || '手动触发');
  const target = sisterBrief(s.activeTargetZh || s.activeTarget);
  return `<li class="sis-choice${selected ? ' is-current' : ''}">
    <div class="sis-choice-name">
      <strong>${esc(label)}</strong>
      ${s.name !== label ? `<span class="sis-choice-jp" lang="ja">${esc(s.name)}</span>` : ''}
      <div class="sis-choice-traits"><span class="badge el-${esc(s.attribute)}">${esc(s.attribute)}</span><span class="sis-choice-race">${esc(s.race)}</span></div>
      <div class="sis-choice-gauge">${speed.estimated ? '充能未标注' : `充能 ${esc(s.chargeSpeed)}`} · 槽 ${speed.maxGauge}${speed.estimated ? '（估）' : ''}</div>
    </div>
    <div class="sis-choice-effects">
      <div class="sis-choice-line"><span class="sis-row-tag is-passive">被动</span><span>${esc(brief)}</span></div>
      <div class="sis-choice-line"><span class="sis-row-tag is-active">主动</span><span>${esc(sisterBrief(active))}</span></div>
      <div class="sis-choice-line sis-choice-trigger"><span class="sis-row-tag is-trigger">触发</span><span>${esc(trigger)}</span></div>
      <details class="sis-choice-details"><summary>完整效果与日文原文</summary>
        <div class="sis-choice-details-body">
          <div><b>被动</b>${esc(passive)}</div>
          ${target ? `<div><b>目标</b>${esc(target)}</div>` : ''}
          <div><b>主动</b>${esc(active)}</div>
          <div lang="ja">${esc([s.passiveText, s.trigger, s.activeTarget, s.activeText].filter(Boolean).join('\n').replace(/;&br/g, '\n'))}</div>
        </div>
      </details>
    </div>
    <button type="button" class="btn btn-sm ${selected ? 'is-selected' : 'btn-primary'}" data-pick-sister="${esc(s.name)}"
      aria-label="${slot} ${selected ? '已选' : '选用'}${esc(label)}" ${selected ? 'disabled' : ''}>${selected ? '已选' : '选用'}</button>
  </li>`;
}

export function closeSisterPicker() {
  const dialog = document.querySelector('dialog.sister-picker[open]');
  if (!dialog) return false;
  dialog.close();
  return true;
}

// The form lives outside #app. No filter field or navigation event is saved to team state.
export function openSisterPicker(dbIndex, field, current, onPick) {
  const slot = `S${field.slice(-1)}`;
  const candidates = buildSisterCandidates(dbIndex);
  const dialog = document.createElement('dialog');
  dialog.className = 'sister-picker';
  dialog.setAttribute('aria-labelledby', 'sis-picker-title');
  const attrs = [['', '全部属性'], ...ATTRIBUTES.map((a) => [a, a === '闇' ? '闇（暗）' : a])];
  const races = [['', '全部种族'], ...RACES.map((r) => [r, r === '人間' ? '人間（人族）' : r])];
  const touch = window.matchMedia('(pointer: coarse)').matches;
  const curLabel = dbIndex.getSisterZh(current) || current || '未选择';
  dialog.innerHTML = `<header>
    <div class="sis-pick-head-info">
      <div class="sis-pick-title-row">
        <span class="ex-sis-slot-tag">${slot}</span>
        <h2 id="sis-picker-title">选择 Sister</h2>
        <span class="sis-pick-cur-pill">当前 · ${esc(curLabel)}</span>
      </div>
    </div>
    <button class="btn btn-sm" type="button" data-sis-cancel ${touch ? 'autofocus' : ''}>关闭</button>
  </header>
  <form class="sis-pick-filters" autocomplete="off">
    <input type="text" name="query" placeholder="搜索中日文名称、别称、效果或触发条件（空格分隔多词）" aria-label="搜索 Sister" ${touch ? '' : 'autofocus'}>
    <select name="attr" aria-label="属性">${renderSisterFilterOptions(attrs)}</select>
    <select name="race" aria-label="种族">${renderSisterFilterOptions(races)}</select>
    <select name="sisSpeed" aria-label="充能速度">${renderSisterFilterOptions(SISTER_SPEED_OPTIONS)}</select>
    <select name="sisTag" aria-label="效果分类">${renderSisterFilterOptions(SISTER_EFFECT_OPTIONS)}</select>
    <div class="sis-pick-status"><span class="badge badge-blue" role="status" aria-live="polite"></span>
      <button class="btn btn-xs" type="reset">清除筛选</button>
    </div>
  </form>
  <ul class="sis-pick-results" aria-label="Sister 候选"></ul>`;
  const form = dialog.querySelector('form');
  const input = form.elements.namedItem('query');
  const list = dialog.querySelector('ul');
  const count = form.querySelector('[role=status]');
  const query = bindSearchInput(input, refresh);
  function refresh() {
    const filters = Object.fromEntries(new FormData(form));
    filters.query = query.value;
    const rows = filterSisterCandidates(candidates, filters);
    count.textContent = `${rows.length} / ${candidates.length} 位 Sister`;
    list.innerHTML = rows.length ? rows.map((row) => renderSisterCandidate(row, slot, current)).join('')
      : '<li class="sis-pick-empty">没有符合条件的 Sister。请减少关键词或清除筛选。</li>';
    list.scrollTop = 0;
  }
  form.addEventListener('input', (ev) => {
    if (ev.target !== input) refresh();
  });
  form.addEventListener('submit', (ev) => ev.preventDefault());
  form.querySelector('[type=reset]').addEventListener('click', (ev) => {
    ev.preventDefault();
    form.reset();
    query.reset();
    refresh();
  });
  dialog.addEventListener('click', (ev) => {
    if (ev.target.closest('[data-sis-cancel]')) dialog.close();
    const button = ev.target.closest('[data-pick-sister]');
    if (!dialog.open || !button || button.disabled) return;
    dialog.close();
    onPick(button.dataset.pickSister);
  });
  dialog.addEventListener('keydown', (ev) => {
    if (query.composing || ev.isComposing || ev.keyCode === 229) {
      if (ev.key === 'Escape') ev.preventDefault();
      return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(ev.key)) return;
    if (ev.target !== input && !ev.target.matches('[data-pick-sister]')) return;
    const actions = [input, ...list.querySelectorAll('[data-pick-sister]:enabled')];
    const next = actions[actions.indexOf(ev.target) + (ev.key === 'ArrowDown' ? 1 : -1)];
    if (next) {
      ev.preventDefault();
      next.focus();
    }
  });
  dialog.addEventListener('cancel', (ev) => {
    if (query.composing) ev.preventDefault();
  });
  dialog.addEventListener('close', () => {
    query.dispose();
    dialog.remove();
  }, { once: true });
  document.body.append(dialog);
  refresh();
  dialog.showModal();
}
