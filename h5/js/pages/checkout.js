/* 结算页：收货信息 + 后台试算 + 提交（门店单 / 部门单） */
(function (Views) {
  Views.checkout = function (root, r, ctx) {
    const domain = BIZ.domain;
    const perm = BIZ.perm;
    const me = ctx.me;
    const state = ctx.state;
    const isDept = perm.isDepartmentFlow(me);

    const catMap = domain.catalogMapOf(state);
    const cart = Store.loadCart(me.id);
    const items = Object.keys(cart.lines || {}).filter(function (id) {
      const p = catMap[id];
      return cart.lines[id] > 0 && p && p.enabled !== false && !p.deleted && domain.canActorBuyItem(p, me);
    }).map(function (id) {
      return { id: id, qty: cart.lines[id] };
    });

    if (!items.length) {
      root.innerHTML = UI.empty('🛒', '清单是空的', '先到「采购下单」选择商品') +
        '<div style="text-align:center;margin-top:4px"><a class="btn primary" href="#/catalog" style="width:180px">去选商品</a></div>';
      return;
    }

    // 提交用行：带选项（颜色 / 花色 / 尺码）的商品在这里选择，
    // 同一商品可以拆成多行，每行一种颜色，各自填数量。
    // 选填项（颜色 / 花色）默认填入「随机」，门店不改就按随机发货。
    let lineSeq = 1;
    const defaultOptionsOf = function (id) {
      const p = catMap[id] || BIZ.domain.CATALOG_BY_ID[id];
      const options = {};
      domain.optionGroupsOf(p).forEach(function (g) {
        if (!g.required && g.defaultValue) options[g.key] = g.defaultValue;
      });
      return options;
    };
    const lines = items.map(function (x) {
      return { key: 'L' + (lineSeq++), id: x.id, qty: x.qty, options: defaultOptionsOf(x.id) };
    });
    const productOf = function (id) { return catMap[id] || BIZ.domain.CATALOG_BY_ID[id]; };
    const optionGroupsOf = function (id) { return domain.optionGroupsOf(productOf(id)); };
    const lineAmount = function (ln) {
      const p = productOf(ln.id);
      return p ? p.price * ln.qty : 0;
    };

    const isActivityService = lines.every(function (x) { return productOf(x.id) && productOf(x.id).category === '社区活动服务'; });
    const zoneStores = Object.keys(BIZ.catalog.STORE_ZONES || {});
    const deptStores = zoneStores.length ? zoneStores : (me.stores || []);

    let destType = 'store';
    let destStore = isDept
      ? ((me.role === 'central' ? deptStores[0] : (me.stores || [])[0]) || deptStores[0] || '公司总部')
      : (cart.store || (me.stores || [])[0]);
    if (!isDept && (me.stores || []).indexOf(destStore) < 0) destStore = me.stores[0];

    const dftDate = (function () {
      const d = new Date();
      d.setDate(d.getDate() + 2);
      const p = function (n) { return n < 10 ? '0' + n : n; };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    })();

    function lastOrderContact(storeName, isDeptFlow) {
      const list = (state.orders || []).filter(function (o) {
        if (['cancelled', 'rejected'].indexOf(o.status) >= 0) return false;
        if (!o.phone && !o.address) return false;
        if (isDeptFlow) return o.purchaseType === 'department' && String(o.submittedBy || '') === String(me.id || '');
        return o.purchaseType !== 'department' && o.store === storeName;
      }).sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
      return list[0] || null;
    }

    const hint = cart.reorderHint && (isDept || cart.reorderHint.store === destStore)
      ? cart.reorderHint
      : lastOrderContact(destStore, isDept);

    const form = {
      receiver: (hint && (hint.receiver || hint.manager)) || me.name,
      phone: (hint && hint.phone) || '',
      address: (hint && hint.address) || (isDept ? '公司总部收货区（演示地址）' : destStore + ' 收货区（演示地址）'),
      addressId: '',
      touched: false,
      purpose: isActivityService ? '社区活动执行服务' : (isDept ? '部门日常采购' : '门店日常运营'),
      due: dftDate,
      note: '',
      overReason: ''
    };

    /* 收货地址通讯录：共享模式走服务端，演示模式落本机 localStorage */
    const ADDR_KEY = ((window.APP_CONFIG && APP_CONFIG.prefix) || 'anju_h5_') + 'addresses';
    function localAddresses() {
      try { const a = JSON.parse(localStorage.getItem(ADDR_KEY) || '[]'); return Array.isArray(a) ? a : []; }
      catch (e) { return []; }
    }
    function writeLocalAddresses(list) {
      try { localStorage.setItem(ADDR_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
    }
    function localDecorate(r) {
      return Object.assign({}, r, { editable: true, owner: r.owner || me.id, isDefault: !!r.isDefault });
    }
    function addressCall(path, body) {
      if (window.Remote && Remote.enabled && Remote.addressRequest) return Remote.addressRequest(path || '', body);
      const list = localAddresses();
      const now = new Date().toISOString();
      if (!path) return Promise.resolve({ addresses: list.map(localDecorate) });
      if (path === '/delete') {
        writeLocalAddresses(list.filter(function (a) { return a.id !== String(body.id || ''); }));
        return Promise.resolve({ ok: true });
      }
      if (path === '/default') {
        list.forEach(function (a) { a.isDefault = a.id === String(body.id || ''); });
        writeLocalAddresses(list);
        return Promise.resolve({ address: localDecorate(list.find(function (a) { return a.isDefault; }) || {}) });
      }
      const shared = me.role === 'central' && body.scope === 'shared' ? 'shared' : 'mine';
      if (path === '/update') {
        let hit = null;
        list.forEach(function (a) {
          if (a.id !== body.id) return;
          a.name = body.name; a.phone = body.phone; a.address = body.address;
          a.label = body.label || ''; a.store = body.store || ''; a.scope = shared; a.isDefault = shared === 'mine' && !!body.isDefault;
          a.updatedAt = now; hit = a;
        });
        if (hit && hit.isDefault) list.forEach(function (a) { if (a.id !== hit.id && a.scope === 'mine') a.isDefault = false; });
        writeLocalAddresses(list);
        return Promise.resolve({ address: localDecorate(hit || {}) });
      }
      const rec = {
        id: 'A-local-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7),
        owner: me.id, name: body.name, phone: body.phone, address: body.address,
        label: body.label || '', store: body.store || '', scope: shared, isDefault: shared === 'mine' && !!body.isDefault,
        createdAt: now, updatedAt: now
      };
      if (rec.isDefault) list.forEach(function (a) { if (a.scope === 'mine') a.isDefault = false; });
      list.push(rec);
      writeLocalAddresses(list);
      return Promise.resolve({ address: localDecorate(rec) });
    }
    function validPhone(s) { return /^\+?[0-9\s()-]{6,25}$/.test(String(s || '').trim()); }
    function applyAddress(rec) {
      if (!rec) return;
      form.receiver = rec.name || '';
      form.phone = rec.phone || '';
      form.address = rec.address || '';
      form.addressId = rec.id || '';
      const r = root.querySelector('#f-receiver'); if (r) r.value = form.receiver;
      const p = root.querySelector('#f-phone'); if (p) p.value = form.phone;
      const a = root.querySelector('#f-address'); if (a) a.value = form.address;
      form.touched = true;
      if (refreshAddressCurrent) refreshAddressCurrent();
    }

    // 印刷品定制信息：按物料 id 存尺寸/工艺/画面文件引用
    const CUSTOM_CATEGORY = '印刷品物料';
    const customItems = items.filter(function (x) {
      const p = catMap[x.id] || BIZ.domain.CATALOG_BY_ID[x.id];
      return p && p.category === CUSTOM_CATEGORY;
    });
    const customs = {};
    customItems.forEach(function (x) {
      const prev = cart.reorderCustoms && cart.reorderCustoms[x.id];
      customs[x.id] = {
        sourceMode: (prev && prev.sourceMode) || 'standard',
        size: (prev && prev.size) || '',
        craft: (prev && prev.craft) || '',
        cloudLink: (prev && prev.cloudLink) || (function () {
          try { return localStorage.getItem('anju_last_cloud_' + (storeName || me.id)) || ''; } catch (e) { return ''; }
        })(),
        uploads: (prev && Array.isArray(prev.uploads)) ? prev.uploads.slice() : []
      };
    });

    const SIZE_PRESETS = ['按标准规格', 'A4', 'A3', '60×80cm', '80×180cm 易拉宝'];
    const MODE_OPTIONS = [
      { key: 'standard', label: '沿用标准画面' },
      { key: 'upload', label: '上传文件 / 网盘' },
      { key: 'later', label: '先下单，中台补传' }
    ];

    function customHtml() {
      if (!customItems.length) return '';
      return '<div class="card card-pad mt12">' +
        '<div class="section-title mb12">画面定制信息<span class="tiny muted" style="font-weight:400;margin-left:6px">默认沿用标准画面，有定制需求可按需填写</span></div>' +
        customItems.map(function (x) {
          const p = catMap[x.id] || BIZ.domain.CATALOG_BY_ID[x.id];
          const c = customs[x.id];
          const isUpload = c.sourceMode === 'upload';
          const isLater = c.sourceMode === 'later';
          return '<div class="custom-item" data-cid="' + UI.esc(x.id) + '" style="border:1px solid var(--line);border-radius:var(--radius);padding:12px;margin-bottom:10px">' +
            '<div class="between"><span style="font-weight:600">' + UI.esc(p.name) + ' ×' + x.qty + '</span>' +
              '<span class="pill">印刷品</span></div>' +
            '<div class="field" style="margin-top:10px"><div class="label">画面来源</div>' +
              '<div class="chips" style="margin:4px 0 0">' +
                MODE_OPTIONS.map(function (m) {
                  return '<button type="button" class="chip' + (c.sourceMode === m.key ? ' on' : '') + '" data-cmode="' + UI.esc(x.id) + '" data-val="' + m.key + '">' + m.label + '</button>';
                }).join('') +
              '</div>' +
              '<div class="tiny muted mt4" data-cmode-hint="' + UI.esc(x.id) + '">' +
                (isLater ? '提交后由中台审批人在审批或订单详情页补传最终定稿文件。'
                  : isUpload ? '支持直接上传（≤30MB 随邮件发出），超大文件建议填网盘链接。'
                  : '沿用公司标准画面，无需上传文件；如需替换门店名称/电话请在下方备注。') +
              '</div>' +
            '</div>' +
            '<div data-cupload-box="' + UI.esc(x.id) + '" style="display:' + (isUpload ? 'block' : 'none') + '">' +
              '<div class="field"><div class="label">画面 / 制作文件<span class="tiny muted" style="font-weight:400">（自动识别 JPG/PNG 预览图与 AI/PSD/PDF 源文件）</span></div>' +
                '<label class="btn ghost sm" style="display:inline-flex;cursor:pointer">上传画面 / 源文件' +
                  '<input type="file" data-cfile="' + UI.esc(x.id) + '" accept=".jpg,.jpeg,.png,.pdf,.ai,.psd,.tif,.tiff" multiple style="display:none"></label>' +
                '<div class="custom-files" data-clist="' + UI.esc(x.id) + '"></div>' +
                '<div class="tiny" data-cwarn="' + UI.esc(x.id) + '" style="color:var(--bad);margin-top:4px;display:none"></div>' +
              '</div>' +
              '<div class="field"><div class="label">网盘链接 / 提取码<span class="tiny muted" style="font-weight:400">（超过 30MB 大文件推荐填写，随邮件发给供应商）</span></div>' +
                '<input class="input" data-ccloud="' + UI.esc(x.id) + '" maxlength="240" placeholder="例如 https://pan.baidu.com/s/xxx 提取码 1234" value="' + UI.esc(c.cloudLink) + '"></div>' +
            '</div>' +
            '<div class="field"><div class="label">画面尺寸<span class="tiny muted" style="font-weight:400">（选填，可点选常用规格）</span></div>' +
              '<input class="input" data-csize="' + UI.esc(x.id) + '" maxlength="80" placeholder="例如 60cm×40cm 或 A3 横版" value="' + UI.esc(c.size) + '">' +
              '<div class="chips" style="margin:6px 0 0">' +
                SIZE_PRESETS.map(function (sp) {
                  return '<button type="button" class="chip" data-csize-preset="' + UI.esc(x.id) + '" data-val="' + UI.esc(sp) + '">' + UI.esc(sp) + '</button>';
                }).join('') +
              '</div>' +
            '</div>' +
            '<div class="field" style="margin-bottom:0"><div class="label">修改 / 工艺备注<span class="tiny muted" style="font-weight:400">（选填）</span></div>' +
              '<input class="input" data-ccraft="' + UI.esc(x.id) + '" maxlength="200" placeholder="例如：替换门店名称与联系电话、常规覆哑膜" value="' + UI.esc(c.craft) + '"></div>' +
          '</div>';
        }).join('') +
      '</div>';
    }

    function renderCustomFiles(cid) {
      const host = root.querySelector('[data-clist="' + cid + '"]');
      if (!host) return;
      const c = customs[cid];
      host.innerHTML = c.uploads.map(function (u, i) {
        const url = (window.Remote && Remote.enabled && Remote.fileUrl) ? Remote.fileUrl(u.uploadId) : '#';
        return '<div class="between" style="padding:5px 0;border-bottom:1px dashed var(--line-2)">' +
          '<span class="tiny"><a href="' + url + '" target="_blank" rel="noopener">' + UI.esc(u.name) + '</a>' +
            ' <span class="muted">' + (u.kind === 'source' ? '源文件' : '预览图') + ' · ' + Math.ceil(u.size / 1024) + 'KB</span></span>' +
          '<button type="button" data-cdel="' + i + '" data-cid="' + UI.esc(cid) + '" style="border:0;background:none;color:var(--bad);font-size:12px;padding:2px 4px;cursor:pointer">移除</button></div>';
      }).join('');
      const warnEl = root.querySelector('[data-cwarn="' + cid + '"]');
      if (warnEl) {
        const sourceBytes = c.uploads.filter(function (u) { return u.kind === 'source'; })
          .reduce(function (s, u) { return s + (Number(u.size) || 0); }, 0);
        if (sourceBytes > 30 * 1024 * 1024) {
          warnEl.textContent = '源文件已超过邮件附件 30MB 上限，建议改填下方网盘链接发给供应商。';
          warnEl.style.display = 'block';
        } else {
          warnEl.style.display = 'none';
        }
      }
    }

    // 一张订单只能含同一类物料合同：按审批类型判断，不同类型必须分开下单。
    const approvalTypes = [];
    items.forEach(function (x) {
      const p = catMap[x.id] || BIZ.domain.CATALOG_BY_ID[x.id];
      if (!p) return;
      const t = domain.approvalTypeOfItem(p);
      if (approvalTypes.indexOf(t) < 0) approvalTypes.push(t);
    });
    const hasMixedApprovalType = approvalTypes.length > 1;
    const mixedTypeLabels = approvalTypes.map(function (t) {
      return domain.APPROVAL_TYPE_LABEL[t] || t;
    }).join('、');
    // 增值服务：门店采购后自行售卖创收，不占预算；同样先过战区，再由中台指定人审批
    const isRevenue = !isDept && items.length > 0 && items.every(function (x) {
      const p = catMap[x.id] || BIZ.domain.CATALOG_BY_ID[x.id];
      return !!(p && (p.businessType === 'revenue' || p.category === '增值服务'));
    });
    // 信息分层：门店只看本店预算，机动池/预算核算阈值/合同口径只给中台看
    const showInternal = !isDept && me.role === 'central';

    function quoteOf() {
      if (isDept) {
        const dq = domain.computeDepartmentQuote(state, lines);
        return {
          total: dq.total,
          overBudget: dq.overCap,
          hardOver: dq.overCap,
          contractRows: dq.contractRows,
          tierLabel: '部门采购（合同上限）',
          pathText: dq.overCap
            ? '超出所选供应商框架合同剩余可用总额，请缩减数量或在中台操作台调整合同总额'
            : (me.role === 'central' ? '运营管理部自采（合同额度内），提交后直接发送供应商' : '部门采购（合同额度内），提交后由运营管理部统一确认'),
          maxSupport: null
        };
      }
      try {
        return domain.computeQuote(state, { store: destStore, items: lines });
      } catch (e) {
        return { error: e.message };
      }
    }

    // 行级操作：选颜色/尺码、增减数量、拆行、移除
    function bindLineTools(host) {
      const lineOf = function (key) { return lines.filter(function (x) { return x.key === key; })[0]; };
      host.querySelectorAll('[data-optkey]').forEach(function (el) {
        el.onchange = function () {
          const ln = lineOf(el.dataset.optkey);
          if (!ln) return;
          ln.options[el.dataset.okey] = el.value;
          renderQuote();
        };
      });
      host.querySelectorAll('[data-lplus]').forEach(function (b) {
        b.onclick = function () {
          const ln = lineOf(b.dataset.lplus);
          if (!ln) return;
          if (ln.qty >= 9999) { UI.toast('单行最多 9999 件', 'error'); return; }
          ln.qty += 1;
          renderQuote();
        };
      });
      host.querySelectorAll('[data-lminus]').forEach(function (b) {
        b.onclick = function () {
          const ln = lineOf(b.dataset.lminus);
          if (!ln) return;
          if (ln.qty <= 1) { UI.toast('数量不能小于 1，需要去掉请点「移除」', 'error'); return; }
          ln.qty -= 1;
          renderQuote();
        };
      });
      // 数量可直接填写：回车或失焦时提交，避免每敲一个字符就重绘明细区抢走焦点
      host.querySelectorAll('[data-lqty]').forEach(function (el) {
        el.onchange = function () {
          const ln = lineOf(el.dataset.lqty);
          if (!ln) return;
          const raw = String(el.value || '').trim();
          const next = Number(raw);
          if (!/^[0-9]+$/.test(raw) || !Number.isSafeInteger(next) || next < 1 || next > 9999) {
            UI.toast('单行数量需为 1 至 9999 的整数', 'error');
            el.value = ln.qty;
            return;
          }
          if (next === ln.qty) return;
          ln.qty = next;
          renderQuote();
        };
      });
      host.querySelectorAll('[data-lsplit]').forEach(function (b) {
        b.onclick = function () {
          const ln = lineOf(b.dataset.lsplit);
          if (!ln) return;
          if (lines.length >= 160) { UI.toast('一张订单最多 160 行', 'error'); return; }
          lines.push({ key: 'L' + (lineSeq++), id: ln.id, qty: 1, options: defaultOptionsOf(ln.id) });
          renderQuote();
        };
      });
      host.querySelectorAll('[data-ldel]').forEach(function (b) {
        b.onclick = function () {
          const idx = lines.findIndex(function (x) { return x.key === b.dataset.ldel; });
          if (idx < 0) return;
          lines.splice(idx, 1);
          if (!lines.length) {
            UI.toast('清单已空，请回采购下单重新选择', 'good');
            App.go('/catalog');
            return;
          }
          renderQuote();
        };
      });
    }

    function renderQuote() {
      const q = quoteOf();
      const host = root.querySelector('#quote');
      const submitBtn = root.querySelector('#btn-submit');
      const overWrap = root.querySelector('#over-reason-wrap');
      // 本单涉及的供应商，用于展示增值服务对应的合同额度
      const distinctSuppliers = [];
      lines.forEach(function (ln) {
        const p = productOf(ln.id);
        if (p && p.supplier && distinctSuppliers.indexOf(p.supplier) < 0) distinctSuppliers.push(p.supplier);
      });
      const lineHtml = lines.map(function (ln) {
        const p = productOf(ln.id);
        const groups = optionGroupsOf(ln.id);
        const optHtml = groups.map(function (g) {
          const cur = ln.options[g.key] || '';
          const def = g.defaultValue || '';
          // 选填项把默认值（随机）放在第一项，色卡里重复的不再列一遍
          const choices = g.values.filter(function (v) { return !def || v !== def; });
          const first = g.required
            ? '<option value="">请选择' + UI.esc(g.label) + '</option>'
            : '<option value="' + UI.esc(def) + '"' + (!cur || cur === def ? ' selected' : '') + '>' +
              (def ? UI.esc(def) : '不选') + '（默认）</option>';
          const ctrl = g.values.length
            ? '<select class="select" data-optkey="' + UI.esc(ln.key) + '" data-okey="' + UI.esc(g.key) + '" style="height:34px;min-height:34px;font-size:13px;padding:0 26px 0 10px;width:auto;min-width:130px">' +
                first +
                choices.map(function (v) {
                  return '<option value="' + UI.esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + UI.esc(v) + '</option>';
                }).join('') + '</select>'
            : '<input class="input" data-optkey="' + UI.esc(ln.key) + '" data-okey="' + UI.esc(g.key) + '" value="' + UI.esc(cur) + '" placeholder="' + (def ? '不选默认' + UI.esc(def) : '填写' + UI.esc(g.label)) + '" style="height:34px;font-size:13px;max-width:190px">';
          return '<div style="display:flex;align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap;width:100%">' +
            '<span class="tiny muted" style="min-width:36px">' + UI.esc(g.label) + (g.required ? ' *' : '') + '</span>' + ctrl +
            (g.hint ? '<span class="tiny muted">' + UI.esc(g.hint) + '</span>' : '') + '</div>';
        }).join('');
        return '<div class="item-line" data-lkey="' + UI.esc(ln.key) + '" style="flex-wrap:wrap">' +
          '<span class="nm">' + UI.esc(p.name) + '<small>' + UI.esc(p.spec || '') + '</small></span>' +
          '<span class="qty-edit"><span class="tiny muted">×</span>' +
            '<input class="qty-input" type="number" inputmode="numeric" min="1" max="9999" step="1" ' +
            'data-lqty="' + UI.esc(ln.key) + '" value="' + ln.qty + '" aria-label="数量，可直接填写"></span>' +
          '<span class="amt">¥' + UI.money(lineAmount(ln)) + '</span>' +
          optHtml +
          '<div style="width:100%;display:flex;gap:6px;justify-content:flex-end;margin-top:6px;flex-wrap:wrap">' +
            '<button type="button" class="btn ghost xs" data-lminus="' + UI.esc(ln.key) + '">－</button>' +
            '<button type="button" class="btn ghost xs" data-lplus="' + UI.esc(ln.key) + '">＋</button>' +
            (groups.length ? '<button type="button" class="btn ghost xs" data-lsplit="' + UI.esc(ln.key) + '">再加一种' + UI.esc(groups[0].label) + '</button>' : '') +
            (lines.length > 1 ? '<button type="button" class="btn ghost xs" data-ldel="' + UI.esc(ln.key) + '">移除</button>' : '') +
          '</div>' +
        '</div>';
      }).join('');
      if (!q || q.error) {
        host.innerHTML =
          '<div class="between" style="margin-bottom:4px"><span class="section-title">商品明细</span>' +
            '<span class="tiny muted">' + lines.length + ' 行 / ' + lines.reduce(function (s, x) { return s + x.qty; }, 0) + ' 件</span></div>' +
          lineHtml +
          '<div class="alert mt8">' + UI.icon('alert', 'sm') + '<span>' + UI.esc(q ? q.error : '试算失败') + '</span></div>';
        if (submitBtn) {
          submitBtn.disabled = true;
          submitBtn.textContent = hasMixedApprovalType ? '物料类型不一致' : '请先补全商品选项';
        }
        bindLineTools(host);
        return;
      }
      if (hasMixedApprovalType) {
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '物料类型不一致'; }
      } else if (submitBtn) {
        submitBtn.disabled = !!q.hardOver;
        submitBtn.textContent = q.hardOver ? (isDept ? '超出合同上限' : '超出可核定上限') : '提交订单';
      }
      if (overWrap) {
        overWrap.style.display = (!isDept && q.overBudget && !q.hardOver) ? 'block' : 'none';
      }

      const catRows = (!isDept && q.budgetItems && q.budgetItems.length)
        ? '<div class="cat-split">' + q.budgetItems.map(function (r) {
            const pct = r.budget > 0 ? Math.min(100, Math.round(r.total / r.budget * 100)) : 0;
            return '<div class="cat-line">' +
              '<div class="between"><span class="cat-name">' + UI.budgetPill(r.key, r.name) + '</span>' +
                '<span class="cat-amt' + (r.overBudget ? ' red' : '') + '">¥' + UI.money(r.total) + '</span></div>' +
              '<div class="bar" style="height:4px"><i class="' + (r.overBudget ? 'bad' : ('tone-' + r.key)) + '" style="width:' + Math.min(100, pct) + '%"></i></div>' +
              '<div class="tiny muted mt4">该科目可用 ¥' + UI.money(r.usable) +
                (r.overBudget ? ' · 超 ¥' + UI.money(r.over) : '') + '</div>' +
            '</div>';
          }).join('') + '</div>'
        : '';

      const revenueContracts = (isRevenue && !q.error)
        ? (function () {
            const sums = domain.contractSummary(state).filter(function (c) { return distinctSuppliers.indexOf(c.supplier) >= 0; });
            if (!sums.length) return '';
            return '<div class="cat-split">' + sums.map(function (c) {
              const pct = c.total > 0 ? Math.min(100, Math.round(c.used / c.total * 100)) : 0;
              return '<div class="cat-line">' +
                '<div class="between"><span class="cat-name">' + UI.esc(c.supplier) + ' 合同额度</span>' +
                  '<span class="cat-amt">剩余 ¥' + UI.money(c.remaining) + '</span></div>' +
                '<div class="bar" style="height:4px"><i style="width:' + pct + '%"></i></div>' +
                '<div class="tiny muted mt4">合同总额 ¥' + UI.money(c.total) + ' · 已用 ¥' + UI.money(c.used) + ' · 本单从中扣除</div>' +
              '</div>';
            }).join('') + '</div>';
          })()
        : '';

      const contractRows = (isDept && q.contractRows && q.contractRows.length)
        ? '<div class="cat-split">' + q.contractRows.map(function (r) {
            const pct = r.total > 0 ? Math.min(100, Math.round((r.used + r.apply) / r.total * 100)) : 0;
            return '<div class="cat-line">' +
              '<div class="between"><span class="cat-name">' + UI.esc(r.supplier) + ' 合同额度</span>' +
                '<span class="cat-amt' + (r.overCap ? ' red' : '') + '">本次 ¥' + UI.money(r.apply) + '</span></div>' +
              '<div class="bar" style="height:4px"><i class="' + (r.overCap ? 'bad' : '') + '" style="width:' + pct + '%"></i></div>' +
              '<div class="tiny muted mt4">合同总额 ¥' + UI.money(r.total) + ' · 剩余可用 ¥' + UI.money(r.remaining) +
                (r.overCap ? ' · 超出上限 ¥' + UI.money(r.over) : '') + '</div>' +
            '</div>';
          }).join('') + '</div>'
        : '';

      host.innerHTML =
        '<div class="between" style="margin-bottom:4px"><span class="section-title">商品明细</span>' +
          '<span class="tiny muted">' + lines.length + ' 行 / ' + lines.reduce(function (s, x) { return s + x.qty; }, 0) + ' 件</span></div>' +
        lineHtml +
        catRows +
        revenueContracts +
        contractRows +
        '<div class="divider"></div>' +
        '<div class="kv"><span class="k">订单金额</span><span class="v num money" style="font-size:18px">¥' + UI.money(q.total) + '</span></div>' +
        (!isDept && !isRevenue
          ? '<div class="kv"><span class="k">科目可用额度</span><span class="v num">¥' + UI.money(q.available) + '<span class="tiny muted">（房间数 × 科目系数）</span></span></div>' +
            (showInternal
              ? '<div class="kv"><span class="k">可核定上限</span><span class="v num">¥' + UI.money(q.maxSupport) + '<span class="tiny muted">（门店额度 + 机动池）</span></span></div>'
              : '') +
            (q.overBudget
              ? '<div class="kv"><span class="k" style="color:var(--bad)">超出可用</span><span class="v num money red">¥' + UI.money(q.overAmount) + '</span></div>'
              : '') +
            (showInternal && q.splitUpgraded
              ? '<div class="kv"><span class="k">近' + q.splitDays + '天本店累计</span><span class="v num">¥' + UI.money(q.cumulativeTotal) + '<span class="tiny muted">（仅用于预算核算，不改变审批链）</span></span></div>'
              : '')
          : '') +
        '<div class="kv"><span class="k">审批路径</span><span class="v">' +
          '<span class="pill ' + (q.hardOver ? 'bad' : q.overBudget ? 'warn' : 'info') + '">' + UI.esc(showInternal ? q.tierLabel : (q.storeView ? q.storeView.tierLabel : q.tierLabel)) + '</span>' +
          '<div class="tiny muted mt4">' + UI.esc(showInternal ? q.pathText : (q.storeView ? q.storeView.pathText : q.pathText)) + '</div></span></div>' +
        (q.hardOver
          ? '<div class="alert mt8">' + UI.icon('alert', 'sm') +
            '<span>' + (isDept ? '已超过供应商合同总额上限，无法直接提交，请缩减数量或由中台调整合同额度' : (showInternal ? '超过「科目额度 + 机动池」可核定上限，无法提交，请拆分下单或转专项采购' : (q.storeView ? q.storeView.hardHint : '本单超出门店可下单范围，请缩减数量或拆分下单'))) + '</span></div>'
          : '') +
        (hasMixedApprovalType
          ? '<div class="alert mt8" style="border-color:var(--bad);color:var(--bad)">' + UI.icon('alert', 'sm') +
              '<span><b>本单混用了不同物料合同：' + UI.esc(mixedTypeLabels) + '</b>' +
              '<span class="tiny" style="display:block;margin-top:2px">一张订单只能含同一类物料，请返回采购目录按物料类型分开下单，各自审批。</span></span></div>'
          : '');

      bindLineTools(host);
    }

    const destOptions = isDept
      ? ['公司总部'].concat(deptStores)
      : (me.stores || []);

    root.innerHTML =
      customHtml() +
      '<div class="card card-pad">' +
        '<div class="section-title mb12">收货信息</div>' +
        (isDept
          ? '<div class="field"><div class="label">配送地点</div>' +
              '<div class="radio-cards">' +
                '<label class="radio-card' + (destType === 'store' ? ' on' : '') + '" data-dtype="store">' +
                  '<span class="rd"></span><span class="grow"><span>配送到门店</span><span class="d">门店收货并验收</span></span></label>' +
                '<label class="radio-card' + (destType === 'office' ? ' on' : '') + '" data-dtype="office">' +
                  '<span class="rd"></span><span class="grow"><span>配送到公司总部</span><span class="d">由采购部门验收</span></span></label>' +
              '</div></div>' +
            '<div class="field" id="dest-field"></div>'
          : '<div class="field"><div class="label">收货门店</div>' +
              '<select class="select" id="f-store">' + (me.stores || []).map(function (s) {
                return '<option' + (s === destStore ? ' selected' : '') + '>' + UI.esc(s) + '</option>';
              }).join('') + '</select></div>') +
        '<div class="field" style="border:1px solid var(--line-2);border-radius:10px;padding:9px 10px;background:var(--bg-2)">' +
          '<div class="between"><span class="label" style="margin:0">常用收货地址</span>' +
            '<button class="btn ghost sm" type="button" id="btn-address-book">从通讯录选择</button></div>' +
          '<div class="tiny muted mt4" id="addr-current">可复用已保存的联系人、电话和地址，也可以直接手动填写</div></div>' +
        '<div class="field-row">' +
          '<div class="field"><div class="label">收货人<span class="req">*</span></div>' +
            '<input class="input" id="f-receiver" value="' + UI.esc(form.receiver) + '" maxlength="20"></div>' +
          '<div class="field"><div class="label">联系电话<span class="req">*</span></div>' +
            '<input class="input" id="f-phone" value="' + UI.esc(form.phone) + '" maxlength="25" placeholder="手机或办公电话"></div>' +
        '</div>' +
        '<div class="field"><div class="label">' + (isActivityService ? '期望活动日期' : '期望到货') + '</div>' +
          '<input class="input" id="f-due" type="date" min="' + UI.todayStr() + '" value="' + form.due + '"></div>' +
        '<div class="field"><div class="label">' + (isActivityService ? '活动地点' : '收货地址') + '<span class="req">*</span></div>' +
          '<input class="input" id="f-address" value="' + UI.esc(form.address) + '" maxlength="180" placeholder="楼栋 / 门牌 / 收货点"></div>' +
        '<label class="check" style="margin-top:-4px"><input type="checkbox" id="chk-save-address">' +
          '<span>把这次填写的联系人、电话和地址保存到常用通讯录</span></label>' +
        '<div class="field"><div class="label">采购用途</div>' +
          '<input class="input" id="f-purpose" value="' + UI.esc(form.purpose) + '" maxlength="40"></div>' +
        '<div class="field"><div class="label">备注</div>' +
          '<textarea class="textarea" id="f-note" maxlength="200" placeholder="选填，例如活动时间、摆放要求"></textarea></div>' +
        '<div class="field" id="over-reason-wrap" style="display:none"><div class="label" style="color:var(--bad)">超预算说明<span class="req">*</span></div>' +
          '<textarea class="textarea" id="f-over-reason" maxlength="160" placeholder="本单超出科目可用额度，请填写至少4个字的超预算原因，供战区与运营管理部核定"></textarea></div>' +
      '</div>' +

      '<div class="card card-pad mt12" id="quote"></div>' +

      '<div class="actionbar">' +
        '<button class="btn ghost" id="btn-draft">存草稿</button>' +
        '<button class="btn primary" id="btn-submit" style="flex:1.6">提交订单</button>' +
      '</div>' +
      '<div class="action-spacer"></div>' +

      '<div class="tiny muted" style="text-align:center;padding:4px 0 12px">提交后先由战区负责人审核，再由中台按物料类型审批，通过后发送供应商；演示数据仅保存在本机</div>';

    if (isDept) {
      const field = root.querySelector('#dest-field');
      function renderDest() {
        const opts = destType === 'office' ? ['公司总部'] : deptStores;
        if (destType === 'office') destStore = '公司总部';
        else if (opts.indexOf(destStore) < 0) destStore = opts[0];
        field.innerHTML = '<div class="label">' + (destType === 'office' ? '收货地点' : '收货门店') + '</div>' +
          '<select class="select" id="f-dest">' + opts.map(function (s) {
            return '<option' + (s === destStore ? ' selected' : '') + '>' + UI.esc(s) + '</option>';
          }).join('') + '</select>';
        field.querySelector('#f-dest').onchange = function (e) {
          destStore = e.target.value;
          form.touched = false;
          form.addressId = '';
          prefillForStore();
          if (!form.addressId) {
            form.address = destType === 'office' ? '公司总部收货区（演示地址）' : destStore + ' 收货区（演示地址）';
            root.querySelector('#f-address').value = form.address;
          }
          renderQuote();
        };
      }
      renderDest();

      root.querySelectorAll('[data-dtype]').forEach(function (el) {
        el.addEventListener('click', function () {
          destType = el.dataset.dtype;
          root.querySelectorAll('[data-dtype]').forEach(function (x) {
            x.classList.toggle('on', x.dataset.dtype === destType);
          });
          renderDest();
          renderQuote();
        });
      });
    } else {
      const sel = root.querySelector('#f-store');
      sel.onchange = function () {
        destStore = sel.value;
        form.touched = false;
        form.addressId = '';
        prefillForStore();
        if (!form.addressId) {
          const prev = lastOrderContact(destStore, false);
          form.address = (prev && prev.address) || (destStore + ' 收货区（演示地址）');
          if (prev && prev.receiver) {
            form.receiver = prev.receiver;
            root.querySelector('#f-receiver').value = form.receiver;
          }
          if (prev && prev.phone) {
            form.phone = prev.phone;
            root.querySelector('#f-phone').value = form.phone;
          }
          root.querySelector('#f-address').value = form.address;
        }
        renderQuote();
      };
    }

    root.querySelector('#f-due').min = UI.todayStr();
    renderQuote();

    // ---- 常用收货地址通讯录 ----
    function refreshAddressCurrent() {
      const host = root.querySelector('#addr-current');
      if (!host) return;
      host.textContent = form.addressId
        ? '已选用通讯录：' + form.receiver + ' · ' + form.phone + ' · ' + form.address
        : '可复用已保存的联系人、电话和地址，也可以直接手动填写';
    }
    refreshAddressCurrent();

    ['#f-receiver', '#f-phone', '#f-address'].forEach(function (sel) {
      const el = root.querySelector(sel);
      if (!el) return;
      el.addEventListener('input', function () {
        form.touched = true;
        form.addressId = '';
        refreshAddressCurrent();
      });
    });

    function openAddressBook() {
      const mask = document.createElement('div');
      mask.className = 'mask';
      let list = [];
      let editingId = '';
      document.body.appendChild(mask);
      function close() { if (mask.parentNode) mask.parentNode.removeChild(mask); }
      function addressOf(id) { return (list || []).find(function (a) { return a.id === id; }); }
      function render() {
        const body = mask.querySelector('#ab-body');
        const formHtml =
          '<div class="card card-pad" style="margin-bottom:12px">' +
            '<div class="section-title mb12" id="ab-form-title">新增收货地址</div>' +
            '<div class="field-row">' +
              '<div class="field"><div class="label">收货人<span class="req">*</span></div><input class="input" id="ab-name" maxlength="20" placeholder="联系人姓名"></div>' +
              '<div class="field"><div class="label">联系电话<span class="req">*</span></div><input class="input" id="ab-phone" maxlength="25" placeholder="手机或办公电话"></div>' +
            '</div>' +
            '<div class="field"><div class="label">收货地址<span class="req">*</span></div><textarea class="textarea" id="ab-address" maxlength="180" rows="2" placeholder="楼栋 / 门牌 / 收货点"></textarea></div>' +
            '<div class="field-row">' +
              '<div class="field"><div class="label">归属门店（选填）</div><select class="select" id="ab-store"><option value="">不指定</option>' +
                (me.stores || []).map(function (s) { return '<option value="' + UI.esc(s) + '">' + UI.esc(s) + '</option>'; }).join('') +
              '</select></div>' +
              '<div class="field"><div class="label">标签（选填）</div><input class="input" id="ab-label" maxlength="12" placeholder="如 门店 / 总部 / 仓库"></div>' +
              (me.role === 'central'
                ? '<div class="field"><div class="label">可见范围</div><select class="select" id="ab-scope"><option value="mine">仅自己使用</option><option value="shared">全员共享收货点</option></select></div>'
                : '') +
            '</div>' +
            '<label class="check"><input type="checkbox" id="ab-default"><span>设为我的默认地址</span></label>' +
            '<button class="btn primary sm" type="button" id="ab-save" style="width:100%;margin-top:8px">保存地址</button>' +
          '</div>';
        function group(title, scope) {
          const rows = list.filter(function (a) { return a.scope === scope; });
          if (!rows.length) return '<div class="tiny muted mb12">' + title + '：暂无</div>';
          return '<div class="section-title mb8">' + title + '</div>' + rows.map(function (a) {
            const btn = function (attr, text, cls) {
              return '<button class="btn ' + cls + ' sm" type="button" ' + attr + '="' + UI.esc(a.id) + '">' + text + '</button>';
            };
            return '<div class="id-card" style="align-items:flex-start;margin-bottom:8px">' +
              '<div class="grow"><div class="nm">' + UI.esc(a.name) +
                (a.isDefault ? ' <span class="pill info" style="font-size:10px">默认</span>' : '') + '</div>' +
                '<div class="ds">' + UI.esc(a.phone) + ' · ' + UI.esc(a.label || (a.scope === 'shared' ? '共享收货点' : '常用地址')) +
                  (a.store ? ' · ' + UI.esc(a.store) : '') + '</div>' +
                '<div class="ds">' + UI.esc(a.address) + '</div></div>' +
              '<div style="display:flex;flex-direction:column;gap:4px;flex:0 0 auto">' +
                btn('data-ab-use', '选用', 'primary') +
                (a.editable ? btn('data-ab-edit', '编辑', 'ghost') : '') +
                (a.editable && a.scope === 'mine' && !a.isDefault ? btn('data-ab-default', '设默认', 'ghost') : '') +
                (a.editable ? btn('data-ab-del', '删除', 'ghost') : '') +
              '</div></div>';
          }).join('') + '<div class="divider"></div>';
        }
        body.innerHTML = formHtml +
          group('我的常用地址', 'mine') +
          (list.some(function (a) { return a.scope === 'shared'; }) ? group('全员共享收货点', 'shared') : '');

        body.querySelectorAll('[data-ab-use]').forEach(function (b) {
          b.onclick = function () { applyAddress(addressOf(b.dataset.abUse)); close(); UI.toast('已填入通讯录地址', 'good'); };
        });
        body.querySelectorAll('[data-ab-edit]').forEach(function (b) {
          b.onclick = function () {
            const a = addressOf(b.dataset.abEdit);
            if (!a) return;
            editingId = a.id;
            body.querySelector('#ab-name').value = a.name || '';
            body.querySelector('#ab-phone').value = a.phone || '';
            body.querySelector('#ab-address').value = a.address || '';
            body.querySelector('#ab-label').value = a.label || '';
            const storeSel = body.querySelector('#ab-store');
            if (storeSel) storeSel.value = a.store || '';
            body.querySelector('#ab-default').checked = !!a.isDefault;
            const scope = body.querySelector('#ab-scope');
            if (scope) scope.value = a.scope || 'mine';
            body.querySelector('#ab-form-title').textContent = '编辑收货地址';
            body.scrollTop = 0;
          };
        });
        body.querySelectorAll('[data-ab-default]').forEach(function (b) {
          b.onclick = function () {
            addressCall('/default', { id: b.dataset.abDefault }).then(reload).catch(function (e) { UI.toast(e.message, 'error'); });
          };
        });
        body.querySelectorAll('[data-ab-del]').forEach(function (b) {
          b.onclick = function () {
            if (!window.confirm('确定删除这条收货地址吗？')) return;
            addressCall('/delete', { id: b.dataset.abDel }).then(reload).catch(function (e) { UI.toast(e.message, 'error'); });
          };
        });
        body.querySelector('#ab-save').onclick = function () {
          const scopeEl = body.querySelector('#ab-scope');
          const payload = {
            name: body.querySelector('#ab-name').value.trim(),
            phone: body.querySelector('#ab-phone').value.trim(),
            address: body.querySelector('#ab-address').value.trim(),
            label: body.querySelector('#ab-label').value.trim(),
            store: body.querySelector('#ab-store') ? body.querySelector('#ab-store').value : '',
            scope: scopeEl ? scopeEl.value : 'mine',
            isDefault: !!body.querySelector('#ab-default').checked
          };
          if (!payload.name || !payload.address) { UI.toast('请填写收货人和收货地址', 'error'); return; }
          if (!validPhone(payload.phone)) { UI.toast('联系电话格式不正确', 'error'); return; }
          const call = editingId
            ? addressCall('/update', Object.assign({ id: editingId }, payload))
            : addressCall('', payload);
          const btn = body.querySelector('#ab-save');
          btn.disabled = true;
          call.then(function () { editingId = ''; return reload(); })
            .then(function () { UI.toast('地址已保存，可随时选用', 'good'); })
            .catch(function (e) { btn.disabled = false; UI.toast(e.message, 'error'); });
        };
      }
      function reload() {
        return addressCall('').then(function (d) {
          list = d.addresses || [];
          render();
        });
      }
      mask.innerHTML =
        '<div class="sheet"><div class="sheet-head">' +
          '<div class="sheet-title">收货地址通讯录</div>' +
          '<div class="sheet-sub">选择已保存的联系人、电话和地址；也可在这里新增常用地址</div>' +
          '<button class="btn ghost sm sheet-close" type="button" id="ab-close">关闭</button>' +
        '</div><div class="sheet-body" id="ab-body"><div class="tiny muted">读取中...</div></div>' +
        '<div class="sheet-foot"><button class="btn ghost" type="button" id="ab-cancel">关闭</button></div></div>';
      mask.addEventListener('click', function (e) { if (e.target === mask) close(); });
      mask.querySelector('#ab-close').onclick = close;
      mask.querySelector('#ab-cancel').onclick = close;
      reload().catch(function (e) { UI.toast('读取地址失败：' + e.message, 'error'); close(); });
    }

    const btnBook = root.querySelector('#btn-address-book');
    if (btnBook) btnBook.onclick = openAddressBook;

    let savedAddresses = [];
    // 门店预置：优先用"归属门店 = 当前收货门店"的地址（我的优先，其次共享），
    // 没有再用个人默认地址。用户手动改过收货信息后不再自动覆盖。
    function prefillForStore() {
      if (form.touched) return;
      const pool = savedAddresses || [];
      const byStore = pool.filter(function (a) { return a.store && a.store === destStore; });
      const pick = byStore.filter(function (a) { return a.scope === 'mine'; })[0] || byStore[0]
        || pool.find(function (a) { return a.isDefault && a.scope === 'mine'; });
      if (pick) applyAddress(pick);
    }
    addressCall('').then(function (d) {
      savedAddresses = d.addresses || [];
      prefillForStore();
    }).catch(function () { /* 演示模式或网络异常时保持手填 */ });

    // ---- 印刷品定制信息交互 ----
    let uploading = 0;
    root.querySelectorAll('[data-csize]').forEach(function (el) {
      el.oninput = function () { customs[el.dataset.csize].size = el.value; };
    });
    root.querySelectorAll('[data-ccraft]').forEach(function (el) {
      el.oninput = function () { customs[el.dataset.ccraft].craft = el.value; };
    });
    root.querySelectorAll('[data-ccloud]').forEach(function (el) {
      el.oninput = function () {
        customs[el.dataset.ccloud].cloudLink = el.value;
        try { localStorage.setItem('anju_last_cloud_' + (storeName || me.id), el.value.trim()); } catch (e) { /* ignore */ }
      };
    });
    customItems.forEach(function (x) { renderCustomFiles(x.id); });
    root.querySelectorAll('[data-cfile]').forEach(function (el) {
      el.onchange = function () {
        const cid = el.dataset.cfile;
        const files = Array.prototype.slice.call(el.files || []);
        if (!files.length) return;
        if (!window.Remote || !Remote.enabled) { UI.toast('演示模式不支持上传画面文件，请在共享模式（服务端）下下单', 'error'); el.value = ''; return; }
        uploading++;
        const btn = root.querySelector('#btn-submit');
        if (btn) { btn.disabled = true; btn.textContent = '上传中…'; }
        Promise.all(files.map(function (f) {
          const kind = /\.(ai|psd|pdf|tif|tiff)$/i.test(f.name) ? 'source' : 'preview';
          return Remote.uploadFile(f, kind).then(function (rec) {
            customs[cid].uploads.push({
              uploadId: rec.id, name: rec.name, ext: rec.ext,
              kind: rec.kind, size: rec.size
            });
          });
        })).then(function () {
          renderCustomFiles(cid);
          uploading--;
          if (!uploading && btn) { btn.disabled = false; btn.textContent = '提交订单'; renderQuote(); }
        }).catch(function (e) {
          uploading--;
          UI.toast('上传失败：' + e.message, 'error');
          if (!uploading && btn) { btn.disabled = false; btn.textContent = '提交订单'; renderQuote(); }
        });
        el.value = '';
      };
    });
    root.addEventListener('click', function (e) {
      const modeBtn = e.target.closest('[data-cmode]');
      if (modeBtn) {
        const cid = modeBtn.dataset.cmode;
        const val = modeBtn.dataset.val;
        customs[cid].sourceMode = val;
        root.querySelectorAll('[data-cmode="' + cid + '"]').forEach(function (b) {
          b.classList.toggle('on', b.dataset.val === val);
        });
        const box = root.querySelector('[data-cupload-box="' + cid + '"]');
        if (box) box.style.display = val === 'upload' ? 'block' : 'none';
        const hintEl = root.querySelector('[data-cmode-hint="' + cid + '"]');
        if (hintEl) {
          hintEl.textContent = val === 'later'
            ? '提交后由中台审批人在审批或订单详情页补传最终定稿文件。'
            : val === 'upload'
              ? '支持直接上传（≤30MB 随邮件发出），超大文件建议填网盘链接。'
              : '沿用公司标准画面，无需上传文件；如需替换门店名称/电话请在下方备注。';
        }
        return;
      }
      const presetBtn = e.target.closest('[data-csize-preset]');
      if (presetBtn) {
        const cid = presetBtn.dataset.csizePreset;
        const val = presetBtn.dataset.val;
        customs[cid].size = val;
        const inp = root.querySelector('[data-csize="' + cid + '"]');
        if (inp) inp.value = val;
        return;
      }
      const del = e.target.closest('[data-cdel]');
      if (!del) return;
      const cid = del.dataset.cid;
      const idx = Number(del.dataset.cdel);
      const u = customs[cid].uploads[idx];
      if (u && window.Remote && Remote.enabled && Remote.deleteFile) Remote.deleteFile(u.uploadId);
      customs[cid].uploads.splice(idx, 1);
      renderCustomFiles(cid);
    });

    function readForm() {
      const overEl = root.querySelector('#f-over-reason');
      const saveEl = root.querySelector('#chk-save-address');
      return {
        receiver: root.querySelector('#f-receiver').value.trim(),
        phone: root.querySelector('#f-phone').value.trim(),
        address: root.querySelector('#f-address').value.trim(),
        addressId: form.addressId,
        saveAddress: !!(saveEl && saveEl.checked),
        purpose: root.querySelector('#f-purpose').value.trim() || '门店日常运营',
        due: root.querySelector('#f-due').value || '',
        note: root.querySelector('#f-note').value.trim(),
        overReason: overEl ? overEl.value.trim() : ''
      };
    }

    function validate(f) {
      if (!f.receiver) return '请填写收货人';
      if (f.receiver.length > 20) return '收货人姓名过长';
      if (!f.phone) return '请填写联系电话，便于供应商联系收货';
      if (!validPhone(f.phone)) return '联系电话格式不正确';
      if (!f.address) return '请填写收货地址';
      if (f.address.length > 180) return '地址过长，请精简';
      if (f.due && f.due < UI.todayStr()) return '期望到货日期不能早于今天';
      const q = quoteOf();
      if (q && q.hardOver) {
        return isDept ? '已超出供应商合同总额上限，无法提交' : '本单超出门店可下单范围，请缩减数量或拆分下单';
      }
      if (!isDept && q && q.overBudget && (!f.overReason || f.overReason.length < 4)) {
        return '本单超出科目可用额度，请填写至少 4 个字的超预算说明';
      }
      if (uploading) return '画面文件仍在上传中，请稍候';
      // 印刷品尺寸 / 预览图 / 源文件均为选填，不再阻断下单。
      return '';
    }

    root.querySelector('#btn-submit').onclick = function () {
      const f = readForm();
      const bad = validate(f);
      if (bad) { UI.toast(bad, 'error'); return; }

      const btn = root.querySelector('#btn-submit');
      btn.disabled = true;
      function submitNow() {
        try {
          if (isDept) {
            const res = App.mutate(function (st, ses) {
              return BIZ.domain.createDepartmentOrders(st, ses, {
                purpose: f.purpose,
                note: f.note,
                destinations: [{
                  type: destType,
                  name: destType === 'office' ? '公司总部' : destStore,
                  address: f.address,
                  receiver: f.receiver,
                  phone: f.phone,
                  items: lines,
                  customs: customs
                }]
              });
            });
            Store.clearCart(me.id);
            UI.toast('已提交 ' + res.orders.length + ' 个配送点，共 ¥' + UI.money(res.total), 'good');
            App.go('/order/' + res.orders[0].id);
          } else {
            const res = App.mutate(function (st, ses) {
              return BIZ.domain.createStoreOrder(st, ses, {
                store: destStore,
                details: f,
                items: lines,
                customs: customs
              });
            });
            Store.clearCart(me.id);
            const createdOrders = (res && res.orders && res.orders.length) ? res.orders : [res.order];
            const nowIso = new Date().toISOString();
            Store.appendAudit(createdOrders.map(function (o) {
              return {
                orderId: o.id, kind: 'submit', stage: 'submit', decision: '提交订单',
                role: me.name, from: '', to: o.status,
                note: '门店采购 ' + (o.items || []).length + ' 项，金额 ¥' + UI.money(o.total),
                at: nowIso
              };
            }));
            UI.toast('已提交，金额 ¥' + UI.money(createdOrders[0].total), 'good');
            App.go('/order/' + createdOrders[0].id);
          }
        } catch (e) {
          btn.disabled = false;
          btn.textContent = '提交订单';
          UI.toast(e.message, 'error', 2800);
        }
      }
      if (f.saveAddress && !f.addressId) {
        btn.textContent = '保存地址…';
        addressCall('', { name: f.receiver, phone: f.phone, address: f.address, label: '常用', isDefault: false })
          .then(function (d) { form.addressId = d.address && d.address.id; submitNow(); })
          .catch(function (e) {
            btn.disabled = false;
            btn.textContent = '提交订单';
            UI.toast('保存地址失败：' + e.message, 'error');
          });
      } else {
        submitNow();
      }
    };

    root.querySelector('#btn-draft').onclick = function () {
      const f = readForm();
      const now = new Date().toISOString();
      const draft = {
        id: 'DR-' + Date.now().toString(36),
        actorId: me.id,
        actorName: me.name,
        lines: Object.assign({}, cart.lines),
        store: destStore,
        destType: destType,
        details: f,
        amount: items.reduce(function (s, x) {
          const p = catMap[x.id] || BIZ.domain.CATALOG_BY_ID[x.id];
          return s + (p ? p.price : 0) * x.qty;
        }, 0),
        count: items.length,
        updatedAt: now
      };
      Store.saveDraft(draft);
      UI.toast('已存入草稿箱', 'good');
    };
  };
})(window.Views);
