// 图片转存：微信公众号等平台的 CDN 图片在站外被浏览器直接引用时会显示
// 「未经允许不可引用」。这里在服务端把这类图片下载下来，存入本站私有 Blob，
// 对外使用 /u/<key> 代理地址（见 vercel.json 与 api/content.js）。
//
// 注意：本文件位于 lib/（不是 api/），Vercel 不会把它当成 Serverless Function。

import { put } from '@vercel/blob';

export const SITE_ORIGIN = process.env.SITE_ORIGIN || 'https://www.ihangzhou.net';

const MAX_BYTES = 4 * 1024 * 1024;
const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg'
};

// 已知会拦截外链的图床域名（含子域）
const HOTLINK_HOST_RE = /(^|\.)(qpic\.cn|wx\.qq\.com|qlogo\.cn)$/i;

export function isHotlinkImage(url) {
  if (!url) return false;
  var s = String(url).trim();
  if (!s || s.indexOf('data:') === 0) return false;
  try {
    var host = new URL(s).hostname.toLowerCase();
    return HOTLINK_HOST_RE.test(host);
  } catch (e) {
    return false;
  }
}

function extFromUrl(url) {
  var m = /\.(png|jpe?g|gif|webp|avif|svg)(?:[?#]|$)/i.exec(String(url || ''));
  if (!m) return '';
  var ext = m[1].toLowerCase();
  return ext === 'jpeg' ? 'jpg' : ext;
}

/**
 * 下载单张外部图片并转存，返回 { url, key, size, contentType }。
 * 失败抛异常，由调用方决定是否保留原地址。
 */
export async function rehostImage(src, opts) {
  opts = opts || {};
  var res;
  try {
    res = await fetch(src, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
      }
    });
  } catch (e) {
    throw new Error('下载异常: ' + e.message);
  }
  if (!res.ok) throw new Error('下载失败 HTTP ' + res.status);

  var ct = String((res.headers && res.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
  if (!(ct in MIME_EXT)) throw new Error('非图片响应: ' + ct);
  var buf;
  try {
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new Error('读取响应失败: ' + e.message);
  }
  if (!buf.length) throw new Error('空文件');
  if (buf.length > MAX_BYTES) throw new Error('超过 4MB');

  var ext = opts.ext || extFromUrl(src) || MIME_EXT[ct];
  var now = new Date();
  var ym = now.getUTCFullYear() + '/' + String(now.getUTCMonth() + 1).padStart(2, '0');
  var key = (opts.prefix || 'uploads/') + ym + '/' +
    Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;

  await put(key, buf, {
    access: 'private', // 私有库；公网读取走 /u/<key>
    contentType: ct,
    addRandomSuffix: false,
    allowOverwrite: false
  });

  return { url: SITE_ORIGIN + '/u/' + key, key: key, size: buf.length, contentType: ct };
}

/**
 * 把 HTML 字符串里 <img src="..."> 的外链图替换为转存后的地址。
 * cache: Map<原始URL, 新URL> 避免同一图重复转存；失败时保留原样。
 * 返回 { html, replaced }。
 */
export async function rehostHtmlImages(html, cache, opts) {
  if (!html) return { html: html, replaced: 0, removed: 0 };
  cache = cache || new Map();
  opts = opts || {};
  var re = /(<img\b[^>]*?\bsrc\s*=\s*["'])([^"']+)(["'])/gi;
  var out = '';
  var last = 0;
  var m;
  var replaced = 0;
  var removed = 0;
  while ((m = re.exec(html)) !== null) {
    out += html.slice(last, m.index);
    last = re.lastIndex;
    var url = m[2];
    if (!isHotlinkImage(url)) {
      out += m[0];
      continue;
    }
    try {
      var nu = cache.get(url);
      if (!nu) {
        nu = (await rehostImage(url)).url;
        cache.set(url, nu);
      }
      out += m[1] + nu + m[3];
      replaced++;
    } catch (e) {
      console.error('[rehost] 图片不可用：', e.message, String(url).slice(0, 90));
      if (opts.dropOnFailure) {
        // 源图已失效（如微信返回 400）：移除该 img，避免页面显示裂图/「未经允许」占位
        removed++;
      } else {
        out += m[0];
      }
    }
  }
  out += html.slice(last);
  return { html: out, replaced: replaced, removed: removed };
}

/**
 * Markdown 图片 ![alt](url) 的转存替换；参数与返回同 rehostHtmlImages。
 */
export async function rehostMarkdownImages(md, cache, opts) {
  if (!md) return { markdown: md, replaced: 0, removed: 0 };
  cache = cache || new Map();
  opts = opts || {};
  var re = /(!\[[^\]]*\]\()([^)\s]+)(\))/g;
  var out = '';
  var last = 0;
  var m;
  var replaced = 0;
  var removed = 0;
  while ((m = re.exec(md)) !== null) {
    out += md.slice(last, m.index);
    last = re.lastIndex;
    var url = m[2];
    if (!isHotlinkImage(url)) {
      out += m[0];
      continue;
    }
    try {
      var nu = cache.get(url);
      if (!nu) {
        nu = (await rehostImage(url)).url;
        cache.set(url, nu);
      }
      out += m[1] + nu + m[3];
      replaced++;
    } catch (e) {
      console.error('[rehost] 图片不可用：', e.message, String(url).slice(0, 90));
      if (opts.dropOnFailure) {
        removed++;
      } else {
        out += m[0];
      }
    }
  }
  out += md.slice(last);
  return { markdown: out, replaced: replaced, removed: removed };
}
