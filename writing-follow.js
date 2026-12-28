// Store the chapter being watched, not just a boolean. A link or Back to
// another chapter is a request to read that chapter, even in the same tab.
export function writingFollow(storage) {
  const key = id => 'leafdraft-follow/' + id;
  return {
    record(bookId, chapterId) {
      try {
        if (chapterId) storage.setItem(key(bookId), chapterId);
        else storage.removeItem(key(bookId));
      } catch { /* Storage can be disabled. Following still works in this view. */ }
    },
    watching(bookId, chapterId) {
      try { return Boolean(chapterId) && storage.getItem(key(bookId)) === chapterId; }
      catch { return false; }
    },
  };
}
