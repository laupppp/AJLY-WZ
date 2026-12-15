/* 订单列表：按状态分组筛选 + 搜索
 * 状态显示口径（仅本页）：供应商接单、备货、待发邮件等前期流转细节对门店统一显示「待发货」，
 * 不再叠加「待供应商接单 / 待发邮件 / 已发邮件」等内部提示；
 * 审批页、订单详情与供应商端仍使用完整状态字典。 */
(function (Views) {
  const WAIT_SHIP_STATUS = ['supplier', 'preparing'];
  const GROUPS = [
    { key: 'all', label: '全部', test: function () { return true; } },
    { key: 'approving', label: '审批中', test: function (s) { return ['order-review', 'budget-region', 'budget-central', 'amount-approval', 'dept-approval', 'central-approval', 'revenue-approval'].indexOf(s) >= 0; } },
    { key: 'sent', label: '已发供应商', test: function (s) { return ['supplier', 'preparing', 'delivering', 'delivered', 'partial', 'settle-pending', 'settle-supplier', 'settle-disputed', 'accepted'].indexOf(s) >= 0; } },
    { key: 'done', label: '已完成', test: function (s) { return s === 'done'; } },
    { key: 'closed', label: '已关闭', test: function (s) { return ['rejected', 'cancelled'].indexOf(s) >= 0; } }
  ];

  Views.orders = function (root, r, ctx) {
    const domain = BIZ.domain;
    const me = ctx.me;
    const state = ctx.state;
    const orders = domain.visibleOrders(state, me);

    // 查看范围（只给中台与运营官）：默认只看自己提交的单（submittedBy = 当前账号）。
    // 超管（系统管理员/开发者）可切到「全部门店/所有人」，并按下单人、门店筛选；
    // 运营官（店长之上、战区负责人之下）可切到「本战区全部订单」，数据由服务端按战区下发；
    // 普通中台/普通店长没有切换入口，也拿不到范围外的数据。
    const isCentral = me && me.role === 'central';
    const isAdmin = !!(BIZ.perm && typeof BIZ.perm.isAdmin === 'function' && BIZ.perm.isAdmin(me));
    const isOperator = !!(me && me.role === 'store' && me.isOperator && me.zone);
    const hasScopeBar = isCentral || isOperator;
    let scope = hasScopeBar ? 'mine' : 'all';
    let submitterFilter = '';

    let filter = r.query.tab && GROUPS.some(function (g) { return g.key === r.query.tab; }) ? r.query.tab : 'all';
    let keyword = '';
    let amountRange = '';
    let storeFilter = '';
    let monthFilter = '';
    let catFilter = '';
    const monthOptions = (function () {
      const set = {};
      orders.forEach(function (o) {
        const m = String(o.createdAt || o.created || '').slice(0, 7);
        if (/^\d{4}-\d{2}$/.test(m)) set[m] = 1;
      });
      return Object.keys(set).sort().reverse();
    })();
    // 金额区间仅用于订单查询筛选，与审批分流无关（审批只看物料合同类型）
    const AMOUNTS = [
      { key: '', label: '金额不限', test: function () { return true; } },
      { key: 'lt500', label: '¥500 以下', test: function (n) { return n < 500; } },
      { key: '500to2000', label: '¥500-2000', test: function (n) { return n >= 500 && n <= 2000; } },
      { key: 'gt2000', label: '¥2000 以上', test: function (n) { return n > 2000; } }
    ];
    const storeOptions = (function () {
      const set = {};
      orders.forEach(function (o) { if (o.store) set[o.store] = 1; });
      return Object.keys(set).sort();
    })();
    // 下单人选项：只给超管的「全部」视图用。按 submittedBy（账号）去重，显示下单人姓名。
    const submitterOptions = (function () {
      const map = {};
      orders.forEach(function (o) {
        const id = String(o.submittedBy || '');
        if (id) map[id] = o.manager || id;
      });
      return Object.keys(map).sort(function (a, b) { return String(map[a]).localeCompare(String(map[b])); })
        .map(function (id) { return { id: id, name: map[id] }; });
    })();
    const myId = String((me && me.id) || '');

    const slaRows = domain.slaEntries(state);
    const slaByOrder = {};
    slaRows.forEach(function (x) {
      if (me.role === 'supplier' && x.owner !== me.supplier) return;
      const cur = slaByOrder[x.orderId];
      if (!cur || (cur.level !== 'overdue' && x.level === 'overdue')) slaByOrder[x.orderId] = x;
    });

    function matches(o, g) {
      // 查看范围：mine = 只看自己提交；all/zone = 该身份可见的全部（中台超管 / 运营官战区）
      if (scope === 'mine' && String(o.submittedBy || '') !== myId) return false;
      if (submitterFilter && String(o.submittedBy || '') !== submitterFilter) return false;
      if (!GROUPS.filter(function (x) { return x.key === g; })[0].test(o.status)) return false;
      if (amountRange) {
        const band = AMOUNTS.filter(function (a) { return a.key === amountRange; })[0];
        if (band && !band.test(Number(o.total || 0))) return false;
      }
      if (storeFilter && String(o.store || '') !== storeFilter) return false;
      if (monthFilter && String(o.createdAt || o.created || '').slice(0, 7) !== monthFilter) return false;
      if (catFilter && domain.orderCategoryKey(o) !== catFilter) return false;
      if (!keyword) return true;
      const kw = keyword.toLowerCase();
      const hay = [o.id, o.store, o.manager, o.department, o.supplier, (o.items || []).map(function (x) { return x.name; }).join(' ')]
        .join(' ').toLowerCase();
      return hay.indexOf(kw) >= 0;
    }

    function counts() {
      const map = {};
      GROUPS.forEach(function (g) {
        map[g.key] = orders.filter(function (o) { return matches(o, g.key); }).length;
      });
      return map;
    }

    function card(o) {
      // 结算/待对账阶段以订单状态为准：供应商分项此时已 accepted，
      // 若仍显示「已完成」会误导供应商不去确认结算金额；这些阶段也不该报审批/接单超时
      const inSettle = me.role === 'supplier' &&
        ['settle-pending', 'settle-supplier', 'settle-disputed', 'accepted'].indexOf(o.status) >= 0;
      const sla = inSettle ? null : slaByOrder[o.id];
      const myRec = inSettle ? null : (me.role === 'supplier' ? (o.supplierRecords || {})[me.supplier] : null);
      const itemNames = (o.items || []).slice(0, 3).map(function (x) { return x.name + '×' + x.qty; }).join('、');
      const more = (o.items || []).length > 3 ? ' 等 ' + o.items.length + ' 项' : '';
      const cls = myRec
        ? (({ pending: 'warn', confirmed: 'info', shipping: 'teal', accepted: 'good', issue: 'bad' })[myRec.status] || 'gray')
        : BIZ.fmt.statusCls(o.status);
      const statusHtml = myRec
        ? UI.supplierPill(myRec.status)
        : (WAIT_SHIP_STATUS.indexOf(o.status) >= 0
            ? '<span class="pill info">待发货</span>'
            : UI.statusPill(o.status));
      const trackBadge = o.tracking && o.tracking.trackingNo ? '<span class="pill info">已发货</span>' : '';
      const issueBadge = o.hasDeliveryIssue ? '<span class="pill bad">到货异常</span>' : '';
      const catKey = domain.orderCategoryKey ? domain.orderCategoryKey(o) : '';
      const catLabel = (domain.APPROVAL_TYPE_LABEL && domain.APPROVAL_TYPE_LABEL[catKey]) || (BIZ.fmt.TIER_LABEL[o.tier] || '');
      const placeParts = [];
      if (o.purchaseType === 'department') {
        placeParts.push(o.department || '部门采购');
        if (o.store) placeParts.push(o.store);
      } else {
        if (domain.isRevenueOrder(o)) placeParts.push('增值服务');
        if (o.store) placeParts.push(o.store);
      }
      if (o.manager && scope !== 'mine') placeParts.push(o.manager);
      placeParts.push(BIZ.fmt.shortTime(o.createdAt || o.created));

      const canQuickReceipt = !!(o.tracking && o.tracking.trackingNo) &&
        ['done', 'settled', 'rejected', 'cancelled'].indexOf(o.status) < 0 &&
        domain.canAcceptOrder && domain.canAcceptOrder(o, me);

      return '<a class="order-card accent-' + UI.esc(cls) + '" href="#/order/' + UI.esc(o.id) + '">' +
        '<div class="order-top">' +
          '<span class="order-id">' + UI.esc(o.id) + '</span>' + statusHtml + trackBadge + issueBadge +
          (sla ? '<span class="sla ' + (sla.level === 'overdue' ? 'bad' : 'warn') + '">' + UI.icon('clock', 'xs') + BIZ.fmt.hoursText(sla.hours) + (sla.level === 'overdue' ? '超时' : '') + '</span>' : '') +
          '<span class="order-amt-top">¥' + UI.money(o.total) + '</span>' +
        '</div>' +
        '<div class="order-meta">' + UI.esc(placeParts.join(' · ')) + '</div>' +
        '<div class="order-items-box">' + UI.esc(itemNames + more) + '</div>' +
        '<div class="order-foot">' +
          (catLabel ? '<span class="order-cat-tag">' + UI.esc(catLabel) + '</span>' : '') +
          '<span class="tiny muted">' + (o.items || []).length + ' 种商品</span>' +
          '<span style="margin-left:auto;display:inline-flex;align-items:center;gap:8px">' +
            (canQuickReceipt ? '<button type="button" class="btn primary xs" data-quick-receipt="' + UI.esc(o.id) + '">确认收货</button>' : '') +
            (BIZ.perm.can(me, 'order.create') ? '<button type="button" class="btn ghost xs" data-quick-reorder="' + UI.esc(o.id) + '">再来一单</button>' : '') +
            '<span class="order-detail-link">详情 ›</span>' +
          '</span>' +
        '</div>' +
      '</a>';
    }

    function renderList() {
      const list = orders.filter(function (o) { return matches(o, filter); })
        .sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
      const c = counts();
      const sumAmt = list.reduce(function (s, o) { return s + Number(o.total || 0); }, 0);
      const hasAnyFilter = !!(keyword || monthFilter || catFilter || amountRange || storeFilter || submitterFilter);

      root.querySelectorAll('[data-scope]').forEach(function (b) {
        b.classList.toggle('on', b.dataset.scope === scope);
      });
      root.querySelector('#chips').innerHTML = GROUPS.map(function (g) {
        return '<button type="button" class="ord-tab' + (filter === g.key ? ' on' : '') + '" data-f="' + g.key + '">' +
          g.label + (c[g.key] ? '<span class="n">' + c[g.key] + '</span>' : '') + '</button>';
      }).join('');

      [['#f-month', monthFilter], ['#f-cat', catFilter], ['#f-amount', amountRange], ['#f-store', storeFilter], ['#f-submitter', submitterFilter]].forEach(function (pair) {
        const el = root.querySelector(pair[0]);
        if (el) el.classList.toggle('active', !!pair[1]);
      });
      const resetBtn = root.querySelector('#f-reset');
      if (resetBtn) resetBtn.style.display = hasAnyFilter ? '' : 'none';

      const host = root.querySelector('#order-list');
      if (!list.length) {
        host.innerHTML = UI.empty('📋', hasAnyFilter ? '没有匹配的订单' : '该分类暂无订单', hasAnyFilter ? '可点「重置」或换个条件试试' : '');
      } else {
        host.innerHTML = list.map(card).join('');
      }
      root.querySelector('#list-count').innerHTML = '共 <b>' + list.length + '</b> 笔 · <b>¥' + UI.money(sumAmt) + '</b>';
    }

    root.innerHTML =
      '<div class="ord-bar">' +
        '<div class="ord-bar-top">' +
          '<div class="ord-tabs" id="chips"></div>' +
          '<div class="ord-top-right">' +
            (hasScopeBar
              ? '<div class="ord-scope">' +
                  '<button type="button" class="' + (scope === 'mine' ? 'on' : '') + '" data-scope="mine">我的订单</button>' +
                  (isAdmin ? '<button type="button" class="' + (scope === 'all' ? 'on' : '') + '" data-scope="all">全部门店</button>' : '') +
                  (isOperator ? '<button type="button" class="' + (scope === 'zone' ? 'on' : '') + '" data-scope="zone">本战区</button>' : '') +
                '</div>'
              : '') +
            '<button class="btn ghost xs" type="button" id="f-export">' + UI.icon('download', 'xs') + ' 导出</button>' +
          '</div>' +
        '</div>' +
        '<div class="ord-filters">' +
          '<div class="ord-search">' +
            UI.icon('search', 'xs') +
            '<input id="q" type="search" placeholder="搜索单号 / 门店 / 商品" autocomplete="off">' +
          '</div>' +
          (monthOptions.length
            ? '<select class="ord-sel" id="f-month">' +
                '<option value="">全部月份</option>' +
                monthOptions.map(function (m) { return '<option value="' + m + '">' + m + '</option>'; }).join('') +
              '</select>'
            : '') +
          '<select class="ord-sel" id="f-cat">' +
            '<option value="">全部类别</option>' +
            '<option value="print">印刷品物料</option>' +
            '<option value="community">社群活动物资</option>' +
            '<option value="customer">客诉维护物资</option>' +
            '<option value="revenue">增值服务</option>' +
          '</select>' +
          (storeOptions.length > 1
            ? '<select class="ord-sel" id="f-store">' +
                '<option value="">全部门店</option>' +
                storeOptions.map(function (s) { return '<option value="' + UI.esc(s) + '">' + UI.esc(s) + '</option>'; }).join('') +
              '</select>'
            : '') +
          '<select class="ord-sel" id="f-amount">' +
            AMOUNTS.map(function (a) { return '<option value="' + a.key + '">' + a.label + '</option>'; }).join('') +
          '</select>' +
          (isAdmin && submitterOptions.length > 1
            ? '<select class="ord-sel" id="f-submitter">' +
                '<option value="">全部下单人</option>' +
                submitterOptions.map(function (p) { return '<option value="' + UI.esc(p.id) + '">' + UI.esc(p.name) + '</option>'; }).join('') +
              '</select>'
            : '') +
          '<button class="btn ghost xs" type="button" id="f-reset" style="display:none">重置</button>' +
          '<div class="ord-meta-bar" id="list-count"></div>' +
        '</div>' +
      '</div>' +
      '<div id="order-list"></div>';

    const monthEl = root.querySelector('#f-month');
    const catEl = root.querySelector('#f-cat');
    const amountEl = root.querySelector('#f-amount');
    const storeEl = root.querySelector('#f-store');
    const submitterEl = root.querySelector('#f-submitter');
    if (monthEl) monthEl.onchange = function () { monthFilter = monthEl.value; renderList(); };
    if (catEl) catEl.onchange = function () { catFilter = catEl.value; renderList(); };
    if (amountEl) amountEl.onchange = function () { amountRange = amountEl.value; renderList(); };
    if (storeEl) storeEl.onchange = function () { storeFilter = storeEl.value; renderList(); };
    if (submitterEl) submitterEl.onchange = function () { submitterFilter = submitterEl.value; renderList(); };
    const scopeBar = root.querySelector('[data-scope]') ? root.querySelector('[data-scope]').parentNode : null;
    if (scopeBar) scopeBar.addEventListener('click', function (e) {
      const btn = e.target.closest('[data-scope]');
      if (!btn) return;
      const next = btn.dataset.scope;
      if (next === 'all' && !isAdmin) return;
      if (next === 'zone' && !isOperator) return;
      scope = next;
      submitterFilter = ''; storeFilter = '';
      if (submitterEl) submitterEl.value = '';
      if (storeEl) storeEl.value = '';
      renderList();
    });
    const resetEl = root.querySelector('#f-reset');
    if (resetEl) resetEl.onclick = function () {
      amountRange = ''; storeFilter = ''; keyword = ''; submitterFilter = ''; monthFilter = ''; catFilter = '';
      if (monthEl) monthEl.value = '';
      if (catEl) catEl.value = '';
      if (amountEl) amountEl.value = '';
      if (storeEl) storeEl.value = '';
      if (submitterEl) submitterEl.value = '';
      const q = root.querySelector('#q'); if (q) q.value = '';
      renderList();
    };
    const exportEl = root.querySelector('#f-export');
    if (exportEl) exportEl.onclick = function () {
      const list = orders.filter(function (o) { return matches(o, filter); })
        .sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
      if (!list.length) { UI.toast('当前筛选结果为空，暂无可导出订单', 'warn'); return; }
      const exp = domain.buildOrderExportRows(list, 'items');
      UI.exportCSV('订单明细_' + UI.todayStr() + '.csv', exp.headers, exp.rows);
    };

    root.querySelector('#order-list').addEventListener('click', function (e) {
      const rcBtn = e.target.closest('[data-quick-receipt]');
      if (rcBtn) {
        e.preventDefault();
        e.stopPropagation();
        const oid = rcBtn.dataset.quickReceipt;
        UI.confirm({ title: '确认订单 ' + oid + ' 已收货？', sub: '确认后订单将完结。', okText: '确认已收货' }).then(function (ok) {
          if (!ok) return;
          try {
            App.mutate(function (st, ses) { return domain.confirmReceipt(st, ses, { orderId: oid }); }, {
              confirmFlow: true,
              onDone: function (err) {
                if (err) UI.toast(err, 'error', 2800);
                else { UI.toast('已确认收货，订单完结', 'good'); App.reload(); }
              }
            });
          } catch (err) { UI.toast(err.message, 'error', 2800); }
        });
        return;
      }

      const btn = e.target.closest('[data-quick-reorder]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      const oid = btn.dataset.quickReorder;
      const order = orders.filter(function (x) { return x.id === oid; })[0];
      if (!order) return;
      const catMap = domain.catalogMapOf(state);
      const validItems = [];
      let skipped = 0;
      (order.items || []).forEach(function (x) {
        const p = catMap[x.id] || BIZ.domain.CATALOG_BY_ID[x.id];
        if (!p || p.deleted || p.enabled === false || !domain.canActorBuyItem(p, me)) { skipped++; return; }
        validItems.push({ product: p, qty: Number(x.qty || 1) });
      });
      if (!validItems.length) {
        UI.toast('原订单商品已全部下架或删除，无法再来一单', 'error');
        return;
      }
      const cart = Store.loadCart(me.id);
      cart.lines = {};
      validItems.forEach(function (v) {
        cart.lines[v.product.id] = Math.min(9999, v.qty);
      });
      if (order.purchaseType !== 'department') cart.store = order.store;
      cart.reorderHint = {
        store: order.store || '',
        receiver: order.receiver || '',
        phone: order.phone || '',
        address: order.address || ''
      };
      Store.saveCart(me.id, cart);
      UI.toast(skipped ? ('已载入 ' + validItems.length + ' 项（跳过 ' + skipped + ' 项下架商品）') : '已载入原订单商品，请核对后提交', 'good');
      App.go('/checkout');
    });

    root.querySelector('#chips').addEventListener('click', function (e) {
      const chip = e.target.closest('[data-f]');
      if (!chip) return;
      filter = chip.dataset.f;
      renderList();
      window.scrollTo({ top: 0 });
    });

    root.querySelector('#q').addEventListener('input', UI.debounce(function (e) {
      keyword = e.target.value.trim();
      renderList();
    }, 160));

    renderList();
  };
})(window.Views);
