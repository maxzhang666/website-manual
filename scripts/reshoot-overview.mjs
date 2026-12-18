#!/usr/bin/env node
/**
 * website-manual · 按菜单顺序统一重截每页概览图
 *
 * 用途：crawl-menu.js 分多次跑时截图编号会接着旧编号排，文件名与菜单顺序
 * 对不上，还可能重名覆盖。本脚本按 menu.json 的顺序给每一页重截一张整屏
 * 概览图，编号 001..N 与菜单顺序一一对应，并回写 pages.json 的 shot 字段。
 *
 * 用法：
 *   ego-browser nodejs scripts/reshoot-overview.mjs < /dev/null
 *   # 或把本文件复制为 /tmp/reshoot.js 后改 CONFIG 再跑
 *
 * 只读：只 goto + screenshot，不点任何按钮、不填表。
 */

import { mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

const CONFIG = {
  spaceId: 1,
  baseUrl: "https://crm.ziel.cn/",
  dir: "/abs/path/explore/<slug>",
  dataWaitMs: 10000,     // 页面 load 后等数据就绪的上限：10 秒内没等到才判 loadTimeout
  dataPollMs: 500,       // 轮询间隔；命中信号即返回，不等满 10 秒
  maxPages: 300,
};

const task = CONFIG.spaceId ? await taskSpace(CONFIG.spaceId) : await taskSpace("manual:reshoot");
const page = await task.newPage();
const shotsDir = join(CONFIG.dir, "shots");
await mkdir(shotsDir, { recursive: true });
// 清空旧截图，避免新旧编号混杂
for (const f of await import("node:fs/promises").then(m => m.readdir(shotsDir))) {
  await rm(join(shotsDir, f));
}

const menu = JSON.parse(await readFile(join(CONFIG.dir, "menu.json"), "utf8"));
const pages = JSON.parse(await readFile(join(CONFIG.dir, "pages.json"), "utf8"));
const byHref = new Map(pages.map((p) => [p.href, p]));

// 按菜单树顺序去重
const order = [];
const seen = new Set();
for (const g of menu) {
  for (const item of g.items) {
    if (seen.has(item.href)) continue;
    seen.add(item.href);
    order.push({ top: g.label, ...item });
  }
}

const origin = new URL(CONFIG.baseUrl).origin;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- 数据就绪等待（与 crawl-menu.js / run-plan.js 同口径）---
// 出现数据行 /「共 N 条」/ 明确空状态即返回；10 秒仍无信号才判 loadTimeout，
// 照常截图留证并写回 pages.json，空数据页早退不会被误标。
const probeData = () =>
  page
    .evaluate(() => {
      const visible = (el) => el && el.offsetParent !== null;
      const text = document.body?.innerText ?? "";
      const spinning = [...document.querySelectorAll(".ant-spin-spinning, .ivu-spin-show, .ivu-spin-dot, .ant-spin-dot, [aria-busy='true']")].some(visible);
      const dataRows = [...document.querySelectorAll("tbody tr")].filter(
        (tr) => tr.querySelectorAll("td").length > 2 && tr.innerText.trim() && !/暂无数据|暂无记录/.test(tr.innerText),
      );
      if (spinning) return { ready: false, signal: "spinning" };
      if (dataRows.length) return { ready: true, signal: "rows" };
      if (/共\s*[\d,]+\s*条/.test(text)) return { ready: true, signal: "total" };
      if (/暂无数据|暂无记录|没有找到相关数据|No data/i.test(text)) return { ready: true, signal: "empty" };
      if ([...document.querySelectorAll(".ant-tree-treenode, .el-tree-node, .ivu-tree, .ztree li")].some(visible)) {
        return { ready: true, signal: "tree" };
      }
      if ([...document.querySelectorAll("canvas")].some((c) => visible(c) && c.width > 10 && c.height > 10)) {
        return { ready: true, signal: "chart" };
      }
      const hasDataTable = [...document.querySelectorAll("table")].some((t) => visible(t) && t.querySelector("tbody td"));
      if (!hasDataTable && !spinning && text.trim().length > 200) return { ready: true, signal: "content" };
      return { ready: false, signal: spinning ? "spinning" : "waiting" };
    })
    .catch(() => ({ ready: false, signal: "eval-error" }));

const waitForData = async () => {
  const started = Date.now();
  let last = { ready: false, signal: "waiting" };
  for (;;) {
    last = await probeData();
    const elapsed = Date.now() - started;
    if (last.ready || elapsed >= CONFIG.dataWaitMs) {
      return { ready: last.ready, signal: last.ready ? last.signal : "timeout", lastSignal: last.signal, elapsedMs: elapsed };
    }
    await sleep(Math.min(CONFIG.dataPollMs, CONFIG.dataWaitMs - elapsed));
  }
};

let n = 0;

for (const item of order.slice(0, CONFIG.maxPages)) {
  const url = new URL(item.href, origin).href;
  const rec = byHref.get(item.href);
  n += 1;
  const name = `shots/${String(n).padStart(3, "0")}-${item.label}.png`;
  try {
    await page.goto(url);
    await page.waitForLoadState();
    const load = await waitForData();
    await page.screenshot({ path: join(CONFIG.dir, name) });
    if (rec) {
      rec.top = item.top; rec.shot = name; rec.url = url;
      rec.loadTimeout = !load.ready; rec.loadSignal = load.signal; rec.loadWaitMs = load.elapsedMs;
    }
    console.log(`${String(n).padStart(3)}. ${item.top} › ${item.label}${load.ready ? "" : "  [数据超时]"}`);
  } catch (e) {
    console.log(`! ${item.top} › ${item.label}  ${String(e).slice(0, 80)}`);
    if (rec) rec.shot = null;
  }
}

// pages.json 里可能有 menu.json 没有的记录，保留但标注
const menuHrefs = new Set(order.map((o) => o.href));
const extras = pages.filter((p) => !menuHrefs.has(p.href));
if (extras.length) console.log(`⚠️  menu.json 之外的页面 ${extras.length} 个，保留原 shot`);

// 按菜单顺序重写 pages.json
const rebuilt = order.map((o) => byHref.get(o.href)).filter(Boolean);
for (const e of extras) rebuilt.push(e);
await writeFile(join(CONFIG.dir, "pages.json"), `${JSON.stringify(rebuilt, null, 2)}\n`);
await page.close();
console.log(`\n重截 ${n} 页 → ${CONFIG.dir}/shots/`);
