import test from 'node:test';
import assert from 'node:assert/strict';
import { dramaTask, verifyDrama } from '../apps/drama.mjs';
import { dramaPromptLimit } from '../public/drama/adaptation.js';
import { analyzeCinema, outlineCinema, planCinema, sceneCinema, cinemaStatus } from '../public/drama/cinema-engine.js';

const numbers = sections => sections.flatMap(s => s.number || s.highlights.map(h => h.number));
function beat(endChapter, action = 'keep', mergeInto = 0) {
  return { title:'归途', summary:'在岸边归还船票。', endChapter, action, reason:'交代选择的代价。', seconds:40,
    dependsOn:[], mergeInto, repair:'呼应开场的船票。' };
}
async function fixture(n, beats, blank = []) {
  const chapters = Array.from({length:n}, (_, i) => ({
    id:'id-' + i, number:i+1, title:'清晨 ' + (i+1), text:blank.includes(i+1) ? ' ' : '一张船票落在水中。她离开家乡。',
  }));
  const state = {};
  const calls = [];
  const opts = { title:'渡口', state, chapters, minutes:2, direction:'选用第一人称', call:async (kind,input)=>{
    const {prompt} = dramaTask({kind,input});
    assert(prompt.length <= dramaPromptLimit);
    const reply = result => ({result:verifyDrama(kind,input,result), model:'offline'});
    if (kind === 'cinemaRead') return reply({
      chapters:input.chapters.map(({number})=>({number,synopsis:'她离开家乡。'.repeat(20),
        facts:[{type:'道具',name:'船票',detail:'丢失',quote:'一张船票'}]})),
    });
    if (kind === 'cinemaSummary') return reply({
      summary:'在雨中登船。', highlights:[{number:numbers(input.sections)[0],detail:'她登船。'}],
    });
    calls.push({kind,input});
    assert(!prompt.includes('一张船票落在水中。她离开家乡。'));
    if (kind === 'cinemaOutline') return reply({
      protagonist:'她', goal:'渡河', conflict:'尚未告别', stakes:'错过末班船', arc:'离开后重新回家', ending:'回家', beats,
      detectedForm:'prose',
    });
    if (kind === 'cinemaPlans') {
      const first = numbers(input.sections)[0];
      return reply({plans:['渡口','回程'].map(title=>({
        title, logline:'她要过河。', theme:'回家', keep:'票', merge:'雨', cut:'闲话', ending:'团聚',
        acts:[1,2,3].map(() => ({title:'登船',summary:'她拾起船票。',seconds:40,chapters:[first]})),
      }))});
    }
    assert.equal(kind,'cinemaScenes');
    return reply({scenes:input.numbers.map(number=>({
      number, title:'离岸', location:'桥下', characters:['旅人'], summary:'她回头。', seconds:40,
      opening:'候船', ending:'上船', transition:'汽笛', risk:'缺少开场', dependsOn:[],
      chapters:input.sources.map(s=>s.number).slice(0,6),
    }))});
  }};
  await analyzeCinema(opts);
  return {opts,calls,state};
}

test('outline is one resumable call on a finished archive, leaving the selected legacy film and its scenes usable', async()=>{
  const {opts, calls, state} = await fixture(4, [beat(2),beat(4)]);
  await planCinema(opts);
  delete state.planBaseKey;
  delete state.planAdaptation;
  opts.planIndex = 1;
  await sceneCinema(opts);
  const history = structuredClone(state);
  calls.length = 0;
  opts.jobId = 'outline-1';
  await outlineCinema(opts);
  await outlineCinema(opts);
  assert.equal(calls.length,1);
  assert.equal(calls[0].kind,'cinemaOutline');
  assert.equal(calls[0].input.priorPlan.title, '回程');
  assert.equal(calls[0].input.targetSeconds,120);
  assert.equal(calls[0].input.requirements.direction,opts.direction);
  assert.equal(state.outline.detectedForm,'prose');
  assert.equal(state.outline.form,'auto');
  for (const k of Object.keys(history)) assert.deepEqual(state[k],history[k]);
  const oldKey = state.outline.key;
  assert(cinemaStatus(opts).outlineReady);
  assert(cinemaStatus(opts).scenesReady);
  assert(!cinemaStatus(opts).selectionReady);
  assert(!cinemaStatus({...opts,form:'memoir'}).outlineReady);
  assert(!cinemaStatus({...opts,form:'other'}).plansReady);
  assert(cinemaStatus({...opts,minutes:180}).outlineReady);
  await assert.rejects(planCinema({...opts,jobId:'plan-1'}),/确认/);
  await assert.rejects(outlineCinema({...opts,jobId:'retry',call:async()=>{throw Error('未返回')}}),/未返回/);
  assert.equal(state.outline.key,oldKey);
  await outlineCinema({...opts,jobId:'outline-2'});
  assert.notEqual(state.outline.key,oldKey);
  assert(cinemaStatus(opts).plansReady);
  opts.chapters[2].text += '改稿';
  assert(!cinemaStatus(opts).outlineReady);
  await assert.rejects(outlineCinema({...opts,jobId:'outline-3'}),/全书解析/);
  await analyzeCinema({...opts,jobId:'read-2'});
  assert(!cinemaStatus(opts).outlineReady);
  await assert.rejects(planCinema({...opts,jobId:'plan-2'}),/提炼/);
});

test('confirmed selection keeps shared sources, excludes empty and dropped chapters, and carries locked anchors into both films', async()=>{
  const {opts, calls, state} = await fixture(8,
    [beat(1),beat(2,'drop'),beat(4,'drop'),beat(4),beat(6,'merge',4),beat(8,'rewrite')],[3]);
  await outlineCinema(opts);
  const outline = state.outline;
  assert.deepEqual(outline.beats.map(b=>[b.number,b.from,b.to]),[[1,1,1],[2,2,2],[3,4,4],[4,4,4],[5,5,6],[6,7,8]]);
  const changes = {4:{locked:true,note:'保留第一次回头。'},6:{locked:true,seconds:35}};
  opts.selection = {key:outline.key,changes,confirmed:true};
  assert(cinemaStatus(opts).selectionReady);
  await planCinema(opts);
  const {adaptation,sections,requirements} = calls.at(-1).input;
  assert.deepEqual(numbers(sections),[1,4,5,6,7,8]);
  assert.deepEqual(adaptation.requiredChapters,[4,8]);
  assert.equal(adaptation.beats[3].note,changes[4].note);
  assert.equal(adaptation.beats[5].seconds,35);
  assert.equal(adaptation.beats.reduce((s,b)=>s+b.seconds,0),120);
  assert.equal(requirements.form,'prose');
  for (const p of state.plans) {
    const refs = p.acts.flatMap(a=>a.chapters);
    assert(refs.includes(4)&&refs.includes(8));
    assert(!refs.includes(2)&&!refs.includes(3));
    assert.equal(p.acts.reduce((s,a)=>s+a.seconds,0),120);
  }
  assert(cinemaStatus(opts).plansReady);
  const draft = {key:outline.key,changes:{4:{note:'换个角度'}},confirmed:false};
  assert(cinemaStatus({...opts,selection:draft}).plansReady);
  assert(!cinemaStatus({...opts,selection:{...draft,confirmed:true}}).plansReady);
  const reordered = {...opts.selection,changes:{...changes,4:{note:changes[4].note,locked:true}}};
  assert(cinemaStatus({...opts,selection:reordered}).plansReady);
  await sceneCinema({...opts,selection:draft});
  const requests = calls.filter(c=>c.kind==='cinemaScenes');
  assert.equal(requests.length,3);
  for(const item of requests) {
    assert.deepEqual(item.input.adaptation,adaptation);
    assert(item.input.sources.every(s=>![2,3].includes(s.number)));
  }
  const invalid = {key:outline.key,changes:{2:{locked:true}},confirmed:true};
  assert(!cinemaStatus({...opts,selection:invalid}).selectionReady);
  await assert.rejects(planCinema({...opts,selection:invalid}),/取舍/);
  assert(cinemaStatus(opts).scenesReady);
});

test('single-source poetry may have several beats and one shared mandatory citation',async()=>{
  const {opts,calls,state}=await fixture(1,[beat(1),beat(1,'drop'),beat(1)]);
  opts.form = 'poetry';
  await outlineCinema(opts);
  assert.equal(state.outline.detectedForm,'poetry');
  assert.equal(calls.at(-1).input.requirements.form,'poetry');
  opts.selection={key:state.outline.key,confirmed:true,changes:{1:{locked:true},3:{locked:true}}};
  await planCinema(opts);
  assert.deepEqual(calls.at(-1).input.adaptation.requiredChapters,[1]);
  assert.deepEqual(numbers(calls.at(-1).input.sections),[1]);
});

test('oversized manuscripts retain their true final source and a lock after a large cut even if recaps omit those numbers',async()=>{
  const {opts,calls,state}=await fixture(4800,[beat(1,'drop'),beat(4800)]);
  await outlineCinema(opts);
  assert(numbers(calls.at(-1).input.sections).includes(4800));
  opts.selection={key:state.outline.key,confirmed:true,changes:{2:{locked:true}}};
  await planCinema(opts);
  const refs = numbers(calls.at(-1).input.sections);
  assert(!refs.includes(1));
  assert(refs.includes(4800));
  assert(state.plans.every(p=>p.acts.some(act=>act.chapters.includes(4800))));
});

test('an act at the source limit cannot silently lose a mandatory beat or displace other evidence', async()=>{
  const {opts, state} = await fixture(31,[beat(31)]);
  await outlineCinema(opts);
  opts.selection={key:state.outline.key,confirmed:true,changes:{1:{locked:true}}};
  const call=opts.call;
  opts.call=async(kind,input)=>{
    const packet=await call(kind,input);
    // The only beat's midpoint falls in act two.
    packet.result.plans[1].acts[1].chapters=Array.from({length:30},(_,i)=>i+1);
    return packet;
  };
  await assert.rejects(planCinema(opts),/已有 30 个来源章号/);
  assert(!state.planKey && !state.plans);
});

test('very dense sources compact quotations before starting scenes, retaining the confirmed brief and every source', async()=>{
  const {opts,state,calls}=await fixture(30,[beat(30)]);
  await outlineCinema(opts);
  opts.selection={key:state.outline.key,confirmed:true,changes:{1:{note:'保留雨声'}}};
  const call=opts.call;
  opts.call=async(kind,input)=>{
    const packet=await call(kind,input);
    if(kind==='cinemaPlans') {
      for(const act of packet.result.plans[0].acts) act.chapters=numbers(input.sections);
    }
    return packet;
  };
  await planCinema(opts);
  for(const note of Object.values(state.chapters)){
    // Escapable control characters expand the serialized context budget.
    note.facts=Array.from({length:7},()=>({...note.facts[0],detail:'\u0001'.repeat(72),name:'\u0001'.repeat(32)}));
  }
  await sceneCinema(opts);
  const {sources,adaptation}=calls.at(-1).input;
  assert.equal(sources.length,30);
  assert(sources.every(s=>s.facts.length===2));
  assert.equal(adaptation.beats[0].note,'保留雨声');
});
