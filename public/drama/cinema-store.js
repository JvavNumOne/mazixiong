import { readShelf } from './source.js';
import { openProject } from './store.js';
import { cinemaChapters, changedSource, optionsFor, working, cinemaActions, safeCinemaEdits, cinemaForms, validateCinemaEdits, checkConfirmedSelection } from './cinema-data.js';
import { analyzeCinema, outlineCinema, planCinema, sceneCinema } from './cinema-engine.js';
import { requestDrama } from './adaptation.js';
import { filmShelf, filmSource } from './cinema-library.js';

async function api(workspace, book, body, options = {}) {
  const params = new URLSearchParams({ workspace, ...options });
  const url = '/api/drama/cinema' + (book ? '/' + encodeURIComponent(book) : '');
  const response = await fetch(url + (body ? '' : '?' + params), {
    cache:'no-store', credentials:'same-origin', signal:AbortSignal.timeout(60000),
    ...(body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,workspace})} : {}),
  });
  const packet = await response.json().catch(()=>null);
  if (!response.ok || !packet) throw new Error(response.status === 404 && !book
    ? '当前后台还未升级电影服务，请更新后重启短剧服务。'
    : packet?.message || '电影项目暂时无法连接，请稍后重试。');
  return packet;
}

export async function cinemaShelf() {
  const result = await fetch('/api/v1/session',{cache:'no-store',credentials:'same-origin'});
  if (result.status === 404) {
    const shelf = await readShelf();
    const books=shelf.books.map(b=>({...b,count:b.chapters.filter(c=>c.body?.trim()).length}));
    return {...shelf,books:[...await filmShelf(),...books]};
  }
  const session = await result.json();
  if (!session.authenticated || !session.user?.workspace) return { signedOut:true, books:[] };
  const workspace = session.user.workspace;
  return { workspace,...await api(workspace) };
}

// The standalone editor uses its own IndexedDB namespace and the same engine.
// Only explicit starts call the model. Closing a tab never schedules a retry.
export async function openCinema(shelf, id, notify) {
  const {workspace}=shelf;
  const local=workspace==='local';
  const db=local ? await openProject(workspace,'cinema:'+id) : null;
  const entry=shelf.books.find(b=>b.id===id);
  const initial=local ? {book:entry?.filmOnly ? await filmSource(id) : entry, ...db.state} : await api(workspace,id);
  const record = { revision:0,state:{},edits:{},job:null,...initial };
  if (!record.book) throw new Error('找不到这本小说，请重新选择。');
  const chapters=cinemaChapters(record.book);
  const normalizeEdits=()=>{
    record.edits=safeCinemaEdits(record.edits,record.state,chapters);
    if (!record.edits.form && Object.hasOwn(cinemaForms,record.book.cinemaForm))
      record.edits.form=record.book.cinemaForm;
  };
  normalizeEdits();
  if (local && working(record.job)) {
    record.job={...record.job,status:'paused',message:'本机任务已中断，可继续上次进度。'};
  }
  const write=async()=>{
    const {state,edits,job}=record;
    await db.save({state,edits,job});
  };
  const command = async body=>{
    const data=await api(workspace,id,{...body,revision:record.revision});
    Object.assign(record,data);
  };
  let pause=false, closed=false;
  const stopped=Symbol('stopped');
  async function runLocal(action,forceNumbers) {
    pause=false;
    const job=record.job={action,id:crypto.randomUUID(),status:'running',message:'正在准备',forceNumbers,...optionsFor(record.edits)};
    const routine={read:analyzeCinema,outline:outlineCinema,plans:planCinema,scenes:sceneCinema}[action];
    try {
      await write();
      notify('job');
      await routine({
        ...optionsFor(record.edits),state:record.state,chapters,forceNumbers,title:record.book.title,jobId:job.id,
        report:progress=>{Object.assign(job,progress);notify('job')},
        call:(kind,input)=>{
          if(pause||closed) throw stopped;
          return requestDrama(workspace,kind,input);
        },
        checkpoint:async()=>{
          await write();
          notify('checkpoint');
          if ((pause||closed)&&record.state.completedJob!==job.id) throw stopped;
        },
      });
      job.status='completed';
      job.message=cinemaActions[action]+'已完成';
    } catch(e) {
      job.status=e===stopped?'paused':'failed';
      job.error=e===stopped?'':e.message;
    }
    normalizeEdits();
    await write();
    notify('finished');
  }
  return {
    record,chapters,local,
    close(){closed=true;db?.close()},
    async edit(edits){
      if(working(record.job)) throw new Error('当前任务仍在执行，请等待完成或暂停后编辑。');
      edits=validateCinemaEdits(edits,record.state,chapters);
      checkConfirmedSelection(edits,record.state);
      if(local) {
        const old=record.edits;
        record.edits=edits;
        try {await write()} catch(e){record.edits=old;throw e}
      } else {
        await command({command:'edit',edits});
        record.edits=edits;
      }
    },
    async start(action,edits,forceNumbers=[]) {
      if(working(record.job)) throw new Error('当前任务仍在执行。');
      edits=validateCinemaEdits(edits,record.state,chapters);
      checkConfirmedSelection(edits,record.state);
      if(local){
        record.edits=edits;
        return runLocal(action,forceNumbers);
      }
      await command({command:'start',action,edits,forceNumbers,source:changedSource(record.book)});
      record.edits=edits;
    },
    async control(name) {
      if (!local) return command({command:name,id:record.job.id});
      if(name==='pause'){pause=true;record.job.status='pausing'}
      else {record.job=null;await write()}
    },
    async poll() {
      if(local) return;
      const status=await api(workspace,id,null,{poll:'1'});
      const refresh=!working(status.job);
      // Only fetch the archive after a terminal transition. No full manuscript
      // or growing archive crosses the wire on a background heartbeat.
      Object.assign(record,refresh ? await api(workspace,id,null,{stateOnly:'1'}) : status);
      if(refresh) normalizeEdits();
      notify(refresh?'finished':'job');
    },
  };
}
