// Damage Calculation View (full v2.1.5 feature parity + accessory enchants + auto Sister formation buffs)
import { getAvailableNormalEnchants, getOverEnchantsForProfession } from '../engine/constants.js';
import { NEW_YEAR_KOUREI, NEW_YEAR_PATER, resolveStepExtraHitsEntry } from '../engine/damageEngine.js';
import { renderNewYearConditions } from './teamSkillView.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function fmtNum(n) {
  if (n == null || !Number.isFinite(Number(n))) return '-';
  return Math.round(Number(n)).toLocaleString('en-US');
}

function fmtCompact(n) {
  const v = Number(n) || 0;
  if (v >= 1e8) return (v / 1e8).toFixed(2) + ' 亿';
  if (v >= 1e4) return (v / 1e4).toFixed(1) + ' 万';
  return fmtNum(v);
}

function renderInkBreakdown(res, damage) {
  if (!res.partyMeta.slots.some(s => s.validCard && s.cardKey === NEW_YEAR_PATER)) return '';
  const rows = [];
  const badge = (pe, fallback) => {
    const bonus = pe.inkBonus || 0;
    const pct = pe.stunPct ?? fallback;
    const reason = pct === 100 ? '未眩晕'
      : pe.inkStatus === 'unknown' ? '待填ノーツ'
      : pe.inkStatus === 'outside' ? '区外'
      : pe.inkStatus === 'assumed' ? '试算'
      : pe.inkStatus === 'full' ? '全覆盖'
      : pe.inkStatus === 'inside' ? '区内' : '未展开';
    return `<div data-ink-enemy="${pe.enemy}" data-band="${bonus ? 'boosted' : 'base'}" data-ink-bonus="${bonus}">
      <span>敌${pe.enemy} · ${reason}</span><b>+${bonus}%</b>
    </div>`;
  };
  for (const c of res.charResults) {
    if (!c.slot.validCard || !c.slot.acting || c.slot.isChargeAct || !c.targetEnemy) continue;
    const hits = c.perEnemy.filter(pe => pe.hitMask || pe.enemy === c.targetEnemy);
    rows.push(`<div class="ink-damage-line" data-ink-actor="${c.index}">
      <span class="ink-actor-tag">${c.index + 1} · ${esc(c.slot.char)}</span>
      <div class="dmg-note-rates">${hits.map(pe => badge(pe, c.stunPct)).join('')}</div>
    </div>`);
  }
  if (res.unison.status === '可计算') {
    rows.push(`<div class="ink-damage-line" data-ink-actor="unison"><span class="ink-actor-tag is-unison">合击</span>
      <div class="dmg-note-rates">${res.unison.enemies.slice(0, res.enemyCountGlobal).map(pe => badge(pe, pe.stunPct)).join('')}</div>
    </div>`);
  }
  const zone = res.syncedInk?.unison ?? res.inkZone;
  const zoneLv = zone?.lv ?? 0;
  return `<div class="dmg-note-result ink-damage">
    <div class="ink-damage-bar">
      <details id="ink-hit-details" class="ink-details">
        <summary>
          <span class="ink-summary-pill">墨染明细</span>
          <span class="badge ${zone ? 'badge-purple' : 'badge-muted'}" style="font-size:10.5px;padding:1px 7px">${zone ? `墨染 LV${zoneLv}${zoneLv >= 100 ? ' · 全覆盖' : ''}` : '墨染未展开'}</span>
        </summary>
        <div class="ink-details-body">
          ${rows.join('') || '<div class="dmg-note-tip">本步没有出手的角色。</div>'}
          <div class="dmg-note-tip">墨染起点为 0 时整路覆盖，否则需满足ノーツ ≥ 本路起点。区内眩晕时按出手时的墨染 LV × 0.3% 加算。</div>
        </div>
      </details>
      <label class="ink-assume" title="仅影响墨染，已填写的位置仍按实际值判定">
        <input type="checkbox" data-dmg-global="inkAssumeInside" ${damage.inkAssumeInside === true ? 'checked' : ''}>
        <span>未填ノーツ按区内试算</span>
      </label>
    </div>
  </div>`;
}

function renderEnemyNotes(res, team, damage) {
  const count = res.enemyCountGlobal;
  const inputs = res.enemyNotes.slice(0, count).map((notes, i) => {
    const selected = i + 1 === res.targetGlobalNum;
    return `<label class="dmg-note-field${selected ? ' is-target' : ''}">
      <span>敌${i + 1}${selected ? '·目标' : ''}</span>
      <input type="number" min="0" step="any" inputmode="decimal" placeholder="空"
        id="dmg-note-${i}" data-dmg-enemy-notes="${i}" value="${esc(notes)}"
        aria-label="敌${i + 1} ノーツ${selected ? '（当前目标）' : ''}"${selected ? ' aria-current="true"' : ''}>
    </label>`;
  }).join('');
  const results = res.charResults.filter((c) => c.perEnemy.some((e) => e.hitMask && (c.slot.activeSkill?.notesRate || e.lilyStatus)));
  const showSasha = team.members.some((m) => m?.char === 'サーシャ' && m.face === '夏のお姉ちゃん♪');
  const showMahamut = team.members.some((m) => m?.face === '降誕の聖夜竜');
  const showRaphael = team.members.some((m) => m?.face === 'カリスマ藝術家');
  const breakdown = results.map((c) => {
    const hits = c.perEnemy.filter((e) => e.hitMask);
    const lily = Boolean(hits[0]?.lilyStatus);
    return `<div class="dmg-note-result" data-dmg-note-slot="${c.index}">
      <div class="dmg-note-res-head">
        <span class="badge ${lily ? 'badge-purple' : 'badge-blue'}">${c.index + 1} 号位 · ${lily ? '拉斐尔 ' + esc(c.slot.activeSkill.skill) : '泳装莎夏 EX2'}</span>
        <span class="dmg-note-meta">${c.enemyCount !== count ? `本槽覆盖 ${c.enemyCount} 敌 · ` : ''}目标敌${c.targetEnemy} · 命中 ${hits.length} 敌</span>
      </div>
      <div class="dmg-note-rates">${hits.map((e) => `<div data-dmg-note-enemy="${e.enemy - 1}" data-rate="${e.skillRate}" data-band="${e.notesBoosted || (lily && e.lilyStatus !== 'none') ? 'boosted' : 'base'}">
        <span>敌${e.enemy} · ${e.notes === '' ? '空' : esc(e.notes)}</span>
        <b>${lily ? ({ flower: '花', bud: '蕾', none: '无' })[e.lilyStatus] : e.notesBoosted ? '强化' : '基础'} ${e.skillRate}%</b>
      </div>`).join('')}</div>
    </div>`;
  }).join('');
  const tips = [];
  if (showSasha) tips.push('<span class="dmg-note-tip-chip"><b>泳装莎夏 EX2</b>目标及左右2格逐敌判定：ノーツ 0～10 按 675%，其余 450%</span>');
  if (showMahamut) tips.push('<span class="dmg-note-tip-chip"><b>マハムート帯電</b>施放时目标ノーツ ≥ 23 触发（强化版默认生效）</span>');
  if (showRaphael) tips.push('<span class="dmg-note-tip-chip"><b>ラファエロ百合</b>逐敌判定：带蕾ノーツ ≥ 12 开花，EX2+ 仅对开花敌附弱点</span>');
  return `<section class="dmg-enemy-notes" aria-label="敌方ノーツ">
    <div class="dmg-notes-inputs">
      <div class="dmg-notes-title">
        <strong>敌方ノーツ</strong>
        <span class="dmg-notes-sub">留空未知 · 0有效</span>
      </div>
      <div class="dmg-note-fields">${inputs}</div>
    </div>
    <div id="dmg-note-breakdown">${renderInkBreakdown(res, damage)}${breakdown}</div>
    ${tips.length ? `<div class="dmg-note-tips">${tips.join('')}</div>` : ''}
  </section>`;
}

export function renderDamagePage(ctx) {
  const { dbIndex, state, damageEval, timelineForDamage, syncDiffNotice } = ctx;
  const dmg = state.damage;
  const team = state.teams[state.activeTeamIndex] || state.teams[0];
  const res = damageEval;
  const isTlMode = dmg.sourceMode === 'timeline' && Boolean(res.timelineEval);
  const tlEv = res.timelineEval || null;
  const tlSteps = timelineForDamage?.steps || [];

  const teamOptions = state.teams
    .map((t, idx) => `<option value="${idx}" ${idx === state.activeTeamIndex ? 'selected' : ''}>${esc(t.name)}</option>`)
    .join('');

  const CIRCLED = ['①', '②', '③', '④', '⑤'];

  const slotCards = res.charResults
    .map((cr, i) => {
      const s = cr.slot;
      const ds = dmg.slots[i];
      const cardSkills = s.validCard ? (dbIndex.skillsByCard.get(s.cardKey) || []).map((x) => x.skill) : [];
      const skillOpts = ['仅普攻', ...cardSkills]
        .map((sk) => `<option value="${esc(sk)}" ${sk === ds.skill ? 'selected' : ''}>${esc(sk)}</option>`)
        .join('');

      const orderBadge =
        isTlMode && s.acting && s.orderPos >= 0
          ? `<span class="badge ${s.orderPos === 0 ? 'badge-gold' : 'badge-blue'}" style="font-size:10px;padding:0 5px;flex-shrink:0" title="本步合击内执行顺位（前序角色先加Buff，后序吃前序Buff）">${s.orderPos === 0 ? '第1动·领队' : `第${s.orderPos + 1}动`}</span>`
          : '';
      const tlActText = s.acting
        ? `${s.timelineAction?.executed || s.rawSkill || '普攻'}${s.timelineAction?.wasCharged ? ' · 蓄力' : ''}${s.timelineAction?.wasAwakeAtCast ? ' · ✨觉醒' : ''}`
        : s.timelineAction?.executed === 'Unison'
        ? 'Unison · 合流等待'
        : '本步未到条';

      const dmgCardObj = s.validCard ? dbIndex.cardByKey.get(s.cardKey) : null;
      const dmgNameZh = dmgCardObj?.nameZh || (dbIndex.getCharZh ? dbIndex.getCharZh(s.char) : '');
      const dmgTitleZh = dmgCardObj?.titleZh || '';
      const dmgFullTip = s.char
        ? `${s.char}${dmgNameZh && dmgNameZh !== s.char ? `（${dmgNameZh}）` : ''} · ${s.face || '-'}${dmgTitleZh && dmgTitleZh !== s.face ? `（${dmgTitleZh}）` : ''}`
        : '空位';
      const dmgSubLine = s.validCard
        ? dmgNameZh && dmgNameZh !== s.char
          ? `${dmgNameZh}${dmgTitleZh ? ` · ${dmgTitleZh}` : ''}`
          : dmgTitleZh || s.face || '-'
        : '-';
      return `<div class="slot-card ${s.acting ? '' : 'inactive'}">
        <div class="slot-card-head slot-card-head-stacked">
          <div class="slot-card-head-bar">
            <div class="slot-name" style="flex:1" title="${esc(dmgFullTip)}">${i + 1}. ${esc(s.char || '（空位）')}</div>
            <div style="display:flex;align-items:center;gap:3px;flex-shrink:0">
              ${s.validCard ? `<span class="badge el-${esc(s.attribute)}" style="font-size:10px;padding:0 5px">${esc(s.attribute)}</span>` : ''}
              ${s.effectiveGod ? `<span class="badge badge-gold" style="font-size:10px;padding:0 5px">神</span>` : ''}
              ${s.effectiveSubAttr ? `<span class="badge el-${esc(s.effectiveSubAttr)}" style="font-size:10px;padding:0 5px">副:${esc(s.effectiveSubAttr)}</span>` : ''}
            </div>
          </div>
          <div class="dmg-slot-subrow">
            <div class="${dmgNameZh && dmgNameZh !== s.char ? 'slot-zh-banner' : 'slot-face'}" style="flex:1" title="${esc(dmgFullTip)}">${esc(dmgSubLine)}</div>
            ${orderBadge}
          </div>
        </div>

        ${
          isTlMode
            ? `<div class="field-row">
                <label>本步动作</label>
                <span class="mono" style="font-size:11.5px;font-weight:700;color:${s.acting ? 'var(--gold)' : 'var(--text-dim)'}">${esc(tlActText)}</span>
              </div>
              <div class="field-row">
                <label title="来自 EX 循环时间轴该出手瞬间的真实 RUSH">实时 RUSH</label>
                <span class="mono" style="font-size:11.5px"><strong>${cr.liveSkillRush ?? tlEv.rushAfter}</strong> <span class="text-muted">(${cr.rushPct}%)</span></span>
              </div>`
            : `<div class="field-row">
                <label>是否出手</label>
                <select class="sel-sm" data-dmg-slot="${i}" data-field="acting">
                  <option value="是" ${ds.acting !== '否' ? 'selected' : ''}>是（出手）</option>
                  <option value="否" ${ds.acting === '否' ? 'selected' : ''}>否（不出手）</option>
                </select>
              </div>
              <div class="field-row">
                <label>攻击技能</label>
                <select class="sel-sm" data-dmg-slot="${i}" data-field="skill" ${s.acting ? '' : 'disabled'} style="max-width:128px">
                  ${skillOpts}
                </select>
              </div>
              <div class="field-row">
                <label>RUSH</label>
                <input type="number" min="0" class="num-sm" data-dmg-slot="${i}" data-field="rush" value="${ds.rush ?? 101}">
              </div>`
        }

        <div class="field-row" style="gap:4px">
          <label>暴击/眩晕</label>
          <div style="display:flex;gap:3px;min-width:0;flex-shrink:1">
            <select class="sel-sm" style="padding:2px 17px 2px 5px;font-size:11px;background-position:right 4px center;background-size:9px 9px" data-dmg-slot="${i}" data-field="crit">
              <option value="是" ${ds.crit === '是' ? 'selected' : ''}>暴:是</option>
              <option value="否" ${ds.crit !== '是' ? 'selected' : ''}>暴:否</option>
            </select>
            <select class="sel-sm" style="padding:2px 17px 2px 5px;font-size:11px;background-position:right 4px center;background-size:9px 9px" data-dmg-slot="${i}" data-field="stun">
              <option value="是" ${ds.stun === '是' ? 'selected' : ''}>晕:是</option>
              <option value="否" ${ds.stun !== '是' ? 'selected' : ''}>晕:否</option>
            </select>
          </div>
        </div>

        <div class="field-row">
          <label>属性相性</label>
          <select class="sel-sm" data-dmg-slot="${i}" data-field="element">
            ${['有利', '通常', '不利'].map((el) => `<option value="${el}" ${ds.element === el ? 'selected' : ''}>${el}</option>`).join('')}
          </select>
        </div>

        <div class="field-row" style="gap:4px">
          <label title="饰品超附魔（按角色卡面全局记忆，任意队伍修改自动同步；已按职业过滤）">超附魔</label>
          <div style="display:flex;gap:3px;align-items:center;flex:1;min-width:0">
            <select class="sel-sm" style="flex:1;min-width:0;width:0;max-width:none;font-size:11px;padding:2px 17px 2px 5px;background-position:right 4px center;background-size:9px 9px" data-team-enchant-type="${i}" ${s.validCard ? '' : 'disabled'}>
              ${getOverEnchantsForProfession(s.profession, s.effectiveOverEnchant)
                .map(
                  (sp) =>
                    `<option value="${esc(sp.id)}" ${sp.id === s.effectiveOverEnchant ? 'selected' : ''}>${sp.offProfession ? '⚠️' : ''}${esc(sp.label)}${sp.scope !== '全' && sp.id !== '无' ? `(${sp.scope})` : ''}</option>`
                )
                .join('')}
            </select>
            <input type="number" min="0" class="num-xs" style="width:38px;flex-shrink:0;padding:1px 3px" data-team-enchant-val="${i}" value="${s.effectiveOverEnchantVal ?? 0}" ${!s.validCard || s.effectiveOverEnchant === '无' ? 'disabled' : ''}>
          </div>
        </div>

        <div style="margin-top:4px;padding-top:6px;border-top:1px dashed var(--border)">
          <div class="field-row dmg-stat-row">
            <span class="text-muted" title="出发基础ATK → 生效ATK（${s.usingCustomStats ? '自定义最终ATK，直通不叠加装备/附魔/Sister基础ATK%' : `自动：Sister基础ATK+${s.sisterBaseAtkPct}% / 附魔+${s.enchantAtkPct}%`}）">基础→有效</span>
            <span class="mono">${fmtNum(cr.baseAtk)}→<strong>${fmtNum(cr.effAtk)}</strong></span>
          </div>
          <div class="field-row dmg-stat-row"><span class="text-muted">ATK 倍率</span><strong class="mono">${Math.round(cr.atkMult * 100)}%</strong></div>
          ${
            s.validCard && (dmg.autoRaidMechCut !== false || cr.mechCut > 0 || cr.normalMechCut > 0)
              ? `<div class="field-row dmg-stat-row">
                  <span class="text-muted" title="${
                    cr.mechCutSource === 'manual'
                      ? '当前使用高级参数中的手动机制减伤覆写'
                      : `总力战 ${(state.raid?.round || 'r1').toUpperCase()} 自动机制减伤（${cr.isRaidAdv ? '有利属性/种族' : '非有利属性/种族'}；技能:${cr.skillRange || '单体'} / 普攻:单体）`
                  }">机制减伤${cr.mechCutSource === 'manual' ? '(手)' : ''}</span>
                  <span class="mono" style="color:${cr.mechCut >= 90 ? 'var(--red)' : cr.mechCut > 0 || cr.normalMechCut > 0 ? 'var(--gold)' : 'var(--green)'}">${
                    cr.mechCut === cr.normalMechCut ? `${cr.mechCut}%` : `技${cr.mechCut}% / 普${cr.normalMechCut}%`
                  }</span>
                </div>`
              : ''
          }
          ${s.cardKey === NEW_YEAR_KOUREI && s.activeSkill?.skill === 'EX2+' ? `<div class="field-row dmg-stat-row"><span>練気 × 60%</span><strong class="mono">${cr.skillTotalRate}%</strong></div>` : ''}
          <div class="field-row dmg-stat-row"><span class="text-muted">技能期望</span><strong class="mono text-gold">${fmtNum(cr.skillExp)}</strong></div>
          <div class="field-row dmg-stat-row"><span class="text-muted">最小～最大</span><span class="mono">${fmtCompact(cr.skillMin)}～${fmtCompact(cr.skillMax)}</span></div>
          <div class="field-row dmg-stat-row"><span class="text-muted">普攻期望</span><span class="mono text-green">${fmtNum(cr.normalExp)}</span></div>
        </div>
      </div>`;
    })
    .join('');

  // Advanced inputs table
  const advHtml = dmg.showAdvanced
    ? `<div class="table-wrap" style="margin-top:10px">
      <table class="data-table">
        <thead>
          <tr>
            <th>高级参数</th>
            ${res.charResults.map((c, i) => `<th>${i + 1}. ${esc(c.slot.char || '空位')}</th>`).join('')}
          </tr>
        </thead>
        <tbody>
          <tr><td>自身 ATK 加成%</td>${dmg.slots.map((ds, i) => `<td><input type="number" class="num-sm" data-dmg-slot="${i}" data-field="selfAtkBuff" value="${ds.selfAtkBuff ?? 0}"></td>`).join('')}</tr>
          <tr><td>蓄力 (+50% ATK)</td>${dmg.slots.map((ds, i) => `<td><select class="sel-sm" data-dmg-slot="${i}" data-field="charge"><option value="无" ${ds.charge !== '有' ? 'selected' : ''}>无</option><option value="有" ${ds.charge === '有' ? 'selected' : ''}>有</option></select></td>`).join('')}</tr>
          <tr><td title="留空=自动按蓄力/OH/EX1次数联动伤害与排轴RUSH；实时模式下仅当前步施放EX技能时可填并绑定技能，手填仅影响当前步伤害试算，不会修改EX轴RUSH、手动页或其他步骤">追加攻击次数 <span class="text-muted" style="font-size:11px">(${isTlMode ? `仅第 #${tlEv?.evalStep || 1} 步·空=自动` : '仅手动页·空=自动·不改排轴RUSH'})</span></td>${dmg.slots.map((ds, i) => {
            const curEvalStep = isTlMode && tlEv ? String(tlEv.evalStep) : '';
            const curSkillName = res.charResults[i]?.slot?.activeSkill?.skill || '';
            const tlHasExSkill = !isTlMode || Boolean(curSkillName);
            const stepEhRes = isTlMode && curEvalStep ? resolveStepExtraHitsEntry(ds, curEvalStep, curSkillName) : null;
            const hasStepEh = Boolean(tlHasExSkill && stepEhRes?.applied);
            const stepMismatch = tlHasExSkill ? (stepEhRes?.mismatch || res.charResults[i]?.slot?._stepExtraHitsMismatch || null) : null;
            const stepLegacyUnscoped = stepEhRes?.legacyUnscoped || res.charResults[i]?.slot?._stepExtraHitsLegacyUnscoped || null;
            const hasManualOnly = ds.manualExtraHits !== '' && ds.manualExtraHits != null;
            const hasLegacyGlobal = ds.extraHits !== '' && ds.extraHits != null;
            const hasSynced = !isTlMode && !hasManualOnly && Boolean(res.charResults[i]?.slot?._syncedExtraHitsApplied);
            const dispVal = isTlMode
              ? !tlHasExSkill
                ? ''
                : hasStepEh
                ? stepEhRes.value
                : !stepMismatch && !stepLegacyUnscoped && hasLegacyGlobal
                ? ds.extraHits
                : ''
              : hasManualOnly
              ? ds.manualExtraHits
              : hasSynced
              ? ds.syncedExtraHits
              : hasLegacyGlobal
              ? ds.extraHits
              : '';
            const subNote = isTlMode
              ? !tlHasExSkill
                ? stepLegacyUnscoped
                  ? `<div class="slot-face text-amber">旧档第#${curEvalStep}步值(${esc(stepLegacyUnscoped.val)})待选EX <button type="button" class="btn btn-xs" style="padding:0 4px;font-size:10px" data-clear-legacy-step-eh="${i}" data-eval-step="${curEvalStep}">清除</button></div>`
                  : '<div class="slot-face text-muted">仅EX技能可填</div>'
                : hasStepEh
                ? `<div class="slot-face text-green">仅第 #${curEvalStep} 步覆盖</div>`
                : stepLegacyUnscoped
                ? `<div class="slot-face text-amber">旧档值(${esc(stepLegacyUnscoped.val)})未绑技能 <button type="button" class="btn btn-xs" style="padding:0 4px;font-size:10px" data-apply-legacy-step-eh="${i}" data-eval-step="${curEvalStep}" data-eval-skill="${esc(curSkillName)}">套用${esc(curSkillName)}</button> <button type="button" class="btn btn-xs" style="padding:0 4px;font-size:10px" data-clear-legacy-step-eh="${i}" data-eval-step="${curEvalStep}">清除</button></div>`
                : stepMismatch
                ? `<div class="slot-face text-amber">原 ${esc(stepMismatch.origSkill)} 手填(${esc(stepMismatch.val)})改技未套用</div>`
                : hasLegacyGlobal
                ? '<div class="slot-face text-amber">旧档全局值(清空还原)</div>'
                : ''
              : hasSynced
              ? `${
                  ds.syncedExtraHitsMeta?.fromStepManual
                    ? `<div class="slot-face text-accent">同步第 #${ds.syncedExtraHitsMeta.step} 步手填</div>`
                    : `<div class="slot-face text-accent">同步快照${ds.syncedExtraHitsMeta?.step ? `(#${ds.syncedExtraHitsMeta.step})` : ''}</div>`
                }${
                  hasLegacyGlobal
                    ? `<div class="slot-face text-amber">旧档值(${esc(ds.extraHits)})已另存 <button type="button" class="btn btn-xs" style="padding:0 4px;font-size:10px" data-restore-legacy-eh="${i}">恢复旧档</button></div>`
                    : ''
                }`
              : !hasManualOnly && hasLegacyGlobal && ds._isLegacyExtraHits
              ? '<div class="slot-face text-amber">旧档值(清空还原)</div>'
              : '';
            return `<td><input type="number" min="0" step="1" class="num-sm" placeholder="${tlHasExSkill ? '自动' : '仅EX可填'}" ${tlHasExSkill ? '' : 'disabled'} title="${!tlHasExSkill ? '本步未施放 EX 技能（普攻/蓄力/空位），不可填写追加攻击次数' : hasSynced ? '来自 EX 轴同步的手动快照（仅对原技能生效，切回实时模式或切技能不会污染；清空可回退自动）' : isTlMode ? `留空=自动；手填仅影响当前第 #${curEvalStep} 步当前技能(${curSkillName})的伤害试算，不影响手动页、其他步骤与 EX 排轴 RUSH` : '留空=自动；仅作用于手动技能表模式，不影响实时轴模式与 EX 排轴 RUSH'}" data-dmg-slot="${i}" data-field="extraHits" ${curEvalStep ? `data-eval-step="${curEvalStep}"` : ''} ${curSkillName ? `data-eval-skill="${esc(curSkillName)}"` : ''} value="${dispVal}">${subNote}${res.charResults[i]?.slot?._extraHitsInvalid ? '<div class="slot-face text-red">仅限非负整数</div>' : ''}</td>`;
          }).join('')}</tr>
          <tr><td>超额治疗量% (OH)</td>${dmg.slots.map((ds, i) => `<td><input type="number" class="num-sm" data-dmg-slot="${i}" data-field="overheal" value="${ds.overheal ?? 200}"></td>`).join('')}</tr>
          <tr><td>消耗 EX 槽 (EX)</td>${dmg.slots.map((ds, i) => `<td><input type="number" class="num-sm" data-dmg-slot="${i}" data-field="consumedEx" value="${ds.consumedEx ?? 500}"></td>`).join('')}</tr>
          <tr><td>倍率成长次数 (USE)</td>${dmg.slots.map((ds, i) => `<td><input type="number" class="num-sm" data-dmg-slot="${i}" data-field="useCount" value="${ds.useCount ?? 3}"></td>`).join('')}</tr>
          <tr><td>饰品超附魔 / 数值 (按卡面同步)</td>${res.charResults.map((cr, i) => `<td>
            <select class="sel-sm" data-team-enchant-type="${i}" ${cr.slot.validCard ? '' : 'disabled'}>
              ${getOverEnchantsForProfession(cr.slot.profession, cr.slot.effectiveOverEnchant)
                .map((sp) => `<option value="${esc(sp.id)}" ${sp.id === cr.slot.effectiveOverEnchant ? 'selected' : ''}>${sp.offProfession ? '⚠️' : ''}${esc(sp.label)}${sp.scope !== '全' && sp.id !== '无' ? `(${sp.scope})` : ''}</option>`)
                .join('')}
            </select>
            <input type="number" class="num-xs" data-team-enchant-val="${i}" value="${cr.slot.effectiveOverEnchantVal ?? 0}" ${!cr.slot.validCard || cr.slot.effectiveOverEnchant === '无' ? 'disabled' : ''}>
          </td>`).join('')}</tr>
          <tr><td>通常附魔 3 槽 (按卡面同步·不重复)</td>${res.charResults.map((cr, i) => {
            const ns = cr.slot.enchants?.normalSlots || [{ type: '无', val: 0 }, { type: '无', val: 0 }, { type: '无', val: 0 }];
            return `<td>${ns.map((sl, ni) => `<div style="display:flex;gap:2px;margin-bottom:2px">
              <select class="sel-sm" style="font-size:10.5px;padding:2px 18px 2px 4px" data-team-norm-type="${i}" data-norm-idx="${ni}" ${cr.slot.validCard ? '' : 'disabled'}>
                ${getAvailableNormalEnchants(ns, ni).map((sp) => `<option value="${esc(sp.id)}" ${sp.id === sl.type ? 'selected' : ''}>${esc(sp.label)}</option>`).join('')}
              </select>
              <input type="number" min="0" step="0.5" class="num-xs" style="width:38px;padding:1px 2px" data-team-norm-val="${i}" data-norm-idx="${ni}" value="${sl.val}" ${!cr.slot.validCard || sl.type === '无' ? 'disabled' : ''}>
            </div>`).join('')}<div class="slot-face">${cr.slot.usingCustomStats ? '自定义最终ATK/HP（跳过基础%重算）' : `基ATK+${cr.slot.enchantAtkPct}% / 基HP+${cr.slot.enchantHpPct}% / Sis+${cr.slot.sisterBaseAtkPct}%`}</div></td>`;
          }).join('')}</tr>
          <tr><td>敌方机制减伤% (空=自动)</td>${dmg.slots.map((ds, i) => {
            const cr = res.charResults[i];
            const autoPh = cr ? `自动${cr.mechCut}%` : '自动';
            return `<td><input type="number" min="0" max="100" class="num-sm" placeholder="${autoPh}" data-dmg-slot="${i}" data-field="mechCut" value="${ds.mechCut ?? ''}"><div class="slot-face">${cr?.mechCutSource === 'manual' ? `手改 ${cr.mechCut}%` : `自动: 技${cr?.mechCut ?? 0}% / 普${cr?.normalMechCut ?? 0}%`}</div></td>`;
          }).join('')}</tr>
          <tr><td>敌方减伤% (抵消易伤)</td>${dmg.slots.map((ds, i) => `<td><input type="number" class="num-sm" data-dmg-slot="${i}" data-field="enemyReduction" value="${ds.enemyReduction ?? 0}"></td>`).join('')}</tr>
          <tr><td>角色站位 (1~5)</td>${dmg.slots.map((ds, i) => `<td><input type="number" min="1" max="5" class="num-xs" data-dmg-slot="${i}" data-field="position" value="${ds.position ?? i + 1}"></td>`).join('')}</tr>
          <tr><td>敌人数覆盖 (空=全局)</td>${dmg.slots.map((ds, i) => `<td><input type="number" min="1" max="5" placeholder="${dmg.enemyCount}" class="num-xs" data-dmg-slot="${i}" data-field="enemyOverride" value="${ds.enemyOverride ?? ''}"></td>`).join('')}</tr>
          <tr><td>手填合击专用增幅%</td>${dmg.slots.map((ds, i) => `<td><input type="number" class="num-sm" data-dmg-slot="${i}" data-field="unisonBonus" value="${ds.unisonBonus ?? 0}"> <span class="slot-face">自动+${res.charResults[i].autoUniBonus}%</span></td>`).join('')}</tr>
        </tbody>
      </table>
    </div>`
    : '';

  // Calculation multiplier & per-enemy breakdown
  const detailsHtml = dmg.showDetails
    ? `<div class="table-wrap" style="margin-top:10px">
      <table class="data-table">
        <thead>
          <tr>
            <th>角色</th><th class="text-right">总倍率%×段数</th><th class="text-right">RUSH%</th><th class="text-right">暴伤%</th>
            <th class="text-right">属性%</th><th class="text-right">眩晕%</th><th class="text-right">BOOST%</th>
            <th class="text-right">独立乘区%</th><th class="text-right">目标标记%</th><th class="text-right">目标净易伤%</th>
          </tr>
        </thead>
        <tbody>
          ${res.charResults
            .map((c) => {
              const tgtIdx = (c.targetEnemy || res.targetGlobalNum) - 1;
              const pe = c.perEnemy[tgtIdx] || { markPct: 0, vulnPct: 0 };
              const cZh = c.slot?.char && dbIndex.getCharZh ? dbIndex.getCharZh(c.slot.char) : '';
              return `<tr>
                <td title="${esc(c.slot.char || '空位')}${cZh && cZh !== c.slot.char ? `（${esc(cZh)}）` : ''}"><strong>${esc(c.slot.char || '空位')}</strong>${cZh && cZh !== c.slot.char ? ` <span class="zh-sub-inline">${esc(cZh)}</span>` : ''}</td>
                <td class="mono text-right">${c.slot.activeSkill?.notesRate || c.perEnemy.some(e => e.lilyStatus) ? `目标敌${c.targetEnemy} · ` : ''}${c.skillTotalRate}% × ${c.skillHits} (${esc(c.skillRange)}${c.slot?._unknownRange ? (c.skillRange === 'ノーツ范围' ? ' ⚠️按目标估算(R3按范围)' : ' ⚠️按单体估算') : ''})</td>
                <td class="mono text-right">${c.rushPct}%</td>
                <td class="mono text-right">${c.critPct}%</td>
                <td class="mono text-right">${c.elemPct}%</td>
                <td class="mono text-right">${c.stunPct}%</td>
                <td class="mono text-right">${c.boostPct}%</td>
                <td class="mono text-right">${c.jSidePct.toFixed(1)}%</td>
                <td class="mono text-right">${pe.markPct}%</td>
                <td class="mono text-right">${pe.vulnPct}%</td>
              </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    </div>`
    : '';

  const uni = res.unison;

  // Timeline-CT control bar, Real Buff Coverage table & Full-Axis Step Damage Overview
  let timelineBannerHtml = '';
  let buffCoverageCardHtml = '';
  if (isTlMode && tlEv) {
    let activeStepTitle = '';
    const stepOpts = tlSteps
      .map((st) => {
        const acts = (st.actions || []).map((a) => `${CIRCLED[a.slotIdx] || ''}${a.char}:${a.executed}`).join(' ');
        const lbl = `#${st.step} (T${st.totalCt}CT) · ${st.targetEnemy ? '敌' + st.targetEnemy + ' · ' : ''}${acts || '无行动'}`;
        const sel = st.step === tlEv.evalStep ? 'selected' : '';
        if (sel) activeStepTitle = lbl;
        return `<option value="${st.step}" ${sel}>${esc(lbl)}</option>`;
      })
      .join('');
    const evalStepObj = tlSteps.find((st) => st.step === tlEv.evalStep) || null;
    const orderChain = evalStepObj?.isUnisonWaitStep
      ? '<span class="badge badge-cyan">🤝 本步执行 Unison 合流等待（留 0CT 等待后方队友，不进行攻击）</span>'
      : tlEv.execOrder.length > 0
        ? tlEv.execOrder
            .map((si, idx) => {
              const s = res.partyMeta.slots[si];
              const act = s?.timelineAction?.executed || '普攻';
              return `<span class="badge ${idx === 0 ? 'badge-gold' : 'badge-blue'}">${idx + 1}. ${CIRCLED[si]}${esc(s?.char || '')} ${esc(act)}</span>`;
            })
            .join(' → ')
        : '<span class="text-muted">本步无行动</span>';

    timelineBannerHtml = `
      <div class="card" style="padding:10px 12px;margin-bottom:12px;border-color:rgba(99,140,255,0.45);background:linear-gradient(180deg,var(--accent-soft),var(--bg-card))">
        <div class="toolbar" style="justify-content:space-between;gap:8px">
          <div class="toolbar" style="gap:6px;flex-wrap:wrap">
            <strong>⏱️ 结算节点:</strong>
            <button class="btn btn-xs" id="btn-dmg-tl-prev" ${tlEv.evalStep <= 1 ? 'disabled' : ''}>◀ 上步</button>
            <select class="sel-sm" id="sel-dmg-tl-step" style="max-width:360px" title="${esc(activeStepTitle)}">${stepOpts}</select>
            <button class="btn btn-xs" id="btn-dmg-tl-next" ${tlEv.evalStep >= tlEv.totalSteps ? 'disabled' : ''}>下步 ▶</button>
            <button class="btn btn-xs" id="btn-dmg-tl-last" ${dmg.timelineEvalStep === '' ? 'disabled' : ''}>末步 (#${tlEv.totalSteps})</button>
          </div>
          <div class="toolbar" style="gap:6px">
            <span class="badge badge-green">存活 Buff: ${tlEv.liveBuffCount} 条</span>
            ${(tlEv.unmetBuffCount || 0) > 0 ? `<span class="badge badge-amber">条件未满足: ${tlEv.unmetBuffCount} 条</span>` : ''}
            ${tlEv.expiredBuffCount > 0 ? `<span class="badge badge-muted">已过期: ${tlEv.expiredBuffCount} 条</span>` : ''}
            <span class="badge badge-blue">T=${tlEv.evalCt}CT · RUSH ${tlEv.rushAfter}</span>
            <button class="btn btn-xs" data-nav="exloop">⚡ 调整 EX 轴</button>
          </div>
        </div>
        <div style="margin-top:6px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px">
          <span class="text-muted">出手顺位（同拍后动吃前动Buff）：</span>${orderChain}
        </div>
      </div>`;

    const buffRowsHtml = (tlEv.buffEntries || [])
      .map((be) => {
        const isAlive = be.liveLayers > 0;
        const isUnmet = !isAlive && (be.unmetCasts || 0) > 0;
        const isExpiring = isAlive && be.minRemCt != null && be.minRemCt <= 3;
        const remTxt =
          !isAlive && !isUnmet
            ? '<span class="text-muted">已过期</span>'
            : be.minRemCt != null
            ? be.minRemCt === be.maxRemCt
              ? `<span class="${isUnmet ? 'text-muted' : isExpiring ? 'text-gold' : 'text-green'}">余 ${be.minRemCt}CT</span>`
              : `<span class="${isUnmet ? 'text-muted' : isExpiring ? 'text-gold' : 'text-green'}">余 ${be.minRemCt}～${be.maxRemCt}CT</span>`
            : `<span class="${isUnmet ? 'text-muted' : 'text-accent'}">${esc(be.durationLabel)}</span>`;
        const statusBadge = isUnmet
          ? `<span class="badge badge-amber" title="${esc(be.unmetReason || '当前无适用目标')}">条件未满足</span>`
          : !isAlive
          ? '<span class="badge badge-muted">已过期</span>'
          : isExpiring
          ? '<span class="badge badge-amber">将过期</span>'
          : '<span class="badge badge-green">生效中</span>';
        const contribTxt = isAlive
          ? `+${Number.isInteger(be.liveContrib) ? be.liveContrib : Math.round(be.liveContrib * 100) / 100}%`
          : '0%';
        const perTxt = `${Number.isInteger(be.samplePerCast) ? be.samplePerCast : Math.round(be.samplePerCast * 100) / 100}%`;
        const layerTxt = be.isFixedOne
          ? isAlive
            ? `生效 (共${be.totalCasts}次)`
            : isUnmet
            ? `未触发 (共${be.totalCasts}次)`
            : `0 / ${be.totalCasts}`
          : be.phase === 'passive'
          ? isUnmet
            ? '未触发'
            : '常驻'
          : `${be.liveLayers} / ${be.totalCasts} 层`;
        const condCellHtml = `${esc(be.conditionLabel)}${
          isUnmet && be.unmetReason ? ` <span class="text-amber">(${esc(be.unmetReason)})</span>` : ''
        }`;
        return `<tr style="${isAlive ? '' : isUnmet ? 'opacity:0.78' : 'opacity:0.52'}">
          <td><strong>${esc(be.sourceLabel)}</strong></td>
          <td><span class="badge">${esc(be.type)}</span></td>
          <td class="mono text-right">${perTxt}</td>
          <td class="mono text-center">${esc(be.durationLabel)}</td>
          <td class="mono text-center">${layerTxt}</td>
          <td class="mono text-center">${remTxt}</td>
          <td class="mono text-right"><strong class="${isAlive ? 'text-gold' : 'text-muted'}">${contribTxt}</strong></td>
          <td style="font-size:11.5px">${condCellHtml}</td>
          <td class="text-center">${statusBadge}</td>
        </tr>`;
      })
      .join('');

    const axisRowsHtml = (tlEv.stepSummaries || [])
      .map((ss) => {
        const activeRow = ss.step === tlEv.evalStep;
        return `<tr class="${activeRow ? 'is-loop-hit' : ''}" style="cursor:pointer" data-dmg-tl-jump="${ss.step}">
          <td class="mono text-center"><strong>#${ss.step}</strong> <span class="text-muted">T${ss.totalCt}</span></td>
          <td style="font-size:11.5px">${ss.targetEnemy ? `<span class="badge badge-blue">敌${ss.targetEnemy}</span> ` : ''}${esc(ss.actionsLabel)}</td>
          <td class="mono text-center">${ss.rushAfter}</td>
          <td class="mono text-center">${ss.liveBuffCount}</td>
          <td class="mono text-right">${ss.peakAtkPct ? `${ss.peakAtkPct}%` : '-'}</td>
          <td class="mono text-right">${fmtCompact(ss.skillExp)}</td>
          <td class="mono text-right">${fmtCompact(ss.normalExp)}</td>
          <td class="mono text-right">${fmtCompact(ss.unisonExp)}</td>
          <td class="mono text-right"><strong class="text-gold">${fmtCompact(ss.grandTotalExp)}</strong></td>
        </tr>`;
      })
      .join('');

    buffCoverageCardHtml = `
      <div class="card">
        <div class="card-header" style="margin-bottom:${dmg.showBuffCoverage || dmg.showAxisOverview ? '8px' : '0'}">
          <div>
            <h3 class="card-title">⏱️ 实时 Buff 持续时间与覆盖明细（# ${tlEv.evalStep} · T=${tlEv.evalCt}CT）</h3>
            <div class="text-muted" style="font-size:11.5px">每条效果按自身真实 CT 独立计时（如 10CT 暴伤与 15CT 加攻分别过期；Heal Drive 按 25CT 逐层过期）</div>
          </div>
          <div class="toolbar" style="gap:6px">
            <button class="btn btn-xs ${dmg.showBuffCoverage ? 'btn-primary' : ''}" id="btn-toggle-buff-cov">${dmg.showBuffCoverage ? '收起 Buff 覆盖 ▲' : '展开 Buff 覆盖 ▼'}</button>
            <button class="btn btn-xs ${dmg.showAxisOverview ? 'btn-primary' : ''}" id="btn-toggle-axis-overview">📈 全轴逐动伤害 (${tlEv.totalSteps}步)</button>
          </div>
        </div>
        ${
          dmg.showBuffCoverage
            ? `<div class="table-wrap" style="max-height:46vh;overflow-y:auto">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Buff 来源</th><th>类型</th><th class="text-right">单层</th><th class="text-center">持续</th>
                      <th class="text-center">存活 / 总释</th><th class="text-center">剩余 CT</th><th class="text-right">当前合计</th><th>覆盖对象</th><th class="text-center">状态</th>
                    </tr>
                  </thead>
                  <tbody>${buffRowsHtml || '<tr><td colspan="9" class="text-muted text-center">截至本步暂无 Buff 生效</td></tr>'}</tbody>
                </table>
              </div>`
            : ''
        }
        ${
          dmg.showAxisOverview && tlEv.stepSummaries
            ? `<div style="margin-top:10px;padding-top:10px;border-top:1px dashed var(--border)">
                <div class="toolbar" style="justify-content:space-between;margin-bottom:6px;font-size:12px">
                  <strong>📈 全轴累计期望总伤害: <span class="text-gold mono">${fmtCompact(tlEv.axisGrandTotal)}</span> (${fmtNum(tlEv.axisGrandTotal)})</strong>
                  ${tlEv.peakStep ? `<span class="text-muted">最高爆发步: <strong>#${tlEv.peakStep.step} (T${tlEv.peakStep.totalCt}CT)</strong> · ${fmtCompact(tlEv.peakStep.grandTotalExp)}（点击任意行切换节点）</span>` : ''}
                </div>
                <div class="table-wrap" style="max-height:42vh;overflow-y:auto">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th class="text-center">步/CT</th><th>本步出手</th><th class="text-center">RUSH</th><th class="text-center">存活Buff</th>
                        <th class="text-right">最高ATK%</th><th class="text-right">技能期望</th><th class="text-right">普攻期望</th><th class="text-right">合击期望</th><th class="text-right">本步总伤</th>
                      </tr>
                    </thead>
                    <tbody>${axisRowsHtml}</tbody>
                  </table>
                </div>
              </div>`
            : ''
        }
      </div>`;
  } else if (!isTlMode && syncDiffNotice) {
    const fmtDelta = (v) => `${v >= 0 ? '+' : ''}${fmtNum(v)}`;
    const items = [];
    if (syncDiffNotice.dSkill !== 0) items.push(`技能 ${fmtDelta(syncDiffNotice.dSkill)}`);
    if (syncDiffNotice.dNormal !== 0) items.push(`普攻 ${fmtDelta(syncDiffNotice.dNormal)}`);
    if (syncDiffNotice.dUnison !== 0) items.push(`合击 ${fmtDelta(syncDiffNotice.dUnison)}`);
    timelineBannerHtml = `
      <div class="verdict-banner ct_ok_ex_short" id="banner-sync-diff" style="margin-bottom:12px;font-size:12px;flex-wrap:wrap;gap:8px">
        <span>ℹ️ 当前为从 EX 轴第 #${syncDiffNotice.evalStep} 步 (T=${syncDiffNotice.evalCt}CT) 同步的<strong>静态手动表</strong>：因手动模式使用同一份静态增益（不区分“普攻在 EX 施放前”与“多人同拍先后顺位”），结果与原实时轴存在结构性差额（${items.join(' · ')}，总伤 ${fmtDelta(syncDiffNotice.dTotal)}，原实时轴 ${fmtNum(syncDiffNotice.liveTotal)}）。如需按该步真实时序算伤请切回「⚡ EX轴实时CT」。</span>
        <div class="toolbar" style="gap:6px">
          <button class="btn btn-xs btn-primary" data-dmg-source="timeline">⚡ 切回实时CT</button>
          <button class="btn btn-xs" id="btn-dismiss-sync-diff">知道了</button>
        </div>
      </div>`;
  }

  const legacyEhList = Array.isArray(state._legacyExtraHitsNotice) ? state._legacyExtraHitsNotice : [];
  const legacyEhBannerHtml =
    legacyEhList.length > 0
      ? `<div class="card" style="padding:9px 12px;margin-bottom:12px;border-color:rgba(245,166,35,0.55);background:var(--amber-soft)">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;font-size:12px">
            <div>
              <strong>旧版存档检查提示：</strong>检测到旧版存档/备份中存在预设的「追加攻击次数」（${legacyEhList
                .map((x) =>
                  x.isLegacyStep
                    ? `${esc(x.teamName)} 槽${x.slotIndex + 1} ${esc(x.char)} 第#${esc(x.step)}步=${esc(x.value)}（未绑定技能，已暂挂待确认）`
                    : `${esc(x.teamName)} 槽${x.slotIndex + 1} ${esc(x.char)}=${esc(x.value)}${x.isSyncProneCard ? '（可能为旧版同步遗留）' : ''}`
                )
                .join('、')}）。为避免误删您的手填值，已原样保留；请展开「高级参数 → 追加攻击次数」确认适用技能或清空不需要的值。
            </div>
            <button class="btn btn-xs" id="btn-dismiss-legacy-eh">知道了</button>
          </div>
        </div>`
      : '';

  return `
    <div class="page-header page-header-stacked">
      <div>
        <h1 class="page-title">🎯 伤害与合击计算</h1>
        <p class="page-desc">${
          isTlMode
            ? '与「技能登记」共享模式：EX 轴实时 CT 模式按真实剩余 CT 与同拍顺位核算 Buff 覆盖与伤害。'
            : '与「技能登记」共享模式：手动技能表模式按手动登记次数结算伤害（对齐 Excel v2.1.5 口径）。'
        }</p>
      </div>
      <div class="toolbar">
        <div class="tabs" style="margin:0">
          <button class="tab-btn ${isTlMode ? 'active' : ''}" style="padding:5px 10px;font-size:12px" data-dmg-source="timeline" title="依据 EX 循环排轴的真实 CT 独立计算 Buff 持续时间与覆盖">⚡ EX轴实时CT</button>
          <button class="tab-btn ${!isTlMode ? 'active' : ''}" style="padding:5px 10px;font-size:12px" data-dmg-source="manual" title="使用技能登记表的手动释放次数，精确对齐 Excel v2.1.5">📝 手动技能表</button>
        </div>
        <label>阵容: <select id="sel-active-team" class="sel-sm">${teamOptions}</select></label>
        <label>敌人数:
          <select class="sel-sm" data-dmg-global="enemyCount">
            ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${res.enemyCountGlobal === n ? 'selected' : ''}>${n}</option>`).join('')}
          </select>
        </label>
          <label>${isTlMode ? '默认目标' : '攻击目标'}
          <select class="sel-sm" data-dmg-global="target">
              ${Array.from({ length: res.enemyCountGlobal }, (_, idx) => `敌${idx + 1}`).map((t) => `<option value="${t}" ${`敌${isTlMode ? res.defaultTargetNum ?? res.targetGlobalNum : res.targetGlobalNum}` === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </label>
          ${isTlMode && tlEv?.targetOverride != null ? `<span class="badge badge-gold">第 ${tlEv.evalStep} 步指定敌${res.targetGlobalNum}</span>` : ''}
          ${!isTlMode && dmg.syncedTarget && res.defaultTargetNum !== res.targetGlobalNum ? `<span class="badge badge-blue" title="已带入同步步的攻击目标。手动改选会更新 EX 轴的默认目标。">同步目标 · EX 轴默认敌${res.defaultTargetNum}</span>` : ''}
      </div>
        ${renderEnemyNotes(res, team, dmg)}
      ${renderNewYearConditions(res, state)}
    </div>

    <div id="dmg-results">
    ${legacyEhBannerHtml}
    ${timelineBannerHtml}

    <div class="kpi-grid">
      <div class="kpi-box gold">
        <div class="kpi-label">技能期望伤害合计</div>
        <div class="kpi-val">${fmtCompact(res.totals.skillExp)}</div>
        <div class="kpi-sub mono">${fmtNum(res.totals.skillExp)}</div>
      </div>
      <div class="kpi-box green">
        <div class="kpi-label">普攻期望伤害合计</div>
        <div class="kpi-val">${fmtCompact(res.totals.normalExp)}</div>
        <div class="kpi-sub mono">${fmtNum(res.totals.normalExp)}</div>
      </div>
      <div class="kpi-box accent">
        <div class="kpi-label">合击期望伤害 (${uni.count}人)</div>
        <div class="kpi-val">${fmtCompact(uni.exp)}</div>
        <div class="kpi-sub mono">${uni.status === '可计算' ? fmtNum(uni.exp) : esc(uni.status)}</div>
      </div>
      <div class="kpi-box purple">
        <div class="kpi-label">综合期望总伤害（联动总力战分数）</div>
        <div class="kpi-val">${fmtCompact(res.totals.grandTotalExp)}</div>
        <div class="kpi-sub mono">${fmtNum(res.totals.grandTotalExp)}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">五人出手与伤害预览</h3>
        <div class="toolbar" style="gap:8px;font-size:12px;flex-wrap:wrap">
          <label style="display:inline-flex;align-items:center;gap:3px" title="与总力战削盾页实时联动：R1/R2非有利90%减伤；R3非有利单体100%/全体90%、有利单体50%/全体0%">
            轮次
            <select class="sel-sm" data-raid="round">
              <option value="r1" ${(state.raid?.round || 'r1') === 'r1' ? 'selected' : ''}>R1</option>
              <option value="r2" ${state.raid?.round === 'r2' ? 'selected' : ''}>R2</option>
              <option value="r3" ${state.raid?.round === 'r3' ? 'selected' : ''}>R3</option>
            </select>
          </label>
          <label style="display:inline-flex;align-items:center;gap:3px" title="总力战有利条件1（属性或种族，与削盾/EX循环联动）">
            有利1
            <select class="sel-sm" data-raid="adv1">
              ${['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'].map((v) => `<option value="${v}" ${(state.raid?.adv1 || '') === v ? 'selected' : ''}>${v || '无'}</option>`).join('')}
            </select>
          </label>
          <label style="display:inline-flex;align-items:center;gap:3px" title="总力战有利条件2（属性或种族，与削盾/EX循环联动）">
            有利2
            <select class="sel-sm" data-raid="adv2">
              ${['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'].map((v) => `<option value="${v}" ${(state.raid?.adv2 || '') === v ? 'selected' : ''}>${v || '无'}</option>`).join('')}
            </select>
          </label>
          <label style="display:inline-flex;align-items:center;gap:4px" title="默认开启：R1/R2 非有利属性/种族90%减伤；R3 非有利单体100%/全体90%、有利单体50%/全体0%（普攻按单体、合击按领队全体；可在高级参数单槽手改覆写）">
            <input type="checkbox" data-dmg-bool="autoRaidMechCut" ${dmg.autoRaidMechCut !== false ? 'checked' : ''}>
            自动机制减伤
          </label>
          <label style="display:inline-flex;align-items:center;gap:4px" title="开启后自动将编队 Sister 1 / Sister 2 的チームスキル（加攻/暴伤/有利/ラッシュ倍率等）计入伤害，已在技能表手工登记时自动去重">
            <input type="checkbox" data-dmg-bool="autoSisterPassive" ${dmg.autoSisterPassive !== false ? 'checked' : ''}>
            自动套用 Sister 编队效果
          </label>
          ${
            isTlMode
              ? `<button class="btn btn-xs ${state.exLoop?.maxInitCounters ? 'btn-green-active' : ''}" id="btn-toggle-max-counters" title="实战排后半段轴专用：开启后默认将所有累加型技能、新春晴餅(10)、爆裂LV(10)、各觉醒计数及累计型Sister拉满">🔥 初始计数拉满: ${state.exLoop?.maxInitCounters ? '开' : '关'}</button>`
              : ''
          }
          ${(() => {
            const validPartyCount = (res.partyMeta?.slots || []).filter((sl) => sl.validCard).length;
            const shownMainAttrCount = validPartyCount === 0 ? 0 : res.partyMeta.effectiveMainAttrCount;
            const shownTotalAttrCount = validPartyCount === 0 ? 0 : res.partyMeta.totalAttrCount;
            return `<span class="text-muted" title="${esc(
              `主属性 ${shownMainAttrCount} 色` +
                (validPartyCount > 0 && res.partyMeta.subAttrAddedCount ? ` + 副属性新增 ${res.partyMeta.subAttrAddedCount}` : '') +
                (validPartyCount > 0 && res.partyMeta.attrCountFromAcc ? ` + 饰品 ${res.partyMeta.attrCountFromAcc} (${(res.partyMeta.accAttrCards || []).map((c) => c.char).join('、')})` : '') +
                (validPartyCount > 0 && res.partyMeta.attrCountFromSkills ? ` + 技能 ${res.partyMeta.attrCountFromSkills}` : '')
            )}">Sister: <strong>${esc(team.sister1 || '无')}</strong> / <strong>${esc(team.sister2 || '无')}</strong> · 异属性: <strong>${shownTotalAttrCount}/6</strong>${
              validPartyCount > 0 && res.partyMeta.attrCountFromAcc > 0
                ? ` <span class="badge badge-gold" style="font-size:10.5px;padding:0 5px">饰品+${res.partyMeta.attrCountFromAcc}(${esc((res.partyMeta.accAttrCards || []).map((c) => c.char).join('/'))})</span>`
                : ''
            }${
              res.healDrive && res.healDrive.atkBonus > 0
                ? ` <span class="badge badge-green" style="font-size:10.5px;padding:0 5px">💚HD +${res.healDrive.atkBonus}% ATK(${res.healDrive.layers}层)</span>`
                : ''
            }</span>`;
          })()}
        </div>
      </div>
      ${
        (res.autoSisterEffects && res.autoSisterEffects.length > 0) || res.autoEnlightenment
          ? `<div class="auto-eff-banner">
              <strong>🌟 自动生效:</strong>
              ${(res.autoSisterEffects || [])
                .map((ae) => `<span class="badge badge-green">${esc(ae.face)}: ${ae.slots.map((sl) => `${esc(sl.type)}+${Number.isInteger(sl.contrib) ? sl.contrib : Math.round(sl.contrib * 100) / 100}%${sl.refUsed !== 1 ? `(${sl.value}%×${sl.refUsed})` : ''}`).join(' / ')}</span>`)
                .join('')}
              ${
                res.autoEnlightenment
                  ? `<span class="badge badge-gold">✨ ${esc(res.autoEnlightenment.char)} 天啓LV${res.autoEnlightenment.lv}（默认满级：晕伤+${res.autoEnlightenment.stunBonus}% / EX1加攻50%）</span>`
                  : ''
              }
              <span class="text-muted">${team.autoBaseStats ? '（基础ATK%已自动计入出发面板）' : '（当前为手动面板模式，基础ATK%请按需在阵容页开启自动推算）'}</span>
            </div>`
          : ''
      }
      <div class="slot-grid-5">${slotCards}</div>
    </div>

    ${buffCoverageCardHtml}

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">🤝 合击（ユニゾンアタック）</h3>
        <div class="toolbar">
          ${
            isTlMode
              ? `<span class="badge badge-gold">领队: ${uni.leaderIndex + 1}. ${esc(uni.leaderName || '空')}</span>
                 <span class="badge">合击 RUSH: ${uni.rush ?? tlEv?.rushAfter ?? 0}</span>`
              : `<label>领队列号:
                  <select class="sel-sm" data-uni="leader">
                    ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${Number(dmg.unison.leader) === n ? 'selected' : ''}>${n}. ${esc(res.partyMeta.slots[n - 1]?.char || '空')}</option>`).join('')}
                  </select>
                </label>
                <label>合击 RUSH: <input type="number" min="0" class="num-xs" data-uni="rush" value="${dmg.unison.rush ?? 101}"></label>`
          }
          <span class="badge ${uni.status === '可计算' ? 'badge-green' : 'badge-amber'}">${esc(uni.status)}</span>
          <span class="badge badge-blue">人数补正 ×${uni.headMult} · 合击增幅 +${uni.bonusSum}%</span>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>敌目标</th><th class="text-right">标记%</th><th class="text-right">净易伤%</th><th class="text-right">属性倍率%</th><th class="text-right">眩晕倍率%</th><th class="text-right">机制减伤%</th><th class="text-right">合击期望伤害</th></tr>
          </thead>
          <tbody>
            ${uni.enemies
              .slice(0, Number(dmg.enemyCount) || 5)
              .map(
                (ue) => `<tr>
                <td>敌 ${ue.enemy}</td>
                <td class="mono text-right">${ue.markPct}%</td>
                <td class="mono text-right">${ue.vulnPct}%</td>
                <td class="mono text-right">${ue.elemPct}%</td>
                <td class="mono text-right">${ue.stunPct}%</td>
                <td class="mono text-right">${ue.cut}%</td>
                <td class="mono text-right"><strong>${fmtNum(ue.exp)}</strong></td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-header" style="margin-bottom:0">
        <h3 class="card-title">高级输入与乘区明细</h3>
        <div class="toolbar">
          <button class="btn btn-sm" id="btn-toggle-adv">${dmg.showAdvanced ? '收起高级参数 ▲' : '展开高级参数 ▼'}</button>
          <button class="btn btn-sm" id="btn-toggle-details">${dmg.showDetails ? '收起乘区明细 ▲' : '展开乘区明细 ▼'}</button>
        </div>
      </div>
      ${advHtml}
      ${detailsHtml}
    </div>
    </div>
  `;
}
