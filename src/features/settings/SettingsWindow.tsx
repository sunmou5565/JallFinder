import { useEffect, useState, type ReactNode } from "react";
import { Button, Input, Slider, ToggleButton, ToggleButtonGroup } from "@heroui/react";
import { Bot, Eye, EyeOff, Monitor, Search, X } from "lucide-react";
import type { AiSettings, AppSettings, SearchMode } from "../../shared/types";
import { DEFAULT_AI_SETTINGS, DEFAULT_SETTINGS, MAX_TOOL_STEPS, MIN_TOOL_STEPS, MIN_WINDOW_OPACITY } from "../../shared/constants";
import { ACCENT_OPTIONS, applyThemeToDocument, MODE_OPTIONS, resolveAppearance } from "../../shared/theme";
import { FieldLabel, HelpHint, SettingRow } from "./primitives";
import { ReasoningLevels } from "./ReasoningLevels";
import { SearchSyntaxHelp } from "./SearchSyntaxHelp";

const searchModeOptions = [
  { id: "wildcard", label: "通配符" },
  { id: "regex", label: "正则" },
  { id: "advanced", label: "高级" },
] as const;

const searchModeDescriptions: Record<SearchMode, string> = {
  wildcard: "使用 * 和 ? 通配符匹配文件名",
  regex: "使用正则表达式匹配文件名",
  advanced: "按字段与逻辑表达式过滤，如 type=='png' && size>1MB",
};

type Category = "appearance" | "search" | "ai";

const categories: { id: Category; label: string; icon: ReactNode }[] = [
  { id: "appearance", label: "界面", icon: <Monitor size={14} /> },
  { id: "search", label: "搜索", icon: <Search size={14} /> },
  { id: "ai", label: "AI", icon: <Bot size={14} /> },
];

const optionButtonClass = (selected: boolean) => selected
  ? "flex h-8 items-center gap-2 rounded-md border border-[var(--sw-accent)] bg-[var(--sw-surface-strong)] px-2 text-left text-[11px] font-medium text-[var(--sw-text)]"
  : "flex h-8 items-center gap-2 rounded-md border border-[var(--sw-border)] bg-[var(--sw-surface-strong)] px-2 text-left text-[11px] text-[var(--sw-text-muted)] transition-colors hover:text-[var(--sw-text)]";

/** 独立设置窗口：左侧分类导航 + 右侧分区内容，扁平表面、无渐变无模糊。 */
export function SettingsWindow() {
  const [settings, setSettings] = useState<AppSettings>({ ...DEFAULT_SETTINGS });
  const [ai, setAi] = useState<AiSettings>(() => structuredClone(DEFAULT_AI_SETTINGS));
  // 工具调用上限用文本态保存，允许中途清空重输，失焦时再夹到合法区间
  const [toolStepsText, setToolStepsText] = useState(String(DEFAULT_AI_SETTINGS.maxToolSteps));
  const [category, setCategory] = useState<Category>("appearance");
  const [showApiKey, setShowApiKey] = useState(false);
  const [systemPrefersDark, setSystemPrefersDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );
  // AI 配置保存基线：仅「AI」分类需要手动保存，其余设置即时生效
  const [aiBaseline, setAiBaseline] = useState<AiSettings | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");

  // 从主进程 YAML 配置读取当前设置
  useEffect(() => {
    let cancelled = false;
    void window.settingsApi.getConfig().then((config) => {
      if (cancelled) return;
      setSettings(config.settings);
      setAi(config.ai);
      setToolStepsText(String(config.ai.maxToolSteps ?? DEFAULT_AI_SETTINGS.maxToolSteps));
      setAiBaseline(structuredClone(config.ai));
    }).catch(() => {
      // 读取失败保持默认值
    });
    return () => { cancelled = true; };
  }, []);

  const appearance = resolveAppearance(settings.mode, settings.accent, systemPrefersDark);

  useEffect(() => {
    applyThemeToDocument(appearance);
  }, [appearance.mode, appearance.accent]);

  // 界面 / 搜索类设置即时生效并自动落盘（只有 AI 配置需要手动保存）
  const applySettings = (next: AppSettings) => {
    setSettings(next);
    window.settingsApi.notifyChanged(next);
  };

  const aiDirty = aiBaseline !== null && JSON.stringify(ai) !== JSON.stringify(aiBaseline);

  const saveAi = async () => {
    setIsSaving(true);
    setSaveMessage("");
    try {
      const stored = await window.settingsApi.updateConfig({ ai });
      setAi(stored.ai);
      setAiBaseline(structuredClone(stored.ai));
      setSaveMessage("已保存");
    } catch {
      setSaveMessage("保存失败，请重试");
    } finally {
      setIsSaving(false);
    }
  };

  const resetAi = () => {
    if (!aiBaseline) return;
    setAi(structuredClone(aiBaseline));
    setToolStepsText(String(aiBaseline.maxToolSteps));
    setSaveMessage("");
  };

  const updateReasoning = (patch: Partial<AiSettings["reasoning"]>) => {
    setAi((current) => ({ ...current, reasoning: { ...current.reasoning, ...patch } }));
  };

  return (
    <div className="jf-settings-window flex h-full w-full flex-col overflow-hidden bg-[var(--sw-bg)] text-[var(--sw-text)]">
      <header className="app-drag-region flex h-10 shrink-0 items-center justify-between border-b border-[var(--sw-border)] pr-1.5 pl-3.5 select-none">
        <span className="text-[12px] font-medium text-[var(--sw-text-muted)]">设置</span>
        <Button
          isIconOnly
          aria-label="关闭设置"
          size="sm"
          variant="ghost"
          className="no-drag-region size-7 min-w-7 rounded-md text-[var(--sw-text-muted)] hover:bg-[var(--sw-surface-strong)] hover:text-[var(--sw-text)]"
          onPress={() => void window.settingsApi.close()}
        >
          <X size={15} />
        </Button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* 左侧分类导航 */}
        <nav aria-label="设置分类" className="flex w-[96px] shrink-0 flex-col gap-0.5 border-r border-[var(--sw-border)] px-2 py-3">
          {categories.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setCategory(item.id)}
              aria-current={category === item.id ? "page" : undefined}
              className={
                category === item.id
                  ? "flex h-8 items-center gap-2 rounded-md bg-[var(--sw-surface-strong)] px-2 text-left text-[12px] font-medium text-[var(--sw-text)]"
                  : "flex h-8 items-center gap-2 rounded-md px-2 text-left text-[12px] text-[var(--sw-text-muted)] transition-colors hover:bg-[var(--sw-surface-strong)] hover:text-[var(--sw-text)]"
              }
            >
              <span className={category === item.id ? "shrink-0 text-[var(--sw-text)] opacity-80" : "shrink-0 text-[var(--sw-text-muted)] opacity-70"}>{item.icon}</span>
              <span className="truncate">{item.label}</span>
            </button>
          ))}
        </nav>

        <main className="min-h-0 flex-1 overflow-auto px-5">
          {category === "appearance" && (
            <>
              <section className="border-b border-[var(--sw-border)] py-4">
                <div className="relative inline-flex items-center">
                  <h2 className="m-0 text-[13px] font-medium">明暗模式</h2>
                  <HelpHint label="明暗模式说明" text="跟随系统时随桌面深浅切换" />
                </div>
                <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                  {MODE_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={settings.mode === option.id}
                      onClick={() => applySettings({ ...settings, mode: option.id })}
                      className={optionButtonClass(settings.mode === option.id)}
                    >
                      <span aria-hidden className="size-3.5 shrink-0 rounded-full border border-[var(--sw-border)]" style={{ background: option.swatch }} />
                      <span className="truncate">{option.label}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="border-b border-[var(--sw-border)] py-4">
                <div className="relative inline-flex items-center">
                  <h2 className="m-0 text-[13px] font-medium">颜色主题</h2>
                  <HelpHint label="颜色主题说明" text="按当前明暗模式取对应的一套强调色" />
                </div>
                <div className="mt-2.5 grid grid-cols-3 gap-1.5">
                  {ACCENT_OPTIONS.map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={settings.accent === option.id}
                      onClick={() => applySettings({ ...settings, accent: option.id })}
                      className={optionButtonClass(settings.accent === option.id)}
                    >
                      <span
                        aria-hidden
                        className="size-3.5 shrink-0 rounded-full border border-[var(--sw-border)]"
                        style={{ background: appearance.mode === "dark" ? option.swatchDark : option.swatchLight }}
                      />
                      <span className="truncate">{option.label}</span>
                    </button>
                  ))}
                </div>
              </section>

              <section className="py-4">
                <SettingRow title="窗体透明度" hint="窗口整体不透明度，50%–100%">
                  <div className="flex w-[196px] shrink-0 items-center gap-2.5">
                    <Slider
                      aria-label="窗体透明度"
                      minValue={Math.round(MIN_WINDOW_OPACITY * 100)}
                      maxValue={100}
                      step={1}
                      value={Math.round(settings.windowOpacity * 100)}
                      onChange={(value) => {
                        const next = typeof value === "number" ? value : [...value][0];
                        if (typeof next === "number") applySettings({ ...settings, windowOpacity: next / 100 });
                      }}
                      className="min-w-0 flex-1"
                    >
                      <Slider.Track>
                        <Slider.Fill />
                        <Slider.Thumb />
                      </Slider.Track>
                    </Slider>
                    <span className="w-9 shrink-0 text-right text-[11px] tabular-nums text-[var(--sw-text-muted)]">
                      {Math.round(settings.windowOpacity * 100)}%
                    </span>
                  </div>
                </SettingRow>
              </section>
            </>
          )}

          {category === "search" && (
            <section className="py-4">
              <SettingRow
                title="搜索模式"
                hint={settings.searchMode === "advanced" ? undefined : searchModeDescriptions[settings.searchMode]}
                extra={settings.searchMode === "advanced" ? <SearchSyntaxHelp /> : undefined}
              >
                <ToggleButtonGroup
                  aria-label="搜索模式"
                  selectionMode="single"
                  selectedKeys={new Set([settings.searchMode])}
                  onSelectionChange={(keys) => {
                    const next = [...keys][0];
                    if (next === "wildcard" || next === "regex" || next === "advanced") {
                      applySettings({ ...settings, searchMode: next });
                    }
                  }}
                  size="sm"
                  className="shrink-0 gap-0.5 rounded-lg border border-[var(--sw-border)] bg-[var(--sw-surface-strong)] p-0.5"
                >
                  {searchModeOptions.map((option) => (
                    <ToggleButton
                      key={option.id}
                      id={option.id}
                      className="h-7 rounded-md px-2.5 text-[11px] font-medium text-[var(--sw-text-muted)] transition-colors hover:text-[var(--sw-text)] data-[selected=true]:bg-[var(--sw-surface)] data-[selected=true]:text-[var(--sw-text)] data-[selected=true]:shadow-[0_1px_2px_rgba(0,0,0,0.22)]"
                    >
                      {option.label}
                    </ToggleButton>
                  ))}
                </ToggleButtonGroup>
              </SettingRow>
            </section>
          )}

          {category === "ai" && (
            <section className="flex flex-col gap-4 py-4">
              <div>
                <FieldLabel title="API Key" hint="保存在本机 config/jallfinder.yaml" />
                <div className="mt-2 flex items-center gap-1.5">
                  <Input
                    aria-label="API Key"
                    fullWidth
                    type={showApiKey ? "text" : "password"}
                    value={ai.apiKey}
                    onChange={(event) => setAi({ ...ai, apiKey: event.target.value })}
                    variant="secondary"
                    placeholder="sk-..."
                    className="!text-[12px]"
                  />
                  <Button
                    isIconOnly
                    size="sm"
                    variant="ghost"
                    aria-label={showApiKey ? "隐藏 API Key" : "显示 API Key"}
                    className="!size-8 !min-w-8 shrink-0 rounded-md text-[var(--sw-text-muted)] hover:bg-[var(--sw-surface-strong)] hover:text-[var(--sw-text)]"
                    onPress={() => setShowApiKey((value) => !value)}
                  >
                    {showApiKey ? <EyeOff size={14} /> : <Eye size={14} />}
                  </Button>
                </div>
              </div>

              <div>
                <FieldLabel title="Base URL" hint="OpenAI 兼容接口，自动补全 /chat/completions" />
                <Input
                  aria-label="Base URL"
                  fullWidth
                  value={ai.baseUrl}
                  onChange={(event) => setAi({ ...ai, baseUrl: event.target.value })}
                  variant="secondary"
                  placeholder="https://api.openai.com/v1"
                  className="mt-2 !text-[12px]"
                />
              </div>

              <div>
                <FieldLabel title="模型名称" hint="model 字段，例如 deepseek-chat；要让 AI 看图需换成支持视觉的模型（如 gpt-4o、qwen-vl-max）" />
                <Input
                  aria-label="模型名称"
                  fullWidth
                  value={ai.model}
                  onChange={(event) => setAi({ ...ai, model: event.target.value })}
                  variant="secondary"
                  placeholder="gpt-4o-mini"
                  className="mt-2 !text-[12px]"
                />
              </div>

              <div>
                <FieldLabel title="工具调用上限" hint={`单轮对话最多调用多少次工具，${MIN_TOOL_STEPS}–${MAX_TOOL_STEPS} 步。每步 = 一次模型请求，模型并行调用多个工具算一步；到上限后会停止执行工具并给出阶段结论`} />
                <Input
                  aria-label="工具调用上限"
                  fullWidth
                  inputMode="numeric"
                  value={toolStepsText}
                  onChange={(event) => {
                    const raw = event.target.value.replace(/[^\d]/g, "").slice(0, 3);
                    setToolStepsText(raw);
                    const value = Number(raw);
                    if (raw !== "" && Number.isFinite(value)) {
                      setAi({ ...ai, maxToolSteps: Math.min(MAX_TOOL_STEPS, Math.max(MIN_TOOL_STEPS, value)) });
                    }
                  }}
                  onBlur={() => {
                    const value = Number(toolStepsText);
                    const normalized = toolStepsText !== "" && Number.isFinite(value)
                      ? Math.min(MAX_TOOL_STEPS, Math.max(MIN_TOOL_STEPS, Math.round(value)))
                      : DEFAULT_AI_SETTINGS.maxToolSteps;
                    setToolStepsText(String(normalized));
                    setAi({ ...ai, maxToolSteps: normalized });
                  }}
                  variant="secondary"
                  placeholder={String(DEFAULT_AI_SETTINGS.maxToolSteps)}
                  className="mt-2 !text-[12px]"
                />
              </div>

              <ReasoningLevels reasoning={ai.reasoning} onChange={updateReasoning} />
            </section>
          )}
        </main>
      </div>

      <footer className="flex h-11 shrink-0 items-center justify-between gap-3 border-t border-[var(--sw-border)] px-5">
        {category === "ai" ? (
          <>
            <span className={aiDirty ? "text-[11px] text-[var(--sw-text)]" : "text-[11px] text-[var(--sw-text-muted)]"}>
              {saveMessage || (aiDirty ? "有未保存的更改" : "所有更改已保存")}
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 rounded-md px-2.5 text-[11px] text-[var(--sw-text-muted)] hover:bg-[var(--sw-surface-strong)] hover:text-[var(--sw-text)]"
                isDisabled={!aiDirty || isSaving}
                onPress={resetAi}
              >
                还原
              </Button>
              <Button
                size="sm"
                variant="primary"
                className="h-7 rounded-md px-3 text-[11px]"
                isDisabled={!aiDirty}
                isPending={isSaving}
                onPress={() => void saveAi()}
              >
                保存
              </Button>
            </div>
          </>
        ) : (
          <span className="text-[11px] text-[var(--sw-text-muted)]">更改会自动保存并立即生效</span>
        )}
      </footer>
    </div>
  );
}