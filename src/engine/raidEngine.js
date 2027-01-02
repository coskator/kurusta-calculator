// Native Kurusta Total War (总力战) Shield & Score Calculation Engine (aligned with v2.1.5)
import { ATTRIBUTES, RACES, RAID_SHIELDS, roundUp } from './constants.js';
import { NEW_YEAR_KOUREI } from './damageEngine.js';

/**
 * Check whether a skill database record is an executable Raid action (EX1/EX2 variants, not passive states or Sister skills).
 */
export function isExecutableRaidSkill(sk) {
  if (!sk || sk.isSister) return false;
  return /^EX[12]/.test(String(sk.skill || ''));
}

export function getExecutableRaidActionsForCard(dbIndex, cardKey) {
  if (!dbIndex || !cardKey) return [];
  const sks = dbIndex.skillsByCard.get(cardKey) || [];
  return sks.filter(isExecutableRaidSkill).map((s) => s.skill);
}

export function isValidRaidAction(dbIndex, slot, act) {
  if (!slot?.validCard || !act) return false;
  if (act === '普通攻击') return true;
  if (!dbIndex) return /^EX[12]/.test(String(act));
  const sk = dbIndex.skillByKey.get(`${slot.cardKey}|${act}`);
  return isExecutableRaidSkill(sk);
}

/**
 * Normalize per-shield CT axis length into [1, 10] (full Total War shield = 10 CT; early break = 1..9 CT).
 */
export function normalizeShieldLen(val, fallback = 10) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(10, Math.floor(n)));
}

/**
 * Return the ordered canonical row indices (within the 23-row Raid table) active for the given round & shield lengths.
 * Canonical indices stay backward-compatible with v2.1.5:
 *   0 = 盾前 1CT
 *   1..shield1Len = Shield 1 (剩余 10CT -> 剩余 (11 - shield1Len)CT)
 *   11 = 盾后 1CT (r1/r2) or 盾间 1CT (r3)
 *   12..(11 + shield2Len) = Shield 2 (r3 only: 二盾 10CT -> 二盾 (11 - shield2Len)CT)
 *   22 = 盾后 1CT (r3 only)
 */
export function getActiveRaidRowIndices(round = 'r1', shield1Len = 10, shield2Len = 10) {
  const s1 = normalizeShieldLen(shield1Len, 10);
  const s2 = normalizeShieldLen(shield2Len, 10);
  const out = [0];
  for (let i = 1; i <= s1; i++) out.push(i);
  out.push(11);
  if (round === 'r3') {
    for (let i = 0; i < s2; i++) out.push(12 + i);
    out.push(22);
  }
  return out;
}

function buildSingleTimelineRaidRow(dbIndex, members, st, targetCt = null) {
  if (!st) {
    return {
      leader: '',
      actions: ['', '', '', '', ''],
      sourceStep: null,
      sourceCt: targetCt != null && targetCt >= 0 ? targetCt : null,
    };
  }
  const actions = ['', '', '', '', ''];
  if (!st.isWaitStep) {
    for (const a of st.actions || []) {
      const ci = a.slotIdx;
      if (ci < 0 || ci >= 5) continue;
      const m = members[ci];
      if (!m || !m.valid) continue;
      if (a.executed === '蓄力' || a.executed === '待機' || a.executed === 'Unison') {
        actions[ci] = '';
      } else if (a.executed === '普攻') {
        actions[ci] = '普通攻击';
      } else {
        const skExec = dbIndex.skillByKey.get(`${m.cardKey}|${a.executed}`);
        if (isExecutableRaidSkill(skExec)) {
          actions[ci] = a.executed;
        } else {
          const skPlan = a.planned ? dbIndex.skillByKey.get(`${m.cardKey}|${a.planned}`) : null;
          actions[ci] = isExecutableRaidSkill(skPlan) ? a.planned : '';
        }
      }
    }
  }
  const leaderSlot = !st.isWaitStep && st.leaderIdx != null && actions[st.leaderIdx] ? st.leaderIdx : null;
  const leaderChar = leaderSlot != null ? members[leaderSlot]?.char || '' : '';
  const stepSubAttrs = [0, 1, 2, 3, 4].map((ci) => (Array.isArray(st.subAttrAfter) ? st.subAttrAfter[ci] || '' : ''));
  const stepGodFlags = [0, 1, 2, 3, 4].map((ci) => {
    const actOnSt = !st.isWaitStep ? (st.actions || []).find((x) => x.slotIdx === ci) : null;
    if (actOnSt && typeof actOnSt.wasGodAtCast === 'boolean') return actOnSt.wasGodAtCast;
    return Array.isArray(st.godActiveAfter) ? Boolean(st.godActiveAfter[ci]) : false;
  });
  return {
    leader: leaderChar,
    leaderSlot,
    actions,
    sourceStep: st.step,
    sourceCt: st.totalCt,
    stepSubAttrs,
    stepGodFlags,
  };
}

/**
 * Resolve a Raid row's leader slot index (0..4) unambiguously even when two party slots
 * share the same character name with different card faces/attributes.
 * Prefers explicit numeric `row.leaderSlot`, falling back to legacy `row.leader` name match.
 */
export function resolveRaidRowLeaderSlot(row, slots, actingSet = null) {
  if (!row || !Array.isArray(slots)) return -1;
  const ls = row.leaderSlot;
  if (ls !== '' && ls !== null && ls !== undefined) {
    const idx = Number(ls);
    if (Number.isInteger(idx) && idx >= 0 && idx < 5 && slots[idx]?.validCard) {
      if (!actingSet || actingSet.has(idx)) return idx;
    }
  }
  if (row.leader) {
    const idx = slots.findIndex((s, ci) => (!actingSet || actingSet.has(ci)) && s?.validCard && s.char === row.leader);
    if (idx >= 0) return idx;
  }
  return -1;
}

// Standalone event evaluation shares exactly the same cut rules as the planner.
export function evaluateTimelineRaidCut(dbIndex, damageEval, raidState, members, step) {
  const row = buildSingleTimelineRaidRow(dbIndex, members, step, step.totalCt);
  return evaluateSingleRaidRowCut(dbIndex, damageEval.partyMeta.slots, raidState, row);
}

function evaluateSingleRaidRowCut(dbIndex, slots, raidState, row) {
  const enemies = Math.max(1, Math.min(5, Number(raidState?.enemies) || 5));
  const subAttrs = raidState?.subAttr || ['', '', '', '', ''];
  const perChar = [0, 0, 0, 0, 0];
  const favMults = [1, 1, 1, 1, 1];
  const validActingSlots = new Set();
  let actionCount = 0;

  for (let ci = 0; ci < 5; ci++) {
    const s = slots[ci];
    const act = (row?.actions && row.actions[ci]) || '';
    if (!isValidRaidAction(dbIndex, s, act)) continue;

    const adv = isRaidSlotAdvantage(s, subAttrs[ci], raidState?.adv1, raidState?.adv2, row, ci);
    const mult = adv ? 10 : 1;
    favMults[ci] = mult;
    validActingSlots.add(ci);

    if (act === '普通攻击') {
      perChar[ci] = 10 * mult;
      actionCount++;
    } else {
      const sk = dbIndex.skillByKey.get(`${s.cardKey}|${act}`);
      const hits = sk.range.includes('全体') ? enemies : 1;
      // 剣舞奥義 has a single hit at 練気 × 60%, with no flat rate in the database.
      const renkiAttack = sk.cardKey === NEW_YEAR_KOUREI && sk.skill === 'EX2+' && sk.hits === 1;
      const skillCut = sk.rate > 0 || renkiAttack ? hits * 10 : 0;
      perChar[ci] = (10 + skillCut) * mult;
      actionCount++;
    }
  }

  // Leader advantage determines unison +50 bonus multiplier (ONLY valid if leader has a verified executable action on this CT!)
  let leaderMult = 1;
  const li = resolveRaidRowLeaderSlot(row, slots, validActingSlots);
  if (li >= 0) leaderMult = favMults[li];
  const unisonCut = actionCount >= 2 ? 50 * leaderMult : 0;
  const totalCut = perChar.reduce((a, b) => a + b, 0) + unisonCut;
  return { perChar, unisonCut, totalCut, actionCount };
}

/**
 * Map a slice of an EX-Loop timeline directly into the 23-row Raid Shield table by real CT.
 * Supports configurable shield lengths (1..10 CT per shield for early-break axes) and both anchor modes:
 *   - anchorMode='end' (default): aligns the anchor step's `totalCt` to `盾后 1CT` (last active row)
 *   - anchorMode='start': aligns the anchor step's `totalCt` to `盾前 1CT` (first active row)
 * Empty CTs with no acting step are preserved as blank rows so multi-CT gaps never compress the shield window!
 */
export function buildRaidRowsFromTimeline(dbIndex, timeline, round = 'r1', anchorStep = '', opts = {}) {
  const rows = Array.from({ length: 23 }, () => ({ leader: '', leaderSlot: null, actions: ['', '', '', '', ''], sourceStep: null, sourceCt: null }));
  const steps = timeline?.steps || [];
  const members = timeline?.members || [];
  const shield1Len = normalizeShieldLen(opts?.shield1Len, 10);
  const shield2Len = normalizeShieldLen(opts?.shield2Len, 10);
  const anchorMode = opts?.anchorMode === 'start' ? 'start' : 'end';
  const activeIndices = getActiveRaidRowIndices(round, shield1Len, shield2Len);
  const windowLen = activeIndices.length;
  const endRowIdx = activeIndices[windowLen - 1];

  const parsedAnchor = anchorStep !== '' && anchorStep != null && Number.isFinite(Number(anchorStep)) ? Number(anchorStep) : null;

  if (steps.length === 0) {
    return {
      rows,
      activeIndices,
      windowLen,
      shield1Len,
      shield2Len,
      anchorMode,
      endRowIdx,
      anchorIdx: -1,
      anchorStepNum: null,
      requestedAnchorStep: parsedAnchor,
      anchorFallback: parsedAnchor != null,
      anchorCt: null,
      windowStartCt: null,
      windowEndCt: null,
      firstTimelineCt: null,
      lastTimelineCt: null,
      mappedCount: 0,
    };
  }

  let anchorIdx = anchorMode === 'start' ? 0 : steps.length - 1;
  let anchorFallback = false;
  if (parsedAnchor != null) {
    const found = steps.findIndex((s) => s.step === parsedAnchor);
    if (found >= 0) anchorIdx = found;
    else anchorFallback = true;
  }

  const anchorSt = steps[anchorIdx];
  const anchorCt = Number(anchorSt?.totalCt);
  const windowStartCt = Number.isFinite(anchorCt)
    ? anchorMode === 'start'
      ? anchorCt
      : anchorCt - (windowLen - 1)
    : null;
  const windowEndCt = Number.isFinite(anchorCt)
    ? anchorMode === 'start'
      ? anchorCt + (windowLen - 1)
      : anchorCt
    : null;

  // Build CT -> step lookup across the relevant side of the timeline (prefer non-wait step if a wait step shares the same totalCt)
  const stepByCt = new Map();
  const scanStart = anchorMode === 'start' ? anchorIdx : 0;
  const scanEnd = anchorMode === 'start' ? steps.length - 1 : anchorIdx;
  for (let i = scanStart; i <= scanEnd; i++) {
    const st = steps[i];
    const ct = Number(st?.totalCt);
    if (!Number.isFinite(ct)) continue;
    const prev = stepByCt.get(ct);
    if (!prev || prev.isWaitStep || !st.isWaitStep) {
      stepByCt.set(ct, st);
    }
  }

  let mappedCount = 0;
  for (let pos = 0; pos < windowLen; pos++) {
    const rIdx = activeIndices[pos];
    const targetCt = windowStartCt + pos;
    const st = stepByCt.get(targetCt);
    const built = buildSingleTimelineRaidRow(dbIndex, members, st, targetCt);
    rows[rIdx] = built;
    if (st && !st.isWaitStep && built.actions.some(Boolean)) mappedCount++;
  }

  const firstTimelineCt = Number(steps[0]?.totalCt);
  const lastTimelineCt = Number(steps[steps.length - 1]?.totalCt);

  return {
    rows,
    activeIndices,
    windowLen,
    shield1Len,
    shield2Len,
    anchorMode,
    endRowIdx,
    anchorIdx,
    anchorStepNum: anchorSt?.step ?? null,
    requestedAnchorStep: parsedAnchor,
    anchorFallback,
    anchorCt: Number.isFinite(anchorCt) ? anchorCt : null,
    windowStartCt,
    windowEndCt,
    firstTimelineCt: Number.isFinite(firstTimelineCt) ? firstTimelineCt : null,
    lastTimelineCt: Number.isFinite(lastTimelineCt) ? lastTimelineCt : null,
    mappedCount,
  };
}

/**
 * Resolve an EX-Loop-linked Total War Raid plan with automatic early-break transition:
 * - As soon as a shield reaches 0 before its max CT cap (default 10CT), the very next CT transitions
 *   directly into `盾后 1CT` (r1/r2) or `盾间 1CT` -> Shield 2 -> `盾后 1CT` (r3), leaving zero wasted post-break rows.
 * - In `start` mode (`盾前 1CT` anchored), simulates forward CT-by-CT and cuts each shield immediately on break.
 * - In `end` mode (`盾后 1CT` anchored), solves backwards for the exact shield lengths whose final CT breaks each shield
 *   right before `盾间 1CT` / `盾后 1CT` (falling back to max cap if unbroken or if the preceding CT deals 0 shield cut).
 * - Also returns `ctMarkers` (Map<totalCt, Marker>) and `stepMarkers` (Map<stepNum, Marker>) for EX-Loop table annotations.
 */
export function resolveRaidTimelinePlan(dbIndex, damageEval, timeline, raidState) {
  const round = raidState?.round || 'r1';
  const maxShield1Len = normalizeShieldLen(raidState?.shield1Len, 10);
  const maxShield2Len = normalizeShieldLen(raidState?.shield2Len, 10);
  const anchorMode = raidState?.anchorMode === 'start' ? 'start' : 'end';
  const anchorStep = raidState?.anchorStep ?? '';
  const shields = RAID_SHIELDS[round] || [6000];
  const shield1Max = shields[0] || 0;
  const shield2Max = shields[1] || 0;
  const steps = timeline?.steps || [];
  const members = timeline?.members || [];
  const slots = damageEval?.partyMeta?.slots || [];

  let effS1 = maxShield1Len;
  let effS2 = maxShield2Len;
  let earlyBreak1 = false;
  let earlyBreak2 = false;
  let exactEndBreak1 = true;
  let exactEndBreak2 = true;

  if (steps.length > 0 && slots.length > 0) {
    const parsedAnchor = anchorStep !== '' && anchorStep != null && Number.isFinite(Number(anchorStep)) ? Number(anchorStep) : null;
    let anchorIdx = anchorMode === 'start' ? 0 : steps.length - 1;
    if (parsedAnchor != null) {
      const found = steps.findIndex((s) => s.step === parsedAnchor);
      if (found >= 0) anchorIdx = found;
    }
    const anchorCt = Number(steps[anchorIdx]?.totalCt);

    if (Number.isFinite(anchorCt)) {
      const stepByCt = new Map();
      const scanStart = anchorMode === 'start' ? anchorIdx : 0;
      const scanEnd = anchorMode === 'start' ? steps.length - 1 : anchorIdx;
      for (let i = scanStart; i <= scanEnd; i++) {
        const st = steps[i];
        const ct = Number(st?.totalCt);
        if (!Number.isFinite(ct)) continue;
        const prev = stepByCt.get(ct);
        if (!prev || prev.isWaitStep || !st.isWaitStep) {
          stepByCt.set(ct, st);
        }
      }

      const cutCache = new Map();
      const getCutAtCt = (ct) => {
        if (cutCache.has(ct)) return cutCache.get(ct);
        const st = stepByCt.get(ct);
        if (!st || st.isWaitStep) {
          cutCache.set(ct, 0);
          return 0;
        }
        const row = buildSingleTimelineRaidRow(dbIndex, members, st, ct);
        const cut = evaluateSingleRaidRowCut(dbIndex, slots, raidState, row).totalCut;
        cutCache.set(ct, cut);
        return cut;
      };

      if (anchorMode === 'start') {
        let curCt = anchorCt + 1;
        let rem1 = shield1Max;
        for (let k = 1; k <= maxShield1Len; k++) {
          rem1 = Math.max(0, rem1 - getCutAtCt(curCt));
          curCt++;
          if (shield1Max > 0 && rem1 === 0) {
            effS1 = k;
            earlyBreak1 = k < maxShield1Len;
            break;
          }
        }
        // Skip 盾后 1CT (r1/r2) or 盾间 1CT (r3)
        curCt++;
        if (round === 'r3') {
          let rem2 = shield2Max;
          for (let k = 1; k <= maxShield2Len; k++) {
            rem2 = Math.max(0, rem2 - getCutAtCt(curCt));
            curCt++;
            if (shield2Max > 0 && rem2 === 0) {
              effS2 = k;
              earlyBreak2 = k < maxShield2Len;
              break;
            }
          }
        }
      } else {
        const solveBackwardShieldLen = (endCt, maxLen, shieldMax) => {
          if (shieldMax <= 0) return { len: maxLen, exactBreak: true, earlyBreak: false };
          for (let L = 1; L <= maxLen; L++) {
            const startCt = endCt - L + 1;
            let rem = shieldMax;
            let brokeAt = null;
            for (let k = 1; k <= L; k++) {
              rem = Math.max(0, rem - getCutAtCt(startCt + k - 1));
              if (rem === 0 && brokeAt === null) {
                brokeAt = k;
                break;
              }
            }
            if (brokeAt === L) {
              return { len: L, exactBreak: true, earlyBreak: L < maxLen };
            }
          }
          return { len: maxLen, exactBreak: false, earlyBreak: false };
        };

        if (round === 'r3') {
          const s2 = solveBackwardShieldLen(anchorCt - 1, maxShield2Len, shield2Max);
          effS2 = s2.len;
          earlyBreak2 = s2.earlyBreak;
          exactEndBreak2 = s2.exactBreak;
          const midCt = anchorCt - effS2 - 1;
          const s1 = solveBackwardShieldLen(midCt - 1, maxShield1Len, shield1Max);
          effS1 = s1.len;
          earlyBreak1 = s1.earlyBreak;
          exactEndBreak1 = s1.exactBreak;
        } else {
          const s1 = solveBackwardShieldLen(anchorCt - 1, maxShield1Len, shield1Max);
          effS1 = s1.len;
          earlyBreak1 = s1.earlyBreak;
          exactEndBreak1 = s1.exactBreak;
        }
      }
    }
  }

  const mapped = buildRaidRowsFromTimeline(dbIndex, timeline, round, anchorStep, {
    shield1Len: effS1,
    shield2Len: effS2,
    anchorMode,
  });
  const safeDamageEval = damageEval?.partyMeta?.slots ? damageEval : { partyMeta: { slots: [] } };
  const evaluation = evaluateRaid(dbIndex, safeDamageEval, {
    ...raidState,
    shield1Len: effS1,
    shield2Len: effS2,
    rows: mapped.rows,
  });

  const ctMarkers = new Map();
  const stepMarkers = new Map();
  const roundLabel = round.toUpperCase();
  const isR3 = round === 'r3';

  for (const r of evaluation.rows) {
    if (!r.active) continue;
    const rowData = mapped.rows[r.index];
    const ct = rowData?.sourceCt;
    const stepNum = rowData?.sourceStep;
    if (ct == null && stepNum == null) continue;

    let kind = 'pre';
    let tagClass = 'plan';
    let shortTag = '盾前';
    let title = `总力战 ${roundLabel} · 盾前 1CT（下一 CT 进入${isR3 ? '一盾' : '护盾'}削盾）`;

    if (r.index === 0) {
      kind = 'pre';
      tagClass = 'plan';
      shortTag = '盾前';
      title = `总力战 ${roundLabel} · 盾前 1CT（下一 CT 进入${isR3 ? '一盾' : '护盾'}削盾）`;
    } else if (r.index >= 1 && r.index <= 10) {
      const remLabel = 11 - r.index;
      kind = 'shield1';
      if (r.brokeHere) {
        tagClass = 'break';
        shortTag = isR3 ? `1盾破` : `破盾`;
        const how = r.unisonBreak ? `合击破盾（合击前余 ${r.beforeUnison}）` : '普攻或技能破盾';
        title = `总力战 ${roundLabel} · ${isR3 ? '一盾' : '护盾'} 第 ${r.shieldStep}/${effS1} CT（原剩余 ${remLabel}CT）本步削盾 ${r.cut} → ${how}，下一 CT 直接转入${isR3 ? '盾间 1CT' : '盾后 1CT'}`;
      } else if (r.afterBreak) {
        tagClass = 'after';
        shortTag = isR3 ? `1盾已破` : `已破`;
        title = `总力战 ${roundLabel} · ${isR3 ? '一盾' : '护盾'}已破`;
      } else {
        tagClass = 's1';
        shortTag = isR3 ? `1盾${remLabel}` : `盾${remLabel}`;
        title = `总力战 ${roundLabel} · ${isR3 ? '一盾' : '护盾'} 第 ${r.shieldStep}/${effS1} CT（剩余 ${remLabel}CT）本步削盾 ${r.cut}，盾值余 ${r.remaining}`;
      }
    } else if (r.index === 11) {
      if (isR3) {
        kind = 'mid';
        tagClass = 'plan';
        shortTag = '盾间';
        title = `总力战 ${roundLabel} · 盾间 1CT（一盾已结束，下一 CT 进入二盾削盾）`;
      } else {
        kind = 'post';
        tagClass = 'post';
        shortTag = '盾后';
        title = `总力战 ${roundLabel} · 盾后 1CT（破盾后爆发窗口）`;
      }
    } else if (r.index >= 12 && r.index <= 21) {
      const remLabel = 22 - r.index;
      kind = 'shield2';
      if (r.brokeHere) {
        tagClass = 'break';
        shortTag = '2盾破';
        const how = r.unisonBreak ? `合击破盾（合击前余 ${r.beforeUnison}）` : '普攻或技能破盾';
        title = `总力战 ${roundLabel} · 二盾 第 ${r.shieldStep}/${effS2} CT（原剩余 ${remLabel}CT）本步削盾 ${r.cut} → ${how}，下一 CT 直接转入盾后 1CT`;
      } else if (r.afterBreak) {
        tagClass = 'after';
        shortTag = '2盾已破';
        title = `总力战 ${roundLabel} · 二盾已破`;
      } else {
        tagClass = 's2';
        shortTag = `2盾${remLabel}`;
        title = `总力战 ${roundLabel} · 二盾 第 ${r.shieldStep}/${effS2} CT（剩余 ${remLabel}CT）本步削盾 ${r.cut}，盾值余 ${r.remaining}`;
      }
    } else if (r.index === 22) {
      kind = 'post';
      tagClass = 'post';
      shortTag = '盾后';
      title = `总力战 ${roundLabel} · 盾后 1CT（二盾破盾后爆发窗口）`;
    }

    const marker = {
      rowIndex: r.index,
      round,
      kind,
      tagClass,
      shortTag,
      title,
      phase: r.phase,
      shieldStep: r.shieldStep,
      shieldTotal: r.phase === 2 ? effS2 : effS1,
      brokeHere: r.brokeHere,
      unisonBreak: Boolean(r.unisonBreak),
      afterBreak: r.afterBreak,
      cut: r.cut,
      remaining: r.remaining,
      sourceCt: ct,
      sourceStep: stepNum,
    };
    if (ct != null) ctMarkers.set(ct, marker);
    if (stepNum != null) stepMarkers.set(stepNum, marker);
  }

  return {
    mapped,
    evaluation,
    effectiveShield1Len: effS1,
    effectiveShield2Len: effS2,
    maxShield1Len,
    maxShield2Len,
    earlyBreak1,
    earlyBreak2,
    exactEndBreak1,
    exactEndBreak2,
    ctMarkers,
    stepMarkers,
  };
}

function isAdvantage(slot, raidSubAttr, advCond, row = null, ci = -1) {
  if (!advCond) return false;
  if (ATTRIBUTES.includes(advCond)) {
    // When this Raid row originates from an EX-loop timeline step (`row.stepSubAttrs` present),
    // evaluate advantage strictly from THIS step's live sub-attribute & God state (plus explicit manual overrides),
    // NEVER leaking `slot.effectiveSubAttr` / `slot.effectiveGod` from whatever step the Damage page happens to be viewing!
    if (row && Array.isArray(row.stepSubAttrs) && ci >= 0) {
      const stepSub = row.stepSubAttrs[ci] || '';
      const manualSub = slot.manualSubAttr || '';
      const mg = String(slot.manualGod || '').trim();
      const stepGod =
        mg === '神' ? true : mg === '无' || mg === '否' ? false : Boolean(row.stepGodFlags?.[ci]);
      return slot.attribute === advCond || raidSubAttr === advCond || stepSub === advCond || manualSub === advCond || stepGod;
    }
    return slot.attribute === advCond || raidSubAttr === advCond || slot.effectiveSubAttr === advCond || slot.effectiveGod;
  }
  if (RACES.includes(advCond)) {
    return slot.race1 === advCond || slot.race2 === advCond;
  }
  return false;
}

export function isRaidSlotAdvantage(slot, raidSubAttr, adv1, adv2, row = null, ci = -1) {
  return isAdvantage(slot, raidSubAttr, adv1, row, ci) || isAdvantage(slot, raidSubAttr, adv2, row, ci);
}

/**
 * Return slot indices (0..4) that have a verified executable action on this Raid CT row.
 */
export function getRowActingSlotIndices(row, slots, dbIndex = null) {
  const out = [];
  if (!row || !Array.isArray(row.actions)) return out;
  for (let ci = 0; ci < 5; ci++) {
    if (isValidRaidAction(dbIndex, slots[ci], row.actions[ci])) out.push(ci);
  }
  return out;
}

/**
 * Bulk-update leaders across all active Raid rows (works in both EX-linked and manual modes).
 * Only assigns a character as leader on CT rows where that character actually acts!
 * @param {object} opts - { choice: '__auto_adv__' | '<slotIdx>', slots, raidState, exTimelineState, mapped, dbIndex }
 */
export function applyBulkRaidLeader({ choice, slots, raidState, exTimelineState, mapped, dbIndex = null }) {
  const linkEx = Boolean(raidState.linkExLoop && mapped);
  const round = raidState.round || 'r1';
  const subAttrs = raidState.subAttr || ['', '', '', '', ''];
  const effectiveRows = linkEx ? mapped.rows : raidState.rows || [];
  let updatedCount = 0;
  let eligibleCount = 0;

  const targetIdx = choice === '__auto_adv__' ? -1 : Number(choice);
  const isAutoAdv = choice === '__auto_adv__';
  if (!isAutoAdv && (!Number.isInteger(targetIdx) || targetIdx < 0 || targetIdx >= 5 || !slots[targetIdx]?.validCard)) {
    return { updatedCount: 0, eligibleCount: 0 };
  }

  const activeIndices =
    linkEx && Array.isArray(mapped.activeIndices)
      ? mapped.activeIndices
      : getActiveRaidRowIndices(round, raidState.shield1Len, raidState.shield2Len);
  for (const idx of activeIndices) {
    const row = effectiveRows[idx];
    const acting = getRowActingSlotIndices(row, slots, dbIndex);
    if (acting.length === 0) continue;

    let pickIdx = -1;
    if (isAutoAdv) {
      eligibleCount++;
      const advPick = acting.find((ci) => isRaidSlotAdvantage(slots[ci], subAttrs[ci], raidState.adv1, raidState.adv2, row, ci));
      pickIdx = advPick != null ? advPick : acting[0];
    } else if (acting.includes(targetIdx)) {
      eligibleCount++;
      pickIdx = targetIdx;
    }

    if (pickIdx < 0) continue;

    if (linkEx) {
      const stNum = row?.sourceStep;
      if (stNum != null && exTimelineState) {
        if (!exTimelineState.stepOverrides) exTimelineState.stepOverrides = {};
        if (!exTimelineState.stepOverrides[stNum]) exTimelineState.stepOverrides[stNum] = {};
        exTimelineState.stepOverrides[stNum].leader = pickIdx;
        updatedCount++;
      }
    } else if (raidState.rows && raidState.rows[idx]) {
      raidState.rows[idx].leaderSlot = pickIdx;
      raidState.rows[idx].leader = slots[pickIdx].char;
      updatedCount++;
    }
  }

  return { updatedCount, eligibleCount };
}

/**
 * Evaluate Raid shield cutting across r1 / r2 / r3 (including planning rows).
 * @param {object} dbIndex
 * @param {object} damageEval - output of evaluateDamage
 * @param {object} raidState - { round, adv1, adv2, enemies, subAttr[5], rows[] }
 */
export function evaluateRaid(dbIndex, damageEval, raidState) {
  const round = raidState.round || 'r1';
  const shield1Len = normalizeShieldLen(raidState.shield1Len, 10);
  const shield2Len = normalizeShieldLen(raidState.shield2Len, 10);
  const activeSet = new Set(getActiveRaidRowIndices(round, shield1Len, shield2Len));
  const enemies = Math.max(1, Math.min(5, Number(raidState.enemies) || 5));
  const shields = RAID_SHIELDS[round] || [6000];
  const shield1Max = shields[0] || 0;
  const shield2Max = shields[1] || 0;
  const subAttrs = raidState.subAttr || ['', '', '', '', ''];
  const slots = damageEval.partyMeta.slots;

  // Row structure:
  // index 0: 盾前 1CT (planning)
  // index 1..shield1Len: Shield 1 (CT remaining 10 -> 11 - shield1Len)
  // index 11: 盾后 1CT (r1/r2) or 盾间 1CT (r3) (planning)
  // index 12..11+shield2Len: Shield 2 (r3 only, CT remaining 10 -> 11 - shield2Len)
  // index 22: 盾后 1CT (r3 only, planning)
  const results = [];
  let rem1 = shield1Max;
  let rem2 = shield2Max;
  let firstBreak1 = null;
  let firstBreak2 = null;
  let break1UsedCt = null;
  let break2UsedCt = null;

  for (let idx = 0; idx < 23; idx++) {
    const row = (raidState.rows && raidState.rows[idx]) || { leader: '', actions: ['', '', '', '', ''] };
    const isPlanPre = idx === 0;
    const isShield1 = idx >= 1 && idx <= 10;
    const isPlanMid = idx === 11;
    const isShield2 = idx >= 12 && idx <= 21;
    const isPlanPost = idx === 22;

    const active = activeSet.has(idx);
    const isPlanning = isPlanPre || isPlanMid || isPlanPost;
    const shieldStep = isShield1 ? idx : isShield2 ? idx - 11 : null;

    let label = '';
    if (isPlanPre) label = '盾前 1CT';
    else if (isShield1) label = `剩余 ${11 - idx}CT`;
    else if (isPlanMid) label = round === 'r3' ? '盾间 1CT' : '盾后 1CT';
    else if (isShield2) label = round === 'r3' ? `二盾 ${22 - idx}CT` : '';
    else if (isPlanPost) label = round === 'r3' ? '盾后 1CT' : '';

    if (!active || isPlanning) {
      results.push({
        index: idx,
        active,
        isPlanning,
        phase: isShield1 ? 1 : isShield2 ? 2 : 0,
        shieldStep,
        label,
        cut: null,
        remaining: null,
        brokeHere: false,
        afterBreak: false,
        perChar: [0, 0, 0, 0, 0],
        unisonCut: 0,
        actionCount: 0,
      });
      continue;
    }

    const { perChar, unisonCut, totalCut, actionCount } = evaluateSingleRaidRowCut(dbIndex, slots, raidState, row);
    const beforeUnison = (isShield1 ? rem1 : rem2) - (totalCut - unisonCut);

    let remaining = 0;
    let brokeHere = false;
    let afterBreak = false;
    if (isShield1) {
      const wasBroken = rem1 === 0;
      rem1 = Math.max(0, rem1 - totalCut);
      remaining = rem1;
      if (rem1 === 0 && firstBreak1 === null) {
        firstBreak1 = 11 - idx;
        break1UsedCt = idx;
        brokeHere = true;
      } else if (wasBroken) {
        afterBreak = true;
      }
    } else if (isShield2) {
      const wasBroken = rem2 === 0;
      rem2 = Math.max(0, rem2 - totalCut);
      remaining = rem2;
      if (rem2 === 0 && firstBreak2 === null) {
        firstBreak2 = 22 - idx;
        break2UsedCt = idx - 11;
        brokeHere = true;
      } else if (wasBroken) {
        afterBreak = true;
      }
    }

    results.push({
      index: idx,
      active: true,
      isPlanning: false,
      phase: isShield1 ? 1 : 2,
      shieldStep,
      label,
      cut: totalCut,
      remaining,
      brokeHere,
      afterBreak,
      perChar,
      beforeUnison,
      unisonBreak: brokeHere && beforeUnison > 0 && beforeUnison <= unisonCut,
      unisonCut,
      actionCount,
    });
  }

  return {
    round,
    shield1Len,
    shield2Len,
    windowLen: activeSet.size,
    shield1Max,
    shield2Max,
    shield1Rem: rem1,
    shield2Rem: rem2,
    shield1Cut: shield1Max - rem1,
    shield2Cut: shield2Max - rem2,
    firstBreak1,
    firstBreak2,
    break1UsedCt,
    break2UsedCt,
    rows: results,
  };
}

function isPosInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1;
}

function isNonNegInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

/**
 * Evaluate 12-item Total War Score (exact parity with v2.1.5 player_inputs.py + battle_conditions.py)
 */
export function evaluateRaidScore(damageEval, scoreState) {
  const s = scoreState || {};
  const round = s.round || '';
  const validRound = round === 'r1' || round === 'r2' || round === 'r3';

  const clearSec = s.clearSec === '' || s.clearSec == null ? null : Number(s.clearSec);
  const maxRush = s.maxRush === '' || s.maxRush == null ? 0 : Number(s.maxRush);
  const rocketStart = Number(s.rocketStart) === 1 ? 1 : 0;
  const unisonMembers = s.unisonMembers === '' || s.unisonMembers == null ? null : Number(s.unisonMembers);
  const rumbleWins = s.rumbleWins === '' || s.rumbleWins == null ? 0 : Number(s.rumbleWins);
  const breakCount =
    s.breakCount !== '' && s.breakCount != null
      ? Number(s.breakCount)
      : round === 'r1' || round === 'r2'
      ? 1
      : round === 'r3'
      ? 2
      : null;
  const challenges = s.challenges === '' || s.challenges == null ? null : Number(s.challenges);
  const isOverheal = Number(s.overheal) === 1 ? 1 : 0;
  const actionCount = s.actionCount === '' || s.actionCount == null ? null : Number(s.actionCount);

  const hpSum = damageEval.totals.partyHpSum;
  const scoreErrors = [];
  let maxDmgValid = true;
  let maxDmg = damageEval.totals.grandTotalExp;
  if (s.maxDmgOverride !== '' && s.maxDmgOverride != null) {
    const v = Number(s.maxDmgOverride);
    if (!Number.isFinite(v) || v < 0) {
      maxDmgValid = false;
      maxDmg = null;
      scoreErrors.push('最大伤害覆盖不能为负数或非法数值');
    } else {
      maxDmg = v;
    }
  }
  let overkillValid = true;
  let overkillDmg = maxDmg;
  if (s.overkillOverride !== '' && s.overkillOverride != null) {
    const v = Number(s.overkillOverride);
    if (!Number.isFinite(v) || v < 0) {
      overkillValid = false;
      overkillDmg = null;
      scoreErrors.push('Overkill 伤害覆盖不能为负数或非法数值');
    } else {
      overkillDmg = v;
    }
  } else if (!maxDmgValid) {
    overkillValid = false;
    overkillDmg = null;
  }

  const log4 = (x) => Math.log(Math.max(1, x)) / Math.log(4);

  const items = [
    { key: 'base', label: '基础分数', value: 1000000 },
    {
      key: 'time',
      label: '时间分数 (MAX 50k)',
      value: isPosInt(clearSec) ? Math.min(50000, roundUp(1000000 / clearSec)) : null,
    },
    {
      key: 'hp',
      label: 'HP 分数',
      value: roundUp((hpSum * (isOverheal ? 3 : 1)) / 5),
    },
    {
      key: 'rush',
      label: 'Max Rush 分数 (MAX 50k)',
      value: isNonNegInt(maxRush) ? Math.min(50000, 500 * maxRush) : null,
    },
    {
      key: 'maxDmg',
      label: '最大伤害分数',
      value: maxDmgValid ? roundUp(2000 * Math.pow(log4(maxDmg), 2)) : null,
    },
    {
      key: 'overkill',
      label: 'Overkill 分数',
      value: overkillValid ? roundUp(1000 * Math.pow(log4(overkillDmg), 2)) : null,
    },
    {
      key: 'rocket',
      label: 'Rocket Start (Perfect=10k)',
      value: rocketStart ? 10000 : 0,
    },
    {
      key: 'challenges',
      label: '挑战次数分数 (满=500k)',
      value: isPosInt(challenges) ? roundUp(500000 / challenges) : null,
    },
    {
      key: 'unison',
      label: 'Unison 人数分数 (≤125k)',
      value: isNonNegInt(unisonMembers) ? Math.min(125000, 25000 * unisonMembers) : null,
    },
    {
      key: 'rumble',
      label: 'Rumble 胜利分数 (≤50k)',
      value: isNonNegInt(rumbleWins) ? Math.min(50000, 10000 * rumbleWins) : null,
    },
    {
      key: 'break',
      label: 'Break 次数分数 (每次500k)',
      value: isNonNegInt(breakCount) ? 500000 * breakCount : null,
    },
    {
      key: 'actions',
      label: '行动次数分数',
      value: isPosInt(actionCount) ? roundUp(1000000 / actionCount) : null,
    },
  ];

  const allValid = validRound && items.every((it) => typeof it.value === 'number' && Number.isFinite(it.value));
  const total = allValid ? items.reduce((a, b) => a + b.value, 0) : null;

  return {
    validRound,
    hpSum,
    maxDmg,
    overkillDmg,
    breakCount,
    errors: scoreErrors,
    items,
    total,
  };
}
