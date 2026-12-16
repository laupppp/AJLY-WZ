/* 供应商通知台账：邮箱对照 + 发信记录
 *
 * 1. supplier_emails：供应商名 → 收件邮箱 / 联系人（仅 central 可维护）
 * 2. mail_log：每次发信记录，用于去重（同一订单同一事件只发一次）与追溯
 * 3. 都是 SQLite 表，随 shared.sqlite 一起备份
 */
const crypto = require('node:crypto');

function ensureSchema(DB) {
  DB.exec(`
    CREATE TABLE IF NOT EXISTS supplier_emails (
      supplier TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      contact TEXT NOT NULL DEFAULT '',
      cc TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      updatedAt TEXT NOT NULL,
      updatedBy TEXT NOT NULL DEFAULT ''
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mail_log (
      id TEXT PRIMARY KEY,
      orderId TEXT NOT NULL,
      event TEXT NOT NULL,
      supplier TEXT NOT NULL,
      recipients TEXT NOT NULL,
      subject TEXT NOT NULL,
      status TEXT NOT NULL,
      error TEXT NOT NULL DEFAULT '',
      at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS mail_log_order_event ON mail_log(orderId, event);
  `);
}

function validEmail(v) {
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(v || '').trim());
}

function parseEmails(s) {
  return String(s || '').split(/[,;，；\s]+/).map(function (x) { return x.trim(); }).filter(Boolean);
}

function assertCentral(actor) {
  if (!actor || actor.role !== 'central') throw new Error('仅中台角色可维护供应商通知设置');
}

function list(DB) {
  ensureSchema(DB);
  return DB.prepare('SELECT supplier,email,contact,cc,enabled,updatedAt,updatedBy FROM supplier_emails ORDER BY supplier').all()
    .map(function (r) {
      return {
        supplier: r.supplier, email: r.email, contact: r.contact, cc: r.cc,
        enabled: !!r.enabled, updatedAt: r.updatedAt, updatedBy: r.updatedBy
      };
    });
}

function get(DB, supplier) {
  ensureSchema(DB);
  const r = DB.prepare('SELECT * FROM supplier_emails WHERE supplier=?').get(String(supplier || ''));
  if (!r) return null;
  return {
    supplier: r.supplier, email: r.email, contact: r.contact, cc: r.cc,
    enabled: !!r.enabled, updatedAt: r.updatedAt, updatedBy: r.updatedBy
  };
}

function put(DB, actor, input) {
  assertCentral(actor);
  const supplier = String(input.supplier || '').trim().slice(0, 80);
  const email = String(input.email || '').trim().slice(0, 200);
  const cc = String(input.cc || '').trim().slice(0, 300);
  const contact = String(input.contact || '').trim().slice(0, 40);
  if (!supplier) throw new Error('供应商名称不能为空');
  const emailList = parseEmails(email);
  if (!emailList.length || emailList.some(function (x) { return !validEmail(x); })) throw new Error('收件邮箱格式不正确，多个邮箱请用逗号分隔');
  const ccList = parseEmails(cc);
  if (ccList.some(function (x) { return !validEmail(x); })) throw new Error('抄送邮箱格式不正确，多个邮箱请用逗号分隔');
  const enabled = input.enabled === undefined ? true : !!input.enabled;
  const now = new Date().toISOString();
  DB.prepare(`INSERT INTO supplier_emails (supplier,email,contact,cc,enabled,updatedAt,updatedBy)
    VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(supplier) DO UPDATE SET email=excluded.email,contact=excluded.contact,cc=excluded.cc,
      enabled=excluded.enabled,updatedAt=excluded.updatedAt,updatedBy=excluded.updatedBy`)
    .run(supplier, emailList.join(','), contact, ccList.join(','), enabled ? 1 : 0, now, String(actor.id || ''));
  return get(DB, supplier);
}

function remove(DB, actor, supplier) {
  assertCentral(actor);
  DB.prepare('DELETE FROM supplier_emails WHERE supplier=?').run(String(supplier || ''));
  return { ok: true };
}

function recipientFor(DB, supplier) {
  const rec = get(DB, supplier);
  if (!rec || !rec.enabled) return null;
  return { to: parseEmails(rec.email), cc: parseEmails(rec.cc), contact: rec.contact };
}

/* 去重：同一订单同一事件已成功发过就不再发 */
function alreadySent(DB, orderId, event) {
  ensureSchema(DB);
  const r = DB.prepare("SELECT id FROM mail_log WHERE orderId=? AND event=? AND status='ok' LIMIT 1")
    .get(String(orderId), String(event));
  return !!r;
}

function logSend(DB, entry) {
  ensureSchema(DB);
  const id = 'ML-' + crypto.randomBytes(6).toString('hex');
  DB.prepare(`INSERT INTO mail_log (id,orderId,event,supplier,recipients,subject,status,error,at)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(
      id,
      String(entry.orderId || ''),
      String(entry.event || ''),
      String(entry.supplier || ''),
      String((entry.to || []).join(',')),
      String(entry.subject || ''),
      String(entry.status || ''),
      String(entry.error || ''),
      String(entry.at || new Date().toISOString())
    );
  return id;
}

function logs(DB, limit) {
  ensureSchema(DB);
  const n = Math.max(1, Math.min(200, Number(limit) || 50));
  return DB.prepare('SELECT * FROM mail_log ORDER BY at DESC LIMIT ' + n).all();
}

module.exports = {
  ensureSchema: ensureSchema,
  validEmail: validEmail,
  parseEmails: parseEmails,
  list: list,
  get: get,
  put: put,
  remove: remove,
  recipientFor: recipientFor,
  alreadySent: alreadySent,
  logSend: logSend,
  logs: logs
};
