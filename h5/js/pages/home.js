/* 首页：身份概览、待办、预算、快捷入口 */
(function (Views) {
  const ENTRY_HASH = {
    order: '/catalog', orders: '/orders', accept: '/accept', drafts: '/drafts',
    approve: '/approvals', recon: '/reports?tab=recon', reports: '/reports', supply: '/supplier',
    budget: '/budget', console: '/console'
  };
  const TONE = { blue: 'blue', navy: 'navy', teal: 'teal', amber: 'amber', violet: 'violet', gray: 'gray' };

  function greeting() {
    const h = new Date().getHours();
    if (h < 6) return '夜深了';
    if (h < 9) return '早上好';
    if (h < 12) return '上午好';
    if (h < 14) return '中午好';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  function dateText() {
    const d = new Date();
    const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()];
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + week;
  }

  function isActive(o) {
    return ['done', 'cancelled', 'rejected'].indexOf(o.status) < 0;
  }

  Views.home = function (root, r, ctx) {
    const domain = BIZ.domain;
    const perm = BIZ.perm;
    const me = ctx.me;
    const st = ctx.state;
    const orders = domain.visibleOrders(st, me);
    const active = orders.filter(isActive);
    const approvals = domain.pendingApprovals(st, me);
    const accepts = domain.pendingAcceptOrders(st, me);
    const budgets = domain.budgetSummary(st, me);
    const report = domain.reportSummary(st);

    const visibleIds = orders.map(function (o) { return o.id; });
    let sla = domain.slaEntries(st).filter(function (x) { return visibleIds.indexOf(x.orderId) >= 0; });
    if (me.role === 'supplier') sla = sla.filter(function (x) { return x.owner === me.supplier; });
    const overdue = sla.filter(function (x) { return x.level === 'overdue'; }).length;
    const warning = sla.filter(function (x) { return x.level === 'warning'; }).length;

    const isAdmin = !!(perm && typeof perm.isAdmin === 'function' && perm.isAdmin(me));
    const isOperator = !!(me && me.role === 'store' && me.isOperator && me.zone);
    const isStoreOnly = me.role === 'store' && !isOperator;
    const isCentralNonAdmin = me.role === 'central' && !isAdmin;

    const validOrders = orders.filter(function (o) { return ['cancelled', 'rejected'].indexOf(o.status) < 0; });
    const inApproval = validOrders.filter(function (o) { return domain.APPROVAL_STATUS.indexOf(o.status) >= 0; });
    const sentOrders = validOrders.filter(function (o) { return domain.APPROVAL_STATUS.indexOf(o.status) < 0; });
    const shippedUnconfirmed = validOrders.filter(function (o) { return o.tracking && o.tracking.trackingNo && o.status !== 'done'; });
    const unsentMail = validOrders.filter(function (o) { return o.status === 'supplier' && !o.mailSentAt; });
    const issueOrders = validOrders.filter(function (o) { return !!o.hasDeliveryIssue; });
    const curMonth = new Date().toISOString().slice(0, 7);
    const monthOrders = validOrders.filter(function (o) { return String(o.createdAt || '').slice(0, 7) === curMonth; });
    const totalAmount = validOrders.reduce(function (s, o) { return s + Number(o.total || 0); }, 0);
    const monthAmount = monthOrders.reduce(function (s, o) { return s + Number(o.total || 0); }, 0);

    // 统计卡：按角色权限换口径
    let stats = [];
    if (isStoreOnly) {
      const mine = budgets.reduce(function (s, b) { return s + b.available; }, 0);
      stats = [
        { k: '审批中', v: inApproval.length, d: '待战区 / 中台' },
        { k: '待确认收货', v: shippedUnconfirmed.length, d: '已发货在途' },
        { k: '本店累计采购', v: '¥' + UI.money(totalAmount), d: validOrders.length + ' 笔有效单' },
        { k: '可用预算', v: '¥' + UI.money(mine), d: '含已下单占用' }
      ];
    } else if (isOperator) {
      stats = [
        { k: '战区审批中', v: inApproval.length, d: '待审核流转' },
        { k: '已发供应商', v: sentOrders.length, d: '本战区累计' },
        { k: '战区采购额', v: '¥' + UI.money(totalAmount), d: validOrders.length + ' 笔有效单' },
        { k: '到货异常', v: issueOrders.length, d: issueOrders.length ? '需协助跟进' : '暂无异常' }
      ];
    } else if (me.role === 'department') {
      stats = [
        { k: '审批中', v: inApproval.length, d: '待运营管理部' },
        { k: '已发供应商', v: sentOrders.length, d: '已进入履约' },
        { k: '累计采购', v: '¥' + UI.money(totalAmount), d: '有效订单' },
        { k: '本月下单', v: monthOrders.length + ' 单', d: '本月有效单' }
      ];
    } else if (me.role === 'region') {
      stats = [
        { k: '待我审批', v: approvals.length, d: '战区审核' },
        { k: '战区审批中', v: inApproval.length, d: '含待中台' },
        { k: '战区采购额', v: '¥' + UI.money(totalAmount), d: '有效订单' },
        { k: '超时预警', v: overdue, d: warning ? warning + ' 单临近超时' : '暂无临近' }
      ];
    } else if (me.role === 'central') {
      stats = [
        { k: '待我审批', v: approvals.length, d: isAdmin ? '按物料 / 部门' : '本人负责物料' },
        { k: '本月下单', v: monthOrders.length, d: isAdmin ? '全公司有效单' : '经手有效单' },
        { k: '本月采购额', v: '¥' + UI.money(monthAmount), d: '本月合计' },
        { k: '累计采购额', v: '¥' + UI.money(totalAmount), d: isAdmin ? '全公司有效单' : '经手有效单' }
      ];
    } else {
      const mineOrders = orders.filter(function (o) {
        const rec = (o.supplierRecords || {})[me.supplier];
        return rec && rec.status === 'pending' && ['cancelled', 'rejected'].indexOf(o.status) < 0;
      });
      const toShip = orders.filter(function (o) {
        const rec = (o.supplierRecords || {})[me.supplier];
        return rec && rec.status === 'confirmed';
      });
      const shipping = orders.filter(function (o) {
        const rec = (o.supplierRecords || {})[me.supplier];
        return rec && rec.status === 'shipping';
      });
      const myAmount = orders.reduce(function (sum, o) {
        return sum + o.items.filter(function (x) { return x.supplier === me.supplier; })
          .reduce(function (s, x) { return s + Number(x.price || 0) * Number(x.qty || 0); }, 0);
      }, 0);
      stats = [
        { k: '待接单', v: mineOrders.length, d: '请及时确认' },
        { k: '待发货', v: toShip.length, d: '已接单' },
        { k: '配送中', v: shipping.length, d: '在途批次' },
        { k: '供货金额', v: '¥' + UI.money(myAmount), d: '累计' }
      ];
    }

    // 待办（按角色展示最需要立即处理的事项）
    let todos = [];
    if (me.role === 'central' || me.role === 'region') {
      todos = approvals.slice(0, 5).map(function (o) {
        return {
          icon: 'check', tone: '',
          title: o.id + ' ' + BIZ.fmt.statusLabel(o.status),
          sub: (o.store || o.department || '') + ' · ¥' + UI.money(o.total),
          hash: '/approvals'
        };
      });
    } else if (isStoreOnly) {
      const shipTodos = shippedUnconfirmed.slice(0, 3).map(function (o) {
        return {
          icon: 'truck', tone: 'good',
          title: o.id + ' 已发货待收货',
          sub: (o.tracking.carrier || '快递') + ' ' + o.tracking.trackingNo + ' · ¥' + UI.money(o.total),
          hash: '/order/' + o.id
        };
      });
      const appTodos = inApproval.slice(0, 3).map(function (o) {
        return {
          icon: 'clock', tone: 'info',
          title: o.id + ' ' + BIZ.fmt.statusLabel(o.status),
          sub: (o.store || '') + ' · ¥' + UI.money(o.total),
          hash: '/order/' + o.id
        };
      });
      todos = shipTodos.concat(appTodos).slice(0, 4);
    } else if (isOperator || me.role === 'department') {
      const issTodos = issueOrders.slice(0, 2).map(function (o) {
        return {
          icon: 'alert', tone: '',
          title: o.id + ' 到货异常 · ' + (o.store || ''),
          sub: o.lastIssueNote || '请查看详情',
          hash: '/order/' + o.id
        };
      });
      const appTodos = inApproval.slice(0, 3).map(function (o) {
        return {
          icon: 'clock', tone: 'info',
          title: o.id + ' ' + BIZ.fmt.statusLabel(o.status),
          sub: (o.store || o.department || '') + ' · ¥' + UI.money(o.total),
          hash: '/order/' + o.id
        };
      });
      todos = issTodos.concat(appTodos).slice(0, 4);
    } else {
      todos = orders.filter(function (o) {
        const rec = (o.supplierRecords || {})[me.supplier];
        return rec && rec.status === 'pending' && ['cancelled', 'rejected'].indexOf(o.status) < 0;
      }).slice(0, 3).map(function (o) {
        return {
          icon: 'truck', tone: 'info',
          title: o.id + ' 待接单',
          sub: (o.store || '') + ' · 我的商品 ' + o.items.filter(function (x) { return x.supplier === me.supplier; }).length + ' 项',
          hash: '/supplier'
        };
      });
    }

    let entries = perm.homeEntries(me).filter(function (e) { return e.key !== 'accept'; });
    if (isCentralNonAdmin) {
      entries = entries.filter(function (e) { return e.key !== 'budget'; });
    }
    if (isOperator && !entries.some(function (e) { return e.key === 'reports'; })) {
      entries.push({ key: 'reports', label: '战区看板', icon: '📊', tone: 'blue' });
    }
    const meta = perm.roleMeta(me.role);

    root.innerHTML =
      '<div class="hero">' +
        '<div class="hero-top">' +
          '<div>' +
            '<div class="hero-hello">' + greeting() + '</div>' +
            '<div class="hero-name">' + UI.esc(me.name) +
              (me.name.indexOf(meta.label) < 0 ? '<span class="hero-tag">' + UI.esc(meta.label) + '</span>' : '') +
            '</div>' +
            '<div class="hero-scope">' + UI.esc(Session.scopeOf(me)) + '</div>' +
          '</div>' +
          '<div class="hero-date">' + dateText() + '</div>' +
        '</div>' +
        '<div class="hero-foot">' +
          '<div class="hero-metric"><div class="k">待办</div><div class="v">' + domain.actionCount(st, me) + '</div></div>' +
          '<div class="hero-metric"><div class="k">有效单</div><div class="v">' + validOrders.length + '</div></div>' +
          '<div class="hero-metric"><div class="k">超时</div><div class="v">' + overdue + '</div></div>' +
          '<a class="hero-switch" href="#/profile">' + (Session.isExternal() ? '我的' : '切换身份') + UI.icon('right', 'xs') + '</a>' +
        '</div>' +
      '</div>' +

      (overdue || warning
        ? '<a class="alert ' + (overdue ? '' : 'warn') + '" style="margin-top:12px" href="#/orders">' +
            UI.icon('clock', 'sm') +
            '<span>' + (overdue ? overdue + ' 单已超时' : '') + (overdue && warning ? '，' : '') + (warning ? warning + ' 单临近超时' : '') + '</span>' +
            '<span class="go">查看 ›</span></a>'
        : '') +

      '<div class="stat-grid" style="margin-top:12px">' +
        stats.map(function (s) {
          return '<div class="stat"><div class="k">' + UI.esc(s.k) + '</div>' +
            '<div class="v num">' + s.v + '</div>' +
            '<div class="d">' + UI.esc(s.d) + '</div></div>';
        }).join('') +
      '</div>' +

      '<div class="section">' +
        '<div class="section-head"><span class="section-title">快捷入口</span></div>' +
        '<div class="quick-grid' + (entries.length === 3 ? ' n3' : '') + '">' +
          entries.map(function (e) {
            const badge = e.key === 'approve' ? approvals.length : (e.key === 'accept' ? accepts.length : 0);
            return '<a class="quick" href="#' + (ENTRY_HASH[e.key] || '/home') + '">' +
              '<span class="qi ' + (TONE[e.tone] || 'blue') + '">' + UI.icon(ICON_OF[e.key]) + '</span>' +
              '<span class="ql">' + UI.esc(e.label) + '</span>' +
              (badge ? '<span class="qb">' + badge + '</span>' : '') + '</a>';
          }).join('') +
        '</div>' +
      '</div>' +

      // 仅门店店长（单店）在首页展示本店紧凑预算条；中台 / 战区 / 运营官看预算统一在「统计看板」查看
      (isStoreOnly && budgets.length
        ? '<div class="section"><div class="card card-pad">' +
            '<div class="between" style="margin-bottom:6px"><span class="section-title">本店预算占用</span>' +
            '<a class="section-more" href="#/reports">明细 ' + UI.icon('right', 'xs') + '</a></div>' +
            budgets.slice(0, 1).map(budgetRow).join('') +
            '<div class="tiny muted" style="margin-top:8px">占用率 = （期初已用 + 已下单占用）/ 额度</div>' +
          '</div></div>'
        : '') +

      '<div class="section">' +
        '<div class="section-head"><span class="section-title">' + ((me.role === 'central' || me.role === 'region') ? '待我审批' : '进行中事项') + '</span>' +
          '<a class="section-more" href="#' + (me.role === 'supplier' ? '/supplier' : (me.role === 'store' || me.role === 'department') ? '/orders' : '/approvals') + '">全部 ' + UI.icon('right', 'xs') + '</a>' +
        '</div>' +
        (todos.length
          ? '<div class="card">' + todos.map(function (t) {
              return '<a class="todo" href="#' + t.hash + '">' +
                '<span class="todo-ico ' + (t.tone || '') + '">' + UI.icon(t.icon, 'sm') + '</span>' +
                '<span class="todo-main"><span class="todo-title">' + UI.esc(t.title) + '</span>' +
                '<span class="todo-sub">' + UI.esc(t.sub) + '</span></span>' +
                UI.icon('right', 'sm') + '</a>';
            }).join('') + '</div>'
          : '<div class="card card-pad"><div class="small muted" style="text-align:center;padding:8px 0">暂无待处理事项</div></div>') +
      '</div>' +

      (isAdmin
        ? '<div class="section"><div class="card card-pad">' +
            '<div class="between" style="margin-bottom:8px"><span class="section-title">全局运维概览</span>' +
            '<a class="section-more" href="#/reports">进入统计看板 ' + UI.icon('right', 'xs') + '</a></div>' +
            '<div class="kv"><span class="k">待发汇总邮件</span><span class="v num">' + unsentMail.length + ' 单 <a class="tbl-link" style="margin-left:6px" href="#/console?tab=rules">去发送 →</a></span></div>' +
            '<div class="kv"><span class="k">到货异常反馈</span><span class="v num">' + issueOrders.length + ' 单' + (issueOrders.length ? ' <a class="tbl-link" style="margin-left:6px" href="#/orders">查看 →</a>' : '') + '</span></div>' +
            '<div class="kv"><span class="k">按合同月结导出</span><span class="v"><a class="tbl-link" href="#/reports?tab=contract">按月导出明细 CSV →</a></span></div>' +
          '</div></div>'
        : '');
  };

  function budgetRow(b) {
    const tone = b.usedPct >= 90 ? 'bad' : b.usedPct >= 70 ? 'warn' : '';
    const items = (b.items || []).map(function (it) {
      const t = it.usedPct >= 90 ? 'bad' : it.usedPct >= 70 ? 'warn' : ('tone-' + it.key);
      return '<div class="budget-item">' +
        '<span class="bi-name">' + UI.esc(it.name) + '</span>' +
        '<span class="bi-bar"><i class="' + t + '" style="width:' + Math.min(100, it.usedPct) + '%"></i></span>' +
        '<span class="bi-pct">¥' + UI.money(it.used) + ' / ' + UI.money(it.budget) + '</span>' +
        '</div>';
    }).join('');
    return '<div class="budget-row">' +
      '<div class="budget-top"><span class="budget-store">' + UI.esc(b.store) + '</span>' +
      '<span class="budget-num">¥' + UI.money(b.used) + ' / ¥' + UI.money(b.budget) + '</span></div>' +
      '<div class="bar"><i class="' + tone + '" style="width:' + b.usedPct + '%"></i></div>' +
      '<div class="bar-legend"><span>' + b.rooms + ' 间房</span><span>已下单占用 ¥' + UI.money(b.occupied) + '</span>' +
      '<span style="margin-left:auto">占用 ' + b.usedPct + '%</span></div>' +
      (items ? '<div class="budget-items">' + items + '</div>' : '') +
    '</div>';
  }

  const ICON_OF = {
    order: 'cart', orders: 'orders', accept: 'camera', drafts: 'box',
    approve: 'check', recon: 'bill', reports: 'chart', supply: 'truck', budget: 'bill', console: 'shop'
  };
})(window.Views);
