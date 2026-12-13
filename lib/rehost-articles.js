// 存量文章图片迁移：把 manifest 封面与正文里的微信 CDN 外链图转存到本站 Blob，
// 并替换为 /u/<key> 代理地址。幂等——已经是本站地址的不会重复处理。
//
// 使用方：
//   - api/content.js 的 POST type:"rehostImages"（认证后可在生产环境直接执行）
//   - 维护脚本 tools/rehost-wechat-images.mjs（本地带 BLOB_READ_WRITE_TOKEN 时）

import { get, put } from '@vercel/blob';
import { isHotlinkImage, rehostImage, rehostHtmlImages, rehostMarkdownImages } from './rehost-image.js';

export const MANIFEST_KEY = 'articles-manifest.json';
export const bodyKey = (slug) => `article:${slug}.json`;

async function blobText(r) {
  if (!r || !r.stream) return null;
  const reader = r.stream.getReader();
  const chunks = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf-8');
}

export async function readManifest() {
  try {
    const r = await get(MANIFEST_KEY, { access: 'private', useCache: false });
    if (!r) return [];
    const t = await blobText(r);
    return t ? JSON.parse(t) : [];
  } catch (e) {
    return [];
  }
}

async function readBody(slug) {
  try {
    const r = await get(bodyKey(slug), { access: 'private', useCache: false });
    if (!r) return null;
    const t = await blobText(r);
    return t ? JSON.parse(t) : null;
  } catch (e) {
    return null;
  }
}

async function writeJson(key, obj) {
  await put(key, JSON.stringify(obj), {
    contentType: 'application/json', access: 'private', allowOverwrite: true
  });
}

async function mapLimit(arr, limit, fn) {
  let i = 0;
  async function worker() {
    while (i < arr.length) {
      const item = arr[i++];
      await fn(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, arr.length) }, worker));
}

/**
 * 执行一次迁移（可分批调用）。
 * opts.offset 跳过前 N 篇（配合 maxArticles 分批），避免重复扫描。
 * opts.maxArticles > 0 时仅处理 offset 之后的 N 篇。
 * 返回 { cover, html, markdown, scanned, offset } 统计。
 */
export async function rehostArticleSet(opts) {
  opts = opts || {};
  const concurrency = opts.concurrency || 3;
  const maxArticles = opts.maxArticles || 0;

  const manifest = await readManifest();
  if (!Array.isArray(manifest)) throw new Error('manifest 读取失败');

  const cache = new Map(); // 同一张原图只下载转存一次
  const report = {
    cover: { total: 0, rehosted: 0, failed: [] },
    html: { replaced: 0, removed: 0, failed: [] },
    markdown: { replaced: 0, removed: 0, failed: [] },
    scanned: 0
  };

  // 1) 封面（含草稿，保持列表数据完整）；记录旧->新映射，供正文同步
  const coverMap = new Map();
  await mapLimit(manifest, Math.min(concurrency, 4), async (item) => {
    if (!isHotlinkImage(item.cover)) return;
    report.cover.total++;
    try {
      let nu = cache.get(item.cover);
      if (!nu) {
        nu = (await rehostImage(item.cover)).url;
        cache.set(item.cover, nu);
      }
      coverMap.set(item.cover, nu);
      item.cover = nu;
      report.cover.rehosted++;
    } catch (e) {
      report.cover.failed.push({ slug: item.slug, url: String(item.cover).slice(0, 120), error: e.message });
      console.error('[rehost] 封面失败:', item.slug, e.message);
    }
  });

  // 2) 正文（html / markdown），可按 maxArticles 截断分批
  const targets = manifest.filter(m => m.status !== 'draft');
  const offset = opts.offset > 0 ? opts.offset : 0;
  const slice = maxArticles > 0 ? targets.slice(offset, offset + maxArticles) : targets.slice(offset);
  await mapLimit(slice, concurrency, async (item) => {
    report.scanned++;
    const body = await readBody(item.slug);
    if (!body) return;
    let changed = false;
    const imgOpts = { dropOnFailure: opts.dropOnFailure === true };
    // 正文对象里也带一份 cover（文章页顶部大图），需与 manifest 同步
    if (isHotlinkImage(body.cover)) {
      let nu = coverMap.get(body.cover) || cache.get(body.cover);
      // manifest 若已迁移过，直接复用其新地址（避免重复下载）
      if (!nu) {
        const m = manifest.find(x => x.slug === item.slug);
        if (m && m.cover && m.cover.indexOf('/u/') >= 0) nu = m.cover;
      }
      if (!nu && !opts.dropOnFailure) {
        try { nu = (await rehostImage(body.cover)).url; } catch (e) { nu = null; }
      }
      body.cover = nu || '';
      report.bodyCover = (report.bodyCover || 0) + 1;
      changed = true;
    }
    if (body.html) {
      const r = await rehostHtmlImages(body.html, cache, imgOpts);
      if (r.replaced > 0 || r.removed > 0) {
        body.html = r.html;
        report.html.replaced += r.replaced;
        report.html.removed += r.removed;
        changed = true;
      }
    }
    if (body.markdown) {
      const r = await rehostMarkdownImages(body.markdown, cache, imgOpts);
      if (r.replaced > 0 || r.removed > 0) {
        body.markdown = r.markdown;
        report.markdown.replaced += r.replaced;
        report.markdown.removed += r.removed;
        changed = true;
      }
    }
    if (changed) await writeJson(bodyKey(item.slug), body);
  });

  // 3) 写回 manifest（封面变更）
  await writeJson(MANIFEST_KEY, manifest);

  return report;
}
