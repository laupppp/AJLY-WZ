/* 升级迁移：老版本 shared_state blob 里的订单/对账要自动搬进分表，不能丢 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ajly-migrate-'));
process.env.AJLY_DATA = tmp;
process.env.AJLY_HOST = '127.0.0.1';
process.env.AJLY_PORT = '0';

// 构造老格式数据库：订单和对账都塞在 shared_state 的 JSON 里
const dbPath = path.join(tmp, 'shared.sqlite');
const setup = new DatabaseSync(dbPath);
setup.exec(`CREATE TABLE shared_state (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  body TEXT NOT NULL CHECK(json_valid(body))
) STRICT`);
setup.prepare('INSERT INTO shared_state VALUES (1,?)').run(JSON.stringify({
  revision: 5,
  budget: 5000,
  orders: [{ id: 'OLD-1', store: '门店A', status: 'supplier', items: [] }],
  recons: [{ id: 'DZ-001', supplier: '供1', lines: [] }],
  serverAudit: [{ orderId: 'OLD-1', kind: 'approval' }]
}));
setup.close();

const app = require('../server/app');

test('老 blob 自动迁移到 orders/recons/audit_log 分表', () => {
  const db = new DatabaseSync(dbPath);
  const blob = JSON.parse(db.prepare('SELECT body FROM shared_state WHERE id=1').get().body);
  assert.equal('orders' in blob, false, 'blob 里应已移除 orders');
  assert.equal('recons' in blob, false, 'blob 里应已移除 recons');
  assert.equal('serverAudit' in blob, false, 'blob 里应已移除 serverAudit');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM orders').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM recons').get().n, 1);
  db.close();
});

test('装配回来的 state 保留全部数据并带订单版本号', () => {
  const s = app.load();
  assert.equal(s.orders.length, 1);
  assert.equal(s.orders[0].id, 'OLD-1');
  assert.equal(s.orders[0]._rev, 1);
  assert.equal(s.recons.length, 1);
  assert.equal(s.serverAudit.length, 1);
  assert.equal(s.revision, 5);
  assert.equal(s.budget, 5000);
});

test.after(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* Windows 文件占用可忽略 */ }
});
