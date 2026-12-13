/* 统计看板与统一对账 */
(function (Views) {
  const RECON_STATUS = {
    'supplier-pending': { label: '待供应商确认', cls: 'warn' },
    'supplier-confirmed': { label: '已确认待锁定', cls: 'info' },
    'locked': { label: '已锁定', cls: 'good' },
    'disputed': { label: '有差异', cls: 'bad' },
    'voided': { label: '已作废', cls: 'gray' }
  };

  Views.reports = function (root, r, ctx) {
    const domain = BIZ.domain;
    const me = ctx.me;
    let state = ctx.state;
    let budgets = domain.budgetSummary(state, me);
    let report = domain.reportSummary(state);
    let depts = me.role === 'central' ? domain.departmentSummary(state) : [];

    function refreshData() {
      state = Store.loadState();
      budgets = domain.budgetSummary(state, me);
      report = domain.reportSummary(state);
      depts = me.role === 'central' ? domain.departmentSummary(state) : [];
    }

    const isAdmin = !!(BIZ.perm && typeof BIZ.perm.isAdmin === 'function' && BIZ.perm.isAdmin(me));
    const isOperator = !!(me && me.role === 'store' && me.isOperator && me.zone);
    const isStoreOnly = me.role === 'store' && !isOperator;
    const isRegionOrOp = me.role === 'region' || isOperator;
    const isCentralNonAdmin = me.role === 'central' && !isAdmin;

    const tabs = [{ key: 'overview', label: '数据总览' }];
    if (isStoreOnly) {
      if (budgets.length) tabs.push({ key: 'budget', label: '预算明细' });
    } else if (isRegionOrOp) {
      if (budgets.length) tabs.push({ key: 'budget', label: '预算占用' });
      tabs.push({ key: 'contract', label: '合同与预算' });
      tabs.push({ key: 'zone', label: '战区金额' });
    } else if (isCentralNonAdmin) {
      tabs.push({ key: 'contract', label: '合同与预算' });
      tabs.push({ key: 'supplier', label: '供应商' });
    } else if (isAdmin) {
      if (budgets.length) tabs.push({ key: 'budget', label: '预算占用' });
      tabs.push({ key: 'contract', label: '合同与预算' });
      tabs.push({ key: 'zone', label: '战区金额' });
      tabs.push({ key: 'dept', label: '部门' });
      tabs.push({ key: 'supplier', label: '供应商' });
      tabs.push({ key: 'recon', label: '对账' });
    } else {
      tabs.push({ key: 'supplier', label: '供应商' });
      if (me.role === 'supplier') tabs.push({ key: 'recon', label: '对账' });
    }

    let tab = r.query.tab && tabs.some(function (t) { return t.key === r.query.tab; }) ? r.query.tab : 'overview';
    if (me.role === 'supplier' && r.query.tab !== 'supplier') tab = r.query.tab === 'recon' ? 'recon' : 'supplier';
    const openRecons = {};

    /* ---------------- 可视化图表工具（纯 SVG/CSS，零依赖） ---------------- */
    const PALETTE = {
      community: 'var(--cat-community)', customer: 'var(--cat-customer)', marketing: 'var(--cat-marketing)',
      brand: 'var(--brand)', good: 'var(--good)', warn: 'var(--warn)', violet: 'var(--violet)', info: 'var(--info)'
    };
    const STATUS_COLORS = {
      'supplier': '#94a3b8', 'preparing': '#38bdf8', 'delivering': '#6366f1',
      'delivered': '#0ea5e9', 'partial': '#f59e0b', 'done': 'var(--good)',
      'settle-supplier': '#8b5cf6', 'settled': 'var(--good)',
      'order-review': '#f59e0b', 'budget-region': '#f59e0b', 'budget-central': '#f97316',
      'amount-approval': '#f97316', 'central-approval': '#f97316', 'revenue-approval': '#f97316',
      'dept-approval': '#f97316', 'rejected': 'var(--bad)', 'cancelled': '#9ca3af'
    };
    function fmtK(n) {
      n = Number(n || 0);
      return n >= 10000 ? (n / 10000).toFixed(n % 10000 === 0 ? 0 : 1) + '万' : UI.money(n);
    }
    // 环形进度图：value/total，中心显示百分比
    function donut(value, total, color) {
      const pct = total > 0 ? Math.max(0, Math.min(100, Math.round(value / total * 100))) : 0;
      const R = 52, C = 2 * Math.PI * R;
      const off = C * (1 - pct / 100);
      return '<div class="donut-wrap">' +
        '<svg viewBox="0 0 120 120" class="donut">' +
          '<circle cx="60" cy="60" r="' + R + '" class="donut-track"></circle>' +
          '<circle cx="60" cy="60" r="' + R + '" class="donut-fill" style="stroke:' + (color || PALETTE.brand) + ';stroke-dasharray:' + C.toFixed(1) + ';stroke-dashoffset:' + off.toFixed(1) + '"></circle>' +
        '</svg>' +
        '<div class="donut-center"><b>' + pct + '%</b><span>已使用</span></div>' +
      '</div>';
    }
    // 横向条形：label + 金额 + 占比条
    function hbar(label, value, max, color, sub) {
      const pct = max > 0 ? Math.max(0, Math.min(100, Math.round(value / max * 100))) : 0;
      return '<div class="ch-row">' +
        '<div class="ch-row-top"><span class="ch-label">' + UI.esc(label) + '</span>' +
          '<span class="ch-value">¥' + UI.money(value) + '</span></div>' +
        '<div class="ch-track"><i style="width:' + pct + '%;background:' + (color || PALETTE.brand) + '"></i></div>' +
        (sub ? '<div class="ch-sub">' + UI.esc(sub) + '</div>' : '') +
      '</div>';
    }
    // 迷你柱状趋势图（近 N 期金额）
    function trendBars(points, color) {
      if (!points.length) return '<div class="ch-empty">暂无趋势数据</div>';
      const max = Math.max.apply(null, points.map(function (p) { return p.value; })) || 1;
      return '<div class="trend-bars">' + points.map(function (p) {
        const h = Math.max(4, Math.round(p.value / max * 100));
        return '<div class="tb-col" title="' + UI.esc(p.label) + '：¥' + UI.money(p.value) + '">' +
          '<div class="tb-bar" style="height:' + h + '%;background:' + (color || PALETTE.brand) + '"></div>' +
          '<div class="tb-label">' + UI.esc(p.label) + '</div>' +
        '</div>';
      }).join('') + '</div>';
    }

    function overviewPanel() {
      const orders = domain.visibleOrders(state, me);
      const valid = orders.filter(function (o) { return ['rejected', 'cancelled'].indexOf(o.status) < 0; });
      const t = report.totals || {};
      const totalOrders = valid.length;
      const totalReq = valid.reduce(function (s, o) { return s + Number(o.total || 0); }, 0);
      const doneOrders = valid.filter(function (o) { return o.status === 'done' || o.status === 'settled'; }).length;
      const inFlight = valid.filter(function (o) { return ['supplier', 'preparing', 'delivering', 'delivered', 'partial'].indexOf(o.status) >= 0; }).length;

      // 预算合计（对当前身份可见的门店）
      const bTotal = budgets.reduce(function (s, b) { return s + Number(b.budget || 0); }, 0);
      const bUsed = budgets.reduce(function (s, b) { return s + Number(b.used || 0); }, 0);

      // 三大科目（取 budgets[0].items 的 key/name）
      const subjectKeys = (budgets[0] && budgets[0].items || []).map(function (i) { return i.key; });
      const subjectNames = (budgets[0] && budgets[0].items || []).map(function (i) { return i.name; });
      const subjects = subjectKeys.map(function (k, i) {
        const used = budgets.reduce(function (s, b) {
          const it = (b.items || []).filter(function (x) { return x.key === k; })[0];
          return s + (it ? Number(it.used || 0) : 0);
        }, 0);
        const budget = budgets.reduce(function (s, b) {
          const it = (b.items || []).filter(function (x) { return x.key === k; })[0];
          return s + (it ? Number(it.budget || 0) : 0);
        }, 0);
        return { key: k, name: subjectNames[i] || k, used: used, budget: budget };
      }).filter(function (x) { return x.budget > 0; });
      const subjectMax = Math.max.apply(null, subjects.map(function (x) { return x.budget; })) || 1;

      // 战区金额（门店单，按战区）
      const zoneAgg = {};
      valid.forEach(function (o) {
        if (o.purchaseType === 'department') return;
        const k = o.zone || '未归属';
        if (!zoneAgg[k]) zoneAgg[k] = { key: k, amount: 0, orders: 0 };
        zoneAgg[k].amount += Number(o.total || 0);
        zoneAgg[k].orders++;
      });
      const zones = Object.keys(zoneAgg).map(function (k) { return zoneAgg[k]; })
        .sort(function (a, b) { return b.amount - a.amount; });
      const zoneMax = Math.max.apply(null, zones.map(function (z) { return z.amount; })) || 1;

      // 订单状态分布
      const statusAgg = {};
      valid.forEach(function (o) {
        const k = o.status || 'unknown';
        if (!statusAgg[k]) statusAgg[k] = { key: k, n: 0, amount: 0 };
        statusAgg[k].n++;
        statusAgg[k].amount += Number(o.total || 0);
      });
      const statusList = Object.keys(statusAgg).map(function (k) {
        return Object.assign({ label: BIZ.fmt.statusLabel(k) || k, color: STATUS_COLORS[k] || PALETTE.info }, statusAgg[k]);
      }).sort(function (a, b) { return b.n - a.n; });
      const statusMax = Math.max.apply(null, statusList.map(function (s) { return s.n; })) || 1;

      // 月度下单趋势（最近 6 个有数据的月份）
      const monthAgg = {};
      valid.forEach(function (o) {
        const m = String(o.createdAt || o.created || '').slice(0, 7);
        if (!m) return;
        if (!monthAgg[m]) monthAgg[m] = { key: m, amount: 0 };
        monthAgg[m].amount += Number(o.total || 0);
      });
      const months = Object.keys(monthAgg).sort().slice(-6).map(function (m) {
        return { label: m.slice(5) + '月', value: monthAgg[m].amount };
      });

      function topItems(orderList, limit) {
        const map = {};
        orderList.forEach(function (o) {
          (o.items || []).forEach(function (it) {
            const k = it.name || it.id || '未知物资';
            if (!map[k]) map[k] = { name: k, amount: 0, qty: 0, unit: it.unit || '件' };
            map[k].amount += Number(it.price || 0) * Number(it.qty || 0);
            map[k].qty += Number(it.qty || 0);
          });
        });
        return Object.keys(map).map(function (k) { return map[k]; })
          .sort(function (a, b) { return b.amount - a.amount; })
          .slice(0, limit || 5);
      }
      const topList = topItems(valid, 5);
      const topMax = Math.max.apply(null, topList.map(function (x) { return x.amount; })) || 1;
      const issueOrders = valid.filter(function (o) { return !!o.hasDeliveryIssue; });
      const shippedUnconfirmed = valid.filter(function (o) { return o.tracking && o.tracking.trackingNo && o.status !== 'done'; });
      const unsentMailOrders = valid.filter(function (o) { return o.status === 'supplier' && !o.mailSentAt; });
      const pendingMyApprovals = domain.pendingApprovals(state, me);
      const visibleIds = orders.map(function (o) { return o.id; });
      const overdueCount = domain.slaEntries(state).filter(function (x) {
        return visibleIds.indexOf(x.orderId) >= 0 && x.level === 'overdue';
      }).length;

      function renderKpis(list) {
        return '<div class="ov-kpis">' + list.map(function (k) {
          return '<div class="ov-kpi"><div class="ov-kpi-top"><span>' + k.label + '</span>' +
            '<span class="ov-kpi-ic" style="color:' + k.color + '">' + UI.icon(k.icon, 'sm') + '</span></div>' +
            '<div class="ov-kpi-val" style="color:' + k.color + '">' + k.value + '</div>' +
            '<div class="ov-kpi-sub">' + UI.esc(k.sub) + '</div></div>';
        }).join('') + '</div>';
      }

      function topItemsCard(title) {
        return '<div class="ov-card">' +
          '<div class="ov-card-h">' + title + ' <span class="ov-hint">按采购金额</span></div>' +
          (topList.length ? topList.map(function (it) {
            return hbar(it.name, it.amount, topMax, PALETTE.brand, it.qty + ' ' + it.unit);
          }).join('') : '<div class="ch-empty">暂无采购明细</div>') +
        '</div>';
      }

      function statusCard(title) {
        return '<div class="ov-card ov-wide">' +
          '<div class="ov-card-h">' + title + ' <span class="ov-hint">' + totalOrders + ' 笔订单</span></div>' +
          (statusList.length ? '<div class="ov-status">' + statusList.map(function (s) {
            return '<div class="os-item">' +
              '<div class="os-dot" style="background:' + s.color + '"></div>' +
              '<div class="os-name">' + UI.esc(s.label) + '</div>' +
              '<div class="os-bar"><i style="width:' + Math.round(s.n / statusMax * 100) + '%;background:' + s.color + '"></i></div>' +
              '<div class="os-num">' + s.n + ' <span>单</span></div>' +
              '<div class="os-amt">¥' + UI.money(s.amount) + '</div>' +
            '</div>';
          }).join('') + '</div>' : '<div class="ch-empty">暂无订单</div>') +
        '</div>';
      }

      function subjectCard(title) {
        return '<div class="ov-card">' +
          '<div class="ov-card-h">' + title + ' <span class="ov-hint">按科目</span></div>' +
          (subjects.length ? subjects.map(function (s) {
            const pct = s.budget > 0 ? Math.round(s.used / s.budget * 100) : 0;
            const c = pct >= 90 ? 'var(--bad)' : pct >= 80 ? PALETTE.warn : (PALETTE[s.key] || PALETTE.brand);
            return hbar(s.name, s.used, subjectMax, c, '预算 ¥' + UI.money(s.budget) + ' · 占用 ' + pct + '%');
          }).join('') : '<div class="ch-empty">暂无预算科目数据</div>') +
        '</div>';
      }

      // 1. 门店店长视角：本店三科目余额 + 趋势 + 高频物资 + 待收货物流
      if (isStoreOnly) {
        const bAvail = Math.max(0, bTotal - bUsed);
        const kpis = [
          { label: '可用预算', value: '¥' + UI.money(bAvail), sub: bTotal > 0 ? '总额 ¥' + UI.money(bTotal) : '暂无预算', color: PALETTE.good, icon: 'bill' },
          { label: '已下单占用', value: '¥' + UI.money(bUsed), sub: bTotal > 0 ? '占用率 ' + Math.round(bUsed / bTotal * 100) + '%' : '暂无预算', color: PALETTE.warn, icon: 'chart' },
          { label: '待确认收货', value: shippedUnconfirmed.length + ' 单', sub: '已发货未完结', color: PALETTE.brand, icon: 'truck' },
          { label: '已完成', value: doneOrders + ' 单', sub: '共 ' + totalOrders + ' 笔有效单', color: PALETTE.violet, icon: 'check' }
        ];
        return '<div class="ov">' +
          renderKpis(kpis) +
          '<div class="ov-grid">' +
            subjectCard('本店三科目预算') +
            '<div class="ov-card"><div class="ov-card-h">本店月度采购趋势 <span class="ov-hint">近 ' + months.length + ' 期</span></div>' + trendBars(months, PALETTE.brand) + '</div>' +
            topItemsCard('本店高频采购物资 Top 5') +
            '<div class="ov-card">' +
              '<div class="ov-card-h">在途物流与待收货 <span class="ov-hint">' + shippedUnconfirmed.length + ' 单</span></div>' +
              (shippedUnconfirmed.length ? shippedUnconfirmed.slice(0, 5).map(function (o) {
                return '<a class="todo" style="padding:8px 0" href="#/order/' + UI.esc(o.id) + '">' +
                  '<div class="todo-main"><div class="todo-title">' + UI.esc(o.id) + ' · ' + UI.esc((o.tracking.carrier || '快递') + ' ' + o.tracking.trackingNo) + '</div>' +
                  '<div class="todo-sub">¥' + UI.money(o.total) + ' · 点击确认收货</div></div>' + UI.icon('right', 'xs') + '</a>';
              }).join('') : '<div class="ch-empty">暂无待确认收货的在途订单</div>') +
            '</div>' +
          '</div>' +
        '</div>';
      }

      // 2. 战区负责人 / 运营官视角：门店预算红黑榜 + 趋势 + 科目 + 到货异常
      if (isRegionOrOp) {
        const sortedStores = budgets.slice().sort(function (a, b) { return b.usedPct - a.usedPct; }).slice(0, 8);
        const storeMax = Math.max.apply(null, sortedStores.map(function (b) { return Number(b.budget || 0); })) || 1;
        const kpis = [
          { label: isOperator ? '战区有效单' : '待我审批', value: (isOperator ? totalOrders : pendingMyApprovals.length) + ' 单', sub: isOperator ? '本战区累计' : '请及时处理', color: PALETTE.brand, icon: 'check' },
          { label: '战区采购额', value: '¥' + UI.money(totalReq), sub: totalOrders + ' 笔有效订单', color: PALETTE.info, icon: 'box' },
          { label: '战区预算占用', value: '¥' + UI.money(bUsed), sub: bTotal > 0 ? '占总额度 ' + Math.round(bUsed / bTotal * 100) + '%' : '暂无预算', color: PALETTE.warn, icon: 'chart' },
          { label: '超时 / 异常', value: (overdueCount + issueOrders.length) + ' 单', sub: '超时 ' + overdueCount + ' · 异常 ' + issueOrders.length, color: (overdueCount + issueOrders.length) > 0 ? 'var(--bad)' : PALETTE.good, icon: 'alert' }
        ];
        return '<div class="ov">' +
          renderKpis(kpis) +
          '<div class="ov-grid">' +
            '<div class="ov-card">' +
              '<div class="ov-card-h">本战区门店预算占用排行 <span class="ov-hint">Top ' + sortedStores.length + '</span></div>' +
              (sortedStores.length ? sortedStores.map(function (b) {
                const c = b.usedPct >= 90 ? 'var(--bad)' : b.usedPct >= 75 ? PALETTE.warn : PALETTE.brand;
                return hbar(b.store, b.used, storeMax, c, '额度 ¥' + UI.money(b.budget) + ' · 占用 ' + b.usedPct + '%');
              }).join('') : '<div class="ch-empty">暂无门店预算数据</div>') +
            '</div>' +
            '<div class="ov-card"><div class="ov-card-h">本战区月度下单趋势 <span class="ov-hint">近 ' + months.length + ' 期</span></div>' + trendBars(months, PALETTE.brand) + '</div>' +
            subjectCard('本战区三大科目占用') +
            '<div class="ov-card">' +
              '<div class="ov-card-h">本战区到货异常 <span class="ov-hint">' + issueOrders.length + ' 单</span></div>' +
              (issueOrders.length ? issueOrders.slice(0, 5).map(function (o) {
                return '<a class="todo" style="padding:8px 0" href="#/order/' + UI.esc(o.id) + '">' +
                  '<div class="todo-main"><div class="todo-title">' + UI.esc(o.id + ' · ' + (o.store || '')) + '</div>' +
                  '<div class="todo-sub">' + UI.esc(o.lastIssueNote || '到货异常') + '</div></div>' + UI.icon('right', 'xs') + '</a>';
              }).join('') : '<div class="ch-empty">暂无到货异常反馈</div>') +
            '</div>' +
          '</div>' +
        '</div>';
      }

      // 3. 普通中台审批人视角：经手审批与物料执行（不展示无关的全公司预算环形图）
      if (isCentralNonAdmin) {
        const kpis = [
          { label: '待我审批', value: pendingMyApprovals.length + ' 单', sub: '需本人审批', color: PALETTE.warn, icon: 'check' },
          { label: '经手有效单', value: totalOrders + ' 单', sub: '提交及经手审批', color: PALETTE.brand, icon: 'box' },
          { label: '经手采购额', value: '¥' + UI.money(totalReq), sub: '有效订单累计', color: PALETTE.info, icon: 'chart' },
          { label: '已完成', value: doneOrders + ' 单', sub: '已确认收货', color: PALETTE.good, icon: 'truck' }
        ];
        return '<div class="ov">' +
          renderKpis(kpis) +
          '<div class="ov-grid">' +
            '<div class="ov-card"><div class="ov-card-h">经手订单月度趋势 <span class="ov-hint">近 ' + months.length + ' 期</span></div>' + trendBars(months, PALETTE.brand) + '</div>' +
            '<div class="ov-card"><div class="ov-card-h">经手订单战区分布 <span class="ov-hint">' + zones.length + ' 个战区</span></div>' +
              (zones.length ? zones.map(function (z) { return hbar(z.key, z.amount, zoneMax, PALETTE.brand, z.orders + ' 笔订单'); }).join('') : '<div class="ch-empty">暂无战区数据</div>') +
            '</div>' +
            topItemsCard('经手高频物资 Top 5') +
            statusCard('经手订单状态分布') +
          '</div>' +
        '</div>';
      }

      // 4. 系统管理员 / 超管（刘鹏）全局视角：监控条 + 合同水位 + 高频物资 + 全局趋势
      const cb = domain.contractBudgetReport(state);
      const contracts = (cb && cb.contracts) || [];
      const contractMax = Math.max.apply(null, contracts.map(function (c) { return Number(c.total || 0); })) || 1;
      const alertLinks = [];
      if (unsentMailOrders.length) alertLinks.push('<a href="#/console?tab=rules">待发汇总邮件 <b>' + unsentMailOrders.length + '</b> 单</a>');
      if (overdueCount) alertLinks.push('<a href="#/approvals">超时未审批 <b>' + overdueCount + '</b> 单</a>');
      if (issueOrders.length) alertLinks.push('<a href="#/orders">到货异常 <b>' + issueOrders.length + '</b> 单</a>');

      const kpis = [
        { label: '下单总额', value: '¥' + UI.money(totalReq), sub: totalOrders + ' 笔有效订单', color: PALETTE.brand, icon: 'box' },
        { label: '预算占用', value: '¥' + UI.money(bUsed), sub: bTotal > 0 ? '占总额度 ' + Math.round(bUsed / bTotal * 100) + '%' : '暂无预算', color: PALETTE.warn, icon: 'chart' },
        { label: '已完成', value: doneOrders + ' 单', sub: '已确认收货', color: PALETTE.good, icon: 'check' },
        { label: '进行中', value: inFlight + ' 单', sub: '待发货 / 配送中', color: PALETTE.violet, icon: 'truck' }
      ];

      return '<div class="ov">' +
        (alertLinks.length
          ? '<div class="alert warn mb12">' + UI.icon('alert', 'sm') +
              '<span>待关注：' + alertLinks.join(' · ') + '</span></div>'
          : '') +
        renderKpis(kpis) +

        '<div class="ov-grid">' +
          '<div class="ov-card">' +
            '<div class="ov-card-h">预算执行率 <span class="ov-hint">' + budgets.length + ' 家门店</span></div>' +
            '<div class="ov-donut-row">' + donut(bUsed, bTotal, PALETTE.brand) +
              '<div class="ov-legend">' +
                '<div><i style="background:' + PALETTE.brand + '"></i>已占用 <b>¥' + UI.money(bUsed) + '</b></div>' +
                '<div><i style="background:#eef2f7"></i>可用 <b>¥' + UI.money(Math.max(0, bTotal - bUsed)) + '</b></div>' +
                '<div class="ov-legend-total">总额度 ¥' + UI.money(bTotal) + '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +

          '<div class="ov-card">' +
            '<div class="ov-card-h">月度下单趋势 <span class="ov-hint">近 ' + months.length + ' 期</span></div>' +
            trendBars(months, PALETTE.brand) +
          '</div>' +

          '<div class="ov-card">' +
            '<div class="ov-card-h">框架合同消耗进度 <a class="ov-hint" href="#/reports?tab=contract">按月导出 →</a></div>' +
            (contracts.length ? contracts.map(function (c) {
              const p = c.usedPct || 0;
              const col = p >= 90 ? 'var(--bad)' : p >= 75 ? PALETTE.warn : PALETTE.brand;
              return hbar(c.id + ' · ' + String(c.supplier || '').replace(/[（(].*[)）]/g, ''), c.used, contractMax, col, '总额 ¥' + UI.money(c.total) + ' · 已用 ' + p + '%');
            }).join('') : '<div class="ch-empty">暂无框架合同</div>') +
          '</div>' +

          topItemsCard('高频采购物资 Top 5') +

          subjectCard('预算科目占用') +

          '<div class="ov-card">' +
            '<div class="ov-card-h">战区下单金额 <span class="ov-hint">' + zones.length + ' 个战区</span></div>' +
            (zones.length ? zones.map(function (z) {
              return hbar(z.key, z.amount, zoneMax, PALETTE.brand, z.orders + ' 笔订单');
            }).join('') : '<div class="ch-empty">暂无战区数据</div>') +
          '</div>' +

          statusCard('订单状态分布') +
        '</div>' +

        '<div class="note-box mt12">数据总览按当前身份可见范围统计（部门采购单不计入战区金额）。下方各标签页提供合同、预算与对账的明细表格与导出。</div>' +
      '</div>';
    }

    function budgetTable() {
      if (!budgets.length) return UI.empty('📊', '当前身份无预算视图', '');
      const keys = (budgets[0].items || []).map(function (i) { return i.key; });
      const names = (budgets[0].items || []).map(function (i) { return i.name; });
      const itemTotal = function (idx, f) {
        return budgets.reduce(function (s, b) {
          const it = (b.items || [])[idx];
          return s + (it ? it[f] : 0);
        }, 0);
      };
      const cards = names.map(function (name, i) {
        const key = keys[i];
        const budget = itemTotal(i, 'budget');
        const used = itemTotal(i, 'used');
        const pct = budget > 0 ? Math.min(100, Math.round(used / budget * 100)) : 0;
        const tone = pct >= 90 ? 'bad' : pct >= 70 ? 'warn' : ('tone-' + key);
        return '<div class="bcat">' +
          '<div class="bcat-name">' + UI.budgetPill(key, name) + '</div>' +
          '<div class="bcat-amt">¥' + UI.money(used) + '</div>' +
          '<div class="bcat-sub">/ ¥' + UI.money(budget) + ' · ' + pct + '%</div>' +
          '<div class="bar" style="height:4px"><i class="' + tone + '" style="width:' + pct + '%"></i></div>' +
        '</div>';
      }).join('');

      const rows = budgets.map(function (b) {
        const tone = b.usedPct >= 90 ? 'bad' : b.usedPct >= 70 ? 'warn' : '';
        const cells = keys.map(function (k) {
          const it = (b.items || []).filter(function (x) { return x.key === k; })[0] || { used: 0, budget: 0, usedPct: 0 };
          const t = it.usedPct >= 90 ? 'bad' : it.usedPct >= 70 ? 'warn' : '';
          return '<td class="r"><span class="mono">' + UI.money(it.used) + '</span>' +
            '<div class="tiny muted">/ ' + UI.money(it.budget) + ' · ' + it.usedPct + '%</div>' +
            '<div class="bar" style="height:3px;margin-top:3px"><i class="' + t + '" style="width:' + it.usedPct + '%"></i></div></td>';
        }).join('');
        return '<tr><td><span class="strong">' + UI.esc(b.store) + '</span><div class="tiny muted">' +
            b.rooms + ' 间房 · ' + UI.esc(b.zone) + '</div></td>' + cells +
          '<td class="r strong">' + UI.money(b.used) + '<div class="tiny muted">/ ' + UI.money(b.budget) + '</div></td>' +
          '<td class="r">' + UI.money(b.available) + '</td>' +
          '<td><div class="bar" style="height:5px"><i class="' + tone + '" style="width:' + b.usedPct + '%"></i></div>' +
            '<div class="tiny muted" style="text-align:right">' + b.usedPct + '%</div></td></tr>';
      }).join('');

      const totalCells = keys.map(function (k, i) {
        return '<td class="r">' + UI.money(itemTotal(i, 'used')) + '<div class="tiny muted">/ ' + UI.money(itemTotal(i, 'budget')) + '</div></td>';
      }).join('');

      return '<div class="card card-pad">' +
        '<div class="between mb8"><span class="section-title">门店费用预算</span>' +
          (me.role === 'central'
            ? '<a class="pill" href="#/budget">调整预算参数</a>'
            : '<span class="tiny muted">' + budgets.length + ' 家门店</span>') + '</div>' +
        '<div class="bcat-row">' + cards + '</div>' +
        '<div class="table-scroll"><table class="tbl"><thead><tr>' +
          '<th>门店</th>' + names.map(function (n) { return '<th class="r">' + UI.esc(n) + '</th>'; }).join('') +
          '<th class="r">合计</th><th class="r">可用</th><th style="width:76px">占用率</th>' +
        '</tr></thead><tbody>' + rows +
        '<tr class="tot"><td>合计</td>' + totalCells +
          '<td class="r">' + UI.money(budgets.reduce(function (s, b) { return s + b.used; }, 0)) + '</td>' +
          '<td class="r">' + UI.money(budgets.reduce(function (s, b) { return s + b.available; }, 0)) + '</td><td></td></tr>' +
        '</tbody></table></div>' +
        '<div class="note-box mt12">额度 = 管理房间数 × 科目系数（当前每店 ' + budgets[0].rooms +
          ' 间房、每科目 10 元/间）；机动池追加与门店间调剂计入「已核定额度」，不影响基数。</div>' +
      '</div>';
    }

    function contractTable() {
      const cb = domain.contractBudgetReport(state);
      const contractCards = (cb.contracts || []).map(function (c) {
        const isPrint = String(c.supplier || '').indexOf('印刷') >= 0;
        const cTone = isPrint ? 'marketing' : 'community';
        const pctTone = c.usedPct >= 90 ? 'bad' : c.usedPct >= 75 ? 'warn' : ('tone-' + cTone);
        return '<div class="zone-box">' +
          '<div class="between"><span class="strong">' + UI.esc(c.id) + '</span>' +
            '<span class="pill tone-' + cTone + '">' + UI.esc(String(c.supplier || '').replace(/[（(].*[)）]/g, '')) + '</span></div>' +
          '<div class="tiny muted mt4">' + UI.esc(c.name) + '</div>' +
          '<div class="zb-amt">¥' + UI.money(c.used) + ' <small class="tiny muted" style="font-weight:500">/ ¥' + UI.money(c.total) + '</small></div>' +
          '<div class="bar" style="height:5px;margin-top:6px"><i class="' + pctTone + '" style="width:' + c.usedPct + '%"></i></div>' +
          '<div class="zb-sub mt4">门店 ¥' + UI.money(c.storeUsed) + ' · 部门 ¥' + UI.money(c.deptUsed) + ' · 余 ¥' + UI.money(c.remaining) + '</div>' +
          (me.role === 'central'
            ? '<button class="btn ghost xs mt8" data-export-contract="' + UI.esc(c.id) + '" data-contract-supplier="' + UI.esc(c.supplier) + '">' +
                UI.icon('download', 'xs') + ' 导出该合同下单明细</button>'
            : '') +
        '</div>';
      }).join('');

      const rows = (cb.budgetItems || []).map(function (b) {
        return '<tr>' +
          '<td>' + UI.budgetPill(b.key, b.name) + '<div class="tiny muted mt4">' + UI.esc(b.contract) + '</div></td>' +
          '<td class="r">' + UI.money(b.storeBudget) + '</td>' +
          '<td class="r">' + UI.money(b.baseUsed) + '</td>' +
          '<td class="r">' + UI.money(b.storeInTransit) + '</td>' +
          '<td class="r">' + UI.money(b.storeAccepted) + '</td>' +
          '<td class="r">' + UI.money(b.deptRequested) + '</td>' +
          '<td class="r strong">' + UI.money(b.totalUsed) + '</td>' +
          '<td class="r">' + UI.money(b.storeAvailable) + '</td>' +
        '</tr>';
      }).join('');

      const sumF = function (f) { return (cb.budgetItems || []).reduce(function (s, x) { return s + Number(x[f] || 0); }, 0); };

      const monthSet = {};
      (state.orders || []).forEach(function (o) {
        const m = String(o.createdAt || '').slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(m)) monthSet[m] = 1;
      });
      const months = Object.keys(monthSet).sort().reverse();
      const curMonth = new Date().toISOString().slice(0, 7);
      const defaultMonth = monthSet[curMonth] ? curMonth : 'all';
      const monthOptions = '<option value="all"' + (defaultMonth === 'all' ? ' selected' : '') + '>全部月份</option>' +
        months.map(function (m) {
          return '<option value="' + m + '"' + (defaultMonth === m ? ' selected' : '') + '>' + m + '</option>';
        }).join('');

      return '<div class="card card-pad mb12">' +
          '<div class="between mb8"><span class="section-title">框架合同执行总览</span>' +
            '<div class="row" style="gap:8px;align-items:center">' +
              (me.role === 'central'
                ? '<select class="input" id="cb-export-month" style="width:auto;height:30px;padding:0 8px;font-size:12px">' + monthOptions + '</select>'
                : '') +
              (me.role === 'central' ? '<a class="pill" href="#/console?tab=contracts">中台维护合同 →</a>' : '') +
            '</div></div>' +
          '<div class="zone-card" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">' + contractCards + '</div>' +
        '</div>' +
        '<div class="card card-pad">' +
          '<div class="between mb8">' +
            '<div><span class="section-title">合同 × 三大预算科目财务核算</span>' +
            '<div class="tiny muted mt4">所有已验收与已对账金额均已按双方确认结算价（含折让）自动对齐</div></div>' +
            '<button class="btn ghost xs" id="btn-export-cb">' + UI.icon('download', 'xs') + ' 导出CSV</button>' +
          '</div>' +
          '<div class="table-scroll"><table class="tbl"><thead><tr>' +
            '<th>预算科目 / 对应合同</th><th class="r">门店核定额度</th><th class="r">期初已用</th><th class="r">已下单占用</th>' +
            '<th class="r">门店已结算</th><th class="r">部门采购</th><th class="r">累计占用</th><th class="r">门店可用</th>' +
          '</tr></thead><tbody>' + rows +
          '<tr class="tot"><td>合计</td>' +
            '<td class="r">' + UI.money(sumF('storeBudget')) + '</td>' +
            '<td class="r">' + UI.money(sumF('baseUsed')) + '</td>' +
            '<td class="r">' + UI.money(sumF('storeInTransit')) + '</td>' +
            '<td class="r">' + UI.money(sumF('storeAccepted')) + '</td>' +
            '<td class="r">' + UI.money(sumF('deptRequested')) + '</td>' +
            '<td class="r">' + UI.money(sumF('totalUsed')) + '</td>' +
            '<td class="r">' + UI.money(sumF('storeAvailable')) + '</td>' +
          '</tr>' +
          '</tbody></table></div>' +
          '<div class="note-box mt12">财务核对提示：若存在结算折让，系统按双方共同确认后的实付结算额扣减门店预算、合同额度及报表已对账合计。</div>' +
        '</div>';
    }

    // 战区金额：门店单按战区汇总（部门采购在「部门」页单独看），并叠加该战区预算占用
    function zoneTable() {
      const orders = domain.visibleOrders(state, me);
      const agg = {};
      orders.forEach(function (o) {
        if (o.purchaseType === 'department') return;
        if (['rejected', 'cancelled'].indexOf(o.status) >= 0) return;
        const key = o.zone || '未归属战区';
        if (!agg[key]) agg[key] = { key: key, orders: 0, requested: 0, accepted: 0, reconciled: 0, stores: {} };
        const a = agg[key];
        const eff = domain.effectiveOrderAmounts(o);
        a.orders += 1;
        a.stores[o.store] = 1;
        a.requested += eff.requested;
        a.accepted += eff.accepted;
        a.reconciled += eff.reconciled;
      });
      const budgetByZone = {};
      budgets.forEach(function (b) {
        if (!b.zone) return;
        if (!budgetByZone[b.zone]) budgetByZone[b.zone] = { budget: 0, used: 0, stores: 0 };
        budgetByZone[b.zone].budget += Number(b.budget || 0);
        budgetByZone[b.zone].used += Number(b.used || 0);
        budgetByZone[b.zone].stores += 1;
      });
      const zones = Object.keys(agg).map(function (k) {
        const a = agg[k];
        const b = budgetByZone[k] || { budget: 0, used: 0, stores: 0 };
        return {
          key: k, stores: b.stores || Object.keys(a.stores).length, orders: a.orders,
          requested: a.requested, accepted: a.accepted, reconciled: a.reconciled,
          pending: Math.max(0, a.requested - a.accepted),
          rate: a.requested > 0 ? Math.round(a.accepted / a.requested * 100) : 0,
          budget: b.budget, usedBudget: b.used,
          usedPct: b.budget > 0 ? Math.min(100, Math.round(b.used / b.budget * 100)) : 0
        };
      }).sort(function (x, y) { return y.requested - x.requested; });
      const sum = function (f) { return zones.reduce(function (s, z) { return s + z[f]; }, 0); };
      const tone = function (pct) { return pct >= 90 ? 'bad' : pct >= 75 ? 'warn' : ''; };

      return '<div class="card card-pad">' +
        '<div class="between mb8"><span class="section-title">战区金额</span>' +
          '<span class="tiny muted">' + zones.length + ' 个战区 · ' + sum('stores') + ' 家门店 · ' + sum('orders') + ' 笔门店单</span></div>' +
        '<div class="zone-card mb12">' + zones.map(function (z) {
          return '<div class="zone-box"><div class="zb-name">' + UI.esc(z.key) + '</div>' +
            '<div class="zb-amt">¥' + UI.money(z.requested) + '</div>' +
            '<div class="zb-sub">' + z.stores + ' 家门店 · ' + z.orders + ' 单</div>' +
            '<div class="bar" style="height:4px;margin-top:6px"><i class="' + tone(z.usedPct) + '" style="width:' + z.usedPct + '%"></i></div>' +
            '<div class="zb-sub">预算占用 ' + z.usedPct + '%（¥' + UI.money(z.usedBudget) + ' / ¥' + UI.money(z.budget) + '）</div>' +
          '</div>';
        }).join('') + '</div>' +
        '<div class="table-scroll"><table class="tbl"><thead><tr>' +
          '<th>战区</th><th class="r">门店</th><th class="r">订单</th><th class="r">下单金额</th>' +
        '</tr></thead><tbody>' +
        zones.map(function (z) {
          return '<tr><td><span class="strong">' + UI.esc(z.key) + '</span></td>' +
            '<td class="r">' + z.stores + '</td><td class="r">' + z.orders + '</td>' +
            '<td class="r">' + UI.money(z.requested) + '</td></tr>';
        }).join('') +
        '<tr class="tot"><td>合计</td><td class="r">' + sum('stores') + '</td><td class="r">' + sum('orders') + '</td>' +
          '<td class="r">' + UI.money(sum('requested')) + '</td></tr>' +
        '</tbody></table></div>' +
        '<div class="note-box mt12">门店单按收货门店所属战区汇总；部门采购单在「部门」页单独统计，不计入战区金额。预算占用按各门店三科目额度合计计算。</div>' +
      '</div>';
    }

    function deptTable() {
      if (!depts.length) return '';
      return '<div class="card card-pad mt12">' +
        '<div class="section-title mb8">部门采购统计</div>' +
        '<div class="table-scroll"><table class="tbl"><thead><tr>' +
          '<th>部门</th><th class="r">批次</th><th class="r">下单金额</th>' +
        '</tr></thead><tbody>' +
        depts.filter(function (d) { return d.orders > 0; }).map(function (d) {
          return '<tr><td>' + UI.esc(d.department) + '</td><td class="r">' + d.orders + '</td>' +
            '<td class="r">' + UI.money(d.requested) + '</td></tr>';
        }).join('') +
        '</tbody></table></div></div>';
    }

    function supplierTable() {
      return '<div class="card card-pad">' +
        '<div class="section-title mb8">供应商金额统计</div>' +
        (report.bySupplier.length
          ? '<div class="table-scroll"><table class="tbl"><thead><tr>' +
              '<th>供应商</th><th class="r">订单</th><th class="r">下单金额</th>' +
            '</tr></thead><tbody>' +
            report.bySupplier.map(function (s) {
              return '<tr><td>' + UI.esc(s.key) + '</td><td class="r">' + s.orders + '</td>' +
                '<td class="r">' + UI.money(s.requested) + '</td></tr>';
            }).join('') +
            '</tbody></table></div>'
          : UI.empty('🧾', '暂无供应商数据', '')) +
      '</div>';
    }

    function reconPanel() {
      const recons = (state.recons || []).filter(function (x) {
        return me.role !== 'supplier' || x.supplier === me.supplier;
      });
      const canCreate = me.role === 'central';

      return (canCreate
        ? '<div class="card card-pad mb12">' +
            '<div class="section-title mb8">生成对账单</div>' +
            '<div class="field-row">' +
              '<div class="field"><div class="label">供应商</div><select class="select" id="rc-supplier">' +
                domain.suppliersOf(state).map(function (s) { return '<option>' + UI.esc(s) + '</option>'; }).join('') +
              '</select></div>' +
              '<div class="field"><div class="label">对账周期</div>' +
                '<input class="input" id="rc-period" value="' + (new Date().getFullYear()) + '-' + ('0' + (new Date().getMonth() + 1)).slice(-2) + '"></div>' +
            '</div>' +
            '<button class="btn soft block" id="rc-create">按已验收数量生成</button>' +
            '<div class="tiny muted mt8">口径：仅统计双方已确认结算、尚未对账的实收明细。</div>' +
          '</div>'
        : '') +
      '<div class="card card-pad">' +
        '<div class="between mb8"><span class="section-title">对账单</span>' +
          '<span class="tiny muted">' + recons.length + ' 张</span></div>' +
        (recons.length
          ? recons.map(function (rec) {
              const st = RECON_STATUS[rec.status] || { label: rec.status, cls: 'gray' };
              const isOpen = !!openRecons[rec.id];
              const orderSet = {};
              (rec.lines || []).forEach(function (l) { if (l.order) orderSet[l.order] = 1; });
              const detailRows = (rec.lines || []).map(function (l) {
                return '<div class="item-line">' +
                  '<span class="nm">' +
                    '<a class="tbl-link mono" href="#/order/' + UI.esc(l.order) + '">' + UI.esc(l.order) + '</a> · ' +
                    UI.esc(l.name) +
                    (l.adjust ? ' <span class="pill violet">结算差异调整</span>' : '') +
                    '<small>' + UI.esc(l.store || '') +
                      (l.adjust ? (l.reason ? ' · ' + UI.esc(l.reason) : ' · 差额平账') : (' · 单价 ¥' + UI.money(l.price))) +
                    '</small>' +
                  '</span>' +
                  '<span class="qty">' + (l.adjust ? '调整' : ('×' + l.n)) + '</span>' +
                  '<span class="amt">¥' + UI.money(l.amount) + '</span>' +
                '</div>';
              }).join('');

              return '<div class="rec-block" data-recon-id="' + UI.esc(rec.id) + '">' +
                '<div class="print-only-head">' +
                  '<div class="p-title">安居乐寓物资采购对账结算单</div>' +
                  '<div class="p-sub">对账单号：' + UI.esc(rec.id) + ' · 供应商：' + UI.esc(rec.supplier) +
                    ' · 周期：' + UI.esc(rec.period) + ' · 打印日期：' + UI.todayStr() + '</div>' +
                '</div>' +
                '<div class="between"><span class="strong">' + UI.esc(rec.id) + ' · ' + UI.esc(rec.supplier) +
                  (rec.round > 1 ? ' <span class="tiny muted">第' + rec.round + '轮</span>' : '') + '</span>' +
                  '<span class="pill ' + st.cls + '">' + st.label + '</span></div>' +
                '<div class="tiny muted mt4">周期 ' + UI.esc(rec.period) + ' · ' + rec.lines.length + ' 条明细 · ' +
                  UI.esc(BIZ.fmt.fullTime(rec.createdAt)) + '</div>' +
                '<div class="between mt8 wrap"><span class="money">¥' + UI.money(rec.total) + '</span>' +
                  '<div class="row wrap" style="gap:6px">' +
                    '<button class="btn-inline" type="button" data-recon-toggle="' + UI.esc(rec.id) + '" data-label="查看 ' + rec.lines.length + ' 条明细">' +
                      (isOpen ? '收起明细 ▴' : ('查看 ' + rec.lines.length + ' 条明细 ▾')) + '</button>' +
                    (rec.status !== 'voided'
                      ? '<button class="btn ghost xs" data-export-recon="' + UI.esc(rec.id) + '">' + UI.icon('download', 'xs') + ' CSV</button>' +
                        '<button class="btn ghost xs" data-print-recon="' + UI.esc(rec.id) + '">' + UI.icon('print', 'xs') + ' 打印</button>'
                      : '') +
                    (me.role === 'supplier' && rec.status === 'supplier-pending'
                      ? '<span class="btn-group"><button class="btn ghost xs" data-dispute="' + UI.esc(rec.id) + '">有差异</button>' +
                        '<button class="btn primary xs" data-confirm="' + UI.esc(rec.id) + '">确认</button></span>'
                      : me.role === 'central' && rec.status === 'supplier-confirmed'
                        ? '<button class="btn primary xs" data-lock="' + UI.esc(rec.id) + '">锁定对账单</button>'
                        : me.role === 'central' && rec.status === 'supplier-pending' && domain.approvalConfigOf(state).supplierEmailMode
                          ? (window.Remote && Remote.enabled ? '<button class="btn ghost xs" data-mail-recon="' + UI.esc(rec.id) + '">邮件发对账单</button>' : '') +
                            '<button class="btn primary xs" data-lock="' + UI.esc(rec.id) + '">邮件已确认 · 直接锁定</button>'
                          : me.role === 'central' && rec.status === 'disputed'
                            ? '<button class="btn soft xs" data-reopen-recon="' + UI.esc(rec.id) + '">核对重发</button>' +
                              '<button class="btn danger xs" data-void-recon="' + UI.esc(rec.id) + '">作废</button>'
                            : '') +
                  '</div>' +
                '</div>' +
                '<div class="ap-detail" style="display:' + (isOpen ? 'block' : 'none') + '">' +
                  detailRows +
                  '<div class="between tiny muted mt8" style="padding-top:6px;border-top:1px dashed var(--line-2)">' +
                    '<span>涉及 ' + Object.keys(orderSet).length + ' 笔订单</span>' +
                    '<span class="strong" style="color:var(--ink)">合计 ¥' + UI.money(rec.total) + '</span>' +
                  '</div>' +
                  '<div class="print-only-sign">' +
                    '<div class="sbox">甲方确认（运营管理部签章）</div>' +
                    '<div class="sbox">乙方确认（供应商签章）</div>' +
                    '<div class="sbox">财务复核 / 日期</div>' +
                  '</div>' +
                '</div>' +
                (rec.disputeNote ? '<div class="tiny" style="color:var(--bad);margin-top:6px">差异说明：' + UI.esc(rec.disputeNote) + '</div>' : '') +
                (rec.voidReason ? '<div class="tiny muted mt4">作废原因：' + UI.esc(rec.voidReason) + '</div>' : '') +
              '</div>';
            }).join('')
          : UI.empty('🧾', '还没有对账单', canCreate ? '选择供应商后生成第一张' : '等待运营管理部发起')) +
      '</div>';
    }

    function renderBody() {
      refreshData();
      const host = root.querySelector('#report-body');
      if (tab === 'overview') host.innerHTML = overviewPanel();
      else if (tab === 'budget') host.innerHTML = budgetTable();
      else if (tab === 'contract') host.innerHTML = contractTable();
      else if (tab === 'zone') host.innerHTML = zoneTable() + deptTable();
      else if (tab === 'dept') host.innerHTML = deptTable() || UI.empty('🏢', '暂无部门采购数据', '');
      else if (tab === 'supplier') host.innerHTML = supplierTable();
      else host.innerHTML = reconPanel();

      root.querySelectorAll('#tabs button').forEach(function (b) {
        b.classList.toggle('on', b.dataset.t === tab);
      });

      if (tab === 'contract') {
        const expBtn = host.querySelector('#btn-export-cb');
        if (expBtn) expBtn.onclick = function () {
          const cb = domain.contractBudgetReport(state);
          UI.exportCSV(
            '安居乐寓合同预算核算_' + UI.todayStr() + '.csv',
            ['预算科目', '对应框架合同', '门店核定额度', '期初已用', '门店在途', '门店已结算', '门店已对账', '部门采购占用', '累计占用', '门店可用结余'],
            (cb.budgetItems || []).map(function (b) {
              return [b.name, b.contract, b.storeBudget, b.baseUsed, b.storeInTransit, b.storeAccepted, b.storeReconciled, b.deptRequested, b.totalUsed, b.storeAvailable];
            })
          );
        };
        host.querySelectorAll('[data-export-contract]').forEach(function (btn) {
          btn.onclick = function () {
            const cid = btn.dataset.exportContract;
            const csup = btn.dataset.contractSupplier;
            const monthSel = host.querySelector('#cb-export-month');
            const monthVal = monthSel ? monthSel.value : 'all';
            const rows = [];
            (state.orders || []).forEach(function (o) {
              if (['cancelled', 'rejected'].indexOf(o.status) >= 0) return;
              if (monthVal !== 'all' && String(o.createdAt || '').slice(0, 7) !== monthVal) return;
              (o.items || []).forEach(function (it) {
                if (it.supplier !== csup && o.contractRef !== cid) return;
                const qty = Number(it.qty || 0);
                const price = Number(it.price || 0);
                const trackStr = o.tracking && o.tracking.trackingNo
                  ? ((o.tracking.carrier ? o.tracking.carrier + ' ' : '') + o.tracking.trackingNo)
                  : '';
                const receiptStatus = o.status === 'done' ? '已收货'
                  : (trackStr ? '已发货' : (o.mailSentAt ? '已发单待发货' : '审批中/待发单'));
                const issueStr = (o.deliveryIssues || []).map(function (iss) { return iss.note; }).join('；');
                rows.push([
                  o.id,
                  (o.createdAt || '').slice(0, 19).replace('T', ' '),
                  o.store || o.department || '',
                  o.zone || '',
                  o.status || '',
                  o.budgetLabel || '',
                  it.supplier || '',
                  it.id || '',
                  it.name || '',
                  [it.spec, it.optionsText].filter(Boolean).join('；'),
                  it.unit || '',
                  qty,
                  price.toFixed(2),
                  (qty * price).toFixed(2),
                  o.receiver || '',
                  o.phone || '',
                  o.address || '',
                  o.note || '',
                  trackStr,
                  receiptStatus,
                  issueStr
                ]);
              });
            });
            if (!rows.length) { UI.toast('该合同在所选月份暂无有效下单明细', 'warn'); return; }
            UI.exportCSV(
              '合同下单明细_' + cid + '_' + (monthVal === 'all' ? '全部' : monthVal) + '.csv',
              ['订单号', '下单时间', '门店/部门', '战区', '订单状态', '预算科目', '供应商', '物资编号', '物资名称', '规格/选项', '单位', '下单数量', '单价(元)', '下单金额(元)', '收货人', '联系电话', '收货地址', '备注', '快递单号', '收货状态', '异常备注'],
              rows
            );
          };
        });
      }

      if (tab === 'recon') {
        const create = host.querySelector('#rc-create');
        if (create) create.onclick = function () {
          const supplier = host.querySelector('#rc-supplier').value;
          const period = host.querySelector('#rc-period').value.trim();
          try {
            const res = App.mutate(function (st, ses) {
              return BIZ.domain.createReconciliation(st, ses, { supplier: supplier, period: period });
            });
            UI.toast('已生成 ' + res.recon.id + '，¥' + UI.money(res.recon.total), 'good', 2600);
            renderBody();
          } catch (e) { UI.toast(e.message, 'error', 2800); }
        };
      }
    }

    const scopeNotice = isCentralNonAdmin
      ? '<div class="note-box mb12">当前统计与导出仅包含您本人提交及经手审批的订单；如需全公司汇总或全量合同明细导出，请联系系统管理员（刘鹏）。</div>'
      : '';

    root.innerHTML =
      scopeNotice +
      '<div class="tab-seg" id="tabs">' + tabs.map(function (t) {
        return '<button data-t="' + t.key + '" class="' + (tab === t.key ? 'on' : '') + '">' + t.label + '</button>';
      }).join('') + '</div>' +
      '<div id="report-body"></div>';

    root.querySelector('#tabs').addEventListener('click', function (e) {
      const b = e.target.closest('[data-t]');
      if (!b) return;
      tab = b.dataset.t;
      renderBody();
    });

    renderBody();

    root.addEventListener('click', function (e) {
      const toggleBtn = e.target.closest('[data-recon-toggle]');
      if (toggleBtn) {
        const id = toggleBtn.dataset.reconToggle;
        openRecons[id] = !openRecons[id];
        const block = toggleBtn.closest('.rec-block');
        const panel = block && block.querySelector('.ap-detail');
        if (panel) panel.style.display = openRecons[id] ? 'block' : 'none';
        toggleBtn.textContent = openRecons[id] ? '收起明细 ▴' : ((toggleBtn.dataset.label || '查看明细') + ' ▾');
        return;
      }

      const confirmBtn = e.target.closest('[data-confirm]');
      if (confirmBtn) {
        try {
          App.mutate(function (st, ses) {
            return BIZ.domain.reconAction(st, ses, { reconId: confirmBtn.dataset.confirm, action: 'confirm' });
          });
          UI.toast('已确认对账单', 'good');
          renderBody();
        } catch (err) { UI.toast(err.message, 'error', 2600); }
        return;
      }

      const mailReconBtn = e.target.closest('[data-mail-recon]');
      if (mailReconBtn) {
        const rid = mailReconBtn.dataset.mailRecon;
        mailReconBtn.disabled = true;
        Remote.adminRequest('/api/mail/recon', { reconId: rid })
          .then(function () {
            UI.toast('对账单已邮件发送给供应商', 'good');
          })
          .catch(function (err) { UI.toast(err.message, 'error', 2800); })
          .finally(function () { mailReconBtn.disabled = false; });
        return;
      }

      const lockBtn = e.target.closest('[data-lock]');
      if (lockBtn) {
        UI.confirm({ title: '锁定这张对账单？', sub: '锁定后金额进入已对账，订单可完结。', okText: '确认锁定' })
          .then(function (ok) {
            if (!ok) return;
            try {
              App.mutate(function (st, ses) {
                return BIZ.domain.reconAction(st, ses, { reconId: lockBtn.dataset.lock, action: 'lock' });
              });
              UI.toast('已锁定', 'good');
              renderBody();
            } catch (err) { UI.toast(err.message, 'error', 2600); }
          });
        return;
      }

      const disputeBtn = e.target.closest('[data-dispute]');
      if (disputeBtn) {
        UI.sheet({
          title: '反馈对账差异',
          sub: '请说明差异原因，运营管理部会核查。',
          body: '<div class="field"><div class="label">差异说明<span class="req">*</span></div>' +
            '<textarea class="textarea" id="d-note" maxlength="300" placeholder="例如：SQ-0003 少计 2 件"></textarea></div>',
          actions: [
            { label: '取消', cls: 'ghost' },
            { label: '提交', cls: 'primary', onClick: function (close, body) {
                const note = body.querySelector('#d-note').value.trim();
                try {
                  App.mutate(function (st, ses) {
                    return BIZ.domain.reconAction(st, ses, { reconId: disputeBtn.dataset.dispute, action: 'dispute', note: note });
                  });
                  UI.toast('已提交差异说明', 'good');
                  renderBody();
                } catch (err) { UI.toast(err.message, 'error', 2600); return false; }
              } }
          ]
        });
        return;
      }

      const reopenBtn = e.target.closest('[data-reopen-recon]');
      if (reopenBtn) {
        const rid = reopenBtn.dataset.reopenRecon;
        UI.confirm({
          title: '重新发起对账单 ' + rid + '？',
          sub: '将按最新确认的结算金额刷新明细，并重新推送给供应商确认。',
          okText: '刷新并重发'
        }).then(function (ok) {
          if (!ok) return;
          try {
            const res = App.mutate(function (st, ses) {
              return BIZ.domain.reconAction(st, ses, { reconId: rid, action: 'reopen' });
            });
            UI.toast('已重发 ' + rid + '，¥' + UI.money(res.recon.total), 'good', 2400);
            renderBody();
          } catch (err) { UI.toast(err.message, 'error', 2800); }
        });
        return;
      }

      const voidBtn = e.target.closest('[data-void-recon]');
      if (voidBtn) {
        const rid = voidBtn.dataset.voidRecon;
        UI.sheet({
          title: '作废对账单 ' + rid,
          sub: '作废后该对账单将不再占用列表，对应已结算订单可按新周期重新对账。',
          body: '<div class="field"><div class="label">作废原因</div>' +
            '<input class="input" id="v-note" maxlength="120" placeholder="例如：已调整结算金额，重新建单"></div>',
          actions: [
            { label: '取消', cls: 'ghost' },
            { label: '确认作废', cls: 'danger-solid', onClick: function (_c, body) {
                const note = body.querySelector('#v-note').value.trim();
                try {
                  App.mutate(function (st, ses) {
                    return BIZ.domain.reconAction(st, ses, { reconId: rid, action: 'void', note: note });
                  });
                  UI.toast('已作废 ' + rid, 'good');
                  renderBody();
                } catch (err) { UI.toast(err.message, 'error', 2600); return false; }
              } }
          ]
        });
        return;
      }

      const expBtn = e.target.closest('[data-export-recon]');
      if (expBtn) {
        refreshData();
        const rid = expBtn.dataset.exportRecon;
        const rec = (state.recons || []).filter(function (x) { return x.id === rid; })[0];
        if (!rec) return;
        UI.exportCSV(
          rec.id + '_' + String(rec.supplier || '').replace(/[（(].*[)）]/g, '') + '.csv',
          ['对账单号', '供应商', '周期', '订单号', '收货门店', '物资名称', '数量', '单价', '金额', '备注'],
          (rec.lines || []).map(function (l) {
            return [rec.id, rec.supplier, rec.period, l.order, l.store || '', l.name, l.adjust ? '调整' : l.n, l.price || 0, l.amount, l.reason || ''];
          })
        );
        return;
      }

      const prtBtn = e.target.closest('[data-print-recon]');
      if (prtBtn) {
        const rid = prtBtn.dataset.printRecon;
        openRecons[rid] = true;
        const block = prtBtn.closest('.rec-block');
        const panel = block && block.querySelector('.ap-detail');
        if (panel) panel.style.display = 'block';
        if (block) block.classList.add('print-focus');
        document.body.classList.add('printing-recon');
        setTimeout(function () {
          window.print();
          document.body.classList.remove('printing-recon');
          if (block) block.classList.remove('print-focus');
        }, 80);
      }
    });
  };
})(window.Views);
