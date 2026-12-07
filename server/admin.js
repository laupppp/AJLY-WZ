/* 账号日常维护（仅系统管理员）
 *
 * 只做三件事：改门店范围 / 启停账号 / 绑定企微 userid。
 * 不碰角色、不建账号、不改密码——这些仍由管理员在后台脚本里做。
 * 每次变更返回 before/after，由调用方写入 audit_log，可追溯。
 * 代管授权（带期限的 grant）不会被「改门店范围」覆盖。
 */
const fs = require('node:fs');
const path = require('node:path');

const ADMIN_ID = process.env.AJLY_ACCOUNT_ADMIN || 'LiuPeng';
const USERID_RE = /^[A-Za-z0-9_.-]{2,64}$/;

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), { mode: 0o600 });
}

function assertAdmin(actor) {
  if (!actor || actor.id !== ADMIN_ID) {
    const e = new Error('仅系统管理员（' + ADMIN_ID + '）可维护账号权限');
    e.code = 'FORBIDDEN';
    throw e;
  }
}

/* 账号清单（脱敏：不含 hash/salt/token），profile 由调用方传入 BY_ID 富化 */
function list(DATA, byId) {
  const accounts = readJson(path.join(DATA, 'accounts.json'));
  const grants = readJson(path.join(DATA, 'grants.json'));
  const out = [];
  Object.keys(accounts).forEach(function (id) {
    const a = accounts[id];
    const p = byId && byId.get ? byId.get(id) : null;
    const own = grants.filter(function (g) {
      return g.account === id && g.active !== false &&
        g.role === 'store' && g.dimension === 'stores' &&
        (g.reason === '本职' || String(g.reason || '').indexOf('运营官') >= 0);
    });
    out.push({
      id: id,
      name: a.name || id,
      username: a.username || '',
      active: a.active !== false,
      status: a.status || '在职',
      dept: a.dept || '',
      note: a.note || '',
      role: p ? p.role : '无有效授权',
      zone: p ? (p.zone || '') : '',
      stores: p ? (p.stores || []) : [],
      department: p ? (p.department || '') : '',
      wecom_userid: a.wecom_userid || '',
      userid_verified: !!a.userid_verified,
      primaryGrantId: own.length ? own[0].id : ''
    });
  });
  out.sort(function (x, y) {
    return String(x.name).localeCompare(String(y.name), 'zh-CN');
  });
  return out;
}

function snapshot(id, accounts, grants) {
  const a = accounts[id] || {};
  const g = grants.filter(function (x) { return x.account === id && x.active !== false; });
  return {
    active: a.active !== false,
    status: a.status || '',
    wecom_userid: a.wecom_userid || '',
    userid_verified: !!a.userid_verified,
    grants: g.map(function (x) {
      return { id: x.id, role: x.role, dimension: x.dimension, value: (x.value || []).slice(), reason: x.reason || '' };
    })
  };
}

function normalizeStores(value) {
  if (!Array.isArray(value)) throw new Error('门店范围必须是门店列表');
  const seen = {};
  const out = [];
  value.forEach(function (v) {
    const s = String(v || '').trim();
    if (s && !seen[s] && s.length <= 80) { seen[s] = 1; out.push(s); }
  });
  if (out.length > 200) throw new Error('门店数量超出上限');
  return out;
}

/* 单一入口：校验 → 改文件 → 返回变更详情（由调用方写审计） */
function apply(DATA, body) {
  const op = String(body && body.op || '');
  const id = String(body && body.id || '');
  const accounts = readJson(path.join(DATA, 'accounts.json'));
  const grants = readJson(path.join(DATA, 'grants.json'));
  if (!accounts[id]) throw new Error('账号不存在：' + id);
  if (id === ADMIN_ID) throw new Error('不能维护系统管理员自己的账号，避免误操作把系统锁死');

  const before = snapshot(id, accounts, grants);
  const beforeStores = (before.grants.reduce(function (acc, g) {
    if (g.role === 'store' && g.dimension === 'stores') g.value.forEach(function (v) { if (acc.indexOf(v) < 0) acc.push(v); });
    return acc;
  }, []));

  if (op === 'stores') {
    const stores = normalizeStores(body.value);
    const targets = grants.filter(function (g) {
      return g.account === id && g.role === 'store' && g.dimension === 'stores' &&
        g.active !== false &&
        (g.reason === '本职' || String(g.reason || '').indexOf('运营官') >= 0);
    });
    if (!targets.length) throw new Error('该账号没有可维护的门店下单授权（本职/运营官），请联系管理员');
    targets[0].value = stores;
    targets[0].updatedAt = new Date().toISOString();
    writeJson(path.join(DATA, 'grants.json'), grants);
    return {
      ok: true, op: op, id: id,
      message: '已把「' + accounts[id].name + '」的可下单门店改为 ' + stores.length + ' 家',
      before: { stores: beforeStores },
      after: { stores: stores }
    };
  }

  if (op === 'active') {
    const active = !!body.value;
    const a = accounts[id];
    if (a.active !== active) {
      if (active && a.status === '停用') a.status = '在职';
      if (!active && a.status === '在职') a.status = '停用';
      a.active = active;
    }
    writeJson(path.join(DATA, 'accounts.json'), accounts);
    const after = snapshot(id, accounts, grants);
    return {
      ok: true, op: op, id: id,
      message: '已' + (active ? '启用' : '停用') + '账号「' + a.name + '」',
      before: { active: before.active, status: before.status },
      after: { active: after.active, status: after.status }
    };
  }

  if (op === 'wecom') {
    const userid = String(body.value || '').trim();
    if (!userid) {
      accounts[id].wecom_userid = '';
      accounts[id].userid_verified = false;
    } else {
      if (!USERID_RE.test(userid)) throw new Error('企微 userid 格式不正确（只 letters/digits/_.-，2-64 位）');
      accounts[id].wecom_userid = userid;
      accounts[id].userid_verified = true;
    }
    writeJson(path.join(DATA, 'accounts.json'), accounts);
    const after = snapshot(id, accounts, grants);
    return {
      ok: true, op: op, id: id,
      message: userid ? ('已给「' + accounts[id].name + '」绑定企微 userid：' + userid) : ('已清空「' + accounts[id].name + '」的企微 userid'),
      before: { wecom_userid: before.wecom_userid, userid_verified: before.userid_verified },
      after: { wecom_userid: after.wecom_userid, userid_verified: after.userid_verified }
    };
  }

  throw new Error('不支持的维护操作：' + op);
}

function reloadIndex(loadFn) { return loadFn(); }

module.exports = {
  ADMIN_ID: ADMIN_ID,
  assertAdmin: assertAdmin,
  list: list,
  apply: apply,
  normalizeStores: normalizeStores
};
