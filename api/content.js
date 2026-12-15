// Vercel Serverless Function - CMS 内容管理 API（使用 Vercel Blob 持久化）
// 需要配置: BLOB_READ_WRITE_TOKEN（在 Vercel 创建 Blob Storage 后自动获得）

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const __require = createRequire(import.meta.url);
function reqJson(rel) { try { return __require(rel); } catch (e) { return null; } }
import { put, get, list, del, head } from '@vercel/blob';
import { checkAdminAuthStrict as checkAdminAuth } from '../lib/auth.js';
import { rehostArticleSet } from '../lib/rehost-articles.js';

const SITE_ORIGIN = process.env.SITE_ORIGIN || 'https://www.ihangzhou.net';

function checkAuth(req) {
  return checkAdminAuth(req);
}

// 从 js/app.js 内容中提取 DATA 对象（括号计数法，避免正则无法匹配嵌套大括号）
function extractDataFromAppJs(content) {
  var startMatch = content.match(/var\s+DATA(?:_FALLBACK)?\s*=\s*\{/);
  if (!startMatch) return null;
  var start = startMatch.index + startMatch[0].length - 1; // 指向 {
  var depth = 0;
  var inString = false, stringChar = '', escape = false;
  for (var i = start; i < content.length; i++) {
    var ch = content[i];
    if (escape) { escape = false; continue; }
    if (inString) {
      if (ch === '\\') { escape = true; continue; }
      if (ch === stringChar) inString = false;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inString = true; stringChar = ch; continue; }
    if (ch === '/' && content[i + 1] === '/') {
      while (i < content.length && content[i] !== '\n') i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        var dataStr = content.slice(start, i + 1);
        try { return new Function('return ' + dataStr)(); }
        catch (e) { return null; }
      }
    }
  }
  return null;
}

// 备用默认内容：优先 data/cms.json（本地开发）；部署包已移除该文件时，
// 从始终随站部署的 js/app.js + js/data-categories.js 中提取兜底数据，
// 避免 Blob 数据缺失时客户端拿到空对象覆盖本地完整内容。
function seedFromStaticAssets() {
  var seed = null;
  try {
    var content = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'js', 'app.js'), 'utf-8');
    seed = extractDataFromAppJs(content);
  } catch (e) { console.error('[content] app.js 兜底数据提取失败:', e.message); }
  if (!seed) return null;
  try {
    var catContent = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'js', 'data-categories.js'), 'utf-8');
    var m = catContent.match(/window\.IHZ_DATA_CATEGORIES\s*=\s*\[/);
    if (m) {
      var start = m.index + m[0].length - 1; // 指向 [
      var depth = 0, inString = false, stringChar = '', escape = false;
      for (var i = start; i < catContent.length; i++) {
        var ch = catContent[i];
        if (escape) { escape = false; continue; }
        if (inString) {
          if (ch === '\\') { escape = true; continue; }
          if (ch === stringChar) inString = false;
          continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') { inString = true; stringChar = ch; continue; }
        if (ch === '/' && catContent[i + 1] === '/') { while (i < catContent.length && catContent[i] !== '\n') i++; continue; }
        if (ch === '[') depth++;
        else if (ch === ']') {
          depth--;
          if (depth === 0) {
            var cats = JSON.parse(catContent.slice(start, i + 1));
            if (Array.isArray(cats)) seed.categories = cats;
            break;
          }
        }
      }
    }
  } catch (e) { console.error('[content] data-categories.js 兜底提取失败:', e.message); }
  return seed;
}
const DEFAULT_CMS = reqJson('../data/cms.json') || seedFromStaticAssets() || {};

const BLOB_KEY = 'cms-data.json';

async function readCMS() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) return DEFAULT_CMS;
  try {
    const result = await get(BLOB_KEY, { access: 'private', useCache: false });
    if (!result) return DEFAULT_CMS;
    // 消费 stream 并解析 JSON
    const reader = result.stream.getReader();
    var chunks = [];
    var done = false;
    while (!done) {
      var r = await reader.read();
      done = r.done;
      if (r.value) chunks.push(r.value);
    }
    var text = Buffer.concat(chunks).toString('utf-8');
    return JSON.parse(text);
  } catch (e) { console.error('Blob read error:', e.message); }
  return DEFAULT_CMS;
}

async function writeCMS(data) {
  try {
    data.lastModified = new Date().toISOString();
    data.version = (data.version || 0) + 1;
  } catch (e) { console.error('CMS stamp error:', e.message); return false; }

  const token = process.env.BLOB_READ_WRITE_TOKEN;
  // 本地开发降级：无 Blob token 时写回 data/cms.json，并刷新 DEFAULT_CMS 引用，
  // 保证同一进程内后续 readCMS() 能读到刚写入的数据（线上有 token 时不走此分支）。
  if (!token) {
    try {
      const localPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'cms.json');
      fs.writeFileSync(localPath, JSON.stringify(data, null, 2), 'utf-8');
      Object.keys(DEFAULT_CMS).forEach(k => delete DEFAULT_CMS[k]);
      Object.assign(DEFAULT_CMS, data);
      return true;
    } catch (e) { console.error('Local CMS write error:', e.message); return false; }
  }
  try {
    const blob = await put(BLOB_KEY, JSON.stringify(data), {
      contentType: 'application/json',
      access: 'private',
      allowOverwrite: true
    });
    return !!blob.url;
  } catch (e) { console.error('Blob write error:', e.message); return false; }
}

// 关键词独立 Blob key
const KW_BLOB_KEY = 'wechat-keywords.json';

// 同步关键词到独立 Blob（小文件，wechat.js 专用读取）
async function syncKeywords(keywords) {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  // 本地开发降级：无 Blob token 时写入本地 wechat-keywords.json
  if (!token) {
    try {
      const localPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'wechat-keywords.json');
      fs.writeFileSync(localPath, JSON.stringify(keywords || [], null, 2), 'utf-8');
      return true;
    } catch (e) { console.error('Local keywords sync error:', e.message); return false; }
  }
  try {
    const blob = await put(KW_BLOB_KEY, JSON.stringify(keywords || []), {
      contentType: 'application/json',
      access: 'private',
      allowOverwrite: true
    });
    return !!blob.url;
  } catch (e) { console.error('Keywords sync error:', e.message); return false; }
}

// 独立读取关键词（不走全量 CMS 数据）
async function readKeywords() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) return DEFAULT_CMS.wechatKeywords || [];
  try {
    const result = await get(KW_BLOB_KEY, { access: 'private', useCache: false });
    if (!result) return DEFAULT_CMS.wechatKeywords || [];
    const reader = result.stream.getReader();
    var chunks = [];
    var done = false;
    while (!done) {
      var r = await reader.read();
      done = r.done;
      if (r.value) chunks.push(r.value);
    }
    var text = Buffer.concat(chunks).toString('utf-8');
    return JSON.parse(text);
  } catch (e) { console.error('Keywords read error:', e.message); }
  return DEFAULT_CMS.wechatKeywords || [];
}

// ==================== 图片上传 ====================
// 对外路径 /api/upload 由 vercel.json 路由到本函数（/api/content?type=image），
// 避免 api/ 下新增 Serverless Function（Hobby 计划每个 Deployment 最多 12 个）。
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const UPLOAD_EXT_MAP = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg'
};
const EXT_TO_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml' };

function uploadExtFromName(name) {
  var m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ''));
  if (!m) return '';
  var ext = m[1].toLowerCase();
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg'].indexOf(ext) >= 0 ? ext : '';
}

async function readRawBody(req) {
  // Vercel Node 运行时对非 JSON content-type 通常已把 body 解析为 Buffer；
  // 个别适配器会保留原始流，这里兜底再读一次。
  var chunks = [];
  for await (var chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function handleImageUpload(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ success: false, error: '仅支持 POST' });
  if (!checkAuth(req)) return res.status(401).json({ success: false, error: '需要认证' });

  var ctype = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  var buf = null;
  var mime = ctype;
  var name = '';

  if (ctype === 'application/json') {
    var body = req.body || {};
    var data = body.data || '';
    var dataUrlMatch = /^data:(image\/[a-z+]+);base64,/i.exec(data);
    var raw = dataUrlMatch ? data.slice(dataUrlMatch[0].length) : data;
    if (!raw) return res.status(400).json({ success: false, error: '缺少 data（base64 或 dataURL）' });
    buf = Buffer.from(raw, 'base64');
    if (!buf.length) return res.status(400).json({ success: false, error: 'data 解码后为空' });
    if (body.type && UPLOAD_EXT_MAP[String(body.type).toLowerCase()]) {
      mime = String(body.type).toLowerCase();
    } else if (dataUrlMatch) {
      mime = dataUrlMatch[1].toLowerCase();
    }
    name = body.name || '';
  } else if (ctype.indexOf('image/') === 0) {
    if (!UPLOAD_EXT_MAP[ctype]) return res.status(415).json({ success: false, error: '不支持的图片类型：' + ctype });
    if (Buffer.isBuffer(req.body)) buf = req.body;
    else if (typeof req.body === 'string') buf = Buffer.from(req.body, 'binary');
    else if (!req.body) {
      try { buf = await readRawBody(req); } catch (e) { buf = null; }
    }
    if (!buf || !buf.length) return res.status(400).json({ success: false, error: '请求体为空' });
  } else {
    return res.status(415).json({ success: false, error: '仅支持图片二进制或 application/json（base64）' });
  }

  if (buf.length > MAX_UPLOAD_BYTES) return res.status(413).json({ success: false, error: '图片超过 4MB' });

  var ext = uploadExtFromName(name) || UPLOAD_EXT_MAP[mime] || 'bin';
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(500).json({ success: false, error: '未配置 BLOB_READ_WRITE_TOKEN' });
  }
  var now = new Date();
  var ym = now.getUTCFullYear() + '/' + String(now.getUTCMonth() + 1).padStart(2, '0');
  var key = 'uploads/' + ym + '/' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
  try {
    await put(key, buf, {
      access: 'private', // Blob store 为私有；公网读取走 /u/<key> 代理
      contentType: mime,
      addRandomSuffix: false,
      allowOverwrite: false
    });
    // 返回站点内代理地址（原 Blob URL 无法匿名访问）
    return res.status(200).json({
      success: true,
      url: SITE_ORIGIN + '/u/' + key,
      key: key,
      size: buf.length,
      contentType: mime
    });
  } catch (e) {
    console.error('图片上传失败:', e.message);
    return res.status(500).json({ success: false, error: '上传失败' });
  }
}

// GET /u/<key>（经 vercel.json 重写为 /api/content?type=imageGet）：
// 从私有 Blob 读取图片并以正确 Content-Type 输出，供 <img>/微信等直接引用。
async function handleImageServe(req, res) {
  var key = String(req.query.key || '');
  if (!/^uploads\/[A-Za-z0-9._/-]+$/.test(key)) {
    return res.status(400).json({ success: false, error: '非法路径' });
  }
  try {
    var result = await get(key, { access: 'private', useCache: false });
    if (!result) return res.status(404).json({ success: false, error: '图片不存在' });
    var mime = result.contentType || '';
    if (!mime) {
      var em = /\.([A-Za-z0-9]{1,8})$/.exec(key);
      mime = (em && EXT_TO_MIME[em[1].toLowerCase()]) || 'application/octet-stream';
    }
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Access-Control-Allow-Origin', '*');
    var reader = result.stream.getReader();
    while (true) {
      var r = await reader.read();
      if (r.done) break;
      res.write(r.value);
    }
    return res.end();
  } catch (e) {
    console.error('图片读取失败:', e.message);
    return res.status(500).json({ success: false, error: '读取失败' });
  }
}

export default async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();

  // /api/upload（经 vercel.json 重写为 /api/content?type=image）
  if (req.query && req.query.type === 'image') {
    return await handleImageUpload(req, res);
  }

  // /u/<key>（经 vercel.json 重写为 /api/content?type=imageGet）：图片代理读取
  if (req.method === 'GET' && req.query && req.query.type === 'imageGet') {
    return await handleImageServe(req, res);
  }

  if (req.method === 'GET') {
    // 独立关键词端点：/api/content?type=keywords
    if (req.query && req.query.type === 'keywords') {
      const keywords = await readKeywords();
      return res.status(200).json({ success: true, data: keywords });
    }
    const data = await readCMS();
    return res.status(200).json({ success: true, data });
  }

  if (!checkAuth(req)) return res.status(401).json({ success: false, error: '需要认证' });

  if (req.method === 'POST') {
    try {
      const { type, categoryId, item, data } = req.body;
      const cms = await readCMS();
      switch (type) {
        case 'category':
          if (!data || !data.id || !data.name) return res.status(400).json({ success: false, error: '分类需要 id 和 name' });
          if (cms.categories.find(c => c.id === data.id)) return res.status(400).json({ success: false, error: 'ID 已存在' });
          cms.categories.push({ id: data.id, name: data.name, icon: data.icon || '📁', items: [] });
          break;
        case 'item':
          if (!categoryId || !item) return res.status(400).json({ success: false, error: '需要 categoryId 和 item' });
          const cat = cms.categories.find(c => c.id === categoryId);
          if (!cat) return res.status(404).json({ success: false, error: '分类不存在' });
          cat.items.push(item);
          break;
        case 'hotService':
          if (!item) return res.status(400).json({ success: false, error: '需要 item' });
          cms.hotServices.push(item);
          break;
        case 'hotKeyword':
          if (!data || !data.keyword) return res.status(400).json({ success: false, error: '需要 keyword' });
          if (!cms.hotKeywords.includes(data.keyword)) cms.hotKeywords.push(data.keyword);
          break;
        case 'channel':
          if (!data || !data.id || !data.name) return res.status(400).json({ success: false, error: '需要 id 和 name' });
          if (cms.channels.find(c => c.id === data.id)) return res.status(400).json({ success: false, error: 'ID 已存在' });
          cms.channels.push({ id: data.id, name: data.name, icon: data.icon || '📁', subs: data.subs || [] });
          break;
        case 'channelSub':
          // 在频道中添加子分类
          if (!data || !data.channelId || !data.sub || !data.sub.id) return res.status(400).json({ success: false, error: '需要 channelId 和 sub{id,name}' });
          var chForAddSub = cms.channels.find(c => c.id === data.channelId);
          if (!chForAddSub) return res.status(404).json({ success: false, error: '频道不存在' });
          if (!chForAddSub.subs) chForAddSub.subs = [];
          if (chForAddSub.subs.find(s => s.id === data.sub.id)) return res.status(400).json({ success: false, error: '子分类ID已存在' });
          chForAddSub.subs.push({ id: data.sub.id, name: data.sub.name, icon: data.sub.icon || '📂', catId: data.sub.catId || '' });
          break;
        case 'wechatKeywordsBatch':
        case 'wechatKeywordsReplace': {
          // 批量添加微信关键词自动回复（跳过已存在的主关键词）
          // replace：以传入列表整体替换（用于修复/回滚），会过滤掉没有 keyword 的项
          var isReplace = type === 'wechatKeywordsReplace';
          if (!data || !Array.isArray(data.keywords)) return res.status(400).json({ success: false, error: '需要 keywords 数组' });
          // 以「线上生效库」为基准合并，而不是 CMS 主库：
          // 两个库历史上可能不一致（例如主库曾只有 26 条、独立库 70 条），
          // 若拿主库当基准会把线上大列表覆盖缩水。统一先读活库再回写两处。
          var live = await readKeywords();
          var base = isReplace ? [] : (Array.isArray(live) ? live.slice() : []);
          var existingKeys = base.map(function(k) { return k && k.keyword; });
          var added = 0, skipped = 0;
          data.keywords.forEach(function(kw) {
            if (!kw || !kw.keyword) { skipped++; return; }
            if (existingKeys.indexOf(kw.keyword) >= 0) { skipped++; return; }
            base.push(kw);
            existingKeys.push(kw.keyword);
            added++;
          });
          var merged = base;
          cms.wechatKeywords = merged;
          var batchResult = { added: added, skipped: skipped, total: merged.length, mode: isReplace ? 'replace' : 'append' };
          var saved = await writeCMS(cms);
          if (saved) {
            await syncKeywords(merged); // 同步到独立 Blob（微信回复实时读取这里）
            return res.status(200).json({ success: true, data: cms, batchResult: batchResult });
          }
          return res.status(500).json({ success: false, error: '保存失败' });
        }
        case 'importFromApp':
          // 从部署的 js/app.js 远程拉取并提取 DATA，整体替换 cms 数据（保留 version 自增、备份旧数据）
          var appRes = await fetch(SITE_ORIGIN + '/js/app.js');
          if (!appRes.ok) return res.status(500).json({ success: false, error: '无法拉取 js/app.js: ' + appRes.status });
          var appContent = await appRes.text();
          var extracted = extractDataFromAppJs(appContent);
          if (!extracted) return res.status(500).json({ success: false, error: '无法从 app.js 提取 DATA' });
          // 备份当前 cms 数据
          cms._backup = { time: new Date().toISOString(), snapshot: JSON.parse(JSON.stringify(cms)) };
          cms.hotKeywords = extracted.hotKeywords || cms.hotKeywords;
          cms.hotServices = extracted.hotServices || cms.hotServices;
          cms.categories = extracted.categories || cms.categories;
          cms.channels = extracted.channels || cms.channels;
          if (extracted.phonebook) cms.phonebook = extracted.phonebook;
          break;
        case 'rehostImages': {
          // 维护工具：把存量文章中的微信外链图转存到本站 Blob（幂等，可分批）。
          // 微信 CDN 图片在站外直接引用会显示「未经允许不可引用」，需要代理读取。
          var maxArticles = data && Number(data.maxArticles) > 0 ? Number(data.maxArticles) : 0;
          var offset = data && Number(data.offset) > 0 ? Number(data.offset) : 0;
          var dropFailed = !!(data && data.dropFailed);
          try {
            var reReport = await rehostArticleSet({ concurrency: 2, maxArticles: maxArticles, offset: offset, dropOnFailure: dropFailed });
            return res.status(200).json({ success: true, report: reReport });
          } catch (e) {
            console.error('[content] rehostImages 失败:', e.message);
            return res.status(500).json({ success: false, error: '迁移失败：' + e.message });
          }
        }
        default: return res.status(400).json({ success: false, error: '未知类型' });
      }
      if (await writeCMS(cms)) {
        await syncKeywords(cms.wechatKeywords);
        return res.status(200).json({ success: true, data: cms });
      }
      return res.status(500).json({ success: false, error: '保存失败' });
    } catch (error) { return res.status(500).json({ success: false, error: error.message }); }
  }

  if (req.method === 'PUT') {
    try {
      const { type, categoryId, itemIndex, data } = req.body;
      const cms = await readCMS();
      switch (type) {
        case 'category':
          if (!categoryId || !data) return res.status(400).json({ success: false, error: '参数不全' });
          const ci = cms.categories.findIndex(c => c.id === categoryId);
          if (ci === -1) return res.status(404).json({ success: false, error: '分类不存在' });
          cms.categories[ci] = { ...cms.categories[ci], ...data };
          break;
        case 'item':
          if (!categoryId || itemIndex === undefined || !data) return res.status(400).json({ success: false, error: '参数不全' });
          const c = cms.categories.find(x => x.id === categoryId);
          if (!c || !c.items[itemIndex]) return res.status(404).json({ success: false, error: '条目不存在' });
          c.items[itemIndex] = { ...c.items[itemIndex], ...data };
          break;
        case 'hotService':
          if (itemIndex === undefined || !data) return res.status(400).json({ success: false, error: '参数不全' });
          if (!cms.hotServices[itemIndex]) return res.status(404).json({ success: false, error: '不存在' });
          cms.hotServices[itemIndex] = { ...cms.hotServices[itemIndex], ...data };
          break;
        case 'hotKeyword':
          if (itemIndex === undefined || !data || !data.keyword) return res.status(400).json({ success: false, error: '参数不全' });
          if (itemIndex >= cms.hotKeywords.length) return res.status(404).json({ success: false, error: '不存在' });
          cms.hotKeywords[itemIndex] = data.keyword;
          break;
        case 'channel':
          if (!categoryId || !data) return res.status(400).json({ success: false, error: '参数不全' });
          const chi = cms.channels.findIndex(x => x.id === categoryId);
          if (chi === -1) return res.status(404).json({ success: false, error: '频道不存在' });
          cms.channels[chi] = { ...cms.channels[chi], ...data };
          break;
        case 'full':
          if (!data) return res.status(400).json({ success: false, error: '需要 data' });
          Object.keys(data).forEach(key => { if (key !== 'version') cms[key] = data[key]; });
          break;
        case 'moveItem':
          // 在分类内移动条目顺序：direction = 'up' | 'down'
          if (!categoryId || itemIndex === undefined || !data || !data.direction) return res.status(400).json({ success: false, error: '需要 categoryId / itemIndex / direction' });
          var cMove = cms.categories.find(x => x.id === categoryId);
          if (!cMove || !cMove.items[itemIndex]) return res.status(404).json({ success: false, error: '条目不存在' });
          var dir = data.direction;
          var targetIdx = dir === 'up' ? itemIndex - 1 : (dir === 'down' ? itemIndex + 1 : -1);
          if (targetIdx < 0 || targetIdx >= cMove.items.length) return res.status(400).json({ success: false, error: '已到边界' });
          var tmp = cMove.items[itemIndex];
          cMove.items[itemIndex] = cMove.items[targetIdx];
          cMove.items[targetIdx] = tmp;
          break;
        case 'moveCategory':
          // 移动分类顺序
          if (itemIndex === undefined || !data || !data.direction) return res.status(400).json({ success: false, error: '需要 itemIndex / direction' });
          var catDir = data.direction;
          var catTarget = catDir === 'up' ? itemIndex - 1 : (catDir === 'down' ? itemIndex + 1 : -1);
          if (catTarget < 0 || catTarget >= cms.categories.length) return res.status(400).json({ success: false, error: '已到边界' });
          var catTmp = cms.categories[itemIndex];
          cms.categories[itemIndex] = cms.categories[catTarget];
          cms.categories[catTarget] = catTmp;
          break;
        case 'moveHotService':
          if (itemIndex === undefined || !data || !data.direction) return res.status(400).json({ success: false, error: '需要 itemIndex / direction' });
          var hsDir = data.direction;
          var hsTarget = hsDir === 'up' ? itemIndex - 1 : (hsDir === 'down' ? itemIndex + 1 : -1);
          if (hsTarget < 0 || hsTarget >= cms.hotServices.length) return res.status(400).json({ success: false, error: '已到边界' });
          var hsTmp = cms.hotServices[itemIndex];
          cms.hotServices[itemIndex] = cms.hotServices[hsTarget];
          cms.hotServices[hsTarget] = hsTmp;
          break;
        case 'moveHotKeyword':
          if (itemIndex === undefined || !data || !data.direction) return res.status(400).json({ success: false, error: '需要 itemIndex / direction' });
          var hkDir = data.direction;
          var hkTarget = hkDir === 'up' ? itemIndex - 1 : (hkDir === 'down' ? itemIndex + 1 : -1);
          if (hkTarget < 0 || hkTarget >= cms.hotKeywords.length) return res.status(400).json({ success: false, error: '已到边界' });
          var hkTmp = cms.hotKeywords[itemIndex];
          cms.hotKeywords[itemIndex] = cms.hotKeywords[hkTarget];
          cms.hotKeywords[hkTarget] = hkTmp;
          break;
        case 'moveChannel':
          if (itemIndex === undefined || !data || !data.direction) return res.status(400).json({ success: false, error: '需要 itemIndex / direction' });
          var chDir = data.direction;
          var chTarget = chDir === 'up' ? itemIndex - 1 : (chDir === 'down' ? itemIndex + 1 : -1);
          if (chTarget < 0 || chTarget >= cms.channels.length) return res.status(400).json({ success: false, error: '已到边界' });
          var chTmp = cms.channels[itemIndex];
          cms.channels[itemIndex] = cms.channels[chTarget];
          cms.channels[chTarget] = chTmp;
          break;
        case 'moveChannelSub':
          // 在频道内移动子分类：data.subIndex
          if (!categoryId || itemIndex === undefined || !data || !data.direction || data.subIndex === undefined) return res.status(400).json({ success: false, error: '需要 categoryId / itemIndex(channelIdx) / subIndex / direction' });
          var chForSub = cms.channels[itemIndex];
          if (!chForSub || !chForSub.subs) return res.status(404).json({ success: false, error: '频道或子分类不存在' });
          var subIdx = data.subIndex;
          var subDir = data.direction;
          var subTarget = subDir === 'up' ? subIdx - 1 : (subDir === 'down' ? subIdx + 1 : -1);
          if (subTarget < 0 || subTarget >= chForSub.subs.length) return res.status(400).json({ success: false, error: '已到边界' });
          var subTmp = chForSub.subs[subIdx];
          chForSub.subs[subIdx] = chForSub.subs[subTarget];
          chForSub.subs[subTarget] = subTmp;
          break;
        case 'channelSub':
          // 编辑子分类
          if (!categoryId || itemIndex === undefined || !data || !data.subIndex === undefined) return res.status(400).json({ success: false, error: '需要 categoryId / itemIndex(channelIdx) / data.subIndex' });
          var chForEditSub = cms.channels[itemIndex];
          if (!chForEditSub || !chForEditSub.subs || !chForEditSub.subs[data.subIndex]) return res.status(404).json({ success: false, error: '子分类不存在' });
          chForEditSub.subs[data.subIndex] = { ...chForEditSub.subs[data.subIndex], ...data.sub };
          break;
        default: return res.status(400).json({ success: false, error: '未知类型' });
      }
      if (await writeCMS(cms)) {
        await syncKeywords(cms.wechatKeywords);
        return res.status(200).json({ success: true, data: cms });
      }
      return res.status(500).json({ success: false, error: '保存失败' });
    } catch (error) { return res.status(500).json({ success: false, error: error.message }); }
  }

  if (req.method === 'DELETE') {
    try {
      const { type, categoryId, itemIndex, keyword } = req.body;
      const cms = await readCMS();
      switch (type) {
        case 'category':
          if (!categoryId) return res.status(400).json({ success: false, error: '需要 categoryId' });
          const ci2 = cms.categories.findIndex(c => c.id === categoryId);
          if (ci2 === -1) return res.status(404).json({ success: false, error: '分类不存在' });
          cms.categories.splice(ci2, 1);
          break;
        case 'item':
          if (!categoryId || itemIndex === undefined) return res.status(400).json({ success: false, error: '参数不全' });
          const c2 = cms.categories.find(x => x.id === categoryId);
          if (!c2 || itemIndex >= c2.items.length) return res.status(404).json({ success: false, error: '不存在' });
          c2.items.splice(itemIndex, 1);
          break;
        case 'hotService':
          if (itemIndex === undefined || itemIndex >= cms.hotServices.length) return res.status(404).json({ success: false, error: '不存在' });
          cms.hotServices.splice(itemIndex, 1);
          break;
        case 'hotKeyword':
          if (!keyword) return res.status(400).json({ success: false, error: '需要 keyword' });
          const kwi = cms.hotKeywords.indexOf(keyword);
          if (kwi === -1) return res.status(404).json({ success: false, error: '不存在' });
          cms.hotKeywords.splice(kwi, 1);
          break;
        case 'channel':
          if (!categoryId) return res.status(400).json({ success: false, error: '需要 categoryId' });
          const chi2 = cms.channels.findIndex(x => x.id === categoryId);
          if (chi2 === -1) return res.status(404).json({ success: false, error: '频道不存在' });
          cms.channels.splice(chi2, 1);
          break;
        case 'channelSub':
          // 删除子分类：itemIndex=channelIdx, data={subIndex}
          if (itemIndex === undefined || !req.body.data || req.body.data.subIndex === undefined) return res.status(400).json({ success: false, error: '需要 itemIndex(channelIdx) / data.subIndex' });
          var chForDelSub = cms.channels[itemIndex];
          if (!chForDelSub || !chForDelSub.subs) return res.status(404).json({ success: false, error: '频道不存在' });
          chForDelSub.subs.splice(req.body.data.subIndex, 1);
          break;
        default: return res.status(400).json({ success: false, error: '未知类型' });
      }
      if (await writeCMS(cms)) {
        await syncKeywords(cms.wechatKeywords);
        return res.status(200).json({ success: true, data: cms });
      }
      return res.status(500).json({ success: false, error: '保存失败' });
    } catch (error) { return res.status(500).json({ success: false, error: error.message }); }
  }

  res.status(400).json({ error: 'Invalid request' });
};
