import { Button } from "@heroui/react";
import { Settings2 } from "lucide-react";
import { ui } from "../../app/ui";

export function SettingsPanel({ onOpen }: { onOpen: () => void }) {
  return (
    <Button
      isIconOnly
      size="sm"
      variant="ghost"
      className={ui.toolbarButton}
      aria-label="打开设置"
      onPress={onOpen}
    >
      <Settings2 size={15} />
    </Button>
  );
}
