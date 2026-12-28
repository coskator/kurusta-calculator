# クルスタ伤害计算器 (Kurusta Calculator)

《ティンクルスターナイツ（星骑士 / クルスタ）》原生 Web / 单文件离线伤害、EX 循环排轴与总力战计算器（当前版本 **v3.3.3**）。

- **作者 / 维护**：科斯卡特（[Coskat](https://github.com/coskator)）
- **在线直接使用（GitHub Pages）**：https://coskator.github.io/kurusta-calculator/
- **单文件离线版下载（双击浏览器即用）**：[GitHub Releases](https://github.com/coskator/kurusta-calculator/releases/latest)

## 主要特性

- **双模式伤害计算**：支持「EX 轴实时 CT」与「手动技能表」双模式，覆盖全乘区、合击增幅、副属性/神属性、标记/易伤/暴伤、星级专属能力及总力战机制减伤。
- **EX 循环与稳态周期快检**：逐 CT 实时时间轴推演（含 Sister 自动/手动触发、全库拉条与 AND/副属性/敌方降攻/隐身门控、Unison 合流等待、蓄力与冷却硬拦截、单步随机 CT 概率、祝祭状态/礼物/聖鐘LV、角色卡所属势力标签与盾内 CT 标注）以及稳态永动周期快检与 60 步实跑验算。
- **总力战削盾与分数**：支持提前破盾自动直转（盾间/盾后 1CT）、1~10CT 自定义护盾轴长与 EX 循环实时联动对齐，严格区分总力战有利削盾（×10）与 0RUSH 规则。
- **内置全量双语资料库**：收录 305 张角色卡面（含 ★3~C3 成长、Lv60 专饰与星级专属能力）、961 条技能规范中文译文与 78 位 Sister，支持中/日文检索与本地 JSON 备份迁移。
- **零外部依赖单文件产物**：纯 ES 模块源码，无需安装任何第三方 npm 包，一键打包为自包含单文件 HTML，支持 `file://` 双击离线运行与手机/桌面/原生 4K 多分辨率自适应。

## 配装与排轴

- 在「阵容配置」或「EX 循环」的 S1、S2 旁点「筛选」，按中日文名字、别称、效果或触发条件搜索。多个词用空格分开，可叠加属性、种族、充能速度和效果分类。点「选用」只更换目标槽，取消或按 Esc 原样返回。也可继续用下拉框直选或清空。
- 在「阵容配置」勾选暴伤衣或魔法角色的扫帚。扫帚的暴击率仅供参考，是否暴击仍由伤害页指定。暴伤衣的 10% 暴伤与技能加成相加。换装保留专饰和手填差额，手填最终 ATK、HP 时需自行调整面板。
- 恶戏麦因每次施放 EX2+ 后觉醒槽清零，之后每次施放普通 EX1 或 EX2 攒 1 格。阵容页与 EX 循环页可按队设置回费。实际施放 EX2+ 后，默认按每名敌人各触发一次、吸满 30 EX 估算，每名敌人回复 6 EX，下一步可用。敌人未接触炸弹或费用不足时可关闭估算。
- 一体化排轴显示圣沙和恶戏麦因的觉醒槽变化。总力战削盾页标明是否由合击破盾，合击破盾时显示合击前的余盾。

## 2026-12-28 角色上修

v3.3.3 按 [las-ely 角色检索](https://las-ely.net/klestar/) 中已有卡面的变动更新 22 条 EX 技能，并用[游戏官方上修公告](https://prod-dmmpcr.twinkle-star-knights.com/proxy/bottom/info/detail?game_token=&info_id=26122903)核对技能 Lv10 和 6 件专饰的满级效果。角色和技能总数保持不变。

- 在「伤害计算」中按敌号分别填写 1～5 名敌人的ノーツ。各队独立保存，切换攻击目标不改变数值。减少敌人数会隐藏多出的输入框，恢复人数后原值仍在。旧版单值只迁移到旧档的有效目标。
- 泳装莎夏 EX2 对目标及左右各两格内的敌人分别计算。每个命中敌人的ノーツ为 0～10 时按 675%，留空、无效或超过 10 时按 450%。显式填 0 与留空不同。使用「敌人数覆盖」时，按该角色的实际目标与命中范围显示分档。帯電和百合の花仍只读取全局选中目标。
- 手动与 EX 轴实时模式按相同规则汇总逐敌伤害，分数页使用对应模式的伤害合计。泳装莎夏单独施放 EX2 且没有存活增益时，也能同步当前步到手动模式，保留手动登记。
- 泳装安娜的 EX2 给暗属性队友增加 327% ATK，每名暗属性队友再增加 45%。塞德娜的 EX2 按所属势力ネビュラ统计人数。希尔薇和齐格的「种族或属性」人数判定中，同一人满足两项也只计一次。

## 本地运行与构建

需要 Node.js 20+（无第三方依赖，无需 `npm install`）：

```bash
# 运行全部引擎单元测试
npm test

# 仅在独立副本内构建，输出至 dist/index.html
npm run build
```

在 wb 工作区内，打包器检测到上级目录的 `.クルスタ_简化版.ref` 后还会写根目录 HTML 和已有的 Android 资源。仅验收 Web 时请复制项目到没有该目录的隔离位置再打包。

## 离线更新 Web 数据

从 `kurusta-web` 目录运行。数据重建另需 Python 3.10+、openpyxl、上级目录的正式工作簿与 `.クルスタ_简化版.ref`。默认按数值版本选择上级目录中最新的 `クルスタ伤害计算器verX.Y.Z.xlsx`，支持 `--workbook 文件路径`。无参数只检查输入，候选文件请写到工作区的 `outputs/` 或工作区外。

```powershell
$py = "$HOME\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
& $py -B tools/build_data.py --output ../outputs/web-review/database.json
& $py -B tools/translate_skills.py --database ../outputs/web-review/database.json
& $py -B -m unittest discover -s tests -v
npm test
# 人工逐键审查差异、备份并同步 data/database.json 后校验
& $py -B tools/build_data.py --check
```

- 构建使用工作簿的角色库、技能库、参考快照与本地缓存。Sister 详情取自参考快照的 `sister.json`。根目录旧库不参与构建。缺输入、重复键、降级面板或修订冲突会中止生成。
- 12 月 28 日上修的原文和数值保存在 `data/balance_20261228.json`。构建时由 `tools/balance_20261228.py` 按卡面和技能键核对后应用，支持断网重建。以后更新工作簿或 Wiki 缓存时，若同一字段出现未收录的新值，请先与 las-ely 和公告核对，再调整修订记录，避免重复计入专饰。
- `tools/web_rules.py` 记录 Web 独有技能、ID 和排列规则。中文人工校订保存在 `data/translation_overrides.json`，以日文原文校验。新增技能或改原文时，先用 `build_data.py --draft-translations ../outputs/web-review/zh.json` 生成译文候选，审核后用 `--translations ../outputs/web-review/zh.json` 配合 `--output` 重建，同步审核通过的译文源与数据库。
- `wikiStatsCount` 统计 Wiki 总表的不同编号，`wikiMaxStatsCount` 按满级面板的卡面键计数。两张クロト共用编号 `006001`。循环覆盖按最终技能各效果列表是否非空计数，中文覆盖按非空译文计数。
- 版本取自 `package.json`，同步 `src/engine/constants.js` 的 `APP_VERSION` 和 `DATA_DATE`。发布日取自 `src/changelog.js` 最新条目，写入 `builtAt`，跨日重建结果保持一致。

## 目录结构

```text
src/
  engine/       伤害、总力战与 EX 循环核心纯函数引擎
  ui/           各工作台视图（EX 循环 / 伤害计算 / 阵容与技能 / 总力战与资料库）
  state.js      本地状态管理、存档迁移与备份导入导出
  changelog.js  版本更新日志
data/
  database.json 角色、技能、专饰与 Sister 结构化数据
tools/
  build.mjs     零依赖单文件 HTML 打包脚本
tests/          Node 原生 test runner 回归测试集
```
