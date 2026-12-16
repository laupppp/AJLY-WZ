const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wecom = require('../server/wecom');
const identity = require('../server/identity');

function tempData() { return fs.mkdtempSync(path.join(os.tmpdir(), 'ajly-wecom-')); }

function cfg(DATA, extra) {
  return wecom.saveAppConfig(DATA, Object.assign({
    corpId: 'ww-test',
    agentId: 1000002,
    secret: 'secret-test',
    baseUrl: 'http://192.168.1.10:8787',
    enabled: true
  }, extra || {}));
}

/* 假 fetch：gettoken 固定返回 token；message/send 按脚本逐步返回，记录每次发送请求 */
function stubFetch(script) {
  const calls = [];
  let sendIndex = 0;
  const orig = global.fetch;
  global.fetch = async function (url, opts) {
    if (String(url).indexOf('/gettoken') >= 0) {
      return { ok: true, status: 200, json: async function () { return { errcode: 0, access_token: 'fake-token', expires_in: 7200 }; } };
    }
    const step = script[Math.min(sendIndex, script.length - 1)];
    sendIndex += 1;
    calls.push({ url: url, body: JSON.parse(opts.body) });
    if (step.throw) throw new Error(step.throw);
    return { ok: true, status: step.status || 200, json: async function () { return step.body; } };
  };
  return { calls: calls, restore: function () { global.fetch = orig; } };
}

test('1. 企微配置保存：Secret 掩码不覆盖真实值', () => {
  const DATA = tempData();
  cfg(DATA, { secret: 'real-secret' });
  const saved = wecom.saveAppConfig(DATA, { secret: '******', enabled: false });
  assert.equal(saved.secret, 'real-secret');
  assert.equal(saved.enabled, false);
  assert.equal(saved.corpId, 'ww-test');
});

test('2. 未启用时跳过并写日志', async () => {
  const DATA = tempData();
  wecom.saveAppConfig(DATA, { enabled: false });
  const r = await wecom.sendAppMessage(DATA, ['U1'], '标题', '描述', '/home', { source: 'test' });
  assert.equal(r.skipped, true);
  const logs = wecom.readLog(DATA, 10);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].ok, false);
  assert.equal(logs[0].skipped, true);
  assert.match(logs[0].reason, /未启用/);
});

test('3. 发送成功：写成功日志，含接收人/标题/来源', async () => {
  const DATA = tempData();
  cfg(DATA);
  const f = stubFetch([
    { status: 200, body: { errcode: 0, errmsg: 'ok' } }
  ]);
  try {
    const r = await wecom.sendAppMessage(DATA, ['U1', 'U2'], '新订单待审批 · PO-1', '测试店 · ¥100', '/approvals', { source: 'auto' });
    assert.equal(r.errcode, 0);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].body.touser, 'U1|U2');
    assert.match(f.calls[0].body.textcard.url, /#\/approvals$/);
    const logs = wecom.readLog(DATA, 10);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].ok, true);
    assert.equal(logs[0].source, 'auto');
    assert.deepEqual(logs[0].users, ['U1', 'U2']);
    assert.equal(logs[0].attempt, 1);
  } finally { f.restore(); }
});

test('4. 系统繁忙错误码自动重试，第二次成功后只记一条成功日志', async () => {
  const DATA = tempData();
  cfg(DATA);
  const f = stubFetch([
    { status: 200, body: { errcode: 45009, errmsg: 'api freq out of limit' } },
    { status: 200, body: { errcode: 0, errmsg: 'ok' } }
  ]);
  try {
    const r = await wecom.sendAppMessage(DATA, ['U1'], '标题', '描述', '/home', { source: 'auto' });
    assert.equal(r.errcode, 0);
    assert.equal(f.calls.length, 2);
    const logs = wecom.readLog(DATA, 10);
    assert.equal(logs.length, 1, '成功与最终成功只记一条');
    assert.equal(logs[0].ok, true);
    assert.equal(logs[0].attempt, 2);
  } finally { f.restore(); }
});

test('5. 业务错误（userid 不存在）不重试，直接记失败日志', async () => {
  const DATA = tempData();
  cfg(DATA);
  const f = stubFetch([
    { status: 200, body: { errcode: 60020, errmsg: 'invalid userid' } }
  ]);
  try {
    const r = await wecom.sendAppMessage(DATA, ['BAD'], '标题', '描述', '/home', { source: 'test' });
    assert.equal(r.ok, false);
    assert.equal(r.errcode, 60020);
    assert.equal(f.calls.length, 1, '业务错误不重试');
    const logs = wecom.readLog(DATA, 10);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].ok, false);
    assert.match(logs[0].reason, /invalid userid/);
  } finally { f.restore(); }
});

test('6. 网络异常重试后仍失败，记录失败日志且不抛错', async () => {
  const DATA = tempData();
  cfg(DATA);
  const f = stubFetch([{ throw: 'ECONNRESET' }]);
  try {
    const r = await wecom.sendAppMessage(DATA, ['U1'], '标题', '描述', '/home', { source: 'auto' });
    assert.equal(r.ok, false);
    assert.equal(r.errcode, 'network');
    assert.equal(f.calls.length, 3, '首次 + 2 次重试');
    const logs = wecom.readLog(DATA, 10);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].ok, false);
    assert.equal(logs[0].attempt, 3);
  } finally { f.restore(); }
});

test('7. 日志按时间倒序读取且限制条数', () => {
  const DATA = tempData();
  for (let i = 0; i < 5; i++) {
    wecom.appendLog(DATA, { ok: true, title: '第' + i + '条', users: ['U1'], source: 'auto' });
  }
  const logs = wecom.readLog(DATA, 3);
  assert.equal(logs.length, 3);
  assert.equal(logs[0].title, '第4条', '最新在前');
  assert.equal(logs[2].title, '第2条');
  assert.ok(fs.existsSync(wecom.logPath(DATA)));
});

/* 自动推送按账户 ID 找企微 userid：必须用 BY_ID，不能用 ACTORS（其 key 是 "Bearer <token>"）。
 * 这条锁定 app.js 中 wecomUserOf / msg-test 修复所依赖的映射契约，避免回归。 */
test('8. 按账户 ID 取企微 userid：BY_ID 可取，ACTORS 按 ID 取不到', () => {
  const DATA = tempData();
  const acc = {
    XieWenTao: {
      id: 'XieWenTao', name: '谢文涛', wecom_userid: 'XieWenTao',
      userid_verified: true, username: 'xiewentao', active: true, status: '在职'
    }
  };
  const grants = [{
    id: 'G-test', account: 'XieWenTao', role: 'central', dimension: 'all',
    value: [], zone: '', from: '', to: '', reason: '本职', active: true, createdAt: new Date().toISOString()
  }];
  fs.writeFileSync(path.join(DATA, 'accounts.json'), JSON.stringify(acc));
  fs.writeFileSync(path.join(DATA, 'grants.json'), JSON.stringify(grants));
  const IDX = identity.buildIndex(DATA, { contractSupplier: {} });

  // BY_ID 以账户 ID 为 key，profile 带 wecom_userid
  const byIdProfile = IDX.BY_ID.get('XieWenTao');
  assert.ok(byIdProfile, 'BY_ID 按账户 ID 可取到 profile');
  assert.equal(byIdProfile.wecom_userid, 'XieWenTao');

  // ACTORS 以 "Bearer <token>" 为 key，按账户 ID 取不到（这正是原 bug 的根因）
  assert.equal(IDX.ACTORS.get('XieWenTao'), undefined, 'ACTORS 按账户 ID 取不到');
  const firstKey = IDX.ACTORS.keys().next().value;
  assert.ok(String(firstKey).indexOf('Bearer ') === 0, 'ACTORS 的 key 是 Bearer token');
  assert.equal(IDX.ACTORS.get(firstKey).wecom_userid, 'XieWenTao');
});

test('9. safeNextHash：只放行站内 hash 路径，拦截开放重定向', () => {
  assert.equal(wecom.safeNextHash('/approvals'), '/approvals');
  assert.equal(wecom.safeNextHash('/order/SQ-0011'), '/order/SQ-0011');
  assert.equal(wecom.safeNextHash('#/approvals'), '/approvals', '去掉前导 #');
  assert.equal(wecom.safeNextHash('/console?tab=rules'.split('?')[0]), '/console');
  // 危险输入一律拒绝，防止登录后被跳转到外部站点
  const bad = ['', '   ', 'approvals', '//evil.com', 'https://evil.com', 'http://x',
    'javascript:alert(1)', '/approvals?x=1', '/a#b', '/a b', '/a\\b', '/ a'];
  bad.forEach(function (v) {
    assert.equal(wecom.safeNextHash(v), '', '应拒绝：' + JSON.stringify(v));
  });
});

test('10. next/state Cookie 写入与清除：同域 SameSite=Lax，可被顶层导航带回', () => {
  const set = wecom.nextCookie('/approvals');
  assert.ok(set.indexOf('ajly_wecom_next=') === 0);
  assert.ok(set.indexOf('SameSite=Lax') >= 0, '顶层跨站导航需 Lax');
  assert.ok(set.indexOf('Secure') < 0, 'next 非敏感，HTTP 内网也可用');
  assert.ok(decodeURIComponent(set.match(/ajly_wecom_next=([^;]+)/)[1]) === '/approvals');
  assert.ok(wecom.clearNextCookie().indexOf('Max-Age=0') >= 0);
  // state 仍保持 __Host- + Secure（正式域名 HTTPS 下生效）
  const sc = wecom.stateCookie('abc123456789');
  assert.ok(sc.indexOf(wecom.STATE_COOKIE) >= 0);
  assert.ok(sc.indexOf('Secure') >= 0);
});
