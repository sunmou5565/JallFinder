import type { ReactNode } from "react";
import { Button, Tooltip } from "@heroui/react";
import { CircleHelp } from "lucide-react";

/** 语法帮助中的等宽记号（纯展示，非交互控件） */
export function SyntaxToken({ children }: { children: ReactNode }) {
  return <code className="font-mono text-[var(--sw-accent)]">{children}</code>;
}

/** 标题旁的「?」：说明只在悬浮时出现，页面上不常驻解释性文案 */
export function HelpHint({ label, text }: { label: string; text: ReactNode }) {
  return (
    <Tooltip delay={200} closeDelay={100}>
      <Tooltip.Trigger aria-label={label} className="absolute left-full top-1/2 ml-1.5 -translate-y-1/2">
        <Button
          isIconOnly
          size="sm"
          variant="ghost"
          aria-label={label}
          className="!size-5 !min-w-5 rounded-full text-[var(--sw-text-muted)] hover:bg-[var(--sw-surface-strong)] hover:text-[var(--sw-text)]"
        >
          <CircleHelp size={13} />
        </Button>
      </Tooltip.Trigger>
      <Tooltip.Content
        placement="right"
        offset={8}
        className="max-w-[300px] break-normal rounded-lg border border-[var(--sw-border)] bg-[var(--sw-overlay)] px-3 py-2 text-[10px] leading-4 text-[var(--sw-text)] shadow-[0_8px_24px_rgba(0,0,0,0.35)]"
      >
        {text}
      </Tooltip.Content>
    </Tooltip>
  );
}

/** 带可选帮助的设置项标题 */
export function FieldLabel({ title, hint }: { title: string; hint?: ReactNode }) {
  if (!hint) return <h2 className="m-0 text-[13px] font-medium">{title}</h2>;
  return (
    <div className="relative inline-flex items-center">
      <h2 className="m-0 text-[13px] font-medium">{title}</h2>
      <HelpHint label={`${title}说明`} text={hint} />
    </div>
  );
}

/** 设置项行：左标题（可带帮助）+ 右控件 */
export function SettingRow({
  title,
  hint,
  extra,
  children,
}: {
  title: string;
  hint?: ReactNode;
  extra?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="relative inline-flex min-w-0 items-center">
        <FieldLabel title={title} hint={hint} />
        {extra}
      </div>
      {children}
    </div>
  );
}