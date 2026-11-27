import DOMPurify from "dompurify";
import { marked } from "marked";

export const renderedPreviewExtensions = new Set(["html", "htm", "svg", "md", "markdown"]);

function extractStyles(sourceDocument: Document) {
  const styleMarkup = Array.from(sourceDocument.querySelectorAll("style"))
    .map((style) => style.textContent ?? "")
    .filter(Boolean)
    .map((css) => `<style>${css.replace(/<\/style/gi, "\\3C /style")}</style>`)
    .join("\n");
  sourceDocument.querySelectorAll("style").forEach((style) => style.remove());
  return styleMarkup;
}

function documentStyles(isDark: boolean) {
  const c = isDark
    ? {
        scheme: "dark", bg: "#11151d", fg: "#e5eaf3", heading: "#f1f4fa", muted: "#abb7ca",
        link: "#a9c6ff", quoteBorder: "#718dbb", noteBg: "#ffffff08", noteBorder: "#ffffff20",
        codeBg: "#ffffff12", preBg: "#090c12", preBorder: "#ffffff14", cellBorder: "#ffffff20", thBg: "#ffffff0c",
      }
    : {
        scheme: "light", bg: "#ffffff", fg: "#22303f", heading: "#15202e", muted: "#5b6b80",
        link: "#2f4c7f", quoteBorder: "#8fa6c8", noteBg: "#1c273a0a", noteBorder: "#1c273a1f",
        codeBg: "#1c273a12", preBg: "#f4f6fa", preBorder: "#1c273a1f", cellBorder: "#1c273a26", thBg: "#1c273a08",
      };
  return `
  :root { color-scheme: ${c.scheme}; background: ${c.bg}; }
  * { box-sizing: border-box; }
  html, body { min-height: 100%; }
  body {
    margin: 0;
    min-height: 100vh;
    padding: 16px;
    color: ${c.fg};
    background: ${c.bg};
    font: 13px/1.65 system-ui, -apple-system, "Segoe UI", sans-serif;
    overflow-wrap: anywhere;
  }
  a { color: ${c.link}; }
  img, svg, video, canvas { max-width: 100%; }
  svg { height: auto; }
  h1, h2, h3, h4, h5, h6 { color: ${c.heading}; line-height: 1.3; }
  p, ul, ol, blockquote, pre, table { margin-block: 0 1em; }
  blockquote { margin-inline: 0; padding-left: 12px; border-left: 2px solid ${c.quoteBorder}; color: ${c.muted}; }
  .preview-runtime-note { max-width: 560px; margin: 36px auto; padding: 18px 20px; border: 1px solid ${c.noteBorder}; border-radius: 12px; background: ${c.noteBg}; color: ${c.fg}; }
  .preview-runtime-note strong { display: block; margin-bottom: 6px; color: ${c.heading}; font-size: 14px; }
  .preview-runtime-note p { margin: 0; color: ${c.muted}; }
  pre, code { font-family: Consolas, "Cascadia Code", monospace; }
  code { border-radius: 4px; background: ${c.codeBg}; padding: 2px 4px; }
  pre { overflow: auto; border: 1px solid ${c.preBorder}; border-radius: 8px; background: ${c.preBg}; padding: 12px; }
  pre code { padding: 0; background: transparent; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid ${c.cellBorder}; padding: 6px 8px; text-align: left; }
  th { background: ${c.thBg}; }
  hr { border: 0; border-top: 1px solid ${c.cellBorder}; }
`;
}

export function createRenderedDocument(extension: string, source: string, isDark = true) {
  const normalizedExtension = extension.toLowerCase();
  const isMarkdown = normalizedExtension === "md" || normalizedExtension === "markdown";
  const isHtml = normalizedExtension === "html" || normalizedExtension === "htm";
  let markup = source;
  let headStyles = "";

  if (isMarkdown) {
    markup = marked(source, { async: false, gfm: true });
  } else if (isHtml) {
    const sourceDocument = new DOMParser().parseFromString(source, "text/html");
    const hasScript = sourceDocument.querySelector("script") !== null;
    const hasStaticContent = Boolean(
      sourceDocument.body.textContent?.trim() ||
      sourceDocument.body.querySelector("img, svg, video, audio, canvas, table, pre, code, input, button, textarea, select, iframe"),
    );
    headStyles = extractStyles(sourceDocument);
    markup = sourceDocument.body.innerHTML;
    if (hasScript && !hasStaticContent) {
      markup = `<div class="preview-runtime-note"><strong>页面内容由脚本生成</strong><p>安全预览不会执行 JavaScript 或加载外部资源。切换到「代码」查看源文件。</p></div>`;
    }
  } else if (normalizedExtension === "svg") {
    const sourceDocument = new DOMParser().parseFromString(source, "image/svg+xml");
    if (sourceDocument.documentElement.localName === "svg") {
      headStyles = extractStyles(sourceDocument);
      markup = new XMLSerializer().serializeToString(sourceDocument.documentElement);
    }
  }

  const safeMarkup = DOMPurify.sanitize(markup, {
    USE_PROFILES: { html: true, svg: true },
  });

  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; media-src data: blob:; style-src 'unsafe-inline'; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <style>${documentStyles(isDark)}</style>
    ${headStyles}
  </head>
  <body>${safeMarkup}</body>
</html>`;
}
