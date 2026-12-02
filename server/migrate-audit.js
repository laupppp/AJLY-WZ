/* 一次性迁移：把 shared_state.body.serverAudit 搬到 audit_log 表。
 * 幂等：已有审计记录会按 orderId+at 去重，重复执行不会翻倍。
 * 用法：node server/migrate-audit.js [--apply]
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA = path.resolve(process.env.AJLY_DATA || path.join(__dirname, '..', '..', 'ajly-shared-data'));
const db = new DatabaseSync(path.join(DATA, 'shared.sqlite'));
db.exec(`
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    orderId TEXT, kind TEXT, actor TEXT, body TEXT NOT NULL, at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS audit_order ON audit_log(orderId);
`);
const row = db.prepare('SELECT body FROM shared_state WHERE id = 1').get();
const state = JSON.parse(row.body);
const audits = Array.isArray(state.serverAudit) ? state.serverAudit : [];
const existing = new Set(db.prepare('SELECT orderId, at FROM audit_log').all().map(function (r) {
  return r.orderId + '|' + r.at;
}));
const pending = audits.filter(function (a) { return !existing.has(String(a.orderId || '') + '|' + String(a.at || '')); });
const apply = process.argv.includes('--apply');
console.log('state.serverAudit:', audits.length, '待迁移:', pending.length, '已存在:', audits.length - pending.length);
if (apply && pending.length) {
  const stmt = db.prepare('INSERT INTO audit_log (orderId,kind,actor,body,at) VALUES (?,?,?,?,?)');
  pending.forEach(function (a) {
    stmt.run(String(a.orderId || ''), String(a.kind || ''), '',
      JSON.stringify(a), String(a.at || new Date().toISOString()));
  });
  delete state.serverAudit;
  db.prepare('UPDATE shared_state SET body = ? WHERE id = 1').run(JSON.stringify(state));
  console.log('已迁移到 audit_log，并从 shared_state 移除 serverAudit');
} else {
  console.log(apply ? '无新增审计，仅清理 serverAudit 字段' : '预览模式，未写入。加 --apply 实际执行。');
  if (apply) {
    delete state.serverAudit;
    db.prepare('UPDATE shared_state SET body = ? WHERE id = 1').run(JSON.stringify(state));
  }
}
db.close();
