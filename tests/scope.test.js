/* 服务端数据可见范围：纯函数单元测试 */
const test = require('node:test');
const assert = require('node:assert/strict');
const scope = require('../server/scope');
const identity = require('../server/identity');
const supplierFromState = scope.supplierFromState;

const CENTRAL = { id: 'C', role: 'central', stores: [], zone: null, department: '运营管理部' };
const ADMIN = { id: 'LiuPeng', role: 'central', stores: [], zone: null, department: '运营管理部' };
// 注意：店长 profile 里也带 zone（来自花名册），绝不能因此放行整个战区
const STORE_A = { id: 'SA', role: 'store', stores: ['门店A'], zone: '战区一' };
const STORE_B = { id: 'SB', role: 'store', stores: ['门店B'], zone: '战区一' };
// 运营官：role=store + 授权 reason 含「运营官」→ composeProfile 打 isOperator 标记
const OPERATOR = { id: 'OP1', role: 'store', stores: ['门店A'], zone: '战区一', isOperator: true };
const REGION = { id: 'R', role: 'region', stores: [], zone: '战区一' };
const DEPT = { id: 'D', role: 'department', stores: [], zone: null, department: '人力资源部' };
const SUP_A = { id: 'SUPA', role: 'supplier', stores: [], supplier: '供应商甲', contracts: ['HT-A'] };
const SUP_B = { id: 'SUPB', role: 'supplier', stores: [], supplier: '供应商乙', contracts: ['HT-B'] };

function makeState() {
  return {
    revision: 7,
    budget: 5000,
    orders: [
      { id: 'O1', store: '门店A', zone: '战区一', purchaseType: 'store',
        supplierRecords: { '供应商甲': { status: 'done' } },
        items: [{ id: 'I1', contractRef: 'HT-A', supplier: '供应商甲' }] },
      { id: 'O2', store: '门店B', zone: '战区一', purchaseType: 'store',
        supplierRecords: { '供应商乙': { status: 'done' } },
        items: [{ id: 'I2', contractRef: 'HT-B', supplier: '供应商乙' }] },
      { id: 'O3', store: '门店C', zone: '战区二', purchaseType: 'store',
        supplierRecords: { '供应商甲': { status: 'done' } },
        items: [{ id: 'I3', contractRef: 'HT-A', supplier: '供应商甲' }] },
      { id: 'D1', store: '公司总部', zone: '总部', purchaseType: 'department', department: '人力资源部',
        supplierRecords: { '供应商乙': { status: 'done' } }, items: [] },
      { id: 'D2', store: '公司总部', zone: '总部', purchaseType: 'department', department: '财务部',
        supplierRecords: {}, items: [] }
    ],
    recons: [
      { id: 'DZ-001', supplier: '供应商甲', lines: [{ order: 'O1' }, { order: 'O3' }] },
      { id: 'DZ-002', supplier: '供应商乙', lines: [{ order: 'O2' }] }
    ],
    serverAudit: [
      { orderId: 'O1', kind: 'approval' },
      { orderId: 'O2', kind: 'approval' },
      { orderId: 'D1', kind: 'approval' },
      { kind: 'budget', note: '调整总预算' }
    ],
    catalogCustom: { added: [], updated: {}, deleted: {} }
  };
}
const ids = (s) => s.orders.map((o) => o.id).sort();

test('超管（刘鹏）看到全部订单、对账单与审计', () => {
  const out = scope.visibleState(makeState(), ADMIN);
  assert.deepEqual(ids(out), ['D1', 'D2', 'O1', 'O2', 'O3']);
  assert.equal(out.recons.length, 2);
  assert.equal(out.serverAudit.length, 4);
});

test('普通中台默认只看自己提交 + 待自己审批 + 自己审批过的订单', () => {
  const st = makeState();
  // C 提交 D1；待 C 审批 O2（central-approval 指定 C）；C 审批过 O3；O1 与 C 无关
  st.orders[0].status = 'done';                                   // O1 无关
  st.orders[1].status = 'central-approval'; st.orders[1].approvalAssignee = 'C'; // O2 待 C 审批
  st.orders[2].status = 'done';                                   // O3 由 C 审批过
  st.orders[3].submittedBy = 'C';                                 // D1 由 C 提交
  st.serverAudit = [
    { orderId: 'O3', kind: 'approval', actor: 'C' },
    { kind: 'budget', note: '调整总预算' }
  ];
  const out = scope.visibleState(st, CENTRAL);
  assert.deepEqual(ids(out), ['D1', 'O2', 'O3']);
  // 全局审计保留；O1 的订单级审计不下发
  assert.equal(out.serverAudit.length, 2);
  assert.deepEqual(out.serverAudit.map((a) => a.orderId).filter(Boolean), ['O3']);
});

test('历史金额审批节点不再按金额档位挡住中台：tier=region 也可见可审', () => {
  const st = makeState();
  st.orders[0].status = 'done';
  st.orders[1].status = 'amount-approval'; st.orders[1].tier = 'region'; // O2 历史节点
  st.orders[2].status = 'done';
  const out = scope.visibleState(st, CENTRAL);
  assert.ok(ids(out).includes('O2'), '普通中台应能看到历史金额审批节点订单');
});

test('店长只看本门店，即使 profile 带 zone 也不看整个战区', () => {
  const out = scope.visibleState(makeState(), STORE_A);
  assert.deepEqual(ids(out), ['O1']);
  assert.deepEqual(ids(scope.visibleState(makeState(), STORE_B)), ['O2']);
  assert.equal(out.recons.length, 0);
  assert.deepEqual(out.serverAudit.map((a) => a.orderId), ['O1']);
});

test('composeProfile 只给「运营官代下单」授权打 isOperator 标记', () => {
  const account = { id: 'OP1', name: '测试运营官', active: true };
  const grants = [
    { account: 'OP1', role: 'store', dimension: 'stores', value: ['门店A'], zone: '战区一',
      reason: '运营官代下单（第一战区全部门店）', active: true },
    { account: 'OP1', role: 'store', dimension: 'stores', value: ['门店B'], zone: '战区一',
      reason: '本职', active: true }
  ];
  const p = identity.composeProfile(account, grants, {}, '2026-12-12');
  assert.equal(p.role, 'store');
  assert.equal(p.isOperator, true);
  assert.equal(p.zone, '战区一');
  assert.deepEqual(p.stores, ['门店A', '门店B']);
  // 普通多店店长：reason 是「本职」，绝不能误判为运营官
  const normal = identity.composeProfile(
    { id: 'SA', name: '多店店长', active: true },
    [{ account: 'SA', role: 'store', dimension: 'stores', value: ['门店A', '门店B'],
       zone: '战区一', reason: '本职', active: true }], {}, '2026-12-12');
  assert.equal(normal.isOperator, false);
});

test('运营官看本战区全部门店订单（含授权清单外的新店），不看别的战区和总部部门单', () => {
  const st = makeState();
  st.orders.push({ id: 'O4', store: '新开门店X', zone: '战区一', purchaseType: 'store',
    supplierRecords: {}, items: [] });
  const out = scope.visibleState(st, OPERATOR);
  assert.deepEqual(ids(out), ['O1', 'O2', 'O4']);
  assert.equal(out.recons.length, 0);
  assert.deepEqual(out.serverAudit.map((a) => a.orderId), ['O1', 'O2']);
});

test('带 zone 但无 isOperator 标记的多店店长不会看到战区其它门店', () => {
  const p = { id: 'MULTI', role: 'store', stores: ['门店A', '门店B'], zone: '战区一' };
  const st = makeState();
  st.orders.push({ id: 'O4', store: '新开门店X', zone: '战区一', purchaseType: 'store' });
  assert.deepEqual(ids(scope.visibleState(st, p)), ['O1', 'O2']);
});

test('战区负责人看本战区所有门店订单，不看别的战区和总部部门单', () => {
  const out = scope.visibleState(makeState(), REGION);
  assert.deepEqual(ids(out), ['O1', 'O2']);
  assert.equal(out.recons.length, 0);
  assert.equal(out.serverAudit.length, 2);
});

test('供应商只看自己 supplierRecords 命中的订单（含跨战区）', () => {
  const out = scope.visibleState(makeState(), SUP_A);
  assert.deepEqual(ids(out), ['O1', 'O3']);
  assert.deepEqual(out.recons.map((r) => r.id), ['DZ-001']);
  assert.deepEqual(out.serverAudit.map((a) => a.orderId), ['O1']);
  assert.deepEqual(ids(scope.visibleState(makeState(), SUP_B)), ['D1', 'O2']);
});

test('供应商只有合同授权时按 contractRef 兜底', () => {
  const p = { id: 'SUPA2', role: 'supplier', supplier: '', contracts: ['HT-A'] };
  assert.deepEqual(ids(scope.visibleState(makeState(), p)), ['O1', 'O3']);
});

test('部门采购员只看本部门采购单', () => {
  assert.deepEqual(ids(scope.visibleState(makeState(), DEPT)), ['D1']);
});

test('无身份或未知角色看不到任何业务明细', () => {
  const raw = makeState();
  for (const p of [null, undefined, {}, { id: 'X', role: 'guest', stores: ['门店A'] }]) {
    const out = scope.visibleState(raw, p);
    assert.deepEqual(ids(out), []);
    assert.equal(out.recons.length, 0);
    assert.equal(out.serverAudit.length, 0);
  }
});

test('中台改合同后供应商身份随当前合同变化，不依赖启动时的静态映射', () => {
  const profile = { id: 'SUPA', role: 'supplier', supplier: '旧供应商', contracts: ['HT-X'] };
  const changed = supplierFromState({ contracts: [{ id: 'HT-X', supplier: '新供应商' }] }, profile);
  assert.equal(changed.supplier, '新供应商');
  assert.equal(profile.supplier, '旧供应商', '不应修改原始 profile');
  assert.equal(supplierFromState({ contracts: [] }, CENTRAL), CENTRAL);
});

test('配置字段保留，且裁剪不修改原始 state', () => {
  const raw = makeState();
  const before = JSON.stringify(raw);
  const out = scope.visibleState(raw, STORE_A);
  assert.equal(out.revision, 7);
  assert.equal(out.budget, 5000);
  assert.deepEqual(out.catalogCustom, raw.catalogCustom);
  assert.equal(JSON.stringify(raw), before);
  assert.notEqual(out.orders, raw.orders);
});

test('供应商视角隐藏全公司预算与竞品合同，仅保留自身合同', () => {
  const raw = Object.assign(makeState(), {
    budgetConfig: { rooms: { '太古里店': 100 } },
    flex: 20000,
    approvalConfig: { autoMax: 500 },
    contracts: [
      { id: 'HT-1', supplier: '深礼堂（演示）', total: 300000 },
      { id: 'HT-2', supplier: '智合印刷', total: 150000 }
    ]
  });
  const out = scope.visibleState(raw, { id: 'SUP-1', role: 'supplier', supplier: '深礼堂（演示）' });
  assert.equal(out.budgetConfig, undefined);
  assert.equal(out.flex, undefined);
  assert.equal(out.approvalConfig, undefined);
  assert.equal(out.contracts.length, 1);
  assert.equal(out.contracts[0].supplier, '深礼堂（演示）');
});
