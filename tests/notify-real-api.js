/* notify.js 相关真实接口验证（对运行中的服务发 HTTP 请求，不启动新进程）
 *
 * 用法：node tests/notify-real-api.js
 * 可选环境变量：AJLY_SMOKE_BASE=http://127.0.0.1:3012  AJLY_DATA=...
 *
 * 说明：
 *  - 邮件未配置时只验证路由、鉴权、参数校验与汇总逻辑，不会真实发信；
 *  - 供应商邮箱台账为空时，汇总接口只返回结果、不写 mail_log、不改订单；
 *  - 临时会话令牌在 finally 中删除，不污染 sessions 表。
 */
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const crypto = require('node:crypto');

const BASE = process.env.AJLY_SMOKE_BASE || 'http://127.0.0.1:3012';
const DATA = path.resolve(process.env.AJLY_DATA || path.join(__dirname, '..', '..', 'ajly-shared-data'));
const db = new DatabaseSync(path.join(DATA, 'shared.sqlite'), { timeout: 15000 });
try { db.exec('PRAGMA busy_timeout = 15000'); } catch (e) { /* 忽略 */ }

const nowIso = () => new Date().toISOString();
const cleanup = [];
let pass = 0;
let fail = 0;

function report(name, res, expect, detail, errorPattern) {
  let ok = res.status === expect && (expect >= 400 || !res.body.error);
  if (ok && errorPattern && !errorPattern.test(String(res.body.error || ''))) ok = false;
  if (ok) pass++; else fail++;
  const summary = detail === undefined
    ? (res.body && typeof res.body === 'object' ? JSON.stringify(res.body).slice(0, 180) : String(res.body).slice(0, 80))
    : detail;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name} -> ${res.status} (expect ${expect}) ${summary}`);
  return ok;
}

async function req(method, urlPath, opts) {
  const o = opts || {};
  const headers = {};
  if (o.token) headers.authorization = 'Bearer ' + o.token;
  let payload;
  if (o.body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(o.body);
  }
  const response = await fetch(BASE + urlPath, { method, headers, body: payload });
  const ct = response.headers.get('content-type') || '';
  let body;
  if (ct.includes('application/json')) body = await response.json();
  else body = { bytes: (await response.arrayBuffer()).byteLength, type: ct };
  return { status: response.status, body };
}

function sessionFor(account, createIfMissing) {
  const row = db.prepare('SELECT token FROM sessions WHERE account=? AND revoked=0 AND expiresAt>? ORDER BY createdAt DESC LIMIT 1')
    .get(account, nowIso());
  if (row) return row.token;
  if (!createIfMissing) return null;
  const token = 'notify-verify-' + crypto.randomBytes(18).toString('base64url');
  db.prepare('INSERT INTO sessions (token,account,createdAt,expiresAt,revoked) VALUES (?,?,?,?,0)')
    .run(token, account, nowIso(), new Date(Date.now() + 3600 * 1000).toISOString());
  cleanup.push(() => db.prepare('DELETE FROM sessions WHERE token=?').run(token));
  return token;
}

/* 汇总逻辑的预期订单数：活跃状态且未成功发过 'supplier' 邮件的订单 */
function expectedDigestCount() {
  const active = ['supplier', 'preparing', 'delivering', 'delivered', 'partial'];
  const sent = new Set(db.prepare("SELECT DISTINCT orderId FROM mail_log WHERE event='supplier' AND status='ok'").all().map(r => r.orderId));
  return db.prepare('SELECT body FROM orders').all()
    .map(r => { try { return JSON.parse(r.body); } catch (e) { return {}; } })
    .filter(o => active.indexOf(o.status) >= 0 && !sent.has(o.id)).length;
}

async function main() {
  console.log('== AJLY notify.js 接口验证 ==');
  console.log('目标:', BASE, '| 数据目录:', DATA);

  const admin = sessionFor('LiuPeng', true);    // 系统管理员（central），无有效会话时建临时令牌
  const store = sessionFor('DuanBinqi', true);  // 门店角色，用于越权验证
  console.log('会话: 中台=%s 门店=%s', admin ? '有(必要时临时)' : '无', store ? '有(必要时临时)' : '无');

  /* ---- 供应商台账 / 邮件配置 ---- */
  const sup = await req('GET', '/api/suppliers', { token: admin });
  report('供应商台账 GET /api/suppliers', sup, 200);
  console.log('   台账条数:', sup.body.suppliers ? sup.body.suppliers.length : '?', '| 发信记录:', sup.body.logs ? sup.body.logs.length : '?');

  const cfg = await req('GET', '/api/mail/config', { token: admin });
  report('邮件配置 GET /api/mail/config', cfg, 200);
  const noSecret = cfg.status === 200 && !('secret' in cfg.body) && !('password' in cfg.body) && !('pass' in cfg.body);
  report('邮件配置不下发授权码', { status: noSecret ? 200 : 400, body: noSecret ? { configured: cfg.body.configured } : { error: '疑似泄露凭证字段' } }, 200,
    noSecret ? '仅回显打码账号与 configured' : undefined);
  console.log('   邮件是否已配置:', cfg.body.configured);

  /* ---- 参数校验 / 路由存在 ---- */
  const verify = await req('POST', '/api/mail/verify', { token: admin, body: {} });
  report('连接测试 POST /api/mail/verify（仅校验路由可达）',
    { status: [200, 400].indexOf(verify.status) >= 0 ? 200 : verify.status, body: {} }, 200,
    'status=' + verify.status + ' ' + JSON.stringify(verify.body).slice(0, 90));
  report('非法收件邮箱 POST /api/mail/send-test', await req('POST', '/api/mail/send-test', { token: admin, body: { to: 'bad' } }), 400);
  const resend = await req('POST', '/api/mail/resend', { token: admin, body: { orderId: '__不存在_' + crypto.randomBytes(3).toString('hex') } });
  report('重发通知 POST /api/mail/resend（订单不存在，验证 notify 模块已加载）', resend, 400, undefined, /订单不存在/);
  report('对账单邮件 POST /api/mail/recon（对账单不存在）', await req('POST', '/api/mail/recon', { token: admin, body: { reconId: '__不存在__' } }), 404, undefined, /找不到对账单/);

  /* ---- 权限隔离 ---- */
  report('门店不可查看邮件配置', await req('GET', '/api/mail/config', { token: store }), 403);
  report('门店不可重发通知', await req('POST', '/api/mail/resend', { token: store, body: { orderId: 'SQ-0001' } }), 403);
  report('门店不可触发汇总发信', await req('POST', '/api/mail/digest', { token: store, body: {} }), 403);

  /* ---- 核心：每日汇总新逻辑（不再受 24 小时窗口限制）----
   * 传一个极小的 windowHours=1：旧 notify.js 会把 24 小时前的活跃订单全部过滤掉，
   * 新 notify.js 忽略该参数、按「是否已发过邮件」判断，应捞出全部预期订单。
   */
  const expected = expectedDigestCount();
  const digest = await req('POST', '/api/mail/digest', { token: admin, body: { windowHours: 1 } });
  report('汇总发信 POST /api/mail/digest', digest, 200);
  const shapeOk = digest.status === 200 && digest.body.ok === true && typeof digest.body.orderCount === 'number' && Array.isArray(digest.body.results);
  report('汇总返回结构完整（ok/date/orderCount/results）', { status: shapeOk ? 200 : 400, body: shapeOk ? {} : { error: '结构异常' } }, 200,
    shapeOk ? 'ok=true, orderCount=' + digest.body.orderCount + ', results=' + digest.body.results.length : undefined);

  const newLogic = shapeOk && digest.body.orderCount === expected;
  report('新逻辑生效：1 小时窗口下仍捞出全部未发订单', { status: newLogic ? 200 : 400, body: newLogic ? {} : { error: 'orderCount=' + digest.body.orderCount + ' 预期 ' + expected } }, 200,
    '预期=' + expected + ' 实际=' + digest.body.orderCount);
  if (!newLogic) {
    console.log('   >>> 服务仍运行旧 notify.js（24 小时窗口未移除），需要真正重启服务进程后重跑本脚本');
  }
  const noRecipient = digest.body.results && digest.body.results.some(r => /未配置收件邮箱/.test(String(r.error || '')));
  if (digest.body.results && digest.body.results.length) {
    console.log('   汇总结果:', JSON.stringify(digest.body.results).slice(0, 260),
      noRecipient ? '（台账为空，未真实发信/未写 mail_log）' : '');
  }

  console.log('');
  console.log('== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ==');
  console.log(newLogic ? '结论: notify.js 新逻辑已在运行，接口鉴权与参数校验正常。' : '结论: 新逻辑未生效或服务异常，请检查上面的 FAIL 项。');
  if (fail) process.exitCode = 1;
}

main().catch(e => { console.error('验证脚本异常:', e.message); process.exitCode = 1; })
  .finally(() => { cleanup.slice().reverse().forEach(fn => { try { fn(); } catch (e) { /* 忽略 */ } }); db.close(); });
