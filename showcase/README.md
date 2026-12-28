# GitHub Pages 在线体验版

[公版书写作台](https://jvavnumone.github.io/mazixiong/) · [小说与短剧作品展](https://jvavnumone.github.io/mazixiong/gallery/) · [Build the demo](#build-the-demo)

在仓库根目录运行以下命令。需要 Node.js 22.12 或更高版本，无需安装 npm 依赖。

```sh
node showcase/build.mjs
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist
```

打开 [http://127.0.0.1:8080/mazixiong/](http://127.0.0.1:8080/mazixiong/)。页面使用项目路径 `/mazixiong/`。部署到其他路径时，请先调整构建脚本中的 `base`。

- **书架**从四部内置古籍分别取首章，预留结尾用于续写播放。人物、场景和伏笔是人工编排的演示数据。重置只恢复这四本示例，保留在当前浏览器新建的书。
- **短剧**使用《西游记》第一回改编的八集示例。电影工作台按规则摘录原句，演示取舍、片长和分场。两个工作台都不连接模型。
- **发布范围**由 [public-files.txt](public-files.txt) 明确列出。构建器不加载环境配置、工作区、账号服务或数据库。浏览器仅允许应用的数据请求读取四个指定古籍文件。页面、图片和脚本仍由站点提供。古籍录文、校订、字体等的署名见[第三方声明](../THIRD_PARTY_NOTICES.md)。
- **存储**使用访问者的浏览器，清除站点数据会丢失修改。请勿在公共体验站保存敏感资料。
- **作品展**与可编辑的示例分开。默认构建没有作品展入口。运行 `node showcase/build.mjs dist/mazixiong --gallery` 可生成只含界面的阅读器与播放器。需要自行提供已获授权的作品。源码没有读取本地稿件、生成目录或自动发布作品的逻辑。

GitHub Pages 用独立的 `gh-pages` 分支发布。请只部署检查过的静态输出。授权展示的小说、封面、剧集和截图不随源码按 AGPL 发布。

## Build the demo

Run the two commands above from the repository root with Node.js 22.12 or newer. The build needs no package installation, server configuration, credentials or database. Serve the generated files under `/mazixiong/`. Change `base` in the build script for another path.

The default package contains four classic texts, a storyboard based on the opening chapter of Journey to the West, and a local film planner. The editor replays the ending of each opening chapter. The planner uses excerpts and fixed templates. Browser storage holds edits and reading progress. Clearing site data removes them.

### Optional gallery

Run `node showcase/build.mjs dist/mazixiong --gallery` in a clean output directory. The flag adds the gallery interface and a link from the homepage. Provide a separate, reviewed `gallery/catalog.json` and the assets you have permission to publish. The build never scans a manuscript or media directory. Use lower-case letters, numbers and hyphens in book IDs. The viewer expects a file such as `gallery/books/example.json` for each book.

```json
{
  "books": [
    {"id":"example","title":"Sample","genre":"Fiction","description":"An opening scene.","words":8,"chapters":1,"cover":"covers/example.jpg"}
  ],
  "drama": {"title":"Sample series","description":"A sample episode."},
  "episodes": [
    {"number":1,"title":"Opening","duration":60,"file":"films/episode-1.mp4","poster":"films/episode-1.jpg"}
  ]
}
```

```json
{"title":"Sample","chapters":[{"volume":"Part one","title":"Opening","body":"The bell rang once before the bridge closed."}]}
```

Keep the media files separate from the software. The hosted gallery’s novels, covers, episodes and stills are for reading and viewing. The software license does not grant reuse rights to those works.
