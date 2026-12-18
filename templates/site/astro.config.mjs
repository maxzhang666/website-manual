import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";
import starlightImageZoom from "starlight-image-zoom";
import starlightLinksValidator from "starlight-links-validator";
import { existsSync, readFileSync } from "node:fs";

// 一站一产品：node scripts/sync-manuals.mjs <slug> 写入 site-meta.json
const META_URL = new URL("./site-meta.json", import.meta.url);
const meta = existsSync(META_URL)
  ? JSON.parse(readFileSync(META_URL, "utf8"))
  : { title: "产品操作指南", defaultLocale: "zh-cn", locales: { "zh-cn": { nav: [] } } };

const LOCALE_LABEL = {
  "zh-cn": "简体中文",
  "zh-tw": "繁體中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
};

const localeKeys = Object.keys(meta.locales);
const defaultLocale = meta.defaultLocale ?? localeKeys[0] ?? "zh-cn";
const locales = Object.fromEntries(
  localeKeys.map((key) => [key, { label: LOCALE_LABEL[key] ?? key }]),
);

// 侧边栏：简介 + 站点导航树，层级与产品菜单一致（分组节点不可点，页面才是链接）
// 每项在多语言里的文案按同一路径取其他 locale 的 nav，供切换语言时换标签
const navOf = (key) => meta.locales[key]?.nav ?? [];
// 多语言按位置翻：同一本手册各 locale 的 nav 结构一一对应，位置对不上就退回默认语言文案
const nodeAt = (key, path) =>
  path.reduce((level, i) => level?.[i]?.items ?? level?.[i], navOf(key));
const toSidebar = (items, path = []) =>
  items.map((item, i) => {
    const here = [...path, i];
    const translations = Object.fromEntries(
      localeKeys
        .filter((k) => k !== defaultLocale)
        .map((k) => [k, nodeAt(k, here)?.label ?? item.label])
        .filter(([k, label]) => label !== item.label),
    );
    if (item.items) {
      return { label: item.label, translations, collapsed: false, items: toSidebar(item.items, here) };
    }
    return { label: item.label, translations, slug: item.file };
  });

const sidebar = [
  {
    label: "手册首页",
    translations: localeKeys.includes("en") ? { en: "Overview" } : {},
    slug: "index",
  },
  ...toSidebar(navOf(defaultLocale)),
];

export default defineConfig({
  site: process.env.SITE_URL ?? "http://localhost:4321",
  redirects: { "/": `/${defaultLocale}/` },
  // 整屏 UI 截图里 10px 级文字多，webp 默认质量会把小字糊掉；提到 92 换取可读性
  image: { service: { entrypoint: "astro/assets/services/sharp", config: { webp: { quality: 92 } } } },
  integrations: [
    starlight({
      title: meta.title,
      defaultLocale,
      locales,
      sidebar,
      customCss: ["./src/styles/custom.css"],
      // 截图点开即灯箱放大：手册页面都是整屏截图，缩略状态下看不清按钮
      plugins: [starlightImageZoom()],
    }),
    starlightLinksValidator(),
  ],
});
