# website-manual · scripts

| 文件 | 用途 |
|---|---|
| `ego-explore.js` | ego-browser 探索脚本模板：TaskSpace 复用、截图落盘、steps.jsonl 记录。复制后改 CONFIG 和操作序列 |
| `sync-manuals.mjs` | 在**用户工程目录**（cwd）里把 `manuals/<slug>/` 同步成 `site/` 文档站：首次从 skill 的 `templates/site/` 铺骨架、guide.md 按 `##` 拆页、写 `site-meta.json`（含菜单树）、内容目录整目录重建。skill 目录内不写产物 |
| `lint-manual.mjs` | 手册结构检查：frontmatter、每个 `##` 的 `菜单路径` 行与标题一致性、每个 `###` 的三段结构、截图存在性与编号顺序、`待补充` 清单。`--fix` 按阅读顺序重排截图编号并改写引用。退出码 1 = 有错 |
| `crawl-menu.js` | ego-browser 批量抓取：按各自容器展开左侧菜单树（一级菜单可为可展开分组或直接链接的叶子项），逐页读标题/URL/tab/筛选字段/按钮/行操作/数据条数，输出 `menu.json` + `pages.json` + 每页概览图；按 href 去重、支持断点续抓与 `hrefFilter` 白名单 |
| `run-plan.js` | 声明式动作清单执行器：读 JSON（`goto/click/shot/wait/eval/closeModals`）批量执行并写 `steps.jsonl`，阶段 3 截图主力。清单可重跑 |

Playwright / Chrome CDP 后端暂无脚本模板——它们的 API 与 ego 不同，建议直接在会话里按 `references/backends.md` 的片段现写；等第二个真实项目验证过流程后再沉淀成模板。
