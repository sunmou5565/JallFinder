import { useEffect, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import mammothBrowserUrl from "mammoth/mammoth.browser.js?url";
import { Button, Card, Spinner } from "@heroui/react";
import {
  ChevronLeft,
  ChevronRight,
  FileText,
  Maximize2,
  Minus,
  Plus,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { WorkspaceEntry } from "../../shared/types";
import { formatSize } from "../../shared/format";
import { ui } from "../../app/ui";
import { createRenderedDocument } from "./renderedDocument";
import type { MediaPreviewKind } from "./mediaTypes";

const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 2];

function useMediaUrl(path: string) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setUrl("");
    setError("");
    void window.workspaceApi.getMediaUrl(path)
      .then((mediaUrl) => { if (!cancelled) setUrl(mediaUrl); })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "无法读取媒体文件");
      });
    return () => { cancelled = true; };
  }, [path]);

  return { url, error };
}

function MediaPreviewFrame({
  entry,
  kind,
  isClosing,
  isDarkTheme,
  onClose,
}: {
  entry: WorkspaceEntry;
  kind: MediaPreviewKind;
  isClosing: boolean;
  isDarkTheme: boolean;
  onClose: () => void;
}) {
  const label = kind === "image" ? "图片" : kind === "video" ? "视频" : kind === "audio" ? "音频" : kind === "pdf" ? "PDF" : "DOCX";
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
              {`${label} · ${formatSize(entry.size, false)}`}
            </Card.Description>
          </div>
        </Card.Header>
        <Card.Content className={ui.previewContent}>
          {kind === "image" && <ImagePreview entry={entry} />}
          {kind === "video" && <VideoPreview entry={entry} />}
          {kind === "audio" && <AudioPreview entry={entry} />}
          {kind === "pdf" && <PdfPreview entry={entry} />}
          {kind === "docx" && <DocxPreview entry={entry} isDarkTheme={isDarkTheme} />}
        </Card.Content>
      </Card>
    </aside>
  );
}

function PreviewLoading({ message, error }: { message: string; error?: string }) {
  return (
    <div className={ui.previewMessage}>
      {error ? <FileText size={27} className={ui.previewMessageIcon} /> : <Spinner size="sm" />}
      <span>{error || message}</span>
    </div>
  );
}

function ImagePreview({ entry }: { entry: WorkspaceEntry }) {
  const { url, error } = useMediaUrl(entry.path);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [imageError, setImageError] = useState("");
  const drag = useRef<{ pointerX: number; pointerY: number; offsetX: number; offsetY: number } | null>(null);

  useEffect(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setImageError("");
  }, [entry.path]);

  const zoom = (amount: number) => {
    setScale((current) => Math.max(0.15, Math.min(8, Math.round((current + amount) * 100) / 100)));
    if (scale + amount <= 1) setOffset({ x: 0, y: 0 });
  };
  const reset = () => { setScale(1); setOffset({ x: 0, y: 0 }); };
  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    zoom(event.deltaY < 0 ? 0.12 : -0.12);
  };
  const startPan = (event: PointerEvent<HTMLDivElement>) => {
    if (scale <= 1 || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointerX: event.clientX, pointerY: event.clientY, offsetX: offset.x, offsetY: offset.y };
  };
  const movePan = (event: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    setOffset({
      x: drag.current.offsetX + event.clientX - drag.current.pointerX,
      y: drag.current.offsetY + event.clientY - drag.current.pointerY,
    });
  };

  if (error || imageError) return <PreviewLoading message="正在读取图片…" error={error || imageError} />;
  if (!url) return <PreviewLoading message="正在读取图片…" />;

  return (
    <div className={ui.mediaBody}>
      <div className={ui.mediaToolbar}>
        <div className={ui.mediaToolGroup}>
          <Button isIconOnly size="sm" variant="ghost" className={ui.mediaToolButton} aria-label="缩小" onPress={() => zoom(-0.12)}>
            <ZoomOut size={14} />
          </Button>
          <span className={ui.mediaZoomLabel}>{Math.round(scale * 100)}%</span>
          <Button isIconOnly size="sm" variant="ghost" className={ui.mediaToolButton} aria-label="放大" onPress={() => zoom(0.12)}>
            <ZoomIn size={14} />
          </Button>
          <Button size="sm" variant="ghost" className={ui.mediaToolButton} aria-label="适合面板" onPress={reset}>
            <Maximize2 size={13} /> 适合
          </Button>
        </div>
        <span className={ui.mediaHint}>滚轮缩放 · 放大后拖动</span>
      </div>
      <div
        className={`${ui.imageViewport} ${scale > 1 ? "cursor-grab active:cursor-grabbing" : "cursor-zoom-in"}`}
        onWheel={handleWheel}
        onPointerDown={startPan}
        onPointerMove={movePan}
        onPointerUp={() => { drag.current = null; }}
        onPointerCancel={() => { drag.current = null; }}
      >
        <img
          key={url}
          className={ui.previewImage}
          src={url}
          alt={entry.name}
          draggable={false}
          onError={() => setImageError("图片格式损坏或当前渲染器不支持此格式")}
          style={{ transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})` }}
        />
      </div>
    </div>
  );
}

function VideoPreview({ entry }: { entry: WorkspaceEntry }) {
  const { url, error } = useMediaUrl(entry.path);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [rateIndex, setRateIndex] = useState(2);
  const [hasPlaybackError, setHasPlaybackError] = useState(false);

  useEffect(() => {
    setRateIndex(2);
    setHasPlaybackError(false);
    if (videoRef.current) videoRef.current.playbackRate = 1;
  }, [entry.path]);

  if (error) return <PreviewLoading message="正在读取视频…" error={error} />;
  if (!url) return <PreviewLoading message="正在读取视频…" />;

  const cycleRate = () => {
    const nextIndex = (rateIndex + 1) % playbackRates.length;
    setRateIndex(nextIndex);
    if (videoRef.current) videoRef.current.playbackRate = playbackRates[nextIndex];
  };

  return (
    <div className={ui.mediaBody}>
      <div className={ui.mediaToolbar}>
        <div className={ui.mediaToolGroup}>
          <Button size="sm" variant="ghost" className={ui.mediaToolButton} onPress={cycleRate} aria-label="切换播放速度">
            {playbackRates[rateIndex]}×
          </Button>
        </div>
        <span className={ui.mediaHint}>可使用播放器控制播放、暂停、音量和全屏</span>
      </div>
      <div className={ui.videoViewport}>
        {hasPlaybackError ? (
          <PreviewLoading message="视频格式或编码暂不受当前系统支持。可以使用右键菜单交给系统默认播放器打开。" error="无法播放此视频" />
        ) : (
          <video
            ref={videoRef}
            key={url}
            className={ui.videoElement}
            src={url}
            controls
            playsInline
            preload="metadata"
            onError={() => setHasPlaybackError(true)}
          />
        )}
      </div>
    </div>
  );
}

function AudioPreview({ entry }: { entry: WorkspaceEntry }) {
  const { url, error } = useMediaUrl(entry.path);
  const audioRef = useRef<HTMLAudioElement>(null);
  const [rateIndex, setRateIndex] = useState(2);

  useEffect(() => {
    setRateIndex(2);
    if (audioRef.current) audioRef.current.playbackRate = 1;
  }, [entry.path]);

  if (error) return <PreviewLoading message="正在读取音频…" error={error} />;
  if (!url) return <PreviewLoading message="正在读取音频…" />;
  const cycleRate = () => {
    const nextIndex = (rateIndex + 1) % playbackRates.length;
    setRateIndex(nextIndex);
    if (audioRef.current) audioRef.current.playbackRate = playbackRates[nextIndex];
  };

  return (
    <div className={ui.audioBody}>
      <div className={ui.audioArtwork}><Volume2 size={30} strokeWidth={1.4} /></div>
      <div className={ui.audioTitle} title={entry.name}>{entry.name}</div>
      <audio ref={audioRef} key={url} className={ui.audioElement} src={url} controls preload="metadata" />
      <Button size="sm" variant="ghost" className={ui.mediaToolButton} onPress={cycleRate} aria-label="切换播放速度">
        播放速度 {playbackRates[rateIndex]}×
      </Button>
    </div>
  );
}

function PdfPreview({ entry }: { entry: WorkspaceEntry }) {
  const { url, error: urlError } = useMediaUrl(entry.path);
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [scale, setScale] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const renderTaskRef = useRef<RenderTask | null>(null);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    setDocument(null);
    setPageNumber(1);
    setPageCount(0);
    setScale(1);
    setError("");
    setLoading(true);
    let loadingTask: PDFDocumentLoadingTask | null = null;
    void import("pdfjs-dist").then((pdfjsLib) => {
      if (cancelled) return;
      pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
      loadingTask = pdfjsLib.getDocument({ url, rangeChunkSize: 128 * 1024, enableXfa: false });
      return loadingTask.promise.then((loadedDocument) => {
        if (cancelled) return;
        setDocument(loadedDocument);
        setPageCount(loadedDocument.numPages);
        setLoading(false);
      });
    }).catch((cause: unknown) => {
      if (cancelled) return;
      setError(cause instanceof Error ? cause.message : "无法读取 PDF 文件");
      setLoading(false);
    });
    return () => {
      cancelled = true;
      if (loadingTask) void loadingTask.destroy();
    };
  }, [url]);

  useEffect(() => {
    if (!document || !canvasRef.current || !viewportRef.current) return;
    let cancelled = false;
    const previousTask = renderTaskRef.current;
    previousTask?.cancel();

    const renderPage = async () => {
      if (previousTask) {
        try { await previousTask.promise; } catch { /* cancelled before the next page render */ }
      }
      if (cancelled || !canvasRef.current || !viewportRef.current) return;
      try {
        const page = await document.getPage(pageNumber);
        if (cancelled || !canvasRef.current || !viewportRef.current) return;
        const viewport = page.getViewport({ scale });
        const outputScale = Math.min(window.devicePixelRatio || 1, 2);
        const canvas = canvasRef.current;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("无法创建 PDF 画布");
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${viewport.width}px`;
        canvas.style.height = `${viewport.height}px`;
        const task = page.render({
          canvas,
          canvasContext: context,
          viewport,
          transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
          background: "#ffffff",
        });
        renderTaskRef.current = task;
        setError("");
        await task.promise;
      } catch (cause) {
        if (!cancelled && cause instanceof Error && cause.name !== "RenderingCancelledException") {
          setError(cause.message || "PDF 页面渲染失败");
        }
      }
    };

    void renderPage();
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
    };
  }, [document, pageNumber, scale]);

  const fitPage = async () => {
    if (!document || !viewportRef.current) return;
    const page = await document.getPage(pageNumber);
    const width = page.getViewport({ scale: 1 }).width;
    setScale(Math.max(0.3, Math.min(3, (viewportRef.current.clientWidth - 36) / width)));
  };

  if (urlError) return <PreviewLoading message="正在打开 PDF…" error={urlError} />;

  return (
    <div className={ui.mediaBody}>
      <div className={`${ui.mediaToolbar} ${ui.pdfToolbar}`}>
        <div className={ui.mediaToolGroup}>
          <Button isIconOnly size="sm" variant="ghost" className={ui.mediaToolButton} aria-label="上一页" isDisabled={pageNumber <= 1 || loading} onPress={() => setPageNumber((page) => Math.max(1, page - 1))}>
            <ChevronLeft size={14} />
          </Button>
          <span className={ui.mediaZoomLabel}>{pageCount ? `${pageNumber} / ${pageCount}` : "— / —"}</span>
          <Button isIconOnly size="sm" variant="ghost" className={ui.mediaToolButton} aria-label="下一页" isDisabled={!pageCount || pageNumber >= pageCount} onPress={() => setPageNumber((page) => Math.min(pageCount, page + 1))}>
            <ChevronRight size={14} />
          </Button>
        </div>
        <div className={ui.mediaToolGroup}>
          <Button isIconOnly size="sm" variant="ghost" className={ui.mediaToolButton} aria-label="缩小 PDF" isDisabled={!document} onPress={() => setScale((value) => Math.max(0.3, value - 0.1))}>
            <Minus size={14} />
          </Button>
          <span className={ui.mediaZoomLabel}>{Math.round(scale * 100)}%</span>
          <Button isIconOnly size="sm" variant="ghost" className={ui.mediaToolButton} aria-label="放大 PDF" isDisabled={!document} onPress={() => setScale((value) => Math.min(3, value + 0.1))}>
            <Plus size={14} />
          </Button>
          <Button isIconOnly size="sm" variant="ghost" className={ui.mediaToolButton} aria-label="适合宽度" isDisabled={!document} onPress={() => void fitPage()}>
            <Maximize2 size={13} />
          </Button>
        </div>
      </div>
      <div className={ui.pdfViewport} ref={viewportRef}>
        {loading ? <PreviewLoading message="正在载入 PDF…" /> : error ? <PreviewLoading message="PDF 预览不可用" error={error} /> : <canvas className={ui.pdfCanvas} ref={canvasRef} />}
      </div>
    </div>
  );
}

let mammothLoadPromise: Promise<MammothBrowserApi> | null = null;

function loadMammothBrowser(): Promise<MammothBrowserApi> {
  if (window.mammoth) return Promise.resolve(window.mammoth);
  if (mammothLoadPromise) return mammothLoadPromise;
  const loading = new Promise<MammothBrowserApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = mammothBrowserUrl;
    script.async = true;
    script.onload = () => window.mammoth ? resolve(window.mammoth) : reject(new Error("DOCX 转换器没有正常载入"));
    script.onerror = () => reject(new Error("DOCX 转换器加载失败"));
    document.head.appendChild(script);
  }).catch((cause: unknown) => {
    mammothLoadPromise = null;
    throw cause;
  });
  mammothLoadPromise = loading;
  return loading;
}

function DocxPreview({ entry, isDarkTheme }: { entry: WorkspaceEntry; isDarkTheme: boolean }) {
  const [markup, setMarkup] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [warningCount, setWarningCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setMarkup("");
    setLoading(true);
    setError("");
    setWarningCount(0);
    void (async () => {
      try {
        const [bytes, mammoth] = await Promise.all([
          window.workspaceApi.readDocxFile(entry.path),
          loadMammothBrowser(),
        ]);
        if (cancelled) return;
        const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const result = await mammoth.convertToHtml({ arrayBuffer }, { convertImage: mammoth.images.dataUri });
        if (cancelled) return;
        setMarkup(createRenderedDocument("html", result.value, isDarkTheme));
        setWarningCount(result.messages.filter((message) => message.type === "warning").length);
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "DOCX 文档转换失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [entry.path, isDarkTheme]);

  if (loading || error) return <PreviewLoading message="正在排版 DOCX 文档…" error={error || undefined} />;
  return (
    <div className={ui.mediaBody}>
      {warningCount > 0 && <div className={ui.previewWarning}>有 {warningCount} 项 Word 内容未能完全转换，显示效果可能与原文略有不同。</div>}
      <iframe
        className={ui.docxFrame}
        title={`DOCX 预览：${entry.name}`}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={markup}
      />
    </div>
  );
}

export function MediaPreviewPanel(props: {
  entry: WorkspaceEntry;
  kind: MediaPreviewKind;
  isClosing: boolean;
  isDarkTheme: boolean;
  onClose: () => void;
}) {
  return <MediaPreviewFrame {...props} />;
}
