import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import { createSamples } from '../showcase/books.mjs';

const load = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
test('online writing samples and streamed continuations reproduce only the four published first chapters', async () => {
  const samples = createSamples();
  assert.deepEqual(samples.map(s => s.classicId), ['xiyouji', 'sanguoyanyi', 'shuihuzhuan', 'liaozhai']);
  const requests = [];
  const site = 'https://example.org/mazixiong/';
  const window = { fetch: (url, options) => requests.push({ url, options }) };
  runInNewContext(load('showcase/online.js'), {
    window, location: new URL(site), URL, Response, document: { currentScript: { src: site + 'online.js' } },
  });
  for (const {classicId, chapters, demoCredit} of samples) {
    const edition = JSON.parse(load('public/assets/classics/' + classicId + '.json'));
    assert.equal(demoCredit.license, edition.license);
    const [{body, demoNext}] = chapters;
    for (const offset of [0, 25]) {
      const draft = body + demoNext.slice(0, offset);
      const res = await window.fetch('/api/generate', {method:'POST', body: JSON.stringify({draft, demoNext})});
      const events = (await res.text()).trim().split('\n').map(line => JSON.parse(line));
      assert.equal(draft + events[1].text, edition.chapters[0].body);
      assert.equal(events[2].done, true);
    }
    await window.fetch('/mazixiong/assets/classics/' + classicId + '.json');
  }
  for (const url of ['/api/status', '/api/v1/session', '/api/unknown', 'https://example.net/',
    '/mazixiong/assets/classics/xiyouji.json?x=1', '/mazixiong/assets/classics/other.json']) {
    await window.fetch(url);
  }
  await window.fetch('/mazixiong/assets/classics/xiyouji.json', { method: 'POST', body: 'test' });
  assert.equal(requests.length, 4);
  assert.ok(requests.every(r => r.options.credentials === 'omit' && !r.options.body && r.options.redirect === 'error'));
});

test('Pages package excludes server configuration, account UI and non-classic samples', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mazixiong-demo-'));
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('../showcase/build.mjs', import.meta.url)), dir], {env:{}});
    const entries = readdirSync(dir, {recursive:true});
    assert.ok(entries.includes('.nojekyll'));
    assert.equal(entries.filter(name => name.endsWith('.json')).length, 4);
    assert.ok(!entries.some(name => /(^\.env|^admin|server|model-settings|recharge|cloud\.js|\.pem$)/.test(name)));
    for (const name of ['index.html','cinema.html','drama.html']) {
      const html = readFileSync(join(dir, name), 'utf8');
      assert.ok(html.indexOf('src="./online.js"') < html.indexOf('type="module"'));
      assert.match(html, /Content-Security-Policy/);
      assert.doesNotMatch(html, /id="cloud-login"|type="password"|id="model-settings-dialog"/);
    }
    assert.match(readFileSync(join(dir, 'drama/studio.js'), 'utf8'), /const isDemo = true;/);
    assert.match(readFileSync(join(dir, 'drama/cinema-store.js'), 'utf8'), /return localCinema\(kind,input\)/);
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
});

test('optional gallery builds just the viewer, without manuscripts or films', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mazixiong-viewer-'));
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('../showcase/build.mjs', import.meta.url)), dir, '--gallery'], {env:{}});
    const ui = readdirSync(join(dir, 'gallery')).sort();
    assert.deepEqual(ui, ['gallery.css','gallery.js','index.html','reader.css','reader.html','reader.js']);
    assert.match(readFileSync(join(dir, 'index.html'), 'utf8'), /href="\.\/gallery\/"/);
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
});
