# 发布层：manuals → 静态文档站

## 核心约定：一个产品一个文档站

文档站服务的对象是**用户提交的那个网站**这一个产品，不是多个产品手册的聚合站。

- 站点标题 = 产品名（手册 frontmatter 的 `product`）
- 站点内容根 = 该产品的手册：`##` 是站内一个**页面**（= 产品的一个二级菜单），`###` 任务是页内 TOC
- **站点侧边栏 = 产品菜单树**：`##` 下的 `菜单路径：一级 › 二级` 决定它挂在哪个一级菜单分组下，顺序 = 手册章节顺序 = 界面菜单顺序
- 要服务第二个产品，就另起一份 `site/`（骨架来自 `templates/site/`）——不是把两本手册塞进一个站

```
<用户工程>/manuals/<slug>/<locale>/guide.md   # canonical 手册（单文件）
        │
        ▼  node <skill>/scripts/sync-manuals.mjs <slug>     # cwd = 用户工程
<用户工程>/site/                     # 首次同步从 skill 的 templates/site/ 铺开（不覆盖已有文件）
<用户工程>/site/src/content/docs/<locale>/   # 生成物，每次同步先清空再写
        ├── index.md               # 手册首页：简介 + 章节目录
        ├── <模块>.md              # 每个 ## 一页
        └── assets/                # 截图原样复制
        │
        ▼  Astro Starlight（cd site && pnpm build）
<用户工程>/site/dist/                # 静态站，可部署到任意静态托管
```

- **产物在用户工程里，不在 skill 里**：`sync-manuals.mjs` 以 `process.cwd()` 为根，只从 skill 里读 `templates/site/`。skill 仓库永远不出现 `manuals/` 或 `site/`——那是用户的交付物；同一 skill 服务多个网站时，每个网站各自一份 `manuals/` + `site/`
- **骨架在 skill 里**：`templates/site/`（astro.config.mjs / package.json / content.config.ts / tsconfig.json / README）随 skill 版本管理。`cpSync(..., {force:false})` 只补缺，用户改过的 `astro.config.mjs` 不被覆盖
- **站点不回指 skill**：模板的 `package.json` 只有 `astro dev/build/preview`，没有 sync 步骤——同步由 agent 显式跑，用户工程可直接搬走、单独部署
- **模板升级**：`force:false` 意味着已有 `site/` 不会被新模板覆盖。模板改了结构（如 `package.json` 脚本、`astro.config.mjs` 逻辑）时，删掉对应文件再同步一次即可补齐；`src/content/docs/` 每次都会重建，删了不丢内容
- **canonical 单一来源**：手册只写 `manuals/<slug>/<locale>/guide.md`；`site/src/content/docs/` 每次同步前整目录清空，站点没有"手写页面"这一层
- **sync 拆页规则**：`## 目录` 整节丢弃（index 按章节页重新生成）；其余每个 `## xxx` 生成 `<fileSlug>.md`（保留中文、ASCII 转小写，重名加 `-2`）；intro 里与 title 相同的首个 H1 去掉避免重复
  - 必须小写：Starlight 的 content id 会转小写，文件名若含大写（`AZ投诉管理.md` → id `az投诉管理`）sidebar 的 `slug` 就匹配不上，构建直接报 "slug does not exist"
- **侧边栏 = 产品菜单树**：sync 从每章的 `菜单路径：一级 › 二级` 行还原 nav（`site-meta.json` 的 `locales.<key>.nav`：`{label, items:[…]}` 是分组，`{label, file}` 是页面，可嵌套任意层（一级 → 二级 → 子页签）），`astro.config.mjs` 生成「手册首页 + 一级菜单分组 → 二级菜单页」。分组标题是纯文本（对应产品里只能展开、不能点的一级菜单），页面才是链接；`collapsed: false` 默认展开。顺序 = guide.md 顺序 = 界面菜单顺序，不靠目录名字典序
  - 没写 `菜单路径` 的旧手册退化成平铺：该章自成顶层条目，不会渲染出错误的分组
  - Starlight 的 `locales.<key>` 没有 sidebar 字段，单一 sidebar 里用 `translations` 给其他语言换标签
  - sidebar 条目用 `slug`（内容 id，**不带 locale 前缀**）；`link` 形式的内部链接才由 Starlight 自动拼 locale
- **slug 来源**：`node <skill>/scripts/sync-manuals.mjs <slug>`；省略时沿用 `site/site-meta.json` 里上次的 slug，所以重复同步不用每次带参数
- **locale 目录名小写**（`zh-cn`、`en`）：Starlight locale key/目录名是小写 BCP-47。只有手册里实际存在的 locale 才会出现在站点配置里，其余语言由 Starlight 回退到默认语言
- **页面链接**：index 的目录用绝对路径 `/<locale>/<模块>/`——guide.md 里写 `(#anchor)` 的跨章节锚链在拆页后会失效，写作时不要跨 `##` 锚链
- **搜索**：Pagefind 构建期生成，无后端依赖
- **截图灯箱**：`starlight-image-zoom` —— 手册里全是整屏截图，缩略状态看不清按钮，点图全屏放大并支持缩放/切换
- **图片边缘**：`templates/site/src/styles/custom.css`（`customCss` 挂载）给正文图片加 1px `--sl-color-gray-5` 边线 + 浅投影。整屏 UI 截图多是白底，站点正文也是白底，没有边线时截图和页面糊成一片找不到边界；资产不动，纯 CSS
- **深色主题下的白底截图**：同一份 CSS 里 `[data-theme=dark] img { filter: brightness(0.82) contrast(1.05) }` 把整屏白图压一档当磨砂，鼠标悬停恢复原亮度；灯箱里不压，放大查看始终是原始亮度。实测白区均值 253 → 202，悬停回到 242
- **断链检查**：`starlight-links-validator` —— 构建期校验站内**页面链接与锚点**（章节改名、目录链接失效会直接构建失败）。实测它不管 `![](assets/…)` 这类资源引用，截图缺失靠 `lint-manual.mjs` 兜住

### 可选插件（默认不装，按需再说）

| 插件 | 用途 | 何时值得装 |
|---|---|---|
| `starlight-llms-txt` | 生成 `/llms.txt`、`/llms-full.txt` | 希望 AI 直接读整本手册当知识库 |
| `starlight-versions` | 多版本手册共存（v1/v2） | 产品按版本发手册，且旧版仍要能查 |
| `starlight-scroll-to-top` | 回到顶部按钮 | 章节很长、整屏截图多 |
| `@astrojs/sitemap` | sitemap（Starlight 已内置） | 需要提交搜索引擎 |
| `astro-compress` | HTML/CSS/JS 压缩 | 部署体积敏感；截图已由 Astro 转 webp，收益主要在文本 |

装法与上面两个一致：`pnpm add <pkg>`，在 `astro.config.mjs` 的 `starlight({ plugins: [...] })` 里注册；需要 `integrations` 的（如 `astro-compress`）加到数组外层。新增依赖要同步回 `templates/site/package.json`，否则用户工程铺出来的骨架装不上。

## 命令

```bash
# cwd = 用户工程目录
node <skill>/scripts/sync-manuals.mjs my-product   # 首次/换手册；省略 slug 则沿用 site/site-meta.json
cd site
pnpm install          # 首次
pnpm build            # astro build → dist/
pnpm dev              # astro dev（localhost:4321），改完手册要重跑 sync
pnpm preview          # 预览 dist
```

注意：Astro 7 要求 Node ≥22.23.4；本机 nvm 有 v22.23.4，`export PATH="$HOME/.nvm/versions/node/v22.23.4/bin:$PATH"`。

手册写完后跑结构检查（见 `scripts/lint-manual.mjs`），别只靠肉眼过质量清单：

```bash
node <skill>/scripts/lint-manual.mjs my-product          # 有错 exit 1
node <skill>/scripts/lint-manual.mjs my-product --fix     # 顺带按阅读顺序重排截图编号
```
