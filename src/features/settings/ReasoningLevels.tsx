import { Button, Input, ListBox, Select, Switch } from "@heroui/react";
import { Plus, Trash2 } from "lucide-react";
import type { ReasoningLevel, ReasoningSettings } from "../../shared/types";
import { REASONING_LEVELS } from "../../shared/constants";
import { HelpHint, SyntaxToken } from "./primitives";

/** 推理等级：档位 → API 参数值映射表（AI 设置页底部） */
export function ReasoningLevels({
  reasoning,
  onChange,
}: {
  reasoning: ReasoningSettings;
  onChange: (patch: Partial<ReasoningSettings>) => void;
}) {
  const usedLevels = new Set(reasoning.levels.map((row) => row.level));
  const availableLevels = REASONING_LEVELS.filter((level) => !usedLevels.has(level));

  const addRow = () => {
    const level = availableLevels[0];
    if (!level) return;
    onChange({ levels: [...reasoning.levels, { level, value: level === "off" ? "" : level }] });
  };

  const setRowLevel = (index: number, level: ReasoningLevel) => {
    onChange({
      // 换档位时右侧参数值同步为该档标准值，之后仍可独立编辑
      levels: reasoning.levels.map((row, position) =>
        position === index ? { level, value: level === "off" ? "" : level } : row),
    });
  };

  const setRowValue = (index: number, value: string) => {
    onChange({
      levels: reasoning.levels.map((row, position) => position === index ? { ...row, value } : row),
    });
  };

  const removeRow = (index: number) => {
    onChange({ levels: reasoning.levels.filter((_, position) => position !== index) });
  };

  return (
    <div className="border-t border-[var(--sw-border)] pt-3">
      <div className="flex items-center justify-between gap-4">
        <div className="relative inline-flex items-center">
          <h2 className="m-0 text-[13px] font-medium">推理等级</h2>
          <HelpHint
            label="推理等级说明"
            text={(
              <div className="flex flex-col gap-1">
                <p className="m-0 text-[11px] font-medium">推理等级</p>
                <p className="m-0 text-[var(--sw-text-muted)]">开启后可在对话面板选择档位，选中档位对应的「API 参数值」会作为 <SyntaxToken>reasoning_effort</SyntaxToken> 发送。</p>
                <p className="m-0 text-[var(--sw-text-muted)]">参数值留空表示不发送该字段（例如 off 档）。不同服务商支持的取值不同，如 OpenAI 为 low / medium / high，可自行填写。</p>
                <p className="m-0 text-[var(--sw-text-muted)]">若服务端不支持该参数会返回 400，请对照服务商文档调整。</p>
              </div>
            )}
          />
        </div>
        <Switch
          aria-label="启用推理等级"
          isSelected={reasoning.enabled}
          onChange={(enabled) => onChange({ enabled })}
          className="shrink-0"
        >
          <Switch.Content aria-label="启用推理等级">
            <Switch.Control><Switch.Thumb /></Switch.Control>
          </Switch.Content>
        </Switch>
      </div>

      {reasoning.enabled && (
        <div className="mt-3 flex flex-col gap-1.5">
          <div className="grid grid-cols-[96px_minmax(0,1fr)_28px] items-center gap-2 px-0.5 text-[10px] text-[var(--sw-text-muted)]">
            <span>档位</span>
            <span>API 参数值</span>
            <span />
          </div>
          {reasoning.levels.map((row, index) => (
            <div key={index} className="grid grid-cols-[96px_minmax(0,1fr)_28px] items-center gap-2">
              <Select
                aria-label={`档位 ${index + 1}`}
                selectedKey={row.level}
                onSelectionChange={(key) => {
                  if (key !== null) setRowLevel(index, String(key) as ReasoningLevel);
                }}
                className="w-full"
              >
                <Select.Trigger className="!h-8 !min-h-8 !rounded-md !border !border-[var(--sw-border)] !bg-[var(--sw-surface-strong)] !px-2 !py-0 !text-[11px]">
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {[row.level, ...availableLevels].map((level) => (
                      <ListBox.Item key={level} id={level} textValue={level} className="text-[11px]">
                        {level}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
              <Input
                aria-label={`档位 ${row.level} 的 API 参数值`}
                fullWidth
                value={row.value}
                onChange={(event) => setRowValue(index, event.target.value)}
                variant="secondary"
                placeholder={row.level === "off" ? "关闭思考（留空不发送）" : row.level}
                className="!h-8 !rounded-md !px-2.5 !py-0 !text-[12px]"
              />
              <Button
                isIconOnly
                size="sm"
                variant="ghost"
                aria-label={`删除档位 ${row.level}`}
                className="!size-7 !min-w-7 rounded-md text-[var(--sw-text-muted)] hover:bg-[var(--sw-surface-strong)] hover:text-[var(--jf-danger)]"
                onPress={() => removeRow(index)}
              >
                <Trash2 size={13} />
              </Button>
            </div>
          ))}
          <Button
            size="sm"
            variant="ghost"
            className="mt-0.5 h-7 w-fit rounded-md px-2 text-[11px] text-[var(--sw-text-muted)] hover:bg-[var(--sw-surface-strong)] hover:text-[var(--sw-text)]"
            isDisabled={availableLevels.length === 0}
            onPress={addRow}
          >
            <Plus size={12} /> 添加档位
          </Button>
        </div>
      )}
    </div>
  );
}