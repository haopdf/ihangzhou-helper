# iHangzhou 对外 API 文档

> 域名：`https://www.ihangzhou.net`
> 认证：写操作需请求头 `Authorization: Bearer <CMS_ADMIN_PASSWORD>`
> （该密码即后台管理密码，由站长持有，不公开；只读接口无需认证）

---

## 一、公共接口（无需认证）

### 健康检查
```
GET /api/health
```

### 文章列表
```
GET /api/articles?status=published&q=西湖&page=1&limit=20
```
| 参数 | 类型 | 说明 |
|------|------|------|
| `status` | string | 按状态过滤，如 `published` |
| `q` | string | 标题/摘要搜索词 |
| `page` / `limit` | number | 分页（limit 最大 50） |

响应：`{ success: true, count, data: [{ slug, title, cat, summary, cover, status, publishedAt }] }`

### 文章详情（全文）
```
GET /api/articles?slug=jicai-sangao-yigan
```
响应 `data` 含 `markdown` / `html` 正文。

### 关键词列表
```
GET /api/content?type=keywords
```
返回微信关键词自动回复词条数组（约 70 条），每条含 `keyword / aliases / type / title / reply`。

### 选题查重（投稿前探测，免认证）
```
POST /api/articles
Content-Type: application/json

{ "action": "check", "title": "苏堤春晓 全攻略", "cat": "11-旅游攻略系列" }
```
响应 `{ success:true, duplicate:false, matches:[...] }`。命中相似已发布文章时 `duplicate=true`。

---

## 二、认证接口（需 Bearer 密码）

### 新增 / 更新文章
```
POST /api/articles
Authorization: Bearer <CMS_ADMIN_PASSWORD>
Content-Type: application/json
```
```json
{
  "slug": "su-di-chun-xiao",
  "title": "苏堤春晓 全攻略",
  "summary": "春季游苏堤的最佳路线…",
  "markdown": "# 苏堤春晓\n\n正文（Markdown）…",
  "cat": "11-旅游攻略系列",
  "cover": "/images/xxx.png",
  "tags": ["西湖", "春季"],
  "topics": ["苏堤春晓"],
  "status": "published"
}
```
| 字段 | 必填 | 说明 |
|------|------|------|
| `slug` | 是 | 唯一标识，仅中文/字母/数字/`_`/`-`，1–120 字符；同 slug 再次提交即为**更新** |
| `title` | 是 | 标题 |
| `markdown` 或 `html` | 二选一 | 正文，至少一项；页面 `/p/<slug>` 服务端渲染 |
| `cat` | 否 | 分类，缺省「未分类」 |
| `summary` / `cover` / `tags` / `topics` | 否 | 列表页摘要、封面、标签、主题词 |
| `status` | 否 | `published`（默认）或 `draft` |

成功响应：
```json
{ "success": true, "data": { "slug": "...", "status": "published", ... },
  "url": "https://www.ihangzhou.net/p/su-di-chun-xiao" }
```

**防重复流程（推荐给外部 AI/脚本使用）：**
1. `POST /api/articles` + `action:"check"` —— 查同主题是否已覆盖（免认证）；
2. `POST /api/articles` + `action:"reserve"` —— 占坑锁，30 分钟内独占该主题（需认证）；
3. 正式 `POST /api/articles` 发布，带上一步返回的 `reservationId`（需认证）。
   不reserve 也可直接发布，但若撞已发布文章会被 `409 DUP_PUBLISHED` 拒绝。

### 删除文章
```
DELETE /api/articles?slug=su-di-chun-xiao
```

### 上传图片（封面 / 配图）
```
POST /api/upload
Authorization: Bearer <CMS_ADMIN_PASSWORD>
Content-Type: image/png        # 或 image/jpeg / gif / webp / avif / svg+xml
Body: 文件原始字节（也支持 application/json：{"name":"x.png","type":"image/png","data":"<base64>"}）
```
单文件 ≤ 4MB。成功返回 `{ success:true, url, key, size, contentType }`，把 `url` 填进文章的 `cover`
或正文 `<img src>` 即可。注意：Blob 为私有库，`url` 形如 `https://www.ihangzhou.net/u/<key>`，
经站点代理读取，可公开访问；请直接使用该返回的 `url`，不要改用 Blob 原始地址。

### 批量新增微信关键词自动回复
```
POST /api/content
Authorization: Bearer <CMS_ADMIN_PASSWORD>
Content-Type: application/json
```
```json
{
  "type": "wechatKeywordsBatch",
  "data": {
    "keywords": [
      {
        "keyword": "集采",
        "aliases": ["集中采购", "集采药"],
        "type": "text",
        "title": "集采药价对照与杭州开药攻略",
        "reply": "💊 回复内容（支持换行）…"
      }
    ]
  }
}
```
已存在的主关键词会自动跳过；响应 `batchResult: { added, skipped, total, mode }`。
保存后自动同步到独立 Blob（`wechat-keywords.json`），微信自动回复即时生效。

> 批量添加以「线上生效库」为基准合并，不会把现有关键词覆盖缩水。
> 需要整体回滚/修复时用 `type: "wechatKeywordsReplace"`，传入完整列表即可精确替换（同样会同步到独立库）。

---

## 三、错误码

| HTTP | 含义 |
|------|------|
| 200 / 201 | 成功 |
| 400 | 参数缺失、slug 非法或 JSON 解析失败 |
| 401 | 缺少或错误的 Bearer 密码 |
| 404 | 文章/分类不存在 |
| 405 | 不允许的 HTTP 方法 |
| 409 | 选题冲突（已发布同主题 / 选题锁被占 / 锁过期） |
| 413 | 图片超过 4MB |
| 415 | 不支持的图片类型（仅 png/jpg/gif/webp/avif/svg） |
| 500 | 服务端错误 |

错误响应统一为 `{ "success": false, "error": "原因" }`。

---

## 四、调用示例

### cURL
```bash
# 1) 投稿前查重（免认证）
curl -X POST https://www.ihangzhou.net/api/articles \
  -H "Content-Type: application/json" \
  -d '{"action":"check","title":"苏堤春晓 全攻略"}'

# 2) 发布文章
curl -X POST https://www.ihangzhou.net/api/articles \
  -H "Authorization: Bearer <CMS_ADMIN_PASSWORD>" \
  -H "Content-Type: application/json" \
  -d '{"slug":"su-di-chun-xiao","title":"苏堤春晓 全攻略","markdown":"# 苏堤春晓\n\n正文…","cat":"11-旅游攻略系列"}'

# 3) 加关键词
curl -X POST https://www.ihangzhou.net/api/content \
  -H "Authorization: Bearer <CMS_ADMIN_PASSWORD>" \
  -H "Content-Type: application/json" \
  -d '{"type":"wechatKeywordsBatch","data":{"keywords":[{"keyword":"龙井茶","reply":"🍵 龙井茶文化…"}]}}'

# 4) 上传图片
curl -X POST https://www.ihangzhou.net/api/upload \
  -H "Authorization: Bearer <CMS_ADMIN_PASSWORD>" \
  -H "Content-Type: image/png" \
  --data-binary @cover.png

# 5) 只读查询
curl "https://www.ihangzhou.net/api/articles?q=西湖&limit=5"
curl "https://www.ihangzhou.net/api/content?type=keywords"
```

### JavaScript
```js
const BASE = 'https://www.ihangzhou.net/api';
const HEADERS = {
  'Content-Type': 'application/json',
  'Authorization': 'Bearer <CMS_ADMIN_PASSWORD>',
};

// 发布
await fetch(`${BASE}/articles`, {
  method: 'POST', headers: HEADERS,
  body: JSON.stringify({ slug: 'su-di-chun-xiao', title: '苏堤春晓 全攻略', markdown: '# 正文', cat: '11-旅游攻略系列' }),
});

// 关键词
await fetch(`${BASE}/content`, {
  method: 'POST', headers: HEADERS,
  body: JSON.stringify({ type: 'wechatKeywordsBatch', data: { keywords: [{ keyword: '龙井茶', reply: '🍵 …' }] } }),
});

// 只读
const r = await fetch(`${BASE}/articles?q=西湖&limit=5`);
const { data } = await r.json();
```

### Python
```python
import requests

BASE = "https://www.ihangzhou.net/api"
HEADERS = {"Authorization": "Bearer <CMS_ADMIN_PASSWORD>", "Content-Type": "application/json"}

requests.post(f"{BASE}/articles", headers=HEADERS, json={
    "slug": "su-di-chun-xiao", "title": "苏堤春晓 全攻略",
    "markdown": "# 正文", "cat": "11-旅游攻略系列",
})

r = requests.get(f"{BASE}/articles", params={"q": "西湖"})
print(r.json()["data"])
```

---

## 五、说明

- 外部调用者不需要部署权限，也不接触代码仓库：只要拿到 Bearer 密码即可通过公网 API 投稿 / 加关键词。
- 建议为不同调用方分配独立密码（在 Vercel 环境变量 `CMS_ADMIN_PASSWORD` 中配置），不要用默认值长期对外。
- 文章发布后访问 `https://www.ihangzhou.net/p/<slug>`；sitemap 会在下次构建时收录。

## 六、维护接口

### 转存外链图片（修复微信 CDN「未经允许不可引用」）

微信公众号图片直接外链到本站会显示「未经允许不可引用」。文章在通过 `/api/articles`
创建时会自动把封面与正文里的微信图转存到本站 Blob；历史文章可用下面的维护接口批量修复
（幂等，可分批，`maxArticles` 限制单次处理篇数以防函数超时）：

```bash
curl -X POST https://www.ihangzhou.net/api/content \
  -H "Authorization: Bearer <CMS_ADMIN_PASSWORD>" \
  -H "Content-Type: application/json" \
  -d '{"type":"rehostImages","data":{"maxArticles":20}}'
```

返回 `{"success":true,"report":{...}}`；重复调用直到 `report.cover.total === 0`。
