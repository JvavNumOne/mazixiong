import { randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { HttpError, idempotent, transaction } from './database.mjs';
import { POINT_SCALE } from './points.mjs';
import { wechatGateway } from './pay-wechat.mjs';
import { alipayGateway } from './pay-alipay.mjs';

const active = "state IN ('creating','pending','closing')";
const orderNumber = /^[0-9a-f]{32}$/;
const orderFields = `id, channel, merchant, amount_fen AS "amountFen", points::text AS points, state,
  expires_at AS "expiresAt", checkout`;
const mismatch = () => new HttpError(409, '支付信息与充值订单不一致。');

async function read(client, workspace, id, lock = false) {
  const row = (await client.query(`SELECT ${orderFields} FROM recharge_orders
    WHERE workspace_id=$1 AND id=$2${lock ? ' FOR UPDATE' : ''}`, [workspace, id])).rows[0];
  if (!row) throw new HttpError(404, '找不到充值订单。');
  return row;
}

// Publish a QR only after reserving a stable order number in a committed transaction.
// Store only its ID in the retry cache, never a stale QR or a stale payment state.
async function reserve(pool, workspace, merchant, { operationId, amountFen, channel } = {}) {
  if (typeof operationId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(operationId)) throw new HttpError(400, '请提供有效的充值请求编号。');
  if (!Number.isInteger(amountFen) || amountFen < 100 || amountFen > 100000 || amountFen % 100) {
    throw new HttpError(400, '请充值 1 至 1000 元的整数金额。');
  }
  return transaction(pool, workspace, async client => {
    let created = false;
    const id = await idempotent(client, workspace, 'recharge', operationId, { channel, amountFen }, async () => {
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['recharge/' + workspace]);
      const existing = (await client.query(`SELECT id,channel,amount_fen FROM recharge_orders
        WHERE workspace_id=$1 AND ${active} FOR UPDATE`, [workspace])).rows[0];
      if (existing) {
        if (existing.channel !== channel || existing.amount_fen !== amountFen) {
          throw new HttpError(409, '已有待处理的充值订单，请先支付或关闭原订单。');
        }
        return existing.id;
      }
      const count = await client.query(`SELECT 1 FROM recharge_orders WHERE workspace_id=$1
        AND created_at > now() - interval '1 minute' LIMIT 6`, [workspace]);
      if (count.rowCount >= 6) throw new HttpError(429, '充值请求过于频繁，请稍后再试。');
      const number = randomBytes(16).toString('hex');
      await client.query('INSERT INTO recharge_orders(id,workspace_id,channel,amount_fen,merchant) VALUES($1,$2,$3,$4,$5)',
        [number, workspace, channel, amountFen, merchant]);
      await client.query(`INSERT INTO recharge_routes(id,workspace_id,next_check_at) VALUES($1,$2,now()+interval '45 seconds')`, [number, workspace]);
      created = true;
      return number;
    });
    return { created, order: await read(client, workspace, id) };
  });
}

async function schedule(client, id, seconds) {
  await client.query(`UPDATE recharge_routes SET next_check_at=clock_timestamp()+$2::int * interval '1 second' WHERE id=$1`, [id, seconds]);
}

// The callback and query paths share this transaction. The order lock serializes
// notifications and the wallet update serializes concurrent token settlements.
async function credit(pool, workspace, channel, merchant, payment, queried = false) {
  const { id, amountFen, transactionId } = payment;
  if (payment.state !== 'paid' || !orderNumber.test(id) || !transactionId) throw mismatch();
  return transaction(pool, workspace, async client => {
    const row = await read(client, workspace, id, true);
    if (row.merchant !== merchant || row.channel !== channel || row.amountFen !== amountFen) throw mismatch();
    // A late signed success notification can predate a reversal. Reconfirm
    // a previously closed order with the gateway outside this transaction.
    if (row.state === 'closed' && !queried) return row;
    if (row.state === 'paid') {
      const same = await client.query('SELECT 1 FROM recharge_orders WHERE id=$1 AND transaction_id=$2', [id, transactionId]);
      if (!same.rowCount) throw mismatch();
      return row;
    }
    await client.query(`UPDATE recharge_orders SET state='paid',checkout=NULL,transaction_id=$2,paid_at=clock_timestamp()
      WHERE id=$1`, [id, transactionId]);
    const delta = String(BigInt(row.points) * POINT_SCALE);
    const wallet = (await client.query(`UPDATE point_wallets SET balance=balance+$2 WHERE workspace_id=$1 RETURNING balance`,
      [workspace, delta])).rows[0];
    if (!wallet) throw new Error('积分账户不存在。');
    await client.query(`INSERT INTO point_ledger(workspace_id,kind,state,delta,recharge_id,balance_after,settled_at)
      VALUES ($1,'recharge','settled',$2,$3,$4,clock_timestamp())`, [workspace, delta, id, wallet.balance]);
    await schedule(client, id, null);
    return { ...row, state: 'paid', checkout: null };
  });
}

async function issue(pool, workspace, gateway, order) {
  let checkout;
  try {
    const payload = await gateway.create(order);
    checkout = payload.cashier ? payload : { qrCode: await QRCode.toDataURL(payload, { width: 320, margin: 4, errorCorrectionLevel: 'M' }) };
  } catch {
    // A timeout might mean the gateway already accepted the order. Never retry
    // creation with a new number or assume it failed before checking the trade.
    console.warn('充值预下单未确认', order.channel, order.id);
  }
  return transaction(pool, workspace, async client => {
    const row = await read(client, workspace, order.id, true);
    if (row.state === 'creating') {
      await client.query(`UPDATE recharge_orders SET state=$2,checkout=$3 WHERE id=$1`,
        [order.id, checkout ? 'pending' : 'closing', checkout || null]);
    }
    if (row.state === 'creating' || row.state === 'closing') await schedule(client, order.id, checkout && row.state === 'creating' ? 5 : 0);
    return read(client, workspace, order.id);
  });
}

// Lease one probe across API instances. No transaction stays open during network I/O.
async function claimProbe(pool, workspace, id, cancel) {
  return transaction(pool, workspace, async client => {
    const row = await read(client, workspace, id, true);
    if (row.state === 'paid' || row.state === 'closed') return { row };
    const shouldClose = cancel || row.expiresAt <= new Date();
    if (shouldClose && row.state !== 'closing') {
      await client.query("UPDATE recharge_orders SET state='closing' WHERE id=$1", [id]);
      row.state = 'closing';
      // Shorten a normal polling delay, but respect an in-flight create/query.
      await client.query(`UPDATE recharge_routes SET next_check_at=now() WHERE id=$1
        AND next_check_at <= now()+interval '5 seconds'`, [id]);
    }
    const lease = await client.query(`UPDATE recharge_routes SET next_check_at=now()+interval '45 seconds'
      WHERE id=$1 AND next_check_at <= now() RETURNING id`, [id]);
    if (lease.rowCount && row.state === 'creating') {
      // The original API process may have stopped before saving its response.
      await client.query("UPDATE recharge_orders SET state='closing' WHERE id=$1", [id]);
      row.state = 'closing';
    }
    return { row, check: Boolean(lease.rowCount) };
  });
}

async function inspect(gateway, order) {
  const trade = await gateway.query(order);
  if (trade.state === 'missing') {
    // Alipay may have issued a usable QR without a trade until its first scan.
    // Keep that order exclusive until the payment window plus a safety margin.
    if (!order.checkout || Date.now() > order.expiresAt.getTime() + 60_000) return { state: 'closed' };
  }
  if (order.state === 'closing' && trade.state === 'waiting') {
    try {
      await gateway.close(order);
      return { state: 'closed' };
    } catch {
      // A payment can win the race with cancellation. Recheck the same number.
      return gateway.query(order);
    }
  }
  return trade;
}

export function installRecharges(app, pool, env, fetchImpl) {
  const gateways = new Map();
  for (const [channel, factory] of [['wechat', wechatGateway], ['alipay', alipayGateway]]) {
    try {
      const gateway = factory(env, fetchImpl);
      if (gateway) gateways.set(channel, gateway);
    } catch {
      console.error('充值渠道配置有误，已停用', channel);
    }
  }

  function present(order) {
    if (!order) return null;
    const { merchant, checkout, ...fields } = order;
    const expired = order.expiresAt <= new Date() && ['pending','creating'].includes(order.state);
    const enabled = gateways.get(order.channel)?.merchant === merchant;
    const payable = !expired && enabled && order.state === 'pending';
    return { ...fields, state: expired ? 'closing' : order.state,
      qrCode: payable ? checkout.qrCode ?? null : null, cashier: payable ? checkout.cashier ?? null : null };
  }

  async function reconcile(workspace, id, cancel = false) {
    const { row, check } = await claimProbe(pool, workspace, id, cancel);
    if (!check) return row;
    let trade;
    const gateway = gateways.get(row.channel);
    try {
      if (gateway?.merchant !== row.merchant) throw mismatch();
      trade = await inspect(gateway, row);
    } catch {
      console.warn('暂未确认充值状态，将重试', row.channel, id);
    }
    if (trade?.state === 'paid') {
      if (trade.id !== id) throw mismatch();
      return credit(pool, workspace, row.channel, gateway.merchant, trade, true);
    }
    return transaction(pool, workspace, async client => {
      const current = await read(client, workspace, id, true);
      if (current.state === 'paid' || current.state === 'closed') return current;
      if (trade?.state === 'closed') {
        await client.query("UPDATE recharge_orders SET state='closed',checkout=NULL WHERE id=$1", [id]);
        await schedule(client, id, null);
        return { ...current, state: 'closed', checkout: null };
      }
      await schedule(client, id, trade ? 5 : 20);
      return current;
    });
  }

  app.get('/api/v1/recharges', async request => {
    const workspace = request.user.workspace;
    const current = await transaction(pool, workspace, async client =>
      (await client.query(`SELECT ${orderFields} FROM recharge_orders WHERE workspace_id=$1 AND ${active}`, [workspace])).rows[0]);
    return { channels: [...gateways.keys()], order: present(current) };
  });
  app.post('/api/v1/recharges', { bodyLimit: 2048 }, async request => {
    const workspace = request.user.workspace;
    const gateway = gateways.get(request.body?.channel);
    if (!gateway) throw new HttpError(400, '该支付方式暂未开通。');
    const { order, created } = await reserve(pool, workspace, gateway.merchant, request.body);
    const result = created ? await issue(pool, workspace, gateway, order) : order;
    return { order: present(result) };
  });
  const status = async (request, cancel) => {
    const { id } = request.params;
    if (!orderNumber.test(id)) throw new HttpError(404, '找不到充值订单。');
    return { order: present(await reconcile(request.user.workspace, id, cancel)) };
  };
  app.get('/api/v1/recharges/:id', request => status(request, false));
  app.post('/api/v1/recharges/:id/cancel', { bodyLimit: 1024 }, request => status(request, true));

  // Isolate raw body parsing from the JSON API. Never reserialize signed JSON.
  app.register(async notifications => {
    notifications.removeAllContentTypeParsers();
    notifications.addContentTypeParser(['application/json', 'application/x-www-form-urlencoded'],
      { parseAs: 'buffer' }, (_request, body, done) => done(null, body));
    for (const channel of ['wechat', 'alipay']) {
      notifications.post('/api/v1/payments/' + channel + '/notify', {
        config: { paymentNotification: true }, bodyLimit: 64 * 1024,
      }, async (request, reply) => {
        const failure = code => channel === 'wechat'
          ? reply.code(code).send({ code: 'FAIL', message: '支付通知未确认' })
          : reply.code(code).type('text/plain').send('failure');
        const gateway = gateways.get(channel);
        if (!gateway) return failure(503);
        let trade;
        try {
          const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(request.body);
          trade = await gateway.notify(raw, request.headers);
        } catch { return failure(400); }
        if (!orderNumber.test(trade.id)) return failure(400);
        try {
          const route = (await pool.query('SELECT workspace_id FROM recharge_routes WHERE id=$1', [trade.id])).rows[0];
          if (!route) return failure(404);
          if (trade.state === 'paid') {
            const order = await credit(pool, route.workspace_id, channel, gateway.merchant, trade);
            if (order.state === 'closed') {
              const result = await gateway.query(order);
              if (result.state !== 'paid' || result.id !== trade.id || result.transactionId !== trade.transactionId) throw mismatch();
              await credit(pool, route.workspace_id, channel, gateway.merchant, result, true);
            }
          }
        } catch (error) {
          console.error('充值通知未入账', channel, trade.id, error instanceof HttpError ? error.message : error.code || error.name);
          return failure(error instanceof HttpError || error.code === '23505' ? 409 : 500);
        }
        return channel === 'wechat' ? reply.code(204).send() : reply.type('text/plain').send('success');
      });
    }
  });

  // Durable due times also cover an API restart, lost callbacks and closed tabs.
  async function reconcileDue() {
    const { rows } = await pool.query(`SELECT id,workspace_id FROM recharge_routes WHERE next_check_at<=now()
      ORDER BY next_check_at LIMIT 24`);
    const results = await Promise.allSettled(rows.map(row => reconcile(row.workspace_id, row.id)));
    for (const result of results) {
      if (result.status === 'rejected') console.error('充值对账异常', result.reason.code || result.reason.name);
    }
  }
  let timer, running;
  if (gateways.size) {
    app.addHook('onListen', async () => {
      timer = setInterval(() => {
        running ||= reconcileDue().catch(() => console.error('充值对账暂未完成')).finally(() => { running = null; });
      }, 15_000);
      timer.unref();
    });
    app.addHook('onClose', async () => { clearInterval(timer); await running; });
  }
  return { reconcileDue };
}
