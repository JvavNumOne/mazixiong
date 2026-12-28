import { digest, HttpError, idempotent, transaction } from './database.mjs';
import { lockWallet, POINT_SCALE, pointText } from './points.mjs';
import { recordActivity } from './activity.mjs';

const forbidden = () => new HttpError(403, '仅管理员可以执行此操作。');
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Recheck the role and session inside the same transaction as the operation.
// On writes a concurrent role change or session revocation must wait until
// the audit entry and the mutation have both committed.
async function authorize(client, user, targetId) {
  if (!user) throw new HttpError(401, '请先登录码字熊。');
  if (!user.isAdmin) throw forbidden();
  // Lock both users in a stable order before any sessions or wallet rows.
  // Two administrators can edit each other's notes at the same time.
  if (targetId) await client.query('SELECT id FROM users WHERE id IN ($1,$2) ORDER BY id FOR UPDATE', [user.id, targetId]);
  const hash = digest(user.session);
  const { rows } = await client.query(`SELECT u.is_super_admin FROM users u JOIN sessions s ON s.user_id=u.id
    WHERE u.id=$1 AND u.is_admin AND u.disabled_at IS NULL
      AND s.token_hash=$2 AND s.expires_at>clock_timestamp() ${targetId ? 'FOR SHARE OF s' : ''}`, [user.id, hash]);
  if (!rows.length) throw forbidden();
  if (!targetId) await client.query("SELECT set_config('leafdraft.admin_session',$1,true)", [hash]);
  return rows[0].is_super_admin;
}

export function adminRead(pool, request, work) {
  return transaction(pool, null, async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await authorize(client, request.user);
    return work(client);
  });
}

function amount(value) {
  const match = typeof value === 'string' && /^([+-]?)(0|[1-9]\d{0,6})(?:\.(\d{1,7}))?$/.exec(value);
  if (!match) throw new HttpError(400, '请输入有效积分，最多保留 7 位小数。');
  const units = BigInt(match[2]) * POINT_SCALE + BigInt((match[3] || '').padEnd(7, '0'));
  if (!units || units > 1_000_000n * POINT_SCALE) throw new HttpError(400, '单笔调整须大于 0 且不超过 100 万积分。');
  return match[1] === '-' ? -units : units;
}

async function adjust(client, workspace, actor, { delta, reason }) {
  const change = amount(delta);
  const wallet = await lockWallet(client, workspace);
  const balance = wallet.balance + change;
  if (change < 0n && balance < wallet.held) {
    throw new HttpError(409, '扣减金额超过可用积分，无法扣减预留额度。', {
      available: pointText(wallet.balance - wallet.held),
    });
  }
  if (balance > 9223372036854775807n) throw new HttpError(409, '调整后余额超过账户上限。');
  await client.query('UPDATE point_wallets SET balance=$2 WHERE workspace_id=$1', [workspace, String(balance)]);
  const { rows } = await client.query(`INSERT INTO point_ledger
    (workspace_id,kind,state,delta,balance_after,settled_at,admin_id,reason)
    VALUES ($1,'adjustment','settled',$2,$3,clock_timestamp(),$4,$5) RETURNING id`,
  [workspace, String(change), String(balance), actor, reason]);
  return { ledgerId: rows[0].id, delta: pointText(change), balance: pointText(balance), available: pointText(balance - wallet.held) };
}

function inputFor(action, body) {
  if (action === 'note') {
    if (typeof body?.note !== 'string' || [...body.note].length > 500 || body.note.includes('\0'))
      throw new HttpError(400, '请填写不超过 500 字的备注，留空可清除。');
    return { note: body.note.trim() };
  }
  const reason = typeof body?.reason === 'string' && body.reason.trim();
  if (!reason || [...reason].length > 200 || reason.includes('\0'))
    throw new HttpError(400, '请填写 1–200 字的操作原因。');
  if (action === 'points') return { reason, delta: pointText(amount(body.delta)) };
  if (action === 'status') {
    if (typeof body.disabled !== 'boolean') throw new HttpError(400, '请指定账号状态。');
    return { reason, disabled: body.disabled };
  }
  return { reason };
}

async function mutate(client, actor, targetId, action, input) {
  const { rows } = await client.query(`SELECT u.is_admin,u.is_super_admin,u.disabled_at,w.id AS workspace
    FROM users u JOIN workspaces w ON w.user_id=u.id WHERE u.id=$1`, [targetId]);
  const target = rows[0];
  if (!target) throw new HttpError(404, '找不到该用户。');
  if (target.is_super_admin && (actor.id !== targetId || action !== 'note'))
    throw new HttpError(403, '超级管理员账号受保护。');
  if (target.is_admin && (action === 'status' || (action === 'sessions' && !actor.isSuperAdmin)))
    throw new HttpError(403, '无权更改此管理员的登录权限。');
  if (action === 'points' && actor.id === targetId)
    throw new HttpError(403, '不能调整自己的积分。');

  let label, detail = input.reason;
  const result = { ok: true };
  if (action === 'points') {
    // Only the recipient's own workspace policy allows a wallet mutation.
    await client.query("SELECT set_config('leafdraft.workspace',$1,true)", [target.workspace]);
    Object.assign(result, await adjust(client, target.workspace, actor.id, input));
    await client.query("SELECT set_config('leafdraft.workspace',$1,true)", [actor.workspace]);
    label = result.delta.startsWith('-') ? '扣减积分' : '发放积分';
    detail = `${result.delta} 积分 · ${input.reason}`;
  } else if (action === 'note') {
    await client.query('UPDATE users SET admin_note=$2 WHERE id=$1', [targetId, input.note]);
    label = input.note ? '更新用户备注' : '清除用户备注';
  } else {
    label = '撤销用户会话';
    if (action === 'status') {
      if (Boolean(target.disabled_at) === input.disabled) throw new HttpError(409, '账号已处于该状态，请刷新。');
      await client.query('UPDATE users SET disabled_at=CASE WHEN $2 THEN clock_timestamp() END WHERE id=$1', [targetId, input.disabled]);
      label = input.disabled ? '停用账号' : '启用账号';
    }
    await client.query('DELETE FROM sessions WHERE user_id=$1', [targetId]);
  }
  await recordActivity(client, actor.id, 'admin', label, { targetId, detail });
  return result;
}

export function installAdmin(app, pool) {
  for (const action of ['points', 'status', 'sessions', 'note']) {
    app.post('/api/v1/admin/users/:id/' + action, { bodyLimit: 8192 }, request => {
      const actor = request.user;
      return transaction(pool, null, async client => {
        if (!uuid.test(request.params.id)) throw new HttpError(400, '用户编号无效。');
        const targetId = request.params.id.toLowerCase();
        const isSuperAdmin = await authorize(client, actor, targetId);
        const input = inputFor(action, request.body);
        // Scope retry keys to the operator across all targets and actions.
        await client.query("SELECT set_config('leafdraft.workspace',$1,true)", [actor.workspace]);
        return idempotent(client, actor.workspace, 'admin', request.body.operationId, { targetId, action, ...input },
          () => mutate(client, { ...actor, isSuperAdmin }, targetId, action, input));
      });
    });
  }
}
