import "./monacoSetup";
import Editor from "@monaco-editor/react";
import type { editor } from "monaco-editor";

const editorOptions: editor.IStandaloneEditorConstructionOptions = {
  readOnly: true,
  domReadOnly: true,
  lineNumbers: "on",
  lineNumbersMinChars: 3,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  wordWrap: "on",
  renderLineHighlight: "none",
  renderWhitespace: "none",
  folding: false,
  glyphMargin: false,
  lineDecorationsWidth: 8,
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  contextmenu: false,
  fontSize: 12,
  lineHeight: 20,
  fontFamily: "Consolas, 'Cascadia Code', monospace",
  padding: { top: 12, bottom: 12 },
  guides: { indentation: false, bracketPairs: false },
  stickyScroll: { enabled: false },
  scrollbar: {
    verticalScrollbarSize: 8,
    horizontalScrollbarSize: 8,
    useShadows: false,
  },
};

export default function CodeEditor({ language, value }: { language: string; value: string }) {
  return (
    <Editor
      height="100%"
      width="100%"
      language={language}
      value={value}
      theme="jf-dark"
      options={editorOptions}
      beforeMount={(monaco) => {
        monaco.editor.defineTheme("jf-dark", {
          base: "vs-dark",
          inherit: true,
          rules: [
            { token: "comment", foreground: "748196", fontStyle: "italic" },
            { token: "keyword", foreground: "c792ea" },
            { token: "string", foreground: "c3d99b" },
            { token: "number", foreground: "e0ad79" },
          ],
          colors: {
            "editor.background": "#151922",
            "editor.foreground": "#cbd3df",
            "editorLineNumber.foreground": "#596373",
            "editorLineNumber.activeForeground": "#aab5c5",
            "editorGutter.background": "#151922",
            "editor.selectionBackground": "#46546a55",
            "editorCursor.foreground": "#9aacc4",
            "editorWhitespace.foreground": "#303744",
            "editorOverviewRuler.border": "#00000000",
            "scrollbarSlider.background": "#ffffff16",
            "scrollbarSlider.hoverBackground": "#ffffff25",
            "scrollbarSlider.activeBackground": "#ffffff32",
          },
        });
      }}
      loading={<div className="flex h-full items-center justify-center text-xs text-[var(--jf-fg-muted)]">正在载入编辑器…</div>}
    />
  );
}
