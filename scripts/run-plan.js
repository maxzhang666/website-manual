#!/usr/bin/env node
/**
 * website-manual · 声明式动作清单执行器（阶段 3 批量截图）
 *
 * 与 ego-explore.js 的区别：那个是「边点边写代码」，这个是「先把动作写成 JSON，再一次性跑」。
 * 目的：把 agent 的注意力从「驱动浏览器」移到「设计步骤」，脚本可重跑、可回归。
 *
 * 用法：
 *   ego-browser nodejs < scripts/run-plan.js   # 脚本读 <plan 路径> 里的 JSON
 *   或把本文件复制进 ego-browser nodejs -e
 *
 * plan 格式（全部动作只读侧，不提交表单、不点删除确认）：
 * {
 *   "spaceId": 1,                       // null = 新建 taskSpace
 *   "outDir": "/abs/manuals/<slug>/zh-cn",   // 绝对路径；ego 的 cwd 是 "/"
 *   "baseUrl": "https://example.com",
 *   "dataWaitMs": 10000,                // 可选：页面 load 后等数据就绪的上限（ms），默认 10000；超时标 loadTimeout 并继续，不中断模块
 *   "modules": [
 *     {
 *       "module": "售后记录",            // 写进 steps.jsonl
 *       "steps": [
 *         { "action": "goto", "url": "https://example.com/postSale.html" },
 *         { "action": "click", "text": "查询", "expect": "列表加载出数据" },
 *         { "action": "shot", "name": "01-post-sale-list", "alt": "售后记录列表" },
 *         { "action": "click", "text": "查看", "row": 1, "expect": "打开详情弹窗" },
 *         { "action": "shot", "name": "02-post-sale-detail", "alt": "退款单详情" },
 *         { "action": "click", "text": "退款记录", "expect": "切换到退款记录页签" },   // 多页签页面：每个页签都要 click + shot，单独成节写
 *         { "action": "shot", "name": "03-post-sale-refunds", "alt": "退款记录页签" },
 *         { "action": "wait", "ms": 500 },
 *         { "action": "eval", "expr": "document.querySelector('.ivu-modal-close')?.click()" }
 *       ]
 *     }
 *   ]
 * }
 *
 * 记录：每步追加一行到 <outDir>/steps.jsonl（module/action/screenshot/expect）。
 * 失败即停该模块并打印原因，已完成的截图与记录保留，便于人工接手。
 */

import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// plan 路径优先级：argv[2] > env PLAN > /tmp/plan.json
// ego 的 nodejs 不传 argv 时退回 env；本地调试可直接 `node run-plan.js plan.json`
const PLAN_PATH = process.argv[2] ?? process.env.PLAN ?? "/tmp/plan.json";
const plan = JSON.parse(await readFile(PLAN_PATH, "utf8"));

const task = plan.spaceId ? await taskSpace(plan.spaceId) : await taskSpace(`manual:${plan.module ?? "run"}`);
const page = await task.newPage();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- 数据就绪等待（慢页面防误判，与 crawl-menu.js 同口径）---
// load 后每 500ms 探一次，直到出现数据行 /「共 N 条」/明确空状态，或 dataWaitMs(10s) 上限。
// 10 秒仍无信号判 loadTimeout：只标记 + 告警，照常截图留证，不中断模块——
// 慢页面不会被固定短等待误判为空，空数据页会早退也不会被误标异常。
const DATA_WAIT_MS = plan.dataWaitMs ?? 10000;
const DATA_POLL_MS = plan.dataPollMs ?? 500;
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
    if (last.ready || elapsed >= DATA_WAIT_MS) {
      return { ready: last.ready, signal: last.ready ? last.signal : "timeout", lastSignal: last.signal, elapsedMs: elapsed };
    }
    await sleep(Math.min(DATA_POLL_MS, DATA_WAIT_MS - elapsed));
  }
};
const warnTimeout = (load) => {
  if (!load.ready) console.log(`   ⚠ 数据超时（${DATA_WAIT_MS}ms 内未就绪，最后信号 ${load.lastSignal}），继续截图留证`);
};

await mkdir(join(plan.outDir, "assets"), { recursive: true });
const stepsPath = join(plan.outDir, "steps.jsonl");

const record = (row) => appendFile(stepsPath, `${JSON.stringify(row)}\n`);

/** 按文本点可见元素：先精确匹配可见 button/a/角色，再退回包含匹配，最后用 row 索引取表格行内链接 */
const clickByText = async (text, row = null) => {
  const box = await page.evaluate(
    ({ label, nth }) => {
      const visible = (el) => el && el.offsetParent !== null;
      const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
      let candidates = [...document.querySelectorAll("button, a, .zl-btn, .ant-btn, .ivu-btn, [role=button], [role=menuitem], [role=tab]")]
        .filter(visible)
        .filter((el) => norm(el.innerText) === label);
      if (!candidates.length) {
        candidates = [...document.querySelectorAll("button, a, .zl-btn, .ant-btn, .ivu-btn, [role=button], [role=menuitem], [role=tab]")]
          .filter(visible)
          .filter((el) => norm(el.innerText).includes(label));
      }
      if (!candidates.length) return { error: `找不到可点击元素: ${label}` };
      const el = nth ? candidates[Math.min(nth - 1, candidates.length - 1)] : candidates[0];
      el.scrollIntoView({ block: "center" });
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return { error: `元素尺寸为 0: ${label}` };
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, matched: norm(el.innerText).slice(0, 30) };
    },
    { label: text, nth: row },
  );
  if (box.error) throw new Error(box.error);
  await page.mouse.click(box.x, box.y);
  return box.matched;
};

for (const mod of plan.modules) {
  console.log(`\n== ${mod.module} ==`);
  let step = 0;
  for (const action of mod.steps) {
    step += 1;
    try {
      if (action.action === "goto") {
        await page.goto(action.url);
        await page.waitForLoadState();
        if (action.waitMs) await sleep(action.waitMs);
        const load = await waitForData();
        warnTimeout(load);
        await record({ module: mod.module, feature: action.feature ?? null, step, action: `打开 ${action.url}`, screenshot: null, expect: action.expect ?? null, loadTimeout: !load.ready, loadSignal: load.signal, loadWaitMs: load.elapsedMs });
      } else if (action.action === "click") {
        const matched = await clickByText(action.text, action.row);
        if (action.waitMs) await sleep(action.waitMs);
        const load = await waitForData();
        warnTimeout(load);
        await record({ module: mod.module, feature: action.feature ?? null, step, action: `点击「${matched}」`, screenshot: null, expect: action.expect ?? null, loadTimeout: !load.ready, loadSignal: load.signal, loadWaitMs: load.elapsedMs });
      } else if (action.action === "shot") {
        const rel = `assets/${action.name}.png`;
        const load = await waitForData();
        warnTimeout(load);
        await page.screenshot({ path: join(plan.outDir, rel) });
        await record({ module: mod.module, feature: action.feature ?? null, step, action: action.alt ?? "截图", screenshot: rel, expect: action.expect ?? null, highlight: action.highlight ?? null, loadTimeout: !load.ready, loadSignal: load.signal, loadWaitMs: load.elapsedMs });
        console.log(`   shot ${rel}`);
      } else if (action.action === "wait") {
        await sleep(action.ms ?? 1000);
      } else if (action.action === "eval") {
        const out = await page.evaluate(action.expr);
        if (out !== undefined) console.log("   eval →", JSON.stringify(out).slice(0, 120));
      } else if (action.action === "closeDialog") {
        // 关掉当前弹窗/抽屉：先试按钮文案，再试图标，最后 ESC
        const r = await page.evaluate(() => {
          const visible = (el) => el && el.offsetParent !== null;
          const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim();
          const texts = ["取消", "关闭", "Cancel", "Close"];
          for (const t of texts) {
            const el = [...document.querySelectorAll("button, .zl-btn, .ant-btn, .ivu-btn, [role=button]")]
              .find((e) => visible(e) && norm(e.innerText) === t);
            if (el) { el.click(); return `click:${t}`; }
          }
          for (const sel of [".ivu-modal-close", ".ant-modal-close", ".ivu-drawer-close", "[aria-label=Close]", ".ant-drawer-close"]) {
            const el = document.querySelector(sel);
            if (el && visible(el)) { el.click(); return `icon:${sel}`; }
          }
          return null;
        });
        await sleep(600);
        await record({ module: mod.module, feature: action.feature ?? null, step, action: `关闭弹窗${r ? `（${r}）` : ""}`, screenshot: null, expect: action.expect ?? null });
      } else if (action.action === "closeModals") {
        // 收掉所有弹窗：优先点关闭图标，退回 ESC
        await page.evaluate(() => {
          for (const sel of [".ivu-modal-close", ".ant-modal-close", ".ivu-drawer-close", "[aria-label=Close]"]) {
            document.querySelector(sel)?.click();
          }
        });
        await page.keyboard?.press?.("Escape").catch(() => {});
        await sleep(600);
      } else {
        throw new Error(`未知动作: ${action.action}`);
      }
    } catch (error) {
      console.log(`   ✗ step ${step}: ${String(error).slice(0, 160)}`);
      await record({ module: mod.module, feature: action.feature ?? null, step, action: `FAILED: ${action.action}`, screenshot: null, expect: action.expect ?? null, error: String(error).slice(0, 200) });
      break;
    }
  }
}

await page.close();
console.log(`\n完成：${stepsPath}`);
