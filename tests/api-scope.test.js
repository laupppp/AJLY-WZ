/* API 层权限隔离集成测试：真实 HTTP 请求，验证 /api/state 与 /api/action 不再下发全量数据 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ajly-api-scope-'));
process.env.AJLY_DATA = tmp;
process.env.AJLY_HOST = '127.0.0.1';
process.env.AJLY_PORT = '0'; // 系统分配空闲端口

const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');

function seedIdentity() {
  const accounts = {};
  const grants = [];
  function add(id, name, username, grant) {
    const salt = crypto.randomBytes(16).toString('hex');
    const pw = 'Test1234';
    accounts[id] = {
      id, name, username, wecom_userid: id, userid_verified: false,
      active: true, status: '在职', salt, password: pw, hash: hash(pw, salt),
      token: crypto.randomBytes(24).toString('hex'),
      zone: (id === 'SA' || id === 'SB') ? '战区一' : '' // 店长也带 zone，专门验证不越权
    };
    grants.push(Object.assign({
      id: 'G-' + id, account: id, value: [], zone: '', from: '', to: '',
      reason: '测试', active: true, createdAt: new Date().toISOString()
    }, grant));
  }
  add('C', '中台', 'central', { role: 'central', dimension: 'department', value: ['运营管理部'] });
  add('LiuPeng', '超管刘鹏', 'admin', { role: 'central', dimension: 'all', value: [] });
  add('SA', '店长甲', 'storea', { role: 'store', dimension: 'stores', value: ['门店A'] });
  add('SB', '店长乙', 'storeb', { role: 'store', dimension: 'stores', value: ['门店B'] });
  add('R', '战区负责人', 'region', { role: 'region', dimension: 'zone', value: [], zone: '战区一' });
  add('SUP1', '运营物资供应商', 'sup1', { role: 'supplier', dimension: 'contracts', value: ['HT-2026-001'] });
  add('SUP2', '印刷品供应商', 'sup2', { role: 'supplier', dimension: 'contracts', value: ['HT-2026-002'] });
  fs.writeFileSync(path.join(tmp, 'accounts.json'), JSON.stringify(accounts, null, 2), { mode: 0o600 });
  fs.writeFileSync(path.join(tmp, 'grants.json'), JSON.stringify(grants, null, 2), { mode: 0o600 });
  return accounts;
}

const ACCOUNTS = seedIdentity();
const app = require('../server/app'); // require 时按上面的 AJLY_DATA 建索引

function seedBusiness() {
  const db = new DatabaseSync(path.join(tmp, 'shared.sqlite'));
  const s = JSON.parse(db.prepare('SELECT body FROM shared_state WHERE id = 1').get().body);
  const orders = [
    { id: 'O1', store: '门店A', zone: '战区一', purchaseType: 'store',
      supplierRecords: { '运营物资供应商（演示）': { status: 'done' } },
      items: [{ id: 'I1', contractRef: 'HT-2026-001', supplier: '运营物资供应商（演示）' }] },
    { id: 'O2', store: '门店B', zone: '战区一', purchaseType: 'store',
      supplierRecords: { '广告印刷供应商（待确认）': { status: 'done' } },
      items: [{ id: 'I2', contractRef: 'HT-2026-002', supplier: '广告印刷供应商（待确认）' }] },
    { id: 'O3', store: '门店C', zone: '战区二', purchaseType: 'store',
      supplierRecords: { '运营物资供应商（演示）': { status: 'done' } },
      items: [{ id: 'I3', contractRef: 'HT-2026-001', supplier: '运营物资供应商（演示）' }] }
  ];
  const recons = [
    { id: 'DZ-001', supplier: '运营物资供应商（演示）', lines: [{ order: 'O1' }] },
    { id: 'DZ-002', supplier: '广告印刷供应商（待确认）', lines: [{ order: 'O2' }] }
  ];
  const insO = db.prepare('INSERT OR REPLACE INTO orders (id,rev,body) VALUES (?,1,?)');
  orders.forEach(function (o) { insO.run(o.id, JSON.stringify(o)); });
  const insR = db.prepare('INSERT OR REPLACE INTO recons (id,body) VALUES (?,?)');
  recons.forEach(function (r) { insR.run(r.id, JSON.stringify(r)); });
  delete s.orders; delete s.recons;
  const audits = [
    { orderId: 'O1', kind: 'approval' }, { orderId: 'O2', kind: 'approval' },
    { orderId: 'O3', kind: 'approval' }, { kind: 'budget', note: '调整总预算' }
  ];
  const stmt = db.prepare('INSERT INTO audit_log (orderId,kind,actor,body,at) VALUES (?,?,?,?,?)');
  audits.forEach(function (a, i) {
    stmt.run(String(a.orderId || ''), a.kind, '', JSON.stringify(a), '2026-01-01T00:00:0' + i + 'Z');
  });
  delete s.serverAudit;
  db.prepare('UPDATE shared_state SET body = ? WHERE id = 1').run(JSON.stringify(s));
  db.close();
  return s;
}
const SEEDED = seedBusiness();

let server, base;
test.before(async () => {
  server = await app.main();
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(() => {
  if (server) server.close();
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* Windows 文件占用可忽略 */ }
});

const sessionTokens = {};
async function login(id) {
  if (sessionTokens[id]) return sessionTokens[id];
  const r = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: ACCOUNTS[id].username, password: 'Test1234' })
  });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.ok(data.token && data.token !== ACCOUNTS[id].token, '登录应换发新会话令牌');
  sessionTokens[id] = data.token;
  return data.token;
}
async function getState(id) {
  const r = await fetch(base + '/api/state', {
    headers: { Authorization: 'Bearer ' + await login(id) }
  });
  assert.equal(r.status, 200);
  return (await r.json()).state;
}
const orderIds = (s) => s.orders.map((o) => o.id).sort();

test('未带令牌访问 /api/state 返回 401', async () => {
  const r = await fetch(base + '/api/state');
  assert.equal(r.status, 401);
});

test('超管拿到全量，店长/战区/供应商拿到的订单各不相同', async () => {
  const central = await getState('LiuPeng');
  const sa = await getState('SA');
  const sb = await getState('SB');
  const region = await getState('R');
  const sup1 = await getState('SUP1');
  const sup2 = await getState('SUP2');

  assert.deepEqual(orderIds(central), ['O1', 'O2', 'O3']);
  assert.deepEqual(orderIds(sa), ['O1']);
  assert.deepEqual(orderIds(sb), ['O2']);
  assert.deepEqual(orderIds(region), ['O1', 'O2']);
  assert.deepEqual(orderIds(sup1), ['O1', 'O3']);
  assert.deepEqual(orderIds(sup2), ['O2']);

  // 关键回归：不能再出现"三个角色返回内容 MD5 一样"
  const digest = (s) => crypto.createHash('md5').update(JSON.stringify(s)).digest('hex');
  assert.notEqual(digest(sa), digest(sb));
  assert.notEqual(digest(sa), digest(central));
  assert.notEqual(digest(sup1), digest(central));
});

test('普通中台 API 层看不到与自己无关的订单', async () => {
  const st = await getState('C');
  const admin = await getState('LiuPeng');
  // 测试种子里 C 既没提交也没待审、没有审批记录，应看不到任何门店订单
  assert.deepEqual(orderIds(st), []);
  assert.ok(orderIds(admin).length > 0, '超管仍应看到全量');
});

test('对账单和审计按身份下发', async () => {
  assert.equal((await getState('LiuPeng')).recons.length, 2);
  assert.equal((await getState('LiuPeng')).serverAudit.length, 4);
  assert.equal((await getState('SA')).recons.length, 0);
  assert.deepEqual((await getState('SA')).serverAudit.map((a) => a.orderId), ['O1']);
  assert.deepEqual((await getState('SUP1')).recons.map((r) => r.id), ['DZ-001']);
  assert.deepEqual((await getState('SUP1')).serverAudit.map((a) => a.orderId).sort(), ['O1', 'O3']);
  assert.deepEqual((await getState('SUP2')).recons.map((r) => r.id), ['DZ-002']);
});

test('订单带独立版本号，且全局 revision 落后不再直接拒绝', async () => {
  const st = await getState('LiuPeng');
  assert.equal(st.orders[0]._rev, 1);
  const r = await fetch(base + '/api/action', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await login('C'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: 99999, orderRevs: {}, calls: [] })
  });
  assert.equal(r.status, 200);
  const payload = await r.json();
  assert.equal(payload.error, undefined, '不应再因全局 revision 不一致而拒绝');
});

test('/api/action 返回的业务状态同样经过裁剪', async () => {
  const r = await fetch(base + '/api/action', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await login('SA'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision: SEEDED.revision, calls: [] })
  });
  assert.equal(r.status, 200);
  const payload = await r.json();
  assert.equal(payload.error, undefined);
  assert.deepEqual(orderIds(payload.state), ['O1']);
  assert.equal(payload.state.recons.length, 0);
});

test('非中台角色调用 POST /api/mail/config 返回 403', async () => {
  const r = await fetch(base + '/api/mail/config', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await login('SA'), 'Content-Type': 'application/json' },
    body: JSON.stringify({ user: 'evil@example.com' })
  });
  assert.equal(r.status, 403);
});
