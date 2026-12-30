const kinds = ['state', 'promise', 'turn'];
const short = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const exactQuote = (value, text) => {
  const quote = short(value, 140);
  return quote.length >= 6 && text.includes(quote) ? quote : '';
};

export function readChapterOutline(value) {
  const goal = short(value?.goal, 200);
  const ending = short(value?.ending, 240);
  const beats = Array.isArray(value?.beats) ? value.beats.slice(0, 4).map(beat => short(beat, 180)).filter(Boolean) : [];
  const reward = short(value?.reward, 160);
  const tempo = ['brief', 'scene', 'climax'].includes(value?.tempo) ? value.tempo : '';
  return goal && beats.length && ending ? { goal, beats, ending, turn: short(value.turn, 280),
    ...(reward && { reward }), ...(tempo && { tempo }) } : null;
}

export function outlineKey(outline) {
  const parts = [outline.goal, outline.beats, outline.ending];
  if (outline.reward || outline.tempo) parts.push(outline.reward || '', outline.tempo || '');
  return JSON.stringify(parts);
}

export function readBeatEvidence(value, outline, text) {
  if (!outline || !Array.isArray(value)) return [];
  const seen = new Set();
  return value.slice(0, 12).flatMap(item => {
    const beat = item?.beat;
    const quote = text === undefined ? short(item?.quote, 140) : exactQuote(item?.quote, text);
    if (quote.length < 6 || !Number.isInteger(beat) || beat < 1 || beat > outline.beats.length || seen.has(beat)) return [];
    seen.add(beat);
    return [{ beat, quote }];
  });
}

export function missingBeats(outline, evidence = []) {
  const done = new Set(evidence.map(item => item.beat));
  return outline.beats.filter((_, index) => !done.has(index + 1));
}

export function readStoryNotes(value, source) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 12).flatMap(item => {
    const detail = short(item?.detail, 175);
    const quote = exactQuote(item?.quote, source);
    return detail && quote && kinds.includes(item.kind) ? [{ kind: item.kind, detail, quote }] : [];
  });
}

export function mergeStoryNotes(earlier = [], latest = []) {
  const unique = new Map();
  for (const note of [...earlier, ...latest]) {
    const key = `${note.kind}:${note.quote}`;
    unique.delete(key);
    unique.set(key, note);
  }
  return [...unique.values()].slice(-16);
}

export function readStoryArchive(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 18).flatMap(item => {
    const number = item?.number;
    const title = short(item?.title, 60);
    const detail = short(item?.detail, item?.kind === 'summary' ? 460 : 175);
    const quote = short(item?.quote, item?.kind === 'excerpt' ? 360 : 140);
    if (!Number.isSafeInteger(number) || number < 1 || !title) return [];
    if (item.kind === 'summary' ? !detail : ![...kinds, 'excerpt'].includes(item.kind) || !quote) return [];
    return [{ number, title, kind: item.kind, detail, quote }];
  });
}

// Search local drafts directly as well as the evidence captured when a section was reviewed.
// This lets existing manuscripts participate without a migration or a separate AI indexing pass.
export function selectStoryArchive(chapters, currentIndex, checkpoints, names, query) {
  const earlier = chapters.slice(0, currentIndex).flatMap((chapter, index) => chapter.body.trim()
    ? [{ chapter, number: index + 1, review: checkpoints[index]?.result }] : []);
  const focus = [...new Set(names.map(name => short(name, 48)).filter(name => name.length >= 2))].slice(0, 24);
  const words = query.match(/[\p{Script=Han}]{2,}/gu) || [];
  const windows = size => [...new Set(words.flatMap(part =>
    Array.from({ length: Math.max(0, part.length - size + 1) }, (_, index) => part.slice(index, index + size))))];
  const phrases = windows(3).slice(0, 42);
  const terms = windows(2).slice(0, 100);
  const recent = earlier.slice(-4).map(({ chapter, number, review }) => review?.summary
    ? { number, title: chapter.title, kind: 'summary', detail: review.summary, quote: '' }
    : { number, title: chapter.title, kind: 'excerpt', detail: '', quote: chapter.body.trimEnd().slice(-360) });
  const best = [];
  for (const { chapter, number, review } of earlier) {
    const score = text => focus.reduce((total, name) => total + (text.includes(name) ? 15 + name.length : 0), 0)
      + phrases.reduce((total, phrase) => total + (text.includes(phrase) ? 4 : 0), 0)
      + terms.reduce((total, term) => total + Number(text.includes(term)), 0);
    const candidates = readStoryNotes(review?.storyNotes, chapter.body).map(note => ({
      ...note, score: score(note.detail + note.quote) + (note.kind === 'promise' ? 5 : 4),
    }));
    if (focus.length || phrases.length) {
      for (const line of chapter.body.split(/\n+/u)) {
        const hit = focus.find(name => line.includes(name)) || phrases.find(phrase => line.includes(phrase));
        if (!hit) continue;
        const from = Math.max(0, line.indexOf(hit) - 90);
        const quote = line.slice(from, from + 260).trim();
        if (quote.length >= 6) candidates.push({ kind: 'excerpt', detail: '', quote, score: score(quote) });
      }
    }
    candidates.sort((left, right) => right.score - left.score);
    const turn = number > currentIndex - 4 && candidates.find(note => note.kind === 'turn');
    if (turn) recent.push({ ...turn, number, title: chapter.title });
    for (const note of candidates.filter(note => note.score >= 8).slice(0, 3)) {
      if (!recent.some(entry => entry.number === number && entry.quote.includes(note.quote))) {
        best.push({ ...note, number, title: chapter.title });
      }
    }
  }
  const selected = best.sort((left, right) => right.score - left.score || right.number - left.number).slice(0, 18 - recent.length);
  return readStoryArchive([...recent, ...selected].sort((left, right) => left.number - right.number));
}
