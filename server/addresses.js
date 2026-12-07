/* 收货地址通讯录（电商式常用地址）
 *
 * 数据放共享 SQLite 的 address_book 表，不进 state blob：
 *   - mine   ：个人常用地址，本人可见；默认地址按人维度
 *   - shared ：共享收货点，全员可见；只有 central 可建/改/删
 * 供货商角色不可维护地址，避免越权看到内部收货信息。
 */
const crypto = require('node:crypto');

function ensure(DB) {
  DB.exec(`
    CREATE TABLE IF NOT EXISTS address_book (
      id TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      store TEXT NOT NULL DEFAULT '',
      scope TEXT NOT NULL CHECK(scope IN ('mine','shared')),
      isDefault INTEGER NOT NULL DEFAULT 0,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS address_owner ON address_book(owner, scope);
  `);
  // 老库兼容：早期版本没有 store 列，在线补齐
  const cols = DB.prepare('PRAGMA table_info(address_book)').all().map(function (c) { return c.name; });
  if (cols.indexOf('store') < 0) DB.exec("ALTER TABLE address_book ADD COLUMN store TEXT NOT NULL DEFAULT ''");
}

function clean(v, max, label) {
  const s = String(v == null ? '' : v).trim();
  if (!s) throw new Error('请填写' + label);
  if (s.length > max) throw new Error(label + '最多 ' + max + ' 个字');
  return s;
}

function normalizePhone(v) {
  const s = String(v == null ? '' : v).trim().replace(/\s+/g, ' ');
  const digits = s.replace(/[^0-9]/g, '');
  if (!/^\+?[0-9()\-\s]{6,25}$/.test(s) || digits.length < 6 || digits.length > 20) {
    throw new Error('联系电话格式不正确（6-20 位数字，可带区号）');
  }
  return s;
}

function canMaintain(actor) {
  return !!actor && actor.role !== 'supplier' && ['store', 'department', 'central'].indexOf(actor.role) >= 0;
}
function canWrite(actor, row) {
  if (!canMaintain(actor)) return false;
  return actor.role === 'central' || String(row.owner) === String(actor.id);
}

function decorate(row, actor) {
  return {
    id: row.id,
    owner: row.owner,
    name: row.name,
    phone: row.phone,
    address: row.address,
    label: row.label || '',
    store: row.store || '',
    scope: row.scope,
    isDefault: !!row.isDefault,
    editable: canWrite(actor, row),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt
  };
}

function list(DB, actor) {
  if (!canMaintain(actor)) return [];
  const rows = DB.prepare(
    "SELECT * FROM address_book WHERE scope='shared' OR owner=? ORDER BY (scope='shared') DESC, isDefault DESC, updatedAt DESC"
  ).all(String(actor.id));
  return rows.map(function (r) { return decorate(r, actor); });
}

function get(DB, id) {
  return DB.prepare('SELECT * FROM address_book WHERE id=?').get(String(id || ''));
}

function assertNoDuplicate(DB, row) {
  const dup = DB.prepare(
    "SELECT id FROM address_book WHERE scope=? AND owner=? AND name=? AND phone=? AND address=? AND id<>?"
  ).get(row.scope, row.owner, row.name, row.phone, row.address, row.id);
  if (dup) throw new Error('这条收货地址已在通讯录里，不用重复保存');
}

function normalizeInput(input, actor, existing) {
  const scope = actor.role === 'central' && input.scope === 'shared'
    ? 'shared'
    : (existing ? existing.scope : 'mine');
  const row = {
    name: clean(input.name, 20, '收货人'),
    phone: normalizePhone(input.phone),
    address: clean(input.address, 180, '收货地址'),
    label: String(input.label || '').trim().slice(0, 12),
    store: String(input.store || '').trim().slice(0, 40),
    scope: scope,
    isDefault: scope === 'mine' && !!input.isDefault ? 1 : 0
  };
  return row;
}

function clearDefault(DB, owner) {
  DB.prepare("UPDATE address_book SET isDefault=0, updatedAt=? WHERE owner=? AND scope='mine' AND isDefault=1")
    .run(new Date().toISOString(), String(owner));
}

function create(DB, actor, input) {
  if (!canMaintain(actor)) throw new Error('当前身份不能维护收货地址');
  const fields = normalizeInput(input || {}, actor, null);
  const owner = String(actor.id);
  const now = new Date().toISOString();
  const row = {
    id: 'A-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex'),
    owner: owner,
    name: fields.name,
    phone: fields.phone,
    address: fields.address,
    label: fields.label,
    store: fields.store,
    scope: fields.scope,
    isDefault: fields.isDefault,
    createdAt: now,
    updatedAt: now
  };
  assertNoDuplicate(DB, row);
  if (row.isDefault) clearDefault(DB, owner);
  DB.prepare('INSERT INTO address_book (id,owner,name,phone,address,label,store,scope,isDefault,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(row.id, row.owner, row.name, row.phone, row.address, row.label, row.store, row.scope, row.isDefault, row.createdAt, row.updatedAt);
  return decorate(row, actor);
}

function update(DB, actor, input) {
  const id = String((input && input.id) || '');
  const old = get(DB, id);
  if (!old) throw new Error('地址不存在或已被删除');
  if (!canWrite(actor, old)) throw new Error('只能修改自己保存的地址');
  const fields = normalizeInput(input || {}, actor, old);
  const row = Object.assign({}, old, fields, { updatedAt: new Date().toISOString() });
  assertNoDuplicate(DB, row);
  if (row.isDefault) clearDefault(DB, row.owner);
  DB.prepare('UPDATE address_book SET name=?,phone=?,address=?,label=?,store=?,scope=?,isDefault=?,updatedAt=? WHERE id=?')
    .run(row.name, row.phone, row.address, row.label, row.store, row.scope, row.isDefault, row.updatedAt, row.id);
  return decorate(row, actor);
}

function remove(DB, actor, id) {
  const old = get(DB, id);
  if (!old) throw new Error('地址不存在或已被删除');
  if (!canWrite(actor, old)) throw new Error('只能删除自己保存的地址');
  DB.prepare('DELETE FROM address_book WHERE id=?').run(old.id);
  return decorate(old, actor);
}

function setDefault(DB, actor, id) {
  const old = get(DB, id);
  if (!old) throw new Error('地址不存在或已被删除');
  if (!canWrite(actor, old)) throw new Error('只能设置自己保存的地址');
  if (old.scope !== 'mine') throw new Error('共享收货点不能设为个人默认地址');
  clearDefault(DB, old.owner);
  DB.prepare('UPDATE address_book SET isDefault=1, updatedAt=? WHERE id=?').run(new Date().toISOString(), old.id);
  return decorate(get(DB, old.id), actor);
}

/* 批量导入共享收货点：rows = [{name,phone,address,label,store}]，仅 central 可用。
 * 逐行校验，一行不合法就整体不写入（避免半成品）；已存在的完全重复行跳过。 */
function importShared(DB, actor, rows) {
  if (!actor || actor.role !== 'central') throw new Error('只有中台可以批量导入共享收货点');
  if (!Array.isArray(rows) || !rows.length) throw new Error('没有可导入的数据');
  if (rows.length > 500) throw new Error('一次最多导入 500 条');
  const now = new Date().toISOString();
  const prepared = rows.map(function (input, i) {
    const fields = normalizeInput(Object.assign({}, input, { scope: 'shared' }), actor, null);
    if (!fields.name || !fields.address) throw new Error('第 ' + (i + 1) + ' 行缺少收货人或地址');
    const row = {
      id: 'A-' + Date.now().toString(36) + '-' + crypto.randomBytes(4).toString('hex') + '-' + i,
      owner: String(actor.id),
      name: fields.name, phone: fields.phone, address: fields.address,
      label: fields.label, store: fields.store, scope: 'shared', isDefault: 0,
      createdAt: now, updatedAt: now
    };
    return row;
  });
  // 查重：库里已有的完全相同记录跳过；本次批次内也去重
  const seen = {};
  const inserts = prepared.filter(function (row) {
    const key = [row.name, row.phone, row.address, row.store].join('|');
    if (seen[key]) return false;
    seen[key] = 1;
    const dup = DB.prepare(
      "SELECT id FROM address_book WHERE scope='shared' AND name=? AND phone=? AND address=? AND store=?"
    ).get(row.name, row.phone, row.address, row.store);
    return !dup;
  });
  const stmt = DB.prepare('INSERT INTO address_book (id,owner,name,phone,address,label,store,scope,isDefault,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  DB.exec('BEGIN');
  try {
    inserts.forEach(function (r) {
      stmt.run(r.id, r.owner, r.name, r.phone, r.address, r.label, r.store, r.scope, r.isDefault, r.createdAt, r.updatedAt);
    });
    DB.exec('COMMIT');
  } catch (e) {
    DB.exec('ROLLBACK');
    throw e;
  }
  return { total: rows.length, imported: inserts.length, skipped: rows.length - inserts.length };
}

module.exports = {
  ensure: ensure,
  list: list,
  get: get,
  create: create,
  update: update,
  remove: remove,
  setDefault: setDefault,
  importShared: importShared,
  normalizePhone: normalizePhone,
  canMaintain: canMaintain,
  canWrite: canWrite
};
