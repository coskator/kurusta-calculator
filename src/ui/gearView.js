// Shared by the team editor and the EX timeline.
import { estimateAbyssRefund } from '../engine/exLoopEngine.js';

export function renderAbyssSettings(cfg, enemies) {
  const refund = estimateAbyssRefund(enemies);
  const enabled = cfg.retryBomb !== 'off';
  const mode = cfg.retryNMode;
  return `<div class="abyss-options">
    <label class="gear-choice" title="只在实际开出 EX2+ 后结算。按每个敌人碰一次炸弹、吸满 30 EX、我方回复 20% 估算。敌方 EX 不足或未碰到时可关闭。">
      <input type="checkbox" data-abyss-refund ${enabled ? 'checked' : ''}>
      麦因 2+ 后回费<span>${enabled ? '+' + refund + ' EX' : '关'}</span>
    </label>
    <label class="gear-reset" title="麦因 EX2+ 退出觉醒后的槽位。根据实际战斗选择，普通 EX2 仍正常攒槽。">
      2+ 后留槽
      <select class="sel-sm" data-abyss-reset>
        <option value="zero" ${mode !== 'one' && mode !== 'clear' ? 'selected' : ''}>首次 1，后续 0</option>
        <option value="clear" ${mode === 'clear' ? 'selected' : ''}>每次清零</option>
        <option value="one" ${mode === 'one' ? 'selected' : ''}>每次留 1</option>
      </select>
    </label>
    <span class="gear-note">按每名敌人回 6 EX 估算，回合结束后计入，下一步可用。仅用于一体化排轴。</span>
  </div>`;
}
