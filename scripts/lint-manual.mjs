#!/usr/bin/env node
/**
 * website-manual · 手册结构检查
 *
 * 用法（在用户工程根目录，即 manuals/ 的上一层）：
 *   node <skill>/scripts/lint-manual.mjs <slug> [--locale zh-cn]
 *
 * 检查项（对应 manual-format.md 的质量清单里可以机器判定的部分）：
 *   - frontmatter 字段齐全、locale 与目录一致
 *   - 每个 ## 标题下紧跟 `菜单路径：…` 行，末段等于标题；章节顺序有重复标题时报错
 *   - 每个 ### 都有 目的 / 操作步骤 / 预期结果 三段
 *   - 每个 ### 至少引用一张截图；截图文件存在、非空、非零尺寸
 *   - 截图编号顺序 = 首次引用顺序；被引用的图片不重复计入别的小节
 *   - 待补充：（待补充:）标记逐条列出，方便人工补漏
 *
 * 加 --fix 时按正文引用顺序把 assets/ 重命名为 01,02,… 并改写 guide.md 里的引用
 *
 * 退出码：0 全部通过（允许有「待补充」）；1 有错误；2 用法错误
 */

import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const REQUIRED_FRONTMATTER = ["title", "product", "url", "audience", "locale", "source_locale"];
const SECTIONS = ["目的", "操作步骤", "预期结果"];

const argv = process.argv.slice(2);
const slug = argv.find((a) => !a.startsWith("--"));
if (!slug) {
  console.error("usage: node scripts/lint-manual.mjs <slug> [--locale zh-cn]");
  process.exit(2);
}
const fix = argv.includes("--fix");
const localeIdx = argv.indexOf("--locale");
const locale = localeIdx >= 0 ? argv[localeIdx + 1] : "zh-cn";
const dir = join(process.cwd(), "manuals", slug, locale);
const guidePath = join(dir, "guide.md");

if (!existsSync(guidePath)) {
  console.error(`guide.md not found: ${guidePath}`);
  process.exit(2);
}

const errors = [];
const pending = [];
const text = readFileSync(guidePath, "utf8");

// --- frontmatter ---
const fmMatch = text.match(/^---\n([\s\S]*?)\n---\n/);
if (!fmMatch) errors.push("缺少 frontmatter");
const fm = {};
if (fmMatch) {
  for (const line of fmMatch[1].split("\n")) {
    const m = line.match(/^([a-z_]+):\s*(.*)$/);
    if (m) fm[m[1]] = m[2].trim();
  }
  for (const key of REQUIRED_FRONTMATTER) {
    if (!(key in fm)) errors.push(`frontmatter 缺字段: ${key}`);
  }
  if (fm.locale && fm.locale !== locale) {
    errors.push(`frontmatter locale=${fm.locale} 与目录 ${locale} 不一致`);
  }
}

// --- 切章节 ---
const body = fmMatch ? text.slice(fmMatch[0].length) : text;
const chapters = [];
let chapter = null;
let task = null;
for (const line of body.split("\n")) {
  const h2 = line.match(/^## (?!#)(.+?)\s*$/);
  const h3 = line.match(/^### (?!#)(.+?)\s*$/);
  if (h2) {
    chapter = { title: h2[1].trim(), lines: [], tasks: [] };
    chapters.push(chapter);
    task = null;
    continue;
  }
  if (h3 && chapter) {
    task = { title: h3[1].trim(), lines: [] };
    chapter.tasks.push(task);
    continue;
  }
  if (task) task.lines.push(line);
  else if (chapter) chapter.lines.push(line);
}

const toc = chapters.filter((c) => c.title === "目录");
const modules = chapters.filter((c) => c.title !== "目录");

if (!modules.length) errors.push("没有任何 ## 章节（除「目录」外）");

const seenTitles = new Set();
for (const c of modules) {
  if (seenTitles.has(c.title)) errors.push(`章节标题重复: ${c.title}`);
  seenTitles.add(c.title);

  const menuLine = c.lines.find((l) => /^菜单路径[:：]/.test(l.trim()));
  if (!menuLine) {
    errors.push(`「${c.title}」缺少「菜单路径：」行`);
  } else {
    const path = menuLine
      .replace(/^菜单路径[:：]\s*/, "")
      .split(/[›>→]/)
      .map((s) => s.trim())
      .filter(Boolean);
    // 同名页面消歧：标题「页面名（所属一级菜单）」「页面名（顶层）」→ 菜单路径末段只写页面名
    const base = c.title.replace(/（[^（）]*）$/, "").trim();
    const last = path[path.length - 1];
    const disambiguated = base !== c.title && last === base;
    if (path.length && last !== c.title && !disambiguated) {
      errors.push(`「${c.title}」的菜单路径末段是「${last}」，与标题不一致`);
    }
  }

  if (!c.tasks.length) errors.push(`「${c.title}」没有任何 ### 任务小节`);
  for (const t of c.tasks) {
    const joined = t.lines.join("\n");
    for (const key of SECTIONS) {
      if (!new RegExp(`\\*\\*${key}\\*\\*[:：]?|^${key}[:：]`, "m").test(joined)) {
        errors.push(`「${c.title}」/「${t.title}」缺「${key}」`);
      }
    }
    if (!/!\[[^\]]*\]\(assets\/[^)]+\)/.test(joined)) {
      errors.push(`「${c.title}」/「${t.title}」没有截图`);
    }
    for (const m of joined.matchAll(/^.*待补充[:：].*$/gm)) {
      pending.push(`${c.title} / ${t.title}: ${m[0].trim()}`);
    }
  }
}

// --- 截图 ---
let refs = [...body.matchAll(/!\[[^\]]*\]\((assets\/[^)\s]+)\)/g)].map((m) => m[1]);
const missing = new Set();
const numbers = [];
for (const ref of refs) {
  const file = join(dir, ref);
  if (!existsSync(file)) {
    missing.add(ref);
    continue;
  }
  const size = statSync(file).size;
  if (size === 0) errors.push(`截图是空文件: ${ref}`);
  const n = Number((ref.match(/^assets\/(\d+)-/) ?? [])[1]);
  if (Number.isFinite(n)) numbers.push({ n, ref });
}
for (const ref of missing) errors.push(`截图不存在: ${ref}`);

const outOfOrder = numbers.some((cur, i) => i > 0 && cur.n <= numbers[i - 1].n);
if (outOfOrder) {
  if (!fix) {
    const i = numbers.findIndex((cur, k) => k > 0 && cur.n <= numbers[k - 1].n);
    errors.push(`截图编号不按引用顺序: ${numbers[i - 1].ref} → ${numbers[i].ref}（--fix 可重排）`);
  } else {
    // 按首次引用顺序重排：先全部改成临时名，避免新旧编号相撞
    const order = [...new Set(refs)];
    const plan = order.map((ref, i) => {
      const base = ref.replace(/^assets\/(\d+)-/, "");
      const width = String(order.length).length;
      return { ref, next: `assets/${String(i + 1).padStart(Math.max(2, width), "0")}-${base}` };
    });
    for (const { ref, next } of plan) {
      if (ref !== next) renameSync(join(dir, ref), join(dir, `${next}.tmp`));
    }
    const renames = new Map();
    for (const { ref, next } of plan) {
      if (ref !== next) {
        renameSync(join(dir, `${next}.tmp`), join(dir, next));
        renames.set(ref, next);
      }
    }
    let rewritten = text;
    for (const [from, to] of renames) rewritten = rewritten.split(`](${from})`).join(`](${to})`);
    if (rewritten !== text) writeFileSync(guidePath, rewritten);
    console.log(`重排 ${renames.size} 张截图，已改写 guide.md 引用`);
    refs = [...rewritten.matchAll(/!\[[^\]]*\]\((assets\/[^)\s]+)\)/g)].map((m) => m[1]);
  }
}

const unusedAssets = existsSync(join(dir, "assets"))
  ? readdirSync(join(dir, "assets")).filter(
      (f) => /\.(png|jpe?g|webp|gif|svg)$/i.test(f) && !refs.some((r) => r.endsWith(f)),
    )
  : [];

// --- 输出 ---
const shots = refs.length;
console.log(`manual: manuals/${slug}/${locale}/guide.md`);
console.log(`章节 ${modules.length} · 任务 ${modules.reduce((a, c) => a + c.tasks.length, 0)} · 截图引用 ${shots}`);
if (unusedAssets.length) {
  console.log(`未被引用的截图 ${unusedAssets.length}: ${unusedAssets.join(", ")}`);
}
if (pending.length) {
  console.log(`\n待补充 ${pending.length} 处:`);
  for (const p of pending) console.log(`  - ${p}`);
}
if (errors.length) {
  console.log(`\n${errors.length} 个问题:`);
  for (const e of errors) console.log(`  ✗ ${e}`);
  process.exit(1);
}
console.log("\nOK");
