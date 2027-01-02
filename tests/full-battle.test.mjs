import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildDbIndex, evaluateDamage } from '../src/engine/damageEngine.js';
import { simulateTimeline } from '../src/engine/exLoopEngine.js';
import {
  applyFullOpening, compareFullPlans, createFullPlan, createFullSampler, createR2Plan,
  estimateFullBattle, filterFullOpenings, fullKnockback, fullOpeningInfo, simulateFullBattle,
} from '../src/engine/fullBattle.js';
import {
  createDefaultState, exportBackupJson, importBackupJson, normalizeFullBattle,
  resetActiveTeamWorkspace, switchActiveTeam,
} from '../src/state.js';
import { renderAxisModeSwitch, renderFullBattlePage } from '../src/ui/fullBattleView.js';

const db = buildDbIndex(JSON.parse(fs.readFileSync(new URL('../data/database.json', import.meta.url), 'utf8')));
const plan = (pair = 'pr', mode = 'zero') => {
  const p = createR2Plan(db, pair);
  p.battle.openingMode = mode;
  return p;
};
const run = (p, options) => simulateFullBattle(db,p,options);
const at = (result, ct, kind = '') => result.rows.find(r => r.ct === ct && (!kind || r.kind === kind));
const fixed = p => estimateFullBattle(db,p,{ samples: 1, randomCrit: false, randomRush: false });
const restore = state => importBackupJson(exportBackupJson(state),createDefaultState()).state;
function shortPlan() {
  const p = plan('tr', 'actual');
  Object.assign(p.battle, { opening: [], gates: [], events: [], enemyMode: 'manual', watch: { step: '' } });
  Object.assign(p.exLoop.timeline, { initPositions: [3,12,12,12,12], initExOverride: 0, initRush: 20, steps: 2, stepOverrides: {} });
  return p;
}

test('完整模式：旧档仍打开快捷，完整方案复制输入、维护分队、不嵌入工作区', () => {
  const state = createDefaultState();
  delete state.fullBattle;
  for (const t of state.teams) delete t.workspace.fullBattle;
  const old = importBackupJson(JSON.stringify({ format: 'kurusta-web-v3', state }),createDefaultState()).state;
  assert.deepEqual(old.fullBattle,{ mode:'quick', active:0, plans:[] });
  const quick = structuredClone([old.damage,old.exLoop,old.raid,old.score,old.teams[0].members]);
  old.fullBattle = { mode:'full', active:0, plans:[createFullPlan(old),plan()] };
  const q = old.fullBattle.plans[0];
  q.team.members[0].atk = 987654;
  q.damage.target = '敌1';
  q.exLoop.timeline.steps = 77;
  q.raid.enemies = 1;
  q.score.challenges = 98;
  assert.deepEqual([old.damage,old.exLoop,old.raid,old.score,old.teams[0].members],quick);
  switchActiveTeam(old,1,db);
  assert.equal(old.fullBattle.mode,'quick');
  old.fullBattle = { mode:'full', active:0, plans:[plan('pt')] };
  switchActiveTeam(old,0,db);
  assert.equal(old.fullBattle.plans[0].team.members[0].atk,987654);
  assert.equal(old.fullBattle.plans[1].team.sister2,'リィベル【中華】');
  assert.ok(old.fullBattle.plans.every(p => !('workspace' in p.team)));
  resetActiveTeamWorkspace(old);
  assert.equal(old.fullBattle.plans.length,2);
  let x = restore(old);
  const size = exportBackupJson(x).length;
  for (let n = 0; n < 4; n++) x = restore(x);
  assert.equal(exportBackupJson(x).length,size);
  assert.equal(run(x.fullBattle.plans[1]).summary.score,3472454);
});

test('完整模式：自动面板、标准装备和手填 false 在备份往返后保留', () => {
  for (const [auto,legacy,expected] of [
    [true,false,[2625,1869,4162,4583,5991]],
    [true,true,[2804,1976,4162,4583,5991]],
    [false,false,[10000,10100,10200,10300,10400]],
  ]) {
    const st = createDefaultState();
    Object.assign(st.teams[0],plan().team,{ autoBaseStats:auto, useStandardEquip:auto });
    if (legacy) st.teams[0].members.slice(0,2).forEach((m,i) => {
      m.normalEnchants[i] = { type:'ATK',val:14 };
      m.normalEnchants[2] = { type:'无',val:0 };
    });
    st.teams[0].members.forEach((m,i) => Object.assign(m,{ atk:10000 + i * 100,hp:33000+i }));
    const p = createFullPlan(st);
    const stats = s => evaluateDamage(db,s).charResults.map(x => x.baseAtk);
    const before = stats(st);
    assert.deepEqual(before,expected);
    st.fullBattle = { mode:'full',active:0,plans:[p] };
    const q = restore(st).fullBattle.plans[0];
    assert.equal(q.team.autoBaseStats,auto);
    assert.equal(q.team.useStandardEquip,auto);
    assert.deepEqual(stats({ ...st,teams:[q.team] }),before);
  }
});

test('完整模式：导入损坏方案跳过，保留原快捷轴和其他可用方案', () => {
  const p = plan();
  const bad = [
    q => q.exLoop.members = [], q => q.damage.slots = [], q => q.battle.gates = [null],
    q => q.battle.enemies[2] = null, q => q.battle.opening[0] = null, q => q.exLoop.timeline.stepOverrides[1].actions = 5,
    q => q.battle.events = [null], q => q.battle.rolls = {},
  ].map(mod => { const q = structuredClone(p); mod(q); return q; });
  const st = createDefaultState();
  st.exLoop.timeline.steps = 38;
  st.fullBattle = { mode:'full',active:0,plans:bad };
  const after = restore(st);
  assert.deepEqual(after.fullBattle,{ mode:'quick',active:0,plans:[] });
  assert.equal(after.exLoop.timeline.steps,38);
  assert.deepEqual(normalizeFullBattle({ mode:'full',active:bad.length,plans:[...bad,p] }).plans,[p]);
});

test('Perfect 初抽叠一次专饰；完整允许 CT0，快捷不改变最低 1 CT 规则', () => {
  const p = plan();
  p.battle.rolls = [12,17,14,13,20];
  for (const [rocketStart,cut] of Object.entries({ PERFECT:10, GOOD:6, OK:3, NONE:0 })) {
    p.exLoop.timeline.rocketStart = rocketStart;
    const init = fullOpeningInfo(db,p);
    assert.deepEqual(init.map(x => x.position),p.battle.rolls.map((r,i) => Math.max(0,r-cut-(i===1?7:0))));
  }
  p.exLoop.timeline.rocketStart = 'PERFECT';
  assert.equal(at(run(p),0,'charge').actions[0].slotIdx,1);
  p.exLoop.timeline.ctMode = 'min';
  const st = createDefaultState();
  st.teams[0] = p.team;
  st.exLoop = p.exLoop;
  const tl = simulateTimeline(db,p.team,p.exLoop,evaluateDamage(db,st),p.raid);
  assert.equal(tl.steps[0].totalCt,1);
  p.exLoop.timeline.initPositions[1] = 7;
  assert.equal(fullOpeningInfo(db,p)[1].position,7);
});

test('初动筛选：1875 种初抽中的 90 种可行，20 种需在 CT0 等待，逐组按原引擎走到主轴', () => {
  const p = plan();
  const result = filterFullOpenings(db,p);
  assert.deepEqual([result.total,result.count,result.rate],[1875,90,.048]);
  assert.equal(result.matches.filter(m => m.waits.includes(0)).length,20);
  const seen = new Set();
  for (const m of result.matches) {
    assert.equal(Math.max(m.positions[0],m.positions[1],m.positions[3]),3);
    assert.equal(m.positions[4],10);
    const q = structuredClone(p);
    applyFullOpening(q,m);
    q.exLoop.timeline.steps = 1;
    const replay = run(q,{ openingOnly:true });
    assert.deepEqual(replay.rows.filter(r => r.kind === 'wait').map(r => r.ct),m.waits);
    assert.deepEqual(at(replay,3).charge,[1,1,0,1,0]);
    assert.equal(replay.handoff.ct,32);
    assert.deepEqual(replay.handoff.positions,[0,0,2,1,2]);
    assert.deepEqual([replay.handoff.rushAfter,replay.handoff.exAfter],[2,400]);
    seen.add(m.rolls.join());
  }
  assert.equal(seen.size,90);
  assert.equal(run(p).summary.score,3472454);
  assert.equal(filterFullOpenings(db,p,{ chargeCt:0 }).count,0);
  for (const m of p.exLoop.members) Object.assign(m,{ctMinOverride:1,ctMaxOverride:1e14});
  assert.match(filterFullOpenings(db,p).error,/缩小 CT 范围/);
});

test('R2 前后段连续：等待、五合、受击重置、五拼胜与主动技能沿用真实站位和资源', () => {
  const p = plan();
  const copy = structuredClone(p);
  const replay = run(p);
  assert.deepEqual(p,copy);
  assert.deepEqual(replay.initial.map(r => r.position),[3,3,5,3,10]);
  assert.equal(at(replay,5).kind,'wait');
  assert.equal(at(replay,13).actions.length,5);
  assert.deepEqual(at(replay,13).positions,[16,19,18,11,18]);
  assert.deepEqual(at(replay,13).stunLanes,[false,false,true,false,false]);
  assert.deepEqual(at(replay,13).unisonLanes.map(l => l.stunPct),[100,100,200,100,100]);
  const hit = at(replay,28);
  assert.deepEqual([hit.kind,hit.taken,hit.rushBefore,hit.rushAfter,hit.partyHp],['hit',252,9,0,89222]);
  const last = at(replay,31);
  assert.deepEqual([last.rushAfter,last.exAfter,last.positions,last.sisterGauges],[2,400,[1,1,3,2,3],[122,132]]);
  assert.equal(replay.summary.rumbleWins,5);
  assert.equal(replay.handoff.ct,32);
  assert.deepEqual(replay.handoff.sisterGauges,last.sisterGauges);
  assert.equal(at(replay,32).step,1);
  assert.equal(at(replay,32).rushBefore,last.rushAfter);
  assert.equal(at(replay,32).exBefore,last.exAfter);
  assert.equal(replay.rows.filter(r => r.kind === 'attack').length,21);
  assert.ok(replay.rows.some(x => x.sisterEvents?.length));
});

test('R2 三种 Sister 组合按旧参考计算，过杀和十次削盾由每步产生', () => {
  for (const [pair,damage39,tail,score] of [['pr',44176547,604509662411,3472454],['tr',43714872,602747085961,3472207],['pt',41322937,591362835628,3470593]]) {
    const x = run(plan(pair));
    const s = x.summary;
    assert.deepEqual([s.enterCt,s.breakCt,s.killCt,s.score],[40,50,51,score]);
    assert.equal(at(x,39).cumulative,damage39);
    assert.equal(at(x,40).actual,45000000-damage39);
    assert.equal(at(x,40).shieldAfter,8500);
    assert.deepEqual(x.rows.filter(r => r.phase === 'shield').map(r => r.shieldAfter),[7500,6800,5800,5100,4100,3400,2300,1600,500,0]);
    assert.ok(x.rows.filter(r => r.phase === 'shield').every(r => !r.actual));
    assert.equal(at(x,50).unisonBreak,true);
    assert.deepEqual(at(x,51).actions.map(a => a.executed),['EX2+','EX2+','EX2+']);
    assert.deepEqual(at(x,51).stunLanes,Array(5).fill(true));
    assert.equal(at(x,51).theory,tail);
    assert.deepEqual([s.actual,s.remainingHp,s.overkill],[90000000,0,tail-45000000]);
    assert.equal(s.details.args.clearSec,51);
  }
});

test('R2 全程、前段计零、前段校准：沿用拼刀晕和只忽略开局遗留增伤时的结果可区分', () => {
  const p = plan('pr','actual');
  const x = run(p);
  assert.equal(x.summary.openingTheory,669010);
  assert.deepEqual(at(x,32).unisonLanes.map(l => l.stunPct),[100,100,200,100,200]);
  assert.deepEqual([at(x,39).projected,x.summary.enterCt,x.summary.killCt,x.summary.score],[45086115,39,50,2961423]);
  const y = run(plan('tr','actual'));
  assert.deepEqual([y.summary.openingTheory,at(y,39).projected,y.summary.margin,y.summary.enterCt],[534497,44452637,547363,40]);
  const z = run(plan('pr','observed'));
  assert.equal(at(z,39).projected,44547815);
  const q = plan();
  q.battle.openingStun = 'carry';
  assert.equal(at(run(q),39).projected,44417105);
  assert.equal(at(run(plan()),39).projected,44176547);
  assert.deepEqual(x.handoff.positions,y.handoff.positions);
  assert.deepEqual(x.handoff.positions,z.handoff.positions);
});

test('R2 反事实：不同槽的普攻附魔触发会改变进盾、宫春门槛与最终分数', () => {
  const normal = plan(), fast = plan(), missed = plan();
  fast.exLoop.timeline.stepOverrides[5].normalRush[1] = true;
  missed.exLoop.timeline.stepOverrides[13].normalRush[0] = false;
  const a = run(normal), b = run(fast), c = run(missed);
  assert.deepEqual([at(a,39).rushAfter,at(a,39).projected],[49,44176547]);
  assert.deepEqual([at(b,39).rushAfter,at(b,39).projected,b.summary.enterCt,b.summary.margin],[50,45111613,39,-111613]);
  const rush = z => at(z,44).actions.find(o => o.slotIdx === 0).rushAtSkill;
  assert.deepEqual([rush(a),rush(c),c.summary.score],[100,99,3470797]);
  assert.deepEqual(compareFullPlans(db,[normal,fast,missed]).map(r => r.summary.score),[3472454,2961423,3470797]);
  const q = plan();
  q.exLoop.timeline.stepOverrides[20].crit[2] = false;
  const d = run(q);
  assert.ok(at(d,51).parts[2].skill < at(a,51).parts[2].skill);
  assert.deepEqual(at(d,51).actions.map(o => o.critical),[false,true,true]);
  assert.equal(at(d,50).theory,at(a,50).theory);
});

test('完整模式：泳装莎夏的群攻与合击分别读取各路站位及眩晕，覆盖快捷的手填状态', () => {
  const p = shortPlan();
  Object.assign(p.team.members[0],{char:'サーシャ',face:'夏のお姉ちゃん♪'});
  Object.assign(p.exLoop.timeline,{
    initExOverride:400,initPositions:[1,1,15,13,13],steps:1,
    stepOverrides:{1:{leader:0,actions:{0:'EX2'},target:'敌3'}},
  });
  p.battle.enemies.forEach((e,i) => { e.pos = [20,10,11,16,20][i]; e.down = i === 1 ? 3 : 0; });
  p.damage.unison.enemies[1].stun = '否';
  p.damage.unison.enemies[2].stun = '是';
  const r = at(run(p),1);
  assert.deepEqual(r.parts[0].lanes.map(e => e.notes),[19,10,10,15,19]);
  assert.deepEqual(r.parts[0].lanes.map(e => e.skillRate),[450,675,675,450,450]);
  assert.deepEqual(r.parts[0].lanes.map(e => e.stunPct),[100,200,100,100,100]);
  assert.deepEqual(r.unisonLanes.map(l => l.stunPct),[100,200,100,100,100]);
});

test('受击恢复 EX：非 DEF、DEF、DEF 附魔、萎缩与 400 上限', () => {
  const p = shortPlan();
  p.battle.events = [{ ct:1,kind:'hit',slot:0,taken:30,push:0 }];
  const hit = () => at(run(p),1);
  assert.deepEqual([hit().exGain,hit().rushBefore,hit().rushAfter],[36,20,0]);
  Object.assign(p.team.members[0],{char:'ソフィア',face:'氷刃の妖精',enchantType:'无',enchantVal:0});
  assert.equal(hit().exGain,42);
  Object.assign(p.team.members[0],{enchantType:'受击EX',enchantVal:10});
  assert.equal(hit().exGain,52);
  p.exLoop.members[0].withered = true;
  assert.equal(hit().exGain,31);
  p.exLoop.timeline.initExOverride = 399;
  assert.deepEqual([hit().exBefore,hit().exGain,hit().exAfter],[399,1,400]);
  p.battle.events[0].taken = 1e8;
  const failed = run(p);
  assert.equal(failed.summary.failed,true);
  assert.equal(failed.summary.score,null);
  assert.equal(failed.rows.length,2);
});

test('拼刀按参战者统计胜利 EX 与受击 EX，失败清 RUSH、后退并暂停行动', () => {
  const p = shortPlan();
  p.battle.events = [{ct:3,kind:'rumble',enemy:0,winner:'win'}];
  Object.assign(p.team.members[0],{enchantType:'乱斗EX',enchantVal:30});
  const x = run(p);
  assert.deepEqual([at(x,3).exGain,at(x,3).rushAfter,at(x,3).positions[0]],[45,21,3]);
  p.exLoop.timeline.initPositions[1] = 3;
  assert.equal(at(run(p),3).exAfter,60);
  p.battle.events[0].winner = 'loss';
  Object.assign(p.team.members[0],{char:'ソフィア',face:'氷刃の妖精',enchantType:'受击EX',enchantVal:10});
  const loss = run(p);
  const r = at(loss,3);
  assert.deepEqual([r.won,r.rushAfter,r.exAfter,r.positions[0],r.allyDown[0]],[false,0,40,5,5]);
  assert.equal(loss.summary.rumbleLosses,1);
  assert.equal(loss.rows.find(o => o.kind === 'attack').ct,12);
  assert.equal(fullKnockback(5,30,1),7);
  assert.equal(fullKnockback(5,80,1),2);
  assert.equal(fullKnockback(5,30,-1),3);
  assert.equal(fullKnockback(5,30,1,3,true),6);
});

test('拼刀覆盖冲突保留自然敌人并提示，无我方到线时不会无声吞掉事件', () => {
  const p = plan();
  p.battle.events = [{ct:10,kind:'rumble',enemy:0,winner:'win'},{ct:28,kind:'rumble',enemy:3,winner:'win'}];
  const r = run(p);
  assert.deepEqual(at(r,10).opponents,[2]);
  assert.equal(at(r,28).kind,'hit');
  assert.ok(r.warnings.some(msg => /CT10.*敌1.*敌3/.test(msg)));
  assert.ok(r.warnings.some(msg => /CT28.*无我方到线/.test(msg)));
});

test('关卡参数与双盾：门槛截断、盾内只削盾、两次全晕、过杀和实测秒数', () => {
  const p = shortPlan();
  Object.assign(p.battle,{ totalHp:100000,remainingHp:70000,
    gates:[{pct:25,shield:5,window:3},{pct:50,shield:5,window:3}],clearSec:40 });
  Object.assign(p.exLoop.timeline,{ steps:5,initPositions:[1,2,3,4,5],stepOverrides:{
    1:{damageOverride:25000},2:{damageOverride:80000},3:{damageOverride:30000},4:{damageOverride:2},5:{damageOverride:50000},
  } });
  const x = run(p);
  assert.deepEqual(x.summary.entries,[1,3]);
  assert.deepEqual(x.summary.breaks,[2,4]);
  assert.deepEqual(x.rows.map(r => r.actual),[0,20000,0,25000,0,25000]);
  assert.deepEqual(x.rows.map(r => r.hpAfter),[70000,50000,50000,25000,25000,0]);
  assert.equal(at(x,2).unisonBreak,false);
  assert.ok(at(x,3).stunLanes.every(Boolean));
  assert.ok(at(x,5).stunLanes.every(Boolean));
  assert.equal(x.summary.killCt,5);
  assert.equal(x.summary.overkill,25000);
  assert.equal(x.summary.details.args.clearSec,40);
  p.battle.clearSec = '';
  p.battle.secondsPerCt = 1.5;
  const y = run(p);
  assert.equal(y.summary.details.args.clearSec,8);
  assert.notEqual(x.summary.score,y.summary.score);
});

test('无行动的护盾按绝对 CT 计时，到期不送眩晕，超时后仍可击杀但不算成功', () => {
  const p = shortPlan();
  Object.assign(p.battle,{ remainingHp:50000, gates:[{hp:50000,shield:1200,window:2}] });
  p.exLoop.timeline.stepOverrides[1] = { damageOverride:78000 };
  const x = run(p);
  assert.deepEqual(x.rows.map(r => [r.ct,r.kind]),[[0,'start'],[1,'tick'],[2,'tick'],[3,'attack']]);
  assert.deepEqual(x.summary.expired,[2]);
  assert.ok(!at(x,3).stunLanes.some(Boolean));
  assert.equal(x.summary.killCt,3);
  assert.equal(x.summary.overkill,28000);
  const s = fixed(p);
  assert.equal(s.clears,1);
  assert.equal(s.successes,0);
});

test('CT 校准可同时改位置、资源与实扣，手填 0 与后续自动伤害分开，保留出手时的敌位', () => {
  const p = shortPlan();
  p.battle.events = [{ct:1,kind:'calibrate',positions:[0],enemyPositions:[14],hpPct:76,ex:340,rush:85,sisterGauges:[70,101],damage:80000}];
  p.exLoop.timeline.stepOverrides[1] = {damageOverride:0,target:'敌1',returnCt:{0:4},push:{0:5}};
  const x = run(p);
  const c = at(x,1,'calibrate'), a = at(x,1,'attack');
  assert.deepEqual([c.exAfter,c.rushAfter,c.partyHpPct,c.sisterGauges,c.cumulative],[340,85,76,[70,101],80000]);
  assert.equal(a.actions[0].targetNotes,14);
  assert.equal(a.positions[0],4);
  assert.equal(a.enemyPositions[0],19);
  assert.equal(a.actual,0);
  assert.ok(a.theory > 0);
  assert.ok(at(x,5).actual > 0);
  assert.equal(x.timeline.steps[0].enemyNotes[0],14);
  assert.equal(x.timeline.steps[1].enemyNotes[0],15);
  assert.ok(x.warnings.some(v => v.includes('回条 4 超出')));
});

test('控血检查只用第一道有效门槛，禁用及开局已跳过的门槛不预警', () => {
  for (const g of [{pct:25,shield:6000},{pct:75,shield:0},{hp:91000000,shield:6000}]) {
    const p = plan('tr','actual');
    p.battle.gates.unshift(g);
    const s = run(p).summary;
    assert.deepEqual([s.firstGateHp,s.margin,s.watchCt],[45000000,547363,39]);
  }
  const p = plan('tr','actual');
  p.battle.gates[0].shield = 0;
  const y = run(p);
  assert.equal(y.summary.firstGateHp,null);
  assert.equal(y.summary.watchCt,undefined);
  assert.equal(y.summary.margin,undefined);
  assert.ok(!y.warnings.some(w => w.includes('进盾')));
  p.battle.remainingHp = 88000000;
  p.battle.gates = [{ hp:89000000,shield:1200 },{ pct:50,shield:8500 }];
  assert.equal(run(p).summary.firstGateHp,45000000);
});

test('未能执行指令、未跑到检查步都不计为成功，不抹去实际击杀', () => {
  for (const action of ['普攻','EX2','蓄力']) {
    const p = plan('tr','actual');
    p.exLoop.timeline.stepOverrides[1].actions[3] = action;
    const result = fixed(p);
    assert.deepEqual([result.clears,result.successes,result.failures],[1,0,1]);
  }
  const q = plan('tr','actual');
  q.battle.watch.step = 25;
  const x = run(q).summary;
  assert.deepEqual([x.enterCt,x.killCt,x.missedWatch,x.early],[40,51,true,true]);
  assert.equal(fixed(q).successes,0);
  q.battle.watch.step = 8;
  assert.equal(fixed(q).successes,1);
  q.battle.minScore = 3500000;
  assert.equal(fixed(q).successes,0);
});

test('随机试算固定种子，可分批，暴击率 0 与 100 得分不同，不回写任一方案', () => {
  const p = plan('tr','actual');
  const backup = structuredClone(p);
  const args = { samples:4, seed:55, randomRush:true, randomCrit:true };
  const expected = estimateFullBattle(db,p,args);
  const chunked = createFullSampler(db,p,args);
  assert.equal(chunked.advance(2).tested,2);
  assert.deepEqual(chunked.advance(2),expected);
  assert.deepEqual(p,backup);
  const results = [0,100].map(v => {
    const m = shortPlan();
    m.battle.totalHp = 10;
    m.battle.critRates = Array(5).fill(v);
    return estimateFullBattle(db,m,{samples:1,randomRush:false,randomCrit:true});
  });
  assert.ok(results[0].meanScore < results[1].meanScore);
});

test('完整模式四个视图复用原筛选，暴击和 RUSH 按槽操作，名称按文本渲染', () => {
  const p = plan('tr','actual');
  const state = createDefaultState();
  assert.match(renderAxisModeSwitch(state),/data-axis-mode="quick"\s+aria-pressed="true"/);
  p.name = '"><img src=x onerror=alert(1)>';
  state.fullBattle = { mode:'full',active:0,plans:[p] };
  const x = run(p);
  const html = tab => renderFullBattlePage({dbIndex:db,state},{tab,pair:'tr',key:'a23'},()=>x);
  const axis = html('axis');
  assert.match(axis,/data-full-ct="51"/);
  assert.match(axis,/data-full-crit="2"/);
  assert.match(axis,/data-full-rush="4"/);
  assert.match(axis,/3,472,207/);
  assert.match(axis,/全程计血/);
  assert.ok(!axis.includes('<img src=x'));
  assert.match(html('team'),/data-sister-picker="sister1"/);
  assert.match(html('team'),/data-sister-picker="sister2"/);
  assert.match(html('stage'),/data-full-field="battle.gates.0.pct"/);
  assert.match(html('compare'),/id="btn-full-estimate"/);
});
