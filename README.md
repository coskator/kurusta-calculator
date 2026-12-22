# クルスタ伤害计算器 (Kurusta Calculator)

《ティンクルスターナイツ（星骑士 / クルスタ）》原生 Web / 单文件离线伤害、EX 循环排轴与总力战计算器（当前版本 **v3.2.2**）。

- **在线直接使用（GitHub Pages）**：https://coskator.github.io/kurusta-calculator/
- **单文件离线版下载（双击浏览器即用）**：[GitHub Releases](https://github.com/coskator/kurusta-calculator/releases/latest)

## 主要特性

- **双模式伤害计算**：支持「EX 轴实时 CT」与「手动技能表」双模式，覆盖全乘区、合击增幅、副属性/神属性、标记/易伤/暴伤、星级专属能力及总力战机制减伤。
- **EX 循环与稳态周期快检**：逐 CT 实时时间轴推演（含 Sister 自动/手动触发、Unison 合流等待、蓄力与冷却硬拦截、单步随机 CT 概率、祝祭状态/礼物/聖鐘LV 等固有机制）以及稳态永动周期快检与 60 步实跑验算。
- **总力战削盾与分数**：支持 1~10CT 自定义护盾轴长、与 EX 循环实时联动对齐，严格区分总力战有利削盾（×10）与 0RUSH 规则。
- **内置全量双语资料库**：收录 303 张角色卡面（含 ★3~C3 成长、Lv60 专饰与星级专属能力）、953 条技能规范中文译文与 77 位 Sister，支持中/日文检索与本地 JSON 备份迁移。
- **零外部依赖单文件产物**：纯 ES 模块源码，无需安装任何第三方 npm 包，一键打包为自包含单文件 HTML，支持 `file://` 双击离线运行与桌面/移动端双主题适配。

## 本地运行与构建

需要 Node.js 18+（无第三方依赖，无需 `npm install`）：

```bash
# 运行全部引擎单元测试
npm test

# 构建单文件离线 HTML（输出至 dist/index.html）
npm run build
```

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
