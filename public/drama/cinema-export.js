import { icon } from './icons.js';
import { projectFormat } from './output.js';
import { renderFps } from './render-plan.js';
import { musicNames } from './mix-library.js';

const time = (seconds) =>
  [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');

// The preview and the renderer both use the saved cut lengths. A re-edited
// scene may change every subsequent timecode without changing the outline.
export function cinemaTimeline(s, book, workspace) {
  const units = s.movie?.units;
  if (!Array.isArray(units) || !units.length || !Array.isArray(s.ids) ||
      s.ids.length !== units.length || s.ids.some((id, i) => id !== i) ||
      !Array.isArray(s.episodes) || s.episodes.length !== units.length) {
    throw Error('电影场次表与制作单元不一致，请重新核对项目。');
  }
  let total = 0, clips = 0;
  const rows = units.map((unit, index) => {
    const episode = s.episodes[index];
    const label = '第 ' + String(unit.scene).padStart(2, '0') + ' 场' +
      (unit.parts > 1 ? ' · ' + unit.part + '/' + unit.parts : '');
    const start = total;
    let issue = '', warning = '', seconds = 0;
    const plan = episode?.plan;
    if (!Array.isArray(plan) || !plan.length) issue = '尚未编写分镜';
    else {
      for (const [j, part] of plan.entries()) {
        const shot = episode.mod?.[j];
        const file = shot?.files?.[shot.take];
        if (!Number.isInteger(part?.[1]) || part[1] <= 0 || part[1] > 60) issue ||= '第 ' + (j + 1) + ' 段时长无效';
        else seconds += part[1];
        if (file?.type !== 'drama' || file.book !== book || (workspace && file.workspace !== workspace) ||
            !/^[a-f0-9]{64}\.mp4$/u.test(file.filename)) issue ||= '第 ' + (j + 1) + ' 段缺少本项目视频';
        if (shot?.stale || episode.flags?.includes('r' + j)) warning ||= '第 ' + (j + 1) + ' 段视频与新输入待复核';
      }
      clips += plan.length;
      if (plan.length > 120 || seconds > 180) issue ||= '请拆分过长的制作单元';
      if (seconds !== unit.seconds) warning ||= '剪辑时长与分场表相差 ' + Math.abs(seconds - unit.seconds) + ' 秒';
      if (episode.flags?.length) warning ||= '有 ' + episode.flags.length + ' 处剪辑待复核';
    }
    seconds ||= unit.seconds;
    total += seconds;
    return { index, label, title: unit.title, start, seconds, issue, warning };
  });
  return { rows, total, clips, issues: rows.filter((row) => row.issue) };
}

function el(tag, cls, ...children) {
  const element = document.createElement(tag);
  element.className = cls;
  element.append(...children);
  return element;
}

export function cinemaExport({ s, book, films, revision, openEpisode }) {
  const panel = el('section', 'plate stack');
  const page = el('div', 'stack', panel);
  page.id = 'cinema-export';
  panel.setAttribute('aria-label', '整片导出');
  const header = el('div', 'filmHead', el('div', 'inline', icon('film'), el('h2', '', '整片导出')));
  panel.append(header);
  let timeline, format;
  try {
    timeline = cinemaTimeline(s, book.id, films?.workspace);
    format = projectFormat(s);
  } catch (e) {
    panel.append(el('small', 'filmAlert', e.message));
    return page;
  }
  const { rows, issues, total, clips } = timeline;
  const done = rows.length - issues.length;
  header.append(el('span', 'tag ' + (issues.length ? 'gold' : 'green'), done + ' / ' + rows.length + ' 个单元已备齐'));
  const metric = (label, value) => el('div', 'specValue', el('small', '', label), el('strong', '', value));
  const info = el('div', 'specGroup',
    metric(issues.length ? '预计时长' : '全片时长', time(total)),
    metric('分镜段数', clips + ' 段'),
    metric('画幅 · 分辨率', format.ratio + ' · ' + format.resolution),
    metric('编码 · ' + renderFps + ' fps', 'H.264 / AAC'));
  const progress = el('progress', 'filmProgress');
  progress.max = rows.length;
  progress.value = done;
  progress.setAttribute('aria-label', '全片素材准备进度');
  panel.append(info, progress);
  const details = el('details', 'filmHistory', el('summary', '', '查看拼接顺序与时间码 · ' + rows.length + ' 个单元'));
  const open = (row, text) => {
    const button = el('button', 'textBtn', text);
    button.type = 'button';
    button.onclick = () => openEpisode(row.index);
    return button;
  };
  for (const row of rows) {
    const title = el('strong', '', row.label + '　' + row.title);
    const status = el('small', row.issue || row.warning ? 'filmWarn' : '', row.issue || row.warning || row.seconds + ' 秒');
    details.append(el('div', 'filmJob', el('div', 'filmHead',
      el('div', 'inline', el('small', 'mono', time(row.start)), title),
      el('div', 'inline', status, open(row, '打开')))));
  }
  panel.append(details);
  if (issues.length) {
    const row = issues[0];
    panel.append(el('div', 'filmHead', el('small', 'filmWarn', row.label + ' · ' + row.issue), open(row, '去补齐')));
  } else {
    const warnings = rows.filter((row) => row.warning);
    if (warnings.length) {
      const row = warnings[0];
      panel.append(el('div', 'filmHead',
        el('small', 'filmWarn', warnings.length + ' 个单元待复核，仍可按当前剪辑导出。' + row.label + ' · ' + row.warning),
        open(row, '去复核')));
    }
  }
  if (!films) {
    panel.append(el('small', 'filmWarn', '请在本机账号工作台完成整片导出。'));
    return page;
  }
  const delivery = el('select', '', new Option('独立 SRT', '1'), new Option('无字幕', '2'));
  delivery.setAttribute('aria-label', '整片字幕交付');
  const music = el('select', '', new Option('保留各单元配乐', 'keep'),
    ...musicNames.map((name, i) => new Option('全片连续 · ' + name, String(i))),
    new Option('去除全片配乐', 'none'));
  music.setAttribute('aria-label', '整片配乐');
  const musicNote = el('small', '', ''), captionNote = el('small', '', '');
  music.onchange = delivery.onchange = () => {
    musicNote.textContent = music.value === 'keep' ? '保留单元内的原声、配乐和音效。' :
      music.value === 'none' ? '仅去除独立配乐，保留原声与音效。' :
      '替换单元配乐，沿用配乐音量和对白避让，保留原声与音效。';
    captionNote.textContent = delivery.value === '1' ? '按全片时间码合并，跳过已关闭字幕的单元。' :
      '仅导出无字幕视频。';
  };
  music.onchange();
  const start = el('button', 'primary', icon('download'), el('span', '', '导出整片 MP4'));
  start.type = 'button';
  start.id = 'startCinema';
  start.dataset.book = book.id;
  start.dataset.episode = '-1';
  if (issues.length) start.dataset.block = 'missing';
  start.disabled = true;
  start.onclick = () => {
    const options = { movie: true, delivery: Number(delivery.value), score: music.value };
    return films.submit(book.id, -1, async () => ({ revision: await revision(), ...options }));
  };
  const note = el('small', '', '');
  note.id = 'cinemaNote';
  note.setAttribute('role', 'status');
  panel.append(
    el('small', '', '各单元之间直接切换，保留单元内的转场。'),
    el('div', 'reportFields',
      el('label', 'field', el('span', '', '整片配乐'), music, musicNote),
      el('label', 'field', el('span', '', '字幕交付'), delivery, captionNote)),
    el('div', 'foot', note, start),
  );
  page.append(films.list(book.id, -1));
  return page;
}
