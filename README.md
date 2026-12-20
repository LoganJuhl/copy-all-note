# Copy All Note

[![CI](https://github.com/LoganJuhl/copy-all-note/actions/workflows/ci.yml/badge.svg)](https://github.com/LoganJuhl/copy-all-note/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Tap the copy button in an Obsidian note's header to copy the entire note as Markdown, including unsaved edits. Then paste it wherever you need it.

## Why I built it

Obsidian is my first choice for building mind maps with AI agents. When I follow a link to a note, I often want to bring the whole thing into a prompt. I built Copy All Note so I could tap once in the header, skip selecting all the text, and keep my place in the note.

You decide where to paste. The plugin works offline and never sends your notes to an AI service.

## Install

Requires Obsidian **1.13.7** or newer on desktop or mobile. Installing the plugin does not require Node.js.

In Obsidian, open **Settings → Community plugins** and turn on community plugins if needed. Select **Browse**, search **Copy All Note**, then **Install** and **Enable**. You can also select **Add to Obsidian** from the [Community listing](https://community.obsidian.md/plugins/copy-all-note).

For manual installation, download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/LoganJuhl/copy-all-note/releases/latest) into the following folder.

```text
<Vault>/.obsidian/plugins/copy-all-note/
```

Reload Obsidian, then enable **Copy All Note** under **Settings → Community plugins**.

## Use

- Click the copy icon in the note header, in Editing or Reading view.
- Run **Copy entire note** from the Command Palette.
- Assign the command under **Settings → Hotkeys**.
- On Obsidian 1.13.7 mobile, open **Settings → Interface → Configure mobile toolbar → Add a command…**, then choose **Copy All Note: Copy entire note**.

In split panes and pop-out windows, the header button copies the note in that view. The command copies the active note.

**Editing a property?** Obsidian can keep the new value in the field until you leave it. If Copy All Note asks you to finish editing, click or tap in the note body and copy again. The clipboard stays unchanged until you retry. This also applies if you focused a field without changing it.

The output is Markdown. Obsidian may already have converted CRLF line endings to LF or removed a leading byte-order mark (BOM) before supplying the buffer. The plugin does not read the file from disk. The textarea fallback normalizes CRLF and lone CR line endings to LF before copying.

An empty output copies only if the Clipboard API accepts it. If that API is missing or rejects the request, the plugin reports a failure and leaves the clipboard unchanged. If Obsidian asks for clipboard access when you copy, that prompt is expected.

## Settings

Open **Settings → Copy All Note** or search for any of these options in Obsidian's settings.

- **Include frontmatter** is on by default. Turn it off to omit the leading YAML properties.
- **Prepend title** adds the filename without its extension as an H1. If you keep properties, the heading goes after the closing `---`. This option is off by default.
- **Show success notice** displays `Copied note` after a successful copy. Turning it off keeps error notices enabled.
- **Show header button** controls the icon. The command remains available when the button is hidden.
- **Icon** accepts a Lucide icon name. Unknown names fall back to `copy`, then `clipboard-copy`, then `clipboard`.

With the default settings the plugin copies the live Markdown unchanged. To locate properties for title insertion or removal, it looks for a YAML mapping or an empty block between leading `---` lines. Prose and lists between horizontal rules stay in the note. If the YAML parser rejects a closed block, the plugin stops and leaves the clipboard alone. An unclosed block is ordinary text. Review the copied text before sharing sensitive notes.

## Themes

The button uses Obsidian's `.clickable-icon.view-action` styling and inherits the theme's size and hover treatment. It does not change the editor, inline title, or Properties.

If a theme hides the view header, use the command, a hotkey, or the mobile toolbar. On Cupertino, the button goes at the start of the action row to preserve the theme's mode-switcher position.

## Privacy

**Clipboard access** lets the button and command write the note to your system clipboard. Copy All Note never reads what's already there or pastes for you. A successful copy replaces the previous clipboard contents.

The plugin reads the open note only when you trigger a copy. It makes no network requests, collects no telemetry, and never saves note text or modifies note files. Error logs omit details from the note view and clipboard. The settings file contains only on/off preferences and an icon name.

If the Clipboard API is missing or rejects the request, nonempty text is copied through a temporary off-screen textarea in that window, then removed. Focus and selection are restored where possible. A pending fallback runs only while its copy is the most recent one and the plugin is enabled. A clipboard write already submitted to the operating system can still complete.

Use synthetic note text in [GitHub Issues](https://github.com/LoganJuhl/copy-all-note/issues). For vulnerability reports, see [SECURITY.md](SECURITY.md).

## Development

Node.js 22.22.2 or newer is required for development.

```bash
npm ci
npm run dev
```

`npm run check` lints, typechecks, tests, builds, and checks release metadata. To build an installable folder, run `npm run release:prepare` and copy `dist/copy-all-note/` into `<Vault>/.obsidian/plugins/`.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the manual test matrix and [docs/RELEASING.md](docs/RELEASING.md) for release steps.

## License

[MIT](LICENSE) © 2026 Logan McKinley Juhl
