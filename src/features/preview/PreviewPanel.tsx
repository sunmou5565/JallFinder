import { lazy, Suspense, useMemo, useState } from "react";
import { Button, Card, Spinner } from "@heroui/react";
import { Code2, File, X } from "lucide-react";
import type { TextPreviewResult, WorkspaceEntry } from "../../shared/types";
import { formatSize } from "../../shared/format";
import { ui } from "../../app/ui";
import { createRenderedDocument, renderedPreviewExtensions } from "./renderedDocument";

const CodeEditor = lazy(() => import("./CodeEditor"));

export function PreviewPanel({
  entry,
  language,
  textPreview,
  isClosing,
  isLoading,
  error,
  isDarkTheme,
  onClose,
}: {
  entry: WorkspaceEntry;
  language: string | null;
  textPreview: TextPreviewResult | null;
  isClosing: boolean;
  isLoading: boolean;
  error: string;
  isDarkTheme: boolean;
  onClose: () => void;
}) {
  const canRender = renderedPreviewExtensions.has(entry.extension.toLowerCase());
  const defaultMode = canRender ? "rendered" : "code";
  const [modeSelection, setModeSelection] = useState<{ path: string; mode: "rendered" | "code" } | null>(null);
  const mode = modeSelection?.path === entry.path ? modeSelection.mode : defaultMode;
  const renderedDocument = useMemo(() => {
    if (!canRender || !textPreview || mode !== "rendered") return "";
    return createRenderedDocument(entry.extension, textPreview.content, isDarkTheme);
  }, [canRender, entry.extension, mode, textPreview?.content, isDarkTheme]);

  return (
    <aside className={`${ui.previewAside} ${isClosing ? "animate-preview-exit" : "animate-preview-enter"}`} data-preview-panel="true">
      <Card className={ui.previewCard} variant="secondary">
        <Card.Header className={ui.previewHeader}>
          <Button isIconOnly size="sm" variant="ghost" className={ui.previewCloseButton} aria-label="关闭预览" onPress={onClose}>
            <X size={14} />
          </Button>
          <div className={ui.previewHeading}>
            <Card.Title className={ui.previewTitle} title={entry.name}>{entry.name}</Card.Title>
            <Card.Description className={ui.previewDescription} title={entry.path}>
              {`${entry.extension || "文件"} · ${formatSize(entry.size, false)}`}
            </Card.Description>
          </div>
          <div className={ui.previewHeaderActions}>
            {canRender ? (
              <div className={ui.previewModeGroup} role="group" aria-label="预览模式">
                <Button
                  size="sm"
                  variant="ghost"
                  className={`${ui.previewModeButton} ${mode === "rendered" ? ui.previewModeButtonActive : ui.previewModeButtonInactive}`}
                  aria-pressed={mode === "rendered"}
                  onPress={() => setModeSelection({ path: entry.path, mode: "rendered" })}
                >
                  渲染
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className={`${ui.previewModeButton} ${mode === "code" ? ui.previewModeButtonActive : ui.previewModeButtonInactive}`}
                  aria-pressed={mode === "code"}
                  onPress={() => setModeSelection({ path: entry.path, mode: "code" })}
                >
                  <Code2 size={12} /> 代码
                </Button>
              </div>
            ) : (
              <span className={ui.previewReadOnly}>{language ? "只读" : "预览"}</span>
            )}
          </div>
        </Card.Header>
        <Card.Content className={ui.previewContent}>
          {language ? (
            isLoading ? (
              <div className={ui.previewMessage}><Spinner size="sm" /><span>正在读取文件…</span></div>
            ) : error ? (
              <div className={ui.previewMessage}><span>{error}</span></div>
            ) : textPreview ? (
              <>
                <div className={ui.previewMeta}>
                  <span>
                    {language.toUpperCase()}
                    {canRender ? ` · ${mode === "rendered" ? "渲染结果" : "源码"}` : " · 只读"}
                  </span>
                  <span>{textPreview.content.split(/\r\n|\n|\r/).length} 行</span>
                </div>
                {textPreview.truncated && <div className={ui.previewWarning}>文件较大，仅显示前 2 MB</div>}
                {canRender && mode === "rendered" ? (
                  <iframe
                    className={ui.previewFrame}
                    title={`渲染预览：${entry.name}`}
                    sandbox=""
                    referrerPolicy="no-referrer"
                    srcDoc={renderedDocument}
                  />
                ) : (
                  <div className={ui.previewEditor}>
                    <Suspense fallback={<div className={ui.previewMessage}>正在载入编辑器…</div>}>
                      <CodeEditor key={entry.path} language={language} value={textPreview.content} />
                    </Suspense>
                  </div>
                )}
              </>
            ) : (
              <div className={ui.previewMessage}><Spinner size="sm" /><span>准备预览…</span></div>
            )
          ) : (
            <div className={ui.previewMessage}>
              <File size={30} className={ui.previewMessageIcon} />
              <span>暂不支持预览此文件类型。</span>
            </div>
          )}
        </Card.Content>
      </Card>
    </aside>
  );
}
