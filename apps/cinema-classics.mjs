import { readFile } from 'node:fs/promises';
import { HttpError, transaction } from './database.mjs';
import { saveBook, saveChapter } from './library.mjs';
import { classics, classicById, classicChapters } from '../public/classics.js';
import { cinemaManuscript, cinemaManuscriptId } from '../public/drama/cinema-library.js';
import { bodyCharacters } from '../public/drama/cinema-import.js';

export async function seedClassics(client) {
  if(classics.length!==4)throw Error('公版原著目录不完整。');
  for(const item of classics){
    const url=new URL('../public/assets/classics/'+item.id+'.json',import.meta.url);
    const original=JSON.parse(await readFile(url,'utf8'));
    const chapters=classicChapters(original);
    const count=chapters.reduce((sum,c)=>sum+bodyCharacters(c.body),0);
    if(original.title!==item.title || original.author!==item.author || original.edition!==item.edition ||
        original.source!==item.source || !original.license || original.license!==item.license || chapters.length!==item.count ||
        chapters.some(c=>!c.title.trim()||!c.body.trim()||c.title.length>160||Buffer.byteLength(c.body)>1024*1024) ||
        count!==item.characters || await cinemaManuscriptId({chapters},item.title)!==item.bookId)
      throw Error('公版原著校验失败《'+item.title+'》');
    await client.query(`INSERT INTO cinema_classics
      (id,title,author,edition,source,manuscript_id,chapter_count,characters,original)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [item.id,item.title,item.author,item.edition,item.source,item.bookId,chapters.length,count,JSON.stringify(original)]);
  }
}

// Only the chosen text is copied. The existing manuscript/film FK, revision
// history and workspace policies apply, including two tabs opened at once.
export async function openClassic(pool,workspace,id) {
  const item=classicById.get(id);
  if(!item)throw new HttpError(404,'没有找到这部公版原著。');
  return transaction(pool,workspace,async c=>{
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[workspace+'/classic/'+id]);
    const existing=await c.query('SELECT 1 FROM books WHERE workspace_id=$1 AND id=$2',[workspace,item.bookId]);
    if(existing.rowCount)return {id:item.bookId};
    const {rows:[row]}=await c.query('SELECT original FROM cinema_classics WHERE id=$1 AND manuscript_id=$2',[id,item.bookId]);
    if(!row)throw new HttpError(503,'原著版本尚未就绪，请检查数据库更新。');
    const book=await cinemaManuscript({chapters:classicChapters(row.original)},item.title);
    if(book.id!==item.bookId)throw new HttpError(409,'原著内容校验失败，本次未创建副本。');
    const {chapters,id:bookId,...data}=book;
    const {rows:[{position}]}=await c.query('SELECT coalesce(max(position),-1)+1 AS position FROM books WHERE workspace_id=$1',[workspace]);
    await saveBook(c,workspace,{id:bookId,expectedRevision:0,position,
      data:{...data,genre:item.genre,useKnowledge:false,classicId:id}});
    for(const [index,{id:chapterId,body,...fields}] of chapters.entries()){
      await saveChapter(c,workspace,{id:chapterId,bookId,expectedRevision:0,position:index,body,data:fields},'import');
    }
    return {id:bookId};
  });
}
