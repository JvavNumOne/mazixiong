export const writingQualities = {
  quick: {
    label: '速写', hint: '较短的思考时间，适合起草、短段续写。',
    effort: 'low', timeoutScale: 1, reasoningTokens: 0,
  },
  refined: {
    label: '精写', hint: '多推敲人物动机、情节因果和段落衔接，等待稍长。',
    effort: 'medium', timeoutScale: 2, reasoningTokens: 4096,
  },
  master: {
    label: '匠写', hint: '先审一遍场景安排，再深入推敲正文。适合转折、高潮和结尾，等待最长。',
    effort: 'high', timeoutScale: 3, reasoningTokens: 12288,
  },
};

export function normalizeWritingQuality(value) {
  return typeof value === 'string' && Object.hasOwn(writingQualities, value) ? value : 'quick';
}
