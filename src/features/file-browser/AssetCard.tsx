import { useEffect, useRef, useState, type DragEvent, type MouseEvent } from "react";
import { Card } from "@heroui/react";
import {
  AudioLines,
  Box,
  Braces,
  File,
  FileImage,
  FileText,
  Film,
  Folder,
  FolderOpen,
  Music2,
} from "lucide-react";
import type { TagDefinition, WorkspaceEntry } from "../../shared/types";
import { formatModified, formatSize } from "../../shared/format";
import { fileKind, getMediaInfo, mediaBadgeText, type FileKind } from "../../shared/media";
import { relativeParentPath } from "../../shared/paths";
import { requestVideoPoster } from "./videoPoster";
import { canAcceptDrop, setDragPaths } from "./dragPaths";
import { ui } from "../../app/ui";

/** 文档类扩展名：卡片上用统一的文档图标，而不是「未知文件」 */
const DOCUMENT_EXTENSIONS = new Set([
  "pdf", "docx", "docm", "doc", "xlsx", "xlsm", "xls", "pptx", "pptm", "ppt",
  "odt", "ods", "odp", "epub", "rtf", "pages", "numbers", "key",
]);

export function EntryGlyph({ entry, size = 17 }: { entry: WorkspaceEntry; size?: number }) {
  if (entry.isDirectory) return <Folder className={`${ui.fileIcon} ${ui.folderFileIcon}`} size={size} />;
  const kind = fileKind(entry.extension);
  const extension = entry.extension.toLowerCase();
  if (kind === "image") {
    return <FileImage className={`${ui.fileIcon} ${ui.imageFileIcon}`} size={size} />;
  }
  if (kind === "video") {
    return <Film className={`${ui.fileIcon} ${ui.videoFileIcon}`} size={size} />;
  }
  if (kind === "audio") {
    return extension === "aiff" || extension === "aif"
      ? <AudioLines className={`${ui.fileIcon} ${ui.audioFileIcon}`} size={size} />
      : <Music2 className={`${ui.fileIcon} ${ui.audioFileIcon}`} size={size} />;
  }
  if (kind === "subtitle") return <FileText className={`${ui.fileIcon} ${ui.codeFileIcon}`} size={size} />;
  if (DOCUMENT_EXTENSIONS.has(extension)) return <FileText className={ui.fileIcon} size={size} />;
  if (kind === "project") return <Box className={`${ui.fileIcon} ${ui.projectFileIcon}`} size={size} />;
  if (["json", "js", "ts", "jsx", "tsx", "html", "css", "md"].includes(extension)) {
    return <Braces className={`${ui.fileIcon} ${ui.codeFileIcon}`} size={size} />;
  }
  if (["zip", "7z", "rar", "tar", "gz"].includes(extension)) {
    return <Box className={`${ui.fileIcon} ${ui.projectFileIcon}`} size={size} />;
  }
  return <File className={ui.fileIcon} size={size} />;
}

// 缩略图复用：整页共用一个 IntersectionObserver；同一路径的缩略图只取一次
const THUMBNAIL_CACHE_LIMIT = 160;
const thumbnailCache = new Map<string, string>();
const thumbnailLoaders = new Map<Element, () => void>();
let sharedThumbnailObserver: IntersectionObserver | null = null;

function cacheThumbnail(path: string, url: string) {
  if (thumbnailCache.size >= THUMBNAIL_CACHE_LIMIT) {
    const oldest = thumbnailCache.keys().next().value;
    if (oldest !== undefined) thumbnailCache.delete(oldest);
  }
  thumbnailCache.set(path, url);
}

function getThumbnailObserver() {
  if (!sharedThumbnailObserver) {
    sharedThumbnailObserver = new IntersectionObserver((observations) => {
      for (const observation of observations) {
        if (!observation.isIntersecting) continue;
        const load = thumbnailLoaders.get(observation.target);
        if (!load) continue;
        thumbnailLoaders.delete(observation.target);
        sharedThumbnailObserver?.unobserve(observation.target);
        load();
      }
    }, { rootMargin: "160px" });
  }
  return sharedThumbnailObserver;
}

export function AssetCard({
  entry,
  selected,
  isCut = false,
  tags = [],
  workspaceRoot,
  onSelect,
  onOpen,
  onOpenDefault,
  onContextMenu,
  onTagClick,
  onDragPaths,
  onDropInto,
}: {
  entry: WorkspaceEntry;
  selected: boolean;
  isCut?: boolean;
  tags?: TagDefinition[];
  workspaceRoot?: string;
  onSelect: (modifiers?: Pick<MouseEvent<HTMLElement>, "ctrlKey" | "metaKey" | "shiftKey">) => void;
  onOpen: () => void;
  onOpenDefault: () => void;
  onContextMenu?: (event: MouseEvent<HTMLElement>) => void;
  onTagClick?: (tagName: string) => void;
  /** 开始拖动时要带走哪些路径（选中多张时整批带走） */
  onDragPaths?: () => string[];
  /** 把东西拖到这张卡片上（仅文件夹会响应） */
  onDropInto?: (event: DragEvent<HTMLElement>) => void;
}) {
  const [isDropActive, setIsDropActive] = useState(false);
  const previewRef = useRef<HTMLDivElement>(null);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [badge, setBadge] = useState("");
  const kind: FileKind = entry.isDirectory ? "other" : fileKind(entry.extension);
  const isImage = kind === "image";
  const isVideo = kind === "video";
  const isAudio = kind === "audio";

  // 影视素材：可见时才去取元数据（时长 / 分辨率），并给视频截首帧
  useEffect(() => {
    if (entry.isDirectory || (!isVideo && !isAudio)) return;
    const node = previewRef.current;
    if (!node) return;
    let cancelled = false;
    const load = () => {
      void getMediaInfo(entry.path).then((info) => {
        if (!cancelled) setBadge(mediaBadgeText(info, kind));
      });
      if (isVideo) {
        void window.workspaceApi.getMediaUrl(entry.path)
          .then((url) => requestVideoPoster(entry.path, url))
          .then((data) => { if (!cancelled) setThumbnail(data); })
          .catch(() => { /* 取帧失败回退图标 */ });
      }
    };
    const observer = getThumbnailObserver();
    thumbnailLoaders.set(node, load);
    observer.observe(node);
    return () => {
      cancelled = true;
      thumbnailLoaders.delete(node);
      observer.unobserve(node);
    };
  }, [entry.path, entry.isDirectory, isVideo, isAudio, kind]);

  useEffect(() => {
    if (!isImage) return;
    const cached = thumbnailCache.get(entry.path);
    if (cached) {
      setThumbnail(cached);
      return;
    }
    setThumbnail(null);
    const node = previewRef.current;
    if (!node) return;
    let cancelled = false;
    const load = () => {
      void window.workspaceApi.getThumbnail(entry.path)
        .then((url) => {
          if (cancelled) return;
          if (url) cacheThumbnail(entry.path, url);
          setThumbnail(url);
        })
        .catch(() => {
          if (!cancelled) setThumbnail(null);
        });
    };
    const observer = getThumbnailObserver();
    thumbnailLoaders.set(node, load);
    observer.observe(node);
    return () => {
      cancelled = true;
      thumbnailLoaders.delete(node);
      observer.unobserve(node);
    };
  }, [entry.path, isImage]);

  const cardStateClass = selected
    ? "border-[var(--jf-accent-strong)] outline outline-2 outline-offset-1 outline-[var(--jf-accent-strong)] shadow-[0_0_0_1px_var(--jf-accent-soft),0_0_17px_var(--jf-accent-soft)]"
    : "border-[var(--jf-border)]";

  return (
    <Card
      variant="secondary"
      className={`asset-card group relative min-w-0 select-none cursor-default overflow-hidden rounded-[10px] border bg-[var(--jf-surface-1)] outline-none transition-colors duration-150 hover:border-[var(--jf-border-strong)] hover:bg-[var(--jf-surface-2)] focus-visible:border-[var(--jf-accent)] ${cardStateClass} ${isCut ? "opacity-50 grayscale" : ""} ${isDropActive ? "!border-[var(--jf-accent-strong)] bg-[var(--jf-accent-soft)] ring-2 ring-[var(--jf-accent-strong)]" : ""}`}
      data-entry-card="true"
      data-selected={selected ? "true" : "false"}
      role="button"
      tabIndex={0}
      aria-label={`${entry.name}${entry.isDirectory ? "，文件夹" : ""}`}
      draggable
      onDragStart={(event) => {
        const paths = onDragPaths?.() ?? [entry.path];
        setDragPaths(event.dataTransfer, paths);
        event.dataTransfer.effectAllowed = "copyMove";
      }}
      onDragOver={entry.isDirectory && onDropInto
        ? (event) => {
          if (!canAcceptDrop(event.dataTransfer)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = event.ctrlKey ? "copy" : "move";
          if (!isDropActive) setIsDropActive(true);
        }
        : undefined}
      onDragLeave={entry.isDirectory && onDropInto ? () => setIsDropActive(false) : undefined}
      onDrop={entry.isDirectory && onDropInto
        ? (event) => {
          setIsDropActive(false);
          onDropInto(event);
        }
        : undefined}
      onClick={onSelect}
      onContextMenu={onContextMenu}
      onDoubleClick={() => { if (entry.isDirectory) onOpen(); else onOpenDefault(); }}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (entry.isDirectory) onOpen();
          else onSelect({ ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey });
        }
      }}
    >
      <Card.Content className="flex flex-col gap-0 p-0">
        <div className={`${ui.assetPreview} ${entry.isDirectory ? ui.assetPreviewFolder : ""}`} ref={previewRef}>
          {thumbnail ? (
            <img className={ui.assetThumbnail} src={thumbnail} alt={entry.name} />
          ) : (
            <div className={`${ui.assetPlaceholder} ${entry.isDirectory ? "text-[rgba(186,209,247,0.77)]" : ""}`}>
              {entry.isDirectory ? <FolderOpen size={36} strokeWidth={1.4} /> : <EntryGlyph entry={entry} />}
            </div>
          )}
          {!entry.isDirectory && entry.extension && <span className={ui.assetKind}>{entry.extension}</span>}
          {badge && <span className={ui.assetMediaBadge}>{badge}</span>}
        </div>
        <div className={ui.assetCaption}>
          <div className={ui.assetTitleLine}>
            <EntryGlyph entry={entry} />
            <span className={ui.assetName} title={entry.name}>{entry.name}</span>
          </div>
          <span className={ui.assetDetail}>
            {workspaceRoot ? (
              <span className="overflow-hidden text-ellipsis whitespace-nowrap" title={entry.path}>
                {relativeParentPath(workspaceRoot, entry.path)}
              </span>
            ) : (
              <>
                {entry.isDirectory ? "文件夹" : formatSize(entry.size, false)}
                <span className={ui.assetDetailDot}>·</span>
                {formatModified(entry.modifiedAt)}
              </>
            )}
          </span>
          {tags.length > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              {tags.slice(0, 3).map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  title={`按标签筛选：${tag.name}`}
                  aria-label={`按标签筛选：${tag.name}`}
                  className="max-w-full cursor-pointer truncate rounded-full px-1.5 py-0 text-[9px] leading-[14px] hover:brightness-125"
                  style={{
                    color: tag.color,
                    backgroundColor: `${tag.color}26`,
                    border: `1px solid ${tag.color}55`,
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    onTagClick?.(tag.name);
                  }}
                  onDoubleClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  {tag.name}
                </button>
              ))}
              {tags.length > 3 && (
                <span className="text-[9px] leading-[14px] text-[var(--jf-fg-faint)]">+{tags.length - 3}</span>
              )}
            </div>
          )}
        </div>
      </Card.Content>
    </Card>
  );
}
