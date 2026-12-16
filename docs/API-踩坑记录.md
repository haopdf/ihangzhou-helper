# iHangzhou 内容 API 踩坑记录（给后续 AI / 脚本）

> 记录时间：2026-12-13，一次把 60+ 篇公众号稿批量发到站点时踩到的全部坑。
> 配套文档：`docs/API-for-ai-callers.md`（接口契约）、`docs/API.md`。

---

## 一、查重规则：最容易踩死的一条

`api/articles.js` 里的相似度算法：

```
score = 0.6 × (topics 命中率) + 0.25 × (cat 完全相同) + 0.4 × (标题 bigram Jaccard)
score >= 0.5  →  409 DUP_PUBLISHED
```

**踩坑现场**：批量发 60 篇时，给每篇都传了 `topics: ["杭州", "xxx"]`。
结果是 `0.6 × (1/2) = 0.3` + 同分类 `0.25` = **0.55 ≥ 0.5**，从第二篇起全部被拒，
而报错信息里给的"相似文章"看起来毫不相干（建德草莓 vs 年宵花），让人误以为是 bug。

**规则**：

- `topics` 里**不要**写「杭州」这类城市名/通用词，只写本文独有的 1–2 个主题词。
- 批量发稿时先不传 `topics`，全部发完再按需补（更新走同 slug 覆盖）。
- **没有 `force` 参数**，传了也照样 409。想发只能改 `topics` / 改 slug。

## 二、slug：拼音转写会漂移

- `"2.8万亩"` → `2-8-wan-mu` 还是 `28-wan-mu` 取决于转写实现，重跑一次就可能生成新 slug，
  同一篇文章在站上出现两份。
- 建议 slug 固定成 `20261213-jian-de-cao-mei` 这种"日期 + 关键词"形式，或在发布前
  `GET /api/articles?q=<标题关键词>` 确认没发过。

## 三、请求本身

- **必须带浏览器 UA**。不带 UA 会被 Cloudflare 直接挡回 `error code: 1010`（不是 401，容易误判成密码错）。
- 批量发布每篇间隔 0.3–0.5s；偶发超时直接重试即可（同 slug 是幂等的覆盖写）。
- 写操作必须 `Authorization: Bearer <CMS_ADMIN_PASSWORD>`；`GET /api/articles` 免认证。

## 四、分类：只能用线上既有的「NN-名字系列」

- 站上历史文章 2731 篇、44 个分类，全部是 `NN-分类名系列` 格式。
- 列表页 `cleanCat()` 会去掉 `NN-` 和「系列」两个字，所以 `10-房产楼市` 与 `10-房产楼市系列`
  在 tab 上会合并，但后台数据会看着乱，**统一写全称**。
- 高频分类（可直接用）：

  `01-美食系列`、`02-记忆系列`、`03-人物系列`、`04-街道系列`、`05-亲子时光系列`、
  `06-杭州文化系列`、`07-民俗文化系列`、`08-现代杭州系列`、`09-医疗健康系列`、
  `10-房产楼市系列`、`11-旅游攻略系列`、`12-热点时事系列`、`12-科技发展系列`、
  `13-运动健身系列`、`14-办事指南系列`、`14-生活指南系列`、`15-博物馆系列`、
  `18-周末休闲系列`、`19-杭州特色系列`、`21-驾考停车系列`、`22-法律维权系列`、
  `24-运河文化系列`、`25-多元文化系列`

- 新开分类请用**空号**（27 / 28 / 29 目前没人用）。本次新增：`27-交通出行系列`。
- 踩过的错：把办事类写成 `13-办事指南系列`（13 是运动健身），正确是 `14-办事指南系列`。

## 五、封面与配图

- `cover` **支持绝对 URL**（微信 mmbiz CDN 的图可以直接用），不必先塞进 `/images`。
  手册早期写的"须为站点已有图片"是旧限制，已不成立。
- 不传 `cover` 时，文章页和列表页会显示 `images/logo-mark-192.png`（很丑），建议必传。
- 正文图用 Markdown `![图](https://...)`，`md2html` 会转成 `<img>`；mmbiz 图可直接引用，
  `data-src` 才是真实地址。建议每篇 ≥3 张（含顶部 banner）。

## 六、列表页和 API 是两套数据（本次已修）

- `/articles.html` 原来只 `fetch('articles/index.json')` —— 那是构建期生成的静态索引（2731 篇），
  **CMS 通过 API 发布的文章完全不在里面**，所以列表看不到、分类 tab 也没有新分类。
- 2026-12-13 起 `articles.html` 会 `Promise.all` 同时拉 `articles/index.json` 和
  `/api/articles?limit=500`，合并去重；CMS 文章按 `publishedAt` 倒序置顶，链接走 `/p/<slug>`，
  历史静态文章仍走 `articles/<slug>.html`。
- 仍未覆盖：频道页 / 栏目页（`cat.html`、各 `*.html` 的"相关文章"）读的是
  `/api/articles-index`（其数据来自 `articles/index.json`），**新发的文章不会进这些页面**，
  需要另外接。

## 七、从公众号草稿迁到站点：HTML 结构坑

- 微信编辑器导出的 HTML 大量用 `<section>` 充当段落甚至小标题，只按 `<p>` 抓正文，
  一篇文章会只剩开头 200 字（本次 11 篇中招，站上是空壳）。
  规则：`section` 内没有块级子元素 → 当段落；`style` 里 `font-size ≥ 17px` 或 `font-weight:bold`
  且长度 ≤ 40 字 → 当 `## 小标题`。
- 截断「往期回顾」必须按**精确文本**匹配（`text.strip().startswith('往期回顾') and len < 20`）。
  用 `'往期回顾' in section.get_text()` 会命中包住全文的外层 section，把整篇删光。
- `digest` 字段就是写好的摘要，直接当 `summary`；不要把正文第一段当摘要。

## 八、发布后自检三件事

1. `GET /api/articles?slug=<slug>`，看返回的 `markdown` 长度是否和原稿相当（不是 200 字）。
2. 打开 `https://www.ihangzhou.net/p/<slug>`，数一下 `<img>` / `<h2>` 数量是否符合预期。
3. 打开 `https://www.ihangzhou.net/articles.html?cat=<分类名>`，确认能筛到这篇。

---

## 九、一段可直接用的最小发布脚本（Python）

```python
import json, os, urllib.request

BASE = 'https://www.ihangzhou.net/api/articles'
HEAD = {
  'Authorization': 'Bearer ' + os.environ['CMS_ADMIN_PASSWORD'],  # 只从环境变量读取，勿硬编码
  'Content-Type': 'application/json',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
}

def post(payload):
    req = urllib.request.Request(BASE, data=json.dumps(payload, ensure_ascii=False).encode(),
                                 method='POST', headers=HEAD)
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode())

post({
  'slug': '20261213-jian-de-cao-mei',
  'title': '建德草莓降价了',
  'markdown': '![banner](https://...)\n\n> 📌 快速版：……\n\n## 一、……\n\n正文……',
  'cat': '01-美食系列',
  'summary': '60–160 字，独立成段，别抄正文首段',
  'cover': 'https://mmbiz.qpic.cn/.../640',
  'tags': ['草莓', '建德'],
  # 'topics': [],   # 批量发时先别传，见第一节
  'status': 'published',
})
```

---

## 十、工具脚本与索引的坑（2026-12-16）

### 10.1 `tools/*.js` 在 `"type": "module"` 下直接崩溃

仓库 `package.json` 是 `"type": "module"`，但 `tools/article-generator.js`、
`tools/wechat-sync.js`、`tools/wechat-sync-action.js` 仍用 CommonJS 的
`require('fs')` / `__dirname`，运行即报
`ReferenceError: require is not defined in ES module scope`。

处理：统一改为 ESM（`import fs from 'node:fs'`、
`const __dirname = path.dirname(fileURLToPath(import.meta.url))`）。
新增工具脚本一律用 ESM 写法。

### 10.2 占位/模板壳文件会进 sitemap 与文章列表

`articles/` 下长期堆积着「非遗类-xx-占位-主题名称」「房产楼市-32-第xx篇文章-模板」
等空壳文件，它们同时出现在三个地方：`articles/index.json`（文章列表/搜索）、
`sitemap.xml`（Google 收录）、`/api/articles-index`（频道页相关文章）。
结果是 50+ 个几乎无内容的页面被公开索引。

处理（三层）：

1. 从 `articles/index.json` 删除这些条目（2026-12-16 删除 51 条）；
2. `gen-sitemap.js` 的 `walkArticles` 增加文件名排除规则
   `/(占位|模板|草稿|^todo$)/i`；
3. `scripts/rebuild-article-index.py` 增加同样的 `EXCLUDE_RE`，
   避免重建索引时又把它们加回来。

### 10.3 后台微信 Token 被硬编码默认值覆盖

`admin/index.html` 曾把微信配置里的 Token 输入框和展示位直接写成
`ihangzhou2024`，保存时会把这套公开默认值写回 CMS 配置。
已改为读 `CMS_DATA.wechatToken`，未配置时留空并提示。
（同批处理：后台登录页不再显示任何默认管理密码，文档中的
`Bearer ihangzhou2024` 示例统一替换为 `${CMS_ADMIN_PASSWORD}`。）