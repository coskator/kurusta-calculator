// Fetch all 302 character pages from twinklestarknights.wikiru.jp and extract
// 星级固有能力 (ユニークアビリティ: ★3 / ★4 / ★5) plus skill LV10 reference texts.
// Supports incremental resume via kurusta-web/data/wiki_unique_abilities.json.
const fs = require('fs');
const path = require('path');
const { chromium } = require('C:/Users/Coskat/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright');

const ROOT = path.resolve(__dirname, '../..');
const DB_PATH = path.join(ROOT, 'kurusta-web/data/database.json');
const OUT_PATH = path.join(ROOT, 'kurusta-web/data/wiki_unique_abilities.json');

const FORCE = process.argv.includes('--force');
const CONCURRENCY = 6;

async function waitWikiReady(page, maxWaitSec = 25) {
  for (let i = 0; i < maxWaitSec; i++) {
    try {
      const ok = await page.evaluate(() => {
        const t = document.title || '';
        return Boolean(document.querySelector('#body')) && !t.includes('お待ち') && !t.includes('One moment') && !t.includes('Just a moment');
      });
      if (ok) return true;
    } catch {}
    await page.waitForTimeout(1000);
  }
  return false;
}

(async () => {
  const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  const cards = (db.cards || []).filter((c) => !c.isSister);
  console.log(`Target cards: ${cards.length}`);

  let existing = {};
  if (!FORCE && fs.existsSync(OUT_PATH)) {
    try {
      const prev = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8'));
      existing = prev.byKey || {};
      console.log(`Loaded existing cache: ${Object.keys(existing).length} entries`);
    } catch {}
  }

  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-blink-features=AutomationControlled'],
  });
  const ctx = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    locale: 'ja-JP',
  });
  const page = await ctx.newPage();

  const indexUrl = 'https://twinklestarknights.wikiru.jp/?%E3%83%86%E3%83%BC%E3%83%96%E3%83%AB/%E5%85%A8%E3%82%AD%E3%83%A3%E3%83%A9%E7%B7%8F%E5%90%88';
  await page.goto(indexUrl, { waitUntil: 'load', timeout: 40000 }).catch(() => {});
  const ready = await waitWikiReady(page, 25);
  if (!ready) {
    console.error('Failed to pass Wiki challenge on index page');
    await browser.close();
    process.exit(1);
  }
  console.log('Passed Wiki challenge:', await page.title());

  // Extract wikiNo -> href mapping from 全キャラ総合 table
  const hrefByNo = await page.evaluate(() => {
    const map = {};
    const body = document.querySelector('#body') || document.body;
    for (const tr of body.querySelectorAll('table tr')) {
      const cells = [...tr.querySelectorAll('th,td')];
      if (cells.length < 5) continue;
      const no = cells[0].textContent.trim();
      if (!/^\d{6}$/.test(no)) continue;
      const a = tr.querySelector('a[href*="%EF%BC%BB"], a[href*="［"]');
      if (a) {
        map[no] = a.getAttribute('href');
      }
    }
    return map;
  });
  console.log(`Mapped wikiNo -> href from index table: ${Object.keys(hrefByNo).length}`);

  const todo = [];
  for (const c of cards) {
    if (!FORCE && existing[c.key] && existing[c.key].ok) continue;
    const wno = c.wikiNo || c.no;
    let href = hrefByNo[wno] || hrefByNo[c.no] || '';
    // Guard against duplicate wikiNo collisions (e.g. クロト|未完の魔王 vs クロト《厄災》|最後の魔王)
    if (href && c.title) {
      const decodedHref = decodeURIComponent(href).normalize('NFKC');
      if (!decodedHref.includes(c.title.normalize('NFKC'))) {
        href = './?' + encodeURIComponent(`［${c.title}］${c.name}`);
      }
    }
    if (!href) {
      href = './?' + encodeURIComponent(`［${c.title}］${c.name}`);
    }
    todo.push({ key: c.key, no: c.no, wikiNo: wno, name: c.name, title: c.title, href });
  }
  console.log(`Remaining to fetch: ${todo.length}`);

  const results = { ...existing };
  const t0 = Date.now();

  for (let i = 0; i < todo.length; i += CONCURRENCY) {
    const batch = todo.slice(i, i + CONCURRENCY);
    const batchRes = await page.evaluate(async (items) => {
      function cleanCellText(el) {
        const clone = el.cloneNode(true);
        clone.querySelectorAll('script, style').forEach((n) => n.remove());
        clone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
        return clone.textContent
          .replace(/\r/g, '')
          .split('\n')
          .map((line) => line.replace(/[ \t]+/g, ' ').trim())
          .filter((line) => line.length > 0)
          .join('\n')
          .trim();
      }

      return Promise.all(
        items.map(async (it) => {
          let lastErr = '';
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const resp = await fetch(it.href, { credentials: 'same-origin' });
              if (!resp.ok) {
                lastErr = `HTTP ${resp.status}`;
                continue;
              }
              const html = await resp.text();
              const doc = new DOMParser().parseFromString(html, 'text/html');
              const pageTitle = (doc.title || '').trim();
              const body = doc.querySelector('#body');
              if (!body || pageTitle.includes('Runtime error') || pageTitle.includes('お待ち') || pageTitle.includes('One moment')) {
                lastErr = `Invalid page: ${pageTitle}`;
                continue;
              }

              // Extract ユニークアビリティ table(s)
              const uniqueRows = [];
              const tables = [...body.querySelectorAll('table')];
              for (const tb of tables) {
                const rawTxt = tb.textContent || '';
                if (!rawTxt.includes('ユニークアビリティ')) continue;
                const trs = [...tb.querySelectorAll('tr')];
                let inUniqueSection = false;
                for (const tr of trs) {
                  const cells = [...tr.querySelectorAll('th,td')].map(cleanCellText);
                  if (cells.length === 0) continue;
                  const joined = cells.join(' | ');
                  if (joined.includes('ユニークアビリティ')) {
                    inUniqueSection = true;
                    continue;
                  }
                  if (inUniqueSection) {
                    // Stop if another major section header inside same table
                    if (cells.length === 1 && /親愛度|アビリティ|ステータス|耐性/.test(cells[0])) {
                      inUniqueSection = false;
                      continue;
                    }
                    if (cells.length >= 2 && /^★[1-5]/.test(cells[0])) {
                      uniqueRows.push({ star: cells[0], text: cells.slice(1).join('\n').trim() });
                    } else if (cells.length >= 2 && /★[1-5]/.test(cells[0])) {
                      uniqueRows.push({ star: cells[0], text: cells.slice(1).join('\n').trim() });
                    } else if (cells.length === 1 && cells[0] && uniqueRows.length > 0) {
                      uniqueRows[uniqueRows.length - 1].text += '\n' + cells[0];
                    }
                  }
                }
              }

              // Also check if page mentions ユニークアビリティ outside tables (sanity check)
              const bodyClean = body.cloneNode(true);
              bodyClean.querySelectorAll('script, style').forEach((n) => n.remove());
              const mentionsUnique = bodyClean.textContent.includes('ユニークアビリティ');

              // Extract LV10 texts from EX skill tables for cross-checking
              const lv10Texts = [];
              for (const tb of tables) {
                const trs = [...tb.querySelectorAll('tr')];
                for (const tr of trs) {
                  const cells = [...tr.querySelectorAll('th,td')].map(cleanCellText);
                  if (cells.length >= 2 && /^LV10$/i.test(cells[0])) {
                    lv10Texts.push(cells[1]);
                  }
                }
              }

              return {
                ok: true,
                key: it.key,
                no: it.no,
                wikiNo: it.wikiNo,
                href: it.href,
                pageTitle,
                mentionsUnique,
                uniqueAbilities: uniqueRows,
                lv10Texts,
              };
            } catch (e) {
              lastErr = String(e && e.message ? e.message : e);
            }
          }
          return {
            ok: false,
            key: it.key,
            no: it.no,
            wikiNo: it.wikiNo,
            href: it.href,
            error: lastErr,
          };
        })
      );
    }, batch);

    for (const r of batchRes) {
      results[r.key] = r;
    }

    const doneCount = Math.min(i + batch.length, todo.length);
    if (doneCount % 60 === 0 || doneCount === todo.length) {
      const okCnt = Object.values(results).filter((x) => x.ok).length;
      const uaCnt = Object.values(results).filter((x) => x.ok && x.uniqueAbilities && x.uniqueAbilities.length > 0).length;
      console.log(`Progress: ${doneCount}/${todo.length} | Total OK: ${okCnt}/${cards.length} | With UniqueAbility: ${uaCnt} | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    await page.waitForTimeout(180);
  }

  await browser.close();

  const failed = Object.values(results).filter((x) => !x.ok);
  const withUA = Object.values(results).filter((x) => x.ok && x.uniqueAbilities && x.uniqueAbilities.length > 0);
  const mentionedNoRows = Object.values(results).filter((x) => x.ok && x.mentionsUnique && (!x.uniqueAbilities || x.uniqueAbilities.length === 0));

  const payload = {
    fetchedAt: new Date().toISOString().slice(0, 10),
    source: 'https://twinklestarknights.wikiru.jp/',
    totalCards: cards.length,
    okCount: Object.values(results).filter((x) => x.ok).length,
    withUniqueAbilityCount: withUA.length,
    failedKeys: failed.map((x) => ({ key: x.key, href: x.href, error: x.error })),
    byKey: results,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`\nSaved ${OUT_PATH}`);
  console.log(`Summary: OK=${payload.okCount}/${cards.length}, WithUA=${withUA.length}, Failed=${failed.length}, MentionedButEmpty=${mentionedNoRows.length}`);
  if (failed.length > 0) console.log('Failed:', failed);
  if (mentionedNoRows.length > 0) console.log('MentionedButEmpty:', mentionedNoRows.map((x) => x.key));
})();
