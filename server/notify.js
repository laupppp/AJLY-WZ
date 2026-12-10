/* 订单待接单通知：组装邮件正文 + 附件，发给供应商
 *
 * 触发：订单状态从审批态流转到 supplier / preparing（待接单/备货）
 * 去重：同一订单同一事件成功后写 mail_log，不重复发
 * 容错：发信失败只记日志，不抛给订单主流程
 */
const fs = require('node:fs');
const path = require('node:path');
const mailer = require('./mailer');
const suppliers = require('./suppliers');
const uploads = require('./uploads');

function esc(s) {
  return String(s === undefined || s === null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function money(n) { return Number(n || 0).toFixed(2); }

/* 该订单涉及哪些供应商 */
function suppliersOf(order) {
  const set = [];
  (order.items || []).forEach(function (it) {
    const s = String(it.supplier || '').trim();
    if (s && set.indexOf(s) < 0) set.push(s);
  });
  return set;
}

/* 该订单里属于某供应商的明细行 */
function linesOf(order, supplier) {
  const customs = order.customs || {};
  return (order.items || []).filter(function (it) {
    return String(it.supplier || '').trim() === supplier;
  }).map(function (it) {
    const c = customs[it.id];
    const extra = [];
    if (it.optionsText) extra.push(it.optionsText);
    if (c && c.size) extra.push('尺寸 ' + c.size);
    if (c && c.craft) extra.push('工艺 ' + c.craft);
    return {
      name: it.name,
      spec: it.spec || '',
      unit: it.unit || '',
      qty: it.qty || 0,
      price: it.price || 0,
      custom: extra.join('；')
    };
  });
}

const MAX_TOTAL_ATTACH_BYTES = 30 * 1024 * 1024; // 单封邮件附件总上限 30MB（避免 Base64 膨胀后被企业邮拒收）

/* 收集该供应商相关画面的源文件作为附件（只取 kind=source，避免重复发预览图） */
function attachmentsFor(DB, DATA, order, supplier) {
  const customs = order.customs || {};
  const items = (order.items || []).filter(function (it) {
    return String(it.supplier || '').trim() === supplier;
  });
  const out = [];
  let totalBytes = 0;
  let skipped = 0;
  const index = uploads.readIndex(DATA);
  items.forEach(function (it) {
    const c = customs[it.id];
    if (!c || !Array.isArray(c.uploads)) return;
    c.uploads.forEach(function (u) {
      if (u.kind !== 'source') return;
      const rec = index[u.uploadId];
      if (!rec) return;
      const fp = uploads.filePathFor(DATA, rec);
      try {
        if (!fs.existsSync(fp)) return;
        const stat = fs.statSync(fp);
        if (stat.size > 50 * 1024 * 1024 || totalBytes + stat.size > MAX_TOTAL_ATTACH_BYTES) {
          skipped += 1;
          return;
        }
        totalBytes += stat.size;
        out.push({
          filename: (it.name + '-' + (u.name || '源文件')).replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 80),
          content: fs.readFileSync(fp),
          contentType: uploads.contentTypeOf(rec)
        });
      } catch (e) { /* 读不到就跳过该附件，不影响发信 */ }
    });
  });
  out.skipped = skipped;
  return out;
}

function buildBody(order, supplier, lines, attachCount, contact, skippedCount) {
  const text = [];
  text.push((contact ? contact + '，您好：' : '您好：'));
  text.push('');
  text.push('有一笔新的采购订单需要贵司接单，请登录采购系统确认接单并安排发货。');
  text.push('');
  text.push('订单号：' + order.id);
  text.push('收货门店：' + (order.store || order.department || '-'));
  text.push('收货人：' + (order.receiver || '-') + '  ' + (order.phone || ''));
  text.push('收货地址：' + (order.address || '-'));
  text.push('期望到货：' + (order.due || '待确认'));
  text.push('用途：' + (order.purpose || '-'));
  text.push('本单金额：¥' + money(order.total));
  text.push('');
  text.push('货物明细：');
  lines.forEach(function (l, i) {
    text.push('  ' + (i + 1) + '. ' + l.name + ' ' + (l.spec ? '（' + l.spec + '）' : '') +
      ' × ' + l.qty + l.unit + ' @¥' + money(l.price) + (l.custom ? '；' + l.custom : ''));
  });
  text.push('');
  if (attachCount > 0) text.push('印刷品画面源文件已随邮件附上，共 ' + attachCount + ' 个，请注意查收。');
  if (skippedCount > 0) text.push('另有 ' + skippedCount + ' 个大体积源文件超过邮件附件上限，请登录采购系统订单详情页下载。');
  if (order.note) text.push('备注：' + order.note);
  text.push('');
  text.push('请在采购系统中完成接单与发货登记。如有疑问请联系运营管理部。');
  return text.join('\n');
}

/* 主入口：给某订单的供应商发通知
 * event: 'supplier' 待接单通知（默认）
 * force: true 时忽略去重（手动重发）
 */
async function notifySupplierOrder(DB, DATA, orderId, event, force) {
  const orders = loadOrders(DB);
  const order = orders.find(function (o) { return o.id === orderId; });
  if (!order) throw new Error('订单不存在：' + orderId);
  const ev = String(event || 'supplier');
  if (!force && suppliers.alreadySent(DB, orderId, ev)) {
    return { ok: true, skipped: true, reason: '已发送过，未重复发信' };
  }

  const names = suppliersOf(order);
  if (!names.length) return { ok: true, skipped: true, reason: '订单无供应商信息' };

  const results = [];
  for (const supplier of names) {
    const recipient = suppliers.recipientFor(DB, supplier);
    if (!recipient || !recipient.to.length) {
      suppliers.logSend(DB, { orderId: orderId, event: ev, supplier: supplier, to: [], subject: '', status: 'skipped', error: '未配置收件邮箱' });
      results.push({ supplier: supplier, ok: false, error: '未配置收件邮箱' });
      continue;
    }
    const lines = linesOf(order, supplier);
    const attachments = attachmentsFor(DB, DATA, order, supplier);
    const subject = '【采购下单通知】' + order.id + ' · ' + supplier;
    const body = buildBody(order, supplier, lines, attachments.length, recipient.contact, attachments.skipped || 0);
    try {
      await mailer.send(DATA, {
        to: recipient.to,
        cc: recipient.cc,
        subject: subject,
        text: body,
        attachments: attachments
      });
      suppliers.logSend(DB, { orderId: orderId, event: ev, supplier: supplier, to: recipient.to, subject: subject, status: 'ok' });
      results.push({ supplier: supplier, ok: true, to: recipient.to, attachments: attachments.length });
    } catch (e) {
      suppliers.logSend(DB, { orderId: orderId, event: ev, supplier: supplier, to: recipient.to, subject: subject, status: 'error', error: e.message });
      results.push({ supplier: supplier, ok: false, error: e.message });
    }
  }
  return { ok: true, results: results };
}

/* 从分表读取订单（与 app.js 的 load 保持一致的最小实现） */
let ordersLoader = null;
function setOrdersLoader(fn) { ordersLoader = fn; }
function loadOrders(DB) {
  if (ordersLoader) return ordersLoader();
  return DB.prepare('SELECT body FROM orders').all().map(function (r) { return JSON.parse(r.body); });
}

module.exports = {
  esc: esc,
  suppliersOf: suppliersOf,
  linesOf: linesOf,
  attachmentsFor: attachmentsFor,
  buildBody: buildBody,
  notifySupplierOrder: notifySupplierOrder,
  setOrdersLoader: setOrdersLoader
};
