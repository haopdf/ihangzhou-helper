// Vercel Serverless Function - 图片上传 API（供外部 AI / 脚本上传封面、配图）
// 存储：Vercel Blob（access=public），返回可直接在 article.cover / html 中引用的 URL
//
// 两种调用方式（均需 Bearer 管理密码）：
//   ① 原始二进制：POST 文件字节，Content-Type: image/png ...
//      curl --data-binary @cover.png -H "Content-Type: image/png" ...
//   ② base64 JSON：POST { "name":"cover.png", "type":"image/png", "data":"<base64 或 dataURL>" }
//
// 返回：{ success:true, url, key, size, contentType }

import { put } from '@vercel/blob';
import { checkAdminAuth } from '../lib/auth.js';

const MAX_BYTES = 4 * 1024 * 1024; // 4MB（Serverless 请求体上限附近，留足余量）

const EXT_MAP = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
};

function extFromName(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

async function readRawBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BYTES) throw Object.assign(new Error('文件超过 4MB 上限'), { code: 'TOO_LARGE' });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: 'Method Not Allowed' });

  if (!checkAdminAuth(req)) return res.status(401).json({ success: false, error: '需要认证' });
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(500).json({ success: false, error: '服务端未配置 BLOB_READ_WRITE_TOKEN' });
  }

  try {
    const ct = String(req.headers['content-type'] || '').toLowerCase();

    let buf;
    let mime;
    let name = '';

    if (ct.includes('application/json')) {
      const raw = await readRawBody(req);
      let body;
      try { body = JSON.parse(raw.toString('utf8')); } catch (e) {
        return res.status(400).json({ success: false, error: 'JSON 解析失败' });
      }
      if (!body || typeof body.data !== 'string' || !body.data) {
        return res.status(400).json({ success: false, error: '缺少 data（base64 图片数据）' });
      }
      mime = String(body.type || '').split(';')[0].toLowerCase();
      name = String(body.name || '');
      let b64 = body.data;
      const dataUrl = /^data:[^;]+;base64,(.+)$/i.exec(b64);
      if (dataUrl) b64 = dataUrl[1];
      buf = Buffer.from(b64, 'base64');
      if (!buf.length) return res.status(400).json({ success: false, error: 'data 解码为空' });
    } else {
      mime = ct.split(';')[0].trim().toLowerCase();
      buf = await readRawBody(req);
    }

    if (buf.length > MAX_BYTES) {
      return res.status(413).json({ success: false, error: '文件超过 4MB 上限' });
    }
    if (!EXT_MAP[mime]) {
      return res.status(415).json({ success: false, error: '不支持的图片类型：' + (mime || '未知') + '，仅支持 png/jpg/gif/webp/avif/svg' });
    }

    const ext = extFromName(name) || EXT_MAP[mime];
    const now = new Date();
    const ym = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const rand = Math.random().toString(36).slice(2, 10);
    const key = `uploads/${ym}/${Date.now().toString(36)}-${rand}.${ext}`;

    const result = await put(key, buf, {
      access: 'public',
      contentType: mime,
      addRandomSuffix: false,
      allowOverwrite: false,
    });

    return res.status(200).json({
      success: true,
      url: result.url,
      key,
      size: buf.length,
      contentType: mime,
    });
  } catch (e) {
    if (e && e.code === 'TOO_LARGE') {
      return res.status(413).json({ success: false, error: '文件超过 4MB 上限' });
    }
    console.error('[upload] 失败:', e);
    return res.status(500).json({ success: false, error: '上传失败：' + (e && e.message ? e.message : '未知错误') });
  }
}
