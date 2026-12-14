import { describe, expect, it } from "vitest";
import {
  buildPayload,
  stripLeadingFrontmatter,
  type CopyAllNoteSettings,
} from "../src/payload";

function settings(
  overrides: Partial<CopyAllNoteSettings> = {},
): CopyAllNoteSettings {
  return {
    includeFrontmatter: true,
    prependTitle: false,
    showNotice: true,
    showHeaderButton: true,
    icon: "copy",
    ...overrides,
  };
}

describe("stripLeadingFrontmatter", () => {
  it.each([
    "Plain prose between horizontal rules.",
    "- [ ] One\n- [x] Two",
    "2026-01-01",
    "42",
    "# Markdown heading",
  ])("keeps non-property content between leading rules: %s", (content) => {
    const markdown = "---\n" + content + "\n---\nBody\n";
    expect(stripLeadingFrontmatter(markdown)).toBe(markdown);
    for (const includeFrontmatter of [true, false]) {
      expect(buildPayload(markdown, "Title", settings({ includeFrontmatter, prependTitle: true })))
        .toBe("# Title\n\n" + markdown);
    }
  });

  it("keeps property-like delimiters inside the body and in code fences", () => {
    const body = "Paragraph\n\n---\nkey: value\n---\n" +
      "\n\`\`\`yaml\n---\nkey: value\n---\n\`\`\`\n";
    expect(stripLeadingFrontmatter(body)).toBe(body);
    expect(stripLeadingFrontmatter("---\ntags: [a]\n---\n" + body)).toBe(body);
  });

  it.each(["---\n---\n", "---\n \t\n---\n", "---\n{}\n---\n"])(
    "handles an empty property block %j",
    (frontmatter) => {
      expect(stripLeadingFrontmatter(frontmatter + "Body")).toBe("Body");
      expect(buildPayload(frontmatter + "Body", "T", settings({ prependTitle: true })))
        .toBe(frontmatter + "# T\n\nBody");
    },
  );

  it("keeps the original spelling and indentation of valid properties", () => {
    const block = "---\n# comment\n'custom key':  42\ntext: |\n  ---\n  example\nok: true\n---\n";
    const body = "\nBody  \n";
    expect(stripLeadingFrontmatter(block + body)).toBe(body);
    expect(buildPayload(block + body, "T", settings({ prependTitle: true })))
      .toBe(block + "# T\n\n" + body);
  });

  it("returns raw notes even if the fenced YAML is malformed", () => {
    const original = "---\nkey: [broken\n---\nText";
    expect(buildPayload(original, "Title", settings())).toBe(original);
  });

  it("strips BOM and whitespace-tolerant CRLF frontmatter", () => {
    const markdown = "\uFEFF---  \r\ntags: [one]\r\n--- \r\nBody\r\n";

    expect(stripLeadingFrontmatter(markdown)).toBe("Body\r\n");
  });

  it("leaves an unclosed frontmatter block untouched", () => {
    const markdown = "---\nkey: value\nBody";

    expect(stripLeadingFrontmatter(markdown)).toBe(markdown);
  });
});

describe("buildPayload", () => {
  it.each([
    ["line separator", "\u2028"],
    ["paragraph separator", "\u2029"],
  ])("treats a Unicode %s inside a quoted YAML value as content", (_, separator) => {
    const fields = 'quote: "before' + separator + "---" + separator + 'after"\nprivate: synthetic\n';
    const block = "---\n" + fields + "---\n";
    const body = "[[Body]]\n";

    expect(buildPayload(block + body, "Note", settings({ includeFrontmatter: false }))).toBe(body);
    expect(buildPayload(block + body, "Note", settings({ prependTitle: true })))
      .toBe(block + "# Note\n\n" + body);
    expect(stripLeadingFrontmatter("---\n" + fields)).toBe("---\n" + fields);
  });

  it("strips or keeps CR-only frontmatter and preserves the body's line endings", () => {
    const header = "\uFEFF--- \rprivate: synthetic\r---\r";
    const body = "Body  \rNext\r";

    expect(buildPayload(header + body, "Note", settings({ includeFrontmatter: false }))).toBe(body);
    expect(buildPayload(header + body, "Note", settings({ prependTitle: true })))
      .toBe(header + "# Note\r\r" + body);
    expect(buildPayload(header + body, "Note", settings())).toBe(header + body);
  });

  it("places an LF title below retained frontmatter", () => {
    const markdown = "---\ntags: [one]\n---\nBody\n";

    expect(buildPayload(markdown, "Example", settings({ prependTitle: true })))
      .toBe("---\ntags: [one]\n---\n# Example\n\nBody\n");
  });

  it("places a CRLF title below retained frontmatter using CRLF", () => {
    const markdown = "---\r\ntags: [one]\r\n---\r\nBody\r\n";

    expect(buildPayload(markdown, "Example", settings({ prependTitle: true })))
      .toBe("---\r\ntags: [one]\r\n---\r\n# Example\r\n\r\nBody\r\n");
  });

  it("keeps a BOM first and places the title below frontmatter", () => {
    const markdown = "\uFEFF---\nkey: value\n---\nBody";

    const payload = buildPayload(
      markdown,
      "Example",
      settings({ prependTitle: true }),
    );

    expect(payload).toBe("\uFEFF---\nkey: value\n---\n# Example\n\nBody");
    expect(payload.startsWith("\uFEFF")).toBe(true);
  });

  it("prepends the title when there is no frontmatter", () => {
    expect(buildPayload("Body", "Example", settings({ prependTitle: true })))
      .toBe("# Example\n\nBody");
  });

  it("keeps a BOM at byte zero when there is no frontmatter", () => {
    expect(
      buildPayload("\uFEFFBody", "Example", settings({ prependTitle: true })),
    ).toBe("\uFEFF# Example\n\nBody");
  });

  it("strips frontmatter before prepending the title", () => {
    const markdown = "---\nkey: value\n---\nBody";

    expect(
      buildPayload(
        markdown,
        "Example",
        settings({ includeFrontmatter: false, prependTitle: true }),
      ),
    ).toBe("# Example\n\nBody");
    expect(
      buildPayload(
        markdown,
        "Example",
        settings({ includeFrontmatter: false, prependTitle: false }),
      ),
    ).toBe("Body");
  });

  it.each([
    { includeFrontmatter: true, prependTitle: true, expected: "# Empty\n\n" },
    { includeFrontmatter: false, prependTitle: true, expected: "# Empty\n\n" },
    { includeFrontmatter: true, prependTitle: false, expected: "" },
    { includeFrontmatter: false, prependTitle: false, expected: "" },
  ])(
    "handles an empty note with includeFrontmatter=$includeFrontmatter and prependTitle=$prependTitle",
    ({ includeFrontmatter, prependTitle, expected }) => {
      expect(
        buildPayload(
          "",
          "Empty",
          settings({ includeFrontmatter, prependTitle }),
        ),
      ).toBe(expected);
    },
  );

  it("returns retained frontmatter byte-for-byte when title is disabled", () => {
    const markdown = "\uFEFF---\r\nkey: value\r\n---\r\nBody\r\n";

    expect(buildPayload(markdown, "Example", settings())).toBe(markdown);
  });

  it("separates a frontmatter closing delimiter at EOF from the title", () => {
    const markdown = "---\nkey: value\n---";

    expect(buildPayload(markdown, "Example", settings({ prependTitle: true })))
      .toBe("---\nkey: value\n---\n# Example\n\n");
  });
});
