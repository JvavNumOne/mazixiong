export function locateRevisionEdits(draft, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 6) return null;
  const edits = [];
  for (const change of changes) {
    const { original, replacement } = change || {};
    if (typeof original !== 'string' || !original.trim() || original.length > 4500
      || typeof replacement !== 'string' || replacement.length > 4500 || original === replacement) return null;
    const start = draft.indexOf(original);
    if (start < 0 || draft.indexOf(original, start + 1) >= 0) return null;
    edits.push({ start, original, replacement });
  }
  return edits.sort((first, second) => first.start - second.start);
}

export function applyRevisionEdits(draft, edits) {
  if (!Array.isArray(edits) || !edits.length) return null;
  let end = 0;
  let offset = 0;
  const pieces = [];
  const undo = [];
  for (const edit of edits) {
    const { start, original, replacement } = edit || {};
    if (!Number.isSafeInteger(start) || start < end || start > draft.length
      || typeof original !== 'string' || typeof replacement !== 'string'
      || !draft.startsWith(original, start) || original === replacement) return null;
    pieces.push(draft.slice(end, start), replacement);
    undo.push({ start: start + offset, original: replacement, replacement: original });
    end = start + original.length;
    offset += replacement.length - original.length;
  }
  pieces.push(draft.slice(end));
  const body = pieces.join('');
  return body.trim() ? { body, undo } : null;
}
