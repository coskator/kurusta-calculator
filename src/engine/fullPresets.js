// Editable inputs transcribed from the Perfect opening replay and the three
// equipment-adjusted R2 branches. No replay totals, phase or score checkpoints.
export const FULL_R2_PAIRS = {
  tr: ['老师＋中华', 'トワ先生', 'リィベル【中華】'],
  pr: ['新春帕＋中华', 'パテル【新春】', 'リィベル【中華】'],
  pt: ['新春帕＋老师', 'パテル【新春】', 'トワ先生'],
};

export function applyWaterOpening(plan, pair) {
  const [name, sister1, sister2] = FULL_R2_PAIRS[pair] || FULL_R2_PAIRS.tr;
  const lineup = [
    ['ミヤハル', '禁言の陰陽師', '合击EX', 15],
    ['ジュリエッテ', '海風の貴族令嬢', '超HP', 20],
    ['煌嶺', '女帝新春モード', '克制', 35],
    ['シノ', '楚々として艶やか', '克制', 35],
    ['パテル', '死神の謹賀新年', '眩晕', 50],
  ];
  plan.name = `R2 水队 · ${name}`;
  Object.assign(plan.team, { name: 'R2 水队', sister1, sister2 });
  const roll = (type, val) => ({ type, val });
  lineup.forEach(([char, face, enchantType, enchantVal], i) => {
    const hp = roll('HP', 14);
    const atk = i < 2 ? roll('无', 0) : roll('ATK', 14);
    Object.assign(plan.team.members[i], {
      char, face, tier: 'C3', magicBroom: false, critArmor: i >= 2, enchantType, enchantVal,
      normalEnchants: [...(i === 1 ? [hp, atk] : [atk, hp]), roll('普攻RUSH', 60)],
    });
    Object.assign(plan.damage.slots[i], { element: '有利', crit: '否', stun: '否' });
  });
  Object.assign(plan.raid, { round: 'r2', enemies: 5, adv1: '水', adv2: '' });
  Object.assign(plan.score, { round: 'r2', challenges: 1 });
  Object.assign(plan.battle, {
    totalHp: 90000000, remainingHp: '', gates: [{ pct: 50, shield: 8500, window: 10 }],
    rolls: [13, 20, 15, 13, 20], startHpPct: 100, enemyMode: 'auto',
    enemies: [23, 26, 10, 27, 29].map(pos => ({ pos, ct: 15, weight: 80, atk: 500, loseCt: 4 })),
    openingMode: 'zero', openingDamage: 130710, openingStun: 'reference', reference: 'R2 Perfect',
    filter: { chargeSlots: [0, 1, 3], chargeCt: 3, meetCt: 10 },
    opening: [
      { all: '蓄力' },
      { all: 'Unison' },
      { all: '普攻', leader: 1, target: '敌3', returnCt: { 0: 16, 1: 19, 2: 18, 3: 11, 4: 18 } },
    ],
    watch: { step: 8, margin: 1000000 },
  });
  // 0 is a normal attack, 1/2 request EX1/2. The engine promotes EX2 on
  // awakening and checks the available EX again before each actor.
  const choices = [
    ['02000',1,1,''],    ['00120',3,2,''],    ['22000',1,3,''],    ['00200',4,5,''],
    ['22000',1,1,'0'],   ['00200',4,2,'234'], ['22000',1,3,'01'],  ['00200',4,5,'234'],
    ['20000',1,1,'01'],  ['00212',3,1,'234'], ['20000',0,3,'01'],  ['00212',3,2,'234'],
    ['20000',1,3,'01'],  ['00212',2,3,'234'], ['20000',1,3,'0'],   ['00212',4,4,'24'],
    ['22000',0,3,'0'],   ['00212',3,5,'34'],  ['21000',0,3,'0'],   ['00222',2,3,'23'],
  ];
  const stepOverrides = {};
  for (const [index, [actions, leader, target, triggers]] of choices.entries()) {
    const row = { actions: {}, leader, target: `敌${target}`, normalRush: {}, crit: {} };
    for (let i = 0; i < 5; i++) {
      if (actions[i] !== '0') row.actions[i] = 'EX' + actions[i];
      row.normalRush[i] = triggers.includes(String(i));
      row.crit[i] = index === choices.length - 1 && i >= 2;
    }
    stepOverrides[index + 1] = row;
  }
  stepOverrides[1].returnCt = { 1: 14 };
  stepOverrides[3].returnCt = { 1: 9 };
  Object.assign(plan.exLoop.timeline, {
    steps: choices.length, initPositions: Array(5).fill(''), initRush: 0, initExOverride: '',
    rocketStart: 'PERFECT', fohActive: false, stunnedEnemies: 0, sisterInitGauge: 20,
    defaultActions: Array(5).fill('普攻'), stepOverrides,
  });
  return plan;
}
