// Vercel Serverless Function - 微信公众号回调接口（增强版）
// 功能：URL 验证 / 消息回调 / 智能关键词匹配 / 图文回复 / 菜单同步
// 依赖：@vercel/blob（读取关键词数据，独立存储，快 100 倍）
import { get, put } from '@vercel/blob';
// 基础层数据：构建脚本由 data/cms.json 生成（lib/cms-base.js，仅含 wechatKeywords/wechatWelcome/wechatMenu），
// 随函数静态打包，保证 Blob 覆盖层缺失或读取失败时关键词仍可生效。
import baseCms from '../lib/cms-base.js';
import { checkAdminAuthStrict, getWechatToken } from '../lib/auth.js';
// 配置：环境变量 WECHAT_TOKEN（签名验证）、WX_APPID/WX_SECRET（菜单同步可选）

import crypto from 'node:crypto';

const WECHAT_TOKEN = getWechatToken();
const DEFAULT_WELCOME = {
  type: 'text',
  title: '欢迎关注 iHangzhou · 杭州生活助手 🏔️',
  desc: '杭州人的数字生活工具箱\n\n【数字快捷】1限行 2天气 3地铁 4公积金 5社保\n【场景推荐】周末/下雨/拍照/亲子/夜景/赏花/古镇/寺庙/美食\n【资讯查询】故事/区县/博物馆/搜索\n\n回复「帮助」查看全部指令',
  picUrl: 'https://www.ihangzhou.net/images/logo-mark-192.png',
  url: 'https://www.ihangzhou.net/'
};
const HELP_COMMANDS = ['帮助', '?', '？', 'help', 'h', 'H', '指令', '菜单'];
const DEFAULT_KEYWORDS = (baseCms && Array.isArray(baseCms.wechatKeywords)) ? baseCms.wechatKeywords : [];

// ========== 关键词数据缓存（10 秒内复用，减少 Blob 调用） ==========
let KW_CACHE = { data: null, expires: 0 };

// 关键词数据 = cms.json(基础层) ∪ Blob wechat-keywords.json(覆盖层)，见 loadKeywords
// 合并策略：cms.json（DEFAULT_KEYWORDS）作为基础层——版本可控、随仓库提交必含；
// Blob(wechat-keywords.json) 作为线上覆盖层，同 keyword 时 Blob 优先。
// 这样即便 Blob 未同步/为空，git 中提交的关键词（如「百富榜」）也能立即生效，
// 不再出现「cms.json 改了但线上只有 Blob 旧数据」导致的关键词失效问题。
function mergeKeywords(local, remote) {
  const map = new Map();
  for (const k of (local || [])) if (k && k.keyword) map.set(k.keyword, k);
  for (const k of (remote || [])) if (k && k.keyword) map.set(k.keyword, k); // Blob 覆盖同名
  return [...map.values()];
}

// 过滤被禁用（disabled:true）的关键字。禁用条目仍保留在 Blob 覆盖层中，
// 以便随时通过 upsert 同 keyword（不带 disabled）恢复。基础层 cms.json 的关键字
// 也可通过覆盖层写 { keyword, disabled:true } 来隐藏，无需改仓库重新部署。
function activeKeywords(merged) {
  return (merged || []).filter(k => !(k && k.disabled));
}

async function loadKeywords() {
  const now = Date.now();
  if (KW_CACHE.data && KW_CACHE.expires > now) return KW_CACHE.data;
  let remote = [];
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (token) {
    try {
      const result = await get('wechat-keywords.json', { access: 'private', useCache: false });
      if (result) {
        const reader = result.stream.getReader();
        var chunks = [];
        var done = false;
        while (!done) {
          var r = await reader.read();
          done = r.done;
          if (r.value) chunks.push(r.value);
        }
        remote = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
      }
    } catch (e) { console.error('loadKeywords Blob error:', e.message); }
  }
  const merged = activeKeywords(mergeKeywords(DEFAULT_KEYWORDS, remote));
  KW_CACHE = { data: merged, expires: now + 10000 };
  return merged;
}

// ========== 关键字 Blob 覆盖层读写（供管理 API 使用） ==========
const KW_BLOB_KEY = 'wechat-keywords.json';

async function readKwOverlay() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) return [];
  try {
    const result = await get(KW_BLOB_KEY, { access: 'private', useCache: false });
    if (result && result.stream) {
      const reader = result.stream.getReader();
      const chunks = []; let done = false;
      while (!done) { const r = await reader.read(); done = r.done; if (r.value) chunks.push(r.value); }
      return JSON.parse(Buffer.concat(chunks).toString('utf-8'));
    }
  } catch (e) { console.error('readKwOverlay error:', e.message); }
  return [];
}

async function writeKwOverlay(arr) {
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw new Error('服务端未配置 BLOB_READ_WRITE_TOKEN，无法写入 Blob');
  await put(KW_BLOB_KEY, JSON.stringify(arr), {
    contentType: 'application/json', access: 'private', allowOverwrite: true
  });
}

function isAdmin(req) {
  return checkAdminAuthStrict(req);
}

// 处理关键字管理动作（Bearer 鉴权）：upsertKeyword / deleteKeyword / setKeywords / listKeywords
async function handleKeywordAdmin(req, res) {
  if (!isAdmin(req)) return res.status(401).json({ success: false, error: '需要认证 (Authorization: Bearer <CMS_ADMIN_PASSWORD>)' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  body = body || {};
  const action = req.query && req.query.action;

  try {
    if (action === 'listKeywords') {
      const overlay = await readKwOverlay();
      const active = activeKeywords(mergeKeywords(DEFAULT_KEYWORDS, overlay));
      return res.status(200).json({
        success: true,
        baseCount: DEFAULT_KEYWORDS.length,
        overlayCount: overlay.length,
        activeCount: active.length,
        overlay, active
      });
    }

    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return res.status(500).json({ success: false, error: '服务端未配置 BLOB_READ_WRITE_TOKEN' });
    }

    if (action === 'upsertKeyword') {
      if (!body.keyword) return res.status(400).json({ success: false, error: 'keyword 为必填' });
      const overlay = await readKwOverlay();
      const idx = overlay.findIndex(k => k.keyword === body.keyword);
      if (idx >= 0) overlay[idx] = body; else overlay.push(body);
      await writeKwOverlay(overlay);
      KW_CACHE = { data: null, expires: 0 }; // 立即失效内存缓存
      return res.status(200).json({ success: true, action: 'upsert', keyword: body.keyword, overlayCount: overlay.length });
    }

    if (action === 'deleteKeyword') {
      if (!body.keyword) return res.status(400).json({ success: false, error: 'keyword 为必填' });
      const overlay = await readKwOverlay();
      const idx = overlay.findIndex(k => k.keyword === body.keyword);
      if (idx >= 0) overlay.splice(idx, 1);
      else overlay.push({ keyword: body.keyword, disabled: true }); // 基础层关键字：用 disabled 覆盖隐藏
      await writeKwOverlay(overlay);
      KW_CACHE = { data: null, expires: 0 };
      return res.status(200).json({ success: true, action: 'delete', keyword: body.keyword, overlayCount: overlay.length });
    }

    if (action === 'setKeywords') {
      if (!Array.isArray(body.keywords)) return res.status(400).json({ success: false, error: 'keywords 数组为必填' });
      await writeKwOverlay(body.keywords);
      KW_CACHE = { data: null, expires: 0 };
      return res.status(200).json({ success: true, action: 'set', overlayCount: body.keywords.length });
    }

    return res.status(400).json({ success: false, error: '未知关键字动作：' + action });
  } catch (e) {
    return res.status(500).json({ success: false, error: e.message });
  }
}

// 需要全量 CMS 数据时（菜单同步等），才读 cms-data.json
let CMS_CACHE = { data: null, expires: 0 };
async function loadCMS() {
  const now = Date.now();
  if (CMS_CACHE.data && CMS_CACHE.expires > now) return CMS_CACHE.data;
  try {
    const token = process.env.BLOB_READ_WRITE_TOKEN;
    if (token) {
      const result = await get('cms-data.json', { access: 'private', useCache: false });
      if (result) {
        const reader = result.stream.getReader();
        var chunks = [];
        var done = false;
        while (!done) {
          var r = await reader.read();
          done = r.done;
          if (r.value) chunks.push(r.value);
        }
        var text = Buffer.concat(chunks).toString('utf-8');
        var data = JSON.parse(text);
        CMS_CACHE = { data: data, expires: now + 10000 };
        return data;
      }
    }
  } catch (e) { console.error('loadCMS error:', e.message); }
  const fallback = baseCms;
  CMS_CACHE = { data: fallback, expires: now + 1000 };
  return fallback;
}

// ========== 签名验证 ==========
function verifySignature(signature, timestamp, nonce) {
  if (!signature || !timestamp || !nonce) return false;
  const arr = [WECHAT_TOKEN, timestamp, nonce].sort();
  const str = arr.join('');
  const sha1 = crypto.createHash('sha1').update(str).digest('hex');
  return sha1 === signature;
}

// ========== XML 解析（微信公众号消息是 XML 格式） ==========
// 注意：用 [^<]* 替代 .*? 避免匹配嵌套标签
function parseXML(xml) {
  const result = {};
  if (!xml) return result;
  const regex = /<(\w+)>(?:<!\[CDATA\[)?([^<]*?)(?:\]\]>)?<\/\1>/g;
  let m;
  while ((m = regex.exec(xml)) !== null) {
    result[m[1]] = m[2];
  }
  return result;
}

// ========== 生成文本回复 XML ==========
function genTextReply(toUser, fromUser, content) {
  const ts = Math.floor(Date.now() / 1000);
  return `<xml><ToUserName><![CDATA[${toUser}]]></ToUserName><FromUserName><![CDATA[${fromUser}]]></FromUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[text]]></MsgType><Content><![CDATA[${content}]]></Content></xml>`;
}

// ========== 生成图文回复 XML（单条 news） ==========
function genNewsReply(toUser, fromUser, article) {
  const ts = Math.floor(Date.now() / 1000);
  const title = article.title || 'iHangzhou';
  const desc = (article.desc || '').replace(/\n/g, ' ');
  const picUrl = article.picUrl || 'https://www.ihangzhou.net/images/logo-mark-192.png';
  const url = article.url || 'https://www.ihangzhou.net/';
  return `<xml><ToUserName><![CDATA[${toUser}]]></ToUserName><FromUserName><![CDATA[${fromUser}]]></FromUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[news]]></MsgType><ArticleCount>1</ArticleCount><Articles><item><Title><![CDATA[${title}]]></Title><Description><![CDATA[${desc}]]></Description><PicUrl><![CDATA[${picUrl}]]></PicUrl><Url><![CDATA[${url}]]></Url></item></Articles></xml>`;
}

// 生成小程序卡片回复（MsgType = miniprogrampage）
function genMiniProgramReply(toUser, fromUser, kw) {
  const ts = Math.floor(Date.now() / 1000);
  const title = kw.title || 'iHangzhou';
  const appid = kw.appid || '';          // 小程序 AppId（必填）
  const pagepath = kw.pagepath || '';    // 小程序页面路径，如 pages/index/index
  const thumburl = kw.thumburl || 'https://www.ihangzhou.net/images/logo-mark-192.png';
  return `<xml><ToUserName><![CDATA[${toUser}]]></ToUserName><FromUserName><![CDATA[${fromUser}]]></FromUserName><CreateTime>${ts}</CreateTime><MsgType><![CDATA[miniprogrampage]]></MsgType><MiniProgramInfo><Title><![CDATA[${title}]]></Title><AppId><![CDATA[${appid}]]></AppId><PagePath><![CDATA[${pagepath}]]></PagePath><ThumbUrl><![CDATA[${thumburl}]]></ThumbUrl></MiniProgramInfo></xml>`;
}

// 根据关键词配置生成对应类型的回复
function genReply(toUser, fromUser, kwConfig) {
  if (!kwConfig) return null;
  if (kwConfig.type === 'news') {
    return genNewsReply(toUser, fromUser, kwConfig);
  }
  // 小程序卡片：跳转指定小程序页面
  if (kwConfig.type === 'miniprogram') {
    return genMiniProgramReply(toUser, fromUser, kwConfig);
  }
  // 资料分享类型：自动格式化网盘链接+提取码
  if (kwConfig.type === 'share') {
    var lines = [];
    lines.push('📂 ' + (kwConfig.title || kwConfig.keyword || '资料分享'));
    if (kwConfig.desc) lines.push(kwConfig.desc);
    lines.push('');
    // 网盘类型标签
    var driveLabels = { baidu: '百度网盘', aliyun: '阿里云盘', quark: '夸克网盘', 115: '115网盘', other: '网盘' };
    var driveLabel = driveLabels[kwConfig.drive] || '网盘';
    lines.push('🔗 ' + driveLabel + '：' + (kwConfig.url || ''));
    // 提取码
    if (kwConfig.code) {
      lines.push('🔑 提取码：' + kwConfig.code);
      // 百度网盘可以直接拼接 pwd 参数
      if (kwConfig.drive === 'baidu' && kwConfig.url) {
        lines.push('');
        lines.push('或直接访问：' + kwConfig.url + '?pwd=' + kwConfig.code);
      }
    }
    lines.push('');
    lines.push('⚠️ 链接若失效请回复反馈');
    return genTextReply(toUser, fromUser, lines.join('\n'));
  }
  // 纯文本回复（支持在末尾附加链接）
  var text = kwConfig.reply || kwConfig.desc || '';
  if (kwConfig.url && text) {
    text = text + '\n\n🔗 ' + kwConfig.url;
  } else if (kwConfig.url && !text) {
    text = '🔗 ' + kwConfig.url;
  }
  return genTextReply(toUser, fromUser, text);
}

// ========== 关键词智能匹配 ==========
// 匹配优先级：1.精确匹配  2.同义词匹配  3.包含匹配
function matchKeyword(userText, keywords) {
  if (!userText) return null;
  const text = userText.trim().toLowerCase();
  // 1. 精确匹配（关键词本身）
  for (const kw of keywords) {
    if (kw.keyword && kw.keyword.toLowerCase() === text) return kw;
  }
  // 2. 同义词精确匹配
  for (const kw of keywords) {
    if (kw.aliases && Array.isArray(kw.aliases)) {
      for (const alias of kw.aliases) {
        if (alias.toLowerCase() === text) return kw;
      }
    }
  }
  // 3. 包含匹配（用户输入包含关键词或同义词）
  // 单字符关键词（如数字快捷键 1-5）不做包含匹配：否则任何含数字的消息
  // （如"zzqwxyz123"、房间号 502）都会误命中第一条数字关键词
  for (const kw of keywords) {
    const candidates = [kw.keyword, ...(kw.aliases || [])].filter(Boolean);
    for (const c of candidates) {
      if (c && c.length >= 2 && text.includes(c.toLowerCase())) return kw;
    }
  }
  return null;
}

// ========== 帮助指令：分组列出可用关键词 ==========
function genHelpReply(toUser, fromUser, keywords) {
  // 按类型分组：数字快捷 / 工具 / 场景 / 资讯
  var groups = { '数字快捷': [], '日常工具': [], '场景推荐': [], '资讯查询': [] };
  var numKws = ['1','2','3','4','5'];
  var toolKws = ['限行','天气','地铁','公积金','社保','摇号','居住证','消费券','落户'];
  var sceneKws = ['周末','下雨','拍照','亲子','夜景','赏花','古镇','寺庙','西湖','美食','博物馆'];
  var infoKws = ['故事','区县','搜索'];
  keywords.forEach(function(kw){
    var k = kw.keyword;
    if (numKws.indexOf(k) >= 0) groups['数字快捷'].push(kw);
    else if (toolKws.indexOf(k) >= 0) groups['日常工具'].push(kw);
    else if (sceneKws.indexOf(k) >= 0) groups['场景推荐'].push(kw);
    else if (infoKws.indexOf(k) >= 0) groups['资讯查询'].push(kw);
  });
  var lines = ['📖 iHangzhou 指令清单', ''];
  Object.keys(groups).forEach(function(gname){
    if (!groups[gname].length) return;
    lines.push('【' + gname + '】');
    groups[gname].forEach(function(kw){
      var aliases = kw.aliases && kw.aliases.length ? '（' + kw.aliases.slice(0,2).join('/') + '）' : '';
      lines.push('· ' + kw.keyword + aliases);
    });
    lines.push('');
  });
  lines.push('💡 直接输入关键词即可');
  lines.push('🌐 全站搜索：https://www.ihangzhou.net/articles.html');
  return genTextReply(toUser, fromUser, lines.join('\n'));
}

// ========== 微信 Access Token（用于菜单同步） ==========
const TOKEN_CACHE = { token: '', expires: 0 };
async function getAccessToken() {
  const now = Date.now();
  if (TOKEN_CACHE.token && TOKEN_CACHE.expires > now + 60000) return TOKEN_CACHE.token;
  const appid = process.env.WX_APPID;
  const secret = process.env.WX_SECRET;
  if (!appid || !secret) throw new Error('WX_APPID/WX_SECRET 未配置');
  const r = await fetch(`https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${appid}&secret=${secret}`);
  const data = await r.json();
  if (data.errcode) throw new Error('access_token 错误: ' + data.errmsg);
  TOKEN_CACHE.token = data.access_token;
  TOKEN_CACHE.expires = now + data.expires_in * 1000;
  return data.access_token;
}

// ========== 同步菜单 ==========
async function syncMenu(menuConfig) {
  const token = await getAccessToken();
  const r = await fetch(`https://api.weixin.qq.com/cgi-bin/menu/create?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(menuConfig)
  });
  const data = await r.json();
  if (data.errcode) throw new Error('菜单同步失败: ' + data.errmsg + ' (' + data.errcode + ')');
  return data;
}

// ========== 消息处理主逻辑 ==========
// 未匹配关键词时的兜底回复：默认返回必达文本；仅当基础层显式开启 wechatAiTransfer 时才转接官方 AI
// （transfer_biz_ai_ivr 依赖账号已开通「智能回复/AI 分身」能力，未开通时微信不下发任何内容，用户侧表现为“没有回复”）
function unmatchedReply(toUser, fromUser) {
  if (baseCms && baseCms.wechatAiTransfer === true) {
    const ts = Math.floor(Date.now() / 1000);
    return '<xml>' +
      '<ToUserName><![CDATA[' + toUser + ']]></ToUserName>' +
      '<FromUserName><![CDATA[' + fromUser + ']]></FromUserName>' +
      '<CreateTime>' + ts + '</CreateTime>' +
      '<MsgType><![CDATA[transfer_biz_ai_ivr]]></MsgType>' +
      '</xml>';
  }
  const fallback = (baseCms && baseCms.wechatFallbackText) ||
    '抱歉，小杭没太明白你的意思～可以试试：天气、公积金、集采药价、限行；发送「帮助」查看全部指令。';
  return genTextReply(toUser, fromUser, fallback);
}

async function handleMessage(msg, keywords) {
  const toUser = msg.FromUserName;
  const fromUser = msg.ToUserName;
  const welcome = DEFAULT_WELCOME;

  // 关注事件
  if (msg.MsgType === 'event' && msg.Event === 'subscribe') {
    if (welcome.type === 'news') {
      return genNewsReply(toUser, fromUser, welcome);
    }
    return genTextReply(toUser, fromUser, welcome.desc || welcome.title || '欢迎关注');
  }

  // CLICK 事件（菜单点击）
  if (msg.MsgType === 'event' && msg.Event === 'click') {
    if (msg.EventKey === 'menu_checkin') {
      return genTextReply(toUser, fromUser, '📅 每日签到\n\n请访问 https://www.ihangzhou.net/ 进行签到');
    }
    // 其他 click 事件按关键词匹配 EventKey
    const kw = matchKeyword(msg.EventKey, keywords);
    return kw ? genReply(toUser, fromUser, kw) : genTextReply(toUser, fromUser, '收到指令：' + msg.EventKey);
  }

  // 文字消息
  if (msg.MsgType === 'text') {
    const text = (msg.Content || '').trim();

    // 帮助指令
    if (HELP_COMMANDS.indexOf(text.toLowerCase()) >= 0) {
      return genHelpReply(toUser, fromUser, keywords);
    }

    // 关键词匹配
    const kw = matchKeyword(text, keywords);
    if (kw) return genReply(toUser, fromUser, kw);

    // 未匹配：默认返回必达文本兜底（官方 AI 转接对未开通账号无效，会导致用户完全收不到回复）
    return unmatchedReply(toUser, fromUser);
  }

  // 其他消息类型：同样走兜底策略，避免静默无回复
  return unmatchedReply(toUser, fromUser);
}

// ========== Vercel Serverless Function 入口 ==========
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  // 管理后台调用：同步菜单
  if (req.method === 'POST' && req.query && req.query.action === 'syncMenu') {
    if (!checkAdminAuthStrict(req)) return res.status(401).json({ success: false, error: '需要认证（需配置 CMS_ADMIN_PASSWORD）' });
    try {
      const cms = await loadCMS();
      const menuConfig = cms.wechatMenu;
      if (!menuConfig || !menuConfig.button) return res.status(400).json({ success: false, error: 'cms.json 未配置 wechatMenu' });
      const result = await syncMenu(menuConfig);
      return res.status(200).json({ success: true, data: result });
    } catch (e) {
      return res.status(500).json({ success: false, error: e.message });
    }
  }

  // 管理后台调用：关键字管理（upsertKeyword / deleteKeyword / setKeywords / listKeywords）
  if (req.method === 'POST' && req.query && ['upsertKeyword', 'deleteKeyword', 'setKeywords', 'listKeywords'].includes(req.query.action)) {
    return handleKeywordAdmin(req, res);
  }

  // GET 请求 - 微信服务器验证 URL
  if (req.method === 'GET') {
    const { signature, timestamp, nonce, echostr } = req.query || {};
    if (verifySignature(signature, timestamp, nonce)) {
      return res.status(200).send(echostr || 'ok');
    }
    return res.status(200).send('iHangzhou WeChat API');
  }

  // POST 请求 - 微信推送用户消息
  if (req.method === 'POST') {
    const tStart = Date.now();
    try {
      let xml = '';
      if (typeof req.body === 'string') xml = req.body;
      else if (Buffer.isBuffer(req.body)) xml = req.body.toString('utf-8');
      else if (req.body && typeof req.body === 'object') xml = req.body.toString ? req.body.toString() : String(req.body);

      // Vercel @vercel/node 默认不解析 XML body，需要从请求流读取
      if (!xml || xml.length < 10) {
        const chunks = [];
        for await (const chunk of req) {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        }
        if (chunks.length > 0) {
          xml = Buffer.concat(chunks).toString('utf-8');
        }
      }

      if (!xml || xml.length < 10) {
        console.log('WeChat POST: empty or too short body, xml=' + JSON.stringify(xml).substring(0, 200));
        return res.status(200).send('success');
      }

      const msg = parseXML(xml);
      if (!msg.MsgType) {
        return res.status(200).send('success');
      }

      const keywords = await loadKeywords();
      // 调试日志
      if (msg.MsgType === 'text') {
        console.log('WeChat text:', msg.Content, '| keywords count:', keywords.length, '| match:', matchKeyword(msg.Content, keywords) ? 'YES' : 'NO');
      }
      const t0 = Date.now();
      const reply = await handleMessage(msg, keywords);
      console.log('Reply type:', reply ? reply.substring(0, 80) : 'null',
        '| bytes:', reply ? reply.length : 0,
        '| costMs:', Date.now() - tStart);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      return res.status(200).send(reply);
    } catch (e) {
      console.error('WeChat handler error:', e);
      return res.status(200).send('success');
    }
  }

  return res.status(405).send('Method Not Allowed');
};

// 导出内部函数用于测试（不影响运行时）
export const _test = { handleMessage, matchKeyword, parseXML, genReply, genHelpReply, genNewsReply, genTextReply };
