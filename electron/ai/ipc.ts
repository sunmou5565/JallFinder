import { randomUUID } from "node:crypto";
import { ipcMain, type WebContents } from "electron";
import { aiStatusOf, getConfig } from "../config/store";
import { AI_TOOL_DEFINITIONS, executeTool, guardPath, planApprovals, type ApprovalPlan, type ToolCallRequest } from "./tools";
import { DELETE_TOOL_NAME, TRASH_TOOL_NAME, WRITE_TOOL_NAME } from "./constants";
import { readImageParts, type ImagePart } from "./vision";

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /** 用户消息附带的图片（绝对路径，主进程按需读取并转成图像内容） */
  attachments?: string[];
}

const MAX_MESSAGES = 60;
const MAX_TOTAL_CHARS = 60000;
const MAX_ATTACHMENTS = 6;
const MAX_IMAGES_PER_REQUEST = 10;
const REQUEST_TIMEOUT_MS = 120000;
/** 单轮最多跑多少步工具（每步 = 一次 API 请求）；实际值来自设置，这里只是兜底 */
const DEFAULT_TOOL_STEPS = 40;
/** 单轮最多把多少张图片塞回模型（防止上下文爆掉） */
const MAX_TOOL_IMAGES = 12;
/** 单轮总时长：按步数放宽，保底 5 分钟、最多 1 小时 */
const MIN_TURN_MS = 5 * 60 * 1000;
const MAX_TURN_MS = 60 * 60 * 1000;
const TURN_MS_PER_STEP = 30 * 1000;

/** 输出速度：按整次请求耗时算（含首字等待），保留一位小数 */
function tokensPerSecondOf(tokens: number, elapsedMs: number) {
  if (!Number.isFinite(tokens) || tokens <= 0 || elapsedMs <= 0) return 0;
  return Math.round((tokens * 1000) / elapsedMs * 10) / 10;
}
const APPROVAL_TIMEOUT_MS = 180000;

/** 待用户批准的删除请求 */
const pendingApprovals = new Map<string, (allowed: boolean) => void>();

function normalizeMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("消息为空");
  if (value.length > MAX_MESSAGES) throw new Error(`对话过长（最多 ${MAX_MESSAGES} 条）`);
  const messages: ChatMessage[] = [];
  let totalChars = 0;
  for (const item of value) {
    if (typeof item !== "object" || item === null) throw new Error("消息格式无效");
    const raw = item as Record<string, unknown>;
    const role = raw.role;
    if (role !== "system" && role !== "user" && role !== "assistant") throw new Error("消息角色无效");
    if (typeof raw.content !== "string") throw new Error("消息内容无效");
    totalChars += raw.content.length;
    let attachments: string[] | undefined;
    if (raw.attachments !== undefined) {
      if (!Array.isArray(raw.attachments)) throw new Error("附件格式无效");
      const list = raw.attachments
        .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
        .map((entry) => entry.trim());
      if (list.length > MAX_ATTACHMENTS) throw new Error(`单条消息最多附带 ${MAX_ATTACHMENTS} 张图片`);
      if (list.length > 0 && role === "user") attachments = list;
    }
    messages.push({ role, content: raw.content, ...(attachments ? { attachments } : {}) });
  }
  if (totalChars > MAX_TOTAL_CHARS) throw new Error("对话内容过长，请清空后重新开始");
  return messages;
}

function buildEndpoint(baseUrl: string) {
  const trimmed = baseUrl.replace(/\/+$/, "");
  return trimmed.endsWith("/chat/completions") ? trimmed : `${trimmed}/chat/completions`;
}

/**
 * 把渲染层的消息转成 API 消息：带附件的用户消息会展开成
 * [{type:"text"}, {type:"image_url"}...] 的多模态内容。
 */
function buildSeedMessages(messages: ChatMessage[], workspaces: { name: string; path: string }[]) {
  let imageBudget = MAX_IMAGES_PER_REQUEST;
  return Promise.all(messages.map(async (message): Promise<Record<string, unknown>> => {
    if (message.role !== "user" || !message.attachments?.length) {
      return { role: message.role, content: message.content };
    }
    const notes: string[] = [];
    const targets: string[] = [];
    for (const attachment of message.attachments) {
      try {
        targets.push(guardPath(attachment, workspaces, "附件路径"));
      } catch (cause) {
        notes.push(`${attachment}：${cause instanceof Error ? cause.message : "路径无效"}`);
      }
    }
    const budgeted = targets.slice(0, Math.max(0, imageBudget));
    if (budgeted.length < targets.length) notes.push("本轮图片过多，后面的已省略");
    imageBudget -= budgeted.length;
    const batch = await readImageParts(budgeted);
    notes.push(...batch.notes);
    const base = message.content.trim();
    if (batch.parts.length === 0) {
      return { role: "user", content: `${base}\n\n（附件未能添加：${notes.join("；") || "无可用图片"}）` };
    }
    const text = [base || "请查看下面的图片。", notes.length > 0 ? `（部分附件未添加：${notes.join("；")}）` : ""]
      .filter(Boolean)
      .join("\n\n");
    return { role: "user", content: [{ type: "text", text }, ...batch.parts] };
  }));
}

/** 动态系统提示词：每次请求都带上真实的工作区与当前目录 */
function buildSystemPrompt(config: {
  workspaces: { name: string; path: string }[];
  activePath: string;
}) {
  const { workspaces, activePath } = config;
  const lines: string[] = [
    "你是 JallFinder（本地素材浏览器）的内置助手，可以直接操作本机文件。",
    "你可以调用工具查看、创建、移动、删除文件；但所有路径必须位于下面列出的已添加工作区内，工作区以外的磁盘不可访问。",
    "",
  ];

  if (workspaces.length === 0) {
    lines.push("当前没有任何工作区。请提示用户先在左侧栏点击 + 添加工作区，再继续操作。");
  } else {
    lines.push("已添加的工作区（这是唯一允许访问的范围）：");
    for (const workspace of workspaces) lines.push(`- ${workspace.name}: ${workspace.path}`);
    if (activePath) lines.push(`\n用户当前打开的目录：${activePath}`);
  }

  lines.push(
    "",
    `今天日期：${new Date().toISOString().slice(0, 10)}`,
    "",
    "规则：",
    "1. 需要了解文件时：找具体文件用 search_files，看整体结构用 directory_tree，看单层用 list_directory；不要凭猜测写出路径。",
    "2. 只能使用上面列出的真实路径；禁止猜测、编造工作区外的路径（例如根目录 C:\\ 或 D:\\）。",
    "3. 如果用户没说清楚位置，默认使用「当前打开的目录」，没有则使用第一个工作区。",
    "4. 删除文件时优先用 trash_entries（进回收站可恢复），只有用户明确要求永久删除才用 delete_entries；两者都会请求用户确认。",
    "5. 修改已有文件优先用 edit_file（精确替换），只在新建文件或需要整篇重写时用 write_file（覆盖会请求确认）。",
    "6. 用户提到标签时，先用 list_tags 看现有标签；没有就先 create_tag（颜色用名称或 #rrggbb），再用 tag_files 打上。",
    "7. 影视素材相关：查时长/分辨率/帧率/编码用 media_info；交接备份校验用 checksum；找序列帧用 find_sequences；统计素材卡体积用 disk_usage。",
    "8. 看图片用 view_image（图片会直接出现在对话里）；文档正文用 read_file——PDF、Word（.docx/.doc）、Excel（.xlsx/.xls）、PowerPoint（.pptx/.ppt）、OpenDocument、EPUB、RTF、HTML、.prproj 都能直接读出文字，PDF 还可以用 pages 参数指定页码；压缩包里有什么文件用 list_archive 查看。用户消息里附带的图片你也能直接看到，不需要再反复确认。Apple Pages / Numbers / Keynote、.msg、.psd、.ai 无法直接读取，提示用户导出或另存。",
    "9. 用简体中文回答，简洁平实；提到文件时使用完整绝对路径。",
  );

  return lines.join("\n");
}

/** 工具调用过程的可见事件（渲染层在对话里展示） */
function emitToolEvent(sender: WebContents, payload: Record<string, unknown>) {
  if (!sender.isDestroyed()) sender.send("ai:tool-event", payload);
}

/** 从参数里挑一个用于展示的目标摘要 */
function summarizeTarget(args: Record<string, unknown>): string {
  const single = args.path ?? args.source ?? args.destination;
  if (typeof single === "string" && single) return single;
  if (Array.isArray(args.paths)) return `${args.paths.length} 项`;
  return "";
}

/** 向渲染层申请破坏性操作批准；超时或窗口已销毁视为拒绝 */
function requestApproval(sender: WebContents, plan: ApprovalPlan): Promise<boolean> {
  if (sender.isDestroyed()) return Promise.resolve(false);
  const id = randomUUID();
  return new Promise<boolean>((resolve) => {
    const finish = (allowed: boolean) => {
      pendingApprovals.delete(id);
      resolve(allowed);
    };
    pendingApprovals.set(id, finish);
    sender.send("ai:approval-request", {
      id,
      paths: plan.paths,
      items: plan.items,
      actionLabel: plan.actionLabel,
    });
    setTimeout(() => {
      if (pendingApprovals.has(id)) finish(false);
    }, APPROVAL_TIMEOUT_MS);
  });
}

/** 会改动磁盘的工具：执行完通知渲染层刷新目录 */
const FILE_MUTATING_TOOLS = new Set([
  "create_entry",
  "move_entry",
  "copy_entry",
  WRITE_TOOL_NAME,
  "edit_file",
  TRASH_TOOL_NAME,
  DELETE_TOOL_NAME,
]);
/** 只改标签的工具：执行完让渲染层重载标签 */
const TAG_MUTATING_TOOLS = new Set(["create_tag", "update_tag", "delete_tag", "tag_files"]);

/** 从工具参数里收集被改动的路径（源 / 目标 / 列表都要） */
function changedPathsOf(args: Record<string, unknown>): string[] {
  const collected: string[] = [];
  for (const key of ["path", "source", "destination"] as const) {
    const value = args[key];
    if (typeof value === "string" && value) collected.push(value);
  }
  if (Array.isArray(args.paths)) {
    for (const value of args.paths) if (typeof value === "string" && value) collected.push(value);
  }
  return [...new Set(collected)];
}

function emitWorkspaceChanged(sender: WebContents, kind: "files" | "tags", paths: string[]) {
  if (paths.length === 0 || sender.isDestroyed()) return;
  sender.send("workspace:changed", { kind, paths });
}

interface ApiChoiceMessage {
  role?: string;
  content?: unknown;
  tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
}

/** 本次请求里是否含有图片内容（用于把 400 翻译成「模型不支持看图」） */
function containsImageParts(messages: unknown[]): boolean {
  return messages.some((message) => {
    const content = (message as { content?: unknown } | null)?.content;
    return Array.isArray(content) && content.some((part) => (part as { type?: unknown } | null)?.type === "image_url");
  });
}

async function callChatApi(
  ai: { apiKey: string; baseUrl: string; model: string },
  messages: unknown[],
  reasoningEffort: string | null,
  options: { useTools?: boolean } = {},
) {
  const body: Record<string, unknown> = {
    model: ai.model,
    messages,
    stream: false,
  };
  if (options.useTools !== false) {
    body.tools = AI_TOOL_DEFINITIONS;
    body.tool_choice = "auto";
  }
  if (reasoningEffort) body.reasoning_effort = reasoningEffort;

  const startedAt = Date.now();
  let response: Response;
  try {
    response = await fetch(buildEndpoint(ai.baseUrl), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ai.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const name = (cause as Error)?.name;
    if (name === "TimeoutError" || name === "AbortError") throw new Error("请求超时，请稍后重试");
    throw new Error(`无法连接到 ${ai.baseUrl}，请检查 Base URL 与网络`);
  }

  if (!response.ok) {
    let detail = "";
    try {
      const text = await response.text();
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string }; message?: string };
        detail = parsed.error?.message ?? parsed.message ?? text;
      } catch {
        detail = text;
      }
    } catch {
      // 读取失败只保留状态码
    }
    const hint = response.status === 401 ? "API Key 无效或已过期" : response.status === 404 ? "Base URL 或模型名称不正确" : "请求失败";
    // 只有服务端明确说「图片/视觉相关」时才提示换模型，其它 400 原样透出，避免误判
    if (response.status === 400 && containsImageParts(messages) && /image|vision|multimodal|image_url/i.test(detail)) {
      throw new Error(`当前模型「${ai.model}」不接受图片输入，请在「设置 → AI」换成支持视觉的模型后再试。服务端说明：${detail.slice(0, 200)}`);
    }
    throw new Error(`${hint}（HTTP ${response.status}）${detail ? `：${detail.slice(0, 300)}` : ""}`);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new Error("服务端返回的内容不是有效 JSON");
  }
  const elapsedMs = Date.now() - startedAt;
  const message = (data as { choices?: { message?: ApiChoiceMessage }[] })?.choices?.[0]?.message;
  if (!message) throw new Error("模型没有返回内容");
  const usage = (data as { usage?: { completion_tokens?: number; output_tokens?: number } }).usage;
  const completionTokens = Number(usage?.completion_tokens ?? usage?.output_tokens ?? 0);
  return { message, completionTokens: Number.isFinite(completionTokens) ? completionTokens : 0, elapsedMs };
}

export function registerAiIpc() {
  ipcMain.handle("ai:status", async () => aiStatusOf(await getConfig()));

  ipcMain.handle("ai:approval-response", (_event, idValue: unknown, allowedValue: unknown) => {
    const id = String(idValue ?? "");
    const finish = pendingApprovals.get(id);
    if (finish) finish(Boolean(allowedValue));
  });

  ipcMain.handle("ai:chat", async (event, messagesValue: unknown, levelValue: unknown) => {
    const config = await getConfig();
    const { ai } = config;
    if (!ai.baseUrl) throw new Error("尚未配置 Base URL，请在「设置 → AI」中填写");
    if (!ai.apiKey) throw new Error("尚未配置 API Key，请在「设置 → AI」中填写");
    if (!ai.model) throw new Error("尚未配置模型名称，请在「设置 → AI」中填写");

    const seed = normalizeMessages(messagesValue);
    const workspaces = config.workspaces;
    const conversation: Record<string, unknown>[] = [
      { role: "system", content: buildSystemPrompt(config) },
      ...(await buildSeedMessages(seed, workspaces)),
    ];

    // 推理档位 → reasoning_effort
    let reasoningEffort: string | null = null;
    if (ai.reasoning.enabled && typeof levelValue === "string") {
      const row = ai.reasoning.levels.find((item) => item.level === levelValue);
      if (row && row.value) reasoningEffort = row.value;
    }

    const sender = event.sender;
    const startedAt = Date.now();
    const maxToolSteps = Math.max(1, Math.min(500, Math.round(ai.maxToolSteps || DEFAULT_TOOL_STEPS)));
    const turnBudgetMs = Math.min(MAX_TURN_MS, Math.max(MIN_TURN_MS, maxToolSteps * TURN_MS_PER_STEP));
    let injectedImages = 0;

    for (let step = 0; step < maxToolSteps; step += 1) {
      const { message, completionTokens, elapsedMs } = await callChatApi(ai, conversation, reasoningEffort);
      const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];

      if (toolCalls.length === 0) {
        const content = message.content;
        if (typeof content !== "string" || content.trim() === "") throw new Error("模型没有返回内容");
        return { content, tokensPerSecond: tokensPerSecondOf(completionTokens, elapsedMs), completionTokens, elapsedMs };
      }

      // 保留 assistant 的 tool_calls 消息，后续 tool 结果以此配对
      conversation.push({
        role: "assistant",
        content: typeof message.content === "string" ? message.content : "",
        tool_calls: toolCalls,
      });

      const parsed: ToolCallRequest[] = toolCalls.map((call, index) => {
        const rawArgs = call.function?.arguments;
        let args: Record<string, unknown> = {};
        try {
          args = typeof rawArgs === "string" && rawArgs.trim() ? JSON.parse(rawArgs) as Record<string, unknown> : {};
        } catch {
          args = {};
        }
        return { id: String(call.id ?? `call_${step}_${index}`), name: String(call.function?.name ?? ""), arguments: args };
      });

      // 破坏性操作（删除 / 回收站 / 覆盖）批量合并为一次批准
      const approvalPlan = await planApprovals(parsed, workspaces);
      const approved = approvalPlan ? await requestApproval(sender, approvalPlan) : false;

      const images: { label: string; parts: ImagePart[] }[] = [];

      for (const call of parsed) {
        emitToolEvent(sender, { id: call.id, name: call.name, phase: "start", target: summarizeTarget(call.arguments) });
        const result = await executeTool(call, workspaces, {
          deleteApproved: approved,
          defaultRoot: config.activePath,
          viewImageDisabled: injectedImages >= MAX_TOOL_IMAGES,
        });
        emitToolEvent(sender, {
          id: call.id,
          name: call.name,
          phase: "end",
          target: summarizeTarget(call.arguments),
          ok: result.ok,
          error: result.error ?? "",
        });

        let payload = result.ok ? { ok: true, result: result.data } : { ok: false, error: result.error };
        let usable = result.ok && result.images && result.images.length > 0 ? result.images : [];
        // 单轮图片总量有上限：超了就只保留文字结论，避免上下文被图片塞爆
        if (usable.length > 0 && injectedImages + usable.length > MAX_TOOL_IMAGES) {
          payload = { ok: true, result: { ...(result.data as Record<string, unknown>), note: "本轮已发送的图片数量达到上限，这张图片没有作为图像发送，只能根据文件名和元数据判断" } };
          usable = [];
        }
        injectedImages += usable.length;
        conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(payload) });
        if (usable.length > 0) images.push({ label: summarizeTarget(call.arguments), parts: usable });
        // 改动了磁盘：立刻通知渲染层刷新目录 / 标签，别让用户以为 AI 没干活
        if (result.ok) {
          const changed = changedPathsOf(call.arguments);
          if (FILE_MUTATING_TOOLS.has(call.name)) emitWorkspaceChanged(sender, "files", changed);
          else if (TAG_MUTATING_TOOLS.has(call.name)) emitWorkspaceChanged(sender, "tags", changed);
        }
      }

      // 图片只能以用户消息的 image_url 部件回传（tool 消息只收文本）。
      // 必须等这一批 tool 消息全部就位后再插，否则 tool_calls 与 tool 消息不再连续，服务端会直接 400。
      if (images.length > 0) {
        conversation.push({
          role: "user",
          content: [
            { type: "text", text: `以下是刚才查看的图片：${images.map((entry) => entry.label).join("、")}` },
            ...images.flatMap((entry) => entry.parts),
          ],
        });
      }

      if (Date.now() - startedAt > turnBudgetMs) break;
    }

    // 到达步数 / 时间上限：不让模型继续调工具，改成基于已有信息收尾，而不是直接报错
    try {
      const summary = await callChatApi(ai, [
        ...conversation,
        {
          role: "user",
          content: "本轮工具调用已达上限。请不要再调用工具，直接基于已经查到的信息给出结论、已完成的部分，以及还需要我确认或继续的事项。",
        },
      ], reasoningEffort, { useTools: false });
      const content = typeof summary.message.content === "string" ? summary.message.content.trim() : "";
      if (content) {
        return {
          content,
          tokensPerSecond: tokensPerSecondOf(summary.completionTokens, summary.elapsedMs),
          completionTokens: summary.completionTokens,
          elapsedMs: summary.elapsedMs,
        };
      }
    } catch {
      // 收尾请求失败时退回下面的兜底文案
    }
    throw new Error(`工具调用次数过多（上限 ${maxToolSteps} 步），本轮先停在这里。可以让我继续，或者把任务拆成几件小事。`);
  });
}