export const paymentNames = { wechat: '微信支付', alipay: '支付宝' };
const base = '/api/v1/recharges';

// Keep the API's decimal strings intact for settlement and comparisons.
const pointFormat = new Intl.NumberFormat('zh-CN', {
  useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2,
});
export function formatPoints(value) {
  const amount = pointFormat.format(value);
  return amount === '-0.00' ? '0.00' : amount;
}

export function pointChangeLabel({ state, points }) {
  if (state === 'unreported') return '未扣积分';
  const amount = formatPoints(points);
  if (amount === '0.00' && Number(points) !== 0) {
    return Number(points) < 0 ? '扣费 <0.01 积分' : '入账 <0.01 积分';
  }
  return (Number(points) > 0 ? '+' : '') + amount + ' 积分';
}

export function mountRecharge(cloud, refreshPoints) {
  const $ = id => document.getElementById(id);
  const dialog = $('points-dialog');
  const panel = $('recharge-panel');
  const form = $('recharge-form');
  const amount = $('recharge-yuan');
  const presets = [...form.querySelectorAll('[data-yuan]')];
  const channels = [...form.elements.channel];
  const submit = $('recharge-submit');
  const notice = $('recharge-notice');
  const retry = $('recharge-retry');
  const qr = $('recharge-qr');
  const cashier = $('recharge-cashier');
  const pay = cashier.querySelector('button');
  const check = $('recharge-check');
  const cancel = $('recharge-cancel');
  const storageKey = `leafdraft-recharge/${cloud.user.workspace}`;
  let order, timer, active, attempt;
  let cashierOrder;
  function hidePayment() {
    qr.hidden = cashier.hidden = true;
    qr.removeAttribute('src');
    cashier.querySelector('div').replaceChildren();
  }
  // Keep only the retry key and order details, never a payment QR code.
  try { attempt = JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
  function remember(value) {
    attempt = value;
    try {
      if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
      else sessionStorage.removeItem(storageKey);
    } catch {}
  }

  function estimate() {
    const yuan = amount.validity.valid ? Number(amount.value) : 0;
    for (const button of presets) button.setAttribute('aria-pressed', String(Number(button.dataset.yuan) === yuan));
    $('recharge-estimate').textContent = yuan ? `可得 ${formatPoints(yuan * 10)} 积分` : '请输入 1–1000 的整数';
    submit.disabled = !yuan || !form.elements.channel.value;
    submit.textContent = submit.disabled ? '确认充值' : `确认充值 ¥${yuan}`;
  }

  function showForm(available) {
    form.hidden = false;
    for (const channel of channels) {
      channel.disabled = !available.includes(channel.value);
      channel.closest('label').querySelector('small').hidden = !channel.disabled;
      channel.checked = false;
    }
    const selected = channels.find(item => !item.disabled && item.value === attempt?.channel) || channels.find(item => !item.disabled);
    if (selected) selected.checked = true;
    if (attempt?.amountFen) amount.value = String(attempt.amountFen / 100);
    notice.textContent = selected ? '' : '支付渠道暂未开通，当前无法充值。';
  }

  function showOrder(value) {
    const { state, id, channel, amountFen, points, expiresAt, qrCode } = value;
    const credited = formatPoints(points);
    const settled = state === 'paid' || state === 'closed';
    const expiry = new Date(expiresAt);
    const expired = expiry <= new Date();
    const canPay = state === 'pending' && !expired && qrCode?.startsWith('data:image/png;base64,');
    const canOpen = state === 'pending' && !expired && channel === 'alipay' && value.cashier?.method === 'alipay.trade.page.pay';
    const provider = paymentNames[channel];
    const messages = {
      creating: ['正在准备支付', '请稍候，已有订单无需再次提交。'],
      pending: canOpen ? ['等待支付宝付款', `请在 ${expiry.toLocaleTimeString('zh-CN')} 前完成支付。\n付款后本页会自动更新余额。`] : canPay
        ? [`请用${channel === 'wechat' ? '微信' : provider}扫码支付`, `付款码有效至 ${expiry.toLocaleTimeString('zh-CN')}。\n积分自动到账，请勿重复支付。`]
        : ['正在核对支付结果', '请稍候，已付款请勿再次支付。'],
      closing: ['正在关闭订单', '正在核对支付状态，可能需要等到订单到期。请勿再次支付。'],
      closed: ['订单已关闭', '原订单已失效，可以重新选择金额和支付方式。'],
      paid: ['充值成功', `已到账 ${credited} 积分，可在积分明细中查看。`],
    };
    order = value;
    remember(settled ? null : { id });
    form.hidden = true;
    $('recharge-order').hidden = false;
    $('recharge-order').dataset.state = state;
    const [title, hint] = messages[state];
    if ($('recharge-state').textContent !== title) $('recharge-state').textContent = title;
    $('recharge-hint').textContent = hint;
    $('recharge-total').textContent = `${provider} · ¥${amountFen / 100} · ${credited} 积分`;
    $('recharge-reference').replaceChildren('订单号 ', Object.assign(document.createElement('code'), { textContent: id }));
    qr.hidden = !canPay;
    if (!canPay) qr.removeAttribute('src');
    else if (qr.src !== qrCode) qr.src = qrCode;
    cashier.hidden = !canOpen;
    const fields = cashier.querySelector('div');
    fields.replaceChildren();
    if (canOpen) {
      for (const [name, field] of Object.entries(value.cashier)) {
        if (name !== 'charset') fields.append(Object.assign(document.createElement('input'), { type: 'hidden', name, value: field }));
      }
      pay.disabled = false;
      pay.textContent = cashierOrder === id ? '重新打开同一笔订单' : '前往支付宝收银台';
    }
    cancel.hidden = settled || state === 'closing' || expired;
    check.hidden = settled;
    $('recharge-again').hidden = state !== 'closed';
    if (state === 'paid') refreshPoints();
  }

  async function sync(action = 'load') {
    if (active || panel.hidden) return;
    clearTimeout(timer);
    const controller = active = new AbortController();
    const request = (path, body) => cloud.request(path, {
      method: body ? 'POST' : 'GET', body,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(18_000)]),
    });
    const stale = () => controller.signal.aborted;
    const posting = action === 'create';
    if (action === 'load') {
      order = null;
      $('recharge-order').hidden = form.hidden = true;
      notice.textContent = '正在查询充值订单…';
    } else if (action === 'cancel') {
      hidePayment();
      $('recharge-state').textContent = '正在取消订单…';
      $('recharge-hint').textContent = '请勿继续支付。';
    }
    retry.hidden = true;
    check.disabled = cancel.disabled = $('recharge-choices').disabled = true;
    if (posting) submit.textContent = '正在创建订单…';
    try {
      let result;
      let failure;
      if (posting) {
        const channel = form.elements.channel.value;
        const amountFen = Number(amount.value) * 100;
        if (!attempt?.operationId || attempt.channel !== channel || attempt.amountFen !== amountFen) {
          remember({ channel, amountFen, operationId: crypto.randomUUID() });
        }
        try { result = await request(base, attempt); }
        catch (error) {
          if (stale()) return;
          // A timeout or a second tab can leave an existing, payable order.
          failure = error;
          result = await request(base);
        }
      } else if (action === 'load') {
        result = await request(base);
        if (stale()) return;
        if (!result.order && attempt?.id) {
          // The callback may have arrived while the dialog was closed.
          try { result = await request(`${base}/${encodeURIComponent(attempt.id)}`); }
          catch (error) {
            if (error.status !== 404) throw error;
            if (!stale()) remember(null);
          }
        }
      } else {
        const path = `${base}/${encodeURIComponent(order.id)}`;
        result = action === 'cancel' ? await request(`${path}/cancel`, {}) : await request(path);
      }
      if (stale()) return;
      notice.textContent = '';
      if (result.order) {
        showOrder(result.order);
        if (failure?.status === 409) notice.textContent = '已有待处理订单，请核对金额和支付方式。';
      } else {
        showForm(result.channels);
        if (failure) notice.textContent = failure.status ? failure.message : '未能确认下单结果，请重试。';
      }
    } catch (error) {
      if (stale()) return;
      notice.textContent = error.status ? error.message : '暂时无法确认订单状态，请检查网络，避免重复支付。';
      retry.hidden = Boolean(order);
      if (!order) form.hidden = true;
      else {
        hidePayment();
        $('recharge-state').textContent = '等待核对支付结果';
        $('recharge-hint').textContent = '正在重试，请勿重复支付。';
      }
    } finally {
      if (!stale()) {
        active = null;
        check.disabled = cancel.disabled = $('recharge-choices').disabled = false;
        if (!form.hidden) estimate();
        if (order && !check.hidden) timer = setTimeout(() => sync('check'), 5000);
      }
    }
  }

  function switchPanel(open) {
    clearTimeout(timer);
    active?.abort();
    active = null;
    panel.hidden = $('recharge-back').hidden = !open;
    $('points-history').hidden = $('recharge-open').hidden = open;
    $('points-title').textContent = open ? '积分充值' : '我的积分';
    dialog.scrollTop = 0;
    hidePayment();
    if (open) {
      $('recharge-back').focus();
      sync();
    } else if (dialog.open) {
      $('recharge-open').focus();
      refreshPoints();
    }
  }

  for (const button of presets) button.addEventListener('click', () => {
    amount.value = button.dataset.yuan;
    estimate();
  });
  amount.addEventListener('input', estimate);
  cashier.addEventListener('submit', event => {
    if (cashier.hidden || pay.disabled || order?.state !== 'pending' || new Date(order.expiresAt) <= new Date()) {
      event.preventDefault();
      sync('check');
      return;
    }
    cashierOrder = order.id;
    pay.disabled = true;
    pay.textContent = '等待支付结果…';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!form.hidden && !submit.disabled) sync('create');
  });
  $('recharge-open').addEventListener('click', () => switchPanel(true));
  $('recharge-back').addEventListener('click', () => switchPanel(false));
  retry.addEventListener('click', () => sync());
  $('recharge-again').addEventListener('click', () => sync());
  check.addEventListener('click', () => sync('check'));
  cancel.addEventListener('click', () => sync('cancel'));
  dialog.addEventListener('close', () => switchPanel(false));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !panel.hidden && order && !check.hidden) sync('check');
  });
}
