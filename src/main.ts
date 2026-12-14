import {
  debounce,
  getIcon,
  MarkdownView,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
} from "obsidian";
import type {
  App,
  Command,
  Debouncer,
} from "obsidian";
import {
  buildPayload,
  placeHeaderActionFirst,
  stripLeadingFrontmatter,
} from "./payload";
import type { CopyAllNoteSettings } from "./payload";

export {
  buildPayload,
  placeHeaderActionFirst,
  stripLeadingFrontmatter,
};
export type { CopyAllNoteSettings };

const DEFAULT_SETTINGS: CopyAllNoteSettings = {
  includeFrontmatter: true,
  prependTitle: false,
  showNotice: true,
  showHeaderButton: true,
  icon: "copy",
};

const ACTION_CLASS = "copy-all-note-action";
const ACTION_SELECTOR = `.view-actions > .${ACTION_CLASS}`;
const ACTION_TOOLTIP = "Copy entire note";

function copyNotice(message: string, duration = 5000): void {
  new Notice(message, duration).containerEl.addClass("copy-all-note-notice");
}

// Obsidian can keep a draft in a property control until the user leaves it.
// Reading the Markdown is safe only after that edit reaches the view.
function editingProperty(active: Element | null): boolean {
  return !!active?.closest(".metadata-property, .metadata-property-key, .metadata-property-value")
    && active.matches(
      'input:not([type="checkbox"]):not([readonly]), textarea:not([readonly]), ' +
      '[contenteditable]:not([contenteditable="false"]), [role="textbox"]',
    );
}

class PendingPropertyEdit extends Error {}

function removeOrphanHeaderActions(view: MarkdownView, keep?: HTMLElement): void {
  view.containerEl.querySelectorAll<HTMLElement>(ACTION_SELECTOR).forEach((action) => {
    if (action !== keep && !view.contentEl.contains(action)) {
      action.remove();
    }
  });
}

function restoreFocus(activeElement: HTMLElement | null): void {
  if (activeElement) {
    try {
      activeElement.focus({ preventScroll: true });
    } catch {
      try {
        activeElement.focus();
      } catch {
        // Restoring focus is best-effort after the clipboard operation.
      }
    }
  }
}

function copyWithTextarea(markdown: string, ownerDocument: Document): void {
  // An empty selection can make execCommand report success without copying.
  if (markdown.length === 0) {
    throw new Error("The browser clipboard fallback cannot copy empty text.");
  }

  const HTMLElementConstructor = ownerDocument.defaultView?.HTMLElement;
  const activeElement =
    HTMLElementConstructor &&
    ownerDocument.activeElement instanceof HTMLElementConstructor
      ? ownerDocument.activeElement
      : null;
  const selection = ownerDocument.getSelection();
  const previousSelection = selection?.anchorNode && selection.focusNode
    ? {
        anchor: selection.anchorNode,
        anchorOffset: selection.anchorOffset,
        focus: selection.focusNode,
        focusOffset: selection.focusOffset,
      }
    : null;
  const textarea = ownerDocument.body.createEl("textarea", {
    cls: "copy-all-note-clipboard-buffer",
    attr: {
      readonly: "",
      "aria-hidden": "true",
    },
  });
  textarea.value = markdown;

  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, markdown.length);

    const legacyDocument = ownerDocument as unknown as {
      execCommand?: (commandId: string) => boolean;
    };

    if (!legacyDocument.execCommand?.call(ownerDocument, "copy")) {
      throw new Error("The browser clipboard fallback was rejected.");
    }
  } finally {
    textarea.remove();
    restoreFocus(activeElement);
    if (selection && previousSelection) {
      try {
        // Focusing can collapse the selection. Restore both ends afterwards.
        selection.setBaseAndExtent(
          previousSelection.anchor,
          previousSelection.anchorOffset,
          previousSelection.focus,
          previousSelection.focusOffset,
        );
      } catch {
        // The selected nodes can disappear while a mobile view is changing.
      }
    }
  }
}

async function writeClipboard(
  markdown: string,
  ownerDocument: Document,
  isCurrent: () => boolean,
): Promise<void> {
  const viewNavigator = ownerDocument.defaultView?.navigator;

  try {
    if (viewNavigator?.clipboard?.writeText) {
      await viewNavigator.clipboard.writeText(markdown);
      return;
    }
  } catch {
    // A current copy can still try the same-window fallback.
  }

  // WebKit rejects an outstanding write when a newer copy starts.
  if (isCurrent()) {
    // A retry must not blur a property the user just started editing.
    if (editingProperty(ownerDocument.activeElement)) throw new PendingPropertyEdit();
    copyWithTextarea(markdown, ownerDocument);
  }
}

export default class CopyAllNotePlugin extends Plugin {
  settings: CopyAllNoteSettings = { ...DEFAULT_SETTINGS };

  private readonly headerActions = new Map<MarkdownView, HTMLElement>();
  private copyCommand: Command | null = null;
  private headerRefreshQueued = false;
  private unloading = false;
  private latestCopy = 0;

  async onload(): Promise<void> {
    await this.loadSettings();
    if (this.unloading) return;

    // Deliberately use checkCallback, not editorCheckCallback: Reading view
    // has no editor, but the command must work there too.
    this.copyCommand = this.addCommand({
      id: "copy-entire-note",
      name: "Copy entire note",
      icon: this.resolveIcon(),
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);

        if (!view?.file) {
          return false;
        }

        if (!checking) {
          void this.copyFromView(view);
        }

        return true;
      },
    });

    this.addSettingTab(new CopyAllNoteSettingTab(this.app, this));

    this.registerEvent(
      this.app.workspace.on("layout-change", () =>
        this.scheduleHeaderActionRefresh(),
      ),
    );
    this.registerEvent(
      this.app.workspace.on("file-open", () =>
        this.scheduleHeaderActionRefresh(),
      ),
    );
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", () =>
        this.scheduleHeaderActionRefresh(),
      ),
    );

    this.app.workspace.onLayoutReady(() => {
      this.scheduleHeaderActionRefresh();
    });
  }

  onunload(): void {
    this.unloading = true;
    this.copyCommand = null;
    this.removeTrackedHeaderActions();
  }

  async saveSettings(rebuildHeaderActions = false): Promise<void> {
    if (rebuildHeaderActions) {
      if (this.copyCommand) {
        this.copyCommand.icon = this.resolveIcon();
      }

      this.refreshHeaderActions(true);
    }

    await this.saveData(this.settings);
  }

  private scheduleHeaderActionRefresh(): void {
    if (this.unloading || this.headerRefreshQueued) {
      return;
    }

    this.headerRefreshQueued = true;
    queueMicrotask(() => {
      this.headerRefreshQueued = false;

      if (!this.unloading) {
        this.refreshHeaderActions();
      }
    });
  }

  refreshHeaderActions(rebuild = false): void {
    if (this.unloading) {
      return;
    }

    if (rebuild) {
      this.removeAllHeaderActions();
    }

    if (!this.settings.showHeaderButton) {
      this.removeAllHeaderActions();
      return;
    }

    const liveViews = new Set<MarkdownView>();

    this.app.workspace.iterateAllLeaves((leaf) => {
      if (!(leaf.view instanceof MarkdownView)) {
        return;
      }

      const view = leaf.view;
      liveViews.add(view);

      if (view.file) {
        this.attachHeaderAction(view);
      } else {
        this.removeHeaderAction(view);
      }
    });

    for (const [view, action] of this.headerActions) {
      if (!liveViews.has(view) || !view.file || !action.isConnected) {
        action.remove();
        this.headerActions.delete(view);
      }
    }
  }

  private async loadSettings(): Promise<void> {
    const loaded = (await this.loadData()) as Partial<CopyAllNoteSettings> | null;

    this.settings = {
      includeFrontmatter:
        typeof loaded?.includeFrontmatter === "boolean"
          ? loaded.includeFrontmatter
          : DEFAULT_SETTINGS.includeFrontmatter,
      prependTitle:
        typeof loaded?.prependTitle === "boolean"
          ? loaded.prependTitle
          : DEFAULT_SETTINGS.prependTitle,
      showNotice:
        typeof loaded?.showNotice === "boolean"
          ? loaded.showNotice
          : DEFAULT_SETTINGS.showNotice,
      showHeaderButton:
        typeof loaded?.showHeaderButton === "boolean"
          ? loaded.showHeaderButton
          : DEFAULT_SETTINGS.showHeaderButton,
      icon:
        typeof loaded?.icon === "string" && loaded.icon.trim()
          ? loaded.icon.trim()
          : DEFAULT_SETTINGS.icon,
    };
  }

  private attachHeaderAction(view: MarkdownView): void {
    const trackedAction = this.headerActions.get(view);

    if (
      trackedAction?.isConnected &&
      view.containerEl.contains(trackedAction)
    ) {
      removeOrphanHeaderActions(view, trackedAction);
      placeHeaderActionFirst(trackedAction);
      return;
    }

    if (trackedAction) {
      trackedAction.remove();
      this.headerActions.delete(view);
    }

    removeOrphanHeaderActions(view);

    try {
      const action = view.addAction(
        this.resolveIcon(),
        ACTION_TOOLTIP,
        () => {
          void this.copyFromView(view);
        },
      );

      action.addClass(ACTION_CLASS);
      placeHeaderActionFirst(action);
      this.headerActions.set(view, action);
    } catch {
      console.error("Copy All Note: could not attach the Markdown view header action.");
    }
  }

  private removeHeaderAction(view: MarkdownView): void {
    const action = this.headerActions.get(view);

    if (action) {
      action.remove();
      this.headerActions.delete(view);
    }

    removeOrphanHeaderActions(view);
  }

  private removeAllHeaderActions(): void {
    this.removeTrackedHeaderActions();

    this.app.workspace.iterateAllLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView) {
        removeOrphanHeaderActions(leaf.view);
      }
    });
  }

  private removeTrackedHeaderActions(): void {
    for (const action of this.headerActions.values()) {
      action.remove();
    }

    this.headerActions.clear();
  }

  private resolveIcon(): string {
    const candidates = [
      this.settings.icon.trim(),
      "copy",
      "clipboard-copy",
      "clipboard",
    ];

    for (const icon of new Set(candidates)) {
      if (icon && getIcon(icon)) {
        return icon;
      }
    }

    return DEFAULT_SETTINGS.icon;
  }

  private async copyFromView(view: MarkdownView): Promise<void> {
    if (this.unloading) return;
    const request = ++this.latestCopy;
    const isCurrent = () => request === this.latestCopy && !this.unloading;

    try {
      const file = view.file;

      if (!file) {
        copyNotice("No Markdown note is open.", 3000);
        return;
      }

      const ownerDocument = view.containerEl.ownerDocument;
      const active = ownerDocument.activeElement;
      if (this.settings.includeFrontmatter && view.contentEl.contains(active) && editingProperty(active)) {
        throw new PendingPropertyEdit();
      }

      let markdown: unknown;
      try {
        markdown = view.getViewData();
      } catch {
        console.error("Copy All Note: current view data was unavailable.");
      }

      if (typeof markdown !== "string") {
        copyNotice("Could not copy note because its live content is unavailable.");
        return;
      }

      let payload: string;
      try {
        payload = buildPayload(markdown, file.basename, this.settings);
      } catch {
        // Parser diagnostics can include note text. Do not log or copy it.
        copyNotice("Could not copy note. Check the YAML frontmatter.");
        return;
      }
      await writeClipboard(payload, ownerDocument, isCurrent);

      if (isCurrent() && this.settings.showNotice) {
        copyNotice("Copied note", 2000);
      }
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof PendingPropertyEdit) {
        copyNotice("Finish editing the property, then copy again.");
        return;
      }
      console.error("Copy All Note: failed to copy the note.");
      copyNotice("Could not copy note. Try again or check clipboard access.");
    }
  }
}

class CopyAllNoteSettingTab extends PluginSettingTab {
  private readonly persistIconSettings: Debouncer<[], Promise<void>>;

  constructor(
    app: App,
    private readonly plugin: CopyAllNotePlugin,
  ) {
    super(app, plugin);
    this.persistIconSettings = debounce(
      async () => this.plugin.saveSettings(true),
      400,
      true,
    );
    this.plugin.register(() => {
      void this.persistIconSettings.run();
    });
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Include frontmatter")
      .setDesc("Keep a leading YAML frontmatter block in the copied Markdown.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.includeFrontmatter)
          .onChange(async (value) => {
            this.plugin.settings.includeFrontmatter = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Prepend title")
      .setDesc(
        "Add the note basename as a level-1 heading before the copied Markdown.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.prependTitle)
          .onChange(async (value) => {
            this.plugin.settings.prependTitle = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Show success notice")
      .setDesc("Show a short notice after the note is copied.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showNotice)
          .onChange(async (value) => {
            this.plugin.settings.showNotice = value;
            await this.plugin.saveSettings();
          }),
      );

    new Setting(containerEl)
      .setName("Show header button")
      .setDesc("Show the native action in each Markdown view header.")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showHeaderButton)
          .onChange(async (value) => {
            this.plugin.settings.showHeaderButton = value;
            await this.plugin.saveSettings(true);
          }),
      );

    new Setting(containerEl)
      .setName("Icon")
      .setDesc(
        "Advanced: enter a non-empty icon name. Unknown names fall back to copy, clipboard-copy, or clipboard.",
      )
      .addText((text) => {
        text
          .setPlaceholder(DEFAULT_SETTINGS.icon)
          .setValue(this.plugin.settings.icon)
          .onChange((value) => {
            const icon = value.trim();
            text.inputEl.setAttribute(
              "aria-invalid",
              icon ? "false" : "true",
            );

            if (!icon) {
              return;
            }

            this.plugin.settings.icon = icon;
            this.persistIconSettings();
          });

        this.plugin.registerDomEvent(text.inputEl, "blur", () => {
          if (!text.getValue().trim()) {
            text.setValue(this.plugin.settings.icon);
            text.inputEl.setAttribute("aria-invalid", "false");
            new Notice("Icon name cannot be empty.", 3000);
          }
        });
      });
  }
}
