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

    // 账号权限维护仅系统管理员（刘鹏）可见；普通分管负责人（李华/谢文涛）仅可见物资目录
    const isAdmin = me && me.id === 'LiuPeng';
    const isConfigAdmin = perm.isConfigAdmin ? perm.isConfigAdmin(me) : isAdmin;
    const TABS_ALL = isConfigAdmin
      ? ['catalog', 'contracts', 'rules', 'addresses', 'notify'].concat(isAdmin ? ['accounts'] : [])
      : ['catalog'];
    let tab = TABS_ALL.indexOf(r.query.tab) >= 0 ? r.query.tab : 'catalog';
    let catFilter = 'all';
    let statusFilter = 'live';
    let keyword = '';
    let shown = 40;
    let adminList = null;
    let adminLoading = false;
    let adminFilter = 'all';
    let adminKeyword = '';

    function render() {
      sync();
      let summaryHtml = '';
      if (tab === 'catalog') {
        const stInfo = catalogStats();
        summaryHtml = '在售 <b>' + stInfo.active.length + '</b> · 仅中台 <b>' + stInfo.centralOnly.length + '</b> · 已下架 <b>' + stInfo.off.length + '</b>';
      } else if (tab === 'contracts') {
        summaryHtml = '共 <b>' + domain.contractSummary(state).length + '</b> 份框架合同';
      } else if (tab === 'accounts' && Array.isArray(adminList)) {
        const activeN = adminList.filter(function (a) { return a.active; }).length;
        summaryHtml = '共 <b>' + adminList.length + '</b> 个账号 · 启用 <b>' + activeN + '</b>';
      }

      const tabsHtml =
        '<div class="con-bar">' +
          '<div class="con-bar-top">' +
            '<div class="ord-tabs" id="con-tabs">' +
              '<button type="button" class="ord-tab' + (tab === 'catalog' ? ' on' : '') + '" data-tab="catalog">物资目录</button>' +
              (isConfigAdmin ? '<button type="button" class="ord-tab' + (tab === 'contracts' ? ' on' : '') + '" data-tab="contracts">合同上限</button>' : '') +
              (isConfigAdmin ? '<button type="button" class="ord-tab' + (tab === 'rules' ? ' on' : '') + '" data-tab="rules">审批规则</button>' : '') +
              (isConfigAdmin ? '<button type="button" class="ord-tab' + (tab === 'addresses' ? ' on' : '') + '" data-tab="addresses">收货地址</button>' : '') +
              (isConfigAdmin ? '<button type="button" class="ord-tab' + (tab === 'notify' ? ' on' : '') + '" data-tab="notify">供应商通知</button>' : '') +
              (isAdmin ? '<button type="button" class="ord-tab' + (tab === 'accounts' ? ' on' : '') + '" data-tab="accounts">账号权限</button>' : '') +
            '</div>' +
            (summaryHtml ? '<div class="con-summary">' + summaryHtml + '</div>' : '') +
          '</div>' +
          (tab === 'catalog' ? renderCatalogToolbar() : '') +
        '</div>';

      let bodyHtml = '';
      if (tab === 'catalog') bodyHtml = renderCatalog();
      else if (tab === 'contracts') bodyHtml = renderContracts();
      else if (tab === 'addresses') bodyHtml = renderAddresses();
      else if (tab === 'notify') bodyHtml = renderNotify();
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

      if (tab === 'rules' && isAdmin && window.Remote && Remote.enabled && Remote.adminRequest) {
        Remote.adminRequest('/api/wecom/msg-config').then(function (cfg) {
          if (!cfg) return;
          const c = root.querySelector('#wc-corp'); if (c && cfg.corpId) c.value = cfg.corpId;
          const a = root.querySelector('#wc-agent'); if (a && cfg.agentId) a.value = cfg.agentId;
          const s = root.querySelector('#wc-secret'); if (s && cfg.secret) s.placeholder = '已配置（留空不修改）';
          const b = root.querySelector('#wc-base'); if (b && cfg.baseUrl) b.value = cfg.baseUrl;
          const en = root.querySelector('#wc-enabled'); if (en) en.checked = !!cfg.enabled;
        }).catch(function () {});
      }

      if (tab === 'notify') {
        function loadNotify() {
          if (notifyData && mailCfg) return; // 已加载，避免 render 后重复拉取造成循环
          if (!window.Remote || !Remote.adminRequest) {
            const m = root.querySelector('#mail-msg'); if (m) m.textContent = '演示模式不支持邮件通知';
            return;
          }
          Promise.all([
            Remote.adminRequest('/api/suppliers'),
            Remote.adminRequest('/api/mail/config')
          ]).then(function (res) {
            notifyData = res[0];
            mailCfg = res[1];
            const curTab = tab;
            if (curTab === 'notify') { render(); }
          }).catch(function (e) {
            const m = root.querySelector('#mail-msg'); if (m) m.textContent = '加载失败：' + e.message;
          });
        }
        loadNotify();

        function msg(id, text) { const el = root.querySelector(id); if (el) el.textContent = text; }
        function val(id) { const el = root.querySelector(id); return el ? el.value.trim() : ''; }

        const saveMail = root.querySelector('#mail-save');
        if (saveMail) saveMail.onclick = function () {
          const body = {
            host: val('#mail-host'), port: Number(val('#mail-port')) || 465,
            user: val('#mail-user'), fromName: val('#mail-name')
          };
          const pass = val('#mail-pass'); if (pass) body.pass = pass;
          if (!body.user) { msg('#mail-msg', '请填写发件邮箱'); return; }
          saveMail.disabled = true; msg('#mail-msg', '保存中...');
          Remote.adminRequest('/api/mail/config', body).then(function (r) {
            msg('#mail-msg', r.configured ? '已保存并启用' : '已保存（授权码待填）');
            mailCfg = Object.assign({}, mailCfg, { host: body.host, port: body.port, user: body.user, fromName: body.fromName, configured: r.configured });
          }).catch(function (e) { msg('#mail-msg', '保存失败：' + e.message); }).then(function () { saveMail.disabled = false; });
        };

        const verifyBtn = root.querySelector('#mail-verify');
        if (verifyBtn) verifyBtn.onclick = function () {
          verifyBtn.disabled = true; msg('#mail-msg', '连接测试中...');
          Remote.adminRequest('/api/mail/verify', {}).then(function (r) {
            msg('#mail-msg', '连接成功：' + r.user);
          }).catch(function (e) { msg('#mail-msg', '连接失败：' + e.message); }).then(function () { verifyBtn.disabled = false; });
        };

        const testBtn = root.querySelector('#mail-test-send');
        if (testBtn) testBtn.onclick = function () {
          const to = val('#mail-test-to');
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { msg('#mail-msg', '请填写正确的测试收件邮箱'); return; }
          testBtn.disabled = true; msg('#mail-msg', '发送中...');
          Remote.adminRequest('/api/mail/send-test', { to: to }).then(function () {
            msg('#mail-msg', '测试邮件已发送');
          }).catch(function (e) { msg('#mail-msg', '发送失败：' + e.message); }).then(function () { testBtn.disabled = false; });
        };

        const supSave = root.querySelector('#sup-save');
        if (supSave) supSave.onclick = function () {
          const supplier = val('#sup-select');
          const email = val('#sup-email');
          if (!supplier || !email) { msg('#sup-msg', '请选择供应商并填写邮箱'); return; }
          supSave.disabled = true;
          Remote.adminRequest('/api/suppliers', {
            supplier: supplier, email: email, cc: val('#sup-cc'), contact: val('#sup-contact'), enabled: true
          }).then(function () {
            msg('#sup-msg', '已保存 ' + supplier + ' 的收件邮箱');
            notifyData = null; render();
          }).catch(function (e) { msg('#sup-msg', '保存失败：' + e.message); }).then(function () { supSave.disabled = false; });
        };

        root.querySelectorAll('[data-edit-supplier]').forEach(function (btn) {
          btn.onclick = function () {
            const name = btn.getAttribute('data-edit-supplier');
            const rec = (notifyData.suppliers || []).find(function (s) { return s.supplier === name; });
            if (!rec) return;
            const sel = root.querySelector('#sup-select');
            if (sel) {
              if (!Array.prototype.some.call(sel.options, function (o) { return o.value === rec.supplier; })) {
                const opt = document.createElement('option'); opt.value = rec.supplier; opt.textContent = rec.supplier; sel.appendChild(opt);
              }
              sel.value = rec.supplier;
            }
            const em = root.querySelector('#sup-email'); if (em) em.value = rec.email || '';
            const ccEl = root.querySelector('#sup-cc'); if (ccEl) ccEl.value = rec.cc || '';
            const ct = root.querySelector('#sup-contact'); if (ct) ct.value = rec.contact || '';
            msg('#sup-msg', '已载入 ' + name + '，修改后点保存');
          };
        });
        root.querySelectorAll('[data-del-supplier]').forEach(function (btn) {
          btn.onclick = function () {
            const name = btn.getAttribute('data-del-supplier');
            if (!window.confirm('删除「' + name + '」的收件邮箱？')) return;
            Remote.adminRequest('/api/suppliers/delete', { supplier: name }).then(function () {
              notifyData = null; render();
            }).catch(function (e) { msg('#sup-msg', '删除失败：' + e.message); });
          };
        });
      }

      if (tab === 'catalog') {
        const qEl = root.querySelector('#con-q');
        const boxEl = root.querySelector('#con-search');
        if (qEl) {
          qEl.value = keyword;
          if (keyword && boxEl) boxEl.classList.add('has');
          qEl.addEventListener('input', UI.debounce(function () {
            keyword = qEl.value;
            shown = 40;
            renderCatalogListOnly();
          }, 180));
        }
        const catSel = root.querySelector('#con-f-cat');
        if (catSel) catSel.onchange = function () { catFilter = catSel.value; shown = 40; renderCatalogListOnly(); catSel.classList.toggle('active', catFilter !== 'all'); };
        const stSel = root.querySelector('#con-f-status');
        if (stSel) stSel.onchange = function () { statusFilter = stSel.value; shown = 40; renderCatalogListOnly(); stSel.classList.toggle('active', statusFilter !== 'live'); };
      }

      if (tab === 'accounts') {
        const aq = root.querySelector('#acc-q');
        if (aq) {
          let t = null;
          aq.addEventListener('input', function () {
            clearTimeout(t);
            const val = aq.value;
            t = setTimeout(function () {
              adminKeyword = val;
              render();
              const next = root.querySelector('#acc-q');
              if (next) { next.focus(); next.setSelectionRange(val.length, val.length); }
            }, 200);
          });
        }
      }
    }

    function catalogStats() {
      const all = domain.catalogOf(state, { includeDeleted: true }).filter(function (p) {
        return !domain.canManageCatalogItem || domain.canManageCatalogItem(me, p);
      });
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
      if (statusFilter === 'deleted') base = stInfo.deleted;
      else if (statusFilter === 'off') base = stInfo.off;
      else if (statusFilter === 'active') base = stInfo.active;
      else if (statusFilter === 'central') base = stInfo.centralOnly;
      else base = stInfo.live;

      if (catFilter && catFilter !== 'all') {
        base = base.filter(function (p) { return p.category === catFilter; });
      }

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
      const isCentralOnly = p.purchaseScope === 'central';
      const statusHtml = p.deleted
        ? '<span class="con-status"><i class="con-dot bad"></i>已删除</span>'
        : (p.enabled === false
            ? '<span class="con-status"><i class="con-dot gray"></i>已下架</span>'
            : '<span class="con-status"><i class="con-dot good"></i>在售</span>');
      const scopeHtml = p.deleted
        ? '<span class="tiny muted">—</span>'
        : '<button type="button" class="con-scope-btn' + (isCentralOnly ? ' central' : '') + '" data-cat-scope="' + UI.esc(p.id) + '" title="点击切换采购权限">' +
            (isCentralOnly ? '仅中台采' : '全员可采') + '</button>';
      const sourceTag = p.isCustom
        ? ' <span class="pill info">新增</span>'
        : (p.isModified ? ' <span class="pill line">已改</span>' : '');
      const shortSup = String(p.supplier || '未指定').replace(/[（(].*[)）]/g, '');

      const actsHtml = p.deleted
        ? '<button type="button" class="con-act-link" data-cat-restore="' + UI.esc(p.id) + '">恢复上架</button>'
        : '<button type="button" class="con-act-link" data-cat-edit="' + UI.esc(p.id) + '">编辑</button>' +
          '<span class="con-act-sep">·</span>' +
          '<button type="button" class="con-act-link muted" data-cat-copy="' + UI.esc(p.id) + '">复制</button>' +
          '<span class="con-act-sep">·</span>' +
          '<button type="button" class="con-act-link muted" data-cat-toggle="' + UI.esc(p.id) + '">' + (p.enabled === false ? '上架' : '下架') + '</button>' +
          '<span class="con-act-sep">·</span>' +
          '<button type="button" class="con-act-link danger" data-cat-del="' + UI.esc(p.id) + '">删除</button>';

      return '<tr class="cat1-row">' +
        '<td>' +
          '<div class="cat1-name"><span>' + UI.esc(p.name) + '</span><span class="tiny muted mono">' + UI.esc(p.id) + '</span>' + sourceTag + '</div>' +
          (p.spec ? '<div class="cat1-spec">' + UI.esc(p.spec) + '</div>' : '') +
        '</td>' +
        '<td class="cat1-col-cat">' +
          '<span class="order-cat-tag">' + UI.esc(p.category) + '</span>' +
          '<div class="cat1-sup">' + UI.esc(shortSup) + '</div>' +
        '</td>' +
        '<td class="r"><span class="cat1-price">¥' + UI.money2(p.price) + '</span><span class="cat1-unit"> / ' + UI.esc(p.unit || '个') + '</span></td>' +
        '<td>' + scopeHtml + '</td>' +
        '<td>' + statusHtml + '</td>' +
        '<td class="r"><div class="con-acts">' + actsHtml + '</div></td>' +
      '</tr>';
    }

    function catalogTableHtml(slice) {
      if (!slice.length) {
        return UI.empty('📦', '没有匹配的物资', '可调整筛选条件或点右上角「＋ 新增物资」');
      }
      return '<div class="table-scroll"><table class="cat1-tbl"><thead><tr>' +
        '<th>物资名称与编号</th>' +
        '<th class="cat1-col-cat">分类 / 供应商</th>' +
        '<th class="r" style="width:112px">单价</th>' +
        '<th style="width:92px">采购权限</th>' +
        '<th style="width:72px">状态</th>' +
        '<th class="r" style="width:196px">操作</th>' +
      '</tr></thead><tbody>' + slice.map(catalogItemHtml).join('') + '</tbody></table></div>';
    }

    // 品类上架总开关：超管一键上架/下架整个品类（例如合同未签先下架，签好后再放出）
    function categoryAvailabilityHtml() {
      if (!isConfigAdmin) return '';
      const live = domain.catalogOf(state);
      const cards = BIZ.catalog.CATEGORY_ORDER.map(function (cat) {
        const items = live.filter(function (p) { return p.category === cat; });
        const on = items.filter(function (p) { return p.enabled !== false; }).length;
        const meta = BIZ.catalog.CATEGORY_META[cat] || {};
        return '<div class="cat-avail-card' + (on ? '' : ' off') + '">' +
          '<div class="cat-avail-top"><span class="cat-avail-icon">' + UI.esc(meta.icon || '📦') + '</span>' +
            '<span class="cat-avail-name">' + UI.esc(cat) + '</span></div>' +
          '<div class="tiny muted">' + (on ? '在售 ' + on + ' / ' + items.length + ' 项' : (items.length ? '已全部下架（' + items.length + ' 项）' : '暂无物资')) + '</div>' +
          '<div class="cat-avail-acts">' +
            '<button type="button" class="btn xs ' + (on === items.length && items.length ? 'ghost' : 'primary') + '" data-catavail="' + UI.esc(cat) + '" data-on="1"' +
              (on === items.length && items.length ? ' disabled' : '') + '>上架</button>' +
            '<button type="button" class="btn xs ' + (on ? 'ghost' : 'primary') + '" data-catavail="' + UI.esc(cat) + '" data-on="0"' +
              (!on ? ' disabled' : '') + '>下架</button>' +
          '</div>' +
        '</div>';
      }).join('');
      return '<div class="con-tbl-card mb12">' +
        '<div style="padding:12px 14px 0">' +
          '<div class="section-title" style="font-size:14px">品类上架总开关 <span class="tiny muted" style="font-weight:400">· 仅系统管理员</span></div>' +
          '<div class="tiny muted mt4">合同未签的品类可整体下架，门店与部门下单页立即不再展示；合同生效后点「上架」即可放出。仅在售状态变化，不会删除物资，已有订单不受影响。</div>' +
        '</div>' +
        '<div class="cat-avail-grid" style="padding:10px 14px 14px">' + cards + '</div>' +
      '</div>';
    }

    function renderCatalogToolbar() {
      const stInfo = catalogStats();
      return '<div class="con-filters">' +
        '<div class="cat1-search" id="con-search" style="background:#fff">' + UI.icon('search', 'xs') +
          '<input id="con-q" type="search" placeholder="搜索物资名称 / 编号 / 规格 / 供应商" autocomplete="off">' +
          '<button class="clear" id="con-q-clear" type="button">' + UI.icon('close', 'xs') + '</button>' +
        '</div>' +
        '<select class="ord-sel' + (catFilter !== 'all' ? ' active' : '') + '" id="con-f-cat">' +
          '<option value="all">全部分类（' + stInfo.live.length + '）</option>' +
          BIZ.catalog.CATEGORY_ORDER.map(function (cat) {
            const cnt = stInfo.live.filter(function (p) { return p.category === cat; }).length;
            return '<option value="' + UI.esc(cat) + '"' + (catFilter === cat ? ' selected' : '') + '>' + UI.esc(cat) + '（' + cnt + '）</option>';
          }).join('') +
        '</select>' +
        '<select class="ord-sel' + (statusFilter !== 'live' ? ' active' : '') + '" id="con-f-status">' +
          '<option value="live"' + (statusFilter === 'live' ? ' selected' : '') + '>全部状态</option>' +
          '<option value="active"' + (statusFilter === 'active' ? ' selected' : '') + '>仅在售（' + stInfo.active.length + '）</option>' +
          '<option value="central"' + (statusFilter === 'central' ? ' selected' : '') + '>仅中台采（' + stInfo.centralOnly.length + '）</option>' +
          '<option value="off"' + (statusFilter === 'off' ? ' selected' : '') + '>已下架（' + stInfo.off.length + '）</option>' +
          '<option value="deleted"' + (statusFilter === 'deleted' ? ' selected' : '') + '>已删除（' + stInfo.deleted.length + '）</option>' +
        '</select>' +
        '<div class="row wrap" style="gap:6px;margin-left:auto">' +
          '<input type="file" id="con-csv-file" accept=".csv,text/csv" style="display:none">' +
          '<button class="btn ghost xs" type="button" id="con-export-csv">' + UI.icon('download', 'xs') + ' 导出 CSV</button>' +
          '<button class="btn ghost xs" type="button" id="con-import-csv">批量导入</button>' +
          '<button class="btn primary sm" type="button" id="con-add" style="height:32px;padding:0 12px">＋ 新增物资</button>' +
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
      host.innerHTML = catalogTableHtml(slice);
      if (moreHost) {
        moreHost.innerHTML = list.length > shown
          ? '<button class="more" id="con-btn-more">加载更多（还有 ' + (list.length - shown) + ' 项）</button>'
          : (list.length ? '<div class="tiny muted" style="text-align:center;padding:10px 0">共 ' + list.length + ' 项物资</div>' : '');
      }
    }

    function renderCatalog() {
      const stInfo = catalogStats();
      const list = filterCatalog(stInfo);
      const slice = list.slice(0, shown);

      return categoryAvailabilityHtml() +
          '<div class="con-tbl-card">' +
          '<div id="con-list">' + catalogTableHtml(slice) + '</div>' +
          '<div id="con-more" style="padding:0 12px 8px">' +
            (list.length > shown
              ? '<button class="more" id="con-btn-more">加载更多（还有 ' + (list.length - shown) + ' 项）</button>'
              : (list.length ? '<div class="tiny muted" style="text-align:center;padding:10px 0">共 ' + list.length + ' 项物资</div>' : '')) +
          '</div>' +
        '</div>' +
        '<div class="note-box mt12">提示：点击表格中的「采购权限」标签可一键切换全员/仅中台采购；已被在途订单引用的物资不可删除，可先下架。</div>';
    }

    function openItemModal(existing, isCopy) {
      const isEdit = !!existing && !isCopy;
      const sups = domain.suppliersOf(state);
      const curSup = existing ? (existing.supplier || '') : (sups[0] || '');
      const hasSup = sups.indexOf(curSup) >= 0;
      let curScope = existing && existing.purchaseScope === 'central' ? 'central' : 'all';

      // 下单选项维度（颜色 / 花色 / 尺码），从商品当前配置复制一份用于编辑
      let optGroups = (existing && Array.isArray(existing.optionGroups) ? existing.optionGroups : []).map(function (g) {
        return {
          key: g.key || '', label: g.label || '', required: g.required !== false,
          defaultValue: g.defaultValue || '',
          values: Array.isArray(g.values) ? g.values.slice() : [], hint: g.hint || ''
        };
      });
      function optGroupsHtml() {
        if (!optGroups.length) {
          return '<div class="tiny muted" id="m-opt-empty">未配置选项，门店下单时直接填数量</div>';
        }
        return optGroups.map(function (g, i) {
          return '<div class="opt-row" data-opt-i="' + i + '" style="border:1px solid var(--line-2);border-radius:10px;padding:9px;margin-bottom:8px">' +
            '<div class="field-row">' +
              '<div class="field"><div class="label">选项名<span class="req">*</span></div>' +
                '<input class="input" data-opt-label="' + i + '" maxlength="20" value="' + UI.esc(g.label) + '" placeholder="颜色 / 花色 / 尺码"></div>' +
              '<div class="field"><div class="label">标识（英文）<span class="req">*</span></div>' +
                '<input class="input mono" data-opt-key="' + i + '" maxlength="20" value="' + UI.esc(g.key) + '" placeholder="color / pattern / size"></div>' +
            '</div>' +
            '<div class="field"><div class="label">可选值（逗号分隔，留空则门店手填）</div>' +
              '<input class="input" data-opt-values="' + i + '" value="' + UI.esc(g.values.join('，')) + '" placeholder="灰色，米白，雾蓝"></div>' +
            '<div class="field"><div class="label">提示语（选填）</div>' +
              '<input class="input" data-opt-hint="' + i + '" maxlength="80" value="' + UI.esc(g.hint) + '" placeholder="合同约定 2-3 种颜色可选"></div>' +
            '<div class="field-row">' +
              '<div class="field"><div class="label">是否必选</div>' +
                '<label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;min-height:36px">' +
                  '<input type="checkbox" data-opt-required="' + i + '"' + (g.required ? ' checked' : '') + '> 门店必须选择</label></div>' +
              '<div class="field"><div class="label">不选时默认填入（选填）</div>' +
                '<input class="input" data-opt-default="' + i + '" maxlength="40" value="' + UI.esc(g.defaultValue || '') + '" placeholder="随机"></div>' +
            '</div>' +
            '<button type="button" class="btn ghost xs" data-opt-del="' + i + '">删除这个选项</button>' +
          '</div>';
        }).join('');
      }
      function readOptGroups(bodyEl) {
        const out = [];
        bodyEl.querySelectorAll('[data-opt-i]').forEach(function (row) {
          const i = row.dataset.optI;
          const label = (row.querySelector('[data-opt-label="' + i + '"]').value || '').trim();
          const key = (row.querySelector('[data-opt-key="' + i + '"]').value || '').trim();
          const raw = (row.querySelector('[data-opt-values="' + i + '"]').value || '').trim();
          const values = raw ? raw.split(/[,，、;；\s]+/).map(function (v) { return v.trim(); }).filter(Boolean) : [];
          const reqEl = row.querySelector('[data-opt-required="' + i + '"]');
          const defEl = row.querySelector('[data-opt-default="' + i + '"]');
          out.push({
            key: key, label: label,
            required: reqEl ? reqEl.checked : true,
            defaultValue: defEl ? defEl.value.trim().slice(0, 40) : '',
            values: values,
            hint: (row.querySelector('[data-opt-hint="' + i + '"]').value || '').trim()
          });
        });
        return out;
      }

      const body =
        '<div class="field-row">' +
          '<div class="field"><div class="label">物资编号' + (isEdit ? '' : '（选填）') + '</div>' +
            '<input class="input mono" id="m-id" maxlength="24" value="' + UI.esc(isEdit ? existing.id : '') + '"' +
              (isEdit ? ' readonly style="background:#f5f8fc;color:var(--muted)"' : ' placeholder="留空自动生成 WZ-xxx"') + '></div>' +
          '<div class="field"><div class="label">计量单位<span class="req">*</span></div>' +
            '<input class="input" id="m-unit" maxlength="16" value="' + UI.esc(existing ? (existing.unit || '个') : '个') + '" placeholder="个 / 箱 / 张"></div>' +
        '</div>' +
        '<div class="field"><div class="label">物资名称<span class="req">*</span></div>' +
          '<input class="input" id="m-name" maxlength="60" value="' + UI.esc(existing ? (isCopy ? (existing.name + '（复制）') : existing.name) : '') + '" placeholder="例如：A4 打印纸 80g"></div>' +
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
        '<div class="field"><div class="label">下单选项（颜色 / 花色 / 尺码）</div>' +
          '<div class="tiny muted" style="margin-bottom:6px">配置后门店结算时必须选择；同一商品可选多种，结算时拆成多行。可选值留空表示色卡未维护，门店下单时手填。</div>' +
          '<div id="m-opts">' + optGroupsHtml() + '</div>' +
          '<button type="button" class="btn ghost xs mt8" id="m-opt-add">＋ 添加一个选项维度</button>' +
        '</div>' +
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
              const groups = readOptGroups(bodyEl);
              if (groups.some(function (g) { return !g.label || !g.key; })) {
                UI.toast('选项名和标识都要填写，不需要就删掉该选项', 'error', 2800);
                return false;
              }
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
                    enabled: bodyEl.querySelector('#m-enabled').checked,
                    optionGroups: groups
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
          // 下单选项：增删维度、输入同步
          const optWrap = bodyEl.querySelector('#m-opts');
          const optAdd = bodyEl.querySelector('#m-opt-add');
          const syncOpts = function () { optGroups = readOptGroups(bodyEl); };
          const redrawOpts = function () { if (optWrap) optWrap.innerHTML = optGroupsHtml(); };
          if (optAdd) {
            optAdd.onclick = function () {
              syncOpts();
              if (optGroups.length >= 4) { UI.toast('最多 4 个选项维度', 'error'); return; }
              optGroups.push({ key: '', label: '', required: true, defaultValue: '', values: [], hint: '' });
              redrawOpts();
            };
          }
          if (optWrap) {
            optWrap.addEventListener('click', function (ev) {
              const del = ev.target.closest('[data-opt-del]');
              if (!del) return;
              syncOpts();
              optGroups.splice(Number(del.dataset.optDel), 1);
              redrawOpts();
            });
            optWrap.addEventListener('change', syncOpts);
          }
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
            (c.contact || c.contactEmail
              ? '<div class="tiny mt4" style="color:var(--brand)">合同对接人：' + UI.esc(c.contact || '未填写') +
                (c.contactEmail ? ' · ' + UI.esc(c.contactEmail) + '（发信抄送）' : '') + '</div>'
              : '') +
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
        '<div class="field-row">' +
          '<div class="field"><div class="label">合同对接人</div>' +
            '<input class="input" id="ct-contact" maxlength="30" value="' + UI.esc(existing ? (existing.contact || '') : '') + '" placeholder="例如：谢文涛"></div>' +
          '<div class="field"><div class="label">对接人邮箱（发信抄送）</div>' +
            '<input class="input" id="ct-contact-email" value="' + UI.esc(existing ? (existing.contactEmail || '') : '') + '" placeholder="多个用 ; 分隔，留空则不抄送"></div>' +
        '</div>' +
        '<div class="tiny muted mb8">发往该合同供应商的邮件会抄送对接人邮箱，便于在邮箱中核实订单是否已发出；发件账号仍为系统公共邮箱，不需额外授权码。</div>' +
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
                    note: bodyEl.querySelector('#ct-note').value.trim(),
                    contact: bodyEl.querySelector('#ct-contact').value.trim(),
                    contactEmail: bodyEl.querySelector('#ct-contact-email').value.trim()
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

    function showPasswordSheet(title, username, password) {
      const text = '登录账号：' + username + '\n登录密码：' + password;
      UI.sheet({
        title: title,
        sub: '密码仅本次展示，请复制后单独发给本人。',
        body: '<div class="note-box" style="font-family:var(--mono);white-space:pre-line">' + UI.esc(text) + '</div>',
        actions: [
          { label: '关闭', cls: 'ghost' },
          { label: '复制账号密码', cls: 'primary', onClick: function () { UI.copy(text); return false; } }
        ]
      });
    }

    function openCreateAccountModal() {
      const zones = Object.keys(BIZ.stores.ZONE_STORES || {});
      const allStores = (BIZ.stores.STORES || []).slice();
      const body =
        '<div class="field-row">' +
          '<div class="field"><div class="label">登录账号<span class="req">*</span></div>' +
            '<input class="input mono" id="na-id" maxlength="40" placeholder="例如 ZhangSan"></div>' +
          '<div class="field"><div class="label">姓名<span class="req">*</span></div>' +
            '<input class="input" id="na-name" maxlength="40" placeholder="例如 张三"></div>' +
        '</div>' +
        '<div class="field-row">' +
          '<div class="field"><div class="label">角色<span class="req">*</span></div>' +
            '<select class="select" id="na-role">' +
              '<option value="store">门店店长</option>' +
              '<option value="operator">战区运营官（可看本战区）</option>' +
              '<option value="region">战区负责人（一审）</option>' +
              '<option value="central">运营管理部（中台）</option>' +
            '</select></div>' +
          '<div class="field"><div class="label">所属战区</div>' +
            '<select class="select" id="na-zone"><option value="">无 / 不限</option>' +
              zones.map(function (z) { return '<option value="' + UI.esc(z) + '">' + UI.esc(z) + '</option>'; }).join('') +
            '</select></div>' +
        '</div>' +
        '<div class="field" id="na-stores-wrap"><div class="label">授权门店（店长/运营官可多选）</div>' +
          '<div style="max-height:140px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 8px;display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:4px">' +
            allStores.map(function (s) {
              return '<label class="tiny" style="display:flex;align-items:center;gap:4px"><input type="checkbox" class="na-st" value="' + UI.esc(s) + '"> ' + UI.esc(s) + '</label>';
            }).join('') +
          '</div></div>' +
        '<div class="field-row">' +
          '<div class="field"><div class="label">初始密码（留空自动生成）</div>' +
            '<input class="input mono" id="na-pwd" maxlength="32" placeholder="至少6位，留空随机生成"></div>' +
          '<div class="field"><div class="label">企微 userid（选填）</div>' +
            '<input class="input mono" id="na-wecom" maxlength="64" placeholder="用于企微消息推送"></div>' +
        '</div>';
      UI.sheet({
        title: '新建系统账号',
        sub: '新建后立即生效，密码仅在创建成功后显示一次。',
        body: body,
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '确认创建', cls: 'primary', onClick: function (_close, bodyEl) {
              const id = bodyEl.querySelector('#na-id').value.trim();
              const name = bodyEl.querySelector('#na-name').value.trim();
              const rawRole = bodyEl.querySelector('#na-role').value;
              const isOperator = rawRole === 'operator';
              const role = isOperator ? 'store' : rawRole;
              const zone = bodyEl.querySelector('#na-zone').value;
              const stores = [].slice.call(bodyEl.querySelectorAll('.na-st:checked')).map(function (el) { return el.value; });
              const password = bodyEl.querySelector('#na-pwd').value.trim();
              const wecom_userid = bodyEl.querySelector('#na-wecom').value.trim();
              if (!id || !name) { UI.toast('请填写登录账号和姓名', 'error'); return false; }
              Remote.adminRequest('/api/admin/account', {
                op: 'create', id: id, name: name, role: role, isOperator: isOperator,
                zone: zone, stores: stores, password: password, wecom_userid: wecom_userid
              }).then(function (res) {
                UI.toast(res.message || '账号已创建', 'good');
                loadAdminAccounts();
                if (res && res.initialPassword) showPasswordSheet('账号已创建 · ' + name, id, res.initialPassword);
              }).catch(function (err) { UI.toast(err.message || '创建失败', 'error', 3000); });
            } }
        ],
        mount: function (bodyEl) {
          const roleEl = bodyEl.querySelector('#na-role');
          const stWrap = bodyEl.querySelector('#na-stores-wrap');
          const syncRole = function () {
            const v = roleEl.value;
            if (stWrap) stWrap.style.display = (v === 'store' || v === 'operator') ? 'block' : 'none';
          };
          if (roleEl) roleEl.onchange = syncRole;
          syncRole();
        }
      });
    }

    function openRoleModal(a) {
      const zones = Object.keys(BIZ.stores.ZONE_STORES || {});
      const curVal = a.role === 'store' && a.isOperator ? 'operator' : (['store', 'region', 'central'].indexOf(a.role) >= 0 ? a.role : 'store');
      const body =
        '<div class="field"><div class="label">姓名</div>' +
          '<input class="input" id="er-name" maxlength="40" value="' + UI.esc(a.name || '') + '"></div>' +
        '<div class="field-row">' +
          '<div class="field"><div class="label">角色</div>' +
            '<select class="select" id="er-role">' +
              '<option value="store"' + (curVal === 'store' ? ' selected' : '') + '>门店店长</option>' +
              '<option value="operator"' + (curVal === 'operator' ? ' selected' : '') + '>战区运营官</option>' +
              '<option value="region"' + (curVal === 'region' ? ' selected' : '') + '>战区负责人</option>' +
              '<option value="central"' + (curVal === 'central' ? ' selected' : '') + '>运营管理部（中台）</option>' +
            '</select></div>' +
          '<div class="field"><div class="label">所属战区</div>' +
            '<select class="select" id="er-zone"><option value="">无 / 不限</option>' +
              zones.map(function (z) { return '<option value="' + UI.esc(z) + '"' + (a.zone === z ? ' selected' : '') + '>' + UI.esc(z) + '</option>'; }).join('') +
            '</select></div>' +
        '</div>';
      UI.sheet({
        title: '调整角色与归属 · ' + a.name,
        sub: '更改后立即生效，原有带期限的代管授权不受影响。',
        body: body,
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '保存', cls: 'primary', onClick: function (_close, bodyEl) {
              const rawRole = bodyEl.querySelector('#er-role').value;
              const isOperator = rawRole === 'operator';
              const role = isOperator ? 'store' : rawRole;
              const zone = bodyEl.querySelector('#er-zone').value;
              const name = bodyEl.querySelector('#er-name').value.trim();
              adminCall({ op: 'role', id: a.id, role: role, isOperator: isOperator, zone: zone, name: name }, '已更新角色与归属');
            } }
        ]
      });
    }

    function openResetPwdModal(a) {
      const body =
        '<div class="field"><div class="label">新密码（留空则自动生成 8 位随机密码）</div>' +
          '<input class="input mono" id="rp-pwd" maxlength="32" placeholder="至少 6 位，留空随机生成"></div>';
      UI.sheet({
        title: '重置密码 · ' + a.name,
        sub: '账号：' + a.username + '（重置后新密码立即生效）',
        body: body,
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '确认重置', cls: 'primary', onClick: function (_close, bodyEl) {
              const pwd = bodyEl.querySelector('#rp-pwd').value.trim();
              if (pwd && pwd.length < 6) { UI.toast('新密码至少 6 位', 'error'); return false; }
              Remote.adminRequest('/api/admin/account', { op: 'resetPassword', id: a.id, password: pwd })
                .then(function (res) {
                  UI.toast(res.message || '密码已重置', 'good');
                  if (res && res.newPassword) showPasswordSheet('密码已重置 · ' + a.name, a.username || a.id, res.newPassword);
                }).catch(function (err) { UI.toast(err.message || '重置失败', 'error', 3000); });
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

    // 供应商下单邮件通知：邮箱台账 + 邮件配置 + 发信记录
    let notifyData = null;
    let mailCfg = null;
    function renderNotify() {
      const suppliers = (notifyData && notifyData.suppliers) || [];
      const logs = (notifyData && notifyData.logs) || [];
      const rows = suppliers.length ? suppliers.map(function (s) {
        return '<tr>' +
          '<td style="padding:6px 8px;border-bottom:.5px solid var(--line-2)">' + UI.esc(s.supplier) + '</td>' +
          '<td style="padding:6px 8px;border-bottom:.5px solid var(--line-2)">' + UI.esc(s.email || '—') + '</td>' +
          '<td style="padding:6px 8px;border-bottom:.5px solid var(--line-2)">' + UI.esc(s.cc || '—') + '</td>' +
          '<td style="padding:6px 8px;border-bottom:.5px solid var(--line-2)">' + UI.esc(s.contact || '—') + '</td>' +
          '<td style="padding:6px 8px;border-bottom:.5px solid var(--line-2)">' + (s.enabled ? '<span class="pill good">启用</span>' : '<span class="pill">停用</span>') + '</td>' +
          '<td style="padding:6px 8px;border-bottom:.5px solid var(--line-2);white-space:nowrap">' +
            '<button class="btn ghost sm" data-edit-supplier="' + UI.esc(s.supplier) + '">编辑</button> ' +
            '<button class="btn ghost sm" data-del-supplier="' + UI.esc(s.supplier) + '">删除</button>' +
          '</td></tr>';
      }).join('') : '<tr><td colspan="6" class="tiny muted" style="padding:14px;text-align:center">还没有配置供应商邮箱，点下方按钮添加</td></tr>';

      const logRows = logs.length ? logs.slice(0, 20).map(function (l) {
        const tone = l.status === 'ok' ? 'good' : (l.status === 'error' ? 'bad' : '');
        return '<div style="padding:6px 0;border-bottom:.5px solid var(--line-2);font-size:12px">' +
          '<span class="pill ' + tone + '">' + UI.esc(l.status) + '</span> ' +
          UI.esc(l.orderId) + ' · ' + UI.esc(l.supplier) + ' · ' + UI.esc(l.at || '') +
          (l.error ? '<div class="tiny muted">' + UI.esc(l.error) + '</div>' : '') +
          '</div>';
      }).join('') : '<div class="tiny muted">暂无发信记录</div>';

      const configured = mailCfg && mailCfg.configured;
      const supplierOptions = (function () {
        const names = [];
        (BIZ.catalog.CATALOG || []).forEach(function (p) {
          if (p.supplier && names.indexOf(p.supplier) < 0) names.push(p.supplier);
        });
        return names.map(function (n) { return '<option value="' + UI.esc(n) + '">' + UI.esc(n) + '</option>'; }).join('');
      })();

      const pendingTrackCount = (state.orders || []).filter(function (o) {
        return ['supplier', 'preparing'].indexOf(o.status) >= 0 && !(o.tracking && o.tracking.trackingNo);
      }).length;

      return '<div class="card card-pad mb12">' +
          '<div class="section-title mb8">批量导入供应商发货单号（CSV）</div>' +
          '<div class="tiny muted" style="line-height:1.7">可先导出「待发货清单 CSV」（已预填待发货订单号与收货信息，仅留空快递列）发给供应商填单号，回传后一键导入即可自动同步给门店。</div>' +
          '<div class="row wrap mt8" style="gap:8px;align-items:center">' +
            '<input type="file" id="csv-tracking-file" accept=".csv,text/csv" style="display:none">' +
            '<button class="btn primary sm" type="button" id="btn-import-tracking">选择发货回执 CSV 并导入</button>' +
            '<button class="btn soft sm" type="button" id="btn-pending-tracking-csv">' + UI.icon('download', 'xs') + ' 导出待发货清单 CSV（' + pendingTrackCount + ' 单）</button>' +
            '<button class="btn ghost sm" type="button" id="btn-tracking-tpl">空白模板</button>' +
            '<span class="tiny muted" id="tracking-import-msg"></span>' +
          '</div>' +
        '</div>' +

        '<div class="card card-pad mb12">' +
          '<div class="section-title mb8">邮件发送设置</div>' +
          '<div class="tiny muted" style="line-height:1.7">订单审批通过、转入供应商待接单时，系统自动发邮件通知对应供应商，并附上印刷品画面源文件。' +
            '供应商收到后线下备货，中台在系统里代登记接单与发货。当前状态：<b>' + (configured ? '已配置' : '未配置') + '</b>' +
            (configured ? '（发件 ' + UI.esc(mailCfg.user || '') + ' · ' + UI.esc(mailCfg.host || '') + '）' : '') + '</div>' +
          '<div class="field-row mt8">' +
            '<div class="field"><div class="label">SMTP 服务器</div><input class="input" id="mail-host" placeholder="smtp.exmail.qq.com" value="' + UI.esc(mailCfg && mailCfg.host || 'smtp.exmail.qq.com') + '"></div>' +
            '<div class="field"><div class="label">端口</div><input class="input" id="mail-port" type="number" value="' + UI.esc(mailCfg && mailCfg.port || 465) + '"></div>' +
          '</div>' +
          '<div class="field-row mt8">' +
            '<div class="field"><div class="label">发件邮箱' + (configured ? '（留空表示不修改）' : '') + '</div><input class="input" id="mail-user" placeholder="' + (configured && mailCfg.user ? ('当前 ' + UI.esc(mailCfg.user) + '，留空不变') : 'purchase@公司.com') + '" value=""></div>' +
            '<div class="field"><div class="label">授权码' + (configured ? '（留空表示不修改）' : '') + '</div><input class="input" id="mail-pass" type="password" placeholder="SMTP 授权码"></div>' +
          '</div>' +
          '<div class="field mt8"><div class="label">发件人显示名</div><input class="input" id="mail-name" value="' + UI.esc(mailCfg && mailCfg.fromName || '安居乐寓物资采购') + '"></div>' +
          '<div class="tiny muted mt8">发往某供应商的邮件，收件人取其「收件邮箱」，并抄送该供应商配置的「抄送邮箱」（如对接人）。两类邮箱都可填多个，用逗号或分号分隔；合同里配置的对接人邮箱也会一并抄送。</div>' +
          '<div class="row mt12" style="gap:8px;flex-wrap:wrap">' +
            '<button class="btn primary" type="button" id="mail-save">保存邮件设置</button>' +
            '<button class="btn ghost" type="button" id="mail-verify">测试连接</button>' +
            '<input class="input" id="mail-test-to" placeholder="测试收件邮箱" style="max-width:220px">' +
            '<button class="btn ghost" type="button" id="mail-test-send">发测试邮件</button>' +
            '<span class="tiny muted" id="mail-msg"></span>' +
          '</div>' +
        '</div>' +
        '<div class="card card-pad mb12">' +
          '<div class="section-title mb8">供应商收件邮箱</div>' +
          '<div class="tiny muted">下单通知按供应商抬头分别发送。请填写各供应商的接单邮箱，可填多个（逗号分隔）；不填或停用的供应商不会收到邮件。</div>' +
          '<table style="width:100%;margin-top:10px;font-size:13px">' +
            '<thead><tr><th style="text-align:left;padding:6px 8px">供应商</th><th style="text-align:left;padding:6px 8px">收件邮箱</th>' +
            '<th style="text-align:left;padding:6px 8px">抄送邮箱</th>' +
            '<th style="text-align:left;padding:6px 8px">联系人</th><th style="text-align:left;padding:6px 8px">状态</th><th style="padding:6px 8px">操作</th></tr></thead>' +
            '<tbody>' + rows + '</tbody></table>' +
          '<div class="row mt12" style="gap:8px;flex-wrap:wrap;align-items:end">' +
            '<div class="field" style="flex:1;min-width:150px"><div class="label">供应商</div>' +
              '<select class="input" id="sup-select">' + supplierOptions + '</select></div>' +
            '<div class="field" style="flex:2;min-width:180px"><div class="label">收件邮箱</div><input class="input" id="sup-email" placeholder="多个用逗号分隔"></div>' +
            '<div class="field" style="flex:2;min-width:180px"><div class="label">抄送邮箱（如对接人）</div><input class="input" id="sup-cc" placeholder="选填，多个用逗号分隔"></div>' +
            '<div class="field" style="flex:1;min-width:110px"><div class="label">联系人</div><input class="input" id="sup-contact" placeholder="选填"></div>' +
            '<button class="btn primary" type="button" id="sup-save">保存</button>' +
          '</div>' +
          '<div class="tiny muted mt8" id="sup-msg"></div>' +
        '</div>' +
        '<div class="card card-pad">' +
          '<div class="section-title mb8">近期发信记录</div>' + logRows +
        '</div>';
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
      const kw = adminKeyword.trim().toLowerCase();
      const list = adminList.filter(function (a) {
        if (adminFilter === 'off') { if (a.active) return false; }
        else if (adminFilter !== 'all' && a.role !== adminFilter) return false;
        if (!kw) return true;
        const hay = [a.name, a.username, a.id, a.zone, a.department, (a.stores || []).join(' ')].join(' ').toLowerCase();
        return hay.indexOf(kw) >= 0;
      });
      return '<div class="card card-pad">' +
          '<div class="between wrap mb8" style="gap:8px">' +
            '<div><div class="section-title">账号权限维护</div>' +
              '<div class="tiny muted mt4">共 ' + adminList.length + ' 个账号 · 支持新建账号、调整角色与门店、重置密码、启停及企微绑定，所有改动均自动留痕。</div></div>' +
            '<button class="btn primary sm" type="button" id="btn-acc-create">＋ 新建账号</button>' +
          '</div>' +
          '<div class="search mb8" style="max-width:360px">' + UI.icon('search') +
            '<input id="acc-q" type="search" placeholder="搜索姓名 / 账号 / 战区 / 门店" value="' + UI.esc(adminKeyword) + '" autocomplete="off">' +
          '</div>' +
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
              '<td>' + UI.esc(roleLabel(a.role)) + (a.isOperator ? ' <span class="pill info">运营官</span>' : '') + '</td>' +
              '<td>' + UI.esc(a.zone || a.department || (a.dept || '').split('/').pop() || '-') + '</td>' +
              '<td>' + (canStores ? (a.stores.length + ' 家') : '<span class="muted">—</span>') + '</td>' +
              '<td>' + (a.wecom_userid ? (a.userid_verified ? '已绑定' : '待核对') : '<span class="muted">未绑定</span>') + '</td>' +
              '<td>' + (a.active ? '<span class="con-status"><i class="con-dot good"></i>启用</span>' : '<span class="con-status"><i class="con-dot gray"></i>' + UI.esc(a.status || '停用') + '</span>') + '</td>' +
              '<td class="r"><div class="con-acts">' +
                (canStores ? '<button type="button" class="con-act-link" data-act="stores" data-id="' + UI.esc(a.id) + '">门店</button>' : '') +
                (a.id === 'LiuPeng' ? '<span class="tiny muted">系统管理员</span>' :
                  (canStores ? '<span class="con-act-sep">·</span>' : '') +
                  '<button type="button" class="con-act-link" data-act="role" data-id="' + UI.esc(a.id) + '">角色</button>' +
                  '<span class="con-act-sep">·</span>' +
                  '<button type="button" class="con-act-link muted" data-act="resetPwd" data-id="' + UI.esc(a.id) + '">改密</button>' +
                  '<span class="con-act-sep">·</span>' +
                  '<button type="button" class="con-act-link muted" data-act="wecom" data-id="' + UI.esc(a.id) + '">企微</button>' +
                  '<span class="con-act-sep">·</span>' +
                  '<button type="button" class="con-act-link ' + (a.active ? 'danger' : '') + '" data-act="active" data-id="' + UI.esc(a.id) + '" data-val="' + (a.active ? '0' : '1') + '">' + (a.active ? '停用' : '启用') + '</button>') +
              '</div></td>' +
            '</tr>';
          }).join('') : '<tr><td colspan="7"><div class="small muted" style="padding:20px;text-align:center">没有符合条件的账号</div></td></tr>') +
          '</tbody></table></div>' +
        '</div>';
    }

    function renderRules() {
      const ac = domain.approvalConfigOf(state);
      return '<div class="card card-pad">' +
          '<div class="section-title mb8">门店下单审批人</div>' +
          '<div class="small muted mb12">所有门店下单先经战区负责人审核；客诉维护物资预算内由战区审核即发货、超预算由指定中台账号核定，其余按物料合同类型交对应中台账号审批。金额分档不再决定审批跳级。请填写账号 ID（与系统账号一致）。</div>' +
          '<div class="field"><div class="label">印刷品物料审批人（账号 ID）</div>' +
            '<input class="input" id="r-print" value="' + UI.esc(ac.printApprover) + '" placeholder="LiuPeng"></div>' +
          '<div class="field mt8"><div class="label">社群活动物资审批人（账号 ID）</div>' +
            '<input class="input" id="r-community" value="' + UI.esc(ac.communityApprover) + '" placeholder="LiHua"></div>' +
          '<div class="field mt8"><div class="label">客诉超预算审批人（账号 ID）</div>' +
            '<input class="input" id="r-customer" value="' + UI.esc(ac.customerApprover) + '" placeholder="LiuPeng"></div>' +
          '<div class="field mt8"><div class="label">增值服务审批人（账号 ID）</div>' +
            '<input class="input" id="r-revenue" value="' + UI.esc(ac.revenueApprover) + '" placeholder="XieWenTao"></div>' +
          '<div class="small muted mt8">客诉维护物资预算内战区审核即发货；超预算仅由上方的客诉超预算审批人（默认刘鹏）核定，其他中台账号无权处理。一张订单只能包含同一类物料，混单请分开下单。</div>' +
        '</div>' +

        '<div class="card card-pad mt12">' +
          '<div class="section-title mb8">供应商邮件通知</div>' +
          '<div class="switch-row">' +
            '<div><div class="strong small">邮件协同模式（免供应商登录）</div>' +
              '<div class="tiny muted">开启后免供应商登录，通过邮件通知与 CSV 回执同步物流单号，门店可一键确认收货</div></div>' +
            '<input type="checkbox" id="r-supplier-email-mode"' + (ac.supplierEmailMode ? ' checked' : '') + ' style="width:18px;height:18px;accent-color:var(--brand-2)">' +
          '</div>' +
          '<div class="switch-row">' +
            '<div><div class="strong small">每日定时汇总发单邮件（替代逐单发信）</div>' +
              '<div class="tiny muted">开启后，下单审批通过时不逐单发邮件，每天到点自动汇总尚未发过邮件的订单按供应商统一发一封邮件</div></div>' +
            '<input type="checkbox" id="r-mail-digest"' + (ac.supplierMailDigest ? ' checked' : '') + ' style="width:18px;height:18px;accent-color:var(--brand-2)">' +
          '</div>' +
          '<div class="field"><div class="label">每日自动汇总发送时间（0–23 点，默认 16 点）</div>' +
            '<input class="input" id="r-mail-digest-hour" type="number" min="0" max="23" step="1" value="' + (ac.supplierMailDigestHour !== undefined ? ac.supplierMailDigestHour : 16) + '">' +
            (window.Remote && Remote.enabled
              ? '<div class="row wrap mt8" style="gap:8px">' +
                  '<button class="btn ghost xs" type="button" id="btn-send-digest-now">立即汇总发送未发订单邮件</button>' +
                  '<button class="btn ghost xs" type="button" id="btn-pending-tracking-csv">' + UI.icon('download', 'xs') + ' 导出待发货清单 CSV</button>' +
                '</div>'
              : '') +
          '</div>' +
          '<button class="btn primary block mt12" id="r-save">保存审批与邮件规则</button>' +
        '</div>' +

        (isAdmin && window.Remote && Remote.enabled
          ? '<div class="card card-pad mt12">' +
              '<div class="section-title mb8">企业微信内部消息提醒（仅推送内部审批人 / 店长）</div>' +
              '<div class="tiny muted mb8">仅面向公司内部企微账号（不涉及外部供应商）。配置自建应用凭证并在企微后台添加本机公网出口 IP 至可信 IP 后，在待审批、驳回、录入物流单号时自动推送内部提醒，员工连公司 VPN 即可点击直达。</div>' +
              '<div class="field-row">' +
                '<div class="field"><div class="label">企业 ID（CorpId）</div><input class="input" id="wc-corp" placeholder="wwxxxxxxxx"></div>' +
                '<div class="field"><div class="label">应用 AgentId</div><input class="input" id="wc-agent" type="number" placeholder="1000054"></div>' +
              '</div>' +
              '<div class="field-row">' +
                '<div class="field"><div class="label">应用 Secret</div><input class="input" id="wc-secret" type="password" placeholder="留空表示不修改"></div>' +
                '<div class="field"><div class="label">内网访问地址</div><input class="input" id="wc-base" placeholder="http://192.168.x.x:8787"></div>' +
              '</div>' +
              '<div class="switch-row">' +
                '<div><div class="strong small">启用内部企微消息推送</div></div>' +
                '<input type="checkbox" id="wc-enabled" style="width:18px;height:18px;accent-color:var(--brand-2)">' +
              '</div>' +
              '<div class="btn-group mt8">' +
                '<button class="btn primary sm" type="button" id="btn-wc-save">保存企微消息配置</button>' +
                '<button class="btn ghost sm" type="button" id="btn-wc-test">测试发送</button>' +
                '<button class="btn ghost sm" type="button" id="btn-wc-log">发送日志</button>' +
              '</div>' +
              '<div class="tiny muted mt8">测试发送会向当前账号绑定的企微 userid 发一条测试消息；发送日志保留最近 100 条成败记录，便于排查。</div>' +
            '</div>'
          : '') +

        '<div class="card card-pad mt12">' +
          '<div class="section-title mb8">中台常用运维</div>' +
          '<div class="btn-group">' +
            '<a class="btn ghost sm" href="#/budget">门店预算设置（房间数×系数）</a>' +
            '<a class="btn ghost sm" href="#/reports?tab=contract">按合同导出下单明细</a>' +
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

      if (e.target.closest('#btn-acc-create')) { openCreateAccountModal(); return; }

      const actBtn = e.target.closest('[data-act]');
      if (actBtn) {
        const acc = (adminList || []).filter(function (x) { return x.id === actBtn.dataset.id; })[0];
        if (!acc) return;
        if (actBtn.dataset.act === 'stores') { openStoresModal(acc); return; }
        if (actBtn.dataset.act === 'role') { openRoleModal(acc); return; }
        if (actBtn.dataset.act === 'resetPwd') { openResetPwdModal(acc); return; }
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

      if (e.target.closest('#con-add')) { openItemModal(null, false); return; }
      if (e.target.closest('#con-export')) { openExportModal(); return; }

      if (e.target.closest('#con-export-csv')) {
        const list = domain.catalogOf(state, { includeDeleted: false });
        UI.exportCSV(
          '安居乐寓物资目录_' + UI.todayStr() + '.csv',
          ['物资编号', '物资名称', '类别', '单价', '单位', '规格', '供应商', '采购权限', '状态'],
          list.map(function (p) {
            return [
              p.id, p.name, p.category, Number(p.price || 0).toFixed(2), p.unit || '件',
              p.spec || '', p.supplier || '', p.purchaseScope === 'central' ? '仅中台' : '全员',
              p.enabled === false ? '下架' : '在售'
            ];
          })
        );
        return;
      }

      if (e.target.closest('#con-import-csv')) {
        const fileEl = root.querySelector('#con-csv-file');
        if (!fileEl) return;
        fileEl.onchange = function () {
          const f = fileEl.files && fileEl.files[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = function () {
            try {
              const buf = new Uint8Array(reader.result);
              let text = new TextDecoder('utf-8').decode(buf);
              if (text.indexOf('\uFFFD') >= 0) {
                try { text = new TextDecoder('gbk').decode(buf); } catch (e2) { /* ignore */ }
              }
              const table = parseCsv(text);
              if (table.length < 2) throw new Error('CSV 至少需要表头和一行数据');
              const hdr = table[0].map(function (h) { return String(h || '').trim(); });
              const idxOf = function (re) { return hdr.findIndex(function (h) { return re.test(h); }); };
              const iId = idxOf(/编号|id/i);
              const iName = idxOf(/名称|物资名|name/i);
              const iCat = idxOf(/类别|分类|category/i);
              const iPrice = idxOf(/单价|价格|price/i);
              const iUnit = idxOf(/单位|unit/i);
              const iSpec = idxOf(/规格|spec/i);
              const iSup = idxOf(/供应商|supplier/i);
              const iScope = idxOf(/权限|scope/i);
              const iStatus = idxOf(/状态|上架|enabled/i);
              if (iId < 0 && iName < 0) throw new Error('表头需包含「物资编号」或「物资名称」列');
              const rows = table.slice(1).map(function (cols) {
                const rawScope = iScope >= 0 ? String(cols[iScope] || '').trim() : '';
                return {
                  id: iId >= 0 ? cols[iId] : '',
                  name: iName >= 0 ? cols[iName] : '',
                  category: iCat >= 0 ? cols[iCat] : '',
                  price: iPrice >= 0 ? cols[iPrice] : '',
                  unit: iUnit >= 0 ? cols[iUnit] : '',
                  spec: iSpec >= 0 ? cols[iSpec] : '',
                  supplier: iSup >= 0 ? cols[iSup] : '',
                  purchaseScope: /中台|central/i.test(rawScope) ? 'central' : (rawScope ? 'all' : ''),
                  enabled: iStatus >= 0 ? cols[iStatus] : ''
                };
              });
              const res = App.mutate(function (st, ses) { return domain.batchUpdateCatalogItems(st, ses, rows); }, {
                confirmFlow: true,
                onDone: function (err) {
                  if (err) UI.toast(err, 'error', 3200);
                  else {
                    UI.toast('导入完成：更新 ' + res.updated + ' 项，新增 ' + res.added + ' 项', 'good', 3000);
                    render();
                  }
                }
              });
            } catch (err) {
              UI.toast(err.message || '导入失败', 'error', 3200);
            } finally {
              fileEl.value = '';
            }
          };
          reader.readAsArrayBuffer(f);
        };
        fileEl.click();
        return;
      }

      const editBtn = e.target.closest('[data-cat-edit]');
      if (editBtn) {
        const item = domain.catalogMapOf(state)[editBtn.dataset.catEdit];
        if (item) openItemModal(item, false);
        return;
      }

      const copyBtn = e.target.closest('[data-cat-copy]');
      if (copyBtn) {
        const item = domain.catalogMapOf(state)[copyBtn.dataset.catCopy];
        if (item) openItemModal(item, true);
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

      const availBtn = e.target.closest('[data-catavail]');
      if (availBtn) {
        const cat = availBtn.dataset.catavail;
        const on = availBtn.dataset.on === '1';
        const items = domain.catalogOf(state).filter(function (p) { return p.category === cat; });
        const affected = on ? items.filter(function (p) { return p.enabled === false; }).length : items.filter(function (p) { return p.enabled !== false; }).length;
        if (!affected) { UI.toast('「' + cat + '」当前无需变更', 'warn'); return; }
        UI.confirm({
          title: (on ? '上架' : '下架') + '整个「' + cat + '」品类？',
          sub: '将' + (on ? '放出' : '下架') + ' ' + affected + ' 项物资；' +
            (on ? '合同与价格请确认已生效。' : '门店/部门下单页将不再展示该品类，已有订单不受影响。') +
            '可随时在总开关恢复。',
          okText: '确认' + (on ? '上架' : '下架')
        }).then(function (ok) {
          if (!ok) return;
          try {
            const res = App.mutate(function (st, ses) {
              return domain.setCatalogCategoriesAvailability(st, ses, { categories: [cat], enabled: on });
            });
            UI.toast('「' + cat + '」已' + (on ? '上架' : '下架') + '，变更 ' + res.changed.length + ' 项', 'good');
            render();
          } catch (err) { UI.toast(err.message, 'error', 3200); }
        });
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
              printApprover: root.querySelector('#r-print').value.trim(),
              communityApprover: root.querySelector('#r-community').value.trim(),
              customerApprover: root.querySelector('#r-customer').value.trim(),
              revenueApprover: root.querySelector('#r-revenue').value.trim(),
              supplierEmailMode: root.querySelector('#r-supplier-email-mode').checked,
              supplierMailDigest: root.querySelector('#r-mail-digest').checked,
              supplierMailDigestHour: Number(root.querySelector('#r-mail-digest-hour').value)
            });
          });
          UI.toast('审批规则已保存并即时生效', 'good');
          render();
        } catch (err) { UI.toast(err.message, 'error', 2800); }
      }

      const wcSaveBtn = e.target.closest('#btn-wc-save');
      if (wcSaveBtn) {
        wcSaveBtn.disabled = true;
        Remote.adminRequest('/api/wecom/msg-config', {
          corpId: (root.querySelector('#wc-corp').value || '').trim(),
          agentId: Number(root.querySelector('#wc-agent').value || 0),
          secret: (root.querySelector('#wc-secret').value || '').trim(),
          baseUrl: (root.querySelector('#wc-base').value || '').trim(),
          enabled: !!root.querySelector('#wc-enabled').checked
        }).then(function () {
          UI.toast('企微消息配置已保存', 'good');
        }).catch(function (err) {
          UI.toast(err.message, 'error', 2800);
        }).finally(function () { wcSaveBtn.disabled = false; });
        return;
      }

      const wcTestBtn = e.target.closest('#btn-wc-test');
      if (wcTestBtn) {
        wcTestBtn.disabled = true;
        Remote.adminRequest('/api/wecom/msg-test', {}).then(function (r) {
          UI.toast('测试消息已发送，请到企业微信查收', 'good', 3200);
        }).catch(function (err) {
          UI.toast(err.message, 'error', 3200);
        }).finally(function () { wcTestBtn.disabled = false; });
        return;
      }

      const wcLogBtn = e.target.closest('#btn-wc-log');
      if (wcLogBtn) {
        wcLogBtn.disabled = true;
        Remote.adminRequest('/api/wecom/msg-log').then(function (r) {
          const logs = (r && r.logs) || [];
          const body = logs.length
            ? '<div class="small">' + logs.map(function (x) {
                const when = String(x.at || '').replace('T', ' ').slice(0, 19);
                const tag = x.ok ? '<span style="color:var(--good)">成功</span>' : '<span style="color:var(--bad)">失败</span>';
                const who = (x.users || []).join('、');
                const extra = x.reason ? ' · ' + UI.esc(String(x.reason).slice(0, 120)) : '';
                return '<div class="mb8" style="border-bottom:1px solid var(--line-2);padding-bottom:6px">' +
                  '<div>' + tag + ' · ' + UI.esc(when) + ' · ' + UI.esc(x.source || 'auto') + (x.attempt ? ' · 第' + x.attempt + '次' : '') + '</div>' +
                  '<div class="muted">' + UI.esc(x.title || '') + (who ? ' → ' + UI.esc(who) : '') + extra + '</div>' +
                  '</div>';
              }).join('') + '</div>'
            : '<div class="muted small">暂无发送记录。配置并启用后，发送测试消息或产生自动提醒时会在这里留痕。</div>';
          UI.sheet({ title: '企微消息发送日志', sub: '最近 ' + logs.length + ' 条（新→旧）', body: body });
        }).catch(function (err) {
          UI.toast(err.message, 'error', 2800);
        }).finally(function () { wcLogBtn.disabled = false; });
        return;
      }

      const pendingTrackBtn = e.target.closest('#btn-pending-tracking-csv');
      if (pendingTrackBtn) {
        const list = (state.orders || []).filter(function (o) {
          return ['supplier', 'preparing'].indexOf(o.status) >= 0 && !(o.tracking && o.tracking.trackingNo);
        });
        if (!list.length) { UI.toast('当前没有待录入快递单号的订单', 'warn'); return; }
        UI.exportCSV(
          '待发货订单回执清单_' + UI.todayStr() + '.csv',
          ['订单号', '门店', '收货人', '联系电话', '商品清单', '快递公司', '快递单号'],
          list.map(function (o) {
            const summary = (o.items || []).map(function (x) { return x.name + '×' + x.qty; }).join('；');
            return [o.id, o.store || o.department || '', o.receiver || '', o.phone || '', summary, '', ''];
          })
        );
        return;
      }

      const tplBtn = e.target.closest('#btn-tracking-tpl');
      if (tplBtn) {
        UI.exportCSV('发货单号回执模板.csv', ['订单号', '快递公司', '快递单号'], [['SQ-0001', '顺丰速运', 'SF1234567890']]);
        return;
      }

      const impTrackBtn = e.target.closest('#btn-import-tracking');
      if (impTrackBtn) {
        const fileEl = root.querySelector('#csv-tracking-file');
        if (!fileEl) return;
        fileEl.onchange = function () {
          const f = fileEl.files && fileEl.files[0];
          if (!f) return;
          const msgEl = root.querySelector('#tracking-import-msg');
          const parseCsvText = function (text) {
            const table = parseCsv(text);
            if (table.length < 2) return [];
            const hdr = table[0].map(function (h) { return String(h || '').trim(); });
            const idxId = hdr.findIndex(function (h) { return /订单号|orderId/i.test(h); });
            const idxCar = hdr.findIndex(function (h) { return /快递公司|物流公司|配送方式|carrier/i.test(h); });
            const idxNo = hdr.findIndex(function (h) { return /快递单号|运单号|tracking/i.test(h); });
            if (idxId < 0 || idxNo < 0) throw new Error('CSV 表头需包含「订单号」与「快递单号」列');
            return table.slice(1).map(function (cols) {
              return {
                orderId: String(cols[idxId] || '').trim(),
                carrier: idxCar >= 0 ? String(cols[idxCar] || '').trim() : '',
                trackingNo: String(cols[idxNo] || '').trim()
              };
            });
          };
          const reader = new FileReader();
          reader.onload = function () {
            try {
              const buf = new Uint8Array(reader.result);
              let text = new TextDecoder('utf-8').decode(buf);
              if (text.indexOf('\uFFFD') >= 0) {
                try { text = new TextDecoder('gbk').decode(buf); } catch (e2) { /* fallback */ }
              }
              const rows = parseCsvText(text);
              const res = App.mutate(function (st, ses) { return domain.importTrackingBatch(st, ses, { rows: rows }); }, {
                confirmFlow: true,
                onDone: function (err) {
                  if (err) {
                    if (msgEl) msgEl.textContent = '导入失败：' + err;
                    UI.toast(err, 'error', 3000);
                  } else {
                    if (msgEl) msgEl.textContent = '成功导入 ' + res.updated + ' 笔（跳过 ' + res.skipped + ' 行）';
                    UI.toast('已成功导入 ' + res.updated + ' 笔订单的物流单号', 'good', 2800);
                  }
                }
              });
            } catch (err) {
              if (msgEl) msgEl.textContent = '导入失败：' + err.message;
              UI.toast(err.message, 'error', 3000);
            } finally {
              fileEl.value = '';
            }
          };
          reader.readAsArrayBuffer(f);
        };
        fileEl.click();
        return;
      }

      const digestBtn = e.target.closest('#btn-send-digest-now');
      if (digestBtn) {
        digestBtn.disabled = true;
        Remote.adminRequest('/api/mail/digest', { windowHours: 24 })
          .then(function (res) {
            const cnt = res && res.orderCount ? res.orderCount : 0;
            UI.toast(cnt ? ('已汇总发送 ' + cnt + ' 笔订单邮件') : '当前暂无待发汇总订单', 'good', 2800);
          })
          .catch(function (err) { UI.toast(err.message, 'error', 2800); })
          .finally(function () { digestBtn.disabled = false; });
      }
    });

    render();
  };
})(window.Views);
