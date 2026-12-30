# 码字熊运行和部署

## 本机开发

线上版使用 Node.js 22.12+ 与 PostgreSQL。独立本机版用 `node server.mjs --demo` 启动演示，默认地址为 `http://127.0.0.1:4174`。站点地址或端口变更后需要手动迁移书稿。线上版 Web、API 和 Worker 使用独立进程。

为开发启动一套独立 PostgreSQL。准备本机环境变量后运行数据库迁移，再分别启动三个进程。测试专用数据库缺少 pgvector 时，可设置 `LEAFDRAFT_VECTOR=off`，服务会走关键词与标签召回。开启语义检索需要安装 pgvector，再配置兼容的 1024 维 Embedding API。

```sh
npm ci
export DATABASE_URL='postgresql://USER:PASSWORD@127.0.0.1:5432/leafdraft_dev'
export APP_ORIGIN='http://127.0.0.1:5173'
export LEAFDRAFT_DEV_LOGIN=1
export LEAFDRAFT_DEV_PASSWORD='choose-a-local-password'
npm run db:migrate
```

在继承相同环境变量的三个终端分别运行 `npm run start:api`、`npm run start:worker` 和 `npm run dev:web`，打开 [本机开发页](http://127.0.0.1:5173)。输入自己的测试邮箱和上面设置的开发密码。接 DeepSeek 时，把 `AI_PROVIDER=api` 和服务端 API Key 配置到 API 和 Worker。开发账号的凭据只接受本机地址，生产启动需要 HTTPS 和持久的 JWT 签名密钥。

## 本机 Codex

账号版可以为这台电脑上的一个工作区开放「本机 Codex」。请先在运行 API 和 Worker 的系统账号下确认 `codex login status` 显示使用 ChatGPT 登录。按需设置 `CODEX_BIN` 为本机 CLI 的绝对路径。码字熊通过 [Codex App Server](https://developers.openai.com/codex/app-server/) 的标准输入输出创建临时会话，使用 [ChatGPT 登录](https://developers.openai.com/codex/auth/)，不需要把登录凭据复制到码字熊。

1. 用本人账号登录本地码字熊，从已登录的 `GET /api/v1/session` 响应取 `user.workspace`，也可以在本机数据库查询该账号对应的 `workspaces.id`。
2. 在 API 和 Worker 进程设置相同的 `LEAFDRAFT_CODEX_WORKSPACE`，值为上面的 UUID。仅限非生产环境，数据库、API、网页均使用本机回环地址。保持前端仅监听本机，不对外反向代理。运行 `npm run db:migrate` 后重启两个进程。使用 Node 的 `--env-file=.env` 启动时，两者都要加载该文件。
3. 登录该工作区，在书架头像菜单或写作台左下角打开「模型设置」，选择「本机 Codex」并启用。其他工作区没有此选项。已保存的个人 API Key 会保留。切换模型会让排队中的旧任务在下一步停下。

本机 Codex 写作消耗本机 ChatGPT 账号的 Codex 用量，不受码字熊每日模型步骤上限约束，也不预留或扣除码字熊积分。平台模型和个人密钥仍按 `LEAFDRAFT_DAILY_MODEL_STEPS` 计算最近 24 小时的调用次数，默认 120 次。若登录失效、Codex 额度用完或工作区授权撤销，模型请求会停止。要换用平台计费或个人密钥，需在页面自行切换。切勿把 `LEAFDRAFT_CODEX_WORKSPACE` 或本机登录凭据部署到线上。

## 容器部署

升级账号版时，请先用新版代码执行 `npm run db:migrate`，再更新 API、Worker 和 Web。迁移 013 为章节增加 `writing_memory` 字段，分批读取已有正文、人物卡和有效审稿记录来建立检索索引，不调用模型，不改正文和章节版本。大书库请预留迁移时间。独立本机版只需重启服务并刷新网页。

保持 Worker 和队列服务运行，让等待每日额度恢复的整书任务能按时再次执行。

1. 复制 `.env.online.example` 为 `.env.online`。填正式域名、JWT 签名密钥、数据库密码、私有 S3 兼容桶及其访问凭据。按需配置平台 DeepSeek Key 和下文的个人模型加密密钥，生产环境至少配置一种。使用托管 Embedding 或自托管兼容接口时填写 `EMBEDDING_URL`、`EMBEDDING_KEY`、`EMBEDDING_MODEL`。
2. 需要附加工作账号登录时，配置 OIDC；回调地址使用 `https://<域名>/api/v1/auth/callback`。身份提供商须签发可验证且已验证的邮箱声明。私有对象桶启用针对正式站点的 PUT CORS，允许 `Content-Type`，并允许浏览器上传带长度签名的文件；签名有效期五分钟，资料上限 5 MB。
3. 将域名解析到目标环境，运行 `docker compose --env-file .env.online up -d --build`。网关承载 Web 与流式 API，迁移先于 API 和 Worker 执行，数据库未对外映射端口。用托管 PostgreSQL 时，为三个服务注入独立数据库地址，并提前启用 pgvector。
4. 在正式环境分别验证登录、回调、原文件上传和索引、真实模型续写、SSE 暂停、账号隔离和数据库恢复。Compose 的数据库卷是持久卷。保留周期、时间点恢复与对象版本备份由部署方在目标环境配置。

## 个人模型配置

账号版的 API 和 Worker 必须共用同一把独立的 `LEAFDRAFT_MODEL_KEY`。用 `openssl rand -hex 32` 生成一次，把 64 位十六进制值保存到服务端密钥管理系统或受保护的 `.env.online`，与数据库分开备份。不要与 JWT 签名密钥共用，不要放进前端或在重启时重新生成。升级旧环境时先执行 `npm run db:migrate`，再重启 API 和 Worker。缺少这把密钥时，平台账号仍可用平台模型，已有个人密钥无法解密。丢失密钥后需恢复备份或让用户重新填写。

每个账户保存一组配置。服务端用 AES-256-GCM 加密 API Key，并绑定工作区、协议、基础地址和模型名。数据库只保存密文、随机数和认证标签，模型名与地址为明文。禁止在地址中夹带凭据，关闭网关、代理和监控中的请求体与鉴权头记录。个人密钥不会出现在设置查询、导出稿件或排队任务中。加密和连接限制参见 [OWASP 加密存储建议](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)、[Node.js crypto](https://nodejs.org/api/crypto.html) 和 [OWASP 服务端请求防护建议](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)。

支持公网 HTTPS 的 OpenAI Chat Completions、OpenAI Responses、Anthropic Messages 和 Gemini GenerateContent 接口。基础地址保留版本路径，去掉具体操作路径、参数和片段。连接会校验目标地址，不跟随跳转，不接受本机、私有网络或内部元数据地址。选用的服务商会收到相关正文、设定与参考片段，向量检索仍使用部署时的 Embedding 配置。

国内预设的模型 ID 可编辑，按服务商控制台的实际权限和地域选择。下面列出常用配置的官方说明。

| 服务商 | 填写要点 |
| --- | --- |
| [DeepSeek](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) | 默认 `deepseek-flash`，可改为 `deepseek-v4-pro`。 |
| [通义千问](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope) | 默认北京地域，可改为业务空间专属域名，保留 `/compatible-mode/v1`。 |
| [豆包](https://docs.volcengine.com/docs/82379/1494384?lang=en) | 填火山方舟模型 ID 或已开通的 `ep-` 接入点 ID。 |
| [Kimi](https://platform.kimi.com/docs/get-api-key)、[智谱 GLM](https://docs.bigmodel.cn/cn/api/introduction)、[MiniMax](https://platform.minimax.cn/docs/api-reference/text-openai-api) | 使用中国区推理密钥，按账号实际开通的模型填写。 |
| [腾讯混元](https://cloud.tencent.com/document/product/1823/132252)、[百度千帆](https://cloud.baidu.com/doc/qianfan-api/s/wmwbl48n4)、[讯飞星火](https://www.xfyun.cn/doc/spark/X1http.html) | 腾讯预设使用 TokenHub，星火 X2 需要 HTTP APIPassword。 |
| [硅基流动](https://docs.siliconflow.cn/docs/api/chat-completions-post)、[华为云 MaaS](https://support.huaweicloud.com/bestpractice-maas/bestpractice_maas_0003.html)、[商汤日日新](https://www.sensecore.cn/help/docs/model-as-a-service/nova/chat/ChatCompletions/ChatDeepReasoning) | 使用平台展示的完整模型 ID，保留大小写与厂商前缀。 |
| [阶跃星辰](https://github.com/stepfun-ai/Step-3.5-Flash/blob/main/README.md)、[零一万物](https://platform.lingyiwanwu.com/docs)、[百川智能](https://platform.baichuan-ai.com/docs/overDue) | 采用 OpenAI 兼容协议，可按控制台修改型号。 |

连接测试仅发送短消息，每个账号每分钟最多 6 次。个人模型测试和写作都不消耗码字熊积分，服务商可能收取费用。写作仍遵循 `LEAFDRAFT_DAILY_MODEL_STEPS` 限额。请求失败时直接报错，不自动切换到其他服务商。自动创作按启动时的配置版本执行，切换后将在下次模型步骤开始前停止，先前已发出的请求可能继续完成。

## 迁移已有书稿

在原本机站点书架点「导出工作区」，可得到包含正文、全书设定、章节画布、钩子和导入资料的 JSON 包。登录线上版后点「迁移本地稿件」，选择该包。服务端按书报告正文字符数、章数和校验摘要。导入包可安全重试，遇到同 ID 且内容不同的稿件会创建迁移副本。导入结束后，在新站抽查一章正文、一个钩子与一份资料。

「版本」入口可查看和恢复历史正文。连不上 API 时，当前页面继续将未同步修改写到账号对应的 IndexedDB。碰到跨设备版本冲突时，当前编辑会保留在浏览器中，可以从书架下载待同步稿件。

## 验证

```sh
npm test
TEST_DATABASE_URL='postgresql://USER:PASSWORD@127.0.0.1:5432/leafdraft_test' npm test
npm run build
```

带数据库地址的测试会创建测试账号和书稿，应使用专用测试库。集成测试包含另一个工作空间的越权检查、幂等迁移、RAG 停用、流式事件、暂停前缀和跨两章的队列调度。上线时用真实供应商环境复验 OIDC、S3、模型和向量服务。

## 账户与积分

启用 [运营后台](admin.md) 前请先运行数据库迁移并更新 Web 和 API。管理员通过服务器命令行授权，已有账号默认保留普通用户权限。

注册使用账号与密码。手机号、微信号和邮箱作为可空的资料字段预留。账户密码由 scrypt 加盐派生，登录返回带撤销会话的 JWT。浏览器使用 HttpOnly Cookie，直接调用 API 也可传 Bearer JWT。退出时撤销当前会话。

每个新账号赠送 100 积分，迁移时现有工作区一次性补齐同额初始赠送。结算按 1 元 = 10 积分，使用 DeepSeek 人民币价目表，并按北京时间的高峰、空闲及缓存状态区分。账本用 0.0000001 积分作为整数存储单位。发出请求前预留可用额度，收到完整用量后按实际扣除；未报告完整用量的调用释放预留并记录状态。断开浏览器流时，服务端尽量继续读取供应商尾帧完成结算。[DeepSeek 人民币价格](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)

## 积分充值

在账号版的「积分明细」中点击「充值」。当前每笔支持 1–1000 元整数金额，每元兑换 10 积分。金额以人民币分存储，数据库从金额计算积分。订单支付窗口为 10 分钟，每个账号每分钟最多新建 6 笔。充值不会改变模型调用已预留的积分。

### 配置收款渠道

使用申请并获准用于该网站及积分业务的商户产品。向 API 注入 [.env.online.example](../.env.online.example) 所列配置，密钥只保存在服务端。PEM 需要包含头尾行，可以用字面量 `\n` 表示换行。未配置或校验失败的渠道将显示「未开通」。切换商户前先完成旧订单的核对，换商户后旧单的付款入口会被隐藏。

| 渠道 | 服务端配置 | 支付平台通知路径 |
| --- | --- | --- |
| [微信支付 Native](https://pay.wechatpay.cn/doc/v3/merchant/4012791877) | 普通商户公钥模式。填写绑定的 `WECHAT_APP_ID`、商户号 `WECHAT_MCH_ID`、商户 API 证书序列号 `WECHAT_SERIAL_NO`、证书私钥 `WECHAT_PRIVATE_KEY`、32 字节 `WECHAT_API_V3_KEY`、微信支付公钥 ID `WECHAT_PUBLIC_KEY_ID` 和对应的 `WECHAT_PUBLIC_KEY`。 | `/api/v1/payments/wechat/notify` |
| [支付宝电脑网站支付](https://developer.alibaba.com/docs/doc.htm?articleId=105899&docType=1&treeId=270) | 默认 `ALIPAY_MODE=page`。填写应用 `ALIPAY_APP_ID`、收款方 16 位 PID `ALIPAY_SELLER_ID`、RSA2 应用私钥 `ALIPAY_PRIVATE_KEY` 和用于验签的支付宝公钥 `ALIPAY_PUBLIC_KEY`。使用普通公钥模式。 | `/api/v1/payments/alipay/notify` |

支付宝默认在新标签页打开收银台。商户签约及场景允许使用[当面付扫码](https://aipay.alipay.com/article/684)时，可改为 `ALIPAY_MODE=precreate`。微信和支付宝的二维码图片均在服务端本地生成。

回调默认使用 `APP_ORIGIN`，也可以设置单独的 `PAYMENT_ORIGIN`，例如 `https://pay.example.com`。该域名必须能从公网通过 HTTPS 访问，并将上表的 POST 路径转发到 API，完整保留请求体与签名头。单独域名还需配置相应的 DNS、证书和反向代理。确保服务器时间同步。运行数据库迁移并重启 API，Compose 会先执行迁移。

### 重试、取消和核对

- 业务接口使用登录态。创建请求携带 `operationId`、`channel`、`amountFen`。同一请求重试读取原单最新状态，同一个编号更改参数会收到 409。不同标签页的相同待付订单共用同一个单号。换渠道或改金额需先关闭原单。
- 只有两条通知 POST 路径使用平台签名鉴权。API 验证[微信通知签名和密文](https://pay.wechatpay.cn/doc/v3/merchant/4012791882)或[支付宝 RSA2 通知](https://developer.alibaba.com/docs/doc.htm?articleId=105902&docType=1&treeId=270)，核对订单归属、商户、金额、交易号及支付状态。确认支付后在同一事务内更新订单、余额和明细。每个渠道的第三方交易号唯一，充值流水的订单号唯一。相同通知可重复应答，冲突通知会报错并保留日志。
- 页面每 5 秒查询一次。API 每 15 秒扫描一批待核对订单，即使关闭网页或重启服务也能恢复查单。取消和到期先查单，确认未付后关单，同时付款成功则按支付结果入账。支付宝可能在使用付款入口前返回交易不存在，此时保留原单直至确认关闭或付款期限过后再核对，避免生成第二个有效入口。
- 出现「充值通知未入账」或长期「正在关闭订单」时，用商户订单号核对平台账单、渠道配置和后台日志。金额或交易号冲突须人工核实。退款、拒付、平台对账单下载未自动处理。正式收款前用各自的商户账号分别完成小额真实支付验收，核对平台记录、余额及唯一一笔充值明细。
