import type { Key } from "react";
import { Menu } from "@heroui/react";
import {
  AppWindow,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  ExternalLink,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  Info,
  Link,
  Pencil,
  Scissors,
  Tag,
  Trash2,
} from "lucide-react";
import { ARCHIVE_EXTENSIONS } from "../../shared/constants";
import { ContextMenu } from "../../shared/components/ContextMenu";
import { ui } from "../../app/ui";
import type { ContextMenuTarget } from "./contextMenuTypes";

/** 右键菜单：工作区 / 文件 / 空白处三种上下文 */
export function FileContextMenus({
  contextMenu,
  fileClipboard,
  activePath,
  onClose,
  onAction,
}: {
  contextMenu: ContextMenuTarget | null;
  fileClipboard: { paths: string[] } | null;
  activePath: string;
  onClose: () => void;
  onAction: (key: Key) => void;
}) {
  if (!contextMenu) return null;

  const label = contextMenu.kind === "workspace" ? "工作区操作" : contextMenu.kind === "entry" ? "文件操作" : "当前目录操作";
  const isArchive = contextMenu.kind === "entry" && ARCHIVE_EXTENSIONS.includes(contextMenu.entry.extension.toLowerCase());
  const pasteLabel = fileClipboard ? `粘贴 ${fileClipboard.paths.length} 项` : "粘贴到此文件夹";

  return (
    <ContextMenu
      key={`${contextMenu.kind}-${contextMenu.x}-${contextMenu.y}`}
      position={{ x: contextMenu.x, y: contextMenu.y }}
      label={label}
      onClose={onClose}
      onAction={onAction}
    >
      {contextMenu.kind === "workspace" ? (
        <>
          <Menu.Item id="open-folder" textValue="在工作区打开" className={ui.contextMenuItem}>
            <FolderOpen size={14} /> <span>在工作区打开</span>
          </Menu.Item>
          <Menu.Item id="new-file" textValue="新建文件" className={ui.contextMenuItem}>
            <FilePlus2 size={14} /> <span>新建文件</span>
          </Menu.Item>
          <Menu.Item id="new-folder" textValue="新建文件夹" className={ui.contextMenuItem}>
            <FolderPlus size={14} /> <span>新建文件夹</span>
          </Menu.Item>
          <Menu.Item id="paste-into" textValue="粘贴到此文件夹" isDisabled={!fileClipboard} className={ui.contextMenuItem}>
            <ClipboardPaste size={14} />
            <span>{pasteLabel}</span>
          </Menu.Item>
          <Menu.Item id="rename" textValue="重命名工作区" className={ui.contextMenuItem}>
            <Pencil size={14} /> <span>重命名工作区</span>
          </Menu.Item>
          <Menu.Item id="remove" textValue="移除工作区" variant="danger" className={ui.contextMenuItem}>
            <Trash2 size={14} /> <span>移除工作区</span>
          </Menu.Item>
        </>
      ) : contextMenu.kind === "entry" ? (
        <>
          {contextMenu.entry.isDirectory && (
            <Menu.Item id="open-folder" textValue="在右侧打开" className={ui.contextMenuItem}>
              <FolderOpen size={14} /> <span>在右侧打开</span>
            </Menu.Item>
          )}
          {!contextMenu.entry.isDirectory && (
            <>
              <Menu.Item id="open-default" textValue={isArchive ? "打开所在目录" : "使用默认方式打开"} className={ui.contextMenuItem}>
                {isArchive ? <FolderOpen size={14} /> : <ExternalLink size={14} />}
                <span>{isArchive ? "打开所在目录" : "使用默认方式打开"}</span>
              </Menu.Item>
              <Menu.Item id="open-with" textValue="打开方式" className={ui.contextMenuItem}>
                <AppWindow size={14} /> <span>打开方式…</span>
              </Menu.Item>
            </>
          )}
          <Menu.Item id="details" textValue="详细信息" className={ui.contextMenuItem}>
            <Info size={14} /> <span>详细信息</span>
          </Menu.Item>
          <Menu.Item id="reveal" textValue="在资源管理器中显示" className={ui.contextMenuItem}>
            <FolderOpen size={14} /> <span>在资源管理器中显示</span>
          </Menu.Item>
          <Menu.Item id="copy-path" textValue="复制路径" className={ui.contextMenuItem}>
            <Link size={14} /> <span>复制路径</span>
          </Menu.Item>
          <Menu.Item id="copy-name" textValue="复制名称" className={ui.contextMenuItem}>
            <ClipboardCopy size={14} /> <span>复制名称</span>
          </Menu.Item>
          <Menu.Item id="tags" textValue="标签" className={ui.contextMenuItem}>
            <Tag size={14} /> <span>标签…</span>
          </Menu.Item>
          <Menu.Item id="copy" textValue="复制" className={ui.contextMenuItem}>
            <Copy size={14} /> <span>复制</span>
          </Menu.Item>
          <Menu.Item id="cut" textValue="剪切" className={ui.contextMenuItem}>
            <Scissors size={14} /> <span>剪切</span>
          </Menu.Item>
          {contextMenu.entry.isDirectory && (
            <Menu.Item id="paste-into" textValue="粘贴到此文件夹" isDisabled={!fileClipboard} className={ui.contextMenuItem}>
              <ClipboardPaste size={14} />
              <span>{pasteLabel}</span>
            </Menu.Item>
          )}
          <Menu.Item id="rename" textValue="重命名" className={ui.contextMenuItem}>
            <Pencil size={14} /> <span>重命名</span>
          </Menu.Item>
          <Menu.Item id="delete" textValue="删除" variant="danger" className={ui.contextMenuItem}>
            <Trash2 size={14} /> <span>删除</span>
          </Menu.Item>
        </>
      ) : (
        <>
          <Menu.Item id="new-file" textValue="新建文件" className={ui.contextMenuItem}>
            <FilePlus2 size={14} /> <span>新建文件</span>
          </Menu.Item>
          <Menu.Item id="new-folder" textValue="新建文件夹" className={ui.contextMenuItem}>
            <FolderPlus size={14} /> <span>新建文件夹</span>
          </Menu.Item>
          <Menu.Item id="paste" textValue="粘贴到当前目录" isDisabled={!fileClipboard || !activePath} className={ui.contextMenuItem}>
            <ClipboardPaste size={14} />
            <span>{fileClipboard ? `粘贴 ${fileClipboard.paths.length} 项` : "粘贴到当前目录"}</span>
          </Menu.Item>
          <Menu.Item id="copy-folder-path" textValue="复制当前路径" isDisabled={!activePath} className={ui.contextMenuItem}>
            <Link size={14} /> <span>复制当前路径</span>
          </Menu.Item>
          <Menu.Item id="reveal-folder" textValue="在资源管理器中打开" isDisabled={!activePath} className={ui.contextMenuItem}>
            <FolderOpen size={14} /> <span>在资源管理器中打开</span>
          </Menu.Item>
        </>
      )}
    </ContextMenu>
  );
}