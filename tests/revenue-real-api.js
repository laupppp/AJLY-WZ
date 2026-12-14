/* 增值服务真实接口链路验证（对运行中的服务发 HTTP 请求）
 * 下单 -> 校验不占预算 -> 只有谢文涛可批 -> 审批通过 -> 全量回滚
 * 用法：node tests/revenue-real-api.js
 */
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const crypto = require('crypto');

const BASE = process.env.AJLY_SMOKE_BASE || 'http://127.0.0.1:3012';
const DATA = path.resolve(process.env.AJLY_DATA || path.join(__dirname, '..', '..', 'ajly-shared-data'));
const db = new DatabaseSync(path.join(DATA, 'shared.sqlite'), { timeout: 15000 });
// 服务进程同时在写库，回滚时容易撞锁；拉长等待并在冲突时重试
try { db.exec('PRAGMA busy_timeout = 15000'); } catch (e) { /* 忽略 */ }
const nowIso = () => new Date().toISOString();
const suffix = crypto.randomBytes(3).toString('hex');
let pass = 0, fail = 0;

function report(name, ok, detail) {
  if (ok) pass++; else fail++;
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? ' :: ' + detail : ''}`);
}

async function req(method, urlPath, opts) {
  const o = opts || {};
  const headers = {};
  if (o.token) headers.authorization = 'Bearer ' + o.token;
  let payload;
  if (o.body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(o.body);
  }
  const r = await fetch(BASE + urlPath, { method, headers, body: payload });
  const ct = r.headers.get('content-type') || '';
  const body = ct.includes('application/json') ? await r.json() : await r.text();
  return { status: r.status, body };
}

function sessionFor(account, createIfMissing) {
  const row = db.prepare('SELECT token FROM sessions WHERE account=? AND revoked=0 AND expiresAt>? ORDER BY createdAt DESC LIMIT 1')
    .get(account, nowIso());
  if (row) return row.token;
  if (!createIfMissing) return null;
  const token = 'rev-' + crypto.randomBytes(20).toString('base64url');
  db.prepare('INSERT INTO sessions (token,account,createdAt,expiresAt,revoked) VALUES (?,?,?,?,0)')
    .run(token, account, nowIso(), new Date(Date.now() + 3600e3).toISOString());
  createdSessions.push(token);
  return token;
}

const createdSessions = [];
let snapshot = null;

function takeSnapshot() {
  snapshot = {
    body: db.prepare('SELECT body FROM shared_state WHERE id=1').get().body,
    orders: db.prepare('SELECT id,rev,body FROM orders').all(),
    recons: db.prepare('SELECT id,body FROM recons').all(),
    auditMax: db.prepare('SELECT COALESCE(MAX(id),0) m FROM audit_log').get().m,
    mailRowMax: (() => { try { return db.prepare('SELECT COALESCE(MAX(rowid),0) m FROM mail_log').get().m; } catch (e) { return 0; } })()
  };
}

function restoreOnce() {
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM orders').run();
    const insO = db.prepare('INSERT INTO orders (id,rev,body) VALUES (?,?,?)');
    snapshot.orders.forEach(r => insO.run(r.id, r.rev, r.body));
    db.prepare('DELETE FROM recons').run();
    const insR = db.prepare('INSERT INTO recons (id,body) VALUES (?,?)');
    snapshot.recons.forEach(r => insR.run(r.id, r.body));
    db.prepare('DELETE FROM audit_log WHERE id > ?').run(snapshot.auditMax);
    try { db.prepare('DELETE FROM mail_log WHERE rowid > ?').run(snapshot.mailRowMax); } catch (e) { /* 表不存在 */ }
    db.prepare('UPDATE shared_state SET body = ? WHERE id = 1').run(snapshot.body);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch (x) { /* 事务已结束 */ } throw e; }
  createdSessions.forEach(t => db.prepare('DELETE FROM sessions WHERE token=?').run(t));
}

// 服务进程可能正持有写锁，锁冲突时重试，避免留下测试脏数据
function restore() {
  let lastErr = null;
  for (let i = 0; i < 6; i++) {
    try { restoreOnce(); console.log('-- 数据已回滚（订单/对账/审计/发信记录/临时会话全部还原）--'); return; }
    catch (e) {
      lastErr = e;
      if (!/locked|busy/i.test(e.message)) throw e;
      const wait = 400 + i * 400;
      console.log('   回滚遇锁，' + wait + 'ms 后重试（第 ' + (i + 1) + ' 次）');
      const until = Date.now() + wait;
      while (Date.now() < until) { /* 同步等待 */ }
    }
  }
  throw lastErr;
}

async function main() {
  console.log('== 增值服务真实接口链路验证 ==');
  console.log('目标:', BASE);

  const store = sessionFor('DuanBinqi', true);
  const region = sessionFor('WuLiangYan', true); // 第六战区负责人（DuanBinqi 门店所在战区）
  const central = sessionFor('LiHua', false);
  const approver = sessionFor('XieWenTao', true);
  if (!central) throw new Error('缺少普通中台会话，无法验证审批人隔离');

  takeSnapshot();

  try {
    // 取一个杜斌琪有权限的门店
    const grants = JSON.parse(require('fs').readFileSync(path.join(DATA, 'grants.json'), 'utf8'));
    const g = grants.find(x => x.account === 'DuanBinqi' && x.role === 'store' && x.active !== false);
    const storeName = g && g.value && g.value[0];
    report('门店账号有可用门店', !!storeName, storeName);

    // 1. 真实接口下单：增值服务套装 RV-001（纯色床笠），可选颜色，拆成两行不同颜色
    const input = {
      store: storeName,
      items: [
        { id: 'RV-001', qty: 2, options: { color: '棕色' } },
        { id: 'RV-001', qty: 3, options: { color: '米白色' } }
      ],
      details: { address: '接口验证-增值服务收货点', receiver: '验证员', phone: '13800138000', purpose: '增值服务接口验证' }
    };
    const created = await req('POST', '/api/action', {
      token: store,
      body: { calls: [{ name: 'createStoreOrder', args: [input] }] }
    });
    const st1 = created.body && created.body.state;
    const err1 = created.body && created.body.error;
    report('增值服务下单成功（HTTP 200 无 error）', created.status === 200 && !err1, err1 || ('revision=' + (st1 && st1.revision)));

    const orders = (st1 && st1.orders) || [];
    const o = orders.find(x => x.store === storeName && String(x.purpose || '').includes('增值服务接口验证'))
      || orders.filter(x => x.businessType === 'revenue').slice(-1)[0];
    report('订单存在且标记为增值服务', !!o && o.businessType === 'revenue', o ? o.id : '未找到');
    if (!o) throw new Error('下单后未找到订单，终止后续验证');

    report('初始状态为 order-review（先经战区）', o.status === 'order-review', o.status);
    report('purchaseType = revenue', o.purchaseType === 'revenue', String(o.purchaseType));
    report('审批类型 = revenue', o.approvalType === 'revenue', String(o.approvalType));
    report('指定审批人 = XieWenTao', o.revenueApprover === 'XieWenTao' && o.approvalAssignee === 'XieWenTao', String(o.revenueApprover));
    report('订单行预算科目为空（不占门店预算）',
      (o.items || []).every(it => !it.budgetItem), JSON.stringify((o.items || []).map(it => it.budgetItem)));
    report('无超预算标记', !o.overBudget && !o.overReason, 'overBudget=' + o.overBudget);

    // 同一商品按颜色拆成两行：行键唯一、金额按行累计
    const lines = o.items || [];
    report('同商品按颜色拆成两行', lines.length === 2, '行数=' + lines.length);
    report('每行都记录了所选颜色',
      lines.length === 2 && lines.every(x => x.options && x.options.color) &&
      lines.map(x => x.options.color).join(',') === '棕色,米白色',
      lines.map(x => x.optionsText || '(空)').join(' / '));
    report('订单行键唯一', lines.length === 2 && lines[0].lineKey !== lines[1].lineKey,
      lines.map(x => x.lineKey).join(' | '));
    report('金额按两行累计（¥21 × 5）', Number(o.total) === 105, 'total=' + o.total);

    // 2. 战区负责人先审核，进入增值服务审批节点
    const zoneApproved = await req('POST', '/api/action', {
      token: region,
      body: { calls: [{ name: 'approveOrder', args: [{ orderId: o.id, stage: 'order-review', pass: true }] }] }
    });
    const stZone = zoneApproved.body && zoneApproved.body.state;
    const errZone = zoneApproved.body && zoneApproved.body.error;
    const oZone = (stZone && stZone.orders || []).find(x => x.id === o.id);
    report('战区负责人审核通过，转入 revenue-approval',
      zoneApproved.status === 200 && !errZone && oZone && oZone.status === 'revenue-approval',
      errZone || (oZone ? oZone.status : '订单不可见'));

    // 3. 普通中台不能批（指定审批人隔离）
    const denied = await req('POST', '/api/action', {
      token: central,
      body: { calls: [{ name: 'approveOrder', args: [{ orderId: o.id, stage: 'revenue-approval', pass: true }] }] }
    });
    const denyErr = denied.body && denied.body.error;
    report('普通中台审批被拒', !!denyErr && /指定审批人/.test(denyErr), denyErr || '未被拒绝');

    // 4. 谢文涛可以批
    const approved = await req('POST', '/api/action', {
      token: approver,
      body: { calls: [{ name: 'approveOrder', args: [{ orderId: o.id, stage: 'revenue-approval', pass: true }] }] }
    });
    const st2 = approved.body && approved.body.state;
    const err2 = approved.body && approved.body.error;
    const o2 = (st2 && st2.orders || []).find(x => x.id === o.id);
    report('谢文涛审批通过', approved.status === 200 && !err2 && o2 && o2.status === 'supplier',
      err2 || (o2 ? o2.status : '订单不可见'));
    report('审批后进入供应商待接单', !!o2 && o2.centralApproved === true, o2 ? String(o2.centralApproved) : '');

    // 5. 预算未被占用：对比下单前后 shared_state 的 budget/baseUsed
    const bodyBefore = JSON.parse(snapshot.body);
    const bodyAfter = JSON.parse(db.prepare('SELECT body FROM shared_state WHERE id=1').get().body);
    report('门店预算池金额未变化',
      JSON.stringify(bodyBefore.budgetConfig || {}) === JSON.stringify(bodyAfter.budgetConfig || {}) && bodyBefore.baseUsed === bodyAfter.baseUsed,
      'baseUsed ' + bodyBefore.baseUsed + ' -> ' + bodyAfter.baseUsed);

  } finally {
    restore();
  }

  db.close();
  console.log(`\n== 结果: 通过 ${pass} / 失败 ${fail} ==`);
  if (fail) process.exitCode = 1;
}

main().catch(e => {
  console.error('验证脚本异常:', e.stack || e.message);
  if (snapshot) { try { restore(); } catch (x) { console.error('回滚失败:', x.message); } }
  try { db.close(); } catch (e2) { /* ignore */ }
  process.exitCode = 1;
});
