# 产品文档站骨架（Astro Starlight）

本目录是 **skill 自带的模板**，不是某个站点的实例。`scripts/sync-manuals.mjs` 首次同步时把它复制到用户工程目录的 `site/`（已存在的文件不覆盖），然后每次同步重建 `src/content/docs/`。

- `astro.config.mjs`：读 `site-meta.json` 的 `locales.<key>.nav` 生成「手册首页 + 产品菜单树」侧边栏
- `package.json`：只有 `dev` / `build` / `preview`——内容同步由 skill 的 `sync-manuals.mjs` 负责，站点不反向依赖 skill
- 站点标题、章节、菜单层级全部来自 `guide.md`，这里不写任何产品相关内容

## 在用户工程里怎么用

```bash
node <skill>/scripts/sync-manuals.mjs <slug>   # cwd = 用户工程目录，产出 ./manuals + ./site
cd site && pnpm install && pnpm build          # dist/ 为静态站
```

架构与约定见 `references/publish.md`。
