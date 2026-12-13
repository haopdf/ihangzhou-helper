// 一次性迁移脚本（可选）：把 Vercel Blob 中存量文章的微信 CDN 图片
// （封面 + 正文 html/markdown）转存到本站私有 Blob，替换为 /u/<key> 地址。
//
// 生产环境更推荐直接调用线上维护接口（无需本地 token）：
//   curl -X POST https://www.ihangzhou.net/api/content \
//     -H "Authorization: Bearer <CMS_ADMIN_PASSWORD>" -H 'Content-Type: application/json' \
//     -d '{"type":"rehostImages","data":{"maxArticles":20}}'
// 该接口幂等、可分批；本脚本供有 BLOB_READ_WRITE_TOKEN 的本地环境使用。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ENV_FILE = process.argv[2] || path.join(ROOT, '.env.local');

function loadEnv(file) {
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    let val = m[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (val === '[SENSITIVE]') continue;
    if (!process.env[m[1]]) process.env[m[1]] = val;
  }
}
loadEnv(ENV_FILE);

if (!process.env.BLOB_READ_WRITE_TOKEN) {
  console.error('缺少 BLOB_READ_WRITE_TOKEN，请把该变量写入 .env.local 后再运行');
  process.exit(1);
}
process.env.SITE_ORIGIN = process.env.SITE_ORIGIN || 'https://www.ihangzhou.net';

const { rehostArticleSet } = await import('../lib/rehost-articles.js');

(async () => {
  const report = await rehostArticleSet({ concurrency: 3 });
  console.log(JSON.stringify(report, null, 2));
})().catch(e => { console.error('迁移异常终止:', e); process.exit(1); });
