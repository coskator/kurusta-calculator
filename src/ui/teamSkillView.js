// Team & Equipment View + Skill Registration View (20 records + special states)
import {
  ATTACK_TYPES,
  ATTRIBUTES,
  BELONGINGS,
  DEFAULT_ARMOR_STATS,
  DEFAULT_WEAPON_STATS,
  GROWTH_TIER_KEYS,
  PROFESSIONS,
  RACES,
  computePreBattleStats,
  formatAccessoryStatTags,
  formatSisterBaseAtkBadge,
  getAvailableNormalEnchants,
  getOverEnchantsForProfession,
  resolveCardStarAbility,
  resolveMemberEnchants,
  resolveMemberEquipment,
} from '../engine/constants.js';
import { isAbyssMember, parseSisterLoopSpec } from '../engine/exLoopEngine.js';
import { NEW_YEAR_KOUREI, NEW_YEAR_PATER } from '../engine/damageEngine.js';
import { renderSisterPickerButton } from './sisterPicker.js';
import { renderAbyssSettings } from './gearView.js';

const TEAM_ATK_TYPE_ICON = { 斬撃: '⚔️', 打撃: '🥊', 魔法: '✨' };
const TEAM_PROF_SHORT = { アタック: 'ATK', ディフェンス: 'DEF', ヒール: 'HEAL', スピード: 'SPD', サポート: 'SUP' };

function renderTeamAttackTypeBadge(attackType) {
  if (!attackType) return '';
  const icon = TEAM_ATK_TYPE_ICON[attackType] || '';
  return `<span class="badge atk-${esc(attackType)}" style="font-size:10.5px;padding:1px 6px" title="武器/攻击类型：${esc(attackType)}">${icon}${esc(attackType)}</span>`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

export function renderTeamPage(ctx) {
  const { dbIndex, state, mobileActiveTeamSlot = 0, mobileExpandAllTeamSlots = false } = ctx;
  const evalRef = ctx.baseDamageEval || ctx.damageEval;
  const teamIdx = state.activeTeamIndex;
  const team = state.teams[teamIdx] || state.teams[0];
  const flt = {
    attr: '',
    race: '',
    prof: '',
    attackType: '',
    belonging: '',
    query: '',
    ...(state.teamFilter || {}),
  };
  const fltQuery = String(flt.query || '').trim().toLowerCase();
  const hasActiveFilter = Boolean(flt.attr || flt.race || flt.prof || flt.attackType || flt.belonging || fltQuery);
  const autoBaseStats = Boolean(team.autoBaseStats);
  const filledSlotCount = (team.members || []).filter((mm) => Boolean(mm?.char && mm?.face)).length;

  // Filter eligible character cards
  const charCards = dbIndex.db.cards.filter((c) => {
    if (c.isSister) return false;
    if (flt.attr && c.attribute !== flt.attr) return false;
    if (flt.race && !c.race.includes(flt.race)) return false;
    if (flt.prof && c.profession !== flt.prof) return false;
    if (flt.attackType && c.attackType !== flt.attackType) return false;
    if (flt.belonging) {
      const bStr = String(c.belonging || '').trim();
      if (flt.belonging === '所属なし') {
        if (bStr && bStr !== '所属なし') return false;
      } else if (!bStr.split('/').map((s) => s.trim()).includes(flt.belonging)) {
        return false;
      }
    }
    if (fltQuery) {
      const hay = `${c.name || ''} ${c.nameZh || ''} ${c.title || ''} ${c.titleZh || ''}`.toLowerCase();
      if (!hay.includes(fltQuery)) return false;
    }
    return true;
  });
  const charNames = [...new Set(charCards.map((c) => c.name))];
  const sisterNames = dbIndex.db.sisters.map((s) => s.name);

  // Live party weapon / attack-type coverage summary
  const atkCounts = { 斬撃: 0, 打撃: 0, 魔法: 0 };
  for (const m of team.members) {
    const c = m.char && m.face ? dbIndex.cardByKey.get(`${m.char}|${m.face}`) : null;
    if (c?.attackType && Object.prototype.hasOwnProperty.call(atkCounts, c.attackType)) {
      atkCounts[c.attackType]++;
    }
  }
  const atkDistinct = ATTACK_TYPES.filter((t) => atkCounts[t] > 0).length;
  const partyAtkSummaryHtml =
    atkDistinct > 0
      ? `<span class="badge" style="gap:5px;font-size:11px" title="当前阵容武器/攻击类型统计（用于 イクシリオン《色欲》等按攻击类型种数判定的技能）">${ATTACK_TYPES.map((t) =>
          atkCounts[t] > 0 ? `<span class="atk-${t}" style="padding:0 4px;border-radius:99px;border:1px solid transparent">${TEAM_ATK_TYPE_ICON[t]}${t[0]}${atkCounts[t]}</span>` : ''
        )
          .filter(Boolean)
          .join('')} <strong class="text-gold">${atkDistinct}种</strong></span>`
      : '';

  const teamTabs = state.teams
    .map((t, i) => `<button class="tab-btn ${i === teamIdx ? 'active' : ''}" data-select-team="${i}">${esc(t.name)}</button>`)
    .join('');

  const slotCards = team.members
    .map((m, i) => {
      const namesForSelect = m.char && !charNames.includes(m.char) ? [m.char, ...charNames] : charNames;
      const faces = m.char ? (dbIndex.cardsByName.get(m.char) || []).filter((c) => !c.isSister) : [];
      const card = m.char && m.face ? dbIndex.cardByKey.get(`${m.char}|${m.face}`) : null;
      const tier = m.tier || state.exLoop?.members?.[i]?.tier || 'C3';
      const evalSlot = evalRef?.partyMeta?.slots?.[i];
      const sisBaseAtkPct = evalSlot?.sisterBaseAtkPct || 0;
      const sisAtkBreak = (evalSlot?.sisterBaseAtkBreakdown || []).map((b) => `${b.name}+${b.pct}%`).join(' / ');
      const exCfg = state.exLoop?.members?.[i] || {};
      const eqInfo = resolveMemberEquipment(card, m, exCfg, team);
      const eqAtk = eqInfo.equipAtk;
      const eqHp = eqInfo.equipHp;
      const eqExInit = eqInfo.equipExInit;
      const eqExUp = eqInfo.equipExUp;
      const acc = card?.accessory || null;
      const accTags = formatAccessoryStatTags(acc);
      const lbReduceVal = m.limitBreakReducePct !== undefined ? m.limitBreakReducePct : exCfg.limitBreakReducePct ?? '';
      const ench = resolveMemberEnchants(m, state.damage?.slots?.[i], exCfg);
      const enchAtkPct = ench.atkPct;
      const enchHpPct = ench.hpPct;
      const enchExInit = ench.exInit;
      const curOverType = ench.overType;
      const curOverVal = ench.overVal;

      const preStats = card
        ? computePreBattleStats(card, tier, {
            sisterBaseAtkPct: sisBaseAtkPct,
            enchantAtkPct: enchAtkPct,
            enchantHpPct: enchHpPct,
            equipAtk: eqAtk,
            equipHp: eqHp,
          })
        : null;
      const ts = preStats ? preStats.tierStats : null;
      const autoRed = ts?.exCostReducePct ?? 10;
      const isDirectCustom = !autoBaseStats || Boolean(m.customStats);
      const shownAtk = isDirectCustom ? m.atk ?? 0 : preStats ? preStats.atk : m.atk ?? 0;
      const shownHp = isDirectCustom ? m.hp ?? 0 : preStats ? preStats.hp : m.hp ?? 0;

      const overOpts = getOverEnchantsForProfession(card?.profession, curOverType)
        .map(
          (sp) =>
            `<option value="${esc(sp.id)}" ${sp.id === curOverType ? 'selected' : ''} title="${esc(sp.desc)}">${sp.offProfession ? '⚠️非本职·' : ''}${esc(sp.label)}${sp.scope !== '全' && sp.id !== '无' ? `(${sp.scope})` : ''}</option>`
        )
        .join('');

      const normRowsHtml = ench.normalSlots
        .map((ns, ni) => {
          const nOpts = getAvailableNormalEnchants(ench.normalSlots, ni)
            .map(
              (sp) => `<option value="${esc(sp.id)}" ${sp.id === ns.type ? 'selected' : ''} title="${esc(sp.desc)}">${esc(sp.label)}${sp.def ? `(${sp.def}${sp.unit})` : ''}</option>`
            )
            .join('');
          return `<div class="field-row" style="gap:3px;margin-bottom:2px">
            <span class="mono text-muted" style="font-size:10.5px">${ni + 1}</span>
            <select class="sel-sm" style="flex:1;min-width:0;font-size:10.5px;padding:2px 18px 2px 4px" data-team-norm-type="${i}" data-norm-idx="${ni}" ${card ? '' : 'disabled'}>${nOpts}</select>
            <input type="number" min="0" step="0.5" class="num-xs" style="width:44px;padding:2px 4px" data-team-norm-val="${i}" data-norm-idx="${ni}" value="${ns.val}" ${!card || ns.type === '无' ? 'disabled' : ''}>
          </div>`;
        })
        .join('');

      const rAdv1 = state.raid?.adv1 || '';
      const rAdv2 = state.raid?.adv2 || '';
      const hasAdvRule = Boolean(rAdv1 || rAdv2);
      const rSub = Array.isArray(state.raid?.subAttr) ? state.raid.subAttr[i] || '' : '';
      const hitCond = (c) =>
        !c
          ? false
          : ATTRIBUTES.includes(c)
          ? card?.attribute === c || evalSlot?.effectiveSubAttr === c || rSub === c || Boolean(evalSlot?.effectiveGod)
          : String(card?.race || '').includes(c);
      const isAdvSlot = Boolean(card) && hasAdvRule && (hitCond(rAdv1) || hitCond(rAdv2));
      const slotAdvCls = card && hasAdvRule ? (isAdvSlot ? 'is-raid-adv' : 'is-raid-nonadv') : '';
      const advTag =
        card && hasAdvRule
          ? isAdvSlot
            ? `<span class="badge badge-gold" style="font-size:10px;padding:1px 6px" title="符合总力战有利条件（${esc([rAdv1, rAdv2].filter(Boolean).join('/'))}）">★有利</span>`
            : `<span class="badge badge-nonadv" style="font-size:10px;padding:1px 6px" title="非总力战有利（${esc([rAdv1, rAdv2].filter(Boolean).join('/'))}）：${(state.raid?.round || 'r1').toUpperCase()}机制减伤生效">非有利</span>`
          : '';

      const cardNameZh = card?.nameZh || (m.char && dbIndex.getCharZh ? dbIndex.getCharZh(m.char) : '');
      const cardTitleZh = card?.titleZh || '';
      const cardZhBanner = card
        ? cardNameZh && cardNameZh !== card.name
          ? `${cardNameZh}${cardTitleZh ? ` · ${cardTitleZh}` : ''}`
          : cardTitleZh || ''
        : '';
      const cardFullTip = card
        ? `${card.name}${cardNameZh && cardNameZh !== card.name ? `（${cardNameZh}）` : ''} · ${card.title}${cardTitleZh && cardTitleZh !== card.title ? `（${cardTitleZh}）` : ''}`
        : '';

      return `<div class="slot-card ${slotAdvCls} ${card ? '' : 'is-empty-slot'}" draggable="true" data-slot-drag="${i}">
        <div class="slot-card-head slot-card-head-stacked">
          <div class="slot-card-head-bar">
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
              <button class="slot-mv-btn" data-slot-move="${i}" data-dir="-1" ${i === 0 ? 'disabled' : ''} title="与左侧换位（同步装备/附魔/排轴/削盾）">◀</button>
              <div class="slot-name">位置 ${i + 1}</div>
              <button class="slot-mv-btn" data-slot-move="${i}" data-dir="1" ${i === 4 ? 'disabled' : ''} title="与右侧换位（同步装备/附魔/排轴/削盾）">▶</button>
            </div>
            ${card ? advTag : '<span class="badge">空位</span>'}
          </div>
          ${cardZhBanner ? `<div class="slot-zh-banner" data-expand-name="${esc(cardFullTip)}" title="${esc(cardFullTip)}（点击查看完整名称）">${esc(cardZhBanner)}</div>` : ''}
          ${
            card
              ? `<div class="slot-card-badges">
                   <span class="badge el-${esc(card.attribute)}" style="font-size:10.5px;padding:1px 6px">${esc(card.attribute)} · ${esc(card.race)}</span>
                   ${renderTeamAttackTypeBadge(card.attackType)}
                   ${card.profession ? `<span class="badge badge-muted" style="font-size:10px;padding:1px 5px" title="${esc(card.profession)}">${esc(TEAM_PROF_SHORT[card.profession] || card.profession)}</span>` : ''}
                 </div>`
              : ''
          }
        </div>

        <div class="field-row">
          <label>角色</label>
          <select class="sel-sm slot-field-select" data-search-results data-team-slot="${i}" data-field="char" title="${esc(m.char ? (dbIndex.formatCharLabel ? dbIndex.formatCharLabel(m.char) : m.char) : '选择角色')}">
            <option value="">（留空）</option>
            ${namesForSelect.map((nm) => `<option value="${esc(nm)}" ${nm === m.char ? 'selected' : ''}>${esc(dbIndex.formatCharLabelCompact ? dbIndex.formatCharLabelCompact(nm) : nm)}</option>`).join('')}
          </select>
        </div>

        <div class="field-row">
          <label>卡面</label>
          <select class="sel-sm slot-field-select" data-team-slot="${i}" data-field="face" title="${esc(card ? `${card.title}${cardTitleZh && cardTitleZh !== card.title ? `（${cardTitleZh}）` : ''}` : '选择卡面')}">
            <option value="">（选择卡面）</option>
            ${faces.map((c) => `<option value="${esc(c.title)}" ${c.title === m.face ? 'selected' : ''}>${esc(c.titleZh && c.titleZh !== c.title ? `${c.title}（${c.titleZh}）` : c.title)}</option>`).join('')}
          </select>
        </div>

        <div class="field-row">
          <label>养成档位</label>
          <select class="sel-sm" data-team-slot="${i}" data-field="tier">
            ${GROWTH_TIER_KEYS.map((tk) => `<option value="${tk}" ${tk === tier ? 'selected' : ''}>${tk}${tk === '★4' ? ' (推算)' : ''}</option>`).join('')}
          </select>
        </div>
        ${
          !card
            ? `<div class="slot-empty-hint">选定角色后自动载入标配武防、Lv60 专饰与本职业 GOD 附魔</div></div>`
            : `${(() => {
          const isMobileCollapsed = filledSlotCount >= 2 && !mobileExpandAllTeamSlots && i !== mobileActiveTeamSlot;
          const summaryExTxt = ts ? `EX${ts.exInit + eqExInit + enchExInit}·上${ts.exUp + eqExUp}` : '';
          const ua = resolveCardStarAbility(card.key, tier);
          const rawTip = (card.uniqueAbilities || []).map((u) => `${u.label}: ${u.text.replace(/\n/g, ' / ')}`).join('\n');
          const badgeCls = ua && ua.star >= 5 ? 'badge-gold' : ua && ua.star === 4 ? 'badge-blue' : 'badge-muted';
          const uaHtml =
            ua && ua.summary && ua.summary.length > 0
              ? `<div class="star-ua-row" style="display:flex;flex-wrap:wrap;gap:3px;align-items:center;margin:2px 0 6px" title="${esc(rawTip || ua.summary.join(' / '))}">
                  <span class="badge ${badgeCls}" style="font-size:10px;padding:0 5px">★${ua.star}专属</span>
                  ${ua.summary.map((t) => `<span class="badge badge-muted" style="font-size:10px;padding:0 5px">${esc(t)}</span>`).join('')}
                </div>`
              : '';
          return `${uaHtml}
        <div class="slot-mobile-summary">
          <span class="mono text-muted" style="font-size:11px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">ATK ${shownAtk} · HP ${shownHp}${summaryExTxt ? ` · ${summaryExTxt}` : ''}</span>
          <button type="button" class="btn btn-xs" data-mobile-slot-toggle="${i}">${isMobileCollapsed ? '展开装备/附魔 ▾' : '收起详情 ▴'}</button>
        </div>
        <div class="slot-detail-body ${isMobileCollapsed ? 'is-mobile-collapsed' : ''}">`;
        })()}

        <div class="slot-subbox ${isDirectCustom ? 'is-custom-stats' : ''}">
          <div class="slot-subbox-head">
            <span class="slot-subbox-title" style="color:${isDirectCustom ? 'var(--green)' : 'var(--text-muted)'}" title="${isDirectCustom ? '最终面板（直填·不重算）' : '出发面板（自动推算）'}">
              ${isDirectCustom ? '✏️ 最终面板(直填)' : '🧮 出发面板(自动)'}
            </span>
            ${
              autoBaseStats
                ? `<label style="display:inline-flex;align-items:center;gap:3px;font-size:10.5px;color:var(--text-muted);cursor:pointer;white-space:nowrap;flex-shrink:0" title="仅对该角色直接手填最终 ATK / HP，跳过装备/附魔/Sister基础ATK%推算"><input type="checkbox" data-team-custom-stats="${i}" ${m.customStats ? 'checked' : ''}>自填</label>`
                : `<span class="badge badge-green" style="font-size:9.5px;padding:0 4px;flex-shrink:0">直通</span>`
            }
          </div>

          <div class="field-row">
            <label title="${isDirectCustom ? '直接作为最终出发 ATK 参与伤害/技能计算，不经过装备/附魔/Sister基础ATK%二次计算' : '自动推算：档位素值×(1+Sister基础ATK%+附魔ATK%)+装备ATK'}">${isDirectCustom ? '最终 ATK' : '出发总 ATK'}</label>
            <input type="number" class="num-sm" data-team-slot="${i}" data-field="atk" value="${shownAtk}" ${isDirectCustom ? '' : 'disabled'}>
          </div>

          <div class="field-row">
            <label title="${isDirectCustom ? '直接作为最终出发 HP 参与治疗/技能计算，不经过装备/附魔HP%二次计算' : '自动推算：档位素值×(1+附魔HP%)+装备HP'}">${isDirectCustom ? '最终 HP' : '出发总 HP'}</label>
            <input type="number" class="num-sm" data-team-slot="${i}" data-field="hp" value="${shownHp}" ${isDirectCustom ? '' : 'disabled'}>
          </div>

          ${
            isDirectCustom
              ? `${
                  preStats
                    ? `<div style="display:flex;justify-content:space-between;align-items:center;margin-top:4px;font-size:10.5px;color:var(--text-muted)">
                        <span title="按当前档位+Sister基础ATK%+附魔推算的参考值">参考 ${preStats.atk}/${preStats.hp}</span>
                        <button class="btn btn-xs" style="padding:0 5px;font-size:10px" data-apply-tier-stats="${i}" title="用公式推算值覆盖填入上方最终 ATK/HP">填入参考</button>
                      </div>`
                    : ''
                }`
              : `<div class="field-row" style="margin-top:3px">
                  <label title="默认=武器${eqInfo.weapon.atk}+Lv60专饰${eqInfo.accStats.atk}（共 ${eqInfo.auto.atk}）；直接改数字可自定义覆盖">装备固定 ATK</label>
                  <input type="number" class="num-sm" data-team-slot="${i}" data-field="equipAtk" value="${eqAtk}">
                </div>
                <div class="field-row">
                  <label title="默认=防具${eqInfo.armor.hp}+Lv60专饰${eqInfo.accStats.hp}（共 ${eqInfo.auto.hp}）；直接改数字可自定义覆盖">装备固定 HP</label>
                  <input type="number" class="num-sm" data-team-slot="${i}" data-field="equipHp" value="${eqHp}">
                </div>
                <div class="field-row">
                  <label title="加在暴击伤害倍率上。普通防具填 0，暴伤防具填 10。">装备暴伤 (%)</label>
                  <input type="number" min="0" class="num-sm" data-team-slot="${i}" data-field="equipCritDmg" value="${eqInfo.equipCritDmg}">
                </div>`
          }
        </div>

        <div class="slot-subbox">
          <div class="slot-subbox-head">
            <span class="slot-subbox-title" style="color:var(--accent)" title="装备 & 专属饰品">⚡ 装备 & 专饰</span>
            <div style="display:flex;align-items:center;gap:3px;flex-shrink:0;white-space:nowrap">
              ${
                ts
                  ? `<span class="mono text-muted" style="font-size:10px" title="初EX(素${ts.exInit}+装${eqExInit}+附${enchExInit}) / EX上昇(素${ts.exUp}+武${eqInfo.weapon.exUp}+防${eqInfo.armor.exUp}+饰${eqInfo.accStats.exUp})">EX${ts.exInit + eqExInit + enchExInit}·上${ts.exUp + eqExUp}</span>`
                  : ''
              }
              ${
                eqInfo.overridden.any || eqInfo.critArmor || eqInfo.magicBroom
                  ? `<button class="btn btn-xs" style="padding:0 4px;font-size:10px" data-reset-equip="${i}" title="恢复为默认武器(648ATK/+30上昇)+防具(2073HP/+30上昇)+Lv60角色专饰">↺</button>`
                  : ''
              }
            </div>
          </div>
          ${card ? `<div class="gear-options">
            ${card.attackType === '魔法' ? `<label class="gear-choice" title="代替默认武器。暴击率只作面板参考，暴击与否按伤害页的选择计算。">
              <input type="checkbox" data-gear-slot="${i}" data-gear="magicBroom" ${eqInfo.magicBroom ? 'checked' : ''}>扫帚
              <span>攻 864 · 上昇 0 · 暴率 +16%</span>
            </label>` : ''}
            <label class="gear-choice" title="代替默认防具。暴伤与技能加成相加，专饰与附魔保持不变。">
              <input type="checkbox" data-gear-slot="${i}" data-gear="critArmor" ${eqInfo.critArmor ? 'checked' : ''}>暴伤衣
              <span>HP 2764 · 上昇 20 · 暴伤 +10%</span>
            </label>
            <div class="gear-note" title="含专饰，不含角色自身、附魔和战斗加成。暴击与否由伤害页控制。">装备暴率 +${eqInfo.equipCritRate}% · 暴伤 +${eqInfo.equipCritDmg}%</div>
            ${isDirectCustom ? '<div class="gear-note">手填最终面板时，ATK 和 HP 需自行调整。</div>' : ''}
            ${isAbyssMember(m) ? renderAbyssSettings(state.exLoop, state.raid.enemies) : ''}
          </div>` : ''}
          ${
            acc
              ? `<div style="font-size:10.5px;color:var(--gold);margin-bottom:4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="【${esc(acc.name)}】(Wiki Lv60觉醒满级)&#10;${esc(accTags.join(' / ') || '无基础属性加成')}&#10;${esc(acc.ability || '')}">💍 ${esc(acc.name)}${accTags.length ? ` · <span class="mono">${esc(accTags.join(' '))}</span>` : ''}</div>`
              : ''
          }
          <div class="field-row" style="gap:4px">
            <label title="默认=Lv60专饰初期EX ${eqInfo.auto.exInit}；直接改数字可覆盖" style="font-size:11px">装初EX</label>
            <input type="number" class="num-xs" style="width:46px;padding:1px 3px" data-team-ex="${i}" data-field="equipExInit" value="${eqExInit}">
            <label title="默认=武${eqInfo.weapon.exUp}+防${eqInfo.armor.exUp}+Lv60专饰${eqInfo.accStats.exUp}（共 ${eqInfo.auto.exUp}）；直接改数字可覆盖" style="font-size:11px">装上昇</label>
            <input type="number" class="num-xs" style="width:46px;padding:1px 3px" data-team-ex="${i}" data-field="equipExUp" value="${eqExUp}">
          </div>
          <div class="field-row" style="gap:4px;margin-top:3px">
            <label title="星级 EX 减耗覆写（默认随档位自动）" style="font-size:11px">EX 减耗</label>
            <select class="sel-sm" style="padding:2px 20px 2px 6px;font-size:11px" data-team-ex-opt="${i}" data-field="limitBreakReducePct" title="星级 EX 减耗覆写（默认随档位自动）">
              <option value="" ${lbReduceVal === '' || lbReduceVal == null ? 'selected' : ''}>按档位(-${autoRed}%)</option>
              ${[0, 5, 10].map((p) => `<option value="${p}" ${lbReduceVal !== '' && lbReduceVal != null && Number(lbReduceVal) === p ? 'selected' : ''}>-${p}%</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="border-top:1px dashed var(--border);padding-top:5px;margin-top:2px">
          <div class="slot-subbox-head">
            <span class="slot-subbox-title" style="color:var(--gold)" title="附魔词条按角色卡面全局记忆：默认随职业预置GOD词条，任意队伍修改后全队自动同步">✨ 饰品附魔(同步)</span>
            <div style="display:flex;gap:3px;flex-shrink:0">
              ${
                card && state.cardEnchants && Object.prototype.hasOwnProperty.call(state.cardEnchants, `${m.char}|${m.face}`)
                  ? `<button class="btn btn-xs" style="padding:0 4px;font-size:10px" data-reset-card-enchant="${i}" title="恢复该职业默认附魔词条（全队伍同步）">↺</button>`
                  : ''
              }
              <button class="btn btn-xs" style="padding:0 5px;font-size:10px;white-space:nowrap" data-norm-clear="${i}" ${card ? '' : 'disabled'} title="清空该角色通常3槽（全队伍同步）">清空</button>
            </div>
          </div>
          <div class="field-row" style="gap:4px;margin-bottom:3px">
            <span class="mono text-gold" style="font-size:10.5px">超</span>
            <select class="sel-sm" style="flex:1;min-width:0;font-size:11px;padding:2px 18px 2px 4px" data-team-enchant-type="${i}" ${card ? '' : 'disabled'}>${overOpts}</select>
            <input type="number" min="0" step="0.5" class="num-xs" style="width:44px;padding:2px 4px" data-team-enchant-val="${i}" value="${curOverVal}" ${!card || curOverType === '无' ? 'disabled' : ''} title="超附魔数值（选词条默认填GOD最高值，按卡面全队同步）">
          </div>
          ${normRowsHtml}
        </div>

        ${
          ts && !isDirectCustom
            ? `<div style="font-size:11px;color:var(--text-muted);border-top:1px dashed var(--border);padding-top:5px;margin-top:3px">
                <div><strong>${esc(tier)}</strong> 素值: ATK <strong>${ts.atk}</strong> · HP <strong>${ts.hp}</strong> · CT <strong>${ts.ctMin + eqInfo.equipCtDelta}~${ts.ctMax + eqInfo.equipCtDelta}</strong>${eqInfo.equipFirstCtDelta ? ` <span class="text-gold">(首${eqInfo.equipFirstCtDelta})</span>` : ''}</div>
                <div title="${esc(sisAtkBreak)}">装备: ATK<strong class="text-accent">+${eqAtk}</strong> HP<strong class="text-accent">+${eqHp}</strong> · Sis<strong class="text-gold">+${sisBaseAtkPct}%</strong>${enchAtkPct ? ` · 附ATK<strong class="text-green">+${enchAtkPct}%</strong>` : ''}${enchHpPct ? ` · 附HP<strong class="text-green">+${enchHpPct}%</strong>` : ''}</div>
              </div>`
            : ''
        }
        </div>
      </div>`
        }`;
    })
    .join('');

  const sis1Obj = team.sister1 ? dbIndex.sisterByName.get(team.sister1) : null;
  const sis2Obj = team.sister2 ? dbIndex.sisterByName.get(team.sister2) : null;
  const evalPartySlots = evalRef?.partyMeta?.slots || [];
  const sisBaseMainCount = evalRef?.partyMeta?.sisterBaseMainAttrCount;
  const findEvalSisterTeamSkill = (sisName) => {
    const autoHit = (evalRef?.autoSisterEffects || []).find((ae) => ae.face === sisName);
    if (autoHit) return autoHit;
    return (evalRef?.evaluatedRecords || []).find((ev) => ev.char === 'シスター' && ev.face === sisName && ev.skill === 'チームスキル') || null;
  };
  const renderSisSummary = (sisObj) => {
    if (!sisObj) return '<div class="ex-sis-empty">未选择 · 选择后自动联动全站编队基础 ATK%、チームスキル与 EX 排轴</div>';
    const loopSpec = parseSisterLoopSpec(sisObj);
    const tsSkill = dbIndex.skillByKey.get(`シスター|${sisObj.name}|チームスキル`);
    const actSkill = dbIndex.skillByKey.get(`シスター|${sisObj.name}|アクティブ`);
    const evalTs = findEvalSisterTeamSkill(sisObj.name);
    const baseAtkBadge = formatSisterBaseAtkBadge(sisObj, evalPartySlots, { effectiveMainAttrCount: sisBaseMainCount });
    const dmgBadges = evalTs?.slots?.length
      ? evalTs.slots
          .map((sl, idx) => {
            const rawEf = tsSkill?.effects?.[idx];
            const multTxt = sl.refUsed !== 1 ? `${sl.value}%×${sl.refUsed}` : '';
            const condTxt = (sl.conditionUsed || rawEf?.condition || '').replace(/@SAME_MAIN(\d+)/g, '同主属≥$1');
            const contribTxt = Number.isInteger(sl.contrib) ? sl.contrib : Math.round(sl.contrib * 100) / 100;
            return `<span class="badge ${sl.contrib > 0 ? 'badge-gold' : 'badge-muted'}" style="font-size:10.5px">${condTxt ? `${esc(condTxt)} ` : ''}${esc(sl.type)}+${contribTxt}%${multTxt ? `(${esc(multTxt)})` : ''}</span>`;
          })
          .join('')
      : (tsSkill?.effects || [])
          .map((e) => `<span class="badge badge-gold" style="font-size:10.5px">${e.condition ? `${esc(e.condition)} ` : ''}${esc(e.type)}+${e.value}%</span>`)
          .join('');
    const loopBadges = (loopSpec?.passiveTags || [])
      .map((t) => `<span class="badge badge-purple" style="font-size:10.5px">${esc(t)}</span>`)
      .join('');
    const actBadges = [
      ...(loopSpec?.activeTags || []).map((t) => `<span class="badge badge-blue" style="font-size:10.5px">${esc(t)}</span>`),
      ...(actSkill?.effects || [])
        .filter((ef, ei, arr) => ef?.type && !(ei > 0 && ef.type === arr[ei - 1]?.type && arr[ei - 1]?.cap > arr[ei - 1]?.value && !ef.condition))
        .map((ef, ei, arr) => {
          const condTxt = (ef.condition || '').replace(/@SAME_MAIN(\d+)/g, '同主属≥$1');
          const nextSame = arr[ei + 1] && arr[ei + 1].type === ef.type && ef.cap > ef.value && !arr[ei + 1].condition ? arr[ei + 1] : null;
          const durCt = ef.durationCt || nextSame?.durationCt || 0;
          const cal = ef.refKind === 'main_attribute_count' ? '×主属' : ef.refKind === 'attribute_count' ? '×异属' : ef.refKind === 'rush_count' ? '×RUSH' : ef.refKind === 'team_count' ? `×${(ef.refTags || []).join('/') || '人'}数` : '';
          const valTxt = nextSame ? `${ef.value}~${ef.cap}%` : `${ef.value}%${cal}`;
          return `<span class="badge badge-blue" style="font-size:10.5px">${condTxt ? `${esc(condTxt)} ` : ''}${esc(ef.type)}+${esc(valTxt)}${durCt > 0 ? `(${durCt}CT)` : ''}</span>`;
        }),
    ].join('');
    const trigSummary = (sisObj.triggerZh || sisObj.trigger || '手动触发').replace(/;&br/g, ' / ').trim();
    return `<div class="ex-sis-body" style="font-size:12px;color:var(--text-muted)">
      <div class="ex-sis-row">
        <span class="ex-sis-row-lbl is-team">编队</span>
        <div class="sister-tags">
          ${baseAtkBadge ? `<span class="badge badge-green" style="font-size:10.5px">${esc(baseAtkBadge)}</span>` : ''}
          ${dmgBadges}
          ${loopBadges}
        </div>
      </div>
      <div class="ex-sis-row">
        <span class="ex-sis-row-lbl is-active">主动</span>
        <div class="sister-tags">${actBadges || '<span class="badge badge-muted" style="font-size:10.5px">辅助/特殊效果</span>'}</div>
      </div>
      <details class="sis-detail-fold">
        <summary title="触发条件：${esc(trigSummary)}（点击展开完整编队与主动译文）">
          <span class="ex-sis-trigger-txt">⚡ 触发: ${esc(trigSummary)}</span>
        </summary>
        <div class="sis-detail-fold-body">
          <div style="white-space:pre-line" title="编队原文：${esc(sisObj.passiveText)}"><strong>编队：</strong>${esc(sisObj.passiveZh || sisObj.passiveText)}</div>
          <div style="white-space:pre-line" title="主动原文（${esc(sisObj.trigger)}）：${esc(sisObj.activeText)}"><strong>主动（${esc(trigSummary)}）：</strong>${esc(sisObj.activeZh || sisObj.activeText)}</div>
        </div>
      </details>
    </div>`;
  };

  return `
    <div class="page-header">
      <div>
        <h1 class="page-title">👥 阵容、属性与装备配置</h1>
        <p class="page-desc">一站式配置角色、最终 ATK/HP（支持直填不重算）、EX 装备、饰品附魔与 Sister，全站联动伤害计算与 EX 循环</p>
      </div>
      <div class="toolbar" style="gap:8px;flex-wrap:wrap">
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战轮次（全站同步：削盾、伤害机制减伤、EX循环与分数）">轮次
          <select class="sel-sm" data-raid="round">
            <option value="r1" ${(state.raid?.round || 'r1') === 'r1' ? 'selected' : ''}>R1</option>
            <option value="r2" ${state.raid?.round === 'r2' ? 'selected' : ''}>R2</option>
            <option value="r3" ${state.raid?.round === 'r3' ? 'selected' : ''}>R3</option>
          </select>
        </label>
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战有利条件1（全站同步）">有利1
          <select class="sel-sm" data-raid="adv1">
            ${['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'].map((v) => `<option value="${v}" ${(state.raid?.adv1 || '') === v ? 'selected' : ''}>${v || '无'}</option>`).join('')}
          </select>
        </label>
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战有利条件2（全站同步）">有利2
          <select class="sel-sm" data-raid="adv2">
            ${['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'].map((v) => `<option value="${v}" ${(state.raid?.adv2 || '') === v ? 'selected' : ''}>${v || '无'}</option>`).join('')}
          </select>
        </label>
        <span class="badge badge-blue" style="padding:5px 9px;font-size:11.5px" title="默认内置装备：武器(${DEFAULT_WEAPON_STATS.atk}ATK + ${DEFAULT_WEAPON_STATS.exUp}EX上昇) + 防具(${DEFAULT_ARMOR_STATS.hp}HP + ${DEFAULT_ARMOR_STATS.exUp}EX上昇) + 全角色 Wiki Lv60 专属饰品；可在各角色卡片内改数覆盖或点 ↺ 还原">🛡️ 默认装备: 武${DEFAULT_WEAPON_STATS.atk}/+${DEFAULT_WEAPON_STATS.exUp} · 防${DEFAULT_ARMOR_STATS.hp}/+${DEFAULT_ARMOR_STATS.exUp} + Lv60专饰</span>
        <div class="tabs" style="margin:0" title="切换整队面板计算方式；自动推算模式下也可在单张角色卡勾选「自填」单独覆盖">
          <button class="tab-btn ${autoBaseStats ? 'active' : ''}" style="padding:5px 10px;font-size:12px" data-team-stats-mode="auto">🧮 自动推算面板</button>
          <button class="tab-btn ${!autoBaseStats ? 'active' : ''}" style="padding:5px 10px;font-size:12px" data-team-stats-mode="custom">✏️ 自定义最终 ATK/HP</button>
        </div>
      </div>
    </div>

    <div class="tabs">${teamTabs}</div>

    <div class="card">
      <div class="card-header">
        <div class="toolbar">
          <label>阵容名称: <input type="text" id="inp-team-name" value="${esc(team.name)}" style="width:160px"></label>
          <span class="text-muted" style="font-size:12px">全队设档:</span>
          ${GROWTH_TIER_KEYS.map((tk) => `<button class="btn btn-xs" data-set-all-tier="${tk}">${tk}</button>`).join('')}
          <label>属性:
            <select class="sel-sm" data-team-filter="attr">
              <option value="">全部</option>
              ${ATTRIBUTES.map((a) => `<option value="${a}" ${flt.attr === a ? 'selected' : ''}>${a}</option>`).join('')}
            </select>
          </label>
          <label>种族:
            <select class="sel-sm" data-team-filter="race">
              <option value="">全部</option>
              ${RACES.map((r) => `<option value="${r}" ${flt.race === r ? 'selected' : ''}>${r}</option>`).join('')}
            </select>
          </label>
          <label>职业:
            <select class="sel-sm" data-team-filter="prof">
              <option value="">全部</option>
              ${PROFESSIONS.map((p) => `<option value="${p}" ${flt.prof === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
          </label>
          <label>武器:
            <select class="sel-sm" data-team-filter="attackType">
              <option value="">全部</option>
              ${ATTACK_TYPES.map((t) => `<option value="${t}" ${flt.attackType === t ? 'selected' : ''}>${TEAM_ATK_TYPE_ICON[t] || ''}${t}</option>`).join('')}
            </select>
          </label>
          <label>所属:
            <select class="sel-sm" data-team-filter="belonging">
              <option value="">全部</option>
              ${[...BELONGINGS, '所属なし'].map((b) => `<option value="${b}" ${flt.belonging === b ? 'selected' : ''}>${b}</option>`).join('')}
            </select>
          </label>
          <input type="text" id="inp-team-query" placeholder="搜角色/卡面..." value="${esc(flt.query || '')}" style="width:128px" title="按角色名、中文译名或卡面名筛选下方下拉候选">
          <span data-search-results style="display:contents">
            ${hasActiveFilter ? `<button class="btn btn-xs" id="btn-reset-team-filter" title="清空所有阵容筛选条件">重置筛选</button>` : ''}
            <span class="badge badge-blue">符合 ${charNames.length} 角色 (${charCards.length} 卡)</span>
          </span>
          ${partyAtkSummaryHtml}
          ${filledSlotCount >= 2 ? `<button class="btn btn-xs mobile-only-inline" id="btn-mobile-team-fold-all">${mobileExpandAllTeamSlots ? '▴ 仅展当前位' : '▾ 全部展开详情'}</button>` : ''}
          <button class="btn btn-xs" id="btn-reset-all-enchants" title="清除全部自定义附魔覆盖，将所有角色恢复为五职业 GOD 默认词条（ATK眩晕/SPD克制/SUP减费/HEAL超HP/DEF克制）">↺ 全员默认附魔</button>
          <button class="btn btn-xs" id="btn-clear-active-team" title="清空当前阵容的 5 名角色与 Sister（不影响其他阵容及角色附魔记忆）">🧹 清空本队</button>
        </div>
      </div>
      <div class="slot-grid-5">${slotCards}</div>
    </div>

    <div class="card">
      <div class="card-header"><h3 class="card-title">Sister 编队位（最多 2 名）</h3></div>
      <div class="ex-sister-strip is-flat">
        <div class="ex-sis-pill">
          <div class="ex-sis-head">
            <div class="ex-sis-select-wrap">
              <span class="ex-sis-slot-tag">S1</span>
              <select class="sel-sm" data-team-sister="sister1" title="${esc(team.sister1 ? (dbIndex.formatSisterLabel ? dbIndex.formatSisterLabel(team.sister1) : team.sister1) : '选择 Sister 1')}">
                <option value="">（无）</option>
                ${sisterNames.map((nm) => `<option value="${esc(nm)}" ${nm === team.sister1 ? 'selected' : ''}>${esc(dbIndex.formatSisterLabelCompact ? dbIndex.formatSisterLabelCompact(nm) : nm)}</option>`).join('')}
              </select>
              ${renderSisterPickerButton('sister1')}
            </div>
            ${sis1Obj ? `<span class="ex-sis-gauge-pill">${esc(sis1Obj.attribute)} · 槽${parseSisterLoopSpec(sis1Obj)?.chargeSpeed?.maxGauge ?? '-'}</span>` : ''}
          </div>
          ${renderSisSummary(sis1Obj)}
        </div>
        <div class="ex-sis-pill">
          <div class="ex-sis-head">
            <div class="ex-sis-select-wrap">
              <span class="ex-sis-slot-tag">S2</span>
              <select class="sel-sm" data-team-sister="sister2" title="${esc(team.sister2 ? (dbIndex.formatSisterLabel ? dbIndex.formatSisterLabel(team.sister2) : team.sister2) : '选择 Sister 2')}">
                <option value="">（无）</option>
                ${sisterNames.map((nm) => `<option value="${esc(nm)}" ${nm === team.sister2 ? 'selected' : ''}>${esc(dbIndex.formatSisterLabelCompact ? dbIndex.formatSisterLabelCompact(nm) : nm)}</option>`).join('')}
              </select>
              ${renderSisterPickerButton('sister2')}
            </div>
            ${sis2Obj ? `<span class="ex-sis-gauge-pill">${esc(sis2Obj.attribute)} · 槽${parseSisterLoopSpec(sis2Obj)?.chargeSpeed?.maxGauge ?? '-'}</span>` : ''}
          </div>
          ${renderSisSummary(sis2Obj)}
        </div>
      </div>
    </div>
  `;
}

// Shared by the damage and skill pages. Manual values are per team and per slot.
export function renderNewYearConditions(res, state) {
  const live = Boolean(res.timelineEval);
  const rows = [];
  for (const s of res.partyMeta.slots) {
    if (!s.validCard || (s.cardKey !== NEW_YEAR_PATER && s.cardKey !== NEW_YEAR_KOUREI)) continue;
    const ds = state.damage.slots[s.index];
    const act = s.timelineAction;
    const input = (field, value, label) =>
      live
        ? `<span class="ny-stat-pill"><span>${label}</span><b class="mono">${value}</b></span>`
        : `<label class="ny-inline-input"><span>${label}</span><input class="num-sm" type="number" inputmode="numeric" min="0" max="100" step="1" data-dmg-slot="${s.index}" data-field="${field}" placeholder="${value}" value="${esc(ds[field] ?? '')}"></label>`;
    if (s.cardKey === NEW_YEAR_PATER) {
      const zone = live && act && 'inkZoneAtCast' in act ? act.inkZoneAtCast : res.inkZone;
      const lv = zone?.lv ?? 0;
      const plus = s.activeSkill?.skill === 'EX2+';
      const weak = plus && res.partyMeta.distinctProfessions >= 4;
      const lane = act?.inkTarget || res.inkTarget || res.targetGlobalNum;
      const tierChip = (req, text) =>
        `<span class="ny-tier-chip${lv >= req ? ' is-on' : ''}"><b>LV${req}</b>${text}</span>`;
      const priority = !live && res.zoneConflict
        ? `<label class="ny-inline-input" title="两种区域全场互斥，只保留最后展开的一种"><span>最后展开</span>
            <select class="sel-sm" data-dmg-global="zonePriority">
              <option value="flame"${res.flameZone ? ' selected' : ''}>焔界</option>
              <option value="ink"${res.inkZone ? ' selected' : ''}>墨染</option>
            </select></label>`
        : '';
      const endInk = res.stepEndInkZone;
      const endFlame = res.stepEndFlameZone;
      const frontsLine = live
        ? `施放前起点 <span class="mono">${zone?.fronts.join(' / ') || '—'}</span> · 步末 ${endInk
          ? `<b>墨染 LV${endInk.lv}</b>（余 ${endInk.remainingCt}CT）`
          : endFlame ? `焔界（余 ${endFlame.remainingCt}CT）` : '未展开'}`
        : ds.inkInactive && !zone ? '同步时墨染未展开。手填等级或五路起点可重新设定。'
        : '留空随星级，EX2+ 计入淘春前扩；只填 LV 时五路均分，余格从敌1起分配。可用空格分隔五个起点。';
      rows.push(`<article class="ny-cond-card is-ink" data-ink-slot="${s.index}">
        <div class="ny-cond-head">
          <div class="ny-cond-id">
            <span class="ny-slot-tag">${s.index + 1}</span>
            <strong>パテル</strong>
            <span class="badge ${zone ? 'badge-purple' : 'badge-muted'}">${zone ? `敌${lane} 起点 ${zone.fronts[lane - 1]}` : res.flameZone ? '焔界生效' : '墨染未展开'}</span>
          </div>
          <div class="ny-cond-controls">
            ${priority}
            ${input('inkLv', lv, '墨染LV')}
            ${live ? '' : `<label class="ny-inline-input" title="五路分别填写展开起点（0～20），会自动计算墨染LV"><span>五路起点</span><input class="ny-fronts-inp" type="text" data-dmg-slot="${s.index}" data-field="inkFronts" placeholder="${zone?.fronts.join(' ') || (res.flameZone ? '焔界生效' : '墨染未展开')}" value="${Array.isArray(ds.inkFronts) ? esc(ds.inkFronts.join(' ')) : ''}"></label>`}
          </div>
        </div>
        <div class="ny-tier-row">
          ${tierChip(30, '加攻 +300%')}
          ${tierChip(60, 'EX2/2+ 强化 3000% / 4200%')}
          ${tierChip(90, '回 20 / 40 EX（按敌方可吸满 100 EX 估算）')}
          ${plus ? `<span class="ny-tier-chip${weak ? ' is-on' : ''}"><b>${res.partyMeta.distinctProfessions}职业</b>${weak ? `敌${lane} 弱点 1CT` : '未达4种无弱点'}</span>` : ''}
        </div>
        <div class="ny-cond-foot">${frontsLine}${res.syncedInk ? ` · 同步墨染：出手 LV ${res.syncedInk.casts.map((c, i) => res.partyMeta.slots[i].isUnisonParticipant ? c.lv : '—').join(' / ')} / 合击 LV ${res.syncedInk.unison.lv}（手改后按手填值）` : ''}</div>
      </article>`);
    } else if (s.swordDance) {
      const { renki, active, atk, critChance, ctShorten } = s.swordDance;
      const plus = s.activeSkill?.skill === 'EX2+';
      const tierChip = (req, text) =>
        `<span class="ny-tier-chip${renki >= req ? ' is-on' : ''}"><b>≥${req}</b>${text}</span>`;
      const stateDesc = live
        ? `施放时練気 ${renki}`
        : '留空随星级，剣舞入场 +30，手填为施放时实际值';
      const danceDesc = active
        ? `剣舞生效：自身 CT −${ctShorten}% · ATK +${atk}% · 暴击率 +${critChance}%（是否暴击按伤害页设置）`
        : '领队合击 3 格进入剣舞，EX2+ 每次耗 1 格，退态練気 −50';
      rows.push(`<article class="ny-cond-card is-renki" data-renki-slot="${s.index}">
        <div class="ny-cond-head">
          <div class="ny-cond-id">
            <span class="ny-slot-tag">${s.index + 1}</span>
            <strong>煌嶺</strong>
            ${live
              ? `<span class="badge ${active ? 'badge-gold' : 'badge-muted'}">${active ? '剣舞中' : '通常状态'}</span>`
              : `<label class="ny-check-pill${active ? ' is-on' : ''}"><input type="checkbox" data-dmg-slot="${s.index}" data-field="swordDance" ${active ? 'checked' : ''} ${ds.skill === 'EX2+' && s.acting ? 'disabled' : ''}><span>剣舞（EX2→EX2+）</span></label>`}
          </div>
          <div class="ny-cond-controls">
            ${input('renki', renki, '練気')}
            <span class="badge ${plus ? 'badge-gold' : 'badge-muted'} mono">EX2+ · 練気 × 60%${plus ? ` = ${renki * 60}%` : ''}</span>
          </div>
        </div>
        <div class="ny-tier-row">
          ${tierChip(25, 'EX1 CT10CT · EX2加攻 +300%')}
          ${tierChip(50, 'EX1加攻 375% · EX2暴伤 +20%')}
          ${tierChip(80, '下次EX减费 30 / 50')}
        </div>
        <div class="ny-cond-foot">${stateDesc} · ${danceDesc}</div>
      </article>`);
    }
  }
  return rows.length
    ? `<section class="ny-cond-grid${rows.length === 1 ? ' is-single' : ''}" aria-label="墨染与練気">${rows.join('')}</section>`
    : '';
}

export function renderSkillsPage(ctx) {
  const { dbIndex, state, timelineForDamage } = ctx;
  const isTlMode = state.damage.sourceMode === 'timeline' && Boolean(ctx.damageEval?.timelineEval);
  const evalRef = ctx.damageEval || ctx.baseDamageEval;
  const tlEv = isTlMode ? ctx.damageEval.timelineEval : null;
  const tlSteps = timelineForDamage?.steps || [];
  const expandedTlSet = ctx.expandedTlSkillKeys || new Set();
  const sp = state.skillSpecial;
  const team = state.teams[state.activeTeamIndex] || state.teams[0];
  const showAll = Boolean(sp.showAllCharsInSkillReg);
  const CIRCLED = ['①', '②', '③', '④', '⑤'];

  // Build fixed current-party options: 5 team members + 2 equipped Sisters
  const partyOptions = [];
  const partyKeySet = new Set();
  const charOccurCount = new Map();
  for (const m of team.members) {
    if (m.char && m.face) charOccurCount.set(m.char, (charOccurCount.get(m.char) || 0) + 1);
  }
  team.members.forEach((m, idx) => {
    if (m.char && m.face) {
      const k = `${m.char}|${m.face}`;
      if (!partyKeySet.has(k)) {
        partyKeySet.add(k);
        const charLbl = dbIndex.formatCharLabelCompact ? dbIndex.formatCharLabelCompact(m.char) : m.char;
        const needFace = (charOccurCount.get(m.char) || 0) > 1;
        const cObj = dbIndex.cardByKey.get(k);
        const faceHint = needFace ? `·${cObj?.titleZh || m.face}` : '';
        partyOptions.push({ key: k, label: `${CIRCLED[idx]} ${charLbl}${faceHint}`, char: m.char, face: m.face });
      }
    }
  });
  if (team.sister1) {
    const k = `シスター|${team.sister1}`;
    if (!partyKeySet.has(k)) {
      partyKeySet.add(k);
      const sLbl = dbIndex.formatSisterLabelCompact ? dbIndex.formatSisterLabelCompact(team.sister1) : team.sister1;
      partyOptions.push({ key: k, label: `S1 · ${sLbl}`, char: 'シスター', face: team.sister1 });
    }
  }
  if (team.sister2) {
    const k = `シスター|${team.sister2}`;
    if (!partyKeySet.has(k)) {
      partyKeySet.add(k);
      const sLbl = dbIndex.formatSisterLabelCompact ? dbIndex.formatSisterLabelCompact(team.sister2) : team.sister2;
      partyOptions.push({ key: k, label: `S2 · ${sLbl}`, char: 'シスター', face: team.sister2 });
    }
  }

  const teamOptions = state.teams
    .map((t, idx) => `<option value="${idx}" ${idx === state.activeTeamIndex ? 'selected' : ''}>${esc(t.name)}</option>`)
    .join('');

  const allCharNames = ['シスター', ...new Set(dbIndex.db.cards.filter((c) => !c.isSister).map((c) => c.name))];
  let offPartyCount = 0;

  // Build timeline-mode live skill cards (1:1 synced with 伤害计算's exact timelineEval!)
  let mainSkillCardHtml = '';
  if (isTlMode && tlEv) {
    const stepOpts = tlSteps
      .map((st) => {
        const acts = (st.actions || []).map((a) => `${CIRCLED[a.slotIdx] || ''}${a.char}:${a.executed}`).join(' ');
        const sel = st.step === tlEv.evalStep ? 'selected' : '';
        return `<option value="${st.step}" ${sel}>#${st.step} (T${st.totalCt}CT) · ${esc(acts || '无行动')}</option>`;
      })
      .join('');

    // Group buffEntries by (phase + sourceLabel) so each skill appears as one clean card matching 技能登记 style
    const skillGroups = [];
    const groupByKey = new Map();
    for (const be of tlEv.buffEntries || []) {
      const skGroupKey = `${be.phase}|${be.sourceLabel}`;
      let grp = groupByKey.get(skGroupKey);
      if (!grp) {
        grp = {
          key: skGroupKey,
          sourceLabel: be.sourceLabel,
          phase: be.phase,
          totalCasts: be.totalCasts,
          liveLayers: be.liveLayers,
          minRemCt: be.minRemCt,
          maxRemCt: be.maxRemCt,
          entries: [],
        };
        groupByKey.set(skGroupKey, grp);
        skillGroups.push(grp);
      }
      grp.totalCasts = Math.max(grp.totalCasts, be.totalCasts);
      grp.liveLayers = Math.max(grp.liveLayers, be.liveLayers);
      if (be.minRemCt != null) grp.minRemCt = grp.minRemCt == null ? be.minRemCt : Math.min(grp.minRemCt, be.minRemCt);
      if (be.maxRemCt != null) grp.maxRemCt = grp.maxRemCt == null ? be.maxRemCt : Math.max(grp.maxRemCt, be.maxRemCt);
      grp.entries.push(be);
    }

    const fmtPct = (v) => (Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100));
    const phaseTag = (p) =>
      p === 'passive'
        ? '<span class="badge badge-green">Sister编队</span>'
        : p === 'passive_stack'
        ? '<span class="badge badge-green">Sister被动</span>'
        : p === 'state'
        ? '<span class="badge badge-gold">固有状态</span>'
        : p === 'pre' || p === 'post' || p === 'post_unison'
        ? '<span class="badge badge-blue">Sister主动</span>'
        : '<span class="badge">EX轴施放</span>';

    const tlCardsHtml = skillGroups
      .map((grp, gi) => {
        const isAlive = grp.entries.some((e) => e.liveLayers > 0);
        const expanded = expandedTlSet.has(grp.key);
        const pills = grp.entries
          .map((e) => {
            const alive = e.liveLayers > 0;
            return `<span class="badge ${alive ? 'badge-blue' : ''}" style="${alive ? '' : 'opacity:0.55'}">${esc(e.type)} ${alive ? `+${fmtPct(e.liveContrib)}%` : '已过期'}</span>`;
          })
          .join(' ');
        const layerBadge =
          grp.phase === 'passive'
            ? '<span class="badge badge-green">常驻</span>'
            : grp.phase === 'passive_stack'
            ? `<span class="badge badge-green">永续 ×${grp.liveLayers}层</span>`
            : grp.phase === 'state'
            ? `<span class="badge badge-gold">${esc(grp.entries[0]?.durationLabel || '状态')}</span>`
            : `<span class="mono" style="font-size:12px">存活 <strong>${grp.liveLayers}</strong>/${grp.totalCasts}次</span>`;
        const remBadge =
          grp.minRemCt != null && isAlive
            ? `<span class="mono text-green" style="font-size:11.5px">余${grp.minRemCt === grp.maxRemCt ? grp.minRemCt : `${grp.minRemCt}～${grp.maxRemCt}`}CT</span>`
            : '';

        const detailHtml = expanded
          ? `<div class="skill-eff-grid">
              ${grp.entries
                .map((e) => {
                  const alive = e.liveLayers > 0;
                  const remTxt = !alive
                    ? '已过期'
                    : e.minRemCt != null
                    ? e.minRemCt === e.maxRemCt
                      ? `余 ${e.minRemCt}CT`
                      : `余 ${e.minRemCt}～${e.maxRemCt}CT`
                    : e.durationLabel;
                  const formulaTxt =
                    e.sampleVal != null && e.sampleRef != null && e.sampleRef !== 1
                      ? `${fmtPct(e.sampleVal)}% × ${fmtPct(e.sampleRef)} = ${fmtPct(e.samplePerCast)}%`
                      : `${fmtPct(e.samplePerCast)}%`;
                  return `<div class="skill-eff-box" style="${alive ? '' : 'opacity:0.6'}">
                    <div class="field-row" style="margin-bottom:4px">
                      <strong>${esc(e.type)}</strong>
                      <span class="badge ${alive ? 'badge-green' : ''}">${alive ? `当前 +${fmtPct(e.liveContrib)}%` : '0% (已过期)'}</span>
                    </div>
                    <div class="field-row"><span class="text-muted">单层口径</span><span class="mono">${formulaTxt}</span></div>
                    <div class="field-row"><span class="text-muted">存活层数 / 持续</span><span class="mono">${e.liveLayers}/${e.totalCasts} · ${esc(e.durationLabel)} (${esc(remTxt)})</span></div>
                    <div class="field-row"><span class="text-muted">覆盖对象</span><span>${esc(e.conditionLabel || '全队')}</span></div>
                  </div>`;
                })
                .join('')}
            </div>`
          : '';

        return `<div class="skill-rec-card" style="${isAlive ? '' : 'opacity:0.55'}">
          <div class="skill-rec-head">
            <span class="mono text-muted" style="width:22px">#${gi + 1}</span>
            ${phaseTag(grp.phase)}
            <strong class="sk-tl-source" title="${esc(grp.sourceLabel)}">${esc(grp.sourceLabel)}</strong>
            ${layerBadge}
            ${remBadge}
            <div style="flex:1;display:flex;flex-wrap:wrap;gap:4px">${pills}</div>
            <button class="btn btn-xs" data-sk-tl-expand="${esc(grp.key)}">${expanded ? '收起' : '明细'}</button>
          </div>
          ${detailHtml}
        </div>`;
      })
      .join('');

    mainSkillCardHtml = `
      <div class="card" style="border-color:rgba(99,140,255,0.45)">
        <div class="card-header" style="margin-bottom:8px">
          <div>
            <h3 class="card-title">⚡ EX 轴实时生效技能与 Buff（与「伤害计算」1:1 实时同步 · 节点 #${tlEv.evalStep} / T=${tlEv.evalCt}CT）</h3>
            <div class="text-muted" style="font-size:11.5px">当前「伤害计算」处于 EX 轴实时 CT 模式，此处直接展示该节点全部生效/过期技能与实时层数；如需手改次数、目标或条件覆盖，点右侧「拷贝到手动表并编辑」。</div>
          </div>
          <div class="toolbar" style="gap:6px">
            <button class="btn btn-xs" id="btn-dmg-tl-prev" ${tlEv.evalStep <= 1 ? 'disabled' : ''}>◀ 上步</button>
            <select class="sel-sm" id="sel-dmg-tl-step" style="max-width:250px">${stepOpts}</select>
            <button class="btn btn-xs" id="btn-dmg-tl-next" ${tlEv.evalStep >= tlEv.totalSteps ? 'disabled' : ''}>下步 ▶</button>
            <button class="btn btn-xs btn-gold" id="btn-skills-copy-tl-to-manual" title="将当前 EX 轴的技能/觉醒状态/Sister主动拷贝到手动技能表，并切换伤害计算为「手动技能表」模式">📝 拷贝到手动表并编辑</button>
          </div>
        </div>
        ${tlCardsHtml || '<div class="text-muted">当前排轴节点暂无生效 Buff / 技能。</div>'}
        <div style="margin-top:10px;padding-top:8px;border-top:1px dashed var(--border);display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:12px">
          <span class="text-muted">已保存的手动技能表记录：<strong>${state.skillRecords.length}</strong> 条（切换上方「📝 手动技能表」即可自由增删改并实时联动算伤）</span>
          <div class="toolbar" style="gap:6px">
            <button class="btn btn-xs" data-nav="exloop">⚡ 调整 EX 轴</button>
            <button class="btn btn-xs btn-primary" data-nav="damage">🎯 查看伤害计算</button>
          </div>
        </div>
      </div>
    `;
  } else {
    const recCards = state.skillRecords
      .map((rec, ri) => {
        const curPairKey = rec.char && rec.face ? `${rec.char}|${rec.face}` : '';
        const isOffParty = Boolean(curPairKey && !partyKeySet.has(curPairKey));
        if (isOffParty) offPartyCount++;

        const faces = rec.char ? dbIndex.cardsByName.get(rec.char) || [] : [];
        const skList = rec.char && rec.face ? dbIndex.skillsByCard.get(`${rec.char}|${rec.face}`) || [] : [];
        const ev = evalRef.evaluatedRecords[ri];
        const expanded = Boolean(rec._expanded);

        const isRecZeroUses = rec.uses !== '' && rec.uses != null && Number(rec.uses) === 0;
        const isExplicitEnlZero =
          isRecZeroUses &&
          rec.char === 'メルエル《極光》' &&
          rec.face === 'サーヴァントノヴァ' &&
          /^天啓LV\d+$/.test(String(rec.skill || ''));
        const isSyncInvalidated = Boolean(ev?.invalidated || rec._syncMeta?.invalidated);
        const festiveMetaPill =
          rec.skill === '祝祭礼物' && rec._syncMeta?.kind === 'festive_present'
            ? isSyncInvalidated
              ? `<span class="badge badge-red" title="${esc(ev?.invalidReason || rec._syncMeta.invalidReason || '原受礼人已离队或变更，请重新同步 EX 轴')}">⚠️ 🎁 ${esc(rec._syncMeta.char || `槽${(rec._syncMeta.slotIdx ?? 0) + 1}`)} 已失效（请重新同步）</span>`
              : `<span class="badge badge-gold" title="来自 EX 轴同步的祝祭礼物接触加攻（定向绑定至槽${(rec._syncMeta.slotIdx ?? 0) + 1} ${esc(rec._syncMeta.char || '')}，换位自动跟随）">🎁 槽${(rec._syncMeta.slotIdx ?? 0) + 1} ${esc(rec._syncMeta.char || '')}${rec._syncMeta.remainingCt != null ? ` · 余${rec._syncMeta.remainingCt}CT` : ''}</span>`
            : rec._syncMeta?.kind === 'sister_target_slots'
            ? (() => {
                const liveTgts = (rec._syncMeta.targets || []).filter((t) => t && !t.invalidated && state.teams[state.activeTeamIndex]?.members?.[t.slotIdx]?.char === t.char);
                if (isSyncInvalidated || liveTgts.length === 0) {
                  return `<span class="badge badge-red" title="${esc(ev?.invalidReason || rec._syncMeta.invalidReason || '原同步前2位目标已离队，请重新同步')}">⚠️ 🎯 原前2位目标已失效（请重新同步）</span>`;
                }
                const lbl = liveTgts.map((t) => `槽${t.slotIdx + 1}:${t.char}`).join(' / ');
                return `<span class="badge badge-gold" title="来自 EX 轴触发瞬间的「前2位」目标名单（仅对这些成员生效）">🎯 ${esc(lbl)}</span>`;
              })()
            : '';
        const summaryPills = isExplicitEnlZero
          ? `<span class="badge badge-gold" title="显式将天啓锁定为 LV0（覆盖默认满级 LV10，EX1 加攻 30%、不补满级晕伤）；删除此行将恢复默认满级 LV10">天啓 LV0（显式覆盖默认满级）</span>`
          : festiveMetaPill +
            (ev?.slots || [])
              .map((sl) =>
                sl.layers === 0
                  ? `<span class="badge badge-muted" title="${isSyncInvalidated ? esc(ev?.invalidReason || '原绑定目标已离队或变更，未计入伤害') : isRecZeroUses ? '当前次数为 0，未计入伤害' : '该子效果在同步节点已过期（叠加上限=0），不计入当前伤害'}">${esc(sl.type)} ${isSyncInvalidated ? '0%(已失效)' : isRecZeroUses ? '0%(未生效)' : '0%(已过期)'}</span>`
                  : `<span class="badge ${sl.contrib > 0 ? 'badge-blue' : ''}">${esc(sl.type)} ${sl.contrib}%</span>`
              )
              .join(' ');

        const effBoxes = expanded
          ? ev?.slots?.length
            ? `<div class="skill-eff-grid">
                ${ev.slots
                  .map((sl) => {
                    const ovr = (rec.overrides && rec.overrides[sl.slot]) || {};
                    return `<div class="skill-eff-box">
                      <div class="field-row" style="margin-bottom:4px">
                        <strong>槽${sl.slot} · ${esc(sl.type)}</strong>
                        <span class="badge ${sl.layers === 0 ? 'badge-muted' : 'badge-green'}">${sl.layers === 0 ? '0% (0层·已过期)' : `贡献 ${sl.contrib}% (${sl.layers}层)`}</span>
                      </div>
                      <div class="field-row"><label>参照数 (自动:${sl.refDefault})</label><input type="number" class="num-xs" placeholder="自动" data-sk-ovr="${ri}" data-slot="${sl.slot}" data-field="ref" value="${ovr.ref ?? ''}"></div>
                      <div class="field-row"><label>条件 (默认:${esc(sl.conditionDefault || '全队')})</label><input type="text" style="width:110px;font-size:11.5px" placeholder="自动" data-sk-ovr="${ri}" data-slot="${sl.slot}" data-field="cond" value="${esc(ovr.cond ?? '')}"></div>
                      <div class="field-row"><label>叠加上限 (空=持续CT)</label><input type="number" class="num-xs" placeholder="自动" data-sk-ovr="${ri}" data-slot="${sl.slot}" data-field="cap" value="${ovr.cap ?? ''}"></div>
                    </div>`;
                  })
                  .join('')}
              </div>`
            : `<div class="skill-eff-grid"><div class="text-muted" style="font-size:12px">该技能无可调 Buff / Debuff 效果槽（或尚未选择有效技能）</div></div>`
          : '';

        const recCardObj = curPairKey ? dbIndex.cardByKey.get(curPairKey) : null;
        const recTip = curPairKey
          ? rec.char === 'シスター'
            ? `Sister · ${dbIndex.formatSisterLabel ? dbIndex.formatSisterLabel(rec.face) : rec.face}`
            : `${dbIndex.formatCharLabel ? dbIndex.formatCharLabel(rec.char) : rec.char} · ${rec.face}${recCardObj?.titleZh ? `（${recCardObj.titleZh}）` : ''}`
          : '固定为当前阵容 5 人与 2 名 Sister，一步直选';
        const selectorHtml = showAll
          ? `<select class="sel-sm sk-char-sel" data-sk-rec="${ri}" data-field="char" title="${esc(rec.char ? (dbIndex.formatCharLabel ? dbIndex.formatCharLabel(rec.char) : rec.char) : '选择角色')}">
              <option value="">（角色）</option>
              ${allCharNames.map((n) => `<option value="${esc(n)}" ${n === rec.char ? 'selected' : ''}>${esc(dbIndex.formatCharLabelCompact ? dbIndex.formatCharLabelCompact(n) : n)}</option>`).join('')}
            </select>
            <select class="sel-sm sk-face-sel" data-sk-rec="${ri}" data-field="face" title="${esc(rec.face ? `${rec.face}${recCardObj?.titleZh ? `（${recCardObj.titleZh}）` : ''}` : '选择卡面')}">
              <option value="">（卡面）</option>
              ${faces.map((c) => `<option value="${esc(c.title)}" ${c.title === rec.face ? 'selected' : ''}>${esc(c.titleZh && c.titleZh !== c.title ? `${c.title}（${c.titleZh}）` : c.title)}</option>`).join('')}
            </select>`
          : `<select class="sel-sm sk-pair-sel" data-sk-rec-pair="${ri}" title="${esc(recTip)}">
              <option value="">（选择当前阵容角色 / Sister）</option>
              ${
                isOffParty
                  ? `<option value="${esc(curPairKey)}" selected>⚠️ 非本队 · ${esc(rec.char === 'シスター' ? (dbIndex.formatSisterLabelCompact ? dbIndex.formatSisterLabelCompact(rec.face) : rec.face) : (dbIndex.formatCharLabelCompact ? dbIndex.formatCharLabelCompact(rec.char) : rec.char))}</option>`
                  : ''
              }
              ${partyOptions
                .map((opt) => `<option value="${esc(opt.key)}" ${opt.key === curPairKey ? 'selected' : ''}>${esc(opt.label)}</option>`)
                .join('')}
            </select>`;

        return `<div class="skill-rec-card" style="${isOffParty ? 'border-color:var(--amber)' : ''}">
          <div class="skill-rec-head">
            <span class="mono text-muted" style="width:22px">#${ri + 1}</span>
            ${selectorHtml}
            <select class="sel-sm" data-sk-rec="${ri}" data-field="skill" style="max-width:130px">
              <option value="">（技能）</option>
              ${
                rec.char === 'ヴィーナス' && rec.face === '祝祭のフィクサー' && rec.skill === '祝祭礼物'
                  ? `<option value="祝祭礼物" selected>祝祭礼物（接触加攻）</option>`
                  : ''
              }
              ${skList.map((s) => `<option value="${esc(s.skill)}" ${s.skill === rec.skill ? 'selected' : ''}>${esc(s.skill)}</option>`).join('')}
            </select>
            <label style="font-size:12px">次数:<input type="number" min="0" class="num-xs" data-sk-rec="${ri}" data-field="uses" value="${rec.uses ?? ''}" placeholder="1"></label>
            <label style="font-size:12px">目标:<input type="text" style="width:72px;font-size:12px" data-sk-rec="${ri}" data-field="target" value="${esc(rec.target || '自动')}"></label>
            <div style="flex:1;display:flex;flex-wrap:wrap;gap:4px">${summaryPills}</div>
            <button class="btn btn-xs" data-sk-expand="${ri}">${expanded ? '收起' : '明细'}</button>
            <button class="btn btn-xs btn-danger" data-sk-del="${ri}">删</button>
          </div>
          ${effBoxes}
        </div>`;
      })
      .join('');

    mainSkillCardHtml = `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">📝 手动技能登记列表 (${state.skillRecords.length} / 30 · 实时驱动「伤害计算」)</h3>
          <div class="toolbar" style="gap:8px;font-size:12px">
            <button class="btn btn-primary btn-xs" id="btn-add-skill-rec" ${state.skillRecords.length >= 30 ? 'disabled' : ''}>+ 新增技能</button>
            <button class="btn btn-xs" id="btn-import-team-skills">一键加入本队</button>
            <button class="btn btn-xs btn-gold" id="btn-sync-tl-to-skills" title="用当前 EX 轴结果覆盖本手动技能表">⚡ 从EX轴导入</button>
            ${offPartyCount > 0 ? `<button class="btn btn-xs btn-danger" id="btn-prune-offparty-skills">🧹 清理 ${offPartyCount} 条非本队</button>` : ''}
            <label style="display:inline-flex;align-items:center;gap:4px" title="默认仅显示当前阵容 5 人 + 2 名 Sister；勾选后可从全库 300+ 角色自由选择">
              <input type="checkbox" data-sksp-bool="showAllCharsInSkillReg" ${showAll ? 'checked' : ''}> 解锁全库角色
            </label>
          </div>
        </div>
        ${
          (evalRef.autoSisterEffects && evalRef.autoSisterEffects.length > 0) || evalRef.autoEnlightenment
            ? `<div style="margin-bottom:10px;padding:7px 10px;border-radius:8px;background:var(--green-soft);border:1px solid var(--border);font-size:12px;display:flex;flex-wrap:wrap;align-items:center;gap:6px">
                <strong>🌟 已自动套用常驻/默认满级效果（无需手工登记，若手工登记会自动去重）:</strong>
                ${(evalRef.autoSisterEffects || [])
                  .map(
                    (ae) =>
                      `<span class="badge badge-green">${esc(ae.face)}: ${ae.slots.map((sl) => `${esc(sl.type)}+${Number.isInteger(sl.contrib) ? sl.contrib : Math.round(sl.contrib * 100) / 100}%${sl.refUsed !== 1 ? `(${sl.value}%×${sl.refUsed})` : ''}`).join(' / ')}</span>`
                  )
                  .join('')}
                ${
                  evalRef.autoEnlightenment
                    ? `<span class="badge badge-gold">✨ ${esc(evalRef.autoEnlightenment.char)} 天啓LV${evalRef.autoEnlightenment.lv}（默认满级：晕伤+${evalRef.autoEnlightenment.stunBonus}% / EX1加攻50%）</span>`
                    : ''
                }
              </div>`
            : ''
        }
        ${recCards || '<div class="text-muted">暂无登记技能，点击上方「+ 新增技能」、「一键加入本队」或「⚡ 从EX轴导入」。</div>'}
      </div>
    `;
  }

  return `
    <div class="page-header page-header-stacked">
      <div>
        <h1 class="page-title">✨ 技能与 Buff 登记</h1>
        <p class="page-desc">${
          isTlMode
            ? '与「伤害计算」共享模式：EX 轴实时 CT 模式实时展示排轴生效技能与层数，可一键拷贝到手动表编辑。'
            : '与「伤害计算」共享模式：手动技能表模式任意增删改与明细覆写均实时同步到伤害计算。'
        }</p>
      </div>
      <div class="toolbar">
        <div class="tabs" style="margin:0">
          <button class="tab-btn ${isTlMode ? 'active' : ''}" style="padding:5px 10px;font-size:12px" data-dmg-source="timeline" title="与伤害计算同步使用 EX 循环排轴的真实 CT 持续时间与覆盖">⚡ EX轴实时CT</button>
          <button class="tab-btn ${!isTlMode ? 'active' : ''}" style="padding:5px 10px;font-size:12px" data-dmg-source="manual" title="使用下方手动技能登记表直接计算伤害（Excel 2.1.5 口径）">📝 手动技能表</button>
        </div>
        <label>阵容: <select id="sel-active-team" class="sel-sm">${teamOptions}</select></label>
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战轮次（全站同步）">轮次
          <select class="sel-sm" data-raid="round">
            <option value="r1" ${(state.raid?.round || 'r1') === 'r1' ? 'selected' : ''}>R1</option>
            <option value="r2" ${state.raid?.round === 'r2' ? 'selected' : ''}>R2</option>
            <option value="r3" ${state.raid?.round === 'r3' ? 'selected' : ''}>R3</option>
          </select>
        </label>
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战有利条件1（全站同步）">有利1
          <select class="sel-sm" data-raid="adv1">
            ${['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'].map((v) => `<option value="${v}" ${(state.raid?.adv1 || '') === v ? 'selected' : ''}>${v || '无'}</option>`).join('')}
          </select>
        </label>
        <label style="display:inline-flex;align-items:center;gap:3px;font-size:12px" title="总力战有利条件2（全站同步）">有利2
          <select class="sel-sm" data-raid="adv2">
            ${['', '光', '闇', '炎', '水', '雷', '人間', '神族', '魔族'].map((v) => `<option value="${v}" ${(state.raid?.adv2 || '') === v ? 'selected' : ''}>${v || '无'}</option>`).join('')}
          </select>
        </label>
        <button class="btn btn-sm btn-primary" data-nav="damage">🎯 查看伤害</button>
      </div>
    </div>

    ${renderNewYearConditions(evalRef, state)}
    ${mainSkillCardHtml}

    <div class="card">
      <div class="card-header"><h3 class="card-title">特殊状态与全队标记总览（实时联动伤害计算）</h3></div>
      <div class="toolbar" style="margin-bottom:10px">
        <label title="${esc(
          `主属性 ${evalRef.partyMeta.effectiveMainAttrCount}` +
            (evalRef.partyMeta.subAttrAddedCount ? ` + 副属性新增 ${evalRef.partyMeta.subAttrAddedCount}` : '') +
            (evalRef.partyMeta.attrCountFromAcc ? ` + 饰品 ${evalRef.partyMeta.attrCountFromAcc} (${(evalRef.partyMeta.accAttrCards || []).map((c) => c.char).join('、')})` : '') +
            (evalRef.partyMeta.attrCountFromSkills ? ` + 技能 ${evalRef.partyMeta.attrCountFromSkills}` : '')
        )}">主属性种类数 (自动 ${evalRef.partyMeta.autoMainAttrCount}${
          evalRef.partyMeta.subAttrAddedCount ? `+副${evalRef.partyMeta.subAttrAddedCount}` : ''
        }${
          evalRef.partyMeta.attrCountFromAcc
            ? `+饰品${evalRef.partyMeta.attrCountFromAcc}[${esc((evalRef.partyMeta.accAttrCards || []).map((c) => c.char).join('/'))}]`
            : ''
        }${
          evalRef.partyMeta.attrCountFromSkills ? `+技${evalRef.partyMeta.attrCountFromSkills}` : ''
        } → 异属性总计数 <strong>${evalRef.partyMeta.totalAttrCount}/6</strong>):
          <input type="number" min="1" max="6" placeholder="自动" class="num-xs" data-sksp="attrCountManual" value="${sp.attrCountManual ?? ''}">
        </label>
        <label>自动判断前提:
          <select class="sel-sm" data-sksp="autoPrereq">
            <option value="是" ${sp.autoPrereq !== '否' ? 'selected' : ''}>是</option>
            <option value="否" ${sp.autoPrereq === '否' ? 'selected' : ''}>否</option>
          </select>
        </label>
        <label>治疗驱动状态:
          <span class="badge ${evalRef.healDrive.active ? 'badge-green' : ''}">${evalRef.healDrive.active ? `已激活 (+${evalRef.healDrive.atkBonus}% ATK · ${evalRef.healDrive.layers}层)` : '未激活'}</span>
        </label>
        <label>单技能上限: <input type="number" min="0" placeholder="25" class="num-xs" data-sksp="healDriveCap" value="${sp.healDriveCap ?? ''}"></label>
        <label>敌 EX 槽: <input type="number" min="0" class="num-xs" data-sksp="enemyExGauge" value="${sp.enemyExGauge ?? 0}"></label>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>覆盖项</th>
              ${evalRef.partyMeta.slots.map((s, i) => `<th>${i + 1}. ${esc(s.char || '空')}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>副属性覆盖 (空=自动)</td>
              ${[0, 1, 2, 3, 4]
                .map((i) => {
                  const cur = sp.subAttrManual?.[i] || '';
                  const eff = evalRef.partyMeta.slots[i]?.effectiveSubAttr || '无';
                  return `<td><select class="sel-sm" data-sksp-arr="subAttrManual" data-idx="${i}">
                    <option value="">自动 (${esc(eff)})</option>
                    ${ATTRIBUTES.map((a) => `<option value="${a}" ${cur === a ? 'selected' : ''}>${a}</option>`).join('')}
                  </select></td>`;
                })
                .join('')}
            </tr>
            <tr>
              <td>神属性覆盖 (空=自动)</td>
              ${[0, 1, 2, 3, 4]
                .map((i) => {
                  const cur = sp.godManual?.[i] || '';
                  const eff = evalRef.partyMeta.slots[i]?.effectiveGod ? '神' : '无';
                  return `<td><select class="sel-sm" data-sksp-arr="godManual" data-idx="${i}">
                    <option value="">自动 (${eff})</option>
                    <option value="神" ${cur === '神' ? 'selected' : ''}>神</option>
                    <option value="无" ${cur === '无' ? 'selected' : ''}>无</option>
                  </select></td>`;
                })
                .join('')}
            </tr>
            <tr>
              <td>敌 1～5 标记合计% (去重后)</td>
              ${evalRef.enemyMarkTotals.map((v, i) => `<td class="mono">敌${i + 1}: <strong>${v}%</strong></td>`).join('')}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}
