import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alignShot, editCaption, realCues, restoreTrack, setTrack, trackOf } from '../public/drama/caption-sync.js';
import { subtitles } from '../public/drama/timeline.js';
import { createFilmPlan } from '../apps/drama-export.mjs';
import { registerCaptions } from '../apps/drama-asr.mjs';

const spoken = { tokens: Array.from('少爷七年了你这一件怎么还是这么短'),
  times: [5.52,5.7,6.36,6.54,6.78,7.38,7.62,7.74,7.86,8.04,8.16,8.28,8.34,8.46,8.58,8.7],
  peaks: [0, 12, 32], seconds: 9 };
const text = '少爷，七年了，你这一剑怎么还是这么短？';
const video = (c) => ({type:'drama',book:'test',workspace:'local',filename:c.repeat(64)+'.mp4'});
function episode(lines = [text]) {
  return {
    plan: [[0,9],[1,9]],
    mod: [0,1].map(() => ({dialogue:lines.map((line)=>({speaker:'少爷', line})),files:[video('a'),video('b')],take:0})),
    edits: {}, mutes: [], sub:1, level:30, duck:10, music:0, joins:{}, fxClips:[],
  };
}

test('a pause splits a long line at word times, while homophones keep the original spelling', () => {
  const e = episode(), track = alignShot(e,1,spoken);
  assert.equal(track.lines.length,2);
  assert.equal(track.lines.map(x=>x.text).join(''),text);
  assert.equal(track.lines[0].start,5.44);
  assert.equal(track.lines[1].start,7.3);
  assert.match(track.lines[1].heard,/一件/);
  assert.ok(track.lines[1].reason);
  assert.ok(track.lines[1].end<=9);
  assert.deepEqual(e.edits,{});
  setTrack(e,1,track);
  const lines = realCues(e);
  assert.equal(lines[1].subAt,9+5.44);
  assert.match(subtitles(lines),/00:00:14,440 --> 00:00:16,170/);
  const items = e.plan.map(() => ({file:video('a').filename,seconds:9,join:[0,0.4]}));
  const film = createFilmPlan({episode:e,ratio:0,outputResolution:'720P',revision:3},
    {episode:0,revision:3,lines,items},'local','test');
  assert.deepEqual(film.cues,lines.map(({subAt,subEnd,subtitle})=>({subAt,subEnd,subtitle})));
});

test('manual and locked lines survive batch retiming, even after splitting a preceding line', () => {
  const e = episode();
  e.edits.d1 = {shift:2.79,length:4.11};
  const before = realCues(e)[1];
  setTrack(e,0,alignShot(e,0,spoken));
  const current = realCues(e)[2];
  assert.equal(before.subAt,current.subAt);
  editCaption(e,current,{word:'少爷，七年了，你这一剑怎么还是这么短！'});
  assert.match(e.edits.d1.word,/！$/);
  assert.equal(alignShot(e,1,spoken).kept,1);
  assert.equal(alignShot(e,1,spoken,true).kept,0);
  editCaption(e,current,{locked:true});
  const track = alignShot(e,1,spoken,true);
  assert.equal(track.kept,1);
  assert.equal(track.lines[0].start+9,before.subAt);
  editCaption(e,realCues(e)[0],{locked:true});
  assert.ok(alignShot(e,0,spoken,true).lines.every(l=>l.locked));
});

test('timing and text belong to a take, support editing, round trip and one previous version', () => {
  const e = episode();
  setTrack(e,0,alignShot(e,0,spoken));
  editCaption(e,realCues(e)[0],{shift:0.3,length:1,word:'少爷啊，七年了，'});
  editCaption(e,realCues(e)[0],{shift:0.4});
  assert.equal(realCues(e)[0].subAt,5.74);
  const expected = structuredClone(realCues(e));
  e.mod[0].take=1;
  assert.equal(trackOf(e,0),undefined);
  assert.equal(realCues(e)[0].subtitle,text);
  e.mod[0].take=0;
  setTrack(e,0,alignShot(e,0,spoken,true));
  const saved = JSON.parse(JSON.stringify(e));
  restoreTrack(saved,0);
  assert.deepEqual(realCues(saved),expected);
  assert.equal(Object.hasOwn(trackOf(saved,0),'previous'),false);
  assert.equal(trackOf(saved,1),undefined);
});

test('no speech, omitted dialogue and extra words do not fabricate timings or change the script', () => {
  const e = episode(['请进。','你还好吗？','请进。']);
  const partial = {tokens:['请','进','请','进'],times:[0.5,0.9,7,7.3]};
  const track = alignShot(e,0,partial);
  assert.equal(track.lines[0].start,0.42);
  assert.equal(track.lines[2].start,6.92);
  assert.match(track.lines[1].reason,/未能匹配/);
  assert.equal(track.lines[1].start,realCues(e)[1].subAt);
  assert.equal(alignShot(episode([]),0,partial).extra,'请进请进');
  assert.deepEqual(alignShot(episode([]),0,{tokens:[],times:[]}).lines,[]);
  assert.equal(alignShot(e,0,{tokens:[],times:[]}).lines.every(l=>!!l.reason),true);
});

test('the caption endpoint checks current take, isolates workspaces and keeps successes after one failure', async () => {
  const e = episode();
  const routes = {};
  const app = {get:(path,fn)=>routes.get=fn, post:(path,options,fn)=>routes.post=fn};
  const pool = {connect:async()=>({query:async()=>({rows:[{episode:e}]}),release(){}})};
  const reply = {code(){return this},send(v){return v},header(){}};
  const req = {query:{episode:0},workspace:'local',body:{clips:[{index:0,filename:video('a').filename}]}};
  let calls=0;
  registerCaptions(app,{env:{},pool,scope:async r=>[r.workspace,'test'],filePath:()=>'/only/original',
    recognize:async(env,path)=>{
      assert.equal(path,'/only/original');
      if (++calls===1) throw Error('private details');
      return spoken;
    }});
  const bad = structuredClone(req);
  bad.body.clips[0].filename=video('b').filename;
  await assert.rejects(routes.post(bad,reply),{statusCode:409});
  await assert.rejects(routes.post({...req,workspace:'elsewhere'},reply),{statusCode:409});
  assert.equal(calls,0);
  req.body.clips.push({index:1,filename:video('a').filename});
  await routes.post(req,reply);
  await new Promise(resolve=>setImmediate(resolve));
  const status = await routes.get(req,reply);
  assert.equal(status.completed,2);
  assert.equal(status.results[1].speech.tokens[0],'少');
  assert.doesNotMatch(JSON.stringify(status),/private details|only\/original/);
  assert.equal((await routes.get({...req,workspace:'elsewhere'},reply)).id,null);
  assert.deepEqual(e.edits,{});
});
