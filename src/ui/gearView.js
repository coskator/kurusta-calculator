// Shared by the team editor and the EX timeline.
import { estimateAbyssRefund } from '../engine/exLoopEngine.js';

export function renderAbyssSettings(cfg, enemies) {
  const refund = estimateAbyssRefund(enemies);
  const enabled = cfg.retryBomb !== 'off';
  return `<div class="abyss-options">
    <label class="gear-choice" title="只在实际开出 EX2+ 后结算。按每个敌人碰一次炸弹、吸满 30 EX、我方回复 20% 估算。敌方 EX 不足或未碰到时可关闭。">
      <input type="checkbox" data-abyss-refund ${enabled ? 'checked' : ''}>
      麦因 2+ 后回费<span>${enabled ? '+' + refund + ' EX' : '关'}</span>
    </label>
    <span class="gear-note">按每名敌人回 6 EX 估算，回合结束后计入，下一步可用。仅用于一体化排轴。</span>
  </div>`;
}
