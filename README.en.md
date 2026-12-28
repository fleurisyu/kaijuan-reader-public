<div align="center">

# Kaijuan · 开卷

**Bring the warmth of paper books to the screen.**

A paper-like, local-first ebook reader with optional AI-assisted reading.

Take a book off the shelf, turn its pages, highlight a passage and leave your own thoughts in its margins.

[**Try it in your browser — no installation**](https://fleurisyu.github.io/kaijuan-reader-public/) · [简体中文](README.md) · [Download ZIP](https://github.com/fleurisyu/kaijuan-reader-public/archive/refs/heads/main.zip)

</div>

![Traditional bookshelf with gold-embossed spines](docs/shelf.png)

## Open a book

The **[free browser trial](https://fleurisyu.github.io/kaijuan-reader-public/)** includes five built-in sample texts, natural page turning, annotation, bookmarks, letters and notebooks. It stores demo records only in the current browser and does not import private books or connect to AI, translation, accounts or cloud sync. No sign-in, API key or installation is needed.

The full local edition supports ebook import and optional AI and local translation. The interface is currently primarily in Chinese.

## Designed for readers who miss paper

- **Bookshelf & paper pages:** stacked and shelf views, pull a book out, realistic page-turn motion; two pages on desktop and one on narrow screens.
- **Annotate & remember:** pen underlines, highlighting, colored tabs, return bookmarks and annotations anchored to original text.
- **Letters & notebooks:** write a letter to an entire book, collect passages from different books, return to the original passage.
- **Navigate & export:** editable table of contents, in-book search, HTML/Markdown note export and reading-data backup.
- **Local Chinese–English translation:** first download the language pack; translate passages on your computer.
- **Optional AI reading assistance:** explanations and follow-up questions when explicitly requested, off by default.

![Double-page reading with paper texture and tools](docs/reader.png)

![Selected-passage translation in the local edition](docs/translation.png)

## Quick start: local edition

1. [Download the source ZIP](https://github.com/fleurisyu/kaijuan-reader-public/archive/refs/heads/main.zip) and extract it.
2. Install [Node.js](https://nodejs.org/) 22 or later.
3. Windows: double-click `启动开卷.cmd`; keep the terminal window open while reading. First launch attempts to install local translation dependencies.

macOS / Linux, from the extracted directory:

```sh
npm ci --ignore-scripts
npm start
```

Open the address shown in the terminal, for example http://127.0.0.1:4317. Ports can change if occupied. Use the same browser and address to keep your data. [Detailed setup and troubleshooting (Chinese)](docs/getting-started.zh-CN.md).

**Formats:** TXT, EPUB, Markdown, HTML and DOCX, up to 32 MiB per file. Scanned/image-based books and DRM-protected ebooks are not supported.

## Privacy & data

The public local edition stores your books, reading positions, annotations, bookmarks and saved AI answers in the current browser, without automatically uploading your library or synchronizing it across devices. Changing your browser, address, port or device, clearing site data or using private browsing may make records unavailable. Export backups; they do not include full book texts, so restore with the original ebooks.

AI assistance is off by default and requires your own [DeepSeek API key](https://platform.deepseek.com/api_keys), billed by your provider. Highlighting alone sends nothing. Explicitly submitting a question sends the selected passage, mode and question; extra context, title or prior answers require confirmation. Personal pen annotations stay local; the entire book is not automatically sent. The key is only retained on the current page.

Local translation requires a first-time language-pack download of approximately 253 MB per direction; after downloading, that direction runs on-device. Translation failure does not prevent reading or writing notes.

## Technology & status

Browser frontend in `public/`; a Node.js service in `server.js` for the local edition's optional features. `npm test` uses Node's test runner, without real AI credentials or model packs. The home page, paper and original cover assets were made with AI assistance. The secure static Pages trial is built separately; no backend or credentials are deployed.

[Changelog](CHANGELOG.md) · [Roadmap](docs/roadmap.md) · [Third-party notices](THIRD_PARTY.md) · [Issues and feedback](https://github.com/fleurisyu/kaijuan-reader-public/issues)

## License

The project's own code and original bundled assets use the [MIT + NO CLAUDE License (MITNC-1.0)](LICENSE): an MIT-style grant with exclusions described in Section 2, including specified Anthropic / Claude-related parties. Commercial use is not prohibited for eligible parties. This is **source-available software, not an OSI-approved open-source license**. Separate third-party licenses apply; the full license text governs.

If you miss the feel of paper books, try Kaijuan and tell us what you think. A star helps you follow future updates.
