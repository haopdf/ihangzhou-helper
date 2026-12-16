// Vercel Serverless Function - 文章公开阅读页（服务端渲染，SEO 友好）
// 访问：/p/<slug>  ->  vercel.json 重写到 /api/article?id=<slug>
// 数据来源：与 api/articles.js 相同的 Vercel Blob / 本地兜底存储
//
// 渲染完整 HTML，带 <title> / meta description / canonical / og / JSON-LD，
// 让 Google 能正常抓取并收录通过 API 发布的文章。

import { get } from '@vercel/blob';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SITE_ORIGIN = process.env.SITE_ORIGIN || 'https://www.ihangzhou.net';
const LOCAL_DIR = path.join(__dirname, '..', 'data', '.articles');
const hasBlob = () => !!process.env.BLOB_READ_WRITE_TOKEN;
const bodyKey = (slug) => `article:${slug}.json`;

// @vercel/blob v2 的 get() 返回流式结果（无 .text()），统一读成字符串
async function blobText(r) {
  if (!r || !r.stream) return null;
  const reader = r.stream.getReader();
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf-8');
}

const SLUG_RE = /^[一-龥A-Za-z0-9_\-]{1,120}$/;

async function readBody(slug) {
  if (hasBlob()) {
    try {
      const r = await get(bodyKey(slug), { access: 'private', useCache: false });
      if (r) {
        const text = await blobText(r);
        if (text != null) return JSON.parse(text);
      }
    } catch (e) {}
    return null;
  }
  try {
    const p = path.join(LOCAL_DIR, `${slug}.json`);
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {}
  return null;
}

// 极简 Markdown -> HTML（标题/列表/引用/表格/图片/链接/加粗斜体）
function md2html(md) {
  if (!md) return '';
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  let html = '', inCode = false, para = [];
  const flush = () => {
    if (para.length) { html += '<p>' + inline(para.join(' ')) + '</p>\n'; para = []; }
  };
  const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
  const isSep = (l) => /^\s*\|[\s:|-]+\|\s*$/.test(l);
  const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimEnd();
    if (/^```/.test(line)) { flush(); inCode = !inCode; if (inCode) html += '<pre><code>'; else html += '</code></pre>\n'; continue; }
    if (inCode) { html += escapeHtml(line) + '\n'; continue; }
    if (!line.trim()) { flush(); continue; }
    // 分隔线：--- / *** / ___（Markdown thematic break）→ <hr>
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); html += '<hr>\n'; continue; }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) { flush(); const lv = h[1].length; html += `<h${lv}>${inline(h[2])}</h${lv}>\n`; continue; }
    if (isRow(line) && i + 1 < lines.length && isSep(lines[i + 1])) {
      flush();
      const head = cells(line);
      const rows = [];
      let j = i + 2;
      while (j < lines.length && isRow(lines[j])) { rows.push(cells(lines[j])); j++; }
      html += '<table><thead><tr>' + head.map(c => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
      for (const r of rows) html += '<tr>' + r.map(c => `<td>${inline(c)}</td>`).join('') + '</tr>';
      html += '</tbody></table>\n';
      i = j - 1;
      continue;
    }
    const li = line.match(/^[-*]\s+(.*)$/);
    if (li) { flush(); html += '<ul><li>' + inline(li[1]) + '</li></ul>\n'; continue; }
    const bq = line.match(/^>\s?(.*)$/);
    if (bq) { flush(); html += '<blockquote>' + inline(bq[1]) + '</blockquote>\n'; continue; }
    para.push(line);
  }
  flush();
  // 合并相邻 ul
  html = html.replace(/<\/ul>\n<ul>/g, '\n');
  return html;
}
function inline(s) {
  // 先摘出图片（避免 URL 被转义），用占位符替换后再还原
  const imgs = [];
  let t = String(s).replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (m, alt, url) => {
    imgs.push(`<img src="${url}" alt="${escapeHtml(alt)}">`);
    return `\u0000${imgs.length - 1}\u0000`;
  });
  let out = escapeHtml(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(?<!\*)\*(?!\*)(.+?)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  return out.replace(/\u0000(\d+)\u0000/g, (m, i) => imgs[+i] || '');
}
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
// 正文图片统一声明 no-referrer：避免外部图床基于 Referer 拦截引用（微信图等）
function withNoReferrer(html) {
  return String(html || '').replace(/<img\b[^>]*>/gi, function (tag) {
    if (/\breferrerpolicy\s*=/i.test(tag)) return tag;
    return tag.replace(/^<img\b/i, '<img referrerpolicy="no-referrer"');
  });
}

function renderHtml(article, slug) {
  const title = article.title || 'iHangzhou 文章';
  const summary = (article.summary || '').slice(0, 160);
  const cover = article.cover || 'https://www.ihangzhou.net/images/logo-mark-192.png';
  const url = `${SITE_ORIGIN}/p/${encodeURIComponent(slug)}`;
  const body = article.html ? article.html : md2html(article.markdown || '');
  const cat = article.cat || '未分类';
  // 分类展示去掉「01-」「系列」等前缀，与列表页分类 tab 的命名保持一致
  const catClean = cat.split(' / ')[0].replace(/^\d+[-_\s]+/, '').replace('系列', '').trim() || '未分类';
  const published = (article.publishedAt || '').slice(0, 10);

  const jsonld = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: title,
    description: summary,
    image: [cover],
    datePublished: article.publishedAt || null,
    dateModified: article.updatedAt || article.publishedAt || null,
    author: { '@type': 'Organization', name: article.author || 'iHangzhou' },
    publisher: { '@type': 'Organization', name: 'iHangzhou', logo: { '@type': 'ImageObject', url: 'https://www.ihangzhou.net/images/logo-mark-192.png' } },
    mainEntityOfPage: { '@type': 'WebPage', '@id': url }
  };

  const ASSET_VER = '27a679e676';
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} - iHangzhou 杭州生活助手</title>
<meta name="description" content="${escapeHtml(summary)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(summary)}">
<meta property="og:image" content="${escapeHtml(cover)}">
<meta property="og:url" content="${url}">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${JSON.stringify(jsonld)}</script>
<link rel="stylesheet" href="/css/style.min.css?v=${ASSET_VER}">
<script>window.IHZ_PAGE = { title: ${JSON.stringify(String(title).slice(0, 24))}, icon: '📄' };</script>
<script>window.IHZ_HEADER_SEARCH_LOCAL = true;</script>
<style>
.wrap{max-width:760px;margin:0 auto;padding:24px 16px 96px;line-height:1.8;color:#1f2937;overflow-wrap:anywhere;word-break:break-word}
.wrap h1{font-size:28px;line-height:1.3;margin:.4em 0}
.wrap h2{font-size:22px;margin:1.4em 0 .6em}
.wrap h3{font-size:18px;margin:1.2em 0 .5em}
.wrap p{margin:.8em 0}
.wrap img{max-width:100%;border-radius:10px;margin:12px 0}
.wrap blockquote{border-left:4px solid #ff6b6b;background:#fff7f7;margin:1em 0;padding:10px 16px;color:#555}
.wrap pre{background:#0f172a;color:#e2e8f0;padding:14px;border-radius:10px;overflow:auto}
.wrap a{color:#e0533d}
.meta{color:#8a94a6;font-size:13px;margin-bottom:18px}
.cover{width:100%;border-radius:14px;margin:14px 0 22px}
.back{display:inline-block;margin-top:30px;color:#e0533d;text-decoration:none}
.wrap table{border-collapse:collapse;width:100%;margin:1em 0;font-size:14px;display:block;overflow-x:auto}
.wrap th,.wrap td{border:1px solid #e5e7eb;padding:8px 10px;text-align:left;white-space:nowrap}
.wrap th{background:#f8fafc;font-weight:600}
.wrap hr{border:none;border-top:1px solid #e5e7eb;margin:1.6em 0}
.article-footer{text-align:center;margin-top:36px;padding-top:18px;border-top:1px solid #eee;font-size:12px;color:#8a94a6;line-height:1.9}
</style>
</head>
<body>
<script>window.IHZ_P_META = { slug: ${JSON.stringify(String(slug))}, cat: ${JSON.stringify(String(catClean))} };</script>
<main class="wrap">
<nav class="site-breadcrumb"><a href="/index.html">首页</a><span class="sb-sep">›</span><a href="/articles.html">杭州故事</a><span class="sb-sep">›</span><b>${escapeHtml(catClean)}</b></nav>
<div class="art-cat-chips" id="pCatChips"></div>
<h1>${escapeHtml(title)}</h1>
<div class="meta"><a href="/articles.html?cat=${encodeURIComponent(catClean)}">📂 ${escapeHtml(catClean)}</a>${published ? ' · ' + published : ''}<span id="pViews"></span></div>
${cover ? `<img class="cover" src="${escapeHtml(cover)}" alt="${escapeHtml(title)}" referrerpolicy="no-referrer">` : ''}
${withNoReferrer(body)}
<div class="follow-card" id="pFollowCard">
  <div class="follow-inner">
    <img class="follow-qr" alt="爱杭州公众号二维码" src="/images/qrcode-ihangzhou.jpg" width="48" height="48" loading="lazy">
    <div class="follow-text">
      <div class="follow-title">📌 关注「爱杭州」公众号</div>
      <div class="follow-desc">每天推送：限行 / 油价 / 政策解读 / 生活攻略</div>
    </div>
  </div>
</div>
<div class="art-related" id="pRelated" style="display:none;">
  <div class="art-related-title">📌 相关杭州故事</div>
  <div class="art-related-list" id="pRelatedList"></div>
</div>
<div class="article-footer">
  <p>iHangzhou · 杭州生活助手</p>
  <p>公益导航平台 · 不存储用户数据</p>
  <p>所有外部链接均指向官方渠道</p>
</div>
<a href="/articles.html" class="back">← 返回文章列表</a>
</main>
<script src="/js/layout.min.js?v=${ASSET_VER}"></script>
<script>
document.addEventListener('DOMContentLoaded', function () { if (window.IZ && IZ.layout) IZ.layout.init(); });
window.onIHZLayoutReady = function () {
  // 文章页属于「故事」频道，高亮底栏对应项（highlightNav 按 pathname 匹配，对 /p/ 路径无效）
  var it = document.querySelector('.nav-item[data-target="articles"]');
  if (it) it.classList.add('active');
  // 顶栏搜索：回车跳转文章列表页搜索
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' || !e.target || e.target.id !== 'headerSearchInput') return;
    var v = e.target.value.trim();
    if (v) location.href = '/articles.html?q=' + encodeURIComponent(v);
  });
};
</script>
<script>
/* /p/ 页面补齐与其它页面一致的模块：顶部全站分类 chips、相关杭州故事。 */
(function () {
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function cleanCat(c) {
    return String(c || '').split(' / ')[0].replace(/^\\d+[-_\\s]+/, '').replace('系列', '').trim() || '精选';
  }
  var meta = window.IHZ_P_META || {};
  var cur = meta.cat || '';

  // ---- 阅读计数：读取公开聚合接口（analytics.js 的 pv 按天累计）----
  fetch('/api/tools?action=views&page=' + encodeURIComponent(location.pathname))
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      if (!j || !j.success) return;
      var el = document.getElementById('pViews');
      if (el) el.textContent = ' · 阅读 ' + (j.views || 0);
    })
    .catch(function () { /* 静默失败：阅读数仅作参考 */ });

  Promise.all([
    fetch('/api/articles?limit=500').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }),
    fetch('/articles/index.json').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; })
  ]).then(function (res) {
    var cms = (res[0] && res[0].data) || [];
    var stat = Array.isArray(res[1]) ? res[1] : [];
    var cmsSlug = {};
    cms.forEach(function (a) { cmsSlug[a.slug] = true; });

    // ---- 分类 chips（与文章页一致：全部 + 数量前 10 分类）----
    var counts = {};
    cms.concat(stat).forEach(function (a) {
      var c = cleanCat(a.cat);
      counts[c] = (counts[c] || 0) + 1;
    });
    var sorted = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    var chips = '<a href="/articles.html" class="art-chip' + (!cur ? ' active' : '') + '">全部</a>';
    var top = sorted.slice(0, 10);
    if (cur && top.indexOf(cur) === -1 && counts[cur]) top.push(cur);
    top.forEach(function (c) {
      chips += '<a href="/articles.html?cat=' + encodeURIComponent(c) + '" class="art-chip' + (c === cur ? ' active' : '') + '">' +
        esc(c) + ' (' + counts[c] + ')</a>';
    });
    var chipBox = document.getElementById('pCatChips');
    if (chipBox) chipBox.innerHTML = chips;

    // ---- 相关杭州故事（同分类最多 3 篇；API 新文优先，其次站内静态文章）----
    var rel = [];
    cms.forEach(function (a) {
      if (rel.length >= 3) return;
      if (a.slug !== meta.slug && cleanCat(a.cat) === cur) rel.push({ t: a.title, h: '/p/' + encodeURIComponent(a.slug) });
    });
    stat.forEach(function (a) {
      if (rel.length >= 3) return;
      if (cmsSlug[a.slug] || a.slug === meta.slug) return;
      if (cleanCat(a.cat) === cur) rel.push({ t: a.title, h: '/articles/' + a.slug + '.html' });
    });
    var box = document.getElementById('pRelated');
    if (box && rel.length) {
      document.getElementById('pRelatedList').innerHTML = rel.map(function (x) {
        return '<a href="' + x.h + '" class="art-related-item"><span class="art-related-cat">' + esc(cur) +
          '</span><span class="art-related-name">' + esc(x.t || '') + '</span></a>';
      }).join('');
      box.style.display = '';
    }
  });
})();
</script>
</body>
</html>`;
}

export default async function handler(req, res) {
  const slug = (req.query && req.query.id) || '';
  if (!SLUG_RE.test(slug)) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(404).send('<h1>404</h1><p>文章不存在</p><p><a href="/articles.html">返回列表</a></p>');
  }
  const article = await readBody(slug);
  if (!article) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(404).send('<h1>404</h1><p>文章不存在或已删除</p><p><a href="/articles.html">返回列表</a></p>');
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=60');
  return res.status(200).send(renderHtml(article, slug));
}

export const _test = { md2html, renderHtml };
