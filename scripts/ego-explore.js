#!/usr/bin/env node
/**
 * website-manual · ego-browser 探索脚本模板
 *
 * 用法：
 *   ego-browser nodejs scripts/ego-explore.js <<'EOF' ... EOF  不行——nodejs 只接受 -e 或 stdin 脚本，
 *   本文件作为模板复制改造，或：
 *   ego-browser nodejs < scripts/ego-explore.js   # 需先替换顶部 CONFIG
 *
 * 每个阶段的产出：
 *   - 控制台打印 taskSpaceId，下一轮用它复用同一空间
 *   - 截图写入 manuals/<slug>/assets/（绝对路径！）
 *   - steps.jsonl 追加操作记录（阶段 5 消费）
 */

import { appendFile, mkdir } from "node:fs/promises";

// ===== CONFIG：每次运行前修改 =====
const CONFIG = {
  spaceName: "manual: example-product", // taskSpace 名，建议带产品 slug
  spaceId: null,                        // 上一轮打印的 id；null = 新建空间
  baseUrl: "https://example.com",
  outDir: "/abs/path/manuals/example-product", // 必须绝对路径
  module: "示例模块",                     // 当前模块名，写进 steps.jsonl
};

const task = CONFIG.spaceId
  ? await taskSpace(CONFIG.spaceId)
  : await taskSpace(CONFIG.spaceName);
const page = (await task.pages())[0] ?? (await task.newPage());

await mkdir(`${CONFIG.outDir}/assets`, { recursive: true });

const shot = async (name) => {
  const file = `${CONFIG.outDir}/assets/${name}.png`;
  await page.screenshot({ path: file });
  return file;
};
const record = (step, action, screenshot, expect) =>
  appendFile(
    `${CONFIG.outDir}/steps.jsonl`,
    JSON.stringify({ module: CONFIG.module, feature: "待填", step, action, screenshot, expect }) + "\n",
  );

// ===== 探索主流程：按 modules 逐个来 =====
// 下面是「打开 → snapshot → 点击 → 截图 → 记录」的最小循环，按实际站点改：

await page.goto(CONFIG.baseUrl);
await page.waitForLoadState();
console.log(await page.snapshot()); // 第一轮：拿语义树，人工/LLM 选 @ref

// 示例（按 snapshot 里的实际 ref 替换）：
// await page.click("@21", { label: "打开项目导航" });
// await page.waitForSelector("loc=css:#main");
// const f1 = await shot("01-projects-nav");
// await record(1, "点击左侧导航「项目」", f1, "进入项目列表页");

console.log({ taskSpaceId: task.spaceId, page: page.label });
// 不要在这里 finish()——探索跨多轮，finish 只在整个手册任务结束时调用
