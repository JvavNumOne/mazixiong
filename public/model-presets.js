// Address and model are editable defaults, never an allow-list. Keep credentials
// separate from these hints and only reuse them for the exact saved endpoint.
const china = (label, baseUrl, model, hints) => ({
  group: '国内服务', label, baseUrl, model, protocol: 'openai', ...hints,
});
export const presets = {
  deepseek: china('DeepSeek', 'https://api.deepseek.com', 'deepseek-flash', { modelHint: '也可填 deepseek-v4-pro' }),
  qwen: china('通义千问 · 阿里云百炼', 'https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus', {
    hint: '北京地域，可换成业务空间专属地址',
    placeholder: 'https://…maas.aliyuncs.com/compatible-mode/v1',
  }),
  doubao: china('豆包 · 火山方舟', 'https://ark.cn-beijing.volces.com/api/v3', 'doubao-seed-2-2-turbo-261215', {
    modelHint: '填模型 ID 或 ep- 开头的接入点 ID',
  }),
  kimi: china('Kimi · 月之暗面', 'https://api.moonshot.cn/v1', 'kimi-k3.1-pro'),
  glm: china('智谱 GLM', 'https://open.bigmodel.cn/api/paas/v4', 'glm-5.4'),
  minimax: china('MiniMax · 稀宇科技', 'https://api.minimax.cn/v1', 'MiniMax-M4'),
  hunyuan: china('腾讯混元 · TokenHub', 'https://tokenhub.tencentmaas.com/v1', 'hy4-flash', { hint: '使用 TokenHub 在线推理密钥' }),
  qianfan: china('百度文心 · 千帆', 'https://qianfan.baidubce.com/v2', 'ernie-5.1'),
  spark: china('讯飞星火 X2', 'https://spark-api-open.xf-yun.com/x2', 'spark-x', { hint: '密钥请使用讯飞的 APIPassword' }),
  siliconflow: china('硅基流动', 'https://api.siliconflow.cn/v1', 'deepseek-ai/DeepSeek-V4-Flash', { modelHint: '保留厂商前缀和斜杠' }),
  huawei: china('华为云 MaaS', 'https://api.modelarts-maas.com/openai/v1', 'deepseek-v4.1-flash', { modelHint: '填写华为云已开通的模型 ID' }),
  step: china('阶跃星辰', 'https://api.stepfun.com/v1', 'step-3.5-flash'),
  yi: china('零一万物', 'https://api.lingyiwanwu.com/v1', 'yi-lightning'),
  baichuan: china('百川智能', 'https://api.baichuan-ai.com/v1', 'Baichuan2-Turbo'),
  sensenova: china('商汤日日新', 'https://api.sensenova.cn/compatible-mode/v1', 'DeepSeek-R1-Distill-Qwen-14B', {
    modelHint: '请按控制台已开通的模型填写',
  }),
  openai: { group: '国际服务', label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  anthropic: { group: '国际服务', label: 'Anthropic · Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6' },
  gemini: { group: '国际服务', label: 'Google · Gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: '' },
  custom: { group: '其他', label: '自定义服务', protocol: 'openai', baseUrl: '', model: '' },
};

export function identifyPreset(url) {
  if (!url) return 'custom';
  if (/^https:\/\/(?:[\w.-]+\.maas\.aliyuncs\.com|dashscope(?:-intl|-us)?\.aliyuncs\.com)\/compatible-mode\/v1$/.test(url)) return 'qwen';
  return Object.keys(presets).find(name => presets[name].baseUrl === url) || 'custom';
}
