/* 安居乐寓物资采购 · 共享试用服务端
 *
 * 一台 Windows 电脑即可运行，不需要公司服务器、不需要域名、不需要装数据库软件。
 * 用法：
 *   node server/app.js                # 启动（默认 127.0.0.1:3010）
 *   node server/app.js backup         # 在线备份 SQLite
 *   AJLY_PORT=3010 AJLY_HOST=127.0.0.1 node server/app.js
 *
 * 设计要点：
 *  1. 同源托管 h5/ 静态文件，浏览器访问 http://<地址>:3010/ 即为完整 H5，API 在 /api/*
 *  2. 业务规则直接 require miniprogram/utils/domain.js，与前端 biz.js 同源，不重复实现
 *  3. 前端把「动作名 + 参数」发过来，服务端用令牌对应的真实身份重放，权限由服务端判定
 *  4. 全站只有一份 state，存在仓库外的 SQLite，带 revision 乐观锁与每日备份
 *  5. /js/config.js 会被动态改写，自动把前端切到 remote 模式（同一份代码，Pages 上仍是 demo）
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DatabaseSync, backup } = require('node:sqlite');
const domain = require('../miniprogram/utils/domain');
const { SEED_STATE } = require('../miniprogram/data/seed');
const { CONTRACTS_DEFAULT } = require('../miniprogram/data/rules');
const identity = require('./identity');
const wecom = require('./wecom');
const scope = require('./scope');
const admin = require('./admin');
const uploads = require('./uploads');
const addresses = require('./addresses');
const mailer = require('./mailer');
const suppliers = require('./suppliers');
const notify = require('./notify');

const ROOT = path.resolve(__dirname, '..');
const H5 = path.join(ROOT, 'h5');
const DATA = path.resolve(process.env.AJLY_DATA || path.join(ROOT, '..', 'ajly-shared-data'));
fs.mkdirSync(DATA, { recursive: true });

const DB = new DatabaseSync(path.join(DATA, 'shared.sqlite'));
DB.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA temp_store = MEMORY;
  PRAGMA cache_size = -16000;
  CREATE TABLE IF NOT EXISTS shared_state (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    account TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    expiresAt TEXT NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX IF NOT EXISTS sessions_account ON sessions(account);
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    orderId TEXT,
    kind TEXT,
    actor TEXT,
    body TEXT NOT NULL,
    at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS audit_order ON audit_log(orderId);
  CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
  CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL,
    at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS login_attempts_key ON login_attempts(key);
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    rev INTEGER NOT NULL DEFAULT 1,
    body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS recons (
    id TEXT PRIMARY KEY,
    body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
`);
addresses.ensure(DB);
suppliers.ensureSchema(DB);

const KEEP_DEMO = process.env.AJLY_KEEP_DEMO === '1';
const initial = Object.assign({}, SEED_STATE, {
  orders: KEEP_DEMO ? (SEED_STATE.orders || []) : [],
  recons: KEEP_DEMO ? (SEED_STATE.recons || []) : [],
  seq: 0,
  schema: 3,
  revision: 1,
  updatedAt: new Date().toISOString(),
  serverAudit: []
});
DB.prepare('INSERT OR IGNORE INTO shared_state VALUES (1, ?)').run(JSON.stringify(initial));

/* 分表存储：orders/recons/审计各自独立，shared_state 只放全局配置。
 * 首次启动自动把老 blob 里的订单/对账搬进分表，保证升级不丢数据。 */
(function migrateFromBlob() {
  const row = DB.prepare('SELECT body FROM shared_state WHERE id = 1').get();
  const blob = JSON.parse(row.body);
  const nOrders = DB.prepare('SELECT COUNT(*) n FROM orders').get().n;
  const nAudit = DB.prepare('SELECT COUNT(*) n FROM audit_log').get().n;
  let moved = false;
  if (nOrders === 0 && (blob.orders || []).length) {
    const ins = DB.prepare('INSERT OR REPLACE INTO orders (id,rev,body) VALUES (?,1,?)');
    blob.orders.forEach(function (o) { if (o && o.id) ins.run(o.id, JSON.stringify(o)); });
    moved = true;
  }
  if ((blob.recons || []).length) {
    const ins = DB.prepare('INSERT OR REPLACE INTO recons (id,body) VALUES (?,?)');
    blob.recons.forEach(function (r) { if (r && r.id) ins.run(r.id, JSON.stringify(r)); });
    moved = true;
  }
  if (nAudit === 0 && (blob.serverAudit || []).length) {
    const ins = DB.prepare('INSERT INTO audit_log (orderId,kind,actor,body,at) VALUES (?,?,?,?,?)');
    blob.serverAudit.forEach(function (a) {
      ins.run(String(a.orderId || ''), String(a.kind || ''), '', JSON.stringify(a),
        String(a.at || new Date().toISOString()));
    });
    moved = true;
  }
  if (moved || 'orders' in blob || 'recons' in blob || 'serverAudit' in blob) {
    delete blob.orders; delete blob.recons; delete blob.serverAudit;
    DB.prepare('UPDATE shared_state SET body = ? WHERE id = 1').run(JSON.stringify(blob));
  }
})();

/* 读回时把分表装配成旧版 state，并用内存只读缓存避免每次轮询/读接口重复解析整库 JSON */
let stateCache = null;
let orderJsonCache = new Map();
function invalidateStateCache() { stateCache = null; }

const loadFromDb = () => {
  const s = JSON.parse(DB.prepare('SELECT body FROM shared_state WHERE id = 1').get().body);
  const nextOrderJson = new Map();
  s.orders = DB.prepare('SELECT id,rev,body FROM orders ORDER BY rowid').all().map(function (r) {
    nextOrderJson.set(r.id, r.rev + ':' + r.body);
    const o = JSON.parse(r.body);
    o._rev = r.rev;
    return o;
  });
  orderJsonCache = nextOrderJson;
  s.recons = DB.prepare('SELECT body FROM recons ORDER BY rowid').all().map(function (r) { return JSON.parse(r.body); });
  s.serverAudit = DB.prepare('SELECT body FROM audit_log ORDER BY id DESC LIMIT 600').all()
    .map(function (r) { return JSON.parse(r.body); });
  return s;
};
const loadReadOnly = () => {
  if (!stateCache) stateCache = loadFromDb();
  return stateCache;
};
const load = () => structuredClone(loadReadOnly());
// 通知模块复用同一份订单加载逻辑（避免重复实现分表读取）
notify.setOrdersLoader(function () {
  return DB.prepare('SELECT body FROM orders').all().map(function (r) { return JSON.parse(r.body); });
});
// 通知模块按供应商匹配合同对接人并抄送：复用只读缓存里的合同数据
notify.setContractsLoader(function () {
  return (loadReadOnly().contracts || []);
});

const save = (s) => {
  const copy = Object.assign({}, s);
  delete copy.orders; delete copy.recons; delete copy.serverAudit;
  DB.exec('BEGIN');
  try {
    DB.prepare('UPDATE shared_state SET body = ? WHERE id = 1').run(JSON.stringify(copy));
    const keep = new Set((s.orders || []).map(function (o) { return o.id; }));
    const old = DB.prepare('SELECT id FROM orders').all().map(function (r) { return r.id; });
    const del = DB.prepare('DELETE FROM orders WHERE id=?');
    old.forEach(function (id) { if (!keep.has(id)) { del.run(id); orderJsonCache.delete(id); } });
    const upOrder = DB.prepare('INSERT INTO orders (id,rev,body) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET rev=excluded.rev, body=excluded.body');
    (s.orders || []).forEach(function (o) {
      const rev = Number(o._rev || 1);
      const json = JSON.stringify(o);
      const sig = rev + ':' + json;
      if (orderJsonCache.get(o.id) !== sig) {
        upOrder.run(o.id, rev, json);
        orderJsonCache.set(o.id, sig);
      }
    });
    const keepR = new Set((s.recons || []).map(function (r) { return r.id; }));
    const oldR = DB.prepare('SELECT id FROM recons').all().map(function (r) { return r.id; });
    const delR = DB.prepare('DELETE FROM recons WHERE id=?');
    oldR.forEach(function (id) { if (!keepR.has(id)) delR.run(id); });
    const upRecon = DB.prepare('INSERT INTO recons (id,body) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body');
    (s.recons || []).forEach(function (r) { upRecon.run(r.id, JSON.stringify(r)); });
    DB.exec('COMMIT');
    invalidateStateCache();
  } catch (e) {
    DB.exec('ROLLBACK');
    invalidateStateCache();
    throw e;
  }
};

/* ---------- 身份 / 授权分离（账号与权限各自独立维护） ---------- */
const CONTRACT_SUPPLIER = {};
(CONTRACTS_DEFAULT || []).forEach(function (c) {
  if (c && c.id && c.supplier) CONTRACT_SUPPLIER[c.id] = c.supplier;
});

let IDX = identity.buildIndex(DATA, { contractSupplier: CONTRACT_SUPPLIER });
let BY_ID = IDX.BY_ID;
let ACTORS = IDX.ACTORS;
let TOKEN_BY_ID = IDX.TOKEN_BY_ID;
let USERS = IDX.USERS;
/* 管理员在界面改完账号/授权后重建索引，无需重启服务 */
function reloadIdentity() {
  IDX = identity.buildIndex(DATA, { contractSupplier: CONTRACT_SUPPLIER });
  BY_ID = IDX.BY_ID;
  ACTORS = IDX.ACTORS;
  TOKEN_BY_ID = IDX.TOKEN_BY_ID;
  USERS = IDX.USERS;
  identity.writeAccountSheet(DATA, IDX);
}
/* 登录限流落库：重启不清零，也便于事后查暴力尝试 */
function recentFails(key) {
  const since = new Date(Date.now() - 60000).toISOString();
  return DB.prepare('SELECT COUNT(*) n FROM login_attempts WHERE key=? AND at>?').get(key, since).n;
}
function recordFail(key) {
  DB.prepare('INSERT INTO login_attempts (key,at) VALUES (?,?)').run(key, new Date().toISOString());
  DB.prepare('DELETE FROM login_attempts WHERE at < ?')
    .run(new Date(Date.now() - 24 * 3600 * 1000).toISOString());
}
function clearFails(key) {
  DB.prepare('DELETE FROM login_attempts WHERE key=?').run(key);
}

/* ---------- 会话令牌：登录换发、可撤销、带过期 ----------
 * accounts.json 里的 token 不再用于鉴权（仅作历史兼容保留）。
 * 每次登录/扫码换发一枚带过期时间的会话令牌，退出后立刻在服务端撤销。
 */
const SESSION_HOURS = Number(process.env.AJLY_SESSION_HOURS || 12);
const SESSION_COOKIE = 'ajly_sid';
function readSessionCookie(req) {
  const raw = String((req && req.headers && req.headers.cookie) || '');
  const parts = raw.split(';');
  for (let i = 0; i < parts.length; i++) {
    const kv = parts[i].trim();
    const eq = kv.indexOf('=');
    if (eq > 0 && kv.slice(0, eq).trim() === SESSION_COOKIE) {
      return decodeURIComponent(kv.slice(eq + 1).trim());
    }
  }
  return '';
}
function sessionCookie(token) {
  return SESSION_COOKIE + '=' + encodeURIComponent(token) + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=' + (SESSION_HOURS * 3600);
}
function clearSessionCookie() {
  return SESSION_COOKIE + '=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0';
}
function issueSession(accountId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_HOURS * 3600 * 1000);
  DB.prepare('INSERT INTO sessions (token,account,createdAt,expiresAt,revoked) VALUES (?,?,?,?,0)')
    .run(token, accountId, now.toISOString(), expires.toISOString());
  DB.prepare('DELETE FROM sessions WHERE account=? AND expiresAt <= ?').run(accountId, now.toISOString());
  return token;
}
function resolveActor(authHeader, req) {
  const m = String(authHeader || '').match(/^Bearer\s+(.+)$/);
  const token = m ? m[1] : readSessionCookie(req);
  if (!token) return null;
  const row = DB.prepare('SELECT account, revoked, expiresAt FROM sessions WHERE token=?').get(token);
  if (!row || row.revoked || !row.expiresAt || Date.parse(row.expiresAt) <= Date.now()) return null;
  return BY_ID.get(row.account) || null;
}
function revokeSession(authHeader, req) {
  const m = String(authHeader || '').match(/^Bearer\s+(.+)$/);
  const token = m ? m[1] : readSessionCookie(req);
  if (!token) return false;
  return DB.prepare('UPDATE sessions SET revoked=1 WHERE token=? AND revoked=0').run(token).changes > 0;
}

function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 32).toString('hex');
}
identity.writeAccountSheet(DATA, IDX);

/* ---------- 只允许重放的动作 ----------
 * 白名单里的调用一旦抛错就整体回滚（多半是权限不足或业务规则拦截）；
 * 白名单外的调用多为读函数，照样执行但出错忽略，避免误伤。
 * 前端录制以 state 为首参的所有调用，服务端按 (state, actor, ...args) 重放。
 */
const MUTATIONS = new Set([
  'acceptDelivery', 'adjustFlex', 'approveDepartmentGroup', 'approveOrder',
  'batchApproveOrders', 'batchSaveBudgetCoef', 'batchUpdateCatalogItems', 'cancelOrder', 'closeOrder', 'confirmReceipt', 'createDepartmentOrders',
  'createReconciliation', 'createStoreOrder', 'deleteCatalogItem',
  'finalizeShortDelivery', 'importTrackingBatch', 'reconAction', 'reopenSupplierAck',
  'reportDeliveryIssue', 'resolveAcceptanceIssue', 'restoreCatalogItem', 'saveApprovalConfig',
  'saveBudgetConfig', 'saveCatalogItem', 'saveContract', 'setCatalogCategoriesAvailability', 'setCatalogItemScope',
  'settleAction', 'submitSettlement', 'supplierAck', 'supplierDeliver',
  'toggleCatalogItem', 'transferStoreBudget'
]);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8'
};
const COMPRESSIBLE_EXT = new Set(['.html', '.js', '.css', '.json', '.svg', '.md', '.txt']);
const STATIC_GZIP_CACHE = new Map();

function send(res, status, value, type, extraHeaders) {
  const raw = typeof value === 'string' ? value : JSON.stringify(value);
  let buf = Buffer.from(raw, 'utf8');
  const headers = Object.assign({
    'Content-Type': type || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  }, extraHeaders || {});
  if (res._acceptsGzip && buf.length >= 1024 && !headers['Content-Encoding']) {
    buf = zlib.gzipSync(buf, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
  }
  headers['Content-Length'] = buf.length;
  res.writeHead(status, headers);
  res.end(buf);
}

function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0; const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch (e) { reject(new Error('请求不是合法 JSON')); }
    });
    req.on('error', reject);
  });
}

function readBinary(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0; const chunks = [];
    req.on('data', function (c) {
      size += c.length;
      if (size > limit) { reject(new Error('文件超过 200MB 上限')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', function () { resolve(chunks); });
    req.on('error', reject);
  });
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.resolve(H5, '.' + rel);
  if (file !== H5 && !file.startsWith(H5 + path.sep)) return send(res, 403, { error: 'Forbidden' });
  let st;
  try { st = fs.statSync(file); } catch (e) { return send(res, 404, { error: 'Not found' }); }
  if (!st.isFile()) return send(res, 404, { error: 'Not found' });

  const ext = path.extname(file).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const isConfig = rel === '/js/config.js';
  const etag = 'W/"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + (isConfig ? '-r' : '') + '"';
  const isImmutableMedia = ext === '.png' || ext === '.jpg' || ext === '.ico';
  const cacheControl = isImmutableMedia ? 'public, max-age=3600' : 'no-cache';

  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { 'ETag': etag, 'Cache-Control': cacheControl, 'Vary': 'Accept-Encoding' });
    return res.end();
  }

  // 同一份代码：经服务端访问时自动开启共享模式，GitHub Pages / 本地双击仍是 demo
  if (isConfig) {
    const src = fs.readFileSync(file, 'utf8');
    const patched = src.replace('/*REMOTE_FLAG*/enabled: false', 'enabled: true');
    return send(res, 200, patched, MIME['.js'], { 'ETag': etag, 'Cache-Control': 'no-cache' });
  }

  if (res._acceptsGzip && COMPRESSIBLE_EXT.has(ext) && st.size >= 1024) {
    const cacheKey = file + '|' + etag;
    let gz = STATIC_GZIP_CACHE.get(cacheKey);
    if (!gz) {
      gz = zlib.gzipSync(fs.readFileSync(file), { level: 6 });
      if (STATIC_GZIP_CACHE.size > 64) STATIC_GZIP_CACHE.clear();
      STATIC_GZIP_CACHE.set(cacheKey, gz);
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Encoding': 'gzip',
      'Vary': 'Accept-Encoding',
      'ETag': etag,
      'Cache-Control': cacheControl,
      'Content-Length': gz.length
    });
    return res.end(gz);
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'ETag': etag,
    'Cache-Control': cacheControl,
    'Content-Length': st.size
  });
  fs.createReadStream(file).pipe(res);
}

function replay(body, actor) {
  const state = load();
  if (!Array.isArray(body.calls) || body.calls.length > 30) {
    return { error: '动作列表不合法' };
  }
  const audits = [];
  const snapshot = state;
  const beforeOrders = new Map(state.orders.map(function (o) { return [o.id, JSON.stringify(o)]; }));
  const beforeStatus = new Map(state.orders.map(function (o) { return [o.id, o.status]; }));
  const beforeTrackingNo = new Map(state.orders.map(function (o) {
    return [o.id, (o.tracking && o.tracking.trackingNo) || ''];
  }));
  const beforeIssueCount = new Map(state.orders.map(function (o) {
    return [o.id, Array.isArray(o.deliveryIssues) ? o.deliveryIssues.length : 0];
  }));
  try {
    body.calls.forEach(function (call) {
      const name = String((call && call.name) || '');
      if (!Object.prototype.hasOwnProperty.call(domain, name)) throw new Error('未知动作：' + name);
      const fn = domain[name];
      if (typeof fn !== 'function') return;
      const args = Array.isArray(call.args) ? call.args : [];
      const isWrite = MUTATIONS.has(name);
      let result;
      try {
        result = fn(state, actor, ...args);
      } catch (e) {
        if (isWrite) throw e;
        return; // 读函数参数形态不一致时忽略，不影响 state
      }
      if (result && result.audit) audits.push(result.audit);
      if (result && result.audits) audits.push(...result.audits);
    });
  } catch (e) {
    // 任何写动作失败都整体丢弃，不写库；返回未修改的权威 state 供前端回滚
    return { error: e.message || '动作被拒绝', state: snapshot };
  }
  // 订单级并发校验：只有"本次实际改动且前端基于旧版本"的订单才冲突，
  // 别人改了别的订单不再要求你重做。新订单（前端没有 _rev）不检查。
  const submitted = (body.orderRevs && typeof body.orderRevs === 'object') ? body.orderRevs : {};
  for (const o of state.orders) {
    if (!beforeOrders.has(o.id)) continue;
    if (beforeOrders.get(o.id) === JSON.stringify(o)) continue;
    const seen = submitted[o.id];
    if (seen !== undefined && Number(seen) !== Number(o._rev || 1)) {
      return {
        error: '订单 ' + o.id + ' 已被其他人更新，请刷新后重试',
        state: scope.visibleState(load(), actor)
      };
    }
    o._rev = Number(o._rev || 1) + 1;
  }
  const auditStmt = DB.prepare('INSERT INTO audit_log (orderId,kind,actor,body,at) VALUES (?,?,?,?,?)');
  audits.forEach(function (a) {
    auditStmt.run(
      String((a && a.orderId) || ''),
      String((a && a.kind) || ''),
      String(actor.id || ''),
      JSON.stringify(a),
      String((a && a.at) || new Date().toISOString())
    );
  });
  state.revision = (state.revision || 0) + 1;
  state.updatedAt = new Date().toISOString();
  save(state);

  // 订单进入待接单/备货：异步发供应商通知（不阻塞响应，失败只记日志）
  // 与 domain.js 共用同一份审批态清单，新增状态时不会漏掉供应商通知触发
  const APPROVAL_STATES = domain.APPROVAL_STATUS;
  const justReady = state.orders.filter(function (o) {
    const prev = beforeStatus.get(o.id);
    if (prev === o.status) return false;
    const fromStartOrApproval = prev === undefined || APPROVAL_STATES.indexOf(prev) >= 0;
    return fromStartOrApproval && (o.status === 'supplier' || o.status === 'preparing');
  }).map(function (o) { return o.id; });
  if (justReady.length && !domain.approvalConfigOf(state).supplierMailDigest) {
    setImmediate(function () {
      justReady.forEach(function (id) {
        notify.notifySupplierOrder(DB, DATA, id, 'supplier', false)
          .catch(function () { /* 通知失败不影响订单 */ })
          .finally(invalidateStateCache);
      });
    });
  }

  // 已发给供应商的订单被取消时，异步发取消邮件通知供应商
  const SUPPLIER_ACTIVE_STATUSES = ['supplier', 'preparing', 'delivering', 'delivered', 'partial'];
  const justCancelled = state.orders.filter(function (o) {
    const prev = beforeStatus.get(o.id);
    return prev && SUPPLIER_ACTIVE_STATUSES.indexOf(prev) >= 0 && o.status === 'cancelled';
  }).map(function (o) { return o.id; });
  if (justCancelled.length) {
    setImmediate(function () {
      justCancelled.forEach(function (id) {
        notify.notifySupplierCancel(DB, DATA, id).catch(function () { /* 通知失败不影响订单 */ });
      });
    });
  }

  // 门店反馈到货异常时，异步发邮件通知供应商
  const newIssues = [];
  state.orders.forEach(function (o) {
    const prev = beforeIssueCount.get(o.id) || 0;
    const list = Array.isArray(o.deliveryIssues) ? o.deliveryIssues : [];
    if (list.length > prev) {
      const last = list[list.length - 1];
      newIssues.push({ id: o.id, note: last.note, byName: last.byName });
    }
  });
  if (newIssues.length) {
    setImmediate(function () {
      newIssues.forEach(function (x) {
        notify.notifySupplierIssue(DB, DATA, x.id, x.note, x.byName).catch(function () { /* 通知失败不影响订单 */ });
      });
    });
  }

  // 企业微信应用消息提醒（待审 / 驳回 / 物流单号已录入）
  const wecomApp = wecom.loadAppConfig(DATA);
  if (wecomApp.enabled) {
    const wecomUserOf = function (accId) {
      // ACTORS 的 key 是 "Bearer <token>"；按账户 ID 取 profile 必须用 BY_ID
      const a = BY_ID.get(String(accId || ''));
      return a && a.wecom_userid ? a.wecom_userid : '';
    };
    const msgs = [];
    state.orders.forEach(function (o) {
      const prevSt = beforeStatus.get(o.id);
      const prevTr = beforeTrackingNo.get(o.id) || '';
      const curTr = (o.tracking && o.tracking.trackingNo) || '';
      if (prevSt !== o.status) {
        if (o.status === 'order-review') {
          const users = [];
          ACTORS.forEach(function (a) {
            if (a.role === 'region' && a.zone === o.zone && a.wecom_userid) users.push(a.wecom_userid);
          });
          if (users.length) msgs.push({ users: users, title: '新订单待战区审核 · ' + o.id, desc: (o.store || '') + ' 提交采购 ¥' + Number(o.total || 0).toFixed(2), hash: '/approvals' });
        } else if (o.status === 'central-approval' || o.status === 'revenue-approval') {
          const u = wecomUserOf(o.approvalAssignee || o.revenueApprover);
          if (u) msgs.push({ users: [u], title: '新订单待中台审批 · ' + o.id, desc: (o.store || '') + ' · ¥' + Number(o.total || 0).toFixed(2), hash: '/approvals' });
        } else if (o.status === 'rejected') {
          const u = wecomUserOf(o.submittedBy);
          if (u) msgs.push({ users: [u], title: '采购订单已驳回 · ' + o.id, desc: '原因：' + (o.rejectReason || '请查看详情'), hash: '/order/' + o.id });
        } else if (o.status === 'supplier' && (prevSt === 'central-approval' || prevSt === 'revenue-approval' || prevSt === 'budget-central')) {
          const u = wecomUserOf(o.submittedBy);
          if (u) msgs.push({ users: [u], title: '采购订单已通过审批 · ' + o.id, desc: '已进入待发供应商，合计 ¥' + Number(o.total || 0).toFixed(2), hash: '/order/' + o.id });
        }
      }
      if (curTr && curTr !== prevTr) {
        const u = wecomUserOf(o.submittedBy);
        if (u) msgs.push({ users: [u], title: '采购订单已发货 · ' + o.id, desc: (o.tracking.carrier || '快递') + '：' + curTr, hash: '/order/' + o.id });
      }
    });
    if (msgs.length) {
      setImmediate(function () {
        msgs.forEach(function (m) {
          wecom.sendAppMessage(DATA, m.users, m.title, m.desc, m.hash, { source: 'auto' }).catch(function () {});
        });
      });
    }
  }

  return { state: scope.visibleState(state, actor) };
}

async function handler(req, res) {
  res._acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  if (pathname === '/api/health') return send(res, 200, { ok: true, revision: loadReadOnly().revision });

  /* 企业微信扫码登录（经 IT 中转服务）——登录入口，不需要 Bearer 令牌 */
  if (pathname === '/login/wecom' && req.method === 'GET') {
    if (!wecom.configured(DATA)) return send(res, 503, { error: '扫码登录尚未配置密钥，请联系管理员' }, 'application/json; charset=utf-8');
    const state = wecom.newState();
    // 记录登录完成后要跳回的站内页面（如消息卡片指向的 /approvals、/order/xxx）
    const next = wecom.safeNextHash(url.searchParams.get('next') || '');
    res.writeHead(302, {
      'Location': wecom.loginUrl(state),
      'Set-Cookie': next ? [wecom.stateCookie(state), wecom.nextCookie(next)] : wecom.stateCookie(state),
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    });
    return res.end();
  }
  if (pathname === '/api/auth/wecom/callback' && req.method === 'GET') {
    const html = function (title, msg) {
      return '<!doctype html><meta charset="utf-8"><title>' + title + '</title>' +
        '<div style="font:15px/1.7 system-ui;padding:40px;max-width:520px;margin:auto;color:#17253a">' +
        '<h2 style="font-weight:600">' + title + '</h2><p>' + msg + '</p></div>';
    };
    const saved = wecom.readCookie(req, wecom.STATE_COOKIE);
    const state = String(url.searchParams.get('state') || '');
    const code = String(url.searchParams.get('code') || '');
    const fail = function (status, title, msg, clearCookie) {
      const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' };
      if (clearCookie !== false) headers['Set-Cookie'] = [wecom.clearStateCookie(), wecom.clearNextCookie()];
      res.writeHead(status, headers);
      return res.end(html(title, msg));
    };
    if (!saved || !wecom.STATE_RE.test(saved) || !state || saved !== state) {
      return fail(400, '登录状态已失效', '这次扫码请求没有通过校验，请从系统登录页重新点「企业微信扫码登录」。');
    }
    if (!wecom.CODE_RE.test(code)) {
      return fail(400, '登录码无效', '扫码结果无效或已过期，请重新发起扫码。');
    }
    const secret = wecom.loadSecret(DATA);
    let info;
    try { info = await wecom.exchange(code, secret); }
    catch (e) { return fail(502, '兑换身份失败', String(e.message || e) + '，请重新发起扫码或联系管理员。'); }

    let id = wecom.matchAccount(IDX, info);
    let bound = false;
    if (!id) {
      // 通讯录可见范围可能没覆盖门店，用姓名兜底；只在姓名唯一时自动绑定
      const byName = wecom.matchByName(IDX, info);
      if (Array.isArray(byName)) {
        return fail(403, '姓名重复', '企微成员「' + String(info.user.name).replace(/</g, '&lt;') + '」在账号库里对应多个同名账号，无法自动识别，请联系管理员。');
      }
      if (byName) {
        const ok = identity.bindWecomUserid(DATA, byName, info.user.userid, info.user.department);
        if (ok) { id = byName; bound = true; }
      }
    }
    if (!id) {
      const who = String((info.user && info.user.name) || info.user.userid);
      return fail(403, '账号未开通', '企微成员「' + who.replace(/</g, '&lt;') + '」还没有对应的试点账号，请联系管理员开通后再扫码。');
    }
    const u = IDX.accounts[id];
    if (u && u.active === false) {
      return fail(403, '账号已停用', '这个账号当前处于「' + String(u.status || '停用') + '」状态，请联系管理员。');
    }
    const profile = IDX.BY_ID.get(id);
    if (!profile) {
      return fail(403, '暂无有效权限', '该账号当前没有有效授权，请联系管理员。');
    }
    const raw = issueSession(id);
    // 复用一次性链接机制：前端 ready() 读取 ?token= 并写入 localStorage
    // 目标页来自登录入口写入的 next Cookie（经中转跨站后由顶层导航带回），再次校验防篡改
    const target = wecom.safeNextHash(wecom.readCookie(req, wecom.NEXT_COOKIE)) || '/home';
    const next = new URL('/', 'http://localhost');
    next.searchParams.set('token', raw);
    next.hash = '#' + target;
    res.writeHead(302, {
      'Location': next.pathname + next.search + next.hash,
      'Set-Cookie': [wecom.clearStateCookie(), wecom.clearNextCookie(), sessionCookie(raw)],
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer'
    });
    return res.end();
  }
  if (pathname === '/api/login' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');
    const key = (req.socket.remoteAddress || '') + ':' + username;
    if (recentFails(key) >= 5) {
      return send(res, 429, { error: '尝试次数过多，请 1 分钟后再试' });
    }
    const u = USERS[username];
    if (u && u.active === false) return send(res, 403, { error: '该账号已' + (u.status || '停用') + '，请联系管理员' });
    const ok = !!u && (function () {
      const a = Buffer.from(hashPassword(password, u.salt), 'hex');
      const b = Buffer.from(u.hash, 'hex');
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    })();
    if (!ok) {
      recordFail(key);
      return send(res, 401, { error: '用户名或密码错误' });
    }
    clearFails(key);
    const profile = BY_ID.get(u.id);
    if (!profile) return send(res, 403, { error: '该账号当前无有效授权，请联系管理员' });
    const raw = issueSession(u.id);
    return send(res, 200, { token: raw, profile: profile }, null, { 'Set-Cookie': sessionCookie(raw) });
  }
  if (!pathname.startsWith('/api/')) return serveStatic(req, res, pathname);

  // 文件下载允许 URL 带令牌（<img>/<a> 无法设置 Authorization 头）
  const authLike = req.headers.authorization ||
    (pathname === '/api/file' && url.searchParams.get('t') ? 'Bearer ' + url.searchParams.get('t') : '');
  const actor = resolveActor(authLike, req);
  if (!actor) return send(res, 401, { error: '访问令牌无效，请重新登录' });
  const stateNow = loadReadOnly();
  const effectiveActor = scope.supplierFromState(stateNow, actor, CONTRACTS_DEFAULT);

  if (pathname === '/api/logout' && req.method === 'POST') {
    revokeSession(req.headers.authorization, req);
    return send(res, 200, { ok: true }, null, { 'Set-Cookie': clearSessionCookie() });
  }

  /* ---------- 账号日常维护（仅系统管理员，界面操作） ---------- */
  if (pathname === '/api/admin/accounts' && req.method === 'GET') {
    try {
      admin.assertAdmin(actor);
      return send(res, 200, { accounts: admin.list(DATA, BY_ID), admin: admin.ADMIN_ID });
    } catch (e) { return send(res, e.code === 'FORBIDDEN' ? 403 : 400, { error: e.message }); }
  }
  if (pathname === '/api/admin/account' && req.method === 'POST') {
    let body;
    try {
      admin.assertAdmin(actor);
      body = await readBody(req, 64 * 1024);
      const result = admin.apply(DATA, body);
      reloadIdentity();
      const auditBody = Object.assign({}, result);
      delete auditBody.newPassword;
      delete auditBody.initialPassword;
      DB.prepare('INSERT INTO audit_log (orderId,kind,actor,body,at) VALUES (?,?,?,?,?)')
        .run(String(result.id || ''), 'admin.account', String(actor.id || ''), JSON.stringify(auditBody), new Date().toISOString());
      return send(res, 200, result);
    } catch (e) {
      return send(res, e.code === 'FORBIDDEN' ? 403 : 400, { error: e.message });
    }
  }

  /* ---------- 画面文件（印刷品定制信息）---------- */
  if (pathname === '/api/upload' && req.method === 'POST') {
    try {
      const name = url.searchParams.get('name') || '';
      const kind = url.searchParams.get('kind') === 'source' ? 'source' : 'preview';
      const rec = await uploads.saveStream(DATA, actor, { name: name, kind: kind }, req);
      DB.prepare('INSERT INTO audit_log (orderId,kind,actor,body,at) VALUES (?,?,?,?,?)')
        .run('', 'file.upload', String(actor.id || ''), JSON.stringify(rec), new Date().toISOString());
      return send(res, 200, { file: rec });
    } catch (e) {
      return send(res, e.code === 'TOO_BIG' ? 413 : 400, { error: e.message });
    }
  }
  if (pathname === '/api/file' && req.method === 'GET') {
    const id = url.searchParams.get('id') || '';
    const rec = uploads.readIndex(DATA)[id];
    if (!rec) return send(res, 404, { error: '文件不存在或已被清理' });
    const visible = scope.visibleState(stateNow, effectiveActor).orders || [];
    if (!uploads.canRead(rec, actor, visible)) return send(res, 403, { error: '无权访问该文件' });
    const file = uploads.filePathFor(DATA, rec);
    if (!fs.existsSync(file)) return send(res, 404, { error: '文件已丢失，请重新上传' });
    let st;
    try { st = fs.statSync(file); } catch (e) { return send(res, 404, { error: '文件无法读取' }); }
    const disposition = uploads.isPreview(rec) ? 'inline' : 'attachment';
    const safeName = encodeURIComponent(rec.name);
    res.writeHead(200, {
      'Content-Type': uploads.contentTypeOf(rec),
      'Content-Length': st.size,
      'Content-Disposition': disposition + "; filename*=UTF-8''" + safeName,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    return fs.createReadStream(file).pipe(res);
  }
  if (pathname === '/api/upload' && req.method === 'DELETE') {
    try {
      let body;
      try { body = await readBody(req, 64 * 1024); }
      catch (e) { body = {}; }
      const id = String(body.id || url.searchParams.get('id') || '');
      if (!id) return send(res, 400, { error: '缺少文件编号' });
      const rec = uploads.readIndex(DATA)[id];
      if (!rec) return send(res, 404, { error: '文件不存在' });
      // 已被订单引用或不是本人上传的，不允许删除
      if (rec.owner !== String(actor.id) && actor.role !== 'central') {
        return send(res, 403, { error: '只能删除自己上传的文件' });
      }
      if (uploads.usedInVisibleOrders(id, stateNow.orders || [])) {
        return send(res, 400, { error: '该文件已被订单引用，无法删除' });
      }
      uploads.remove(DATA, id, actor);
      return send(res, 200, { ok: true });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }

  /* ---------- 收货地址通讯录（电商式常用地址） ---------- */
  function addressAudit(kind, result) {
    DB.prepare('INSERT INTO audit_log (orderId,kind,actor,body,at) VALUES (?,?,?,?,?)')
      .run('', kind, String(actor.id || ''), JSON.stringify(result), new Date().toISOString());
  }
  if (pathname === '/api/addresses' && req.method === 'GET') {
    return send(res, 200, { addresses: addresses.list(DB, actor) });
  }
  if (pathname === '/api/addresses' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const rec = addresses.create(DB, actor, body);
      addressAudit('address.create', rec);
      return send(res, 200, { address: rec });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/addresses/update' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const rec = addresses.update(DB, actor, body);
      addressAudit('address.update', rec);
      return send(res, 200, { address: rec });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/addresses/delete' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const rec = addresses.remove(DB, actor, String(body.id || ''));
      addressAudit('address.delete', rec);
      return send(res, 200, { ok: true });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/addresses/default' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const rec = addresses.setDefault(DB, actor, String(body.id || ''));
      addressAudit('address.default', rec);
      return send(res, 200, { address: rec });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }

  if (pathname === '/api/addresses/import' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 1024 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const result = addresses.importShared(DB, actor, body.rows);
      addressAudit('address.import', { total: result.total, imported: result.imported, skipped: result.skipped });
      return send(res, 200, result);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }

  /* ---- 供应商通知：邮箱台账 / 邮件配置 / 发信记录（仅 central）---- */
  if (pathname === '/api/suppliers' && req.method === 'GET') {
    if (!actor || actor.role !== 'central') return send(res, 403, { error: '仅中台角色可查看供应商通知设置' });
    return send(res, 200, { suppliers: suppliers.list(DB), logs: suppliers.logs(DB, 50) });
  }
  if (pathname === '/api/suppliers' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const rec = suppliers.put(DB, actor, body);
      addressAudit('supplier.email.put', { supplier: rec.supplier, by: actor.id });
      return send(res, 200, { supplier: rec });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/suppliers/delete' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const r = suppliers.remove(DB, actor, String(body.supplier || ''));
      addressAudit('supplier.email.remove', { supplier: body.supplier, by: actor.id });
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/mail/config' && req.method === 'GET') {
    if (!actor || actor.role !== 'central') return send(res, 403, { error: '仅中台角色可查看邮件配置' });
    const c = mailer.loadConfig(DATA);
    // 不下发授权码，只回显是否已配置；user/from 部分打码
    return send(res, 200, {
      host: c.host, port: c.port, secure: c.secure,
      user: c.user ? c.user.replace(/^(.{2}).*(@.*)$/, '$1***$2') : '',
      fromName: c.fromName, configured: c.configured
    });
  }
  if (pathname === '/api/mail/config' && req.method === 'POST') {
    if (!actor || actor.role !== 'central') return send(res, 403, { error: '仅中台角色可修改邮件配置' });
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const saved = mailer.saveConfig(DATA, body);
      addressAudit('mail.config.save', { by: actor.id, user: saved.user });
      return send(res, 200, {
        ok: true, configured: saved.configured,
        user: saved.user.replace(/^(.{2}).*(@.*)$/, '$1***$2')
      });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/mail/verify' && req.method === 'POST') {
    if (!actor || actor.role !== 'central') return send(res, 403, { error: '仅中台角色可测试邮件' });
    try {
      const r = await mailer.verify(DATA);
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/mail/send-test' && req.method === 'POST') {
    if (!actor || actor.role !== 'central') return send(res, 403, { error: '仅中台角色可测试邮件' });
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      if (!suppliers.validEmail(body.to)) throw new Error('测试收件邮箱格式不正确');
      const r = await mailer.send(DATA, {
        to: [String(body.to).trim()], subject: '采购系统测试邮件',
        text: '这是一封来自安居乐寓物资采购系统的测试邮件。收到即表示邮件通知配置成功。'
      });
      addressAudit('mail.send-test', { by: actor.id, to: body.to });
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/mail/resend' && req.method === 'POST') {
    if (!actor || actor.role !== 'central') return send(res, 403, { error: '仅中台角色可重发通知' });
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    try {
      const r = await notify.notifySupplierOrder(DB, DATA, String(body.orderId || ''), String(body.event || 'supplier'), true);
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/mail/recon' && req.method === 'POST') {
    if (!actor || actor.role !== 'central') return send(res, 403, { error: '仅中台角色可发送对账单邮件' });
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    const reconId = String(body.reconId || '');
    const recon = (load().recons || []).find(function (x) { return x.id === reconId; });
    if (!recon) return send(res, 404, { error: '找不到对账单：' + reconId });
    try {
      const r = await notify.notifySupplierRecon(DB, DATA, recon);
      addressAudit('mail.recon', { by: actor.id, reconId: reconId, supplier: recon.supplier });
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }
  if (pathname === '/api/wecom/msg-config' && req.method === 'GET') {
    if (!perm.isAdmin(actor)) return send(res, 403, { error: '仅系统管理员可查看企微消息配置' });
    const cfg = wecom.loadAppConfig(DATA);
    return send(res, 200, {
      corpId: cfg.corpId,
      agentId: cfg.agentId,
      secret: cfg.secret ? '******' : '',
      baseUrl: cfg.baseUrl,
      enabled: cfg.enabled
    });
  }
  if (pathname === '/api/wecom/msg-config' && req.method === 'POST') {
    if (!perm.isAdmin(actor)) return send(res, 403, { error: '仅系统管理员可修改企微消息配置' });
    let body;
    try { body = await readBody(req, 64 * 1024); }
    catch (e) { return send(res, 400, { error: '请求不是合法 JSON' }); }
    const saved = wecom.saveAppConfig(DATA, body || {});
    addressAudit('wecom.msg-config', { by: actor.id, enabled: saved.enabled });
    return send(res, 200, { ok: true, enabled: saved.enabled });
  }
  if (pathname === '/api/wecom/msg-log' && req.method === 'GET') {
    if (!perm.isAdmin(actor)) return send(res, 403, { error: '仅系统管理员可查看企微发送日志' });
    return send(res, 200, { ok: true, logs: wecom.readLog(DATA, 100) });
  }
  if (pathname === '/api/wecom/msg-test' && req.method === 'POST') {
    if (!perm.isAdmin(actor)) return send(res, 403, { error: '仅系统管理员可测试企微消息' });
    let body = {};
    try { body = await readBody(req, 16 * 1024); } catch (e) { body = {}; }
    const cfg = wecom.loadAppConfig(DATA);
    const self = BY_ID.get(String(actor.id || ''));
    const to = String((body && body.to) || '').trim() || (self && self.wecom_userid) || '';
    if (!to) return send(res, 400, { error: '当前账号未绑定企微 userid，请在请求中指定 to，或先到「账号管理」绑定' });
    const result = await wecom.sendAppMessage(DATA, [to],
      '采购系统测试消息',
      '这是一条来自安居乐寓采购系统的测试提醒，收到即表示企微消息推送已配置成功。',
      '/home', { source: 'test' });
    addressAudit('wecom.msg-test', { by: actor.id, to: to, ok: result.errcode === 0 });
    if (result.skipped) return send(res, 400, { error: '企微消息推送未启用或配置不完整，请先保存并启用配置' });
    if (result.errcode !== 0) return send(res, 400, { error: '发送失败：' + (result.error || ('errcode ' + result.errcode)) });
    return send(res, 200, { ok: true, to: to });
  }
  if (pathname === '/api/mail/digest' && req.method === 'POST') {
    if (!actor || actor.role !== 'central') return send(res, 403, { error: '仅中台角色可触发汇总发信' });
    let body = {};
    try { body = await readBody(req, 64 * 1024); } catch (e) { /* 空体按默认处理 */ }
    try {
      const r = await notify.notifySupplierDailyDigest(DB, DATA, {
        windowHours: Number(body.windowHours) || 24,
        force: !!body.force
      });
      addressAudit('mail.digest', { by: actor.id, orderCount: r.orderCount || 0 });
      invalidateStateCache();
      return send(res, 200, r);
    } catch (e) { return send(res, 400, { error: e.message }); }
  }

  if (pathname === '/api/account' && req.method === 'GET') {
    return send(res, 200, { profile: actor, revision: stateNow.revision });
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    const state = stateNow;
    const since = Number(url.searchParams.get('since') || 0);
    if (since && state.revision <= since) return send(res, 200, { unchanged: true, revision: state.revision });
    return send(res, 200, { state: scope.visibleState(state, effectiveActor) });
  }

  if (pathname === '/api/action' && req.method === 'POST') {
    let body;
    try { body = await readBody(req, 2 * 1024 * 1024); }
    catch (e) { return send(res, 400, { error: e.message }); }
    return send(res, 200, replay(body, effectiveActor));
  }

  return send(res, 404, { error: 'Unknown endpoint' });
}

async function main() {
  if (process.argv[2] === 'backup') {
    const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
    const dest = path.join(DATA, 'shared-backup-' + stamp + '-' + crypto.randomBytes(4).toString('hex') + '.sqlite');
    await backup(DB, dest);
    const copy = new DatabaseSync(dest, { readOnly: true });
    try {
      if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('备份校验失败');
    } finally { copy.close(); DB.close(); }

    // 数据库备份滚动清理：保留最近 14 份
    try {
      const dbBackups = fs.readdirSync(DATA)
        .filter(function (n) { return /^shared-backup-.*\.sqlite$/.test(n); })
        .map(function (n) { return { name: n, mtime: fs.statSync(path.join(DATA, n)).mtimeMs }; })
        .sort(function (a, b) { return a.mtime - b.mtime; });
      while (dbBackups.length > 14) {
        const oldDb = dbBackups.shift();
        try { fs.rmSync(path.join(DATA, oldDb.name), { force: true }); } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }

    // 画面文件增量备份：有文件才复制，保留最近 7 份，避免磁盘无限增长
    try {
      const src = uploads.dirOf(DATA);
      const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
      if (fs.existsSync(src) && fs.readdirSync(src).some(function (n) { return n !== 'index.json'; })) {
        const batch = path.join(DATA, 'uploads-backup-' + stamp);
        if (!fs.existsSync(batch)) fs.cpSync(src, batch, { recursive: true });
        const backups = fs.readdirSync(DATA).filter(function (n) { return /^uploads-backup-\d{14}$/.test(n); }).sort();
        while (backups.length > 7) {
          const old = backups.shift();
          try { fs.rmSync(path.join(DATA, old), { recursive: true, force: true }); } catch (e) { /* ignore */ }
        }
        console.log('画面文件备份: ' + batch);
      }
    } catch (e) { console.error('画面文件备份失败（不影响数据库备份）: ' + e.message); }

    console.log(dest);
    return;
  }
  const host = process.env.AJLY_HOST || '127.0.0.1';
  const port = Number(process.env.AJLY_PORT || 3010);
  const server = http.createServer(function (req, res) {
    handler(req, res).catch(function (err) {
      console.error(err);
      if (!res.headersSent) send(res, 500, { error: '服务端内部错误' });
      else res.destroy();
    });
  });
  await new Promise(function (resolve, reject) {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.log('安居乐寓采购 · 共享试用服务端');
  console.log('  访问地址: http://' + host + ':' + port + '/');
  console.log('  数据目录: ' + DATA);
  console.log('  令牌清单: ' + path.join(DATA, 'accounts.txt') + '（请单独分发，勿公开）');
  console.log('  当前身份数: ' + ACTORS.size + '，订单数: ' + load().orders.length);
  return server;
}

if (require.main === module) {
  main().catch(function (e) { console.error(e); process.exitCode = 1; });
  let lastDigestDate = '';
  setInterval(function () {
    try {
      const cfg = domain.approvalConfigOf(load());
      if (!cfg.supplierMailDigest) return;
      const now = new Date();
      const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
      if (now.getHours() === Number(cfg.supplierMailDigestHour) && lastDigestDate !== today) {
        lastDigestDate = today;
        notify.notifySupplierDailyDigest(DB, DATA, { windowHours: 24 })
          .catch(function () { /* 定时汇总失败不影响服务 */ })
          .finally(invalidateStateCache);
      }
    } catch (e) { /* ignore */ }
  }, 60 * 1000).unref();
}
module.exports = { main: main, replay: replay, load: load };
