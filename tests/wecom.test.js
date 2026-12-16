const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const wecom = require('../server/wecom');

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
