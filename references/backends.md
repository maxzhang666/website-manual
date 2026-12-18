# 浏览器后端

三种后端可互换：它们都产出「导航 → 操作 → 截图」的同一套动作，只是接入方式不同。按场景选一个，必要时可在同一项目里混用（探索用 ego lite，批量截图用 Playwright）。

## 1. Playwright（默认推荐）

适合：公开网站、需要脚本可复现、CI 友好。

```ts
import { chromium } from "playwright";

const browser = await chromium.launch({ headless: false }); // 手册制作建议 headed，方便观察
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(url);

// 登录态持久化
await context.storageState({ path: "state.json" });            // 登录后保存
const ctx2 = await browser.newContext({ storageState: "state.json" }); // 下次复用
```

要点：
- 截图：`page.screenshot({ path, fullPage: false })` —— 手册截图用视口截图，不要 fullPage（除非该步骤本身在展示整页）
- 等待：`waitForLoadState("networkidle")` 或具体 selector，不要 `waitForTimeout` 瞎等
- 登录：首次手动/脚本登录后 `storageState` 落盘，后续运行复用

## 2. Chrome CDP（复用本机 Chrome）

适合：目标网站对自动化浏览器有检测、或需要本机 Chrome 的扩展/登录态。

```bash
# 启动独立实例（不要直接连用户日常 Chrome，profile 冲突）
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-port=9222 --user-data-dir=/tmp/manual-chrome-profile
```

```ts
import { chromium } from "playwright";
const browser = await chromium.connectOverCDP("http://localhost:9222");
const context = browser.contexts()[0];
const page = await context.newPage();
```

要点：
- `connectOverCDP` 后 Playwright API 照常用，截图/等待语义不变
- 登录态存在 `--user-data-dir` 指定的 profile 里，复用同一目录即保留登录
- 用完记得杀掉这个 Chrome 实例，不要动用户自己的浏览器

## 3. ego-browser / ego lite（复用用户已登录会话）

适合：需要用户个人账号才能看到的功能（内部系统、付费产品后台）。ego lite 是用户日常在用的 Chromium，登录态天然存在。

```bash
ego-browser skill   # 版本升级后先跑一次，确认 API 没变
```

脚本通过 `ego-browser nodejs` 提交，核心对象：

```js
const task = await taskSpace("manual: <产品名>");
const page = task.page("p1");
await page.goto(url);
console.log(await page.snapshot());              // 语义树，拿 @ref 做选择器
await page.click("@21");                          // 或 loc=css: / text= / loc=role:
await page.screenshot({ path: "/abs/path/assets/01-x.png" }); // 必须绝对路径
```

要点：
- 每次 `ego-browser nodejs` 是新 Node 进程；TaskSpace/Page 跨调用持久，打印 `taskSpaceId` 供下一轮 `taskSpace(<id>)` 复用
- 优先 snapshot + `@ref`/`loc=` 语义选择器；canvas/富文本界面才用 `mouse`/`keyboard` + 截图
- `page.screenshot({ path })` 的 path 必须绝对路径
- 结束时 `await task.finish({ keep: [] })` 收尾
- 需要登录时：`await task.handOff()` 交给用户手动登录，用户确认后 `takeOverTaskSpace(<id>)` 继续——这正是「按需登录并保存状态」的 ego 版实现（登录态留在 ego profile，无需 storageState）

## 截图标注：取元素坐标

各后端拿目标元素 bounding box 的方式（供 steps.jsonl 的 `highlight` 字段）：

- **Playwright**：`await locator.boundingBox()` → `{x, y, width, height}`（页面坐标）；视口截图时用 `page.evaluate` 取 `getBoundingClientRect` 得视口坐标
- **ego**：`await page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return {x: r.x, y: r.y, width: r.width, height: r.height}; }, "css selector")`——`getBoundingClientRect` 直接给视口坐标，与视口截图匹配
- **Chrome CDP**：同 ego，`Runtime.evaluate` + `getBoundingClientRect`

统一规则：**先滚动到位 → 取坐标 → 立刻截图**，三步之间页面不能动；selector 方式记录后处理时重取，坐标方式必须当场记。

## 选择决策

1. 用户没提登录/账号 → Playwright，headed 模式边跑边看
2. 用户说「我本机 Chrome 已登录」→ Chrome CDP 或 ego lite
3. 需要用户的个人登录态 → ego lite（`handOff` 流程）
4. 批量重复截图且登录态已解决 → Playwright + storageState 最快
