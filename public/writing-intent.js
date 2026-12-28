const chapter = '(?:(?:这(?:一)?|本|此|当前)章(?:节)?|这张)';
const ending = '(?:写完|写好|完成|完结|收束|收尾|收章|写到(?:结尾|章末|章尾))';
const onset = '(?:现在|目前|到底)?(?:已经|已|算是|算)?';
const questionEnd = '(?:了?(?:吗|么|没有|没|吧)|没写完)';
const statusQuestion = new RegExp(`^(?:${chapter}(?:的?正文)?)?${onset}${ending}(?:${chapter})?${questionEnd}(?:啊|呢)?$`, 'u');
const statusCheck = new RegExp(`^(?:(?:${chapter}(?:的?正文)?)?(?:是不是|是否|有没有)${onset}${ending}了?|${chapter}(?:还(?:要|需要|用不用|能不能)继续写吗|写到哪(?:里|儿)?了)|可以(?:收章|收尾)了吗)$`, 'u');
const reviewRequest = new RegExp(`^(?:检查|核对|确认|判断)(?:一下)?${chapter}(?:完成情况|写没写完)?$`, 'u');

export const chapterSectionLimit = 16;

export function isChapterStatusQuestion(value) {
  if (typeof value !== 'string') return false;
  const clause = value.trim().replace(/[，,。！？!?；;]+$/u, '')
    .replace(/\s+/gu, '')
    .replace(/^(?:(?:请|麻烦)(?:你)?|帮我|想问|我问的是|看看|看一下|看下)+/u, '');
  const question = clause.replace(/^(?:检查|核对|确认|判断)(?:一下)?/u, '');
  return statusQuestion.test(question) || statusCheck.test(question) || reviewRequest.test(clause);
}
