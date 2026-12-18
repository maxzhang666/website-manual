#!/usr/bin/env node
/**
 * website-manual · 按菜单树重建 pages.json 的归属与顺序
 *
 * 用途：`crawl-menu.js` 的菜单归属来自它自己那次抓取；如果那次抓取的菜单树
 * 是错的（例如旧版本全局查询导致归属漂移），pages.json 里的 `top` 会整体错位。
 * 本脚本用一份**正确的** menu.json（按各自容器读取）重算每个页面属于哪个一级
 * 菜单，并按菜单树顺序重排 pages.json。页面数据（标题/tab/按钮/截图）原样保留。
 *
 * 用法：
 *   node scripts/attribute-pages.mjs <exploreDir>
 *
 * 输入：<exploreDir>/menu.json（正确的菜单树）+ <exploreDir>/pages.json
 * 输出：重写 <exploreDir>/pages.json（原文件备份为 pages.json.bak）
 */

import { readFile, writeFile, copyFile } from "node:fs/promises";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  console.error("用法: node scripts/attribute-pages.mjs <exploreDir>");
  process.exit(2);
}

const menu = JSON.parse(await readFile(join(dir, "menu.json"), "utf8"));
const pages = JSON.parse(await readFile(join(dir, "pages.json"), "utf8"));

// 菜单树顺序 + 每个 href 的归属（同一 href 出现在多个分组时取第一个）
const order = [];
const owner = new Map();
for (const group of menu) {
  for (const item of group.items) {
    if (owner.has(item.href)) continue;
    owner.set(item.href, group.label);
    order.push(item.href);
  }
}

const byHref = new Map(pages.map((p) => [p.href, p]));

const rebuilt = [];
const missing = [];
for (const href of order) {
  const page = byHref.get(href);
  if (!page) {
    missing.push(href);
    continue;
  }
  rebuilt.push({ ...page, top: owner.get(href) });
}

// menu.json 里没有、但 pages.json 里有的页面：保留在末尾并标记出来
const orphans = pages.filter((p) => !owner.has(p.href));
for (const p of orphans) rebuilt.push({ ...p, top: p.top ?? "（未归属）" });

await copyFile(join(dir, "pages.json"), join(dir, "pages.json.bak"));
await writeFile(join(dir, "pages.json"), `${JSON.stringify(rebuilt, null, 2)}\n`);

const byTop = {};
for (const p of rebuilt) byTop[p.top] = (byTop[p.top] ?? 0) + 1;
console.log(`菜单 ${menu.length} 组 / 菜单页面 ${order.length} 个 / pages.json ${rebuilt.length} 条`);
console.log("分组计数:", JSON.stringify(byTop));
if (missing.length) console.log(`⚠️  菜单里有但 pages.json 缺数据: ${missing.length} 个`, missing);
if (orphans.length) console.log(`⚠️  pages.json 里有但菜单里没有: ${orphans.length} 个`, orphans.map((o) => `${o.top} › ${o.label}`));
