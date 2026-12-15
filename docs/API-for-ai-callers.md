# iHangzhou 对外 API（给 AI 调用方 / 外部脚本）

> Base URL：`https://www.ihangzhou.net/api`
> 认证：写操作需请求头 `Authorization: Bearer <CMS_ADMIN_PASSWORD>`。密码只存放在 Vercel 环境变量 `CMS_ADMIN_PASSWORD` 中（站内代码与文档都不再保留内置弱口令）；**未配置该环境变量时，所有写操作一律返回 401**。读取类接口（统计看板等）在本地调试时可回退内置口令。
> 只读接口无需认证。所有响应均为 JSON：成功 `{ success: true, ... }`，失败 `{ success: false, "error": "原因" }`。
> ⚠️ 调用前先读 [`docs/API-踩坑记录.md`](./API-踩坑记录.md)：查重会误杀同分类稿、必须带 UA、分类只能用既有编号等实战坑都在那里。

---

## 一、能力总览

| 能力 | 方法 | 路径 | 认证 |
|------|------|------|------|
| 选题查重 | POST | `/api/articles` + `action:"check"` | 免认证 |
| 占坑锁（可选） | POST | `/api/articles` + `action:"reserve"` | 需要 |
| 新建/更新文章 | POST | `/api/articles` | 需要 |
| 删除文章 | DELETE | `/api/articles?slug=<slug>` | 需要 |
| 文章列表/搜索 | GET | `/api/articles?q=&status=&page=&limit=` | 免认证 |
| 文章详情（全文） | GET | `/api/articles?slug=<slug>` | 免认证 |
| 查看关键词 | GET | `/api/content?type=keywords` | 免认证 |
| 批量加关键词 | POST | `/api/content` + `type:"wechatKeywordsBatch"` | 需要 |
| 整体替换关键词 | POST | `/api/content` + `type:"wechatKeywordsReplace"` | 需要 |
| 上传图片（封面/配图） | POST | `/api/upload` | 需要 |

---

## 一·五、上传图片（封面 / 配图）

写文章前先传图，拿到 URL 再填进 `cover` 或正文 `<img>`。

方式 A：直接传二进制（推荐脚本使用）
```bash
curl -s -X POST "https://www.ihangzhou.net/api/upload" \
  -H "Authorization: Bearer <CMS_ADMIN_PASSWORD>" \
  -H "Content-Type: image/png" \
  --data-binary @cover.png
```

方式 B：传 base64（JSON）
```bash
curl -s -X POST "https://www.ihangzhou.net/api/upload" \
  -H "Authorization: Bearer <CMS_ADMIN_PASSWORD>" \
  -H "Content-Type: application/json" \
  -d '{"name":"cover.png","type":"image/png","data":"iVBORw0KGgoAAAANSUhEUg..."}'
```

成功响应：
```json
{ "success": true, "url": "https://www.ihangzhou.net/u/uploads/2026/12/lx3abc-1a2b3c4d.png",
  "key": "uploads/2026/12/lx3abc-1a2b3c4d.png", "size": 12345, "contentType": "image/png" }
```

说明：图片存储在私有 Blob，`url` 是站点代理地址（`/u/<key>`），可直接用于 `<img src>`、微信封面等；该地址长期有效。

限制与错误：单文件 ≤ 4MB；仅支持 png/jpg/gif/webp/avif/svg（其他返回 415）；需 Bearer 密码（401）。

---

## 二、创建文章

### 标准流程（推荐给外部 AI）

1. **查重**（免认证）：判断同主题是否已写过，避免撞题。
2. **发布**：提交文章；若与已发布文章高度相似会被 `409 DUP_PUBLISHED` 拒绝，此时可更换 slug（视为新题）或复用同 slug（视为更新）。
3. （可选）**占坑锁**：多人/多 AI 并发时，先 `action:"reserve"` 拿到 `reservationId`，30 分钟内发布必须携带该 id，防止两个 AI 同时写同一题。

### 请求

```
POST https://www.ihangzhou.net/api/articles
Authorization: Bearer <CMS_ADMIN_PASSWORD>
Content-Type: application/json
```

```json
{
  "slug": "su-di-chun-xiao",
  "title": "苏堤春晓 全攻略",
  "summary": "春季游苏堤的最佳路线…",
  "markdown": "# 苏堤春晓\n\n正文支持 Markdown 与 --- 分隔线…",
  "cat": "11-旅游攻略系列",
  "cover": "/images/xxx.png",
  "tags": ["西湖", "春季"],
  "topics": ["苏堤春晓"],
  "status": "published"
}
```

### 字段字典

| 字段 | 必填 | 说明 |
|------|------|------|
| `slug` | 是 | 唯一标识：仅中文/字母/数字/`_`/`-`，1–120 字符；同 slug 再提交 = 更新原文 |
| `title` | 是 | 标题 |
| `markdown` 或 `html` | 二选一 | 正文，至少一项；页面 `/p/<slug>` 服务端渲染 |
| `cat` | 否 | 分类名，缺省「未分类」。必须用线上既有分类，形如 `09-医疗健康系列`、`14-办事指南系列`，完整清单见踩坑记录第四节 |
| `summary` | 否 | 列表页摘要（建议 ≤80 字） |
| `cover` | 否 | 封面图。**支持绝对 URL**（如微信 mmbiz CDN 地址），也可用站内 `/images/xxx.png`；不传则回落成站点 logo |
| `tags` | 否 | 标签数组 |
| `topics` | 否 | 主题词数组，用于查重打分。**不要写「杭州」等通用词**：同分类 0.25 + 通用词重合 0.3 就会超过 0.5 阈值，直接被判重。批量发稿可先不传 |
| `status` | 否 | `published`（默认）或 `draft`（草稿不进列表/搜索） |

### 成功响应

```json
{
  "success": true,
  "data": { "slug": "su-di-chun-xiao", "title": "...", "status": "published", "publishedAt": "..." },
  "url": "https://www.ihangzhou.net/p/su-di-chun-xiao"
}
```

### 建议的 slug 生成规则

把标题转成小写拼音/英文短横线形式，去掉标点；中文 slug 也允许（URL 自动编码）。例如「集采落地：三高乙肝4种病」→ `jicai-sangao-yigan`。

---

## 三、增加微信关键词自动回复

保存后立即生效（同步写入微信实时读取的独立存储，无需重新部署）。

```
POST https://www.ihangzhou.net/api/content
Authorization: Bearer <CMS_ADMIN_PASSWORD>
Content-Type: application/json
```

```json
{
  "type": "wechatKeywordsBatch",
  "data": {
    "keywords": [
      {
        "keyword": "龙井茶",
        "aliases": ["龙井", "西湖龙井"],
        "type": "text",
        "title": "杭州龙井茶文化",
        "reply": "🍵 正文回复内容，支持换行。用户发送「龙井茶」或其同义词时收到。"
      }
    ]
  }
}
```

| 字段 | 必填 | 说明 |
|------|------|------|
| `keyword` | 是 | 主关键词（精确匹配，不区分大小写） |
| `aliases` | 否 | 同义触发词数组 |
| `type` | 否 | `text`（文本回复）或 `news`（图文，需 title/picUrl/url）；默认 text |
| `title` | 否 | 图文标题 / 文本回复时的消息标题 |
| `reply` | 否 | 回复正文（text 类型必填） |
| `picUrl` / `url` | 否 | 图文配图与跳转链接（news 类型用） |

行为说明：`wechatKeywordsBatch` 以**线上生效库**为基准追加合并，同名主关键词自动跳过（不会覆盖现有 70 条）；返回 `batchResult: { added, skipped, total, mode }`。需要精确重建整个词库时才用 `wechatKeywordsReplace`（传完整列表，谨慎使用）。

---

## 四、可直接复制的 cURL 示例

```bash
BASE="https://www.ihangzhou.net/api"
AUTH="Authorization: Bearer <CMS_ADMIN_PASSWORD>"

# 1) 查重（免认证）
curl -s -X POST "$BASE/articles" -H 'Content-Type: application/json' \
  -d '{"action":"check","title":"苏堤春晓 全攻略"}'

# 2) 发布文章
curl -s -X POST "$BASE/articles" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"slug":"su-di-chun-xiao","title":"苏堤春晓 全攻略","markdown":"# 正文","cat":"11-旅游攻略系列"}'

# 3) 加关键词
curl -s -X POST "$BASE/content" -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"type":"wechatKeywordsBatch","data":{"keywords":[{"keyword":"龙井茶","reply":"🍵 龙井茶文化…"}]}}'

# 4) 删除文章
curl -s -X DELETE "$BASE/articles?slug=su-di-chun-xiao" -H "$AUTH"

# 5) 只读查询
curl -s "$BASE/articles?q=西湖&limit=5"
curl -s "$BASE/content?type=keywords"
```

JavaScript / Python 示例见仓库 `api/README.md`。

---

## 五、错误码

| HTTP | 含义 |
|------|------|
| 200 / 201 | 成功 |
| 400 | 参数缺失、slug 非法或 JSON 解析失败 |
| 401 | 缺少或错误的 Bearer 密码 |
| 404 | 文章不存在 |
| 409 | 选题冲突（已发布同主题 / 选题锁被占或过期）。查重看的是 `topics` + `cat` + 标题相似度，没有 `force` 可绕过 |
| 405 | 不允许的 HTTP 方法 |
| 500 | 服务端错误 |

---

## 六、注意

- 外部调用方不需要部署权限、不接触代码仓库，只要拿 Bearer 密码即可公网投稿/加关键词。
- 正文配图、封面可以直接用外部绝对 URL（微信 mmbiz 图可行）；本地图片先 `POST /api/upload` 拿 URL 再引用。
- 分类请沿用站上既有分类（`NN-名字系列`），新分类用空号（27 / 28 / 29）。
- sitemap 在下次构建时收录新文章；站内搜索走文章列表/全文接口即时生效。
