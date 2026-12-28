import { makeBook } from '../library-data.js';
import { emptyStoryMap } from '../story-map-data.js';
import { openProject } from './store.js';
import { classicChapters } from '../classics.js';

export async function selectClassic(shelf,entry,request=fetch) {
  if(shelf.books.some(b=>b.id===entry.bookId))return entry.bookId;
  if(shelf.workspace==='local'){
    const response=await request('/mazixiong/assets/classics/'+entry.id+'.json');
    if(!response.ok)throw Error('无法读取公版原著，请检查本机书库文件。');
    const book=await cinemaManuscript({chapters:classicChapters(await response.json())},entry.title);
    if(book.id!==entry.bookId)throw Error('公版原著校验失败，请刷新后重试。');
    return importManuscript('local',{...book,genre:entry.genre,classicId:entry.id,useKnowledge:false});
  }
  const response=await request('/api/drama/cinema-classics/'+entry.id,{
    method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({workspace:shelf.workspace}),signal:AbortSignal.timeout(120000),
  });
  const result=await response.json().catch(()=>null);
  if(!response.ok||result?.id!==entry.bookId)throw Error(result?.message || '未能打开原著，重试会接续同一份书稿。');
  return result.id;
}

// Freeze the same input on retries. The existing import API deduplicates
// identical packages and never replaces a book that the author has edited.
export async function cinemaManuscriptId({chapters}, title) {
  title = title.trim();
  if (!title || title.length > 160 || title.includes('\0')) throw Error('请填写 1 至 160 字的书名。');
  const data = new TextEncoder().encode(JSON.stringify([title, chapters]));
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return 'cinema.' + Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
}

export async function cinemaManuscript({chapters}, title) {
  title = title.trim();
  const id = await cinemaManuscriptId({chapters}, title);
  const book = { ...makeBook({title}), id, title };
  book.chapters = chapters.map((chapter, index) => ({
    id:id+'.'+(index+1), title:chapter.title, body:chapter.body, prompt:'', plots:[], map:emptyStoryMap(),
  }));
  book.active = book.chapters[0].id;
  return book;
}

async function localRecord(key, work) {
  const record = await openProject('local', 'cinema-text:' + key);
  try { return await work(record); }
  finally { record.close(); }
}
export const filmShelf = () => localRecord('index', record => record.state?.books || []);
export const filmSource = id => localRecord(id, record => record.state);

export async function importManuscript(workspace, book, request = fetch) {
  if (workspace === 'local') {
    // IndexedDB keeps large texts out of the writing editor's localStorage.
    await localRecord(book.id, record => record.state ? null : record.save(book));
    await localRecord('index', record => {
      const books = record.state?.books || [];
      if (books.some(b => b.id === book.id)) return;
      const entry = {id:book.id,title:book.title,count:book.chapters.length,genre:book.genre,filmOnly:true};
      return record.save({books:[entry,...books]});
    });
    return book.id;
  }
  const body = JSON.stringify({
    format:'leafdraft-workspace-v1', library:{sourceBook:book.id,books:[book]}, sources:[],
  });
  if (new Blob([body]).size > 32*1024*1024)
    throw Error('转换后的正文和章节信息超过 32 MB，请精简排版或分卷后再导入。');
  const session = await request('/api/v1/session',{cache:'no-store',credentials:'same-origin'});
  if (!session.ok || (await session.json()).user?.workspace !== workspace)
    throw Error('当前登录的书房已变更，请刷新页面后再导入。');
  const result = await request('/api/v1/imports',{
    method:'POST', headers:{'Content-Type':'application/json'}, body,
    credentials:'same-origin', signal:AbortSignal.timeout(180000),
  });
  const response = await result.json().catch(()=>null);
  if (!result.ok || !response?.books?.[0]?.id)
    throw Error(response?.message || '暂时无法确认导入结果。可使用相同文件和书名重试。');
  return response.books[0].id;
}
