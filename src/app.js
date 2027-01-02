// Kurusta Calculator v3.2.7 — Main Application Controller
import {
  APP_AUTHOR,
  APP_VERSION,
  DATA_DATE,
  NORMAL_ENCHANT_BY_ID,
  OVER_ENCHANT_BY_ID,
  computePreBattleStats,
  getOverEnchantsForProfession,
  resolveCardTierStats,
  resolveMemberEnchants,
  resolveMemberEquipment,
  setGearPreset,
} from './engine/constants.js';
import { buildDbIndex, clampBattleLevel, evaluateDamage, evaluateTimelineDamage, inkLevel } from './engine/damageEngine.js';
import { normalizeEnemyNote, parseEnemyTarget } from './engine/enemyNotes.js';
import { buildSteadySyncPlan, buildSyncedSkillRecords, simulateTimeline } from './engine/exLoopEngine.js';
import { applyBulkRaidLeader, getRowActingSlotIndices, normalizeShieldLen, resolveRaidRowLeaderSlot, resolveRaidTimelinePlan } from './engine/raidEngine.js';
import {
  clearCorruptedSavedBackup,
  createDefaultState,
  createEmptyNormalEnchants,
  createEmptyTeam,
  detectEnemyCountConflicts,
  exportBackupJson,
  getCorruptedSavedBackup,
  hydrateMemberEnchantsFromCard,
  importBackupJson,
  loadSavedState,
  moveTeamSlot,
  reconcileLegacyExtraHitsNotice,
  reconcileSyncedSkillRecordsWithTeam,
  resetActiveTeamWorkspace,
  resetAllCardEnchantsToDefault,
  resetCardEnchantsToDefault,
  resolveEnemyCountConflicts,
  saveState,
  setCardEnchants,
  switchActiveTeam,
  syncAllTeamsCardEnchants,
  upgradeLegacyCardEnchants,
} from './state.js';
import { renderExLoopPage, renderExTracePopoverHtml } from './ui/exLoopView.js';
import { createFullBattleUi, renderAxisModeSwitch } from './ui/fullBattleView.js';
import { closeExAxisExportModal, openExAxisExportModal } from './ui/exAxisExport.js';
import { closeSisterPicker, openSisterPicker } from './ui/sisterPicker.js';
import { bindSearchInput } from './ui/searchInput.js';
import { renderDamagePage } from './ui/damageView.js';
import { renderSkillsPage, renderTeamPage } from './ui/teamSkillView.js';
import { renderLibraryPage, renderRaidPage, renderScorePage } from './ui/raidLibView.js';

const NAV_ITEMS = [
  { id: 'exloop', icon: '⚡', label: 'EX 循环', shortLabel: 'EX轴', badge: 'NEW' },
  { id: 'damage', icon: '🎯', label: '伤害计算', shortLabel: '伤害' },
  { id: 'team', icon: '👥', label: '阵容配置', shortLabel: '阵容' },
  { id: 'skills', icon: '✨', label: '技能登记', shortLabel: '技能' },
  { id: 'raid', icon: '🛡️', label: '总力战削盾', shortLabel: '削盾' },
  { id: 'score', icon: '🏆', label: '总力战分数', shortLabel: '分数' },
  { id: 'library', icon: '📚', label: '资料库 & 备份', shortLabel: '图鉴' },
];

export function bootApp(db) {
  const dbIndex = buildDbIndex(db);
  let state = loadSavedState();
  upgradeLegacyCardEnchants(state, dbIndex);
  let toastTimer = null;

  const rootEl = document.getElementById('app');
  const fullUi = createFullBattleUi(dbIndex, () => state, render, persistState, showToast);

  function showToast(msg) {
    let el = document.getElementById('toast-box');
    if (!el) {
      el = document.createElement('div');
      el.id = 'toast-box';
      el.className = 'toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.style.display = 'none';
    }, 2600);
  }

  function applyTheme() {
    const isLight = state.theme === 'light';
    document.documentElement.setAttribute('data-theme', isLight ? 'light' : 'dark');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', isLight ? '#eef2fa' : '#080d1a');
    if (window.Android && typeof window.Android.setThemeMode === 'function') {
      try {
        window.Android.setThemeMode(!isLight);
      } catch {}
    }
  }

  let saveFailNotified = false;
  let lastMigrationNotice = '';
  let enemyConflictDismissed = false;
  let lastSyncDiffNotice = null;
  let lastSteadySyncUndo = null;
  let prevRenderedPage = null;
  let inkPickerTeam = null;
  let mobileActiveTeamSlot = 0;
  let mobileExpandAllTeamSlots = false;
  const expandedTlSkillKeys = new Set();

  function getActiveTeamSlotKeys() {
    const tm = state.teams?.[state.activeTeamIndex];
    return [0, 1, 2, 3, 4].map((idx) => {
      const m = tm?.members?.[idx];
      return m?.char && m?.face ? `${m.char}|${m.face}` : '';
    });
  }

  function isSteadySyncUndoValid() {
    if (!lastSteadySyncUndo || lastSteadySyncUndo.teamIndex !== state.activeTeamIndex) return false;
    if (!Array.isArray(lastSteadySyncUndo.slotKeys) || lastSteadySyncUndo.slotKeys.length < 5) return false;
    const curKeys = getActiveTeamSlotKeys();
    return curKeys.every((k, idx) => k === lastSteadySyncUndo.slotKeys[idx]);
  }

  function remapSteadySyncUndoOnSlotMove(fromIdx, toIdx) {
    if (!lastSteadySyncUndo || lastSteadySyncUndo.teamIndex !== state.activeTeamIndex) return;
    const f = Number(fromIdx);
    const t = Number(toIdx);
    if (!Number.isInteger(f) || !Number.isInteger(t) || f < 0 || f > 4 || t < 0 || t > 4 || f === t) return;
    const order = [0, 1, 2, 3, 4];
    const [moved] = order.splice(f, 1);
    order.splice(t, 0, moved);
    const oldToNew = [0, 1, 2, 3, 4];
    order.forEach((oldIdx, newIdx) => {
      oldToNew[oldIdx] = newIdx;
    });
    const permArr = (arr) => (Array.isArray(arr) && arr.length >= 5 ? order.map((oldIdx) => arr[oldIdx]) : arr);
    lastSteadySyncUndo.slotKeys = permArr(lastSteadySyncUndo.slotKeys);
    lastSteadySyncUndo.prevDefaultActions = permArr(lastSteadySyncUndo.prevDefaultActions);
    lastSteadySyncUndo.prevInitPositions = permArr(lastSteadySyncUndo.prevInitPositions);
    if (lastSteadySyncUndo.prevStepOverrides && typeof lastSteadySyncUndo.prevStepOverrides === 'object') {
      const nextOvr = {};
      for (const [stepKey, ovr] of Object.entries(lastSteadySyncUndo.prevStepOverrides)) {
        if (!ovr || typeof ovr !== 'object') {
          nextOvr[stepKey] = ovr;
          continue;
        }
        const copy = { ...ovr };
        if (copy.leader != null && copy.leader !== '' && Number.isFinite(Number(copy.leader))) {
          const oldL = Number(copy.leader);
          if (oldL >= 0 && oldL < 5) copy.leader = oldToNew[oldL];
        }
        for (const mapKey of ['actions', 'stunBreak', 'returnCt']) {
          if (copy[mapKey] && typeof copy[mapKey] === 'object') {
            const remapped = {};
            for (const [oldSlotKey, val] of Object.entries(copy[mapKey])) {
              const oldS = Number(oldSlotKey);
              remapped[Number.isInteger(oldS) && oldS >= 0 && oldS < 5 ? oldToNew[oldS] : oldSlotKey] = val;
            }
            copy[mapKey] = remapped;
          }
        }
        nextOvr[stepKey] = copy;
      }
      lastSteadySyncUndo.prevStepOverrides = nextOvr;
    }
    if (mobileActiveTeamSlot >= 0 && mobileActiveTeamSlot < 5) {
      mobileActiveTeamSlot = oldToNew[mobileActiveTeamSlot];
    }
  }

  function computeSyncDiffFingerprint(st) {
    const tm = st.teams?.[st.activeTeamIndex];
    return JSON.stringify({
      ti: st.activeTeamIndex,
      members: (tm?.members || []).map((m) => [m?.char || '', m?.face || '', m?.tier || '', m?.atk || 0, m?.hp || 0, Boolean(m?.customStats)]),
      sis: [tm?.sister1 || '', tm?.sister2 || ''],
      dmg: {
        ec: st.damage?.enemyCount,
        tgt: st.damage?.target,
        syncedTarget: st.damage?.syncedTarget,
        overrides: st.exLoop?.timeline?.stepOverrides,
        inkAssumeInside: st.damage?.inkAssumeInside,
        zonePriority: st.damage?.zonePriority,
        tn: st.damage?.enemyNotes,
        asp: st.damage?.autoSisterPassive,
        amc: st.damage?.autoRaidMechCut,
        slots: st.damage?.slots,
        uni: st.damage?.unison,
      },
      recs: st.skillRecords,
      sp: st.skillSpecial,
      raid: { r: st.raid?.round, a1: st.raid?.adv1, a2: st.raid?.adv2, e: st.raid?.enemies, sub: st.raid?.subAttr },
    });
  }

  function resetTransientTeamNotices() {
    expandedTlSkillKeys.clear();
    enemyConflictDismissed = false;
    lastSyncDiffNotice = null;
    lastSteadySyncUndo = null;
    mobileActiveTeamSlot = 0;
  }

  function persistState() {
    const saveRes = saveState(state);
    if (!saveRes.ok && !saveFailNotified) {
      saveFailNotified = true;
      showToast(`⚠️ 本地保存失败：${saveRes.error}`);
    } else if (saveRes.ok) {
      saveFailNotified = false;
    }
  }

  let pageSearch = null;
  let liveNumTimer = null;
  function queueNumericRender(input, delay) {
    clearTimeout(liveNumTimer);
    const timer = setTimeout(() => {
      if (liveNumTimer === timer && input.isConnected) render();
    }, delay);
    liveNumTimer = timer;
  }

  function bindPageSearch(ctx) {
    const input = rootEl.querySelector('#inp-team-query, #inp-lib-query');
    if (!input) return null;
    const team = input.id === 'inp-team-query';
    return bindSearchInput(input, () => {
      // Keep the native input and selection intact, even between consecutive conversions.
      persistState();
      const template = document.createElement('template');
      template.innerHTML = team ? renderTeamPage(ctx) : renderLibraryPage(ctx);
      const results = template.content.querySelectorAll('[data-search-results]');
      rootEl.querySelectorAll('[data-search-results]').forEach((node, i) => {
        // Moving individual options reselects a different entry as each one is removed.
        node.replaceWith(results[i]);
      });
    }, {
      delay: 140,
      onCommit(value) {
        if (team) state.teamFilter.query = value;
        else {
          state.library.query = value;
          state.library.page = 1;
        }
      },
    });
  }

  function render(editingEnemyNote = false, { persist = true } = {}) {
    // A page, team or backup change invalidates any outstanding choice.
    pageSearch?.dispose();
    clearTimeout(liveNumTimer);
    liveNumTimer = null;
    closeSisterPicker();
    closeExAxisExportModal();
    applyTheme();
    if (persist) persistState();

    // Preserve focused input id, cursor position, and scroll positions across lightweight full re-render
    const samePageRender = prevRenderedPage === state.activePage;
    const keepInkDetails = samePageRender && state.activePage === 'damage' && rootEl.querySelector('#ink-hit-details')?.open;
    const savedWinX = samePageRender ? window.scrollX : 0;
    const savedWinY = samePageRender ? window.scrollY : 0;
    const savedScrolls = new Map();
    const fallbackWrapScrolls = [];
    if (samePageRender) {
      rootEl.querySelectorAll('[data-scroll-preserve]').forEach((el) => {
        const key = el.dataset.scrollPreserve;
        if (key) savedScrolls.set(key, { left: el.scrollLeft, top: el.scrollTop });
      });
      rootEl.querySelectorAll('.table-wrap:not([data-scroll-preserve])').forEach((el, idx) => {
        if (el.scrollLeft > 0 || el.scrollTop > 0) {
          fallbackWrapScrolls.push({ idx, left: el.scrollLeft, top: el.scrollTop });
        }
      });
    }

    const activeEl = document.activeElement;
    let focusInfo = null;
    if (samePageRender && activeEl && activeEl.id) {
      let start = null;
      let end = null;
      try {
        start = activeEl.selectionStart;
        end = activeEl.selectionEnd;
      } catch {}
      focusInfo = { id: activeEl.id, start, end };
    }

    const baseDamageEval = evaluateDamage(dbIndex, state);
    const activeTeamForTl = state.teams[state.activeTeamIndex] || state.teams[0];
    const fullMode = state.activePage === 'exloop' && state.fullBattle?.mode === 'full';
    if (fullMode || state.activePage !== 'exloop' || (state.exLoop.subTab || 'timeline') !== 'timeline' || inkPickerTeam !== activeTeamForTl) {
      inkPickerTeam = null;
    }
    let timelineForDamage = null;
    let damageEval = baseDamageEval;
    if (!fullMode && state.damage.sourceMode === 'timeline') {
      timelineForDamage = simulateTimeline(dbIndex, activeTeamForTl, state.exLoop, baseDamageEval, state.raid);
      damageEval = evaluateTimelineDamage(dbIndex, state, timelineForDamage, state.damage.timelineEvalStep, {
        includeStepSummaries: state.activePage === 'damage',
      });
    }
    if (
      lastSyncDiffNotice &&
      (state.damage.sourceMode !== 'manual' ||
        lastSyncDiffNotice.teamIndex !== state.activeTeamIndex ||
        lastSyncDiffNotice.fingerprint !== computeSyncDiffFingerprint(state))
    ) {
      lastSyncDiffNotice = null;
    }
    if (lastSteadySyncUndo && !isSteadySyncUndoValid()) {
      lastSteadySyncUndo = null;
    }
    const steadySyncUndo = isSteadySyncUndoValid() ? lastSteadySyncUndo : null;
    const ctx = {
      dbIndex,
      state,
      damageEval,
      baseDamageEval,
      timelineForDamage,
      inkPickerOpen: inkPickerTeam !== null,
      expandedTlSkillKeys,
      syncDiffNotice: lastSyncDiffNotice,
      steadySyncUndo,
      mobileActiveTeamSlot,
      mobileExpandAllTeamSlots,
    };

    let pageHtml = '';
    switch (state.activePage) {
      case 'exloop':
        pageHtml = renderAxisModeSwitch(state) + (fullMode ? fullUi.page(ctx) : renderExLoopPage(ctx));
        break;
      case 'damage':
        pageHtml = renderDamagePage(ctx);
        break;
      case 'team':
        pageHtml = renderTeamPage(ctx);
        break;
      case 'skills':
        pageHtml = renderSkillsPage(ctx);
        break;
      case 'raid':
        pageHtml = renderRaidPage(ctx);
        break;
      case 'score':
        pageHtml = renderScorePage(ctx);
        break;
      case 'library':
        pageHtml = renderLibraryPage(ctx);
        break;
      default:
        pageHtml = renderExLoopPage(ctx);
    }

    const navHtml = NAV_ITEMS.map(
      (n) => `<button class="nav-btn ${state.activePage === n.id ? 'active' : ''}" data-nav="${n.id}">
        <span>${n.icon}</span><span class="nav-lbl-pc">${n.label}</span><span class="nav-lbl-mb">${n.shortLabel || n.label}</span>${n.badge ? `<span class="nav-badge">${n.badge}</span>` : ''}
      </button>`
    ).join('');

    const corruptInfo = getCorruptedSavedBackup();
    const corruptBanner = corruptInfo
      ? `<div class="verdict-banner unstable" style="margin-bottom:12px;font-size:13px">
          <span>⚠️ 检测到损坏的本地存档（${corruptInfo.reason}），已自动回退到默认演示配置以保证页面可用。</span>
          <div class="toolbar" style="gap:6px">
            <button class="btn btn-xs btn-gold" id="btn-export-corrupted">⬇️ 导出原始坏存档</button>
            <button class="btn btn-xs" id="btn-dismiss-corrupted">关闭提示</button>
          </div>
        </div>`
      : '';
    const migBanner = lastMigrationNotice
      ? `<div class="verdict-banner ct_ok_ex_short" style="margin-bottom:12px;font-size:12.5px">
          <span>${lastMigrationNotice}</span>
          <button class="btn btn-xs" id="btn-dismiss-mig">知道了</button>
        </div>`
      : '';
    const enemyConflicts = !enemyConflictDismissed ? detectEnemyCountConflicts(state) : [];
    const enemyConflictBanner = enemyConflicts.length
      ? `<div class="verdict-banner ct_ok_ex_short" id="banner-enemy-conflict" style="margin-bottom:12px;font-size:12.5px;flex-wrap:wrap;gap:8px">
          <span>⚠️ 检测到 ${enemyConflicts.length} 支阵容的敌人数口径不一致（旧备份/存档未联动）：${enemyConflicts
            .map((c) => `<strong>${c.teamName}</strong>（伤害页 ${c.damageEnemies} 敌 vs 削盾/EX轴 ${c.raidEnemies} 敌）`)
            .join('、')}。已保留原值，请选择统一口径：</span>
          <div class="toolbar" style="gap:6px">
            <button class="btn btn-xs btn-primary" data-resolve-enemy-conflict="damage">统一为伤害页敌数</button>
            <button class="btn btn-xs btn-gold" data-resolve-enemy-conflict="raid">统一为削盾/EX轴敌数</button>
            <button class="btn btn-xs" id="btn-dismiss-enemy-conflict">暂不处理</button>
          </div>
        </div>`
      : '';

    if (editingEnemyNote && samePageRender && ['damage', 'exloop'].includes(state.activePage)) {
      // Retain the active number field, its neighbours and all navigation controls.
      // Replacing the form on blur would swallow the next click or Tab.
      const fragment = document.createElement('template');
      fragment.innerHTML = pageHtml;
      const sections = state.activePage === 'exloop'
        ? ['.ex-summary-band', '#tl-step-results']
        : ['#dmg-note-breakdown', '#dmg-results'];
      for (const selector of sections) {
        rootEl.querySelector(selector).replaceWith(fragment.content.querySelector(selector));
      }
    } else rootEl.innerHTML = `
      <div class="app-shell">
        <header class="mobile-topbar">
          <div class="mobile-topbar-brand">
            <span class="mobile-topbar-logo">★</span>
            <span>クルスタ计算器</span>
            <span class="mobile-topbar-ver">v${APP_VERSION}</span>
          </div>
          <div class="toolbar" style="gap:6px">
            <button class="btn btn-xs" id="btn-mobile-theme">${state.theme === 'light' ? '🌙 暗色' : '☀️ 亮色'}</button>
            <button class="btn btn-xs" id="btn-mobile-backup">💾 备份</button>
          </div>
        </header>
        <aside class="sidebar">
          <div class="brand">
            <div class="brand-logo">★</div>
            <div>
              <div class="brand-title">クルスタ计算器</div>
              <div class="brand-sub">v${APP_VERSION} · 数据 ${DATA_DATE}</div>
            </div>
          </div>
          <nav class="nav-list">${navHtml}</nav>
          <div class="sidebar-footer">
            <button class="btn btn-sm" id="btn-toggle-theme">${state.theme === 'light' ? '🌙 切换星夜暗色' : '☀️ 切换清爽亮色'}</button>
            <div>作者：${APP_AUTHOR} · 单文件离线</div>
          </div>
        </aside>
        <main class="main-wrap">${corruptBanner}${migBanner}${enemyConflictBanner}${pageHtml}</main>
      </div>
    `;

    if (keepInkDetails) rootEl.querySelector('#ink-hit-details')?.setAttribute('open', '');
    pageSearch = bindPageSearch(ctx);
    const restoreScrollPositions = () => {
      if (!samePageRender) return;
      savedScrolls.forEach((pos, key) => {
        const el = rootEl.querySelector(`[data-scroll-preserve="${key}"]`);
        if (el) {
          el.scrollLeft = pos.left;
          el.scrollTop = pos.top;
        }
      });
      if (fallbackWrapScrolls.length > 0) {
        const wraps = rootEl.querySelectorAll('.table-wrap:not([data-scroll-preserve])');
        for (const item of fallbackWrapScrolls) {
          if (wraps[item.idx]) {
            wraps[item.idx].scrollLeft = item.left;
            wraps[item.idx].scrollTop = item.top;
          }
        }
      }
      if (window.scrollX !== savedWinX || window.scrollY !== savedWinY) {
        window.scrollTo(savedWinX, savedWinY);
      }
    };

    restoreScrollPositions();

    if (focusInfo) {
      const target = document.getElementById(focusInfo.id);
      if (target) {
        try {
          target.focus({ preventScroll: true });
        } catch {
          target.focus();
        }
        if (typeof focusInfo.start === 'number' && target.setSelectionRange) {
          try {
            target.setSelectionRange(focusInfo.start, focusInfo.end);
          } catch {}
        }
      }
      restoreScrollPositions();
    }
    prevRenderedPage = state.activePage;
    if (typeof syncExPopoverAfterRender === 'function') syncExPopoverAfterRender();
  }

  function applySteadySync({ appendOnly = false } = {}) {
    const activeTeam = state.teams[state.activeTeamIndex] || state.teams[0];
    const baseDmgForPush = evaluateDamage(dbIndex, state);
    const curSteps = Math.max(5, Math.min(80, Math.floor(Number(state.exLoop.timeline.steps) || 16)));
    const prevCovered = Math.max(0, Math.floor(Number(state.exLoop.timeline.steadySyncMeta?.coveredSteps) || 0));
    const appendAfterStep = appendOnly && prevCovered > 0 && prevCovered < curSteps ? prevCovered : 0;

    const plan = buildSteadySyncPlan(dbIndex, activeTeam, state.exLoop, baseDmgForPush, state.raid, {
      targetSteps: curSteps,
      preserveManualOverrides: true,
      preserveExistingOutsideRange: true,
      appendAfterStep,
      existingOverrides: state.exLoop.timeline.stepOverrides,
    });
    if (!plan.ok) {
      showToast('当前稳态拍中没有有效行动，请至少安排 1 次有效行动后再同步');
      render();
      return;
    }
    if (!plan.complete) {
      const firstMm = plan.remainingMismatches[0];
      const mmTxt = firstMm ? `（首个未对齐：第 #${firstMm.step} 步 ${firstMm.char} ${firstMm.planned}≠${firstMm.expected}）` : '';
      showToast(`同步已中止：未能完成第 ${plan.writeFromStep}~${plan.writeToStep} 步周期展开${mmTxt}，原排轴配置保持不变`);
      return;
    }

    if (plan.conflicts.hasAnyUserOverwrite) {
      const title =
        plan.writeFromStep > 1
          ? `补齐新步骤确认（仅写入第 ${plan.writeFromStep}~${plan.writeToStep} 步，保留第 1~${plan.writeFromStep - 1} 步已有动作）：`
          : `稳态同步确认（覆盖第 1~${plan.coveredSteps} 步）：`;
      const lines = [title];
      for (const d of plan.conflicts.details) lines.push(`• ${d}`);
      if (plan.preservedManual.totalFields > 0) {
        const keptParts = [];
        if (plan.preservedManual.returnCtCount > 0) keptParts.push(`返回CT ${plan.preservedManual.returnCtCount} 项`);
        if (plan.preservedManual.leaderCount > 0) keptParts.push(`领队 ${plan.preservedManual.leaderCount} 步`);
        if (plan.preservedManual.stunBreakCount > 0) keptParts.push(`破晕 ${plan.preservedManual.stunBreakCount} 项`);
        if (plan.preservedManual.sisterTrigCount > 0) keptParts.push(`Sister触发 ${plan.preservedManual.sisterTrigCount} 项`);
        lines.push(`• 自动保留非动作手动设置：${keptParts.join('、')}`);
      }
      if (plan.preservedOutOfRange?.actionCount > 0) {
        const outList = plan.preservedOutOfRange.steps.slice(0, 5).map((n) => `#${n}`).join('、');
        const outMore = plan.preservedOutOfRange.steps.length > 5 ? ' 等' : '';
        lines.push(`• 范围外原样保留：第 ${outList}${outMore} 步共 ${plan.preservedOutOfRange.actionCount} 条手动动作`);
      }
      if (plan.emptyBeatCount > 0) {
        lines.push(`• 注意：当前含 ${plan.emptyBeatCount} 个空拍，时间轴会跳过空拍按真实 CT 推进`);
      }
      lines.push('同步后仍可在排轴页顶部一键「撤销上次同步」。是否继续？');
      if (!confirm(lines.join('\n'))) {
        showToast('已取消同步，原排轴配置保持不变');
        return;
      }
    }

    lastSteadySyncUndo = {
      teamIndex: state.activeTeamIndex,
      slotKeys: getActiveTeamSlotKeys(),
      prevDefaultActions: JSON.parse(JSON.stringify(state.exLoop.timeline.defaultActions || ['普攻', '普攻', '普攻', '普攻', '普攻'])),
      prevInitPositions: JSON.parse(JSON.stringify(state.exLoop.timeline.initPositions || ['', '', '', '', ''])),
      prevStepOverrides: JSON.parse(JSON.stringify(state.exLoop.timeline.stepOverrides || {})),
      prevCtMode: state.exLoop.timeline.ctMode || 'max',
      prevSteadySyncMeta: state.exLoop.timeline.steadySyncMeta
        ? JSON.parse(JSON.stringify(state.exLoop.timeline.steadySyncMeta))
        : null,
      coveredSteps: plan.coveredSteps,
      expandedActionCount: plan.expandedActionCount,
    };

    state.exLoop.timeline.defaultActions = plan.nextDefaultActions;
    state.exLoop.timeline.initPositions = plan.nextInitPositions;
    state.exLoop.timeline.stepOverrides = plan.nextStepOverrides;
    state.exLoop.timeline.ctMode = plan.nextCtMode;
    state.exLoop.timeline.steadySyncMeta = {
      coveredSteps: plan.coveredSteps,
      activeBeatCount: plan.activeBeatCount,
      expandedActionCount: plan.expandedActionCount,
      preservedCount: plan.preservedManual.totalFields,
      emptyBeatCount: plan.emptyBeatCount,
      preservedOutOfRangeCount: plan.preservedOutOfRange?.actionCount || 0,
      preservedOutOfRangeSteps: plan.preservedOutOfRange?.steps || [],
    };
    state.exLoop.subTab = 'timeline';

    const notes = [];
    if (plan.expandedActionCount > 0) {
      notes.push(`共 ${plan.expandedActionCount} 条分步动作`);
    }
    if (plan.writeFromStep > 1) {
      notes.push(`已保留第 1~${plan.writeFromStep - 1} 步手调动作`);
    }
    if (plan.preservedManual.totalFields > 0) {
      notes.push(`保留 ${plan.preservedManual.totalFields} 项非动作手填`);
    }
    if (plan.preservedOutOfRange?.actionCount > 0) {
      const outList = plan.preservedOutOfRange.steps.slice(0, 4).map((n) => `#${n}`).join('、');
      notes.push(`范围外保留第 ${outList}${plan.preservedOutOfRange.steps.length > 4 ? '等' : ''} 步 ${plan.preservedOutOfRange.actionCount} 条动作`);
    }
    if (plan.emptyBeatCount > 0) {
      notes.push(`跳过 ${plan.emptyBeatCount} 个空拍`);
    }
    const prefix =
      plan.writeFromStep > 1
        ? `已补齐第 ${plan.writeFromStep}~${plan.writeToStep} 步稳态动作（覆盖第 1~${plan.coveredSteps} 步）`
        : `已同步稳态周期至主排轴工作台（覆盖第 1~${plan.coveredSteps} 步）`;
    showToast(notes.length > 0 ? `${prefix}：${notes.join('，')}` : prefix);
    render();
  }

  function parseNumOrEmpty(val) {
    if (val === '' || val == null) return '';
    const n = Number(val);
    return Number.isFinite(n) ? n : '';
  }

  function setTeamSister(field, name) {
    const team = state.teams[state.activeTeamIndex];
    if (team[field] === name) return;
    team[field] = name;
    if (Array.isArray(state.exLoop?.timeline?.sisterInitTriggers)) {
      state.exLoop.timeline.sisterInitTriggers[field === 'sister1' ? 0 : 1] = '';
    }
    render();
  }

  function setEnemyNote(input) {
    const i = Number(input.dataset.dmgEnemyNotes ?? input.dataset.tlEnemyNotes);
    const value = normalizeEnemyNote(input.value);
    if (state.damage.enemyNotes[i] === value) return;
    state.damage.enemyNotes[i] = value;
    render(true);
  }

  // Unified Click Handler
  rootEl.addEventListener('click', (ev) => {
    const expandNameEl = ev.target.closest('[data-expand-name]');
    if (expandNameEl && !ev.target.closest('button, select, input')) {
      expandNameEl.classList.toggle('is-name-expanded');
      const fullTxt = expandNameEl.dataset.expandName;
      if (fullTxt) showToast(fullTxt);
      return;
    }
    const jumpRow = ev.target.closest('[data-dmg-tl-jump]');
    if (jumpRow) {
      state.damage.timelineEvalStep = Math.max(1, Math.floor(Number(jumpRow.dataset.dmgTlJump) || 1));
      render();
      return;
    }
    const btn = ev.target.closest('button');
    if (!btn) return;
    if (fullUi.click(btn)) return;

    if (btn.id === 'btn-tl-ink-picker') {
      inkPickerTeam = inkPickerTeam ? null : state.teams[state.activeTeamIndex];
      // Only a pending numeric edit needs saving when toggling this view.
      render(false, { persist: liveNumTimer !== null });
      if (ev.detail === 0) rootEl.querySelector('#btn-tl-ink-picker')?.focus({ preventScroll: true });
      return;
    }
    if (btn.dataset.tlInkLane != null && !btn.disabled) {
      const step = Number(btn.closest('[data-tl-ink-fronts]').dataset.tlInkFronts);
      const lane = parseEnemyTarget(btn.dataset.tlInkLane);
      const pinned = parseEnemyTarget(state.exLoop.timeline.stepOverrides[step]?.target);
      setStepTarget(step, pinned === lane ? null : lane);
      if (ev.detail === 0) rootEl.querySelector(`[data-tl-ink-fronts="${step}"] [data-tl-ink-lane="${lane}"]`)?.focus({ preventScroll: true });
      return;
    }

    if (btn.dataset.sisterPicker) {
      pageSearch?.flush();
      clearTimeout(liveNumTimer);
      liveNumTimer = null;
      const field = btn.dataset.sisterPicker;
      openSisterPicker(dbIndex, field, state.teams[state.activeTeamIndex][field], (name) => {
        if (!btn.isConnected) return;
        setTeamSister(field, name);
        rootEl.querySelector(`[data-sister-picker="${field}"]`)?.focus({ preventScroll: true });
      });
      return;
    }
    if (btn.dataset.nav) {
      state.activePage = btn.dataset.nav;
      render();
      return;
    }
    if (btn.id === 'btn-toggle-theme' || btn.id === 'btn-mobile-theme') {
      state.theme = state.theme === 'light' ? 'dark' : 'light';
      render();
      return;
    }
    if (btn.id === 'btn-mobile-backup') {
      state.activePage = 'library';
      state.library.tab = 'help';
      render();
      return;
    }
    if (btn.id === 'btn-toggle-timestop') {
      state.exLoop.timeStopReady = !state.exLoop.timeStopReady;
      showToast(
        state.exLoop.timeStopReady
          ? '已开启「时停已完成」：全员行动 CT 固定为 5CT'
          : '已关闭「时停已完成」：恢复按实际行动 CT 与缩短%计算'
      );
      render();
      return;
    }
    if (btn.id === 'btn-toggle-max-counters') {
      state.exLoop.maxInitCounters = !state.exLoop.maxInitCounters;
      showToast(
        state.exLoop.maxInitCounters
          ? '已开启「初始计数拉满」：累加型、晴餅(10)、爆裂(10)、輪廻/妄想/渇望/威光/制圧/崩壊/星紋及累计Sister均从满值起算'
          : '已关闭「初始计数拉满」：恢复从开局 0 计数逐回合累计'
      );
      render();
      return;
    }
    if (btn.id === 'btn-toggle-ex-adv') {
      state.exLoop.showAdvancedMembers = !state.exLoop.showAdvancedMembers;
      render();
      return;
    }
    if (btn.id === 'btn-toggle-party-strip') {
      state.exLoop.collapsePartyStrip = !state.exLoop.collapsePartyStrip;
      render();
      return;
    }
    if (btn.id === 'btn-toggle-step-details') {
      state.exLoop.showStepDetails = !state.exLoop.showStepDetails;
      render();
      return;
    }
    if (btn.id === 'btn-export-ex-axis-img') {
      const evalBase = evaluateDamage(dbIndex, state);
      openExAxisExportModal({ dbIndex, state, evalBase, showToast });
      return;
    }
    if (btn.id === 'btn-toggle-step-ct') {
      state.exLoop.showStepCt = !state.exLoop.showStepCt;
      render();
      return;
    }
    if (btn.id === 'btn-sis-gauge-toggle') {
      const cur = Number(state.exLoop.timeline.sisterInitGauge ?? 20);
      state.exLoop.timeline.sisterInitGauge = cur >= 100 ? 20 : 100;
      render();
      return;
    }
    if (btn.dataset.tlPreset) {
      const p = btn.dataset.tlPreset;
      if (p === '2+3') {
        state.exLoop.timeline.initPositions = [0, 0, 1, 1, 1];
      } else if (p === '3+2') {
        state.exLoop.timeline.initPositions = [0, 0, 0, 1, 1];
      } else if (p === '2+2+1') {
        state.exLoop.timeline.initPositions = [0, 0, 1, 1, 2];
      } else {
        state.exLoop.timeline.initPositions = ['', '', '', '', ''];
      }
      state.exLoop.timeline.stepOverrides = {};
      state.exLoop.timeline.steadySyncMeta = null;
      state.exLoop.subTab = 'timeline';
      showToast(p === 'auto' ? '已恢复按角色真实 CT 自动起跑' : `已设为 ${p} 1CT 起跑节拍`);
      render();
      return;
    }
    if (btn.dataset.exSubtab) {
      state.exLoop.subTab = btn.dataset.exSubtab;
      render();
      return;
    }
    if (btn.dataset.slotMove != null) {
      const from = Number(btn.dataset.slotMove);
      const dir = Number(btn.dataset.dir) || 0;
      const to = from + dir;
      if (moveTeamSlot(state, from, to)) {
        remapSteadySyncUndoOnSlotMove(from, to);
        const tm = state.teams[state.activeTeamIndex]?.members || [];
        const movedChar = tm[to]?.char || `位置${to + 1}`;
        showToast(`已调整站位：${movedChar} → 位置 ${to + 1}（已同步排轴、装备与削盾）`);
        render();
      }
      return;
    }
    if (btn.dataset.mobileSlotToggle != null) {
      const idx = Number(btn.dataset.mobileSlotToggle);
      if (Number.isInteger(idx) && idx >= 0 && idx < 5) {
        if (mobileExpandAllTeamSlots) {
          mobileExpandAllTeamSlots = false;
          mobileActiveTeamSlot = idx;
        } else {
          mobileActiveTeamSlot = mobileActiveTeamSlot === idx ? -1 : idx;
        }
        render();
      }
      return;
    }
    if (btn.id === 'btn-mobile-team-fold-all') {
      mobileExpandAllTeamSlots = !mobileExpandAllTeamSlots;
      if (!mobileExpandAllTeamSlots && (mobileActiveTeamSlot < 0 || mobileActiveTeamSlot > 4)) {
        mobileActiveTeamSlot = 0;
      }
      render();
      return;
    }
    if (btn.dataset.selectTeam != null) {
      if (switchActiveTeam(state, Number(btn.dataset.selectTeam), dbIndex)) {
        resetTransientTeamNotices();
      }
      render();
      return;
    }
    if (btn.dataset.teamStatsMode) {
      const mode = btn.dataset.teamStatsMode;
      const team = state.teams[state.activeTeamIndex];
      const nextAuto = mode === 'auto';
      if (team.autoBaseStats !== nextAuto) {
        if (!nextAuto) {
          // Switching to direct custom final stats: pre-populate blank/zero ATK/HP from current computed values so user can edit smoothly
          const dmgEval = evaluateDamage(dbIndex, state);
          for (let i = 0; i < 5; i++) {
            const m = team.members[i];
            const sl = dmgEval.partyMeta.slots[i];
            if (!m || !sl?.validCard) continue;
            if (!m.customStats && sl.autoComputedStats) {
              m.atk = sl.autoComputedStats.atk;
              m.hp = sl.autoComputedStats.hp;
            }
          }
        }
        team.autoBaseStats = nextAuto;
        showToast(
          nextAuto
            ? '已切换为自动推算面板：按档位素值 × (1+Sister基础ATK%+附魔ATK%) + 装备计算'
            : '已切换为自定义最终属性：直接填最终 ATK / HP，不经过装备/附魔/Sister基础ATK%重算'
        );
        render();
      }
      return;
    }
    if (btn.dataset.libTab) {
      state.library.tab = btn.dataset.libTab;
      state.library.page = 1;
      render();
      return;
    }
    if (btn.dataset.clKind != null) {
      state.library.changelogKind = btn.dataset.clKind;
      render();
      return;
    }
    if (btn.dataset.libPage != null) {
      const nextP = Math.max(1, Math.floor(Number(btn.dataset.libPage) || 1));
      if (state.library.page !== nextP) {
        state.library.page = nextP;
        render();
        if (btn.dataset.libPagerPos === 'bottom') {
          const libCard = document.getElementById('lib-results-card');
          if (libCard) libCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      }
      return;
    }
    if (btn.id === 'btn-lib-reset') {
      Object.assign(state.library, {
        query: '',
        attr: '',
        race: '',
        prof: '',
        attackType: '',
        belonging: '',
        trait: '',
        sortBy: 'no',
        skillSlot: '',
        effectType: '',
        loopTag: '',
        sisSpeed: '',
        sisTag: '',
        page: 1,
      });
      render();
      return;
    }
    if (btn.id === 'btn-jump-to-damage-ct') {
      state.damage.sourceMode = 'timeline';
      state.activePage = 'damage';
      showToast('已按 EX 轴真实 CT 持续时间核算伤害与 Buff 覆盖');
      render();
      return;
    }
    if (btn.dataset.dmgSource) {
      state.damage.sourceMode = btn.dataset.dmgSource === 'manual' ? 'manual' : 'timeline';
      if (state.damage.sourceMode === 'timeline') lastSyncDiffNotice = null;
      render();
      return;
    }
    if (btn.dataset.dmgTlJump != null) {
      state.damage.timelineEvalStep = Math.max(1, Math.floor(Number(btn.dataset.dmgTlJump) || 1));
      render();
      return;
    }
    if (btn.id === 'btn-dmg-tl-prev' || btn.id === 'btn-dmg-tl-next' || btn.id === 'btn-dmg-tl-last') {
      const totalSteps = Math.max(5, Math.min(80, Number(state.exLoop?.timeline?.steps) || 16));
      if (btn.id === 'btn-dmg-tl-last') {
        state.damage.timelineEvalStep = '';
      } else {
        const cur =
          state.damage.timelineEvalStep !== '' && state.damage.timelineEvalStep != null
            ? Number(state.damage.timelineEvalStep)
            : totalSteps;
        const delta = btn.id === 'btn-dmg-tl-prev' ? -1 : 1;
        state.damage.timelineEvalStep = Math.max(1, Math.min(totalSteps, cur + delta));
      }
      render();
      return;
    }
    if (btn.id === 'btn-toggle-buff-cov') {
      state.damage.showBuffCoverage = !state.damage.showBuffCoverage;
      render();
      return;
    }
    if (btn.id === 'btn-toggle-axis-overview') {
      state.damage.showAxisOverview = !state.damage.showAxisOverview;
      render();
      return;
    }
    if (btn.id === 'btn-toggle-adv') {
      state.damage.showAdvanced = !state.damage.showAdvanced;
      render();
      return;
    }
    if (btn.id === 'btn-toggle-details') {
      state.damage.showDetails = !state.damage.showDetails;
      render();
      return;
    }
    if (btn.dataset.setAllTier) {
      const tk = btn.dataset.setAllTier;
      for (let i = 0; i < 5; i++) {
        state.exLoop.members[i].tier = tk;
        state.exLoop.members[i].limitBreakReducePct = '';
        if (state.teams[state.activeTeamIndex]?.members?.[i]) {
          state.teams[state.activeTeamIndex].members[i].tier = tk;
          state.teams[state.activeTeamIndex].members[i].limitBreakReducePct = '';
        }
      }
      showToast(`已将全队养成档位设为 ${tk}`);
      render();
      return;
    }
    if (btn.id === 'btn-reset-team-filter') {
      state.teamFilter = { attr: '', race: '', prof: '', attackType: '', belonging: '', query: '' };
      render();
      return;
    }
    if (btn.id === 'btn-clear-active-team') {
      const curIdx = state.activeTeamIndex;
      const curName = state.teams[curIdx]?.name || `阵容${curIdx + 1}`;
      state.teams[curIdx] = createEmptyTeam(curName);
      resetActiveTeamWorkspace(state);
      reconcileLegacyExtraHitsNotice(state);
      expandedTlSkillKeys.clear();
      lastSteadySyncUndo = null;
      showToast(`已清空 ${curName} 的角色、EX 排轴、技能登记与削盾配置（不影响其他阵容及角色附魔记忆）`);
      render();
      return;
    }
    if (btn.id === 'btn-reset-all-enchants') {
      resetAllCardEnchantsToDefault(state, dbIndex);
      showToast('已将全角色附魔词条恢复为五职业 GOD 默认配置');
      render();
      return;
    }
    if (btn.dataset.resetCardEnchant != null) {
      const i = Number(btn.dataset.resetCardEnchant);
      const m = state.teams[state.activeTeamIndex].members[i];
      if (m?.char && m?.face) {
        const card = dbIndex.cardByKey.get(`${m.char}|${m.face}`);
        resetCardEnchantsToDefault(state, m.char, m.face, card?.profession || '');
        showToast(`${m.char} 已恢复本职业默认附魔词条（全队伍同步）`);
        render();
      }
      return;
    }
    if (btn.dataset.normClear != null) {
      const i = Number(btn.dataset.normClear);
      const m = state.teams[state.activeTeamIndex].members[i];
      if (m.char && m.face) {
        setCardEnchants(state, m.char, m.face, {
          enchantType: m.enchantType || '无',
          enchantVal: m.enchantVal ?? 0,
          normalEnchants: createEmptyNormalEnchants(),
        });
      } else {
        m.normalEnchants = createEmptyNormalEnchants();
      }
      render();
      return;
    }
    if (btn.dataset.resetEquip != null) {
      const i = Number(btn.dataset.resetEquip);
      const m = state.teams[state.activeTeamIndex].members[i];
      if (m) {
        m.equipAtk = '';
        m.equipHp = '';
        m.equipCritDmg = '';
        m.magicBroom = null;
        m.critArmor = null;
        m.equipExInit = '';
        m.equipExUp = '';
        m.equipCtDelta = '';
      }
      if (state.exLoop?.members?.[i]) {
        state.exLoop.members[i].equipExInit = '';
        state.exLoop.members[i].equipExUp = '';
        state.exLoop.members[i].equipCtDelta = '';
      }
      showToast(`位置 ${i + 1} 已恢复标配武防 + 专属饰品自动数值`);
      render();
      return;
    }
    if (btn.dataset.applyTierStats != null) {
      const i = Number(btn.dataset.applyTierStats);
      const team = state.teams[state.activeTeamIndex];
      const m = team.members[i];
      const card = m.char && m.face ? dbIndex.cardByKey.get(`${m.char}|${m.face}`) : null;
      if (card) {
        const tier = m.tier || state.exLoop.members[i]?.tier || 'C3';
        const dmgEval = evaluateDamage(dbIndex, state);
        const sisPct = dmgEval.partyMeta.slots[i]?.sisterBaseAtkPct || 0;
        const ench = resolveMemberEnchants(m, state.damage?.slots?.[i], state.exLoop?.members?.[i]);
        const eqInfo = resolveMemberEquipment(card, m, state.exLoop?.members?.[i], team);
        const pre = computePreBattleStats(card, tier, {
          sisterBaseAtkPct: sisPct,
          enchantAtkPct: ench.atkPct,
          enchantHpPct: ench.hpPct,
          equipAtk: eqInfo.equipAtk,
          equipHp: eqInfo.equipHp,
        });
        m.atk = pre.atk;
        m.hp = pre.hp;
        showToast(`已套用 ${m.char} (${tier}) + Sister(+${sisPct}%) + 装备(ATK+${eqInfo.equipAtk}/HP+${eqInfo.equipHp}) → ATK ${m.atk} / HP ${m.hp}`);
        render();
      }
      return;
    }

    // EX-Loop Beat presets & actions
    if (btn.dataset.presetBeats) {
      const p = btn.dataset.presetBeats;
      if (p === '2+3') {
        state.exLoop.steady.beats = [
          { name: '拍 A (左2人)', actions: [{ slotIdx: 0, action: 'EX1' }, { slotIdx: 1, action: 'EX1' }] },
          { name: '拍 B (右3人)', actions: [{ slotIdx: 2, action: 'EX2' }, { slotIdx: 3, action: 'EX1' }, { slotIdx: 4, action: '普攻' }] },
        ];
      } else if (p === '3+2') {
        state.exLoop.steady.beats = [
          { name: '拍 A (左3人)', actions: [{ slotIdx: 0, action: 'EX1' }, { slotIdx: 1, action: 'EX1' }, { slotIdx: 2, action: 'EX2' }] },
          { name: '拍 B (右2人)', actions: [{ slotIdx: 3, action: 'EX1' }, { slotIdx: 4, action: '普攻' }] },
        ];
      } else if (p === '2+2+1') {
        state.exLoop.steady.beats = [
          { name: '拍 A (1+2)', actions: [{ slotIdx: 0, action: 'EX1' }, { slotIdx: 1, action: 'EX1' }] },
          { name: '拍 B (3+4)', actions: [{ slotIdx: 2, action: 'EX2' }, { slotIdx: 3, action: 'EX1' }] },
          { name: '拍 C (5)', actions: [{ slotIdx: 4, action: 'EX2' }] },
        ];
      }
      render();
      return;
    }
    if (btn.id === 'btn-add-beat') {
      state.exLoop.steady.beats.push({ name: `拍 ${state.exLoop.steady.beats.length + 1}`, actions: [] });
      render();
      return;
    }
    if (btn.dataset.beatDel != null) {
      state.exLoop.steady.beats.splice(Number(btn.dataset.beatDel), 1);
      render();
      return;
    }
    if (btn.id === 'btn-push-to-timeline') {
      applySteadySync({ appendOnly: false });
      return;
    }
    if (btn.id === 'btn-reexpand-steady-sync') {
      applySteadySync({ appendOnly: true });
      return;
    }
    if (btn.id === 'btn-undo-steady-sync') {
      if (isSteadySyncUndoValid()) {
        state.exLoop.timeline.defaultActions = lastSteadySyncUndo.prevDefaultActions;
        state.exLoop.timeline.initPositions = lastSteadySyncUndo.prevInitPositions;
        state.exLoop.timeline.stepOverrides = lastSteadySyncUndo.prevStepOverrides;
        state.exLoop.timeline.ctMode = lastSteadySyncUndo.prevCtMode;
        state.exLoop.timeline.steadySyncMeta = lastSteadySyncUndo.prevSteadySyncMeta;
        lastSteadySyncUndo = null;
        showToast('已撤销上次稳态同步，恢复原排轴配置');
        render();
      } else {
        lastSteadySyncUndo = null;
        showToast('阵容角色已变更，原稳态同步撤销记录已自动失效');
        render();
      }
      return;
    }
    if (btn.id === 'btn-clear-tl-overrides') {
      state.exLoop.timeline.stepOverrides = {};
      state.exLoop.timeline.steadySyncMeta = null;
      showToast('已清除全部手动步数覆写');
      render();
      return;
    }
    if (btn.dataset.tlStun != null) {
      const stNum = Number(btn.dataset.tlStun);
      const si = Number(btn.dataset.slot);
      if (!state.exLoop.timeline.stepOverrides[stNum]) state.exLoop.timeline.stepOverrides[stNum] = {};
      if (!state.exLoop.timeline.stepOverrides[stNum].stunBreak) state.exLoop.timeline.stepOverrides[stNum].stunBreak = {};
      const sbMap = state.exLoop.timeline.stepOverrides[stNum].stunBreak;
      const curVal = Object.prototype.hasOwnProperty.call(sbMap, si)
        ? Boolean(sbMap[si])
        : Boolean(state.exLoop.timeline.assumeStunBreak);
      sbMap[si] = !curVal;
      render();
      return;
    }
    if (btn.id === 'btn-jump-to-raid') {
      state.raid.linkExLoop = true;
      if (state.raid.anchorMode !== 'start') {
        state.raid.anchorStep = '';
      }
      state.activePage = 'raid';
      const s1 = normalizeShieldLen(state.raid.shield1Len, 10);
      const s2 = normalizeShieldLen(state.raid.shield2Len, 10);
      const lenDesc = state.raid.round === 'r3' ? `一盾${s1}CT / 二盾${s2}CT` : `削盾轴长 ${s1}CT`;
      showToast(`已联动 EX 循环 → 总力战削盾（${lenDesc}）`);
      render();
      return;
    }
    if (btn.dataset.raidFitShield) {
      const which = btn.dataset.raidFitShield;
      const nextLen = normalizeShieldLen(btn.dataset.len, 10);
      if (which === '2') {
        state.raid.shield2Len = nextLen;
        showToast(`已将 r3 二盾轴长设为 ${nextLen}CT`);
      } else {
        state.raid.shield1Len = nextLen;
        showToast(`已将一盾轴长设为 ${nextLen}CT`);
      }
      render();
      return;
    }
    if (btn.id === 'btn-raid-copy-from-ex') {
      const team = state.teams[state.activeTeamIndex] || state.teams[0];
      const dmgEval = evaluateDamage(dbIndex, state);
      const tlRes = simulateTimeline(dbIndex, team, state.exLoop, dmgEval, state.raid);
      const plan = resolveRaidTimelinePlan(dbIndex, dmgEval, tlRes, state.raid);
      const mapped = plan.mapped;
      state.raid.rows = mapped.rows.map((r) => ({
        leader: r.leader,
        leaderSlot: r.leaderSlot ?? null,
        actions: [...r.actions],
        stepSubAttrs: Array.isArray(r.stepSubAttrs) ? [...r.stepSubAttrs] : ['', '', '', '', ''],
        stepGodFlags: Array.isArray(r.stepGodFlags) ? [...r.stepGodFlags] : [false, false, false, false, false],
      }));
      state.raid.linkExLoop = false;
      const lenDesc = state.raid.round === 'r3' ? `一盾${mapped.shield1Len}CT+二盾${mapped.shield2Len}CT` : `${mapped.shield1Len}CT盾`;
      showToast(`已按 ${lenDesc} 拷贝 EX 排轴（命中 ${mapped.mappedCount} 行动CT）为独立手动表`);
      render();
      return;
    }
    if (btn.id === 'btn-raid-apply-bulk-leader') {
      const team = state.teams[state.activeTeamIndex] || state.teams[0];
      const dmgEval = evaluateDamage(dbIndex, state);
      const slots = dmgEval.partyMeta.slots;
      const choice = state.raid.bulkLeaderChoice ?? '__auto_adv__';
      const mapped = state.raid.linkExLoop
        ? resolveRaidTimelinePlan(dbIndex, dmgEval, simulateTimeline(dbIndex, team, state.exLoop, dmgEval, state.raid), state.raid).mapped
        : null;
      const res = applyBulkRaidLeader({
        choice,
        slots,
        raidState: state.raid,
        exTimelineState: state.exLoop.timeline,
        mapped,
        dbIndex,
      });
      if (res.updatedCount === 0) {
        showToast(choice === '__auto_adv__' ? '当前削盾表没有有效行动行可设置领队' : '该角色在当前削盾表没有出手 CT 行');
      } else {
        const label = choice === '__auto_adv__' ? '优先有利角色' : slots[Number(choice)]?.char || '';
        showToast(`已统一将 ${res.updatedCount} 个行动 CT 行的领队设为「${label}」${state.raid.linkExLoop ? '（同步更新 EX 排轴）' : ''}`);
      }
      render();
      return;
    }
    if (btn.id === 'btn-raid-clear') {
      state.raid.rows = Array.from({ length: 23 }, () => ({ leader: '', leaderSlot: null, actions: ['', '', '', '', ''] }));
      state.raid.linkExLoop = false;
      showToast('已清空手动削盾表');
      render();
      return;
    }
    if (btn.id === 'btn-sync-tl-to-skills' || btn.id === 'btn-skills-copy-tl-to-manual') {
      const team = state.teams[state.activeTeamIndex] || state.teams[0];
      const dmgEval = evaluateDamage(dbIndex, state);
      const tlRes = simulateTimeline(dbIndex, team, state.exLoop, dmgEval, state.raid);
      const liveEvalBeforeSync = evaluateTimelineDamage(dbIndex, state, tlRes, state.damage.timelineEvalStep, {
        includeStepSummaries: false,
      });
      const synced = buildSyncedSkillRecords(dbIndex, tlRes, state.skillRecords, 30, state.damage.timelineEvalStep, state.damage);
      const hadPrevSynced = (state.skillRecords || []).some((r) => r._syncSource === 'exloop');
      const hasSyncedExtraHits = Boolean(
        synced.damageSnapshot?.slots?.some((sl) => sl?.syncedExtraHits !== '' && sl?.syncedExtraHits != null)
      );
      if (
        synced.exCount === 0 &&
        synced.stateLabels.length === 0 &&
        synced.sisterLabels.length === 0 &&
        !hadPrevSynced &&
        !synced.notesRateOnly &&
        !synced.inkOnly &&
        !synced.zoneOnly &&
        !synced.targetOnly &&
        !hasSyncedExtraHits
      ) {
        showToast('当前评估步没有存活的 EX 技能 Buff、觉醒/星纹状态或手填追加攻击次数');
        return;
      }
      state.skillRecords = synced.records;
      if (synced.damageSnapshot) {
        const dsSnap = synced.damageSnapshot;
        state.damage.syncedTarget = dsSnap.target;
        for (let si = 0; si < 5; si++) {
          const src = dsSnap.slots[si];
          const dst = state.damage.slots[si];
          if (!src || !dst) continue;
          dst.acting = src.acting;
          dst.skill = src.skill;
          dst.rush = src.rush;
          dst.overheal = src.overheal;
          dst.consumedEx = src.consumedEx;
          dst.useCount = src.useCount;
          dst.manualExtraHits = '';
          dst.syncedExtraHits = src.syncedExtraHits != null ? src.syncedExtraHits : '';
          dst.syncedExtraHitsMeta = src.syncedExtraHitsMeta ? { ...src.syncedExtraHitsMeta } : null;
          dst.charge = src.charge;
          if (src.syncedLily) dst.syncedLily = src.syncedLily;
          else delete dst.syncedLily;
          delete dst.syncedInk;
          delete dst.inkInactive;
          if (src.inkLv != null) {
            dst.inkLv = src.inkLv;
            dst.inkFronts = src.inkFronts;
            if (src.inkInactive) dst.inkInactive = true;
            if (src.syncedInk) dst.syncedInk = src.syncedInk;
          }
          if (src.renki != null) {
            dst.renki = src.renki;
            dst.swordDance = src.swordDance;
          }
        }
        state.damage.unison.leader = dsSnap.unisonLeader;
        state.damage.unison.rush = dsSnap.unisonRush;
      }
      state.damage.sourceMode = 'manual';
      const manualEvalAfterSync = evaluateDamage(dbIndex, state);
      const lt = liveEvalBeforeSync?.totals || {};
      const mt = manualEvalAfterSync?.totals || {};
      const dSkill = Math.round((mt.skillExp || 0) - (lt.skillExp || 0));
      const dNormal = Math.round((mt.normalExp || 0) - (lt.normalExp || 0));
      const dUnison = Math.round((mt.unisonExp || 0) - (lt.unisonExp || 0));
      const dTotal = Math.round((mt.grandTotalExp || 0) - (lt.grandTotalExp || 0));
      if (dSkill !== 0 || dNormal !== 0 || dUnison !== 0 || dTotal !== 0) {
        lastSyncDiffNotice = {
          teamIndex: state.activeTeamIndex,
          teamName: team.name || `阵容${state.activeTeamIndex + 1}`,
          fingerprint: computeSyncDiffFingerprint(state),
          evalStep: synced.evalStep,
          evalCt: synced.evalCt,
          dSkill,
          dNormal,
          dUnison,
          dTotal,
          liveTotal: Math.round(lt.grandTotalExp || 0),
          manualTotal: Math.round(mt.grandTotalExp || 0),
        };
      } else {
        lastSyncDiffNotice = null;
      }
      const parts = [];
      if (synced.exCount > 0) parts.push(`${synced.exCount} 项存活 EX`);
      if (synced.stateLabels.length > 0) parts.push(`${synced.stateLabels.length} 项状态(${synced.stateLabels.join('、')})`);
      if (synced.sisterLabels.length > 0) parts.push(`Sister主动(${synced.sisterLabels.join('、')})`);
      if (synced.notesRateOnly) parts.push('逐敌ノーツ伤害');
      if (synced.inkOnly) parts.push('墨染快照');
      if (synced.zoneOnly) parts.push('出手时的区域状态');
      if (synced.targetOnly) parts.push('本步攻击');
      if (parts.length === 0 && hasSyncedExtraHits) parts.push('当前步出手参数与追加攻击次数');
      const stepTag = synced.evalStep > 0 ? `第 #${synced.evalStep} 步 (T=${synced.evalCt}CT) ${synced.damageSnapshot.target} ` : '';
      const skipNote = synced.expiredSkipped > 0 ? `，已过滤 ${synced.expiredSkipped} 项过期技能` : '';
      const truncNote = synced.truncated ? '（⚠️ 已达 30 条上限，超出部分未同步）' : '';
      const diffNote =
        lastSyncDiffNotice
          ? `（静态口径总伤差 ${dTotal >= 0 ? '+' : ''}${dTotal.toLocaleString('en-US')}，详见横幅）`
          : '';
      showToast((parts.length ? `已按${stepTag}同步 ${parts.join(' + ')} 及 5 人出手参数到手动模式${skipNote}` : '已清理上次自动同步的技能记录并切至手动模式') + truncNote + diffNote);
      render();
      return;
    }

    if (btn.dataset.skTlExpand != null) {
      const k = btn.dataset.skTlExpand;
      if (expandedTlSkillKeys.has(k)) expandedTlSkillKeys.delete(k);
      else expandedTlSkillKeys.add(k);
      render();
      return;
    }

    // Skill Registration buttons (editing manual skill table ensures damage calc reads manual mode so both stay in sync)
    if (btn.id === 'btn-add-skill-rec') {
      state.damage.sourceMode = 'manual';
      if (state.skillRecords.length < 30) {
        const team = state.teams[state.activeTeamIndex] || state.teams[0];
        // Pre-pick first current-party member (prefer one not yet registered) so user doesn't start from blank
        const candidates = [];
        for (const m of team.members) {
          if (m.char && m.face) candidates.push({ char: m.char, face: m.face });
        }
        if (team.sister1) candidates.push({ char: 'シスター', face: team.sister1 });
        if (team.sister2) candidates.push({ char: 'シスター', face: team.sister2 });
        const pickCand =
          candidates.find((c) => !state.skillRecords.some((r) => r.char === c.char && r.face === c.face)) || candidates[0];
        let initRec = { char: '', face: '', skill: '', uses: 1, target: '自动', overrides: {} };
        if (pickCand) {
          const sks = dbIndex.skillsByCard.get(`${pickCand.char}|${pickCand.face}`) || [];
          const skPick = sks.find((s) => s.skill === 'EX2') || sks.find((s) => s.skill === 'EX1') || sks[0];
          initRec = { char: pickCand.char, face: pickCand.face, skill: skPick?.skill || '', uses: 1, target: '自动', overrides: {} };
        }
        state.skillRecords.push(initRec);
        render();
      }
      return;
    }
    if (btn.id === 'btn-import-team-skills') {
      state.damage.sourceMode = 'manual';
      const team = state.teams[state.activeTeamIndex] || state.teams[0];
      let added = 0;
      const addIfMissing = (char, face, skill) => {
        if (state.skillRecords.length >= 30) return;
        if (state.skillRecords.some((r) => r.char === char && r.face === face && r.skill === skill)) return;
        state.skillRecords.push({ char, face, skill, uses: 1, target: '自动', overrides: {} });
        added++;
      };
      // Include equipped Sisters (チームスキル + アクティブ)
      for (const sisName of [team.sister1, team.sister2].filter(Boolean)) {
        const sks = dbIndex.skillsByCard.get(`シスター|${sisName}`) || [];
        for (const s of sks) addIfMissing('シスター', sisName, s.skill);
      }
      // Include all 5 party members' main EX skill (+ default 天啓LV10 for メルエル《極光》)
      for (const m of team.members) {
        if (!m.char || !m.face) continue;
        const sks = dbIndex.skillsByCard.get(`${m.char}|${m.face}`) || [];
        const pick = sks.find((s) => s.skill === 'EX2') || sks.find((s) => s.skill === 'EX1') || sks[0];
        if (pick) addIfMissing(m.char, m.face, pick.skill);
        if (m.char === 'メルエル《極光》' && m.face === 'サーヴァントノヴァ') {
          const hasAnyEnl = state.skillRecords.some((r) => r.char === m.char && r.face === m.face && /^天啓LV\d+$/.test(r.skill || ''));
          if (!hasAnyEnl) addIfMissing(m.char, m.face, '天啓LV10');
        }
      }
      showToast(added > 0 ? `已加入 ${added} 条本队角色与 Sister 技能` : '当前阵容与 Sister 技能已在登记表中');
      render();
      return;
    }
    if (btn.id === 'btn-prune-offparty-skills') {
      state.damage.sourceMode = 'manual';
      const team = state.teams[state.activeTeamIndex] || state.teams[0];
      const allowed = new Set();
      for (const m of team.members) if (m.char && m.face) allowed.add(`${m.char}|${m.face}`);
      if (team.sister1) allowed.add(`シスター|${team.sister1}`);
      if (team.sister2) allowed.add(`シスター|${team.sister2}`);
      const before = state.skillRecords.length;
      state.skillRecords = state.skillRecords.filter((r) => !r.char || !r.face || allowed.has(`${r.char}|${r.face}`));
      showToast(`已清理 ${before - state.skillRecords.length} 条非当前阵容技能记录`);
      render();
      return;
    }
    if (btn.dataset.skExpand != null) {
      const rec = state.skillRecords[Number(btn.dataset.skExpand)];
      if (rec) rec._expanded = !rec._expanded;
      render();
      return;
    }
    if (btn.dataset.skDel != null) {
      state.damage.sourceMode = 'manual';
      state.skillRecords.splice(Number(btn.dataset.skDel), 1);
      render();
      return;
    }

    // Backup buttons (supports both native Android SAF bridge and browser download/file picker)
    if (btn.id === 'btn-export-backup') {
      const text = exportBackupJson(state);
      const filename = `kurusta-v3-backup-${new Date().toISOString().slice(0, 10)}.json`;
      if (window.Android && typeof window.Android.exportBackup === 'function') {
        window.Android.exportBackup(filename, text);
      } else {
        const blob = new Blob([text], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
        showToast('已导出 JSON 备份文件');
      }
      return;
    }
    if (btn.id === 'btn-import-backup') {
      if (window.Android && typeof window.Android.importBackup === 'function') {
        window.Android.importBackup();
      } else {
        document.getElementById('inp-import-backup')?.click();
      }
      return;
    }
    if (btn.id === 'btn-export-corrupted') {
      const info = getCorruptedSavedBackup();
      if (info?.raw) {
        const filename = `kurusta-corrupted-backup-${new Date().toISOString().slice(0, 10)}.json`;
        if (window.Android && typeof window.Android.exportBackup === 'function') {
          window.Android.exportBackup(filename, info.raw);
        } else {
          const blob = new Blob([info.raw], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          URL.revokeObjectURL(url);
          showToast('已导出损坏的原始本地存档');
        }
      }
      return;
    }
    if (btn.id === 'btn-dismiss-corrupted') {
      clearCorruptedSavedBackup();
      render();
      return;
    }
    if (btn.id === 'btn-dismiss-mig') {
      lastMigrationNotice = '';
      render();
      return;
    }
    if (btn.dataset.resolveEnemyConflict) {
      const pref = btn.dataset.resolveEnemyConflict === 'raid' ? 'raid' : 'damage';
      const fixed = resolveEnemyCountConflicts(state, pref);
      enemyConflictDismissed = false;
      showToast(`已将 ${fixed} 支冲突阵容统一为「${pref === 'raid' ? '削盾/EX轴' : '伤害页'}」敌人数`);
      render();
      return;
    }
    if (btn.id === 'btn-dismiss-enemy-conflict') {
      enemyConflictDismissed = true;
      render();
      return;
    }
    if (btn.id === 'btn-dismiss-sync-diff') {
      lastSyncDiffNotice = null;
      render();
      return;
    }
    if (btn.id === 'btn-dismiss-legacy-eh') {
      delete state._legacyExtraHitsNotice;
      render();
      return;
    }
    if (btn.dataset.applyLegacyStepEh != null) {
      const idx = Number(btn.dataset.applyLegacyStepEh);
      const stepKey = String(btn.dataset.evalStep || '');
      const evalSkill = String(btn.dataset.evalSkill || '').trim();
      const slotObj = state.damage?.slots?.[idx];
      const cur = slotObj?.stepExtraHits?.[stepKey];
      if (slotObj && stepKey && evalSkill && cur && typeof cur === 'object' && cur.legacyUnscoped) {
        const n = Number(cur.val);
        if (Number.isInteger(n) && n >= 0) {
          slotObj.stepExtraHits[stepKey] = { val: n, skill: evalSkill };
          reconcileLegacyExtraHitsNotice(state);
          showToast(`已将旧档第 #${stepKey} 步追加攻击次数 (${n}) 绑定并套用到 ${evalSkill}`);
        }
      }
      render();
      return;
    }
    if (btn.dataset.clearLegacyStepEh != null) {
      const idx = Number(btn.dataset.clearLegacyStepEh);
      const stepKey = String(btn.dataset.evalStep || '');
      const slotObj = state.damage?.slots?.[idx];
      if (slotObj?.stepExtraHits && stepKey) {
        delete slotObj.stepExtraHits[stepKey];
        reconcileLegacyExtraHitsNotice(state);
        showToast(`已清除旧档第 #${stepKey} 步未绑定技能的追加攻击次数`);
      }
      render();
      return;
    }
    if (btn.dataset.restoreLegacyEh != null) {
      const idx = Number(btn.dataset.restoreLegacyEh);
      const slotObj = state.damage?.slots?.[idx];
      if (slotObj && slotObj.extraHits !== '' && slotObj.extraHits != null) {
        const n = Number(slotObj.extraHits);
        if (Number.isInteger(n) && n >= 0) {
          slotObj.manualExtraHits = n;
          slotObj.extraHits = '';
          delete slotObj._isLegacyExtraHits;
          slotObj.syncedExtraHits = '';
          slotObj.syncedExtraHitsMeta = null;
          reconcileLegacyExtraHitsNotice(state);
          showToast(`已恢复该槽位旧档手动追加攻击次数 (${n})`);
        }
      }
      render();
      return;
    }
    if (btn.id === 'btn-reset-state') {
      if (confirm('确定重置全部配置吗？将清空 5 套阵容、排轴、削盾与自定义附魔恢复为初始状态（建议先导出备份）。')) {
        state = createDefaultState();
        syncAllTeamsCardEnchants(state, dbIndex);
        expandedTlSkillKeys.clear();
        lastSteadySyncUndo = null;
        showToast('已重置全部配置为初始空白状态');
        render();
      }
      return;
    }
  });

  // Unified backup text importer (shared by browser file input & Android native SAF bridge)
  function applyImportedBackupText(rawText) {
    const prevState = state;
    try {
      const res = importBackupJson(String(rawText || ''), createDefaultState());
      const trialDmg = evaluateDamage(dbIndex, res.state);
      const trialTeam = res.state.teams[res.state.activeTeamIndex] || res.state.teams[0];
      simulateTimeline(dbIndex, trialTeam, res.state.exLoop, trialDmg, res.state.raid);

      state = res.state;
      upgradeLegacyCardEnchants(state, dbIndex);
      clearCorruptedSavedBackup();
      enemyConflictDismissed = false;
      lastSyncDiffNotice = null;
      lastSteadySyncUndo = null;
      const importedConflicts = detectEnemyCountConflicts(state);
      if (res.migrated && res.report) {
        const unmapped = res.report.unmappedKeys || [];
        lastMigrationNotice = `✅ 已从旧版 ${res.report.sourceVersion} 迁移 ${res.report.migratedCells} 项配置${unmapped.length ? `；未迁移字段 ${unmapped.length} 项（如 ${unmapped.slice(0, 5).join('、')}${unmapped.length > 5 ? ' 等' : ''}）` : '（全部字段已迁移）'}`;
      } else {
        lastMigrationNotice = '';
      }
      render();
      showToast(
        (res.migrated ? '已迁移并导入旧版备份配置' : '已导入 v3 备份配置') +
          (importedConflicts.length ? `（检测到 ${importedConflicts.length} 支阵容敌人数不一致，请在顶部选择统一口径）` : '')
      );
    } catch (err) {
      state = prevState;
      showToast('导入失败（已保持原配置未改动）：' + err.message);
    }
  }
  window.importKurustaBackup = applyImportedBackupText;
  window.nativeBackupResult = (ok, message) => showToast(message || (ok ? '备份已保存' : '操作已取消'));

  function invalidateInkMoments() {
    for (const ds of state.damage.slots) delete ds.syncedInk;
  }

  function setStepTarget(step, target) {
    const overrides = state.exLoop.timeline.stepOverrides;
    if (target) {
      (overrides[step] ??= {}).target = `敌${target}`;
    } else if (overrides[step]) {
      delete overrides[step].target;
      if (!Object.keys(overrides[step]).length) delete overrides[step];
    }
    render();
  }

  // Unified Change Handler
  rootEl.addEventListener('change', (ev) => {
    const el = ev.target;
    if (fullUi.change(el)) return;
    if (el.dataset.gearSlot != null) {
      const slot = Number(el.dataset.gearSlot);
      const team = state.teams[state.activeTeamIndex];
      const m = team.members[slot];
      const card = dbIndex.cardByKey.get(`${m.char}|${m.face}`);
      if (setGearPreset(card, m, state.exLoop.members[slot], team, el.dataset.gear, el.checked)) render();
      return;
    }
    if (el.dataset.abyssRefund != null) {
      state.exLoop.retryBomb = el.checked ? 'all' : 'off';
      render();
      return;
    }

    // Backup file import (transactional: validate & trial-evaluate BEFORE mutating state or localStorage!)
    if (el.id === 'inp-import-backup' && el.files && el.files[0]) {
      const reader = new FileReader();
      reader.onload = () => {
        applyImportedBackupText(reader.result);
        el.value = '';
      };
      reader.readAsText(el.files[0], 'utf-8');
      return;
    }

    if (el.id === 'sel-active-team') {
      if (switchActiveTeam(state, Number(el.value), dbIndex)) {
        resetTransientTeamNotices();
      }
      render();
      return;
    }
    if (el.id === 'inp-team-name') {
      state.teams[state.activeTeamIndex].name = el.value;
      render();
      return;
    }

    // EX-Loop member overrides
    if (el.dataset.exmTier != null) {
      const idx = Number(el.dataset.exmTier);
      state.exLoop.members[idx].tier = el.value;
      state.exLoop.members[idx].limitBreakReducePct = '';
      if (state.teams[state.activeTeamIndex]?.members?.[idx]) {
        state.teams[state.activeTeamIndex].members[idx].tier = el.value;
        state.teams[state.activeTeamIndex].members[idx].limitBreakReducePct = '';
      }
      render();
      return;
    }
    if (el.dataset.exmOpt != null) {
      const idx = Number(el.dataset.exmOpt);
      const f = el.dataset.field;
      const val = parseNumOrEmpty(el.value);
      state.exLoop.members[idx][f] = val;
      if (f === 'limitBreakReducePct' && state.teams[state.activeTeamIndex]?.members?.[idx]) {
        state.teams[state.activeTeamIndex].members[idx].limitBreakReducePct = val;
      }
      render();
      return;
    }
    if (el.dataset.exmAwake != null) {
      const idx = Number(el.dataset.exmAwake);
      const maxG = Math.max(1, Number(el.dataset.maxGauge) || 1);
      const checked = Boolean(el.checked);
      state.exLoop.members[idx].startAwake = checked;
      state.exLoop.members[idx].initAwakeGauge = checked ? maxG : '';
      render();
      return;
    }
    if (el.dataset.exmAwakeVal != null) {
      const idx = Number(el.dataset.exmAwakeVal);
      const maxG = Math.max(1, Number(el.dataset.maxGauge) || 1);
      const raw = parseNumOrEmpty(el.value);
      if (raw === '') {
        state.exLoop.members[idx].initAwakeGauge = '';
        state.exLoop.members[idx].startAwake = false;
      } else {
        const clamped = Math.max(0, Math.min(maxG, Math.floor(Number(raw) || 0)));
        state.exLoop.members[idx].initAwakeGauge = clamped;
        state.exLoop.members[idx].startAwake = clamped >= maxG;
      }
      render();
      return;
    }
    if (el.dataset.exmInitCounter != null) {
      const idx = Number(el.dataset.exmInitCounter);
      const maxC = Math.max(1, Number(el.dataset.maxCounter) || 10);
      const raw = parseNumOrEmpty(el.value);
      if (state.exLoop?.members?.[idx]) {
        state.exLoop.members[idx].initCounter = raw === '' ? '' : Math.max(0, Math.min(maxC, Math.floor(Number(raw) || 0)));
      }
      render();
      return;
    }
    if (el.dataset.exmInitBonusProcs != null) {
      const idx = Number(el.dataset.exmInitBonusProcs);
      const maxP = Math.max(1, Number(el.dataset.maxBonusProcs) || 10);
      const raw = parseNumOrEmpty(el.value);
      if (state.exLoop?.members?.[idx]) {
        state.exLoop.members[idx].initBonusProcs = raw === '' ? '' : Math.max(0, Math.min(maxP, Math.floor(Number(raw) || 0)));
      }
      render();
      return;
    }
    if (el.dataset.tlSisInitTrig != null) {
      const si = Number(el.dataset.tlSisInitTrig);
      const maxT = Math.max(1, Number(el.dataset.maxTrig) || 4);
      const raw = parseNumOrEmpty(el.value);
      if (!Array.isArray(state.exLoop.timeline.sisterInitTriggers)) {
        state.exLoop.timeline.sisterInitTriggers = ['', ''];
      }
      state.exLoop.timeline.sisterInitTriggers[si] = raw === '' ? '' : Math.max(0, Math.min(maxT, Math.floor(Number(raw) || 0)));
      render();
      return;
    }
    if (el.dataset.exm != null) {
      const idx = Number(el.dataset.exm);
      const f = el.dataset.field;
      const val = el.type === 'checkbox' ? el.checked : Number(el.value) || 0;
      state.exLoop.members[idx][f] = val;
      if (['equipExInit', 'equipExUp', 'equipCtDelta', 'extraCtShortenPct'].includes(f) && state.teams[state.activeTeamIndex]?.members?.[idx]) {
        state.teams[state.activeTeamIndex].members[idx][f] = val;
      }
      render();
      return;
    }
    if (el.dataset.steady) {
      const f = el.dataset.steady;
      let v = el.type === 'number' ? Number(el.value) || 0 : el.value;
      if (f === 'stunnedEnemies') v = Math.max(0, Math.min(5, Math.floor(v)));
      state.exLoop.steady[f] = v;
      render();
      return;
    }
    if (el.dataset.steadyOpt) {
      state.exLoop.steady[el.dataset.steadyOpt] = parseNumOrEmpty(el.value);
      render();
      return;
    }
    if (el.dataset.sisSteadyEn != null) {
      const si = Number(el.dataset.sisSteadyEn);
      if (!Array.isArray(state.exLoop.steady.sisterSlotOverrides)) {
        state.exLoop.steady.sisterSlotOverrides = [{ enabled: true, triggersPerCycle: '' }, { enabled: true, triggersPerCycle: '' }];
      }
      if (!state.exLoop.steady.sisterSlotOverrides[si]) state.exLoop.steady.sisterSlotOverrides[si] = { enabled: true, triggersPerCycle: '' };
      state.exLoop.steady.sisterSlotOverrides[si].enabled = el.checked;
      render();
      return;
    }
    if (el.dataset.sisSteadyTrig != null) {
      const si = Number(el.dataset.sisSteadyTrig);
      if (!Array.isArray(state.exLoop.steady.sisterSlotOverrides)) {
        state.exLoop.steady.sisterSlotOverrides = [{ enabled: true, triggersPerCycle: '' }, { enabled: true, triggersPerCycle: '' }];
      }
      if (!state.exLoop.steady.sisterSlotOverrides[si]) state.exLoop.steady.sisterSlotOverrides[si] = { enabled: true, triggersPerCycle: '' };
      state.exLoop.steady.sisterSlotOverrides[si].triggersPerCycle = parseNumOrEmpty(el.value);
      render();
      return;
    }
    if (el.dataset.beatName != null) {
      state.exLoop.steady.beats[Number(el.dataset.beatName)].name = el.value;
      render();
      return;
    }
    if (el.dataset.beatToggle != null) {
      const bi = Number(el.dataset.beatToggle);
      const si = Number(el.dataset.slot);
      const beat = state.exLoop.steady.beats[bi];
      if (el.checked) {
        if (!beat.actions.some((a) => a.slotIdx === si)) beat.actions.push({ slotIdx: si, action: 'EX1' });
        beat.actions.sort((a, b) => a.slotIdx - b.slotIdx);
      } else {
        beat.actions = beat.actions.filter((a) => a.slotIdx !== si);
      }
      render();
      return;
    }
    if (el.dataset.beatAct != null) {
      const bi = Number(el.dataset.beatAct);
      const si = Number(el.dataset.slot);
      const act = state.exLoop.steady.beats[bi].actions.find((a) => a.slotIdx === si);
      if (act) act.action = el.value;
      render();
      return;
    }

    // Timeline controls
    if (el.dataset.tlTarget != null) {
      setStepTarget(Number(el.dataset.tlTarget), parseEnemyTarget(el.value));
      return;
    }
    if (el.dataset.tl) {
      const f = el.dataset.tl;
      state.exLoop.timeline[f] = el.type === 'number' ? Number(el.value) || 10 : el.value;
      render();
      return;
    }
    if (el.dataset.tlStunned != null) {
      const raidEc = Math.max(1, Math.min(5, Number(state.raid?.enemies) || 5));
      const v = Math.max(0, Math.min(raidEc, Math.floor(Number(el.value) || 0)));
      state.exLoop.timeline.stunnedEnemies = v;
      state.exLoop.steady.stunnedEnemies = v;
      render();
      return;
    }
    if (el.dataset.tlStepStunned != null) {
      const stNum = Number(el.dataset.tlStepStunned);
      if (!state.exLoop.timeline.stepOverrides) state.exLoop.timeline.stepOverrides = {};
      if (!state.exLoop.timeline.stepOverrides[stNum]) state.exLoop.timeline.stepOverrides[stNum] = {};
      if (el.value === '') {
        delete state.exLoop.timeline.stepOverrides[stNum].stunnedEnemies;
      } else {
        const raidEc = Math.max(1, Math.min(5, Number(state.raid?.enemies) || 5));
        state.exLoop.timeline.stepOverrides[stNum].stunnedEnemies = Math.max(0, Math.min(raidEc, Math.floor(Number(el.value) || 0)));
      }
      render();
      return;
    }
    if (el.dataset.tlZero) {
      const f = el.dataset.tlZero;
      let v = Math.max(0, Number(el.value) || 0);
      if (f === 'sisterInitGauge') v = Math.min(100, v);
      if (f === 'stunnedEnemies') v = Math.min(5, Math.floor(v));
      state.exLoop.timeline[f] = v;
      render();
      return;
    }
    if (el.dataset.tlOpt) {
      state.exLoop.timeline[el.dataset.tlOpt] = parseNumOrEmpty(el.value);
      render();
      return;
    }
    if (el.dataset.tlSistrig != null) {
      const stNum = Number(el.dataset.tlSistrig);
      const si = Number(el.dataset.sisIdx);
      if (!state.exLoop.timeline.stepOverrides[stNum]) state.exLoop.timeline.stepOverrides[stNum] = {};
      state.exLoop.timeline.stepOverrides[stNum][si === 0 ? 'sister1Trigger' : 'sister2Trigger'] = el.value;
      render();
      return;
    }
    if (el.dataset.tlBool) {
      state.exLoop.timeline[el.dataset.tlBool] = el.checked;
      render();
      return;
    }
    if (el.dataset.tlInitpos != null) {
      state.exLoop.timeline.initPositions[Number(el.dataset.tlInitpos)] = parseNumOrEmpty(el.value);
      render();
      return;
    }
    if (el.dataset.tlDefact != null) {
      state.exLoop.timeline.defaultActions[Number(el.dataset.tlDefact)] = el.value;
      render();
      return;
    }
    if (el.dataset.tlLeader != null) {
      const stNum = Number(el.dataset.tlLeader);
      if (!state.exLoop.timeline.stepOverrides[stNum]) state.exLoop.timeline.stepOverrides[stNum] = {};
      state.exLoop.timeline.stepOverrides[stNum].leader = Number(el.value);
      render();
      return;
    }
    if (el.dataset.tlStep != null) {
      const stNum = Number(el.dataset.tlStep);
      const si = Number(el.dataset.slot);
      if (!state.exLoop.timeline.stepOverrides[stNum]) state.exLoop.timeline.stepOverrides[stNum] = {};
      if (!state.exLoop.timeline.stepOverrides[stNum].actions) state.exLoop.timeline.stepOverrides[stNum].actions = {};
      state.exLoop.timeline.stepOverrides[stNum].actions[si] = el.value;
      render();
      return;
    }
    if (el.dataset.tlRetct != null) {
      const stNum = Number(el.dataset.tlRetct);
      const si = Number(el.dataset.slot);
      const raw = String(el.value || '').trim();
      if (raw === '') {
        if (state.exLoop.timeline.stepOverrides[stNum]?.returnCt) {
          delete state.exLoop.timeline.stepOverrides[stNum].returnCt[si];
          if (Object.keys(state.exLoop.timeline.stepOverrides[stNum].returnCt).length === 0) {
            delete state.exLoop.timeline.stepOverrides[stNum].returnCt;
          }
        }
      } else {
        const val = Math.max(1, Math.min(30, Math.round(Number(raw) || 1)));
        if (!state.exLoop.timeline.stepOverrides[stNum]) state.exLoop.timeline.stepOverrides[stNum] = {};
        if (!state.exLoop.timeline.stepOverrides[stNum].returnCt) state.exLoop.timeline.stepOverrides[stNum].returnCt = {};
        state.exLoop.timeline.stepOverrides[stNum].returnCt[si] = val;
      }
      render();
      return;
    }

    // Damage page
    if (el.dataset.dmgBool) {
      state.damage[el.dataset.dmgBool] = el.checked;
      render();
      return;
    }
    if (el.id === 'sel-dmg-tl-step') {
      state.damage.timelineEvalStep = el.value === '' ? '' : Math.max(1, Math.floor(Number(el.value) || 1));
      render();
      return;
    }
    if (el.dataset.dmgEnemyNotes != null || el.dataset.tlEnemyNotes != null) {
      setEnemyNote(el);
      el.value = state.damage.enemyNotes[Number(el.dataset.dmgEnemyNotes ?? el.dataset.tlEnemyNotes)];
      return;
    }
    if (el.dataset.dmgGlobal) {
      const f = el.dataset.dmgGlobal;
      if (f === 'inkAssumeInside') {
        state.damage.inkAssumeInside = el.checked;
        render();
        return;
      }
      if (f === 'enemyCount' || f === 'target') invalidateInkMoments();
      if (f === 'target') delete state.damage.syncedTarget;
      if (f === 'enemyCount') {
        const nextEc = Math.max(1, Math.min(5, Math.floor(Number(el.value) || 5)));
        state.damage.enemyCount = nextEc;
        state.raid.enemies = nextEc;
        const mTgt = String(state.damage.target || '敌1').match(/敌(\d+)/);
        const curTgt = mTgt ? Number(mTgt[1]) : 1;
        if (curTgt > nextEc) {
          state.damage.target = `敌${nextEc}`;
          showToast(`敌人数已同步为 ${nextEc}，攻击目标自动调整为 敌${nextEc}`);
        }
      } else {
        state.damage[f] = el.type === 'number' ? parseNumOrEmpty(el.value) : el.value;
      }
      render();
      return;
    }
    if (el.dataset.dmgSlot != null) {
      const idx = Number(el.dataset.dmgSlot);
      const f = el.dataset.field;
      if (['inkLv', 'inkFronts', 'acting', 'skill', 'enemyOverride', 'swordDance'].includes(f)) invalidateInkMoments();
      if (['acting', 'skill'].includes(f)) delete state.damage.slots[idx].syncedLily;
      if (f === 'inkLv' || f === 'renki' || f === 'swordDance' || f === 'inkFronts') {
        const dst = state.damage.slots[idx];
        if (f === 'swordDance') dst.swordDance = el.checked;
        else if (f === 'inkFronts') {
          const raw = el.value.normalize('NFKC').trim();
          const fronts = raw.split(/[\s,、/]+/).map(Number);
          if (!raw) {
            dst.inkFronts = null;
            delete dst.inkInactive;
          } else if (fronts.length === 5 && fronts.every((n) => Number.isInteger(n) && n >= 0 && n <= 20)) {
            delete dst.inkInactive;
            dst.inkFronts = fronts;
            dst.inkLv = inkLevel(fronts);
          } else showToast('请输入五个 0～20 的整数，用空格或逗号隔开');
        } else {
          dst[f] = el.value === '' ? '' : clampBattleLevel(el.value);
          if (f === 'inkLv') {
            dst.inkFronts = null;
            delete dst.inkInactive;
          }
        }
        render();
        return;
      }
      if (f === 'extraHits') {
        const raw = String(el.value ?? '').trim();
        const isTl = state.damage.sourceMode === 'timeline';
        const stepKey = el.dataset.evalStep ? String(el.dataset.evalStep) : '';
        const evalSkill = el.dataset.evalSkill ? String(el.dataset.evalSkill).trim() : '';
        const slotObj = state.damage.slots[idx];
        if (isTl && stepKey) {
          if (!slotObj.stepExtraHits || typeof slotObj.stepExtraHits !== 'object') {
            slotObj.stepExtraHits = {};
          }
          if (raw === '') {
            const hadStep = Object.prototype.hasOwnProperty.call(slotObj.stepExtraHits, stepKey);
            if (hadStep) {
              delete slotObj.stepExtraHits[stepKey];
            } else if (slotObj.extraHits !== '' && slotObj.extraHits != null) {
              // Only clear legacy global extraHits when no per-step override was active; never touch manualExtraHits
              slotObj.extraHits = '';
              delete slotObj._isLegacyExtraHits;
            }
          } else {
            if (!evalSkill) {
              showToast('本步未施放 EX 技能，仅 EX 技能可手填追加攻击次数');
              render();
              return;
            }
            const n = Number(raw);
            if (!Number.isInteger(n) || n < 0) {
              showToast('追加攻击次数仅支持留空或非负整数（已保持原值）');
              render();
              return;
            }
            slotObj.stepExtraHits[stepKey] = { val: n, skill: evalSkill };
          }
          reconcileLegacyExtraHitsNotice(state);
          render();
          return;
        }
        if (raw === '') {
          slotObj.manualExtraHits = '';
          slotObj.extraHits = '';
          delete slotObj._isLegacyExtraHits;
          slotObj.syncedExtraHits = '';
          slotObj.syncedExtraHitsMeta = null;
        } else {
          const n = Number(raw);
          if (!Number.isInteger(n) || n < 0) {
            showToast('追加攻击次数仅支持留空或非负整数（已保持原值）');
            render();
            return;
          }
          slotObj.manualExtraHits = n;
          slotObj.extraHits = '';
          delete slotObj._isLegacyExtraHits;
          slotObj.syncedExtraHits = '';
          slotObj.syncedExtraHitsMeta = null;
        }
        reconcileLegacyExtraHitsNotice(state);
        render();
        return;
      }
      if (f === 'skill') {
        state.damage.slots[idx].skill = el.value;
        state.damage.slots[idx].syncedExtraHits = '';
        state.damage.slots[idx].syncedExtraHitsMeta = null;
        render();
        return;
      }
      const allowBlank = f === 'enemyOverride' || f === 'mechCut';
      state.damage.slots[idx][f] = el.type === 'number' ? (allowBlank ? parseNumOrEmpty(el.value) : Number(el.value) || 0) : el.value;
      render();
      return;
    }
    if (el.dataset.uni) {
      const f = el.dataset.uni;
      if (f === 'leader') {
        const n = Number(el.value);
        state.damage.unison.leader = Number.isInteger(n) && n >= 1 && n <= 5 ? n : 1;
      } else {
        const raw = String(el.value ?? '').trim();
        const n = raw === '' ? 0 : Number(raw);
        state.damage.unison[f] = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
      }
      render();
      return;
    }

    // Team page
    if (el.id === 'chk-team-std-equip') {
      const tm = state.teams[state.activeTeamIndex];
      tm.useStandardEquip = el.checked;
      showToast(
        el.checked
          ? '已开启标配武防+专饰：默认武器(648ATK/+30上昇) + 防具(2073HP/+30上昇) + 全角色Wiki专饰'
          : '已关闭标配武防+专饰：留空装备字段按 0 计算'
      );
      render();
      return;
    }
    if (el.id === 'chk-team-auto-stats') {
      state.teams[state.activeTeamIndex].autoBaseStats = el.checked;
      showToast(
        el.checked
          ? '已开启自动推算面板：实时按档位素值 × (1+Sister基础ATK%+附魔ATK%) + 装备计算'
          : '已切换为手动面板模式：直接使用出发总 ATK / HP 输入框'
      );
      render();
      return;
    }
    if (el.dataset.teamCustomStats != null) {
      const i = Number(el.dataset.teamCustomStats);
      const team = state.teams[state.activeTeamIndex];
      const m = team.members[i];
      if (el.checked && !m.customStats && team.autoBaseStats) {
        const dmgEval = evaluateDamage(dbIndex, state);
        const sl = dmgEval.partyMeta.slots[i];
        if (sl?.autoComputedStats) {
          m.atk = sl.autoComputedStats.atk;
          m.hp = sl.autoComputedStats.hp;
        }
      }
      m.customStats = el.checked;
      showToast(
        el.checked
          ? `位置 ${i + 1} 已开启自定义最终属性：直接采用手填 ATK / HP，不经过其他计算`
          : `位置 ${i + 1} 已恢复自动推算面板`
      );
      render();
      return;
    }
    if (el.dataset.teamEx != null) {
      const i = Number(el.dataset.teamEx);
      const f = el.dataset.field;
      const team = state.teams[state.activeTeamIndex];
      const m = team.members[i];
      const card = m?.char && m?.face ? dbIndex.cardByKey.get(`${m.char}|${m.face}`) : null;
      const eqAuto = resolveMemberEquipment(card, { ...m, [f]: '' }, {}, team).auto;
      const autoKey = f === 'equipExInit' ? 'exInit' : f === 'equipExUp' ? 'exUp' : 'ctDelta';
      const parsed = parseNumOrEmpty(el.value);
      const val = parsed !== '' && parsed === eqAuto[autoKey] ? '' : parsed;
      m[f] = val;
      if (state.exLoop?.members?.[i]) {
        state.exLoop.members[i][f] = val;
      }
      render();
      return;
    }
    if (el.dataset.teamExOpt != null) {
      const i = Number(el.dataset.teamExOpt);
      const f = el.dataset.field;
      const val = parseNumOrEmpty(el.value);
      state.teams[state.activeTeamIndex].members[i][f] = val;
      if (state.exLoop?.members?.[i]) {
        state.exLoop.members[i][f] = val;
      }
      render();
      return;
    }
    if (el.dataset.teamEnchantType != null) {
      const i = Number(el.dataset.teamEnchantType);
      const val = el.value;
      const spec = OVER_ENCHANT_BY_ID[val];
      const m = state.teams[state.activeTeamIndex].members[i];
      if (!m.char || !m.face) {
        showToast('请先选择角色卡面后再配置附魔词条');
        render();
        return;
      }
      setCardEnchants(state, m.char, m.face, {
        enchantType: val,
        enchantVal: spec ? spec.def : 0,
        normalEnchants: m.normalEnchants,
      });
      render();
      return;
    }
    if (el.dataset.teamNormType != null) {
      const i = Number(el.dataset.teamNormType);
      const ni = Number(el.dataset.normIdx);
      const m = state.teams[state.activeTeamIndex].members[i];
      if (!m.char || !m.face) {
        showToast('请先选择角色卡面后再配置附魔词条');
        render();
        return;
      }
      const nextNorms = Array.isArray(m.normalEnchants)
        ? m.normalEnchants.map((s) => ({ type: s?.type || '无', val: s?.val ?? 0 }))
        : createEmptyNormalEnchants();
      const val = el.value;
      if (val !== '无' && nextNorms.some((s, idx) => idx !== ni && s?.type === val)) {
        showToast('通常附魔 3 槽不可选择重复词条');
        render();
        return;
      }
      const spec = NORMAL_ENCHANT_BY_ID[val];
      nextNorms[ni] = { type: val, val: spec ? spec.def : 0 };
      setCardEnchants(state, m.char, m.face, {
        enchantType: m.enchantType || '无',
        enchantVal: m.enchantVal ?? 0,
        normalEnchants: nextNorms,
      });
      render();
      return;
    }
    if (el.dataset.teamNormVal != null) {
      const i = Number(el.dataset.teamNormVal);
      const ni = Number(el.dataset.normIdx);
      const m = state.teams[state.activeTeamIndex].members[i];
      if (!m.char || !m.face) {
        render();
        return;
      }
      const nextNorms = Array.isArray(m.normalEnchants)
        ? m.normalEnchants.map((s) => ({ type: s?.type || '无', val: s?.val ?? 0 }))
        : createEmptyNormalEnchants();
      const curType = nextNorms[ni]?.type || '无';
      const spec = NORMAL_ENCHANT_BY_ID[curType];
      const num = Math.max(0, Math.min(spec ? spec.max : 999, Number(el.value) || 0));
      nextNorms[ni] = { type: curType, val: num };
      setCardEnchants(state, m.char, m.face, {
        enchantType: m.enchantType || '无',
        enchantVal: m.enchantVal ?? 0,
        normalEnchants: nextNorms,
      });
      render();
      return;
    }
    if (el.dataset.teamEnchantVal != null) {
      const i = Number(el.dataset.teamEnchantVal);
      const v = Math.max(0, Number(el.value) || 0);
      const m = state.teams[state.activeTeamIndex].members[i];
      if (!m.char || !m.face) {
        render();
        return;
      }
      setCardEnchants(state, m.char, m.face, {
        enchantType: m.enchantType || '无',
        enchantVal: v,
        normalEnchants: m.normalEnchants,
      });
      render();
      return;
    }
    if (el.dataset.teamEnchantBool != null) {
      const i = Number(el.dataset.teamEnchantBool);
      const f = el.dataset.field;
      state.teams[state.activeTeamIndex].members[i][f] = el.checked;
      render();
      return;
    }
    if (el.dataset.teamFilter) {
      if (!state.teamFilter) state.teamFilter = { attr: '', race: '', prof: '', attackType: '', belonging: '', query: '' };
      state.teamFilter[el.dataset.teamFilter] = el.value;
      render();
      return;
    }
    if (el.dataset.teamSlot != null) {
      const i = Number(el.dataset.teamSlot);
      mobileActiveTeamSlot = i;
      const f = el.dataset.field;
      const m = state.teams[state.activeTeamIndex].members[i];
      if (f === 'char' || f === 'face') {
        invalidateInkMoments();
        delete state.damage.slots[i].syncedLily;
      }
      if (f === 'char') {
        m.char = el.value;
        const faces = (dbIndex.cardsByName.get(m.char) || []).filter((c) => !c.isSister);
        const tf = state.teamFilter || {};
        const tfq = String(tf.query || '').trim().toLowerCase();
        const pickedFace =
          faces.find(
            (c) =>
              (!tf.attr || c.attribute === tf.attr) &&
              (!tf.race || (c.race || '').includes(tf.race)) &&
              (!tf.prof || c.profession === tf.prof) &&
              (!tf.attackType || c.attackType === tf.attackType) &&
              (!tf.belonging ||
                (tf.belonging === '所属なし'
                  ? !String(c.belonging || '').trim() || String(c.belonging).trim() === '所属なし'
                  : String(c.belonging || '').split('/').map((s) => s.trim()).includes(tf.belonging))) &&
              (!tfq || `${c.name || ''} ${c.nameZh || ''} ${c.title || ''} ${c.titleZh || ''}`.toLowerCase().includes(tfq))
          ) || faces[0] || null;
        m.face = pickedFace?.title || '';
        m.equipAtk = '';
        m.equipHp = '';
        m.equipCritDmg = '';
        m.magicBroom = null;
        m.critArmor = null;
        m.equipExInit = '';
        m.equipExUp = '';
        m.equipCtDelta = '';
        hydrateMemberEnchantsFromCard(state, m, pickedFace);
        if (state.damage?.slots?.[i]) {
          state.damage.slots[i].manualExtraHits = '';
          state.damage.slots[i].extraHits = '';
          delete state.damage.slots[i]._isLegacyExtraHits;
          state.damage.slots[i].syncedExtraHits = '';
          state.damage.slots[i].syncedExtraHitsMeta = null;
          state.damage.slots[i].stepExtraHits = {};
          Object.assign(state.damage.slots[i], { inkLv: '', inkFronts: null, renki: '', swordDance: false });
          delete state.damage.slots[i].inkInactive;
          reconcileLegacyExtraHitsNotice(state);
        }
        if (state.exLoop?.members?.[i]) {
          state.exLoop.members[i].startAwake = false;
          state.exLoop.members[i].initAwakeGauge = '';
          state.exLoop.members[i].initCounter = '';
          state.exLoop.members[i].initBonusProcs = '';
          state.exLoop.members[i].equipExInit = '';
          state.exLoop.members[i].equipExUp = '';
          state.exLoop.members[i].equipCtDelta = '';
        }
        if (pickedFace?.stats && (!m.atk || m.atk === 0)) {
          const ts = resolveCardTierStats(pickedFace, m.tier || 'C3');
          const eqInfo = resolveMemberEquipment(pickedFace, m, state.exLoop?.members?.[i], state.teams[state.activeTeamIndex]);
          m.atk = ts.atk + eqInfo.equipAtk;
          m.hp = ts.hp + eqInfo.equipHp;
        }
        const invAfterChar = reconcileSyncedSkillRecordsWithTeam(state);
        if (invAfterChar.length > 0) {
          showToast(`⚠️ ${invAfterChar[0].reason}`);
        }
      } else if (f === 'face') {
        m.face = el.value;
        m.equipAtk = '';
        m.equipHp = '';
        m.equipCritDmg = '';
        m.magicBroom = null;
        m.critArmor = null;
        m.equipExInit = '';
        m.equipExUp = '';
        m.equipCtDelta = '';
        hydrateMemberEnchantsFromCard(state, m, dbIndex.cardByKey.get(`${m.char}|${m.face}`) || null);
        if (state.damage?.slots?.[i]) {
          state.damage.slots[i].manualExtraHits = '';
          state.damage.slots[i].extraHits = '';
          delete state.damage.slots[i]._isLegacyExtraHits;
          state.damage.slots[i].syncedExtraHits = '';
          state.damage.slots[i].syncedExtraHitsMeta = null;
          state.damage.slots[i].stepExtraHits = {};
          Object.assign(state.damage.slots[i], { inkLv: '', inkFronts: null, renki: '', swordDance: false });
          delete state.damage.slots[i].inkInactive;
          reconcileLegacyExtraHitsNotice(state);
        }
        if (state.exLoop?.members?.[i]) {
          state.exLoop.members[i].startAwake = false;
          state.exLoop.members[i].initAwakeGauge = '';
          state.exLoop.members[i].initCounter = '';
          state.exLoop.members[i].initBonusProcs = '';
          state.exLoop.members[i].equipExInit = '';
          state.exLoop.members[i].equipExUp = '';
          state.exLoop.members[i].equipCtDelta = '';
        }
        const invAfterFace = reconcileSyncedSkillRecordsWithTeam(state);
        if (invAfterFace.length > 0) {
          showToast(`⚠️ ${invAfterFace[0].reason}`);
        }
      } else if (f === 'tier') {
        m.tier = el.value;
        m.limitBreakReducePct = '';
        if (state.exLoop?.members?.[i]) {
          state.exLoop.members[i].tier = el.value;
          state.exLoop.members[i].limitBreakReducePct = '';
        }
      } else if (f === 'equipAtk' || f === 'equipHp' || f === 'equipCritDmg') {
        const team = state.teams[state.activeTeamIndex];
        const card = m?.char && m?.face ? dbIndex.cardByKey.get(`${m.char}|${m.face}`) : null;
        const eqAuto = resolveMemberEquipment(card, { ...m, [f]: '' }, {}, team).auto;
        const autoKey = f === 'equipAtk' ? 'atk' : f === 'equipHp' ? 'hp' : 'critDmg';
        const parsed = parseNumOrEmpty(el.value);
        m[f] = parsed !== '' && parsed === eqAuto[autoKey] ? '' : parsed;
      } else {
        m[f] = Number(el.value) || 0;
      }
      render();
      return;
    }
    if (el.dataset.teamSister) {
      setTeamSister(el.dataset.teamSister, el.value);
      return;
    }

    // Skills page
    if (el.dataset.skspBool) {
      state.skillSpecial[el.dataset.skspBool] = el.checked;
      render();
      return;
    }
    if (el.dataset.skRecPair != null) {
      state.damage.sourceMode = 'manual';
      const ri = Number(el.dataset.skRecPair);
      const rec = state.skillRecords[ri];
      delete rec._syncSource;
      delete rec._syncMeta;
      const pair = el.value;
      if (!pair) {
        rec.char = '';
        rec.face = '';
        rec.skill = '';
      } else {
        const [ch, fa] = pair.split('|');
        rec.char = ch || '';
        rec.face = fa || '';
        const sks = dbIndex.skillsByCard.get(`${rec.char}|${rec.face}`) || [];
        const pick = sks.find((s) => s.skill === 'EX2') || sks.find((s) => s.skill === 'EX1') || sks[0];
        rec.skill = pick?.skill || '';
      }
      render();
      return;
    }
    if (el.dataset.sksp) {
      const f = el.dataset.sksp;
      state.skillSpecial[f] = el.type === 'number' ? parseNumOrEmpty(el.value) : el.value;
      render();
      return;
    }
    if (el.dataset.skspArr) {
      state.skillSpecial[el.dataset.skspArr][Number(el.dataset.idx)] = el.value;
      render();
      return;
    }
    if (el.dataset.skRec != null) {
      state.damage.sourceMode = 'manual';
      const ri = Number(el.dataset.skRec);
      const f = el.dataset.field;
      const rec = state.skillRecords[ri];
      delete rec._syncSource;
      if (f === 'char' || f === 'face' || f === 'skill') delete rec._syncMeta;
      if (f === 'char') {
        rec.char = el.value;
        const faces = dbIndex.cardsByName.get(rec.char) || [];
        rec.face = faces[0]?.title || '';
        const sks = rec.face ? dbIndex.skillsByCard.get(`${rec.char}|${rec.face}`) || [] : [];
        rec.skill = sks[0]?.skill || '';
      } else if (f === 'face') {
        rec.face = el.value;
        const sks = dbIndex.skillsByCard.get(`${rec.char}|${rec.face}`) || [];
        rec.skill = sks[0]?.skill || '';
      } else if (f === 'uses') {
        rec.uses = parseNumOrEmpty(el.value);
      } else {
        rec[f] = el.value;
      }
      render();
      return;
    }
    if (el.dataset.skOvr != null) {
      state.damage.sourceMode = 'manual';
      const ri = Number(el.dataset.skOvr);
      const slot = Number(el.dataset.slot);
      const f = el.dataset.field;
      const rec = state.skillRecords[ri];
      delete rec._syncSource;
      if (f === 'cond') delete rec._syncMeta;
      if (!rec.overrides) rec.overrides = {};
      if (!rec.overrides[slot]) rec.overrides[slot] = {};
      rec.overrides[slot][f] = el.type === 'number' ? parseNumOrEmpty(el.value) : el.value;
      render();
      return;
    }

    // Raid page
    if (el.dataset.raidBool) {
      state.raid[el.dataset.raidBool] = el.checked;
      render();
      return;
    }
    if (el.dataset.raidLen) {
      state.raid[el.dataset.raidLen] = normalizeShieldLen(el.value, 10);
      render();
      return;
    }
    if (el.dataset.raidOpt) {
      state.raid[el.dataset.raidOpt] = parseNumOrEmpty(el.value);
      render();
      return;
    }
    if (el.dataset.raid) {
      const f = el.dataset.raid;
      const val = el.type === 'number' ? Math.max(1, Math.min(5, Math.floor(Number(el.value) || 5))) : el.value;
      state.raid[f] = val;
      if (f === 'round' && ['r1', 'r2', 'r3'].includes(val)) {
        state.score.round = val;
      } else if (f === 'enemies') {
        invalidateInkMoments();
        const nextEc = Math.max(1, Math.min(5, Math.floor(Number(val) || 5)));
        state.raid.enemies = nextEc;
        state.damage.enemyCount = nextEc;
        const mTgt = String(state.damage.target || '敌1').match(/敌(\d+)/);
        const curTgt = mTgt ? Number(mTgt[1]) : 1;
        if (curTgt > nextEc) {
          state.damage.target = `敌${nextEc}`;
          showToast(`敌人数已同步为 ${nextEc}，攻击目标自动调整为 敌${nextEc}`);
        }
      }
      render();
      return;
    }
    if (el.dataset.raidSub != null) {
      state.raid.subAttr[Number(el.dataset.raidSub)] = el.value;
      render();
      return;
    }
    if (el.dataset.raidLeader != null) {
      const row = state.raid.rows[Number(el.dataset.raidLeader)];
      const raw = el.value;
      if (raw === '') {
        row.leaderSlot = null;
        row.leader = '';
      } else if (/^\d+$/.test(raw)) {
        const ls = Number(raw);
        const dmgEval = evaluateDamage(dbIndex, state);
        row.leaderSlot = ls;
        row.leader = dmgEval.partyMeta.slots[ls]?.char || '';
      } else {
        row.leaderSlot = null;
        row.leader = raw;
      }
      render();
      return;
    }
    if (el.dataset.raidExLeader != null) {
      const stNum = Number(el.dataset.raidExLeader);
      if (!state.exLoop.timeline.stepOverrides[stNum]) state.exLoop.timeline.stepOverrides[stNum] = {};
      state.exLoop.timeline.stepOverrides[stNum].leader = Number(el.value);
      render();
      return;
    }
    if (el.dataset.raidRow != null) {
      const rIdx = Number(el.dataset.raidRow);
      const row = state.raid.rows[rIdx];
      row.actions[Number(el.dataset.slot)] = el.value;
      // Keep row leader valid among currently acting units (by slot index to distinguish same-name faces)
      const dmgEval = evaluateDamage(dbIndex, state);
      const slots = dmgEval.partyMeta.slots;
      const acting = getRowActingSlotIndices(row, slots, dbIndex);
      if (acting.length === 0) {
        row.leaderSlot = null;
        row.leader = '';
      } else {
        const resolved = resolveRaidRowLeaderSlot(row, slots, new Set(acting));
        const nextLead = resolved >= 0 ? resolved : acting[0];
        row.leaderSlot = nextLead;
        row.leader = slots[nextLead].char;
      }
      render();
      return;
    }

    // Score page
    if (el.dataset.score) {
      const f = el.dataset.score;
      const val = el.type === 'number' ? parseNumOrEmpty(el.value) : el.value;
      state.score[f] = val;
      if (f === 'round' && ['r1', 'r2', 'r3'].includes(val)) {
        state.raid.round = val;
      }
      render();
      return;
    }

    // Library filters & pagination
    if (el.dataset.libFilter) {
      state.library[el.dataset.libFilter] = el.value;
      state.library.page = 1;
      render();
      return;
    }
    if (el.dataset.libPagesize != null) {
      const sz = Math.floor(Number(el.value));
      state.library.pageSize = [0, 30, 50, 100].includes(sz) ? sz : 50;
      state.library.page = 1;
      render();
      return;
    }
  });

  // Live numeric controls. Search inputs are bound separately to preserve native IME state.
  rootEl.addEventListener('input', (ev) => {
    const el = ev.target;
    if (el.dataset.dmgEnemyNotes != null || el.dataset.tlEnemyNotes != null) {
      setEnemyNote(el);
      return;
    }
    if (el.dataset.tlStunned != null) {
      const raidEc = Math.max(1, Math.min(5, Number(state.raid?.enemies) || 5));
      const v = Math.max(0, Math.min(raidEc, Math.floor(Number(el.value) || 0)));
      state.exLoop.timeline.stunnedEnemies = v;
      state.exLoop.steady.stunnedEnemies = v;
      render();
      return;
    }
    if (el.dataset.tlStepStunned != null) {
      const stNum = Number(el.dataset.tlStepStunned);
      if (!state.exLoop.timeline.stepOverrides) state.exLoop.timeline.stepOverrides = {};
      if (!state.exLoop.timeline.stepOverrides[stNum]) state.exLoop.timeline.stepOverrides[stNum] = {};
      if (el.value === '') {
        delete state.exLoop.timeline.stepOverrides[stNum].stunnedEnemies;
      } else {
        const raidEc = Math.max(1, Math.min(5, Number(state.raid?.enemies) || 5));
        state.exLoop.timeline.stepOverrides[stNum].stunnedEnemies = Math.max(0, Math.min(raidEc, Math.floor(Number(el.value) || 0)));
      }
      render();
      return;
    }
    if (el.dataset.tlZero) {
      const f = el.dataset.tlZero;
      if (el.value === '') return;
      let v = Math.max(0, Number(el.value) || 0);
      if (f === 'sisterInitGauge') v = Math.min(100, v);
      if (f === 'stunnedEnemies') v = Math.min(5, Math.floor(v));
      state.exLoop.timeline[f] = v;
      queueNumericRender(el, 200);
      return;
    }
    if (el.dataset.tlOpt) {
      state.exLoop.timeline[el.dataset.tlOpt] = parseNumOrEmpty(el.value);
      queueNumericRender(el, 220);
      return;
    }
    if (el.dataset.tl && el.type === 'number') {
      const n = Number(el.value);
      if (!Number.isFinite(n) || n < 5) return;
      state.exLoop.timeline[el.dataset.tl] = Math.min(60, n);
      queueNumericRender(el, 220);
      return;
    }
    if (el.dataset.steady && el.type === 'number') {
      if (el.value === '') return;
      let v = Math.max(0, Number(el.value) || 0);
      if (el.dataset.steady === 'stunnedEnemies') v = Math.min(5, Math.floor(v));
      state.exLoop.steady[el.dataset.steady] = v;
      queueNumericRender(el, 200);
    }
  });

  // Drag-and-drop slot reordering (works on EX-loop headers, member cards, Team cards & Raid headers)
  let dragSlotFrom = null;
  rootEl.addEventListener('dragstart', (ev) => {
    if (ev.target.closest('button, select, input, option, textarea')) {
      ev.preventDefault();
      return;
    }
    const host = ev.target.closest('[data-slot-drag]');
    if (!host) return;
    dragSlotFrom = Number(host.dataset.slotDrag);
    host.classList.add('slot-dragging');
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', String(dragSlotFrom));
    }
  });
  rootEl.addEventListener('dragover', (ev) => {
    if (dragSlotFrom == null) return;
    const target = ev.target.closest('[data-slot-drag]');
    if (!target) return;
    const toIdx = Number(target.dataset.slotDrag);
    if (toIdx === dragSlotFrom) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    rootEl.querySelectorAll('.slot-drag-over').forEach((el) => {
      if (el !== target) el.classList.remove('slot-drag-over');
    });
    target.classList.add('slot-drag-over');
  });
  rootEl.addEventListener('dragleave', (ev) => {
    const target = ev.target.closest('[data-slot-drag]');
    if (target && !target.contains(ev.relatedTarget)) {
      target.classList.remove('slot-drag-over');
    }
  });
  rootEl.addEventListener('drop', (ev) => {
    if (dragSlotFrom == null) return;
    const target = ev.target.closest('[data-slot-drag]');
    if (!target) return;
    ev.preventDefault();
    const toIdx = Number(target.dataset.slotDrag);
    const fromIdx = dragSlotFrom;
    dragSlotFrom = null;
    rootEl.querySelectorAll('.slot-dragging, .slot-drag-over').forEach((el) => {
      el.classList.remove('slot-dragging', 'slot-drag-over');
    });
    if (moveTeamSlot(state, fromIdx, toIdx)) {
      remapSteadySyncUndoOnSlotMove(fromIdx, toIdx);
      const tm = state.teams[state.activeTeamIndex]?.members || [];
      const movedChar = tm[toIdx]?.char || `位置${toIdx + 1}`;
      showToast(`已拖拽换位：${movedChar}（位置 ${fromIdx + 1} → ${toIdx + 1}，已同步排轴、装备与削盾）`);
      render();
    }
  });
  rootEl.addEventListener('dragend', () => {
    dragSlotFrom = null;
    rootEl.querySelectorAll('.slot-dragging, .slot-drag-over').forEach((el) => {
      el.classList.remove('slot-dragging', 'slot-drag-over');
    });
  });

  // Floating EX detailed calculation trace popover (hover preview + click to pin)
  let pinnedExStep = null;
  let exPopoverEl = document.getElementById('ex-trace-popover');
  if (!exPopoverEl) {
    exPopoverEl = document.createElement('div');
    exPopoverEl.id = 'ex-trace-popover';
    exPopoverEl.className = 'ex-trace-popover';
    document.body.appendChild(exPopoverEl);
  }
  const positionExPopover = (anchorEl) => {
    if (!anchorEl || !exPopoverEl) return;
    const rect = anchorEl.getBoundingClientRect();
    const popW = exPopoverEl.offsetWidth || 440;
    const popH = exPopoverEl.offsetHeight || 220;
    let left = rect.left - popW - 10;
    if (left < 10) left = Math.min(window.innerWidth - popW - 10, rect.right + 10);
    left = Math.max(10, left);
    let top = rect.top - 8;
    if (top + popH > window.innerHeight - 10) top = Math.max(10, window.innerHeight - popH - 10);
    exPopoverEl.style.left = `${Math.round(left)}px`;
    exPopoverEl.style.top = `${Math.round(top)}px`;
  };
  const showExPopover = (cellEl, pinned = false) => {
    const stepNum = Number(cellEl?.dataset?.exTraceStep);
    if (!stepNum) return;
    const html = renderExTracePopoverHtml(stepNum);
    if (!html) return;
    exPopoverEl.innerHTML = html;
    exPopoverEl.classList.add('is-open');
    exPopoverEl.classList.toggle('is-pinned', pinned);
    positionExPopover(cellEl);
  };
  const hideExPopover = () => {
    pinnedExStep = null;
    exPopoverEl.classList.remove('is-open', 'is-pinned');
    rootEl.querySelectorAll('td.ex-cell-ex.is-pinned').forEach((el) => el.classList.remove('is-pinned'));
  };
  function syncExPopoverAfterRender() {
    if (state.activePage !== 'exloop' || state.exLoop.subTab === 'steady') {
      hideExPopover();
      return;
    }
    if (pinnedExStep != null) {
      const cell = rootEl.querySelector(`td.ex-cell-ex[data-ex-trace-step="${pinnedExStep}"]`);
      if (cell) {
        cell.classList.add('is-pinned');
        showExPopover(cell, true);
      } else {
        hideExPopover();
      }
    } else {
      exPopoverEl.classList.remove('is-open');
    }
  }

  const isNonTouchPointer = (e) => !e || !e.pointerType || e.pointerType !== 'touch';
  const hoverOverEvt = typeof window.PointerEvent === 'function' ? 'pointerover' : 'mouseover';
  const hoverOutEvt = typeof window.PointerEvent === 'function' ? 'pointerout' : 'mouseout';

  rootEl.addEventListener(hoverOverEvt, (e) => {
    if (pinnedExStep != null || !isNonTouchPointer(e)) return;
    const cell = e.target.closest('td.ex-cell-ex[data-ex-trace-step]');
    if (cell) showExPopover(cell, false);
  });
  rootEl.addEventListener(hoverOutEvt, (e) => {
    if (pinnedExStep != null || !isNonTouchPointer(e)) return;
    const cell = e.target.closest('td.ex-cell-ex[data-ex-trace-step]');
    if (cell && !cell.contains(e.relatedTarget)) {
      exPopoverEl.classList.remove('is-open');
    }
  });
  document.addEventListener('click', (e) => {
    if (e.target.closest('#btn-close-ex-popover')) {
      hideExPopover();
      return;
    }
    const cell = e.target.closest('td.ex-cell-ex[data-ex-trace-step]');
    if (cell) {
      const stepNum = Number(cell.dataset.exTraceStep);
      if (pinnedExStep === stepNum) {
        hideExPopover();
      } else {
        hideExPopover();
        pinnedExStep = stepNum;
        cell.classList.add('is-pinned');
        showExPopover(cell, true);
      }
      return;
    }
    if (pinnedExStep != null && !exPopoverEl.contains(e.target)) {
      hideExPopover();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (!e.isComposing && e.keyCode !== 229 && e.key === 'Escape' && pinnedExStep != null) hideExPopover();
  });

  // Android hardware/gesture back button handler
  let lastBackPressAt = 0;
  window.addEventListener('kurusta-back', () => {
    if (closeExAxisExportModal()) return;
    if (closeSisterPicker()) return;
    if (pinnedExStep != null || exPopoverEl.classList.contains('is-open')) {
      hideExPopover();
      return;
    }
    if (state.activePage !== 'exloop') {
      state.activePage = 'exloop';
      render();
      return;
    }
    if (window.Android && typeof window.Android.finishApp === 'function') {
      const now = Date.now();
      if (now - lastBackPressAt < 2000) {
        window.Android.finishApp();
      } else {
        lastBackPressAt = now;
        showToast('再按一次返回键退出计算器');
      }
    }
  });

  render();
}
