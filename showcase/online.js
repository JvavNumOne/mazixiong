// Loaded before the application modules. Only the four static editions may
// reach the network. All other calls resolve locally, including failures.
(() => {
  'use strict';
  const site = new URL('.', document.currentScript.src);
  const nativeFetch = window.fetch.bind(window);
  const editions = new Set(['xiyouji', 'sanguoyanyi', 'shuihuzhuan', 'liaozhai']
    .map(id => new URL('assets/classics/' + id + '.json', site).href));
  const json = (value, status = 200) => Response.json(value, { status });

  function play({ demoNext, draft = '' }) {
    if (!demoNext) return json({ message: '请手动编辑新章节。演示续写仅适用于四本示例书的首章。' }, 400);
    let start = demoNext.length;
    while (start && !draft.endsWith(demoNext.slice(0, start))) start--;
    if (start === demoNext.length) {
      return json({ message: '原文片段已播完。你可以继续编辑，或回书架重置示例。' }, 400);
    }
    const events = [
      { mode: 'demo', scope: 'section', plan: { goal: '接续原著中预留的一段文字，可随时暂停。', stopAfterSection: true } },
      { text: demoNext.slice(start) }, { done: true },
    ];
    return new Response(events.map(event => JSON.stringify(event)).join('\n') + '\n', {
      headers: { 'Content-Type': 'application/x-ndjson' },
    });
  }

  function findText({ question = '', draft = '', storyMap }) {
    const known = [...(storyMap?.characters || []), ...(storyMap?.locations || [])];
    const match = known.find(item => item.name && question.includes(item.name));
    const term = match?.name || question.trim();
    const i = term ? draft.indexOf(term) : -1;
    const context = match && [match.role, match.personality, match.detail].filter(Boolean).join(' ');
    const excerpt = i >= 0 ? '原文节选\n' + draft.slice(Math.max(0, i - 45), i + term.length + 80) : '';
    return json({ mode: 'demo', reply: [context, excerpt].filter(Boolean).join('\n\n')
      || '在线版只检索本章文字和设定。试试输入书中的人名、地点或原文中的词语。' });
  }

  async function localRequest(input, options = {}) {
    options.signal?.throwIfAborted();
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    if (editions.has(url.href) && (options.method || 'GET') === 'GET') {
      return nativeFetch(url.href, { credentials: 'omit', redirect: 'error', signal: options.signal });
    }
    if (url.origin === site.origin) {
      switch (url.pathname) {
        case '/api/v1/session': return json({}, 404);
        case '/api/status': return json({ mode: 'demo' });
        case '/api/generate': return play(JSON.parse(options.body));
        case '/api/review':
          return json({ review: { mode: 'demo', issues: [], summary: '已接续原著节选。点击正文即可修改，内容只保存在此浏览器。' } });
        case '/api/companion': return findText(JSON.parse(options.body));
      }
    }
    return json({ message: '在线演示不连接模型或后台服务。' }, 403);
  }
  Object.defineProperty(window, 'fetch', { value: localRequest, writable: false, configurable: false });
})();
