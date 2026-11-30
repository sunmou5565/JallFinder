// AI 对话链路回归测试：node test/aiChat.test.cjs
// 用本地假服务替代真实模型，检查图片附件、view_image 结果回传、文档读取与错误映射。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const Module = require("node:module");

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "jf-chat-"));
const WORKSPACE = path.join(ROOT, "素材");
fs.mkdirSync(WORKSPACE, { recursive: true });

const PNG_PATH = path.join(WORKSPACE, "海报.png");
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
fs.writeFileSync(PNG_PATH, PNG_BYTES);

const RTF_PATH = path.join(WORKSPACE, "通告.rtf");
/** 非 ASCII 字符按 RTF 规范写成 \uN? 转义 */
function rtfEscaped(value) {
  return [...value].map((char) => {
    const code = char.codePointAt(0);
    if (code < 128) return char;
    return `\\u${code > 32767 ? code - 65536 : code}?`;
  }).join("");
}
fs.writeFileSync(
  RTF_PATH,
  `{\\rtf1\\ansi{\\*\\generator Test;}${rtfEscaped("场次通知")}\\par ${rtfEscaped("明天九点开机")}}`,
);
fs.writeFileSync(path.join(WORKSPACE, "笔记.md"), "# 笔记\n内容");

// ---- Electron 桩 ----
const handlers = new Map();
const toolEvents = [];
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === "electron") return "electron-stub";
  return originalResolve.call(this, request, parent, ...rest);
};
require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: { getAppPath: () => ROOT, getPath: () => ROOT, isPackaged: false, on: () => {} },
    ipcMain: { handle: (channel, fn) => { handlers.set(channel, fn); } },
    BrowserWindow: { getAllWindows: () => [] },
    shell: { trashItem: async () => {} },
  },
};

let failures = 0;
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ok   ${label}`);
    return;
  }
  failures += 1;
  console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
}

function toolCall(id, name, args) {
  return { id, type: "function", function: { name, arguments: JSON.stringify(args) } };
}

function startServer() {
  const state = { requests: [], mode: "tools" };
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      let parsed = {};
      try {
        parsed = JSON.parse(body || "{}");
      } catch {
        parsed = {};
      }
      state.requests.push(parsed);
      const send = (status, payload) => {
        // 只给「正常回答」补 usage，模拟真实服务端返回的 token 统计
        const body = payload?.choices && !payload.usage
          ? { ...payload, usage: { prompt_tokens: 100, completion_tokens: 240 } }
          : payload;
        response.writeHead(status, { "Content-Type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (state.mode === "vision-error") {
        send(400, { error: { message: "image input is not supported by this model" } });
        return;
      }
      if (state.mode === "generic-error") {
        send(400, { error: { message: "invalid request payload" } });
        return;
      }
      if (state.mode === "mutate") {
        state.mutateStep = (state.mutateStep ?? 0) + 1;
        if (state.mutateStep === 1) {
          send(200, {
            choices: [{
              message: {
                role: "assistant",
                content: "",
                tool_calls: [toolCall("make_1", "create_entry", { path: path.join(WORKSPACE, "新建文件.txt"), kind: "file", content: "hi" })],
              },
            }],
          });
          return;
        }
        send(200, { choices: [{ message: { role: "assistant", content: "建好了" } }] });
        return;
      }
      if (state.mode === "loop") {
        state.loopStep = (state.loopStep ?? 0) + 1;
        if (!parsed.tools) {
          send(200, { choices: [{ message: { role: "assistant", content: "已到上限，先汇总到这里" } }] });
          return;
        }
        send(200, {
          choices: [{
            message: {
              role: "assistant",
              content: "",
              tool_calls: [toolCall(`loop_${state.loopStep}`, "list_directory", { path: WORKSPACE })],
            },
          }],
        });
        return;
      }
      if (state.mode === "images") {
        state.imageStep = (state.imageStep ?? 0) + 1;
        if (state.imageStep <= 13) {
          send(200, {
            choices: [{
              message: {
                role: "assistant",
                content: "",
                tool_calls: [toolCall(`img_${state.imageStep}`, "view_image", { path: PNG_PATH })],
              },
            }],
          });
          return;
        }
        send(200, { choices: [{ message: { role: "assistant", content: "够了" } }] });
        return;
      }
      if (state.mode === "batch") {
        state.batchStep = (state.batchStep ?? 0) + 1;
        if (state.batchStep === 1) {
          send(200, {
            choices: [{
              message: {
                role: "assistant",
                content: "",
                tool_calls: [toolCall("call_v1", "view_image", { path: PNG_PATH }), toolCall("call_v2", "view_image", { path: PNG_PATH })],
              },
            }],
          });
          return;
        }
        send(200, { choices: [{ message: { role: "assistant", content: "两张都看了" } }] });
        return;
      }
      const step = state.requests.length;
      if (step === 1) {
        send(200, { choices: [{ message: { role: "assistant", content: "", tool_calls: [toolCall("call_1", "view_image", { path: PNG_PATH })] } }] });
        return;
      }
      if (step === 2) {
        send(200, { choices: [{ message: { role: "assistant", content: "", tool_calls: [toolCall("call_2", "read_file", { path: RTF_PATH })] } }] });
        return;
      }
      send(200, { choices: [{ message: { role: "assistant", content: "看完了" } }] });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, state, port: server.address().port }));
  });
}

function writeConfig(baseUrl) {
  const configDir = path.join(ROOT, "config");
  fs.mkdirSync(configDir, { recursive: true });
  const quoted = `'${WORKSPACE}'`;
  const yaml = `workspaces:
  - name: 素材
    path: ${quoted}
activePath: ${quoted}
settings:
  searchMode: wildcard
  mode: dark
  accent: default
  windowOpacity: 1
ai:
  apiKey: test-key
  baseUrl: ${baseUrl}
  model: mock-vision
  maxToolSteps: 20
  reasoning:
    enabled: true
    levels:
      - level: low
        value: low
    selectedLevel: low
tags:
  definitions: []
  assignments: {}
layout:
  outer:
    sidebar: 22
    content: 78
  preview:
    files: 70
    preview: 30
`;
  fs.writeFileSync(path.join(configDir, "jallfinder.yaml"), yaml, "utf8");
}

function imageUrlOf(message) {
  const parts = Array.isArray(message?.content) ? message.content : [];
  return parts.find((part) => part?.type === "image_url")?.image_url?.url ?? "";
}

async function main() {
  const { server, state, port } = await startServer();
  writeConfig(`http://127.0.0.1:${port}/v1`);

  const { registerAiIpc } = require("../dist-electron/ai/ipc.js");
  registerAiIpc();
  const chat = handlers.get("ai:chat");
  check("ai:chat registered", typeof chat === "function");
  check("ai:status registered", handlers.has("ai:status"));

  const sender = { isDestroyed: () => false, send: (channel, payload) => toolEvents.push({ channel, payload }) };

  console.log("对话 + 图片 + 文档");
  const answer = await chat({ sender }, [{ role: "user", content: "看看这张海报", attachments: [PNG_PATH] }], "low");
  check("final answer", answer.content === "看完了", answer.content);
  check("return shape carries usage", answer.completionTokens === 240 && answer.elapsedMs > 0, JSON.stringify(answer));
  check("tokens per second computed", answer.tokensPerSecond > 0 && Number.isFinite(answer.tokensPerSecond), String(answer.tokensPerSecond));

  const first = state.requests[0];
  check("tools include view_image", first.tools.some((tool) => tool.function.name === "view_image"));
  check("system prompt mentions view_image", String(first.messages[0].content).includes("view_image"));
  check("reasoning effort passed", first.reasoning_effort === "low", String(first.reasoning_effort));

  const userMessage = first.messages.find((message) => message.role === "user");
  const dataUrl = imageUrlOf(userMessage);
  check("attachment becomes image part", dataUrl.startsWith("data:image/png;base64,"), dataUrl.slice(0, 40));
  check("attachment keeps prompt text", Array.isArray(userMessage.content) && userMessage.content[0].text.includes("看看这张海报"));
  const roundTrip = Buffer.from(dataUrl.split(",")[1] ?? "", "base64");
  check("image bytes intact", roundTrip.equals(PNG_BYTES), `${roundTrip.length}`);

  const second = state.requests[1];
  const toolMessage = second.messages.find((message) => message.role === "tool" && message.tool_call_id === "call_1");
  check("view_image tool result", Boolean(toolMessage) && toolMessage.content.includes("\"ok\":true"), toolMessage?.content);

  const third = state.requests[2];
  const toolIndex = third.messages.findIndex((message) => message.role === "tool" && message.tool_call_id === "call_1");
  const injected = third.messages[toolIndex + 1];
  check(
    "image injected after tool result",
    toolIndex >= 0 && injected?.role === "user" && imageUrlOf(injected).startsWith("data:image/png;base64,"),
    `${toolIndex}/${injected?.role ?? "none"}`,
  );

  const documentTool = third.messages.find((message) => message.role === "tool" && message.tool_call_id === "call_2");
  check("read_file extracts rtf text", Boolean(documentTool) && documentTool.content.includes("场次通知"), documentTool?.content?.slice(0, 200));

  check("tool events streamed", toolEvents.some((event) => event.payload.name === "view_image" && event.payload.phase === "end"));

  console.log("附件边界");
  const outside = path.join(os.tmpdir(), "jf-chat-outside.png");
  const fallback = await chat({ sender }, [{ role: "user", content: "看这张", attachments: [outside] }], undefined);
  check("outside attachment degrades to text", fallback.content === "看完了");
  const fallbackUser = state.requests[3].messages.find((message) => message.role === "user");
  check("outside attachment noted", typeof fallbackUser.content === "string" && fallbackUser.content.includes("附件未能添加"), JSON.stringify(fallbackUser.content));

  let tooManyError = "";
  try {
    await chat({ sender }, [{ role: "user", content: "x", attachments: new Array(7).fill(PNG_PATH) }], undefined);
  } catch (cause) {
    tooManyError = cause.message;
  }
  check("attachment limit enforced", tooManyError.includes("最多"), tooManyError);

  let imageReadError = "";
  try {
    await chat({ sender }, [{ role: "user", content: "读这个 png", attachments: [] }], undefined);
  } catch (cause) {
    imageReadError = cause.message;
  }
  check("chat still works without attachments", imageReadError === "" , imageReadError);

  console.log("模型不支持图片时的提示");
  state.mode = "vision-error";
  const before = state.requests.length;
  let visionError = "";
  try {
    await chat({ sender }, [{ role: "user", content: "看图", attachments: [PNG_PATH] }], undefined);
  } catch (cause) {
    visionError = cause.message;
  }
  check("vision rejection mapped", state.requests.length > before && visionError.includes("不接受图片") && visionError.includes("mock-vision"), visionError);

  state.mode = "generic-error";
  let plainError = "";
  try {
    await chat({ sender }, [{ role: "user", content: "普通请求" }], undefined);
  } catch (cause) {
    plainError = cause.message;
  }
  check("plain 400 stays generic", plainError.includes("HTTP 400") && !plainError.includes("不接受图片"), plainError);

  console.log("一批多个工具调用时的消息顺序");
  state.mode = "batch";
  const batchStart = state.requests.length;
  const batchAnswer = await chat({ sender }, [{ role: "user", content: "看看这两张" }], undefined);
  check("batch answer", batchAnswer.content === "两张都看了", batchAnswer.content);

  const batchMessages = state.requests[batchStart + 1].messages;
  const assistantIndex = batchMessages.findIndex((message) => Array.isArray(message.tool_calls) && message.tool_calls.length === 2);
  const after = batchMessages.slice(assistantIndex + 1, assistantIndex + 5);
  check("all tool messages stay contiguous", after[0]?.role === "tool" && after[1]?.role === "tool", after.map((m) => m.role).join(","));
  check(
    "image message follows the whole batch",
    after[2]?.role === "user" && (after[2].content ?? []).filter((part) => part?.type === "image_url").length === 2,
    JSON.stringify(after[2]?.content?.length),
  );

  console.log("工具步数上限与图片预算");
  console.log("磁盘改动广播");
  state.mode = "mutate";
  const eventsBefore = toolEvents.length;
  const mutateAnswer = await chat({ sender }, [{ role: "user", content: "建一个文件" }], undefined);
  check("mutate answer", mutateAnswer.content === "建好了", mutateAnswer.content);
  check("file created on disk", fs.existsSync(path.join(WORKSPACE, "新建文件.txt")));
  const changedEvents = toolEvents.slice(eventsBefore).filter((event) => event.channel === "workspace:changed");
  check(
    "workspace change broadcast",
    changedEvents.some((event) => event.payload.kind === "files" && event.payload.paths.some((item) => item.endsWith("新建文件.txt"))),
    JSON.stringify(changedEvents),
  );

  state.mode = "loop";
  const loopStart = state.requests.length;
  const loopAnswer = await chat({ sender }, [{ role: "user", content: "把整个素材库整理一遍" }], undefined);
  check("limit returns a summary instead of an error", loopAnswer.content === "已到上限，先汇总到这里", loopAnswer.content);
  const loopRequests = state.requests.slice(loopStart);
  check("tool steps follow configured limit (20)", loopRequests.length === 21, String(loopRequests.length));
  const summaryBody = loopRequests[loopRequests.length - 1];
  check("summary request sends no tools", summaryBody.tools === undefined && summaryBody.tool_choice === undefined, JSON.stringify(Object.keys(summaryBody)));
  check("summary prompt explains the limit", String(summaryBody.messages[summaryBody.messages.length - 1].content).includes("上限"));

  state.mode = "images";
  const imgStart = state.requests.length;
  const imgAnswer = await chat({ sender }, [{ role: "user", content: "看看这些图" }], undefined);
  check("image run finishes", imgAnswer.content === "够了", imgAnswer.content);
  const imgRequest = state.requests[state.requests.length - 1];
  const imageParts = imgRequest.messages
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .filter((part) => part?.type === "image_url").length;
  check("image budget caps at 12", imageParts === 12, String(imageParts));
  check(
    "over-budget image is downgraded to text",
    imgRequest.messages.some((message) => message.role === "tool" && String(message.content).includes("达到上限")),
  );
  check("image run used 14 requests", state.requests.length - imgStart === 14, String(state.requests.length - imgStart));

  server.close();
  fs.rmSync(ROOT, { recursive: true, force: true });

  if (failures > 0) {
    console.error(`\n${failures} 项失败`);
    process.exit(1);
  }
  console.log("\n全部通过");
}

main().catch((cause) => {
  console.error(cause);
  process.exit(1);
});