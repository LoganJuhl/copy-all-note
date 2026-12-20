import { JSDOM } from "jsdom";
import {
  afterEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  MarkdownView,
  type App,
  type Command,
  type PluginManifest,
  type PluginSettingTab,
  type Setting,
  type SettingGroup,
  type TFile,
} from "obsidian";
import CopyAllNotePlugin from "../src/main";
import {
  notices,
  resetNotices,
  Setting as MockSetting,
} from "./obsidian.mock";

interface TestView extends MarkdownView {
  containerEl: HTMLElement;
  file: TFile | null;
  getViewData: () => string;
  addAction: (
    icon: string,
    title: string,
    callback: (event: MouseEvent) => unknown,
  ) => HTMLElement;
}

interface AppHarness {
  app: App;
  leaves: MarkdownView[];
  cachedRead: Mock;
  read: Mock;
}

function createDom(): JSDOM {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://obsidian.local/",
  });

  Object.defineProperty(dom.window.HTMLElement.prototype, "addClass", {
    configurable: true,
    value(this: HTMLElement, ...classes: string[]) {
      this.classList.add(...classes);
    },
  });

  Object.defineProperty(dom.window.HTMLElement.prototype, "createEl", {
    configurable: true,
    value(
      this: HTMLElement,
      tag: string,
      options?: { cls?: string; attr?: Record<string, string> },
    ) {
      const element = this.ownerDocument.createElement(tag);
      if (options?.cls) {
        element.className = options.cls;
      }
      for (const [name, value] of Object.entries(options?.attr ?? {})) {
        element.setAttribute(name, value);
      }
      this.appendChild(element);
      return element;
    },
  });

  Object.defineProperty(dom.window.HTMLElement.prototype, "empty", {
    configurable: true,
    value(this: HTMLElement) {
      this.replaceChildren();
    },
  });

  return dom;
}

function setClipboard(dom: JSDOM, writeText: Mock): void {
  Object.defineProperty(dom.window.navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
}

function createView(
  dom: JSDOM,
  markdown: string,
  basename = "Note",
): { view: TestView; actions: HTMLElement } {
  const { document } = dom.window;
  const containerEl = document.createElement("section");
  const actions = document.createElement("div");
  actions.className = "view-actions";
  containerEl.appendChild(actions);
  const content = containerEl.appendChild(document.createElement("div"));
  document.body.appendChild(containerEl);

  const view = Object.create(MarkdownView.prototype) as TestView;
  view.containerEl = containerEl;
  view.contentEl = content;
  view.file = { basename, path: `${basename}.md` } as TFile;
  view.getViewData = () => markdown;
  view.addAction = (icon, title, callback) => {
    const action = document.createElement("button");
    action.dataset.icon = icon;
    action.setAttribute("aria-label", title);
    action.addEventListener("click", (event) => callback(event));
    actions.appendChild(action);
    return action;
  };

  return { view, actions };
}

function createApp(saved = "SAVED"): AppHarness {
  const leaves: MarkdownView[] = [];
  const cachedRead = vi.fn(async () => saved);
  const read = vi.fn(async () => saved);
  const app = {
    vault: { cachedRead, read },
    workspace: {
      getActiveViewOfType() {
        return null;
      },
      iterateAllLeaves(callback: (leaf: { view: MarkdownView }) => void) {
        for (const view of leaves) {
          callback({ view });
        }
      },
      on() {
        return {};
      },
      onLayoutReady() {},
    },
  } as unknown as App;

  return { app, leaves, cachedRead, read };
}

function createPlugin(app: App): CopyAllNotePlugin {
  return new CopyAllNotePlugin(app, {} as PluginManifest);
}

async function copyFromView(
  plugin: CopyAllNotePlugin,
  view: MarkdownView,
): Promise<void> {
  await (
    plugin as unknown as {
      copyFromView(markdownView: MarkdownView): Promise<void>;
    }
  ).copyFromView(view);
}

afterEach(() => {
  vi.useRealTimers();
  resetNotices();
});

describe("copy behavior", () => {
  it.each([
    ["input", "metadata-property-key"],
    ["div", "metadata-property-value"],
    ["textarea", "metadata-property-value"],
  ])("does not copy stale YAML while a property %s is focused", async (tag, cls) => {
    const dom = createDom();
    const writeText = vi.fn();
    setClipboard(dom, writeText);
    const plugin = createPlugin(createApp().app);
    plugin.settings.showNotice = false;
    const { view } = createView(dom, "---\nstatus: old\n---\nBody");
    const field = dom.window.document.createElement(tag);
    field.className = cls;
    field.tabIndex = 0;
    if (tag === "div") field.setAttribute("contenteditable", "true");
    view.contentEl.appendChild(field);
    field.focus();

    await copyFromView(plugin, view);
    expect(writeText).not.toHaveBeenCalled();
    expect(dom.window.document.activeElement).toBe(field);
    expect(notices.map((n) => n.message)).toEqual(["Finish editing the property, then copy again."]);

    field.blur();
    view.getViewData = () => "---\nstatus: fresh\n---\nBody";
    await copyFromView(plugin, view);
    expect(writeText).toHaveBeenCalledExactlyOnceWith(view.getViewData());
  });

  it("still copies the body when a property is excluded, and other panes keep working", async () => {
    const dom = createDom();
    const writeText = vi.fn();
    setClipboard(dom, writeText);
    const plugin = createPlugin(createApp().app);
    const { view } = createView(dom, "---\nstatus: old\n---\nBody");
    const other = createView(dom, "Other");
    const row = view.contentEl.appendChild(dom.window.document.createElement("div"));
    row.className = "metadata-property";
    const field = row.appendChild(dom.window.document.createElement("input"));
    field.focus();
    await copyFromView(plugin, other.view);
    plugin.settings.includeFrontmatter = false;
    await copyFromView(plugin, view);
    expect(writeText.mock.calls).toEqual([["Other"], ["Body"]]);
    expect(dom.window.document.activeElement).toBe(field);
  });

  it("does not move focus out of a property during a delayed fallback", async () => {
    const dom = createDom();
    const plugin = createPlugin(createApp().app);
    const { view } = createView(dom, "Body");
    let reject!: () => void;
    setClipboard(dom, vi.fn(() => new Promise<void>((_, no) => { reject = no; })));
    const execCommand = vi.fn(() => true);
    Object.defineProperty(dom.window.document, "execCommand", { value: execCommand });
    const pending = copyFromView(plugin, view);
    const field = view.contentEl.appendChild(dom.window.document.createElement("input"));
    field.className = "metadata-property-value";
    field.focus();
    reject();
    await pending;
    expect(execCommand).not.toHaveBeenCalled();
    expect(dom.window.document.activeElement).toBe(field);
    expect(notices.map((n) => n.message)).toEqual(["Finish editing the property, then copy again."]);
  });

  it.each([true, false])("does not expose malformed properties during a transform (keep: %s)", async (keep) => {
    const dom = createDom();
    const writeText = vi.fn();
    setClipboard(dom, writeText);
    const plugin = createPlugin(createApp().app);
    plugin.settings.includeFrontmatter = keep;
    plugin.settings.prependTitle = keep;
    const { view } = createView(dom, "---\nkey: [broken\nprivate: do-not-log\n---\nBody");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await copyFromView(plugin, view);
    expect(writeText).not.toHaveBeenCalled();
    expect(notices.map((n) => n.message)).toEqual(["Could not copy note. Check the YAML frontmatter."]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("do-not-log");
  });

  it.each([true, false])("copies an empty buffer through the modern API (notice: %s)", async (showNotice) => {
    const dom = createDom();
    const writeText = vi.fn(async () => undefined);
    setClipboard(dom, writeText);
    const execCommand = vi.fn(() => true);
    Object.defineProperty(dom.window.document, "execCommand", { value: execCommand });
    const harness = createApp("SAVED SECRET");
    const plugin = createPlugin(harness.app);
    plugin.settings.showNotice = showNotice;
    const { view } = createView(dom, "");

    await copyFromView(plugin, view);

    expect(writeText).toHaveBeenCalledWith("");
    expect(harness.cachedRead).not.toHaveBeenCalled();
    expect(harness.read).not.toHaveBeenCalled();
    expect(execCommand).not.toHaveBeenCalled();
    expect(dom.window.document.querySelector("textarea")).toBeNull();
    expect(notices).toEqual(showNotice ? [{ message: "Copied note", timeout: 2000 }] : []);
  });

  it("keeps the second pane's copy when an earlier clipboard write rejects late", async () => {
    const dom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const first = createView(dom, "First pane");
    const second = createView(dom, "Second pane");
    harness.leaves.push(first.view, second.view);
    plugin.refreshHeaderActions();

    let rejectFirst!: (reason: Error) => void;
    let clipboardText = "";
    const writeText = vi.fn(async (text: string) => { clipboardText = text; })
      .mockImplementationOnce(() => new Promise<void>((_, reject) => { rejectFirst = reject; }));
    setClipboard(dom, writeText);
    const execCommand = vi.fn(() => {
      clipboardText = dom.window.document.querySelector("textarea")!.value;
      return true;
    });
    Object.defineProperty(dom.window.document, "execCommand", { value: execCommand });

    const pending = copyFromView(plugin, first.view);
    second.actions.querySelector("button")!.click();
    await vi.waitFor(() => expect(notices).toHaveLength(1));
    rejectFirst(new Error("Superseded clipboard write"));
    await pending;

    expect(writeText.mock.calls).toEqual([["First pane"], ["Second pane"]]);
    expect(clipboardText).toBe("Second pane");
    expect(execCommand).not.toHaveBeenCalled();
    expect(notices).toEqual([{ message: "Copied note", timeout: 2000 }]);
  });

  it("retries only the pop-out copy when overlapping writes in two windows reject", async () => {
    const mainDom = createDom();
    const popoutDom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const main = createView(mainDom, "Main note");
    const popout = createView(popoutDom, "Pop-out note");
    harness.leaves.push(main.view, popout.view);
    plugin.refreshHeaderActions();

    let rejectMain!: (reason: Error) => void;
    const mainWrite = vi.fn(() => new Promise<void>((_, reject) => { rejectMain = reject; }));
    const popoutWrite = vi.fn().mockRejectedValue(new Error("Pop-out clipboard unavailable"));
    setClipboard(mainDom, mainWrite);
    setClipboard(popoutDom, popoutWrite);

    const clipboardWrites: string[] = [];
    const execCommand = vi.fn(function (this: Document, command: string) {
      const buffer = this.querySelector("textarea");
      if (command !== "copy" || !buffer) return false;
      clipboardWrites.push(buffer.value);
      return true;
    });
    for (const dom of [mainDom, popoutDom]) {
      Object.defineProperty(dom.window.document, "execCommand", { value: execCommand });
    }

    const pending = copyFromView(plugin, main.view);
    popout.actions.querySelector("button")!.click();
    await vi.waitFor(() => expect(clipboardWrites).toEqual(["Pop-out note"]));
    rejectMain(new Error("Main clipboard unavailable"));
    await pending;

    expect(mainWrite).toHaveBeenCalledExactlyOnceWith("Main note");
    expect(popoutWrite).toHaveBeenCalledExactlyOnceWith("Pop-out note");
    expect(clipboardWrites).toEqual(["Pop-out note"]);
    expect(execCommand.mock.contexts[0]).toBe(popoutDom.window.document);
    expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
    expect(notices).toEqual([{ message: "Copied note", timeout: 2000 }]);
  });

  it.each(["resolve", "reject"])("ignores a pending clipboard %s after unload", async (outcome) => {
    const dom = createDom();
    const plugin = createPlugin(createApp().app);
    const { view } = createView(dom, "Pending copy");
    let resolveWrite!: () => void;
    let rejectWrite!: (reason: Error) => void;
    setClipboard(dom, vi.fn(() => new Promise<void>((resolve, reject) => {
      resolveWrite = resolve;
      rejectWrite = reject;
    })));
    const execCommand = vi.fn(() => true);
    Object.defineProperty(dom.window.document, "execCommand", { value: execCommand });

    const pending = copyFromView(plugin, view);
    plugin.onunload();
    if (outcome === "reject") rejectWrite(new Error("Clipboard unavailable"));
    else resolveWrite();
    await pending;

    expect(execCommand).not.toHaveBeenCalled();
    expect(notices).toEqual([]);
  });

  it("uses the clicked pop-out view's clipboard instead of the main window", async () => {
    const mainDom = createDom();
    const popoutDom = createDom();
    const mainWrite = vi.fn(async () => undefined);
    const popoutWrite = vi.fn(async () => undefined);
    setClipboard(mainDom, mainWrite);
    setClipboard(popoutDom, popoutWrite);
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const { view } = createView(popoutDom, "Pop-out text");

    await copyFromView(plugin, view);

    expect(popoutWrite).toHaveBeenCalledWith("Pop-out text");
    expect(mainWrite).not.toHaveBeenCalled();
  });

  it("runs the registered command without requiring an editor", async () => {
    const dom = createDom();
    const writeText = vi.fn(async () => undefined);
    setClipboard(dom, writeText);
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const { view } = createView(dom, "Reading view text");
    (
      harness.app.workspace as unknown as {
        getActiveViewOfType: () => MarkdownView | null;
      }
    ).getActiveViewOfType = () => view;

    await plugin.onload();

    const command = (
      plugin as unknown as { copyCommand: Command | null }
    ).copyCommand;
    expect(command?.checkCallback).toBeDefined();
    if (!command?.checkCallback) {
      throw new Error("The copy command did not register a check callback.");
    }

    expect(command.checkCallback(true)).toBe(true);
    expect(command.checkCallback(false)).toBe(true);

    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("Reading view text");
    });
  });

  it("keeps an inactive note private when the active pane has no Markdown file", async () => {
    const dom = createDom();
    const writeText = vi.fn();
    setClipboard(dom, writeText);
    const harness = createApp();
    const inactive = createView(dom, "Inactive note");
    const fileless = createView(dom, "");
    fileless.view.file = null;
    harness.leaves.push(inactive.view, fileless.view);
    const readInactive = vi.spyOn(inactive.view, "getViewData");
    const active = vi.spyOn(harness.app.workspace, "getActiveViewOfType");
    const plugin = createPlugin(harness.app);
    const commands = vi.spyOn(plugin, "addCommand");
    await plugin.onload();
    const check = commands.mock.calls[0]?.[0].checkCallback;
    if (!check) throw new Error("Missing copy command.");

    for (const view of [null, fileless.view]) {
      active.mockReturnValue(view);
      expect(check(true)).toBe(false);
      expect(check(false)).toBe(false);
    }
    expect(readInactive).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(harness.read).not.toHaveBeenCalled();
    expect(harness.cachedRead).not.toHaveBeenCalled();
  });

  it("keeps note details supplied in host errors out of notices and the console", async () => {
    const dom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const marker = "SYNTHETIC-PRIVATE-NOTE-DETAIL";
    const failure = new Error(marker);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { view } = createView(dom, marker);
    harness.leaves.push(view);
    vi.spyOn(view, "addAction").mockImplementation(() => { throw failure; });
    plugin.refreshHeaderActions();

    vi.spyOn(view, "getViewData").mockImplementationOnce(() => { throw failure; });
    await copyFromView(plugin, view);
    const writeText = vi.fn().mockRejectedValue(failure);
    setClipboard(dom, writeText);
    const fallback = vi.fn(() => { throw failure; });
    Object.defineProperty(dom.window.document, "execCommand", { value: fallback });
    await copyFromView(plugin, view);

    expect(writeText).toHaveBeenCalledExactlyOnceWith(marker);
    expect(fallback).toHaveBeenCalledExactlyOnceWith("copy");
    expect(notices).toHaveLength(2);
    expect(notices.map((notice) => notice.message).join("\n")).not.toContain(marker);
    expect(log).toHaveBeenCalled();
    for (const args of log.mock.calls) {
      expect(args.every((arg) => typeof arg === "string" && !arg.includes(marker))).toBe(true);
    }
  });

  it("fails closed when the live view buffer is unavailable", async () => {
    const dom = createDom();
    const writeText = vi.fn(async () => undefined);
    setClipboard(dom, writeText);
    const harness = createApp("STALE DISK CONTENT");
    const plugin = createPlugin(harness.app);
    const { view } = createView(dom, "unused");
    view.getViewData = () => {
      throw new Error("view unavailable");
    };

    await copyFromView(plugin, view);

    expect(writeText).not.toHaveBeenCalled();
    expect(harness.cachedRead).not.toHaveBeenCalled();
    expect(harness.read).not.toHaveBeenCalled();
    expect(notices).toEqual([
      {
        message: "Could not copy note because its live content is unavailable.",
        timeout: 5000,
      },
    ]);
  });

  it.each([
    { label: "undefined", value: undefined },
    { label: "null", value: null },
    { label: "a number", value: 0 },
    { label: "an object", value: {} },
    { label: "an array", value: [] },
  ])("rejects $label returned as live view data", async ({ value }) => {
    const dom = createDom();
    const writeText = vi.fn(async () => undefined);
    setClipboard(dom, writeText);
    const harness = createApp("STALE DISK CONTENT");
    const plugin = createPlugin(harness.app);
    const { view } = createView(dom, "unused");
    (
      view as unknown as {
        getViewData: () => unknown;
      }
    ).getViewData = () => value;

    await copyFromView(plugin, view);

    expect(writeText).not.toHaveBeenCalled();
    expect(harness.cachedRead).not.toHaveBeenCalled();
    expect(harness.read).not.toHaveBeenCalled();
    expect(notices).toEqual([
      {
        message: "Could not copy note because its live content is unavailable.",
        timeout: 5000,
      },
    ]);
  });

  describe.each(["absent", "rejected"])("with modern clipboard %s", (modern) => {
    function configureClipboard(dom: JSDOM): void {
      if (modern === "rejected") {
        setClipboard(dom, vi.fn().mockRejectedValue(new Error("denied")));
      }
    }

    it.each([
      { markdown: "", includeFrontmatter: true, showNotice: true },
      { markdown: "", includeFrontmatter: true, showNotice: false },
      { markdown: "---\nkind: synthetic\n---\n", includeFrontmatter: false, showNotice: true },
    ])("reports failure for an empty final payload ($includeFrontmatter, $showNotice)", async (settings) => {
      const dom = createDom();
      configureClipboard(dom);
      const execCommand = vi.fn(() => true);
      Object.defineProperty(dom.window.document, "execCommand", {
        configurable: true,
        value: execCommand,
      });
      const focusTarget = dom.window.document.createElement("input");
      dom.window.document.body.appendChild(focusTarget);
      focusTarget.focus();
      focusTarget.value = "Synthetic input selection";
      focusTarget.setSelectionRange(2, 5);
      const createElement = vi.spyOn(dom.window.document, "createElement");
      const harness = createApp("STALE DISK CONTENT");
      const plugin = createPlugin(harness.app);
      plugin.settings.includeFrontmatter = settings.includeFrontmatter;
      plugin.settings.showNotice = settings.showNotice;
      const { view } = createView(dom, settings.markdown);

      await copyFromView(plugin, view);

      expect(notices).toEqual([
        { message: "Could not copy note. Try again or check clipboard access.", timeout: 5000 },
      ]);
      expect(execCommand).not.toHaveBeenCalled();
      expect(createElement.mock.calls.some(([tag]) => tag === "textarea")).toBe(false);
      expect(dom.window.document.querySelector("textarea")).toBeNull();
      expect(dom.window.document.activeElement).toBe(focusTarget);
      expect(focusTarget.selectionStart).toBe(2);
      expect(focusTarget.selectionEnd).toBe(5);
      expect(harness.cachedRead).not.toHaveBeenCalled();
      expect(harness.read).not.toHaveBeenCalled();
    });

    it.each(["success", "false", "throw", "absent"])("cleans up nonempty fallback after %s", async (outcome) => {
      const dom = createDom();
      configureClipboard(dom);
      const focusTarget = dom.window.document.createElement("button");
      const text = focusTarget.appendChild(dom.window.document.createTextNode("Synthetic selection"));
      dom.window.document.body.appendChild(focusTarget);
      focusTarget.focus();
      const selection = dom.window.document.getSelection();
      if (!selection) throw new Error("The test document must have a selection.");
      selection.setBaseAndExtent(text, text.length, text, 0);
      const captured: Array<{ value?: string; start?: number; end?: number }> = [];
      const execCommand = vi.fn(() => {
        const textarea = dom.window.document.querySelector("textarea");
        captured.push({
          value: textarea?.value,
          start: textarea?.selectionStart,
          end: textarea?.selectionEnd,
        });
        selection?.removeAllRanges();
        if (outcome === "throw") throw new Error("fallback denied");
        return outcome === "success";
      });
      if (outcome !== "absent") {
        Object.defineProperty(dom.window.document, "execCommand", {
          configurable: true,
          value: execCommand,
        });
      }
      const harness = createApp();
      const plugin = createPlugin(harness.app);
      const { view } = createView(dom, "Fallback text");

      await copyFromView(plugin, view);

      expect(execCommand).toHaveBeenCalledTimes(outcome === "absent" ? 0 : 1);
      expect(captured).toEqual(outcome === "absent" ? [] : [
        { value: "Fallback text", start: 0, end: "Fallback text".length },
      ]);
      expect(notices).toEqual(outcome === "success"
        ? [{ message: "Copied note", timeout: 2000 }]
        : [{ message: "Could not copy note. Try again or check clipboard access.", timeout: 5000 }]);
      expect(dom.window.document.querySelector("textarea")).toBeNull();
      expect(dom.window.document.activeElement).toBe(focusTarget);
      expect(selection.toString()).toBe("Synthetic selection");
      expect([selection.anchorNode, selection.anchorOffset]).toEqual([text, text.length]);
      expect([selection.focusNode, selection.focusOffset]).toEqual([text, 0]);
      expect(harness.cachedRead).not.toHaveBeenCalled();
      expect(harness.read).not.toHaveBeenCalled();
    });

    it.each([
      { markdown: "", prependTitle: true, expected: "# Note\n\n" },
      { markdown: " \n", prependTitle: false, expected: " \n" },
    ])("keeps nonempty final payloads eligible for quiet fallback ($prependTitle)", async ({ markdown, prependTitle, expected }) => {
      const dom = createDom();
      configureClipboard(dom);
      let captured: string | undefined;
      const execCommand = vi.fn(() => {
        captured = dom.window.document.querySelector("textarea")?.value;
        return true;
      });
      Object.defineProperty(dom.window.document, "execCommand", {
        configurable: true,
        value: execCommand,
      });
      const harness = createApp();
      const plugin = createPlugin(harness.app);
      plugin.settings.prependTitle = prependTitle;
      plugin.settings.showNotice = false;
      const { view } = createView(dom, markdown);

      await copyFromView(plugin, view);

      expect(execCommand).toHaveBeenCalledExactlyOnceWith("copy");
      expect(captured).toBe(expected);
      expect(notices).toEqual([]);
      expect(dom.window.document.querySelector("textarea")).toBeNull();
    });
  });

  it("keeps the legacy clipboard fallback inside the pop-out document", async () => {
    const mainDom = createDom();
    const popoutDom = createDom();
    const mainExec = vi.fn(() => {
      throw new Error("main document must not be used");
    });
    const popoutExec = vi.fn(() => true);
    Object.defineProperty(mainDom.window.document, "execCommand", {
      configurable: true,
      value: mainExec,
    });
    Object.defineProperty(popoutDom.window.document, "execCommand", {
      configurable: true,
      value: popoutExec,
    });
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const { view } = createView(popoutDom, "Pop-out fallback");

    await copyFromView(plugin, view);

    expect(popoutExec).toHaveBeenCalledWith("copy");
    expect(mainExec).not.toHaveBeenCalled();
    expect(mainDom.window.document.querySelector("textarea")).toBeNull();
    expect(popoutDom.window.document.querySelector("textarea")).toBeNull();
  });

  it("falls back to execCommand and restores focus", async () => {
    const dom = createDom();
    const writeText = vi.fn(async () => {
      throw new Error("denied");
    });
    setClipboard(dom, writeText);
    const execCommand = vi.fn(() => true);
    Object.defineProperty(dom.window.document, "execCommand", {
      configurable: true,
      value: execCommand,
    });
    const focusTarget = dom.window.document.createElement("input");
    dom.window.document.body.appendChild(focusTarget);
    focusTarget.focus();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const { view } = createView(dom, "Fallback text");

    await copyFromView(plugin, view);

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(dom.window.document.querySelector("textarea")).toBeNull();
    expect(dom.window.document.activeElement).toBe(focusTarget);
  });
});

async function loadSettingsTab(plugin: CopyAllNotePlugin): Promise<PluginSettingTab> {
  const addTab = vi.spyOn(plugin, "addSettingTab");
  await plugin.onload();
  const tab = addTab.mock.calls[0]?.[0];
  if (!tab) throw new Error("The plugin did not register its settings tab.");
  return tab;
}

function renderIcon(tab: PluginSettingTab, dom: JSDOM) {
  const row = tab.getSettingDefinitions().find((item) => "name" in item && item.name === "Icon");
  if (!row || !("render" in row) || !row.render) throw new Error("Missing icon setting.");

  const setting = new MockSetting(dom.window.document.createElement("section"));
  row.render(setting as unknown as Setting, {} as SettingGroup);
  if (!setting.text) throw new Error("The icon text control was not rendered.");
  return setting.text;
}

describe("settings persistence", () => {
  it("exposes all five settings for search before the tab is opened", async () => {
    const plugin = createPlugin(createApp().app);
    const save = vi.spyOn(plugin, "saveData");
    const tab = await loadSettingsTab(plugin);
    const items = tab.getSettingDefinitions();

    expect(items).toMatchObject([
      { name: "Include frontmatter", control: { type: "toggle", key: "includeFrontmatter" } },
      { name: "Prepend title", control: { type: "toggle", key: "prependTitle" } },
      { name: "Show success notice", control: { type: "toggle", key: "showNotice" } },
      { name: "Show header button", control: { type: "toggle", key: "showHeaderButton" } },
      { name: "Icon", render: expect.any(Function) },
    ]);
    expect(items.every((item) => !("searchable" in item) || item.searchable !== false)).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("persists toggles and updates open headers only when visibility changes", async () => {
    const harness = createApp();
    const { view, actions } = createView(createDom(), "Synthetic note");
    harness.leaves.push(view);
    const plugin = createPlugin(harness.app);
    const tab = await loadSettingsTab(plugin);
    const save = vi.spyOn(plugin, "saveData");
    plugin.refreshHeaderActions();
    const original = actions.querySelector(".copy-all-note-action");
    expect(original).not.toBeNull();

    await tab.setControlValue("includeFrontmatter", false);
    await tab.setControlValue("prependTitle", true);
    await tab.setControlValue("showNotice", false);
    expect(save).toHaveBeenCalledTimes(3);
    expect(actions.firstElementChild).toBe(original);
    await tab.setControlValue("showHeaderButton", false);
    expect(save).toHaveBeenCalledTimes(4);
    expect(actions.children).toHaveLength(0);
    expect(await plugin.loadData()).toMatchObject({
      includeFrontmatter: false, prependTitle: true, showNotice: false, showHeaderButton: false,
    });
    await tab.setControlValue("showHeaderButton", true);
    expect(save).toHaveBeenCalledTimes(5);
    expect(actions.querySelectorAll(".copy-all-note-action")).toHaveLength(1);
  });

  it("restores the last valid icon on blur without saving an empty name", async () => {
    const dom = createDom();
    const plugin = createPlugin(createApp().app);
    await plugin.saveData({ icon: "clipboard" });
    const iconInput = renderIcon(await loadSettingsTab(plugin), dom);
    const save = vi.spyOn(plugin, "saveData");
    await iconInput.triggerChange("   ");
    expect(iconInput.inputEl.getAttribute("aria-invalid")).toBe("true");
    iconInput.inputEl.dispatchEvent(new dom.window.Event("blur"));
    expect(iconInput.getValue()).toBe("clipboard");
    expect(iconInput.inputEl.getAttribute("aria-invalid")).toBe("false");
    expect(save).not.toHaveBeenCalled();
  });

  it("debounces a 15-character icon edit into one save and one rebuild", async () => {
    vi.useFakeTimers();
    const dom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const saveSettings = vi.spyOn(plugin, "saveSettings");
    const saveData = vi.spyOn(plugin, "saveData");
    const refreshHeaderActions = vi.spyOn(plugin, "refreshHeaderActions");

    const iconInput = renderIcon(await loadSettingsTab(plugin), dom);

    const icon = "clipboard-check";
    expect(icon).toHaveLength(15);

    for (let index = 1; index <= icon.length; index += 1) {
      await iconInput.triggerChange(icon.slice(0, index));
      if (index < icon.length) {
        await vi.advanceTimersByTimeAsync(100);
      }
    }

    expect(plugin.settings.icon).toBe(icon);
    expect(iconInput.inputEl.getAttribute("aria-invalid")).toBe("false");
    expect(saveSettings).not.toHaveBeenCalled();
    expect(saveData).not.toHaveBeenCalled();
    expect(refreshHeaderActions).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(399);
    expect(saveSettings).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenCalledWith(true);
    expect(saveData).toHaveBeenCalledTimes(1);
    expect(refreshHeaderActions).toHaveBeenCalledTimes(1);
    expect(refreshHeaderActions).toHaveBeenCalledWith(true);
  });

  it("flushes a pending icon edit when the plugin unloads", async () => {
    vi.useFakeTimers();
    const dom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const saveSettings = vi.spyOn(plugin, "saveSettings");
    const saveData = vi.spyOn(plugin, "saveData");

    const iconInput = renderIcon(await loadSettingsTab(plugin), dom);

    await iconInput.triggerChange("clipboard-check");
    expect(saveSettings).not.toHaveBeenCalled();

    plugin.onunload();
    (
      plugin as unknown as { runRegisteredCleanups(): void }
    ).runRegisteredCleanups();
    await Promise.resolve();

    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(saveSettings).toHaveBeenCalledWith(true);
    expect(saveData).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });
});

describe("header action lifecycle", () => {
  it("does not register controls or listeners when disabled during the settings read", async () => {
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    let finishRead!: () => void;
    const read = new Promise<null>((resolve) => { finishRead = () => resolve(null); });
    vi.spyOn(plugin, "loadData").mockReturnValue(read);
    const command = vi.spyOn(plugin, "addCommand");
    const tab = vi.spyOn(plugin, "addSettingTab");
    const events = vi.spyOn(harness.app.workspace, "on");
    const layout = vi.spyOn(harness.app.workspace, "onLayoutReady");

    const loading = plugin.onload();
    plugin.onunload();
    finishRead();
    await loading;

    expect(command).not.toHaveBeenCalled();
    expect(tab).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
    expect(layout).not.toHaveBeenCalled();
  });

  it("preserves matching HTML in the note body throughout the header lifecycle", () => {
    const dom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const { view, actions } = createView(dom, "Visible note");
    harness.leaves.push(view);
    const row = view.contentEl.appendChild(dom.window.document.createElement("div"));
    row.className = "view-actions";
    const noteText = row.appendChild(dom.window.document.createElement("span"));
    noteText.className = "copy-all-note-action";
    noteText.textContent = "Visible note";

    plugin.refreshHeaderActions();
    plugin.refreshHeaderActions();
    plugin.refreshHeaderActions(true);
    expect(actions.querySelectorAll(".copy-all-note-action")).toHaveLength(1);
    plugin.settings.showHeaderButton = false;
    plugin.refreshHeaderActions();
    expect(actions.children).toHaveLength(0);
    plugin.settings.showHeaderButton = true;
    view.file = null;
    plugin.refreshHeaderActions();
    plugin.onunload();

    expect(row.firstElementChild).toBe(noteText);
    expect(noteText.isConnected).toBe(true);
  });

  it("prepends the action so Cupertino's native tail remains stable", () => {
    const dom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const { view, actions } = createView(dom, "Text");
    const modeSwitcher = dom.window.document.createElement("button");
    modeSwitcher.id = "mode-switcher";
    const more = dom.window.document.createElement("button");
    more.id = "more";
    actions.append(modeSwitcher, more);
    harness.leaves.push(view);

    plugin.refreshHeaderActions();

    expect(Array.from(actions.children).map((element) => element.id)).toEqual([
      "",
      "mode-switcher",
      "more",
    ]);
    expect(actions.firstElementChild?.classList.contains("copy-all-note-action")).toBe(
      true,
    );
    expect(actions.children.item(actions.children.length - 2)).toBe(modeSwitcher);
    expect(modeSwitcher.matches("button:nth-last-child(2)")).toBe(true);

    actions.appendChild(actions.firstElementChild as HTMLElement);
    plugin.refreshHeaderActions();

    expect(actions.firstElementChild?.classList.contains("copy-all-note-action")).toBe(
      true,
    );
    expect(actions.querySelectorAll(".copy-all-note-action")).toHaveLength(1);
    expect(actions.children.item(actions.children.length - 2)).toBe(modeSwitcher);
    expect(modeSwitcher.matches("button:nth-last-child(2)")).toBe(true);
  });

  it("replaces orphan actions with callbacks from the current plugin instance", async () => {
    const mainDom = createDom();
    const popoutDom = createDom();
    const mainWrite = vi.fn(async () => undefined);
    const popoutWrite = vi.fn(async () => undefined);
    setClipboard(mainDom, mainWrite);
    setClipboard(popoutDom, popoutWrite);
    const harness = createApp();
    const main = createView(mainDom, "Main body", "Main");
    const popout = createView(popoutDom, "Pop-out body", "Pop-out");
    main.actions.appendChild(mainDom.window.document.createElement("button"));
    popout.actions.appendChild(popoutDom.window.document.createElement("button"));
    harness.leaves.push(main.view, popout.view);

    const stalePlugin = createPlugin(harness.app);
    stalePlugin.settings.prependTitle = false;
    stalePlugin.refreshHeaderActions();
    const staleMainAction = main.actions.firstElementChild as HTMLElement;
    const stalePopoutAction = popout.actions.firstElementChild as HTMLElement;

    const currentPlugin = createPlugin(harness.app);
    currentPlugin.settings.prependTitle = true;
    currentPlugin.refreshHeaderActions();
    const currentMainAction = main.actions.firstElementChild as HTMLElement;
    const currentPopoutAction = popout.actions.firstElementChild as HTMLElement;

    expect(main.actions.querySelectorAll(".copy-all-note-action")).toHaveLength(1);
    expect(popout.actions.querySelectorAll(".copy-all-note-action")).toHaveLength(1);
    expect(currentMainAction).not.toBe(staleMainAction);
    expect(currentPopoutAction).not.toBe(stalePopoutAction);
    expect(staleMainAction.isConnected).toBe(false);
    expect(stalePopoutAction.isConnected).toBe(false);
    expect(currentMainAction.classList.contains("copy-all-note-action")).toBe(true);
    expect(currentPopoutAction.classList.contains("copy-all-note-action")).toBe(
      true,
    );

    stalePlugin.onunload();
    expect(main.actions.firstElementChild).toBe(currentMainAction);
    expect(popout.actions.firstElementChild).toBe(currentPopoutAction);
    expect(currentMainAction.isConnected).toBe(true);
    expect(currentPopoutAction.isConnected).toBe(true);

    currentMainAction.click();
    currentPopoutAction.click();

    await vi.waitFor(() => {
      expect(mainWrite).toHaveBeenCalledWith("# Main\n\nMain body");
      expect(popoutWrite).toHaveBeenCalledWith("# Pop-out\n\nPop-out body");
    });
    expect(mainWrite).not.toHaveBeenCalledWith("Main body");
    expect(popoutWrite).not.toHaveBeenCalledWith("Pop-out body");
  });

  it("removes actions from both main and pop-out documents", () => {
    const mainDom = createDom();
    const popoutDom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const main = createView(mainDom, "Main");
    const popout = createView(popoutDom, "Pop-out");
    harness.leaves.push(main.view, popout.view);

    plugin.refreshHeaderActions();
    expect(main.actions.querySelector(".copy-all-note-action")).not.toBeNull();
    expect(popout.actions.querySelector(".copy-all-note-action")).not.toBeNull();

    plugin.settings.showHeaderButton = false;
    plugin.refreshHeaderActions();

    expect(main.actions.querySelector(".copy-all-note-action")).toBeNull();
    expect(popout.actions.querySelector(".copy-all-note-action")).toBeNull();
  });

  it("removes an orphan action from a fileless Markdown view", () => {
    const dom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const { view, actions } = createView(dom, "");
    const orphan = dom.window.document.createElement("button");
    orphan.classList.add("copy-all-note-action");
    actions.appendChild(orphan);
    view.file = null;
    harness.leaves.push(view);

    plugin.refreshHeaderActions();

    expect(actions.querySelector(".copy-all-note-action")).toBeNull();
  });

  it("removes actions from every document on unload", () => {
    const mainDom = createDom();
    const popoutDom = createDom();
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const main = createView(mainDom, "Main");
    const popout = createView(popoutDom, "Pop-out");
    harness.leaves.push(main.view, popout.view);
    plugin.refreshHeaderActions();

    plugin.onunload();

    expect(main.actions.querySelector(".copy-all-note-action")).toBeNull();
    expect(popout.actions.querySelector(".copy-all-note-action")).toBeNull();
  });

  it("keeps split-pane callbacks bound to their own notes", async () => {
    const firstDom = createDom();
    const secondDom = createDom();
    const firstWrite = vi.fn(async () => undefined);
    const secondWrite = vi.fn(async () => undefined);
    setClipboard(firstDom, firstWrite);
    setClipboard(secondDom, secondWrite);
    const harness = createApp();
    const plugin = createPlugin(harness.app);
    const first = createView(firstDom, "First pane");
    const second = createView(secondDom, "Second pane");
    harness.leaves.push(first.view, second.view);
    plugin.refreshHeaderActions();

    (first.actions.firstElementChild as HTMLElement).click();
    (second.actions.firstElementChild as HTMLElement).click();

    await vi.waitFor(() => {
      expect(firstWrite).toHaveBeenCalledWith("First pane");
      expect(secondWrite).toHaveBeenCalledWith("Second pane");
    });
  });
});
