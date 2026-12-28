// Standalone Pages build. Never load .env, a backend, or a user's working library.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSamples } from './books.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, '../public');
const gallery = process.argv.includes('--gallery');
const out = resolve(process.argv.slice(2).find(arg => arg !== '--gallery') || 'dist/mazixiong');
const base = '/mazixiong/';
const repo = 'https://github.com/JvavNumOne/mazixiong';
const storage = 'mazixiong-experience-v1';
const samples = createSamples();
const text = file => readFileSync(file, 'utf8');
const files = new Map();
function add(name, content) {
  if (files.has(name) || name.includes('..') || name.startsWith('/')) throw Error('Invalid output ' + name);
  files.set(name, content);
}
function replace(code, from, to) {
  if (!code.includes(from)) throw Error('Demo integration needs updating at ' + from);
  return code.replaceAll(from, () => to);
}

const head = [
  '<meta name="referrer" content="no-referrer">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; script-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:; media-src \'self\' data: blob:; connect-src \'self\'; object-src \'none\'; base-uri \'none\'; form-action \'none\'; frame-src \'none\'">',
  '<script src="./online.js"></script>',
].join('\n  ');
const intro = [
  '<h1 id="home-title">从小说创作到短剧生成</h1>',
  '<p>把人物、伏笔和场景写进长篇，再把每一回拆成分镜。</p>',
  '<div class="demo-tools">',
  '<button id="try-write" type="button"><span data-icon="pen"></span>试写《西游记》</button>',
  gallery ? '<a href="./gallery/"><span data-icon="film"></span>读小说 · 看短剧</a></div>'
    : '<a href="./drama.html"><span data-icon="clapperboard"></span>看短剧分镜</a></div>',
  '<div class="demo-caption">在线体验 · 续写取自原著，改编使用本地模板<br>编辑仅存于当前浏览器，无需登录或密钥</div>',
].join('\n            ');
const footer = [
  '<footer class="home-container demo-footer">',
  '<small>码字熊 · 在线体验版</small>',
  '<a href="' + repo + '">GitHub 源码</a>',
  '<a href="' + repo + '/blob/main/THIRD_PARTY_NOTICES.md">版本与署名</a>',
  '<button id="reset-samples" type="button">重置示例书</button></footer>',
].join('\n        ');

function home(html) {
  return html.replace(/^.*(?:wallet|model-settings)\.css.*$\n/gm, '').replace(/<dialog id="(?:cloud-login|model-settings-dialog|points-dialog)"[\s\S]*?<\/dialog>/g, '')
    .replace(/<h1 id="home-title">[\s\S]*?<\/p>/, intro)
    .replace('</main>', footer + '\n      </main>')
    .replace('</head>', '<link rel="stylesheet" href="./online.css">\n</head>')
    .replace('<div class="workspace-menu">', '<a class="demo-source" href="' + repo + '">GitHub 源码 ↗</a>\n            <div class="workspace-menu">')
    .replace('码字熊是可以随时暂停与调整情节的 AI 小说写作台。', '用四部公版原著体验码字熊的写作、人物关系和影视分镜功能。')
    .replaceAll('我的书架', '公版书架').replace('新建空白小说', '新建小说')
    .replace('#pick-knowledge', '#pick-classics').replace('从知识库选书拍成电影', '查看四部公版原著的全文')
    .replace('>知识库<span data-icon="arrow-up-right"', '>全本原著<span data-icon="arrow-up-right"')
    .replaceAll('短剧生成', '短剧分镜').replaceAll('电影制作', '电影改编')
    .replace('在新标签页改编当前小说', '打开《西游记》分镜示例')
    .replace('>AI 写作<', '>原著续写<').replace('id="prompt"', 'id="prompt" readonly')
    .replace('提问、续写、改正文或调整设定…', '播放原著下一段，点击正文可自由编辑')
    .replace('配置模型后使用实时 AI 续写', '只播放原文节选')
    .replace('说说你在想什么…', '输入本章人物、地点或原文关键词…')
    .replace('>写一段<', '>演示续写<');
}
function application(code) {
  code = replace(code, "const cloudModule = await import('./cloud.js').catch(() => null);", 'const cloudModule = null;');
  code = replace(code, "import { mountModelSettings } from './model-settings.js';", "import { samples } from './seed.js';");
  code = replace(code, "const response = await fetch('/api/generate', {",
    "input.demoNext = item.demoNext;\n      const response = await fetch('/api/generate', {");
  code = replace(code, 'session.item.body += separator;', "separator = ''; // The excerpt already contains the original whitespace.");
  code = code.replace("mountModelSettings({ cloud, setMode, toast, setupDrawer });", '')
    .replaceAll("'写一段'", "'演示续写'").replaceAll('本地演示', '公版演示')
    .replace('下一节可以另给写作指令。', '原文片段已播完。可直接编辑正文，或回书架重置示例。')
    .replace('本节已核对', '播放完成').replace('演示核对', '原著节选')
    .replace("'/drama.html?from=' + encodeURIComponent(story.id)", "'/drama.html'");
  return code + '\n' + text(join(here, 'shelf.js'));
}
function cinema(code) {
  return code.replace('本次调用一次模型', '本次使用本地模板')
    .replace('按文体提取人物、事件、意象与情绪线索，每条记录保留原文依据。', '按章节抽取原句，演示从原著到电影方案的步骤。')
    .replace('生成新方案时才调用模型', '方案由本地模板生成')
    .replace(/使用当前写作模型，会消耗积分或个人模型额度。.*?<\/p>/,
      '在线演示仅按规则摘取原文并套用模板，不做 AI 分析或视频渲染。请保持本页打开。</p>')
    .replace(/function produce\(\)\{[\s\S]*?\n\}\nfunction download/,
      "function produce(){ throw Error('体验版可导出分场表，实际视频制作请自建服务。'); }\nfunction download");
}
function studio(code) {
  code = replace(code, 'const query = new URLSearchParams(location.search);', "const query = new URLSearchParams('demo=ready');");
  code = replace(code, "const isDemo = query.has('demo');", 'const isDemo = true;');
  return code.replace('已打开示例进度。第 03 集可体验单段重试，第 01 集可体验换版与重新导出。', '本地演示，不调用模型或渲染视频。第 01 集可查看分镜与混音，第 03 集可模拟重试。')
    .replaceAll('林照', '石猴').replaceAll('林舟', '群猴')
    .replaceAll('20 岁', '穿瀑后').replaceAll('27 岁', '穿瀑前')
    .replace('第 03 段为七年前的闪回，已匹配双辫便装。请核对出镜时期。', '第 03 段为石猴跳出水帘，已匹配湿毛造型。请核对出镜状态。')
    .replaceAll("'闪回'", "'穿瀑后'").replaceAll('港口海声', '山间水声')
    .replace("'汽笛', '开门', '脚步', '碗沿轻碰', '抽信'", "'山风', '碎石', '脚步', '石声', '水花'")
    .replace('(d.id === 2 && [1, 2, 3].includes(b)) || (d.id === 4 && [2, 3].includes(b))', 'd.id > 2 || (d.id === 2 && b >= 2)')
    .replace('([0, 8].includes(f) || (d.id === 2 && b === 3) ? 2 : 3)', '([0, 8].includes(f) ? 2 : 3)');
}

function adapt(name, code) {
  if (name.endsWith('.html')) {
    code = replace(code.replace('<meta charset="utf-8" />', '<meta charset="utf-8">'), '<meta charset="utf-8">', '<meta charset="utf-8">\n  ' + head)
      .replace('<title>码字熊', '<title>码字熊在线体验')
      .replace('class="product">影视创作', 'class="product">本地模板演示')
      .replace('class="product">短剧工作台', 'class="product">短剧演示');
  }
  if (name === 'index.html') code = home(code);
  if (name === 'app.js') code = application(code);
  if (name === 'library-data.js') {
    code = code.replace(/'七年前随船失踪.*?海难。'/, 'sample.premise').replace("? '悬疑' : ''", "? sample.genre : ''");
  }
  if (name === 'library.js') {
    code = code.replace('function jacketFor(book) {', 'function jacketFor(book) {\n  if (book.demoJacket) return book.demoJacket;')
      .replace('[book.genre, bookProgress(book)]', '(book.author ? [book.author, book.genre] : [book.genre, bookProgress(book)])')
      .replace("'上次写到 · ' + active.title", 'active.title')
      .replace("'继续写作'", "'打开写作台'");
  }
  if (name === 'drama/cinema-store.js') {
    code = replace(code, "import { requestDrama } from './adaptation.js';", "import { localCinema } from './cinema-local.js';");
    code = replace(code, 'return requestDrama(workspace,kind,input);', 'return localCinema(kind,input);');
  }
  if (name === 'drama/cinema-view.js') code = code.replace("'预计还需 '+fmt(s.estimates.total)+' 次模型调用'", "'浏览器本地处理 · 不调用模型'");
  if (name === 'drama/cinema.js') code = cinema(code);
  if (name === 'drama/studio.js') code = studio(code);
  if (name === 'drama/project-defaults.js') code = code.replace('写实悬疑，冷青色海雾，室内暖黄灯光，细腻胶片质感。', '东方神话，青绿山林，金色天光，水雾中保留石猴轮廓。');
  if (name === 'drama/mix-library.js') code = code.replace('潮汐来信', '花果山晨曲').replace('灯塔微光', '水帘微光');
  return code.replaceAll('雾港来信', name === 'drama/studio.js' ? '西游记·石猴出世' : '西游记')
    .replaceAll('leafdraft-library-v2', storage).replaceAll('leafdraft-library', storage + '-sources')
    .replace(/leafdraft-(story-v1|sidebar|chapter-replay|import-report|writing-follow)/g, storage + '-$1')
    .replaceAll('mazixiong-drama', storage + '-drama').replaceAll('inkbear-mix-files', storage + '-mix')
    .replace(/(["'\x60(])\/(?=assets\/|drama\.html|cinema\.html|app\.js|[a-z-]+\.css)/g, '$1' + base)
    .replaceAll('href="/"', 'href="' + base + '"').replaceAll("location.href = '/';", "location.href = '" + base + "';");
}

// The optional gallery contains the viewer only. It never reads a manuscript folder.
if (gallery) {
  for (const page of ['index.html', 'gallery.js', 'gallery.css', 'reader.html', 'reader.js', 'reader.css']) {
    add('gallery/' + page, text(join(here, 'gallery', page)));
  }
}
add('.nojekyll', '');
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) add(name, text(join(here, '..', name)));
for (const name of ['online.js', 'online.css']) add(name, text(join(here, name)));
add('drama/cinema-local.js', text(join(here, 'cinema-local.js')));
add('drama/demo.js', text(join(here, 'drama-demo.js')));
add('reading-catalog.js', 'export const catalog = [], catalogById = new Map(), catalogReferences = new Map();\n');
add('seed.js', [
  'export const samples = ' + JSON.stringify(samples) + ';',
  'export const initialStory = samples[0], sampleSources = [];',
  'const key = ' + JSON.stringify(storage) + ';',
  'if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ books:samples, active:initialStory.id, sourceBook:initialStory.id }));',
].join('\n') + '\n');

// Explicit client manifest. An unlisted file can never enter the artifact.
for (const name of text(join(here, 'public-files.txt')).trim().split('\n')) {
  const path = join(source, name);
  add(name, name.startsWith('assets/') || name.endsWith('.svg') ? readFileSync(path) : adapt(name, text(path)));
}
const allowed = new Set(files.keys());
function checkDirectory(dir, prefix = '') {
  if (!existsSync(dir)) return;
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    if (!prefix && f.isDirectory() && f.name === '.git') continue;
    if (f.isDirectory()) checkDirectory(join(dir, f.name), prefix + f.name + '/');
    else if (!f.isFile() || !allowed.has(prefix + f.name)) throw Error('Use a dedicated output directory');
  }
}
checkDirectory(out);
for (const [name, content] of files) {
  if (typeof content === 'string' && /雾港|林照|林舟|sk-[a-zA-Z0-9_-]{24,}|gh[pousr]_[a-zA-Z0-9]{30,}|-----BEGIN [A-Z ]*PRIVATE KEY/.test(content)) throw Error('Unexpected content in ' + name);
  mkdirSync(dirname(join(out, name)), { recursive: true });
  writeFileSync(join(out, name), content);
}
console.log(files.size + ' static files, ' + samples.length + ' public classics. Serve at ' + base);
