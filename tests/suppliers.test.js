const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const suppliers = require('../server/suppliers');
const notify = require('../server/notify');

function newDB() {
  const db = new DatabaseSync(':memory:');
  suppliers.ensureSchema(db);
  return db;
}
const central = { id: 'LiuPeng', role: 'central' };
const store = { id: 'S1', role: 'store' };

test('1. 邮箱格式与多地址解析', () => {
  assert.equal(suppliers.validEmail('a@b.com'), true);
  assert.equal(suppliers.validEmail('a@b'), false);
  assert.equal(suppliers.validEmail(''), false);
  assert.deepEqual(suppliers.parseEmails('a@b.com; c@d.com，e@f.com'), ['a@b.com', 'c@d.com', 'e@f.com']);
});

test('2. 仅中台可维护邮箱台账', () => {
  const db = newDB();
  assert.throws(() => suppliers.put(db, store, { supplier: 'S', email: 'a@b.com' }), /仅中台/);
  assert.throws(() => suppliers.remove(db, store, 'S'), /仅中台/);
});

test('3. 邮箱增删改查与启停', () => {
  const db = newDB();
  const rec = suppliers.put(db, central, { supplier: '广告印刷供应商', email: 'print@sup.com', cc: 'cc@sup.com', contact: '张经理' });
  assert.equal(rec.email, 'print@sup.com');
  assert.equal(rec.enabled, true);
  assert.equal(suppliers.get(db, '广告印刷供应商').contact, '张经理');
  suppliers.put(db, central, { supplier: '广告印刷供应商', email: 'new@sup.com', enabled: false });
  const off = suppliers.get(db, '广告印刷供应商');
  assert.equal(off.email, 'new@sup.com');
  assert.equal(off.enabled, false);
  assert.equal(suppliers.recipientFor(db, '广告印刷供应商'), null, '停用后不返回收件人');
  suppliers.remove(db, central, '广告印刷供应商');
  assert.equal(suppliers.get(db, '广告印刷供应商'), null);
  db.close();
});

test('4. 非法邮箱被拒绝', () => {
  const db = newDB();
  assert.throws(() => suppliers.put(db, central, { supplier: 'S', email: 'bad-email' }), /邮箱格式/);
  assert.throws(() => suppliers.put(db, central, { supplier: 'S', email: 'a@b.com', cc: 'not-an-email' }), /抄送邮箱/);
  db.close();
});

test('4b. 收件邮箱支持多个（逗号/分号分隔），抄送可配置', () => {
  const db = newDB();
  const rec = suppliers.put(db, central, {
    supplier: 'S-多邮箱',
    email: 'a@b.com, c@d.com；e@f.com',
    cc: 'cc1@b.com, cc2@b.com',
    contact: '对接人'
  });
  assert.deepEqual(suppliers.parseEmails(rec.email), ['a@b.com', 'c@d.com', 'e@f.com'], '多个收件邮箱被规范化存储');
  assert.deepEqual(suppliers.parseEmails(rec.cc), ['cc1@b.com', 'cc2@b.com'], '多个抄送邮箱被规范化存储');
  const r = suppliers.recipientFor(db, 'S-多邮箱');
  assert.deepEqual(r.to, ['a@b.com', 'c@d.com', 'e@f.com']);
  assert.deepEqual(r.cc, ['cc1@b.com', 'cc2@b.com']);
  // 其中一个邮箱格式错误时整体拒绝
  assert.throws(() => suppliers.put(db, central, { supplier: 'S-坏', email: 'a@b.com, bad-email' }), /邮箱格式/);
  db.close();
});

test('5. 发信去重与记录', () => {
  const db = newDB();
  assert.equal(suppliers.alreadySent(db, 'PO-1', 'supplier'), false);
  suppliers.logSend(db, { orderId: 'PO-1', event: 'supplier', supplier: 'S', to: ['a@b.com'], subject: 'x', status: 'ok' });
  assert.equal(suppliers.alreadySent(db, 'PO-1', 'supplier'), true);
  assert.equal(suppliers.alreadySent(db, 'PO-2', 'supplier'), false);
  const failed = db.prepare("SELECT id FROM mail_log WHERE status='error'").all();
  assert.equal(failed.length, 0);
  suppliers.logSend(db, { orderId: 'PO-2', event: 'supplier', supplier: 'S', to: [], status: 'error', error: 'boom' });
  assert.equal(suppliers.alreadySent(db, 'PO-2', 'supplier'), false, '失败的不算已发送');
  assert.equal(suppliers.logs(db, 10).length, 2);
  db.close();
});

test('6. 通知内容：供应商拆分明细与文案', () => {
  const order = {
    id: 'PO-100', store: '安居瑞龙苑店', receiver: '李四', phone: '13800138000',
    address: 'xx路1号', due: '2026-12-20', purpose: '门店日常运营', total: 320, note: '加急',
    items: [
      { id: 'AD-006', name: '宣传海报', supplier: '广告印刷供应商', spec: 'A3', unit: '张', qty: 10, price: 20 },
      { id: 'OP-001', name: '充电宝', supplier: '运营物资供应商（演示）', spec: '20000毫安', unit: '个', qty: 1, price: 120 }
    ],
    customs: { 'AD-006': { size: 'A3', craft: '覆膜', uploads: [] } }
  };
  assert.deepEqual(notify.suppliersOf(order), ['广告印刷供应商', '运营物资供应商（演示）']);
  const lines = notify.linesOf(order, '广告印刷供应商');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].custom.includes('尺寸 A3'), true);
  const body = notify.buildBody(order, '广告印刷供应商', lines, 1, '张经理');
  assert.match(body, /张经理，您好/);
  assert.match(body, /PO-100/);
  assert.match(body, /宣传海报/);
  assert.equal(body.includes('充电宝'), false, '只列本供应商的货品');
  assert.match(body, /¥320\.00/);
  assert.match(body, /源文件已随邮件附上/);
  assert.match(body, /【收货信息】/);
  assert.match(body, /【下单物资】/);
  assert.equal(body.includes('期望到货'), false, '纯文本版不展示期望到货');
  assert.equal(body.includes('用途'), false, '纯文本版不展示采购用途');

  const html = notify.buildHtmlBody(order, lines, 1, '张经理', 0, '刘鹏');
  assert.match(html, /收货信息/);
  assert.match(html, /下单物资（共 1 项）/);
  assert.match(html, /<table/);
  assert.match(html, /宣传海报/);
  assert.match(html, /¥320\.00/);
  assert.match(html, /合同对接人：刘鹏/);
  assert.equal(html.includes('充电宝'), false, '表格版只列本供应商的货品');
  assert.equal(html.includes('期望到货'), false, '表格版不展示期望到货');
  assert.equal(html.includes('用途'), false, '表格版不展示采购用途');
  assert.equal(html.includes('13800138000'), true, '表格版含联系电话');
  assert.match(body, /安排备货发货/);
  assert.match(body, /物流单号/);
  assert.equal(body.includes('登录采购系统接单'), false, '纯文本版不再要求登录系统');
  assert.match(html, /安排备货发货/);
  assert.match(html, /物流单号/);
  assert.equal(html.includes('登录采购系统接单'), false, '表格版不再要求登录系统');
  assert.match(notify.withContactSignature('正文', '谢文涛', '发货相关事宜亦可与运营管理部联系'), /发货相关事宜亦可与运营管理部联系/);
});

test('7. 取消通知正文与对账单 CSV 附件生成', () => {
  const cancelText = notify.buildCancelBody(
    { id: 'SQ-9999', store: '萃云阁店' },
    '运营物资供应商（演示）',
    [{ name: '抽纸', spec: '200抽', unit: '箱', qty: 3 }],
    '张经理',
    '门店重复下单'
  );
  assert.ok(cancelText.includes('已取消'));
  assert.ok(cancelText.includes('门店重复下单'));
  assert.ok(cancelText.includes('抽纸'));

  const csvBuf = notify.buildReconCsv({
    id: 'DZ-202601',
    lines: [{ order: 'SQ-9999', store: '萃云阁店', name: '抽纸', spec: '200抽', n: 3, price: 25, amount: 75 }]
  });
  const csvStr = csvBuf.toString('utf8');
  assert.ok(csvStr.startsWith('\uFEFF订单号,门店/部门'));
  assert.ok(csvStr.includes('SQ-9999,萃云阁店,抽纸,200抽,3,25.00,75.00'));
});

test('8. 每日汇总发单邮件正文与 CSV 明细生成', () => {
  const orders = [
    {
      id: 'SQ-1001',
      createdAt: '2026-12-10T09:00:00.000Z',
      store: '萃云阁店',
      zone: '第一战区',
      receiver: '张店长',
      phone: '13800138000',
      address: '深圳市南山区',
      due: '2026-12-12',
      items: [{ id: 'OP-001', supplier: '运营物资供应商（演示）', name: '抽纸', category: '日用品', spec: '200抽', unit: '箱', qty: 2, price: 125 }]
    }
  ];
  const csv = notify.buildDigestCsv('运营物资供应商（演示）', orders).toString('utf8');
  assert.ok(csv.startsWith('\uFEFF序号,下单日期,战区,门店名称'));
  assert.ok(csv.includes('物资类型'));
  assert.ok(csv.includes('尺码和颜色备注项'));
  assert.ok(csv.includes('采购单价（自动计算）'));
  assert.ok(csv.includes('总计（自动计算）'));
  assert.ok(csv.includes('SQ-1001'));
  assert.ok(csv.includes('第一战区'));
  assert.ok(csv.includes('日用品'));
  assert.ok(csv.includes('250.00'));
  assert.ok(csv.includes('快递公司,快递单号'));

  const body = notify.buildDigestBody('运营物资供应商（演示）', orders, 0, '李经理', 0, '2026-12-11');
  assert.ok(body.includes('2026-12-11'));
  assert.ok(body.includes('共 1 笔订单'));
  assert.ok(body.includes('¥250.00'));

  const html = notify.buildDigestHtmlBody('运营物资供应商（演示）', orders, 0, '李经理', 0, '2026-12-11', '王对接');
  assert.ok(html.includes('<table'));
  assert.ok(html.includes('订单号'));
  assert.ok(html.includes('SQ-1001'));
  assert.ok(html.includes('抽纸'));
  assert.ok(html.includes('¥250.00'));
  assert.ok(html.includes('本批汇总金额'));
  assert.ok(html.includes('王对接'));

  const buf = notify.buildDigestXlsx('运营物资供应商（演示）', orders);
  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.slice(0, 4).toString('hex'), '504b0304', 'xlsx 是合法 ZIP 容器');
});

test('9. 汇总 CSV 包含快递回执列与到货异常邮件正文生成', () => {
  const csv = notify.buildDigestCsv('运营物资供应商（演示）', [{
    id: 'SQ-2001',
    store: '萃云阁店',
    items: [{ id: 'OP-001', supplier: '运营物资供应商（演示）', name: '抽纸', unit: '箱', qty: 1, price: 100 }]
  }]).toString('utf8');
  assert.ok(csv.includes('快递公司,快递单号'));

  const issueBody = notify.buildIssueBody(
    { id: 'SQ-2001', store: '萃云阁店', receiver: '张店长', phone: '13800138000' },
    '运营物资供应商（演示）',
    [{ name: '抽纸', spec: '200抽', unit: '箱', qty: 1 }],
    '李经理',
    '少发1箱',
    '张店长'
  );
  assert.ok(issueBody.includes('SQ-2001'));
  assert.ok(issueBody.includes('少发1箱'));
});

test('10. 印刷品画面来源与网盘链接随供应商邮件明细带出', () => {
  const lines = notify.linesOf({
    items: [{ id: 'AD-006', supplier: '广告印刷供应商（待确认）', name: '易拉宝', spec: '80×180cm', unit: '个', qty: 2, price: 45 }],
    customs: {
      'AD-006': { sourceMode: 'upload', size: '80×180cm 易拉宝', craft: '覆哑膜', cloudLink: 'https://pan.baidu.com/s/test 提取码 1234' }
    }
  }, '广告印刷供应商（待确认）');
  assert.equal(lines.length, 1);
  assert.ok(lines[0].custom.includes('尺寸 80×180cm 易拉宝'));
  assert.ok(lines[0].custom.includes('源文件网盘：https://pan.baidu.com/s/test 提取码 1234'));
});

test('11. 合同对接人按供应商匹配、抄送合并去重、正文署名', () => {
  // 注入合同 loader（模拟 app.js 接线）
  const contracts = [
    { id: 'HT-1', supplier: '深圳市宝株林云商实业发展有限公司', contact: '谢文涛', contactEmail: 'xie@szajly.com;xie@szajly.com' },
    { id: 'HT-2', supplier: '广告印刷供应商（待确认）', contact: '', contactEmail: '' }
  ];
  notify.setContractsLoader(function () { return contracts; });

  const ct = notify.contractContactFor('深圳市宝株林云商实业发展有限公司');
  assert.equal(ct.contact, '谢文涛');
  assert.deepEqual(ct.emails, ['xie@szajly.com'], '对接人邮箱去重');
  const none = notify.contractContactFor('未配置供应商');
  assert.equal(none.contact, '');
  assert.deepEqual(none.emails, []);

  // 合并供应商自带抄送与对接人邮箱，去重
  assert.deepEqual(
    notify.mergedCc(['xie@szajly.com', 'supplier-cc@x.com'], ct.emails),
    ['xie@szajly.com', 'supplier-cc@x.com']
  );
  assert.deepEqual(notify.mergedCc([], []), []);

  // 正文署名：有对接人才追加
  assert.ok(notify.withContactSignature('正文', '谢文涛').includes('合同对接人：谢文涛'));
  assert.equal(notify.withContactSignature('正文', ''), '正文');

  // 还原 loader，避免影响其它用例
  notify.setContractsLoader(function () { return []; });
});
