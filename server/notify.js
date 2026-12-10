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
  text.push('请在收到邮件后安排备货发货，如有疑问或需确认请直接回复邮件或联系运营管理部。');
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

/* 订单取消通知：已发给供应商的订单被取消时发邮件告知 */
function buildCancelBody(order, supplier, lines, contact, reason) {
  const text = [];
  text.push((contact ? contact + '，您好：' : '您好：'));
  text.push('');
  text.push('以下采购订单已取消，请停止备货/发货。如已发出请及时联系运营管理部沟通处理。');
  text.push('');
  text.push('订单号：' + order.id);
  text.push('收货门店：' + (order.store || order.department || '-'));
  if (reason) text.push('取消原因：' + reason);
  text.push('');
  text.push('涉及明细：');
  lines.forEach(function (l, i) {
    text.push('  ' + (i + 1) + '. ' + l.name + ' ' + (l.spec ? '（' + l.spec + '）' : '') + ' × ' + l.qty + l.unit);
  });
  text.push('');
  text.push('如有疑问请直接回复邮件或联系运营管理部。');
  return text.join('\n');
}

async function notifySupplierCancel(DB, DATA, orderId, reason) {
  const orders = loadOrders(DB);
  const order = orders.find(function (o) { return o.id === orderId; });
  if (!order) return { ok: true, skipped: true, reason: '订单不存在' };
  const ev = 'cancel';
  if (suppliers.alreadySent(DB, orderId, ev)) {
    return { ok: true, skipped: true, reason: '已发送过取消通知' };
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
    const subject = '【采购订单取消通知】' + order.id + ' · ' + supplier;
    const body = buildCancelBody(order, supplier, lines, recipient.contact, reason);
    try {
      await mailer.send(DATA, {
        to: recipient.to,
        cc: recipient.cc,
        subject: subject,
        text: body
      });
      suppliers.logSend(DB, { orderId: orderId, event: ev, supplier: supplier, to: recipient.to, subject: subject, status: 'ok' });
      results.push({ supplier: supplier, ok: true, to: recipient.to });
    } catch (e) {
      suppliers.logSend(DB, { orderId: orderId, event: ev, supplier: supplier, to: recipient.to, subject: subject, status: 'error', error: e.message });
      results.push({ supplier: supplier, ok: false, error: e.message });
    }
  }
  return { ok: true, results: results };
}

function buildReconCsv(recon) {
  const rows = [['订单号', '门店/部门', '物资名称', '规格', '数量', '单价', '金额']];
  (recon.lines || []).forEach(function (l) {
    rows.push([
      l.order || '',
      l.store || '',
      l.name || '',
      l.spec || '',
      l.n !== undefined ? l.n : '',
      l.price !== undefined ? money(l.price) : '',
      money(l.amount)
    ]);
  });
  const csv = rows.map(function (r) {
    return r.map(function (cell) {
      const s = String(cell === undefined || cell === null ? '' : cell);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',');
  }).join('\r\n');
  return Buffer.from('\uFEFF' + csv, 'utf8');
}

async function notifySupplierRecon(DB, DATA, recon) {
  if (!recon || !recon.id) throw new Error('缺少对账单信息');
  const recipient = suppliers.recipientFor(DB, recon.supplier);
  if (!recipient || !recipient.to.length) {
    throw new Error('供应商「' + recon.supplier + '」未配置收件邮箱');
  }
  const subject = '【采购对账单】' + recon.id + ' · ' + recon.supplier;
  const text = [
    (recipient.contact ? recipient.contact + '，您好：' : '您好：'),
    '',
    '现附上本期采购对账单明细，请查收核对：',
    '对账单号：' + recon.id,
    '对账周期：' + (recon.period || '-'),
    '明细条数：' + (recon.lines ? recon.lines.length : 0) + ' 条',
    '对账总额：¥' + money(recon.total),
    '',
    '详细明细见附件 CSV 表格。核对无误请直接回复邮件确认，如有差异请回复说明。'
  ].join('\n');
  const csvBuf = buildReconCsv(recon);
  await mailer.send(DATA, {
    to: recipient.to,
    cc: recipient.cc,
    subject: subject,
    text: text,
    attachments: [{
      filename: recon.id + '-' + String(recon.supplier || '对账单').replace(/[\\/:*?"<>|\r\n]/g, '_') + '.csv',
      content: csvBuf,
      contentType: 'text/csv; charset=utf-8'
    }]
  });
  suppliers.logSend(DB, { orderId: recon.id, event: 'recon', supplier: recon.supplier, to: recipient.to, subject: subject, status: 'ok' });
  return { ok: true, to: recipient.to, reconId: recon.id };
}

module.exports = {
  esc: esc,
  suppliersOf: suppliersOf,
  linesOf: linesOf,
  attachmentsFor: attachmentsFor,
  buildBody: buildBody,
  buildCancelBody: buildCancelBody,
  buildReconCsv: buildReconCsv,
  notifySupplierOrder: notifySupplierOrder,
  notifySupplierCancel: notifySupplierCancel,
  notifySupplierRecon: notifySupplierRecon,
  setOrdersLoader: setOrdersLoader
};
