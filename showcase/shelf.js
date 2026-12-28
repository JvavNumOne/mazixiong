$('try-write').addEventListener('click', () => {
  const book = library.books.find(b => b.id === samples[0].id);
  if (!book) return toast('请先重置示例书。');
  selectBook(book);
  changeView('writer');
});
$('reset-samples').addEventListener('click', () => {
  if (!confirm('恢复四部示例书的原文和设定？你对这些示例的修改会丢失。新建的书和影视项目会保留。')) return;
  const others = library.books.filter(book => !samples.some(sample => sample.id === book.id));
  library.books = [...structuredClone(samples), ...others];
  story = library.books[0];
  library.active = story.id;
  localStorage.setItem(libraryKey, JSON.stringify(library));
  location.reload();
});
