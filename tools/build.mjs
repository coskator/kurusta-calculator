// Zero-dependency single-file offline HTML bundler for kurusta-web
// Bundles modular ES sources in topological order into a classic IIFE so file:// works cleanly in Chrome/Edge
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_VERSION, DATA_DATE } from '../src/engine/constants.js';
import { CHANGELOG_ENTRIES } from '../src/changelog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(WEB_DIR, '..');
const SRC = path.join(WEB_DIR, 'src');
const DIST = path.join(WEB_DIR, 'dist');

const MODULE_ORDER = [
  'engine/constants.js',
  'engine/enemyNotes.js',
  'engine/inkZone.js',
  'engine/damageEngine.js',
  'engine/raidEngine.js',
  'engine/exLoopEngine.js',
  'state.js',
  'engine/fullPresets.js',
  'engine/fullBattle.js',
  'changelog.js',
  'ui/gearView.js',
  'ui/searchInput.js',
  'ui/sisterFilters.js',
  'ui/sisterPicker.js',
  'ui/exLoopView.js',
  'ui/fullBattleView.js',
  'ui/exAxisExport.js',
  'ui/damageView.js',
  'ui/teamSkillView.js',
  'ui/raidLibView.js',
  'app.js',
];

function stripModuleSyntax(code, fileLabel) {
  // Remove multiline & single-line import statements
  let out = code.replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?\s*$/gm, '');
  // Convert `export function / const / let / class` -> plain declaration
  out = out.replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
  // Remove trailing `export { ... };`
  out = out.replace(/^\s*export\s*\{[\s\S]*?\};?\s*$/gm, '');
  // Scope-rename local helper `esc` / `fmtNum` / `fmtCompact` inside ui files to avoid top-level collisions
  if (fileLabel.startsWith('ui/')) {
    const tag = fileLabel.replace(/[^a-zA-Z0-9]/g, '_');
    out = out
      .replace(/\bfunction\s+esc\b/g, `function esc_${tag}`)
      .replace(/\besc\(/g, `esc_${tag}(`)
      .replace(/\bfunction\s+fmtNum\b/g, `function fmtNum_${tag}`)
      .replace(/\bfmtNum\(/g, `fmtNum_${tag}(`)
      .replace(/\bfunction\s+fmtCompact\b/g, `function fmtCompact_${tag}`)
      .replace(/\bfmtCompact\(/g, `fmtCompact_${tag}(`);
  }
  return `// ---- ${fileLabel} ----\n${out.trim()}\n`;
}

function safeScript(text) {
  return text.replace(/<\/script/gi, '<\\/script');
}

const chunks = MODULE_ORDER.map((rel) => {
  const full = path.join(SRC, rel);
  return stripModuleSyntax(fs.readFileSync(full, 'utf8'), rel);
});

const bundleJs = `(function() {\n'use strict';\n${chunks.join('\n')}\n\ndocument.addEventListener('DOMContentLoaded', function() {\n  const db = JSON.parse(document.getElementById('kurusta-db').textContent);\n  bootApp(db);\n});\n})();`;

// Quick syntax check via new Function
new Function(bundleJs);

const pkg = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'package.json'), 'utf8'));
const css = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8');
// The workspace root may also contain a historical database. Only accept the versioned Web source.
const db = JSON.parse(fs.readFileSync(path.join(WEB_DIR, 'data/database.json'), 'utf8'));
if (db.version !== pkg.version || db.version !== APP_VERSION || db.dataDate !== DATA_DATE ||
    CHANGELOG_ENTRIES[0]?.version !== db.version || CHANGELOG_ENTRIES[0]?.date !== db.builtAt) {
  throw new Error('Web database, package, app and changelog metadata must agree before bundling.');
}
const dbJson = JSON.stringify(db);
const tpl = fs.readFileSync(path.join(SRC, 'index.template.html'), 'utf8');

const html = tpl
  .replace(/@@VERSION@@/g, pkg.version)
  .replace('@@STYLE@@', css)
  .replace('@@DATABASE@@', safeScript(dbJson))
  .replace('@@BUNDLE@@', safeScript(bundleJs));

if (html.includes('@@VERSION@@') || html.includes('@@STYLE@@') || html.includes('@@DATABASE@@') || html.includes('@@BUNDLE@@')) {
  throw new Error('Unreplaced template placeholder found!');
}

const outDist = path.join(DIST, 'index.html');
const isMonorepoWorkspace = fs.existsSync(path.join(ROOT_DIR, '.クルスタ_简化版.ref'));
const outRoot = path.join(ROOT_DIR, `クルスタ伤害计算器ver${pkg.version}.html`);
const outAndroidAssets = path.join(ROOT_DIR, 'kurusta-android', 'app', 'src', 'main', 'assets');
fs.mkdirSync(DIST, { recursive: true });
fs.writeFileSync(outDist, html, 'utf8');
if (isMonorepoWorkspace) {
  fs.writeFileSync(outRoot, html, 'utf8');
  if (fs.existsSync(outAndroidAssets)) {
    fs.writeFileSync(path.join(outAndroidAssets, 'index.html'), html, 'utf8');
  }
}

const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`Built single-file HTML (${kb} KB):`);
console.log('  ->', outDist);
if (isMonorepoWorkspace) {
  console.log('  ->', outRoot);
  if (fs.existsSync(outAndroidAssets)) {
    console.log('  ->', path.join(outAndroidAssets, 'index.html'));
  }
}
