/* 会话令牌：登录换发、退出服务端失效、静态令牌作废 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ajly-session-'));
process.env.AJLY_DATA = tmp;
process.env.AJLY_HOST = '127.0.0.1';
process.env.AJLY_PORT = '0';

const salt = crypto.randomBytes(16).toString('hex');
const pw = 'Test1234';
const staticToken = crypto.randomBytes(24).toString('hex');
const account = {
  id: 'U1', name: '测试用户', username: 'tester', wecom_userid: 'U1',
  active: true, status: '在职', salt, password: pw,
  hash: crypto.scryptSync(pw, salt, 32).toString('hex'), token: staticToken
};
fs.writeFileSync(path.join(tmp, 'accounts.json'), JSON.stringify({ U1: account }, null, 2), { mode: 0o600 });
fs.writeFileSync(path.join(tmp, 'grants.json'), JSON.stringify([{
  id: 'G1', account: 'U1', role: 'central', dimension: 'department', value: ['运营管理部'],
  zone: '', from: '', to: '', reason: '测试', active: true, createdAt: new Date().toISOString()
}], null, 2), { mode: 0o600 });

const app = require('../server/app');
let server, base;
test.before(async () => {
  server = await app.main();
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => {
  if (server) server.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* Windows 文件占用可忽略 */ }
});

async function login() {
  const r = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'tester', password: pw })
  });
  assert.equal(r.status, 200);
  return (await r.json()).token;
}
function auth(token) { return { Authorization: 'Bearer ' + token }; }

test('登录换发新令牌，而不是复用 accounts.json 里的静态令牌', async () => {
  const t1 = await login();
  const t2 = await login();
  assert.ok(t1 && t2);
  assert.notEqual(t1, staticToken);
  assert.notEqual(t2, staticToken);
  assert.notEqual(t1, t2, '每次登录都应换发新令牌');
});

test('静态令牌不再能访问接口', async () => {
  const r = await fetch(base + '/api/account', { headers: auth(staticToken) });
  assert.equal(r.status, 401);
});

test('退出登录后服务端立即撤销令牌', async () => {
  const token = await login();
  assert.equal((await fetch(base + '/api/account', { headers: auth(token) })).status, 200);

  const out = await fetch(base + '/api/logout', { method: 'POST', headers: auth(token) });
  assert.equal(out.status, 200);
  assert.deepEqual(await out.json(), { ok: true });

  const after = await fetch(base + '/api/account', { headers: auth(token) });
  assert.equal(after.status, 401, '退出后旧令牌必须失效');
});

test('退出一个令牌不影响同一账号的另一个会话', async () => {
  const a = await login();
  const b = await login();
  await fetch(base + '/api/logout', { method: 'POST', headers: auth(a) });
  assert.equal((await fetch(base + '/api/account', { headers: auth(a) })).status, 401);
  assert.equal((await fetch(base + '/api/account', { headers: auth(b) })).status, 200);
});

test('错误密码不换发令牌', async () => {
  const r = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'tester', password: 'WrongPass' })
  });
  assert.equal(r.status, 401);
});
