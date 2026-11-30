import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Card, Spinner } from "@heroui/react";
import { FileText, X } from "lucide-react";
import type { SheetPreview, WorkspaceEntry } from "../../shared/types";
import { formatSize } from "../../shared/format";
import { ui } from "../../app/ui";

/** 表格预览：工作表标签 + 只读表格（首行当表头） */
export function SpreadsheetPreview({
  entry,
  isClosing,
  onClose,
}: {
  entry: WorkspaceEntry;
  isClosing: boolean;
  onClose: () => void;
}) {
  const [data, setData] = useState<SheetPreview | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [activeSheet, setActiveSheet] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    setData(null);
    setActiveSheet(0);
    void window.workspaceApi.readSheet(entry.path)
      .then((value) => { if (!cancelled) setData(value); })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "无法读取表格");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [entry.path]);

  const sheet = data?.sheets[activeSheet] ?? null;

  // 换表 / 换文件时回到左上角
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [activeSheet, entry.path]);

  const columnCount = useMemo(
    () => (sheet ? Math.max(1, sheet.rows.reduce((max, row) => Math.max(max, row.length), 0)) : 1),
    [sheet],
  );
  const header = sheet?.rows[0] ?? [];
  const body = sheet?.rows.slice(1) ?? [];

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
              {`表格 · ${formatSize(entry.size, false)}${data ? ` · ${data.sheets.length} 个工作表` : ""}`}
            </Card.Description>
          </div>
        </Card.Header>

        {(data?.sheets.length ?? 0) > 1 && (
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-[var(--jf-border)] px-2 py-1">
            {data?.sheets.map((item, index) => (
              <button
                key={`${item.name}-${index}`}
                type="button"
                onClick={() => setActiveSheet(index)}
                className={
                  index === activeSheet
                    ? "shrink-0 rounded-md border border-[var(--jf-accent-border)] bg-[var(--jf-accent-soft)] px-2 py-1 text-[10px] text-[var(--jf-fg)]"
                    : "shrink-0 rounded-md border border-transparent px-2 py-1 text-[10px] text-[var(--jf-fg-muted)] hover:bg-[var(--jf-hover)] hover:text-[var(--jf-fg)]"
                }
                title={item.name}
              >
                {item.name}
              </button>
            ))}
          </div>
        )}

        <Card.Content className={`${ui.previewContent} !p-0`}>
          {loading ? (
            <div className={ui.previewMessage}>
              <Spinner size="sm" />
              <span>正在读取表格…</span>
            </div>
          ) : error ? (
            <div className={ui.previewMessage}>
              <FileText size={27} className={ui.previewMessageIcon} />
              <span>{error}</span>
            </div>
          ) : !sheet || sheet.rows.length === 0 ? (
            <div className={ui.previewMessage}>
              <FileText size={27} className={ui.previewMessageIcon} />
              <span>这个工作表是空的</span>
            </div>
          ) : (
            <div className="flex h-full min-h-0 flex-col">
              <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto">
                <table className="border-collapse text-[10px] leading-4">
                  <thead>
                    <tr>
                      <th className="sticky top-0 left-0 z-20 w-9 min-w-9 border-r border-b border-[var(--jf-border)] bg-[var(--jf-surface-2)] px-1 text-center font-normal text-[var(--jf-fg-faint)]" />
                      {Array.from({ length: columnCount }, (_, index) => (
                        <th
                          key={index}
                          className="sticky top-0 z-10 min-w-[72px] max-w-[240px] border-r border-b border-[var(--jf-border)] bg-[var(--jf-surface-2)] px-2 py-1 text-left font-medium text-[var(--jf-fg-muted)]"
                        >
                          {header[index] ?? ""}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {body.map((row, rowIndex) => (
                      <tr key={rowIndex} className="odd:bg-[var(--jf-surface-1)]">
                        <td className="sticky left-0 z-10 border-r border-b border-[var(--jf-border)] bg-[var(--jf-surface-2)] px-1 text-center text-[var(--jf-fg-faint)] tabular-nums">
                          {rowIndex + 1}
                        </td>
                        {Array.from({ length: columnCount }, (_, columnIndex) => {
                          const value = row[columnIndex] ?? "";
                          return (
                            <td
                              key={columnIndex}
                              className="max-w-[240px] truncate border-r border-b border-[var(--jf-border)] px-2 py-1 text-[var(--jf-fg)]"
                              title={value || undefined}
                            >
                              {value}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="shrink-0 border-t border-[var(--jf-border)] px-3 py-1.5 text-[10px] text-[var(--jf-fg-faint)]">
                {body.length} 行 × {columnCount} 列{data?.truncated ? " · 已截断，只显示前一部分" : ""}
              </div>
            </div>
          )}
        </Card.Content>
      </Card>
    </aside>
  );
}