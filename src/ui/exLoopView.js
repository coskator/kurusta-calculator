// EX-Loop View: Unified Compact Interactive EX-Loop & Timeline Workbench
// Single-screen workflow: compact 5-slot + Sister control strip -> live summary & EX curve -> step-by-step interactive axis
import { analyzeSteadyLoop, buildLoopMembers, getSisterCounterSpec, isAbyssMember, simulateTimeline } from '../engine/exLoopEngine.js';
import { resolveRaidTimelinePlan } from '../engine/raidEngine.js';
import { resolveEnemyTargets } from '../engine/enemyNotes.js';
import { renderSisterPickerButton } from './sisterPicker.js';
import { ATTRIBUTES, EX_GAUGE_MAX, GROWTH_TIER_KEYS, RACES, formatSisterBaseAtkBadge } from '../engine/constants.js';
import { renderAbyssSettings } from './gearView.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

const CIRCLED_NUMS = ['①', '②', '③', '④', '⑤'];
const EX_ATK_TYPE_ICON = { 斬撃: '⚔️', 打撃: '🥊', 魔法: '✨' };
const EX_PROF_SHORT = { アタック: 'ATK', ディフェンス: 'DEF', ヒール: 'HEAL', スピード: 'SPD', サポート: 'SUP' };

let lastRenderedTimelineSteps = new Map();

function formatCompactExChainHtml(st) {
  const trace = Array.isArray(st?.exTrace) ? st.exTrace : [];
  if (trace.length === 0) return '';
  const groups = [];
  for (const item of trace) {
    if (item.kind === 'fail') {
      groups.push(`<span class="ex-tok-fail" title="${esc(item.detail)}">${CIRCLED_NUMS[item.slotIdx] || ''}×</span>`);
      continue;
    }
    if (item.slotIdx >= 0 && ['normal', 'charge', 'cost', 'skill'].includes(item.kind)) {
      const last = groups[groups.length - 1];
      const tokCls = item.delta < 0 ? 'ex-tok-neg' : item.kind === 'skill' ? 'ex-tok-sk' : 'ex-tok-pos';
      const tok = `<span class="${tokCls}">${item.delta > 0 ? `+${item.delta}` : item.delta}</span>${item.overflow > 0 ? `<span class="ex-tok-ovf">▲</span>` : ''}`;
      if (last && typeof last === 'object' && last.slotIdx === item.slotIdx) {
        last.parts.push(tok);
      } else {
        groups.push({ slotIdx: item.slotIdx, parts: [tok] });
      }
    } else {
      const cls = item.kind === 'unison' ? 'ex-tok-uni' : item.kind === 'sister' ? 'ex-tok-sis' : 'ex-tok-sk';
      groups.push(`<span class="${cls}">${esc(item.short)}${item.overflow > 0 ? '<span class="ex-tok-ovf">▲</span>' : ''}</span>`);
    }
  }
  return groups
    .map((g) => (typeof g === 'string' ? g : `<span class="ex-tok-grp"><span class="ex-tok-num">${CIRCLED_NUMS[g.slotIdx] || ''}</span>${g.parts.join('')}</span>`))
    .join(' ');
}

function formatExPlainTip(st) {
  const trace = Array.isArray(st?.exTrace) ? st.exTrace : [];
  const cBefore = Number(st?.starCrystalBefore || 0);
  const cAfter = Number(st?.starCrystalAfter ?? st?.extraStates?.starCrystalEx ?? 0);
  const lines = [
    `【#${st.step} T${st.totalCt} EX 计算过程】`,
    `步前 EX: ${st.exBefore}${cBefore > 0 ? `+${cBefore}(星力結晶)` : ''}`,
  ];
  for (const item of trace) {
    if (item.kind === 'fail') {
      lines.push(`⚠ ${item.label}: ${item.detail}`);
    } else {
      const dStr = item.delta >= 0 ? `+${item.delta}` : `${item.delta}`;
      const ovfStr = item.overflow > 0 ? ` (溢+${item.overflow})` : '';
      const detStr = item.detail ? ` [${item.detail}]` : '';
      lines.push(`${item.label} ${dStr} → ${item.after}${ovfStr}${detStr}`);
    }
  }
  lines.push(
    `步末 EX: ${st.exAfter}${cAfter > 0 ? `+${cAfter}(星力結晶，可用${st.exAfter + cAfter})` : ''}${st.exOverflow ? `（共溢出 +${st.exOverflow}）` : ''}`
  );
  return lines.join('\n');
}

export function renderExTracePopoverHtml(stepNum) {
  const st = lastRenderedTimelineSteps.get(Number(stepNum));
  if (!st) return '';
  const trace = Array.isArray(st.exTrace) ? st.exTrace : [];
  const cBefore = Number(st.starCrystalBefore || 0);
  const cAfter = Number(st.starCrystalAfter ?? st.extraStates?.starCrystalEx ?? 0);
  const rowsHtml =
    trace.length > 0
      ? trace
          .map((item) => {
            if (item.kind === 'fail') {
              return `<tr class="ex-tr-fail">
                <td>${item.slotIdx >= 0 ? CIRCLED_NUMS[item.slotIdx] : '⚠'} ${esc(item.label)}</td>
                <td class="mono text-right text-red">降级</td>
                <td class="mono text-right">${item.after}</td>
                <td class="text-red">${esc(item.detail)}</td>
              </tr>`;
            }
            const dCls = item.delta < 0 ? 'text-red' : item.kind === 'unison' ? 'text-accent' : item.kind === 'sister' ? 'text-gold' : 'text-green';
            const dTxt = item.delta >= 0 ? `+${item.delta}` : `${item.delta}`;
            const prefix = item.slotIdx >= 0 ? `${CIRCLED_NUMS[item.slotIdx]} ` : item.kind === 'unison' ? '🤝 ' : item.kind === 'sister' ? '🌟 ' : '✨ ';
            const ovfBadge = item.overflow > 0 ? ` <span class="text-gold" style="font-size:10px">(溢+${item.overflow})</span>` : '';
            return `<tr>
              <td style="white-space:nowrap">${prefix}${esc(item.label)}</td>
              <td class="mono text-right ${dCls}" style="font-weight:700;white-space:nowrap">${dTxt}</td>
              <td class="mono text-right" style="white-space:nowrap"><strong>${item.after}</strong>${ovfBadge}</td>
              <td class="text-muted">${esc(item.detail || '')}</td>
            </tr>`;
          })
          .join('')
      : `<tr><td colspan="4" class="text-muted text-center">本步无 EX 变动</td></tr>`;

  const crystalBeforeTag = cBefore > 0 ? `<span class="ex-crystal-buf">+${cBefore}</span>` : '';
  const crystalAfterTag = cAfter > 0 ? `<span class="ex-crystal-buf">+${cAfter}</span>` : '';
  const crystalFootHtml =
    cAfter > 0
      ? `<span class="text-gold" title="星力結晶缓冲持有中（补足缺口消耗≥1后消滅）">星力結晶 +${cAfter}（可用 ${st.exAfter + cAfter}）</span>`
      : cBefore > 0
      ? `<span class="text-gold">星力結晶已消耗</span>`
      : '';

  return `<div class="ex-pop-head">
    <strong>#${st.step} T${st.totalCt} · EX 详细计算过程</strong>
    <div style="display:flex;align-items:center;gap:8px">
      <span class="mono">步前 <strong>${st.exBefore}</strong>${crystalBeforeTag} → 步末 <strong class="${st.exAfter + cAfter < 100 ? 'text-red' : 'text-green'}">${st.exAfter}</strong>${crystalAfterTag}${st.exOverflow ? ` <span class="text-gold">(溢+${st.exOverflow})</span>` : ''}</span>
      <button type="button" class="btn btn-xs ex-pop-close" id="btn-close-ex-popover" aria-label="关闭">✕</button>
    </div>
  </div>
  <table class="ex-pop-table">
    <thead>
      <tr><th>结算步骤</th><th class="text-right">增减</th><th class="text-right">实时EX</th><th>计算明细</th></tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="ex-pop-foot mono">
    <span>行动 +${st.exActionGain}</span>
    <span>技能/Sis +${st.exSkillGain}</span>
    <span>合击 +${st.exUnisonGain}</span>
    <span class="text-red">扣费 -${st.exSpent}</span>
    ${crystalFootHtml}
    <span class="text-muted" style="margin-left:auto">点击EX格固定/关闭</span>
  </div>`;
}

function getActionOptions(member) {
  const opts = [];
  if (member && member.valid) {
    const labels = member.skills.filter((s) => s.skill.startsWith('EX')).map((s) => s.skill);
    for (const lb of labels) opts.push(lb);
  }
  opts.push('普攻', '蓄力', 'Unison');
  return opts;
}

function renderCompactExChart(steps, initEx) {
  if (!steps || steps.length === 0) return '<div class="text-muted">暂无推演步骤</div>';
  const w = Math.max(920, steps.length * 42 + 80);
  const h = 132;
  const padL = 36;
  const padR = 16;
  const padT = 12;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const pts = [{ label: '初', ct: 0, ex: initEx, crystal: 0, ovf: 0, warn: false, hasSis: false }];
  for (const st of steps) {
    pts.push({
      label: `#${st.step}`,
      ct: st.totalCt,
      ex: st.exAfter,
      crystal: Number(st.starCrystalAfter ?? st.extraStates?.starCrystalEx ?? 0),
      ovf: st.exOverflow,
      warn: st.warnings.some((x) => x.includes('断档') || x.includes('不足')),
      is1ct: st.step > 1 && st.dt === 1,
      hasSis: st.sisterEvents && st.sisterEvents.length > 0,
    });
  }

  const maxY = EX_GAUGE_MAX;
  const minY = Math.min(0, ...pts.map((p) => p.ex));
  const rangeY = Math.max(100, maxY - minY);
  const xAt = (idx) => padL + (idx / Math.max(1, pts.length - 1)) * plotW;
  const yAt = (val) => padT + ((maxY - val) / rangeY) * plotH;

  const pathD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.ex).toFixed(1)}`).join(' ');
  const y400 = yAt(400);
  const y200 = yAt(200);
  const y0 = yAt(0);
  const areaD = `${pathD} L${xAt(pts.length - 1).toFixed(1)},${y0.toFixed(1)} L${xAt(0).toFixed(1)},${y0.toFixed(1)} Z`;

  const circles = pts
    .map((p, i) => {
      const cx = xAt(i).toFixed(1);
      const cy = yAt(p.ex).toFixed(1);
      const fill = p.warn ? 'var(--red)' : p.ovf > 0 ? 'var(--gold)' : p.is1ct ? 'var(--green)' : 'var(--accent)';
      const ring = p.hasSis ? `<circle cx="${cx}" cy="${cy}" r="6.5" fill="none" stroke="var(--gold)" stroke-width="1.4" stroke-dasharray="2.2 1.6"/>` : '';
      return `<g>
        ${ring}
        <circle cx="${cx}" cy="${cy}" r="${p.warn || p.ovf > 0 ? 4.2 : 3.2}" fill="${fill}" stroke="var(--bg-card)" stroke-width="1.4">
          <title>步 ${p.label} (T=${p.ct}CT): EX=${p.ex}${p.crystal > 0 ? `+${p.crystal}(星力結晶)` : ''}${p.ovf ? ` (溢出+${p.ovf})` : ''}${p.hasSis ? ' [Sister触发]' : ''}</title>
        </circle>
        ${i % 2 === 0 || i === pts.length - 1 ? `<text x="${cx}" y="${h - 6}" text-anchor="middle" fill="var(--text-dim)" font-size="9.5" font-family="var(--mono)">${p.label}</text>` : ''}
      </g>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" style="display:block;width:100%;min-width:520px;height:auto;max-height:185px">
    <defs>
      <linearGradient id="exChartAreaGrad" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.26"/>
        <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.01"/>
      </linearGradient>
    </defs>
    <line x1="${padL}" y1="${y400}" x2="${w - padR}" y2="${y400}" stroke="var(--gold)" stroke-dasharray="4 3" stroke-opacity="0.5"/>
    <text x="${padL - 5}" y="${y400 + 3}" text-anchor="end" fill="var(--gold)" font-size="9.5" font-family="var(--mono)">400</text>
    <line x1="${padL}" y1="${y200}" x2="${w - padR}" y2="${y200}" stroke="var(--border-strong)" stroke-dasharray="2 3" stroke-opacity="0.65"/>
    <text x="${padL - 5}" y="${y200 + 3}" text-anchor="end" fill="var(--text-dim)" font-size="9.5" font-family="var(--mono)">200</text>
    <line x1="${padL}" y1="${y0}" x2="${w - padR}" y2="${y0}" stroke="var(--red)" stroke-opacity="0.4"/>
    <text x="${padL - 5}" y="${y0 + 3}" text-anchor="end" fill="var(--red)" font-size="9.5" font-family="var(--mono)">0</text>
    <path d="${areaD}" fill="url(#exChartAreaGrad)"/>
    <path d="${pathD}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
    ${circles}
  </svg>`;
}

function renderAxisNotes({ enemyCountGlobal, defaultTargetNum, enemyNotes }) {
  const fields = enemyNotes.slice(0, enemyCountGlobal).map((note, i) =>
    `<label class="tl-note-input${i + 1 === defaultTargetNum ? ' is-target' : ''}"><span>敌${i + 1}</span>
      <input class="num-xs" id="tl-note-${i}" data-tl-enemy-notes="${i}" type="number" inputmode="decimal" min="0" step="any"
        aria-label="敌${i + 1} ノーツ" value="${esc(note)}" placeholder="—"></label>`
  ).join('');
  return `<div class="toolbar tl-enemy-inputs">
    <label class="tl-target-sel" title="未单独指定的步骤跟随此目标"><span>全局目标</span>
      <select class="sel-sm" data-dmg-global="target">${enemyNotes.slice(0, enemyCountGlobal).map((_, i) =>
        `<option value="敌${i + 1}" ${i + 1 === defaultTargetNum ? 'selected' : ''}>敌${i + 1}</option>`).join('')}</select>
    </label>
    <span class="tl-bar-sep" aria-hidden="true"></span>
    <span class="tl-notes-lbl" title="与伤害页共用，留空表示位置未知">ノーツ</span>
    <div class="tl-note-list">${fields}</div>
  </div>`;
}

function renderInkPickerControl(timeline, evalStep, open) {
  const step = timeline.steps.find(st => st.step === Number(evalStep)) || timeline.steps.at(-1);
  const zone = step?.awakeSnapshot?.inkZone;
  const summary = zone ? `墨染 LV${zone.lv}${zone.lv === 100 ? ' · 全覆盖' : ''}` : '墨染未展开';
  const help = '开启后按敌号选敌，数字是步末起点，圆点表示整路覆盖。再点本步已指定的敌人可恢复跟随全局。';
  return `<div class="tl-ink-tools">
    <button type="button" id="btn-tl-ink-picker" class="btn btn-xs${open ? ' btn-primary' : ''}"
      aria-pressed="${open}" aria-controls="tl-step-results" title="${help}">${open ? '收起选敌' : '墨染选敌'}</button>
    ${step ? `<span class="tl-ink-status-pill${zone ? ' is-active' : ''}" title="评估步结束时的墨染范围">#${step.step} 步末 · ${summary}</span>` : ''}
  </div>`;
}

function renderAxisTarget(st, enemies, pickerOpen) {
  const { defaultTargetNum, enemyCountGlobal } = enemies;
  const target = st.targetEnemy;
  const pinned = st.targetOverride != null;
  const clamped = pinned && st.targetOverride !== target;
  const ink = st.awakeSnapshot?.inkZone;
  const inkTip = ink ? ` · 步末墨染 LV${ink.lv}，余 ${ink.remainingCt}CT，敌1～5起点 ${ink.fronts.join(' / ')}` : '';
  const hint = clamped ? `原选敌${st.targetOverride}，当前按敌${target}，恢复敌人数后还原`
    : `${pinned ? '本步指定' : '跟随全局'}敌${target}，各槽敌人数覆盖仍生效`;

  if (pickerOpen) {
    // The five lanes replace the ordinary picker. Even an expired zone must
    // allow the next target to be chosen before the zone returns.
    return `<div class="tl-ink-fronts" data-tl-ink-fronts="${st.step}" data-effective-target="${target}" title="${hint}${inkTip}">
      ${[1, 2, 3, 4, 5].map(enemy => {
        const front = ink?.fronts[enemy - 1];
        const covered = front === 0;
        const selected = enemy === target;
        const disabled = enemy > enemyCountGlobal;
        const stateText = covered ? '整路覆盖' : front == null ? '墨染未展开' : `步末起点 ${front}`;
        const action = disabled ? '当前不在场' : st.targetOverride === enemy ? '再点恢复跟随全局' : '点击选敌';
        const title = `敌${enemy} · ${stateText} · ${action}${inkTip}`;
        return `<button type="button" data-tl-ink-lane="${enemy}" ${disabled ? 'disabled' : ''}
          class="tl-lane${covered ? ' is-covered' : ''}${selected && pinned ? ' is-pinned' : ''}"
          data-front="${front ?? ''}" title="${title}" aria-label="第${st.step}步，${title}"
          aria-pressed="${selected}">${covered ? '' : front ?? '–'}</button>`;
      }).join('')}
    </div>`;
  }

  const options = Array.from({ length: enemyCountGlobal }, (_, i) => {
    const chosen = pinned && target === i + 1;
    return `<option value="敌${i + 1}" ${chosen ? 'selected' : ''}>敌${i + 1}${chosen && clamped ? '*' : ''}</option>`;
  }).join('');
  return `<label class="tl-pick${pinned ? ' is-pinned' : ''}${clamped ? ' is-clamped' : ''}">
    <span aria-hidden="true">敌${target}${clamped ? '*' : ''}</span>
    <select class="tl-step-target" id="tl-target-${st.step}" data-tl-target="${st.step}"
      data-effective-target="${target}" aria-label="第 ${st.step} 步攻击目标" title="${hint}${inkTip}">
      <option value="" ${pinned ? '' : 'selected'}>跟随全局·敌${defaultTargetNum}</option>${options}
    </select>
  </label>`;
}

export function renderExLoopPage(ctx) {
  const { dbIndex, state, damageEval, baseDamageEval, timelineForDamage, steadySyncUndo } = ctx;
  const evalBase = baseDamageEval || damageEval;
  const team = state.teams[state.activeTeamIndex] || state.teams[0];
  const loopCfg = state.exLoop;
  const subTab = loopCfg.subTab || 'timeline';
  const timeStopReady = Boolean(loopCfg.timeStopReady);
  const maxInitCounters = Boolean(loopCfg.maxInitCounters);
  const collapseParty = Boolean(loopCfg.collapsePartyStrip);
  const showDetails = Boolean(loopCfg.showStepDetails);
  const showStepCt = Boolean(loopCfg.showStepCt);

  const members = buildLoopMembers(dbIndex, team, loopCfg, evalBase);
  const timeline = timelineForDamage || simulateTimeline(dbIndex, team, loopCfg, evalBase, state.raid);
  lastRenderedTimelineSteps = new Map((timeline.steps || []).map((s) => [s.step, s]));
  const steady = analyzeSteadyLoop(dbIndex, team, loopCfg, evalBase, state.raid);

  const tl = loopCfg.timeline;
  const raidEnemiesNow = Math.max(1, Math.min(5, Number(state.raid?.enemies) || 5));
  const globalStunnedNow =
    tl.stunnedEnemies !== undefined && tl.stunnedEnemies !== '' && tl.stunnedEnemies !== null
      ? Math.max(0, Math.min(raidEnemiesNow, Math.floor(Number(tl.stunnedEnemies) || 0)))
      : raidEnemiesNow;
  const steadyStunnedNow =
    loopCfg.steady?.stunnedEnemies !== undefined && loopCfg.steady?.stunnedEnemies !== '' && loopCfg.steady?.stunnedEnemies !== null
      ? Math.max(0, Math.min(raidEnemiesNow, Math.floor(Number(loopCfg.steady.stunnedEnemies) || 0)))
      : globalStunnedNow;
  const allSisters = dbIndex.db.sisters || [];
  const teamOptions = state.teams
    .map((t, idx) => `<option value="${idx}" ${idx === state.activeTeamIndex ? 'selected' : ''}>${esc(t.name)}</option>`)
    .join('');

  const topAdvChoices = ['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'];
  const raidAdv1Val = state.raid?.adv1 || '';
  const raidAdv2Val = state.raid?.adv2 || '';
  const hasRaidAdvRule = Boolean(raidAdv1Val || raidAdv2Val);
  const raidAdvLabel = [raidAdv1Val, raidAdv2Val].filter(Boolean).join('/');
  // 0-RUSH advantage strictly checks main attribute / race (sub-attribute & God ONLY affect Total War shield cutting).
  const memberIsRushAdvList = members.map((m) => {
    if (!m?.valid || !hasRaidAdvRule) return true;
    const matchMainOrRace = (c) => {
      if (!c) return false;
      if (['光', '闇', '炎', '水', '雷'].includes(c)) {
        return m.attribute === c;
      }
      return String(m.race || '').includes(c);
    };
    return matchMainOrRace(raidAdv1Val) || matchMainOrRace(raidAdv2Val);
  });
  const memberIsShieldAdvList = members.map((m, i) => {
    if (!m?.valid || !hasRaidAdvRule) return true;
    const rSub = Array.isArray(state.raid?.subAttr) ? state.raid.subAttr[i] || '' : '';
    const matchShieldCond = (c) => {
      if (!c) return false;
      if (['光', '闇', '炎', '水', '雷'].includes(c)) {
        return m.attribute === c || m.subAttr === c || rSub === c || Boolean(m.god);
      }
      return String(m.race || '').includes(c);
    };
    return matchShieldCond(raidAdv1Val) || matchShieldCond(raidAdv2Val);
  });

  // 1. Compact 5-member control strip (equipment/enchants live in 阵容配置; here keep only timeline-relevant controls)
  const memberCardsHtml = members
    .map((m, i) => {
      const mr = steady.members[i] || {};
      if (!m.valid) {
        return `<div class="ex-mcard is-empty-mcard">
          <div class="text-muted">${CIRCLED_NUMS[i]} 未编入角色</div>
        </div>`;
      }
      const curAct = tl.defaultActions?.[i] || '普攻';
      const actOpts = getActionOptions(m)
        .map((op) => `<option value="${esc(op)}" ${op === curAct ? 'selected' : ''}>${esc(op)}</option>`)
        .join('');
      const equipBadges = [];
      if (m.equipExInit) equipBadges.push(`装EX+${m.equipExInit}`);
      if (m.equipExUp) equipBadges.push(`装上+${m.equipExUp}`);
      if (m.equipCtDelta) equipBadges.push(`专饰CT${m.equipCtDelta}`);
      if (m.equipFirstCtDelta) equipBadges.push(`专饰首CT${m.equipFirstCtDelta}`);
      const eqBreakTip = m.equipInfo?.useStandardEquip
        ? `（武+${m.equipInfo.weapon.exUp} 防+${m.equipInfo.armor.exUp} 专饰+${m.equipInfo.accStats.exUp}）`
        : '';
      const starUaTags = m.starAbility?.summary || [];
      const starUaTip = (m.card?.uniqueAbilities || [])
        .map((u) => `${u.label}: ${String(u.text || '').replace(/\n/g, ' / ')}`)
        .join('\n');
      const sisBadges =
        equipBadges.length > 0 ||
        (m.sisterPassiveTags && m.sisterPassiveTags.length > 0) ||
        (m.enchantLoopTags && m.enchantLoopTags.length > 0) ||
        starUaTags.length > 0
          ? `<div class="sister-tags">
              ${equipBadges.map((t) => `<span class="badge badge-blue" style="font-size:10px;padding:0 4px">${esc(t)}</span>`).join('')}
              ${(m.sisterPassiveTags || []).map((t) => `<span class="badge badge-gold" style="font-size:10px;padding:0 4px">${esc(t)}</span>`).join('')}
              ${(m.enchantLoopTags || []).map((t) => `<span class="badge badge-green" style="font-size:10px;padding:0 4px">💎${esc(t)}</span>`).join('')}
              ${
                starUaTags.length > 0
                  ? `<span class="badge ${m.star >= 5 ? 'badge-gold' : m.star === 4 ? 'badge-blue' : 'badge-muted'}" style="font-size:10px;padding:0 4px" title="${esc(starUaTip || starUaTags.join(' / '))}">★${m.star}专属</span>` +
                    starUaTags
                      .map((t) => `<span class="badge badge-muted" style="font-size:10px;padding:0 4px" title="${esc(starUaTip || t)}">${esc(t)}</span>`)
                      .join('')
                  : ''
              }
            </div>`
          : '';
      const awakeRow = m.uniqueState
        ? (() => {
            const maxG = m.uniqueState.maxGauge;
            const starAutoGauge = Math.min(maxG, m.starAbility?.initAwakeGauge || 0);
            const rawInit = m.initAwakeGauge != null ? Math.max(0, Math.min(maxG, m.initAwakeGauge)) : null;
            const effStartAwake = Boolean(m.startAwake) || (rawInit !== null && rawInit >= maxG);
            const awakeValDisplay = effStartAwake ? maxG : rawInit !== null ? rawInit : '';
            const limBadge =
              m.uniqueState.maxExitsBeforeVanish > 0
                ? `<span class="badge badge-red" style="font-size:9.5px;padding:0 3px;margin-left:3px" title="1战斗退出满${m.uniqueState.maxExitsBeforeVanish}次后固有槽消滅">限${m.uniqueState.maxExitsBeforeVanish}次</span>`
                : m.uniqueState.onEnterEffects.some((e) => e.maxProcs > 0)
                ? (() => {
                    const ef = m.uniqueState.onEnterEffects.find((e) => e.maxProcs > 0);
                    return `<span class="badge badge-amber" style="font-size:9.5px;padding:0 3px;margin-left:3px" title="${esc(ef.label)}">限${ef.maxProcs}回</span>`;
                  })()
                : '';
            return `<div class="ex-mcard-row" style="font-size:11px;justify-content:space-between;gap:4px">
            <label style="color:var(--gold);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0" title="觉醒/固有状态（满${maxG}自动触发）：${esc(m.uniqueState.summaryTags.join(' / '))}">
              <input type="checkbox" data-exm-awake="${i}" data-max-gauge="${maxG}" ${effStartAwake ? 'checked' : ''}>
              ✨${esc(m.uniqueState.name)}${limBadge}
            </label>
            <label class="mono text-muted" style="display:inline-flex;align-items:center;gap:2px;flex-shrink:0" title="开局固有槽初始值（0~${maxG}；填满 ${maxG} 即开局觉醒，留空=按当前★${m.star}默认 ${starAutoGauge}）">
              <input type="number" min="0" max="${maxG}" placeholder="${starAutoGauge}" class="num-xs" style="width:36px;padding:1px 3px;font-size:11px" data-exm-awake-val="${i}" data-max-gauge="${maxG}" value="${awakeValDisplay}">/${maxG}
            </label>
          </div>`;
          })()
        : '';

      const counterRow = m.counterSpec
        ? (() => {
            const cs = m.counterSpec;
            const entering = m.startAwake || (m.uniqueState && m.initAwakeGauge >= m.uniqueState.maxGauge);
            const enterGain = entering ? (cs.kind === 'renki' ? 30 : cs.kind === 'ink_lv' ? 20 : 0) : 0;
            const autoVal = maxInitCounters && cs.autoMaxOnWarmup !== false ? cs.max : Math.min(cs.max, (cs.defaultOff ?? 0) + enterGain);
            const manualVal = m.initCounter != null ? Math.max(0, Math.min(cs.max, m.initCounter)) : '';
            return `<div class="ex-mcard-row" style="font-size:11px;justify-content:space-between;gap:4px">
            <span style="color:var(--accent);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0" title="${esc(cs.tip)}">🔢 ${esc(cs.label)}</span>
            <label class="mono text-muted" style="display:inline-flex;align-items:center;gap:2px;flex-shrink:0" title="${esc(cs.tip)}">
              <input type="number" min="0" max="${cs.max}" placeholder="${autoVal}" class="num-xs" style="width:36px;padding:1px 3px;font-size:11px" data-exm-init-counter="${i}" data-max-counter="${cs.max}" value="${manualVal}">/${cs.max}
            </label>
          </div>`;
          })()
        : '';
      const bonusCounterRowHtml = m.bonusProcSpec
        ? (() => {
            const bs = m.bonusProcSpec;
            const manualBonusVal = m.initBonusProcs != null ? Math.max(0, Math.min(bs.max, m.initBonusProcs)) : '';
            return `<div class="ex-mcard-row" style="font-size:11px;justify-content:space-between;gap:4px">
            <span style="color:var(--gold);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0" title="${esc(bs.tip)}">✨ ${esc(bs.label)}</span>
            <label class="mono text-muted" style="display:inline-flex;align-items:center;gap:2px;flex-shrink:0" title="${esc(bs.tip)}">
              <input type="number" min="0" max="${bs.max}" placeholder="0" class="num-xs" style="width:36px;padding:1px 3px;font-size:11px" data-exm-init-bonus-procs="${i}" data-max-bonus-procs="${bs.max}" value="${manualBonusVal}">/${bs.max}
            </label>
          </div>`;
          })()
        : '';

      const isRushAdvCard = memberIsRushAdvList[i];
      const isShieldOnlyAdvCard = !isRushAdvCard && memberIsShieldAdvList[i];
      const cardAdvCls = hasRaidAdvRule
        ? isRushAdvCard || (isShieldOnlyAdvCard && !tl.raidAdvRushOnly)
          ? 'is-raid-adv'
          : 'is-raid-nonadv'
        : '';
      const cardAdvBadge = hasRaidAdvRule
        ? isRushAdvCard
          ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 5px" title="符合总力战有利条件（${esc(raidAdvLabel)}）：正常涨RUSH，削盾×10">★有利</span>`
          : isShieldOnlyAdvCard
          ? `<span class="badge ${tl.raidAdvRushOnly ? 'badge-nonadv' : 'badge-amber'}" style="font-size:10px;padding:1px 5px" title="仅副属性/神属性符合总力战有利（${esc(raidAdvLabel)}）：仅影响总力战削盾×10，不影响0RUSH判断${tl.raidAdvRushOnly ? '（攻击不提供RUSH）' : ''}">${tl.raidAdvRushOnly ? '盾有利·0R' : '盾有利'}</span>`
          : `<span class="badge badge-nonadv" style="font-size:10px;padding:1px 5px" title="非总力战有利（${esc(raidAdvLabel)}）：${tl.raidAdvRushOnly ? '攻击不提供RUSH · ' : ''}${(state.raid?.round || 'r1').toUpperCase()}受非有利机制减伤">${tl.raidAdvRushOnly ? '非有利·0R' : '非有利'}</span>`
        : '';

      const mNameZh = m.card?.nameZh || (dbIndex.getCharZh ? dbIndex.getCharZh(m.char) : '');
      const mTitleZh = m.card?.titleZh || '';
      const mSubText = mNameZh && mNameZh !== m.char
        ? `${mNameZh}${mTitleZh ? ` · ${mTitleZh}` : ''}`
        : mTitleZh || m.face || '';
      const mFullNameTip = `${m.char}${mNameZh && mNameZh !== m.char ? `（${mNameZh}）` : ''} · ${m.face}${mTitleZh && mTitleZh !== m.face ? `（${mTitleZh}）` : ''}`;
      return `<div class="ex-mcard ${cardAdvCls}" draggable="true" data-slot-drag="${i}">
        <div class="ex-mcard-top">
          <div class="ex-mcard-head">
            <div class="ex-mcard-title" title="${esc(mFullNameTip)}（${esc(m.attribute)} / ${esc(m.race)} / ${esc(m.attackType)} / ${esc(m.profession)}；可拖拽或点 ◀/▶ 调整站位；装备与附魔请在「阵容配置」页修改）">
              <button class="slot-mv-btn" data-slot-move="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="与左侧角色换位">◀</button>
              <span class="mono text-muted" style="font-size:11px;flex-shrink:0">${CIRCLED_NUMS[i]}</span>
              <strong class="ex-mcard-name" data-expand-name="${esc(mFullNameTip)}">${esc(m.char)}</strong>
              <button class="slot-mv-btn" data-slot-move="${i}" data-dir="1" ${i === 4 ? 'disabled' : ''} title="与右侧角色换位">▶</button>
            </div>
            <select class="sel-sm" style="padding:1.5px 17px 1.5px 5px;font-size:10.5px;flex-shrink:0;background-position:right 4px center;background-size:9px 9px" data-exm-tier="${i}" title="星级/养成档位（减耗-${m.limitBreakReducePct}%，与阵容页双向同步）">${GROWTH_TIER_KEYS.map((tk) => `<option value="${tk}" ${m.tier === tk ? 'selected' : ''}>${tk}</option>`).join('')}</select>
          </div>
          <div class="ex-mcard-sub" data-expand-name="${esc(mFullNameTip)}" title="${esc(mFullNameTip)}（点击查看完整名称）">${esc(mSubText || '\u00A0')}</div>
          <div class="ex-mcard-traits">
            <span class="badge el-${esc(m.attribute)}" style="font-size:10.5px;padding:1px 6px">${esc(m.attribute)}${m.race ? ` · ${esc(m.race)}` : ''}</span>
            ${m.attackType ? `<span class="badge atk-${esc(m.attackType)}" style="font-size:10.5px;padding:1px 6px" title="武器/攻击类型：${esc(m.attackType)}">${EX_ATK_TYPE_ICON[m.attackType] || ''}${esc(m.attackType)}</span>` : ''}
            ${m.profession ? `<span class="badge badge-muted" style="font-size:10px;padding:1px 5px" title="${esc(m.profession)}">${esc(EX_PROF_SHORT[m.profession] || m.profession)}</span>` : ''}
            ${m.belonging && m.belonging !== '所属なし' ? `<span class="badge badge-muted" style="font-size:9.5px;padding:1px 5px" title="所属势力：${esc(m.belonging)}（用于判定「流星学園 / 流星学園附属 / 新星学園 / 守護天使 / 極星学園 / コラプサー / ネビュラ」等阵营拉条与增益）">${esc(m.belonging)}</span>` : ''}
            ${cardAdvBadge}
          </div>
        </div>
        <div class="ex-mcard-meta mono">
          <span class="${timeStopReady ? 'text-green' : ''}">CT:${timeStopReady ? '5(时停)' : m.enchantFastestCt ? `${m.ctMin}(最速)` : `${m.ctMin}~${m.ctMax}`}</span>
          <span title="素体${m.baseExInit} + 装备${m.equipExInit} + 附魔${m.enchantExInit}">EX:${m.baseExInit + m.equipExInit + m.enchantExInit}</span>
          <span title="有效EX上昇 ${mr.effExUp} (素${m.baseExUp}+装${m.equipExUp}${eqBreakTip}+Sis${m.sisterExUp} · 普攻+${mr.normalExGain} / 蓄力+${mr.chargeExGain})">上昇:${m.baseExUp + m.sisterExUp + m.equipExUp}(+${mr.normalExGain})</span>
        </div>
        ${sisBadges}
        ${awakeRow}
        ${counterRow}
        ${m.counterSpec?.kind === 'ink_lv' ? `<div class="ex-mcard-note is-ink" title="按本步目标扩张墨染。LV90 吸收按敌方可吸满 100 EX 估算。">按本步目标扩张墨染 · LV90 按敌方可吸满 100 EX 估算</div>` : ''}
        ${m.counterSpec?.kind === 'renki' ? '<div class="ex-mcard-note is-renki" title="领队合击蓄槽 · 剣舞入场 +30，EX2+ 耗 1 槽。手填为入场后練気。">领队合击蓄槽 · 剣舞入场 +30，EX2+ 耗 1 槽</div>' : ''}
        ${bonusCounterRowHtml}
        <div class="ex-mcard-row ex-mcard-act-row">
          <select class="sel-sm" style="padding:3px 18px 3px 6px;font-size:11.5px;background-position:right 5px center;background-size:10px 10px" data-tl-defact="${i}" title="默认施放动作（同步排轴）">${actOpts}</select>
          <label class="ex-initpos-lbl" title="开局距 ACT 行动线的剩余 CT 格数：&#10;• 留空（自动）= 按下方「起跑」方式（PERFECT/GOOD/OK/NONE）自动计算开局站位&#10;• 填 0 = 开局立刻在 ACT 行动线出手&#10;• 填 1 = 推进 1CT 后出手（填相同数字的角色将在开局合击）"><span>初距CT</span><input type="number" min="0" max="30" placeholder="自动" class="num-xs ex-initpos-inp" data-tl-initpos="${i}" value="${tl.initPositions?.[i] ?? ''}"></label>
        </div>
      </div>`;
    })
    .join('');

  // 2. Unified 2-slot Sister inline strip (formation buffs + active effects + trigger)
  const sisSlots = timeline.sisterProfile?.slots || [null, null];
  const sisEvalRef = damageEval || evalBase;
  const sisPartySlots = sisEvalRef?.partyMeta?.slots || evalBase?.partyMeta?.slots || [];
  const sisBaseMainCount = sisEvalRef?.partyMeta?.sisterBaseMainAttrCount ?? evalBase?.partyMeta?.sisterBaseMainAttrCount;

  const findSisterTeamSkillEval = (sisName) => {
    const autoHit = (sisEvalRef?.autoSisterEffects || []).find((ae) => ae.face === sisName);
    if (autoHit) return autoHit;
    const baseHit = (evalBase?.autoSisterEffects || []).find((ae) => ae.face === sisName);
    if (baseHit) return baseHit;
    return (
      (sisEvalRef?.evaluatedRecords || []).find((ev) => ev.char === 'シスター' && ev.face === sisName && ev.skill === 'チームスキル') ||
      (evalBase?.evaluatedRecords || []).find((ev) => ev.char === 'シスター' && ev.face === sisName && ev.skill === 'チームスキル') ||
      null
    );
  };

  const formatEffectCaliberShort = (ef) => {
    if (!ef) return '';
    if (ef.refKind === 'main_attribute_count') return '×主属';
    if (ef.refKind === 'attribute_count') return '×异属';
    if (ef.refKind === 'rush_count') return '×RUSH';
    if (ef.refKind === 'team_count') return ef.refTags?.length ? `×${ef.refTags.join('/')}数` : '×人数';
    if (ef.caliber && ef.caliber !== '单个' && ef.caliber !== '全体') {
      return `(${String(ef.caliber).replace(/^每数·/, '×')})`;
    }
    return '';
  };

  const formatCondShort = (cond) => {
    if (!cond) return '';
    return String(cond).replace(/@SAME_MAIN(\d+)/g, '同主属≥$1');
  };

  const sisterStripHtml = [0, 1]
    .map((si) => {
      const field = si === 0 ? 'sister1' : 'sister2';
      const curVal = team[field] || '';
      const opts = [
        `<option value="">（未选 Sister ${si + 1}）</option>`,
        ...allSisters.map((s) => `<option value="${esc(s.name)}" ${s.name === curVal ? 'selected' : ''}>${esc(dbIndex.formatSisterLabelCompact ? dbIndex.formatSisterLabelCompact(s.name) : s.name)} [${esc(s.attribute)}]</option>`),
      ].join('');
      const sp = sisSlots[si];
      const sisObj = curVal ? dbIndex.sisterByName.get(curVal) : null;
      const sisFullTitle = sisObj ? `${dbIndex.formatSisterLabel ? dbIndex.formatSisterLabel(sisObj.name) : sisObj.name} [${sisObj.attribute}]` : `未选 Sister ${si + 1}`;
      const sisCSpec = sp ? getSisterCounterSpec(sp.name) : null;
      const rawSisTrig = tl.sisterInitTriggers?.[si];
      const sisTrigAuto = sisCSpec ? (maxInitCounters ? sisCSpec.max : sisCSpec.defaultOff) : 0;
      const sisTrigVal = rawSisTrig !== '' && rawSisTrig != null ? rawSisTrig : '';
      const sisCounterHtml = sisCSpec
        ? `<label class="mono" style="display:inline-flex;align-items:center;gap:2px;font-size:11px;color:var(--gold);flex-shrink:0" title="${esc(sisCSpec.tip)}">${esc(sisCSpec.label)}<input type="number" min="0" max="${sisCSpec.max}" placeholder="${sisTrigAuto}" class="num-xs" style="width:36px;padding:1px 3px;font-size:11px;text-align:center" data-tl-sis-init-trig="${si}" data-max-trig="${sisCSpec.max}" value="${sisTrigVal}">/${sisCSpec.max}</label>`
        : '';

      // Formation (编队) badges: Base ATK% + live/static Team Skill + EX-loop passives
      const teamBadges = [];
      if (sisObj) {
        const baseAtkBadge = formatSisterBaseAtkBadge(sisObj, sisPartySlots, { effectiveMainAttrCount: sisBaseMainCount });
        if (baseAtkBadge) {
          teamBadges.push(`<span class="badge badge-green" style="font-size:10px;padding:1px 6px">${esc(baseAtkBadge)}</span>`);
        }
        const tsSkill = dbIndex.skillByKey.get(`シスター|${sisObj.name}|チームスキル`);
        const evalTs = findSisterTeamSkillEval(sisObj.name);
        if (evalTs?.slots?.length) {
          evalTs.slots.forEach((sl, idx) => {
            const rawEf = tsSkill?.effects?.[idx];
            const condTxt = formatCondShort(sl.conditionUsed || rawEf?.condition || '');
            const multTxt = sl.refUsed !== 1 ? `${sl.value}%×${sl.refUsed}` : '';
            const contribTxt = Number.isInteger(sl.contrib) ? sl.contrib : Math.round(sl.contrib * 100) / 100;
            const prefix = condTxt ? `${condTxt} ` : '';
            const suffix = multTxt ? `(${multTxt})` : '';
            teamBadges.push(
              `<span class="badge ${sl.contrib > 0 ? 'badge-gold' : 'badge-muted'}" style="font-size:10px;padding:1px 6px">${esc(prefix)}${esc(sl.type)}+${contribTxt}%${esc(suffix)}</span>`
            );
          });
        } else if (tsSkill?.effects?.length) {
          for (const ef of tsSkill.effects) {
            const condTxt = formatCondShort(ef.condition || '');
            const calTxt = formatEffectCaliberShort(ef);
            const capTxt = ef.cap > 0 && ef.cap !== ef.value ? `上限${ef.cap}%` : '';
            const meta = [capTxt].filter(Boolean).join(',');
            teamBadges.push(
              `<span class="badge badge-gold" style="font-size:10px;padding:1px 6px">${condTxt ? `${esc(condTxt)} ` : ''}${esc(ef.type)}+${ef.value}%${esc(calTxt)}${meta ? `(${esc(meta)})` : ''}</span>`
            );
          }
        }
        if (sp?.passiveTags?.length) {
          for (const t of sp.passiveTags) {
            teamBadges.push(`<span class="badge badge-purple" style="font-size:10px;padding:1px 6px">${esc(t)}</span>`);
          }
        }
      }

      // Active (主动) badges: EX-loop active mechanics + structured active damage/buff effects
      const activeBadges = [];
      if (sp) {
        for (const t of sp.activeTags || []) {
          activeBadges.push(`<span class="badge badge-blue" style="font-size:10px;padding:1px 6px">${esc(t)}</span>`);
        }
        const actSkill = dbIndex.skillByKey.get(`シスター|${sp.name}|アクティブ`);
        if (actSkill?.effects?.length) {
          // Collapse Raksha-style base + per-trigger stack slot pair cleanly
          const efs = actSkill.effects;
          for (let ei = 0; ei < efs.length; ei++) {
            const ef = efs[ei];
            if (!ef || !ef.type) continue;
            if (ei > 0 && ef.type === efs[ei - 1]?.type && efs[ei - 1]?.cap > efs[ei - 1]?.value && !ef.condition) {
              continue;
            }
            const condTxt = formatCondShort(ef.condition || '');
            const calTxt = formatEffectCaliberShort(ef);
            const nextSame = efs[ei + 1] && efs[ei + 1].type === ef.type && ef.cap > ef.value && !efs[ei + 1].condition ? efs[ei + 1] : null;
            const durCt = ef.durationCt || nextSame?.durationCt || 0;
            const valTxt = nextSame ? `${ef.value}~${ef.cap}%` : `${ef.value}%${calTxt}${ef.cap > 0 && ef.cap !== ef.value && !calTxt ? `~${ef.cap}%` : ef.cap > 0 && calTxt ? `(上限${ef.cap}%)` : ''}`;
            const durTxt = durCt > 0 ? `(${durCt}CT)` : '';
            activeBadges.push(
              `<span class="badge badge-blue" style="font-size:10px;padding:1px 6px">${condTxt ? `${esc(condTxt)} ` : ''}${esc(ef.type)}+${esc(valTxt)}${esc(durTxt)}</span>`
            );
          }
        }
        if (activeBadges.length === 0) {
          activeBadges.push(`<span class="badge badge-muted" style="font-size:10px;padding:1px 6px">辅助/特殊效果</span>`);
        }
      }

      const trigTxt = (sisObj?.triggerZh || sp?.triggerLabel || sisObj?.trigger || '').replace(/;&br/g, ' / ').trim();
      const trigRaw = (sisObj?.trigger || '').replace(/;&br/g, ' / ').trim();

      const gaugeShort = sp?.chargeSpeed.raw || '';
      return `<div class="ex-sis-pill">
        <div class="ex-sis-head">
          <div class="ex-sis-select-wrap">
            <span class="ex-sis-slot-tag">S${si + 1}</span>
            <select class="sel-sm" style="padding:2.5px 20px 2.5px 6px;font-size:11.5px" data-team-sister="${field}" title="${esc(sisFullTitle)}">${opts}</select>
            ${renderSisterPickerButton(field)}
          </div>
          <div class="ex-sis-meta-right">
            ${sisCounterHtml}
            ${sp ? `<span class="ex-sis-gauge-pill" title="${sp.chargeSpeed.estimated ? '估算' : '实测'}槽上限 ${sp.chargeSpeed.maxGauge}（${esc(sp.chargeSpeed.raw)}）：普攻+15.5 / EX+15.5 / 合击+4.5">槽${sp.chargeSpeed.maxGauge}${gaugeShort ? `·${esc(gaugeShort)}` : ''}</span>` : ''}
          </div>
        </div>
        ${
          sp && sisObj
            ? `<div class="ex-sis-body">
                <div class="ex-sis-row" title="编队效果：&#10;${esc(sisObj.passiveZh || sisObj.passiveText || '无')}&#10;原文：${esc(sisObj.passiveText || '无')}">
                  <span class="ex-sis-row-lbl is-team">编队</span>
                  <div class="sister-tags">${teamBadges.length ? teamBadges.join('') : '<span class="badge badge-muted" style="font-size:10px;padding:1px 6px">无数值编队加成</span>'}</div>
                </div>
                <div class="ex-sis-row" title="主动效果（${esc(trigTxt || '手动')}）：&#10;${esc(sisObj.activeZh || sisObj.activeText || '无')}&#10;原文：${esc(sisObj.activeText || '无')}">
                  <span class="ex-sis-row-lbl is-active">主动</span>
                  <div class="sister-tags">${activeBadges.join('')}</div>
                </div>
                <div class="ex-sis-trigger" title="触发条件：${esc(trigTxt || '手动触发')}${trigRaw && trigRaw !== trigTxt ? `&#10;原文：${esc(trigRaw)}` : ''}">
                  <span>⚡</span>
                  <span class="ex-sis-trigger-txt">触发: ${esc(trigTxt || '手动触发')}</span>
                </div>
              </div>`
            : `<div class="ex-sis-empty">未编入 Sister · 选择后自动联动编队基础 ATK%、チームスキル与主动充能</div>`
        }
      </div>`;
    })
    .join('');

  let mainBodyHtml = '';

  if (subTab === 'timeline') {
    const sum = timeline.summary;
    const enemies = resolveEnemyTargets(state.damage);
    const hasInk = members.some((m) => m.valid && m.counterSpec?.kind === 'ink_lv');
    const inkPickerOpen = hasInk && ctx.inkPickerOpen === true;
    const raidPlan = state.raid?.linkExLoop && evalBase?.partyMeta ? resolveRaidTimelinePlan(dbIndex, evalBase, timeline, state.raid) : null;
    const raidStepMarkers = raidPlan?.stepMarkers || null;
    const stepRows = timeline.steps
      .map((st) => {
        const ovr = tl.stepOverrides?.[st.step] || {};
        const raidMark = raidStepMarkers ? raidStepMarkers.get(st.step) || null : null;
        const leaderOpts = st.arrived
          .map((si) => `<option value="${si}" ${si === st.leaderIdx ? 'selected' : ''}>${CIRCLED_NUMS[si]}${esc(members[si]?.char || '')}</option>`)
          .join('');

        // Index actions & pull events by slotIdx for fixed 5-column Excel matrix rendering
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

        const charColsHtml = [0, 1, 2, 3, 4]
          .map((si) => {
            const m = members[si];
            if (!m || !m.valid) return `<td class="ex-cell-wait">-</td>`;

            const a = actBySlot.get(si);
            if (a) {
              const opts = getActionOptions(m)
                .map((op) => `<option value="${esc(op)}" ${op === a.planned ? 'selected' : ''}>${esc(op)}</option>`)
                .join('');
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
              const isReAdv = reAdventSet.has(si);
              const actKindCls = downgraded || hasFail
                ? 'act-down'
                : isUnisonWaitAct
                ? 'act-unison'
                : a.executed.startsWith('EX2')
                ? 'act-ex2'
                : a.executed.startsWith('EX1')
                ? 'act-ex1'
                : a.executed === '蓄力'
                ? 'act-charge'
                : '';

              const wtNums = (a.unisonWaitTargets || []).map((ti) => CIRCLED_NUMS[ti]).join('');
              const wtNames = (a.unisonWaitTargets || []).map((ti) => `${CIRCLED_NUMS[ti]}${members[ti]?.char || ''}`).join('、');
              const tipParts = [`${m.char} · ${a.executed}`];
              if (isUnisonWaitAct) {
                tipParts.push(
                  a.wasUnisonPicker
                    ? '🤝 选择 Unison 指令：留在 ACT 条 (0CT) 等待后方队友合流（不消耗/不回复 EX 与 RUSH，保留蓄力）'
                    : '🤝 同拍队友选择 Unison：全组留在 ACT 条 (0CT) 等待后方队友合流'
                );
                if (wtNames) tipParts.push(`等待合流目标: ${wtNames}（${a.unisonWaitTargetCt}CT 后到达）`);
              } else if (isUnisonBlocked) {
                tipParts.push('⚠️ 全员已在 ACT 条 (0CT)，无后方队友可等待合流，已自动改为普攻');
              }
              if (notAwakeFallback) tipParts.push('未处于觉醒状态，自动按基础技能施放');
              if (a.failReason) tipParts.push(`⚠️ ${a.failReason}`);
              if (!isUnisonWaitAct && timeline.raidAdvRushInfo?.enabled && !timeline.raidAdvRushInfo.memberIsAdv[si]) {
                const shieldOnlyNote = memberIsShieldAdvList[si] ? '，副/神仅计削盾' : '';
                tipParts.push(`总力战非有利(攻击+0RUSH${shieldOnlyNote})`);
              }
              if (!isUnisonWaitAct && a.exBeforeAction != null) tipParts.push(`选技时EX=${a.exBeforeAction}`);
              if (a.gain > 0) {
                const atkLabel = a.executed === '蓄力' ? '蓄力' : a.attackedWithSuperCharge ? '⚡超蓄普攻' : a.attackedWithCharge ? '⚡蓄力普攻' : '普攻';
                tipParts.push(`${atkLabel}+${a.gain}(后EX=${a.exAfterNormal})`);
              }
              if (a.chargeGrantedTo?.length) {
                tipParts.push(`⚡赋予チャージ: ${a.chargeGrantedTo.join('、')}`);
              }
              const skGainTag = a.skGain
                ? `技回+${a.skGain}${a.skGainNotes?.length ? `(${a.skGainNotes.join('+')})` : ''}`
                : '';
              if (a.spent > 0) {
                const costTxt = a.costDetail ? a.costDetail.summary : `扣费-${a.spent}`;
                if (a.skGain > 0 && a.exAfterCost != null) {
                  tipParts.push(`${costTxt}(扣后EX=${a.exAfterCost}) → ${skGainTag}(后EX=${a.exAfterAction})`);
                } else {
                  tipParts.push(`${costTxt}${skGainTag ? ` ${skGainTag}` : ''}(后EX=${a.exAfterAction})`);
                }
              } else if (a.skGain > 0) {
                tipParts.push(`${skGainTag}(后EX=${a.exAfterAction})`);
              }
              const fmtPct = (v) => {
                const r = Math.round(v * 10) / 10;
                return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
              };
              const fmtRawMap = (dist) => {
                if (!dist || dist.length <= 1) return '';
                return dist
                  .map((e) => {
                    const rcs = e.rawCts || [];
                    const rTxt = rcs.length > 1 ? `CT${rcs[0]}~${rcs[rcs.length - 1]}` : rcs.length === 1 ? `CT${rcs[0]}` : '';
                    return `${rTxt ? `${rTxt}→` : ''}${e.ct}(${fmtPct(e.prob * 100)})`;
                  })
                  .join(' / ');
              };
              if (!isUnisonWaitAct) {
                if (a.isManualReturnCt) {
                  const natRange = a.returnCtMin < a.returnCtMax ? `${a.returnCtMin}~${a.returnCtMax}CT` : `${a.autoReturnCt}CT`;
                  tipParts.push(`✏️手改退${a.returnCt}CT（自然${natRange}${a.manualRollProb != null ? `，抽到≤${a.returnCt}CT概率 ${fmtPct(a.manualRollProb * 100)}` : ''}）`);
                } else {
                  const rngTxt = a.returnCtMin < a.returnCtMax ? `（随机范围 ${a.returnCtMin}~${a.returnCtMax}CT）` : '';
                  tipParts.push(`退${a.returnCt}CT${a.returnNote ? `(${a.returnNote})` : ''}${rngTxt}`);
                }
              }
              const rawMapTxt = fmtRawMap(a.returnCtDist);
              if (rawMapTxt) tipParts.push(`🎲抽选分布: ${rawMapTxt}`);
              if (a.nextPullBack && (a.nextPullBack.isUncertain || a.isManualReturnCt)) {
                tipParts.push(`🎯第#${a.nextPullBack.atStep}步拉回1CT概率: ${fmtPct(a.nextPullBack.pct)}`);
              }
              if (a.pulledAfterReturn) {
                tipParts.push(`✨${a.pulledAfterReturn.by}拉齐 ${a.pulledAfterReturn.from}→${a.pulledAfterReturn.to}CT`);
              }
              if (a.hasOnEnemyStun) {
                tipParts.push(
                  a.didStunBreak
                    ? '⚡本步触发击晕（生效：自退1CT/吸EX/天啓+1；点击「晕」可关闭）'
                    : '未触发击晕（不触发自退1CT与吸EX；点击「未晕」可单步开启）'
                );
              }
              if (a.usesStunnedCostReduce && a.stunnedEnemiesUsed != null) {
                tipParts.push(`已晕敌数取值: ${a.stunnedEnemiesUsed}/${raidEnemiesNow} 体`);
              }
              if (a.notesEvents?.length) tipParts.push(`拉条: ${a.notesEvents.map((e) => `${e.to} ${e.from}→${e.after}`).join('、')}`);
              const uAfter = st.uniqueStateAfter?.[si];
              if (uAfter) {
                const uLimStr =
                  uAfter.maxExits > 0
                    ? uAfter.vanished
                      ? `已消滅(${uAfter.exits}/${uAfter.maxExits})`
                      : `已退${uAfter.exits}/${uAfter.maxExits}`
                    : uAfter.bonusMaxProcs > 0
                    ? `限次特效${uAfter.bonusProcs}/${uAfter.bonusMaxProcs}`
                    : '';
                tipParts.push(
                  `${uAfter.name}: ${uAfter.vanished ? '已消滅' : uAfter.active ? `✨觉醒中(${uAfter.gauge}/${uAfter.max})` : `${uAfter.gauge}/${uAfter.max}`}${uLimStr ? ` · ${uLimStr}` : ''}`
                );
              }
              if (isReAdv) tipParts.push('⚡再臨瞬移合流');

              const stunToggleHtml =
                a.hasOnEnemyStun && !downgraded && !hasFail
                  ? a.didStunBreak
                    ? `<button type="button" class="ex-cell-tag ex-stun-btn badge-amber" data-tl-stun="${st.step}" data-slot="${si}" title="本步已触发击晕（生效退${a.returnCt}CT/吸EX）；点击取消本步破晕">${a.returnNote ? `晕·退${a.returnCt}` : '破晕'}</button>`
                    : `<button type="button" class="ex-cell-tag ex-stun-btn badge-muted" data-tl-stun="${st.step}" data-slot="${si}" title="本步未触发击晕（不触发自退1CT与吸EX）；点击切换为本步破晕">未晕</button>`
                  : '';

              const badgeHtml =
                isUnisonWaitAct
                  ? !a.wasUnisonPicker
                    ? `<span class="ex-cell-tag badge-cyan" title="同拍队友选择了 Unison，全组留在 0CT 等待 ${esc(wtNames || '后方队友')} 合流">随待</span>`
                    : wtNums
                    ? `<span class="ex-cell-tag badge-cyan" title="留在 0CT 等待 ${esc(wtNames)}（${a.unisonWaitTargetCt}CT 后合流）">等${wtNums}·${a.unisonWaitTargetCt}CT</span>`
                    : `<span class="ex-cell-tag badge-cyan" title="留在 0CT 等待后方队友合流">合流</span>`
                  : isUnisonBlocked
                  ? `<span class="ex-cell-tag badge-amber" title="全员已在 ACT 条 (0CT)，无后方队友可等待合流，已自动改为普攻">满位改普</span>`
                  : a.cooldownRem > 0
                  ? `<span class="ex-cell-tag badge-red" title="技能冷却中（余${a.cooldownRem}CT，T≥${a.cooldownUntil}CT可用），已强制改为${esc(a.executed)}">冷${a.cooldownRem}</span>`
                  : a.exShortfallBlocked
                  ? `<span class="ex-cell-tag badge-red" title="${esc(a.failReason)}（已保留计划EX缺口，实际不计入技能伤害/次数）">缺</span>`
                  : downgraded
                  ? `<span class="ex-cell-tag badge-red" title="EX不足无法选技，自动改为${esc(a.executed)}">降</span>`
                  : hasFail
                  ? `<span class="ex-cell-tag badge-red" title="${esc(a.failReason)}">缺</span>`
                : notAwakeFallback
                ? `<span class="ex-cell-tag badge-amber" title="未觉醒无法施放${esc(a.planned)}，实际施放${esc(a.executed)}">实${esc(a.executed)}</span>`
                : upgraded
                ? `<span class="ex-cell-tag badge-gold" title="觉醒自动强化为${esc(a.executed)}">${a.executed.startsWith('EX2+') ? '2+' : '1+'}</span>`
                : isReAdv
                ? `<span class="ex-cell-tag badge-green" title="再臨瞬移再动">再</span>`
                : !showStepCt && a.returnNote && !stunToggleHtml
                ? `<span class="ex-cell-tag badge-blue" title="${esc(a.returnNote)}">退${a.returnCt}</span>`
                : '';

              const isRandRet = !a.isManualReturnCt && a.returnCtMin < a.returnCtMax;
              const ctInpCls = a.isManualReturnCt
                ? 'is-manual'
                : a.returnNote
                ? 'is-special'
                : isRandRet
                ? 'is-rand'
                : '';
              const ctTipLines = [
                a.isManualReturnCt
                  ? `手改单步返回 ${a.returnCt}CT（自然 ${a.returnCtMin < a.returnCtMax ? `${a.returnCtMin}~${a.returnCtMax}` : a.autoReturnCt}CT；清空恢复自动）`
                  : `返回 ${a.returnCt}CT${a.returnNote ? `(${a.returnNote})` : ''}${isRandRet ? ` · 随机范围 ${a.returnCtMin}~${a.returnCtMax}CT` : ''}（点击可改单步CT）`,
              ];
              if (rawMapTxt) ctTipLines.push(`抽选分布: ${rawMapTxt}`);
              if (a.isManualReturnCt && a.manualRollProb != null) {
                ctTipLines.push(`自然抽到≤${a.returnCt}CT概率: ${fmtPct(a.manualRollProb * 100)}`);
              }
              if (a.nextPullBack && (a.nextPullBack.isUncertain || a.isManualReturnCt)) {
                ctTipLines.push(`第#${a.nextPullBack.atStep}步拉回1CT概率: ${fmtPct(a.nextPullBack.pct)}`);
              }
              const retCtInpHtml =
                showStepCt && !isUnisonWaitAct
                  ? `<input type="number" min="1" max="30" class="ex-ct-inp ${ctInpCls}" data-tl-retct="${st.step}" data-slot="${si}" value="${a.isManualReturnCt ? a.returnCt : ''}" placeholder="${a.returnCt}" title="${esc(ctTipLines.join('\n'))}">`
                  : '';

              const chargeBadgeHtml =
                a.wasSuperCharged
                  ? `<span class="ex-cell-tag badge-gold" title="スーパーチャージ生效（ATK+200%${a.attackedWithSuperCharge ? '、普攻EX+25%' : ''}）">超蓄</span>`
                  : a.attackedWithCharge
                  ? `<span class="ex-cell-tag badge-amber" title="チャージ状態普攻（EX+25%、ATK+50%）">蓄</span>`
                  : '';

              const subReturnTxt = isUnisonWaitAct
                ? `留0CT${wtNums ? ` · 等${wtNums}(${a.unisonWaitTargetCt}CT)` : ' · 合流等待'}`
                : a.pulledAfterReturn
                ? `退${a.returnCt}→${a.pulledAfterReturn.to}`
                : isRandRet
                ? `退${a.returnCt}(${a.returnCtMin}~${a.returnCtMax})`
                : `退${a.returnCt}`;
              const stunCntTagHtml =
                a.usesStunnedCostReduce && a.stunnedEnemiesUsed != null
                  ? ` · 晕${a.stunnedEnemiesUsed}敌`
                  : '';
              const subHtml = showDetails
                ? isUnisonWaitAct
                  ? `<div class="ex-cell-sub">${subReturnTxt}</div>`
                  : `<div class="ex-cell-sub">${a.spent ? `-${a.spent}` : ''}${a.gain + a.skGain ? ` +${a.gain + a.skGain}` : ''} · ${subReturnTxt}${stunCntTagHtml}</div>`
                : '';

              return `<td class="ex-cell-act ${actKindCls}" title="${esc(tipParts.join(' | '))}">
                <div class="ex-cell-sel-wrap">
                  <select class="ex-cell-sel" data-tl-step="${st.step}" data-slot="${si}">${opts}</select>
                  ${chargeBadgeHtml}${badgeHtml}${stunToggleHtml}${retCtInpHtml}
                </div>
                ${subHtml}
                ${a.targetEnemy && a.targetEnemy !== st.targetEnemy ? `<div class="ex-cell-sub">本槽敌${a.targetEnemy}</div>` : ''}
              </td>`;
            }

            // Waiting on track (not acting this step)
            const pAfter = st.posAfter[si];
            const pullInfo = pullBySlot.get(si);
            const chgAfter = st.chargedAfter?.[si] || '';
            const chgUses = st.chargeUsesAfter?.[si] || 0;
            const cls = pAfter === 1 ? 'next-up' : pullInfo ? 'pulled' : '';
            const uAfter = st.uniqueStateAfter?.[si];
            const uLimWaitStr =
              uAfter && uAfter.maxExits > 0
                ? uAfter.vanished
                  ? `已消滅(${uAfter.exits}/${uAfter.maxExits})`
                  : `已退${uAfter.exits}/${uAfter.maxExits}`
                : uAfter && uAfter.bonusMaxProcs > 0
                ? `限次特效${uAfter.bonusProcs}/${uAfter.bonusMaxProcs}`
                : '';
            const uTip = uAfter
              ? ` | ${uAfter.name}: ${uAfter.vanished ? '已消滅' : uAfter.active ? `✨觉醒中(${uAfter.gauge}/${uAfter.max})` : `${uAfter.gauge}/${uAfter.max}`}${uLimWaitStr ? ` · ${uLimWaitStr}` : ''}`
              : '';
            const chgTip = chgAfter
              ? chgAfter === 'super'
                ? ` | ⚡スーパーチャージ持有中（余${chgUses}动：下次普攻EX+25%、ATK+200%）`
                : ` | ⚡チャージ状態持有中（下次普攻EX+25%、ATK+50%）`
              : '';
            const pBefore = st.posBefore?.[si];
            const pb = st.pullBackProbs?.[si] || null;
            const fmtWaitPct = (v) => {
              const r = Math.round(v * 10) / 10;
              return `${Number.isInteger(r) ? r : r.toFixed(1)}%`;
            };
            let probTip = '';
            let probBadgeHtml = '';
            if (showStepCt && pb && (pb.isUncertain || pb.isManualSource)) {
              const distTxt = (pb.distEntries || []).map((e) => `${e.pos}CT(${fmtWaitPct(e.prob * 100)})`).join(' / ');
              const srcTxt = pb.sourceStep > 0
                ? `#${pb.sourceStep}自然返回${pb.naturalMin < pb.naturalMax ? `${pb.naturalMin}~${pb.naturalMax}` : pb.naturalMin}CT${pb.isManualSource ? `(手改${pb.manualCt}CT)` : ''}`
                : `开局随机${pb.naturalMin}~${pb.naturalMax}CT`;
              probTip = ` | 🎲拉回1CT概率: ${fmtWaitPct(pb.pct)} (${srcTxt}) · 步末落点分布: ${distTxt}`;
              if (pb.showBadge) {
                const pCls = pb.probTo1 >= 0.9999 ? 'prob-100' : pb.probTo1 >= 0.7 ? 'prob-high' : pb.probTo1 >= 0.4 ? 'prob-mid' : 'prob-low';
                probBadgeHtml = `<span class="ex-prob-tag ${pCls}">${fmtWaitPct(pb.pct)}</span>`;
              }
            }
            const tip =
              (pullInfo
                ? `${m.char}: 步前 ${pBefore ?? pullInfo.from}CT → 被 ${pullInfo.by} 拉条 ${pullInfo.from}→${pAfter}CT`
                : `${m.char}: 步前 ${pBefore ?? pAfter}CT → 步末位于 ${pAfter}CT`) +
              probTip +
              chgTip +
              uTip;
            const txt = showDetails && pullInfo ? `${pullInfo.from}→${pAfter}` : `${pAfter}`;
            const chgMark = chgAfter
              ? `<span style="font-size:10px;color:${chgAfter === 'super' ? '#f59e0b' : '#eab308'};margin-left:2px" title="${chgAfter === 'super' ? 'スーパーチャージ' : 'チャージ状態'}">⚡</span>`
              : '';
            return `<td class="ex-cell-wait ${cls}" title="${esc(tip)}">${txt}${probBadgeHtml}${chgMark}</td>`;
          })
          .join('');

        const sisModeNow = tl.sisterActiveMode || 'auto';
        const sisCtrlHtml = [0, 1]
          .map((si) => {
            const sp = sisSlots[si];
            if (!sp) return '';
            const key = si === 0 ? 'sister1Trigger' : 'sister2Trigger';
            const curPol = ovr[key] || 'auto';
            const gInfo = st.sisterGaugeInfo?.[si];
            const fired = st.sisterEvents?.some((e) => e.slotIndex === si);
            const evTxt = (st.sisterEvents || []).find((e) => e.slotIndex === si)?.text || '';
            const gTxt = fired ? (gInfo && gInfo.pct > 0 ? `⚡${gInfo.pct}%` : '⚡') : gInfo ? `${gInfo.pct}%` : '0%';
            const autoOptLabel = sisModeNow === 'manual' ? '手' : sisModeNow === 'off' ? '关' : '自';
            let unfireHint = '';
            if (!fired && gInfo?.isFull) {
              if (curPol === 'off') unfireHint = ' ｜ 本步已设禁';
              else if (sisModeNow === 'manual') unfireHint = ' ｜ 顶栏Sister模式为「仅手动」（可切换「自动充能」或单步改「发」）';
              else if (sisModeNow === 'off') unfireHint = ' ｜ 顶栏Sister模式已「关闭」';
              else {
                const sisRawObj = dbIndex.sisterByName.get(sp.name);
                const tZh = sisRawObj?.triggerZh || sp.triggerLabel || sp.triggerText || '';
                const kindHint =
                  sp.triggerKind === 'ex2_used'
                    ? '本步无人实际施放EX2/EX2+'
                    : sp.triggerKind === 'ex_cross_300_down'
                    ? '本步EX未从≥300降至≤299'
                    : sp.triggerKind === 'ex_cross_300_up'
                    ? '本步EX未从≤299升至≥300'
                    : sp.triggerKind === 'manual_only'
                    ? '受击/敌方触发类需手动选「发」'
                    : '本步未满足触发条件';
                unfireHint = ` ｜ 满槽未触发：${kindHint}${tZh ? `（条件：${tZh}）` : ''}`;
              }
            }
            return `<span class="ex-sis-mini ${fired ? 'fired' : ''}" title="S${si + 1} ${esc(sp.name)}${fired ? ` 触发: ${esc(evTxt)}${gInfo ? ` ｜ 触发后同CT续充 ${gInfo.val}/${gInfo.max} (${gInfo.pct}%)` : ''}` : gInfo ? ` 槽 ${gInfo.val}/${gInfo.max}${unfireHint}` : ''}">
              S${si + 1}${gTxt}
              <select data-tl-sistrig="${st.step}" data-sis-idx="${si}">
                <option value="auto" ${curPol === 'auto' ? 'selected' : ''}>${autoOptLabel}</option>
                <option value="on" ${curPol === 'on' ? 'selected' : ''}>发</option>
                <option value="off" ${curPol === 'off' ? 'selected' : ''}>禁</option>
              </select>
            </span>`;
          })
          .filter(Boolean)
          .join('');

        // Compact important event badges (keep normal rows 1-line clean; show full log only in details mode or hover)
        const sisEvList = st.sisterEvents || [];
        const awakeEvList = st.awakeEvents || [];
        const shortWarn = (st.warnings || []).filter((w) => !w.includes('溢出'));
        const statusTags = [];
        if (st.extraStates?.renki != null) {
          const before = st.actions.find((a) => a.renkiAtCast != null)?.renkiAtCast;
          const after = st.extraStates.renki;
          statusTags.push(`<span class="badge badge-gold" style="font-size:10px;padding:0 4px" title="施放前 → 步末練気。EX2+ 按施放前練気 × 60%">気${before != null && before !== after ? before + '→' : ''}${after}</span>`);
        }
        if (hasInk) {
          const inkAfterZone = st.awakeSnapshot?.inkZone || null;
          const inkBefore = (st.actions || []).find((a) => a.inkLvAtCast != null)?.inkLvAtCast;
          const prevInkLv = st.step > 1 ? (timeline.steps[st.step - 2]?.awakeSnapshot?.inkZone?.lv ?? 0) : 0;
          const inkAfter = inkAfterZone?.lv ?? 0;
          const inkMiles = [];
          if (inkAfter >= 30) inkMiles.push('LV30加攻+300%');
          if (inkAfter >= 60) inkMiles.push('LV60强化');
          if (inkAfter >= 90) inkMiles.push('LV90吸EX');
          if (inkAfter >= 100) inkMiles.push('全覆盖·晕伤+30%');
          const inkChanged = inkBefore != null && inkBefore !== inkAfter;
          const inkTip = inkAfterZone
            ? `墨染 LV${inkChanged ? `${inkBefore}→` : ''}${inkAfter}（余 ${inkAfterZone.remainingCt}CT · 五路起点 ${inkAfterZone.fronts.join('/')}）${inkMiles.length ? ` · ${inkMiles.join(' / ')}` : ''}`
            : prevInkLv > 0
            ? `墨染已消退（上步 LV${prevInkLv} → 本步未展开）`
            : '墨染未展开';
          statusTags.push(
            `<span class="badge ${inkAfterZone ? 'badge-purple' : 'badge-muted'}" style="font-size:10px;padding:0 4px" data-tl-ink-badge="${st.step}" title="${esc(inkTip)}">墨${inkChanged ? `${inkBefore}→` : ''}${inkAfter}</span>`
          );
        }
        if (st.starMark) statusTags.push(`<span class="badge badge-gold" style="font-size:10px;padding:0 4px" title="元素の星紋 LV${st.starMark.lv}（刻印${st.starMark.seals}/5，余${st.starMark.remainingCt}CT）${st.starMark.lv >= 4 ? ' · 已解锁ルヴィネ EX2/2+ 吸EX' : ' · 需LV4解锁吸EX'}">⭐LV${st.starMark.lv}</span>`);
        if ((tl.fohActive === false || (st.partyHpPctAfter != null && st.partyHpPctAfter < 300)) && st.partyHpPctAfter != null) {
          const hp = st.partyHpPctAfter;
          const hpCls = hp >= 300 ? 'badge-green' : hp > 100 ? 'badge-blue' : 'badge-muted';
          statusTags.push(`<span class="badge ${hpCls}" style="font-size:10px;padding:0 4px" title="实时全队 HP 比例：${hp}%${hp >= 300 ? '（已达フルオーバーヒール 300%，触发全部300%HP拉条/减耗）' : hp > 100 ? '（オーバーヒール 100%超，未满300%）' : '（普通HP 100%，未触发OH/FOH）'}">${hp >= 300 ? 'FOH' : hp > 100 ? `OH${hp}%` : 'HP100%'}</span>`);
        }
        if (st.extraStates?.healDriveRemainingCt > 0) {
          const hdTxt = st.extraStates.healDriveRemainingCt >= 900 ? 'HD∞' : `HD${st.extraStates.healDriveRemainingCt}`;
          statusTags.push(`<span class="badge badge-green" style="font-size:10px;padding:0 4px" title="ヒールドライブ生效中（${st.extraStates.healDriveRemainingCt >= 900 ? '常驻' : `余${st.extraStates.healDriveRemainingCt}CT`}）：ヒール角色施放回复EX额外 +10 EX">💚${hdTxt}</span>`);
        }
        if (st.extraStates?.enlightenmentLv > 0) statusTags.push(`<span class="badge badge-gold" style="font-size:10px;padding:0 4px" title="メルエル《極光》 天啓LV${st.extraStates.enlightenmentLv}（晕伤+${st.extraStates.enlightenmentLv * 5}%）">啓${st.extraStates.enlightenmentLv}</span>`);
        if (st.extraStates?.sashaMochi != null) statusTags.push(`<span class="badge badge-gold" style="font-size:10px;padding:0 4px" title="サーシャ 新春晴餅 ${st.extraStates.sashaMochi}/10（EX段数+${st.extraStates.sashaMochi}）">餅${st.extraStates.sashaMochi}</span>`);
        if (st.extraStates?.burstLv != null) statusTags.push(`<span class="badge badge-red" style="font-size:10px;padding:0 4px" title="ネーゼマイン《悪戯》 爆裂LV${st.extraStates.burstLv}/10（EX2易伤+${st.extraStates.burstLv * 5}%${st.extraStates.burstLv >= 5 ? '，已解锁EX1/EX2+强化' : ''}）">爆${st.extraStates.burstLv}</span>`);
        if (st.extraStates?.bellLv != null) statusTags.push(`<span class="badge badge-gold" style="font-size:10px;padding:0 4px" title="ヴィーナス 祝祭のフィクサー 聖鐘LV${st.extraStates.bellLv}/15（${st.extraStates.bellLv >= 15 ? '已满LV15：EX2+ 4200% / 全队ATK+375% / 易伤+40% / EX减耗30' : st.extraStates.bellLv >= 12 ? 'LV12+：全队ATK+375% / 易伤+40% / 自EX减耗30' : st.extraStates.bellLv >= 9 ? 'LV9+：全队ATK+375% / 易伤+40%' : st.extraStates.bellLv >= 5 ? 'LV5+：全队ATK+375% / 易伤+20%' : st.extraStates.bellLv >= 1 ? 'LV1+：全队ATK+375%' : '未达LV1'}）">鐘${st.extraStates.bellLv}</span>`);
        const presentTriggerEvs = awakeEvList.filter((e) => e.kind === 'festive_present_trigger' || e.stateName === '祝祭礼物');
        if (presentTriggerEvs.length > 0) {
          const tip = presentTriggerEvs.map((e) => e.text).join('\n');
          statusTags.push(`<span class="badge badge-purple" style="font-size:10px;padding:0 4px;cursor:help" title="本步触发 ${presentTriggerEvs.length} 个祝祭礼物：\n${esc(tip)}">礼×${presentTriggerEvs.length}</span>`);
        }
        if (st.extraStates?.reincarnationLv > 0) statusTags.push(`<span class="badge badge-blue" style="font-size:10px;padding:0 4px" title="ラクシャ 輪廻LV${st.extraStates.reincarnationLv}/3">輪${st.extraStates.reincarnationLv}</span>`);
        if (st.extraStates?.delusionLv > 0) statusTags.push(`<span class="badge badge-blue" style="font-size:10px;padding:0 4px" title="イクシリオン《色欲》 妄想LV${st.extraStates.delusionLv}/7">妄${st.extraStates.delusionLv}</span>`);
        if (st.extraStates?.cravingLv > 0) statusTags.push(`<span class="badge badge-blue" style="font-size:10px;padding:0 4px" title="カティア《強欲》 渇望LV${st.extraStates.cravingLv}/7">渇${st.extraStates.cravingLv}</span>`);
        if (st.extraStates?.glory) statusTags.push(`<span class="badge badge-gold" style="font-size:10px;padding:0 4px" title="クラウディア 威光LV${st.extraStates.glory.lv}（值${st.extraStates.glory.val}，余${st.extraStates.glory.remainingCt}CT）">威${st.extraStates.glory.lv}</span>`);
        if (st.extraStates?.suppression) statusTags.push(`<span class="badge badge-blue" style="font-size:10px;padding:0 4px" title="聖沙 制圧LV${st.extraStates.suppression.lv}（余${st.extraStates.suppression.remainingCt}CT）">制${st.extraStates.suppression.lv}</span>`);
        if (st.extraStates?.collapse) statusTags.push(`<span class="badge badge-blue" style="font-size:10px;padding:0 4px" title="レイラ 崩壊LV${st.extraStates.collapse.lv}（值${st.extraStates.collapse.val}，余${st.extraStates.collapse.remainingCt}CT）">崩${st.extraStates.collapse.lv}</span>`);
        if (st.extraStates?.flameZone) statusTags.push(`<span class="badge badge-red" style="font-size:10px;padding:0 4px" title="煌嶺 焔界展开中（余${st.extraStates.flameZone.remainingCt}CT）">焔界</span>`);
        if (st.extraStates?.overRush) statusTags.push(`<span class="badge badge-green" style="font-size:10px;padding:0 4px" title="リィベル オーバーラッシュ生效中（余${st.extraStates.overRush.remainingCt}CT）">超R</span>`);
        const srMap = st.extraStates?.starResonanceByAttr || {};
        const srActiveEntries = Object.entries(srMap).filter(([, info]) => (info?.left || 0) > 0);
        if (srActiveEntries.length > 0) {
          for (const [attr, info] of srActiveEntries) {
            statusTags.push(
              `<span class="badge badge-cyan" style="font-size:10px;padding:0 4px" title="${esc(info.char || '')} 星力共鳴[${esc(attr)}]生效中（本轮余${info.left}发返耗7%EX，本战已触发${info.procs}/${info.maxProcs || 2}回；退出${esc(info.stateName || '覚醒状態')}时失效）">${esc(attr)}共鳴×${info.left}</span>`
            );
          }
        } else if (st.extraStates?.starResonanceLeft > 0) {
          statusTags.push(`<span class="badge badge-cyan" style="font-size:10px;padding:0 4px" title="星力共鳴生效中（本轮余${st.extraStates.starResonanceLeft}发返耗7%EX，本战已触发${st.extraStates.starResonanceProcs}/${st.extraStates.starResonanceMaxProcs || 2}回）">共鳴×${st.extraStates.starResonanceLeft}</span>`);
        }
        (st.uniqueStateAfter || []).forEach((ua, idx) => {
          const unit = members[idx];
          const seisha = unit?.char === '聖沙' && unit.face === 'サマーエクラエル';
          if (ua && (seisha || isAbyssMember(unit))) {
            const pre = timeline.steps[st.step - 2]?.uniqueStateAfter?.[idx]?.gauge;
            statusTags.push(`<span class="badge ${ua.active ? 'badge-green' : 'badge-blue'}" style="font-size:10.5px;padding:0 4px" title="步末觉醒槽 ${ua.gauge}/${ua.max}">${seisha ? '圣' : '麦'} ${pre == null ? '' : pre + '→'}${ua.gauge}</span>`);
          }
          if (ua?.vanished) {
            statusTags.push(`<span class="badge badge-red" style="font-size:10px;padding:0 4px" title="${esc(members[idx]?.char || '')}「${esc(ua.name)}」已达上限(${ua.exits}/${ua.maxExits}次)，固有槽已消滅">${esc((members[idx]?.char || '').slice(0, 2))}槽滅</span>`);
          }
        });
        (st.reAdventCharges || []).forEach((cnt, idx) => {
          if (cnt > 0) statusTags.push(`<span class="badge badge-green" style="font-size:10px;padding:0 4px" title="${esc(members[idx]?.char || '')} 再臨剩余${cnt}次">再×${cnt}</span>`);
        });
        const stepOvr = tl.stepOverrides?.[st.step] || {};
        const stepStunOvr =
          stepOvr.stunnedEnemies !== undefined && stepOvr.stunnedEnemies !== '' && stepOvr.stunnedEnemies !== null
            ? Math.max(0, Math.min(raidEnemiesNow, Math.floor(Number(stepOvr.stunnedEnemies) || 0)))
            : '';
        const hasStepStunSkill = (st.actions || []).some((a) => a.usesStunnedCostReduce);
        if (hasStepStunSkill || stepStunOvr !== '') {
          const stOpts = [
            `<option value="" ${stepStunOvr === '' ? 'selected' : ''}>晕${globalStunnedNow}(全局)</option>`,
            ...Array.from({ length: raidEnemiesNow + 1 }, (_, n) => `<option value="${n}" ${stepStunOvr === n ? 'selected' : ''}>本步晕${n}</option>`),
          ].join('');
          statusTags.push(
            `<select class="sel-sm" style="padding:1px 14px 1px 4px;font-size:10px;width:auto" data-tl-step-stunned="${st.step}" title="本步已晕敌人数（独立覆写；留「全局」跟随顶栏「已晕」设置，影响本步眩晕人数减费）">${stOpts}</select>`
          );
        }
        if (shortWarn.length > 0) {
          statusTags.push(`<span class="badge badge-red" style="font-size:10px;padding:0 4px;cursor:help" title="${esc(shortWarn.join('\n'))}">⚠️</span>`);
        }
        const isLoopHit = sum.loopDetectedAt && sum.loopDetectedAt.step === st.step;
        if (isLoopHit) statusTags.push('<span class="badge badge-green" style="font-size:10px;padding:0 4px" title="检测到稳态循环收敛">🔄</span>');

        const crystalAfter = Number(st.starCrystalAfter ?? st.extraStates?.starCrystalEx ?? 0);
        const exCls = shortWarn.length > 0 || st.exAfter + crystalAfter < 100 ? 'text-red' : st.exOverflow > 0 ? 'text-gold' : 'text-green';
        const crystalExHtml =
          crystalAfter > 0
            ? `<span class="ex-crystal-buf" title="星力結晶 EX 缓冲 +${crystalAfter}（当前总可用 EX ${st.exAfter + crystalAfter}，补足缺口消耗≥1后消滅）">+${crystalAfter}</span>`
            : '';

        const detailColHtml = showDetails
          ? `<td style="font-size:11px;line-height:1.35">
              ${(st.actions || [])
                .filter((a) => a.notesEvents?.length)
                .map((a) => `<div style="color:var(--accent)">⏩ ${esc(a.char)}: ${esc(a.notesEvents.map((e) => `${e.to} ${e.from}→${e.after}`).join('、'))}</div>`)
                .join('')}
              ${sisEvList.map((e) => `<div class="text-gold">🌟 S${e.slotIndex + 1} ${esc(e.name)}: ${esc(e.text)}</div>`).join('')}
              ${awakeEvList.map((e) => `<div style="color:var(--accent)">✨ ${esc(e.char)}「${esc(e.stateName)}」: ${esc(e.text)}</div>`).join('')}
              ${(st.warnings || []).map((w) => `<div class="${w.includes('溢出') ? 'text-gold' : 'text-red'}">${esc(w)}</div>`).join('')}
            </td>`
          : '';

        const rowCls = `${st.step > 1 && st.dt === 1 && !st.isUnisonWaitStep ? 'is-1ct' : ''} ${st.isUnisonWaitStep ? 'is-unison-wait' : ''} ${isLoopHit ? 'is-loop-hit' : ''} ${raidMark ? `is-raid-${raidMark.tagClass}` : ''}`;

        const unisonRushNote =
          !st.isUnisonWaitStep && st.isUnison
            ? st.unisonRushGain > 0
              ? '，含合击+1'
              : timeline.raidAdvRushInfo?.enabled
              ? '，领队非有利合击+0'
              : ''
            : '';
        const rushDeltaStep = Math.max(0, (st.rushAfter ?? 0) - (st.rushBefore ?? 0));
        const leaderSelectTip = `${st.arrived.length}人合击，选择领队${
          st.unisonRushGain > 0
            ? '（合击RUSH+1）'
            : timeline.raidAdvRushInfo?.enabled && !timeline.raidAdvRushInfo.memberIsAdv[st.leaderIdx]
            ? '（当前领队非有利，合击RUSH+0）'
            : ''
        }`;

        const stepCellTip = `累计 T=${st.totalCt}CT，距上步 +${st.dt}CT${st.step > 1 && st.dt === 1 && !st.isUnisonWaitStep ? '（左侧绿纵条 = 1CT 连动）' : ''}${raidMark ? `\n${raidMark.title}` : ''}`;
        return `<tr class="${rowCls}">
          <td class="mono text-center ex-cell-step" title="${esc(stepCellTip)}">
            <div class="tl-step-line">
              <div><strong>#${st.step}</strong> <span class="text-muted">T${st.totalCt}</span>
                ${raidMark ? `<div><span class="ex-raid-tag is-${raidMark.tagClass}">${esc(raidMark.shortTag)}</span></div>` : ''}
              </div>
              ${renderAxisTarget(st, enemies, inkPickerOpen)}
            </div>
          </td>
          <td class="text-center tl-leader" style="white-space:nowrap">
            ${
              st.isUnisonWaitStep
                ? `<span class="badge badge-cyan" style="font-size:10px;padding:1px 5px" title="本步执行 Unison 合流等待，全组留在 0CT 等待后方队友合流">🤝合流</span>`
                : st.arrived.length >= 2
                ? `<select class="sel-sm" style="width:100%;padding:2px 18px 2px 4px;font-size:11px" data-tl-leader="${st.step}" title="${esc(leaderSelectTip)}">${leaderOpts}</select>`
                : `<span class="mono text-muted" style="font-size:11px">${CIRCLED_NUMS[st.leaderIdx] || '-'}</span>`
            }
          </td>
          ${charColsHtml}
          <td class="mono text-right ex-cell-ex" data-ex-trace-step="${st.step}" style="white-space:nowrap">
            <strong class="${exCls}">${st.exAfter}</strong>${crystalExHtml}${st.exOverflow > 0 ? `<span class="text-gold" style="font-size:10px">▲</span>` : ''}
            ${st.nBombEX ? `<div class="ex-cell-sub text-green" title="麦因回费前 ${st.nBombBefore} EX，最多回复 ${st.nBombEX} EX">麦 +${st.exAfter - st.nBombBefore}</div>` : ''}
            ${showDetails ? `<div class="ex-cell-sub">-${st.exSpent}/+${st.exActionGain + st.exSkillGain + st.exUnisonGain}</div>` : ''}
          </td>
          <td style="white-space:nowrap">
            <div style="display:flex;align-items:center;gap:3px;flex-wrap:wrap">
              <span class="mono text-muted" style="font-size:11px" title="本步 RUSH：${st.rushBefore ?? 0} → ${st.rushAfter ?? 0} (+${rushDeltaStep}${unisonRushNote})">R${st.rushAfter}</span>
              ${sisCtrlHtml}
              ${statusTags.join('')}
            </div>
          </td>
          ${detailColHtml}
        </tr>`;
      })
      .join('');

    const raidAdvInfo = timeline.raidAdvRushInfo || { enabled: false, adv1: '', adv2: '', memberIsAdv: [true, true, true, true, true] };
    const advChoices = ['', ...ATTRIBUTES, ...RACES];
    const hasStarMarkInParty = members.some((m) => m?.valid && m.uniqueState?.onEnterEffects.some((e) => e.kind === 'enter_star_mark'));
    const hasHealDriveInParty = members.some((m) => m?.valid && m.uniqueState?.onEnterEffects.some((e) => e.kind === 'heal_drive'));
    const charHeadersHtml = [0, 1, 2, 3, 4]
      .map((si) => {
        const m = members[si];
        if (!m || !m.valid) {
          return `<th class="ex-th-slot" draggable="true" data-slot-drag="${si}" style="width:12%" title="拖拽列头或点 ◀/▶ 调整站位">
            <div class="ex-th-slot-inner">
              <button class="slot-mv-btn" data-slot-move="${si}" data-dir="-1" ${si === 0 ? 'disabled' : ''} title="与左侧换位">◀</button>
              <span class="ex-th-slot-name">${CIRCLED_NUMS[si]} 空位</span>
              <button class="slot-mv-btn" data-slot-move="${si}" data-dir="1" ${si === 4 ? 'disabled' : ''} title="与右侧换位">▶</button>
            </div>
          </th>`;
        }
        const isRushAdv = memberIsRushAdvList[si];
        const isShieldOnlyAdv = !isRushAdv && memberIsShieldAdvList[si];
        const thAdvCls = hasRaidAdvRule
          ? isRushAdv || (isShieldOnlyAdv && !raidAdvInfo.enabled)
            ? 'is-raid-adv'
            : 'is-raid-nonadv'
          : '';
        const advBadge = hasRaidAdvRule
          ? isRushAdv
            ? `<span class="badge badge-gold" style="font-size:9.5px;padding:0 4px" title="总力战有利（${esc(raidAdvLabel)}）：攻击正常提供 RUSH，削盾×10">★有利</span>`
            : isShieldOnlyAdv
            ? `<span class="badge ${raidAdvInfo.enabled ? 'badge-nonadv' : 'badge-amber'}" style="font-size:9.5px;padding:0 4px" title="仅副属性/神属性符合有利（${esc(raidAdvLabel)}）：仅影响总力战削盾×10，不影响0RUSH判断${raidAdvInfo.enabled ? '（攻击不提供 RUSH）' : ''}">${raidAdvInfo.enabled ? '盾有利·0R' : '盾有利'}</span>`
            : `<span class="badge badge-nonadv" style="font-size:9.5px;padding:0 4px" title="总力战非有利（${esc(raidAdvLabel)}）${raidAdvInfo.enabled ? '：攻击不提供 RUSH' : ''}">${raidAdvInfo.enabled ? '非有利·0R' : '非有利'}</span>`
          : '';
        const profShort = EX_PROF_SHORT[m.profession] || m.profession || '';
        const atkIcon = EX_ATK_TYPE_ICON[m.attackType] || '';
        const thNameZh = m.card?.nameZh || (dbIndex.getCharZh ? dbIndex.getCharZh(m.char) : '');
        const thTitleZh = m.card?.titleZh || '';
        const thFullTip = `${m.char}${thNameZh && thNameZh !== m.char ? `（${thNameZh}）` : ''} · ${m.face}${thTitleZh && thTitleZh !== m.face ? `（${thTitleZh}）` : ''}`;
        return `<th class="ex-th-slot ${thAdvCls}" draggable="true" data-slot-drag="${si}" style="width:13%" title="${esc(thFullTip)} (${esc(m.attribute)} / ${esc(m.race)} / ${esc(m.attackType)} / ${esc(m.profession)})${hasRaidAdvRule ? (isRushAdv ? ` · 总力战有利(${raidAdvLabel})` : isShieldOnlyAdv ? ` · 仅副/神属性削盾有利(${raidAdvLabel})${raidAdvInfo.enabled ? '，0RUSH仍按非有利(不涨RUSH)' : ''}` : ` · 总力战非有利${raidAdvInfo.enabled ? '(攻击不涨RUSH)' : ''}`) : ''} ｜ 拖拽列头或点 ◀/▶ 可一键换站位">
          <div class="ex-th-slot-inner">
            <button class="slot-mv-btn" data-slot-move="${si}" data-dir="-1" ${si === 0 ? 'disabled' : ''} title="将 ${esc(m.char)} 向左换位（同步装备/排轴/削盾）">◀</button>
            <span class="ex-th-slot-name" data-expand-name="${esc(thFullTip)}">${CIRCLED_NUMS[si]} ${esc(m.char)}<span class="badge el-${esc(m.attribute)}" style="font-size:9.5px;padding:0 3px;margin-left:2px">${esc(m.attribute)}</span></span>
            <button class="slot-mv-btn" data-slot-move="${si}" data-dir="1" ${si === 4 ? 'disabled' : ''} title="将 ${esc(m.char)} 向右换位（同步装备/排轴/削盾）">▶</button>
          </div>
          <div class="ex-th-slot-sub" style="display:flex;align-items:center;justify-content:center;gap:3px;margin-top:2px;font-size:9.5px;font-weight:500;line-height:1.2;flex-wrap:wrap">
            <span class="text-muted">${esc(m.race)}</span>
            ${m.attackType ? `<span class="badge atk-${esc(m.attackType)}" style="font-size:9.5px;padding:0 3px">${atkIcon}${esc(m.attackType)}</span>` : ''}
            ${profShort ? `<span class="badge badge-muted" style="font-size:9.5px;padding:0 3px">${esc(profShort)}</span>` : ''}
            ${advBadge}
          </div>
        </th>`;
      })
      .join('');

    mainBodyHtml = `
      <div class="ex-summary-band">
        <div class="ex-mini-kpis">
          <div class="ex-mini-kpi ${sum.loopDetectedAt ? 'green' : sum.maxOneCtStreak >= 3 ? 'accent' : 'amber'}">
            <div class="kpi-label">1CT 循环收敛${timeStopReady ? ' · 时停' : ''}${showStepCt && (sum.probCheckpoints || []).length > 0 ? ` · <span class="ex-prob-tag ${(sum.chainPullBackProb ?? 1) >= 0.7 ? 'prob-high' : (sum.chainPullBackProb ?? 1) >= 0.4 ? 'prob-mid' : 'prob-low'}" title="${esc((sum.probCheckpoints || []).map((c) => `#${c.sourceStep} ${c.char} → #${c.atStep} 拉回1CT ${c.pct}%`).join('\n'))}">🎲总成功率 ${Math.round((sum.chainPullBackProb ?? 1) * 1000) / 10}%</span>` : ''}</div>
            <div class="kpi-val">${sum.loopDetectedAt ? `第 #${sum.loopDetectedAt.step} 步起 1CT 闭环` : sum.positionRepeatAt?.brokenAtStep ? `第 #${sum.positionRepeatAt.brokenAtStep} 步打破 1CT` : sum.positionRepeatAt ? `站位重复 (#${sum.positionRepeatAt.step}≈#${sum.positionRepeatAt.repeatOfStep})` : `连动 ${sum.maxOneCtStreak} 步`}</div>
            <div class="kpi-sub">${sum.loopDetectedAt ? `T=${sum.loopDetectedAt.totalCt}CT 起重复 #${sum.loopDetectedAt.repeatOfStep}，已验证维持至第 #${sum.loopDetectedAt.verifiedThroughStep || sum.totalSteps || 0} 步` : sum.positionRepeatAt ? `${esc(sum.positionRepeatAt.reason)}` : `总计 ${sum.totalSteps ?? 0} 步 / ${sum.totalCt ?? 0} CT`}</div>
          </div>
          <div class="ex-mini-kpi ${sum.shortfallSteps === 0 ? (sum.cooldownBlockedSteps > 0 ? 'amber' : 'green') : 'red'}">
            <div class="kpi-label">EX 最低谷 / 断档${sum.cooldownBlockedSteps > 0 ? ' · 冷却' : ''}</div>
            <div class="kpi-val">${sum.minEx} / ${sum.shortfallSteps} 次${sum.cooldownBlockedSteps > 0 ? ` <span style="font-size:12px;color:var(--amber)">· 冷${sum.cooldownBlockedSteps}</span>` : ''}</div>
            <div class="kpi-sub">初 ${timeline.initEx} → 终 ${sum.finalEx}${sum.finalStarCrystalEx > 0 ? `<span class="ex-crystal-buf" title="终末持有星力結晶缓冲 +${sum.finalStarCrystalEx} EX">+${sum.finalStarCrystalEx}</span>` : ''} · 溢 +${sum.totalOverflow}${sum.cooldownBlockedSteps > 0 ? ` · 冷却拦降 ${sum.cooldownBlockedSteps} 次` : ''}</div>
          </div>
          <div class="ex-mini-kpi gold">
            <div class="kpi-label">Sister 实际触发</div>
            <div class="kpi-val">${sum.sisterTriggers || 0} 次</div>
            <div class="kpi-sub">普攻+15.5 / EX+15.5 / 合击+4.5</div>
          </div>
          <div class="ex-mini-kpi accent">
            <div class="kpi-label">终末 RUSH</div>
            <div class="kpi-val">${sum.finalRush ?? 0}</div>
            <div class="kpi-sub">初 ${tl.initRush || 0}${timeline.initRushFromEnchants ? `+附魔${timeline.initRushFromEnchants}` : ''} · 供ラクシャ等动态减费</div>
          </div>
        </div>
        <div class="ex-chart-card" data-scroll-preserve="ex-chart">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:2px;font-size:11px">
            <strong>EX 槽实时曲线（上限 400）</strong>
            <span class="text-muted">绿=1CT ｜ 金圈=Sister触发 ｜ 红=断档</span>
          </div>
          ${renderCompactExChart(timeline.steps, timeline.initEx)}
        </div>
      </div>

      <div class="card ex-compact-card">
        <div class="card-header" style="margin-bottom:8px">
          <div class="toolbar" style="gap:7px;font-size:12px">
            <label>步数<input type="number" id="inp-tl-steps" min="5" max="60" class="num-xs" style="width:48px;text-align:center" data-tl="steps" value="${tl.steps}"></label>
            <label title="ラクシャ EX2 基础300(C3=270)，随实时RUSH递减，RUSH≥120触底150">初RUSH<input type="number" id="inp-tl-init-rush" min="0" max="999" class="num-xs" style="width:54px;text-align:center" data-tl-zero="initRush" value="${tl.initRush ?? 0}"></label>
            <label title="留空=按5人初期EX自动合计">初EX<input type="number" id="inp-tl-init-ex" min="0" max="400" placeholder="自动" class="num-xs" style="width:54px;text-align:center" data-tl-opt="initExOverride" value="${tl.initExOverride ?? ''}"></label>
            <label>起跑<select class="sel-sm" data-tl="rocketStart">${['PERFECT', 'GOOD', 'OK', 'NONE'].map((k) => `<option value="${k}" ${tl.rocketStart === k ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
            <label>Sister<select class="sel-sm" data-tl="sisterActiveMode">
              <option value="auto" ${(tl.sisterActiveMode || 'auto') === 'auto' ? 'selected' : ''}>自动充能</option>
              <option value="manual" ${tl.sisterActiveMode === 'manual' ? 'selected' : ''}>仅手动</option>
              <option value="off" ${tl.sisterActiveMode === 'off' ? 'selected' : ''}>关闭</option>
            </select></label>
            <label title="开局シスターゲージ%，绿格默认20%">初槽<input type="number" id="inp-tl-sis-gauge" min="0" max="100" class="num-xs" style="width:48px;text-align:center" data-tl-zero="sisterInitGauge" value="${tl.sisterInitGauge ?? 20}">%</label>
            <button class="btn btn-xs" id="btn-sis-gauge-toggle">${Number(tl.sisterInitGauge ?? 20) >= 100 ? '回20%' : '满槽'}</button>
            <label style="display:inline-flex;align-items:center;gap:3px" title="勾选=开局即满 300% HP（フルオーバーヒール）；取消=从 100%+开局OH附魔 起步，随治疗技能/HoT/合击回血实时累计至 300%"><input type="checkbox" data-tl-bool="fohActive" ${tl.fohActive !== false ? 'checked' : ''}>FOH(300%)</label>
            ${
              hasStarMarkInParty
                ? `<label title="ルヴィネ 元素の星紋开局等级（LV4及以上解锁 EX2/EX2+ 吸EX回复；「自动」在时停已完成时默认LV4）">⭐星紋<select class="sel-sm" style="padding:2px 18px 2px 5px;font-size:11px" data-tl="initStarMarkLv">
                    <option value="auto" ${(tl.initStarMarkLv ?? 'auto') === 'auto' ? 'selected' : ''}>自动${maxInitCounters ? '(LV6)' : timeStopReady ? '(LV4)' : ''}</option>
                    <option value="0" ${tl.initStarMarkLv === '0' ? 'selected' : ''}>关</option>
                    <option value="1" ${tl.initStarMarkLv === '1' ? 'selected' : ''}>LV1</option>
                    <option value="4" ${tl.initStarMarkLv === '4' ? 'selected' : ''}>LV4</option>
                    <option value="6" ${tl.initStarMarkLv === '6' ? 'selected' : ''}>LV6</option>
                  </select></label>`
                : ''
            }
            ${
              hasHealDriveInParty
                ? `<label title="アナ ヒールドライブ(Heal Drive)开局状态（生效时ヒール角色施放回复EX额外+10EX；「自动」在时停已完成或勾选开局賀正状態时默认15CT）">💚HD<select class="sel-sm" style="padding:2px 18px 2px 5px;font-size:11px" data-tl="initHealDrive">
                    <option value="auto" ${(tl.initHealDrive ?? 'auto') === 'auto' ? 'selected' : ''}>自动${timeStopReady ? '(15CT)' : ''}</option>
                    <option value="on" ${tl.initHealDrive === 'on' ? 'selected' : ''}>开局15CT</option>
                    <option value="always" ${tl.initHealDrive === 'always' ? 'selected' : ''}>常驻</option>
                    <option value="off" ${tl.initHealDrive === 'off' ? 'selected' : ''}>关</option>
                  </select></label>`
                : ''
            }
            <label title="当前敌人数（与伤害页/削盾页全站双向同步；同时限制按已晕敌数减费的上限）">敌数<select class="sel-sm" style="padding:2px 18px 2px 5px;font-size:11px" data-raid="enemies">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${raidEnemiesNow === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
            <label title="当前已处于眩晕状态的敌人数（0~场上敌人数，实时排轴与稳态快检共用；影响 ソフィア【幽灵】/ジュエリー【花嫁】/メルエル《極光》EX2+ 等按已晕敌数减费；与「默认破晕(本步击晕)」为独立条件）">已晕<select class="sel-sm" id="sel-tl-stunned-enemies" style="padding:2px 18px 2px 5px;font-size:11px" data-tl-stunned="1">${Array.from({ length: raidEnemiesNow + 1 }, (_, n) => `<option value="${n}" ${globalStunnedNow === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
            <label style="display:inline-flex;align-items:center;gap:3px" title="默认假定破韧技能击晕敌人（如 メルエル《極光》/蘭美/アルテ EX1 触发退1CT与吸EX）；取消则默认不击晕，也可直接在具体步数的技能格点击「未晕/晕·退1」单步切换"><input type="checkbox" data-tl-bool="assumeStunBreak" ${tl.assumeStunBreak ? 'checked' : ''}>默认破晕</label>
            <label style="display:inline-flex;align-items:center;gap:3px" title="总力战规则：非有利单位的普攻与EX攻击不提供 RUSH，合击本身提供 +1 RUSH 且是否计数由合击领队是否有利决定（仅按主属性与种族判定；副属性与神属性仅影响总力战削盾，不影响 0RUSH）"><input type="checkbox" data-tl-bool="raidAdvRushOnly" ${tl.raidAdvRushOnly ? 'checked' : ''}>总力非有利0R</label>
            <label style="display:inline-flex;align-items:center;gap:3px"><input type="checkbox" data-tl-bool="autoDowngradeOnLowEx" ${tl.autoDowngradeOnLowEx !== false ? 'checked' : ''}>不足降普</label>
            ${
              timeline.attrCountInfo?.accBonus > 0
                ? `<span class="badge badge-gold" style="font-size:10.5px;padding:0 5px" title="主属性 ${timeline.attrCountInfo.distinctMainAttrs} 色 + 饰品 ${timeline.attrCountInfo.accBonus} (${esc((timeline.attrCountInfo.accCards || []).map((c) => c.char).join('、'))}) → 末步异属性 ${timeline.attrCountInfo.finalDistinctAttr}/6（参与ルヴィネ星紋吸EX、アニュラスEX1及异属性技能计算）">异属 ${timeline.attrCountInfo.finalDistinctAttr}/6 (饰品+${timeline.attrCountInfo.accBonus})</span>`
                : ''
            }
          </div>
          <div class="toolbar tl-axis-tools" style="gap:6px">
            <button class="btn btn-xs ${showDetails ? 'btn-primary' : ''}" id="btn-toggle-step-details" title="开启后显示每步扣费、拉条落点与完整事件日志；关闭为极简 Excel 填表模式">📋 ${showDetails ? '隐藏明细' : '显示明细'}</button>
            <button class="btn btn-xs ${showStepCt ? 'btn-primary' : ''}" id="btn-toggle-step-ct" title="开启后可在每步行动格直接改返回CT，并在等待格与顶栏显示拉回1CT概率；关闭时恢复清爽界面并暂停手改CT（保留已填数据）">🎲 ${showStepCt ? '关闭单步CT' : '单步CT/概率'}</button>
            <button class="btn btn-xs" id="btn-clear-tl-overrides">清除覆写</button>
            <button class="btn btn-xs btn-primary" id="btn-jump-to-damage-ct" title="按本排轴的真实 CT 持续时间与出手顺位立即核算 Buff 覆盖与伤害">🎯 实时CT算伤</button>
            <button class="btn btn-xs btn-primary" id="btn-jump-to-raid" title="将本排轴最后一动对齐总力战削盾的「盾后 1CT」并立即查看削盾结果">🛡️ 同步看削盾</button>
            <button class="btn btn-xs btn-gold" id="btn-sync-tl-to-skills" title="同步 EX 技能次数 + 元素の星紋/各类觉醒状态 Buff + 已触发 Sister 主动技到技能表">✨ 同步到技能表</button>
            <button class="btn btn-xs ex-export-img-btn" id="btn-export-ex-axis-img" aria-haspopup="dialog" title="将当前 EX 循环排轴（含全部步数、阵容、Sister 与 EX 曲线）导出为高清 PNG 分享图，支持预览、复制与下载"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="1.8" y="3" width="12.4" height="10" rx="2"/><circle cx="5.6" cy="6.6" r="1.2"/><path d="M2.4 11.4l3.2-3 2.4 2.2 2.4-2.5 3.2 3.3"/></svg><span>导出轴图</span></button>
          </div>
        </div>
        <div class="tl-target-bar">
          <label class="tl-eval-step-lbl"><span>评估步</span><select class="sel-sm" id="sel-dmg-tl-step" aria-label="算伤与同步步数">
            <option value="">末步</option>
            ${timeline.steps.map((s) => `<option value="${s.step}" ${Number(state.damage.timelineEvalStep) === s.step ? 'selected' : ''}>#${s.step} · 敌${s.targetEnemy}</option>`).join('')}
          </select></label>
          <span class="tl-bar-sep" aria-hidden="true"></span>
          ${renderAxisNotes(enemies)}
        </div>

        ${(() => {
          const meta = tl.steadySyncMeta;
          const curSteps = Math.max(5, Math.min(80, Number(tl.steps) || 16));
          if (!meta && !steadySyncUndo) return '';
          const outOfRange = Boolean(meta && curSteps > Number(meta.coveredSteps || 0));
          const keptOutsideNote =
            meta && Number(meta.preservedOutOfRangeCount) > 0
              ? ` · 范围外保留第 ${(meta.preservedOutOfRangeSteps || []).slice(0, 4).map((n) => `#${n}`).join('、')}${(meta.preservedOutOfRangeSteps || []).length > 4 ? '等' : ''} 步 ${meta.preservedOutOfRangeCount} 条动作`
              : '';
          const metaText = meta
            ? outOfRange
              ? `当前步数 (${curSteps}) 超出上次稳态同步覆盖范围（第 1~${meta.coveredSteps} 步），第 ${meta.coveredSteps + 1}~${curSteps} 步将按默认动作执行${keptOutsideNote}`
              : `已按稳态同步覆盖第 1~${meta.coveredSteps} 步（${meta.activeBeatCount} 拍周期 · ${meta.expandedActionCount} 条分步动作${meta.preservedCount > 0 ? ` · 保留 ${meta.preservedCount} 项非动作手填` : ''}${keptOutsideNote}${meta.emptyBeatCount > 0 ? ` · 跳过 ${meta.emptyBeatCount} 个空拍` : ''}）`
            : '刚执行稳态同步，可随时撤销恢复原排轴配置';
          return `<div class="sync-meta-bar ${outOfRange ? 'is-warn' : ''}" id="steady-sync-meta-bar">
            <span>${outOfRange ? '⚠️' : '🔄'} ${esc(metaText)}</span>
            <div class="toolbar" style="gap:6px">
              ${outOfRange ? `<button class="btn btn-xs btn-primary" id="btn-reexpand-steady-sync" title="仅补齐第 ${meta.coveredSteps + 1}~${curSteps} 步稳态动作，保留第 1~${meta.coveredSteps} 步手调动作">🔄 补齐第 ${meta.coveredSteps + 1}~${curSteps} 步</button>` : ''}
              ${steadySyncUndo ? '<button class="btn btn-xs btn-gold" id="btn-undo-steady-sync">↩️ 撤销上次同步</button>' : ''}
            </div>
          </div>`;
        })()}

        ${(() => {
          const rEval = raidPlan?.evaluation;
          const rMap = raidPlan?.mapped;
          const rRound = String(state.raid?.round || 'r1').toUpperCase();
          let raidSummaryHtml = '';
          if (raidPlan && rEval && rMap && rMap.windowStartCt != null) {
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
            raidSummaryHtml = `<button type="button" class="ex-leg-raid" data-nav="raid" title="点击前往总力战削盾页调整轮次、盾长上限或对齐基准">
              <span class="ex-raid-tag is-s1">盾内</span>
              <span class="ex-raid-tag is-break">破盾</span>
              <span>总力 ${rRound}（T${rMap.windowStartCt}～T${rMap.windowEndCt}）：<strong>${esc(s1Txt)}${esc(s2Txt)}</strong></span>
            </button>`;
          } else if (state.raid && !state.raid.linkExLoop) {
            raidSummaryHtml = `<button type="button" class="ex-leg-raid is-muted" data-nav="raid" title="总力战削盾当前为手动模式；开启「实时引用 EX 循环排轴」后自动在此标注盾内 CT">总力战削盾：手动模式（未标注盾内CT）</button>`;
          }
          return `<div class="ex-sheet-legend" id="ex-sheet-legend">
            <div class="ex-leg-group">
              <span class="ex-leg-item" title="该步距离上一步恰好 +1CT（无缝 1CT 连动）"><i class="ex-leg-bar is-green"></i>绿纵条 = 1CT连动</span>
              <span class="ex-leg-item" title="该步执行 Unison 指令留在 0CT 等待后方队友合流"><i class="ex-leg-bar is-cyan"></i>青纵条 = Unison合流</span>
              <span class="ex-leg-item" title="从该步起检测到 1CT 稳态循环闭环"><i class="ex-leg-swatch is-loop"></i>绿底行 = 1CT闭环</span>
            </div>
            ${hasInk ? renderInkPickerControl(timeline, state.damage.timelineEvalStep, inkPickerOpen) : ''}
            ${raidSummaryHtml}
          </div>`;
        })()}

        <div id="tl-step-results" class="table-wrap" data-scroll-preserve="ex-sheet-wrap" style="max-height:68vh;overflow-y:auto">
          <table class="ex-sheet ${showDetails ? 'with-details' : ''}${inkPickerOpen ? ' is-picking-ink' : ''}">
            <thead>
              <tr>
                <th class="tl-step-heading">
                  <div class="tl-step-labels"><span>步 / CT</span>
                    ${inkPickerOpen ? `<div class="tl-lane-labels">${[1, 2, 3, 4, 5].map(n => `<span>敌${n}</span>`).join('')}</div>` : '<span>目标</span>'}
                  </div>
                </th>
                <th style="width:76px">领队</th>
                ${charHeadersHtml}
                <th style="width:82px" title="悬停或点击任意 EX 格可查看完整逐项计算过程；金色 +100 为星力結晶 EX 缓冲值">EX</th>
                <th style="width:155px">RUSH / Sister</th>
                ${showDetails ? '<th style="width:220px">拉条与事件明细</th>' : ''}
              </tr>
            </thead>
            <tbody>${stepRows}</tbody>
          </table>
        </div>
        <div class="text-muted" style="font-size:11px;margin-top:6px">
          ${inkPickerOpen ? '数字为步末起点，圆点表示整路覆盖。点击选敌，再点已指定的敌人恢复跟随全局。' : `💡 <strong>快速改站位</strong>：直接<strong>拖拽角色表头列</strong>或点表头 <strong>◀ / ▶</strong>，即可一键调整 1~5 号位（自动无损同步装备、附魔、排轴动作、领队与削盾）；悬停任意格可查看选技EX/普攻/扣费明细。`}
        </div>
      </div>
    `;
  } else {
    // Secondary Tab: Steady-State Cycle Diagnostic (shares the same top compact party/Sister strip)
    const beats = loopCfg.steady.beats || [];
    const beatCardsHtml = beats
      .map((b, bi) => {
        const rep = steady.beats[bi] || { spent: 0, actionGain: 0, unisonGain: 0, skillGain: 0, net: 0, actions: [] };
        const memberRows = members
          .map((m, si) => {
            if (!m.valid) return '';
            const existing = (b.actions || []).find((a) => a.slotIdx === si);
            const checked = Boolean(existing);
            const curAct = existing ? existing.action : 'EX1';
            const opts = getActionOptions(m)
              .map((op) => `<option value="${esc(op)}" ${op === curAct ? 'selected' : ''}>${esc(op)}</option>`)
              .join('');
            const det = rep.actions.find((a) => a.slotIdx === si);
            const cTitle = det?.costDetail ? det.costDetail.summary : '';
            return `<div class="field-row" style="padding:3px 0;border-bottom:1px dashed var(--border)">
              <label style="display:flex;align-items:center;gap:5px;color:var(--text)">
                <input type="checkbox" data-beat-toggle="${bi}" data-slot="${si}" ${checked ? 'checked' : ''}>
                <span class="mono text-muted">${CIRCLED_NUMS[si]}</span> ${esc(m.char)}
              </label>
              <div style="display:flex;align-items:center;gap:5px">
                ${checked ? `<select class="sel-sm" data-beat-act="${bi}" data-slot="${si}">${opts}</select>` : '<span class="text-muted" style="font-size:11px">休</span>'}
                ${det ? `<span class="mono" style="font-size:11px" title="${esc(cTitle)}"><span class="text-red">-${det.spent}</span>/<span class="text-green">+${det.actGain + det.skGain}</span></span>` : ''}
              </div>
            </div>`;
          })
          .join('');

        return `<div class="beat-card">
          <div class="card-header" style="margin-bottom:6px">
            <input type="text" value="${esc(b.name)}" data-beat-name="${bi}" style="font-weight:700;width:130px;padding:3px 6px">
            <div class="toolbar" style="gap:5px">
              ${
                rep.isUnisonCmdBeat
                  ? '<span class="badge badge-cyan">🤝 合流等待</span>'
                  : `<span class="badge ${rep.isUnison ? 'badge-blue' : ''}">${rep.isUnison ? `${rep.activeCount}合 +${rep.unisonGain}` : '单动'}</span>`
              }
              <span class="badge ${rep.net >= 0 ? 'badge-green' : 'badge-red'}">${rep.net >= 0 ? '+' : ''}${rep.net}</span>
              ${beats.length > 1 ? `<button class="btn btn-xs btn-danger" data-beat-del="${bi}">删</button>` : ''}
            </div>
          </div>
          ${memberRows}
        </div>`;
      })
      .join('');

    const closureRows = steady.members
      .filter((m) => m.valid)
      .map((m) => {
        const badge = !m.activeInCycle
          ? '<span class="badge">未参环</span>'
          : m.ctClosed
          ? `<span class="badge badge-green">✅ 闭环 (+${m.ctSurplus}CT)</span>`
          : `<span class="badge badge-red">❌ 缺 ${m.ctSurplus}CT</span>`;
        const gapBadge =
          m.activeInCycle && m.hasUnevenGaps && m.worstGapLabel
            ? `<div class="text-muted" style="font-size:10px" title="该角色在周期内多次出手间隔不均，按最紧瓶颈区间判定闭环">瓶颈 ${esc(m.worstGapLabel)}</div>`
            : '';
        return `<tr>
          <td><strong>${esc(m.char)}</strong></td>
          <td class="mono text-center">${m.timeStopForced ? '<strong class="text-green">5CT (时停)</strong>' : `${m.baseCt} → <strong>${m.effCt}CT</strong>`}</td>
          <td class="mono text-center">${m.naturalElapsed}CT${gapBadge}</td>
          <td class="mono text-center">+${m.skillAdvReceived}</td>
          <td class="mono text-center ${m.sisterAdvReceived > 0 ? 'text-gold' : 'text-muted'}">+${m.sisterAdvReceived}</td>
          <td class="mono text-center"><strong>${Math.round((m.naturalElapsed + m.advReceived) * 100) / 100}CT</strong></td>
          <td>${badge}</td>
        </tr>`;
      })
      .join('');

    const econ = steady.economics || {};
    const lv = steady.liveVerification || {};
    const isPlanWarnOnly = Boolean(lv.ran && !lv.passed && lv.resourceSustainable && lv.unisonFallbackStepCount > 0);
    const lvCls = !lv.ran ? 'is-muted' : lv.passed ? 'is-ok' : isPlanWarnOnly ? 'is-warn' : 'is-bad';
    const lvTitle = !lv.ran
      ? '实跑验算（待编排）'
      : `实跑验算（${lv.stepsVerified} 步 · 满槽 400 起${lv.hasSteadyOnlyManualAssumptions ? ' · 参考' : ''}）`;
    const lvLoopTag = lv.loopDetectedAt ? `第 #${lv.loopDetectedAt.step} 步闭环` : `${lv.stepsVerified} 步观察期无断档`;
    const lvBody = !lv.ran
      ? '请先安排至少 1 次有效行动'
      : lv.passed
      ? `✅ 通过（${lvLoopTag}） · 最低 EX <strong>${lv.minExObserved}</strong> · 0 断档 · 0 冷却 · 0 节拍偏离 · 0 指令回退`
      : isPlanWarnOnly
      ? `⚠️ 资源可持续（0 断档 · 0 冷却），但原动作未按计划执行：${esc(lv.firstIssue?.text || `指令回退 ${lv.unisonFallbackStepCount} 步`)}（最低 EX <strong>${lv.minExObserved}</strong>）`
      : `❌ ${esc(lv.firstIssue?.text || '存在运行期冲突')}（最低 EX <strong>${lv.minExObserved}</strong>）`;
    const caveatsHtml =
      steady.caveats && steady.caveats.length > 0
        ? steady.caveats.map((c) => `<div>• ${esc(c)}</div>`).join('')
        : `<span class="text-green">✅ 无未计入位置条件或手填偏差（已按 ${lv.stepsVerified || 60} 步实时轴口径验算）</span>`;

    mainBodyHtml = `
      <div class="verdict-banner ${steady.verdictStatus}">
        <div>${esc(steady.verdictLabel)}</div>
        <div class="toolbar">
          <button class="btn btn-primary btn-sm" id="btn-push-to-timeline" ${steady.hasAnyAction ? '' : 'disabled'} title="${steady.hasAnyAction ? '按当前稳态拍编排同步初动位置与周期动作至主排轴工作台（多动作角色将自动按周期展开至分步覆写，并保留非动作手填项）' : '请先在下方稳态拍中至少安排 1 次有效行动'}">🚀 同步到主排轴工作台</button>
        </div>
      </div>

      <div class="steady-diag-grid" id="steady-diag-grid">
        <div class="steady-diag-card ${econ.net >= 0 ? 'is-ok' : 'is-bad'}">
          <div class="steady-diag-label">1. 理论周期收支（${steady.cycleCt}CT / 周期）</div>
          <div class="steady-diag-val mono">
            <span class="text-red">-${econ.spent ?? 0}</span> /
            <span class="text-green">+${econ.totalGain ?? 0}</span>
            <span class="badge ${(econ.net ?? 0) >= 0 ? 'badge-green' : 'badge-red'}" style="margin-left:4px">${(econ.net ?? 0) >= 0 ? '+' : ''}${econ.net ?? 0}</span>
          </div>
          <div class="steady-diag-sub mono">行动 +${econ.actionGain ?? 0} · 合击 +${econ.unisonGain ?? 0} · 技能 +${econ.skillGain ?? 0} · Sis +${econ.sisterGain ?? 0}（${(econ.netPerCt ?? 0) >= 0 ? '+' : ''}${econ.netPerCt ?? 0}/CT）</div>
        </div>
        <div class="steady-diag-card ${lvCls}">
          <div class="steady-diag-label">2. ${lvTitle}</div>
          <div class="steady-diag-body">${lvBody}</div>
        </div>
        <div class="steady-diag-card ${steady.caveats && steady.caveats.length > 0 ? 'is-warn' : 'is-ok'}">
          <div class="steady-diag-label">3. 未计入边界提示</div>
          <div class="steady-diag-body">${caveatsHtml}</div>
        </div>
      </div>

      <div class="card ex-compact-card">
        <div class="card-header" style="margin-bottom:8px">
          <h3 class="card-title">稳态拍编排（按真实 Sister 槽上限核算平均周期收支）</h3>
          <div class="toolbar" style="gap:6px;font-size:12px">
            <label>RUSH<input type="number" id="inp-steady-rush" min="0" max="999" class="num-xs" style="width:52px" data-steady="steadyRush" value="${loopCfg.steady.steadyRush ?? 100}"></label>
            <label>间隔<input type="number" min="1" max="10" class="num-xs" style="width:42px" data-steady="ctInterval" value="${loopCfg.steady.ctInterval}">CT</label>
            <label title="当前已处于眩晕状态的敌人数（0~场上敌人数，与实时排轴共用；影响 ソフィア/ジュエリー/メルエル《極光》等按已晕敌数减费）">已晕<select class="sel-sm" id="sel-steady-stunned-enemies" style="padding:2px 18px 2px 5px;font-size:11px" data-tl-stunned="1">${Array.from({ length: raidEnemiesNow + 1 }, (_, n) => `<option value="${n}" ${steadyStunnedNow === n ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
            <label>Sister<select class="sel-sm" data-steady="sisterActiveMode">
              <option value="auto" ${(loopCfg.steady.sisterActiveMode || 'auto') === 'auto' ? 'selected' : ''}>按真实充能摊算</option>
              <option value="every_cycle" ${loopCfg.steady.sisterActiveMode === 'every_cycle' ? 'selected' : ''}>每周期1次</option>
              <option value="off" ${loopCfg.steady.sisterActiveMode === 'off' ? 'selected' : ''}>关闭主动</option>
            </select></label>
            <button class="btn btn-xs" data-preset-beats="2+3">2+3</button>
            <button class="btn btn-xs" data-preset-beats="3+2">3+2</button>
            <button class="btn btn-xs" data-preset-beats="2+2+1">2+2+1</button>
            <button class="btn btn-xs btn-primary" id="btn-add-beat">+拍</button>
          </div>
        </div>
        <div class="beat-grid">${beatCardsHtml}</div>
      </div>

      <div class="card ex-compact-card">
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>角色</th><th class="text-center">有效 CT</th><th class="text-center">自然流逝</th><th class="text-center">技能拉条</th><th class="text-center">Sister 拉条</th><th class="text-center">总推进</th><th>判定</th></tr>
            </thead>
            <tbody>${closureRows}</tbody>
          </table>
        </div>
        <ul class="rec-list">${steady.recommendations.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      </div>
    `;
  }

  return `
    <div class="page-header" style="margin-bottom:10px">
      <div>
        <h1 class="page-title">⚡ EX 循环排轴工作台</h1>
        <p class="page-desc">一屏联动：5 人起跑/默认动作 + Sister 真实充能(100/150/200/250) + 独立减费与下限 + 时停固定 5CT（装备与附魔统一在「阵容配置」页维护）</p>
      </div>
      <div class="toolbar" style="gap:8px;flex-wrap:wrap">
        <button class="btn btn-sm ${timeStopReady ? 'btn-green-active' : ''}" id="btn-toggle-timestop" title="开启后跳过提前时停暖机，直接固定全员行动 CT 为 5CT">
          ⏱️ 时停固定5CT: ${timeStopReady ? '开' : '关'}
        </button>
        <button class="btn btn-sm ${maxInitCounters ? 'btn-green-active' : ''}" id="btn-toggle-max-counters" title="实战排后半段轴专用：开启后默认将所有累加型技能（2回目以降/EX1回数/移行回数）、新春晴餅(10)、爆裂LV(10)、天啓LV(10)、輪廻LV(3)、妄想LV(7)、渇望LV(7)、威光/制圧/崩壊(LV3)、星紋(LV6) 及 ルルカ【Xmas】/ラクシャ Sister 初始计数拉满">
          🔥 初始计数拉满: ${maxInitCounters ? '开' : '关'}
        </button>
        <select id="sel-active-team" class="sel-sm">${teamOptions}</select>
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战轮次（全站双向同步：削盾、伤害机制减伤与分数）">轮次
          <select class="sel-sm" data-raid="round">
            <option value="r1" ${(state.raid?.round || 'r1') === 'r1' ? 'selected' : ''}>R1</option>
            <option value="r2" ${state.raid?.round === 'r2' ? 'selected' : ''}>R2</option>
            <option value="r3" ${state.raid?.round === 'r3' ? 'selected' : ''}>R3</option>
          </select>
        </label>
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战有利条件1（全站双向同步）">有利1
          <select class="sel-sm" data-raid="adv1">${topAdvChoices.map((a) => `<option value="${a}" ${raidAdv1Val === a ? 'selected' : ''}>${a || '无'}</option>`).join('')}</select>
        </label>
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战有利条件2（全站双向同步）">有利2
          <select class="sel-sm" data-raid="adv2">${topAdvChoices.map((a) => `<option value="${a}" ${raidAdv2Val === a ? 'selected' : ''}>${a || '无'}</option>`).join('')}</select>
        </label>
        <div class="tabs" style="margin:0">
          <button class="tab-btn ${subTab === 'timeline' ? 'active' : ''}" style="padding:5px 10px;font-size:12px" data-ex-subtab="timeline">🎯 一体化排轴</button>
          <button class="tab-btn ${subTab === 'steady' ? 'active' : ''}" style="padding:5px 10px;font-size:12px" data-ex-subtab="steady">📊 稳态周期快检</button>
        </div>
      </div>
    </div>

    ${subTab === 'timeline' && team.members.some(isAbyssMember) ? `<div class="card ex-compact-card abyss-panel">
      ${renderAbyssSettings(loopCfg, state.raid.enemies)}
      ${loopCfg.retryBomb !== 'off' ? `<div class="gear-note">回费记录　${timeline.steps.filter(s => s.nBombEX).map(s => `#${s.step}　${s.nBombBefore} → ${s.exAfter}`).join('　 /　 ') || '未开出麦因 EX2+'}</div>` : ''}
    </div>` : ''}
    <div class="card ex-compact-card">
      <div class="card-header" style="margin-bottom:${collapseParty ? '0' : '8px'}">
        <div class="toolbar" style="gap:6px;font-size:12px">
          <strong>编队 & 排拍</strong>
          ${
            collapseParty
              ? `<span class="text-muted">${members.filter((m) => m.valid).map((m, idx) => `${CIRCLED_NUMS[idx]}${esc(m.char)}`).join(' · ')} | S:${esc(team.sister1 || '无')}/${esc(team.sister2 || '无')}</span>`
              : `<span class="text-muted">全队设档:</span>${GROWTH_TIER_KEYS.map((tk) => `<button class="btn btn-xs" data-set-all-tier="${tk}">${tk}</button>`).join('')}`
          }
        </div>
        <div class="toolbar" style="gap:6px;font-size:12px">
          <span class="text-muted">起跑预设:</span>
          <button class="btn btn-xs" data-tl-preset="2+3" title="1、2号位初距0CT（开局立刻行动），3、4、5号位初距1CT">2+3</button>
          <button class="btn btn-xs" data-tl-preset="3+2" title="1、2、3号位初距0CT（开局立刻行动），4、5号位初距1CT">3+2</button>
          <button class="btn btn-xs" data-tl-preset="2+2+1" title="1+2初距0CT（开局立刻行动）、3+4初距1CT、5初距2CT">2+2+1</button>
          <button class="btn btn-xs" data-tl-preset="auto" title="清空手动初距CT，按角色真实初始CT与起跑方式（PERFECT/GOOD/OK/NONE）自动计算">自动</button>
          <button class="btn btn-xs" data-nav="team" title="前往「阵容配置」修改 EX 装备、饰品附魔与最终 ATK/HP">⚙️ 阵容/装备</button>
          <button class="btn btn-xs" id="btn-toggle-party-strip">${collapseParty ? '展开编队 ▼' : '收起编队 ▲'}</button>
        </div>
      </div>
      ${
        collapseParty
          ? ''
          : `<div class="ex-initpos-hint">
              <strong>初距CT</strong> = 开局距 ACT 行动线的剩余 CT（<code>留空/自动</code> 按下方起跑方式自动计算；<code>0</code> 开局立刻行动；<code>1</code> 推进 1CT 后行动；填相同数字可编排开局合击，也可点右上 <code>2+3 / 3+2 / 2+2+1</code> 一键填好）。
            </div>`
      }
      ${collapseParty ? '' : `<div class="ex-member-strip" data-scroll-preserve="ex-member-strip">${memberCardsHtml}</div><div class="ex-sister-strip">${sisterStripHtml}</div>`}
    </div>

    ${mainBodyHtml}
  `;
}
