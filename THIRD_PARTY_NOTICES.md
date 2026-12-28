# Third-party notices and asset credits

The components below retain their own terms. Keep the credits and license notices with the materials you redistribute.

## Chinese classics

[The edition catalog](public/classics.js) identifies the four bundled texts. Each linked JSON file preserves the edition, attribution, source references and editorial changes. The original literary works are in the public domain. The Chinese Wikisource transcriptions and copyrightable edits based on them are shared under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Credit the contributors, identify changes and retain the same license for adaptations of that material.

| Edition and local data | Source and changes |
| --- | --- |
| [西遊記 · Journey to the West](public/assets/classics/xiyouji.json) by Wu Cheng'en | [E-book 23962](https://www.gutenberg.org/ebooks/23962) prepared by Leong Joana Kit Ieng. Chapter divisions, line breaks, duplicate text and missing characters were checked against [Chinese Wikisource contributors' text](https://zh.wikisource.org/wiki/西遊記). See `collation` for corrections. |
| [三國志演義 · Romance of the Three Kingdoms](public/assets/classics/sanguoyanyi.json) by Luo Guanzhong | [E-book 23950](https://www.gutenberg.org/ebooks/23950) prepared by Jian-Lun Huang. Chapter formatting, transcription marks and punctuation were edited with reference to [Chinese Wikisource contributors' text](https://zh.wikisource.org/wiki/三國演義). See `collation`. |
| [水滸傳 · Water Margin](public/assets/classics/shuihuzhuan.json) attributed to Shi Nai'an | [Chinese Wikisource contributors, 120-chapter edition](https://zh.wikisource.org/wiki/水滸傳_%28120回本%29). Navigation, wiki markup and variant notes were removed and line breaks adjusted. See `sourceRevisions` for the revision identifiers. |
| [聊齋志異 · Strange Tales from a Chinese Studio](public/assets/classics/liaozhai.json) by Pu Songling | [Chinese Wikisource contributors, twelve volumes](https://zh.wikisource.org/wiki/聊齋志異). Stories were separated and navigation and commentary removed. Two ambiguous glyphs in 小棺 are described by their components with reference to [文林社](https://www.wenlinshe.com/chapter/gudaiwenyi/liao-zhai-zhi-yi/juan-ba/xiao-guan.html). See `sourceUrls` and `notes`. |

The separate [reading catalog](public/reading-catalog.js) contains bibliographic references, source links and original writing exercises. It does not include the full texts of the modern works it lists.

## Font and illustrations

[brush.ttf](public/assets/brush.ttf) is a subset of [Ma Shan Zheng](https://github.com/googlefonts/mashanzheng). Copyright 2018 The Ma Shan Zheng Project Authors. The [SIL Open Font License 1.1](public/assets/brush-OFL.txt) accompanies the font.

The project used ImageGen for the [bookshelf and cover illustrations](docs/visual-assets.md), the book companion and its walk cycle, the ginkgo and favicon, and the desk image in [public/assets](public/assets/).

## Icons

[public/drama/icons.js](public/drama/icons.js) contains a selection from [Lucide](https://lucide.dev/license) 0.468.0, including icons derived from [Feather](https://github.com/feathericons/feather). The source includes Lucide's ISC notice.

### Feather portions · MIT License

```text
Copyright (c) 2013-2022 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 中文说明

四部古典作品的原作已进入公有领域。中文维基文库贡献者整理的文本及据此所作的可授权校订采用 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/deed.zh-hans)。各版本的出处、署名与整理记录见上表及对应数据文件。另收录的现代作品书目仅提供资料与写作练习。

马善政字体子集随附 [SIL OFL 1.1](public/assets/brush-OFL.txt)。短剧图标保留 Lucide 的 ISC 声明及 Feather 部分的 MIT 声明。分发这些素材时请一并保留相应署名与许可。
