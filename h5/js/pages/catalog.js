/* 采购下单：左侧竖排两级目录 + 右侧商品列表 + 购物车（实时读取中台操作台维护的物资清单） */
(function (Views) {
  const TOP_SHORT = {
    '社群活动物资': '社群活动',
    '客诉维护物资': '客诉物资',
    '印刷品物料': '印刷物料',
    '社区活动服务': '活动服务',
    '增值服务': '增值服务'
  };

  function buildCatalogIndex(state, me) {
    const rawList = BIZ.domain.catalogOf(state, { activeOnly: true, buyer: me });
    const PRODUCTS = rawList.map(function (p) {
      return {
        id: p.id,
        name: p.name,
        spec: p.spec,
        unit: p.unit,
        price: p.price,
        supplier: p.supplier,
        category: p.category,
        budgetItem: p.budgetItem || '',
        purchaseScope: p.purchaseScope || 'all',
        isCustom: !!p.isCustom,
        serviceType: p.serviceType || '',
        serviceGroup: p.serviceGroup || '',
        projectCode: p.projectCode || '',
        participants: p.participants || '',
        deliveryRequirement: p.deliveryRequirement || '',
        note: p.note || '',
        icon: (BIZ.catalog.CATEGORY_META[p.category] || { icon: '📦' }).icon,
        key: (p.name + ' ' + (p.spec || '') + ' ' + (p.supplier || '') + ' ' + p.id).toLowerCase()
      };
    });
    const PMAP = {};
    PRODUCTS.forEach(function (p) { PMAP[p.id] = p; });
    const INDEX = BIZ.subcats.build(rawList);
    const byId = {};
    INDEX.nav.forEach(function (c) {
      c.subs.forEach(function (s) { byId[s.key] = s; });
    });
    const NAV = {
      list: [{
        key: 'all', label: '全部物资', short: '全部', count: PRODUCTS.length, subs: []
      }].concat(INDEX.nav.map(function (c) {
        return {
          key: c.key,
          label: c.label,
          short: TOP_SHORT[c.label] || c.label,
          count: c.count,
          subs: c.subs.length > 1 ? c.subs.map(function (s) {
            return { key: s.key, label: s.label, short: s.short, count: s.count };
          }) : []
        };
      })),
      subs: byId
    };
    const SUB_IDS = {};
    INDEX.nav.forEach(function (c) {
      c.subs.forEach(function (s) {
        const map = {};
        s.ids.forEach(function (id) { map[id] = 1; });
        SUB_IDS[s.key] = map;
      });
    });
    return { PRODUCTS: PRODUCTS, PMAP: PMAP, NAV: NAV, SUB_IDS: SUB_IDS };
  }

  Views.catalog = function (root, r, ctx) {
    const domain = BIZ.domain;
    const perm = BIZ.perm;
    const me = ctx.me;
    const state = ctx.state;
    const canBuy = perm.can(me, 'order.create');
    const isDept = perm.isDepartmentFlow(me);
    const catIdx = buildCatalogIndex(state, me);
    const PRODUCTS = catIdx.PRODUCTS;
    const PMAP = catIdx.PMAP;
    const NAV = catIdx.NAV;
    const SUB_IDS = catIdx.SUB_IDS;

    if (!canBuy) {
      root.innerHTML = UI.empty('🔒', '当前身份无下单权限', '战区负责人与供应商不在采购下单范围内');
      return;
    }

    if (BIZ.perm.can(me, 'catalog.manage')) {
      App.topAction('<a class="btn ghost sm" href="#/console">物资管理</a>');
    }

    let cart = Store.loadCart(me.id);
    cart.lines = cart.lines || {};
    // 清理已下架/不存在的商品
    Object.keys(cart.lines).forEach(function (id) {
      if (!PMAP[id] || !cart.lines[id]) delete cart.lines[id];
    });

    // 从草稿箱 / 订单详情跳回时按 URL 参数切到对应门店，否则购物车会被上下文过滤掉
    let storeName = cart.store || (me.role === 'store' ? (me.stores || [])[0] : (me.department || ''));
    if (me.role === 'store' && r.query.store) {
      const wanted = decodeURIComponent(r.query.store);
      if ((me.stores || []).indexOf(wanted) >= 0) storeName = wanted;
    }
    if (me.role === 'store' && (me.stores || []).indexOf(storeName) < 0) storeName = me.stores[0];
    cart.store = storeName;

    const view = { cat: 'all', sub: '', keyword: '', shown: 40, open: true, variants: {} };
    // 与小程序一致：带 category / sub 参数进页面时自动定位并展开对应目录
    if (r.query.category && NAV.list.some(function (c) { return c.key === r.query.category; })) {
      view.cat = r.query.category;
      view.open = true;
    }
    if (r.query.sub && NAV.subs[r.query.sub]) {
      const parent = NAV.list.filter(function (c) {
        return c.subs.some(function (s) { return s.key === r.query.sub; });
      })[0];
      if (parent) { view.cat = parent.key; view.sub = r.query.sub; view.open = true; }
    }

    function persist() {
      cart.store = storeName;
      Store.saveCart(me.id, cart);
      renderCart();
    }

    function lines() {
      return Object.keys(cart.lines).map(function (id) {
        return { id: id, qty: cart.lines[id], product: PMAP[id] };
      }).filter(function (x) { return x.product && x.qty > 0; });
    }

    function totals() {
      const ls = lines();
      return {
        count: ls.length,
        qty: ls.reduce(function (s, x) { return s + x.qty; }, 0),
        amount: ls.reduce(function (s, x) { return s + x.qty * x.product.price; }, 0)
      };
    }

    function filtered() {
      const kw = view.keyword.trim().toLowerCase();
      if (kw) {
        return PRODUCTS.filter(function (p) { return p.key.indexOf(kw) >= 0; });
      }
      if (view.sub && SUB_IDS[view.sub]) {
        const ids = SUB_IDS[view.sub];
        return PRODUCTS.filter(function (p) { return ids[p.id]; });
      }
      if (view.cat !== 'all') return PRODUCTS.filter(function (p) { return p.category === view.cat; });
      return PRODUCTS;
    }

    // 同一活动项目的不同人数档位，合并成一张商品卡片。
    // 实际下单仍使用独立 SKU，因此订单、价格、草稿、验收和对账无需改造。
    let onlySelected = false;
    function displayProducts() {
      const products = filtered();
      const groups = {};
      const display = [];
      products.forEach(function (p) {
        if (p.category === '社区活动服务' && p.serviceType === 'activity' && p.projectCode) {
          const key = p.projectCode;
          if (!groups[key]) {
            groups[key] = { key: key, variants: [], product: null };
            display.push(groups[key]);
          }
          groups[key].variants.push(p);
        } else {
          display.push({ key: p.id, variants: [p], product: p });
        }
      });
      display.forEach(function (entry) {
        if (entry.product) return;
        entry.variants.sort(function (a, b) {
          return (parseInt(a.participants, 10) || 0) - (parseInt(b.participants, 10) || 0);
        });
        const selected = view.variants[entry.key];
        entry.product = entry.variants.filter(function (p) { return p.id === selected; })[0] ||
          entry.variants.filter(function (p) { return (cart.lines[p.id] || 0) > 0; })[0] || entry.variants[0];
      });
      if (onlySelected) {
        return display.filter(function (entry) {
          if (entry.kind === 'group') return entry.variants.some(function (v) { return (cart.lines[v.id] || 0) > 0; });
          return (cart.lines[entry.product.id] || 0) > 0;
        });
      }
      return display;
    }

    root.innerHTML =
      '<div class="cat1-wrap">' +
        '<div class="cat1-bar">' +
          '<div class="cat1-bar-row1">' +
            '<div class="cat1-ctx">' +
              '<span class="cat1-ctx-k">' + (isDept ? '采购部门' : '收货门店') + '</span>' +
              '<span class="cat1-ctx-v" id="ctx-v"></span>' +
            '</div>' +
            '<div class="cat1-tools">' +
              '<div class="cat1-search" id="search"><svg class="ic xs"><use href="#i-search"/></svg>' +
                '<input id="q" type="search" placeholder="搜索商品名称 / 规格 / 供应商" autocomplete="off">' +
                '<button class="clear" id="q-clear" type="button"><svg class="ic xs"><use href="#i-close"/></svg></button>' +
              '</div>' +
              '<button type="button" class="chip" id="cat-only-sel" style="height:32px">只看已选 (0)</button>' +
            '</div>' +
          '</div>' +
          '<div class="cat1-tabs" id="rail"></div>' +
          '<div class="cat1-subbar" id="cat-subbar" style="display:none"></div>' +
        '</div>' +
        '<div class="cat1-mobile-budget" id="cat-budget-mobile"></div>' +
        '<div class="cat1-main">' +
          '<section class="cat1-table-card">' +
            '<div class="cat1-table-head">' +
              '<span class="strong" id="cat-title">全部物资 <span class="tiny muted" style="font-weight:400" id="cat-count"></span></span>' +
              '<span class="tiny muted" id="cat-sub"></span>' +
            '</div>' +
            '<div id="plist"></div>' +
            '<div id="more" style="padding:0 12px 10px"></div>' +
          '</section>' +
          '<aside class="cat1-cart">' +
            '<div class="cat1-cart-h">' +
              '<div><span class="strong">采购清单</span> <span class="tiny muted" id="side-cart-count">0 种 / 0 件</span></div>' +
              '<button type="button" class="btn-inline" id="side-cart-clear" style="display:none;color:var(--muted)">清空</button>' +
            '</div>' +
            '<div class="cat1-cart-budget" id="cat-budget"></div>' +
            '<div class="cat1-cart-list" id="side-cart-items"></div>' +
            '<div class="cat1-cart-foot">' +
              '<div class="cat1-cart-tot"><span class="tiny muted">合计金额</span><span class="v" id="side-cart-amt">¥0.00</span></div>' +
              '<button type="button" class="btn primary block" id="side-cart-go">去结算</button>' +
            '</div>' +
          '</aside>' +
        '</div>' +
      '</div>' +
      '<div class="cartbar" id="cartbar">' +
        '<div class="sum"><div class="k" id="cart-k">购物车</div><div class="v" id="cart-v">¥0.00</div></div>' +
        '<button class="btn ghost" id="cart-open">清单</button>' +
        '<button class="btn primary" id="cart-go">去结算</button>' +
      '</div>';

    const ctxV = root.querySelector('#ctx-v');

    function renderCtx() {
      if (isDept) {
        ctxV.innerHTML = UI.esc(storeName || me.department || '') + '<span class="pill violet" style="margin-left:6px">部门采购</span>';
      } else if ((me.stores || []).length > 1) {
        ctxV.innerHTML = '<select class="select" id="store-pick" style="height:34px;min-height:34px;padding:0 28px 0 10px;font-size:13.5px;font-weight:600;width:auto;border-radius:9px">' +
          me.stores.map(function (s) {
            return '<option value="' + UI.esc(s) + '"' + (s === storeName ? ' selected' : '') + '>' + UI.esc(s) + '</option>';
          }).join('') + '</select>';
        const pick = ctxV.querySelector('#store-pick');
        if (pick) pick.onchange = function () { storeName = pick.value; persist(); };
      } else {
        ctxV.innerHTML = UI.esc(storeName || '未分配门店');
      }
    }

    function renderRail() {
      const rail = root.querySelector('#rail');
      const subbar = root.querySelector('#cat-subbar');
      rail.innerHTML = NAV.list.map(function (c) {
        const active = (c.key === 'all' ? (view.cat === 'all' && !view.keyword) : (view.cat === c.key && !view.keyword));
        return '<button type="button" class="cat1-tab' + (active ? ' on' : '') + '" data-cat="' + UI.esc(c.key) + '">' +
          '<span>' + UI.esc(c.key === 'all' ? '全部物资' : c.short) + '</span>' +
          '<span class="n">' + c.count + '</span></button>';
      }).join('');

      const activeCat = NAV.list.filter(function (c) { return c.key === view.cat && c.subs.length > 0; })[0];
      if (subbar) {
        if (activeCat && !view.keyword) {
          subbar.style.display = 'flex';
          subbar.innerHTML =
            '<button type="button" class="cat1-subchip' + (!view.sub ? ' on' : '') + '" data-sub="">全部' + UI.esc(activeCat.short) + '</button>' +
            activeCat.subs.map(function (s) {
              return '<button type="button" class="cat1-subchip' + (view.sub === s.key ? ' on' : '') + '" data-sub="' + UI.esc(s.key) + '">' +
                UI.esc(s.short) + '<span class="n">' + s.count + '</span></button>';
            }).join('');
        } else {
          subbar.style.display = 'none';
          subbar.innerHTML = '';
        }
      }
    }

    const onlySelBtn = root.querySelector('#cat-only-sel');
    if (onlySelBtn) onlySelBtn.onclick = function () {
      onlySelected = !onlySelected;
      onlySelBtn.classList.toggle('on', onlySelected);
      view.shown = 40;
      renderList();
    };

    function stepperHtml(id, qty) {
      if (!qty) return '<button class="step-btn add" data-plus="' + UI.esc(id) + '">' + UI.icon('plus') + '</button>';
      return '<div style="display:flex;flex-direction:column;align-items:flex-end;gap:4px">' +
        '<div class="stepper"><button class="step-btn" data-minus="' + UI.esc(id) + '">' + UI.icon('minus') + '</button>' +
        '<input class="step-qty-input" type="number" inputmode="numeric" min="1" max="9999" step="1" data-setqty="' + UI.esc(id) + '" value="' + qty + '" aria-label="数量，可直接填写">' +
        '<button class="step-btn" data-plus="' + UI.esc(id) + '">' + UI.icon('plus') + '</button></div>' +
        '<div class="row" style="gap:3px">' +
          '<button type="button" class="btn ghost xs" style="padding:1px 5px;min-height:20px;font-size:11px" data-add-step="' + UI.esc(id) + '" data-step="10">+10</button>' +
          '<button type="button" class="btn ghost xs" style="padding:1px 5px;min-height:20px;font-size:11px" data-add-step="' + UI.esc(id) + '" data-step="50">+50</button>' +
          '<button type="button" class="btn ghost xs" style="padding:1px 5px;min-height:20px;font-size:11px" data-add-step="' + UI.esc(id) + '" data-step="100">+100</button>' +
        '</div>' +
      '</div>';
    }

    function renderList() {
      const list = displayProducts();
      const shown = Math.min(view.shown, list.length);
      const slice = list.slice(0, shown);

      let title = '全部物资', sub = '';
      if (view.keyword) {
        title = '搜索结果';
        sub = '“' + view.keyword.trim() + '”';
      } else if (view.sub && NAV.subs[view.sub]) {
        const s = NAV.subs[view.sub];
        const parent = NAV.list.filter(function (c) {
          return c.subs.some(function (x) { return x.key === s.key; });
        })[0];
        const meta = parent && BIZ.catalog.CATEGORY_META[parent.key];
        title = s.label;
        sub = meta ? (meta.contract + ' · ' + meta.budgetName) : (parent ? parent.label : '');
      } else if (view.cat !== 'all') {
        const c = NAV.list.filter(function (x) { return x.key === view.cat; })[0];
        const meta = BIZ.catalog.CATEGORY_META[view.cat];
        title = c ? c.label : '全部物资';
        sub = meta ? (meta.contract + ' · ' + meta.budgetName) : '';
      } else {
        sub = '运营物资、印刷物料与社区活动服务，共4大类';
      }

      root.querySelector('#cat-title').firstChild.nodeValue = title + ' ';
      root.querySelector('#cat-count').textContent = '· 共 ' + list.length + ' 项' + (list.some(function (entry) { return entry.variants.length > 1; }) ? '活动/服务' : '');
      root.querySelector('#cat-sub').textContent = sub;

      const host = root.querySelector('#plist');
      if (!slice.length) {
        host.innerHTML = UI.empty('🔍', '没有匹配的商品', '换个关键词，或切换上方物资分类');
      } else {
        host.innerHTML =
          '<table class="cat1-tbl"><thead><tr>' +
            '<th>物资名称与规格</th>' +
            '<th class="cat1-col-cat">分类 / 供应商</th>' +
            '<th class="r" style="width:110px">单价</th>' +
            '<th class="r" style="width:138px">数量</th>' +
          '</tr></thead><tbody>' +
          slice.map(function (entry) {
            const p = entry.product;
            const isTiered = entry.variants.length > 1;
            const qty = cart.lines[p.id] || 0;
            const scopeBadge = (me.role === 'central' && p.purchaseScope === 'central')
              ? '<span class="pill violet">仅中台采</span>'
              : '';
            const shortCat = TOP_SHORT[p.category] || p.category || '';
            const shortSup = String(p.supplier || '').replace(/[（(].*[)）]/g, '');
            return '<tr class="cat1-row' + (qty > 0 ? ' selected' : '') + '" data-id="' + UI.esc(p.id) + '">' +
              '<td>' +
                '<div class="cat1-name">' + UI.esc(p.name) + scopeBadge + '</div>' +
                (p.spec ? '<div class="cat1-spec">' + UI.esc(p.spec) + '</div>' : '') +
                (p.note ? '<div class="cat1-spec" style="color:var(--muted-2)">' + UI.esc(p.note) + '</div>' : '') +
                (isTiered ? '<div class="activity-tier" style="margin-top:6px">' +
                  '<select class="ord-sel" style="max-width:260px;height:28px;font-size:12px" id="tier-' + UI.esc(entry.key) + '" data-activity-tier="' + UI.esc(entry.key) + '">' +
                  entry.variants.map(function (v) {
                    return '<option value="' + UI.esc(v.id) + '"' + (v.id === p.id ? ' selected' : '') + '>' +
                      UI.esc(v.participants || v.spec) + ' — ¥' + UI.money2(v.price) + '/' + UI.esc(v.unit || '场') + '</option>';
                  }).join('') + '</select></div>' : '') +
                (p.category === '社区活动服务'
                  ? '<div style="margin-top:4px"><button type="button" class="btn-inline" data-service-detail="' + UI.esc(p.id) + '">查看执行方案</button> <span class="tiny muted">· 预算指导价</span></div>'
                  : '') +
              '</td>' +
              '<td class="cat1-col-cat">' +
                '<span class="order-cat-tag">' + UI.esc(shortCat) + '</span>' +
                (shortSup ? '<div class="cat1-sup">' + UI.esc(shortSup) + '</div>' : '') +
              '</td>' +
              '<td class="r"><span class="cat1-price">¥' + UI.money2(p.price) + '</span><div class="cat1-unit">/ ' + UI.esc(p.unit || '件') + '</div></td>' +
              '<td class="r"><div class="prod-act" style="display:flex;justify-content:flex-end">' + stepperHtml(p.id, qty) + '</div></td>' +
            '</tr>';
          }).join('') +
          '</tbody></table>';
      }

      const more = root.querySelector('#more');
      if (list.length > shown) {
        more.innerHTML = '<button class="more" id="btn-more">加载更多（还有 ' + (list.length - shown) + ' 项）</button>';
        root.querySelector('#btn-more').onclick = function () {
          view.shown += 40;
          renderList();
        };
      } else {
        more.innerHTML = list.length > 40 ? '<div class="tiny muted" style="text-align:center;padding:10px 0 4px">已显示全部 ' + list.length + ' 项</div>' : '';
      }
    }

    function renderBudgetBar() {
      const host = root.querySelector('#cat-budget');
      if (!host) return;
      const ls = lines();

      if (isDept) {
        const dq = ls.length
          ? domain.computeDepartmentQuote(state, ls.map(function (x) { return { id: x.id, qty: x.qty }; }))
          : null;
        const rows = (dq && dq.contractRows && dq.contractRows.length)
          ? dq.contractRows
          : domain.contractSummary(state).map(function (c) {
              return { supplier: c.supplier, total: c.total, used: c.used, remaining: c.remaining, apply: 0, over: 0, overCap: false };
            });
        if (!rows.length) { host.innerHTML = ''; return; }
        host.innerHTML = '<div class="cb-grid">' +
          rows.slice(0, 3).map(function (r) {
            const total = Number(r.total || 0);
            const usedAll = Number(r.used || 0) + Number(r.apply || 0);
            const pct = total > 0 ? Math.min(100, Math.round(usedAll / total * 100)) : 0;
            const tone = r.overCap ? 'bad' : (pct >= 75 ? 'warn' : '');
            const remain = Math.round((Number(r.remaining || 0) - Number(r.apply || 0)) * 100) / 100;
            const shortName = String(r.supplier || '').replace(/[（(].*[)）]/g, '');
            const cTone = String(r.supplier || '').indexOf('印刷') >= 0 ? 'marketing' : 'community';
            return '<div class="cb-item tone-' + cTone + (r.overCap ? ' bad' : '') + '">' +
              '<div class="cb-top"><span>' + UI.esc(shortName) + '</span>' +
                (r.apply > 0 ? '<b class="num">+¥' + UI.money(r.apply) + '</b>' : '<span class="muted">合同</span>') + '</div>' +
              '<div class="bar" style="height:4px;margin-top:4px"><i class="' + (tone || ('tone-' + cTone)) + '" style="width:' + pct + '%"></i></div>' +
              '<div class="cb-sub">' + (r.overCap ? ('超 ¥' + UI.money(r.over)) : ('余 ¥' + UI.money(Math.max(0, remain)))) + '</div>' +
            '</div>';
          }).join('') + '</div>';
        const mob = root.querySelector('#cat-budget-mobile');
        if (mob) mob.innerHTML = host.innerHTML;
        return;
      }

      if (!storeName) { host.innerHTML = ''; return; }
      const rows = domain.storeBudgetRows(state, storeName);
      const cartByKey = {};
      ls.forEach(function (x) {
        const k = BIZ.budget.itemOf(x.product);
        cartByKey[k] = Math.round(((cartByKey[k] || 0) + x.qty * x.product.price) * 100) / 100;
      });
      const overRows = rows.filter(function (row) { return (cartByKey[row.key] || 0) - row.available > 0; });
      let warnHtml = '';
      if (overRows.length) {
        const names = overRows.map(function (r) { return r.short || r.name; }).join('、');
        warnHtml = '<div class="tiny" style="color:var(--bad);margin-top:8px;line-height:1.6">' +
          '⚠ 当前清单已超出本店「' + UI.esc(names) + '」预算，结算时需拆分下单或填写超预算说明</div>';
      } else if (ls.length) {
        const tight = rows.filter(function (row) {
          const add = cartByKey[row.key] || 0;
          return row.budget > 0 && (row.used + add) / row.budget >= 0.9;
        });
        if (tight.length) {
          warnHtml = '<div class="tiny muted" style="margin-top:8px">当前清单接近本店「' +
            UI.esc(tight.map(function (r) { return r.short || r.name; }).join('、')) + '」预算上限，请留意</div>';
        }
      }
      host.innerHTML = '<div class="cb-grid">' + rows.map(function (row) {
        const add = cartByKey[row.key] || 0;
        const afterUsed = row.used + add;
        const pct = row.budget > 0 ? Math.min(100, Math.round(afterUsed / row.budget * 100)) : 0;
        const over = Math.round((add - row.available) * 100) / 100;
        const isOver = over > 0;
        const tone = isOver ? 'bad' : (pct >= 75 ? 'warn' : '');
        const left = Math.round((row.available - add) * 100) / 100;
        return '<div class="cb-item tone-' + row.key + (isOver ? ' bad' : '') + '">' +
          '<div class="cb-top"><span>' + UI.esc(row.short || row.name) + '</span>' +
            (add > 0 ? '<b class="num">+¥' + UI.money(add) + '</b>' : '<span class="muted">可用</span>') + '</div>' +
          '<div class="bar" style="height:4px;margin-top:4px"><i class="' + (tone || ('tone-' + row.key)) + '" style="width:' + pct + '%"></i></div>' +
          '<div class="cb-sub">' + (isOver ? ('超 ¥' + UI.money(over)) : ('余 ¥' + UI.money(Math.max(0, left)))) + '</div>' +
        '</div>';
      }).join('') + '</div>' + warnHtml;
      const mob = root.querySelector('#cat-budget-mobile');
      if (mob) mob.innerHTML = host.innerHTML;
    }

    function renderCart() {
      const t = totals();
      const ls = lines();
      const bar = root.querySelector('#cartbar');
      if (bar) bar.classList.toggle('on', t.qty > 0);
      const cartV = root.querySelector('#cart-v');
      const cartK = root.querySelector('#cart-k');
      if (cartV) cartV.textContent = '¥' + UI.money2(t.amount);
      if (cartK) cartK.textContent = t.count + ' 种 / ' + t.qty + ' 件';
      if (onlySelBtn) onlySelBtn.textContent = '只看已选 (' + t.count + ')';

      // 右侧常驻采购清单同步
      const scCount = root.querySelector('#side-cart-count');
      const scClear = root.querySelector('#side-cart-clear');
      const scAmt = root.querySelector('#side-cart-amt');
      const scItems = root.querySelector('#side-cart-items');
      const scGo = root.querySelector('#side-cart-go');
      if (scCount) scCount.textContent = t.count + ' 种 / ' + t.qty + ' 件';
      if (scClear) scClear.style.display = t.qty > 0 ? '' : 'none';
      if (scAmt) scAmt.textContent = '¥' + UI.money2(t.amount);
      if (scGo) scGo.disabled = t.qty === 0;
      if (scItems) {
        if (!ls.length) {
          scItems.innerHTML = '<div class="cat1-cart-empty">从左侧点击 <b>+</b> 加入采购清单</div>';
        } else {
          scItems.innerHTML = ls.map(function (x) {
            const subAmt = Math.round(x.qty * x.product.price * 100) / 100;
            return '<div class="cat1-cart-item">' +
              '<div style="min-width:0;flex:1">' +
                '<div class="nm">' + UI.esc(x.product.name) + '</div>' +
                '<div class="sub">¥' + UI.money2(x.product.price) + ' × ' + x.qty + ' = <b>¥' + UI.money2(subAmt) + '</b></div>' +
              '</div>' +
              '<div class="stepper" style="flex:0 0 auto">' +
                '<button type="button" class="step-btn" data-minus="' + UI.esc(x.id) + '">' + UI.icon('minus') + '</button>' +
                '<span class="tiny strong" style="min-width:22px;text-align:center;font-variant-numeric:tabular-nums">' + x.qty + '</span>' +
                '<button type="button" class="step-btn" data-plus="' + UI.esc(x.id) + '">' + UI.icon('plus') + '</button>' +
              '</div>' +
            '</div>';
          }).join('');
        }
      }

      renderBudgetBar();
      // 同步表格行中的数量显示与高亮
      const rows = root.querySelectorAll('.cat1-row[data-id]');
      rows.forEach(function (row) {
        const id = row.dataset.id;
        const qty = cart.lines[id] || 0;
        row.classList.toggle('selected', qty > 0);
        const act = row.querySelector('.prod-act');
        if (!act) return;
        const has = act.querySelector('.stepper');
        if (qty && !has) {
          act.innerHTML = stepperHtml(id, qty);
        } else if (!qty && has) {
          act.innerHTML = stepperHtml(id, 0);
        } else if (has) {
          act.querySelector('.step-qty-input').value = qty;
        }
      });
    }

    function changeQty(id, delta) {
      const p = PMAP[id];
      if (!p) return;
      const next = (cart.lines[id] || 0) + delta;
      if (next <= 0) delete cart.lines[id];
      else if (next > 9999) { UI.toast('单个商品最多 9999 件', 'error'); return; }
      else {
        // 一张订单只能含同一类物料合同：加购时提示是否清空现有清单并切换类型
        const addingType = BIZ.domain.approvalTypeOfItem(p);
        let conflictType = '';
        Object.keys(cart.lines).forEach(function (otherId) {
          if (conflictType || otherId === id || !(cart.lines[otherId] > 0)) return;
          const op = PMAP[otherId];
          if (op && BIZ.domain.approvalTypeOfItem(op) !== addingType) {
            conflictType = BIZ.domain.approvalTypeOfItem(op);
          }
        });
        if (conflictType) {
          const existingLabel = BIZ.domain.APPROVAL_TYPE_LABEL[conflictType] || conflictType;
          const addingLabel = BIZ.domain.APPROVAL_TYPE_LABEL[addingType] || addingType;
          UI.confirm({
            title: '切换采购物料类型？',
            sub: '一张订单只能包含同一类物料。当前清单已有「' + existingLabel + '」，是否清空现有清单并加入「' + addingLabel + '」？',
            okText: '清空并加入'
          }).then(function (ok) {
            if (!ok) return;
            cart.lines = {};
            cart.lines[id] = next;
            persist();
            renderList();
          });
          return;
        }
        cart.lines[id] = next;
      }
      persist();
      const counter = root.querySelector('#cat-count');
      if (counter) { /* 数量变化不影响条目数 */ }
    }

    // 直接填数字：复用 changeQty 的物料类型冲突、9999 上限与持久化逻辑。
    // 填 0 / 清空表示移除该商品；冲突弹窗取消时把输入框恢复为清单真实值。
    function applyQtyInput(el, onApplied) {
      const id = el.dataset.setqty || el.dataset.sheetQty;
      if (!id || !PMAP[id]) return;
      const cur = cart.lines[id] || 0;
      const raw = String(el.value === undefined ? '' : el.value).trim();
      const next = Number(raw);
      if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(next) || next > 9999) {
        UI.toast('数量需为 1 至 9999 的整数', 'error', 2400);
        el.value = cur || '';
        return;
      }
      if (next === cur) { el.value = cur; return; }
      changeQty(id, next - cur);
      renderCart();
      if (onApplied) onApplied();
    }

    function openCart() {
      if (!totals().qty) return;

      function bodyHtml() {
        const ls = lines();
        const t = totals();
        return '<div class="note-box mb12">' + (isDept ? '部门采购' : '收货门店') + '：<b>' + UI.esc(storeName) + '</b> · 共 ' + t.count + ' 种 ' + t.qty + ' 件</div>' +
          '<div class="ship-lines">' + ls.map(function (x) {
            return '<div class="ship-line"><span class="nm">' + UI.esc(x.product.name) +
              '<small>¥' + UI.money2(x.product.price) + ' / ' + UI.esc(x.product.unit || '件') + '</small></span>' +
              '<button class="step-btn" data-sheet-minus="' + UI.esc(x.id) + '">' + UI.icon('minus') + '</button>' +
              '<input class="step-qty-input" type="number" inputmode="numeric" min="1" max="9999" step="1" data-sheet-qty="' + UI.esc(x.id) + '" value="' + x.qty + '" aria-label="数量，可直接填写">' +
              '<button class="step-btn" data-sheet-plus="' + UI.esc(x.id) + '">' + UI.icon('plus') + '</button></div>';
          }).join('') + '</div>';
      }

      const s = UI.sheet({
        title: '采购清单',
        sub: '合计 ¥' + UI.money2(totals().amount),
        body: bodyHtml(),
        actions: [
          { label: '清空清单', cls: 'danger', onClick: function () {
              cart.lines = {};
              persist();
              return true;
            } },
          { label: '去结算', cls: 'primary', onClick: function () { App.go('/checkout'); } }
        ],
        mount: function (bodyEl) {
          bodyEl.addEventListener('click', function (e) {
            const plus = e.target.closest('[data-sheet-plus]');
            const minus = e.target.closest('[data-sheet-minus]');
            if (!plus && !minus) return;
            const id = plus ? plus.dataset.sheetPlus : minus.dataset.sheetMinus;
            changeQty(id, plus ? 1 : -1);
            if (!totals().qty) { s.close(); return; }
            bodyEl.innerHTML = bodyHtml();
            s.setSub('合计 ¥' + UI.money2(totals().amount));
          });
          // 数量可直接填写，回车或失焦后刷新清单与合计
          bodyEl.addEventListener('change', function (e) {
            const el = e.target.closest('[data-sheet-qty]');
            if (!el) return;
            applyQtyInput(el, function () {
              if (!totals().qty) { s.close(); return; }
              bodyEl.innerHTML = bodyHtml();
              s.setSub('合计 ¥' + UI.money2(totals().amount));
            });
          });
        }
      });
    }

    // 人数档位只改变当前展示的 SKU，不擅自改动已经加入购物车的其他档位。
    root.addEventListener('change', function (e) {
      const picker = e.target.closest('[data-activity-tier]');
      if (!picker) return;
      const selected = PMAP[picker.value];
      if (!selected || selected.serviceType !== 'activity' || selected.projectCode !== picker.dataset.activityTier) return;
      view.variants[picker.dataset.activityTier] = selected.id;
      renderList();
      renderCart();
    });

    // --- 交互 ---
    root.addEventListener('click', function (e) {
      const cat = e.target.closest('[data-cat]');
      if (cat) {
        const key = cat.dataset.cat;
        if (view.cat === key) {
          view.open = !view.open;
        } else {
          view.cat = key;
          view.open = true;
        }
        view.sub = '';
        view.keyword = '';
        view.shown = 40;
        const q = root.querySelector('#q');
        if (q) { q.value = ''; root.querySelector('#search').classList.remove('has'); }
        renderRail(); renderList();
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }

      const fold = e.target.closest('[data-fold]');
      if (fold) {
        view.cat = fold.dataset.fold;
        view.open = false;
        view.sub = '';
        view.shown = 40;
        renderRail(); renderList();
        return;
      }

      const sub = e.target.closest('[data-sub]');
      if (sub) {
        view.sub = sub.dataset.sub === view.sub ? '' : sub.dataset.sub;
        view.keyword = '';
        view.shown = 40;
        renderRail(); renderList();
        return;
      }

      const detail = e.target.closest('[data-service-detail]');
      if (detail) {
        const p = PMAP[detail.dataset.serviceDetail];
        if (!p) return;
        UI.sheet({
          title: p.name,
          sub: p.spec + ' · ¥' + UI.money2(p.price) + '/' + p.unit,
          body: '<div class="note-box mb12">预算指导价，非中标或合同成交价；活动整包与配套项目须避免重复计费。</div>' +
            '<div class="small" style="white-space:pre-wrap;line-height:1.75">' + UI.esc(p.deliveryRequirement || '具体实施内容以采购合同约定为准') + '</div>' +
            (p.note ? '<div class="note-box mt12">' + UI.esc(p.note) + '</div>' : ''),
          actions: [{label:'关闭',cls:'primary'}]
        });
        return;
      }

      const plus = e.target.closest('[data-plus]');
      if (plus) {
        changeQty(plus.dataset.plus, 1);
        return;
      }

      const addStep = e.target.closest('[data-add-step]');
      if (addStep) {
        changeQty(addStep.dataset.addStep, Number(addStep.dataset.step || 10));
        return;
      }

      const minus = e.target.closest('[data-minus]');
      if (minus) {
        changeQty(minus.dataset.minus, -1);
      }
    });

    // 商品列表里的数量输入框：直接填数字，回车或失焦后生效
    root.addEventListener('change', function (e) {
      const el = e.target.closest('[data-setqty]');
      if (el) applyQtyInput(el);
    });

    const input = root.querySelector('#q');
    const search = root.querySelector('#search');
    input.addEventListener('input', UI.debounce(function () {
      view.keyword = input.value;
      view.shown = 40;
      search.classList.toggle('has', !!input.value);
      renderRail();
      renderList();
    }, 180));

    root.querySelector('#q-clear').onclick = function () {
      input.value = '';
      view.keyword = '';
      search.classList.remove('has');
      renderRail(); renderList();
      input.focus();
    };

    function goCheckout() {
      if (!totals().qty) { UI.toast('请先选择商品', 'error'); return; }
      const types = {};
      Object.keys(cart.lines).forEach(function (id) {
        if (!(cart.lines[id] > 0)) return;
        const p = PMAP[id];
        if (p) types[BIZ.domain.approvalTypeOfItem(p)] = 1;
      });
      if (Object.keys(types).length > 1) {
        UI.toast('购物车混用了不同物料合同，请先只保留同一类物料再结算', 'error', 3000);
        return;
      }
      App.go('/checkout');
    }

    root.querySelector('#cart-open').onclick = openCart;
    root.querySelector('#cart-go').onclick = goCheckout;
    const sideGo = root.querySelector('#side-cart-go');
    if (sideGo) sideGo.onclick = goCheckout;
    const sideClear = root.querySelector('#side-cart-clear');
    if (sideClear) sideClear.onclick = function () {
      cart.lines = {};
      persist();
      if (onlySelected) renderList();
    };

    renderCtx();
    renderRail();
    renderList();
    renderCart();
  };
})(window.Views);
