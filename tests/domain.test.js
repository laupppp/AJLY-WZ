const test = require('node:test');
const assert = require('node:assert/strict');
const domain = require('../miniprogram/utils/domain');
const { SEED_STATE } = require('../miniprogram/data/seed');

const clone = (v) => JSON.parse(JSON.stringify(v));

const S = { id: 'TEST-STORE-A', name: '测试店长 A', role: 'store', zone: '第一战区', stores: ['安居瑞龙苑店', '萃云阁店'] };
const R = { id: 'TEST-REGION-A', name: '第一战区负责人', role: 'region', zone: '第一战区', stores: [] };
const C = { id: 'TEST-CENTRAL', name: '运营管理部（中台）', role: 'central', department: '运营管理部', zone: null, stores: [] };
const LP = { id: 'LiuPeng', name: '刘鹏', role: 'central', department: '运营管理部', zone: null, stores: [] };
const D = { id: 'TEST-DEPT-01', name: '职能部门采购员', role: 'department', department: '人力资源部', zone: null, stores: [] };
const SUP1 = { id: 'TEST-SUPPLIER-1', name: '运营物资供应商（演示）', role: 'supplier', supplier: '运营物资供应商（演示）' };
const SUP2 = { id: 'TEST-SUPPLIER-2', name: '广告印刷供应商（待确认）', role: 'supplier', supplier: '广告印刷供应商（待确认）' };

// 印刷品物料必须带定制信息：测试只关心结算/拆单逻辑，这里补一份合法数据
function customFor(st, items) {
  const map = domain.catalogMapOf(st);
  const out = {};
  (items || []).forEach(function (x) {
    const p = map[x.id] || domain.CATALOG_BY_ID[x.id];
    if (p && p.category === domain.CUSTOM_CATEGORY) {
      out[x.id] = {
        size: 'A4', craft: '测试',
        uploads: [
          { uploadId: 'F-' + 'a'.repeat(20), name: 'preview.jpg', ext: 'jpg', kind: 'preview', size: 100 },
          { uploadId: 'F-' + 'b'.repeat(20), name: 'source.ai', ext: 'ai', kind: 'source', size: 200 }
        ]
      };
    }
  });
  return out;
}

// 新审批链：所有门店单先过战区，再按物料类型由指定中台账号审批（客诉超预算默认刘鹏）
function centralActorFor(order) {
  const id = order.approvalAssignee || order.revenueApprover || 'LiuPeng';
  if (id === 'TEST-CENTRAL') return C;
  return { id: id, name: id, role: 'central', department: '运营管理部', zone: null, stores: [] };
}

function approveToSupplier(st, order) {
  if (order.status === 'order-review') {
    domain.approveOrder(st, R, { orderId: order.id, stage: 'order-review', pass: true });
  }
  if (order.status === 'central-approval' || order.status === 'revenue-approval') {
    domain.approveOrder(st, centralActorFor(order), { orderId: order.id, stage: order.status, pass: true });
  }
  // 兼容仍停留在历史审批节点的老订单
  if (order.status === 'budget-central') {
    domain.approveOrder(st, C, { orderId: order.id, stage: 'budget-central', pass: true });
  }
  // 兼容仍停留在历史审批节点的老订单：统一由中台收口，不再按金额档位判审批人
  if (order.status === 'amount-approval') {
    domain.approveOrder(st, C, { orderId: order.id, stage: 'amount-approval', pass: true });
  }
  assert.equal(order.status, 'supplier');
}

function shipAll(st, order, sup) {
  domain.supplierAck(st, sup, { orderId: order.id, action: 'confirm' });
  const lines = order.items.filter((x) => x.supplier === sup.supplier).map((x) => ({ id: x.id, qty: x.qty }));
  domain.supplierDeliver(st, sup, { orderId: order.id, lines, shipping: { method: 'self', contact: '司机' } });
  return lines;
}

test('1. 关闭订单后禁止接单、撤回拒单或发货，且保留原状态审计', () => {
  const st = clone(SEED_STATE);
  // SQ-0010 在种子数据中处于 preparing 状态
  const res = domain.closeOrder(st, C, { orderId: 'SQ-0010', reason: '供应商产能不足取消' });
  assert.equal(res.order.status, 'cancelled');
  assert.equal(res.audit.from, 'preparing');

  assert.throws(() => domain.supplierDeliver(st, SUP2, {
    orderId: 'SQ-0010',
    lines: [{ id: 'AD-006', qty: 1 }],
    shipping: { method: 'self', contact: 'x' }
  }), /不允许登记发货/);

  assert.throws(() => domain.supplierAck(st, SUP2, {
    orderId: 'SQ-0010',
    action: 'confirm'
  }), /不允许接单/);

  assert.throws(() => domain.reopenSupplierAck(st, SUP2, {
    orderId: 'SQ-0010'
  }), /不允许撤回拒单/);
});

test('1b. 收货人电话随门店单 / 部门单落库，旧订单不受影响', () => {
  const st = clone(SEED_STATE);
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 1 }],
    details: { address: '萃云阁店收货区', receiver: '店长', phone: '13800138000' }
  });
  assert.equal(order.phone, '13800138000');

  const old = clone(SEED_STATE);
  const { order: legacy } = domain.createStoreOrder(old, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 1 }],
    details: { address: '萃云阁店收货区', receiver: '店长' }
  });
  assert.equal(legacy.phone, '');
});

test('1c. 门店视角话术不暴露机动池 / 审批阈值 / 合同口径，中台侧与硬拦截逻辑不变', () => {
  const st = clone(SEED_STATE);
  const quote = domain.computeQuote(st, { store: '萃云阁店', items: [{ id: 'OP-001', qty: 1 }] });
  assert.ok(quote.storeView, '门店视角字段应存在');
  assert.ok(quote.storeView.pathText, '门店话术不应为空');
  assert.ok(quote.storeView.tierLabel.indexOf('元') < 0, '门店档位标签不应带金额区间');
  const forbidden = ['机动池', '合同', '防拆单', '累计', '可核定'];
  forbidden.forEach(function (word) {
    assert.equal(quote.storeView.pathText.indexOf(word), -1, '门店话术不应出现：' + word);
    assert.equal(quote.storeView.hardHint.indexOf(word), -1, '门店超限提示不应出现：' + word);
  });
  // 中台侧仍保留完整口径，业务侧 pathText 不被门店化
  assert.ok(typeof quote.pathText === 'string' && quote.pathText.length > 0);
  assert.equal(quote.storeView.pathText === quote.pathText && quote.pathText.indexOf('机动池') >= 0, false);
  // 业务硬拦截仍按原规则：超出门店额度 + 机动池即拒绝
  assert.equal(typeof quote.hardOver, 'boolean');
  assert.equal(typeof quote.maxSupport, 'number');
});

test('2. 多供应商订单结算须所有供应商各自确认后方进入待对账', () => {
  const st = clone(SEED_STATE);
  // 新规则下同一张单只允许一类物料：社群活动物资 + 社区活动服务同属 community，可多供应商
  const SUP_COMMUNITY = { id: 'TEST-SUPPLIER-3', name: '社区活动策划服务商', role: 'supplier', supplier: '社区活动策划服务商（待确认）' };
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-037', qty: 1 }, { id: 'ACT-SQ001-01', qty: 1 }],
    details: { address: '萃云阁店收货区', receiver: '店长' }
  });
  assert.equal(order.approvalType, 'community');
  assert.equal(order.approvalAssignee, 'LiHua');
  approveToSupplier(st, order);

  [SUP1, SUP_COMMUNITY].forEach((sup) => {
    const lines = shipAll(st, order, sup);
    domain.acceptDelivery(st, S, {
      orderId: order.id, supplier: sup.supplier, batchNo: 1,
      result: 'pass', lines, photoPath: 'demo.jpg', specChecked: true
    });
  });
  assert.equal(order.status, 'settle-pending');

  domain.submitSettlement(st, S, { orderId: order.id, amount: 150, reason: '双方协商折让测试' });
  assert.equal(order.status, 'settle-supplier');

  // 仅 SUP1 确认时不能提前变成 accepted，且另一供应商仍应看到该待确认结算
  const r1 = domain.settleAction(st, SUP1, { orderId: order.id, action: 'confirm' });
  assert.equal(r1.allConfirmed, false);
  assert.equal(order.status, 'settle-supplier');
  assert.equal(domain.pendingSettleOrders(st, SUP1).some((x) => x.id === order.id), false);
  assert.equal(domain.pendingSettleOrders(st, SUP_COMMUNITY).some((x) => x.id === order.id), true);

  // 另一供应商确认后进入 accepted
  const r2 = domain.settleAction(st, SUP_COMMUNITY, { orderId: order.id, action: 'confirm' });
  assert.equal(r2.allConfirmed, true);
  assert.equal(order.status, 'accepted');
  assert.equal(order.settlement.status, 'confirmed');
});

test('3. 部分验收且未完成结算确认的订单不得纳入对账', () => {
  const st = clone(SEED_STATE);
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }],
    details: { address: '萃云阁店', receiver: '店长' }
  });
  approveToSupplier(st, order);
  domain.supplierAck(st, SUP1, { orderId: order.id, action: 'confirm' });
  domain.supplierDeliver(st, SUP1, {
    orderId: order.id, lines: [{ id: 'OP-001', qty: 1 }],
    shipping: { method: 'self', contact: '司机' }
  });
  domain.acceptDelivery(st, S, {
    orderId: order.id, supplier: SUP1.supplier, batchNo: 1,
    result: 'pass', lines: [{ id: 'OP-001', qty: 1 }], photoPath: 'demo.jpg', specChecked: true
  });
  assert.equal(order.status, 'partial');

  assert.throws(() => domain.createReconciliation(st, C, {
    supplier: SUP1.supplier, period: '2026-11'
  }), /没有待对账/);
});

test('4. 短收结案：按实收数量结案释放预算，并完成结算与对账锁定', () => {
  const st = clone(SEED_STATE);
  const before = domain.storeUsableCents(st, '萃云阁店', null, 'customer') / 100;
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }], // ¥250
    details: { address: '萃云阁店', receiver: '店长' }
  });
  approveToSupplier(st, order);
  shipAll(st, order, SUP1);
  domain.acceptDelivery(st, S, {
    orderId: order.id, supplier: SUP1.supplier, batchNo: 1,
    result: 'pass', lines: [{ id: 'OP-001', qty: 1 }], photoPath: 'demo.jpg', specChecked: true
  });
  assert.equal(order.status, 'partial');
  assert.equal(before - domain.storeUsableCents(st, '萃云阁店', null, 'customer') / 100, 250);

  // 短收结案（少收 1 件不再补发）
  domain.finalizeShortDelivery(st, S, { orderId: order.id, reason: '剩余1件运输破损不再补发' });
  assert.equal(order.status, 'settle-pending');
  assert.equal(order.total, 125);
  assert.equal(order.items[0].qty, 1);
  assert.equal(before - domain.storeUsableCents(st, '萃云阁店', null, 'customer') / 100, 125);

  domain.submitSettlement(st, S, { orderId: order.id, amount: 125, reason: '' });
  domain.settleAction(st, SUP1, { orderId: order.id, action: 'confirm' });
  assert.equal(order.status, 'accepted');

  const { recon } = domain.createReconciliation(st, C, { supplier: SUP1.supplier, period: '2026-11' });
  domain.reconAction(st, SUP1, { reconId: recon.id, action: 'confirm' });
  domain.reconAction(st, C, { reconId: recon.id, action: 'lock' });
  assert.equal(order.status, 'done');
});

test('5. 结算确认存在折让时，预算实际扣减按最终结算金额而非订单原价', () => {
  const st = clone(SEED_STATE);
  const before = domain.storeUsableCents(st, '萃云阁店', null, 'customer') / 100;
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }], // ¥250
    details: { address: '萃云阁店', receiver: '店长' }
  });
  approveToSupplier(st, order);
  const lines = shipAll(st, order, SUP1);
  domain.acceptDelivery(st, S, {
    orderId: order.id, supplier: SUP1.supplier, batchNo: 1,
    result: 'pass', lines, photoPath: 'demo.jpg', specChecked: true
  });
  domain.submitSettlement(st, S, { orderId: order.id, amount: 50, reason: '外包装严重破损折让200元' });
  domain.settleAction(st, SUP1, { orderId: order.id, action: 'confirm' });
  const after = domain.storeUsableCents(st, '萃云阁店', null, 'customer') / 100;
  assert.equal(Math.round((before - after) * 100) / 100, 50);
});

test('6. 门店单统一两级审批：战区 → 中台按物料类型，金额分档不再跳级', () => {
  const st = clone(SEED_STATE);
  const LIU = { id: 'LiuPeng', name: '刘鹏', role: 'central', department: '运营管理部', zone: null, stores: [] };
  const LI = { id: 'LiHua', name: '李华', role: 'central', department: '运营管理部', zone: null, stores: [] };
  const customs = customFor(st, [{ id: 'AD-006' }]);
  const mk = (items, extra) => domain.createStoreOrder(st, S, Object.assign({
    store: '萃云阁店', items: items, details: { address: 'a', receiver: 'b' }
  }, extra || {})).order;

  // (a) 客诉类预算内：战区审核通过即直发供应商，不再进中台
  const small = mk([{ id: 'OP-001', qty: 2 }]);
  assert.equal(small.status, 'order-review');
  assert.equal(small.approvalType, 'customer');
  // 客诉单统一记录指定中台（默认刘鹏），预算内虽带指派也无需中台审批
  assert.equal(small.approvalAssignee, 'LiuPeng');
  domain.approveOrder(st, R, { orderId: small.id, stage: 'order-review', pass: true });
  assert.equal(small.status, 'supplier', '客诉预算内战区审核即发货');
  assert.equal(small.centralApproved, true);
  assert.equal(small.regionApproved, true);

  st.orders = [];
  // (b) 客诉大额但预算内：金额档位不影响审批层级，仍是战区审核即发货
  const big = mk([{ id: 'OP-001', qty: 17 }]);
  assert.equal(big.tier, 'central');
  assert.equal(big.overPending, false, '该金额未超可用额度');
  domain.approveOrder(st, R, { orderId: big.id, stage: 'order-review', pass: true });
  assert.equal(big.status, 'supplier', '金额档位不改变客诉类战区直发');

  st.orders = [];
  // (c) 印刷品物料：指定刘鹏，其他中台无权
  const print = mk([{ id: 'AD-006', qty: 2 }], { customs: customs });
  assert.equal(print.approvalType, 'print');
  assert.equal(print.approvalAssignee, 'LiuPeng');
  domain.approveOrder(st, R, { orderId: print.id, stage: 'order-review', pass: true });
  assert.throws(() => domain.approveOrder(st, C, { orderId: print.id, stage: 'central-approval', pass: true }), /指定审批人/);
  domain.approveOrder(st, LIU, { orderId: print.id, stage: 'central-approval', pass: true });
  assert.equal(print.status, 'supplier');

  st.orders = [];
  // (d) 社群活动物资：指定李华
  const community = mk([{ id: 'OP-037', qty: 2 }]);
  assert.equal(community.approvalType, 'community');
  assert.equal(community.approvalAssignee, 'LiHua');
  domain.approveOrder(st, R, { orderId: community.id, stage: 'order-review', pass: true });
  assert.throws(() => domain.approveOrder(st, C, { orderId: community.id, stage: 'central-approval', pass: true }), /指定审批人/);
  domain.approveOrder(st, LI, { orderId: community.id, stage: 'central-approval', pass: true });
  assert.equal(community.status, 'supplier');

  st.orders = [];
  // (e) 不勾选自动拆单时，跨物料类型混单直接拦截
  assert.throws(() => mk([{ id: 'OP-001', qty: 1 }, { id: 'AD-006', qty: 1 }], { customs: customs }), /只能包含同一类物料合同/);

  // (f) 超预算：中台终审一并核定追加额度
  const over = mk([{ id: 'OP-001', qty: 80 }], {
    details: { address: 'a', receiver: 'b', overReason: '周年庆活动批量采购礼品' }
  });
  assert.equal(over.overPending, true);
  domain.approveOrder(st, R, { orderId: over.id, stage: 'order-review', pass: true });
  assert.equal(over.status, 'central-approval');
  assert.equal(over.approvalAssignee, 'LiuPeng', '超预算客诉单由刘鹏核定');
  assert.throws(() => domain.approveOrder(st, C, { orderId: over.id, stage: 'central-approval', pass: true }), /指定审批人/);
  domain.approveOrder(st, LIU, { orderId: over.id, stage: 'central-approval', pass: true });
  assert.equal(over.status, 'supplier');
  assert.equal(over.centralApproved, true);
  assert.equal(over.overPending, false);

  // (g) 超出「门店可用 + 机动池」可核定上限：下单直接拦截
  const qHard = domain.computeQuote(st, { store: '萃云阁店', items: [{ id: 'OP-001', qty: 300 }] });
  assert.equal(qHard.hardOver, true);
  assert.throws(() => domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 300 }],
    details: { address: 'a', receiver: 'b', overReason: '超额采购尝试' }
  }), /可核定上限/);
});

test('7. 审批只看物料类型不看金额：小额免审字段已废弃，历史金额节点不再按档位判审批人', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const resCfg = domain.saveApprovalConfig(st, C, { autoSkipReview: true });
  assert.ok(resCfg.audit && resCfg.audit.kind === 'rules');
  assert.equal(st.approvalConfig.autoSkipReview, undefined, '小额免审字段不再写入配置');
  assert.equal(domain.approvalConfigOf(st).autoSkipReview, false, '读取时固定为 false（仅兼容历史 state）');

  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 1 }], // ¥125，预算核算档位 auto
    details: { address: 'a', receiver: 'b' }
  });
  assert.equal(order.status, 'order-review', '小额单仍须战区审核，不因 autoSkipReview 直接跳过');
  assert.equal(order.regionApproved, false);
  domain.approveOrder(st, R, { orderId: order.id, stage: 'order-review', pass: true });
  assert.equal(order.status, 'supplier', '客诉预算内战区审核即发货');

  // 历史 amount-approval 节点：即使档位为 region，也只能由中台审批
  const legacy = domain.createStoreOrder(st, S, {
    store: '萃云阁店', items: [{ id: 'OP-001', qty: 1 }],
    details: { address: 'a', receiver: 'b' }
  }).order;
  legacy.status = 'amount-approval';
  legacy.tier = 'region';
  assert.throws(() => domain.approveOrder(st, R, { orderId: legacy.id, stage: 'amount-approval', pass: true }), /运营管理部/);
  domain.approveOrder(st, C, { orderId: legacy.id, stage: 'amount-approval', pass: true });
  assert.equal(legacy.status, 'supplier');
  assert.equal(legacy.centralApproved, true);
});

test('8. 防拆单累计定档：同门店同科目连续小额单触发升级，跨科目与关闭开关不误升', () => {
  const st = clone(SEED_STATE);
  st.orders = [];

  // 第 1 单：customer 科目 ¥375 -> auto
  const o1 = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 3 }],
    details: { address: 'a', receiver: 'b' }
  }).order;
  assert.equal(o1.tier, 'auto');

  // 第 2 单：同门店同科目 ¥250 -> 累计 ¥625 > 500 -> 升级为 region
  const q2 = domain.computeQuote(st, { store: '萃云阁店', items: [{ id: 'OP-001', qty: 2 }] });
  assert.equal(q2.splitUpgraded, true);
  assert.equal(q2.tier, 'region');

  // 第 3 单：同门店不同科目（marketing：AD-006 ¥90）-> 该科目累计仅 ¥90 -> 不误升
  const qOtherCat = domain.computeQuote(st, { store: '萃云阁店', items: [{ id: 'AD-006', qty: 2 }] });
  assert.equal(qOtherCat.splitUpgraded, false);
  assert.equal(qOtherCat.tier, 'auto');

  // 关闭防拆单后，恢复按单笔金额定档
  domain.saveApprovalConfig(st, C, { splitGuard: false });
  const qOff = domain.computeQuote(st, { store: '萃云阁店', items: [{ id: 'OP-001', qty: 2 }] });
  assert.equal(qOff.splitUpgraded, false);
  assert.equal(qOff.tier, 'auto');
});

test('9. 审批驳回必填原因、微调数量重算及中台批量通过', () => {
  const st = clone(SEED_STATE);
  st.orders = [];

  // 1) 驳回必填原因 + 留存 rejectReason
  const o1 = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 3 }], // ¥375
    details: { address: 'a', receiver: 'b' }
  }).order;
  assert.throws(() => domain.approveOrder(st, R, {
    orderId: o1.id, stage: 'order-review', pass: false, requireReason: true, note: '无'
  }), /驳回原因/);
  domain.approveOrder(st, R, {
    orderId: o1.id, stage: 'order-review', pass: false, requireReason: true, note: '库存尚充足暂缓采购'
  });
  assert.equal(o1.status, 'rejected');
  assert.equal(o1.rejectReason, '库存尚充足暂缓采购');

  // 2) 战区审批时微调数量：重算金额后客诉预算内单战区审核即发货
  const o2 = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 3 }],
    details: { address: 'a', receiver: 'b' }
  }).order;
  domain.approveOrder(st, R, {
    orderId: o2.id, stage: 'order-review', pass: true,
    adjustQuantities: { 'OP-001': 1 }, note: '减为1个'
  });
  assert.equal(o2.items[0].qty, 1);
  assert.equal(o2.total, 125);
  assert.equal(o2.status, 'supplier', '调整后客诉预算内单战区即发货');

  // 3) 客诉预算内战区直发；客诉超预算转中台，仅指定中台（默认刘鹏）可核定且批量不误过
  const inBudget = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 1 }],
    details: { address: 'a', receiver: 'b' }
  }).order;
  const overBudget = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 80 }],
    details: { address: 'a', receiver: 'b', overReason: '超额备用' }
  }).order;
  domain.approveOrder(st, R, { orderId: inBudget.id, stage: 'order-review', pass: true });
  domain.approveOrder(st, R, { orderId: overBudget.id, stage: 'order-review', pass: true });
  assert.equal(inBudget.status, 'supplier', '客诉预算内战区直发');
  assert.equal(overBudget.status, 'central-approval', '客诉超预算转中台核定');
  // 批量审批会跳过超预算单：显式传入也不误过
  assert.throws(() => domain.batchApproveOrders(st, C, { orderIds: [overBudget.id] }), /没有可批量/);
  assert.equal(overBudget.status, 'central-approval');
  // 超预算客诉单仅指定中台（默认刘鹏）可核定，其他中台无权处理
  assert.equal(overBudget.approvalAssignee, 'LiuPeng', '客诉超预算单应指派刘鹏');
  assert.throws(() => domain.approveOrder(st, C, { orderId: overBudget.id, stage: 'central-approval', pass: true }), /仅指定审批人/);
  assert.ok(domain.pendingApprovals(st, C).every(function (o) { return o.id !== overBudget.id; }), '其他中台待审列表不应出现客诉超预算单');
  domain.approveOrder(st, LP, { orderId: overBudget.id, stage: 'central-approval', pass: true });
  assert.equal(overBudget.status, 'supplier');
});

test('10. 职能部门与中台自采不设预算，但受供应商合同总额上限管控', () => {
  const st = clone(SEED_STATE);
  // HT-2026-001 合同总额 ¥300,000；尝试下单 OP-001 × 2500（¥312,500）应被拦截
  assert.throws(() => domain.createDepartmentOrders(st, D, {
    destinations: [{
      type: 'office', name: '公司总部', address: '总部前台', receiver: '行政',
      items: [{ id: 'OP-001', qty: 2500 }]
    }]
  }), /合同总额上限/);

  // 中台自采同样受合同总额上限约束
  assert.throws(() => domain.createDepartmentOrders(st, C, {
    destinations: [{
      type: 'office', name: '公司总部', address: '总部前台', receiver: '中台',
      items: [{ id: 'OP-001', qty: 2500 }]
    }]
  }), /合同总额上限/);

  // 中台调高合同总额后即可正常提交
  const ctRes = domain.saveContract(st, C, {
    id: 'HT-2026-001', supplier: '运营物资供应商（演示）', total: 400000
  });
  assert.ok(ctRes.audit && ctRes.audit.kind === 'contract');
  const deptRes = domain.createDepartmentOrders(st, D, {
    destinations: [{
      type: 'office', name: '公司总部', address: '总部前台', receiver: '行政',
      items: [{ id: 'OP-001', qty: 2500 }]
    }]
  });
  assert.equal(deptRes.orders[0].status, 'dept-approval');
});

test('11. 中台操作台物资增删改、上下架、在途保护与权限控制', () => {
  const st = clone(SEED_STATE);

  // 非中台角色全部拒绝
  [S, R, D, SUP1].forEach((actor) => {
    assert.throws(() => domain.saveCatalogItem(st, actor, {
      name: '非法新增', category: '日常运营耗材', price: 10, supplier: '运营物资供应商（演示）'
    }), /仅(运营管理部|系统管理员)/);
    assert.throws(() => domain.toggleCatalogItem(st, actor, { id: 'OP-001' }), /仅(运营管理部|系统管理员)/);
    assert.throws(() => domain.deleteCatalogItem(st, actor, 'OP-001'), /仅(运营管理部|系统管理员)/);
    assert.throws(() => domain.saveContract(st, actor, { supplier: 'x', total: 100 }), /仅(运营管理部|系统管理员)/);
    assert.throws(() => domain.saveApprovalConfig(st, actor, { autoMax: 600 }), /仅(运营管理部|系统管理员)/);
  });

  // 1) 新增物资（自动生成编号 + 返回审计）
  const added = domain.saveCatalogItem(st, C, {
    name: '定制门禁卡套',
    category: '员工物资',
    unit: '套',
    price: 18.5,
    spec: '硅胶防摔款',
    supplier: '运营物资供应商（演示）'
  });
  assert.equal(added.created, true);
  assert.match(added.item.id, /^WZ-\d{3,}$/);
  assert.equal(added.audit.decision, '新增物资');

  // 新物资立即可试算下单
  const newId = added.item.id;
  const q1 = domain.computeQuote(st, { store: '萃云阁店', items: [{ id: newId, qty: 2 }] });
  assert.equal(q1.total, 37);

  // 2) 编辑价格立即生效
  const edited = domain.saveCatalogItem(st, C, {
    isEdit: true,
    id: newId,
    name: '定制门禁卡套（升级版）',
    category: '员工物资',
    unit: '套',
    price: 20,
    spec: '加厚硅胶',
    supplier: '运营物资供应商（演示）'
  });
  assert.equal(edited.created, false);
  assert.equal(domain.computeQuote(st, { store: '萃云阁店', items: [{ id: newId, qty: 2 }] }).total, 40);

  // 3) 下架后不能下单，重新上架恢复
  const tOff = domain.toggleCatalogItem(st, C, { id: newId, enabled: false });
  assert.equal(tOff.enabled, false);
  assert.throws(() => domain.computeQuote(st, { store: '萃云阁店', items: [{ id: newId, qty: 1 }] }), /已下架/);
  domain.toggleCatalogItem(st, C, { id: newId, enabled: true });

  // 4) 有在途订单引用时禁止删除，订单撤销后允许删除并可恢复
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: newId, qty: 1 }],
    details: { address: 'a', receiver: 'b' }
  });
  assert.throws(() => domain.deleteCatalogItem(st, C, newId), /在途订单/);

  domain.cancelOrder(st, S, order.id);
  const delRes = domain.deleteCatalogItem(st, C, newId);
  assert.equal(delRes.audit.decision, '删除物资');
  assert.throws(() => domain.computeQuote(st, { store: '萃云阁店', items: [{ id: newId, qty: 1 }] }), /未找到/);

  const restRes = domain.restoreCatalogItem(st, C, newId);
  assert.equal(restRes.audit.decision, '恢复物资');
  assert.equal(domain.computeQuote(st, { store: '萃云阁店', items: [{ id: newId, qty: 1 }] }).total, 20);
});

test('12. 状态经 JSON 序列化落盘后，自定义物资/合同/审批规则与审计结构保持一致', () => {
  const st = clone(SEED_STATE);
  const addRes = domain.saveCatalogItem(st, C, {
    id: 'WZ-TEST-99',
    name: '临时活动立牌',
    category: '宣传印刷物料',
    budgetItem: 'community',
    unit: '块',
    price: 88,
    supplier: '广告印刷供应商（待确认）'
  });
  const editRes = domain.saveCatalogItem(st, C, {
    isEdit: true,
    id: 'WZ-TEST-99',
    name: '临时活动立牌',
    category: '宣传印刷物料',
    budgetItem: '', // 恢复按大类自动归属（营销费）
    unit: '块',
    price: 90,
    supplier: '广告印刷供应商（待确认）'
  });
  const togRes = domain.toggleCatalogItem(st, C, { id: 'WZ-TEST-99', enabled: false });
  assert.equal(togRes.audit.decision, '下架物资');
  domain.toggleCatalogItem(st, C, { id: 'WZ-TEST-99', enabled: true });

  [addRes.audit, editRes.audit, togRes.audit].forEach((a) => {
    assert.equal(a.kind, 'catalog');
    assert.ok(a.stage && a.decision && a.role && a.note && a.at);
  });

  // 模拟 localStorage JSON.stringify -> JSON.parse
  const persisted = clone(st);
  const q = domain.computeQuote(persisted, { store: '萃云阁店', items: [{ id: 'WZ-TEST-99', qty: 1 }] });
  assert.equal(q.total, 90);
  // 清除 budgetItem 后应按大类「印刷品物料」回落到 marketing（营销预算）
  assert.equal(q.budgetItems[0].key, 'marketing');
});

test('13. 物资三类加社区活动服务独立目录，并正确对应预算科目', () => {
  const { CATALOG, CATEGORY_ORDER } = require('../miniprogram/data/catalog');
  const BUDGET = require('../miniprogram/data/budget');
  assert.deepEqual(CATEGORY_ORDER, ['社群活动物资', '客诉维护物资', '印刷品物料', '社区活动服务', '增值服务']);
  // 增值服务 2026-12-14 起按套装售卖：30 个单品合并为 8 个套装
  assert.equal(CATALOG.length, 278 + 223 + 112 + 8);

  const expectedBudget = {
    '社群活动物资': 'community',
    '客诉维护物资': 'customer',
    '印刷品物料': 'marketing',
    '社区活动服务': 'community',
    '增值服务': ''
  };
  CATALOG.forEach((p) => {
    assert.ok(CATEGORY_ORDER.indexOf(p.category) >= 0, '未归入有效采购大类: ' + p.id + ' ' + p.category);
    assert.equal(BUDGET.itemOf(p), expectedBudget[p.category], '预算科目不匹配: ' + p.id);
    if (p.category === '印刷品物料') {
      assert.equal(p.supplier, '广告印刷供应商（待确认）');
    } else if (p.category === '社区活动服务') {
      assert.equal(p.supplier, '社区活动策划服务商（待确认）');
      assert.equal(p.demoOnly, true);
    } else if (p.category === '增值服务') {
      assert.equal(p.supplier, '深圳市宝株林云商实业发展有限公司');
      assert.equal(p.businessType, 'revenue');
      assert.equal(p.demoOnly, false, '增值服务已录入真实合同清单，不应再标记演示');
    } else {
      assert.equal(p.supplier, '运营物资供应商（演示）');
    }
  });
});

test('14. 跨合同混单一律拦截（拆单开关失效），同一物料类型支持分供应商独立结算金额对账', () => {
  const st = clone(SEED_STATE);
  st.orders = [];

  // 1) 即使勾选 splitByContract，跨合同混单也必须被拦截，不再自动拆单
  assert.throws(() => domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    splitByContract: true,
    items: [{ id: 'OP-001', qty: 1 }, { id: 'AD-006', qty: 2 }],
    customs: customFor(st, [{ id: 'OP-001' }, { id: 'AD-006' }]),
    details: { address: '萃云阁店收货区', receiver: '店长' }
  }), /只能包含同一类物料合同/);
  assert.equal(st.orders.length, 0);
  // computeQuote 同样拦截（前端试算即时提示）
  assert.throws(() => domain.computeQuote(st, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 1 }, { id: 'AD-006', qty: 2 }]
  }), /只能包含同一类物料合同/);

  // 2) 同一物料类型（社群活动）下不同供应商，支持按供应商分别填写结算金额
  st.orders = [];
  const SUP_COMMUNITY = { id: 'TEST-SUPPLIER-3', name: '社区活动策划服务商', role: 'supplier', supplier: '社区活动策划服务商（待确认）' };
  const mixed = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-037', qty: 2 }, { id: 'ACT-SQ001-01', qty: 1 }],
    details: { address: '萃云阁店', receiver: '店长' }
  }).order;
  assert.equal(mixed.approvalType, 'community');
  approveToSupplier(st, mixed);
  [SUP1, SUP_COMMUNITY].forEach((sup) => {
    const ls = shipAll(st, mixed, sup);
    domain.acceptDelivery(st, S, {
      orderId: mixed.id, supplier: sup.supplier, batchNo: 1,
      result: 'pass', lines: ls, photoPath: 'demo.jpg', specChecked: true
    });
  });

  // 运营物资供应商发生折让（实结 5），活动服务商全额（1500），不串摊
  domain.submitSettlement(st, S, {
    orderId: mixed.id,
    bySupplier: { [SUP1.supplier]: 5, [SUP_COMMUNITY.supplier]: 1500 },
    reason: '运营物资破损折让'
  });
  assert.equal(mixed.settlement.amount, 1505);
  domain.settleAction(st, SUP1, { orderId: mixed.id, action: 'confirm' });
  domain.settleAction(st, SUP_COMMUNITY, { orderId: mixed.id, action: 'confirm' });

  const rc1 = domain.createReconciliation(st, C, { supplier: SUP1.supplier, period: '2026-11' }).recon;
  const rc2 = domain.createReconciliation(st, C, { supplier: SUP_COMMUNITY.supplier, period: '2026-11' }).recon;
  assert.equal(rc1.total, 5);
  assert.equal(rc2.total, 1500);
});

test('15. 对账单有差异（disputed）后可核对重发（reopen）或作废（void）形成闭环', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }], // ¥250
    details: { address: '萃云阁店', receiver: '店长' }
  });
  approveToSupplier(st, order);
  const ls = shipAll(st, order, SUP1);
  domain.acceptDelivery(st, S, {
    orderId: order.id, supplier: SUP1.supplier, batchNo: 1,
    result: 'pass', lines: ls, photoPath: 'demo.jpg', specChecked: true
  });
  domain.submitSettlement(st, S, { orderId: order.id, amount: 250, reason: '' });
  domain.settleAction(st, SUP1, { orderId: order.id, action: 'confirm' });

  const { recon } = domain.createReconciliation(st, C, { supplier: SUP1.supplier, period: '2026-11' });
  domain.reconAction(st, SUP1, { reconId: recon.id, action: 'dispute', note: '期初账目核对有差异' });
  assert.equal(recon.status, 'disputed');
  assert.equal(order.items[0].reconPending, 0);

  // 非中台禁止 reopen/void
  assert.throws(() => domain.reconAction(st, SUP1, { reconId: recon.id, action: 'reopen' }), /仅运营管理部/);

  // 中台重新发起对账单，恢复 pending 与 reconPending
  domain.reconAction(st, C, { reconId: recon.id, action: 'reopen' });
  assert.equal(recon.status, 'supplier-pending');
  assert.equal(recon.round, 2);
  assert.equal(order.items[0].reconPending, 2);

  // 若需要作废，也允许作废并释放 reconPending
  domain.reconAction(st, C, { reconId: recon.id, action: 'void', note: '并入下月统一结算' });
  assert.equal(recon.status, 'voided');
  assert.equal(order.items[0].reconPending, 0);
});

test('16. 门店验收异常反馈推送供应商工作台并由供应商登记处理方案闭环', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }],
    details: { address: '萃云阁店', receiver: '店长' }
  });
  approveToSupplier(st, order);
  shipAll(st, order, SUP1);

  domain.acceptDelivery(st, S, {
    orderId: order.id, supplier: SUP1.supplier, batchNo: 1,
    result: 'issue', note: '外箱进水破损1个，请补发', photoPath: 'issue.jpg'
  });
  assert.equal(domain.hasOpenAcceptanceIssue(order, SUP1.supplier), true);
  assert.equal(order.supplierRecords[SUP1.supplier].hasAcceptanceIssue, true);

  const res = domain.resolveAcceptanceIssue(st, SUP1, {
    orderId: order.id, plan: 'reship', reply: '已安排顺丰补发1个新充电宝'
  });
  assert.equal(res.issue.status, 'resolved');
  assert.equal(domain.hasOpenAcceptanceIssue(order, SUP1.supplier), false);
  assert.equal(order.supplierRecords[SUP1.supplier].hasAcceptanceIssue, false);
  assert.equal(res.audit.decision, '处理验收异常（安排补发）');
});

test('17. 统计看板（reportSummary / contractBudgetReport）与确认折让后的对账金额严格一致', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }], // ¥250 (客诉预算 / 运营物资合同)
    details: { address: '萃云阁店', receiver: '店长' }
  });
  approveToSupplier(st, order);
  const ls = shipAll(st, order, SUP1);
  domain.acceptDelivery(st, S, {
    orderId: order.id, supplier: SUP1.supplier, batchNo: 1,
    result: 'pass', lines: ls, photoPath: 'demo.jpg', specChecked: true
  });
  // 折让结算 180 元（原实收 250 元）
  domain.submitSettlement(st, S, { orderId: order.id, amount: 180, reason: '部分瑕疵协商折让70元' });
  domain.settleAction(st, SUP1, { orderId: order.id, action: 'confirm' });

  let rpt = domain.reportSummary(st);
  assert.equal(rpt.totals.requested, 250);
  assert.equal(rpt.totals.accepted, 180);
  assert.equal(rpt.totals.unreconciledAccepted, 180);

  const { recon } = domain.createReconciliation(st, C, { supplier: SUP1.supplier, period: '2026-11' });
  assert.equal(recon.total, 180);
  domain.reconAction(st, SUP1, { reconId: recon.id, action: 'confirm' });
  domain.reconAction(st, C, { reconId: recon.id, action: 'lock' });

  rpt = domain.reportSummary(st);
  assert.equal(rpt.totals.reconciled, 180);
  assert.equal(rpt.totals.unreconciledAccepted, 0);

  const cb = domain.contractBudgetReport(st);
  const cust = cb.budgetItems.find((x) => x.key === 'customer');
  assert.equal(cust.storeAccepted, 180);
  assert.equal(cust.storeReconciled, 180);
});

test('18. 中台可设置物资仅中台采购（purchaseScope=central），并拦截门店与普通职能部门下单', () => {
  const st = clone(SEED_STATE);

  // 非中台角色禁止修改采购权限
  [S, R, D, SUP1].forEach((actor) => {
    assert.throws(() => domain.setCatalogItemScope(st, actor, { id: 'OP-001', purchaseScope: 'central' }), /仅(运营管理部|系统管理员)/);
  });

  // 中台将 OP-001 设为仅中台集中采购
  const scRes = domain.setCatalogItemScope(st, C, { id: 'OP-001', purchaseScope: 'central' });
  assert.equal(scRes.purchaseScope, 'central');
  assert.equal(scRes.audit.decision, '设为仅中台采购');

  // 1) 目录过滤：传 buyer 时，门店与普通部门不可见，中台可见
  assert.equal(domain.catalogOf(st, { activeOnly: true, buyer: S }).some((x) => x.id === 'OP-001'), false);
  assert.equal(domain.catalogOf(st, { activeOnly: true, buyer: D }).some((x) => x.id === 'OP-001'), false);
  assert.equal(domain.catalogOf(st, { activeOnly: true, buyer: C }).some((x) => x.id === 'OP-001'), true);

  // 2) 下单硬拦截：门店试算/下单被拒，普通部门被拒
  assert.throws(() => domain.computeQuote(st, { store: '萃云阁店', items: [{ id: 'OP-001', qty: 1 }] }), /仅运营管理部/);
  assert.throws(() => domain.createStoreOrder(st, S, {
    store: '萃云阁店', items: [{ id: 'OP-001', qty: 1 }], details: { address: 'a', receiver: 'b' }
  }), /仅运营管理部/);
  assert.throws(() => domain.createDepartmentOrders(st, D, {
    destinations: [{ type: 'office', name: '公司总部', address: '总部前台', receiver: '行政', items: [{ id: 'OP-001', qty: 1 }] }]
  }), /仅运营管理部/);

  // 3) 运营管理部（中台）自采可正常下单
  const cRes = domain.createDepartmentOrders(st, C, {
    destinations: [{ type: 'office', name: '公司总部', address: '总部前台', receiver: '中台', items: [{ id: 'OP-001', qty: 2 }] }]
  });
  assert.equal(cRes.orders.length, 1);
  assert.equal(cRes.orders[0].status, 'supplier');

  // 4) 中台也支持在新增物资时直接指定 purchaseScope='central'，且开放全员下单后门店恢复购买
  const addCentral = domain.saveCatalogItem(st, C, {
    name: '总部专采电视机', category: '客诉维护物资', price: 2499, unit: '台',
    supplier: '运营物资供应商（演示）', purchaseScope: 'central'
  });
  assert.equal(addCentral.item.purchaseScope, 'central');
  assert.throws(() => domain.computeQuote(st, { store: '萃云阁店', items: [{ id: addCentral.item.id, qty: 1 }] }), /仅运营管理部/);

  const openRes = domain.setCatalogItemScope(st, C, { id: 'OP-001', purchaseScope: 'all' });
  assert.equal(openRes.purchaseScope, 'all');
  assert.equal(domain.computeQuote(st, { store: '萃云阁店', items: [{ id: 'OP-001', qty: 1 }] }).total, 125);
});


test('19. 社区活动供应商按人数档位定价，现场执行无需物流单号且需收货方验收', () => {
  const { CATALOG } = require('../miniprogram/data/catalog');
  const subcats = require('../miniprogram/data/subcats');
  const variants = CATALOG.filter(x => x.projectCode === 'SQ001');
  assert.equal(variants.length, 2);
  assert.deepEqual(variants.map(x => x.price), [1500, 3000]);
  assert.equal(subcats.build(CATALOG).byId[variants[0].id].label, '社区主题活动');
  assert.equal(subcats.build(CATALOG).byId['ACT-DIY001-01'].label, 'DIY体验活动');
  assert.equal(subcats.build(CATALOG).byId['ACT-F-001'].label, '活动配套服务');
  const st = clone(SEED_STATE); st.orders = [];
  const { order } = domain.createStoreOrder(st, S, {
    store: '萃云阁店', items: [{id: variants[0].id, qty:1}],
    details: {receiver:'测试店长',address:'萃云阁店活动区',purpose:'新年活动',due:'2027-01-01'}
  });
  approveToSupplier(st, order);
  const sup = {id:'TEST-SUPPLIER-3',role:'supplier',supplier:'社区活动策划服务商（待确认）'};
  domain.supplierAck(st,sup,{orderId:order.id,action:'confirm'});
  const result = domain.supplierDeliver(st,sup,{
    orderId:order.id,lines:[{id:variants[0].id,qty:1}],shipping:{method:'onsite'}
  });
  assert.equal(result.order.items[0].deliveredQty,1);
  domain.acceptDelivery(st,S,{orderId:order.id,supplier:sup.supplier,batchNo:1,
    result:'pass', lines:[{id:variants[0].id,qty:1}],photoPath:'activity-photo.jpg',specChecked:true});
  assert.equal(order.items[0].accepted,1);
});

test('19. 邮件协同模式（免供应商登录）：直接验收自动确认结算，并可从待确认直接锁定对账单', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  st.recons = [];
  domain.saveApprovalConfig(st, C, { supplierEmailMode: true });
  assert.equal(domain.approvalConfigOf(st).supplierEmailMode, true);

  const order = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }],
    details: { address: '萃云阁店', receiver: '店长', phone: '13800138000' }
  }).order;
  approveToSupplier(st, order);
  assert.equal(order.status, 'supplier');
  assert.equal(domain.pendingAcceptOrders(st, S).some((o) => o.id === order.id), true);

  // 无需供应商接单与登记发货，门店直接验收
  domain.acceptDelivery(st, S, {
    orderId: order.id,
    supplier: SUP1.supplier,
    batchNo: 0,
    directAccept: true,
    result: 'pass',
    lines: [{ id: 'OP-001', qty: 2 }],
    photoPath: 'demo.jpg',
    specChecked: true
  });
  assert.equal(order.status, 'accepted');
  assert.equal(order.settlement.status, 'confirmed');
  assert.equal(order.settlement.amount, 250);

  // 中台生成对账单后可直接锁定（无需供应商线上先点确认）
  const recon = domain.createReconciliation(st, C, { supplier: SUP1.supplier, period: '2026-12' }).recon;
  assert.equal(recon.status, 'supplier-pending');
  domain.reconAction(st, C, { reconId: recon.id, action: 'lock', note: '供应商邮件回复确认无误' });
  assert.equal(recon.status, 'locked');
  assert.equal(recon.emailConfirmed, true);
  assert.equal(recon.emailConfirmNote, '供应商邮件回复确认无误');
});

test('20. 已通过邮件发给供应商的订单禁止门店自行撤销', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const order = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 1 }],
    details: { address: '萃云阁店', receiver: '店长', phone: '13800138000' }
  }).order;
  approveToSupplier(st, order);
  order.mailSentAt = new Date().toISOString();
  assert.throws(() => domain.cancelOrder(st, S, order.id), /已通过邮件发给供应商/);
});

test('21. 已邮件发送供应商的订单仅超管或原审批人可关闭', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const order = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 1 }],
    details: { address: '萃云阁店', receiver: '店长', phone: '13800138000' }
  }).order;
  approveToSupplier(st, order);
  order.mailSentAt = new Date().toISOString();
  order.approvalAssignee = 'LiHua';

  const otherCentral = { id: 'OtherCentral', name: '其他中台', role: 'central', department: '运营管理部', zone: null, stores: [] };
  assert.throws(() => domain.closeOrder(st, otherCentral, { orderId: order.id, reason: '误关' }), /仅系统管理员或原审批人可关闭/);

  const admin = { id: 'LiuPeng', name: '刘鹏', role: 'central', department: '运营管理部', zone: null, stores: [] };
  domain.closeOrder(st, admin, { orderId: order.id, reason: '需求变更' });
  assert.equal(order.status, 'cancelled');
});

test('22. 方案三闭环：中台导入物流单号 → 门店反馈异常 → 门店确认已收货完结', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const order = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }],
    details: { address: '萃云阁店', receiver: '店长', phone: '13800138000' }
  }).order;
  approveToSupplier(st, order);
  assert.equal(order.status, 'supplier');

  // 中台导入快递单号
  const imp = domain.importTrackingBatch(st, C, {
    rows: [{ orderId: order.id, carrier: '顺丰速运', trackingNo: 'SF88889999' }]
  });
  assert.equal(imp.updated, 1);
  assert.equal(order.status, 'delivering');
  assert.equal(order.tracking.trackingNo, 'SF88889999');

  // 门店反馈到货异常
  domain.reportDeliveryIssue(st, S, { orderId: order.id, note: '外箱轻微破损，少1包纸巾' });
  assert.equal(order.hasDeliveryIssue, true);
  assert.equal(order.deliveryIssues.length, 1);

  // 门店一键确认已收货完结
  domain.confirmReceipt(st, S, { orderId: order.id, note: '已补齐收货' });
  assert.equal(order.status, 'done');
  assert.ok(order.receivedAt);
});

test('23. 中台批量调整门店预算系数（batchSaveBudgetCoef）', () => {
  const st = clone(SEED_STATE);
  const res = domain.batchSaveBudgetCoef(st, C, {
    stores: ['安居瑞龙苑店', '萃云阁店'],
    key: 'marketing',
    coef: 12.5,
    scopeLabel: '第一战区'
  });
  assert.equal(res.count, 2);
  const cfgA = domain.budgetConfigOf(st, '安居瑞龙苑店');
  const mkt = cfgA.items.find((x) => x.key === 'marketing');
  assert.equal(mkt.coef, 12.5);
  assert.throws(() => domain.batchSaveBudgetCoef(st, S, { stores: ['萃云阁店'], key: 'marketing', coef: 15 }), /仅(运营管理部|系统管理员)/);
});

test('24. 全量订单多条件筛选与双模式导出（filterOrdersForExport / buildOrderExportRows）', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const o1 = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 2 }, { id: 'OP-002', qty: 1 }],
    details: { address: '萃云阁店', receiver: '张三', phone: '13800000001' }
  }).order;
  o1.createdAt = '2026-10-15T10:00:00.000Z';
  approveToSupplier(st, o1);
  o1.status = 'done';

  const o2 = domain.createStoreOrder(st, S, {
    store: '萃云阁店',
    items: [{ id: 'OP-001', qty: 1 }],
    details: { address: '萃云阁店', receiver: '李四', phone: '13800000002' }
  }).order;
  o2.createdAt = '2026-11-20T10:00:00.000Z';
  o2.status = 'cancelled';

  // 默认有效订单不含 cancelled
  const validOnly = domain.filterOrdersForExport(st, C, { statusGroup: 'valid' });
  assert.equal(validOnly.length, 1);
  assert.equal(validOnly[0].id, o1.id);

  // 按状态 closed 筛选
  const closedOnly = domain.filterOrdersForExport(st, C, { statusGroup: 'closed' });
  assert.equal(closedOnly.length, 1);
  assert.equal(closedOnly[0].id, o2.id);

  // 按日期段与关键词筛选
  const byDate = domain.filterOrdersForExport(st, C, { statusGroup: 'all', dateFrom: '2026-11-01', dateTo: '2026-11-30' });
  assert.equal(byDate.length, 1);
  assert.equal(byDate[0].id, o2.id);

  const byKw = domain.filterOrdersForExport(st, C, { statusGroup: 'all', keyword: '张三' });
  assert.equal(byKw.length, 1);
  assert.equal(byKw[0].id, o1.id);

  // 商品明细模式 vs 订单汇总模式
  const expItems = domain.buildOrderExportRows(validOnly, 'items');
  assert.equal(expItems.rows.length, 2);
  assert.equal(expItems.headers[0], '订单号');

  const expOrders = domain.buildOrderExportRows(validOnly, 'orders');
  assert.equal(expOrders.rows.length, 1);
  assert.equal(expOrders.rows[0][0], o1.id);
  assert.equal(expOrders.rows[0][8], 2);
});

test('25. 中台批量导入/调价物资目录（batchUpdateCatalogItems）', () => {
  const st = clone(SEED_STATE);
  const res = domain.batchUpdateCatalogItems(st, C, [
    { id: 'OP-001', price: '188.5', enabled: '下架', purchaseScope: 'central' },
    { name: 'CSV新增测试物料', category: '客诉维护物资', price: '42', unit: '盒', supplier: '运营物资供应商（演示）' }
  ]);
  assert.equal(res.updated, 1);
  assert.equal(res.added, 1);
  const map = domain.catalogMapOf(st);
  assert.equal(map['OP-001'].price, 188.5);
  assert.equal(map['OP-001'].enabled, false);
  assert.equal(map['OP-001'].purchaseScope, 'central');
  assert.ok(domain.catalogOf(st).some((x) => x.name === 'CSV新增测试物料' && x.price === 42));
  assert.throws(() => domain.batchUpdateCatalogItems(st, S, [{ id: 'OP-001', price: 10 }]), /仅(运营管理部|系统管理员)/);
});

test('26. 审批记录可回看：只列出本人审批决定，按时间倒序，兼容 actor 与 role 口径', () => {
  const st = clone(SEED_STATE);
  const audits = [
    // 战区负责人 R 审批过；role 带（id）口径
    { orderId: st.orders[0].id, kind: 'approval', stage: 'order-review', decision: '通过',
      role: '战区负责人（' + R.id + '）', note: '同意', at: '2026-12-10T09:00:00.000Z' },
    // 中台 C 审批过；actor 口径，时间更晚
    { orderId: st.orders[1].id, kind: 'approval', stage: 'central-approval', decision: '驳回',
      actor: C.id, role: '中台审批人（' + C.id + '）', note: '数量过大', at: '2026-12-12T10:00:00.000Z' },
    // 他人审批，不应出现
    { orderId: st.orders[2].id, kind: 'approval', stage: 'order-review', decision: '通过',
      role: '战区负责人（OTHER）', at: '2026-12-13T10:00:00.000Z' },
    // 非审批动作，不应出现
    { orderId: st.orders[3].id, kind: 'shipping', decision: '导入物流单号',
      role: '运营管理部（' + C.id + '）', at: '2026-12-14T10:00:00.000Z' }
  ];
  const mineC = domain.approvalHistory(st, C, audits);
  assert.equal(mineC.length, 1, '中台只看自己那条审批决定');
  assert.equal(mineC[0].orderId, st.orders[1].id);
  assert.equal(mineC[0].decision, '驳回');
  assert.equal(mineC[0].stageLabel, '中台终审');
  assert.equal(mineC[0].note, '数量过大');

  const mineR = domain.approvalHistory(st, R, audits);
  assert.equal(mineR.length, 1, '战区负责人只看自己那条');
  assert.equal(mineR[0].stageLabel, '战区审核');
  assert.equal(mineR[0].decision, '通过');

  // 同一人多笔：按时间倒序
  const two = audits.concat([
    { orderId: st.orders[3].id, kind: 'approval', stage: 'dept-approval', decision: '通过',
      actor: C.id, at: '2026-12-15T08:00:00.000Z' }
  ]);
  const sorted = domain.approvalHistory(st, C, two);
  assert.equal(sorted.length, 2);
  assert.ok(sorted[0].at > sorted[1].at, '最新在前');
  assert.equal(sorted[0].stageLabel, '部门采购确认');

  assert.deepEqual(domain.approvalHistory(st, null, audits), [], '无身份时空列表');
  assert.equal(domain.approvalHistory(st, C, audits.concat([
    { kind: 'approval', actor: C.id, decision: '通过' }
  ])).length, 1, '无订单号的无序记录被过滤');
});

test('27. 配置权限分级：李华/谢文涛仅可维护各自负责大类的物资，预算/合同/规则仍仅超管', () => {
  const perm = require('../miniprogram/utils/perm');
  const st = clone(SEED_STATE);
  const liHua = { id: 'LiHua', name: '李华', role: 'central', department: '运营管理部', stores: [] };
  const xie = { id: 'XieWenTao', name: '谢文涛', role: 'central', department: '运营管理部', stores: [] };
  const wang = { id: 'WangJieShu', name: '王洁舒', role: 'central', department: '运营管理部', stores: [] };
  const admin = { id: 'LiuPeng', name: '刘鹏', role: 'central', department: '运营管理部', stores: [] };

  assert.equal(perm.can(liHua, 'catalog.manage'), true);
  assert.equal(perm.can(xie, 'catalog.manage'), true);
  assert.equal(perm.can(wang, 'catalog.manage'), false);
  assert.equal(perm.can(liHua, 'budget.config'), false);
  assert.equal(perm.can(xie, 'budget.config'), false);
  assert.equal(perm.can(admin, 'catalog.manage'), true);
  assert.equal(perm.can(admin, 'budget.config'), true);

  // 审批 / 下单 / 看数据能力不受影响
  assert.equal(perm.can(liHua, 'approve'), true);
  assert.equal(perm.can(liHua, 'order.create'), true);
  assert.equal(perm.can(liHua, 'stats'), true);

  // 首页入口：李华/谢文涛有操作台（仅物资目录），无预算设置；王洁舒两者皆无
  const keysLi = perm.homeEntries(liHua).map(function (e) { return e.key; });
  assert.ok(keysLi.indexOf('console') >= 0, '李华应有操作台入口');
  assert.ok(keysLi.indexOf('budget') < 0, '李华不应有预算设置入口');
  const keysWang = perm.homeEntries(wang).map(function (e) { return e.key; });
  assert.ok(keysWang.indexOf('console') < 0 && keysWang.indexOf('budget') < 0);
  const keysAdmin = perm.homeEntries(admin).map(function (e) { return e.key; });
  assert.ok(keysAdmin.indexOf('console') >= 0 && keysAdmin.indexOf('budget') >= 0);

  // 后端动作：王洁舒被拦截；李华可维护社群活动物资但不能维护印刷品/增值服务
  assert.throws(() => domain.saveCatalogItem(st, wang, { name: 'X', category: '社群活动物资', price: 1, supplier: '运营物资供应商（演示）' }), /无权维护/);
  assert.throws(() => domain.saveCatalogItem(st, liHua, { name: 'X', category: '印刷品物料', price: 10, supplier: '广告印刷供应商（待确认）' }), /仅可维护「社群活动物资」/);
  const okLi = domain.saveCatalogItem(st, liHua, { name: '社群气球套装', category: '社群活动物资', price: 28, unit: '套', supplier: '运营物资供应商（演示）' });
  assert.equal(okLi.created, true);
  assert.throws(() => domain.saveCatalogItem(st, xie, { name: 'X', category: '社群活动物资', price: 10, supplier: '运营物资供应商（演示）' }), /仅可维护「增值服务」/);
  assert.throws(() => domain.saveContract(st, liHua, { supplier: 'S', total: 1 }), /仅系统管理员/);
  assert.throws(() => domain.saveBudgetConfig(st, liHua, {}), /仅系统管理员/);
  assert.throws(() => domain.saveApprovalConfig(st, liHua, {}), /仅系统管理员/);
  assert.doesNotThrow(() => domain.adjustFlex(st, liHua, 10, '审批核定'), '审批中追加机动预算不受配置权限限制');
});

test('28. 合同对接人与邮箱：仅配置管理员可维护，多邮箱去重，summary 正确带出', () => {
  const st = clone(SEED_STATE);
  // 编辑既有合同：补齐对接人 + 多个邮箱（含非法、重复），归一为分号分隔的去重合法地址
  const res = domain.saveContract(st, C, {
    id: 'HT-2026-001', supplier: '运营物资供应商（演示）', total: 400000,
    contact: '谢文涛', contactEmail: 'xie@szajly.com; xie@szajly.com, bad-email ; li@szajly.com'
  });
  assert.equal(res.contract.contact, '谢文涛');
  assert.equal(res.contract.contactEmail, 'xie@szajly.com;li@szajly.com', '非法地址剔除、重复地址去重');
  const sum = domain.contractSummary(st).filter(function (c) { return c.id === 'HT-2026-001'; })[0];
  assert.equal(sum.contact, '谢文涛');
  assert.equal(sum.contactEmail, 'xie@szajly.com;li@szajly.com');

  // 新增合同也带对接人
  const added = domain.saveContract(st, C, {
    supplier: '新供应商A', total: 1000, contact: '李华', contactEmail: 'lihua@szajly.com'
  });
  assert.equal(added.contract.contact, '李华');
  assert.equal(added.contract.contactEmail, 'lihua@szajly.com');

  // 普通中台不能改对接人（沿用配置管理员守卫）
  assert.throws(() => domain.saveContract(st, { id: 'LiHua', role: 'central' }, {
    id: 'HT-2026-001', supplier: '运营物资供应商（演示）', total: 400000, contact: '越权'
  }), /仅系统管理员/);
});

test('29. 客诉维护物资审批规则：预算内战区直发、超预算转中台，其它类型两级不变', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const S1 = { id: 'STORE-RULE', name: '规则测试店长', role: 'store', stores: ['萃云阁店'], zone: '第一战区', department: '' };
  const R1 = { id: 'REGION-RULE', name: '规则战区', role: 'region', zone: '第一战区', stores: [] };
  const C1 = { id: 'TEST-CENTRAL', name: '中台', role: 'central', department: '运营管理部', stores: [] };
  const details = { address: 'a', receiver: 'b' };

  // 1) 客诉预算内：战区审核通过即 supplier，中台待审列表不再出现
  const inBudget = domain.createStoreOrder(st, S1, {
    store: '萃云阁店', items: [{ id: 'OP-001', qty: 1 }], details: details
  }).order;
  assert.equal(inBudget.approvalType, 'customer');
  assert.equal(inBudget.overPending, false);
  domain.approveOrder(st, R1, { orderId: inBudget.id, stage: 'order-review', pass: true });
  assert.equal(inBudget.status, 'supplier');
  assert.equal(inBudget.centralApproved, true);
  assert.equal(domain.pendingApprovals(st, C1).some(function (o) { return o.id === inBudget.id; }), false, '中台不再有待审客诉预算内单');

  // 2) 客诉超预算：战区通过后转 central-approval，中台待审可见、核定后发货
  st.orders = [];
  const over = domain.createStoreOrder(st, S1, {
    store: '萃云阁店', items: [{ id: 'OP-001', qty: 80 }],
    details: Object.assign({}, details, { overReason: '季度客户集中安抚采购' })
  }).order;
  assert.equal(over.overPending, true);
  domain.approveOrder(st, R1, { orderId: over.id, stage: 'order-review', pass: true });
  assert.equal(over.status, 'central-approval', '客诉超预算仍转中台');
  assert.equal(over.approvalAssignee, 'LiuPeng', '超预算客诉单指定刘鹏');
  assert.ok(!domain.pendingApprovals(st, C1).some(function (o) { return o.id === over.id; }), '非指定中台待审列表不出现客诉超预算单');
  assert.ok(domain.pendingApprovals(st, LP).some(function (o) { return o.id === over.id; }), '指定中台待审可见');
  assert.throws(() => domain.approveOrder(st, C1, { orderId: over.id, stage: 'central-approval', pass: true }), /仅指定审批人/);
  domain.approveOrder(st, LP, { orderId: over.id, stage: 'central-approval', pass: true });
  assert.equal(over.status, 'supplier');
  assert.equal(over.overPending, false);

  // 3) 印刷品预算内：仍是战区 + 指定中台两级，战区通过不直发
  st.orders = [];
  const customs = customFor(st, [{ id: 'AD-006' }]);
  const print = domain.createStoreOrder(st, S1, {
    store: '萃云阁店', items: [{ id: 'AD-006', qty: 1 }], details: details, customs: customs
  }).order;
  assert.equal(print.approvalType, 'print');
  domain.approveOrder(st, R1, { orderId: print.id, stage: 'order-review', pass: true });
  assert.equal(print.status, 'central-approval', '印刷品不受客诉直发规则影响');
});

test('30. 客诉超预算审批人可配置；历史无指派单按当前配置校验', () => {
  const st = clone(SEED_STATE);
  st.orders = [];
  const S1 = { id: 'STORE-RULE-2', name: '规则测试店长', role: 'store', stores: ['萃云阁店'], zone: '第一战区', department: '' };
  const R1 = { id: 'REGION-RULE-2', name: '规则战区', role: 'region', zone: '第一战区', stores: [] };
  const C1 = { id: 'TEST-CENTRAL', name: '中台', role: 'central', department: '运营管理部', stores: [] };
  const details = { address: 'a', receiver: 'b' };

  assert.equal(domain.approvalConfigOf(st).customerApprover, 'LiuPeng', '默认客诉超预算审批人为刘鹏');
  domain.saveApprovalConfig(st, LP, { customerApprover: 'WangJieShu' });
  assert.equal(domain.approvalConfigOf(st).customerApprover, 'WangJieShu', '配置管理员可调整客诉审批人');
  domain.saveApprovalConfig(st, LP, { customerApprover: 'LiuPeng' });

  // 历史客诉超预算单可能没有 approvalAssignee，仍按当前配置限定审批人
  const over = domain.createStoreOrder(st, S1, {
    store: '萃云阁店', items: [{ id: 'OP-001', qty: 80 }],
    details: Object.assign({}, details, { overReason: '历史遗留超预算单' })
  }).order;
  delete over.approvalAssignee;
  domain.approveOrder(st, R1, { orderId: over.id, stage: 'order-review', pass: true });
  assert.equal(over.status, 'central-approval');
  assert.throws(() => domain.approveOrder(st, C1, { orderId: over.id, stage: 'central-approval', pass: true }), /仅指定审批人/);
  assert.ok(domain.pendingApprovals(st, LP).some(function (o) { return o.id === over.id; }), '历史无指派单在刘鹏待审可见');
  domain.approveOrder(st, LP, { orderId: over.id, stage: 'central-approval', pass: true });
  assert.equal(over.status, 'supplier');
});

test('31. 品类一键上下架：仅超管可用、整品类生效、不影响其它品类与在途订单', () => {
  const st = clone(SEED_STATE);
  const LI = { id: 'LiHua', name: '李华', role: 'central', department: '运营管理部', stores: [] };
  const XT = { id: 'XieWenTao', name: '谢文涛', role: 'central', department: '运营管理部', stores: [] };

  // 非配置管理员（含分管负责人、普通中台）无权整品类上下架；demo 配置管理员 C 允许
  [S, R, D, SUP1, LI, XT, { id: 'OtherCentral', role: 'central' }].forEach(function (actor) {
    assert.throws(() => domain.setCatalogCategoriesAvailability(st, actor, { categories: ['印刷品物料'], enabled: false }), /仅系统管理员/);
  });
  assert.ok(domain.canManageCatalogItem(C, null), 'demo 配置管理员具备目录管理权限');
  assert.throws(() => domain.setCatalogCategoriesAvailability(st, LP, { categories: ['未知品类'], enabled: false }), /未知物资品类/);

  const before = domain.catalogOf(st).filter(function (p) { return p.category === '印刷品物料' && p.enabled !== false; }).length;
  assert.ok(before > 0, '默认存在在售印刷品物资');

  // 下架整个印刷品 + 客诉品类
  const off = domain.setCatalogCategoriesAvailability(st, LP, { categories: ['印刷品物料', '客诉维护物资'], enabled: false });
  assert.equal(off.audit.decision, '批量下架品类物资');
  assert.equal(off.changed.length, before + domain.catalogOf(SEED_STATE).filter(function (p) { return p.category === '客诉维护物资' && p.enabled !== false; }).length);
  assert.ok(domain.catalogOf(st).filter(function (p) { return p.enabled !== false && (p.category === '印刷品物料' || p.category === '客诉维护物资'); }).length === 0, '两品类全部下架');

  // 增值服务与其它品类保持原状，仍可下单
  const rvBefore = domain.catalogOf(SEED_STATE).filter(function (p) { return p.category === '增值服务' && p.enabled !== false; }).length;
  const rvAfter = domain.catalogOf(st).filter(function (p) { return p.category === '增值服务' && p.enabled !== false; }).length;
  assert.equal(rvAfter, rvBefore, '增值服务不受影响');
  const rvItem = domain.catalogOf(st).filter(function (p) { return p.category === '增值服务' && p.enabled !== false; })[0];
  assert.ok(domain.computeQuote(st, { store: '萃云阁店', items: [{ id: rvItem.id, qty: 1 }] }).total > 0, '增值服务仍可试算下单');
  assert.throws(() => domain.computeQuote(st, { store: '萃云阁店', items: [{ id: 'OP-001', qty: 1 }] }), /已下架/);

  // 重复下架不产生变更；再次上架恢复
  const again = domain.setCatalogCategoriesAvailability(st, LP, { categories: ['印刷品物料', '客诉维护物资'], enabled: false });
  assert.equal(again.changed.length, 0, '重复下架幂等');
  const on = domain.setCatalogCategoriesAvailability(st, LP, { categories: ['印刷品物料'], enabled: true });
  assert.equal(on.changed.length, before, '印刷品整品类恢复上架');
  assert.equal(on.audit.decision, '批量上架品类物资');
  assert.ok(domain.computeQuote(st, { store: '萃云阁店', items: [{ id: domain.catalogOf(st).filter(function (p) { return p.category === '印刷品物料' && p.enabled !== false; })[0].id, qty: 1 }] }).total > 0);
});
