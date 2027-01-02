import { RAID_SHIELDS, ROCKET_START_ADVANCE, calcRushPercent } from './constants.js';
import { buildLoopMembers, calcChargeReturnCt, simulateTimeline } from './exLoopEngine.js';
import { calcHitMask, evaluateDamage, evaluateTimelineDamage } from './damageEngine.js';
import { evaluateRaidScore, evaluateTimelineRaidCut } from './raidEngine.js';
import { createDefaultState, fullTeamInputs } from '../state.js';
import { applyWaterOpening } from './fullPresets.js';

const fullNum = (value, fallback, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  value === '' || value == null || !Number.isFinite(Number(value)) ? fallback : Math.max(min, Math.min(max, Number(value)));
const fullInt = (...args) => Math.floor(fullNum(...args));
const fullCopy = x => JSON.parse(JSON.stringify(x));
const fullFive = fn => Array.from({ length: 5 }, (_, i) => fn(i));
const fullHas = v => v !== '' && v != null && Number.isFinite(Number(v));
const fullSum = list => list.reduce((n, v) => n + v, 0);
const fullAttack = a => a.targetEnemy > 0 && !['蓄力', 'Unison', '待機'].includes(a.executed);

export function defaultBattleGates(round) {
  const shields = RAID_SHIELDS[round] || RAID_SHIELDS.r1;
  return shields.map((shield, i) => ({ pct: shields.length === 2 ? [67, 33][i] : 50, shield, window: 10 }));
}

export function createFullPlan(state, name = '当前阵容') {
  const team = fullTeamInputs(state.teams[state.activeTeamIndex]);
  const { rows, ...raid } = state.raid;
  const plan = fullCopy({
    name, team, damage: state.damage,
    exLoop: state.exLoop, raid, score: state.score,
  });
  delete plan.damage.syncedTarget;
  delete plan.exLoop.timeline.steadySyncMeta;
  plan.damage.sourceMode = 'timeline';
  plan.raid.enemies = plan.damage.enemyCount;
  plan.battle = {
    totalHp: 90000000, remainingHp: '', gates: defaultBattleGates(raid.round),
    rolls: fullFive(() => ''), weights: fullFive(() => ''), startHpPct: plan.exLoop.timeline.fohActive ? 300 : '',
    enemies: fullFive(() => ({ pos: 20, ct: 15, weight: 80, atk: 500, loseCt: 4 })),
    enemyMode: 'auto', rumble: 'power', stunCt: 9, secondsPerCt: 1, clearSec: '', maxCt: 180,
    opening: [], openingMode: 'actual', openingDamage: '', openingStun: 'carry', events: [],
    watch: { step: '', margin: 1000000 }, filter: { chargeSlots: [], chargeCt: 3, meetCt: 10 },
    critRates: fullFive(() => ''), seed: 42, samples: 50, randomRush: true, randomCrit: false,
    minScore: '', killBy: '',
  };
  return plan;
}

export function createR2Plan(dbIndex, pair = 'tr') {
  const plan = applyWaterOpening(createFullPlan(createDefaultState()), pair);
  for (const m of plan.team.members) {
    if (!dbIndex.cardByKey.has(`${m.char}|${m.face}`)) throw new Error(`缺少 ${m.char}「${m.face}」`);
  }
  return plan;
}

function fullBattleState(source) {
  // The input and the quick planner remain untouched, including for comparisons.
  const plan = fullCopy(source);
  const { team, exLoop, battle, damage, score, raid } = plan;
  const state = { activeTeamIndex: 0, teams: [team], damage, exLoop, raid, score, skillRecords: [], skillSpecial: {} };
  damage.enemyCount = raid.enemies = fullInt(raid.enemies, 5, 1, 5);
  exLoop.timeStopReady = false;
  exLoop.showStepCt = true;
  exLoop.timeline.fohActive = fullNum(battle.startHpPct, 100) >= 300;
  delete damage.syncedTarget;
  for (const [i, m] of team.members.entries()) {
    const cfg = exLoop.members[i];
    for (const k of ['tier', 'equipExInit', 'equipExUp', 'equipCtDelta', 'extraCtShortenPct', 'limitBreakReducePct']) {
      if (m[k] != null) cfg[k] = m[k];
    }
    // Manual CT is also used by the native return-roll distribution. Bound
    // malformed imported ranges before either it or the draw search iterates.
    for (const k of ['ctMinOverride', 'ctMaxOverride']) {
      if (fullHas(cfg[k])) cfg[k] = fullInt(cfg[k], 1, 1, 999);
    }
    if (fullHas(cfg.equipCtDelta)) cfg.equipCtDelta = fullInt(cfg.equipCtDelta, 0, -999, 999);
  }
  return { plan, state };
}

function fullRollRange(member, plan, i, override) {
  if (!member.valid) return null;
  const cfg = plan.exLoop.timeline;
  const low = Math.max(1, Math.floor(member.ctMin));
  const high = Math.max(low, Math.floor(member.ctMax));
  const fastest = Boolean(member.sisterFirstFastest || member.enchantFastestCt);
  const nominal = cfg.ctMode === 'min' ? low : cfg.ctMode === 'avg' ? Math.round((low + high) / 2) : high;
  const roll = fastest ? low : fullInt(override ?? plan.battle.rolls?.[i], nominal, low, high);
  const rocket = ROCKET_START_ADVANCE[cfg.rocketStart] ?? 10;
  const accessory = member.equipFirstCtDelta || 0;
  const sister = member.sisterFirstCtDelta || 0;
  const position = fullInt(cfg.initPositions?.[i], Math.max(0, roll - rocket + accessory + sister), 0, 100);
  return { low, high, roll, rocket, accessory, sister, position, fastest, manual: fullHas(cfg.initPositions?.[i]),
    profession: member.profession, chargeShorten: member.sisterFirstChargeShortenPct || 0 };
}

export function fullOpeningInfo(dbIndex, source) {
  const { state, plan } = fullBattleState(source);
  const members = buildLoopMembers(dbIndex, plan.team, plan.exLoop, evaluateDamage(dbIndex, state));
  return members.map((m, i) => fullRollRange(m, plan, i));
}

// All board values are public inputs. Weight applies before spread. The
// advantage adjustment belongs to the attacker and charged status to the target.
export function fullKnockback(base, weight, advantage = 0, targets = 1, charged = false) {
  const motion = Math.floor(Math.fround(30 / Math.max(1, weight)) * (base * (charged ? 2 : 1) + 2 * advantage));
  return Math.max(0, Math.ceil(motion * ([1, 0.7, 0.5, 0.3, 0.2][targets - 1] ?? 1)));
}

function fullRumbleRetreat(base, winners, losers) {
  return Math.max(1, Math.floor(base * (1 + Math.max(0, winners - losers) / 4)));
}

// The receiving side gets 15 base EX per normal hit (+5 for DEF). The DEF
// enchant is a flat bonus after the EX stat multiplier, also on a lost clash.
function fullBattleGain(f, actors, kind) {
  const before = f.ex;
  const gain = fullSum(actors.map(i => {
    const m = f.members[i];
    const defender = m.profession === 'ディフェンス';
    const flat = kind === 'win' ? (m.overEnchantType === '乱斗EX' ? m.overEnchantVal : 0)
      : defender && m.overEnchantType === '受击EX' ? m.overEnchantVal : 0;
    const up = kind === 'hit' ? Math.fround(1 + Math.fround((f.hitExUp(i) - 50) / 150)) : 1;
    const base = kind === 'hit' && defender ? 20 : 15;
    const amount = Math.ceil(Math.fround(base * up)) + flat;
    return m.withered && kind === 'hit' ? Math.floor(amount * .6) : amount;
  }));
  f.ex += kind !== 'hit' && f.members[actors[0]].withered ? Math.floor(gain * .6) : gain;
  return { exBefore: before, exGain: f.ex - before };
}

function fullDamageTrack(plan) {
  const b = plan.battle;
  const total = fullInt(b.totalHp, 90000000, 1, 1e15);
  const start = fullInt(b.remainingHp, total, 0, total);
  const gates = (b.gates || []).slice(0, 2).map(g => ({
    hp: fullInt(g.hp, Math.floor(total * fullNum(g.pct, 50, 0, 100) / 100)),
    shield: fullInt(g.shield, 0, 0, 1e9), window: fullInt(g.window, 10, 1, 100),
  })).filter(g => g.shield > 0 && g.hp > 0 && g.hp <= start).sort((a, z) => z.hp - a.hp);
  const s = {
    totalHp: total, startHp: start, remainingHp: start, enterCt: null, breakCt: null, killCt: null, overkill: 0,
    entries: [], breaks: [], expired: [], maxDamage: 0, theory: 0, actual: 0, openingTheory: 0,
    firstGateHp: gates[0]?.hp ?? null, watchStep: gates.length && fullInt(b.watch?.step, 0) || null,
    actionCount: 0, maxRush: 0, unisonMembers: 0, rumbleWins: 0, rumbleLosses: 0, taken: 0,
    shield: 0, stunUntil: -1, shortfalls: 0, failed: false, score: null,
  };
  let until = -1;
  const enter = ct => {
    const gate = gates.shift();
    s.entries.push(ct);
    s.enterCt ??= ct;
    s.shield = gate.shield;
    until = ct + gate.window;
    s.stunUntil = -1;
  };
  if (gates[0]?.hp === start) enter(0);
  if (start === 0) s.killCt = 0;
  const advance = ct => {
    if (s.shield && ct > until) {
      s.expired.push(until);
      s.shield = 0;
    }
  };
  const apply = (ct, theory, credited, cut) => {
    const hpBefore = s.remainingHp;
    const shieldBefore = s.shield;
    const r = { hpBefore, shieldBefore, theory, actual: 0, cut: 0, unisonBreak: false,
      phase: s.shield ? 'shield' : ct <= s.stunUntil ? 'stun' : 'open' };
    s.theory += theory;
    if (s.shield) {
      if (cut && ct > s.entries.at(-1)) {
        r.cut = cut.totalCut;
        r.perChar = cut.perChar;
        r.unisonCut = cut.unisonCut;
        s.shield = Math.max(0, s.shield - r.cut);
        if (!s.shield) {
          r.broke = true;
          r.unisonBreak = shieldBefore > r.cut - cut.unisonCut;
          s.breaks.push(ct);
          s.breakCt ??= ct;
          s.stunUntil = ct + fullInt(b.stunCt, 9, 1, 100);
        }
      }
    } else if (credited > 0 && hpBefore > 0) {
      const floor = gates[0]?.hp || 0;
      r.actual = Math.min(hpBefore - floor, credited);
      s.remainingHp -= r.actual;
      s.actual += r.actual;
      s.maxDamage = Math.max(s.maxDamage, credited);
      if (s.remainingHp === 0) {
        s.killCt = ct;
        s.overkill = credited - r.actual;
        r.killed = true;
      } else if (s.remainingHp === floor) {
        if (s.enterCt == null) s.firstOverflow = credited - r.actual;
        enter(ct);
        r.entered = true;
      }
    }
    return { ...r, hpAfter: s.remainingHp, shieldAfter: s.shield, until, nextHp: gates[0]?.hp ?? 0,
      cumulative: s.actual, projected: start - hpBefore + (shieldBefore ? 0 : credited) };
  };
  return { summary: s, apply, advance };
}

function fullScore(summary, plan, hpSum, hpPct, ct) {
  const { battle: b, score } = plan;
  const args = {
    round: plan.raid.round, challenges: fullInt(score.challenges, 1, 1, 999),
    clearSec: fullInt(b.clearSec, Math.max(1, Math.round(ct * fullNum(b.secondsPerCt, 1, 0.01, 100))), 1, 99999),
    maxRush: summary.maxRush, rocketStart: plan.exLoop.timeline.rocketStart === 'PERFECT' ? 1 : 0,
    unisonMembers: summary.unisonMembers, rumbleWins: summary.rumbleWins, breakCount: summary.breaks.length,
    actionCount: summary.actionCount, overheal: hpPct >= 300 ? 1 : 0,
    overkillOverride: summary.overkill, maxDmgOverride: summary.maxDamage,
  };
  const scoreResult = evaluateRaidScore({ totals: { partyHpSum: hpSum, grandTotalExp: summary.maxDamage } }, args);
  return { ...scoreResult, args };
}

// Enemy movement, interruptions and encounter bookkeeping. The native loop
// owns the party state and invokes these hooks before/after each ally order.
export function simulateFullBattle(dbIndex, source, options = {}) {
  const { plan, state } = fullBattleState(source);
  const { battle: b, exLoop: { timeline: cfg }, raid, damage } = plan;
  const base = evaluateDamage(dbIndex, state);
  const partyMax = Math.max(1, base.totals.partyHpSum);
  const track = fullDamageTrack(plan);
  const s = track.summary;
  const rows = [], warnings = [], opening = Array.isArray(b.opening) ? b.opening : [];
  const enemies = Array.from({ length: raid.enemies }, (_, i) => {
    const e = b.enemies?.[i] || {};
    return {
      pos: fullInt(e.pos, 20, 0, 100), ct: fullInt(e.ct, 15, 1, 100), down: fullInt(e.down, 0, 0, 100),
      weight: fullInt(e.weight, 80, 1, 999), atk: fullInt(e.atk, 500, 0, 1e9), loseCt: fullInt(e.loseCt, 4, 1, 100),
    };
  });
  const events = (Array.isArray(b.events) ? b.events : []).filter(e => e && fullHas(e.ct))
    .map(e => ({ ...e, ct: fullInt(e.ct, 0, 0, 9999) })).sort((a, z) => a.ct - z.ct);
  const allyDown = fullFive(() => 0);
  const inputs = { initial: [], handoff: null };
  const maxCt = fullInt(b.maxCt, 180, 1, 999);
  const maxSteps = Math.min(100, opening.length + fullInt(cfg.steps, 16, 1, 80));
  const advantage = i => damage.slots[i].element === '有利' ? 1 : damage.slots[i].element === '不利' ? -1 : 0;
  const allyWeight = i => fullInt(b.weights?.[i], base.partyMeta.slots[i]?.card?.stats?.weight || 30, 1, 999);
  const forcedStun = ct => ct <= s.stunUntil;
  const enemyActive = step => b.enemyMode !== 'manual' && (b.enemyMode !== 'opening' || step <= opening.length + 1);
  const allyHp = f => Math.max(0, Math.round(partyMax * f.hpPct / 100));
  const activeEnemies = () => enemies.flatMap((e, i) => e.pos > 0 || e.down > 0 ? [] : [i]);
  const takeSnapshot = f => ({
    ct: f.ct, positions: [...f.positions], enemyPositions: enemies.map(e => e.pos),
    enemyDown: enemies.map(e => e.down), allyDown: [...allyDown],
    exAfter: f.ex, rushAfter: f.rush, partyHp: allyHp(f), partyHpPct: f.hpPct,
    sisterGauges: [...f.sisterGauges], sisterMax: [...f.sisterMaxGauges], states: f.states(),
    inkZone: f.ink(), flameZone: f.flame(), charge: [...f.chargeUses],
  });
  let inOpening = opening.length > 0, eventCount = 0;
  const record = (f, kind, detail = {}, theory = 0, cut = null) => {
    const pending = inOpening && b.openingMode !== 'actual';
    if (inOpening) s.openingTheory += theory;
    const credited = detail.damageOverride ?? (pending ? 0 : theory);
    const hit = track.apply(f.ct, theory, credited, cut);
    if (hit.broke) for (const e of enemies) e.down = Math.max(e.down, s.stunUntil - f.ct);
    s.maxRush = Math.max(s.maxRush, f.rush);
    s.failed = f.hpPct <= 0;
    const row = { ...takeSnapshot(f), kind, actions: [], opening: inOpening, ...detail, ...hit };
    rows.push(row);
    return row;
  };
  const applyInput = (f, ev) => {
    if (fullHas(ev.ex)) f.ex = Number(ev.ex);
    if (fullHas(ev.rush)) f.rush = fullInt(ev.rush, 0);
    if (fullHas(ev.hpPct)) f.hpPct = Number(ev.hpPct);
    for (const i of f.validIndices) {
      if (fullHas(ev.positions?.[i])) {
        f.positions[i] = fullInt(ev.positions[i], 0, 0, 100);
        f.unisonWaiting.delete(i);
      }
    }
    enemies.forEach((e, i) => {
      if (fullHas(ev.enemyPositions?.[i])) e.pos = fullInt(ev.enemyPositions[i], 0, 0, 100);
    });
    f.sisterGauges.forEach((pts, i) => {
      f.sisterGauges[i] = fullNum(ev.sisterGauges?.[i], pts, 0, f.sisterMaxGauges[i]);
    });
  };
  const receive = (f, amount) => {
    const prev = allyHp(f);
    f.hpPct = Math.max(0, prev - amount) * 100 / partyMax;
    if (amount > 0) f.rush = 0;
    s.taken += Math.min(prev, amount);
  };
  const hitAllies = (f, opponents, ev) => {
    const front = f.validIndices.reduce((best, i) => f.positions[i] < f.positions[best] ? i : best);
    const target = f.validIndices.includes(ev?.slot) ? ev.slot : front;
    const count = opponents.length;
    const power = fullSum(opponents.map(i => enemies[i].atk));
    const loss = fullInt(ev?.taken, Math.ceil(power * (1 - advantage(target) / 2) * 1.005));
    const push = fullInt(ev?.push, count * fullKnockback(5, allyWeight(target), -advantage(target), 1, f.charged[target]), 0, 100);
    const rushBefore = f.rush;
    f.positions[target] = Math.min(100, f.positions[target] + push);
    if (push) f.unisonWaiting.delete(target);
    receive(f, loss);
    const ex = fullBattleGain(f, opponents.map(() => target), 'hit');
    opponents.forEach(i => { enemies[i].pos = enemies[i].ct; });
    record(f, 'hit', { opponents, target, push, taken: loss, rushBefore, ...ex, edited: Boolean(ev) });
  };
  const clash = (f, actors, opponents, ev) => {
    const ap = fullSum(actors.map(i => base.charResults[i].baseAtk));
    const ep = fullSum(opponents.map(i => enemies[i].atk));
    const outcome = ev?.winner || b.rumble;
    const won = outcome === 'win' || (outcome !== 'loss' && ap >= ep);
    const winners = won ? actors : opponents;
    const losers = won ? opponents : actors;
    const prevLosses = won ? s.rumbleWins++ : s.rumbleLosses++;
    const down = Math.max(1, 5 - Math.floor(prevLosses / 2));
    const power = won ? ap : ep;
    const rushBefore = f.rush;
    const rate = [1, 1.1, 1.2, 1.3, 1.5][winners.length - 1];
    const spread = [1, .5, .33, .24, .18][losers.length - 1];
    const estimated = Math.ceil(power * rate * spread * losers.length * 1.005 *
      (1 + (won ? 1 : -1) * advantage(actors[0]) / 2) * (won ? calcRushPercent(f.rush) / 100 : 1));
    const ex = fullBattleGain(f, actors, won ? 'win' : 'loss');
    s.actionCount += actors.length;
    for (const i of actors) {
      f.unisonWaiting.delete(i);
      const retreat = fullInt(ev?.retreat, won ? 3 : fullRumbleRetreat(5, opponents.length, actors.length), 1, 100);
      f.positions[i] = retreat;
      if (!won) allyDown[i] = down;
    }
    for (const i of opponents) {
      const e = enemies[i];
      e.pos = won ? fullRumbleRetreat(e.loseCt, actors.length, opponents.length) : 3;
      if (won) {
        e.down = down;
        e.openingDown = inOpening;
      }
    }
    if (won) f.rush++;
    else receive(f, fullInt(ev?.taken, estimated));
    record(f, 'rumble', { won, actors, opponents, allyPower: ap, enemyPower: ep, rushBefore, ...ex,
      taken: won ? 0 : fullInt(ev?.taken, estimated), edited: Boolean(ev) }, won ? fullInt(ev?.damage, estimated) : 0);
  };
  const pushEnemies = (st, order) => {
    const attacks = st.actions.filter(fullAttack);
    const offsets = enemies.map(() => 0);
    for (const a of attacks) {
      const target = a.targetEnemy - 1;
      const adv = advantage(a.slotIdx);
      if (enemies[target]) offsets[target] += fullKnockback(5, enemies[target].weight, adv);
      const sk = dbIndex.skillByKey.get(`${a.char}|${a.face}|${a.executed}`);
      if (!sk) continue;
      const kb = sk.fullText?.match(/(\d+)(?:～\d+)?(?:の)?ノックバック/);
      if (kb) enemies.forEach((e, i) => {
        if (calcHitMask(sk.range, a.targetEnemy, enemies.length, i + 1)) offsets[i] += fullKnockback(Number(kb[1]), e.weight, adv);
      });
    }
    if (attacks.length > 1) enemies.forEach((e, i) => {
      offsets[i] += fullKnockback(attacks.length, e.weight, advantage(st.leaderIdx), enemies.length);
    });
    enemies.forEach((e, i) => {
      offsets[i] = fullInt(order.push?.[i], offsets[i], 0, 100);
      e.pos = Math.min(100, e.pos + offsets[i]);
    });
    return offsets;
  };

  const controller = {
    maxSteps,
    get ended() { return s.failed || s.killCt != null || eventCount > 4096; },
    blocked: i => allyDown[i] > 0,
    start(f) {
      inputs.initial = f.members.map((m, i) => fullRollRange(m, plan, i, options.rolls?.[i]));
      for (const i of f.validIndices) f.positions[i] = inputs.initial[i].position;
      f.hpPct = fullNum(b.startHpPct, f.hpPct, 0, 300);
      if (b.initial) applyInput(f, b.initial);
      record(f, 'start');
    },
    nextDelta(f, arrival) {
      if (this.ended || f.ct >= maxCt) return -1;
      const step = f.steps.length + 1;
      let delta = Math.min(arrival, maxCt - f.ct, (events[0]?.ct ?? Infinity) - f.ct, s.shield ? 1 : Infinity);
      for (const timer of allyDown) if (timer) delta = Math.min(delta, timer);
      if (enemyActive(step)) for (const e of enemies) delta = Math.min(delta, e.down + e.pos);
      return Math.max(0, delta);
    },
    arrive(f, dt, step) {
      if (++eventCount > 4096) return false;
      for (const e of enemies) {
        e.pos = Math.max(0, e.pos - Math.max(0, dt - e.down));
        e.down = Math.max(0, e.down - dt);
      }
      for (const i of f.validIndices) allyDown[i] = Math.max(0, allyDown[i] - dt);
      const shieldTick = s.shield > 0;
      track.advance(f.ct);
      let override;
      while (events.length && events[0].ct <= f.ct) {
        const ev = events.shift();
        if (ev.kind === 'hit') {
          hitAllies(f, [fullInt(ev.enemy, 0, 0, enemies.length - 1)], ev);
        } else if (ev.kind === 'rumble') {
          override = ev;
        } else {
          applyInput(f, ev);
          record(f, 'calibrate', { edited: true, damageOverride: fullInt(ev.damage, 0) });
        }
        if (this.ended) return false;
      }
      const fresh = f.validIndices.filter(i => f.positions[i] === 0 && !allyDown[i] && !f.unisonWaiting.has(i));
      const ready = fresh.length ? f.validIndices.filter(i => f.positions[i] === 0 && !allyDown[i]) : [];
      const foes = enemyActive(step) ? activeEnemies() : [];
      if (override) {
        const wanted = fullInt(override.enemy, 0, 0, enemies.length - 1);
        if (!ready.length) warnings.push(`CT${f.ct} 无我方到线，未应用拼刀覆盖。`);
        else if (!foes.length) foes.push(wanted);
        else if (fullHas(override.enemy) && !foes.includes(wanted)) {
          warnings.push(`CT${f.ct} 指定敌${wanted + 1}未到线，按自然到线的${foes.map(i => `敌${i+1}`).join('、')}拼刀，仍采用指定胜负。`);
        }
      }
      if (foes.length) {
        if (ready.length) clash(f, ready, foes, override);
        else hitAllies(f, foes);
        return false;
      }
      if (!ready.length) {
        if (rows.at(-1)?.ct !== f.ct && (shieldTick || f.ct === maxCt)) {
          record(f, shieldTick ? 'tick' : 'limit', { expired: shieldTick && !s.shield });
        }
        return false;
      }
      if (inOpening && step > opening.length) {
        inOpening = false;
        inputs.handoff = { ...takeSnapshot(f), previous: rows.at(-1).ct };
        if (b.openingMode === 'observed') {
          record(f, 'calibrate', { edited: true, damageOverride: fullInt(b.openingDamage, 0) });
        }
      }
      return !this.ended;
    },
    order(f, step) {
      const raw = inOpening ? opening[step - 1] : cfg.stepOverrides?.[step - opening.length];
      const order = { ...raw, actions: { ...raw?.actions }, normalRush: {}, crit: {} };
      // Legacy split-run scoring started the main axis with no stunned lanes.
      // Ignore only the leftover opening debuff, never its motion or a shield break.
      const split = !inOpening && b.openingMode === 'zero' && b.openingStun === 'reference';
      const stuns = enemies.map(e => forcedStun(f.ct) || (e.down > 0 && !(split && e.openingDown)));
      order.stunnedEnemies = fullInt(raw?.stunnedEnemies, stuns.filter(Boolean).length, 0, enemies.length);
      order.stunLanes = stuns;
      damage.enemyNotes = fullFive(i => enemies[i]?.pos ?? '');
      base.enemyNotes = damage.enemyNotes;
      for (const i of f.validIndices) {
        if (raw?.all && !order.actions[i]) order.actions[i] = raw.all;
        const m = f.members[i];
        const proc = fullNum(m.enchantNormalRushProb, 0, 0, 100);
        const slot = damage.slots[i];
        const critRate = fullNum(b.critRates?.[i], base.partyMeta.slots[i]?.card?.stats?.crit || 0, 0, 100);
        const random = !inOpening && f.positions[i] === 0 && options.random;
        order.normalRush[i] = random && options.randomRush && proc > 0
          ? random() * 100 < proc : raw?.normalRush?.[i] ?? (!inOpening && m.enchantNormalRush);
        order.crit[i] = random && options.randomCrit
          ? random() * 100 < critRate : raw?.crit?.[i] ?? (!inOpening && source.damage.slots[i].crit === '是');
        slot.crit = order.crit[i] ? '是' : '否';
        slot.stun = stuns[Number(String(order.target || damage.target).slice(-1)) - 1] ? '是' : '否';
      }
      return order;
    },
    finish(f, st, order) {
      const step = st.step - opening.length;
      const attacking = st.actions.filter(fullAttack);
      const kind = st.isWaitStep ? 'wait' : !attacking.length ? 'charge' : 'attack';
      const info = { step, axisStep: st.step, leaderIdx: st.leaderIdx, actions: st.actions,
        targetEnemy: st.targetEnemy, exBefore: st.exBefore, rushBefore: st.rushBefore,
        stunned: forcedStun(f.ct), stunLanes: order.stunLanes, sisterEvents: st.sisterEvents,
        posBefore: st.posBefore, enemyBefore: enemies.map(e => e.pos), notices: [] };
      if (order.leader != null && !st.arrived.includes(Number(order.leader))) {
        info.notices.push('指定领队未到线，改用首位。');
        s.shortfalls++;
      }
      const original = inOpening ? opening[st.step - 1] : cfg.stepOverrides?.[step];
      for (const [i, action] of Object.entries(original?.actions || {})) {
        if (action && !st.arrived.includes(+i)) {
          info.notices.push(`槽${+i + 1}未到线，无法施放 ${action}。`);
          s.shortfalls++;
        }
      }
      const failed = st.actions.filter(a => a.failReason || a.exShortfallBlocked);
      s.shortfalls += failed.length;
      for (const a of failed) info.notices.push(`${a.char} ${a.failReason || 'EX 不足'}`);
      for (const a of st.actions) {
        if (a.isManualReturnCt && (a.returnCt < a.returnCtMin || a.returnCt > a.returnCtMax)) {
          info.notices.push(`${a.char} 回条 ${a.returnCt} 超出 ${a.returnCtMin}～${a.returnCtMax}。`);
        }
      }
      let theory = 0, cut = null;
      if (kind !== 'wait') s.actionCount += st.actions.filter(a => a.executed !== 'Unison').length;
      if (attacking.length) {
        s.unisonMembers = Math.max(s.unisonMembers, attacking.length > 1 ? attacking.length : 0);
        st.stunLanes = [...order.stunLanes];
        st.enemyNotes = [...damage.enemyNotes];
        if (!options.openingOnly) {
          const result = evaluateTimelineDamage(dbIndex, state, f, st.step, { includeStepSummaries: false });
          theory = result.totals.grandTotalExp;
          info.parts = result.charResults.map(x => ({ normal: x.normalExp, skill: x.skillExp, crit: x.critPct,
            multiplier: x.skillTotalRate, atk: x.effAtk, stun: x.stunPct, lanes: x.perEnemy }));
          info.unison = result.totals.unisonExp;
          info.unisonLanes = result.unison.enemies;
        }
        if (s.shield) cut = evaluateTimelineRaidCut(dbIndex, base, raid, f.members, st);
        info.push = pushEnemies(st, order);
      }
      if (fullHas(order.damageOverride)) info.damageOverride = fullInt(order.damageOverride, 0);
      const row = record(f, kind, info, theory, cut);
      if (info.notices.length) warnings.push(...info.notices.map(msg => `CT${f.ct} ${msg}`));
      if (step === s.watchStep) {
        s.margin = s.enterCt == null ? row.hpAfter - s.firstGateHp : 0 - (s.firstOverflow || 0);
        s.watchCt = f.ct;
        if (s.enterCt != null) warnings.push(`CT${f.ct} 控血检查时已进盾。`);
        else if (s.margin <= fullInt(b.watch.margin, 0)) warnings.push(`CT${f.ct} 距进盾仅余 ${s.margin.toLocaleString('en-US')} HP。`);
      }
    },
  };
  const timeline = simulateTimeline(dbIndex, plan.team, plan.exLoop, base, raid, controller);
  const end = rows.at(-1);
  if (!end) warnings.push('请先编入角色。');
  if (eventCount > 4096) warnings.push('到线事件重复，请检查初动或等待设置。');
  if (s.expired.length) warnings.push(`护盾未按时击破（CT ${s.expired.join(' / ')}），到期移除且不触发全晕。`);
  if (s.failed) warnings.push('我方 HP 已耗尽。');
  s.missedWatch = s.watchStep != null && s.watchCt == null;
  s.early = s.watchStep != null && s.enterCt != null && (s.missedWatch || s.enterCt <= s.watchCt);
  if (s.missedWatch && end) warnings.push(`${s.early ? '已进盾，' : ''}推演结束前未到控血检查步 #${s.watchStep}。`);
  s.lastCt = end?.ct ?? 0;
  s.partyHp = end?.partyHp ?? 0;
  s.partyMax = partyMax;
  s.details = fullScore(s, plan, partyMax, end?.partyHpPct ?? 0, s.lastCt);
  if (!s.failed && s.killCt != null && s.killCt > 0) s.score = s.details.total;
  return { rows, summary: s, timeline, warnings, ...inputs };
}

// Screen initial draws only. The resulting orders are then replayed by the
// same full engine as hand-entered orders, including any intervening enemy.
export function filterFullOpenings(dbIndex, plan, overrides = {}) {
  const opening = fullOpeningInfo(dbIndex, plan);
  const filter = { ...plan.battle.filter, ...overrides };
  const valid = opening.flatMap((m, i) => m ? [i] : []);
  const group = valid.filter(i => filter.chargeSlots?.includes(i));
  const others = valid.filter(i => !group.includes(i));
  const charge = fullInt(filter.chargeCt, 3, 0, 100);
  const meet = fullInt(filter.meetCt, 10, 0, 100);
  const chargeDelay = calcChargeReturnCt(group.map(i => opening[i].profession));
  const chargeArrival = group.map(i => charge + Math.max(1,
    Math.floor(chargeDelay * Math.max(0, 1 - opening[i].chargeShorten / 100) + 1e-9)));
  const widths = opening.map(m => !m || m.fastest || m.manual ? 1 : m.high - m.low + 1);
  const total = valid.length ? widths.reduce((size, width) => size * width, 1) : 0;
  const matches = [];
  const info = { total, matches, chargeArrival, rate: 0, count: 0 };
  if (!Number.isSafeInteger(total) || total > 100000) {
    return { ...info, error: '初抽组合超过 100,000 种，请缩小 CT 范围或固定部分起点后再筛选。' };
  }
  if (!total || group.length && (charge >= meet || Math.min(...chargeArrival) < meet)) return info;
  const pool = opening.map((m, i) => !m ? [''] : m.fastest || m.manual ? [m.roll]
    : Array.from({ length: widths[i] }, (_, j) => m.low + j));
  const rolls = fullFive(() => ''), positions = fullFive(() => null);
  const collect = i => {
    if (i < pool.length) {
      const m = opening[i];
      for (const value of pool[i]) {
        rolls[i] = value;
        if (m) {
          const p = m.manual ? m.position : Math.max(0, value - m.rocket + m.accessory + m.sister);
          if (group.includes(i) ? p > charge : p > meet || (group.length && p <= charge)) continue;
          positions[i] = p;
        }
        collect(i + 1);
      }
      return;
    }
    if (group.length && !group.some(j => positions[j] === charge)) return;
    if (!others.some(j => positions[j] === meet) && !chargeArrival.includes(meet)) return;
    const early = valid.filter(j => positions[j] < (group.includes(j) ? charge : meet));
    const waits = [...new Set(early.map(j => positions[j]))].sort((x, y) => x - y);
    matches.push({ rolls: [...rolls], positions: [...positions], waits, chargeCt: group.length ? charge : null });
  };
  collect(0);
  info.count = matches.length;
  info.rate = matches.length / total;
  return info;
}

export function applyFullOpening(plan, match) {
  const orders = plan.battle.opening;
  // Replace the warm-up commands only. Preserve the attack and its edited
  // return rolls, as well as all main-axis actions and all CT events.
  let cursor = 0;
  while (orders[cursor]?.all === 'Unison') cursor++;
  const previous = orders[cursor]?.all === '蓄力' ? orders[cursor++] : null;
  while (orders[cursor]?.all === 'Unison') cursor++;
  const prep = match.waits.map(ct => ({ ct, order: { all: 'Unison' } }));
  if (match.chargeCt != null) prep.push({ ct: match.chargeCt, order: previous || { all: '蓄力' } });
  prep.sort((a, b) => a.ct - b.ct);
  plan.battle.opening = [...prep.map(x => x.order), ...orders.slice(cursor)];
  plan.battle.rolls = [...match.rolls];
}

export function compareFullPlans(dbIndex, plans) {
  return plans.map(p => {
    const { summary, warnings } = simulateFullBattle(dbIndex, p);
    return { name: p.name, summary, warnings };
  });
}

// One deterministic stream per batch, independent of UI redraws. The async UI
// can run short chunks and discard an unfinished batch on a plan change.
export function createFullSampler(dbIndex, source, options = {}) {
  const plan = fullCopy(source);
  const b = { ...plan.battle, ...options };
  const samples = fullInt(b.samples, 50, 1, 1000);
  let seed = fullInt(b.seed, 42, 0, 0xffffffff);
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const result = { samples, seed, tested: 0, successes: 0, clears: 0, early: 0, breaks: 0, failures: 0,
    rate: 0, meanScore: null, minScore: null, maxScore: null };
  let scoreSum = 0;
  const advance = (count = 1) => {
    const limit = Math.min(samples, result.tested + Math.max(1, Math.floor(count)));
    while (result.tested < limit) {
      const { summary: s } = simulateFullBattle(dbIndex, plan, {
        random, randomRush: b.randomRush !== false, randomCrit: !!b.randomCrit,
      });
      const early = s.early;
      const broke = s.breaks.length === s.entries.length && s.entries.length > 0;
      if (early) result.early++;
      if (broke) result.breaks++;
      if (s.shortfalls || s.failed) result.failures++;
      if (s.score != null) {
        result.clears++;
        scoreSum += s.score;
        result.minScore = Math.min(result.minScore ?? Infinity, s.score);
        result.maxScore = Math.max(result.maxScore ?? 0, s.score);
        if (!early && !s.missedWatch && !s.shortfalls && (!s.entries.length || broke) &&
            s.score >= fullInt(b.minScore, 0) && s.killCt <= fullInt(b.killBy, Infinity)) result.successes++;
      }
      result.tested++;
    }
    result.rate = result.successes / result.tested;
    result.meanScore = result.clears ? Math.round(scoreSum / result.clears) : null;
    return { ...result };
  };
  return { samples, advance };
}

export function estimateFullBattle(dbIndex, plan, options = {}) {
  const sampler = createFullSampler(dbIndex, plan, options);
  return sampler.advance(sampler.samples);
}
