// Extract only complete JSON characters from the visible reply, keeping the
// separately validated continuation suggestion off the screen until the end.
const replyField = /^\s*(?:```(?:json)?\s*)?\{\s*(?:"direction"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*)?"reply"\s*:\s*"/s;
const completeString = /^(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*/;

export function companionReplyPrefix(output) {
  const start = output.match(replyField)?.[0].length;
  if (start === undefined) return '';
  const encoded = output.slice(start).match(completeString)[0];
  return JSON.parse(`"${encoded}"`).trimStart().replace(/[\uD800-\uDBFF]$/u, '');
}
