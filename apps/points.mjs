import { HttpError, json, transaction } from './database.mjs';

// One unit is 0.0000001 point. At 10 points/CNY and one million tokens,
// a price in CNY cents per million is exactly the integer unit cost per token.
export const POINT_SCALE = 10_000_000n;
export const SIGNUP_POINTS = 100n;
const flash = [2, 100, 400];
const pro = [15, 450, 1350];
const prices = new Map([
  ['deepseek-flash', flash], ['deepseek-v4-flash', flash],
  ['deepseek-v4-flash-vision-exp', flash], ['deepseek-v4-pro', pro],
]);
const holidays = [
  ['2026-01-01','2026-01-03'], ['2026-02-15','2026-02-23'], ['2026-04-04','2026-04-06'],
  ['2026-05-01','2026-05-05'], ['2026-06-19','2026-06-21'], ['2026-09-25','2026-09-27'], ['2026-10-01','2026-10-07'],
  ['2027-01-01','2027-01-03'], ['2027-02-05','2027-02-13'], ['2027-04-03','2027-04-05'],
  ['2027-05-01','2027-05-05'], ['2027-06-09','2027-06-09'], ['2027-09-15','2027-09-15'], ['2027-10-01','2027-10-07'],
];
const insufficient = '模型调用需要更多积分。请查看余额和本轮用量。';

export function deepseekRates(model, at, extraHolidays = []) {
  const rates = prices.get(model);
  if (!rates) throw new HttpError(503, '模型的人民币价格尚未配置。');
  const china = new Date(at.getTime() + 8 * 3600_000);
  const date = china.toISOString().slice(0, 10);
  const hour = china.getUTCHours();
  const day = china.getUTCDay();
  const holiday = extraHolidays.includes(date) || holidays.some(([start, end]) => start <= date && date <= end);
  const peak = day >= 1 && day <= 5 && !holiday && ((hour >= 9 && hour < 12) || (hour >= 14 && hour < 18));
  const [cachedInput, uncachedInput, output] = rates.map(value => value * (peak ? 2 : 1));
  return { tariff: 'deepseek-cny-2026-12', period: peak ? 'peak' : 'off-peak', cachedInput, uncachedInput, output };
}

const validCount = value => Number.isSafeInteger(value) && value >= 0;
export function usageCost(raw, rates) {
  const input = raw?.prompt_tokens;
  const output = raw?.completion_tokens;
  const reportedCached = raw?.prompt_cache_hit_tokens ?? raw?.prompt_tokens_details?.cached_tokens;
  const reportedUncached = raw?.prompt_cache_miss_tokens;
  if (!validCount(input) || !validCount(output)) return null;
  const cached = reportedCached ?? (validCount(reportedUncached) ? input - reportedUncached : undefined);
  const uncached = reportedUncached ?? input - cached;
  if (!validCount(cached) || !validCount(uncached) || cached + uncached !== input) return null;
  const cost = BigInt(cached) * BigInt(rates.cachedInput) + BigInt(uncached) * BigInt(rates.uncachedInput) + BigInt(output) * BigInt(rates.output);
  return { input, cached, uncached, output, cost };
}

export function pointText(value) {
  const units = BigInt(value);
  const absolute = units < 0n ? -units : units;
  const fraction = String(absolute % POINT_SCALE).padStart(7, '0').replace(/0+$/, '');
  return (units < 0n ? '-' : '') + String(absolute / POINT_SCALE) + (fraction ? '.' + fraction : '');
}

export async function grantSignup(client, workspace) {
  await client.query("SELECT set_config('leafdraft.workspace',$1,true)", [workspace]);
  const units = String(SIGNUP_POINTS * POINT_SCALE);
  const wallet = await client.query('INSERT INTO point_wallets(workspace_id,balance) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING balance', [workspace, units]);
  if (wallet.rowCount) await client.query(`INSERT INTO point_ledger(workspace_id,kind,state,delta,balance_after,settled_at)
    VALUES($1,'signup','settled',$2,$2,now())`, [workspace, units]);
}

export async function lockWallet(client, workspace) {
  const row = (await client.query('SELECT balance,held FROM point_wallets WHERE workspace_id=$1 FOR UPDATE', [workspace])).rows[0];
  if (!row) throw new HttpError(503, '积分账户暂未就绪。');
  const expired = (await client.query(`UPDATE point_ledger SET state='unreported',settled_at=now(),balance_after=$2
    WHERE workspace_id=$1 AND state='pending' AND created_at<now()-interval '15 minutes' RETURNING reserved`, [workspace, row.balance])).rows;
  const released = expired.reduce((sum, entry) => sum + BigInt(entry.reserved), 0n);
  const held = BigInt(row.held) - released;
  if (released) await client.query('UPDATE point_wallets SET held=$2 WHERE workspace_id=$1', [workspace, String(held)]);
  return { balance: BigInt(row.balance), held };
}

export async function requirePoints(client, workspace) {
  const wallet = await lockWallet(client, workspace);
  if (wallet.balance <= wallet.held) throw new HttpError(402, insufficient);
}

export function meterModel(pool, workspace, action, env = process.env) {
  const extraHolidays = (env.DEEPSEEK_HOLIDAYS || '').split(',').map(item => item.trim());
  return {
    async begin({ provider, model, inputBytes, maxOutput, startedAt }) {
      if (provider !== 'DeepSeek') throw new HttpError(503, '在线积分计费当前支持 DeepSeek。');
      const rates = deepseekRates(model, startedAt, extraHolidays);
      const halfRate = rates.period === 'off-peak' ? 2n : 1n;
      // Use an uncached byte-based upper estimate plus chat framing, at the peak rate.
      const reserved = halfRate * (BigInt(inputBytes + 1024) * BigInt(rates.uncachedInput) + BigInt(maxOutput) * BigInt(rates.output));
      return transaction(pool, workspace, async client => {
        const wallet = await lockWallet(client, workspace);
        if (wallet.balance - wallet.held < reserved) throw new HttpError(402, insufficient, {
          available: pointText(wallet.balance - wallet.held), reserved: pointText(reserved),
        });
        const { id } = (await client.query(`INSERT INTO point_ledger (workspace_id,kind,state,reserved,model,action,rates)
          VALUES($1,'model','pending',$2,$3,$4,$5) RETURNING id`, [workspace, String(reserved), model, action, json(rates)])).rows[0];
        await client.query('UPDATE point_wallets SET held=held+$2 WHERE workspace_id=$1', [workspace, String(reserved)]);
        return { id, model, rates };
      });
    },
    async finish(call, { usage, providerId, created, requested }) {
      return transaction(pool, workspace, async client => {
        const wallet = await lockWallet(client, workspace);
        const row = (await client.query('SELECT state,reserved FROM point_ledger WHERE workspace_id=$1 AND id=$2 FOR UPDATE', [workspace, call.id])).rows[0];
        if (!row || !['pending','unreported'].includes(row.state) || row.state === 'unreported' && !usage) return;
        const rates = Number.isSafeInteger(created) && created > 0 && created < 10_000_000_000
          ? deepseekRates(call.model, new Date(created * 1000), extraHolidays) : call.rates;
        const metered = usageCost(usage, rates);
        const cost = metered?.cost || 0n;
        const state = metered ? 'settled' : requested ? 'unreported' : 'cancelled';
        const detail = metered && { input: metered.input, cached: metered.cached, uncached: metered.uncached, output: metered.output };
        const balance = wallet.balance - cost;
        const held = wallet.held - (row.state === 'pending' ? BigInt(row.reserved) : 0n);
        await client.query('UPDATE point_wallets SET balance=$2,held=$3 WHERE workspace_id=$1', [workspace, String(balance), String(held)]);
        await client.query(`UPDATE point_ledger SET state=$3,delta=$4,usage=$5,rates=$6,balance_after=$7,provider_id=$8,settled_at=clock_timestamp()
          WHERE workspace_id=$1 AND id=$2`, [workspace, call.id, state, String(-cost), json(detail), json(rates), String(balance), providerId?.slice(0, 140) || null]);
      });
    },
  };
}

export function installPoints(app, pool) {
  app.get('/api/v1/points', request => {
    const workspace = request.user.workspace;
    const cursor = request.query.before;
    const [before, beforeId, extra] = typeof cursor === 'string' ? cursor.split(',') : [];
    if (cursor && (!before || !Number.isFinite(Date.parse(before)) || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(beforeId || '') || extra !== undefined)) {
      throw new HttpError(400, '明细时间无效。');
    }
    return transaction(pool, workspace, async client => {
      const wallet = await lockWallet(client, workspace);
      const { rows } = await client.query(`SELECT l.id,kind,l.state,delta,model,action,usage,rates,balance_after,settled_at,
        l.recharge_id,r.channel,r.amount_fen,
        to_char(settled_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
        FROM point_ledger l LEFT JOIN recharge_orders r ON r.workspace_id=l.workspace_id AND r.id=l.recharge_id
        WHERE l.workspace_id=$1 AND l.state IN ('settled','unreported')
        AND ($2::timestamptz IS NULL OR (settled_at,l.id)<($2::timestamptz,$3::uuid)) ORDER BY settled_at DESC,l.id DESC LIMIT 31`, [workspace, before || null, beforeId || null]);
      return {
        balance: pointText(wallet.balance), held: pointText(wallet.held), available: pointText(wallet.balance - wallet.held),
        entries: rows.slice(0, 30).map(row => ({
          kind: row.kind, state: row.state, points: pointText(row.delta), model: row.model, action: row.action,
          ...(row.recharge_id && { orderId: row.recharge_id, channel: row.channel, amountFen: row.amount_fen }),
          tokens: row.usage, period: row.rates?.period, balance: pointText(row.balance_after), createdAt: row.settled_at,
        })),
        nextBefore: rows.length > 30 ? `${rows[29].cursor_time},${rows[29].id}` : null,
      };
    });
  });
}
