#!/usr/bin/env node
/**
 * manuals/<slug> → site/ 内容同步（一站一产品）
 *
 * 文档站服务的对象是「用户提交的那个网站」这一个产品，不是多个产品的手册聚合站。
 * 因此站点内容根就是该产品：
 *
 *   manuals/<slug>/<locale>/guide.md   → docs/<locale>/index.md    （手册首页：简介 + 目录）
 *   guide.md 的每个 ## <模块>          → docs/<locale>/<模块>.md   （每个产品功能模块一页）
 *   manuals/<slug>/<locale>/assets/    → docs/<locale>/assets/
 *
 * 首次运行时把 skill 里 templates/site/ 的骨架复制到 <cwd>/site/（不覆盖已存在的文件）。
 * 同时写 site/site-meta.json（站点标题 + 各 locale 的菜单树），astro.config 据此生成侧边栏。
 *
 * 输出落在**当前工作目录**（用户的工程目录），不在 skill 目录里：
 *   <cwd>/manuals/<slug>/<locale>/   ← 手册（canonical，由探索阶段产出）
 *   <cwd>/site/                      ← 文档站（首次同步从 skill 的 templates/site/ 铺骨架）
 *
 * 用法：node <skill>/scripts/sync-manuals.mjs <slug>      # cwd = 用户工程目录
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = process.cwd();
const SRC = join(root, "manuals");
const SITE = join(root, "site");
const DOCS = join(SITE, "src/content/docs");
const META = join(SITE, "site-meta.json");

// slug：命令行参数优先，其次沿用上一次同步（site/site-meta.json）
const slug =
  process.argv[2]?.trim() ||
  (existsSync(META) ? JSON.parse(readFileSync(META, "utf8")).slug : null);
if (!slug) {
  console.error("usage: node scripts/sync-manuals.mjs <slug>");
  process.exit(2);
}
const slugDir = join(SRC, slug);
if (!existsSync(slugDir)) {
  console.error(`manuals/${slug} 不存在（当前目录 ${root}）`);
  process.exit(2);
}

// ---- 站点骨架：首次同步时从 skill 的 templates/site/ 铺到用户工程，已有文件不覆盖 ----
const TEMPLATE = join(SKILL, "templates/site");
if (existsSync(TEMPLATE)) cpSync(TEMPLATE, SITE, { recursive: true, force: false, errorOnExist: false });

// ---- 站点内容完全由手册生成：先清空，避免残留旧章节/旧页面 ----
rmSync(DOCS, { recursive: true, force: true });
mkdirSync(DOCS, { recursive: true });

const written = [];
const writeFile = (abs, content) => {
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  written.push(relative(DOCS, abs));
};

// ---- guide.md 解析 ----

const splitFrontmatter = (md) => {
  const m = md.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!m) return { fm: {}, body: md };
  const fm = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^(\w+):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, "");
  }
  return { fm, body: md.slice(m[0].length) };
};

// 章节文件名：保留 CJK，去掉文件系统 / URL 不友好字符（含全角标点）；ASCII 一律小写
// （Starlight 的 content id 会转小写，文件名不同大小写会导致 sidebar slug 匹配不上；
//  全角括号等若保留在文件名里，Astro 的 slug 归一化会把它丢掉，sidebar 引用就对不上）
const fileSlug = (text) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[\\/:*?"<>|#%&{}$!'@+`=~\[\]]/g, "")
    .replace(/[\u3000-\u303f\uff00-\uffef]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "section";

// 章节内的「菜单路径：一级 › 二级」行 → 导航树。顶层菜单页只写自身名称。
const MENU_PATH = /^\s*菜单路径[:：]\s*(.+?)\s*$/m;
const parseMenuPath = (title, bodyLines) => {
  const hit = bodyLines.join("\n").match(MENU_PATH);
  const path = hit
    ? hit[1]
        .split(/\s*(?:›|>|→|\/)\s*/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  if (!path.length) return [];
  // 同名页面消歧写法「页面名（所属一级菜单）」与「页面名（顶层）」：末段带括号后缀时视为等于标题
  const base = path.at(-1)?.replace(/（[^（）]*）$/, "").trim();
  if (path.at(-1) !== title && !(base && title.startsWith(base) && /（[^（）]*）$/.test(title))) {
    // 末段必须等于章节标题，否则分组会与页面名重复——保留作者写的路径，但提醒修
    console.warn(`warn: 「${title}」的菜单路径末段不是章节标题：${path.join(" › ")}`);
    return path;
  }
  return path.slice(0, -1);
};

// ## 为产品功能模块；## 目录 丢弃（index 里按章节页重新生成）
const parseSections = (body) => {
  const intro = [];
  const sections = [];
  let cur = null;
  let inIntro = true;
  for (const line of body.split("\n")) {
    const h2 = line.match(/^## (?!#)(.+?)\s*$/);
    if (h2) {
      inIntro = false;
      cur = h2[1].trim() === "目录" ? null : { title: h2[1].trim(), body: [] };
      if (cur) sections.push(cur);
      continue;
    }
    if (cur) cur.body.push(line);
    else if (inIntro) intro.push(line);
  }
  return { intro: intro.join("\n").trim(), sections };
};

const countPages = (nav) => nav.reduce((n, item) => n + (item.items ? countPages(item.items) : 1), 0);

// ---- 主流程 ----

const locales = readdirSync(slugDir)
  .filter((l) => statSync(join(slugDir, l)).isDirectory())
  .filter((l) => existsSync(join(slugDir, l, "guide.md")))
  .sort();

let siteTitle = null;
let manualTitle = null;
const meta = { slug, title: null, manualTitle: null, defaultLocale: locales[0] ?? "zh-cn", locales: {} };

for (const locale of locales) {
  const localeDir = join(slugDir, locale);
  const { fm, body } = splitFrontmatter(readFileSync(join(localeDir, "guide.md"), "utf8"));
  const title = fm.title ?? slug;
  const outBase = join(DOCS, locale);
  if (!siteTitle) {
    // 站点标题 = 产品名（文档站只服务这一个产品），页面标题用手册标题
    siteTitle = fm.product ?? title;
    manualTitle = title;
    meta.title = siteTitle;
    meta.manualTitle = manualTitle;
  }

  // 非 guide.md 的产物（assets/ 等）原样复制；工作区中间产物不进站点
  const SKIP = new Set(["guide.md", "steps.jsonl"]);
  for (const entry of readdirSync(localeDir)) {
    if (SKIP.has(entry)) continue;
    const from = join(localeDir, entry);
    cpSync(from, join(outBase, entry), { recursive: true });
    written.push(relative(DOCS, join(outBase, entry)));
  }

  // 每个 ## 一页
  const { intro, sections } = parseSections(body);
  const used = new Set(["index"]);
  const pages = sections.map((sec) => {
    let name = fileSlug(sec.title);
    for (let i = 2; used.has(name); i++) name = `${fileSlug(sec.title)}-${i}`;
    used.add(name);
    const abs = join(outBase, `${name}.md`);
    writeFile(abs, `---\ntitle: ${sec.title}\n---\n\n${sec.body.join("\n").trim()}\n`);
    return { title: sec.title, file: name, group: parseMenuPath(sec.title, sec.body) };
  });

  // 按菜单树聚合：菜单路径的每一段一个分组节点，页面挂在自己那一层
  // （menus 只有两层时就是「一级菜单 → 二级菜单页」；更深的层级照样能嵌套）
  const nav = [];
  for (const page of pages) {
    let level = nav;
    for (const label of page.group) {
      let node = level.find((n) => n.items && n.label === label);
      if (!node) level.push((node = { label, items: [] }));
      level = node.items;
    }
    level.push({ label: page.title, file: page.file });
  }

  // index.md：frontmatter 取 title，正文去首个 H1，附章节目录
  const introText = intro.replace(/^#\s+[^\n]+\n/, "").trim();
  const tocOf = (items, depth) =>
    items
      .map((item) => {
        const pad = "  ".repeat(depth);
        return item.items
          ? `${pad}- ${item.label}\n${tocOf(item.items, depth + 1)}`
          : `${pad}- [${item.label}](/${locale}/${item.file}/)`;
      })
      .join("\n");
  const toc = pages.length ? `\n## 目录\n\n${tocOf(nav, 0)}\n` : "";
  writeFile(join(outBase, "index.md"), `---\ntitle: ${title}\n---\n\n${introText}${introText ? "\n" : ""}${toc}`);

  meta.locales[locale] = { nav };
}

writeFileSync(META, JSON.stringify(meta, null, 2));
console.log(
  `synced ${slug}: ${Object.values(meta.locales).reduce((n, l) => n + countPages(l.nav) + 1, 0)} pages, ${locales.length} locale(s), ${written.length} files`,
);
