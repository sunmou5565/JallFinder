import { Button, Tooltip } from "@heroui/react";
import { CircleHelp } from "lucide-react";
import { SyntaxToken } from "./primitives";

/** 「高级搜索语法」帮助气泡：从搜索模式一行的「?」展开 */
export function SearchSyntaxHelp() {
  return (
    <Tooltip delay={200} closeDelay={100}>
      <Tooltip.Trigger aria-label="高级搜索语法帮助" className="absolute left-full top-1/2 ml-1.5 -translate-y-1/2">
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label="高级搜索语法帮助"
          className="!size-5 !min-w-5 rounded-full text-[var(--sw-text-muted)] hover:bg-[var(--sw-surface-strong)] hover:text-[var(--sw-text)]"
        >
          <CircleHelp size={13} />
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Content
        placement="right"
        offset={8}
        className="max-w-[320px] break-normal rounded-lg border border-[var(--sw-border)] bg-[var(--sw-overlay)] p-0 text-[10px] leading-4 text-[var(--sw-text)] shadow-[0_8px_24px_rgba(0,0,0,0.35)]"
      >
        <div className="flex flex-col gap-2 px-3 py-2.5">
          <p className="m-0 text-[11px] font-medium">高级搜索语法</p>
          <div className="flex flex-col gap-1.5">
            <div className="flex gap-2">
              <span className="w-7 shrink-0 text-[var(--sw-text-muted)]">字段</span>
              <span className="min-w-0 flex-1"><SyntaxToken>name</SyntaxToken> 文件名 · <SyntaxToken>type</SyntaxToken> 扩展名 · <SyntaxToken>path</SyntaxToken> 路径 · <SyntaxToken>tag</SyntaxToken> 标签 · <SyntaxToken>size</SyntaxToken> 大小 · <SyntaxToken>modified</SyntaxToken> 时间 · <SyntaxToken>dir</SyntaxToken> 文件夹</span>
            </div>
            <div className="flex gap-2">
              <span className="w-7 shrink-0 text-[var(--sw-text-muted)]">引号</span>
              <span className="min-w-0 flex-1"><SyntaxToken>name/type/path/tag</SyntaxToken> 的值<b className="font-medium text-[var(--sw-text)]">必须</b>用单引号或双引号括起来，如 <SyntaxToken>{"type=='png'"}</SyntaxToken></span>
            </div>
            <div className="flex gap-2">
              <span className="w-7 shrink-0 text-[var(--sw-text-muted)]">比较</span>
              <span className="min-w-0 flex-1"><SyntaxToken>{"== != > >= < <="}</SyntaxToken> · <SyntaxToken>contains</SyntaxToken> 包含 · <SyntaxToken>matches</SyntaxToken> 正则（可写 <SyntaxToken>/…/i</SyntaxToken> 字面量）</span>
            </div>
            <div className="flex gap-2">
              <span className="w-7 shrink-0 text-[var(--sw-text-muted)]">组合</span>
              <span className="min-w-0 flex-1"><SyntaxToken>&&</SyntaxToken> 与 · <SyntaxToken>||</SyntaxToken> 或 · <SyntaxToken>!</SyntaxToken> 非 · <SyntaxToken>( )</SyntaxToken> 分组</span>
            </div>
            <div className="flex gap-2">
              <span className="w-7 shrink-0 text-[var(--sw-text-muted)]">大小</span>
              <span className="min-w-0 flex-1">数字可带单位 <SyntaxToken>B/KB/MB/GB/TB</SyntaxToken>（1024 进制）</span>
            </div>
            <div className="flex gap-2">
              <span className="w-7 shrink-0 text-[var(--sw-text-muted)]">时间</span>
              <span className="min-w-0 flex-1"><SyntaxToken>2026-01-01</SyntaxToken>、<SyntaxToken>"2026-01-01 12:00"</SyntaxToken>、<SyntaxToken>7d/24h</SyntaxToken>（距今）</span>
            </div>
            <div className="flex gap-2">
              <span className="w-7 shrink-0 text-[var(--sw-text-muted)]">文本</span>
              <span className="min-w-0 flex-1">含空格或特殊字符时加引号</span>
            </div>
          </div>
          <div className="flex flex-col gap-1 border-t border-[var(--sw-border)] pt-2">
            <span className="text-[var(--sw-text-muted)]">示例</span>
            <code className="font-mono text-[var(--sw-accent)]">{"type=='png' && size>1MB"}</code>
            <code className="font-mono text-[var(--sw-accent)]">{"name contains '报告' && modified>7d"}</code>
            <code className="font-mono text-[var(--sw-accent)]">{"tag=='重要' || tag=='待整理'"}</code>
            <code className="font-mono text-[var(--sw-accent)]">{"dir==false && !(type=='mp4' || type=='mkv')"}</code>
            <code className="font-mono text-[var(--sw-accent)]">{"name matches /^(img|photo)_\\d+/i"}</code>
          </div>
        </div>
      </Tooltip.Content>
    </Tooltip>
  );
}