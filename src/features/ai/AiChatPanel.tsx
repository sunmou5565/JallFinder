import { useEffect, useMemo, useRef, useState } from "react";
import { Button, ListBox, Select, Spinner, TextArea } from "@heroui/react";
import { Check, ImagePlus, SendHorizontal, Sparkles, Trash2, Wrench, X } from "lucide-react";
import type { AiStatus, ChatMessage, WorkspaceEntry } from "../../shared/types";
import { isAiImageExtension } from "../../shared/media";
import { leafName } from "../../shared/paths";
import type { ApprovalRequest, ToolEvent } from "../../vite-env";
import { ApprovalDialog } from "./ApprovalDialog";
import { MarkdownMessage } from "./MarkdownMessage";

const EMPTY_STATUS: AiStatus = {
  configured: false,
  model: "",
  reasoning: { enabled: false, levels: [], selectedLevel: "" },
};

/** 与主进程 MAX_ATTACHMENTS 保持一致 */
const MAX_ATTACHMENTS = 6;

/** 工具名 → 中文说明 */
const TOOL_LABELS: Record<string, string> = {
  list_directory: "列出目录",
  read_file: "读取文件",
  view_image: "查看图片",
  list_archive: "查看压缩包",
  create_entry: "创建",
  move_entry: "移动",
  directory_tree: "查看目录树",
  delete_entries: "删除",
};

type ChatEntry =
  | { kind: "user"; content: string; attachments?: string[] }
  | { kind: "assistant"; content: string; tokensPerSecond?: number }
  | { kind: "tool"; id: string; name: string; target: string; phase: "start" | "end"; ok?: boolean; error?: string };

/** 去掉 Electron invoke 包装后保留真实错误文案 */
function cleanErrorMessage(cause: unknown, fallback: string) {
  const raw = cause instanceof Error ? cause.message : fallback;
  return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "");
}

/** 附图缩略图：同一路径只取一次 */
const thumbCache = new Map<string, string | null>();

function AttachmentThumb({ filePath, size = 22 }: { filePath: string; size?: number }) {
  const [url, setUrl] = useState<string | null | undefined>(thumbCache.get(filePath));
  useEffect(() => {
    if (thumbCache.has(filePath)) {
      setUrl(thumbCache.get(filePath));
      return;
    }
    let cancelled = false;
    void window.workspaceApi.getThumbnail(filePath)
      .then((value) => {
        thumbCache.set(filePath, value);
        if (!cancelled) setUrl(value);
      })
      .catch(() => {
        thumbCache.set(filePath, null);
        if (!cancelled) setUrl(null);
      });
    return () => { cancelled = true; };
  }, [filePath]);

  if (url) {
    return (
      <img
        src={url}
        alt=""
        className="shrink-0 rounded-[4px] border border-[var(--jf-border)] object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-[4px] border border-[var(--jf-border)] bg-[var(--jf-surface-2)] text-[var(--jf-fg-faint)]"
      style={{ width: size, height: size }}
    >
      <ImagePlus size={Math.max(10, Math.round(size * 0.5))} />
    </span>
  );
}

/** 左侧面板 AI 对话：Markdown 回复 + 本地文件工具（删除需审批）+ 附图 */
export function AiChatPanel({ selectedEntries = [] }: { selectedEntries?: WorkspaceEntry[] }) {
  const [entries, setEntries] = useState<ChatEntry[]>([]);
  const [draft, setDraft] = useState("");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<AiStatus>(EMPTY_STATUS);
  const [reasoningLevel, setReasoningLevel] = useState("");
  const reasoningSynced = useRef(false);
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void window.workspaceApi.aiStatus()
      .then((value) => { if (!cancelled) setStatus(value); })
      .catch(() => { /* 读取失败保持未配置状态 */ });
    // 设置面板改动 AI 配置后实时刷新状态
    const off = window.workspaceApi.onAiChanged((value) => setStatus(value));
    return () => { cancelled = true; off(); };
  }, []);

  // 新消息、工具事件或等待回复时滚到底部
  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [entries, isPending]);

  // 主进程发起的删除审批
  useEffect(() => window.workspaceApi.onApprovalRequest(setApproval), []);

  // 工具调用过程事件：start 插入一行，end 更新该行
  useEffect(() => window.workspaceApi.onToolEvent((event: ToolEvent) => {
    setEntries((current) => {
      const index = current.findIndex((entry) => entry.kind === "tool" && entry.id === event.id);
      if (index >= 0) {
        const next = [...current];
        next[index] = {
          kind: "tool",
          id: event.id,
          name: event.name,
          target: event.target,
          phase: event.phase,
          ok: event.ok,
          error: event.error,
        };
        return next;
      }
      if (event.phase === "end") return current;
      return [...current, {
        kind: "tool",
        id: event.id,
        name: event.name,
        target: event.target,
        phase: "start",
      }];
    });
  }), []);

  // 文件浏览器里选中的图片 → 可直接附图给模型看
  const attachable = useMemo(
    () => selectedEntries
      .filter((entry) => !entry.isDirectory && isAiImageExtension(entry.extension))
      .map((entry) => entry.path),
    [selectedEntries],
  );
  const addable = attachable.filter((filePath) => !attachments.includes(filePath));

  const attachSelection = () => {
    if (addable.length === 0) return;
    setAttachments((current) => [...new Set([...current, ...addable])].slice(0, MAX_ATTACHMENTS));
  };

  const send = async () => {
    const content = draft.trim();
    if ((!content && attachments.length === 0) || isPending) return;
    if (!status.configured) {
      setError("请先在「设置 → AI」中填写 API Key、Base URL 与模型名称");
      return;
    }
    const history: ChatMessage[] = entries
      .filter((entry) => entry.kind === "user" || entry.kind === "assistant")
      .map((entry) => {
        const role = entry.kind as "user" | "assistant";
        const files = entry.kind === "user" ? entry.attachments : undefined;
        return { role, content: (entry as { content: string }).content, ...(files?.length ? { attachments: files } : {}) };
      });
    const outgoing = attachments.slice(0, MAX_ATTACHMENTS);
    const payload: ChatMessage[] = [
      ...history,
      { role: "user", content, ...(outgoing.length > 0 ? { attachments: outgoing } : {}) },
    ];
    setEntries([...entries, { kind: "user", content, attachments: outgoing.length > 0 ? outgoing : undefined }]);
    setDraft("");
    setAttachments([]);
    setError("");
    setIsPending(true);
    try {
      const reply = await window.workspaceApi.chatWithAi(payload, reasoningLevel || undefined);
      setEntries((current) => [...current, {
        kind: "assistant",
        content: reply.content,
        tokensPerSecond: reply.tokensPerSecond,
      }]);
    } catch (cause) {
      setError(cleanErrorMessage(cause, "请求失败"));
    } finally {
      setIsPending(false);
    }
  };

  const canSend = (draft.trim().length > 0 || attachments.length > 0) && !isPending;
  const reasoningLevels = status.reasoning.enabled ? status.reasoning.levels : [];
  const hasRunningTool = entries.some((entry) => entry.kind === "tool" && entry.phase === "start");

  // 档位来源：首次拿到列表时套用配置里保存的选中项，之后仅在失效时回退到第一档
  useEffect(() => {
    if (reasoningLevels.length === 0) return;
    if (!reasoningSynced.current) {
      const saved = status.reasoning.selectedLevel;
      setReasoningLevel(reasoningLevels.some((row) => row.level === saved) ? saved : reasoningLevels[0].level);
      reasoningSynced.current = true;
      return;
    }
    if (!reasoningLevels.some((row) => row.level === reasoningLevel)) {
      setReasoningLevel(reasoningLevels[0].level);
    }
  }, [reasoningLevels, reasoningLevel, status.reasoning.selectedLevel]);

  const changeReasoningLevel = (level: string) => {
    setReasoningLevel(level);
    // 选择结果写入配置，切换视图或重启后保持
    void window.workspaceApi.setConfig({ ai: { reasoning: { selectedLevel: level } } });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {entries.length > 0 && (
        <div className="flex items-center justify-between gap-1 px-3 pt-2 pb-1">
          <span className="truncate text-[10px] text-[var(--jf-fg-faint)]">{status.model || "AI"}</span>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label="清空对话"
            className="!size-6 !min-w-6 rounded-md text-[var(--jf-fg-faint)] hover:bg-[var(--jf-hover)] hover:text-[var(--jf-fg-muted)]"
            isDisabled={isPending}
            onPress={() => { setEntries([]); setError(""); setAttachments([]); }}
          >
            <Trash2 size={12} />
          </Button>
        </div>
      )}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {entries.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-2 text-center">
            <div className="flex size-9 items-center justify-center rounded-full bg-[var(--jf-accent-soft)] text-[var(--jf-accent)]">
              <Sparkles size={16} />
            </div>
            <p className="m-0 text-[12px] text-[var(--jf-fg-muted)]">AI 对话</p>
            <p className="m-0 text-[10px] leading-4 text-[var(--jf-fg-faint)]">
              {status.configured
                ? "可以帮你查素材、看图、读 PDF / Word 正文，也能整理文件；删除需你确认"
                : "尚未配置 AI 服务，请在设置中填写 API Key、Base URL 与模型名称"}
            </p>
          </div>
        )}

        <div className="flex flex-col gap-2">
          {entries.map((entry, index) => {
            if (entry.kind === "tool") {
              const label = TOOL_LABELS[entry.name] ?? entry.name;
              const running = entry.phase === "start";
              return (
                <div
                  key={`tool-${entry.id}-${index}`}
                  className="flex items-center gap-1.5 px-0.5 text-[10px] leading-4 text-[var(--jf-fg-faint)]"
                >
                  <Wrench size={11} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate" title={entry.target || undefined}>
                    {running ? `正在调用${label}` : `已调用${label}`}
                    {entry.target ? <span className="text-[var(--jf-fg-faint)] opacity-70"> · {entry.target}</span> : null}
                  </span>
                  {running
                    ? <Spinner size="sm" />
                    : entry.ok === false
                      ? <X size={11} className="shrink-0 text-[var(--jf-danger)]" />
                      : <Check size={11} className="shrink-0" />}
                </div>
              );
            }
            const files = entry.kind === "user" ? entry.attachments ?? [] : [];
            return (
              <div
                key={`${entry.kind}-${index}`}
                className={entry.kind === "user"
                  ? "ml-auto max-w-[88%] rounded-lg rounded-br-sm border border-[var(--jf-accent-border)] bg-[var(--jf-accent-soft)] px-2.5 py-1.5 text-[11px] leading-[17px] whitespace-pre-wrap break-words text-[var(--jf-fg)]"
                  : "mr-auto max-w-[92%] rounded-lg rounded-bl-sm border border-[var(--jf-border)] bg-[var(--jf-surface-1)] px-2.5 py-1.5 text-[11px] leading-[17px] text-[var(--jf-fg)]"}
              >
                {entry.kind === "assistant"
                  ? <MarkdownMessage text={entry.content} />
                  : entry.content || (files.length > 0 ? <span className="text-[var(--jf-fg-muted)]">（仅图片）</span> : null)}
                {entry.kind === "assistant" && entry.tokensPerSecond ? (
                  <div
                    className="mt-0.5 text-right text-[9px] leading-3 tabular-nums text-[var(--jf-fg-faint)] opacity-70"
                    title={`输出 ${Math.round(entry.tokensPerSecond)} token/秒（按整次请求耗时计算，含思考与首字等待）`}
                  >
                    {Math.round(entry.tokensPerSecond)} tok/s
                  </div>
                ) : null}
                {files.length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {files.map((filePath) => (
                      <AttachmentThumb key={filePath} filePath={filePath} size={28} />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {isPending && !hasRunningTool && (
            <div className="mr-auto flex items-center gap-2 rounded-lg border border-[var(--jf-border)] bg-[var(--jf-surface-1)] px-2.5 py-1.5">
              <Spinner size="sm" />
              <span className="text-[10px] text-[var(--jf-fg-faint)]">正在回复…</span>
            </div>
          )}
        </div>
      </div>

      {error && (
        <p className="m-0 px-3 pb-1 text-[10px] leading-4 text-[var(--jf-danger)]">{error}</p>
      )}

      <div className="shrink-0 border-t border-[var(--jf-border)] p-2.5">
        {attachments.length > 0 && (
          <div className="mb-1.5 flex flex-wrap gap-1.5">
            {attachments.map((filePath) => (
              <span
                key={filePath}
                className="flex max-w-full items-center gap-1.5 rounded-md border border-[var(--jf-border)] bg-[var(--jf-surface-1)] py-[3px] pr-1 pl-[3px]"
              >
                <AttachmentThumb filePath={filePath} />
                <span className="min-w-0 max-w-[110px] truncate text-[10px] text-[var(--jf-fg-muted)]" title={filePath}>
                  {leafName(filePath)}
                </span>
                <Button
                  isIconOnly
                  size="sm"
                  variant="ghost"
                  aria-label={`移除 ${leafName(filePath)}`}
                  className="!size-4 !min-w-4 rounded-sm text-[var(--jf-fg-faint)] hover:text-[var(--jf-fg)]"
                  onPress={() => setAttachments((current) => current.filter((item) => item !== filePath))}
                >
                  <X size={10} />
                </Button>
              </span>
            ))}
          </div>
        )}
        <TextArea
          aria-label="输入消息"
          placeholder={status.configured ? "输入消息，Enter 发送，Shift+Enter 换行" : "请先在设置中配置 AI 服务"}
          value={draft}
          rows={2}
          fullWidth
          variant="secondary"
          className="!min-h-0 !resize-none !rounded-md !border !border-[var(--jf-border)] !bg-[var(--jf-surface-1)] !px-2.5 !py-1.5 !text-[11px] !leading-[17px] !shadow-none !outline-none focus-visible:!outline-none focus-visible:!ring-0 data-[focused=true]:!outline-none data-[focused=true]:!ring-0"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              void send();
            }
          }}
        />
        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            {addable.length > 0 && (
              <Button
                size="sm"
                variant="ghost"
                className="!h-6 !min-w-0 gap-1 rounded-md border border-[var(--jf-border)] px-1.5 text-[10px] text-[var(--jf-fg-muted)] hover:text-[var(--jf-fg)]"
                aria-label="附上文件浏览器中选中的图片"
                isDisabled={isPending || attachments.length >= MAX_ATTACHMENTS}
                onPress={attachSelection}
              >
                <ImagePlus size={12} /> 附图 {addable.length}
              </Button>
            )}
            {reasoningLevels.length > 0 && (
              <>
                <span className="shrink-0 text-[10px] text-[var(--jf-fg-faint)]">推理</span>
                <Select
                  aria-label="推理等级"
                  selectedKey={reasoningLevel}
                  onSelectionChange={(key) => { if (key !== null) changeReasoningLevel(String(key)); }}
                  className="w-[86px]"
                >
                  <Select.Trigger className="!h-6 !min-h-6 !rounded-md !border !border-[var(--jf-border)] !bg-[var(--jf-surface-1)] !px-1.5 !py-0 !text-[10px] !leading-none !text-[var(--jf-fg-muted)]">
                    <Select.Value />
                    <Select.Indicator />
                  </Select.Trigger>
                  <Select.Popover>
                    <ListBox>
                      {reasoningLevels.map((row) => (
                        <ListBox.Item key={row.level} id={row.level} textValue={row.level} className="text-[11px]">
                          {row.level}
                          <ListBox.ItemIndicator />
                        </ListBox.Item>
                      ))}
                    </ListBox>
                  </Select.Popover>
                </Select>
              </>
            )}
          </div>
          <Button
            size="sm"
            variant={canSend ? "primary" : "secondary"}
            className="h-7 rounded-md px-2.5 text-[11px]"
            isDisabled={!canSend}
            isPending={isPending}
            onPress={() => void send()}
          >
            <SendHorizontal size={13} /> 发送
          </Button>
        </div>
      </div>

      {approval && (
        <ApprovalDialog
          key={approval.id}
          request={approval}
          onDecide={(allowed) => {
            const id = approval.id;
            setApproval(null);
            void window.workspaceApi.respondApproval(id, allowed);
          }}
        />
      )}
    </div>
  );
}