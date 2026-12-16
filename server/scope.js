/* 安居乐寓采购 · 服务端数据可见范围
 *
 * /api/state 与 /api/action 返回给前端的 state 必须先过这里。
 * 原则：业务规则（domain.js）继续用完整 state 重放，只有"返回给浏览器"时才裁剪。
 *
 * 重要：合成 profile 里店长也带 zone 字段（来自花名册），
 * 所以判定必须严格按 role 分支，不能看到 zone 匹配就放行，
 * 否则店长会看到整个战区的订单。
 * 唯一例外是运营官（profile.isOperator，由授权 reason 明确标记）：
 * 组织架构在店长之上、战区负责人之下，阅读范围 = 所在战区全部门店。
 */
'use strict';

const perm = require('../miniprogram/utils/perm');
const { CONTRACT_APPROVAL_DEFAULT } = require('../miniprogram/data/rules');
const isAdmin = perm.isAdmin;

function asSet(arr) {
  return new Set(Array.isArray(arr) ? arr.filter(Boolean).map(String) : []);
}

/* 该订单是否正等待该中台账号审批（口径与 domain.pendingApprovals 一致）。
 * 放行这些单，普通中台才能完成自己的审批工作。 */
function centralApprovable(o, profile, state) {
  const me = String(profile.id || '');
  const status = o.status;
  // 历史节点统一由中台收口：不再按金额档位区分可见与可审批
  if (['budget-central', 'dept-approval', 'amount-approval'].indexOf(status) >= 0) return true;
  // 增值服务：仅指定审批人
  if (status === 'revenue-approval') {
    return me && String(o.revenueApprover || '') === me;
  }
  // 合同分流审批：指定人；客诉历史单（无指定人）按当前客诉审批人（默认刘鹏）校验
  // 客诉预算内在战区节点已直发，不会到这里；超预算单不再对任意中台放行。
  if (status === 'central-approval') {
    const configured = (state && state.approvalConfig && state.approvalConfig.customerApprover) ||
      CONTRACT_APPROVAL_DEFAULT.customer;
    const expected = String(o.approvalAssignee || configured || '');
    return !!(me && expected && String(expected) === me);
  }
  return false;
}

/* 返回该身份可见的订单 id 集合 */
function visibleOrderIds(state, profile) {
  const ids = new Set();
  const orders = Array.isArray(state && state.orders) ? state.orders : [];
  if (!profile) return ids;
  if (profile.role === 'central') {
    // 超管（系统管理员）与公司运营负责人（王洁舒）：看全公司订单。
    if ((typeof isAdmin === 'function' && isAdmin(profile)) || (typeof perm.isOpsLead === 'function' && perm.isOpsLead(profile))) {
      orders.forEach(function (o) { if (o && o.id) ids.add(o.id); });
      return ids;
    }
    // 普通中台：默认只看与自己相关的订单——
    //   ① 自己提交的；② 待自己审批的；③ 自己审批过的（审计记录 actor = 本人）。
    // 其它门店/他人的订单不下发，前端即使切到"全部"也拿不到。
    const me = String(profile.id || '');
    const audits = Array.isArray(state && state.serverAudit) ? state.serverAudit : [];
    const approvedIds = new Set();
    audits.forEach(function (a) {
      if (!a || !a.orderId) return;
      const actor = String(a.actor || '');
      if (actor === me || (typeof a.role === 'string' && a.role.indexOf('（' + me + '）') >= 0)) {
        approvedIds.add(String(a.orderId));
      }
    });
    orders.forEach(function (o) {
      if (!o || !o.id) return;
      const submittedByMe = me && String(o.submittedBy || '') === me;
      if (submittedByMe || approvedIds.has(String(o.id)) || centralApprovable(o, profile, state)) ids.add(o.id);
    });
    return ids;
  }

  const stores = asSet(profile.stores);
  const contracts = asSet(profile.contracts);
  const supplier = String(profile.supplier || '');
  const zone = String(profile.zone || '');
  const department = String(profile.department || '');

  orders.forEach(function (o) {
    if (!o || !o.id) return;
    let ok = false;
    if (profile.role === 'store') {
      if (stores.size && stores.has(String(o.store))) ok = true;
      // 运营官（isOperator 由授权 reason 明确标记）：阅读范围 = 所在战区全部门店，
      // 含尚未列入授权门店清单的新店；普通店长即使 profile 带 zone 也不走这里。
      else if (profile.isOperator && zone && String(o.zone) === zone) ok = true;
    } else if (profile.role === 'region' && zone && String(o.zone) === zone) {
      ok = true;
    } else if (profile.role === 'department' && department &&
               o.purchaseType === 'department' && String(o.department) === department) {
      ok = true;
    } else if (profile.role === 'supplier') {
      const records = (o.supplierRecords && typeof o.supplierRecords === 'object') ? o.supplierRecords : {};
      if (supplier && Object.prototype.hasOwnProperty.call(records, supplier)) {
        ok = true;
      } else if (contracts.size && Array.isArray(o.items)) {
        ok = o.items.some(function (it) {
          return it && (contracts.has(String(it.contractRef || '')) || contracts.has(String(it.contract || '')));
        });
      }
    }
    if (ok) ids.add(o.id);
  });
  return ids;
}

/* 对账单：中台全部；供应商只看自己抬头的；门店/战区/部门不下发
 * （门店侧的单行对账进度已在订单 item.reconPending 上体现） */
function visibleRecons(state, profile) {
  const recons = Array.isArray(state && state.recons) ? state.recons : [];
  if (!profile) return [];
  if (profile.role === 'central') return recons.slice();
  if (profile.role === 'supplier' && profile.supplier) {
    return recons.filter(function (r) { return r && String(r.supplier) === String(profile.supplier); });
  }
  return [];
}

/* 审计：中台全部；其他角色只保留与"可见订单"相关的记录，
 * 没有 orderId 的全局操作（改预算、改合同等）不下发 */
function visibleAudit(state, profile, ids) {
  const audits = Array.isArray(state && state.serverAudit) ? state.serverAudit : [];
  if (!profile) return [];
  if (profile.role === 'central') {
    if (isAdmin(profile)) return audits.slice();
    // 普通中台：全局操作（无 orderId，如改预算/合同/审批配置）要看，
    // 订单级操作只保留自己可见订单的，避免从审计里看到无权订单的信息。
    return audits.filter(function (a) {
      if (!a) return false;
      if (!a.orderId) return true;
      return ids.has(String(a.orderId));
    });
  }
  return audits.filter(function (a) { return a && a.orderId && ids.has(String(a.orderId)); });
}

/* 裁剪后的 state：配置类字段（预算、目录、合同、审批配置、revision 等）原样保留，
 * 前端渲染目录和预算需要；敏感的业务明细按身份过滤。 */
function visibleState(state, profile) {
  if (!state) return state;
  const ids = visibleOrderIds(state, profile);
  const out = Object.assign({}, state);
  out.orders = (Array.isArray(state.orders) ? state.orders : []).filter(function (o) {
    return o && ids.has(o.id);
  });
  out.recons = visibleRecons(state, profile);
  out.serverAudit = visibleAudit(state, profile, ids);
  if (profile && profile.role === 'supplier') {
    delete out.budgetConfig;
    delete out.flex;
    delete out.storeBudgets;
    delete out.approvalConfig;
    const contracts = asSet(profile.contracts);
    const sup = String(profile.supplier || '');
    if (Array.isArray(out.contracts)) {
      out.contracts = out.contracts.filter(function (c) {
        return c && ((sup && String(c.supplier) === sup) || (contracts.size && contracts.has(String(c.id))));
      });
    }
  }
  return out;
}

/* 中台改合同后，供应商身份要跟着当前合同走，不能停留在启动时的静态映射。
 * 授权里的合同 id 不变，只重新解析它对应的供应商名。 */
function supplierFromState(state, profile, defaults) {
  if (!profile || profile.role !== 'supplier') return profile;
  const fallback = Array.isArray(defaults) ? defaults : [];
  const contracts = (state && Array.isArray(state.contracts) && state.contracts.length)
    ? state.contracts : fallback;
  const map = {};
  contracts.forEach(function (c) { if (c && c.id && c.supplier) map[c.id] = c.supplier; });
  const names = (profile.contracts || []).map(function (id) { return map[id]; }).filter(Boolean);
  if (!names.length) return profile;
  const out = Object.assign({}, profile);
  out.supplier = names[0];
  return out;
}

module.exports = {
  visibleOrderIds: visibleOrderIds,
  visibleRecons: visibleRecons,
  visibleAudit: visibleAudit,
  visibleState: visibleState,
  supplierFromState: supplierFromState
};
