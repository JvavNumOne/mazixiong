import test from 'node:test';
import assert from 'node:assert/strict';
import { cinemaService } from '../apps/cinema.mjs';
import {
  cinemaChapters, editedScene, cutFor, validateCinemaEdits, safeCinemaEdits,
} from '../public/drama/cinema-data.js';
import { editFields, renderPage } from '../public/drama/cinema-view.js';

const book = {
  id: 'novel', title: '等潮', _revision: 4,
  chapters: ['信封送到。', ' \n ', '两人离开。'].map((body, i) => ({ id: 'c' + i, _revision: 1, body })),
};
const chapters = cinemaChapters(book);
const state = {
  sceneKey: 'current',
  scenes: [1, 2].map(n => ({
    number: n, act: n, title: '潮汐', seconds: 60, location: '码头', characters: ['云生'],
    chapters: [n === 1 ? 1 : 3], summary: '等船。', opening: '抵达', ending: '离开', transition: '切走',
    dependsOn: n === 1 ? [] : [1], risk: '铺垫不足',
  })),
};
const form = {
  seconds: '40', title: ' 送信 ', location: '石阶', summary: '伸手。', chapters: '1、3',
  opening: '等候', ending: '走向台阶', transition: '脚步声', characters: '云生、子良，云生',
};
const available = new Map(chapters.map(c => [c.number,c]));
const saved = editedScene(form, state.scenes[0], available);
const edited = patch => ({
  minutes: 90, direction: '展现潮差。', planIndex: 0,
  cut: { key: 'current', order: [2, 1], removed: [2], changes: { 1: { ...saved, ...patch } } },
});

test('the scene form normalizes lists, accepts an empty cast and requires a location and nonempty source chapters', () => {
  assert.equal(saved.title, '送信');
  assert.equal(saved.seconds, 40);
  assert.deepEqual(saved.characters, ['云生','子良']);
  assert.deepEqual(saved.chapters, [1,3]);
  const read = fields => editedScene({ ...form, ...fields },state.scenes[0],available);
  assert.deepEqual(read({characters:''}).characters, []);
  for (const location of ['', '  \n ', undefined, null, 7, ['街边']]) assert.throws(() => read({ location }));
  for (const n of ['2', '3e0', '0x1', '', '1.2', '0']) assert.throws(() => read({ chapters:n }));
  for (const seconds of ['1e2','29','1201','', ['60']]) assert.throws(() => read({ seconds }));
  for (const seconds of ['30','1200']) assert.equal(read({ seconds }).seconds, Number(seconds));
});

test('the cut accepts editor output and never trusts scene numbers, act, dependencies, risks or original text', () => {
  const input = edited();
  const checked = validateCinemaEdits(input, state, chapters);
  assert.deepEqual(checked, input);
  assert.notEqual(checked.cut.changes[1], input.cut.changes[1]);
  const cut = cutFor(state,checked);
  assert.deepEqual(cut.scenes.map(s => s.number), [2,1]);
  assert.deepEqual(cut.kept.map(s => s.title), ['送信']);
  assert.equal(cut.seconds, 40);
  assert.equal(state.scenes[0].title, '潮汐');
  const invalid = [
    { number:2 }, { act:'1' }, { dependsOn:[2] }, { risk:'' }, { id:'chapter-id' },
    { text:'原文' }, { references:[] }, { chapters:[1,2] }, { chapters:[3,3] }, { chapters:['3'] },
    { chapters:[0] }, { chapters:'1' }, { chapters:[] }, { seconds:'40' }, { seconds:40.2 },
    { characters:['小雨',7] }, { characters:[''] }, { characters:'云生' }, { title:'' }, { summary:[] },
    { transition:null }, { location:'   ' }, { opening:'x'.repeat(3001) },
  ];
  for (const patch of invalid) assert.throws(() => validateCinemaEdits(edited(patch),state,chapters));
});

test('strict edits reject unknown keys, invalid options, stale versions and mismatched lists', () => {
  const cut = edited().cut;
  const invalid = [
    { minutes: '90' }, { minutes:null }, { minutes:241 }, { minutes:1 }, { minutes:2.5 },
    { direction: false }, { direction: '\0' }, { direction:'x'.repeat(3001) },
    { planIndex:'0' }, { planIndex:2 }, { planIndex:null }, { source:book }, { sceneKey:state.sceneKey },
    JSON.parse('{"__proto__":{}}'), { cut:null }, { cut:[] },
    ...[
      { key:'old' }, { order:[1] }, { order:[1,1] }, { order:[1,3] }, { order:['1','2'] },
      { removed:[1,1] }, { removed:[0] }, { removed:['2'] }, { removed:null }, { changes:[] },
      { changes:{'01':saved} }, { changes:{3:saved} }, { changes:{1:[] } }, { body: '正文' },
      { changes:JSON.parse('{"__proto__":{}}') },
    ].map(patch => ({cut:{...cut,...patch}})),
  ];
  for (const edits of invalid) assert.throws(() => validateCinemaEdits(edits,state,chapters));
  for (const settings of [{},{minutes:2},{direction:''},{planIndex:1},{minutes:240,direction:'忠实于原著'}])
    assert.deepEqual(validateCinemaEdits(settings,{},chapters),settings);
});

test('old browser records cannot supply raw attributes and a missing chapter only invalidates its own scene', () => {
  const html = '<人物> “你好” & 欢迎';
  const edits = edited({ title:html, summary:html });
  const checked = validateCinemaEdits(edits,state,chapters);
  const cut = cutFor(state,checked);
  const view = renderPage({
    cut, state, edits:checked, ui:{page:'scenes',scene:1}, status:{scenesReady:true},
  });
  assert(view.includes('&lt;人物&gt;'));
  assert(!view.includes(html));
  assert(!editFields(checked.cut.changes[1]).includes(html));
  const unsafe = edited({ seconds:'invalid', dependsOn:['invalid'] });
  unsafe.minutes = 'invalid';
  const clean = safeCinemaEdits(unsafe,state,chapters);
  assert.equal(clean.minutes,undefined);
  assert.equal(cutFor(state,unsafe).seconds,60);
  assert.equal(cutFor({...state,sceneKey:'next'},checked).seconds,120);
  edits.cut.changes[2] = { ...state.scenes[1], title:'第二次' };
  const changed = safeCinemaEdits(edits,state,[chapters[1]]);
  assert.equal(changed.cut.changes[1],undefined);
  assert.equal(changed.cut.changes[2].title,'第二次');
  assert.deepEqual(changed.cut.removed,[2]);
});

// Exercise the real HTTP handler and transaction boundary with an in-memory
// query stub. No database, model, credentials or user workspace is opened.
test('edit and start requests both check the submitted scene changes before persisting or queuing work', async () => {
  let handler;
  const app = { get(){}, addHook(){}, post(path,opts,fn){ handler = fn; } };
  const row = { revision:2, state, edits:edited(), job:null };
  let writes = 0, lookups = 0;
  const client = {
    release() {},
    async query(sql,args) {
      if (sql.includes('SELECT revision,job,edits,state')) return { rows:[structuredClone(row)] };
      if (sql.startsWith('SELECT writing_has_text')) {
        lookups++;
        return { rows:book.chapters.map(c=>({writing_has_text:!!c.body.trim()})) };
      }
      if (sql.startsWith('SELECT id,revision') && sql.includes('FROM books')) return { rows:[{...book}] };
      if (sql.startsWith('SELECT id,revision') && sql.includes('FROM chapters')) return { rows:book.chapters };
      if (sql.startsWith('UPDATE cinema_projects SET job')) {
        writes++;
        row.edits=JSON.parse(args[3]);
        return { rows:[{revision:++row.revision}] };
      }
      if (/^(BEGIN|COMMIT|ROLLBACK|SELECT set_config|INSERT INTO cinema_projects)/u.test(sql)) return {};
      throw Error('unexpected database access');
    },
  };
  cinemaService(app,{pool:{connect:async()=>client}});
  const post = (edits,extra) => handler({
    method:'POST',params:{book:'novel'},user:{workspace:'ws'},
    body:{command:'edit',workspace:'ws',revision:row.revision,edits,...extra},
  });
  await assert.rejects(post(edited({chapters:[2]})),{statusCode:400});
  await assert.rejects(post(edited({act:3}),{command:'start',action:'read'}),{statusCode:400});
  await assert.rejects(post(edited(),{state:{}}),{statusCode:400});
  await assert.rejects(post({direction:0}),{statusCode:400});
  await assert.rejects(post({}, {revision:1}),{statusCode:409});
  assert.equal(writes,0);
  await post({minutes:120});
  assert.equal(row.edits.minutes,120);
  assert.deepEqual(row.edits.cut,edited().cut);
  await post(edited({location:'路口'}));
  assert.equal(row.edits.cut.changes[1].location,'路口');
  await post({cut:{key:'current',removed:[]}});
  assert.equal(row.edits.cut.changes[1].location,'路口');
  assert.deepEqual(row.edits.cut.removed,[]);
  assert.equal(lookups,2);
  assert.equal(writes,3);
});
