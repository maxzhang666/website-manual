# website-manual

给一个网址，产出一份能直接交付的网站操作手册。

不是让模型凭想象写帮助文档，而是驱动真实浏览器把功能走一遍：菜单怎么点、表怎么筛、弹窗填什么，都在真实界面上验证过，每一步配截图。产出是 Markdown 正文 + `assets/` 截图，可评审、可 diff、可二次排版成文档站。

## 什么时候用

- 需要给一套后台/CRM/SaaS 写使用手册，但系统本身没有文档或文档过期
- 新人培训材料、交付验收材料、客户自助帮助中心，要求图文对照
- 需要在短时间内覆盖几十个页面，人工写不现实

不适合：需要业务判断而非界面操作的说明、API/开发文档、营销文案。

## 怎么用

把本目录作为一个 skill 装进 agent（claude code / omp 等支持 `SKILL.md` 的宿主），然后正常提问即可，比如：

```
帮我给 https://example.com 写一份操作手册，重点是订单和售后模块
```

agent 会先确认范围，再依次：

1. **收集输入** —— 网址、产品名、目标读者、是否需要登录
2. **规划探索** —— 抓导航菜单，给出「模块 → 页面 → 截图」清单，等你冻结
3. **探索截图** —— 按清单操作真实界面并逐张截图
4. **生成大纲** —— 章节结构，等你确认
5. **撰写手册** —— 每个功能一节：目的 → 操作步骤 → 截图 → 预期结果
6. **输出** —— Markdown + 截图目录，可再同步成文档站

说「直接生成」可以跳过 2、4 两步确认。

## 你会拿到什么

```
manuals/<product-slug>/zh-cn/
├── guide.md          # 手册正文，按产品菜单树组织
└── assets/           # 全屏截图，01-xxx.png 顺序与步骤一致
```

需要文档站时，同一份 `guide.md` 可以同步成 Astro Starlight 站点：导航结构与产品自身的菜单树一致，图片点击放大，深色模式自动适配。

## 需要登录的网站

三种浏览器后端，按场景选：

| 场景 | 后端 |
|---|---|
| 公开网站、要可复现的脚本 | Playwright |
| 复用本机 Chrome 的登录态和扩展 | Chrome CDP |
| 直接用你已登录的个人会话 | ego-browser (ego lite) |

对比与接入方式见 `references/backends.md`。

## 目录

```
SKILL.md                  # skill 入口：核心思路、六阶段流程、产物约定、质量检查
references/
  workflow.md             # 每阶段具体做什么，ego-browser 操作要点
  manual-format.md        # 手册结构与每节模板、frontmatter 规范
  backends.md             # 三种浏览器后端对比
  publish.md              # 同步成 Starlight 站点
scripts/
  crawl-menu.js           # 一次抓完菜单树与页面结构
  run-plan.js             # 按 JSON 动作清单批量跑步骤并截图
  ego-explore.js          # ego-browser 探索脚本模板
  sync-manuals.mjs        # 手册 → 站点内容
  lint-manual.mjs         # 手册结构检查
templates/site/           # Starlight 站点骨架，首次同步时铺到用户工程
```
