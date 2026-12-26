// Raid Shield View + Raid Score View + Card/Skill/Sister Library & Help/Backup/Changelog View
import { ACC_ATTR_COUNT_CARDS, APP_AUTHOR, APP_AUTHOR_HANDLE, APP_VERSION, ATTACK_TYPES, ATTRIBUTES, BELONGINGS, DATA_DATE, GROWTH_TIER_KEYS, PROFESSIONS, RACES, formatAccessoryStatTags, getEffectiveStar, getStarAbilitySpec, resolveCardStarAbility, resolveCardTierStats } from '../engine/constants.js';
import { CHANGELOG_ENTRIES, CHANGELOG_KINDS } from '../changelog.js';
import { parseSubAttrGrants, resolveSkillHealSpec } from '../engine/damageEngine.js';
import { evaluateRaid, evaluateRaidScore, getExecutableRaidActionsForCard, getRowActingSlotIndices, isRaidSlotAdvantage, normalizeShieldLen, resolveRaidRowLeaderSlot, resolveRaidTimelinePlan } from '../engine/raidEngine.js';
import { parseSisterLoopSpec, simulateTimeline } from '../engine/exLoopEngine.js';

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function fmtNum(n) {
  if (n == null || !Number.isFinite(Number(n))) return '-';
  return Math.round(Number(n)).toLocaleString('en-US');
}

export function renderRaidPage(ctx) {
  const { dbIndex, state, damageEval, baseDamageEval, timelineForDamage } = ctx;
  const raid = state.raid;
  const team = state.teams[state.activeTeamIndex] || state.teams[0];
  const linkEx = Boolean(raid.linkExLoop);
  const maxShield1Len = normalizeShieldLen(raid.shield1Len, 10);
  const maxShield2Len = normalizeShieldLen(raid.shield2Len, 10);
  const anchorMode = raid.anchorMode === 'start' ? 'start' : 'end';
  const timeline = linkEx ? (timelineForDamage || simulateTimeline(dbIndex, team, state.exLoop, baseDamageEval || damageEval, raid)) : null;
  const linkedPlan = linkEx ? resolveRaidTimelinePlan(dbIndex, damageEval, timeline, raid) : null;
  const mapped = linkedPlan ? linkedPlan.mapped : null;
  const effectiveRows = linkEx ? mapped.rows : raid.rows;
  const res = linkedPlan
    ? linkedPlan.evaluation
    : evaluateRaid(dbIndex, damageEval, { ...raid, shield1Len: maxShield1Len, shield2Len: maxShield2Len, rows: effectiveRows });
  const shield1Len = linkedPlan ? linkedPlan.effectiveShield1Len : res.break1UsedCt != null ? Math.min(maxShield1Len, res.break1UsedCt) : maxShield1Len;
  const shield2Len = linkedPlan ? linkedPlan.effectiveShield2Len : res.break2UsedCt != null ? Math.min(maxShield2Len, res.break2UsedCt) : maxShield2Len;
  const earlyBreak1 = res.break1UsedCt != null && res.break1UsedCt < maxShield1Len;
  const earlyBreak2 = raid.round === 'r3' && res.break2UsedCt != null && res.break2UsedCt < maxShield2Len;
  const slots = damageEval.partyMeta.slots;
  const advChoices = ['', ...ATTRIBUTES, ...RACES];

  const pct1 = res.shield1Max > 0 ? Math.min(100, Math.round((res.shield1Cut / res.shield1Max) * 100)) : 0;
  const pct2 = res.shield2Max > 0 ? Math.min(100, Math.round((res.shield2Cut / res.shield2Max) * 100)) : 0;

  const CIRCLED = ['①', '②', '③', '④', '⑤'];
  const neededSteps = linkEx ? res.windowLen : raid.round === 'r3' ? 3 + shield1Len + shield2Len : 2 + shield1Len;
  const tlStepCount = timeline?.steps?.length || 0;
  const shieldLenOpts = (curLen) =>
    [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
      .map((n) => `<option value="${n}" ${n === curLen ? 'selected' : ''}>${n} CT${n === 10 ? ' (满盾)' : ''}</option>`)
      .join('');
  const s1Desc = `${shield1Len}盾${earlyBreak1 ? '(提前破)' : ''}`;
  const s2Desc = `${shield2Len}盾${earlyBreak2 ? '(提前破)' : ''}`;
  const windowBreakdown =
    raid.round === 'r3'
      ? `盾前1+${s1Desc}+盾间1+${s2Desc}+盾后1`
      : `盾前1+${s1Desc}+盾后1`;
  const coverageWarn =
    linkEx && mapped && mapped.anchorCt != null
      ? anchorMode === 'end' && mapped.windowStartCt < (mapped.firstTimelineCt ?? 1)
        ? `提示：EX 排轴起于 T${mapped.firstTimelineCt ?? 1}，尚不足以完整覆盖 ${neededSteps}CT 窗口（可调短盾长或在 EX 循环增加步数）`
        : anchorMode === 'start' && mapped.windowEndCt > (mapped.lastTimelineCt ?? 0)
        ? `提示：EX 排轴止于 T${mapped.lastTimelineCt ?? 0}，尚未覆盖到盾后 1CT（T${mapped.windowEndCt}），可在 EX 循环增加步数或调短盾长`
        : ''
      : '';
  const nameFreq = new Map();
  for (const s of slots) {
    if (s?.validCard && s.char) nameFreq.set(s.char, (nameFreq.get(s.char) || 0) + 1);
  }
  const fmtSlotLeaderLabel = (ci) => {
    const s = slots[ci];
    if (!s?.validCard) return '';
    const dup = (nameFreq.get(s.char) || 0) >= 2 && s.face;
    return `${CIRCLED[ci]}${s.char}${dup ? `（${s.face}）` : ''}`;
  };
  const anchorFallbackWarn =
    linkEx && mapped?.anchorFallback
      ? `第 ${mapped.requestedAnchorStep} 步暂不可用（当前排轴仅 ${tlStepCount} 步），当前按第 #${mapped.anchorStepNum ?? '-'} 步结算（扩回步数后自动恢复）`
      : '';
  const bulkChoice = raid.bulkLeaderChoice ?? '__auto_adv__';
  const bulkLeaderOpts = [
    `<option value="__auto_adv__" ${bulkChoice === '__auto_adv__' ? 'selected' : ''}>⭐ 自动优先有利角色（全行）</option>`,
    ...slots
      .map((s, ci) => {
        if (!s.validCard) return '';
        const isAdv = isRaidSlotAdvantage(s, raid.subAttr?.[ci], raid.adv1, raid.adv2);
        return `<option value="${ci}" ${String(bulkChoice) === String(ci) ? 'selected' : ''}>${esc(fmtSlotLeaderLabel(ci))}${isAdv ? ' ★有利' : ''}</option>`;
      })
      .filter(Boolean),
  ].join('');

  const rowsHtml = res.rows
    .filter((r) => r.active && (linkEx || !r.afterBreak))
    .map((r) => {
      const rowData = effectiveRows[r.index] || { leader: '', actions: ['', '', '', '', ''] };
      const actingSlots = getRowActingSlotIndices(rowData, slots, dbIndex);
      const actCells = [0, 1, 2, 3, 4]
        .map((ci) => {
          const s = slots[ci];
          const cur = rowData.actions?.[ci] || '';
          if (!s.validCard) return '<td class="text-muted">-</td>';
          if (linkEx) {
            return `<td class="text-center" style="font-size:12px">
              ${cur ? `<span class="badge ${cur.startsWith('EX2') ? 'badge-gold' : cur.startsWith('EX1') ? 'badge-blue' : ''}" style="font-size:11px;padding:1px 6px">${esc(cur)}</span>` : '<span class="text-muted">—</span>'}
              ${r.perChar[ci] > 0 ? `<div class="slot-face mono text-green">+${r.perChar[ci]}</div>` : ''}
            </td>`;
          }
          const skOpts = ['', '普通攻击', ...getExecutableRaidActionsForCard(dbIndex, s.cardKey)];
          const hasInvalidCur = Boolean(cur) && !skOpts.includes(cur);
          return `<td>
            <select class="sel-sm" data-raid-row="${r.index}" data-slot="${ci}" style="max-width:115px">
              ${hasInvalidCur ? `<option value="${esc(cur)}" selected>⚠️无效·${esc(cur)}</option>` : ''}
              ${skOpts.map((op) => `<option value="${esc(op)}" ${op === cur ? 'selected' : ''}>${esc(op || '—')}</option>`).join('')}
            </select>
            ${r.perChar[ci] > 0 ? `<div class="slot-face mono text-green">+${r.perChar[ci]}</div>` : ''}
          </td>`;
        })
        .join('');

      const srcBadge =
        linkEx && rowData.sourceStep != null
          ? `<div class="slot-face mono text-muted">← #${rowData.sourceStep} (T${rowData.sourceCt})</div>`
          : linkEx && rowData.sourceCt != null
          ? `<div class="slot-face mono text-muted">T${rowData.sourceCt}（空CT）</div>`
          : '';

      // Filter leader selector strictly to units acting on this CT!
      let leaderCellHtml = '<span class="text-muted">—</span>';
      if (actingSlots.length > 0) {
        const actingSet = new Set(actingSlots);
        const resolvedLeadIdx = resolveRaidRowLeaderSlot(rowData, slots, actingSet);
        if (linkEx) {
          const curLeadIdx = resolvedLeadIdx >= 0 ? resolvedLeadIdx : actingSlots[0];
          if (actingSlots.length >= 2 && rowData.sourceStep != null) {
            leaderCellHtml = `<select class="sel-sm" data-raid-ex-leader="${rowData.sourceStep}" title="仅列出当 CT 行动的单位；修改同步更新 EX 循环该步领队">
              ${actingSlots
                .map((ci) => {
                  const isAdv = isRaidSlotAdvantage(slots[ci], raid.subAttr?.[ci], raid.adv1, raid.adv2, rowData, ci);
                  return `<option value="${ci}" ${ci === curLeadIdx ? 'selected' : ''}>${esc(fmtSlotLeaderLabel(ci))}${isAdv ? '★' : ''}</option>`;
                })
                .join('')}
            </select>`;
          } else {
            const isAdv = isRaidSlotAdvantage(slots[curLeadIdx], raid.subAttr?.[curLeadIdx], raid.adv1, raid.adv2, rowData, curLeadIdx);
            leaderCellHtml = `<span style="font-size:12px">${esc(fmtSlotLeaderLabel(curLeadIdx))}${isAdv ? '<span class="text-gold">★</span>' : ''}</span>`;
          }
        } else {
          leaderCellHtml = `<select class="sel-sm" data-raid-leader="${r.index}" title="仅显示当 CT 有行动的单位（按槽位精确区分同名不同卡面）">
            <option value="" ${resolvedLeadIdx < 0 ? 'selected' : ''}>—</option>
            ${actingSlots
              .map((ci) => {
                const isAdv = isRaidSlotAdvantage(slots[ci], raid.subAttr?.[ci], raid.adv1, raid.adv2);
                return `<option value="${ci}" ${ci === resolvedLeadIdx ? 'selected' : ''}>${esc(fmtSlotLeaderLabel(ci))}${isAdv ? '★' : ''}</option>`;
              })
              .join('')}
          </select>`;
        }
      }

      const rowCls = r.isPlanning
        ? 'raid-row-plan'
        : r.brokeHere
        ? 'raid-row-break'
        : r.afterBreak
        ? 'raid-row-after'
        : '';
      const stepFraction = !r.isPlanning && r.shieldStep != null
        ? ` <span class="text-muted" style="font-size:10.5px">(${r.shieldStep}/${r.phase === 1 ? shield1Len : shield2Len})</span>`
        : '';
      const remBadge = r.brokeHere
        ? (r.unisonBreak
          ? `<div class="text-green" style="font-size:11px">合击破盾 · 合击前余 ${r.beforeUnison}</div>`
          : '<div style="font-size:11px;color:var(--red)">普攻或技能破盾</div>')
        : r.afterBreak
        ? '<span class="text-muted" style="font-size:10.5px;margin-left:4px">已破</span>'
        : '';

      return `<tr class="${rowCls}">
        <td class="mono"><strong>${esc(r.label)}</strong>${stepFraction}${srcBadge}</td>
        <td>${leaderCellHtml}</td>
        ${actCells}
        <td class="mono text-right">${r.isPlanning ? '<span class="text-muted">规划</span>' : `<strong>${fmtNum(r.cut)}</strong>${r.unisonCut ? `<div class="slot-face text-gold">合+${r.unisonCut}</div>` : ''}`}</td>
        <td class="mono text-right">${r.isPlanning ? '-' : `<strong class="${r.remaining === 0 ? 'text-green' : ''}">${fmtNum(r.remaining)}</strong>${remBadge}`}</td>
      </tr>`;
    })
    .join('');

  const teamOptions = state.teams
    .map((t, idx) => `<option value="${idx}" ${idx === state.activeTeamIndex ? 'selected' : ''}>${esc(t.name)}</option>`)
    .join('');

  return `
      <div class="page-header">
      <div>
        <h1 class="page-title">🛡️ 总力战削盾排轴</h1>
        <p class="page-desc">护盾最长 10CT，提前破盾时自动直接转入盾间 / 盾后 1CT（无需打满 10CT），并实时在 EX 循环时间轴中标注盾内 CT</p>
      </div>
      <div class="toolbar">
        <label>阵容: <select id="sel-active-team" class="sel-sm">${teamOptions}</select></label>
        <label>轮次:
          <select class="sel-sm" data-raid="round">
            ${['r1', 'r2', 'r3'].map((r) => `<option value="${r}" ${raid.round === r ? 'selected' : ''}>${r.toUpperCase()}</option>`).join('')}
          </select>
        </label>
        <label>有利1:
          <select class="sel-sm" data-raid="adv1">
            ${advChoices.map((a) => `<option value="${a}" ${raid.adv1 === a ? 'selected' : ''}>${a || '无'}</option>`).join('')}
          </select>
        </label>
        <label>有利2:
          <select class="sel-sm" data-raid="adv2">
            ${advChoices.map((a) => `<option value="${a}" ${raid.adv2 === a ? 'selected' : ''}>${a || '无'}</option>`).join('')}
          </select>
        </label>
        <label>怪物数: <input type="number" min="1" max="5" class="num-xs" data-raid="enemies" value="${raid.enemies}"></label>
      </div>
    </div>

    <div class="card ex-compact-card" style="display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px">
        <div class="toolbar" style="gap:9px;font-size:12.5px">
          <label style="display:inline-flex;align-items:center;gap:5px;font-weight:700;color:${linkEx ? 'var(--green)' : 'var(--text)'}">
            <input type="checkbox" data-raid-bool="linkExLoop" ${linkEx ? 'checked' : ''}>
            🔗 实时引用 EX 循环排轴
          </label>
          <label title="每面护盾最长为 10CT；提前破盾会自动立即转入盾间/盾后 1CT，也可调低上限用于测算限 CT 破盾">
            ${raid.round === 'r3' ? '一盾上限' : '盾长上限'}:
            <select class="sel-sm" id="sel-raid-shield1-len" data-raid-len="shield1Len">${shieldLenOpts(maxShield1Len)}</select>
          </label>
          ${
            raid.round === 'r3'
              ? `<label title="r3 第二面护盾最长为 10CT；提前破盾会自动立即转入盾后 1CT">
                  二盾上限:
                  <select class="sel-sm" id="sel-raid-shield2-len" data-raid-len="shield2Len">${shieldLenOpts(maxShield2Len)}</select>
                </label>`
              : ''
          }
          ${
            linkEx
              ? `<label title="尾动对齐：以 EX 循环末步（或指定步）对齐盾后 1CT；首动对齐：以指定步对齐盾前 1CT 向后推演">
                  对齐基准:
                  <select class="sel-sm" id="sel-raid-anchor-mode" data-raid="anchorMode">
                    <option value="end" ${anchorMode === 'end' ? 'selected' : ''}>尾动 → 盾后1CT</option>
                    <option value="start" ${anchorMode === 'start' ? 'selected' : ''}>首动 → 盾前1CT</option>
                  </select>
                </label>
                <label title="${anchorMode === 'start' ? `留空=默认以 EX 循环第 #1 步对齐盾前 1CT；也可指定任意步号` : `留空=默认以 EX 循环最后一动(#${tlStepCount})对齐盾后 1CT；也可指定任意步号`}">
                  ${anchorMode === 'start' ? '盾前1CT步号' : '盾后1CT步号'}:
                  <input type="number" id="inp-raid-anchor-step" min="1" max="80" placeholder="${anchorMode === 'start' ? '首步#1' : `末步#${tlStepCount}`}" class="num-xs" style="width:86px;text-align:center" data-raid-opt="anchorStep" value="${raid.anchorStep ?? ''}">
                </label>
                ${anchorFallbackWarn ? `<span class="badge badge-amber" id="badge-raid-anchor-fallback" style="font-size:11px" title="${esc(anchorFallbackWarn)}">⚠️ 第${mapped.requestedAnchorStep}步暂不可用，当前用#${mapped.anchorStepNum ?? '-'}</span>` : ''}`
              : `<span class="badge">总轴长 ${neededSteps}CT（${windowBreakdown} · 手动模式）</span>`
          }
        </div>
        <div class="toolbar" style="gap:6px">
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px" title="统一修改每行领队（指定角色时仅修改该角色有出手的 CT 行；选择「自动优先有利」则每行自动选吃有利的角色为领队）">
            统一领队:
            <select class="sel-sm" id="sel-raid-bulk-leader" data-raid="bulkLeaderChoice">${bulkLeaderOpts}</select>
          </label>
          <button class="btn btn-xs btn-gold" id="btn-raid-apply-bulk-leader">👑 统一改领队</button>
          <button class="btn btn-xs btn-primary" id="btn-raid-copy-from-ex" title="按当前轴长将 EX 循环映射结果拷贝写入削盾表并切为独立手动编辑">📥 拷贝为手动表</button>
          <button class="btn btn-xs" id="btn-raid-clear">清空手动表</button>
          <button class="btn btn-xs" data-nav="exloop" title="返回 EX 循环工作台调整排轴">⚡ 调 EX 轴</button>
        </div>
      </div>
      ${
        linkEx
          ? `<div class="toolbar" style="gap:8px;font-size:12px">
              <span class="badge badge-blue">总窗口 ${neededSteps}CT（${windowBreakdown}）· #${mapped?.anchorStepNum ?? '-'}(T${mapped?.anchorCt ?? '-'}) → ${anchorMode === 'start' ? '盾前1CT' : '盾后1CT'} · T${mapped?.windowStartCt ?? '-'}～T${mapped?.windowEndCt ?? '-'}（命中 ${mapped?.mappedCount || 0} 行动CT）</span>
              ${anchorFallbackWarn ? `<span class="badge badge-amber">${esc(anchorFallbackWarn)}</span>` : ''}
              ${coverageWarn ? `<span class="badge badge-amber">${esc(coverageWarn)}</span>` : ''}
            </div>`
          : ''
      }
    </div>

    <div class="kpi-grid">
      <div class="kpi-box ${res.shield1Rem === 0 ? 'green' : 'accent'}">
        <div class="kpi-label">第一护盾 (${fmtNum(res.shield1Max)} · ${earlyBreak1 ? `提前 ${shield1Len}CT 破盾` : `${shield1Len}CT轴`})</div>
        <div class="kpi-val">${fmtNum(res.shield1Cut)} / ${fmtNum(res.shield1Max)}</div>
        <div class="prog-track" style="margin:6px 0"><div class="prog-fill" style="width:${pct1}%"></div></div>
        <div class="kpi-sub" style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap">
          <span>剩余 ${fmtNum(res.shield1Rem)} · ${res.firstBreak1 != null ? `第 ${res.break1UsedCt} CT ${res.rows[res.break1UsedCt].unisonBreak ? '合击破盾' : '普攻或技能破盾'}（原剩余 ${res.firstBreak1} CT）` : `尚未破盾（已排 ${shield1Len}CT）`}</span>
          ${
            earlyBreak1
              ? `<span class="badge badge-green" style="font-size:10.5px;padding:1px 6px">已自动直转${raid.round === 'r3' ? '盾间1CT' : '盾后1CT'}</span>`
              : ''
          }
        </div>
      </div>
      ${
        raid.round === 'r3'
          ? `<div class="kpi-box ${res.shield2Rem === 0 ? 'green' : 'gold'}">
              <div class="kpi-label">第二护盾 r3 (${fmtNum(res.shield2Max)} · ${earlyBreak2 ? `提前 ${shield2Len}CT 破盾` : `${shield2Len}CT轴`})</div>
              <div class="kpi-val">${fmtNum(res.shield2Cut)} / ${fmtNum(res.shield2Max)}</div>
              <div class="prog-track" style="margin:6px 0"><div class="prog-fill" style="width:${pct2}%"></div></div>
              <div class="kpi-sub" style="display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap">
                <span>剩余 ${fmtNum(res.shield2Rem)} · ${res.firstBreak2 != null ? `第 ${res.break2UsedCt} CT ${res.rows[11 + res.break2UsedCt].unisonBreak ? '合击破盾' : '普攻或技能破盾'}（原剩余 ${res.firstBreak2} CT）` : `尚未破盾（已排 ${shield2Len}CT）`}</span>
                ${
                  earlyBreak2
                    ? `<span class="badge badge-green" style="font-size:10.5px;padding:1px 6px">已自动直转盾后1CT</span>`
                    : ''
                }
              </div>
            </div>`
          : ''
      }
    </div>

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">总力战专用副属性（仅作用于本页有利属性判定）</h3>
        <div class="toolbar">
          ${[0, 1, 2, 3, 4]
            .map(
              (i) => `<label style="font-size:12px">${i + 1}.${esc(slots[i]?.char || '空')}:
              <select class="sel-sm" data-raid-sub="${i}">
                <option value="">无</option>
                ${ATTRIBUTES.map((a) => `<option value="${a}" ${raid.subAttr?.[i] === a ? 'selected' : ''}>${a}</option>`).join('')}
              </select>
            </label>`
            )
            .join('')}
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table raid-sheet">
          <thead>
            <tr>
              <th>CT</th><th>领队</th>
              ${slots
                .map(
                  (s, i) => {
                    const sZh = s.char && dbIndex.getCharZh ? dbIndex.getCharZh(s.char) : '';
                    return `<th class="ex-th-slot" draggable="true" data-slot-drag="${i}" title="${esc(s.char || '空位')}${sZh && sZh !== s.char ? `（${esc(sZh)}）` : ''} ｜ 拖拽或点 ◀/▶ 调整站位（同步 EX 循环与阵容）">
                    <div class="ex-th-slot-inner">
                      <button class="slot-mv-btn" data-slot-move="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="向左换位">◀</button>
                      <span class="ex-th-slot-name">${i + 1}. ${esc(s.char || '空')}</span>
                      <button class="slot-mv-btn" data-slot-move="${i}" data-dir="1" ${i === 4 ? 'disabled' : ''} title="向右换位">▶</button>
                    </div>
                  </th>`;
                  }
                )
                .join('')}
              <th class="text-right">本 CT 削盾</th><th class="text-right">剩余盾</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}

export function renderScorePage(ctx) {
  const { state, damageEval } = ctx;
  const sc = state.score;
  const res = evaluateRaidScore(damageEval, sc);
  const teamOptions = state.teams
    .map((t, idx) => `<option value="${idx}" ${idx === state.activeTeamIndex ? 'selected' : ''}>${esc(t.name)}</option>`)
    .join('');

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">🏆 总力战分数计算</h1>
        <p class="page-desc">实时联动伤害表期望总伤与阵容 5 人 HP；严格校验正整数与 Round（按阵容独立保存）</p>
      </div>
      <div class="toolbar">
        <label>阵容: <select id="sel-active-team" class="sel-sm">${teamOptions}</select></label>
        <label>轮次:
          <select class="sel-sm" data-raid="round">
            <option value="r1" ${(state.raid?.round || 'r1') === 'r1' ? 'selected' : ''}>R1</option>
            <option value="r2" ${state.raid?.round === 'r2' ? 'selected' : ''}>R2</option>
            <option value="r3" ${state.raid?.round === 'r3' ? 'selected' : ''}>R3</option>
          </select>
        </label>
        <label>有利1:
          <select class="sel-sm" data-raid="adv1">
            ${['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'].map((v) => `<option value="${v}" ${(state.raid?.adv1 || '') === v ? 'selected' : ''}>${v || '无'}</option>`).join('')}
          </select>
        </label>
        <label>有利2:
          <select class="sel-sm" data-raid="adv2">
            ${['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'].map((v) => `<option value="${v}" ${(state.raid?.adv2 || '') === v ? 'selected' : ''}>${v || '无'}</option>`).join('')}
          </select>
        </label>
      </div>
    </div>

    <div class="beat-grid">
      <div class="card">
        <div class="card-header"><h3 class="card-title">⚙️ 战斗参数设定</h3></div>
        <div class="field-row" style="margin-bottom:8px"><label>当前 Round</label>
          <select class="sel-sm" data-score="round">
            <option value="">（留空）</option>
            ${['r1', 'r2', 'r3'].map((r) => `<option value="${r}" ${sc.round === r ? 'selected' : ''}>${r}</option>`).join('')}
          </select>
        </div>
        <div class="field-row" style="margin-bottom:8px"><label>过关秒数 (正整数)</label><input type="number" min="1" class="num-sm" data-score="clearSec" value="${sc.clearSec ?? ''}"></div>
        <div class="field-row" style="margin-bottom:8px"><label>最大 Rush 数</label><input type="number" min="0" class="num-sm" data-score="maxRush" value="${sc.maxRush ?? ''}"></div>
        <div class="field-row" style="margin-bottom:8px"><label>Rocket Start (1=是/0=否)</label><select class="sel-sm" data-score="rocketStart"><option value="1" ${Number(sc.rocketStart) === 1 ? 'selected' : ''}>1 (Perfect)</option><option value="0" ${Number(sc.rocketStart) !== 1 ? 'selected' : ''}>0 (否)</option></select></div>
        <div class="field-row" style="margin-bottom:8px"><label>Unison 参与人数</label><input type="number" min="0" class="num-sm" data-score="unisonMembers" value="${sc.unisonMembers ?? ''}"></div>
        <div class="field-row" style="margin-bottom:8px"><label>Rumble 胜利数</label><input type="number" min="0" class="num-sm" data-score="rumbleWins" value="${sc.rumbleWins ?? ''}"></div>
        <div class="field-row" style="margin-bottom:8px"><label>Break 次数 (空=按Round自动)</label><input type="number" min="0" placeholder="${res.breakCount ?? ''}" class="num-sm" data-score="breakCount" value="${sc.breakCount ?? ''}"></div>
        <div class="field-row" style="margin-bottom:8px"><label>挑战次数 (正整数)</label><input type="number" min="1" class="num-sm" data-score="challenges" value="${sc.challenges ?? ''}"></div>
        <div class="field-row" style="margin-bottom:8px"><label>是否 Overheal</label><select class="sel-sm" data-score="overheal"><option value="0" ${Number(sc.overheal) !== 1 ? 'selected' : ''}>0 (否)</option><option value="1" ${Number(sc.overheal) === 1 ? 'selected' : ''}>1 (是 ×3)</option></select></div>
        <div class="field-row" style="margin-bottom:8px"><label>行动次数 (本轮实际正整数)</label><input type="number" min="1" class="num-sm" data-score="actionCount" value="${sc.actionCount ?? ''}"></div>
        <div class="field-row" style="margin-bottom:8px"><label>最大伤害覆盖 (空=自动联动)</label><input type="number" min="0" placeholder="自动" style="width:130px;text-align:right" class="mono" data-score="maxDmgOverride" value="${sc.maxDmgOverride ?? ''}"></div>
        <div class="field-row"><label>Overkill 伤害覆盖 (空=同上)</label><input type="number" min="0" placeholder="自动" style="width:130px;text-align:right" class="mono" data-score="overkillOverride" value="${sc.overkillOverride ?? ''}"></div>
        <div style="margin-top:12px;padding-top:10px;border-top:1px dashed var(--border);font-size:12px;color:var(--text-muted)">
          <div>联动 5 人基础 HP 和: <strong class="mono">${fmtNum(res.hpSum)}</strong></div>
          <div>联动期望伤害合计: <strong class="mono">${fmtNum(res.maxDmg)}</strong></div>
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">📊 12 项分数明细</h3></div>
        <div class="kpi-box ${res.errors?.length ? 'red' : 'gold'}" style="margin-bottom:14px;text-align:center">
          <div class="kpi-label">◆ 总力战合计分数${res.hpSum === 0 && res.maxDmg === 0 ? '（空阵容 · 仅按参数试算）' : ''}</div>
          <div class="kpi-val ${res.errors?.length ? 'text-red' : 'text-gold'}" style="font-size:28px">${res.total != null ? fmtNum(res.total) : res.errors?.length ? esc(res.errors[0]) : '（请检查必填项与 Round）'}</div>
        </div>
        <div class="table-wrap">
          <table class="data-table score-table">
            <tbody>
              ${res.items
                .map(
                  (it) => `<tr>
                  <td>${esc(it.label)}</td>
                  <td class="mono text-right"><strong>${it.value != null ? fmtNum(it.value) : '<span class="text-red">无效/留空</span>'}</strong></td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

const LIB_ATK_TYPE_ICON = { 斬撃: '⚔️', 打撃: '🥊', 魔法: '✨' };
const LIB_EFFECT_TYPE_OPTS = ['加攻', '暴伤', '易伤', '标记', '属性伤害', '眩晕加算', '别枠被伤', '别枠乘算', '合击增幅', '属性计数'];
const LIB_BELONGING_OPTS = [...BELONGINGS, '所属なし'];

function renderLibAttackTypeBadge(attackType, compact = false) {
  if (!attackType) return '';
  const icon = LIB_ATK_TYPE_ICON[attackType] || '';
  const style = compact ? ' style="font-size:10.5px;padding:1px 5px"' : '';
  return `<span class="badge atk-${esc(attackType)}"${style}>${icon}${esc(attackType)}</span>`;
}

function buildPageWindow(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, idx) => idx + 1);
  const pages = [1];
  const left = Math.max(2, current - 2);
  const right = Math.min(total - 1, current + 2);
  if (left > 2) pages.push('…');
  for (let p = left; p <= right; p++) pages.push(p);
  if (right < total - 1) pages.push('…');
  pages.push(total);
  return pages;
}

function renderLibPagination(total, rawPage, rawPageSize, pos = 'top', noteHtml = '') {
  const pageSize = [0, 30, 50, 100].includes(Number(rawPageSize)) ? Number(rawPageSize) : 50;
  const effectiveSize = pageSize > 0 ? pageSize : Math.max(1, total);
  const totalPages = Math.max(1, Math.ceil(total / effectiveSize));
  const safePage = Math.max(1, Math.min(totalPages, Math.floor(Number(rawPage) || 1)));
  const startIdx = total > 0 ? (safePage - 1) * effectiveSize : 0;
  const endIdx = Math.min(total, startIdx + effectiveSize);

  const rangeText =
    total === 0
      ? '共 <strong>0</strong> 条匹配记录（可放宽筛选条件或点击「重置筛选」）'
      : `显示第 <strong>${startIdx + 1}–${endIdx}</strong> 条 / 共 <strong>${total}</strong> 条${
          totalPages > 1 ? `（第 ${safePage} / ${totalPages} 页）` : ''
        }`;

  const pageBtns =
    totalPages > 1
      ? `<button class="lib-pager-btn" data-lib-page="1" data-lib-pager-pos="${pos}" ${safePage <= 1 ? 'disabled' : ''} title="首页">«</button>
         <button class="lib-pager-btn" data-lib-page="${Math.max(1, safePage - 1)}" data-lib-pager-pos="${pos}" ${safePage <= 1 ? 'disabled' : ''} title="上一页">‹</button>
         ${buildPageWindow(safePage, totalPages)
           .map((p) =>
             p === '…'
               ? '<span class="lib-pager-ellipsis">…</span>'
               : `<button class="lib-pager-btn ${p === safePage ? 'active' : ''}" data-lib-page="${p}" data-lib-pager-pos="${pos}">${p}</button>`
           )
           .join('')}
         <button class="lib-pager-btn" data-lib-page="${Math.min(totalPages, safePage + 1)}" data-lib-pager-pos="${pos}" ${safePage >= totalPages ? 'disabled' : ''} title="下一页">›</button>
         <button class="lib-pager-btn" data-lib-page="${totalPages}" data-lib-pager-pos="${pos}" ${safePage >= totalPages ? 'disabled' : ''} title="末页">»</button>`
      : '';

  const sizeSel = `<select class="sel-sm" data-lib-pagesize="${pos}" title="每页显示条数" style="padding:2px 20px 2px 7px;font-size:11.5px">
    <option value="30" ${pageSize === 30 ? 'selected' : ''}>30 条/页</option>
    <option value="50" ${pageSize === 50 ? 'selected' : ''}>50 条/页</option>
    <option value="100" ${pageSize === 100 ? 'selected' : ''}>100 条/页</option>
    <option value="0" ${pageSize === 0 ? 'selected' : ''}>全部显示</option>
  </select>`;

  const html = `<div class="lib-pager lib-pager-${pos}">
    <div>${rangeText}${noteHtml ? ` <span style="opacity:0.85">· ${noteHtml}</span>` : ''}</div>
    <div class="lib-pager-ctrl">${sizeSel}${pageBtns}</div>
  </div>`;

  return { html, startIdx, endIdx, safePage, totalPages };
}

function matchSkillSlotFilter(sk, slotFilter) {
  if (!slotFilter) return true;
  const label = String(sk.skill || '');
  if (slotFilter === 'sister') return Boolean(sk.isSister);
  if (sk.isSister) return false;
  if (slotFilter === 'EX1') return /^EX1(?!\+)(?:$|（|\()/.test(label);
  if (slotFilter === 'EX1+') return /^EX1\+/.test(label);
  if (slotFilter === 'EX2') return /^EX2(?!\+)(?:$|（|\()/.test(label);
  if (slotFilter === 'EX2+') return /^EX2\+/.test(label);
  if (slotFilter === 'state') return !/^EX[12]/.test(label);
  return true;
}

function matchSisterSpeed(chargeSpeed, speedFilter) {
  if (!speedFilter) return true;
  const s = String(chargeSpeed || '');
  if (speedFilter === 'fast6') return /^0?6\b/.test(s);
  if (speedFilter === 'mid9') return /^0?9/.test(s);
  if (speedFilter === 'std12') return /^12/.test(s);
  if (speedFilter === 'slow15') return /^15/.test(s);
  return true;
}

function matchSisterTag(sis, loopSpec, sisTag, tsSkill, actSkill) {
  if (!sisTag) return true;
  const allTxt = `${sis.passiveText || ''} ${sis.trigger || ''} ${sis.activeText || ''}`;
  const tags = [...(loopSpec?.passiveTags || []), ...(loopSpec?.activeTags || [])].join(' ');
  if (sisTag === 'notes') {
    const hasActNotes = Array.isArray(loopSpec?.activeEffects) && loopSpec.activeEffects.some((e) => e.kind === 'notes_advance' || String(e.kind || '').startsWith('warp_'));
    return hasActNotes || /ノーツ.*前|前方移動|ACTバーに強制移動|タイムライン上1の位置|前から2番目の味方と同じ位置/.test(allTxt);
  }
  if (sisTag === 'ct') return Boolean(loopSpec?.passives?.ctShortenPct || loopSpec?.activeEffects?.ctShorten?.length) || /行動CT.*短縮|CT短縮/.test(allTxt);
  if (sisTag === 'exGain') return Boolean(loopSpec?.passives?.initEx || loopSpec?.activeEffects?.exGain || loopSpec?.passives?.exUp) || /EXゲージ.*(?:増加|回復|アップ)|EX上昇/.test(allTxt);
  if (sisTag === 'uniEx') return Boolean(loopSpec?.passives?.unisonExPct) || /ユニゾンアタック.*(?:EX|ダメージ)/.test(allTxt) || /合击/.test(tags);
  if (sisTag === 'atk') return /ATKを.*アップ|基礎ATK/.test(allTxt);
  if (sisTag === 'crit') return /クリティカル.*倍率|クリティカル率/.test(allTxt);
  if (sisTag === 'vuln') return /被ダメージを.*増加|被ダメージ.*アップ/.test(allTxt);
  if (sisTag === 'charge') return /チャージ/.test(allTxt);
  if (sisTag === 'cumulative') return isLibSisterCumulativeOrRush(sis, tsSkill, actSkill);
  return true;
}

function isLibSkillCumulative(s) {
  if (!s) return false;
  if (s.isSister && s.title === 'ルルカ【Xmas】' && s.skill === 'チームスキル') return true;
  return (s.effects || []).some((e) => String(e.caliber || '').includes('累加型'));
}

function isLibSisterCumulativeOrRush(sis, tsSkill, actSkill) {
  if (!sis) return false;
  if (sis.name === 'ルルカ【Xmas】') return true;
  const allEffs = [...(tsSkill?.effects || []), ...(actSkill?.effects || [])];
  if (allEffs.some((e) => /累加|RUSH/i.test(String(e.caliber || '')))) return true;
  return /発動するたび|ラッシュ数|RUSH/i.test(`${sis.passiveText || ''} ${sis.activeText || ''}`);
}

function resolveLibSkillStarPreview(card, skill, viewTier = 'C3') {
  if (!card || !skill || skill.isSister) return null;
  const spec = getStarAbilitySpec(card.key);
  if (!spec) return null;
  const ua = resolveCardStarAbility(card.key, viewTier);
  if (!ua) return null;

  const rawSkill = String(skill.skill || '');
  const baseSkill = rawSkill.split('（')[0];
  const matchesList = (list) => Array.isArray(list) && (list.includes(rawSkill) || list.includes(baseSkill));
  const isStateSkill = !/^EX[12]/.test(baseSkill);

  let affected = false;
  let rateDelta = 0;
  let hitsDelta = 0;

  for (const d of ua.skillEffectDeltas || []) {
    if (matchesList(d.skills)) affected = true;
  }
  for (const d of ua.skillRateDeltas || []) {
    if (matchesList(d.skills)) {
      affected = true;
      rateDelta += Number(d.deltaFrom5 || 0);
    }
  }
  for (const d of ua.skillHitsDeltas || []) {
    if (matchesList(d.skills)) {
      affected = true;
      hitsDelta += Number(d.deltaFrom5 || 0);
    }
  }
  for (const d of ua.skillDurationDeltas || []) {
    if (matchesList(d.skills)) affected = true;
  }
  for (const d of ua.loopExUpDurationDelta || []) {
    if (matchesList(d.skills)) affected = true;
  }
  if (ua.exAbsorbRecoveryDelta && matchesList(ua.exAbsorbRecoveryDelta.skills)) {
    affected = true;
  }
  if (ua.stateTransitionCostReduceDelta && matchesList(ua.stateTransitionCostReduceDelta.skills)) {
    affected = true;
  }
  if (spec.abyssBombPushDelta && ['EX1', 'EX2', 'EX2+'].includes(baseSkill)) {
    affected = true;
  }
  if (isStateSkill) {
    const hasStateScaling =
      (spec.stateDurationDeltas && Object.keys(spec.stateDurationDeltas).length > 0) ||
      Boolean(spec.awakeCtShortenDelta) ||
      Boolean(spec.awakeCritDelta) ||
      Boolean(spec.awakeCritPerStrikeDelta) ||
      Boolean(spec.starMarkInitSeals) ||
      Boolean(spec.flameZoneInitFrontLine) ||
      Boolean(spec.startSashaMochi) ||
      Boolean(spec.startEnlightenmentLv) ||
      Boolean(spec.initAwakeGauge);
    if (hasStateScaling) affected = true;
  }

  if (!affected) return null;

  const baseRate5 = Number(skill.rate || 0);
  const baseHits5 = Number(skill.hits || 1);
  const previewRate = rateDelta !== 0 ? Math.max(0, baseRate5 + rateDelta) : baseRate5;
  const previewHits = hitsDelta !== 0 ? Math.max(1, baseHits5 + hitsDelta) : baseHits5;

  const tiers = [3, 4, 5].map((st, idx) => ({
    star: st,
    active: st === ua.star,
    labels: (spec.labels && spec.labels[idx]) || [],
    rawText: (card.uniqueAbilities || []).find((u) => u.star === st)?.text || '',
  }));

  return {
    star: ua.star,
    hasScaling: Boolean(spec.hasScaling),
    rateDelta,
    hitsDelta,
    baseRate5,
    baseHits5,
    previewRate,
    previewHits,
    summary: ua.summary || [],
    tiers,
    rawList: card.uniqueAbilities || [],
  };
}

function renderLibStarAbilityDetails(card, starUa, label = '查看全星级专属能力 (★3～★5)') {
  const spec = getStarAbilitySpec(card.key);
  const rawList = card.uniqueAbilities || [];
  if (!spec && rawList.length === 0) return '';
  const activeStar = starUa?.star ?? 5;
  const rows = spec
    ? [3, 4, 5]
        .map((st, idx) => {
          const labels = (spec.labels && spec.labels[idx]) || [];
          const rawObj = rawList.find((u) => u.star === st);
          if (labels.length === 0 && !rawObj) return '';
          const isAct = st === activeStar;
          const lblTag = rawObj?.label || `★${st}`;
          return `<div class="lib-ua-row ${isAct ? 'is-active' : ''}">
            <span class="badge ${st >= 5 ? 'badge-gold' : st === 4 ? 'badge-blue' : 'badge-muted'}" style="font-size:10px;padding:0 5px;flex-shrink:0">${esc(lblTag)}</span>
            <div style="min-width:0">
              ${labels.length ? `<div style="font-weight:${isAct ? '700' : '500'}">${esc(labels.join(' · '))}</div>` : ''}
              ${rawObj?.text ? `<div class="text-muted" style="font-size:10.5px;white-space:pre-line">${esc(rawObj.text)}</div>` : ''}
            </div>
          </div>`;
        })
        .filter(Boolean)
        .join('')
    : rawList
        .map(
          (u) => `<div class="lib-ua-row">
            <span class="badge badge-gold" style="font-size:10px;padding:0 5px;flex-shrink:0">${esc(u.label)}</span>
            <div class="text-muted" style="font-size:10.5px;white-space:pre-line">${esc(u.text)}</div>
          </div>`
        )
        .join('');
  if (!rows) return '';
  const extraNote = spec?.startEnlightenmentLv
    ? '<div class="text-muted" style="font-size:10.5px;margin-top:4px;padding-top:4px;border-top:1px dashed var(--border)">说明：排轴与伤害默认按暖机 <strong>天啓LV10</strong> 开局（会覆盖星级原文的开局 +0/+1/+2）；可在 EX 循环卡面手填 0～10 精确还原。</div>'
    : '';
  return `<details class="lib-ua-details">
    <summary>${esc(label)}</summary>
    <div class="lib-ua-body">${rows}${extraNote}</div>
  </details>`;
}

export function renderLibraryPage(ctx) {
  const { dbIndex, state } = ctx;
  const lib = state.library || {};
  const q = (lib.query || '').trim().toLowerCase();

  const totalCharCards = dbIndex.db.cards.filter((c) => !c.isSister).length;
  const totalStarUaCards = dbIndex.db.cards.filter((c) => !c.isSister && c.uniqueAbilities && c.uniqueAbilities.length > 0).length;
  const totalSkills = dbIndex.db.skills.length;
  const totalSisters = dbIndex.db.sisters.length;

  const accAttrSet = new Set(ACC_ATTR_COUNT_CARDS);
  const subAttrCardKeys = new Set();
  for (const sk of dbIndex.db.skills) {
    if (parseSubAttrGrants(sk).length > 0) subAttrCardKeys.add(sk.cardKey);
  }
  const hasAwakeCard = (c) =>
    Boolean(c.awakeState) || (dbIndex.skillsByCard.get(c.key) || []).some((s) => /^EX[12]\+/.test(s.skill || ''));

  const activeFilterCount = (() => {
    let n = 0;
    if (q) n++;
    if (lib.attr) n++;
    if (lib.tab === 'cards') {
      if (lib.race) n++;
      if (lib.prof) n++;
      if (lib.attackType) n++;
      if (lib.belonging) n++;
      if (lib.trait) n++;
      if (lib.sortBy && lib.sortBy !== 'no') n++;
    } else if (lib.tab === 'skills') {
      if (lib.race) n++;
      if (lib.prof) n++;
      if (lib.attackType) n++;
      if (lib.skillSlot) n++;
      if (lib.effectType) n++;
      if (lib.loopTag) n++;
    } else if (lib.tab === 'sisters') {
      if (lib.race) n++;
      if (lib.sisSpeed) n++;
      if (lib.sisTag) n++;
    }
    return n;
  })();

  let contentHtml = '';
  if (lib.tab === 'cards') {
    const viewTier = lib.tier || 'C3';
    const sortBy = lib.sortBy || 'no';
    const filtered = dbIndex.db.cards.filter((c) => {
      if (c.isSister) return false;
      if (lib.attr && c.attribute !== lib.attr) return false;
      if (lib.race && !(c.race || '').includes(lib.race)) return false;
      if (lib.prof && c.profession !== lib.prof) return false;
      if (lib.attackType && c.attackType !== lib.attackType) return false;
      if (lib.belonging) {
        const segs = String(c.belonging || '').split('/').map((x) => x.trim());
        if (!segs.includes(lib.belonging)) return false;
      }
      if (lib.trait === 'awake' && !hasAwakeCard(c)) return false;
      if (lib.trait === 'starUA' && !(c.uniqueAbilities && c.uniqueAbilities.length > 0)) return false;
      if (lib.trait === 'dualRace' && !/[、/]/.test(c.race || '')) return false;
      if (lib.trait === 'god' && !c.autoGod) return false;
      if (lib.trait === 'accAttr' && !accAttrSet.has(c.key)) return false;
      if (lib.trait === 'subAttr' && !subAttrCardKeys.has(c.key)) return false;
      if (
        q &&
        !`${c.name} ${c.nameZh || ''} ${c.title} ${c.titleZh || ''} ${c.belonging} ${c.roles} ${c.no} ${c.attackType} ${c.profession} ${c.uniqueName || ''} ${c.normalState || ''} ${c.awakeState || ''} ${c.stats?.releaseDate || ''} ${c.accessory?.name || ''} ${c.accessory?.ability || ''} ${(c.uniqueAbilities || []).map((u) => u.text).join(' ')}`
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });

    const sorted = [...filtered].sort((a, b) => {
      if (sortBy === 'release_desc' || sortBy === 'release_asc') {
        const da = String(a.stats?.releaseDate || '');
        const db = String(b.stats?.releaseDate || '');
        const cmp = sortBy === 'release_desc' ? db.localeCompare(da) : da.localeCompare(db);
        if (cmp !== 0) return cmp;
      } else if (sortBy !== 'no') {
        const ta = resolveCardTierStats(a, viewTier);
        const tb = resolveCardTierStats(b, viewTier);
        let diff = 0;
        if (sortBy === 'atk_desc') diff = (tb.atk || 0) - (ta.atk || 0);
        else if (sortBy === 'hp_desc') diff = (tb.hp || 0) - (ta.hp || 0);
        else if (sortBy === 'exInit_desc') diff = (tb.exInit || 0) - (ta.exInit || 0);
        else if (sortBy === 'exUp_desc') diff = (tb.exUp || 0) - (ta.exUp || 0);
        else if (sortBy === 'ctMin_asc') diff = (ta.ctMin || 99) - (tb.ctMin || 99) || (ta.ctMax || 99) - (tb.ctMax || 99);
        if (diff !== 0) return diff;
      }
      return (Number(a.no) || 99999) - (Number(b.no) || 99999);
    });

    const tierNote = `当前预览 <strong>${esc(viewTier)}</strong>（★${getEffectiveStar(viewTier)} 专属能力生效）满级 Lv100+親愛度30 素值${viewTier === '★4' ? '（推算）' : ''} · 专饰与技能默认满凸满级`;
    const topPager = renderLibPagination(sorted.length, lib.page, lib.pageSize, 'top', tierNote);
    const botPager = sorted.length > 15 || topPager.totalPages > 1 ? renderLibPagination(sorted.length, lib.page, lib.pageSize, 'bottom') : null;
    const pageRows = sorted.slice(topPager.startIdx, topPager.endIdx);

    contentHtml = `<div class="table-wrap">
      ${topPager.html}
      <table class="data-table">
        <thead>
          <tr><th>编号 / 实装</th><th>角色 / 卡面 / 星级能力</th><th>属性</th><th>种族 / 职业 / 武器</th><th>所属</th><th class="text-right">${esc(viewTier)} ATK / HP</th><th class="text-center">${esc(viewTier)} EX / EX上昇</th><th class="text-center">行动 CT</th><th>专属饰品 (Lv60)</th></tr>
        </thead>
        <tbody>
          ${
            pageRows.length
              ? pageRows
                  .map((c) => {
                    const ts = resolveCardTierStats(c, viewTier);
                    const accTags = formatAccessoryStatTags(c.accessory);
                    const starUa = resolveCardStarAbility(c.key, viewTier);
                    const starUaTip = (c.uniqueAbilities || [])
                      .map((u) => `${u.label}: ${String(u.text || '').replace(/\n/g, ' / ')}`)
                      .join('\n');
                    const stateTip = [c.normalState ? `通常: ${c.normalState}` : '', c.awakeState ? `固有: ${c.awakeState}` : ''].filter(Boolean).join('\n');
                    const traitPills = [];
                    if (hasAwakeCard(c)) traitPills.push(`<span class="badge badge-gold" style="font-size:10px;padding:0 5px" title="${esc(stateTip)}">${c.uniqueName ? `固有:${esc(c.uniqueName)}` : '觉醒/2+'}</span>`);
                    if (starUa && starUa.summary.length > 0) {
                      traitPills.push(
                        `<span class="badge ${starUa.star >= 5 ? 'badge-gold' : starUa.star === 4 ? 'badge-blue' : 'badge-muted'}" style="font-size:10px;padding:0 5px" title="${esc(starUaTip || starUa.summary.join(' / '))}">⭐★${starUa.star}能力</span>`
                      );
                    }
                    if (accAttrSet.has(c.key)) traitPills.push('<span class="badge badge-green" style="font-size:10px;padding:0 5px" title="专属饰品提供属性カウント+1">属计+1</span>');
                    if (subAttrCardKeys.has(c.key)) traitPills.push('<span class="badge badge-blue" style="font-size:10px;padding:0 5px" title="技能含副属性付与">副属</span>');
                    return `<tr>
                    <td class="mono text-muted" style="white-space:nowrap">
                      <div>${esc(c.no)}</div>
                      ${c.stats?.releaseDate ? `<div class="slot-face" style="font-size:10px">${esc(c.stats.releaseDate)}</div>` : ''}
                    </td>
                    <td style="min-width:225px">
                      <div><strong>${esc(c.name)}</strong>${c.nameZh && c.nameZh !== c.name ? `<span class="zh-name-tag">${esc(c.nameZh)}</span>` : ''} ${traitPills.join(' ')}</div>
                      <div class="slot-face">${esc(c.title)}${c.titleZh && c.titleZh !== c.title ? ` <span class="zh-sub-inline">· ${esc(c.titleZh)}</span>` : ''}</div>
                      ${starUa && starUa.summary.length > 0 ? `<div class="slot-face text-gold" style="font-size:10.5px;margin-top:2px" title="${esc(starUaTip)}">★${starUa.star}: ${esc(starUa.summary.join(' · '))}</div>` : ''}
                      ${c.uniqueAbilities && c.uniqueAbilities.length > 0 ? renderLibStarAbilityDetails(c, starUa) : ''}
                    </td>
                    <td><span class="badge el-${esc(c.attribute)}">${esc(c.attribute)}</span>${c.autoGod ? ' <span class="badge badge-gold">神</span>' : ''}</td>
                    <td>
                      <div>${esc(c.race)}</div>
                      <div class="slot-face" style="display:flex;align-items:center;gap:4px;margin-top:2px;flex-wrap:wrap">${esc(c.profession)} ${renderLibAttackTypeBadge(c.attackType, true)}</div>
                    </td>
                    <td>${esc(c.belonging)}</td>
                    <td class="mono text-right"><strong>${ts.atk}</strong> / ${ts.hp}</td>
                    <td class="mono text-center">${ts.exInit} / <strong>${ts.exUp}</strong></td>
                    <td class="mono text-center">${ts.ctMin}～${ts.ctMax}</td>
                    <td style="font-size:11px" title="${esc(c.accessory?.ability || '')}"><strong>${esc(c.accessory?.name || '-')}</strong><div class="slot-face mono text-gold">${esc(accTags.join(' · ') || '-')}</div></td>
                  </tr>`;
                  })
                  .join('')
              : `<tr><td colspan="9" class="text-center text-muted" style="padding:24px">没有符合当前筛选条件的角色卡</td></tr>`
          }
        </tbody>
      </table>
      ${botPager ? botPager.html : ''}
    </div>`;
  } else if (lib.tab === 'skills') {
    const viewTier = lib.tier || 'C3';
    const viewStar = getEffectiveStar(viewTier);
    const getSkillLoopFlags = (s) => {
      const lp = s?.loop || {};
      const hasArr = (v) => Array.isArray(v) && v.length > 0;
      return {
        notes: hasArr(lp.notesAdvance),
        ct: hasArr(lp.ctMods),
        exUp: hasArr(lp.exUp),
        exGain: hasArr(lp.exGain),
        exReduce: hasArr(lp.exCostReduce) || hasArr(lp.selfExReduce),
        charge: hasArr(lp.chargeGrant),
        returnPos: Boolean(lp.returnPos) || hasArr(lp.grantReturnPos) || hasArr(lp.allyWarp),
        reAdvent: Boolean(lp.reAdvent),
        rushGain: hasArr(lp.rushGain),
        knockback: hasArr(lp.knockback),
      };
    };
    const filtered = dbIndex.db.skills.filter((s) => {
      const card = dbIndex.cardByKey.get(s.cardKey);
      const sis = s.isSister ? dbIndex.sisterByName.get(s.title) : null;
      const effAttr = card?.attribute || sis?.attribute || '';
      const effRace = card?.race || sis?.race || '';
      const lf = getSkillLoopFlags(s);
      if (lib.attr && effAttr !== lib.attr) return false;
      if (lib.race && !effRace.includes(lib.race)) return false;
      if (lib.prof && card?.profession !== lib.prof) return false;
      if (lib.attackType && card?.attackType !== lib.attackType) return false;
      if (lib.skillSlot && !matchSkillSlotFilter(s, lib.skillSlot)) return false;
      if (lib.effectType && !(s.effects || []).some((e) => e.type === lib.effectType)) return false;
      if (lib.loopTag === 'starUA' && !resolveLibSkillStarPreview(card, s, viewTier)) return false;
      if (lib.loopTag === 'cumulative' && !isLibSkillCumulative(s)) return false;
      if (lib.loopTag === 'notes' && !lf.notes) return false;
      if (lib.loopTag === 'ct' && !lf.ct) return false;
      if (lib.loopTag === 'exUp' && !lf.exUp) return false;
      if (lib.loopTag === 'exGain' && !lf.exGain) return false;
      if (lib.loopTag === 'exReduce' && !lf.exReduce) return false;
      if (lib.loopTag === 'charge' && !lf.charge) return false;
      if (lib.loopTag === 'subAttr' && parseSubAttrGrants(s).length === 0) return false;
      if (lib.loopTag === 'returnPos' && !lf.returnPos) return false;
      if (lib.loopTag === 'reAdvent' && !lf.reAdvent) return false;
      if (lib.loopTag === 'rushGain' && !lf.rushGain) return false;
      if (lib.loopTag === 'knockback' && !lf.knockback) return false;
      if (lib.loopTag === 'heal' && !resolveSkillHealSpec(s)) return false;
      if (q) {
        const effStr = (s.effects || []).map((e) => `${e.type} ${e.target || ''} ${e.condition || ''} ${e.caliber || ''}`).join(' ');
        const uaStr = (card?.uniqueAbilities || []).map((u) => u.text).join(' ');
        if (!`${s.name} ${s.nameZh || card?.nameZh || ''} ${s.title} ${s.titleZh || card?.titleZh || sis?.nameZh || ''} ${s.skill} ${s.skillName} ${s.fullText} ${s.zhText} ${effStr} ${uaStr}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });

    const skillTierNote = `当前按 <strong>${esc(viewTier)} (★${viewStar})</strong> 预览星级专属能力差分（专饰与技能默认满凸满级）`;
    const topPager = renderLibPagination(filtered.length, lib.page, lib.pageSize, 'top', skillTierNote);
    const botPager = filtered.length > 15 || topPager.totalPages > 1 ? renderLibPagination(filtered.length, lib.page, lib.pageSize, 'bottom') : null;
    const pageRows = filtered.slice(topPager.startIdx, topPager.endIdx);

    contentHtml = `<div class="table-wrap">
      ${topPager.html}
      <table class="data-table">
        <thead>
          <tr><th>角色 / 卡面 / 技能</th><th>倍率 / 消费 / 范围</th><th>效果 & 循环标签</th><th>中文译文 & 星级差分 / 日文原文</th></tr>
        </thead>
        <tbody>
          ${
            pageRows.length
              ? pageRows
                  .map((s) => {
                    const card = dbIndex.cardByKey.get(s.cardKey);
                    const sis = s.isSister ? dbIndex.sisterByName.get(s.title) : null;
                    const attr = card?.attribute || sis?.attribute || '';
                    const starPreview = resolveLibSkillStarPreview(card, s, viewTier);
                    const isCum = isLibSkillCumulative(s);
                    const tags = [];
                    if (starPreview) {
                      tags.push(`<span class="badge ${starPreview.star >= 5 ? 'badge-gold' : starPreview.star === 4 ? 'badge-blue' : 'badge-muted'}" style="font-size:10.5px;padding:1px 5px" title="受星级专属能力影响">⭐★${starPreview.star}加成</span>`);
                    }
                    if (isCum) {
                      tags.push('<span class="badge badge-gold" style="font-size:10.5px;padding:1px 5px" title="支持按次数/计数累加成长">📈累加型</span>');
                    }
                    const effSeen = new Set();
                    for (const e of s.effects || []) {
                      if (!e.type || e.type === '不使用' || effSeen.has(e.type)) continue;
                      effSeen.add(e.type);
                      tags.push(`<span class="badge badge-muted" style="font-size:10.5px;padding:1px 5px">${esc(e.type)}</span>`);
                    }
                    const lf = getSkillLoopFlags(s);
                    if (lf.notes) tags.push(`<span class="badge badge-blue">前进 ${s.loop.notesAdvance.map((x) => x.min).join('/')}</span>`);
                    if (lf.ct) tags.push(`<span class="badge badge-green">CT ${s.loop.ctMods.map((x) => `${x.mode === 'shorten' ? '-' : '+'}${x.pct}%`).join('/')}</span>`);
                    if (lf.exUp) tags.push(`<span class="badge badge-gold">EX上昇+${s.loop.exUp.map((x) => x.value).join('/')}</span>`);
                    if (lf.exGain) tags.push('<span class="badge badge-green">回EX</span>');
                    if (lf.exReduce) tags.push('<span class="badge badge-amber">减耗</span>');
                    if (lf.charge) tags.push('<span class="badge badge-blue">蓄力</span>');
                    const subGrants = parseSubAttrGrants(s);
                    if (subGrants.length) tags.push(`<span class="badge badge-gold">副属:${esc([...new Set(subGrants.map((g) => g.attr))].join('/'))}</span>`);
                    if (lf.returnPos) tags.push('<span class="badge badge-blue">退1/贴位</span>');
                    if (lf.reAdvent) tags.push('<span class="badge badge-gold">再臨</span>');
                    if (lf.rushGain) tags.push('<span class="badge badge-green">RUSH+</span>');
                    if (lf.knockback) tags.push('<span class="badge badge-amber">击退/强制移动</span>');
                    if (resolveSkillHealSpec(s)) tags.push('<span class="badge badge-green">回复</span>');

                    const dispRate = starPreview ? starPreview.previewRate : s.rate;
                    const dispHits = starPreview ? starPreview.previewHits : s.hits;
                    const rateDiffNote =
                      starPreview && (starPreview.rateDelta !== 0 || starPreview.hitsDelta !== 0)
                        ? `<div class="slot-face text-gold" style="font-size:10px">★5基准: ${starPreview.baseRate5}% ×${starPreview.baseHits5}</div>`
                        : '';
                    const exCostBadge = !s.isSister && (s.loop?.consumeAll || Number(s.loop?.exCost) > 0)
                      ? `<span class="lib-ex-cost">${s.loop?.consumeAll ? '全EX' : `EX ${s.loop.exCost}`}</span>`
                      : '';
                    const uaBarHtml = starPreview
                      ? `<div class="lib-skill-ua-bar">
                          <div><strong>⭐ 星级专属能力 (当前 ★${starPreview.star}):</strong> ${esc(starPreview.summary.join(' · '))}</div>
                          ${renderLibStarAbilityDetails(card, { star: starPreview.star }, '展开 ★3 / ★4 / ★5 逐档对比与原文')}
                        </div>`
                      : '';
                    const dispNameZh = s.nameZh || card?.nameZh || '';
                    const dispTitleZh = s.titleZh || card?.titleZh || sis?.nameZh || '';
                    return `<tr>
                      <td style="min-width:195px">
                        <div><strong>${esc(s.name)}</strong>${dispNameZh && dispNameZh !== s.name ? `<span class="zh-name-tag">${esc(dispNameZh)}</span>` : ''} <span class="badge">${esc(s.skill)}</span></div>
                        <div class="slot-face">${esc(s.title)}${dispTitleZh && dispTitleZh !== s.title ? ` <span class="zh-sub-inline">· ${esc(dispTitleZh)}</span>` : ''}</div>
                        <div style="display:flex;gap:3px;flex-wrap:wrap;margin-top:3px">
                          ${attr ? `<span class="badge el-${esc(attr)}" style="font-size:10px;padding:0 5px">${esc(attr)}</span>` : ''}
                          ${card?.attackType ? renderLibAttackTypeBadge(card.attackType, true) : ''}
                          ${card?.profession ? `<span class="text-muted" style="font-size:10.5px">${esc(card.profession)}</span>` : ''}
                        </div>
                      </td>
                      <td class="mono" style="white-space:nowrap">
                        <div><strong class="${starPreview && (starPreview.rateDelta !== 0 || starPreview.hitsDelta !== 0) ? 'text-gold' : ''}">${dispRate}% ×${dispHits}</strong></div>
                        ${rateDiffNote}
                        <div class="slot-face" style="display:flex;align-items:center;gap:4px;margin-top:2px">${esc(s.range)} ${exCostBadge}</div>
                      </td>
                      <td style="min-width:140px;max-width:215px"><div style="display:flex;flex-wrap:wrap;gap:3px">${tags.join('') || '<span class="text-muted">—</span>'}</div></td>
                      <td style="font-size:12px;max-width:580px">
                        ${s.zhText ? `<div class="lib-zh-text">${starPreview ? '<span class="badge badge-muted" style="font-size:9.5px;padding:0 4px;margin-right:4px;vertical-align:1px" title="译文与原文对应★5满级技能文本；左侧倍率/段数已按上方档位折算">满级文本</span>' : ''}${esc(s.zhText)}</div>` : ''}
                        ${uaBarHtml}
                        <div class="lib-jp-raw"><span class="text-muted" style="opacity:0.75">${starPreview ? '满级原文：' : '原文：'}</span>${esc(s.fullText)}</div>
                      </td>
                    </tr>`;
                  })
                  .join('')
              : `<tr><td colspan="4" class="text-center text-muted" style="padding:24px">没有符合当前筛选条件的技能记录</td></tr>`
          }
        </tbody>
      </table>
      ${botPager ? botPager.html : ''}
    </div>`;
  } else if (lib.tab === 'sisters') {
    const filtered = dbIndex.db.sisters
      .map((s) => ({
        s,
        loopSpec: parseSisterLoopSpec(s),
        tsSkill: dbIndex.skillByKey.get(`シスター|${s.name}|チームスキル`) || null,
        actSkill: dbIndex.skillByKey.get(`シスター|${s.name}|アクティブ`) || null,
      }))
      .filter(({ s, loopSpec, tsSkill, actSkill }) => {
        if (lib.attr && s.attribute !== lib.attr) return false;
        if (lib.race && !(s.race || '').includes(lib.race)) return false;
        if (lib.sisSpeed && !matchSisterSpeed(s.chargeSpeed, lib.sisSpeed)) return false;
        if (lib.sisTag && !matchSisterTag(s, loopSpec, lib.sisTag, tsSkill, actSkill)) return false;
        if (q && !`${s.name} ${s.nameZh || ''} ${s.race} ${s.passiveText} ${s.passiveZh || ''} ${s.activeText} ${s.activeZh || ''} ${s.trigger} ${s.triggerZh || ''} ${s.activeTarget || ''} ${s.activeTargetZh || ''}`.toLowerCase().includes(q)) return false;
        return true;
      });

    const topPager = renderLibPagination(filtered.length, lib.page, lib.pageSize, 'top', '支持按属性 / 种族 / 充能速度 / 功能标签与累加·RUSH 缩放筛选');
    const botPager = filtered.length > 15 || topPager.totalPages > 1 ? renderLibPagination(filtered.length, lib.page, lib.pageSize, 'bottom') : null;
    const pageRows = filtered.slice(topPager.startIdx, topPager.endIdx);

    contentHtml = `<div class="table-wrap">
      ${topPager.html}
      <table class="data-table">
        <thead><tr><th>Sister</th><th>属性 / 种族</th><th>槽容量 / 充能速度</th><th>编队被动 & 增益标签</th><th>触发条件 & 主动效果</th></tr></thead>
        <tbody>
          ${
            pageRows.length
              ? pageRows
                  .map(({ s, loopSpec, tsSkill, actSkill }) => {
                    const pTags = (loopSpec?.passiveTags || []).map((t) => `<span class="badge badge-gold" style="font-size:10px;padding:0 5px">${esc(t)}</span>`);
                    const tsTypes = [...new Set((tsSkill?.effects || []).map((e) => e.type).filter((t) => t && t !== '不使用'))];
                    for (const et of tsTypes) {
                      pTags.push(`<span class="badge badge-muted" style="font-size:10px;padding:0 5px">${esc(et)}</span>`);
                    }
                    if (isLibSisterCumulativeOrRush(s, tsSkill, actSkill)) {
                      const cumLabel = s.name === 'ルルカ【Xmas】' ? '📈累加(最多4次)' : '📈累加/RUSH缩放';
                      pTags.push(`<span class="badge badge-gold" style="font-size:10px;padding:0 5px">${cumLabel}</span>`);
                    }
                    const aTags = (loopSpec?.activeTags || []).map((t) => `<span class="badge badge-blue" style="font-size:10px;padding:0 5px">${esc(t)}</span>`);
                    const maxGauge = loopSpec?.chargeSpeed?.maxGauge;
                    return `<tr>
                    <td style="white-space:nowrap">
                      <div><strong>${esc(s.name)}</strong></div>
                      ${s.nameZh && s.nameZh !== s.name ? `<div class="zh-sub-inline">${esc(s.nameZh)}</div>` : ''}
                      ${s.releaseDate ? `<div class="slot-face mono" style="font-size:10px">${esc(String(s.releaseDate).replace(/\n/g, ''))}</div>` : ''}
                    </td>
                    <td style="white-space:nowrap"><span class="badge el-${esc(s.attribute)}">${esc(s.attribute)}</span> ${esc(s.race)}</td>
                    <td class="mono" style="white-space:nowrap">
                      ${maxGauge ? `<div><strong>槽 ${maxGauge}</strong></div>` : ''}
                      <div class="slot-face">${esc(s.chargeSpeed)}</div>
                    </td>
                    <td style="font-size:12px">
                      ${pTags.length ? `<div style="display:flex;flex-wrap:wrap;gap:3px;margin-bottom:4px">${pTags.join('')}</div>` : ''}
                      ${s.passiveZh ? `<div class="lib-zh-text">${esc(s.passiveZh)}</div>` : ''}
                      <details class="lib-ua-details"><summary>查看日文原文</summary><div class="lib-jp-raw">${esc(s.passiveText)}</div></details>
                    </td>
                    <td style="font-size:12px">
                      <div class="text-gold">${esc(s.triggerZh || s.trigger)}${(s.activeTargetZh || s.activeTarget) ? ` <span class="badge badge-muted" style="font-size:10px;padding:0 5px">目标: ${esc((s.activeTargetZh || s.activeTarget).replace(/\n/g, ' / '))}</span>` : ''}</div>
                      ${aTags.length ? `<div style="display:flex;flex-wrap:wrap;gap:3px;margin:3px 0 4px">${aTags.join('')}</div>` : ''}
                      ${s.activeZh ? `<div class="lib-zh-text">${esc(s.activeZh)}</div>` : `<div style="white-space:pre-line">${esc(s.activeText)}</div>`}
                      <details class="lib-ua-details"><summary>查看日文原文</summary><div class="lib-jp-raw">触发：${esc(s.trigger)}\n${esc(s.activeText)}</div></details>
                    </td>
                  </tr>`;
                  })
                  .join('')
              : `<tr><td colspan="5" class="text-center text-muted" style="padding:24px">没有符合当前筛选条件的 Sister</td></tr>`
          }
        </tbody>
      </table>
      ${botPager ? botPager.html : ''}
    </div>`;
  } else if (lib.tab === 'help') {
    contentHtml = `
      <div class="help-hero">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
            <h2 class="card-title" style="font-size:17px">📖 クルスタ伤害计算器 v${esc(APP_VERSION)} 使用手册</h2>
            <span class="badge badge-purple">作者：${esc(APP_AUTHOR)} (${esc(APP_AUTHOR_HANDLE)})</span>
            <span class="badge badge-blue">单文件离线</span>
            <span class="badge badge-green">5 阵容独立工作区</span>
            <span class="badge badge-gold">星级专属能力联动 · 对拍 Excel 2.1.5</span>
          </div>
          <p class="text-muted" style="margin:0;font-size:12.5px">
            收录 <strong>${totalCharCards}</strong> 张角色卡（Wiki 满级素值 + Lv60 专饰 + <strong>${totalStarUaCards}</strong> 张星级专属能力）、<strong>${totalSkills}</strong> 条技能与 <strong>${totalSisters}</strong> 位 Sister（数据基准 ${esc(DATA_DATE)}）。
            推荐按下方 5 步流程完成从配队、EX 排轴到爆发算伤与总力战削盾的一体化推演：
          </p>
        </div>
      </div>

      <div class="help-steps">
        <div class="help-step-card">
          <div class="help-step-head"><span class="help-step-num">1</span><strong>配置阵容与装备</strong></div>
          <p>选 5 名角色与 2 名 Sister，调整养成档位、武器/防具与饰品附魔，支持直填最终面板。</p>
          <button class="btn btn-xs" data-nav="team">前往阵容配置 →</button>
        </div>
        <div class="help-step-card">
          <div class="help-step-head"><span class="help-step-num">2</span><strong>推演 EX 循环轴</strong></div>
          <p>按真实出手顺位与 400 上限推演 EX 収支、1CT 永动、觉醒与 Sister 充能，支持时停 5CT。</p>
          <button class="btn btn-xs" data-nav="exloop">前往 EX 循环 →</button>
        </div>
        <div class="help-step-card">
          <div class="help-step-head"><span class="help-step-num">3</span><strong>核算爆发伤害</strong></div>
          <p>默认按 EX 轴真实 CT 持续时间自动统计 Buff 覆盖；也可切手动技能表自由微调。</p>
          <button class="btn btn-xs" data-nav="damage">前往伤害计算 →</button>
        </div>
        <div class="help-step-card">
          <div class="help-step-head"><span class="help-step-num">4</span><strong>总力战削盾 / 分数</strong></div>
          <p>实时联动 EX 轴尾动/首动，支持 1~10CT 自定义盾长、统一改领队与 12 项分数结算。</p>
          <button class="btn btn-xs" data-nav="raid">前往总力战削盾 →</button>
        </div>
        <div class="help-step-card">
          <div class="help-step-head"><span class="help-step-num">5</span><strong>检索图鉴与备份</strong></div>
          <p>多维筛选全库角色/技能/Sister；换设备或移动 HTML 文件前可一键导出 JSON 备份。</p>
          <button class="btn btn-xs" data-lib-tab="skills">打开技能检索 →</button>
        </div>
      </div>

      <div class="help-grid">
        <section class="help-section">
          <h3 class="card-title">👥 1. 阵容配置、装备与附魔</h3>
          <ul class="help-list">
            <li><strong>5 套独立阵容工作区</strong>：<code>阵容1～5</code> 各自独立保存其 <em>EX 循环排轴（默认技能/起跑位/步数/初RUSH/手改步数/时停/觉醒）、技能登记表、总力战削盾、伤害表与分数</em>，切换阵容即时自动保存并恢复。</li>
            <li><strong>筛选与武器种数统计</strong>：支持按属性、种族、职业、<strong>武器类型（⚔️斬撃 / 🥊打撃 / ✨魔法）</strong>筛选角色并自动选中对应卡面；顶部实时统计整队斩/打/魔分布种数，便于核对 <code>イクシリオン《色欲》</code> 等条件。</li>
            <li><strong>养成档位与星级专属能力联动</strong>：切换角色养成档位（<code>★3 / ★4 / ★5 / C1～C3</code>）时，除同步面板素值与突破减耗外，还会自动联动全库 <strong>${totalStarUaCards} 张星级专属能力（ユニークアビリティ）</strong>（含开局初期固有槽、サーシャ 开局新春晴餅、技能加攻/暴伤/倍率/段数/持续 CT、プトラ 觉醒 CT 短缩、アポロ(大人) 吸 EX 比例、リア 移行减费、ルヴィネ 星紋初始印与 煌嶺 焔界初始范围等）；专属饰品与技能等级默认按满凸满级核算。</li>
            <li><strong>Sister 编队效果实时展示</strong>：阵容页与 EX 循环页统一展示 Sister 槽容量、基础 ATK% 动态加成、チームスキル 与结构化主动效果。</li>
            <li><strong>自动推算 vs 自定义最终属性</strong>：默认自动按 <code>档位素值 × (1 + Sister基础ATK% + 附魔ATK%) + 装备</code>（内置标配 648ATK/+30上昇武器、2073HP/+30上昇防具与全角色 Lv60 专饰）推算；也可单卡勾选「自填」或整队切换「自定义最终 ATK/HP」直接录入游戏内面板。</li>
            <li><strong>饰品附魔按卡面全局同步</strong>：每张卡默认预置五职业 GOD 顶配词条（ATK 眩晕 / SPD·DEF 克制 / SUP EX减费 / HEAL 超HP + 不重复通常 3 槽），任意队伍修改后<strong>跨阵容自动同步</strong>，无需重复配置。</li>
            <li><strong>一键换站位</strong>：在阵容页卡片或 EX 排轴表头点击 <code>◀ / ▶</code> 或拖拽列头，同步重排角色、装备、起跑位、步数覆写与削盾列。</li>
          </ul>
        </section>

        <section class="help-section">
          <h3 class="card-title">⚡ 2. EX 循环排轴与机制结算</h3>
          <ul class="help-list">
            <li><strong>严格对标游戏结算顺序</strong>：每步按「选技前判定 EX 门槛与技能冷却硬拦截 → 领队先攻，其余从左到右逐人普攻（+EX 封顶 400）→ 立即扣费 → 结算技能回费（扣后回费避免 400 溢损）→ 中途 EX 不足自动降级普攻 → 结算合击 EX 与 Sister 充能（主动触发后当 CT 可继续充能）」执行。</li>
            <li><strong>高效排轴与单步随机 CT 推演</strong>：支持开启 <strong>「时停固定 5CT」</strong>跳过暖机、套用 <code>2+3 / 3+2 / 2+2+1</code> 起跑节拍；可开关 <strong>「🎲 单步CT/概率」</strong>覆写单步返回 CT 并实时计算随机 CT 拉回 1CT 概率与全链成功率；点击任意 <strong>EX 数值格</strong>可固定详细加减过程弹窗。</li>
            <li><strong>初始计数拉满 & 手动初始计数</strong>：EX 循环与伤害页提供 <strong>「🔥 初始计数拉满」</strong>一键暖机开关，适配实战后半段排轴；也可在角色卡与 Sister 条直接手填初始计数（含累加型、新春晴餅、爆裂LV、輪廻/妄想/渇望/移行与 Sister 触发次数，手填优先覆盖开关，留空自动跟随）。</li>
            <li><strong>复杂机制与总力战轮次全站同步</strong>：覆盖觉醒与固有状态（<code>ルヴィネ</code> 再臨与星紋、<code>フィオナ《魔王》</code> 5U 拉齐后左 2 退 1、<code>メルエル《極光》</code> 天啓与单步「未晕/晕·退1」切换）、チャージ/超チャージ、<code>ラクシャ</code> 动态减费与 Sister 自动释放；顶栏可直接切总力战轮次与有利 1/2（与伤害页、阵容页、削盾页双向同步，并自动区分「★有利 / 非有利」及总力战机制减伤）。</li>
          </ul>
        </section>

        <section class="help-section">
          <h3 class="card-title">🎯 3. 伤害计算 & ✨ 技能登记</h3>
          <ul class="help-list">
            <li><strong>双数据源模式（实时联动）</strong>：
              <ul>
                <li><em>⚡ EX 轴实时 CT 模式（默认）</em>：直接读取当前阵容的 EX 时间轴，按每条技能真实 CT 持续时间与<strong>施放瞬间快照</strong>（施放时合击人数、同拍顺位、蓄力/副属性/神属性）核算存活 Buff 层数，可自由切换评估任意步号。</li>
                <li><em>📋 手动技能表模式（Excel 2.1.5）</em>：在「技能登记」页编辑或从 EX 循环一键「同步到技能表」后自动切入（同步时自动剔除已过期 EX / Sister / 状态 Buff 并精确校验层数），支持最多 30 条记录，两页切换按钮位置统一，并可展开单条明细逐项覆写。</li>
              </ul>
            </li>
            <li><strong>高阶条件与累加计数自动判定</strong>：内置全 9 张专饰 <code>属性カウント+1</code>、15 项副属性付与与实时神属性、同敌同名标记取最高值、13 条角色累加型技能与 Sister 累加/RUSH 缩放（<code>ルルカ【Xmas】</code> / <code>リーリア</code> / <code>ラクシャ</code> 等）、<code>サーシャ</code> 新春晴餅 0～10 实时追加段数、<code>ネーゼマイン《悪戯》</code> 爆裂LV、总力战机制减伤（R1/R2 非有利 90%，R3 非有利单 100%/全 90%、有利单 50%）与星级专属能力联动。</li>
          </ul>
        </section>

        <section class="help-section">
          <h3 class="card-title">🛡️ 4. 总力战削盾 & 🏆 总力战分数</h3>
          <ul class="help-list">
            <li><strong>实时引用 EX 排轴</strong>：默认以 EX 轴末步对齐「盾后 1CT」（可切「首动 → 盾前1CT」或手填步号），支持按提前破盾实战自定义 <strong>1～10 CT 削盾轴长</strong>（r3 支持一盾、二盾独立设长），破盾提前时可直接点击「✂️ 设一盾为 X CT」一键收紧。</li>
            <li><strong>领队过滤与批量改领队</strong>：每行领队仅列当 CT 实际出手的单位，支持「👑 统一改领队」（指定角色或自动优先有利角色）；需要精细手调时可点击「📥 拷贝为手动表」转为独立手动编辑。</li>
            <li><strong>总力战分数</strong>：自动读取当前阵容 5 人 HP 总和、伤害表期望总伤与 Round，实时校验正整数并输出 12 项分数明细（同样按阵容独立保存）。</li>
          </ul>
        </section>

        <section class="help-section">
          <h3 class="card-title">📚 5. 资料库与多维检索</h3>
          <ul class="help-list">
            <li><strong>全量分页浏览</strong>：角色库（${totalCharCards}）、技能库（${totalSkills}）、Sister 库（${totalSisters}）均支持 <code>30 / 50 / 100 / 全部显示</code> 与双端页码跳转，不再截断数据。</li>
            <li><strong>精细组合筛选</strong>：
              <ul>
                <li><em>角色库</em>：按属性、种族、职业、武器类型、所属、特性（觉醒/星级专属能力/双种族/神属性/专饰+1/副属）筛选，支持按编号 / 实装日期 / ATK / HP / 初期EX / EX上昇 / 最速CT 排序与切换 <code>★3～C3</code> 档位预览素值及展开 <code>★3～★5</code> 专属能力原文。</li>
                <li><em>技能库</em>：按属性、种族、职业、武器、技能类别、Buff 效果与循环/机制（含 <code>⭐含星级专属加成</code> 与 <code>📈累加型技能</code>）多维检索，并支持切换 <code>★3～C3</code> 档位实时预览受星级能力影响的倍率、段数与逐档差分，直观展示 EX 消耗。</li>
                <li><em>Sister 库</em>：按属性、种族、充能速度与功能标签（含 <code>📈累加/RUSH缩放</code>）筛选，完整展示槽容量、编队被动、主动目标与触发条件。</li>
                <li><em>更新日志</em>：内置实时维护的版本更新日志标签页，支持按新增 / 修复 / 视觉优化分类筛选，随时核对最新公式与数据口径。</li>
              </ul>
            </li>
          </ul>
        </section>

        <section class="help-section help-backup-card">
          <h3 class="card-title">💾 6. 本地存档、备份迁移与重置</h3>
          <p class="text-muted" style="font-size:12.5px;margin:0 0 8px">
            所有操作自动保存在当前浏览器的 <code>localStorage</code>。<strong>更换设备、清理浏览器缓存或移动本 HTML 文件路径前，请先导出 JSON 备份</strong>。
          </p>
          <ul class="help-list" style="margin-bottom:12px">
            <li><strong>导出配置 JSON</strong>：完整保存全部 5 套阵容工作区（角色、EX 排轴、技能登记、削盾、伤害与分数）及全角色附魔记忆。</li>
            <li><strong>导入配置 JSON</strong>：支持 v3 备份完整还原，同时兼容导入旧版 HTML / Android <code>2.0.x</code> JSON 备份并自动迁移（导入前先校验结构，损坏文件不会覆盖现有数据）。</li>
          </ul>
          <div class="toolbar" style="gap:8px">
            <button class="btn btn-primary btn-sm" id="btn-export-backup">⬇️ 导出配置 JSON</button>
            <button class="btn btn-sm" id="btn-import-backup">⬆️ 导入配置 JSON</button>
            <input type="file" id="inp-import-backup" accept=".json,application/json" style="display:none">
            <button class="btn btn-danger btn-sm" id="btn-reset-state">🗑️ 重置全部配置</button>
          </div>
        </section>
      </div>

      <div class="help-faq-wrap">
        <details class="help-faq">
          <summary>❓ 常见问题（切阵容后附魔同步、EX 降级、破晕退 1CT、面板差异）</summary>
          <div class="help-faq-body">
            <p><strong>Q1：为什么切换阵容后，EX 排轴/削盾/技能表都会独立切换，但同角色的饰品附魔词条会同步？</strong><br>
            A：这是按实战习惯设计的双层隔离：排轴、技能登记、削盾、伤害和分数属于「队伍方案」（随阵容 1~5 独立保留）；饰品附魔属于「角色养成」（按卡面全局记忆，避免 5 个队重复填同一张卡的附魔）。</p>
            <p><strong>Q2：为什么 EX 循环里某个角色选了 EX2 却变红显示降级普攻？</strong><br>
            A：按游戏实际机制，先在选技阶段判断当前 EX 是否满足该角色的有效消耗，再按「领队 → 从左到右」逐人结算普攻与扣费；若前排队友先扣完费导致后排当前 EX 低于技能消耗，后排将无法放出 EX 技能（勾选「不足降普」会自动降为普攻，点击 EX 格可查看每一步实时增减明细）。</p>
            <p><strong>Q3：为什么 メルエル《極光》 EX1 默认没有触发自退 1CT 和吸 EX？</strong><br>
            A：该效果仅在「击晕敌人」时触发。默认关闭「默认破晕」以免在非破韧回合误算拉条；若某一步确实破晕，直接点击该步技能格旁边的 <code>未晕</code> 按钮即可单步切换为 <code>晕·退1</code>，也可在工具栏勾选「默认破晕」。</p>
            <p><strong>Q4：为什么切换 ★3 / ★4 / ★5 档位后，部分角色的开局固有槽、技能倍率/段数或 Buff 持续 CT 会跟着变化？</strong><br>
            A：全库共 ${totalStarUaCards} 名角色拥有随星级解锁的「ユニークアビリティ（星级专属能力）」。计算器已按当前养成档位（<code>★3</code> / <code>★4</code> / <code>★5～C3</code>）自动联动对应数值，而专属饰品与技能等级默认按满凸满级处理；可在「资料库 → 角色库 / 技能库」筛选并展开逐星级明细核对。</p>
            <p><strong>Q5：如果游戏内面板受武器强化/羁绊/特殊装备影响，与自动推算有细微出入怎么办？</strong><br>
            A：可在「阵容配置」单张角色卡内勾选 <code>自填</code>（或顶部整队切至「✏️ 自定义最终 ATK/HP」），直接输入游戏内最终 ATK / HP，计算引擎将完全直通该数值，不再叠算装备/附魔/Sister 基础 ATK%。</p>
          </div>
        </details>

        <details class="help-faq">
          <summary>📐 核心计算机制与常量速查（EX / CT / Sister / 标配装备）</summary>
          <div class="help-faq-body">
            <ul class="help-list">
              <li><strong>EX 槽与行动回能</strong>：上限 <code>400</code>；普攻回 EX = <code>floor(有效EX上昇 × 0.4)</code>，蓄力回 EX = <code>floor(有效EX上昇 × 0.6)</code>；合击 EX = <code>参与人数 × 15 × (1 + 合击EX增益%)</code>（于全员技能结算后入账），合击本身额外提供 <code>+1 RUSH</code>（总力战 0RUSH 模式下仅按主属性/种族判定，由合击领队是否有利决定该 +1 RUSH 是否计数，副属性与神属性仅影响总力战削盾）。</li>
              <li><strong>行动 CT 与拉条下限</strong>：CT 缩短生效下限为 <code>5 CT</code>（时停已完成模式下全员固定 <code>5 CT</code>）；ノーツ前进生效下限为 <code>1 CT</code>（无法直接拉到 0 CT 抢当拍）。</li>
              <li><strong>EX 技能减耗顺序</strong>：先按突破档位减耗（★3=0% / ★4=5% / ★5~C3=10%），再叠加饰品附魔、技能减耗与角色独立减费（带免疫标签的角色不受队友减费影响，且受各自最低消耗下限约束）。</li>
              <li><strong>Sister 实测充能与同 CT 续充</strong>：普攻 <code>+15.5</code>、EX 技能 <code>+15.5</code>、合击 <code>+4.5</code>，满槽且满足触发条件时自动释放主动技，释放后当 CT 剩余行动可立即继续充能。</li>
              <li><strong>星级专属能力与初始计数口径</strong>：<code>★3 / ★4 / ★5～C3</code> 联动全库 ${totalStarUaCards} 张星级专属能力；「🔥 初始计数拉满」用于模拟实战后半段暖机，任意角色/Sister 的手填初始计数均优先覆盖全局开关。</li>
              <li><strong>内置标配装备</strong>：武器 <code>ATK +648 / EX上昇 +30</code>、防具 <code>HP +2073 / EX上昇 +30</code> + 角色 Wiki Lv60 满级专属饰品（可直接在阵容页改数覆写或点 <code>↺</code> 还原）。</li>
            </ul>
          </div>
        </details>
      </div>
    `;
  } else if (lib.tab === 'changelog') {
    const activeKind = lib.changelogKind || '';
    const filteredEntries = CHANGELOG_ENTRIES.map((entry) => {
      const secs = (entry.sections || []).filter((sec) => !activeKind || sec.kind === activeKind);
      return { ...entry, sections: secs };
    }).filter((entry) => entry.sections.length > 0);

    const totalItems = CHANGELOG_ENTRIES.reduce(
      (acc, e) => acc + (e.sections || []).reduce((s, sec) => s + (sec.items?.length || 0), 0),
      0
    );

    const kindBtnsHtml = CHANGELOG_KINDS.map(
      (k) => `<button class="btn btn-xs ${activeKind === k.id ? 'btn-primary' : ''}" data-cl-kind="${esc(k.id)}">${esc(k.label)}</button>`
    ).join('');

    const timelineHtml = filteredEntries.length
      ? filteredEntries
          .map(
            (entry) => `<article class="cl-entry ${entry.latest ? 'is-latest' : ''}">
              <div class="cl-entry-head">
                <div class="cl-entry-ver-wrap">
                  <span class="cl-ver-tag">v${esc(entry.version)}</span>
                  ${entry.latest ? '<span class="badge badge-blue">当前版本</span>' : ''}
                  <span class="cl-entry-title">${esc(entry.title)}</span>
                </div>
                <span class="cl-entry-date">${esc(entry.date)}</span>
              </div>
              ${entry.summary ? `<p class="cl-entry-summary">${esc(entry.summary)}</p>` : ''}
              <div class="cl-sec-list">
                ${entry.sections
                  .map(
                    (sec) => `<div class="cl-sec-row">
                      <span class="cl-kind-pill kind-${esc(sec.kind)}">${esc(sec.label)}</span>
                      <ul>${sec.items.map((it) => `<li>${esc(it)}</li>`).join('')}</ul>
                    </div>`
                  )
                  .join('')}
              </div>
            </article>`
          )
          .join('')
      : '<div class="text-muted text-center" style="padding:20px">暂无该分类的更新记录</div>';

    contentHtml = `
      <div class="cl-hero">
        <div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <strong style="font-size:15px">📝 版本更新日志</strong>
            <span class="badge badge-purple">作者 / 维护：${esc(APP_AUTHOR)} (${esc(APP_AUTHOR_HANDLE)})</span>
            <span class="badge badge-blue">当前 v${esc(APP_VERSION)}</span>
            <span class="badge badge-gold">数据基准 ${esc(DATA_DATE)}</span>
            <span class="badge">收录 ${CHANGELOG_ENTRIES.length} 个版本 · ${totalItems} 条变更</span>
          </div>
          <div class="text-muted" style="font-size:12px;margin-top:4px">
            随每次功能新增、公式修复与视觉优化实时同步记录，方便随时追踪口径变化。
          </div>
        </div>
        <div class="toolbar" style="gap:5px">${kindBtnsHtml}</div>
      </div>
      <div class="cl-timeline">${timelineHtml}</div>
    `;
  }

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">📚 资料库、循环检索 & 备份说明</h1>
        <p class="page-desc">收录 ${totalCharCards} 张角色卡（含 Wiki 满级素值、Lv60 专饰与 ${totalStarUaCards} 张星级专属能力）、${totalSkills} 条技能记录、${totalSisters} 位 Sister 及实时版本更新日志</p>
      </div>
    </div>

    <div class="tabs">
      <button class="tab-btn ${lib.tab === 'cards' ? 'active' : ''}" data-lib-tab="cards">角色库 (${totalCharCards})</button>
      <button class="tab-btn ${lib.tab === 'skills' ? 'active' : ''}" data-lib-tab="skills">技能库 & 循环检索 (${totalSkills})</button>
      <button class="tab-btn ${lib.tab === 'sisters' ? 'active' : ''}" data-lib-tab="sisters">Sister 库 (${totalSisters})</button>
      <button class="tab-btn ${lib.tab === 'help' ? 'active' : ''}" data-lib-tab="help">使用说明 & 备份迁移</button>
      <button class="tab-btn ${lib.tab === 'changelog' ? 'active' : ''}" data-lib-tab="changelog">更新日志 (v${esc(APP_VERSION)})</button>
    </div>

    ${
      lib.tab !== 'help' && lib.tab !== 'changelog'
        ? `<div class="card" style="padding:12px 14px">
            <div class="lib-filter-grid">
              <input type="text" id="inp-lib-query" placeholder="${
                lib.tab === 'cards'
                  ? '搜索中/日文角色名、卡面称号、编号、所属、星级能力、饰品...'
                  : lib.tab === 'skills'
                  ? '搜索中/日文角色名、卡面、技能名、中文译文术语或日文原文...'
                  : '搜索中/日文 Sister 名称、编队被动、触发条件与主动效果...'
              }" value="${esc(lib.query || '')}" style="min-width:220px;flex:1 1 240px">
              <select class="sel-sm" data-lib-filter="attr" title="按属性筛选">
                <option value="">全属性</option>
                ${ATTRIBUTES.map((a) => `<option value="${a}" ${lib.attr === a ? 'selected' : ''}>${a}</option>`).join('')}
              </select>
              <select class="sel-sm" data-lib-filter="race" title="按种族筛选">
                <option value="">全种族</option>
                ${RACES.map((r) => `<option value="${r}" ${lib.race === r ? 'selected' : ''}>${r}</option>`).join('')}
              </select>
              ${
                lib.tab === 'cards' || lib.tab === 'skills'
                  ? `<select class="sel-sm" data-lib-filter="prof" title="按职业筛选">
                      <option value="">全职业</option>
                      ${PROFESSIONS.map((p) => `<option value="${p}" ${lib.prof === p ? 'selected' : ''}>${p}</option>`).join('')}
                    </select>
                    <select class="sel-sm" data-lib-filter="attackType" title="按武器/攻击类型筛选">
                      <option value="">全武器类型</option>
                      ${ATTACK_TYPES.map((t) => `<option value="${t}" ${lib.attackType === t ? 'selected' : ''}>${LIB_ATK_TYPE_ICON[t] || ''} ${t}</option>`).join('')}
                    </select>`
                  : ''
              }
              ${
                lib.tab === 'cards'
                  ? `<select class="sel-sm" data-lib-filter="belonging" title="按所属势力筛选">
                      <option value="">全所属</option>
                      ${LIB_BELONGING_OPTS.map((b) => `<option value="${b}" ${lib.belonging === b ? 'selected' : ''}>${b}</option>`).join('')}
                    </select>
                    <select class="sel-sm" data-lib-filter="trait" title="按特殊机制/特性筛选">
                      <option value="">全部特性</option>
                      <option value="awake" ${lib.trait === 'awake' ? 'selected' : ''}>🌟 含觉醒 / EX2+</option>
                      <option value="starUA" ${lib.trait === 'starUA' ? 'selected' : ''}>⭐ 含星级专属能力</option>
                      <option value="dualRace" ${lib.trait === 'dualRace' ? 'selected' : ''}>🧬 双种族角色</option>
                      <option value="god" ${lib.trait === 'god' ? 'selected' : ''}>✨ 自带神属性</option>
                      <option value="accAttr" ${lib.trait === 'accAttr' ? 'selected' : ''}>💍 专饰「属性计数+1」</option>
                      <option value="subAttr" ${lib.trait === 'subAttr' ? 'selected' : ''}>🌈 含副属性付与</option>
                    </select>
                    <select class="sel-sm" data-lib-filter="sortBy" title="结果排序方式">
                      <option value="no" ${(lib.sortBy || 'no') === 'no' ? 'selected' : ''}>排序: 默认编号</option>
                      <option value="release_desc" ${lib.sortBy === 'release_desc' ? 'selected' : ''}>排序: 实装日期 ↓</option>
                      <option value="release_asc" ${lib.sortBy === 'release_asc' ? 'selected' : ''}>排序: 实装日期 ↑</option>
                      <option value="atk_desc" ${lib.sortBy === 'atk_desc' ? 'selected' : ''}>排序: ATK ↓</option>
                      <option value="hp_desc" ${lib.sortBy === 'hp_desc' ? 'selected' : ''}>排序: HP ↓</option>
                      <option value="exInit_desc" ${lib.sortBy === 'exInit_desc' ? 'selected' : ''}>排序: 初期EX ↓</option>
                      <option value="exUp_desc" ${lib.sortBy === 'exUp_desc' ? 'selected' : ''}>排序: EX上昇 ↓</option>
                      <option value="ctMin_asc" ${lib.sortBy === 'ctMin_asc' ? 'selected' : ''}>排序: 最速CT ↑</option>
                    </select>
                    <select class="sel-sm" data-lib-filter="tier" title="切换预览养成档位与星级专属能力">
                      ${GROWTH_TIER_KEYS.map((tk) => `<option value="${tk}" ${(lib.tier || 'C3') === tk ? 'selected' : ''}>档位: ${tk}${tk === '★4' ? '(推算)' : ''}</option>`).join('')}
                    </select>`
                  : ''
              }
              ${
                lib.tab === 'skills'
                  ? `<select class="sel-sm" data-lib-filter="skillSlot" title="按技能类别筛选">
                      <option value="">全技能类别</option>
                      <option value="EX1" ${lib.skillSlot === 'EX1' ? 'selected' : ''}>EX1</option>
                      <option value="EX1+" ${lib.skillSlot === 'EX1+' ? 'selected' : ''}>EX1+</option>
                      <option value="EX2" ${lib.skillSlot === 'EX2' ? 'selected' : ''}>EX2</option>
                      <option value="EX2+" ${lib.skillSlot === 'EX2+' ? 'selected' : ''}>EX2+</option>
                      <option value="state" ${lib.skillSlot === 'state' ? 'selected' : ''}>🌟 觉醒 / 固有状态</option>
                      <option value="sister" ${lib.skillSlot === 'sister' ? 'selected' : ''}>🤝 Sister 技能</option>
                    </select>
                    <select class="sel-sm" data-lib-filter="effectType" title="按伤害/Buff效果类型筛选">
                      <option value="">全部 Buff/效果</option>
                      ${LIB_EFFECT_TYPE_OPTS.map((et) => `<option value="${et}" ${lib.effectType === et ? 'selected' : ''}>${et}</option>`).join('')}
                    </select>
                    <select class="sel-sm" data-lib-filter="loopTag" title="按循环/特殊机制筛选">
                      <option value="">全部循环/机制</option>
                      <option value="starUA" ${lib.loopTag === 'starUA' ? 'selected' : ''}>⭐ 含星级专属加成</option>
                      <option value="cumulative" ${lib.loopTag === 'cumulative' ? 'selected' : ''}>📈 累加型技能</option>
                      <option value="notes" ${lib.loopTag === 'notes' ? 'selected' : ''}>⚡ ノーツ前进</option>
                      <option value="ct" ${lib.loopTag === 'ct' ? 'selected' : ''}>⏱ 行动CT缩短/延迟</option>
                      <option value="exUp" ${lib.loopTag === 'exUp' ? 'selected' : ''}>🔋 EX上昇アップ</option>
                      <option value="exGain" ${lib.loopTag === 'exGain' ? 'selected' : ''}>💧 EX槽回复/吸收</option>
                      <option value="exReduce" ${lib.loopTag === 'exReduce' ? 'selected' : ''}>🏷 EX消费减轻</option>
                      <option value="charge" ${lib.loopTag === 'charge' ? 'selected' : ''}>🔥 チャージ付与</option>
                      <option value="subAttr" ${lib.loopTag === 'subAttr' ? 'selected' : ''}>🌈 副属性付与</option>
                      <option value="returnPos" ${lib.loopTag === 'returnPos' ? 'selected' : ''}>↩ 退1CT / 贴位</option>
                      <option value="reAdvent" ${lib.loopTag === 'reAdvent' ? 'selected' : ''}>🔄 再臨 / 再行动</option>
                      <option value="rushGain" ${lib.loopTag === 'rushGain' ? 'selected' : ''}>💨 RUSH增加</option>
                      <option value="knockback" ${lib.loopTag === 'knockback' ? 'selected' : ''}>🌀 击退 / 强制移动</option>
                      <option value="heal" ${lib.loopTag === 'heal' ? 'selected' : ''}>💚 HP回复 / OH</option>
                    </select>
                    <select class="sel-sm" data-lib-filter="tier" title="切换技能星级专属加成预览档位">
                      ${GROWTH_TIER_KEYS.map((tk) => `<option value="${tk}" ${(lib.tier || 'C3') === tk ? 'selected' : ''}>星级预览: ${tk}</option>`).join('')}
                    </select>`
                  : ''
              }
              ${
                lib.tab === 'sisters'
                  ? `<select class="sel-sm" data-lib-filter="sisSpeed" title="按充能速度筛选">
                      <option value="">全部充能速度</option>
                      <option value="fast6" ${lib.sisSpeed === 'fast6' ? 'selected' : ''}>⚡ 极快 (6)</option>
                      <option value="mid9" ${lib.sisSpeed === 'mid9' ? 'selected' : ''}>速 (09～10)</option>
                      <option value="std12" ${lib.sisSpeed === 'std12' ? 'selected' : ''}>标准 (12～13)</option>
                      <option value="slow15" ${lib.sisSpeed === 'slow15' ? 'selected' : ''}>慢 (15～16)</option>
                    </select>
                    <select class="sel-sm" data-lib-filter="sisTag" title="按 Sister 功能标签筛选">
                      <option value="">全部功能标签</option>
                      <option value="cumulative" ${lib.sisTag === 'cumulative' ? 'selected' : ''}>📈 累加 / RUSH 缩放</option>
                      <option value="notes" ${lib.sisTag === 'notes' ? 'selected' : ''}>⚡ 拉条 / ノーツ前进</option>
                      <option value="ct" ${lib.sisTag === 'ct' ? 'selected' : ''}>⏱ 缩CT / 行动加速</option>
                      <option value="exGain" ${lib.sisTag === 'exGain' ? 'selected' : ''}>💧 初期EX / 回EX</option>
                      <option value="uniEx" ${lib.sisTag === 'uniEx' ? 'selected' : ''}>🤝 合击EX / 合击增幅</option>
                      <option value="atk" ${lib.sisTag === 'atk' ? 'selected' : ''}>⚔️ 加攻 / 基础ATK%</option>
                      <option value="crit" ${lib.sisTag === 'crit' ? 'selected' : ''}>💥 暴伤 / 暴击</option>
                      <option value="vuln" ${lib.sisTag === 'vuln' ? 'selected' : ''}>🎯 易伤</option>
                      <option value="charge" ${lib.sisTag === 'charge' ? 'selected' : ''}>🔥 チャージ关联</option>
                    </select>`
                  : ''
              }
              ${
                activeFilterCount > 0
                  ? `<button class="btn btn-xs" id="btn-lib-reset" title="清空当前全部筛选与排序条件">🔄 重置筛选 (${activeFilterCount})</button>`
                  : ''
              }
            </div>
          </div>`
        : ''
    }

    <div class="card" id="lib-results-card">${contentHtml}</div>
  `;
}
