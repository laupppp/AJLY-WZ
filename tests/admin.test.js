/* 账号日常维护接口：仅管理员可用、三种操作、即时生效、代管不受影响 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ajly-admin-'));
process.env.AJLY_DATA = tmp;
process.env.AJLY_HOST = '127.0.0.1';
process.env.AJLY_PORT = '0';
process.env.AJLY_ACCOUNT_ADMIN = 'LiuPeng';

function mkAccount(name, username) {
  const salt = crypto.randomBytes(16).toString('hex');
  const pw = 'Test1234';
  return {
    id: name, name: name, username: username, wecom_userid: '', userid_verified: false,
    active: true, status: '在职', salt, hash: crypto.scryptSync(pw, salt, 32).toString('hex'),
    wecom_department: []
  };
}
fs.writeFileSync(path.join(tmp, 'accounts.json'), JSON.stringify({
  LiuPeng: mkAccount('LiuPeng', 'liupeng'),
  StoreA: mkAccount('StoreA', 'storea')
}, null, 2), { mode: 0o600 });
fs.writeFileSync(path.join(tmp, 'grants.json'), JSON.stringify([
  { id: 'G1', account: 'LiuPeng', role: 'central', dimension: 'all', value: [], zone: '', reason: '本职', active: true },
  { id: 'G2', account: 'StoreA', role: 'store', dimension: 'stores', value: ['甲店', '乙店'], zone: '第一战区', reason: '本职', active: true },
  { id: 'G3', account: 'StoreA', role: 'store', dimension: 'stores', value: ['丙店'], zone: '第一战区', from: '2026-01-01', to: '2026-12-31', reason: '代管', active: true }
], null, 2), { mode: 0o600 });

const app = require('../server/app');
let server, base;
test.before(async () => {
  server = await app.main();
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => {
  if (server) server.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
});

async function login(username) {
  const r = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: 'Test1234' })
  });
  const d = await r.json();
  assert.equal(r.status, 200, JSON.stringify(d));
  return d.token;
}
async function adminReq(token, body) {
  const r = await fetch(base + '/api/admin/account', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body)
  });
  return { status: r.status, data: await r.json() };
}

test('非管理员访问账号清单返回 403', async () => {
  const t = await login('storea');
  const r = await fetch(base + '/api/admin/accounts', { headers: { Authorization: 'Bearer ' + t } });
  assert.equal(r.status, 403);
});

test('管理员可查看账号清单且不含密码散列', async () => {
  const t = await login('liupeng');
  const r = await fetch(base + '/api/admin/accounts', { headers: { Authorization: 'Bearer ' + t } });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.admin, 'LiuPeng');
  assert.ok(d.accounts.length === 2);
  assert.ok(!JSON.stringify(d).includes('hash'));
});

test('非管理员改权限返回 403', async () => {
  const t = await login('storea');
  const r = await adminReq(t, { op: 'active', id: 'StoreA', value: false });
  assert.equal(r.status, 403);
});

test('管理员改门店范围：本职授权被替换、代管授权保留', async () => {
  const t = await login('liupeng');
  const r = await adminReq(t, { op: 'stores', id: 'StoreA', value: ['甲店', '丁店'] });
  assert.equal(r.status, 200);
  assert.equal(r.data.after.stores.length, 2);
  const grants = JSON.parse(fs.readFileSync(path.join(tmp, 'grants.json'), 'utf8'));
  const own = grants.find(g => g.id === 'G2');
  const proxy = grants.find(g => g.id === 'G3');
  assert.deepEqual(own.value, ['甲店', '丁店']);
  assert.deepEqual(proxy.value, ['丙店']);
  assert.equal(proxy.active, true);
});

test('改完即时生效：重新登录拿到新门店范围', async () => {
  await login('liupeng');
  const t = await login('storea');
  const r = await fetch(base + '/api/account', { headers: { Authorization: 'Bearer ' + t } });
  const d = await r.json();
  assert.deepEqual(d.profile.stores.sort(), ['丙店', '甲店', '丁店'].sort());
});

test('启停账号：停用后不能再登录，启用后恢复', async () => {
  const t = await login('liupeng');
  let r = await adminReq(t, { op: 'active', id: 'StoreA', value: false });
  assert.equal(r.status, 200);
  const bad = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'storea', password: 'Test1234' })
  });
  assert.equal(bad.status, 403);
  r = await adminReq(t, { op: 'active', id: 'StoreA', value: true });
  assert.equal(r.status, 200);
  await login('storea');
});

test('绑定企微 userid 即时生效', async () => {
  const t = await login('liupeng');
  const r = await adminReq(t, { op: 'wecom', id: 'StoreA', value: 'StoreAWecom' });
  assert.equal(r.status, 200);
  const acc = JSON.parse(fs.readFileSync(path.join(tmp, 'accounts.json'), 'utf8'));
  assert.equal(acc.StoreA.wecom_userid, 'StoreAWecom');
  assert.equal(acc.StoreA.userid_verified, true);
  const bad = await adminReq(t, { op: 'wecom', id: 'StoreA', value: 'bad userid!' });
  assert.equal(bad.status, 400);
});

test('不能维护管理员自己的账号', async () => {
  const t = await login('liupeng');
  const r = await adminReq(t, { op: 'active', id: 'LiuPeng', value: false });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /系统管理员自己/);
});

test('管理员可在网页端新建账号、调整角色并重置密码（审计日志不留明文密码）', async () => {
  const t = await login('liupeng');
  const cr = await adminReq(t, {
    op: 'create', id: 'NewStoreB', name: '新店长B', role: 'store',
    zone: '第一战区', stores: ['萃云阁店']
  });
  assert.equal(cr.status, 200);
  assert.ok(cr.data.initialPassword && cr.data.initialPassword.length === 8);

  // 用生成的初始密码可登录
  const loginRes = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'newstoreb', password: cr.data.initialPassword })
  });
  assert.equal(loginRes.status, 200);

  // 调整角色为战区负责人
  const rr = await adminReq(t, { op: 'role', id: 'NewStoreB', role: 'region', zone: '第一战区', name: '新战区长B' });
  assert.equal(rr.status, 200);

  // 重置密码
  const pr = await adminReq(t, { op: 'resetPassword', id: 'NewStoreB', password: 'NewPass99' });
  assert.equal(pr.status, 200);
  assert.equal(pr.data.newPassword, 'NewPass99');
  const loginNew = await fetch(base + '/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'newstoreb', password: 'NewPass99' })
  });
  assert.equal(loginNew.status, 200);

  // 审计日志绝不包含明文密码
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(tmp, 'shared.sqlite'), { readOnly: true });
  const rows = db.prepare("SELECT * FROM audit_log WHERE kind='admin.account'").all();
  assert.ok(rows.length >= 7);
  assert.ok(rows.every(r => r.actor === 'LiuPeng'));
  assert.ok(rows.every(r => String(r.body).indexOf('NewPass99') < 0 && String(r.body).indexOf(cr.data.initialPassword) < 0));
  db.close();
});

test('每次变更写入审计日志', async () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(path.join(tmp, 'shared.sqlite'), { readOnly: true });
  const rows = db.prepare("SELECT * FROM audit_log WHERE kind='admin.account'").all();
  assert.ok(rows.length >= 4);
  assert.ok(rows.every(r => r.actor === 'LiuPeng'));
  db.close();
});
