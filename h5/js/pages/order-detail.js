/* 订单详情：审批进度、商品、流转记录与可执行动作（履约环节不在门店端展示） */
(function (Views) {
  function findOrder(state, me, id) {
    return BIZ.domain.visibleOrders(state, me).filter(function (o) { return o.id === id; })[0];
  }

  Views.order = function (root, r, ctx) {
    const domain = BIZ.domain;
    const me = ctx.me;
    const state = ctx.state;
    const id = r.params[0];
    const order = findOrder(state, me, id);

    if (!order) {
      root.innerHTML = UI.empty('🔒', '订单不存在或无权查看', '请确认订单号，或切换为对应门店/部门身份');
      return;
    }

    const pendingApprovals = domain.pendingApprovals(state, me).some(function (o) { return o.id === order.id; });
    // 门店单先经战区审核，该阶段也应允许提交人撤销（与小程序一致）
    const canCancel = (me.role === 'store' || me.role === 'department') &&
      order.submittedBy === me.id &&
      !order.mailSentAt &&
      ['order-review', 'budget-region', 'budget-central', 'amount-approval', 'central-approval', 'revenue-approval', 'supplier', 'dept-approval'].indexOf(order.status) >= 0;
    const canReorder = BIZ.perm.can(me, 'order.create');
    const canReceipt = (me.role === 'central' || domain.canAcceptOrder(order, me)) &&
      ['supplier', 'preparing', 'delivering', 'delivered', 'partial'].indexOf(order.status) >= 0;
    const isAdmin = !!(BIZ.perm && typeof BIZ.perm.isAdmin === 'function' && BIZ.perm.isAdmin(me));
    const canClose = me.role === 'central' &&
      ['supplier', 'preparing'].indexOf(order.status) >= 0 &&
      (!order.mailSentAt || isAdmin ||
        String(order.approvalAssignee || '') === String(me.id || '') ||
        String(order.revenueApprover || '') === String(me.id || '') ||
        String(order.submittedBy || '') === String(me.id || ''));

    const steps = UI.stepsOf(order);
    // 流转记录以服务端审计为准（共享模式）：本地乐观写入的假流水不会污染历史。
    // demo 模式无服务端审计，仍用本地缓存。
    const remoteAudits = (state.serverAudit || []).filter(function (a) {
      return a && String(a.orderId || '') === String(order.id || '');
    });
    const audits = (window.Remote && Remote.enabled && state.serverAudit
      ? remoteAudits
      : Store.listAudit(order.id).slice()
    ).sort(function (a, b) {
      return String(a.at || '').localeCompare(String(b.at || ''));
    });

    const heroMeta = [
      order.purchaseType === 'department' ? ('部门 · ' + (order.department || '')) : order.store,
      '提交人 ' + (order.manager || ''),
      BIZ.fmt.fullTime(order.createdAt) || order.created
    ];

    root.innerHTML =
      '<div class="detail-hero">' +
        '<div class="st">' + UI.icon('box', 'sm') + UI.statusPill(order.status) +
        '</div>' +
        '<div class="id">' + UI.esc(order.id) +
          '<button class="icon-btn plain" id="copy-id" style="color:var(--muted);width:26px;height:26px;vertical-align:2px" title="复制单号">' + UI.icon('copy', 'xs') + '</button>' +
        '</div>' +
        '<div class="amt">¥' + UI.money(order.total) + '<small>含 ' + (order.items || []).length + ' 种商品</small></div>' +
        '<div class="meta">' + heroMeta.map(function (t) { return '<span>' + UI.esc(t) + '</span>'; }).join('') + '</div>' +
        '<div class="steps">' + steps.map(function (s) {
          return '<div class="step' + (s.done ? ' done' : '') + (s.active ? ' active' : '') + '"><i></i><span>' + s.label + '</span></div>';
        }).join('') + '</div>' +
      '</div>' +

      (order.status === 'cancelled' && order.closeReason
        ? '<div class="alert mt12">' + UI.icon('alert', 'sm') + '<span>' + UI.esc(order.closeReason) + '</span></div>'
        : '') +
      (order.status === 'rejected' && order.rejectReason
        ? '<div class="alert mt12">' + UI.icon('alert', 'sm') + '<span>驳回原因：' + UI.esc(order.rejectReason) + '</span></div>'
        : '') +
      (order.deliveryIssues && order.deliveryIssues.length
        ? '<div class="alert mt12">' + UI.icon('alert', 'sm') + '<span>到货异常：' + UI.esc(order.deliveryIssues[order.deliveryIssues.length - 1].note) + '</span></div>'
        : '') +

      '<div class="card card-pad mt12">' +
        '<div class="section-title mb8">单据信息</div>' +
        '<div class="kv"><span class="k">收货地点</span><span class="v">' + UI.esc(order.store || '') + '</span></div>' +
        '<div class="kv"><span class="k">收货人</span><span class="v">' + UI.esc(order.receiver || '') + (order.phone ? ' · ' + UI.esc(order.phone) : '') + '</span></div>' +
        '<div class="kv"><span class="k">地址</span><span class="v">' + UI.esc(order.address || '') + '</span></div>' +
        '<div class="kv"><span class="k">用途</span><span class="v">' + UI.esc(order.purpose || '') + '</span></div>' +
        ((order.tracking && order.tracking.trackingNo) || (me.role === 'central' && ['cancelled', 'rejected'].indexOf(order.status) < 0)
          ? '<div class="kv"><span class="k">物流单号</span><span class="v">' +
              (order.tracking && order.tracking.trackingNo
                ? (UI.esc((order.tracking.carrier || '快递') + ' · ' + order.tracking.trackingNo) +
                   ' <button class="btn ghost xs" type="button" id="copy-tracking" style="margin-left:6px">复制</button>')
                : '<span class="muted">暂未录入</span>') +
              (me.role === 'central' && ['cancelled', 'rejected'].indexOf(order.status) < 0
                ? ' <button class="btn ghost xs" type="button" id="btn-edit-tracking" style="margin-left:6px">' + (order.tracking && order.tracking.trackingNo ? '修改' : '录入单号') + '</button>'
                : '') +
            '</span></div>'
          : '') +
        (order.note ? '<div class="kv"><span class="k">备注</span><span class="v">' + UI.esc(order.note) + '</span></div>' : '') +
        (order.overReason ? '<div class="kv"><span class="k">超预算说明</span><span class="v">' + UI.esc(order.overReason) + '</span></div>' : '') +
        (order.shortClosed ? '<div class="kv"><span class="k">短收结案</span><span class="v">' + UI.esc(order.shortClosed.reason) + '</span></div>' : '') +
        (order.budgetApplied && order.budgetTransfer
          ? '<div class="kv"><span class="k">追加预算</span><span class="v">¥' + UI.money(order.budgetTransfer) + '（从机动池核定）</span></div>'
          : '') +
        (order.groupId
          ? '<div class="kv"><span class="k">采购批次</span><span class="v mono">' + UI.esc(order.groupId) + '</span></div>'
          : '') +
      '</div>' +

      '<div class="card card-pad mt12">' +
        '<div class="between mb8"><span class="section-title">商品明细</span>' +
          '<span class="tiny muted">' + (order.items || []).length + ' 种</span></div>' +
        (order.items || []).map(function (x) {
          const bk = UI.budgetKeyOf(x);
          const c = (order.customs && order.customs[x.id]) || null;
          const cParts = [];
          if (c) {
            if (c.sourceMode === 'standard') cParts.push('沿用标准画面');
            else if (c.sourceMode === 'later') cParts.push('待中台补传定稿');
            if (c.size) cParts.push('尺寸 ' + c.size);
            if (c.craft) cParts.push(c.craft);
            if (c.cloudLink) cParts.push('网盘 ' + c.cloudLink);
            if (c.uploads && c.uploads.length) cParts.push('附件 ' + c.uploads.length + ' 个');
          }
          return '<div class="item-line"><span class="nm">' + UI.esc(BIZ.domain.lineDisplayName(x)) +
            ' <span class="item-tag tone-' + bk + '">' + UI.esc(BIZ.budget.SHORT[bk] || '') + '</span>' +
            '<small>' + UI.esc(x.spec || '') + ' · ' + UI.esc(x.supplier || '') +
              (cParts.length ? ' · ' + UI.esc(cParts.join('；')) : '') + '</small></span>' +
            '<span class="qty">×' + x.qty + '</span>' +
            '<span class="amt">¥' + UI.money(Number(x.price || 0) * Number(x.qty || 0)) + '</span></div>';
        }).join('') +
        '<div class="divider"></div>' +
        '<div class="between"><span class="small muted">合计</span><span class="money" style="font-size:17px">¥' + UI.money(order.total) + '</span></div>' +
      '</div>' +

      '<div class="card card-pad mt12">' +
        '<div class="section-title mb12">流转记录</div>' +
        (audits.length
          ? '<div class="timeline">' + audits.map(function (a) {
              const bad = /驳回|撤销|关闭|无法接单|异常/.test(a.decision || '');
              return '<div class="tl-item' + (bad ? ' bad' : ' on') + '">' +
                '<div class="tl-t">' + UI.esc(a.decision || '') + '</div>' +
                '<div class="tl-d">' + UI.esc(a.role || '') + (a.note ? ' · ' + UI.esc(a.note) : '') + '</div>' +
                '<div class="tl-time">' + UI.esc(BIZ.fmt.fullTime(a.at)) + '</div></div>';
            }).join('') + '</div>'
          : '<div class="timeline">' +
              '<div class="tl-item on"><div class="tl-t">提交订单</div>' +
                '<div class="tl-d">' + UI.esc(order.manager || '') + ' · ' + UI.esc(order.purpose || '') + '</div>' +
                '<div class="tl-time">' + UI.esc(BIZ.fmt.fullTime(order.createdAt)) + '</div></div>' +
              (order.supplierSentAt
                ? '<div class="tl-item on"><div class="tl-t">已发送供应商</div>' +
                    '<div class="tl-time">' + UI.esc(BIZ.fmt.fullTime(order.supplierSentAt)) + '</div></div>'
                : '') +
            '</div>') +
      '</div>' +

      '<div class="actionbar">' +
        (canReorder ? '<button class="btn ' + (order.status === 'rejected' ? 'primary' : 'ghost') + '" id="btn-reorder">' + (order.status === 'rejected' ? '修改后重提' : '再次下单') + '</button>' : '') +
        (canCancel ? '<button class="btn danger" id="btn-cancel">撤销</button>' : '') +
        (canClose ? '<button class="btn danger" id="btn-close">关闭订单</button>' : '') +
        (canReceipt ? '<button class="btn ghost" id="btn-report-issue">反馈异常</button>' : '') +
        (canReceipt ? '<button class="btn primary" id="btn-confirm-receipt">确认已收货</button>' : '') +
        (pendingApprovals ? '<button class="btn primary" id="btn-approve">去审批</button>' : '') +
        (!canReorder && !canCancel && !canClose && !canReceipt && !pendingApprovals
          ? '<button class="btn ghost" style="flex:1" onclick="history.back()">返回</button>'
          : '') +
      '</div>' +
      '<div class="action-spacer"></div>';

    const copyBtn = root.querySelector('#copy-id');
    if (copyBtn) copyBtn.onclick = function () { UI.copy(order.id); };

    const copyTrackBtn = root.querySelector('#copy-tracking');
    if (copyTrackBtn && order.tracking) copyTrackBtn.onclick = function () { UI.copy(order.tracking.trackingNo); };

    const editTrackBtn = root.querySelector('#btn-edit-tracking');
    if (editTrackBtn) editTrackBtn.onclick = function () {
      UI.sheet({
        title: '录入 / 修改物流单号 · ' + order.id,
        sub: '保存后门店在订单详情页即可看到快递公司与单号。',
        body: '<div class="field"><div class="label">快递公司</div>' +
          '<input class="input" id="tr-carrier" maxlength="40" placeholder="例如：顺丰速运" value="' + UI.esc((order.tracking && order.tracking.carrier) || '顺丰速运') + '"></div>' +
          '<div class="field"><div class="label">快递单号<span class="req">*</span></div>' +
          '<input class="input" id="tr-no" maxlength="80" placeholder="请输入快递单号" value="' + UI.esc((order.tracking && order.tracking.trackingNo) || '') + '"></div>',
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '保存', cls: 'primary', onClick: function (s) {
              const carrier = (s.body.querySelector('#tr-carrier').value || '').trim();
              const trackingNo = (s.body.querySelector('#tr-no').value || '').trim();
              if (!trackingNo) { UI.toast('请填写快递单号', 'error'); return false; }
              try {
                App.mutate(function (st, ses) {
                  return BIZ.domain.importTrackingBatch(st, ses, { rows: [{ orderId: order.id, carrier: carrier, trackingNo: trackingNo }] });
                }, {
                  confirmFlow: true,
                  onDone: function (err) {
                    if (err) UI.toast(err, 'error', 3000);
                    else UI.toast('物流单号已保存', 'good');
                  }
                });
              } catch (e) { UI.toast(e.message, 'error', 2800); return false; }
            } }
        ]
      });
    };

    const receiptBtn = root.querySelector('#btn-confirm-receipt');
    if (receiptBtn) receiptBtn.onclick = function () {
      UI.confirm({
        title: '确认已收到全部货物？',
        sub: '确认后订单将标记为「已完成」，无需再拍照或逐品填数量。',
        okText: '确认已收货'
      }).then(function (ok) {
        if (!ok) return;
        try {
          App.mutate(function (st, ses) { return BIZ.domain.confirmReceipt(st, ses, { orderId: order.id }); }, {
            confirmFlow: true,
            onDone: function (err) {
              if (err) UI.toast(err, 'error', 3000);
              else UI.toast('已确认收货，订单已完成', 'good');
            }
          });
        } catch (e) { UI.toast(e.message, 'error', 2600); }
      });
    };

    const issueBtn = root.querySelector('#btn-report-issue');
    if (issueBtn) issueBtn.onclick = function () {
      UI.sheet({
        title: '反馈到货异常 · ' + order.id,
        sub: '提交后系统将自动发送异常邮件通知供应商与运营管理部。',
        body: '<div class="field"><div class="label">异常说明<span class="req">*</span></div>' +
          '<textarea class="textarea" id="issue-note" maxlength="300" placeholder="例如：少发 2 箱抽纸，或外箱破损"></textarea></div>',
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '提交并通知供应商', cls: 'primary', onClick: function (s) {
              const note = (s.body.querySelector('#issue-note').value || '').trim();
              try {
                App.mutate(function (st, ses) { return BIZ.domain.reportDeliveryIssue(st, ses, { orderId: order.id, note: note }); }, {
                  confirmFlow: true,
                  onDone: function (err) {
                    if (err) UI.toast(err, 'error', 3000);
                    else UI.toast('已记录异常并通知供应商', 'good');
                  }
                });
              } catch (e) { UI.toast(e.message, 'error', 2800); return false; }
            } }
        ]
      });
    };

    const reorder = root.querySelector('#btn-reorder');
    if (reorder) reorder.onclick = function () {
      const catMap = domain.catalogMapOf(state);
      const validItems = [];
      let skipped = 0;
      let priceChanged = 0;
      (order.items || []).forEach(function (x) {
        const p = catMap[x.id] || BIZ.domain.CATALOG_BY_ID[x.id];
        if (!p || p.deleted || p.enabled === false || !domain.canActorBuyItem(p, me)) { skipped++; return; }
        if (Math.abs(Number(p.price || 0) - Number(x.price || 0)) > 0.009) priceChanged++;
        validItems.push({ product: p, qty: Number(x.qty || 1) });
      });
      if (!validItems.length) {
        UI.toast('原订单商品已全部下架或删除，无法再次下单', 'error');
        return;
      }
      const cart = Store.loadCart(me.id);
      cart.lines = cart.lines || {};
      const orderType = domain.approvalTypeOfItem(validItems[0].product);
      const hasOtherType = Object.keys(cart.lines).some(function (cid) {
        if (!(cart.lines[cid] > 0)) return false;
        const cp = catMap[cid] || BIZ.domain.CATALOG_BY_ID[cid];
        return cp && domain.approvalTypeOfItem(cp) !== orderType;
      });
      const applyReorder = function (clearOld) {
        const isRejected = order.status === 'rejected';
        if (clearOld || isRejected) cart.lines = {};
        validItems.forEach(function (v) {
          cart.lines[v.product.id] = Math.min(9999, (cart.lines[v.product.id] || 0) + v.qty);
        });
        if (order.purchaseType !== 'department') cart.store = order.store;
        cart.reorderHint = {
          store: order.store || '',
          receiver: order.receiver || '',
          phone: order.phone || '',
          address: order.address || ''
        };
        cart.reorderCustoms = order.customs ? JSON.parse(JSON.stringify(order.customs)) : null;
        Store.saveCart(me.id, cart);
        UI.toast(skipped ? ('已载入 ' + validItems.length + ' 项（已跳过 ' + skipped + ' 项下架商品）') : (isRejected ? '已载入原订单与定制信息，修改后即可重新提交' : '已加入清单，可调整数量后提交'), 'good');
        App.go(isRejected ? '/checkout' : '/catalog');
      };
      if (hasOtherType) {
        UI.confirm({
          title: '替换当前采购清单？',
          sub: '当前清单中有其他类型的物料，是否清空后载入原订单商品？',
          okText: '清空并载入'
        }).then(function (ok) { if (ok) applyReorder(true); });
      } else {
        applyReorder(false);
      }
    };

    const closeBtn = root.querySelector('#btn-close');
    if (closeBtn) closeBtn.onclick = function () {
      UI.sheet({
        title: '关闭订单 ' + order.id + '？',
        sub: order.mailSentAt ? '该订单已邮件发送给供应商，关闭后将自动发送取消通知邮件并释放预算占用。' : '关闭后将释放预算占用并留下审计记录。',
        body: '<div class="field"><div class="label">关闭原因（选填）</div>' +
          '<input class="input" id="close-reason" maxlength="120" placeholder="例如：门店需求变更，已通知供应商取消"></div>',
        actions: [
          { label: '取消', cls: 'ghost' },
          { label: '确认关闭', cls: 'danger', onClick: function (s) {
              const reason = (s.body.querySelector('#close-reason').value || '').trim();
              try {
                App.mutate(function (st, ses) { return BIZ.domain.closeOrder(st, ses, { orderId: order.id, reason: reason }); }, {
                  confirmFlow: true,
                  onDone: function (err) {
                    if (err) UI.toast(err, 'error', 3000);
                    else UI.toast('已关闭订单', 'good');
                  }
                });
              } catch (e) { UI.toast(e.message, 'error', 2800); return false; }
            } }
        ]
      });
    };

    const cancel = root.querySelector('#btn-cancel');
    if (cancel) cancel.onclick = function () {
      UI.confirm({
        title: '撤销这笔订单？',
        sub: '撤销后占用金额会释放，若已追加预算会退回机动池。',
        okText: '确认撤销',
        danger: true
      }).then(function (ok) {
        if (!ok) return;
        try {
          App.mutate(function (st, ses) { return BIZ.domain.cancelOrder(st, ses, order.id); }, {
            confirmFlow: true,
            onDone: function (err) {
              if (err) UI.toast(err, 'error', 3000);
              else UI.toast('已撤销', 'good');
            }
          });
        } catch (e) { UI.toast(e.message, 'error', 2600); }
      });
    };

    const approve = root.querySelector('#btn-approve');
    if (approve) approve.onclick = function () { App.go('/approvals'); };

  };
})(window.Views);
