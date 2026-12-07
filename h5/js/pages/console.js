/* 中台操作台（仅运营管理部）：物资增删改与上下架、供应商合同总额上限、门店审批规则配置 */
(function (Views) {
  Views.console = function (root, r, ctx) {
    const domain = BIZ.domain;
    const perm = BIZ.perm;
    const BUDGET = BIZ.budget;
    const me = ctx.me;

    if (!perm.can(me, 'catalog.manage')) {
      root.innerHTML = UI.empty('🔒', '仅运营管理部（中台）可进入操作台', '物资维护、合同上限与审批规则仅对运营管理部开放');
      return;
    }

    let state = ctx.state;
    const sync = function () { state = Store.loadState(); };

    // 账号权限维护仅系统管理员（刘鹏）可见；服务端另有强校验，前端仅做入口隐藏
    const isAdmin = me && me.id === 'LiuPeng';
    const TABS_ALL = ['catalog', 'contracts', 'rules', 'addresses'].concat(isAdmin ? ['accounts'] : []);
    let tab = TABS_ALL.indexOf(r.query.tab) >= 0 ? r.query.tab : 'catalog';
    let filter = 'all';
    let keyword = '';
    let shown = 30;
    let adminList = null;
    let adminLoading = false;
    let adminFilter = 'all';

    function render() {
      sync();
      const tabsHtml =
        '<div class="tab-seg" id="con-tabs">' +
          '<button data-tab="catalog"' + (tab === 'catalog' ? ' class="on"' : '') + '>物资目录管理</button>' +
          '<button data-tab="contracts"' + (tab === 'contracts' ? ' class="on"' : '') + '>供应商合同上限</button>' +
          '<button data-tab="rules"' + (tab === 'rules' ? ' class="on"' : '') + '>审批规则配置</button>' +
          '<button data-tab="addresses"' + (tab === 'addresses' ? ' class="on"' : '') + '>收货地址维护</button>' +
          (isAdmin ? '<button data-tab="accounts"' + (tab === 'accounts' ? ' class="on"' : '') + '>账号权限维护</button>' : '') +
        '</div>';

      let bodyHtml = '';
      if (tab === 'catalog') bodyHtml = renderCatalog();
      else if (tab === 'contracts') bodyHtml = renderContracts();
      else if (tab === 'addresses') bodyHtml = renderAddresses();
      else if (tab === 'accounts') bodyHtml = renderAccounts();
      else bodyHtml = renderRules();

      root.innerHTML = tabsHtml + bodyHtml;

      if (tab === 'addresses') {
        const tplBtn = root.querySelector('#addr-tpl');
        const csvEl = root.querySelector('#addr-csv');
        const msgEl = root.querySelector('#addr-msg');
        const impBtn = root.querySelector('#addr-import');
        if (tplBtn && csvEl) tplBtn.onclick = function () {
          csvEl.value = '收货人,联系电话,收货地址,归属门店,标签\n张店长,13800138000,XX店收货区,安居瑞龙苑店,门店\n李店长,13900139000,YY店前台,萃云阁店,门店';
        };
        if (impBtn && csvEl) impBtn.onclick = function () {
          const rows = parseCsv(csvEl.value);
          if (!rows.length) { if (msgEl) msgEl.textContent = '请先粘贴数据'; return; }
          // 去掉表头（含"收货人/姓名/name"字样）
          if (/收货人|姓名|name/i.test(rows[0][0] || '')) rows.shift();
          const records = rows.map(function (c) {
            return { name: (c[0] || '').trim(), phone: (c[1] || '').trim(), address: (c[2] || '').trim(), store: (c[3] || '').trim(), label: (c[4] || '').trim() };
          });
          if (!window.Remote || !Remote.importAddresses) {
            if (msgEl) msgEl.textContent = '演示模式不支持批量导入';
            return;
          }
          impBtn.disabled = true;
          if (msgEl) msgEl.textContent = '导入中...';
          Remote.importAddresses(records).then(function (res) {
            if (msgEl) msgEl.textContent = '完成：新增 ' + res.imported + ' 条，跳过重复 ' + res.skipped + ' 条';
            csvEl.value = '';
          }).catch(function (e) {
            if (msgEl) msgEl.textContent = '导入失败：' + e.message;
          }).then(function () { impBtn.disabled = false; });
        };
      }

      if (tab === 'catalog') {
        const qEl = root.querySelector('#con-q');
        const boxEl = root.querySelector('#con-search');
        if (qEl) {
          qEl.value = keyword;
          if (keyword && boxEl) boxEl.classList.add('has');
          qEl.addEventListener('input', UI.debounce(function () {
            keyword = qEl.value;
            shown = 30;
            renderCatalogListOnly();
          }, 180));
        }
      }
    }

    function catalogStats() {
      const all = domain.catalogOf(state, { includeDeleted: true });
      const live = all.filter(function (p) { return !p.deleted; });
      const active = live.filter(function (p) { return p.enabled !== false; });
      const off = live.filter(function (p) { return p.enabled === false; });
      const centralOnly = live.filter(function (p) { return p.purchaseScope === 'central'; });
      const deleted = all.filter(function (p) { return !!p.deleted; });
      const custom = live.filter(function (p) { return p.isCustom || p.isModified; });
      return { all: all, live: live, active: active, off: off, centralOnly: centralOnly, deleted: deleted, custom: custom };
    }

    function filterCatalog(stInfo) {
      let base;
      if (filter === 'deleted') base = stInfo.deleted;
      else if (filter === 'off') base = stInfo.off;
      else if (filter === 'central') base = stInfo.centralOnly;
      else if (filter === 'all') base = stInfo.live;
      else base = stInfo.live.filter(function (p) { return p.category === filter; });

      const kw = keyword.trim().toLowerCase();
      if (kw) {
        base = base.filter(function (p) {
          const hay = (p.id + ' ' + p.name + ' ' + (p.spec || '') + ' ' + (p.supplier || '')).toLowerCase();
          return hay.indexOf(kw) >= 0;
        });
      }
      return base;
    }

    function catalogItemHtml(p) {
      const bKey = UI.budgetKeyOf(p);
      const isCentralOnly = p.purchaseScope === 'central';
      const statusPill = p.deleted
        ? '<span class="pill bad">已删除</span>'
        : (p.enabled === false ? '<span class="pill warn">已下架</span>' : '<span class="pill good">在售</span>');
      const scopePill = !p.deleted
        ? (isCentralOnly ? '<span class="pill violet">仅中台采</span>' : '<span class="pill line">全员可采</span>')
        : '';
      const sourcePill = p.isCustom
        ? '<span class="pill info">新增</span>'
        : (p.isModified ? '<span class="pill dark">已修改</span>' : '');

      return '<div class="card card-pad con-item">' +
        '<div class="con-head">' +
          '<div class="prod-ico tone-' + bKey + '" style="width:36px;height:36px">' + UI.catIcon(bKey) + '</div>' +
          '<div class="grow" style="min-width:0">' +
            '<div class="row" style="gap:6px;flex-wrap:wrap">' +
              '<span class="strong">' + UI.esc(p.name) + '</span>' +
              '<span class="tiny muted mono">' + UI.esc(p.id) + '</span>' +
            '</div>' +
            '<div class="tiny muted mt4">' + UI.esc(p.category) + '</div>' +
          '</div>' +
          '<div class="con-tags">' + statusPill + scopePill + sourcePill + '</div>' +
        '</div>' +
        (p.spec ? '<div class="tiny muted mt8">规格：' + UI.esc(p.spec) + '</div>' : '') +
        '<div class="tiny muted mt4">供应商：' + UI.esc(p.supplier || '未指定') +
          (p.note ? ' · ' + UI.esc(p.note) : '') + '</div>' +
        '<div class="con-foot">' +
          '<div><span class="money" style="font-size:16px">¥' + UI.money2(p.price) + '</span>' +
            '<span class="tiny muted"> / ' + UI.esc(p.unit || '个') + '</span></div>' +
          '<div class="row" style="gap:6px;flex-wrap:wrap">' +
            (p.deleted
              ? '<button class="btn soft xs" data-cat-restore="' + UI.esc(p.id) + '">恢复上架</button>'
              : '<button class="btn ' + (isCentralOnly ? 'soft' : 'ghost') + ' xs" data-cat-scope="' + UI.esc(p.id) + '">' +
                  (isCentralOnly ? '开放全员采' : '设为仅中台采') + '</button>' +
                '<button class="btn ghost xs" data-cat-edit="' + UI.esc(p.id) + '">编辑</button>' +
                '<button class="btn ' + (p.enabled === false ? 'soft' : 'ghost') + ' xs" data-cat-toggle="' + UI.esc(p.id) + '">' +
                  (p.enabled === false ? '上架' : '下架') + '</button>' +
                '<button class="btn danger xs" data-cat-del="' + UI.esc(p.id) + '">删除</button>') +
          '</div>' +
        '</div>' +
      '</div>';
    }

    function renderCatalogListOnly() {
      const stInfo = catalogStats();
      const list = filterCatalog(stInfo);
      const slice = list.slice(0, shown);
      const host = root.querySelector('#con-list');
      const moreHost = root.querySelector('#con-more');
      const boxEl = root.querySelector('#con-search');
      if (boxEl) boxEl.classList.toggle('has', !!keyword);
      if (!host) return;
      host.innerHTML = slice.length
        ? slice.map(catalogItemHtml).join('')
        : UI.empty('📦', '没有匹配的物资', '可修改关键词或点右上角「＋ 新增物资」');
      if (moreHost) {
        moreHost.innerHTML = list.length > shown
          ? '<button class="more" id="con-btn-more">加载更多（还有 ' + (list.length - shown) + ' 项）</button>'
          : (list.length ? '<div class="tiny muted" style="text-align:center;padding:8px 0">共 ' + list.length + ' 项物资</div>' : '');
      }
    }

    function renderCatalog() {
      const stInfo = catalogStats();
      const list = filterCatalog(stInfo);
      const slice = list.slice(0, shown);

      const catChips = BIZ.catalog.CATEGORY_ORDER.map(function (cat) {
        const cnt = stInfo.live.filter(function (p) { return p.category === cat; }).length;
        return '<button class="chip' + (filter === cat ? ' on' : '') + '" data-cat-filter="' + UI.esc(cat) + '">' +
          UI.esc(cat) + '<span class="n">' + cnt + '</span></button>';
      }).join('');

      return '<div class="stat-grid">' +
          '<div class="stat"><div class="k">当前在售</div><div class="v num">' + stInfo.active.length + '</div><div class="d">共 ' + stInfo.live.length + ' 项（含下架）</div></div>' +
          '<div class="stat"><div class="k">仅中台采</div><div class="v num">' + stInfo.centralOnly.length + '</div><div class="d">门店与部门不可自采</div></div>' +
          '<div class="stat"><div class="k">已下架</div><div class="v num">' + stInfo.off.length + '</div><div class="d">暂不可新下单</div></div>' +
          '<div class="stat"><div class="k">中台维护</div><div class="v num">' + stInfo.custom.length + '</div><div class="d">已新增/修改</div></div>' +
        '</div>' +

        '<div class="between wrap mt12" style="gap:8px">' +
          '<div class="search grow" id="con-search" style="margin-top:0;min-width:200px">' + UI.icon('search') +
            '<input id="con-q" type="search" placeholder="搜索物资名称 / 编号 / 规格 / 供应商" autocomplete="off">' +
            '<button class="clear" id="con-q-clear" type="button">' + UI.icon('close', 'sm') + '</button>' +
          '</div>' +
          '<div class="row" style="gap:6px">' +
            '<button class="btn ghost sm" id="con-export">导出目录</button>' +
            '<button class="btn primary sm" id="con-add">＋ 新增物资</button>' +
          '</div>' +
        '</div>' +

        '<div class="chips mt8">' +
          '<button class="chip' + (filter === 'all' ? ' on' : '') + '" data-cat-filter="all">全部<span class="n">' + stInfo.live.length + '</span></button>' +
          catChips +
          '<button class="chip' + (filter === 'central' ? ' on' : '') + '" data-cat-filter="central">仅中台采<span class="n">' + stInfo.centralOnly.length + '</span></button>' +
          '<button class="chip' + (filter === 'off' ? ' on' : '') + '" data-cat-filter="off">已下架<span class="n">' + stInfo.off.length + '</span></button>' +
          '<button class="chip' + (filter === 'deleted' ? ' on' : '') + '" data-cat-filter="deleted">已删除<span class="n">' + stInfo.deleted.length + '</span></button>' +
        '</div>' +

        '<div class="con-list" id="con-list">' +
          (slice.length
            ? slice.map(catalogItemHtml).join('')
            : UI.empty('📦', '没有匹配的物资', '可修改关键词或点「＋ 新增物资」')) +
        '</div>' +
        '<div id="con-more">' +
          (list.length > shown
            ? '<button class="more" id="con-btn-more">加载更多（还有 ' + (list.length - shown) + ' 项）</button>'
            : (list.length ? '<div class="tiny muted" style="text-align:center;padding:8px 0">共 ' + list.length + ' 项物资</div>' : '')) +
        '</div>' +
        '<div class="note-box mt12">说明：中台新增、编辑、下架或删除物资后，采购下单页实时生效；已被在途订单引用的物资不可直接删除，请先「下架」避免影响履约与对账。</div>';
    }

    function openItemModal(existing) {
      const isEdit = !!existing;
      const sups = domain.suppliersOf(state);
      const curSup = existing ? (existing.supplier || '') : (sups[0] || '');
      const hasSup = sups.indexOf(curSup) >= 0;
      let curScope = existing && existing.purchaseScope === 'central' ? 'central' : 'all';

      const body =
        '<div class="field-row">' +
          '<div class="field"><div class="label">物资编号' + (isEdit ? '' : '（选填）') + '</div>' +
            '<input class="input mono" id="m-id" maxlength="24" value="' + UI.esc(existing ? existing.id : '') + '"' +
              (isEdit ? ' readonly style="background:#f5f8fc;color:var(--muted)"' : ' placeholder="留空自动生成 WZ-xxx"') + '></div>' +
          '<div class="field"><div class="label">计量单位<span class="req">*</span></div>' +
            '<input class="input" id="m-unit" maxlength="16" value="' + UI.esc(existing ? (existing.unit || '个') : '个') + '" placeholder="个 / 箱 / 张"></div>' +
        '</div>' +
        '<div class="field"><div class="label">物资名称<span class="req">*</span></div>' +
          '<input class="input" id="m-name" maxlength="60" value="' + UI.esc(existing ? existing.name : '') + '" placeholder="例如：A4 打印纸 80g"></div>' +
        '<div class="field-row">' +
          '<div class="field"><div class="label">所属大类（决定合同与预算项）<span class="req">*</span></div>' +
            '<select class="select" id="m-cat">' +
              BIZ.catalog.CATEGORY_ORDER.map(function (c) {
                const meta = BIZ.catalog.CATEGORY_META[c] || {};
                return '<option value="' + UI.esc(c) + '"' + (existing && existing.category === c ? ' selected' : '') + '>' +
                  UI.esc(c) + (meta.budgetName ? '（' + UI.esc(meta.budgetName) + '）' : '') + '</option>';
              }).join('') +
            '</select></div>' +
          '<div class="field"><div class="label">单价（元）<span class="req">*</span></div>' +
            '<input class="input" id="m-price" type="number" min="0.01" step="0.01" value="' + (existing ? existing.price : '') + '" placeholder="0.00"></div>' +
        '</div>' +
        '<div class="field"><div class="label">采购权限范围<span class="req">*</span></div>' +
          '<div class="radio-cards" id="m-scope-cards">' +
            '<label class="radio-card' + (curScope === 'all' ? ' on' : '') + '" data-scope="all">' +
              '<span class="rd"></span><span class="grow"><span>门店与部门均可自行下单（默认）</span>' +
              '<span class="d">门店店长、各职能部门及运营管理部均可选购</span></span></label>' +
            '<label class="radio-card' + (curScope === 'central' ? ' on' : '') + '" data-scope="central">' +
              '<span class="rd"></span><span class="grow"><span>仅运营管理部（中台）集中采购</span>' +
              '<span class="d">隐藏对门店与普通职能部门的下单入口，仅中台自采可用</span></span></label>' +
          '</div>' +
        '</div>' +
        '<div class="field"><div class="label">对应费用科目（默认跟随大类）</div>' +
          '<select class="select" id="m-budget">' +
            '<option value="">按大类自动归属（推荐）</option>' +
            BUDGET.ITEMS.map(function (it) {
              return '<option value="' + UI.esc(it.key) + '"' + (existing && existing.budgetItem === it.key ? ' selected' : '') + '>' + UI.esc(it.name) + ' · ' + UI.esc(it.desc) + '</option>';
            }).join('') +
          '</select></div>' +
        '<div class="field"><div class="label">规格型号</div>' +
          '<input class="input" id="m-spec" maxlength="120" value="' + UI.esc(existing ? (existing.spec || '') : '') + '" placeholder="材质 / 尺寸 / 包装规格"></div>' +
        '<div class="field"><div class="label">供应商<span class="req">*</span></div>' +
          '<select class="select" id="m-sup">' +
            sups.map(function (s) {
              return '<option value="' + UI.esc(s) + '"' + (hasSup && curSup === s ? ' selected' : '') + '>' + UI.esc(s) + '</option>';
            }).join('') +
            '<option value="__custom__"' + (!hasSup && curSup ? ' selected' : '') + '>＋ 自定义新供应商</option>' +
          '</select>' +
          '<input class="input mt8" id="m-sup-custom" maxlength="60" value="' + UI.esc(!hasSup ? curSup : '') + '" placeholder="输入新供应商全称" style="display:' + (!hasSup && curSup ? 'block' : 'none') + '">' +
        '</div>' +
        '<div class="field"><div class="label">备注说明</div>' +
          '<input class="input" id="m-note" maxlength="200" value="' + UI.esc(existing ? (existing.note || '') : '') + '" placeholder="适用场景、最小起订或安装说明"></div>' +
        '<label class="check"><input type="checkbox" id="m-enabled"' + (!existing || existing.enabled !== false ? ' checked' : '') + '><span>立即上架（允许对应权限角色下单）</span></label>';

      UI.sheet({
        title: isEdit ? ('编辑物资 · ' + existing.id) : '新增物资',
        sub: isEdit ? '修改后将立即同步至采购下单页，已下单历史单据保留原快照。' : '新增后符合权限的采购人员即可在目录中搜索并下单。',
        body: body,
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: isEdit ? '保存修改' : '确认新增', cls: 'primary', onClick: function (_close, bodyEl) {
              const supSel = bodyEl.querySelector('#m-sup').value;
              const supplier = supSel === '__custom__' ? bodyEl.querySelector('#m-sup-custom').value.trim() : supSel;
              try {
                App.mutate(function (st, ses) {
                  return domain.saveCatalogItem(st, ses, {
                    isEdit: isEdit,
                    id: bodyEl.querySelector('#m-id').value.trim(),
                    name: bodyEl.querySelector('#m-name').value.trim(),
                    category: bodyEl.querySelector('#m-cat').value,
                    purchaseScope: curScope,
                    budgetItem: bodyEl.querySelector('#m-budget').value,
                    unit: bodyEl.querySelector('#m-unit').value.trim(),
                    price: Number(bodyEl.querySelector('#m-price').value),
                    spec: bodyEl.querySelector('#m-spec').value.trim(),
                    supplier: supplier,
                    note: bodyEl.querySelector('#m-note').value.trim(),
                    enabled: bodyEl.querySelector('#m-enabled').checked
                  });
                });
                UI.toast(isEdit ? '物资信息已更新' : '已新增物资', 'good');
                render();
              } catch (err) {
                UI.toast(err.message, 'error', 2800);
                return false;
              }
            } }
        ],
        mount: function (bodyEl) {
          const scopeWrap = bodyEl.querySelector('#m-scope-cards');
          if (scopeWrap) {
            scopeWrap.addEventListener('click', function (ev) {
              const cardEl = ev.target.closest('[data-scope]');
              if (!cardEl) return;
              curScope = cardEl.dataset.scope;
              scopeWrap.querySelectorAll('[data-scope]').forEach(function (x) {
                x.classList.toggle('on', x.dataset.scope === curScope);
              });
            });
          }
          const catSel = bodyEl.querySelector('#m-cat');
          const supSel = bodyEl.querySelector('#m-sup');
          const customInp = bodyEl.querySelector('#m-sup-custom');
          if (!isEdit && catSel) {
            catSel.addEventListener('change', function () {
              const wantedSup = catSel.value === '印刷品物料' ? '广告印刷供应商（待确认）' : '运营物资供应商（演示）';
              if (sups.indexOf(wantedSup) >= 0) {
                supSel.value = wantedSup;
                customInp.style.display = 'none';
              }
            });
          }
          supSel.addEventListener('change', function () {
            customInp.style.display = supSel.value === '__custom__' ? 'block' : 'none';
            if (supSel.value === '__custom__') customInp.focus();
          });
        }
      });
    }

    function openExportModal() {
      const custom = state.catalogCustom || { added: [], updated: {}, deleted: {} };
      const activeList = domain.catalogOf(state, { activeOnly: true });
      const customText = JSON.stringify(custom, null, 2);
      const fullText = JSON.stringify(activeList, null, 2);

      UI.sheet({
        title: '导出物资目录',
        sub: '演示态改动保存在本机浏览器中；上线前可复制 JSON 导入后端数据库或同步到 miniprogram/data/catalog.js。',
        body:
          '<div class="kv"><span class="k">在售物资</span><span class="v num">' + activeList.length + ' 项</span></div>' +
          '<div class="kv"><span class="k">中台改动</span><span class="v num">新增 ' + (custom.added || []).length + ' · 修改 ' + Object.keys(custom.updated || {}).length + ' · 删除 ' + Object.keys(custom.deleted || {}).length + '</span></div>' +
          '<div class="label mt8">中台增量改动预览</div>' +
          '<pre class="json-box">' + UI.esc(customText) + '</pre>',
        actions: [
          { label: '关闭', cls: 'ghost' },
          { label: '复制改动', cls: 'soft', onClick: function () { UI.copy(customText); return false; } },
          { label: '复制全量', cls: 'primary', onClick: function () { UI.copy(fullText); return false; } }
        ]
      });
    }

    function renderContracts() {
      const list = domain.contractSummary(state);
      return '<div class="note-box mb12">职能部门采购不设部门预算，但所有有效订单累计金额不得超过对应供应商框架合同总额（已双方确认结算的单据按结算金额入账）。</div>' +
        '<div class="between mb12"><div class="section-title">供应商框架合同（' + list.length + ' 份）</div>' +
          '<button class="btn primary sm" id="con-add-contract">＋ 新增合同</button></div>' +
        list.map(function (c) {
          const tone = c.usedPct >= 90 ? 'bad' : c.usedPct >= 70 ? 'warn' : '';
          return '<div class="card card-pad" style="margin-bottom:10px">' +
            '<div class="between"><span class="strong">' + UI.esc(c.name) + '</span>' +
              '<span class="pill line mono">' + UI.esc(c.id) + '</span></div>' +
            '<div class="tiny muted mt4">供应商：' + UI.esc(c.supplier) +
              (c.start || c.end ? ' · 有效期 ' + UI.esc(c.start || '不限') + ' ~ ' + UI.esc(c.end || '不限') : '') + '</div>' +
            '<div class="bar mt8"><i class="' + tone + '" style="width:' + c.usedPct + '%"></i></div>' +
            '<div class="between mt8 tiny muted">' +
              '<span>已占用 ¥' + UI.money(c.used) + '（门店 ¥' + UI.money(c.storeUsed) + ' + 部门 ¥' + UI.money(c.deptUsed) + '）</span>' +
              '<span>' + c.usedPct + '%</span>' +
            '</div>' +
            '<div class="between mt8" style="padding-top:8px;border-top:1px dashed var(--line-2)">' +
              '<div class="tiny">合同总额 <b class="money">¥' + UI.money(c.total) + '</b> · 剩余 <b class="money ' + (c.remaining <= 0 ? 'red' : 'green') + '">¥' + UI.money(c.remaining) + '</b></div>' +
              '<button class="btn ghost xs" data-contract-edit="' + UI.esc(c.id) + '">调整合同</button>' +
            '</div>' +
          '</div>';
        }).join('');
    }

    function openContractModal(existing) {
      const sups = domain.suppliersOf(state);
      const curSup = existing ? existing.supplier : (sups[0] || '');
      const hasSup = sups.indexOf(curSup) >= 0;

      const body =
        '<div class="field"><div class="label">供应商<span class="req">*</span></div>' +
          '<select class="select" id="ct-sup"' + (existing ? ' disabled' : '') + '>' +
            sups.map(function (s) {
              return '<option value="' + UI.esc(s) + '"' + (hasSup && curSup === s ? ' selected' : '') + '>' + UI.esc(s) + '</option>';
            }).join('') +
            '<option value="__custom__"' + (!hasSup && curSup ? ' selected' : '') + '>＋ 自定义新供应商</option>' +
          '</select>' +
          '<input class="input mt8" id="ct-sup-custom" maxlength="60" value="' + UI.esc(!hasSup ? curSup : '') + '" placeholder="输入新供应商名称" style="display:' + (!hasSup && curSup ? 'block' : 'none') + '">' +
        '</div>' +
        '<div class="field-row">' +
          '<div class="field"><div class="label">合同编号</div>' +
            '<input class="input mono" id="ct-id" maxlength="30" value="' + UI.esc(existing ? existing.id : '') + '" placeholder="留空自动生成"></div>' +
          '<div class="field"><div class="label">合同总额（元）<span class="req">*</span></div>' +
            '<input class="input" id="ct-total" type="number" min="0.01" step="0.01" value="' + (existing ? existing.total : '') + '" placeholder="例如：300000"></div>' +
        '</div>' +
        '<div class="field"><div class="label">合同名称</div>' +
          '<input class="input" id="ct-name" maxlength="60" value="' + UI.esc(existing ? existing.name : '') + '" placeholder="例如：2026 年度框架采购合同"></div>' +
        '<div class="field-row">' +
          '<div class="field"><div class="label">生效日期</div>' +
            '<input class="input" id="ct-start" type="date" value="' + UI.esc(existing ? existing.start : '') + '"></div>' +
          '<div class="field"><div class="label">到期日期</div>' +
            '<input class="input" id="ct-end" type="date" value="' + UI.esc(existing ? existing.end : '') + '"></div>' +
        '</div>' +
        '<div class="field"><div class="label">备注</div>' +
          '<input class="input" id="ct-note" maxlength="120" value="' + UI.esc(existing ? existing.note : '') + '" placeholder="选填"></div>';

      UI.sheet({
        title: existing ? ('调整合同 · ' + existing.supplier) : '新增供应商合同',
        sub: '职能部门下单时将实时校验累计占用是否超过该合同总额。',
        body: body,
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '保存合同', cls: 'primary', onClick: function (_close, bodyEl) {
              const supSel = bodyEl.querySelector('#ct-sup').value;
              const supplier = existing ? existing.supplier : (supSel === '__custom__' ? bodyEl.querySelector('#ct-sup-custom').value.trim() : supSel);
              try {
                App.mutate(function (st, ses) {
                  return domain.saveContract(st, ses, {
                    id: bodyEl.querySelector('#ct-id').value.trim(),
                    supplier: supplier,
                    name: bodyEl.querySelector('#ct-name').value.trim(),
                    total: Number(bodyEl.querySelector('#ct-total').value),
                    start: bodyEl.querySelector('#ct-start').value,
                    end: bodyEl.querySelector('#ct-end').value,
                    note: bodyEl.querySelector('#ct-note').value.trim()
                  });
                });
                UI.toast('合同上限已保存', 'good');
                render();
              } catch (err) {
                UI.toast(err.message, 'error', 2800);
                return false;
              }
            } }
        ],
        mount: function (bodyEl) {
          const supSel = bodyEl.querySelector('#ct-sup');
          const customInp = bodyEl.querySelector('#ct-sup-custom');
          supSel.addEventListener('change', function () {
            customInp.style.display = supSel.value === '__custom__' ? 'block' : 'none';
          });
        }
      });
    }

    /* ---------------- 账号权限维护（仅系统管理员） ---------------- */
    function loadAdminList() {
      if (adminLoading || !global.Remote || !Remote.adminRequest) return;
      adminLoading = true;
      Remote.adminRequest('/api/admin/accounts').then(function (d) {
        adminList = d.accounts || [];
        adminLoading = false;
        render();
      }).catch(function (err) {
        adminLoading = false;
        UI.toast(err.message || '加载账号失败', 'error', 3200);
      });
    }

    function adminCall(body, okMsg) {
      if (!global.Remote || !Remote.adminRequest) return UI.toast('当前模式不支持账号维护', 'error');
      Remote.adminRequest('/api/admin/account', body).then(function (d) {
        UI.toast(d.message || okMsg || '已保存并即时生效', 'good');
        adminList = null;
        loadAdminList();
      }).catch(function (err) {
        UI.toast(err.message || '操作失败', 'error', 3200);
      });
    }

    function roleLabel(role) {
      return ({ central: '运营管理部', department: '职能部门', region: '战区负责人', store: '门店店长/运营官', supplier: '供应商' })[role] || role || '无授权';
    }

    function storeNamesAll() {
      // 门店全集：优先用状态里的预算配置门店，再并上各账号已有门店
      const set = {};
      const bc = state && state.budgetConfig && state.budgetConfig.rooms || {};
      Object.keys(bc).forEach(function (k) { set[k] = 1; });
      (adminList || []).forEach(function (a) { (a.stores || []).forEach(function (s) { set[s] = 1; }); });
      return Object.keys(set).sort(function (a, b) { return String(a).localeCompare(String(b), 'zh-CN'); });
    }

    function openStoresModal(a) {
      const all = storeNamesAll();
      const cur = a.stores || [];
      const body =
        '<div class="small muted mb8">勾选「' + UI.esc(a.name) + '」可以下单的门店。保存后立即生效，对方重新进入系统即可看到新范围。</div>' +
        '<div class="field"><div class="label">快速筛选</div>' +
          '<input class="input" id="a-filter" placeholder="输入门店名筛选"></div>' +
        '<label class="check mb8"><input type="checkbox" id="a-all"' + (cur.length === all.length && all.length ? ' checked' : '') + '><span>全选（本系统全部门店）</span></label>' +
        '<div id="a-store-list" style="max-height:320px;overflow:auto;border:1px solid var(--border);border-radius:8px;padding:8px">' +
          all.map(function (s) {
            return '<label class="check a-row" data-name="' + UI.esc(s) + '"><input type="checkbox" value="' + UI.esc(s) + '"' + (cur.indexOf(s) >= 0 ? ' checked' : '') + '><span>' + UI.esc(s) + '</span></label>';
          }).join('') +
        '</div>';
      UI.sheet({
        title: '设置可下单门店 · ' + a.name,
        sub: '只改门店范围，不动角色、密码和代管授权。',
        body: body,
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '保存', cls: 'primary', onClick: function (_close, bodyEl) {
              const picked = Array.prototype.slice.call(bodyEl.querySelectorAll('#a-store-list input:checked')).map(function (x) { return x.value; });
              adminCall({ op: 'stores', id: a.id, value: picked }, '已更新「' + a.name + '」的可下单门店');
            } }
        ],
        mount: function (bodyEl) {
          const allBox = bodyEl.querySelector('#a-all');
          const filterEl = bodyEl.querySelector('#a-filter');
          const rows = Array.prototype.slice.call(bodyEl.querySelectorAll('.a-row'));
          if (allBox) allBox.addEventListener('change', function () {
            rows.forEach(function (row) { const cb = row.querySelector('input'); if (cb) cb.checked = allBox.checked; });
          });
          if (filterEl) filterEl.addEventListener('input', function () {
            const kw = filterEl.value.trim();
            rows.forEach(function (row) { row.style.display = (!kw || row.dataset.name.indexOf(kw) >= 0) ? '' : 'none'; });
          });
        }
      });
    }

    function openWecomModal(a) {
      const body =
        '<div class="small muted mb8">绑定后该账号可用企微扫码登录。userid 可在企微管理后台「通讯录 → 成员 → 账号」查看。</div>' +
        '<div class="field"><div class="label">企微 userid</div>' +
          '<input class="input" id="a-uid" maxlength="64" value="' + UI.esc(a.wecom_userid || '') + '" placeholder="例如 LiHua"></div>' +
        '<div class="small muted">留空并保存可清空绑定（该账号将无法扫码登录，仍可用账号密码）。</div>';
      UI.sheet({
        title: '绑定企微 userid · ' + a.name,
        sub: '仅存 userid，不读取企微其他信息。',
        body: body,
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '保存', cls: 'primary', onClick: function (_close, bodyEl) {
              adminCall({ op: 'wecom', id: a.id, value: bodyEl.querySelector('#a-uid').value.trim() }, '已更新企微绑定');
            } }
        ]
      });
    }

    // CSV 解析：支持引号包裹、逗号转义、CRLF；首行表头自动跳过
    function parseCsv(text) {
      const rows = [];
      let row = [], cur = '', quoted = false;
      const s = String(text || '').replace(/^\uFEFF/, '');
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (quoted) {
          if (ch === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
          else cur += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ',') { row.push(cur); cur = ''; }
        else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
        else if (ch !== '\r') cur += ch;
      }
      if (cur || row.length) { row.push(cur); rows.push(row); }
      return rows.filter(function (r) { return r.some(function (c) { return String(c).trim(); }); });
    }

    function renderAddresses() {
      const storeOpts = (BIZ.catalog.STORE_ZONES && Object.keys(BIZ.catalog.STORE_ZONES)) || [];
      const template = '收货人,联系电话,收货地址,归属门店,标签\n张店长,13800138000,XX店收货区,安居瑞龙苑店,门店';
      return '<div class="card card-pad">' +
        '<div class="section-title mb8">共享收货点批量导入</div>' +
        '<div class="tiny muted" style="line-height:1.7">从 Excel 复制整块单元格粘贴到下框（或按 CSV 格式填写），一次最多 500 条。' +
          '列顺序：<b>收货人、联系电话、收货地址、归属门店、标签</b>；后两列可留空。' +
          '归属门店填了之后，门店下单选这家店时会自动带出该地址。重复的记录会自动跳过。</div>' +
        '<textarea class="textarea mt8" id="addr-csv" rows="7" placeholder="' + UI.esc(template) + '"></textarea>' +
        '<div class="row mt8" style="gap:8px;flex-wrap:wrap">' +
          '<button class="btn primary" type="button" id="addr-import">导入共享收货点</button>' +
          '<button class="btn ghost" type="button" id="addr-tpl">填入示例格式</button>' +
          '<span class="tiny muted" id="addr-msg"></span>' +
        '</div>' +
        '<div class="note-box mt12">只有运营管理部（中台）能导入共享收货点；导入后所有角色下单都可选。个人常用地址仍在结算页通讯录里自行维护。</div>' +
      '</div>';
    }

    function renderAccounts() {
      if (!adminList) {
        if (!adminLoading) setTimeout(loadAdminList, 0);
        return '<div class="card card-pad"><div class="small muted">正在加载账号清单…</div></div>';
      }
      const filters = [
        { k: 'all', t: '全部' }, { k: 'store', t: '店长/运营官' },
        { k: 'central', t: '运营管理部' }, { k: 'region', t: '战区' },
        { k: 'department', t: '职能部门' }, { k: 'off', t: '已停用' }
      ];
      const list = adminList.filter(function (a) {
        if (adminFilter === 'all') return true;
        if (adminFilter === 'off') return !a.active;
        return a.role === adminFilter;
      });
      return '<div class="card card-pad">' +
          '<div class="section-title mb8">账号权限维护</div>' +
          '<div class="small muted mb12">共 ' + adminList.length + ' 个账号。这里只能改门店范围、启停和企微绑定；建账号、改角色、重置密码请联系系统管理员。所有改动都会留痕。</div>' +
          '<div class="chips mb12">' + filters.map(function (f) {
            const n = f.k === 'all' ? adminList.length : (f.k === 'off' ? adminList.filter(function (a) { return !a.active; }).length : adminList.filter(function (a) { return a.role === f.k; }).length);
            return '<button class="chip' + (adminFilter === f.k ? ' on' : '') + '" data-af="' + f.k + '">' + f.t + ' ' + n + '</button>';
          }).join('') + '</div>' +
          '<div class="table-scroll"><table class="tbl"><thead><tr>' +
            '<th>姓名</th><th>角色</th><th>战区/部门</th><th>可下单门店</th><th>企微</th><th>状态</th><th>操作</th>' +
          '</tr></thead><tbody>' +
          (list.length ? list.map(function (a) {
            const canStores = a.role === 'store';
            return '<tr>' +
              '<td><b>' + UI.esc(a.name) + '</b><div class="tiny muted">' + UI.esc(a.username) + '</div></td>' +
              '<td>' + UI.esc(roleLabel(a.role)) + '</td>' +
              '<td>' + UI.esc(a.zone || a.department || (a.dept || '').split('/').pop() || '-') + '</td>' +
              '<td>' + (canStores ? (a.stores.length + ' 家') : '<span class="muted">—</span>') + '</td>' +
              '<td>' + (a.wecom_userid ? (a.userid_verified ? '已绑定' : '待核对') : '<span class="muted">未绑定</span>') + '</td>' +
              '<td>' + (a.active ? '<span class="pill good">启用</span>' : '<span class="pill gray">' + UI.esc(a.status || '停用') + '</span>') + '</td>' +
              '<td><div style="display:flex;gap:4px;flex-wrap:wrap">' +
                (canStores ? '<button class="btn xs" data-act="stores" data-id="' + UI.esc(a.id) + '">门店</button>' : '') +
                '<button class="btn xs" data-act="wecom" data-id="' + UI.esc(a.id) + '">企微</button>' +
                (a.id === 'LiuPeng' ? '<span class="tiny muted">管理员</span>' :
                  '<button class="btn xs ' + (a.active ? 'danger' : '') + '" data-act="active" data-id="' + UI.esc(a.id) + '" data-val="' + (a.active ? '0' : '1') + '">' + (a.active ? '停用' : '启用') + '</button>') +
              '</div></td>' +
            '</tr>';
          }).join('') : '<tr><td colspan="7"><div class="small muted" style="padding:20px;text-align:center">没有符合条件的账号</div></td></tr>') +
          '</tbody></table></div>' +
        '</div>';
    }

    function renderRules() {
      const ac = domain.approvalConfigOf(state);
      return '<div class="card card-pad">' +
          '<div class="section-title mb8">门店下单审批阈值</div>' +
          '<div class="small muted mb12">调整后对后续新提交的门店订单立即生效，审批去重（战区一步终审、中台核定一步完成）始终启用。</div>' +
          '<div class="field-row">' +
            '<div class="field"><div class="label">小额免金额审批上限（元）</div>' +
              '<input class="input" id="r-auto" type="number" min="0" step="1" value="' + ac.autoMax + '"></div>' +
            '<div class="field"><div class="label">战区一步终审上限（元）</div>' +
              '<input class="input" id="r-region" type="number" min="1" step="1" value="' + ac.regionMax + '"></div>' +
          '</div>' +
          '<div class="switch-row">' +
            '<div><div class="strong small">近 N 天同门店同科目累计防拆单</div>' +
              '<div class="tiny muted">防止门店连续拆成多笔小额单绕过上级审批</div></div>' +
            '<input type="checkbox" id="r-split-guard"' + (ac.splitGuard ? ' checked' : '') + ' style="width:18px;height:18px;accent-color:var(--brand-2)">' +
          '</div>' +
          '<div class="field mt8"><div class="label">防拆单累计统计窗口（天，1–31）</div>' +
            '<input class="input" id="r-split-days" type="number" min="1" max="31" step="1" value="' + ac.splitDays + '"></div>' +
          '<div class="switch-row">' +
            '<div><div class="strong small">小额预算内免战区审核直发供应商</div>' +
              '<div class="tiny muted">开启后，预算内且 ≤ 小额上限的订单提交即直发供应商（战区仅事后抽查，谨慎开启）</div></div>' +
            '<input type="checkbox" id="r-auto-skip"' + (ac.autoSkipReview ? ' checked' : '') + ' style="width:18px;height:18px;accent-color:var(--brand-2)">' +
          '</div>' +
          '<button class="btn primary block mt12" id="r-save">保存审批规则</button>' +
        '</div>' +

        '<div class="card card-pad mt12">' +
          '<div class="section-title mb8">中台常用运维</div>' +
          '<div class="btn-group">' +
            '<a class="btn ghost sm" href="#/budget">门店预算设置（房间数×系数）</a>' +
            '<a class="btn ghost sm" href="#/reports?tab=recon">统一对账与锁定</a>' +
          '</div>' +
        '</div>';
    }

    root.addEventListener('click', function (e) {
      const tabBtn = e.target.closest('#con-tabs [data-tab]');
      if (tabBtn) {
        tab = tabBtn.dataset.tab;
        shown = 30;
        render();
        return;
      }

      const afBtn = e.target.closest('[data-af]');
      if (afBtn) {
        adminFilter = afBtn.dataset.af;
        render();
        return;
      }

      const actBtn = e.target.closest('[data-act]');
      if (actBtn) {
        const acc = (adminList || []).filter(function (x) { return x.id === actBtn.dataset.id; })[0];
        if (!acc) return;
        if (actBtn.dataset.act === 'stores') { openStoresModal(acc); return; }
        if (actBtn.dataset.act === 'wecom') { openWecomModal(acc); return; }
        if (actBtn.dataset.act === 'active') {
          const on = actBtn.dataset.val === '1';
          UI.confirm({
            title: (on ? '启用' : '停用') + '账号「' + acc.name + '」？',
            sub: on ? '启用后该账号重新可以登录。' : '停用后该账号立即无法登录，历史订单不受影响。',
            okText: on ? '确认启用' : '确认停用',
            danger: !on
          }).then(function (yes) {
            if (yes) adminCall({ op: 'active', id: acc.id, value: on }, (on ? '已启用' : '已停用') + acc.name);
          });
          return;
        }
      }

      if (e.target.closest('#con-q-clear')) {
        keyword = '';
        const qEl = root.querySelector('#con-q');
        if (qEl) { qEl.value = ''; qEl.focus(); }
        renderCatalogListOnly();
        return;
      }

      const fBtn = e.target.closest('[data-cat-filter]');
      if (fBtn) {
        filter = fBtn.dataset.catFilter;
        shown = 30;
        render();
        return;
      }

      if (e.target.closest('#con-btn-more')) {
        shown += 30;
        renderCatalogListOnly();
        return;
      }

      if (e.target.closest('#con-add')) { openItemModal(null); return; }
      if (e.target.closest('#con-export')) { openExportModal(); return; }

      const editBtn = e.target.closest('[data-cat-edit]');
      if (editBtn) {
        const item = domain.catalogMapOf(state)[editBtn.dataset.catEdit];
        if (item) openItemModal(item);
        return;
      }

      const scopeBtn = e.target.closest('[data-cat-scope]');
      if (scopeBtn) {
        try {
          const res = App.mutate(function (st, ses) {
            return domain.setCatalogItemScope(st, ses, { id: scopeBtn.dataset.catScope });
          });
          UI.toast(res.name + (res.centralOnly ? ' 已设为仅中台采购' : ' 已开放全员下单'), 'good');
          render();
        } catch (err) { UI.toast(err.message, 'error', 2800); }
        return;
      }

      const toggleBtn = e.target.closest('[data-cat-toggle]');
      if (toggleBtn) {
        try {
          const res = App.mutate(function (st, ses) {
            return domain.toggleCatalogItem(st, ses, { id: toggleBtn.dataset.catToggle });
          });
          UI.toast(res.name + (res.enabled ? ' 已上架' : ' 已下架'), 'good');
          render();
        } catch (err) { UI.toast(err.message, 'error', 2800); }
        return;
      }

      const delBtn = e.target.closest('[data-cat-del]');
      if (delBtn) {
        const id = delBtn.dataset.catDel;
        const item = domain.catalogMapOf(state)[id];
        if (!item) return;
        UI.confirm({
          title: '删除物资「' + item.name + '」？',
          sub: '删除后目录中不再显示；若有在途订单引用该物资，系统将阻止删除并提示先下架。',
          okText: '确认删除',
          danger: true
        }).then(function (ok) {
          if (!ok) return;
          try {
            App.mutate(function (st, ses) { return domain.deleteCatalogItem(st, ses, id); });
            UI.toast('已删除，可在「已删除」筛选中恢复', 'good');
            render();
          } catch (err) { UI.toast(err.message, 'error', 3200); }
        });
        return;
      }

      const restoreBtn = e.target.closest('[data-cat-restore]');
      if (restoreBtn) {
        try {
          const res = App.mutate(function (st, ses) {
            return domain.restoreCatalogItem(st, ses, restoreBtn.dataset.catRestore);
          });
          UI.toast('已恢复「' + res.name + '」', 'good');
          render();
        } catch (err) { UI.toast(err.message, 'error', 2800); }
        return;
      }

      if (e.target.closest('#con-add-contract')) { openContractModal(null); return; }

      const ctBtn = e.target.closest('[data-contract-edit]');
      if (ctBtn) {
        const c = domain.contractSummary(state).filter(function (x) { return x.id === ctBtn.dataset.contractEdit; })[0];
        if (c) openContractModal(c);
        return;
      }

      if (e.target.closest('#r-save')) {
        try {
          App.mutate(function (st, ses) {
            return domain.saveApprovalConfig(st, ses, {
              autoMax: Number(root.querySelector('#r-auto').value),
              regionMax: Number(root.querySelector('#r-region').value),
              splitGuard: root.querySelector('#r-split-guard').checked,
              splitDays: Number(root.querySelector('#r-split-days').value),
              autoSkipReview: root.querySelector('#r-auto-skip').checked
            });
          });
          UI.toast('审批规则已保存并即时生效', 'good');
          render();
        } catch (err) { UI.toast(err.message, 'error', 2800); }
      }
    });

    render();
  };
})(window.Views);
