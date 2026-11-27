import { useEffect, useState } from "react";
import { Button, Card } from "@heroui/react";
import { Info, X } from "lucide-react";
import type { MediaInfo, WorkspaceEntry } from "../../shared/types";
import { formatSize } from "../../shared/format";
import { fileKind, formatDuration, getMediaInfo, isMediaKind } from "../../shared/media";
import { parentPath } from "../../shared/paths";
import { ui } from "../../app/ui";

function formatTimestamp(value: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}

export function EntryDetailsPanel({ entry, isClosing, onClose }: { entry: WorkspaceEntry; isClosing: boolean; onClose: () => void }) {
  const [media, setMedia] = useState<MediaInfo | null>(null);

  // 音视频：异步补上时长 / 分辨率 / 帧率 / 编码（影视交接最常问的几项）
  useEffect(() => {
    if (entry.isDirectory || !isMediaKind(fileKind(entry.extension))) {
      setMedia(null);
      return;
    }
    let cancelled = false;
    void getMediaInfo(entry.path).then((info) => {
      if (!cancelled) setMedia(info);
    });
    return () => { cancelled = true; };
  }, [entry.path, entry.isDirectory, entry.extension]);

  const mediaDetails: Array<{ label: string; value: string }> = [];
  if (media?.supported) {
    const duration = formatDuration(media.durationSeconds ?? null);
    if (duration) mediaDetails.push({ label: "时长", value: duration });
    if (media.video?.width && media.video.height) {
      mediaDetails.push({ label: "分辨率", value: `${media.video.width}×${media.video.height}` });
    }
    if (media.video?.fps) {
      mediaDetails.push({ label: "帧率", value: `${media.video.fps.toFixed(2).replace(/\.?0+$/, "")} fps` });
    }
    if (media.video) mediaDetails.push({ label: "视频编码", value: media.video.codecName });
    if (media.audio) {
      const parts = [
        media.audio.codecName,
        media.audio.channels ? `${media.audio.channels} 声道` : "",
        media.audio.sampleRate ? `${(media.audio.sampleRate / 1000).toFixed(1)} kHz` : "",
      ].filter(Boolean);
      mediaDetails.push({ label: "音频", value: parts.join(" · ") });
    }
    if (media.timecode) mediaDetails.push({ label: "时间码", value: media.timecode });
    if (media.container) mediaDetails.push({ label: "容器", value: media.container.toUpperCase() });
  } else if (media && !media.supported && media.note) {
    mediaDetails.push({ label: "媒体信息", value: media.note });
  }

  const details: Array<{ label: string; value: string; isPath?: boolean }> = [
    { label: "名称", value: entry.name },
    { label: "类型", value: entry.isDirectory ? "文件夹" : entry.extension ? `${entry.extension} 文件` : "文件" },
    ...(!entry.isDirectory ? [{ label: "大小", value: formatSize(entry.size, false) }] : []),
    ...(!entry.isDirectory && entry.extension ? [{ label: "扩展名", value: `.${entry.extension.toLowerCase()}` }] : []),
    ...mediaDetails,
    { label: "修改时间", value: formatTimestamp(entry.modifiedAt) },
    { label: "所在目录", value: parentPath(entry.path) },
    { label: "完整路径", value: entry.path, isPath: true },
  ];

  return (
    <aside className={`${ui.previewAside} ${isClosing ? "animate-preview-exit" : "animate-preview-enter"}`} data-preview-panel="true">
      <Card className={ui.previewCard} variant="secondary">
        <Card.Header className={ui.previewHeader}>
          <Button isIconOnly size="sm" variant="ghost" className={ui.previewCloseButton} aria-label="关闭详细信息" onPress={onClose}>
            <X size={14} />
          </Button>
          <div className={ui.previewHeading}>
            <Card.Title className={ui.previewTitle} title={entry.name}>{entry.name}</Card.Title>
            <Card.Description className={ui.previewDescription} title={entry.path}>详细信息</Card.Description>
          </div>
          <span className={ui.detailsIcon}><Info size={13} /> 信息</span>
        </Card.Header>
        <Card.Content className={ui.detailsContent}>
          <dl className={ui.detailsList}>
            {details.map(({ label, value, isPath }) => (
              <div className={ui.detailsRow} key={label}>
                <dt className={ui.detailsLabel}>{label}</dt>
                <dd className={`${ui.detailsValue} ${isPath ? ui.detailsPath : ""}`} title={value}>{value}</dd>
              </div>
            ))}
          </dl>
        </Card.Content>
      </Card>
    </aside>
  );
}
