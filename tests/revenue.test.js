const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../miniprogram/utils/domain');
const BUDGET = require('../miniprogram/data/budget');
const { SEED_STATE } = require('../miniprogram/data/seed');

const clone = (v) => JSON.parse(JSON.stringify(v));
const STORE = { id: 'TEST-STORE-A', name: '测试店长 A', role: 'store', zone: '第一战区', stores: ['安居瑞龙苑店'] };
const REGION = { id: 'TEST-REGION-A', name: '战区', role: 'region', zone: '第一战区', stores: [] };
const APPROVER = { id: 'XieWenTao', name: '谢文涛', role: 'central', department: '运营管理部', stores: [] };
const OTHER_CENTRAL = { id: 'LiHua', name: '李华', role: 'central', department: '运营管理部', stores: [] };

function freshState() {
  const st = clone(SEED_STATE);
  st.orders = [];
  st.recons = [];
  st.seq = 0;
  st.contracts = [{
    id: 'HT-TEST-REV', supplier: '深圳市宝株林云商实业发展有限公司',
    name: '增值服务合同', total: 1000, start: '2026-01-01', end: '2026-12-31', note: ''
  }];
  return st;
}

function orderInput(items, store) {
  return {
    store: store || '安居瑞龙苑店',
    items: items,
    details: { address: '门店自建仓', receiver: '店长', phone: '13800138000', purpose: '增值服务售卖备货' }
  };
}

// 床笠（RV-001）颜色选填、默认「随机」；这里用表格列明的色值下单
const COLOR = { color: '米白色' };

// 增值服务同样先过战区负责人，再由指定审批人谢文涛终审
function approveToSupplier(st, o) {
  if (o.status === 'order-review') {
    domain.approveOrder(st, REGION, { orderId: o.id, stage: 'order-review', pass: true });
  }
  if (o.status === 'revenue-approval') {
    domain.approveOrder(st, APPROVER, { orderId: o.id, stage: 'revenue-approval', pass: true });
  }
  assert.equal(o.status, 'supplier');
}

test('1. 增值服务商品不会被归入任何支出预算科目', () => {
  const st = freshState();
  const p = domain.catalogMapOf(st)['RV-001'];
  assert.ok(p, '增值服务商品应在目录里');
  assert.equal(p.businessType, 'revenue');
  assert.equal(BUDGET.isRevenue(p), true);
  assert.equal(BUDGET.itemOf(p), '');
  assert.equal(BUDGET.itemOf({ category: '增值服务' }), '');
  assert.equal(BUDGET.itemOf({ category: '陌生分类' }), 'customer', '普通商品仍走客诉兜底');
});

test('2. 增值服务试算不占门店预算、不超预算、先经战区再进中台审批', () => {
  const st = freshState();
  const q = domain.computeQuote(st, orderInput([{ id: 'RV-001', options: COLOR, qty: 10 }]));
  assert.equal(q.revenue, true);
  assert.equal(q.approver, 'XieWenTao');
  assert.deepEqual(q.budgetItems, []);
  assert.equal(q.overAmount, 0);
  assert.equal(q.overBudget, false);
  assert.equal(q.hardOver, false);
  assert.equal(q.tier, 'revenue');
  assert.equal(q.nextStep, 'order-review');
  assert.equal(q.approvalType, 'revenue');
  assert.equal(q.approvalAssignee, 'XieWenTao');
  assert.equal(q.total, 210, 'RV-001 纯色床笠 ¥21 × 10');
});

test('3. 增值服务不能与普通采购混单', () => {
  const st = freshState();
  assert.throws(() => domain.computeQuote(st, orderInput([
    { id: 'RV-001', options: COLOR, qty: 1 }, { id: 'OP-001', qty: 1 }
  ])), /不能与普通采购物资混在同一张订单/);
});

test('4. 增值服务下单不占用门店额度', () => {
  const st = freshState();
  const before = domain.storeUsableCents(st, '安居瑞龙苑店', null, 'customer');
  const res = domain.createStoreOrder(st, STORE, orderInput([{ id: 'RV-001', options: COLOR, qty: 10 }]));
  const after = domain.storeUsableCents(st, '安居瑞龙苑店', null, 'customer');
  assert.equal(res.order.status, 'order-review');
  assert.equal(res.order.regionApproved, false);
  assert.equal(res.order.approvalType, 'revenue');
  assert.equal(res.order.approvalAssignee, 'XieWenTao');
  assert.equal(res.order.purchaseType, 'revenue');
  assert.equal(res.order.businessType, 'revenue');
  assert.equal(res.order.revenueApprover, 'XieWenTao');
  assert.equal(after, before, '客诉预算可用额度不应被增值服务占用');
  // 占用查询也应保持不变
  assert.equal(domain.storeItemCents ? domain.storeItemCents(st, '安居瑞龙苑店', 'customer', null).reserved : 0, 0);
});

test('5. 增值服务受合同总额封顶', () => {
  const st = freshState();
  // 合同 1000 元，RV-007 舒适睡眠冬季套装单价 154.5，7 套 = 1081.5 元
  assert.throws(() => domain.createStoreOrder(st, STORE, orderInput([{ id: 'RV-007', qty: 7 }])), /超出.*合同总额上限/);
  const ok = domain.createStoreOrder(st, STORE, orderInput([{ id: 'RV-007', qty: 6 }]));
  assert.equal(ok.order.total, 927);
});

test('6. 增值服务先过战区，之后只有指定审批人谢文涛能批', () => {
  const st = freshState();
  const res = domain.createStoreOrder(st, STORE, orderInput([{ id: 'RV-001', options: COLOR, qty: 2 }]));
  const o = res.order;
  assert.equal(o.status, 'order-review');
  // 第一关：战区负责人可审，且待办应出现在战区名下
  assert.equal(domain.pendingApprovals(st, REGION).filter(x => x.id === o.id).length, 1);
  domain.approveOrder(st, REGION, { orderId: o.id, stage: 'order-review', pass: true });
  assert.equal(o.status, 'revenue-approval');
  // 第二关：非中台、其他中台账号均无权
  assert.throws(() => domain.approveOrder(st, REGION, { orderId: o.id, stage: o.status, pass: true }), /无权审核/);
  assert.throws(() => domain.approveOrder(st, OTHER_CENTRAL, { orderId: o.id, stage: o.status, pass: true }), /指定审批人/);
  const pendingOther = domain.pendingApprovals(st, OTHER_CENTRAL);
  assert.equal(pendingOther.filter(x => x.id === o.id).length, 0);
  const pendingRight = domain.pendingApprovals(st, APPROVER);
  assert.equal(pendingRight.filter(x => x.id === o.id).length, 1);
  domain.approveOrder(st, APPROVER, { orderId: o.id, stage: o.status, pass: true });
  assert.equal(o.status, 'supplier');
  assert.equal(o.centralApproved, true);
});

test('7. 增值服务审批通过后合同额度被正确占用', () => {
  const st = freshState();
  domain.createStoreOrder(st, STORE, orderInput([{ id: 'RV-001', options: COLOR, qty: 5 }])); // 105 元
  const summary = domain.contractSummary(st).filter(c => c.supplier === '深圳市宝株林云商实业发展有限公司')[0];
  assert.equal(summary.used, 105);
  assert.equal(summary.remaining, 895);
  assert.equal(summary.deptUsed, 0);
});

test('8. 增值服务不进入支出报表，但进入创收统计', () => {
  const st = freshState();
  const res = domain.createStoreOrder(st, STORE, orderInput([{ id: 'RV-001', options: COLOR, qty: 4 }])); // 84 元
  approveToSupplier(st, res.order);
  const report = domain.contractBudgetReport(st);
  const customer = report.budgetItems.filter(x => x.key === 'customer')[0];
  assert.equal(customer.storeAccepted, 0, '客诉预算支出不应被增值服务污染');
  const rev = domain.revenueReport(st);
  assert.equal(rev.total.orders, 1);
  assert.equal(rev.total.requested, 84);
  assert.equal(rev.stores[0].store, '安居瑞龙苑店');
});

test('9. 老订单没有标记仍按普通采购处理', () => {
  const st = freshState();
  const res = domain.createStoreOrder(st, STORE, orderInput([{ id: 'OP-001', qty: 1 }]));
  assert.equal(domain.isRevenueOrder(res.order), false);
  assert.notEqual(res.order.status, 'revenue-approval');
});

test('10. 审批人可配置，未配置时回落谢文涛', () => {
  const st = freshState();
  assert.equal(domain.revenueApproverOf(st), 'XieWenTao');
  st.approvalConfig = { revenueApprover: 'WangJieShu' };
  assert.equal(domain.revenueApproverOf(st), 'WangJieShu');
});

test('11. 审批态清单包含 revenue-approval，且服务端复用同一份定义', () => {
  // 防止新增审批态后，供应商邮件通知触发判定漏掉该状态
  assert.ok(domain.APPROVAL_STATUS, 'domain 应导出审批态清单');
  assert.ok(domain.APPROVAL_STATUS.indexOf('revenue-approval') >= 0, '审批态清单必须包含增值服务审批');
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'server', 'app.js'), 'utf8');
  assert.match(src, /APPROVAL_STATES\s*=\s*domain\.APPROVAL_STATUS/, '服务端通知触发必须复用 domain 的审批态清单');
});

test('12. 增值服务商品必须出现在下单页目录索引里', () => {
  // 防止 subcats 漏登记大类，导致商品在门店下单页看不到（曾经真实发生过）
  const subcats = require('../miniprogram/data/subcats');
  const { CATALOG } = require('../miniprogram/data/catalog');
  const idx = subcats.build(CATALOG);
  const rev = CATALOG.filter(p => p.category === '增值服务');
  assert.ok(rev.length > 0, '目录里应有增值服务商品');
  assert.equal(rev.filter(p => idx.byId[p.id]).length, rev.length, '增值服务商品必须全部进入目录索引');
  const navRev = idx.nav.filter(c => c.label === '增值服务')[0];
  assert.ok(navRev, '左侧导航必须出现「增值服务」大类');
  assert.equal(navRev.count, rev.length, '导航计数应等于增值服务商品数');
  assert.ok(navRev.subs.length > 0, '增值服务应带二级分组');
  // 其它大类不能被挤掉
  ['社群活动物资', '客诉维护物资', '印刷品物料', '社区活动服务'].forEach(function (cat) {
    assert.ok(idx.nav.some(c => c.label === cat), '原有大类不能丢失：' + cat);
  });
});

/* ---------------- 下单选项（颜色 / 花色 / 尺码） ---------------- */

const SUPPLIER_SESSION = { id: 'SUP-1', name: '供应商', role: 'supplier', supplier: '深圳市宝株林云商实业发展有限公司' };
const CENTRAL_ADMIN = { id: 'LiuPeng', name: '刘鹏', role: 'central', stores: [] };

test('13. 增值服务按套装售卖：颜色/花色选填默认随机，尺码与款式必选', () => {
  const st = freshState();
  const cat = domain.catalogMapOf(st);
  // 8 个套装里只有「居家清洁组合」无需选色；其余按明细表带颜色/花色/尺码/款式
  const rev = Object.keys(cat).filter(k => cat[k].category === '增值服务');
  assert.equal(rev.length, 8, '增值服务应恰好 8 个套装');
  assert.equal(domain.hasOptions(cat['RV-004']), false, '居家清洁组合无需选色');
  const withOpt = ['RV-001', 'RV-002', 'RV-003', 'RV-005', 'RV-006', 'RV-007', 'RV-008'];
  withOpt.forEach(function (id) {
    assert.ok(domain.hasOptions(cat[id]), id + ' 应带下单选项');
  });
  // 颜色 / 花色不选也能下单，自动按随机处理
  const colorQ = domain.computeQuote(st, orderInput([{ id: 'RV-001', qty: 2 }]));
  assert.equal(colorQ.total, 42);
  assert.equal(colorQ.items[0].options.color, '随机');
  assert.equal(domain.optionsText(cat['RV-001'], colorQ.items[0].options), '随机');
  const quiltQ = domain.computeQuote(st, orderInput([{ id: 'RV-005', qty: 1 }]));
  assert.equal(quiltQ.items[0].options.quiltColor, '随机', '夏被颜色与四件套颜色分开选择');
  // 拖鞋按表格与性别/颜色绑定成一个必选规格，不选仍被拦
  assert.throws(() => domain.computeQuote(st, orderInput([{ id: 'RV-002', qty: 2 }])), /请选择拖鞋尺码/);
  const q = domain.computeQuote(st, orderInput([{ id: 'RV-002', qty: 2, options: { size: '女款39码（浅绿）' } }]));
  assert.equal(q.total, 101.4 * 2, '生活用品组合（升级版）¥101.40 × 2');
  assert.equal(q.items[0].options.size, '女款39码（浅绿）');
  assert.throws(() => domain.computeQuote(st, orderInput([{ id: 'RV-002', qty: 2, options: { size: '37码' } }])), /不在可选范围内/, '旧 37-42 码口径不再可选');
  assert.throws(() => domain.computeQuote(st, orderInput([{ id: 'RV-002', qty: 2, options: { size: '女款44码（浅绿）' } }])), /不在可选范围内/, '表格里没有女款 44 码');
});

test('14. 中台维护色卡后门店只能从色卡里选，编辑其它字段不会丢色卡', () => {
  const st = freshState();
  const saved = domain.saveCatalogItem(st, CENTRAL_ADMIN, {
    isEdit: true, id: 'RV-001', name: '纯色床笠', category: '增值服务',
    spec: '床垫尺寸：1500*2000+150mm', unit: '套', price: 21,
    supplier: '深圳市宝株林云商实业发展有限公司', note: 'x',
    optionGroups: [{ key: 'color', label: '颜色', required: false, defaultValue: '随机', values: ['棕色', '米白色', '浅灰色'] }]
  });
  assert.deepEqual(domain.optionGroupsOf(saved.item)[0].values, ['棕色', '米白色', '浅灰色']);
  // 色卡外的颜色被拒
  assert.throws(() => domain.computeQuote(st, orderInput([{ id: 'RV-001', qty: 2, options: { color: '红色' } }])), /不在可选范围内/);
  const q = domain.computeQuote(st, orderInput([{ id: 'RV-001', qty: 2, options: { color: '米白色' } }]));
  assert.equal(q.total, 42);
  // 维护色卡后，不选仍按随机处理，且「随机」不算越界
  const def = domain.computeQuote(st, orderInput([{ id: 'RV-001', qty: 2 }]));
  assert.equal(def.items[0].options.color, '随机');
  // 再编辑其它字段但不传 optionGroups，色卡必须保留
  const again = domain.saveCatalogItem(st, CENTRAL_ADMIN, {
    isEdit: true, id: 'RV-001', name: '纯色床笠', category: '增值服务',
    spec: '改过的规格', unit: '套', price: 21,
    supplier: '深圳市宝株林云商实业发展有限公司', note: 'x'
  });
  assert.deepEqual(domain.optionGroupsOf(again.item)[0].values, ['棕色', '米白色', '浅灰色'], '编辑其它字段不应清空色卡');
});

test('15. 同一商品可按不同颜色拆成多行，金额与行键正确', () => {
  const st = freshState();
  const res = domain.createStoreOrder(st, STORE, orderInput([
    { id: 'RV-001', qty: 2, options: { color: '棕色' } },
    { id: 'RV-001', qty: 3, options: { color: '米白色' } }
  ]));
  const items = res.order.items;
  assert.equal(items.length, 2, '应生成两行');
  assert.equal(res.order.total, 105, '¥21 × (2+3)');
  assert.deepEqual(items.map(x => x.optionsText), ['棕色', '米白色']);
  assert.notEqual(items[0].lineKey, items[1].lineKey, '行键必须唯一');
  // 相同选项仍要合并
  assert.throws(() => domain.computeQuote(st, orderInput([
    { id: 'RV-001', qty: 2, options: { color: '棕色' } },
    { id: 'RV-001', qty: 3, options: { color: '棕色' } }
  ])), /相同选项请合并成一行/);
  // 没有选项的商品行为不变（居家清洁组合为无选色套装）
  assert.throws(() => domain.computeQuote(st, orderInput([
    { id: 'RV-004', qty: 1 }, { id: 'RV-004', qty: 1 }
  ])), /商品重复/);
});

test('16. 同商品多行时交付与验收互不干扰', () => {
  const st = freshState();
  const res = domain.createStoreOrder(st, STORE, orderInput([
    { id: 'RV-001', qty: 2, options: { color: '棕色' } },
    { id: 'RV-001', qty: 3, options: { color: '米白色' } }
  ]));
  const o = res.order;
  const grey = o.items.filter(x => x.optionsText === '棕色')[0];
  const white = o.items.filter(x => x.optionsText === '米白色')[0];

  approveToSupplier(st, o);
  domain.supplierAck(st, SUPPLIER_SESSION, { orderId: o.id, action: 'confirm' });

  // 第一批只发灰色
  domain.supplierDeliver(st, SUPPLIER_SESSION, {
    orderId: o.id, lines: [{ lineKey: grey.lineKey, qty: 2 }],
    shipping: { method: 'self', contact: '张三' }
  });
  assert.equal(grey.deliveredQty, 2);
  assert.equal(white.deliveredQty || 0, 0, '米白行不应被灰色批次影响');

  // 灰色行不能重复发货
  assert.throws(() => domain.supplierDeliver(st, SUPPLIER_SESSION, {
    orderId: o.id, lines: [{ lineKey: grey.lineKey, qty: 1 }],
    shipping: { method: 'self', contact: '张三' }
  }), /超过剩余待交付数量/);

  // 验收灰色
  domain.acceptDelivery(st, STORE, {
    orderId: o.id, supplier: SUPPLIER_SESSION.supplier, batchNo: 1, result: 'pass',
    specChecked: true, allowNoPhoto: true, lines: [{ lineKey: grey.lineKey, qty: 2 }], note: '合格'
  });
  assert.equal(grey.accepted, 2);
  assert.equal(white.accepted, 0, '米白行不应被灰色验收影响');
  assert.equal(o.status, 'partial');

  // 第二批发米白并验收，全部完成后进入结算
  domain.supplierDeliver(st, SUPPLIER_SESSION, {
    orderId: o.id, lines: [{ lineKey: white.lineKey, qty: 3 }],
    shipping: { method: 'self', contact: '张三' }
  });
  domain.acceptDelivery(st, STORE, {
    orderId: o.id, supplier: SUPPLIER_SESSION.supplier, batchNo: 2, result: 'pass',
    specChecked: true, allowNoPhoto: true, lines: [{ lineKey: white.lineKey, qty: 3 }], note: '合格'
  });
  assert.equal(white.accepted, 3);
  assert.equal(o.status, 'settle-pending');
});

test('17. 老订单没有 lineKey 时仍按商品 id 处理', () => {
  const st = freshState();
  const res = domain.createStoreOrder(st, STORE, orderInput([{ id: 'RV-004', qty: 2 }]));
  const item = res.order.items[0];
  assert.equal(item.lineKey, 'RV-004', '无选项商品行键退化为商品 id');
  // 模拟历史订单：抹掉 lineKey / optionsText
  delete item.lineKey;
  delete item.optionsText;
  assert.equal(domain.itemLineKey(item), 'RV-004');
  assert.equal(domain.lineDisplayName(item), '居家清洁组合');
});
