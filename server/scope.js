/* 安居乐寓采购 · 服务端数据可见范围
 *
 * /api/state 与 /api/action 返回给前端的 state 必须先过这里。
 * 原则：业务规则（domain.js）继续用完整 state 重放，只有"返回给浏览器"时才裁剪。
 *
 * 重要：合成 profile 里店长也带 zone 字段（来自花名册），
 * 所以判定必须严格按 role 分支，不能看到 zone 匹配就放行，
 * 否则店长会看到整个战区的订单。
 */
'use strict';

function asSet(arr) {
  return new Set(Array.isArray(arr) ? arr.filter(Boolean).map(String) : []);
}

/* 返回该身份可见的订单 id 集合 */
function visibleOrderIds(state, profile) {
  const ids = new Set();
  const orders = Array.isArray(state && state.orders) ? state.orders : [];
  if (!profile) return ids;
  if (profile.role === 'central') {
    orders.forEach(function (o) { if (o && o.id) ids.add(o.id); });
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
    if (profile.role === 'store' && stores.size && stores.has(String(o.store))) {
      ok = true;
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
  if (profile.role === 'central') return audits.slice();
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
