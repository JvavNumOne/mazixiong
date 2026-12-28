// Run from a trusted host with the server's database credentials. There is
// deliberately no web endpoint for granting roles or claiming the first one.
import { pathToFileURL } from 'node:url';
import { openDatabase, transaction } from './database.mjs';
import { recordActivity } from './activity.mjs';

export function setAdminRole(pool, command, account) {
  if (!['grant', 'grant-super', 'revoke'].includes(command) || !account?.trim())
    throw new Error('用法：node apps/admin-role.mjs grant|grant-super|revoke <已有用户名或用户 UUID>');
  const value = account.normalize('NFKC').trim().toLowerCase();
  const grant = command !== 'revoke';
  return transaction(pool, null, async client => {
    const { rows } = await client.query(`SELECT id, username, is_admin, is_super_admin, disabled_at FROM users
      WHERE id::text=$1 OR lower(username)=$1 FOR UPDATE`, [value]);
    if (rows.length !== 1) throw new Error('未找到唯一匹配的账号。');
    const user = rows[0];
    if (grant && user.disabled_at) throw new Error('账号已停用，请先启用。');
    const elevated = grant && (command === 'grant-super' || user.is_super_admin);
    const role = elevated ? '超级管理员' : grant ? '管理员' : '普通用户';
    if (grant !== user.is_admin || elevated !== user.is_super_admin) {
      await client.query('UPDATE users SET is_admin=$2,is_super_admin=$3 WHERE id=$1', [user.id, grant, elevated]);
      await client.query('DELETE FROM sessions WHERE user_id=$1', [user.id]);
      await recordActivity(client, null, 'admin', grant ? `授予${role}权限` : '撤销管理员权限',
        { targetId: user.id, detail: '服务器命令行' });
    }
    return `${user.username || user.id} 当前为${role}。`;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = openDatabase();
  try {
    console.log(await setAdminRole(pool, process.argv[2], process.argv[3]));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
