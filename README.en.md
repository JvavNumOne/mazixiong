# Mazixiong · 码字熊

**An open-source workspace for writing Chinese novels and turning them into AI short dramas**

[**Live demo**](https://jvavnumone.github.io/mazixiong/) · [**Read four novels**](https://jvavnumone.github.io/mazixiong/gallery/#books) · [**Watch three episodes**](https://jvavnumone.github.io/mazixiong/gallery/#drama) · [简体中文](README.md) · [User guide in Chinese](docs/guide.zh-CN.md) · [Self-hosting in Chinese](docs/deploy.md) · [AGPL-3.0](LICENSE)

**Now complete · 《杀我的人，渡劫成功了》** spans **1,318 chapters in eight volumes**, nearly three million Chinese characters. Seven years after his death, Lu Chen opens his eyes where he was struck down. The swordsman speaks first. “You again?”

[Read chapter one in Chinese](https://jvavnumone.github.io/mazixiong/gallery/reader.html?book=dujie&chapter=1) · [Watch the first episode](https://jvavnumone.github.io/mazixiong/gallery/#episode-1) · [Resume reading](https://jvavnumone.github.io/mazixiong/gallery/reader.html?book=dujie)

Mazixiong connects **manuscripts, character relationships, clues, scripts, storyboards and finished episodes**. Start with a premise or import an existing novel. Pause to revise a scene, check it against an earlier chapter, then carry that material into an episode. Compare takes and bring the picture, dialogue, captions and transitions together on a timeline.

[![Open the writing desk and gallery](docs/screenshots/showcase.jpg)](https://jvavnumone.github.io/mazixiong/)

**Try it in Chinese.** Open [Journey to the West](https://jvavnumone.github.io/mazixiong/#book/sample-xiyouji/chapter/sample-xiyouji-1), explore the Monkey King’s relationship with his teacher, then inspect the [short drama storyboard](https://jvavnumone.github.io/mazixiong/drama.html) or take the [full 100-chapter text through the film planner](https://jvavnumone.github.io/mazixiong/cinema.html#pick-classics).

The browser demo needs no sign-in or API key. Edits stay in the browser. Continuations replay passages from the original texts and the planner uses local templates. The gallery has complete novels and playable episodes. [Self-host the app](docs/deploy.md) and connect the relevant services for live AI writing and video generation.

## Made with Mazixiong

### Compare a scene on the page and on screen

In the first chapter, meltwater soaks Lu Chen’s clothes as he kneels. His gaze falls on a pair of white boots trimmed with gold. Watch how the opening shot introduces the two characters through the boots and the kneeling figure before showing their faces.

| Title | Read in Chinese | Watch |
| --- | --- | --- |
| 我死了七年 | [Chapter 1](https://jvavnumone.github.io/mazixiong/gallery/reader.html?book=dujie&chapter=1) | [Episode 1 · 02:00](https://jvavnumone.github.io/mazixiong/gallery/#episode-1) |
| 这一剑，我不让了 | [Chapter 2](https://jvavnumone.github.io/mazixiong/gallery/reader.html?book=dujie&chapter=2) | [Episode 2 · 01:56](https://jvavnumone.github.io/mazixiong/gallery/#episode-2) |
| 恭迎少主破境 | [Chapter 3](https://jvavnumone.github.io/mazixiong/gallery/reader.html?book=dujie&chapter=3) | [Episode 3 · 02:00](https://jvavnumone.github.io/mazixiong/gallery/#episode-3) |

The complete novel and three episodes are available. Browse by volume or search by chapter number or title. Your browser saves your place. The author retains copyright in the novel. The software license does not cover the novels or videos.

### Three more novels

Each of the following novels spans eight volumes and 64 chapters. Together they contain about **640,000 Chinese characters**.

| Read the full novel | What to look for |
| --- | --- |
| [《春夜不许误钟》](https://jvavnumone.github.io/mazixiong/gallery/reader.html?book=spring) · Historical mystery | A palace bell and a neighborhood drum disagree. A bridge collapses. Watch a clock repairer follow a single curfew notice into the lives of an entire city. |
| [《请把我从直播里删掉》](https://jvavnumone.github.io/mazixiong/gallery/reader.html?book=live) · Workplace fiction | Forty seconds before her wedding, a bride asks to disappear from the livestream. The director can stop the feed. Who controls the footage that is already out there? |
| [《给家里寄一盘磁带》](https://jvavnumone.github.io/mazixiong/gallery/reader.html?book=tape) · Family drama | One side of a cassette reassures a family back home. The other holds a story the young factory worker never meant to send. The tape follows her from night shifts to a shop of her own. |

### [Watch three episodes of 《杀我的人，渡劫成功了》](https://jvavnumone.github.io/mazixiong/gallery/#drama)

[![Choose an episode in the screening room](https://jvavnumone.github.io/mazixiong/gallery/films/episode-1.jpg)](https://jvavnumone.github.io/mazixiong/gallery/#drama)

Watch the hands. A bell appears in a snowy courtyard. In the next episode the camera follows a sword hand through a strike, a dodge and a struggle over the weapon. A change of identity carries the question into the palace in episode three.

| Episode | Title | Segments | Runtime |
| --- | --- | ---: | ---: |
| 01 | 我死了七年 | 11 | 02:00 |
| 02 | 这一剑，我不让了 | 9 | 01:56 |
| 03 | 恭迎少主破境 | 10 | 02:00 |

Episode one is a studio export. Episodes two and three are cuts of the selected takes in storyboard order with their original audio. Total runtime is 5 minutes 56 seconds. Contains fantasy combat.

## Keeping a long novel consistent

- **Control the pace of each volume.** Set a closing event, outline the chapters and decide when to move on. Automatic writing checks whether the closing event has actually appeared in the text.
- **Track relationships over time.** If two friends fall out in chapter eight, you can revisit their earlier relationship while revising chapter two. Recorded changes link back to the passage behind them. Historical changes in older drafts need to be recorded first.
- **Connect a setup to its payoff.** Mark a sentence that raises a question, link it to the reveal several chapters later, then revisit both passages while revising.
- **Follow a character across locations.** The story map groups scenes by place and orders events. Check who was present when a secret was revealed.
- **Change course mid-draft.** The writing context includes the current cast, setting, scenes and plot beats. Pause a continuation, keep the lines you like, adjust the plan and resume.

## How the novel and production tools work together

| Stage | What carries over |
| --- | --- |
| Manuscript → script | Select chapters from the shelf. Adapt characters, events and locations into episodes while keeping the source passages available for review. |
| Series references → storyboard | Reuse character identities, costumes and locations across episodes. Select a different look for an earlier period or a flashback. |
| Episode → episode | Script generation follows the story in order, using the preceding episode and any recorded descriptions of its final frames. |
| Shot → shot | A continuous shot can use the last frame of the preceding take. Compatible models can also use video from that take. A scene change can start independently. |
| Storyboard → takes | Preview prompts and references. Regenerate an individual segment, compare versions and check the cut on either side. |
| Picture → finished episode | Align dialogue, original sound, music, effects and captions. Preview transitions and export an MP4 with burned-in subtitles or a separate SRT. |

**Connect your production tools.** In a self-hosted local account workspace, a writing model can draft the script. A ComfyUI workflow or a configured cloud service can produce reference images and video. FFmpeg can assemble the episode. Review the cuts before publishing. Visual continuity depends on the chosen model and references.

The **film workspace** can also analyze TXT and Markdown manuscripts, help you keep, condense, merge or cut events to fit a running time, and trace scenes back to their source. It can reuse analysis of unchanged chapters after revisions.

[Production guide](docs/guide.zh-CN.md) · [Caption alignment](docs/drama-captions.md) · [Building the browser demo](showcase/README.md#build-the-demo)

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

The novels, covers, episodes and video stills in the [gallery](https://jvavnumone.github.io/mazixiong/gallery/) are available to read and watch. Their respective rightsholders retain all rights. The software license does not cover these works.
