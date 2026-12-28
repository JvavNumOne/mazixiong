import { randomUUID } from 'node:crypto';
import { HttpError, json, requireId, object, transaction } from './database.mjs';
import { dramaTask } from './drama.mjs';
import { openClassic } from './cinema-classics.mjs';
import { analyzeCinema, outlineCinema, planCinema, sceneCinema, cinemaStatus } from '../public/drama/cinema-engine.js';
import {
  changedSource, cinemaActions, cinemaChapters, optionsFor, working, safeCinemaEdits, validateCinemaEdits, checkConfirmedSelection,
} from '../public/drama/cinema-data.js';

const routines = { read: analyzeCinema, outline: outlineCinema, plans: planCinema, scenes: sceneCinema };
const changed = () => new HttpError(409, '原著或项目已在其他页面更新，请刷新后再操作。');
const lost = Symbol('cinema job relinquished');
const lease = "clock_timestamp() + interval '90 seconds'";

// Read only the selected book. Do not put chat history or manuscript settings
// in the cinema snapshot or transfer all books' bodies to the browser.
async function source(c, key) {
  const row = (await c.query(`SELECT id,revision AS "_revision",data->>'title' AS title,data->>'genre' AS genre,data->>'cinemaForm' AS "cinemaForm"
    FROM books WHERE workspace_id=$1 AND id=$2`, key)).rows[0];
  if (!row) throw new HttpError(404, '书架上没有这本小说。');
  row.chapters = (await c.query(`SELECT id,revision AS "_revision",data->>'title' AS title,body FROM chapters
    WHERE workspace_id=$1 AND book_id=$2 ORDER BY position,id`, key)).rows;
  return row;
}
// Keep empty chapters in the numbering, just as cinemaChapters does. A
// scene edit must not have to fetch the full five-million-character book.
async function chapterNumbers(c, key) {
  const { rows } = await c.query(`SELECT writing_has_text FROM chapters
    WHERE workspace_id=$1 AND book_id=$2 ORDER BY position,id`, key);
  return new Set(rows.flatMap((r, i) => r.writing_has_text ? [i + 1] : []));
}
async function archive(c, key, state) {
  const data = { ...state, chapters: {}, reductions: {} };
  const records = await c.query('SELECT section,name,record FROM cinema_records WHERE workspace_id=$1 AND book_id=$2', key);
  for (const r of records.rows) data[r.section][r.name] = r.record;
  return data;
}
async function persist(c, key, state, patch) {
  const { chapters, reductions, ...meta } = state;
  for (const section of ['chapters','reductions']) {
    const updates = Object.entries(patch[section] || {});
    if (!updates.length) continue;
    const remove = updates.filter(([,v]) => v === null).map(([k]) => k);
    if (remove.length) await c.query(`DELETE FROM cinema_records WHERE workspace_id=$1 AND book_id=$2
      AND section=$3 AND name=ANY($4::text[])`, [...key,section,remove]);
    const write = updates.filter(([,v]) => v !== null);
    if (write.length) await c.query(`INSERT INTO cinema_records(workspace_id,book_id,section,name,record)
      SELECT $1,$2,$3,k,v::json FROM unnest($4::text[], $5::text[]) AS r(k,v)
      ON CONFLICT(workspace_id,book_id,section,name) DO UPDATE SET record=EXCLUDED.record`,
      [...key,section,write.map(([k])=>k),write.map(([,v])=>json(v))]);
  }
  await c.query(`UPDATE cinema_projects SET state=$3,revision=revision+1,updated_at=now()
    WHERE workspace_id=$1 AND book_id=$2`, [...key,json(meta)]);
}

export function cinemaService(app, { pool, models }) {
  const path = '/api/drama/cinema';
  const workspaceOf = (req) => {
    const workspace = req.user.workspace;
    if ((req.method === 'GET' ? req.query.workspace : req.body?.workspace) !== workspace) throw changed();
    return workspace;
  };
  const scope = (req) => [workspaceOf(req), requireId(req.params.book)];
  app.post('/api/drama/cinema-classics/:id',{bodyLimit:1024},async req=>
    openClassic(pool,workspaceOf(req),requireId(req.params.id)));
  // A knowledge file belongs to its book. Identical IDs may exist in another
  // book or workspace. Search indexing and retrieval settings do not gate
  // the author's explicit selection of a file whose text is already present.
  const sources = '/api/drama/cinema-sources';
  app.get(sources, async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const ws = workspaceOf(req);
    return transaction(pool, ws, async c => {
      const { rows } = await c.query(`SELECT s.book_id AS "bookId", s.id, s.title, b.data->>'title' AS "bookTitle",
        coalesce(char_length(s.text_body), 0) AS characters, s.state, s.enabled
        FROM knowledge_sources s JOIN books b ON b.workspace_id=s.workspace_id AND b.id=s.book_id
        WHERE s.workspace_id=$1 AND s.state<>'deleted'
        ORDER BY b.position,b.id,s.created_at,s.id`, [ws]);
      return { sources: rows };
    });
  });
  app.get(sources + '/:book/:id', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const [ws, book] = scope(req);
    const id = requireId(req.params.id);
    return transaction(pool, ws, async c => {
      const { rows: [row] } = await c.query(`SELECT title,text_body AS text,char_length(text_body) AS characters
        FROM knowledge_sources WHERE workspace_id=$1 AND book_id=$2 AND id=$3 AND state<>'deleted'`, [ws, book, id]);
      if (!row) throw new HttpError(404, '找不到这份知识库资料。');
      if (!row.text?.trim()) throw new HttpError(409, '这份资料暂无正文，请在知识库检查上传和解析进度。');
      return row;
    });
  });
  app.get(path, async (req, reply) => {
    reply.header('cache-control','no-store');
    const ws = workspaceOf(req);
    return transaction(pool, ws, async c => ({
      active: (await c.query("SELECT preferences->>'active' AS id FROM workspaces WHERE id=$1",[ws])).rows[0]?.id,
      books: (await c.query(`SELECT b.id,b.data->>'title' AS title,b.data->>'genre' AS genre,
        p.updated_at AS "updatedAt", p.job->>'status' AS status, coalesce(p.state->>'analysisKey','')<>'' AS analyzed,
        (SELECT count(*)::int FROM chapters WHERE workspace_id=b.workspace_id AND book_id=b.id AND writing_has_text) AS count
        FROM books b LEFT JOIN cinema_projects p ON p.workspace_id=b.workspace_id AND p.book_id=b.id
        WHERE b.workspace_id=$1 ORDER BY p.updated_at DESC NULLS LAST,b.position,b.id`, [ws])).rows,
    }));
  });
  app.get(path+'/:book', async (req,reply) => {
    const key = scope(req);
    reply.header('cache-control','no-store');
    return transaction(pool,key[0],async c => {
      if (req.query.poll === '1') return (await c.query(`SELECT revision,job FROM cinema_projects
        WHERE workspace_id=$1 AND book_id=$2`,key)).rows[0] || { revision:0, job:null };
      const row=(await c.query(`SELECT revision,state,job,edits FROM cinema_projects
        WHERE workspace_id=$1 AND book_id=$2 FOR SHARE`,key)).rows[0];
      const book = req.query.stateOnly === '1' ? undefined : await source(c,key);
      if (!row) return {book,revision:0,state:{},edits:{},job:null};
      const state = await archive(c,key,row.state);
      const available = row.edits?.cut?.changes
        ? book ? cinemaChapters(book) : await chapterNumbers(c,key)
        : undefined;
      return {...row,book,state,edits:safeCinemaEdits(row.edits,state,available)};
    });
  });
  app.post(path+'/:book',{bodyLimit: 3 * 1024 * 1024},async req=>{
    const key=scope(req), ws=key[0], body=req.body;
    const result=await transaction(pool,ws,async c=>{
      await c.query(`INSERT INTO cinema_projects(workspace_id,book_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`,key);
      const row=(await c.query(`SELECT revision,job,edits,state FROM cinema_projects WHERE workspace_id=$1 AND book_id=$2 FOR UPDATE`,key)).rows[0];
      let {job,edits}=row;
      let snapshot;
      if (body.command === 'start' || body.command === 'edit') {
        const keys = ['workspace','revision','command','edits'];
        if (body.command === 'start') keys.push('action','source','forceNumbers');
        if (Object.keys(body).some(k => !keys.includes(k)) || !Number.isSafeInteger(body.revision))
          throw new HttpError(400,'电影请求字段无效。');
        if (row.revision!==body.revision || working(job)) throw changed();
        if (!object(body.edits)) throw new HttpError(400,'缺少电影设置。');
        const book = body.command === 'start' ? await source(c,key) : null;
        const chapters = book && cinemaChapters(book);
        const available = chapters ? new Set(chapters.map(c => c.number))
          : body.edits.cut?.changes ? await chapterNumbers(c,key) : undefined;
        try {
          // A settings-only update keeps a valid cut, even if a client omitted it.
          const prior = safeCinemaEdits(edits,row.state,available);
          const next = validateCinemaEdits(body.edits,row.state,available);
          if (next.cut && prior.cut) next.cut = { ...prior.cut, ...next.cut };
          edits = { ...prior, ...next };
          checkConfirmedSelection(edits,row.state);
        } catch (error) {
          throw new HttpError(400,error.message);
        }
        const options=optionsFor(edits);
        if (body.command==='start') {
          const {action,forceNumbers=[]}=body;
          if (typeof action!=='string'||!Object.hasOwn(routines,action)||!Array.isArray(forceNumbers)||
              !forceNumbers.every(Number.isSafeInteger)||new Set(forceNumbers).size!==forceNumbers.length)
            throw new HttpError(400,'不支持的电影任务。');
          if (json(body.source)!==json(changedSource(book))) throw changed();
          if (!chapters.length) throw new HttpError(400,'请先在小说中保存正文。');
          if(forceNumbers.some(n=>!available.has(n))) throw changed();
          const status=cinemaStatus({state:await archive(c,key,row.state),chapters,...options});
          if ((action!=='read'&&!status.ready)||(action==='scenes'&&!status.plansReady))
            throw new HttpError(409,'请先更新全书解析或电影方案。');
          if(action==='plans' && row.state.outline && !status.selectionReady)
            throw new HttpError(409,status.outlineReady?'请先确认剧情取舍。':'原文或文体已改变，请重新提炼主线。');
          const target=await models.select(c,ws);
          if (target.status.mode!=='live') throw new HttpError(409,'请先在小说书房配置写作模型。');
          job={id:randomUUID(),action,status:'queued',message:'等待开始',done:0,total:0,model:target.status.model,
            modelRevision:target.revision,...options,forceNumbers};
          snapshot={title:book.title||'未命名小说',chapters};
          await c.query('INSERT INTO cinema_dispatch(id,workspace_id) VALUES ($1,$2)',[job.id,ws]);
        } else {
          // Manual settings never change the frozen spec of a paused job.
          if (job?.status === 'completed') job=null;
        }
      } else {
        if (!job||body.id!==job.id) throw changed();
        if (body.command==='pause'&&working(job)) {
          job.status=job.status==='queued'?'paused':'pausing';
          if (job.status==='paused') await c.query('DELETE FROM cinema_dispatch WHERE id=$1',[job.id]);
        } else if (body.command==='dismiss'&&['paused','failed'].includes(job.status)) {
          job=null;
          snapshot=null;
        } else throw changed();
      }
      const saved=await c.query(`UPDATE cinema_projects SET job=$3, edits=$4, revision=revision+1,updated_at=now()
        ${snapshot===undefined?'':',snapshot=$5'} WHERE workspace_id=$1 AND book_id=$2 RETURNING revision,job`,
        [...key,job?json(job):null,json(edits),...(snapshot===undefined?[]:[snapshot?json(snapshot):null])]);
      return saved.rows[0];
    });
    if(result.job?.status==='queued') wake();
    return result;
  });

  // A long book has its own worker lane so that video and short-drama jobs
  // can proceed while it is reading. The lease fences saves after a restart.
  let started=false,timer,inflight,stopping=false;
  async function runNext(){
    const token=randomUUID();
    const ticket=(await pool.query(`UPDATE cinema_dispatch SET due=${lease},token=$1
      WHERE id=(SELECT id FROM cinema_dispatch WHERE due<=now() ORDER BY due FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING workspace_id,id`,[token])).rows[0];
    if (!ticket) return false;
    const {workspace_id:ws,id}=ticket;
    const abort=new AbortController();
    const beat=setInterval(async()=>{
      try {
        if (!(await pool.query(`UPDATE cinema_dispatch SET due=${lease} WHERE id=$1 AND token=$2`,[id,token])).rowCount) abort.abort();
      } catch { /* ownership is verified in the commit transaction */ }
    },20000);
    const own=fn=>transaction(pool,ws,async c=>{
      const row=(await c.query("SELECT book_id,job FROM cinema_projects WHERE workspace_id=$1 AND job->>'id'=$2 FOR UPDATE",[ws,id])).rows[0];
      if(!row) {await c.query('DELETE FROM cinema_dispatch WHERE id=$1 AND token=$2',[id,token]);return null}
      if (!(await c.query('SELECT 1 FROM cinema_dispatch WHERE id=$1 AND token=$2 FOR UPDATE',[id,token])).rowCount) throw lost;
      return fn(c,[ws,row.book_id],row.job);
    });
    let progress={};
    const commit=async(c,key,job,status,error='')=>{
      const terminal=['completed','failed','paused'].includes(status);
      const current={...job,...progress,status,error};
      if(terminal) await c.query('DELETE FROM cinema_dispatch WHERE id=$1 AND token=$2',[id,token]);
      if(status==='queued') await c.query('UPDATE cinema_dispatch SET due=now(),token=NULL WHERE id=$1 AND token=$2',[id,token]);
      await c.query(`UPDATE cinema_projects SET job=$3,updated_at=now()${terminal?',snapshot=NULL':''}
        WHERE workspace_id=$1 AND book_id=$2`,[...key,json(current)]);
      return !terminal && status!=='queued';
    };
    try {
      const work=await own(async(c,key,job)=>{
        if(job.status==='pausing') return commit(c,key,job,'paused');
        const row=(await c.query('SELECT state,snapshot FROM cinema_projects WHERE workspace_id=$1 AND book_id=$2',key)).rows[0];
        await commit(c,key,job,'running');
        return {job,...row.snapshot,state:await archive(c,key,row.state)};
      });
      if (!work) return true;
      const {job,state,title,chapters}=work;
      const completedBeforeRestart=state.completedJob===id;
      const save=async(patch,final=false)=>{
        const running=await own(async(c,key,current)=>{
          if (patch) await persist(c,key,state,patch);
          if(final || patch?.completedJob===id) {
            progress={...progress,done:progress.total,message:cinemaActions[job.action]+'已完成'};
            await commit(c,key,current,'completed');
            return true;
          }
          return commit(c,key,current,current.status==='pausing'?'paused':stopping?'queued':'running');
        });
        if(!running&&!final) throw lost;
      };
      const call=async(kind,input)=>{
        abort.signal.throwIfAborted();
        await save();
        const request={kind,input,workspace:ws};
        dramaTask(request);
        const invoke=await models.prepare(ws,'drama',{input:{modelRevision:job.modelRevision}});
        return invoke(request,{signal:abort.signal});
      };
      await routines[job.action]({state,title,chapters,...optionsFor(job),forceNumbers:job.forceNumbers,jobId:id,call,
        report:value=>{progress=value},checkpoint:(_,patch)=>save(patch)});
      // The final checkpoint and status are committed together, even if the
      // user requested a pause while the last model response was in flight.
      if (state.completedJob!==id || completedBeforeRestart) await save(null,true);
    } catch(e) {
      if(e!==lost) {
        const reason=e instanceof HttpError || (e.constructor===Error && /[\u4e00-\u9fff]/u.test(e.message)) ?
          e.message.slice(0,350) : '任务中断，已保留上一次成功的进度。';
        await own((c,key,job)=>commit(c,key,job,'failed',reason)).catch(err=>{if(err!==lost) throw err});
      }
    } finally {clearInterval(beat)}
    return true;
  }
  function wake(delay=0) {
    if(!started||inflight) return;
    clearTimeout(timer);
    timer=setTimeout(async()=>{
      inflight=runNext().catch(e=>{console.error('电影调度暂不可用',e.code||e.name);return false});
      const more=await inflight;
      inflight=null;
      wake(more?0:3000);
    },delay);
    timer.unref();
  }
  async function stop(){started=false;stopping=true;clearTimeout(timer);await inflight}
  app.addHook('onClose',stop);
  return {start(){started=true;stopping=false;wake()},stop,runNext};
}
