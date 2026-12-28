import { HttpError, requireId, transaction, json, object } from './database.mjs';

const conflict = () => new HttpError(409, '短剧项目已在另一处更新。为避免覆盖，请刷新后继续。');

function validate(state, snapshot) {
  if (state === null && snapshot === null) return;
  if (
    !object(state) ||
    state.schema !== 2 ||
    !state.imported ||
    !Array.isArray(state.episodes) ||
    !Array.isArray(state.ids) ||
    !state.ids.length ||
    !state.ids.every((i) => Number.isSafeInteger(i) && i >= 0 && object(state.episodes[i]))
  ) {
    throw new HttpError(400, '短剧项目格式无效。');
  }
  if (
    snapshot !== undefined &&
    (!object(snapshot) ||
      !Array.isArray(snapshot.order) ||
      !Array.isArray(snapshot.selected) ||
      !state.ids.every(
        (id, i) => typeof snapshot.selected[i]?.body === 'string' && snapshot.order[id] === snapshot.selected[i].id,
      ))
  ) {
    throw new HttpError(400, '短剧原文快照与剧集不匹配。');
  }
}

export function dramaProjects(app, pool) {
  const path = '/api/drama/projects/:book';
  const scope = (req) => {
    const workspace = req.user.workspace;
    if ((req.method === 'GET' ? req.query.workspace : req.body?.workspace) !== workspace)
      throw new HttpError(409, '书房已切换，请刷新短剧工作台。');
    return [workspace, requireId(req.params.book)];
  };
  // Local-only manuscripts can be carried over as frozen drama sources. They
  // never enter, or update, the user's manuscript library.
  app.get('/api/drama/projects', (request) => {
    const workspace = request.user.workspace;
    if (request.query.workspace !== workspace) throw new HttpError(409, '书房已切换，请刷新。');
    return transaction(pool, workspace, async (client) => {
      const { rows } = await client.query(
        `SELECT book_id AS id, snapshot->'originBook' AS metadata, updated_at AS "updatedAt",
          json_array_length(project->'ids') AS episodes,
          (SELECT count(*)::int FROM json_array_elements(project->'episodes') WITH ORDINALITY AS ep(data,n)
           JOIN json_array_elements_text(project->'ids') AS selected(id) ON ep.n = selected.id::bigint+1
           WHERE json_typeof(ep.data->'plan')='array' AND (ep.data->'plan'->0) IS NOT NULL) AS planned,
          (project->'bible'->>'summary' IS NOT NULL) AS analyzed,
          (project->'organization'->>'stamp' IS NOT NULL) AS organized,
          (project->'pending'->>'signature' IS NOT NULL) AS pending
        FROM drama_projects WHERE workspace_id=$1 AND project IS NOT NULL
        ORDER BY updated_at DESC,book_id`,
        [workspace],
      );
      return {
        books: rows
          .filter((r) => r.id.startsWith('snapshot.') && r.metadata)
          .map(({ id, metadata }) => ({ id, metadata })),
        projects: rows.map(({ metadata, ...project }) => project),
      };
    });
  });
  app.get(path, (request) => {
    const [workspace, book] = scope(request);
    return transaction(pool, workspace, async (client) => {
      const { rows } = await client.query(
        'SELECT project AS state,snapshot,revision,updated_at AS "updatedAt" FROM drama_projects WHERE workspace_id=$1 AND book_id=$2',
        [workspace, book],
      );
      return rows[0] || { revision: 0, state: null, snapshot: null };
    });
  });
  app.put(path, { bodyLimit: 32 * 1024 * 1024 }, (request) => {
    const [workspace, book] = scope(request);
    const { state, snapshot, revision } = request.body;
    if (!Number.isSafeInteger(revision) || revision < 0) throw new HttpError(400, '缺少有效的短剧项目版本。');
    validate(state, snapshot);
    const imported = /^snapshot\.[0-9a-f]{64}$/u.test(book);
    if (
      imported &&
      snapshot != null &&
      (!object(snapshot.originBook) ||
        typeof snapshot.originBook.title !== 'string' ||
        !snapshot.originBook.title.trim())
    )
      throw new HttpError(400, '缺少短剧来源书名。');
    if (!imported && snapshot?.originBook) throw new HttpError(400, '原著类型不匹配。');
    return transaction(pool, workspace, async (client) => {
      const args = [workspace, book, state === null ? null : json(state), snapshot == null ? null : json(snapshot)];
      let result;
      if (!revision) {
        if (!snapshot || !state) throw new HttpError(400, '首次保存需要小说快照。');
        result = await client.query(
          `INSERT INTO drama_projects(workspace_id,book_id,project,snapshot)
          SELECT $1,$2,$3,$4 WHERE $5 OR EXISTS(SELECT 1 FROM books WHERE workspace_id=$1 AND id=$2)
          ON CONFLICT DO NOTHING RETURNING revision,updated_at AS "updatedAt"`,
          [...args, imported],
        );
      } else {
        result = await client.query(
          `UPDATE drama_projects SET project=$3,snapshot=CASE WHEN $5 THEN $4::json ELSE snapshot END,
            revision=revision+1,updated_at=now()
          WHERE workspace_id=$1 AND book_id=$2 AND revision=$6 AND (snapshot IS NOT NULL OR $5)
            AND NOT EXISTS (SELECT 1 FROM drama_jobs WHERE workspace_id=$1 AND book_id=$2
              AND status NOT IN ('completed','cancelled'))
          RETURNING revision,updated_at AS "updatedAt"`,
          [...args, snapshot !== undefined, revision],
        );
      }
      if (!result.rowCount) throw conflict();
      return result.rows[0];
    });
  });
}
