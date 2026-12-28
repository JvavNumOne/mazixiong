# 码字熊 · Mazixiong

**中文长篇小说写作与影视改编工作台**

[English](README.en.md) · [使用指南](docs/guide.zh-CN.md) · [部署文档](docs/deploy.md) · [AGPL-3.0](LICENSE)

第八章里，两位同门已经决裂。回头改第二章时，他们还是朋友。码字熊能根据记录还原当时的人物关系。你也可以沿着伏笔跳回原句，把小说里的场景整理成短剧分镜或电影分场表。

![码字熊书房和内置悬疑示例《雾港来信》](docs/screenshots/bookshelf.jpg)

## 先试一章

安装 [Node.js](https://nodejs.org/) 22.12 或更高版本，推荐 24。克隆仓库或下载并解压源码，在包含 `server.mjs` 的目录运行以下命令。

```sh
node server.mjs --demo
```

打开 [本机书房](http://127.0.0.1:4174)。演示无需安装依赖、注册账号或填写密钥。`--demo` 会忽略写作模型凭据，续写使用内置示例。按 `Ctrl+C` 停止服务。

1. **看人物关系**　在《雾港来信》下点「继续写作」，打开正文右侧的「章节设定 → 人物」，查看林照、哥哥和邮局同事的关系。
2. **埋一处伏笔**　选中信封上的线索，点「标记钩子」。从「全书设定 → 钩子」回到原句，写到后文时再标记回收。
3. **试试改编**　打开[电影选书页](http://127.0.0.1:4174/cinema.html#pick-classics)，选择《西游记》查看章节和用量估算。也可以进入[短剧演示](http://127.0.0.1:4174/drama.html?demo)体验分集制作。演示使用模拟进度和示意图，不含人声录音，也不会生成真实视频。

| 写作台 · 章节人物关系 | 电影制作 · 全书总览 |
| --- | --- |
| [![正文和本章关系画布](docs/screenshots/people.jpg)](docs/screenshots/people.jpg) | [![西游记的章节与解析计划](docs/screenshots/classic.jpg)](docs/screenshots/classic.jpg) |

## 从长篇到分镜

- **写作与改稿**　按卷、章、节组织正文。随时暂停续写，修改人物设定或写作方向，再从保留的正文接着写。
- **前后核对**　用故事地图查看人物足迹，在全书中检索场景和线索。自动创作会为有原文依据的变化保留记录，旧稿不会自动补齐历史。
- **影视改编**　导入 TXT 或 Markdown，分批解析长篇，核对原文后决定保留、压缩、合并或删去哪些桥段。改稿后可复用未改动章节的解析结果。
- **分集制作**　按集整理角色造型、场景、分镜和视频提示词。视频生成、配音、字幕和合成需要相应的媒体服务与素材。

## 接入写作模型

首次配置时将 [`.env.example`](.env.example) 复制为 `.env`，选择一种方式。已有配置请直接编辑，避免覆盖。

| 方式 | 本机配置 |
| --- | --- |
| DeepSeek | 设置 `AI_PROVIDER=api` 和 `DEEPSEEK_API_KEY`，按账号可用模型填写 `AI_MODEL` |
| 兼容 Chat Completions 的服务 | 设置 `AI_PROVIDER=api`、`AI_API_KEY`、`AI_BASE_URL` 和 `AI_MODEL`，留空 `DEEPSEEK_API_KEY` |
| 本机 Codex | 安装并登录 Codex CLI，设置 `AI_PROVIDER=codex`，仅供个人本机使用 |

停止演示后启动服务。

```sh
node --env-file=.env server.mjs
```

**数据与费用**　接入模型后，服务商可能收到正文、人物设定和参考片段。全书分析会分批发送所选章节，可能产生费用。请核对终端中已有的模型环境变量，尤其是 `OPENAI_API_KEY`。只使用有权提交的内容。

## 数据保存与自托管

| 运行方式 | 数据和能力 |
| --- | --- |
| 独立本机版 | 书稿及改编进度保存在当前浏览器中。保持网页打开以继续任务。定期在书房菜单「导出工作区」，另存改编进度与素材。清除站点数据会丢失本机记录。 |
| 账号版 | Web、Node.js API、Worker 和 PostgreSQL 支持多用户、历史版本、跨设备同步和后台任务。生产环境还需 HTTPS、私有对象存储和模型配置。 |
| 本机账号版媒体功能 | 需要绑定本机工作区，按需连接 ComfyUI 或腾讯云等服务。本机成片导出另需 FFmpeg、FFprobe 和项目视频。 |

本机入口只监听回环地址。部署账号版请先阅读[运行和部署](docs/deploy.md)，根据 [`.env.online.example`](.env.online.example) 创建并填写 `.env.online`，再启动容器。

```sh
docker compose --env-file .env.online up -d --build
```

[备份与迁移](docs/guide.zh-CN.md#备份和迁移) · [架构说明](docs/architecture.md) · [运营后台](docs/admin.md) · [短剧字幕](docs/drama-captions.md)

## 开发与贡献

```sh
npm ci
npm test
npm run build
```

数据库集成测试需要独立的 `TEST_DATABASE_URL`，媒体测试按需设置 `LEAFDRAFT_TEST_FFMPEG`。缺少相应环境时部分测试会跳过。请用虚构片段复现问题，附上运行模式、Node.js 版本和操作步骤。不要提交稿件、工作区导出、密钥或含私人内容的截图。

## 许可与素材

项目代码采用 [GNU AGPL v3.0](LICENSE)（`AGPL-3.0-only`）。内置《雾港来信》是虚构演示。四部古典作品的整理文本、字体和图标各有来源与许可说明，见[第三方声明](THIRD_PARTY_NOTICES.md)。
