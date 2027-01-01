import { normalizeEnemyNote } from './enemyNotes.js';

export const FLAME_KOUREI = '煌嶺|大欲の女帝';

export function isFlameRecord(rec) {
  return rec.skill === '焔界' && `${rec.char}|${rec.face}` === FLAME_KOUREI;
}

export function needsFlameEnemies(sk, eff) {
  return sk.cardKey === FLAME_KOUREI && sk.skill.startsWith('EX2') && eff.slot === 3;
}

// Both entries from gauge gain occur AFTER the attacks and unison. Explicit
// null means no zone at that moment, even if the step ended with a new one.
export function attackZones(snapshot) {
  const snap = snapshot || {};
  const hasMoment = 'unisonInkZone' in snap || 'unisonFlameZone' in snap;
  return {
    inkZone: (hasMoment ? snap.unisonInkZone : snap.inkZone) ?? null,
    flameZone: (hasMoment ? snap.unisonFlameZone : snap.flameZone) ?? null,
  };
}

// A lane extending from TL0 covers every possible position. A blank note stays
// blank for all other skills, even when we resolve or assume coverage here.
export function resolveInkCoverage(zone, enemyNotes, enemy, assumeInside = false) {
  const front = zone?.fronts?.[enemy - 1];
  if (!Number.isInteger(enemy) || enemy < 1 || enemy > 5 ||
      !Number.isInteger(front) || front < 0 || front > 20 || !Number.isFinite(zone?.lv)) {
    return { front: null, lv: 0, bonus: 0, status: 'inactive' };
  }
  const lv = Math.max(0, Math.min(100, zone.lv));
  const note = normalizeEnemyNote(enemyNotes?.[enemy - 1]);
  const status = front === 0 ? 'full'
    : note === '' ? (assumeInside === true ? 'assumed' : 'unknown')
    : note >= front ? 'inside' : 'outside';
  const bonus = status === 'outside' || status === 'unknown' ? 0 : lv * 3 / 10;
  return { front, lv, bonus, status };
}
