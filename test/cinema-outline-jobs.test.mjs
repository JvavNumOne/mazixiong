import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createApi } from '../apps/api.mjs';
import { migrate, openDatabase } from '../apps/database.mjs';
import { verifyDrama } from '../apps/drama.mjs';
import { changedSource } from '../public/drama/cinema-data.js';
import { emptyStoryMap } from '../public/story-map-data.js';

const texts = ['江雾笼罩石阶，潮声从远处传来。','水巷墙角的青苔还带着露珠。','灯罩在晚风里转动。','夜色里江心亮起一盏灯。'];
const beat = (endChapter, title, action, mergeInto = 0) => ({
  endChapter, title, summary: texts[endChapter - 1], action, mergeInto, seconds: 30,
  reason: '连接江面与岸边。', repair: '留下相应的水声。', dependsOn: endChapter === 4 ? [4] : [],
});
const outline = {
  detectedForm: 'prose', protagonist: '沿江移动的视线', goal: '等待日落', conflict: '一明一暗',
  stakes: '灯影能否回应晨雾', arc: '由朦胧到明亮', ending: '水中一盏灯',
  beats: [beat(1,'江雾','keep'), beat(1,'潮声','merge',1), beat(2,'青苔','compress'),
    beat(3,'晚风','rewrite'), beat(4,'灯影','keep')],
};

function mockAnswer(kind, input) {
  if (kind === 'cinemaRead') return { chapters: input.chapters.map(({number,text}) => ({
    number, synopsis: text, facts: [{type:'场景', name:'渡口', detail:text, quote:text}],
  })) };
  if (kind === 'cinemaSummary') return { summary:'渡口由清晨至日落。', highlights:[{number:4,detail:'江上灯影。'}] };
  if (kind === 'cinemaOutline') return structuredClone(outline);
  if (kind === 'cinemaPlans') return { plans:['江心','潮落'].map(title => ({
    title, logline:'从雾到灯。', theme:'等候', keep:'晚风', merge:'江雾与潮声', cut:'青苔', ending:'灯影',
    acts:[1,3,4].map(n => ({title:'渡口', summary:texts[n-1], seconds:40, chapters:[n]})),
  })) };
  assert.equal(kind, 'cinemaScenes');
  return { scenes:input.numbers.map(number => ({
    number, title:'晚渡', location:'江边', characters:[], chapters:[input.sources[0].number],
    seconds:40, summary:'一日光影。', opening:'水纹', ending:'回声', transition:'叠化', dependsOn:[], risk:'少了呼应',
  })) };
}

test('film jobs persist an editable outline, guard confirmations and carry the confirmed brief into plans and scenes',
  {skip:!process.env.TEST_DATABASE_URL, timeout:30000}, async t => {
    const pool = openDatabase(process.env.TEST_DATABASE_URL);
    t.after(() => pool.end());
    await migrate(pool, {vector:false});
    const calls = [];
    const origin = 'http://localhost:5173';
    const env = { APP_ORIGIN:origin, LEAFDRAFT_JWT_SECRET:randomUUID() };
    const invoke = async (action, {kind,input}) => {
      assert.equal(action,'drama');
      calls.push({kind,input});
      return {model:'mock', result:verifyDrama(kind,input,mockAnswer(kind,input))};
    };
    const startApi = () => createApi({pool,env,queue:{},storage:null,modelOptions:{model:'mock',demo:false,invoke}});
    let api = startApi();
    t.after(() => api.app.close());
    const reg = await api.app.inject({method:'POST',url:'/api/v1/auth/register',headers:{origin},
      payload:{username:'ol_'+randomUUID().slice(0,8),password:randomUUID()}});
    assert.equal(reg.statusCode,201);
    const headers = {origin,authorization:'Bearer '+reg.json().accessToken};
    async function request(method,url,payload,status=200) {
      const reply = await api.app.inject({method,url,headers,payload});
      assert.equal(reply.statusCode,status,reply.body.slice(0,200));
      return reply.json();
    }
    const {user:{workspace}} = await request('GET','/api/v1/session');
    const book = {id:'river',title:'晚渡',bible:emptyStoryMap(),hooks:[],useKnowledge:false,
      chapters:texts.map((body,i) => ({id:'part'+i,title:'片段'+i,body,map:emptyStoryMap(),plots:[],prompt:''}))};
    await request('POST','/api/v1/imports',{
      format:'leafdraft-workspace-v1',library:{sourceBook:book.id,books:[book]},sources:[],
    });
    const path = '/api/drama/cinema/'+book.id;
    const get = () => request('GET',path+'?workspace='+workspace);
    const source = changedSource((await get()).book);
    const post = async (fields, status) => request('POST',path,{workspace,revision:(await get()).revision,...fields},status);
    const edit = (edits,status) => post({command:'edit',edits},status);
    const start = (action,edits={},status) => post({command:'start',action,source,edits},status);
    const run = async (action,edits) => {
      const {job} = await start(action,edits);
      assert.equal(job.status,'queued');
      assert.equal(await api.cinema.runNext(),true);
      const saved = await get();
      assert.equal(saved.job.id,job.id);
      assert.equal(saved.job.status,'completed',saved.job.error);
      return saved;
    };
    await start('outline',{},409);
    const read = await run('read',{minutes:2,form:'auto',direction:'保留水声。'});
    const {state} = await run('outline');
    assert.deepEqual(state.chapters,read.state.chapters);
    assert.equal(state.outline.detectedForm,'prose');
    assert.deepEqual(state.outline.beats.map(b => [b.from,b.to]),[[1,1],[1,1],[2,2],[3,3],[4,4]]);
    await start('plans',{},409);
    const draft = {key:state.outline.key,confirmed:false,changes:{
      3:{action:'drop'},4:{locked:true,seconds:35,note:'灯罩随风转动。'},
    }};
    await edit({selection:draft});
    await api.app.close();
    api = startApi();
    assert.deepEqual((await get()).edits.selection,draft);
    await start('plans',{},409);
    const confirmed = {...draft,confirmed:true};
    const revision = (await get()).revision;
    for (const change of [{from:2},{dependsOn:[]},{summary:'替换原始信息'},{locked:true,action:'drop'},
      {action:'merge',mergeInto:3},{seconds:120}]) {
      await edit({selection:{...confirmed,changes:{...draft.changes,4:change}}},400);
    }
    await edit({selection:{...confirmed,key:'wrong'}},400);
    await edit({selection:confirmed,form:'poetry'},400);
    assert.equal((await get()).revision,revision);
    assert.deepEqual((await get()).edits.selection,draft);
    assert.deepEqual(calls.map(c => c.kind),['cinemaRead','cinemaSummary','cinemaOutline']);

    await edit({selection:confirmed});
    const planned = await run('plans');
    const brief = planned.state.planAdaptation;
    assert.deepEqual(planned.edits.selection,confirmed);
    assert.deepEqual(planned.job.selection,confirmed);
    assert.equal(planned.state.plans.length,2);
    assert.deepEqual(calls.at(-1).input.sections.map(s => s.number),[1,3,4]);
    assert.deepEqual(calls.at(-1).input.adaptation,brief);
    assert.deepEqual(brief.requiredChapters,[3]);
    assert.equal(brief.form,'prose');
    assert.equal(brief.beats[2].seconds,0);
    assert.equal(brief.beats[3].seconds,35);
    assert.equal(brief.beats[3].note,draft.changes[4].note);
    assert.equal(brief.beats.reduce((sum,b) => sum+b.seconds,0),120);
    const altered = {...confirmed,changes:{...confirmed.changes,3:{action:'keep'}}};
    await start('scenes',{selection:altered},409);
    await edit({selection:{...altered,confirmed:false}});
    const final = await run('scenes');
    const sceneCalls = calls.filter(c => c.kind==='cinemaScenes');
    assert.equal(sceneCalls.length,3);
    for (const {input} of sceneCalls) {
      assert.deepEqual(input.adaptation,brief);
      assert(!input.sources.some(s => s.number===2));
    }
    assert.deepEqual(final.state.scenes.flatMap(s => s.chapters),[1,3,4]);
    assert.equal(final.state.scenes.reduce((s,scene) => s+scene.seconds,0),120);
    assert.deepEqual(final.state.chapters,read.state.chapters);
    assert.deepEqual(final.book,read.book);
  });
