#!/usr/bin/env node
/**
 * website-manual · 菜单树 + 页面结构批量抓取（阶段 2 规划用）
 *
 * 目的：把「边点边记」变成一次数据采集——展开产品左侧菜单，逐页读结构，输出 JSON，
 * agent 之后基于这份数据做范围规划与章节设计，不用来回点页面。
 *
 * 用法：
 *   ego-browser nodejs scripts/crawl-menu.js < /dev/null      # 需要本机 ego 已启动、已在目标站登录
 *   或把本文件内容作为 ego-browser nodejs 的 stdin 脚本
 *
 * 输出（CONFIG.outDir 必须写绝对路径——ego 的 nodejs 运行时 cwd 是 "/"，不是 shell 的 cwd）：
 *   <outDir>/menu.json   菜单树（一级 → 二级，含 href）
 *   <outDir>/pages.json  每个二级页的标题 / tab / 筛选字段 / 按钮 / 行操作 / 列表条数；
 *                        多页签页面另带 tabsDetail[]，逐页签存筛选字段 / 表头 / 行操作 / 条数 / 截图
 *   <outDir>/shots/      每个页面一张整屏概览图（capturePages: true），多页签再逐个页签一张
 *
 * 只读：只点一级菜单展开、只 navigate 到菜单里的链接，不填表、不点行内操作、不改数据。
 * 适配：Ant Design（ant-menu-submenu / ant-menu-item）。其他 UI 库改 SELECTORS。
 */

import { mkdir, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";

// ===== CONFIG =====
const CONFIG = {
  spaceId: 1,                     // ego taskSpace；null = 新建
  spaceName: "manual:crawl",
  baseUrl: "https://your-app.example.com/",
  outDir: "/abs/path/explore/<slug>", // 绝对路径；ego 里 process.cwd() 是 "/"
  waitMs: 2200,                   // 重前端首页要给足
  pageWaitMs: 2500,               // 每页 query 后的等待
  clickQuery: true,               // 列表默认空时点一次「查询」拿条数（只读）
  capturePages: true,             // 顺带给每个页面拍一张整屏概览图（规划阶段选范围时看）
  captureTabs: true,              // 页签数 >1 时逐个点页签，采集每页签的结构与截图（见 tabsDetail）
  tabWaitMs: 1800,                // 点页签后的等待；慢页面调大
  dataWaitMs: 10000,              // 页面 load 后等数据就绪的上限：10 秒内没等到才判慢加载异常（loadTimeout）
  dataPollMs: 500,                // 数据就绪轮询间隔；命中信号即返回，不等满 10 秒
  maxTabsPerPage: 12,             // 单页页签上限，防异常页面卡死（邮件模板这类可放宽）
  maxPages: 300,                  // 按去重后的页面数计，不是按菜单项计
  resume: true,                   // 已抓过的 href 跳过（pages.json 存在时）
  hrefFilter: "",                 // 逗号分隔的 href 白名单；留空抓全部
};

const SELECTORS = {
  topMenu: "[role=menuitem]",
  subItem: ".ant-menu-item",
  subLink: ".ant-menu-item a",
  tabs: ".ivu-tabs-tab, .ant-tabs-tab, [role=tab]",
  button: "button, .zl-btn, .ant-btn, .ivu-btn",
  filterLabel: ".zl-col-label, .ant-form-item-label, label",
  th: "th",
};

const task = CONFIG.spaceId ? await taskSpace(CONFIG.spaceId) : await taskSpace(CONFIG.spaceName);
const page = await task.newPage();
const outDir = CONFIG.outDir;
const shotsDir = join(outDir, "shots");
await mkdir(outDir, { recursive: true });
if (CONFIG.capturePages) await mkdir(shotsDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- 数据就绪等待（慢页面防误判）---
// 页面 load 完成 ≠ 数据到了。load 后每 500ms 探一次，最多等 dataWaitMs(10s)：
// 出现数据行 / 「共 N 条」/ 明确空状态（暂无数据、共 0 条）即视为已加载返回；
// 10 秒后仍无信号才判 loadTimeout，由调用方标记异常并照常截图留证——
// 空数据页会早退，不会被误判为异常；慢页面也不会被 2 秒固定等待误判为空。
const probeData = () =>
  page
    .evaluate(() => {
      const visible = (el) => el && el.offsetParent !== null;
      const text = document.body?.innerText ?? "";
      // 只认明确的加载指示器：不能拿 [class*=loading] 这种宽泛选择器，
      // 有的站点把 zl-loading 之类当常驻样式类挂在已渲染的图表容器上。
      const spinning = [...document.querySelectorAll(".ant-spin-spinning, .ivu-spin-show, .ivu-spin-dot, .ant-spin-dot, [aria-busy='true']")].some(visible);
      const dataRows = [...document.querySelectorAll("tbody tr")].filter(
        (tr) => tr.querySelectorAll("td").length > 2 && tr.innerText.trim() && !/暂无数据|暂无记录/.test(tr.innerText),
      );
      // 加载指示器可见时一律先等：切页签后上一页签的行/图表还留在 DOM 里，不能当成新数据
      if (spinning) return { ready: false, signal: "spinning" };
      if (dataRows.length) return { ready: true, signal: "rows" };
      if (/共\s*[\d,]+\s*条/.test(text)) return { ready: true, signal: "total" };
      if (/暂无数据|暂无记录|没有找到相关数据|No data/i.test(text)) return { ready: true, signal: "empty" };
      // 树形页面（权限管理这类）：树节点渲染出来即已加载，没有 tbody 行
      if ([...document.querySelectorAll(".ant-tree-treenode, .el-tree-node, .ivu-tree, .ztree li")].some(visible)) {
        return { ready: true, signal: "tree" };
      }
      // 图表页面（抽检统计这类）：ECharts canvas 画出来即已加载，没有数据行
      if ([...document.querySelectorAll("canvas")].some((c) => visible(c) && c.width > 10 && c.height > 10)) {
        return { ready: true, signal: "chart" };
      }
      // 嵌 iframe 的页面（低代码嵌页）：主文档没有表格/条数，iframe 出现即已加载
      if ([...document.querySelectorAll("iframe")].some(visible)) return { ready: true, signal: "iframe" };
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
// --- 打开并展开菜单 ---
await page.goto(CONFIG.baseUrl);
await page.waitForLoadState();
await sleep(CONFIG.waitMs);

// --- 展开菜单并读取结构 ---
// 必须按「每个一级菜单自己的容器」读，不能全局查 `.ant-menu-item a`：
// 展开过的菜单不会收起，它们的条目会留在 DOM 里，全局查询会把
// 已展开菜单的条目重复算进后面每一个菜单（菜单树会越滚越大、归属全错）。
// 一级菜单有两种：可展开的 `li.ant-menu-submenu`，和直接是链接的叶子项。
const tops = await page.evaluate(() => {
  const root = document.querySelector("ul.ant-menu-root, .ant-menu-inline");
  if (!root) return [];
  return [...root.children].map((li) => {
    const isSub = li.classList.contains("ant-menu-submenu");
    const title =
      li.querySelector(":scope > .ant-menu-submenu-title")?.innerText.replace(/\s+/g, " ").trim() ??
      (li.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 24);
    return {
      isSub,
      title,
      href: li.querySelector(":scope > a")?.getAttribute("href") ?? null,
    };
  });
});

const menuTree = [];
for (const top of tops) {
  if (!top.isSub) {
    // 叶子一级菜单：本身就是一个页面
    if (top.href) menuTree.push({ label: top.title, leaf: true, items: [{ label: top.title, href: top.href }] });
    continue;
  }

  // 点击一级菜单标题展开它的子菜单
  const hit = await page.evaluate((label) => {
    const li = [...document.querySelectorAll("li.ant-menu-submenu")].find((e) => {
      const t = e.querySelector(":scope > .ant-menu-submenu-title");
      return t && t.innerText.replace(/\s+/g, " ").trim() === label;
    });
    if (!li) return null;
    const title = li.querySelector(":scope > .ant-menu-submenu-title");
    title.scrollIntoView({ block: "center" });
    const r = title.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, top.title);
  if (!hit) continue;
  await page.mouse.click(hit.x, hit.y);
  await sleep(700);

  // 只读这个一级菜单自己的 `ul.ant-menu-sub` 里的直接子项
  const items = await page.evaluate((label) => {
    const li = [...document.querySelectorAll("li.ant-menu-submenu")].find((e) => {
      const t = e.querySelector(":scope > .ant-menu-submenu-title");
      return t && t.innerText.replace(/\s+/g, " ").trim() === label;
    });
    const sub = li?.querySelector(":scope > ul.ant-menu-sub");
    if (!sub) return [];
    return [...sub.querySelectorAll(":scope > li.ant-menu-item")].map((item) => {
      const a = item.querySelector("a");
      return {
        label: (item.innerText ?? "").replace(/\s+/g, " ").trim().slice(0, 24),
        href: a ? a.getAttribute("href") : null,
      };
    });
  }, top.title);
  if (items.length) menuTree.push({ label: top.title, items });
}

await writeFile(join(outDir, "menu.json"), `${JSON.stringify(menuTree, null, 2)}\n`);

// --- 按 href 去重 ---
// 菜单树已按各自容器读取，同一页面通常只出现在一个分组里；
// 个别产品会把同一页面挂在多个分组下（如「满意度列表」同时在
// 「信息管理」和「客户调查」），此时只抓一次，归属取第一个出现的分组。
const targets = [];
const seenHrefs = new Set();
for (const top of menuTree) {
  for (const item of top.items) {
    if (seenHrefs.has(item.href)) continue;
    seenHrefs.add(item.href);
    targets.push({ top: top.label, ...item });
  }
}

// 可选：只抓指定 href（逗号分隔），用于补抓少量页面
const hrefFilter = CONFIG.hrefFilter ? CONFIG.hrefFilter.split(",").map((s) => s.trim()) : null;
const filtered = hrefFilter ? targets.filter((t) => hrefFilter.includes(t.href)) : targets;
if (hrefFilter) console.log(`hrefFilter 命中 ${filtered.length}/${targets.length} 个页面`);

// --- 逐页读结构 ---
// resume：已有 pages.json 时跳过已抓 href，重跑只补新页面
let pages = [];
try {
  pages = JSON.parse(await readFile(join(outDir, "pages.json"), "utf8"));
} catch {
  pages = [];
}
// resume 时，已抓但缺 tabsDetail 的多页签页面要重抓——否则旧数据永远只有页签名、没有逐页签结构
const tabsComplete = (p) =>
  !CONFIG.captureTabs ||
  !p.tabs ||
  p.tabs.length <= 1 ||
  (Array.isArray(p.tabsDetail) &&
    p.tabsDetail.length >= Math.min(p.tabs.length, CONFIG.maxTabsPerPage) &&
    !p.tabsDetail.some((t) => t.loadTimeout));
const done = new Set(
  // loadTimeout 页不算完成：慢加载误判会被下轮重抓修正，而不是永久跳过
  pages.filter((p) => (!p.loadTimeout && (p.shot || p.error)) && tabsComplete(p)).map((p) => p.href),
);
const todo = filtered.filter((t) => !done.has(t.href)).slice(0, CONFIG.maxPages);
const origin = new URL(CONFIG.baseUrl).origin;
// shotNo 取已有概览图编号最大值 +1：重抓页会追加新编号（旧概览图留成未引用文件，无害）
let shotNo =
  pages.reduce((max, p) => {
    const m = /^shots\/(\d+)-/.exec(p.shot ?? "");
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0) + 1;

if (todo.length === 0) {
  console.log(`没有新页面要抓（已有 ${pages.length} 条记录）`);
} else {
for (const item of todo) {
    const url = new URL(item.href, origin).href;
    try {
      await page.goto(url);
      await page.waitForLoadState();
      let load = await waitForData();

      const clickQueryButton = async () => {
        const q = await page.evaluate((sel) => {
          const b = [...document.querySelectorAll(sel)].find(
            (el) => el.offsetParent !== null && el.textContent.trim() === "查询",
          );
          if (!b) return null;
          const r = b.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }, SELECTORS.button);
        if (q) {
          await page.mouse.click(q.x, q.y);
          // 点查询后先等一帧：旧结果还留在 DOM 里、新请求的加载态还没挂上，
          // 立刻探数据会读到旧行/旧「共 N 条」直接判 ready
          await sleep(300);
          return true;
        }
        return false;
      };
      if (CONFIG.clickQuery && (await clickQueryButton())) {
        const afterQuery = await waitForData();
        // 查询本身很慢（后端无筛选查询卡在加载态）时，不要拿它覆盖已经就绪的初始加载：
        // 页面本身已加载完成，只是点「查询」后 10 秒内没返回，不是慢加载页面
        load = afterQuery.ready || !load.ready ? afterQuery : { ...load, querySlow: true };
      }

      const readStructure = () =>
        page.evaluate((sel) => {
        const uniq = (arr) => [...new Set(arr)];
        const visible = (el) => el.offsetParent !== null;
        const totalMatch = document.body.innerText.match(/共\s*([\d,]+)\s*条/);
        const headers = [...document.querySelectorAll(sel.th)].map((th) => th.innerText.trim());
        const opIdx = headers.findIndex((h) => h === "操作");
        let rowActions = [];
        if (opIdx >= 0) {
          const firstRow = [...document.querySelectorAll("tbody tr")].find((tr) => tr.querySelectorAll("td").length > 2);
          const cell = firstRow?.querySelectorAll("td")[opIdx];
          rowActions = cell ? uniq([...cell.querySelectorAll("a, button")].map((el) => el.innerText.trim()).filter(Boolean)) : [];
        }
        return {
          title: document.title,
          heading: document.querySelector("h1, .zl-page-title, .ant-page-header-heading-title")?.innerText.trim() ?? null,
          tabs: uniq([...document.querySelectorAll(sel.tabs)].filter(visible).map((t) => t.innerText.trim())),
          buttons: uniq(
            [...document.querySelectorAll(sel.button)]
              .filter(visible)
              .map((b) => b.innerText.trim())
              .filter((t) => t && t.length <= 10 && !/^\d+\s*(ms|s)$/.test(t)),
          ),
          filters: uniq([...document.querySelectorAll(sel.filterLabel)].filter(visible).map((l) => l.innerText.trim().replace(/[:：]$/, "")).filter(Boolean)),
          tableHeaders: uniq(headers),
          rowActions,
          total: totalMatch ? Number(totalMatch[1].replace(/,/g, "")) : null,
          empty: /暂无数据/.test(document.body.innerText),
        };
        }, SELECTORS);

      const info = await readStructure();

      let shot = null;
      if (CONFIG.capturePages) {
        shot = `shots/${String(shotNo).padStart(2, "0")}-${item.label}.png`;
        await page.screenshot({ path: join(outDir, shot) });
        shotNo += 1;
      }
      // 多页签页面：逐个点页签读结构、拍图。读不到的页签靠页签名占位，不中断整页抓取
      let tabsDetail = [];
      if (CONFIG.captureTabs && info.tabs.length > 1) {
        const tabCount = Math.min(info.tabs.length, CONFIG.maxTabsPerPage);
        for (let ti = 0; ti < tabCount; ti++) {
          const hit = await page.evaluate(({ sel, idx }) => {
            const seen = new Set();
            const tabsEls = [];
            for (const el of document.querySelectorAll(sel)) {
              if (el.offsetParent === null) continue;
              const text = el.innerText.replace(/\s+/g, " ").trim();
              if (!text || seen.has(text)) continue;
              seen.add(text);
              tabsEls.push(el);
            }
            const el = tabsEls[idx];
            if (!el) return null;
            el.scrollIntoView({ block: "center" });
            const r = el.getBoundingClientRect();
            return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: el.innerText.replace(/\s+/g, " ").trim() };
          }, { sel: SELECTORS.tabs, idx: ti });
          let tabLoad = load;
          if (hit) {
            await page.mouse.click(hit.x, hit.y);
            // 切页签后给框架一帧时间把上一页签的内容摘掉/挂上加载态，再开始探数据；
            // 否则会探到上一页签残留的行或图表，立刻判 ready，截到的是加载中空白页
            await sleep(300);
            tabLoad = await waitForData();
          }
          if (CONFIG.clickQuery && (await clickQueryButton())) {
            const afterTabQuery = await waitForData();
            tabLoad = afterTabQuery.ready || !tabLoad.ready ? afterTabQuery : { ...tabLoad, querySlow: true };
          }
          const tinfo = await readStructure();
          const tabName = hit?.text || tinfo.tabs[ti] || info.tabs[ti] || `tab${ti + 1}`;
          const safeName = tabName.replace(/[\\/:*?"<>|\s]+/g, "-");
          let tabShot = null;
          if (CONFIG.capturePages) {
            // 带页面序号：不同菜单下可能有同名页面（如两个「抽检统计」），只用 label 会互相覆盖
            tabShot = `shots/${String(shotNo - 1).padStart(2, "0")}-${item.label}-tab${ti + 1}-${safeName}.png`;
            await page.screenshot({ path: join(outDir, tabShot) });
          }
          tabsDetail.push({
            name: tabName,
            shot: tabShot,
            filters: tinfo.filters,
            tableHeaders: tinfo.tableHeaders,
            rowActions: tinfo.rowActions,
            total: tinfo.total,
            empty: tinfo.empty,
            buttons: tinfo.buttons,
            loadTimeout: !tabLoad.ready,
            loadSignal: tabLoad.signal,
            loadWaitMs: tabLoad.elapsedMs,
          });
          console.log(`   tab${ti + 1} ${tabName} total=${tinfo.total ?? "-"} ${tinfo.empty ? "(空)" : ""}${tabLoad.ready ? "" : " [数据超时]"}${tabLoad.querySlow ? " [查询慢]" : ""}`);
        }
      }
      pages.push({
        top: item.top,
        label: item.label,
        href: item.href,
        url,
        ...info,
        shot,
        loadTimeout: !load.ready,
        loadSignal: load.signal,
        loadWaitMs: load.elapsedMs,
        ...(load.querySlow ? { querySlow: true } : {}),
        ...(tabsDetail.length ? { tabsDetail } : {}),
      });
      console.log(`${pages.length}. ${item.top} › ${item.label}  total=${info.total ?? "-"}  ${info.empty ? "(空)" : ""}${load.ready ? "" : " [数据超时]"}${load.querySlow ? " [查询慢]" : ""}`);
    } catch (error) {
      pages.push({ top: item.top, label: item.label, href: item.href, url, error: String(error).slice(0, 200) });
      console.log(`! ${item.top} › ${item.label}  ${String(error).slice(0, 80)}`);
    }
}

  // 去重后写回：同一 href 只保留最后一次抓取的记录（与归属一致）
  const byHref = new Map();
  for (const p of pages) byHref.set(p.href, p);
  pages = [...byHref.values()];
  await writeFile(join(outDir, "pages.json"), `${JSON.stringify(pages, null, 2)}\n`);
}
await page.close();

console.log(`\n菜单 ${menuTree.length} 组 / 去重后页面 ${targets.length} 个 / 已抓 ${pages.length} 个 → ${outDir}`);
