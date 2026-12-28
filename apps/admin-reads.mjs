import { adminRead } from './admin.mjs';
import { HttpError, requireId } from './database.mjs';
import { pointText } from './points.mjs';

const base = '/api/v1/admin';
const zone = "'Asia/Shanghai'";
const nameOf = table => `coalesce(nullif(${table}.username,''),nullif(${table}.email,''),${table}.id::text)`;
const owner = `u.id AS "userId", ${nameOf('u')} AS name`;
const owners = 'JOIN users u ON u.id=w.user_id';
const activitySql = `SELECT a.id,a.user_id AS "userId",coalesce(${nameOf('u')},'未登录用户') AS name,
  a.target_id AS "targetId",${nameOf('t')} AS "targetName",a.category AS kind,
  a.action,a.detail,a.status,a.created_at AS "createdAt"
  FROM activity_log a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN users t ON t.id=a.target_id`;

function userId(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value))
    throw new HttpError(400, '用户编号无效。');
  return value;
}

function date(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value)
    throw new HttpError(400, '日期无效，请使用年-月-日格式。');
  return value;
}

function positive(value, fallback, max) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || Number(value) > max)
    throw new HttpError(400, '分页参数超出范围。');
  return Number(value);
}

// The SQL expressions below are fixed per resource. Request data is always
// parameterized, including search strings (literal substring, no wildcards).
function filtered(resource, query) {
  const args = [];
  const bind = value => '$' + args.push(value);
  const filters = [];
  let priority = '';
  if (query.userId) {
    const id = bind(userId(query.userId));
    filters.push(resource.userFilter ? resource.userFilter(id) : `"userId"=${id}`);
  }
  if (resource === jobs && query.bookId) filters.push(`"bookId"=${bind(requireId(query.bookId))}`);
  if (query.q) {
    if (typeof query.q !== 'string' || query.q.length > 160 || query.q.includes('\0'))
      throw new HttpError(400, '搜索内容不能超过 160 个字符。');
    const q = bind(query.q.trim());
    filters.push(`strpos(lower(concat_ws(' ',${resource.search})),lower(${q}))>0`);
    // Keep an exact account or title match in the first page of the picker.
    if (resource.exact) priority = `(lower(${resource.exact})=lower(${q})) DESC,`;
  }
  for (const key of ['kind', 'status']) {
    const value = query[key];
    if (!value) continue;
    const rule = resource[key];
    if (typeof value !== 'string' || !rule || (Array.isArray(rule) ? !rule.includes(value) : !Object.hasOwn(rule, value)))
      throw new HttpError(400, '筛选条件无效。');
    filters.push(Array.isArray(rule) ? `${key}=${bind(value)}` : rule[value]);
  }
  const when = resource.whenFor?.(query) || resource.when || '"createdAt"';
  if (query.from) filters.push(`${when} >= (${bind(date(query.from))}::date::timestamp AT TIME ZONE ${zone})`);
  if (query.to) filters.push(`${when} < ((${bind(date(query.to))}::date+1)::timestamp AT TIME ZONE ${zone})`);
  if (query.from && query.to && query.from > query.to) throw new HttpError(400, '结束日期不能早于开始日期。');
  const sql = `FROM (${resource.sql}) entries` + (filters.length ? ' WHERE ' + filters.join(' AND ') : '');
  return { sql, args, when, priority };
}

function formatPoints(row, fields) {
  for (const field of fields) if (row[field] != null) row[field] = pointText(row[field]);
  return row;
}

async function list(client, resource, query) {
  const page = positive(query.page, 1, 1_000_000);
  const limit = positive(query.limit, 15, 100);
  const { sql, args, when, priority } = filtered(resource, query);
  // Use the transaction snapshot for the count, full-filter summary and page.
  // A page beyond the last row still reports the correct total.
  const { total, ...summary } = (await client.query(
    `SELECT count(*)::int AS total ${resource.aggregate || ''} ${sql}`, args)).rows[0];
  const order = `${priority}${when} DESC${resource === novels ? ' NULLS LAST' : ''},id DESC${resource.tie || ''}`;
  const { rows } = await client.query(
    `SELECT * ${sql} ORDER BY ${order} LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
    [...args, limit, (page - 1) * limit]);
  return {
    items: resource.format ? rows.map(resource.format) : rows, total, page, limit,
    ...(resource.aggregate && { summary: formatPoints(summary, Object.keys(summary)) }),
  };
}

const users = {
  sql: `SELECT u.id,u.username,u.email,${nameOf('u')} AS name,u.created_at AS "createdAt",u.is_admin AS "isAdmin",
    u.is_super_admin AS "isSuperAdmin",u.disabled_at IS NOT NULL AS disabled,u.disabled_at AS "disabledAt",u.admin_note AS note,
    (SELECT max(a.created_at) FROM activity_log a WHERE a.user_id=u.id AND a.status<400) AS "lastActiveAt",
    (SELECT count(*)::int FROM sessions s WHERE s.user_id=u.id AND s.expires_at>now()) AS sessions,
    p.balance,p.held,p.balance-p.held AS available,
    (SELECT coalesce(-sum(l.delta),0) FROM point_ledger l WHERE l.workspace_id=w.id AND l.kind='model' AND l.state='settled') AS consumed,
    (SELECT coalesce(-sum(l.delta),0) FROM point_ledger l WHERE l.workspace_id=w.id AND l.kind='model' AND l.action='drama' AND l.state='settled') AS "dramaConsumed",
    (SELECT coalesce(sum(l.delta),0) FROM point_ledger l WHERE l.workspace_id=w.id AND l.kind='recharge' AND l.state='settled') AS recharged,
    (SELECT count(*)::int FROM books b WHERE b.workspace_id=w.id) AS novels,
    (SELECT count(*)::int FROM drama_projects d WHERE d.workspace_id=w.id AND d.project IS NOT NULL) AS dramas
    FROM workspaces w ${owners} LEFT JOIN point_wallets p ON p.workspace_id=w.id`,
  userFilter: id => `id=${id}`,
  search: 'name,email,id,note',
  exact: 'name',
  kind: { admin: '"isAdmin" AND NOT "isSuperAdmin"', super: '"isSuperAdmin"', user: 'NOT "isAdmin"' },
  status: { active: 'NOT disabled', disabled: 'disabled' },
  format: row => formatPoints({ ...row, novelConsumed: BigInt(row.consumed)-BigInt(row.dramaConsumed) },
    ['balance', 'held', 'available', 'consumed', 'recharged', 'novelConsumed', 'dramaConsumed']),
};

const ledger = {
  sql: `SELECT l.id,${owner},l.kind,l.state AS status,l.delta,l.reserved,l.balance_after AS "balanceAfter",l.model,l.action,
    CASE WHEN jsonb_typeof(l.usage)='object' THEN jsonb_build_object('input',l.usage->'input','output',l.usage->'output') END AS tokens,
    l.recharge_id AS "orderId",l.admin_id AS "adminId",${nameOf('a')} AS "adminName",l.reason,
    l.created_at AS "createdAt",l.settled_at AS "settledAt"
    FROM point_ledger l JOIN workspaces w ON w.id=l.workspace_id ${owners} LEFT JOIN users a ON a.id=l.admin_id`,
  search: 'name,"userId",id,model,action,"orderId","adminName",reason',
  // Match the settled_at index and the exact date used by the dashboard.
  whenFor: query => query.status === 'settled' ? '"settledAt"' : 'coalesce("settledAt","createdAt")',
  tie: ',"userId"',
  kind: {
    signup: "kind='signup'", model: "kind='model'", recharge: "kind='recharge'", adjustment: "kind='adjustment'",
    novel: "kind='model' AND action IS DISTINCT FROM 'drama'", drama: "kind='model' AND action='drama'",
  },
  status: ['settled', 'pending', 'unreported', 'cancelled'],
  aggregate: `,coalesce(-sum(delta) FILTER (WHERE kind='model' AND status='settled'),0) AS consumed,
    coalesce(sum(delta) FILTER (WHERE kind='recharge' AND status='settled'),0) AS recharged,
    coalesce(sum(delta) FILTER (WHERE kind='adjustment' AND delta>0),0) AS increased,
    coalesce(-sum(delta) FILTER (WHERE kind='adjustment' AND delta<0),0) AS decreased`,
  format: row => formatPoints(row, ['delta', 'reserved', 'balanceAfter']),
};

const orders = {
  sql: `SELECT r.id,${owner},r.channel,r.state AS status,r.amount_fen AS "amountFen",r.points::text AS points,
    r.transaction_id AS "transactionId",r.created_at AS "createdAt",r.expires_at AS "expiresAt",r.paid_at AS "paidAt"
    FROM recharge_orders r JOIN workspaces w ON w.id=r.workspace_id ${owners}`,
  search: 'name,"userId",id,"transactionId"',
  whenFor: query => query.status === 'paid' ? '"paidAt"' : 'coalesce("paidAt","createdAt")',
  kind: { wechat: "channel='wechat'", alipay: "channel='alipay'" },
  status: ['creating', 'pending', 'closing', 'closed', 'paid'],
};

const activity = {
  sql: activitySql,
  userFilter: id => `("userId"=${id} OR "targetId"=${id})`,
  search: 'name,"userId","targetName","targetId",action,detail',
  kind: ['account', 'novel', 'drama', 'points', 'model', 'admin'],
  status: { success: 'status<400', failed: 'status>=400' },
};

// JSON (unlike JSONB) accepts escaped NULs and isolated surrogates on
// insert, but PostgreSQL's extraction operators reject the entire document
// on read. Normalize those escapes in the projection only, never in storage.
const readable = ref => String.raw`(CASE WHEN strpos(${ref}::text,'\u')>0 THEN
  regexp_replace(${ref}::text,'\\u(0000|[dD][89a-fA-F][0-9a-fA-F]{2})','\\ufffd','g')::json ELSE ${ref} END)`;
const stringField = (field, max) => `(CASE WHEN json_typeof(${field})='string' THEN left(${field}#>>'{}',${max}) END)`;
const bookField = (key, max) => `(CASE WHEN jsonb_typeof(b.data->'${key}')='string' THEN left(b.data->>'${key}',${max}) END)`;
const local = "d.book_id ~ '^snapshot[.][0-9a-f]{64}$'";
const origin = (key, max = 160) => `(CASE WHEN ${local} THEN ${stringField(`${readable('d.snapshot')}->'originBook'->'${key}'`, max)} END)`;
const jobTitle = `coalesce(nullif(${origin('title')},''),nullif(b.data->>'title',''),'未命名短剧')`;
const jobs = {
  sql: `SELECT r.id,${owner},'novel' AS kind,r.kind AS action,r.book_id AS "bookId",
      coalesce(nullif(b.data->>'title',''),'未命名小说') AS title,
      CASE WHEN r.state='complete' THEN 'completed' ELSE r.state END AS status,r.updated_at AS "updatedAt"
    FROM writing_runs r JOIN workspaces w ON w.id=r.workspace_id ${owners}
    JOIN books b ON b.workspace_id=w.id AND b.id=r.book_id
    UNION ALL
    SELECT j.id,${owner},'drama',${stringField(readable('j.spec') + "->'action'",80)},j.book_id,${jobTitle},j.status,j.updated_at
    FROM drama_jobs j JOIN workspaces w ON w.id=j.workspace_id ${owners}
    JOIN drama_projects d ON d.workspace_id=w.id AND d.book_id=j.book_id
    LEFT JOIN books b ON b.workspace_id=w.id AND b.id=j.book_id`,
  search: 'name,"userId",title,action,id,"bookId"',
  when: '"updatedAt"',
  tie: ',kind,"userId"',
  kind: ['novel', 'drama'],
  status: {
    queued: "status='queued'", running: "status='running'", paused: "status='paused'", pausing: "status='pausing'",
    awaiting_commit: "status='awaiting_commit'", failed: "status='failed'", conflict: "status='conflict'",
    cancelled: "status='cancelled'", completed: "status='completed'", abnormal: "status IN ('failed','conflict')",
    ongoing: "status IN ('queued','running','pausing','awaiting_commit')",
  },
};

const work = { search: 'name,"userId",title,genre,id', exact: 'title', when: '"updatedAt"', tie: ',"userId"' };
const novels = {
  ...work,
  sql: `SELECT b.id,${owner},coalesce(nullif(b.data->>'title',''),'未命名小说') AS title,
      ${bookField('genre',80)} AS genre,b.revision,stats.*
    FROM books b JOIN workspaces w ON w.id=b.workspace_id ${owners}
    CROSS JOIN LATERAL (
      SELECT count(*)::int AS chapters,coalesce(sum(c.writing_count),0) AS characters,max(c.updated_at) AS "updatedAt",
        CASE WHEN bool_or(c.writing_has_text) THEN 'writing' ELSE 'draft' END AS status
      FROM chapters c WHERE c.workspace_id=b.workspace_id AND c.book_id=b.id
    ) stats`,
  status: ['draft', 'writing'],
  format: row => ({ ...row, characters: Number(row.characters) }),
};

// A project can include all episode slots but only a subset is imported. The
// snapshot's selected array follows ids order, not the original slot numbers.
// Count file versions on the active cut only. No media handles leave the DB.
function dramaSql(details = false) {
  const arr = value => `CASE WHEN json_typeof(${value})='array' THEN ${value} ELSE '[]' END`;
  const summary = stringField("p.bible->'summary'", 1200);
  return `SELECT d.book_id AS id,${owner},${jobTitle} AS title,
      coalesce(${origin('genre',80)},${bookField('genre',80)}) AS genre,
      d.revision,d.updated_at AS "updatedAt",
      CASE WHEN ${local} THEN 'local' ELSE 'cloud' END AS kind,
      (SELECT json_build_object(
        'status',CASE WHEN stats.planned>0 THEN 'scripted' WHEN ${summary} IS NOT NULL THEN 'analyzed' ELSE 'imported' END,
        'images',(SELECT coalesce(sum(json_array_length(${arr('files')})),0)
          FROM json_array_elements(${arr('p.images')}) files),
        'episodes',stats.episodes,'planned',stats.planned,'shots',stats.shots,'videos',stats.videos
        ${details ? `,'summary',coalesce(${summary},${origin('premise',1200)},${bookField('premise',1200)}),'contents',stats.contents` : ''})
      FROM json_to_record(CASE WHEN json_typeof(d.project)='object' THEN ${readable('d.project')} ELSE '{}' END)
        p(ids json, episodes json, images json, bible json)
      CROSS JOIN LATERAL (
        SELECT count(*) AS episodes,count(*) FILTER (WHERE shots>0) AS planned,
          coalesce(sum(shots),0) AS shots,coalesce(sum(videos),0) AS videos
          ${details ? `,coalesce(json_agg(json_build_object('title',title,'shots',shots,'videos',videos)
            ORDER BY pos) FILTER (WHERE pos>$3::int AND pos<=$3::int+500),'[]') AS contents` : ''}
        FROM (
          SELECT selected.pos,json_array_length(${arr("ep.data->'plan'")}) AS shots,
            (SELECT coalesce(sum(json_array_length(${arr("shot->'files'")})),0)
              FROM json_each(CASE WHEN json_typeof(ep.data->'mod')='object' THEN ep.data->'mod' ELSE '{}' END) m(key,shot)) AS videos
            ${details ? `,coalesce(${stringField("source.data->'title'",160)},${stringField("ep.data->'title'",160)},'未命名剧集') AS title` : ''}
          FROM json_array_elements_text(${arr('p.ids')}) WITH ORDINALITY selected(id,pos)
          JOIN json_array_elements(${arr('p.episodes')}) WITH ORDINALITY ep(data,n) ON (ep.n-1)::text=selected.id
          ${details ? `LEFT JOIN json_array_elements(${arr(readable('d.snapshot') + "->'selected'")}) WITH ORDINALITY source(data,n) ON source.n=selected.pos` : ''}
        ) cuts
      ) stats) AS media
    FROM drama_projects d JOIN workspaces w ON w.id=d.workspace_id ${owners}
    LEFT JOIN books b ON b.workspace_id=d.workspace_id AND b.id=d.book_id
    WHERE d.project IS NOT NULL`;
}

const dramas = {
  ...work,
  sql: dramaSql(),
  kind: ['local', 'cloud'],
  status: {
    scripted: "media->>'status'='scripted'",
    analyzed: "media->>'status'='analyzed'",
    imported: "media->>'status'='imported'",
  },
  format: ({ media, ...row }) => ({ ...row, ...media }),
};

async function detail(client, resource, id, bookId, page) {
  const params = [userId(id)];
  if (resource !== users) params.push(requireId(bookId));
  const offset = (positive(page,1,1_000_000)-1)*500;
  if (resource === dramas) params.push(offset);
  const sql = resource === dramas ? dramaSql(true) : resource.sql;
  const where = resource === users ? 'id=$1' : '"userId"=$1 AND id=$2';
  const row = (await client.query(`SELECT * FROM (${sql}) entries WHERE ${where}`, params)).rows[0];
  if (!row) throw new HttpError(404, resource === users ? '找不到该用户。' : '找不到该作品。');
  if (resource === novels) {
    const { rows } = await client.query(`SELECT ${bookField('premise',1200)} AS summary,
        (SELECT coalesce(json_agg(ch ORDER BY ch.position,ch.id),'[]') FROM (
          SELECT c.id,c.position,c.writing_title AS title,c.writing_count AS characters,c.updated_at AS "updatedAt"
          FROM chapters c WHERE c.workspace_id=b.workspace_id AND c.book_id=b.id ORDER BY c.position,c.id LIMIT 500 OFFSET $3
        ) ch) AS contents
      FROM books b JOIN workspaces w ON w.id=b.workspace_id WHERE w.user_id=$1 AND b.id=$2`, [...params,offset]);
    Object.assign(row, rows[0]);
  }
  return resource.format(row);
}

// Use Shanghai calendar boundaries for both periods, regardless of the server
// or browser time zone. Never sum rounded point display values.
async function overview(client, value = '7') {
  if (!['7', '14', '30'].includes(value)) throw new HttpError(400, '请选择 7、14 或 30 天。');
  const days = Number(value);
  const stats = (await client.query(`WITH bounds AS (
      SELECT (((now() AT TIME ZONE ${zone})::date + 1 - $1::int)::timestamp AT TIME ZONE ${zone}) AS start_at
    ), tasks AS (
      SELECT state AS status FROM writing_runs UNION ALL SELECT status FROM drama_jobs
    )
    SELECT count(*)::int AS users,count(*) FILTER (WHERE disabled_at IS NOT NULL)::int AS "disabledUsers",
      count(*) FILTER (WHERE created_at<start_at)::int AS "previousUsers",
      (SELECT count(*)::int FROM books) AS novels,
      (SELECT count(*)::int FROM drama_projects WHERE project IS NOT NULL) AS dramas,
      (SELECT count(*)::int FROM tasks WHERE status IN ('queued','running','pausing','awaiting_commit')) AS "activeJobs",
      (SELECT count(*)::int FROM tasks WHERE status IN ('failed','conflict')) AS "failedJobs"
    FROM users CROSS JOIN bounds`, [days])).rows[0];
  const active = (await client.query(`WITH dates AS (
      SELECT (now() AT TIME ZONE ${zone})::date + 1 AS tomorrow
    )
    SELECT count(DISTINCT user_id) FILTER (WHERE created_at >= ((tomorrow-$1::int)::timestamp AT TIME ZONE ${zone}))::int AS current,
      count(DISTINCT user_id) FILTER (WHERE created_at < ((tomorrow-$1::int)::timestamp AT TIME ZONE ${zone}))::int AS prior
    FROM activity_log CROSS JOIN dates
    WHERE created_at>=((tomorrow-$1::int*2)::timestamp AT TIME ZONE ${zone}) AND status<400`, [days])).rows[0];

  const { rows } = await client.query(`WITH dates AS (
      SELECT (now() AT TIME ZONE ${zone})::date + 1 - 2*$1::int AS first
    ), calendar AS (
      SELECT first+i AS day FROM dates CROSS JOIN generate_series(0,2*$1::int-1) i
    ), arrivals AS (
      SELECT (created_at AT TIME ZONE ${zone})::date AS day,count(*)::int AS arrivals
      FROM users, dates WHERE created_at>=(first::timestamp AT TIME ZONE ${zone}) GROUP BY 1
    ), active AS (
      SELECT (created_at AT TIME ZONE ${zone})::date AS day,count(DISTINCT user_id)::int AS active
      FROM activity_log, dates WHERE created_at>=(first::timestamp AT TIME ZONE ${zone}) AND status<400 GROUP BY 1
    ), charges AS (
      SELECT (settled_at AT TIME ZONE ${zone})::date AS day,-sum(delta) AS consumed
      FROM point_ledger, dates WHERE settled_at>=(first::timestamp AT TIME ZONE ${zone})
        AND kind='model' AND state='settled' GROUP BY 1
    ), sales AS (
      SELECT (paid_at AT TIME ZONE ${zone})::date AS day,sum(amount_fen) AS revenue,sum(points) AS recharged
      FROM recharge_orders, dates WHERE paid_at>=(first::timestamp AT TIME ZONE ${zone}) AND state='paid' GROUP BY 1
    )
    SELECT to_char(day,'YYYY-MM-DD') AS date,coalesce(arrivals,0) AS "newUsers",coalesce(active,0) AS "activeUsers",
      coalesce(consumed,0) AS consumed,coalesce(revenue,0) AS "revenueFen",coalesce(recharged,0) AS recharged
    FROM calendar LEFT JOIN arrivals USING(day) LEFT JOIN active USING(day)
    LEFT JOIN charges USING(day) LEFT JOIN sales USING(day) ORDER BY day`, [days]);
  const trend = rows.slice(days);
  const sum = (period, key) => period.reduce((acc, row) => acc + BigInt(row[key]), 0n);
  const totals = period => ({
    consumed: pointText(sum(period, 'consumed')), revenueFen: Number(sum(period, 'revenueFen')),
  });
  const { previousUsers, ...current } = stats;
  return {
    days, ...current, ...totals(trend),
    newUsers: Number(sum(trend, 'newUsers')), activeUsers: active.current, recharged: String(sum(trend, 'recharged')),
    previous: { users: previousUsers, activeUsers: active.prior, ...totals(rows.slice(0, days)) },
    trend: trend.map(row => ({ ...row, consumed: pointText(row.consumed), revenueFen: Number(row.revenueFen) })),
    recent: (await client.query(`${activitySql} ORDER BY a.created_at DESC,a.id DESC LIMIT 8`)).rows,
  };
}

export function installAdminReads(app, pool) {
  const get = (path, handler) => app.get(base + path, request => adminRead(pool, request, client => handler(client, request)));
  get('/overview', (client, request) => overview(client, request.query.days));
  for (const [path, resource] of Object.entries({ users, ledger, orders, novels, dramas, activity, jobs })) {
    get('/' + path, (client, request) => list(client, resource, request.query));
  }
  get('/users/:id', (client, request) => detail(client, users, request.params.id));
  for (const [path, resource] of Object.entries({ novels, dramas })) {
    const show = (client, { params, query }) => detail(client, resource, params.userId, params.id ?? query.bookId, query.page);
    // A query parameter also supports valid book IDs "." and "..", which
    // browsers would otherwise normalize away as relative path segments.
    get('/' + path + '/:userId', show);
    get('/' + path + '/:userId/:id', show);
  }
}
