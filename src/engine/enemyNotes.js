// Enemy numbers in the UI are 1-based. The stored array always keeps all five lanes,
// including those temporarily hidden by a smaller enemy count.
export function normalizeEnemyNote(raw) {
  if (typeof raw !== 'number' && (typeof raw !== 'string' || !/^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim()))) return '';
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : '';
}

// A step may pin a lane even if it is currently hidden. Never replace the
// persisted choice with the clamped value used for this simulation.
export function parseEnemyTarget(raw) {
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const match = /^(?:敌)?([1-5])$/.exec(String(raw).trim());
  return match ? Number(match[1]) : null;
}

export function resolveEnemyTargets(damage, { importing = false, override = null } = {}) {
  const enemyCountGlobal = Math.max(1, Math.min(5, Math.floor(Number(damage?.enemyCount) || 5)));
  const match = /^敌(\d+)$/.exec(String(damage?.target || '敌3'));
  const rawTarget = match ? Number(match[1]) : 1;
  const defaultTargetNum = Math.max(1, Math.min(enemyCountGlobal, rawTarget));
  const selected = parseEnemyTarget(override) ?? rawTarget;
  const targetGlobalNum = Math.max(1, Math.min(enemyCountGlobal, selected));
  const targetClampedFrom = selected > enemyCountGlobal ? selected : null;
  const values = Array.isArray(damage?.enemyNotes) ? damage.enemyNotes : null;
  const enemyNotes = Array.from({ length: 5 }, (_, i) => normalizeEnemyNote(values?.[i]));

  // A saved array, including a cleared one, is authoritative. Legacy engine callers
  // may still assign targetNotes directly on a fresh, all-empty default state.
  if (!values || (!importing && values.every((v) => v === ''))) {
    if (match && rawTarget >= 1 && rawTarget <= 5) {
      // Old saves clamped the target before applying their sole value.
      enemyNotes[defaultTargetNum - 1] = normalizeEnemyNote(damage?.targetNotes);
    }
  }
  return { enemyCountGlobal, defaultTargetNum, targetGlobalNum, targetClampedFrom, enemyNotes, targetNotes: enemyNotes[targetGlobalNum - 1] };
}
