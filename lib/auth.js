/**
 * API Key 鉴权中间件
 *   - 在 Supabase public.api_keys 表里维护有效的 key
 *   - 调用方: Authorization: Bearer <api_key>
 *   - 返回 { ok, user } 或 { ok:false, error }
 */
import { admin } from './db.js';

export async function authenticate(req) {
  const header = req.headers.get('Authorization') || '';
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (!match) return { ok: false, error: 'missing bearer token' };

  const key = match[1];

  try {
    const { data, error } = await admin()
      .from('api_keys')
      .select('id,name,role,rate_limit')
      .eq('key', key)
      .eq('is_active', true)
      .single();

    if (error || !data) return { ok: false, error: 'invalid key' };
    return { ok: true, user: data };
  } catch (e) {
    return { ok: false, error: 'auth failed: ' + e.message };
  }
}

/** 简易 IP 限流（内存级，Vercel 每次冷启动单独计数） */
const _hits = new Map();
export function rateLimit(ip, limit = 60) {
  const now = Math.floor(Date.now() / 60000);
  const k = `${ip}:${now}`;
  const n = (_hits.get(k) || 0) + 1;
  _hits.set(k, n);
  return n <= limit;
}

/** 客户端真实 IP（Vercel 边缘网络） */
export function getClientIp(req) {
  const xff = req.headers?.['x-forwarded-for'] || req.headers?.get?.('x-forwarded-for');
  if (xff) return String(xff).split(',')[0].trim();
  return req.headers?.['x-real-ip'] || 'unknown';
}

/**
 * 管理端密码：优先读取环境变量；未配置时回退到内置默认密码，
 * 避免 Vercel 环境变量被清理后整个后台（统计/历史/反馈/写操作）全部 401 不可用。
 * 如需更高安全性，在 Vercel 项目设置里配置 CMS_ADMIN_PASSWORD 即可覆盖默认值。
 */
export const DEFAULT_ADMIN_PASSWORD = 'ihz2024';

export function getAdminPassword() {
  return process.env.CMS_ADMIN_PASSWORD || DEFAULT_ADMIN_PASSWORD;
}

/** 是否已在环境变量中显式配置后台密码（写操作强制要求） */
export function hasConfiguredAdminPassword() {
  return !!process.env.CMS_ADMIN_PASSWORD;
}

/** 校验管理端 Bearer 密码（读取类接口可用，兼容未配置环境变量时的内置口令） */
export function checkAdminAuth(req) {
  const h = (req.headers && (req.headers.authorization || req.headers.Authorization)) || '';
  const [type, token] = h.split(' ');
  return type === 'Bearer' && !!getAdminPassword() && token === getAdminPassword();
}

/**
 * 写操作专用校验：必须显式配置 CMS_ADMIN_PASSWORD，且请求头与之完全一致。
 * 未配置环境变量时一律拒绝（不再放行内置弱口令），避免公开仓库里的默认密码被滥用。
 */
export function checkAdminAuthStrict(req) {
  if (!hasConfiguredAdminPassword()) return false;
  return checkAdminAuth(req);
}

/** 微信公众号服务器配置 Token（签名验证用；未配置时回调校验不通过） */
export function getWechatToken() {
  return process.env.WECHAT_TOKEN || '';
}
