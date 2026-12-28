# Mazixiong · 码字熊

**A writing desk for Chinese fiction and screen adaptation**

[简体中文](README.md) · [User guide in Chinese](docs/guide.zh-CN.md) · [Deployment in Chinese](docs/deploy.md) · [AGPL-3.0](LICENSE)

Two friends fall out in chapter eight. When you return to chapter two, the editor can show their relationship as it was then, using the changes recorded in the story. Trace a clue back to the sentence where it first appeared, then decide which scenes to keep when adapting the novel for the screen.

![The bookshelf with the fictional sample story Letters from Fog Harbor](docs/screenshots/bookshelf.jpg)

## Try a chapter

Install [Node.js](https://nodejs.org/) 22.12 or newer. We recommend Node.js 24. Clone the repository or unpack the source archive and run this command in the folder containing `server.mjs`.

```sh
node server.mjs --demo
```

Open [the bookshelf](http://127.0.0.1:4174). The demo needs no package installation, account or API key. It ignores writing model credentials and uses sample prose for continuations. Press `Ctrl+C` to stop the server.

The interface is in Simplified Chinese. These labels will help you find your way around.

1. **Explore the cast.** Under 《雾港来信》 (Letters from Fog Harbor), click **继续写作** (Continue writing). Open **章节设定 → 人物** on the right edge of the manuscript to see how the characters are connected.
2. **Plant a clue.** Select a sentence about the envelope and click **标记钩子**. Use **全书设定 → 钩子** to return to the original passage. In a later chapter you can mark the payoff.
3. **Try an adaptation.** Open the [film library](http://127.0.0.1:4174/cinema.html#pick-classics) and choose 《西游记》 (Journey to the West) to see its chapters and estimated model calls. The [short drama demo](http://127.0.0.1:4174/drama.html?demo) simulates production with illustrations and sample timings. It includes no recorded dialogue and produces no video files.

| Writing desk and character map | Film adaptation and chapter overview |
| --- | --- |
| [![Character relationships for the current chapter](docs/screenshots/people.jpg)](docs/screenshots/people.jpg) | [![Journey to the West in the film workspace](docs/screenshots/classic.jpg)](docs/screenshots/classic.jpg) |

## From novel to screenplay

- **Write and revise.** Organize a book into volumes, chapters and sections. Pause a continuation, edit the draft or change direction, then resume from the words you kept.
- **Check continuity.** Search across chapters and follow characters on the story map. Automatic writing records supported changes with quotes. It does not reconstruct a complete history for older drafts.
- **Adapt a manuscript.** Import TXT or Markdown, analyze chapters in batches and check decisions against the source. Keep, condense, combine or cut scenes. Reuse analysis for unchanged chapters after revisions.
- **Plan episodes.** Organize costumes, locations, shots and video prompts. Video generation, sound, captions and rendering require the corresponding tools and media.

## Connect a writing model

For the first run, copy [`.env.example`](.env.example) to `.env`. If you already have a configuration, edit it in place. Choose one option.

| Provider | Standalone configuration |
| --- | --- |
| DeepSeek | Set `AI_PROVIDER=api`, `DEEPSEEK_API_KEY` and an available `AI_MODEL`. |
| Chat Completions compatible endpoint | Set `AI_PROVIDER=api`, `AI_API_KEY`, `AI_BASE_URL` and `AI_MODEL`. Leave `DEEPSEEK_API_KEY` empty. |
| Local Codex CLI | Install the CLI, sign in and set `AI_PROVIDER=codex`. Use this option only on your own computer. |

Stop the demo and start the editor with your configuration.

```sh
node --env-file=.env server.mjs
```

**Privacy and cost.** Model requests can send prose, character notes and reference passages to your provider. Book analysis sends the selected chapters in batches. Charges may apply. Check existing shell variables, including `OPENAI_API_KEY`, and only submit material you have permission to share.

## Storage and self-hosting

| Mode | What to expect |
| --- | --- |
| Standalone | Manuscripts and adaptation projects live in the current browser. Keep the tab open during jobs. Use **导出工作区** in the bookshelf menu for backups and save adaptation progress and media separately. Clearing site data removes local work. |
| Account server | The web client, Node.js API, worker and PostgreSQL support accounts, revision history, synchronization and background jobs. Production requires HTTPS, private object storage and model configuration. |
| Media on a local account server | Bind the local workspace and configure media tools such as ComfyUI or Tencent Cloud. Local film export also needs FFmpeg, FFprobe and the project's video clips. |

The standalone server listens only on loopback. For a shared deployment, follow the [deployment guide](docs/deploy.md). Configure your domain, database credentials, signing and encryption keys, private bucket and model access in a copy of [`.env.online.example`](.env.online.example) named `.env.online`, then start the containers.

```sh
docker compose --env-file .env.online up -d --build
```

More documentation in Chinese covers [backups](docs/guide.zh-CN.md#备份和迁移), [architecture](docs/architecture.md), [administration](docs/admin.md) and [captions](docs/drama-captions.md).

## Development and contributions

```sh
npm ci
npm test
npm run build
```

Database tests require a dedicated `TEST_DATABASE_URL`. Set `LEAFDRAFT_TEST_FFMPEG` for optional rendering tests. Tests skip when the corresponding resources are unavailable. When reporting a problem, include the run mode, Node.js version and steps to reproduce with fictional text. Keep manuscripts, exports, private screenshots and credentials out of issues and commits.

## License and credits

The code is licensed under [GNU AGPL v3.0](LICENSE) (`AGPL-3.0-only`). Letters from Fog Harbor is a fictional example. The four classic texts, font and icons have separate credits and terms in [Third-party notices](THIRD_PARTY_NOTICES.md).
