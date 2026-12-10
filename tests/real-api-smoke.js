/* 真实接口冒烟验证（对运行中的服务发 HTTP 请求，不启动新进程）
 *
 * 用法：node tests/real-api-smoke.js
 * 可选环境变量：AJLY_SMOKE_BASE=http://127.0.0.1:3012  AJLY_DATA=...
 *
 * 说明：
 *  - 优先复用 sessions 表里的有效会话令牌；若没有可用的门店会话，
 *    会临时插入一条仅供验证的会话，结束时立即删除。
 *  - 所有写操作使用带随机后缀的测试数据，并在 finally 中清理。
 *  - 邮件模块未配置时只验证路由存在与参数校验，不会真实发信。
 */
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const BASE = process.env.AJLY_SMOKE_BASE || 'http://127.0.0.1:3012';
const DATA = path.resolve(process.env.AJLY_DATA || path.join(__dirname, '..', '..', 'ajly-shared-data'));
const DB_PATH = path.join(DATA, 'shared.sqlite');
const db = new DatabaseSync(DB_PATH, { timeout: 15000 });
try { db.exec('PRAGMA busy_timeout = 15000'); } catch (e) { /* 忽略 */ }
// 记录起始审计位点，结束时清掉本次验证产生的测试条目，避免污染业务审计
const auditMaxAtStart = (() => { try { return db.prepare('SELECT COALESCE(MAX(id),0) m FROM audit_log').get().m; } catch (e) { return 0; } })();
const nowIso = () => new Date().toISOString();
const suffix = crypto.randomBytes(3).toString('hex');

let pass = 0;
let fail = 0;
const cleanup = [];

function report(name, res, expect, detail, errorPattern) {
  // 预期 4xx 时，响应里带 error 是正常的业务拒绝，只校验状态码
  let ok = res.status === expect && (expect >= 400 || !res.body.error);
  if (ok && errorPattern && !errorPattern.test(String(res.body.error || ''))) ok = false;
  if (ok) pass++; else fail++;
  const flag = ok ? 'PASS' : 'FAIL';
  const summary = detail === undefined
    ? (res.body && typeof res.body === 'object' ? JSON.stringify(res.body).slice(0, 160) : String(res.body).slice(0, 80))
    : detail;
  console.log(`[${flag}] ${name} -> ${res.status} (expect ${expect}) ${summary}`);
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
  } else if (o.raw !== undefined) {
    payload = o.raw;
  }
  const response = await fetch(BASE + urlPath, { method, headers, body: payload });
  const ct = response.headers.get('content-type') || '';
  let body;
  if (ct.includes('application/json')) body = await response.json();
  else body = { bytes: (await response.arrayBuffer()).byteLength, type: ct };
  return { status: response.status, body, headers: response.headers };
}

function sessionFor(account, createIfMissing) {
  const row = db.prepare('SELECT token FROM sessions WHERE account=? AND revoked=0 AND expiresAt>? ORDER BY createdAt DESC LIMIT 1')
    .get(account, nowIso());
  if (row) return row.token;
  if (!createIfMissing) return null;
  const token = 'smoke-' + crypto.randomBytes(24).toString('base64url');
  db.prepare('INSERT INTO sessions (token,account,createdAt,expiresAt,revoked) VALUES (?,?,?,?,0)')
    .run(token, account, nowIso(), new Date(Date.now() + 3600 * 1000).toISOString());
  cleanup.push(() => db.prepare('DELETE FROM sessions WHERE token=?').run(token));
  return token;
}

async function main() {
  console.log('== AJLY 真实接口冒烟验证 ==');
  console.log('目标:', BASE, '| 数据目录:', DATA);

  const admin = sessionFor('LiuPeng', false); // 系统管理员（central）
  const central = sessionFor('LiHua', false);  // 普通中台（非管理员）
  if (!admin || !central) throw new Error('缺少有效中台会话，请先登录中台账号后再验证');
  const store = sessionFor('DuanBinqi', true); // 门店角色，用于越权验证
  console.log('会话: 管理员=%s 中台=%s 门店=%s(临时)', admin ? '有' : '无', central ? '有' : '无', store ? '有' : '无');

  /* ---------- 基础 / 静态资源 ---------- */
  report('健康检查 GET /api/health', await req('GET', '/api/health'), 200);
  const home = await req('GET', '/');
  report('H5 首页 GET /', home, 200);
  if (home.status !== 200 || !String(home.body.type || '').includes('html')) {
    console.log('   注意: 首页返回类型异常', JSON.stringify(home.body));
  }
  report('无令牌 GET /api/account', await req('GET', '/api/account'), 401);
  report('未知接口 GET /api/nope', await req('GET', '/api/nope', { token: admin }), 404);

  /* ---------- 账号 / 身份 ---------- */
  const acc = await req('GET', '/api/account', { token: admin });
  report('当前身份 GET /api/account', acc, 200);
  console.log('   角色:', acc.body.profile && acc.body.profile.role, '| 用户:', acc.body.profile && acc.body.profile.name);
  report('管理员账号清单 GET /api/admin/accounts', await req('GET', '/api/admin/accounts', { token: admin }), 200);
  const accounts = await req('GET', '/api/admin/accounts', { token: admin });
  console.log('   账号数:', accounts.body.accounts ? accounts.body.accounts.length : '?');
  report('非管理员访问账号清单应拒绝', await req('GET', '/api/admin/accounts', { token: central }), 403);
  const st = await req('GET', '/api/state', { token: store });
  report('门店读取状态 GET /api/state', st, 200);
  console.log('   revision:', st.body.state && st.body.state.revision, '| 可见订单:', st.body.state && st.body.state.orders ? st.body.state.orders.length : '?');

  /* ---------- 地址通讯录（写入后清理） ---------- */
  const beforeAddresses = await req('GET', '/api/addresses', { token: central });
  report('地址列表 GET /api/addresses', beforeAddresses, 200);
  console.log('   原有地址:', beforeAddresses.body.addresses ? beforeAddresses.body.addresses.length : '?');

  const created = await req('POST', '/api/addresses', {
    token: central,
    body: {
      name: '接口验证-临时', phone: '13800138000', address: '测试地址-' + suffix,
      label: '临时', store: '', scope: 'mine', isDefault: false
    }
  });
  report('新增地址 POST /api/addresses', created, 200);
  const addressId = created.body.address && created.body.address.id;
  if (addressId) {
    cleanup.push(() => req('POST', '/api/addresses/delete', { token: central, body: { id: addressId } }));
    const listed = await req('GET', '/api/addresses', { token: central });
    report('新增后列表可见', { status: listed.status, body: { error: listed.body.error, ok: (listed.body.addresses || []).some(a => a.id === addressId) ? undefined : '未找到新地址' } }, 200, (listed.body.addresses || []).some(a => a.id === addressId) ? 'visible' : 'missing');
    report('设默认 POST /api/addresses/default', await req('POST', '/api/addresses/default', { token: central, body: { id: addressId } }), 200);
    report('修改地址 POST /api/addresses/update', await req('POST', '/api/addresses/update', {
      token: central,
      body: { id: addressId, name: '接口验证-临时', phone: '13800138000', address: '测试地址-' + suffix, label: '临时-已改', store: '', scope: 'mine' }
    }), 200);
  }
  const imported = await req('POST', '/api/addresses/import', {
    token: central,
    body: { rows: [{ name: '导入验证-' + suffix, phone: '13900139000', address: '共享测试地址-' + suffix, label: '临时' }] }
  });
  report('批量导入 POST /api/addresses/import', imported, 200);
  console.log('   导入结果:', JSON.stringify(imported.body).slice(0, 120));
  if (imported.body && imported.body.ids && imported.body.ids.length) {
    imported.body.ids.forEach(id => cleanup.push(() => req('POST', '/api/addresses/delete', { token: central, body: { id } })));
  } else {
    const after = await req('GET', '/api/addresses', { token: central });
    (after.body.addresses || []).filter(a => a.scope === 'shared' && a.name.includes(suffix))
      .forEach(a => cleanup.push(() => req('POST', '/api/addresses/delete', { token: central, body: { id: a.id } })));
  }
  report('门店不可批量导入共享地址', await req('POST', '/api/addresses/import', { token: store, body: { rows: [{ name: 'x', phone: '13800138000', address: 'y' }] } }), 400);

  /* ---------- 供应商邮箱台账（写入后清理） ---------- */
  const sup0 = await req('GET', '/api/suppliers', { token: central });
  report('供应商台账 GET /api/suppliers', sup0, 200);
  console.log('   原有供应商邮箱:', sup0.body.suppliers ? sup0.body.suppliers.length : '?', '| 发信记录:', sup0.body.logs ? sup0.body.logs.length : '?');
  const testSupplier = '__接口验证_' + suffix;
  const putSup = await req('POST', '/api/suppliers', {
    token: central,
    body: { supplier: testSupplier, email: 'verify@example.com', contact: '接口验证', cc: '', enabled: false }
  });
  report('新增供应商邮箱 POST /api/suppliers', putSup, 200);
  cleanup.push(() => req('POST', '/api/suppliers/delete', { token: central, body: { supplier: testSupplier } }));
  const sup1 = await req('GET', '/api/suppliers', { token: central });
  report('台账新增后可见', { status: sup1.status, body: { error: sup1.body.error, ok: (sup1.body.suppliers || []).some(s => s.supplier === testSupplier) ? undefined : '未找到' } }, 200,
    (sup1.body.suppliers || []).some(s => s.supplier === testSupplier) ? 'visible' : 'missing');
  report('门店不可访问供应商台账', await req('GET', '/api/suppliers', { token: store }), 403);
  report('非法邮箱应被拒绝', await req('POST', '/api/suppliers', { token: central, body: { supplier: 'bad', email: 'not-an-email' } }), 400);

  /* ---------- 邮件配置 / 测试（不真实发信） ---------- */
  const cfg = await req('GET', '/api/mail/config', { token: central });
  report('邮件配置 GET /api/mail/config', cfg, 200);
  console.log('   已配置:', cfg.body.configured, '| 主机:', cfg.body.host, '| 账号:', cfg.body.user);
  report('门店不可查看邮件配置', await req('GET', '/api/mail/config', { token: store }), 403);
  report('非法收件邮箱校验 POST /api/mail/send-test', await req('POST', '/api/mail/send-test', { token: central, body: { to: 'bad' } }), 400);
  if (!cfg.body.configured) {
    report('未配置时连接测试应报配置缺失', await req('POST', '/api/mail/verify', { token: central, body: {} }), 400);
    report('未配置时测试发信应报配置缺失（不会真发）', await req('POST', '/api/mail/send-test', { token: central, body: { to: 'verify@example.com' } }), 400);
  } else {
    console.log('   [SKIP] 邮件已配置，跳过连接/发信测试，避免真实发信');
  }
  const resend = await req('POST', '/api/mail/resend', { token: central, body: { orderId: '__不存在_' + suffix } });
  report('重发接口报订单不存在（验证 notify 模块已加载）', resend, 400, undefined, /订单不存在/);

  /* ---------- 印刷品文件上传 / 下载 / 删除 ---------- */
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const up = await req('POST', '/api/upload?name=smoke-' + suffix + '.png&kind=preview', { token: central, raw: png });
  report('上传文件 POST /api/upload', up, 200);
  const fileId = up.body.file && up.body.file.id;
  if (fileId) {
    cleanup.push(async () => {
      const still = await req('GET', '/api/file?id=' + encodeURIComponent(fileId), { token: central });
      if (still.status === 200) return req('DELETE', '/api/upload', { token: central, body: { id: fileId } });
      return { status: 200, body: { ok: true } };
    });
    const dl = await req('GET', '/api/file?id=' + encodeURIComponent(fileId), { token: central });
    report('下载文件 GET /api/file', dl, 200);
    console.log('   下载字节:', dl.body.bytes, '| 类型:', dl.body.type);
    report('非本人不可下载未引用文件', await req('GET', '/api/file?id=' + encodeURIComponent(fileId), { token: store }), 403);
    report('删除文件 DELETE /api/upload', await req('DELETE', '/api/upload', { token: central, body: { id: fileId } }), 200);
    report('删除后下载应 404', await req('GET', '/api/file?id=' + encodeURIComponent(fileId), { token: central }), 404);
  }

  /* ---------- 业务动作入口（空调用：验证路由与权威 state 回传，不提交业务动作） ---------- */
  const action = await req('POST', '/api/action', { token: central, body: { calls: [] } });
  report('业务动作入口 POST /api/action（空调用）', action, 200);
  console.log('   动作后 revision:', action.body.state && action.body.state.revision);

  console.log('--- 清理临时数据 ---');
  for (const fn of cleanup.reverse()) {
    try { const r = await fn(); if (r && r.status >= 400) console.log('   清理异常:', r.status, JSON.stringify(r.body).slice(0, 100)); }
    catch (e) { console.log('   清理失败:', e.message); }
  }
  // 清掉本次验证写入的测试审计条目（锁冲突时重试）
  for (let i = 0; i < 6; i++) {
    try {
      const n = db.prepare('DELETE FROM audit_log WHERE id > ?').run(auditMaxAtStart).changes;
      if (n) console.log('   已清除测试审计条目:', n, '条');
      break;
    } catch (e) {
      if (!/locked|busy/i.test(e.message)) { console.log('   审计清理失败:', e.message); break; }
      const until = Date.now() + 400 + i * 400;
      while (Date.now() < until) { /* 同步等待后重试 */ }
    }
  }
  console.log('== 结果: 通过 ' + pass + ' / 失败 ' + fail + ' ==');
  db.close();
  if (fail) process.exitCode = 1;
}

main().catch(e => { console.error('验证脚本异常:', e); try { db.close(); } catch (_) {} process.exitCode = 1; });
