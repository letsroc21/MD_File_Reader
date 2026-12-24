import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { buildDecorations } from "./livePreview";

function viewFor(doc: string) {
  const parent = document.createElement("div");
  document.body.appendChild(parent);
  return new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [markdown({ base: markdownLanguage })],
    }),
  });
}

describe("live preview", () => {
  it("creates task checkbox widgets for GFM task lists", () => {
    const view = viewFor("- [ ] Unchecked item\n- [x] Checked item\n");
    const decorations = buildDecorations(view, null);
    let widgets = 0;
    decorations.between(0, view.state.doc.length, (_from, _to, deco) => {
      if (deco.spec.widget) {
        widgets += 1;
      }
    });
    expect(widgets).toBe(2);
    view.destroy();
  });

  it("marks tables when GFM parsing is enabled", () => {
    const view = viewFor("| Col A | Col B |\n| ----- | ----- |\n| left  | right |\n");
    const decorations = buildDecorations(view, null);
    let sawTable = false;
    decorations.between(0, view.state.doc.length, (_from, _to, deco) => {
      if (deco.spec.class === "md-table") {
        sawTable = true;
      }
    });
    expect(sawTable).toBe(true);
    view.destroy();
  });
});
