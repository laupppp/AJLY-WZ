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
const xlsx = require('./xlsx');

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
    if (c && c.sourceMode === 'standard') extra.push('沿用公司标准画面');
    if (c && c.sourceMode === 'later') extra.push('待中台补传定稿');
    if (c && c.size) extra.push('尺寸 ' + c.size);
    if (c && c.craft) extra.push('工艺 ' + c.craft);
    if (c && c.cloudLink) extra.push('源文件网盘：' + c.cloudLink);
    return {
      name: it.name,
      category: it.category || '',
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

/* 下单通知纯文本正文：只保留供应商接单所需信息（联系人 / 地址 / 物资），老邮箱兜底用。
 * 期望到货、用途、备注不再展示；字段即使存在也不写入正文。 */
function buildBody(order, supplier, lines, attachCount, contact, skippedCount) {
  const text = [];
  text.push((contact ? contact + '，您好：' : '您好：'));
  text.push('');
  text.push('贵司有一笔新采购订单，请按下方明细尽快安排备货发货；发货后请在物流登记表填写快递公司与物流单号并反馈我司，以便跟踪到货进度。');
  text.push('');
  text.push('【收货信息】');
  text.push('下单门店：' + (order.store || order.department || '-'));
  text.push('收货人：' + (order.receiver || '-') + '  ' + (order.phone || ''));
  text.push('收货地址：' + (order.address || '-'));
  text.push('订单号：' + order.id);
  text.push('');
  text.push('【下单物资】共 ' + lines.length + ' 项');
  lines.forEach(function (l, i) {
    text.push('  ' + (i + 1) + '. ' + l.name + ' ' + (l.spec ? '（' + l.spec + '）' : '') +
      ' × ' + l.qty + l.unit + '  单价 ¥' + money(l.price) + (l.custom ? '；' + l.custom : ''));
  });
  text.push('');
  text.push('本单金额：¥' + money(order.total));
  if (attachCount > 0) text.push('印刷品画面源文件已随邮件附上，共 ' + attachCount + ' 个，请注意查收。');
  if (skippedCount > 0) text.push('另有 ' + skippedCount + ' 个大体积源文件超过邮件附件上限，需要时请回复本邮件向我司索取。');
  text.push('');
  text.push('如有疑问请回复本邮件或联系运营管理部，谢谢！');
  return text.join('\n');
}

/* 下单通知 HTML 正文（表格版）：收货信息区块 + 物资表格 + 金额。
 * 邮件客户端需内联样式、不用 CSS 变量，因此颜色写死为中性浅色，深浅主题邮箱均可读。
 * contractContact 由调用方传入合同对接人，末尾附署名。 */
function buildHtmlBody(order, lines, attachCount, contact, skippedCount, contractContact) {
  const cell = 'padding:8px;border:1px solid #e3e3e3;font-size:13px;';
  const th = cell + 'background:#f5f5f5;text-align:left;font-weight:600;';
  const info = [
    ['订单号', esc(order.id)],
    ['下单门店', esc(order.store || order.department || '-')],
    ['收货人', esc(order.receiver || '-')],
    ['联系电话', esc(order.phone || '-')],
    ['收货地址', esc(order.address || '-')]
  ].map(function (kv) {
    return '<tr><td style="padding:4px 10px 4px 0;color:#888;white-space:nowrap;width:74px">' + kv[0] +
      '</td><td style="padding:4px 0">' + kv[1] + '</td></tr>';
  }).join('');
  const rows = lines.map(function (l, i) {
    return '<tr>' +
      '<td style="' + cell + 'text-align:center;color:#999;width:30px">' + (i + 1) + '</td>' +
      '<td style="' + cell + '">' + esc(l.name) +
        (l.custom ? '<div style="color:#888;font-size:12px;margin-top:2px">' + esc(l.custom) + '</div>' : '') + '</td>' +
      '<td style="' + cell + '">' + esc(l.spec || '-') + '</td>' +
      '<td style="' + cell + 'text-align:right;white-space:nowrap">' + esc(l.qty) + ' ' + esc(l.unit) + '</td>' +
      '<td style="' + cell + 'text-align:right;white-space:nowrap">¥' + money(l.price) + '</td>' +
      '</tr>';
  }).join('');
  return '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',\'Microsoft YaHei\',sans-serif;font-size:14px;color:#333;line-height:1.6;max-width:640px">' +
    '<p style="margin:0 0 12px">' + (contact ? esc(contact) + '，您好：' : '您好：') + '</p>' +
    '<p style="margin:0 0 16px">贵司有一笔新采购订单，请按下方明细尽快安排备货发货；发货后请在物流登记表填写快递公司与物流单号并反馈我司，以便跟踪到货进度。</p>' +
    '<div style="background:#f7f7f7;border:1px solid #e3e3e3;border-radius:6px;padding:12px 14px;margin-bottom:16px">' +
      '<div style="font-weight:600;margin-bottom:6px">收货信息</div>' +
      '<table style="border-collapse:collapse;width:100%;font-size:13px">' + info + '</table>' +
    '</div>' +
    '<div style="font-weight:600;margin-bottom:8px">下单物资（共 ' + lines.length + ' 项）</div>' +
    '<table style="border-collapse:collapse;width:100%;font-size:13px">' +
      '<thead><tr>' +
        '<th style="' + th + 'text-align:center;width:30px">#</th>' +
        '<th style="' + th + '">物资名称</th>' +
        '<th style="' + th + '">规格</th>' +
        '<th style="' + th + 'text-align:right">数量</th>' +
        '<th style="' + th + 'text-align:right">单价</th>' +
      '</tr></thead><tbody>' + rows + '</tbody>' +
    '</table>' +
    '<p style="text-align:right;font-weight:600;margin:10px 0 16px">本单金额：¥' + money(order.total) + '</p>' +
    (attachCount > 0 ? '<p style="margin:0 0 8px;color:#666">印刷品画面源文件已随邮件附上，共 ' + attachCount + ' 个，请注意查收。</p>' : '') +
    (skippedCount > 0 ? '<p style="margin:0 0 8px;color:#666">另有 ' + skippedCount + ' 个大体积源文件超过邮件附件上限，需要时请回复本邮件向我司索取。</p>' : '') +
    (contractContact ? '<p style="margin:0 0 8px;color:#666">合同对接人：' + esc(contractContact) + '（发货相关事宜亦可与运营管理部联系）</p>' : '') +
    '<p style="margin:16px 0 0;color:#666">如有疑问请回复本邮件或联系运营管理部，谢谢！</p>' +
    '</div>';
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
    const ct = contractContactFor(supplier);
    const body = withContactSignature(buildBody(order, supplier, lines, attachments.length, recipient.contact, attachments.skipped || 0), ct.contact, '发货相关事宜亦可与运营管理部联系');
    const html = buildHtmlBody(order, lines, attachments.length, recipient.contact, attachments.skipped || 0, ct.contact);
    try {
      await mailer.send(DATA, {
        to: recipient.to,
        cc: mergedCc(recipient.cc, ct.emails),
        subject: subject,
        text: body,
        html: html,
        attachments: attachments
      });
      suppliers.logSend(DB, { orderId: orderId, event: ev, supplier: supplier, to: recipient.to, subject: subject, status: 'ok' });
      if (ev === 'supplier') markOrderMailSent(DB, orderId);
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

/* 合同 loader：由 app.js 注入，用于按供应商找到合同对接人并抄送。
 * 合同数据仍存于 shared_state.body.contracts，改动只在发信侧读取，不新增表。 */
let contractsLoader = null;
function setContractsLoader(fn) { contractsLoader = fn; }
function loadContracts() {
  if (contractsLoader) { try { return contractsLoader() || []; } catch (e) { return []; } }
  return [];
}

/* 按供应商名匹配合同，返回 { contact, emails }；emails 去重。 */
function contractContactFor(supplier) {
  const name = String(supplier || '').trim();
  const list = loadContracts();
  const c = list.filter(function (x) {
    return x && String(x.supplier || '').trim() === name;
  })[0];
  if (!c) return { contact: '', emails: [] };
  const emails = String(c.contactEmail || '')
    .split(/[,;，；\s]+/).map(function (x) { return x.trim(); })
    .filter(function (x, i, arr) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x) && arr.indexOf(x) === i; });
  return { contact: String(c.contact || ''), emails: emails };
}

/* 合并供应商自带抄送与合同对接人邮箱，去重 */
function mergedCc(supplierCc, contactEmails) {
  const out = [];
  (supplierCc || []).concat(contactEmails || []).forEach(function (x) {
    const v = String(x || '').trim();
    if (v && out.indexOf(v) < 0) out.push(v);
  });
  return out;
}

/* 邮件正文末尾追加合同对接人署名，便于供应商与我方对接人对照核实。
 * hint 可覆盖括号内的提示语；不传时用通用文案，不影响取消/对账等其它邮件。 */
function withContactSignature(body, contact, hint) {
  const tail = hint || '如未收到订单请与运营管理部联系';
  return contact ? (String(body || '') + '\n\n合同对接人：' + contact + '（' + tail + '）') : body;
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
    const ct = contractContactFor(supplier);
    const body = withContactSignature(buildCancelBody(order, supplier, lines, recipient.contact, reason), ct.contact);
    try {
      await mailer.send(DATA, {
        to: recipient.to,
        cc: mergedCc(recipient.cc, ct.emails),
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
  const ct = contractContactFor(recon.supplier);
  await mailer.send(DATA, {
    to: recipient.to,
    cc: mergedCc(recipient.cc, ct.emails),
    subject: subject,
    text: withContactSignature(text, ct.contact),
    attachments: [{
      filename: recon.id + '-' + String(recon.supplier || '对账单').replace(/[\\/:*?"<>|\r\n]/g, '_') + '.csv',
      content: csvBuf,
      contentType: 'text/csv; charset=utf-8'
    }]
  });
  suppliers.logSend(DB, { orderId: recon.id, event: 'recon', supplier: recon.supplier, to: recipient.to, subject: subject, status: 'ok' });
  return { ok: true, to: recipient.to, reconId: recon.id };
}

/* 汇总附件 CSV：列结构对齐《安居乐寓增值服务物资采购下单》标准下单表，供应商可直接回填物流。
 * 序号 / 日期 / 战区 / 门店 / 物资类型 / 物资名称 / 尺码颜色备注 / 采购单价 / 采购数量 /
 * 总计 / 收货地址 / 收货人 / 联系电话 / 备注 + 末尾追加：订单号 / 快递公司 / 快递单号（回执用）。 */
function buildDigestCsv(supplier, orders) {
  const rows = [[
    '序号', '下单日期', '战区', '门店名称', '物资类型', '物资名称', '尺码和颜色备注项',
    '采购单价（自动计算）', '采购数量', '总计（自动计算）', '收货地址', '收货人', '联系电话', '备注',
    '订单号', '快递公司', '快递单号'
  ]];
  let seq = 0;
  let totalQty = 0;
  let totalAmt = 0;
  (orders || []).forEach(function (o) {
    const ls = linesOf(o, supplier);
    const date = (o.createdAt || o.stageStartedAt || o.created || '').slice(0, 10);
    ls.forEach(function (l) {
      seq += 1;
      const q = Number(l.qty || 0);
      const amt = q * Number(l.price || 0);
      totalQty += q;
      totalAmt += amt;
      rows.push([
        seq,
        date,
        o.zone || o.region || '',
        o.store || o.department || '',
        l.category || '',
        l.name || '',
        [l.spec, l.custom].filter(Boolean).join('；'),
        money(l.price),
        l.qty,
        money(amt),
        o.address || '',
        o.receiver || '',
        o.phone || '',
        o.note || '',
        o.id || '',
        '',
        ''
      ]);
    });
  });
  if (seq > 0) {
    rows.push(['合计', '', '', '', '', '共 ' + seq + ' 项明细', '', '', totalQty, money(totalAmt), '', '', '', '', '', '', '']);
  }
  const csv = rows.map(function (r) {
    return r.map(function (cell) {
      const s = String(cell === undefined || cell === null ? '' : cell);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',');
  }).join('\r\n');
  return Buffer.from('\uFEFF' + csv, 'utf8');
}

function buildDigestBody(supplier, orders, attachCount, contact, skippedCount, dateLabel) {
  const text = [];
  text.push((contact ? contact + '，您好：' : '您好：'));
  text.push('');
  text.push('以下为 ' + (dateLabel || '今日') + ' 汇总的采购下单明细（共 ' + orders.length + ' 笔订单），请查收并安排备货发货：');
  text.push('');
  let totalAmt = 0;
  orders.forEach(function (o, idx) {
    const ls = linesOf(o, supplier);
    const subAmt = ls.reduce(function (s, l) { return s + Number(l.qty || 0) * Number(l.price || 0); }, 0);
    totalAmt += subAmt;
    text.push((idx + 1) + '. 订单号：' + o.id + ' | 收货方：' + (o.store || o.department || '-') + ' | 金额：¥' + money(subAmt));
    text.push('   收货人：' + (o.receiver || '-') + ' ' + (o.phone || '') + ' | 地址：' + (o.address || '-'));
    ls.forEach(function (l) {
      text.push('   - ' + l.name + (l.spec ? '（' + l.spec + '）' : '') + ' × ' + l.qty + l.unit + (l.custom ? '；' + l.custom : ''));
    });
  });
  text.push('');
  text.push('本批汇总金额：¥' + money(totalAmt));
  text.push('详细下单明细见附件 Excel 表格；发货后请在附件表格末尾「配送方式」「快递单号」两列填写并回传我司，以便跟踪到货进度。');
  if (attachCount > 0) text.push('随邮件附上印刷品画面源文件共 ' + attachCount + ' 个，请注意查收。');
  if (skippedCount > 0) text.push('另有 ' + skippedCount + ' 个大体积源文件超过邮件附件上限，请联系运营管理部获取。');
  text.push('');
  text.push('如有疑问请直接回复邮件或联系运营管理部。');
  return text.join('\n');
}

/* 每日汇总邮件 HTML 正文（表格版）：每个订单一个区块，含收货信息 + 商品明细表格。
 * 与逐单 buildHtmlBody 样式一致；邮件客户端内联样式，颜色写死为中性浅色。 */
function buildDigestHtmlBody(supplier, orders, attachCount, contact, skippedCount, dateLabel, contractContact) {
  const cell = 'padding:8px;border:1px solid #e3e3e3;font-size:13px;';
  const th = cell + 'background:#f5f5f5;text-align:left;font-weight:600;';
  let totalAmt = 0;
  const sections = orders.map(function (o, idx) {
    const ls = linesOf(o, supplier);
    const subAmt = ls.reduce(function (s, l) { return s + Number(l.qty || 0) * Number(l.price || 0); }, 0);
    totalAmt += subAmt;
    const info = [
      ['收货方', esc(o.store || o.department || '-')],
      ['收货人', esc(o.receiver || '-')],
      ['联系电话', esc(o.phone || '-')],
      ['收货地址', esc(o.address || '-')]
    ];
    const infoTable = function (rows) {
      return '<table style="border-collapse:collapse;width:100%;font-size:13px">' + rows.map(function (kv) {
        return '<tr><td style="padding:3px 10px 3px 0;color:#888;white-space:nowrap;width:60px">' + kv[0] +
          '</td><td style="padding:3px 0">' + kv[1] + '</td></tr>';
      }).join('') + '</table>';
    };
    const rows = ls.map(function (l, i) {
      return '<tr>' +
        '<td style="' + cell + 'text-align:center;color:#999;white-space:nowrap">' + (i + 1) + '</td>' +
        '<td style="' + cell + 'word-break:break-all">' + esc(l.name) +
          (l.custom ? '<div style="color:#888;font-size:12px;margin-top:2px">' + esc(l.custom) + '</div>' : '') + '</td>' +
        '<td style="' + cell + 'word-break:break-all;color:#555">' + esc(l.spec || '-') + '</td>' +
        '<td style="' + cell + 'text-align:right;white-space:nowrap">' + esc(l.qty) + ' ' + esc(l.unit) + '</td>' +
        '<td style="' + cell + 'text-align:right;white-space:nowrap">¥' + money(l.price) + '</td>' +
        '<td style="' + cell + 'text-align:right;white-space:nowrap;font-weight:600">¥' + money(Number(l.qty || 0) * Number(l.price || 0)) + '</td>' +
        '</tr>';
    }).join('');
    return '<div style="border:1px solid #e3e3e3;border-radius:6px;padding:12px 14px;margin-bottom:14px">' +
      '<table style="border-collapse:collapse;width:100%;margin-bottom:8px"><tr>' +
        '<td style="font-weight:600;font-size:14px;color:#222">' + (idx + 1) + '. 订单号：' + esc(o.id) + '</td>' +
        '<td style="text-align:right;font-weight:600;font-size:14px;color:#1677ff;white-space:nowrap">金额：¥' + money(subAmt) + '</td>' +
      '</tr></table>' +
      '<table style="border-collapse:collapse;width:100%;font-size:13px;margin-bottom:10px"><tr>' +
        '<td style="width:50%;vertical-align:top;padding-right:12px">' + infoTable(info.slice(0, 2)) + '</td>' +
        '<td style="width:50%;vertical-align:top;padding-left:12px">' + infoTable(info.slice(2)) + '</td>' +
      '</tr></table>' +
      '<table style="border-collapse:collapse;width:100%;table-layout:fixed;font-size:13px">' +
        '<colgroup>' +
          '<col style="width:46px">' +
          '<col style="width:32%">' +
          '<col style="width:26%">' +
          '<col style="width:12%">' +
          '<col style="width:14%">' +
          '<col style="width:16%">' +
        '</colgroup>' +
        '<thead><tr>' +
          '<th style="' + th + 'text-align:center;white-space:nowrap">序号</th>' +
          '<th style="' + th + '">物资名称</th>' +
          '<th style="' + th + '">规格</th>' +
          '<th style="' + th + 'text-align:right;white-space:nowrap">数量</th>' +
          '<th style="' + th + 'text-align:right;white-space:nowrap">单价</th>' +
          '<th style="' + th + 'text-align:right;white-space:nowrap">小计</th>' +
        '</tr></thead><tbody>' + rows + '</tbody>' +
      '</table>' +
    '</div>';
  }).join('');
  return '<div style="font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',\'Microsoft YaHei\',sans-serif;font-size:14px;color:#333;line-height:1.6;max-width:680px">' +
    '<p style="margin:0 0 12px">' + (contact ? esc(contact) + '，您好：' : '您好：') + '</p>' +
    '<p style="margin:0 0 16px">以下为 ' + esc(dateLabel || '今日') + ' 汇总的采购下单明细（共 ' + orders.length + ' 笔订单），请查收并安排备货发货：</p>' +
    sections +
    '<p style="text-align:right;font-weight:600;margin:6px 0 16px">本批汇总金额：¥' + money(totalAmt) + '</p>' +
    '<p style="margin:0 0 8px;color:#666">详细下单明细见附件 Excel 表格；发货后请在附件表格末尾「配送方式」「快递单号」两列填写并回传我司，以便跟踪到货进度。</p>' +
    (attachCount > 0 ? '<p style="margin:0 0 8px;color:#666">随邮件附上印刷品画面源文件共 ' + attachCount + ' 个，请注意查收。</p>' : '') +
    (skippedCount > 0 ? '<p style="margin:0 0 8px;color:#666">另有 ' + skippedCount + ' 个大体积源文件超过邮件附件上限，请联系运营管理部获取。</p>' : '') +
    (contractContact ? '<p style="margin:0 0 8px;color:#666">合同对接人：' + esc(contractContact) + '（发货相关事宜亦可与运营管理部联系）</p>' : '') +
    '<p style="margin:16px 0 0;color:#666">如有疑问请直接回复邮件或联系运营管理部。</p>' +
    '</div>';
}

/* 汇总附件 Excel：套用《安居乐寓增值服务物资采购下单》门店下单表模板（配色/列宽/数字格式），
 * 「订单号」置于序号之后便于追溯，末尾两列「配送方式」「快递单号」留给供应商发货后回填回传。
 * CSV 保留作回执/兼容用途，邮件实际附件用此 xlsx。 */
const DIGEST_HEADERS = [
  '序号', '订单号', '下单日期（必填）', '战区（必填）', '门店名称（必填）', '物资类型（必填）', '物资名称（必填）',
  '尺码和颜色备注项（根据G列提示）', '采购单价（自动计算）', '采购数量（必填）', '总计（自动计算）',
  '收货地址（必填）', '收货人（必填）', '联系电话（必填）', '备注', '配送方式', '快递单号'
];
// I 采购单价 / K 总计 两位小数，J 采购数量整数
const DIGEST_NUM_STYLES = { 8: 'money', 9: 'int', 10: 'money' };

function buildDigestXlsx(supplier, orders) {
  const rows = [];
  let seq = 0, totalQty = 0, totalAmt = 0;
  (orders || []).forEach(function (o) {
    const ls = linesOf(o, supplier);
    const date = (o.createdAt || o.stageStartedAt || o.created || '').slice(0, 10);
    ls.forEach(function (l) {
      seq += 1;
      const q = Number(l.qty || 0);
      const amt = q * Number(l.price || 0);
      totalQty += q;
      totalAmt += amt;
      rows.push({
        cells: [
          seq, o.id || '', date, o.zone || o.region || '', o.store || o.department || '',
          l.category || '', l.name || '', [l.spec, l.custom].filter(Boolean).join('；'),
          Number(l.price || 0), q, amt,
          o.address || '', o.receiver || '', o.phone || '', o.note || '', '', ''
        ]
      });
    });
  });
  if (seq > 0) {
    rows.push({
      __total: true,
      cells: ['合计', '', '', '', '', '', '共 ' + seq + ' 项明细', '', '', totalQty, money(totalAmt), '', '', '', '', '', '']
    });
  }
  return xlsx.buildWorkbook(DIGEST_HEADERS, rows, DIGEST_NUM_STYLES);
}

function markOrderMailSent(DB, orderId) {
  try {
    const row = DB.prepare('SELECT body FROM orders WHERE id = ?').get(orderId);
    if (!row) return;
    const o = JSON.parse(row.body);
    o.mailSentAt = o.mailSentAt || new Date().toISOString();
    DB.prepare('UPDATE orders SET body = ? WHERE id = ?').run(JSON.stringify(o), orderId);
  } catch (e) { /* ignore in unit tests */ }
}

async function notifySupplierDailyDigest(DB, DATA, opts) {
  const o = opts || {};
  const force = !!o.force;
  const activeStatuses = ['supplier', 'preparing', 'delivering', 'delivered', 'partial'];
  const orders = loadOrders(DB).filter(function (ord) {
    if (activeStatuses.indexOf(ord.status) < 0) return false;
    if (!force && suppliers.alreadySent(DB, ord.id, 'supplier')) return false;
    return true;
  });
  const dateLabel = new Date().toISOString().slice(0, 10);
  if (!orders.length) return { ok: true, date: dateLabel, orderCount: 0, results: [] };

  const bySupplier = {};
  orders.forEach(function (ord) {
    suppliersOf(ord).forEach(function (sup) {
      if (!bySupplier[sup]) bySupplier[sup] = [];
      bySupplier[sup].push(ord);
    });
  });

  const results = [];
  for (const supplier of Object.keys(bySupplier)) {
    const supOrders = bySupplier[supplier];
    const recipient = suppliers.recipientFor(DB, supplier);
    if (!recipient || !recipient.to.length) {
      results.push({ supplier: supplier, ok: false, error: '未配置收件邮箱', count: supOrders.length });
      continue;
    }
    const xlsxBuf = buildDigestXlsx(supplier, supOrders);
    const attachments = [{
      filename: '采购下单汇总-' + dateLabel + '-' + supplier.replace(/[\\/:*?"<>|\r\n]/g, '_') + '.xlsx',
      content: xlsxBuf,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    }];
    let totalBytes = xlsxBuf.length;
    let attachCount = 0;
    let skippedCount = 0;
    supOrders.forEach(function (ord) {
      const list = attachmentsFor(DB, DATA, ord, supplier);
      skippedCount += (list.skipped || 0);
      list.forEach(function (att) {
        if (totalBytes + att.content.length > MAX_TOTAL_ATTACH_BYTES) {
          skippedCount += 1;
          return;
        }
        totalBytes += att.content.length;
        attachments.push(att);
        attachCount += 1;
      });
    });
    const subject = '【每日采购下单汇总】' + dateLabel + ' · ' + supplier + '（共 ' + supOrders.length + ' 单）';
    const ct = contractContactFor(supplier);
    const body = withContactSignature(buildDigestBody(supplier, supOrders, attachCount, recipient.contact, skippedCount, dateLabel), ct.contact);
    const html = buildDigestHtmlBody(supplier, supOrders, attachCount, recipient.contact, skippedCount, dateLabel, ct.contact);
    try {
      await mailer.send(DATA, {
        to: recipient.to,
        cc: mergedCc(recipient.cc, ct.emails),
        subject: subject,
        text: body,
        html: html,
        attachments: attachments
      });
      supOrders.forEach(function (ord) {
        suppliers.logSend(DB, { orderId: ord.id, event: 'supplier', supplier: supplier, to: recipient.to, subject: subject, status: 'ok' });
        markOrderMailSent(DB, ord.id);
      });
      results.push({ supplier: supplier, ok: true, to: recipient.to, count: supOrders.length });
    } catch (e) {
      supOrders.forEach(function (ord) {
        suppliers.logSend(DB, { orderId: ord.id, event: 'supplier', supplier: supplier, to: recipient.to, subject: subject, status: 'error', error: e.message });
      });
      results.push({ supplier: supplier, ok: false, error: e.message, count: supOrders.length });
    }
  }
  return { ok: true, date: dateLabel, orderCount: orders.length, results: results };
}

function buildIssueBody(order, supplier, lines, contact, issueNote, reporterName) {
  const text = [];
  text.push((contact ? contact + '，您好：' : '您好：'));
  text.push('');
  text.push('以下采购订单收货时门店反馈存在异常，请协助核查处理：');
  text.push('');
  text.push('订单号：' + order.id);
  text.push('收货门店：' + (order.store || order.department || '-'));
  text.push('收货人：' + (order.receiver || '-') + '  ' + (order.phone || ''));
  text.push('反馈人：' + (reporterName || '-'));
  text.push('异常说明：' + (issueNote || '-'));
  text.push('');
  text.push('订单明细：');
  lines.forEach(function (l, i) {
    text.push('  ' + (i + 1) + '. ' + l.name + (l.spec ? '（' + l.spec + '）' : '') + ' × ' + l.qty + l.unit);
  });
  text.push('');
  text.push('请直接回复邮件或联系运营管理部处理，谢谢！');
  return text.join('\n');
}

async function notifySupplierIssue(DB, DATA, orderId, issueNote, reporterName) {
  const orders = loadOrders(DB);
  const order = orders.find(function (o) { return o.id === orderId; });
  if (!order) return { ok: true, skipped: true, reason: '订单不存在' };
  const names = suppliersOf(order);
  if (!names.length) return { ok: true, skipped: true, reason: '订单无供应商信息' };
  const results = [];
  for (const supplier of names) {
    const recipient = suppliers.recipientFor(DB, supplier);
    if (!recipient || !recipient.to.length) {
      results.push({ supplier: supplier, ok: false, error: '未配置收件邮箱' });
      continue;
    }
    const lines = linesOf(order, supplier);
    const subject = '【到货异常反馈】' + order.id + ' · ' + supplier;
    const ct = contractContactFor(supplier);
    const body = withContactSignature(buildIssueBody(order, supplier, lines, recipient.contact, issueNote, reporterName), ct.contact);
    try {
      await mailer.send(DATA, {
        to: recipient.to,
        cc: mergedCc(recipient.cc, ct.emails),
        subject: subject,
        text: body
      });
      suppliers.logSend(DB, { orderId: orderId, event: 'issue', supplier: supplier, to: recipient.to, subject: subject, status: 'ok' });
      results.push({ supplier: supplier, ok: true, to: recipient.to });
    } catch (e) {
      suppliers.logSend(DB, { orderId: orderId, event: 'issue', supplier: supplier, to: recipient.to, subject: subject, status: 'error', error: e.message });
      results.push({ supplier: supplier, ok: false, error: e.message });
    }
  }
  return { ok: true, results: results };
}

module.exports = {
  esc: esc,
  suppliersOf: suppliersOf,
  linesOf: linesOf,
  attachmentsFor: attachmentsFor,
  buildBody: buildBody,
  buildHtmlBody: buildHtmlBody,
  buildCancelBody: buildCancelBody,
  buildReconCsv: buildReconCsv,
  buildDigestCsv: buildDigestCsv,
  buildDigestXlsx: buildDigestXlsx,
  buildDigestBody: buildDigestBody,
  buildDigestHtmlBody: buildDigestHtmlBody,
  buildIssueBody: buildIssueBody,
  notifySupplierOrder: notifySupplierOrder,
  notifySupplierCancel: notifySupplierCancel,
  notifySupplierRecon: notifySupplierRecon,
  notifySupplierDailyDigest: notifySupplierDailyDigest,
  notifySupplierIssue: notifySupplierIssue,
  setOrdersLoader: setOrdersLoader,
  setContractsLoader: setContractsLoader,
  contractContactFor: contractContactFor,
  mergedCc: mergedCc,
  withContactSignature: withContactSignature
};
