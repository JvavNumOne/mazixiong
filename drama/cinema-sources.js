import { catalog } from '../reading-catalog.js';
import { readCinemaFile } from './cinema-import.js';
import { cinemaManuscriptId } from './cinema-library.js';
import { classics } from '../classics.js';

// Older catalog links carried the unrelated writing project in "book".
// Keep only the selected original, even across a sign-in redirect.
export function cinemaSelection(search) {
  const params=new URLSearchParams(search);
  if(params.has('classic'))return new URLSearchParams({classic:params.get('classic')});
  const work=params.get('work')??params.get('reference');
  if(work!==null)return new URLSearchParams({work});
  if(params.has('source')){
    const result=new URLSearchParams({source:params.get('source')});
    if(params.has('owner'))result.set('owner',params.get('owner'));
    return result;
  }
  return new URLSearchParams(params.has('book')?{book:params.get('book')}:{});
}

async function sourceApi(workspace, row, request) {
  const suffix = row ? '/' + encodeURIComponent(row.bookId) + '/' + encodeURIComponent(row.id) : '';
  const response = await request('/api/drama/cinema-sources' + suffix + '?' + new URLSearchParams({workspace}), {
    credentials:'same-origin', cache:'no-store', signal:AbortSignal.timeout(60000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw Error(data?.message || '知识库暂时无法连接，请稍后重试。');
  return data;
}

export async function librarySources(shelf, request = fetch) {
  if (shelf.workspace !== 'local') return (await sourceApi(shelf.workspace, null, request)).sources;
  const {readSources} = await import('../knowledge.js');
  const titles = new Map(shelf.books.map(b => [b.id,b.title]));
  return (await readSources()).map(s => {
    const bookId = s.bookId || shelf.sourceBook;
    return {...s,bookId,bookTitle:titles.get(bookId),characters:s.text?.length || 0};
  });
}

// Only the selected full text is fetched. The regular knowledge preview is
// truncated at 7,200 characters, so it must never be used for adaptation.
export async function sourceNovel(workspace, row, request = fetch) {
  const {text, title} = workspace === 'local' ? row : await sourceApi(workspace,row,request);
  if (!text?.trim()) throw Error('这份资料还没有可读正文，请检查知识库里的上传状态。');
  const name = /\.(txt|md|markdown)$/iu.test(title) ? title : (title || '未命名')+'.txt';
  const novel = await readCinemaFile(new File([text],name));
  return {...novel,origin:row.bookTitle || '知识库'};
}

export const plainTitle = value => String(value || '').normalize('NFKC').toLowerCase()
  .trim().replace(/\.(txt|md|markdown)$/u,'').replace(/[《》\s]/gu,'');

// Only match the title of the manuscript itself. A source's owner, tags,
// review title or catalog notes are never evidence of a matching original.
export function workSources(entry,shelf,sources) {
  const title=plainTitle(entry.title), author=plainTitle(entry.author);
  const matches=row=>{
    const name=plainTitle(row.title);
    if(!title || !name || (row.author && author && plainTitle(row.author)!==author))return false;
    if(name===title)return true;
    if(!author)return false;
    const rest=name.startsWith(title)?name.slice(title.length):name.endsWith(title)?name.slice(0,-title.length):'';
    return rest.replace(/^[\-—_·:(【\[]+|[\-—_·:)】\]]+$/gu,'').replace(/^作者:?/u,'').replace(/著$/u,'')===author;
  };
  return {
    books:shelf.books.filter(b=>b.count>0&&matches(b)),
    files:sources.filter(f=>f.characters>0&&matches(f)),
  };
}

// After importing an upload, the shelf and the knowledge base both contain
// that original. Resume its project only if the import ID actually matches.
export async function resolveWork(entry,shelf,sources,request=fetch) {
  const matches=workSources(entry,shelf,sources);
  const {books,files}=matches;
  if(books.length===1 && files.length===1 && books[0].id.startsWith('cinema.')){
    try{
      const novel=await sourceNovel(shelf.workspace,files[0],request);
      if(await cinemaManuscriptId(novel,books[0].title)===books[0].id)return {books,files:[]};
    }catch{
      // Keep both choices if the upload could not be verified.
    }
  }
  return matches;
}

export function filterLibrary({shelf, sources = [], term = '', area = 'all', category = 'all', current}) {
  const keys = term.trim().split(/\s+/u).map(plainTitle).filter(Boolean);
  const match = row => {
    const index = plainTitle([row.title,row.bookTitle,row.genre,row.author,row.label,...(row.tags || [])].join(' '));
    return keys.every(word=>index.includes(word));
  };
  const weight = b => b.id===current ? 5 : b.count && b.id===shelf.active ? 4 : b.count && b.analyzed ? 3 : b.count ? 2 : 1;
  const books = area==='knowledge' ? [] : shelf.books.filter(match).sort((a,b)=>weight(b)-weight(a));
  const files = area==='shelf' || !['all','files'].includes(category) ? [] : sources.filter(match);
  const works = area==='shelf' || ['files','classics'].includes(category) ? [] : catalog.filter(row => match(row) &&
    (category==='all'||category==='works'|| (category==='awards' ? row.group!=='ranked' : row.group==='ranked')));
  const originals=area==='shelf'||!['all','classics'].includes(category)?[]:classics.filter(match);
  return {books,files,works,originals};
}
