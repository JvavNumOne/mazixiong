import test from 'node:test';
import assert from 'node:assert/strict';
import { dramaTask, verifyDrama } from '../apps/drama.mjs';

const input = {
  requirements: { form: 'auto' }, title: '窗外', summary: '潮水来去，灯火忽明忽暗。', targetSeconds: 120,
  sections: [
    { number: 1, synopsis: '潮起' },
    { from: 2, to: 9, summary: '潮落', highlights: [{number: 3, detail: '灯灭'}, {number: 8, detail: '复明'}] },
  ],
};
const core = {
  protagonist: '窗前的视角', goal: '留下夜色', conflict: '光与暗',
  stakes: '留恋', arc: '从晦暗到明亮', ending: '孤灯复明',
};
const beat = (endChapter, action = 'keep') => ({
  endChapter, title: '潮起', summary: '水面映着灯光。', action, seconds: 60, reason: '奠定情绪',
  repair: '保留水声承接下一镜。', mergeInto: 0, dependsOn: [],
});
const result = { ...core, detectedForm: 'prose', beats: [beat(1), beat(3, 'drop'), beat(8, 'compress')] };
const verify = (beats, changes = {}) => verifyDrama('cinemaOutline',input,{...result,beats,...changes});
const task = (kind, changes = {}) => dramaTask({ kind, input: { ...input, ...changes } });

test('outline schema pins real chapter IDs, allows a single source and isolates the form for each request', () => {
  const generic = task('cinemaOutline');
  const single = task('cinemaOutline', {sections: [input.sections[0]], requirements: {form: 'poetry'}});
  const { beats, detectedForm } = generic.schema.properties;
  assert.deepEqual(detectedForm.enum,['novel','prose','poetry','memoir','other']);
  assert.deepEqual(single.schema.properties.detectedForm.enum,['poetry']);
  assert.deepEqual([beats.minItems,beats.maxItems],[1,24]);
  assert.deepEqual(beats.items.properties.endChapter.enum,[1,3,8]);
  assert.deepEqual(single.schema.properties.beats.items.properties.endChapter.enum,[1]);
  assert.equal(beats.items.properties.seconds.enum,undefined);
  assert.match(generic.instructions,/最后一段必须为 8/);
  const oneInput = JSON.parse(single.prompt);
  assert.equal(verifyDrama('cinemaOutline',oneInput,{...result,beats:[beat(1)]}).detectedForm,'poetry');
  assert.equal(verifyDrama('cinemaOutline',oneInput,{...result,beats:[beat(1),beat(1)]}).beats.length,2);
  const large = task('cinemaOutline',{ sections:[{summary:'卷',highlights:Array.from({length:1000},
    (_,i)=>({number:i*2+1,detail:'灯火'}))}] });
  assert.deepEqual(large.schema.properties.beats.items.properties.endChapter,{ type:'integer',minimum:1,maximum:1999 });
});

test('outline verifies full coverage of listed sources, detailed errors, merge destinations and prior dependencies', () => {
  const beats = [beat(1),{...beat(3,'merge'),mergeInto:3},{...beat(8),dependsOn:[1,1,2,3,5,0]}];
  assert.deepEqual(verify(beats).beats[2].dependsOn,[1,2]);
  assert.equal(verify(result.beats).beats[1].seconds,0);
  assert.equal(verify([{...beat(8),seconds:0}]).beats[0].seconds,1);
  assert.throws(()=>verify([beat(1),beat(2),beat(8)]),/第 2 段.*章号 2/);
  assert.throws(()=>verify([beat(3),beat(1),beat(8)]),/第 2 段.*早于/);
  assert.throws(()=>verify([beat(3)]),/末章 8/);
  assert.throws(()=>verify([beat(8,'drop')]),/删除了全部/);
  assert.throws(()=>verify([{...beat(1,'merge'),mergeInto:1},beat(8)]),/合并目标/);
  assert.throws(()=>verify([{...beat(1,'merge'),mergeInto:2},beat(8,'drop')]),/合并目标/);
  assert.throws(()=>verify([beat(8,'invent')]),/取舍方式/);
  assert.throws(()=>verify([{...beat(8),seconds:-1}]),/秒数/);
  assert.throws(()=>verify([{...beat(8),repair:''}]),/第 1 段/);
  assert.throws(()=>verify([beat(8)],{detectedForm:'auto'}),/文体/);
  assert.throws(()=>verify([beat(8)],{arc:' '}),/核心主线/);
  assert.throws(()=>verify(Array(25).fill(beat(8))),/24/);
});

test('form applies across film development and leaves narrative requirements optional for essays and poetry', () => {
  const samples = {
    cinemaRead:{chapters:[{number:1,text:'月'}]}, cinemaSummary:{}, cinemaOutline:{}, cinemaPlans:{},
    cinemaScenes:{sources:[input.sections[0]],numbers:[1],act:1,plan:{title:'窗外'}},
  };
  for (const [kind,fields] of Object.entries(samples)) {
    assert.match(task(kind,{...fields, requirements:{form:'prose'}}).instructions,/按散文改编/);
    assert.match(task(kind,{...fields, requirements:{}}).instructions,/自动识别/);
    assert.throws(()=>task(kind,{...fields,requirements:{form:'constructor'}}), {statusCode:400});
  }
  assert.throws(()=>task('cinemaOutline',{targetSeconds:119}), {statusCode:400});
  assert.throws(()=>task('cinemaOutline',{requirements:'prose'}), {statusCode:400});
  assert.throws(()=>task('cinemaOutline',{priorPlan:{title:'旧稿'}}), {statusCode:400});
  assert.throws(()=>task('cinemaOutline',{sections:[{number:0}]}), {statusCode:400});
  const unit = {title:'月',requirements:{movie:true},chapters:[{number:1,text:'银光铺满江面。'}]};
  assert.match(dramaTask({kind:'analyze',input:unit}).instructions,/无人.*characters 填空数组/);
  assert.doesNotThrow(()=>verifyDrama('analyze',unit,{summary:'月升',characters:[],
    scenes:[{name:'河面',description:'夜，波光粼粼。',episodes:[1]}],
    chapters:[{number:1,synopsis:'月影映江心。',seconds:30}]}));
});

test('confirmed selection constrains plans and scenes, with same-chapter cuts and an independent scene budget', () => {
  const beats = result.beats.map((b,i)=>({
    ...b,from:b.endChapter,to:b.endChapter,number:i+1,seconds:i===1 ? 0 : 60,locked:i===0,note:'',
  }));
  const adaptation = {...core,form:'prose',beats,requiredChapters:[1]};
  const sections = [input.sections[0], {number:8,synopsis:'灯亮'}];
  const plans = task('cinemaPlans',{adaptation,sections});
  assert.match(plans.instructions,/两份方案均须遵守/);
  assert.match(plans.instructions,/严禁复活 drop/);
  assert.deepEqual(plans.schema.properties.plans.items.properties.acts.items.properties.chapters.items.enum,[1,8]);
  assert.throws(()=>task('cinemaPlans',{adaptation}),/已删除/);
  assert.throws(()=>task('cinemaPlans',{adaptation,sections,targetSeconds:200}),/总时长/);
  assert.throws(()=>task('cinemaPlans',{adaptation:{...adaptation,requiredChapters:[4]},sections}),/必留章号/);
  const same = beats.map(b=>({...b,from:1,to:1}));
  assert.doesNotThrow(()=>task('cinemaPlans',{adaptation:{...adaptation,beats:same},sections:[sections[0]]}));
  const scenes = task('cinemaScenes',{adaptation,sources:[sections[1]],numbers:[2],act:2,targetSeconds:60,plan:{title:'灯'}});
  assert.match(scenes.instructions,/只展开本批/);
});
