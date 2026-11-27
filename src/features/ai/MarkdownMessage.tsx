import { useMemo } from "react";
import DOMPurify from "dompurify";
import { marked } from "marked";

/**
 * AI 回复的 Markdown 渲染：marked 转 HTML → DOMPurify 清洗 → 注入。
 * 只允许纯排版标签，链接不跳转（避免在无导航能力的窗口里误触）。
 */
export function MarkdownMessage({ text }: { text: string }) {
  const html = useMemo(() => {
    try {
      const raw = marked.parse(text, { async: false, gfm: true, breaks: true }) as string;
      const clean = DOMPurify.sanitize(raw, {
        USE_PROFILES: { html: true },
        FORBID_TAGS: ["style", "script", "iframe", "form", "input", "button", "textarea", "select", "img", "video", "audio"],
        FORBID_ATTR: ["style", "src", "srcset", "onerror", "onload", "onclick"],
      });
      // 表格套一层横向滚动容器（直接改 table 的 display 会破坏列布局）
      const holder = document.createElement("div");
      holder.innerHTML = clean;
      holder.querySelectorAll("table").forEach((table) => {
        if (table.parentElement?.classList.contains("ai-table-scroll")) return;
        const scroller = document.createElement("div");
        scroller.className = "ai-table-scroll";
        table.parentNode?.insertBefore(scroller, table);
        scroller.appendChild(table);
      });
      return holder.innerHTML;
    } catch {
      // 渲染失败时退回纯文本，至少保证内容可见
      return "";
    }
  }, [text]);

  if (!html) {
    return <div className="whitespace-pre-wrap break-words">{text}</div>;
  }

  return (
    <div
      className="ai-markdown break-words"
      onClick={(event) => {
        // 链接不跳转（窗口没有导航上下文），点击直接吞掉
        if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}