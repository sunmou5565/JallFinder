// AI 工具回归测试：node test/aiTools.test.cjs
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

// aiTools 依赖 electron 的 config store（取工作区/当前目录）。测试环境用桩替代，避免启动 Electron。
const Module = require("node:module");
const originalResolve = Module._resolveFilename;
const WORKSPACE_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "jf-ai-"));
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === "electron") return "electron-stub";
  return originalResolve.call(this, request, parent, ...rest);
};
require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: { getAppPath: () => WORKSPACE_ROOT, getPath: () => WORKSPACE_ROOT },
    ipcMain: { handle: () => {} },
    // 回收站由测试桩模拟：直接删除并记录
    shell: {
      trashItem: async (target) => {
        const fs2 = require("node:fs");
        fs2.rmSync(target, { recursive: true, force: true });
      },
    },
  },
};

const { executeTool, guardPath, planApprovals } = require("../dist-electron/ai/tools.js");
const { TRASH_TOOL_NAME } = require("../dist-electron/ai/constants.js");

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) passed += 1;
  else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "jf-ai-"));
const outside = fs.mkdtempSync(path.join(os.tmpdir(), "jf-outside-"));
const workspaces = [{ name: "tmp", path: root }];

const call = (name, args) => ({ id: "t", name, arguments: args });

(async () => {
  // 路径守卫
  try {
    guardPath(path.join(outside, "x.txt"), workspaces);
    check("guard rejects outside path", false);
  } catch { check("guard rejects outside path", true); }
  check("guard accepts inside path", guardPath(path.join(root, "a.txt"), workspaces) === path.resolve(root, "a.txt"));

  // 审批清单：目录要带上「有几个子项」，空目录要能标出来
  fs.mkdirSync(path.join(root, "empty-dir"));
  fs.mkdirSync(path.join(root, "full-dir"));
  fs.writeFileSync(path.join(root, "full-dir", "a.txt"), "x");
  fs.writeFileSync(path.join(root, "full-dir", "b.txt"), "y");
  const approval = await planApprovals([call(TRASH_TOOL_NAME, {
    paths: [path.join(root, "empty-dir"), path.join(root, "full-dir"), path.join(root, "full-dir", "a.txt")],
  })], workspaces);
  const targetOf = (name) => approval.items.find((item) => item.path.endsWith(name));
  check("approval items listed", approval.items.length === 3, String(approval.items.length));
  check("empty directory marked", targetOf("empty-dir")?.isDirectory === true && targetOf("empty-dir")?.children === 0);
  check("non-empty directory counted", targetOf("full-dir")?.children === 2, String(targetOf("full-dir")?.children));
  check("file target not a directory", targetOf("a.txt")?.isDirectory === false);

  // 创建目录 + 文件
  const dirResult = await executeTool(call("create_entry", { path: path.join(root, "docs"), kind: "directory" }), workspaces, { deleteApproved: false });
  check("create directory", dirResult.ok, dirResult.error);

  const fileResult = await executeTool(call("create_entry", {
    path: path.join(root, "docs", "note.md"), kind: "file", content: "# 标题\n内容",
  }), workspaces, { deleteApproved: false });
  check("create file", fileResult.ok, fileResult.error);
  check("file content written", fs.readFileSync(path.join(root, "docs", "note.md"), "utf8").includes("标题"));

  const dupResult = await executeTool(call("create_entry", { path: path.join(root, "docs", "note.md"), kind: "file" }), workspaces, { deleteApproved: false });
  check("create rejects existing", !dupResult.ok);

  // 读取
  const readResult = await executeTool(call("read_file", { path: path.join(root, "docs", "note.md") }), workspaces, { deleteApproved: false });
  check("read file", readResult.ok && readResult.data.content.includes("内容"), readResult.error);

  // 列出
  const listResult = await executeTool(call("list_directory", { path: root }), workspaces, { deleteApproved: false });
  check("list directory", listResult.ok && listResult.data.entries.some((e) => e.name === "docs"), listResult.error);

  // 内部元数据目录（.jallfinder / .af）不展示给用户，也不进搜索结果
  fs.mkdirSync(path.join(root, ".jallfinder"), { recursive: true });
  fs.writeFileSync(path.join(root, ".jallfinder", "tags.yaml"), "definitions: []\nassignments: {}\n");
  const hiddenList = await executeTool(call("list_directory", { path: root }), workspaces, { deleteApproved: false });
  check("hidden dir not listed", hiddenList.ok && !hiddenList.data.entries.some((e) => e.name === ".jallfinder"), JSON.stringify(hiddenList.data?.entries?.map((e) => e.name)));
  const hiddenTree = await executeTool(call("directory_tree", { path: root }), workspaces, { deleteApproved: false });
  check("hidden dir not in tree", hiddenTree.ok && !JSON.stringify(hiddenTree.data).includes(".jallfinder"));
  const hiddenSearch = await executeTool(call("search_files", { root, query: "tags" }), workspaces, { deleteApproved: false });
  check("hidden dir not searched", hiddenSearch.ok && !JSON.stringify(hiddenSearch.data).includes(".jallfinder"), JSON.stringify(hiddenSearch.data));

  // 移动（重命名 + 移入目录）
  const moveResult = await executeTool(call("move_entry", {
    source: path.join(root, "docs", "note.md"), destination: path.join(root, "docs", "renamed.md"),
  }), workspaces, { deleteApproved: false });
  check("move rename", moveResult.ok && fs.existsSync(path.join(root, "docs", "renamed.md")), moveResult.error);

  fs.mkdirSync(path.join(root, "target"), { recursive: true });
  const moveInto = await executeTool(call("move_entry", {
    source: path.join(root, "docs", "renamed.md"), destination: path.join(root, "target"),
  }), workspaces, { deleteApproved: false });
  check("move into directory", moveInto.ok && fs.existsSync(path.join(root, "target", "renamed.md")), moveInto.error);

  const moveSameDir = await executeTool(call("move_entry", {
    source: path.join(root, "target", "renamed.md"), destination: path.join(root, "target"),
  }), workspaces, { deleteApproved: false });
  check("move into own directory is no-op", moveSameDir.ok && fs.existsSync(path.join(root, "target", "renamed.md")), moveSameDir.error);

  // 树
  const treeResult = await executeTool(call("directory_tree", { path: root }), workspaces, { deleteApproved: false });
  check("directory tree", treeResult.ok && treeResult.data.tree.includes("target/"), treeResult.error);

  // 删除：未批准 → 拒绝且文件仍在
  const denyResult = await executeTool(call("delete_entries", { paths: [path.join(root, "target", "renamed.md")] }), workspaces, { deleteApproved: false });
  check("delete blocked without approval", !denyResult.ok && fs.existsSync(path.join(root, "target", "renamed.md")), denyResult.error);

  // 删除：批准 → 生效
  const allowResult = await executeTool(call("delete_entries", {
    paths: [path.join(root, "target"), path.join(root, "docs")],
  }), workspaces, { deleteApproved: true });
  check("delete with approval", allowResult.ok && !fs.existsSync(path.join(root, "target")), allowResult.error);

  // 禁止删除工作区根
  const rootDelete = await executeTool(call("delete_entries", { paths: [root] }), workspaces, { deleteApproved: true });
  check("delete workspace root blocked", rootDelete.ok && rootDelete.data.failed.length === 1 && fs.existsSync(root), "root must survive");

  // 越界访问
  const escapeResult = await executeTool(call("read_file", { path: path.join(outside, "secret.txt") }), workspaces, { deleteApproved: false });
  check("read outside workspace blocked", !escapeResult.ok);

  // 搜索工具（字符串值必须加引号）
  fs.mkdirSync(path.join(root, "search"), { recursive: true });
  fs.writeFileSync(path.join(root, "search", "a.md"), "# hello world\nsecond line", "utf8");
  fs.writeFileSync(path.join(root, "search", "b.txt"), "nothing here", "utf8");
  fs.writeFileSync(path.join(root, "search", "c.png"), "binaryish", "utf8");

  const byFilter = await executeTool(call("search_files", {
    root: path.join(root, "search"), filter: "type=='md'",
  }), workspaces, { deleteApproved: false });
  check("search by filter", byFilter.ok && byFilter.data.count === 1 && byFilter.data.matches[0].name === "a.md", JSON.stringify(byFilter.data));

  const byName = await executeTool(call("search_files", {
    root: path.join(root, "search"), query: "B.TXT",
  }), workspaces, { deleteApproved: false });
  check("search by name (case-insensitive)", byName.ok && byName.data.count === 1, byName.error);

  const byContent = await executeTool(call("search_files", {
    root: path.join(root, "search"), content: "hello world",
  }), workspaces, { deleteApproved: false });
  check("search by content with line number",
    byContent.ok && byContent.data.count === 1 && byContent.data.matches[0].line === 1 && byContent.data.matches[0].preview.includes("hello"),
    JSON.stringify(byContent.data));

  const byRegex = await executeTool(call("search_files", {
    root: path.join(root, "search"), content: "^nothing\\s+here$", contentRegex: true,
  }), workspaces, { deleteApproved: false });
  check("search content regex", byRegex.ok && byRegex.data.count === 1, byRegex.error);

  const combined = await executeTool(call("search_files", {
    root: path.join(root, "search"), filter: "size>0", query: "a.", content: "second",
  }), workspaces, { deleteApproved: false });
  check("search combined conditions", combined.ok && combined.data.count === 1, JSON.stringify(combined.data));

  const unquoted = await executeTool(call("search_files", {
    root: path.join(root, "search"), filter: "type==md",
  }), workspaces, { deleteApproved: false });
  check("search rejects unquoted string", !unquoted.ok && unquoted.error.includes("引号"), unquoted.error);

  const noCondition = await executeTool(call("search_files", { root: path.join(root, "search") }), workspaces, { deleteApproved: false });
  check("search requires condition", !noCondition.ok);

  const searchOutside = await executeTool(call("search_files", { root: outside, query: "x" }), workspaces, { deleteApproved: false });
  check("search outside workspace blocked", !searchOutside.ok);

  const defaultRoot = await executeTool(call("search_files", { query: "a.md" }), workspaces, { deleteApproved: false, defaultRoot: path.join(root, "search") });
  check("search default root", defaultRoot.ok && defaultRoot.data.count === 1, defaultRoot.error);

  // 标签工具
  fs.mkdirSync(path.join(root, "tagged"), { recursive: true });
  const taggedFile = path.join(root, "tagged", "a.txt");
  fs.writeFileSync(taggedFile, "x", "utf8");

  const createTag = await executeTool(call("create_tag", { name: "重要", color: "红", workspace: root }), workspaces, { deleteApproved: false });
  check("create_tag", createTag.ok && createTag.data.tag.color === "#c94c58", createTag.error);
  check("tags file written", fs.existsSync(path.join(root, ".jallfinder", "tags.yaml")));

  const dupTag = await executeTool(call("create_tag", { name: "重要", workspace: root }), workspaces, { deleteApproved: false });
  check("create_tag rejects duplicate", !dupTag.ok);

  const badColor = await executeTool(call("create_tag", { name: "怪色", color: "彩虹", workspace: root }), workspaces, { deleteApproved: false });
  check("create_tag rejects bad color", !badColor.ok && badColor.error.includes("颜色无效"), badColor.error);

  const listTags = await executeTool(call("list_tags", { workspace: root }), workspaces, { deleteApproved: false });
  check("list_tags", listTags.ok && listTags.data.tags.some((tag) => tag.name === "重要"), JSON.stringify(listTags.data));

  const assign = await executeTool(call("tag_files", { paths: [taggedFile], tags: ["重要"] }), workspaces, { deleteApproved: false });
  check("tag_files add", assign.ok && assign.data.files === 1, assign.error);
  const afterAssign = await executeTool(call("list_tags", { workspace: root }), workspaces, { deleteApproved: false });
  check("assign reflected in usage", afterAssign.ok && afterAssign.data.tags[0].files === 1, JSON.stringify(afterAssign.data));

  const assignUnknown = await executeTool(call("tag_files", { paths: [taggedFile], tags: ["不存在"] }), workspaces, { deleteApproved: false });
  check("tag_files rejects unknown tag", !assignUnknown.ok && assignUnknown.error.includes("标签不存在"), assignUnknown.error);

  const renameTag = await executeTool(call("update_tag", { name: "重要", newName: "关键", color: "#7bc8a4", workspace: root }), workspaces, { deleteApproved: false });
  check("update_tag rename + color", renameTag.ok && renameTag.data.tag.name === "关键" && renameTag.data.tag.color === "#7bc8a4", renameTag.error);

  const removeTag = await executeTool(call("tag_files", { paths: [taggedFile], tags: ["关键"], mode: "remove" }), workspaces, { deleteApproved: false });
  check("tag_files remove", removeTag.ok, removeTag.error);
  const afterRemove = await executeTool(call("list_tags", { workspace: root }), workspaces, { deleteApproved: false });
  check("remove reflected in usage", afterRemove.ok && afterRemove.data.tags[0].files === 0, JSON.stringify(afterRemove.data));

  const deleteTagResult = await executeTool(call("delete_tag", { name: "关键", workspace: root }), workspaces, { deleteApproved: false });
  check("delete_tag", deleteTagResult.ok, deleteTagResult.error);
  const afterDelete = await executeTool(call("list_tags", { workspace: root }), workspaces, { deleteApproved: false });
  check("tag removed from list", afterDelete.ok && afterDelete.data.tags.length === 0, JSON.stringify(afterDelete.data));

  // 新增工具：file_info / edit_file / write_file / copy_entry / trash_entries / planApprovals
  const editTarget = path.join(root, "edit-me.txt");
  fs.writeFileSync(editTarget, "第一行\n目标文本\n最后一行", "utf8");

  const info = await executeTool(call("file_info", { path: editTarget }), workspaces, { deleteApproved: false });
  check("file_info", info.ok && info.data.type === "file" && info.data.extension === "TXT", info.error);

  const edit = await executeTool(call("edit_file", {
    path: editTarget, oldText: "目标文本", newText: "改过的文本",
  }), workspaces, { deleteApproved: false });
  check("edit_file replaces", edit.ok && fs.readFileSync(editTarget, "utf8").includes("改过的文本"), edit.error);

  const editMissing = await executeTool(call("edit_file", {
    path: editTarget, oldText: "不存在的内容", newText: "x",
  }), workspaces, { deleteApproved: false });
  check("edit_file rejects missing text", !editMissing.ok);

  fs.writeFileSync(editTarget, "重复\n重复\n", "utf8");
  const editAmbiguous = await executeTool(call("edit_file", {
    path: editTarget, oldText: "重复", newText: "x",
  }), workspaces, { deleteApproved: false });
  check("edit_file rejects ambiguous match", !editAmbiguous.ok);
  const editAll = await executeTool(call("edit_file", {
    path: editTarget, oldText: "重复", newText: "唯一", replaceAll: true,
  }), workspaces, { deleteApproved: false });
  check("edit_file replaceAll", editAll.ok && fs.readFileSync(editTarget, "utf8") === "唯一\n唯一\n", editAll.error);

  const writeNew = await executeTool(call("write_file", { path: path.join(root, "new-file.md"), content: "# 新文件" }), workspaces, { deleteApproved: false });
  check("write_file creates without approval", writeNew.ok && writeNew.data.mode === "create", writeNew.error);

  const overwriteDenied = await executeTool(call("write_file", { path: editTarget, content: "覆盖" }), workspaces, { deleteApproved: false });
  check("write_file overwrite needs approval", !overwriteDenied.ok && fs.readFileSync(editTarget, "utf8") !== "覆盖");

  const overwriteAllowed = await executeTool(call("write_file", { path: editTarget, content: "覆盖" }), workspaces, { deleteApproved: true });
  check("write_file overwrite with approval", overwriteAllowed.ok && fs.readFileSync(editTarget, "utf8") === "覆盖", overwriteAllowed.error);

  const copy = await executeTool(call("copy_entry", { source: editTarget, destination: path.join(root, "copied.txt") }), workspaces, { deleteApproved: false });
  check("copy_entry", copy.ok && fs.existsSync(path.join(root, "copied.txt")), copy.error);

  const copyConflict = await executeTool(call("copy_entry", { source: editTarget, destination: path.join(root, "copied.txt") }), workspaces, { deleteApproved: false });
  check("copy_entry rejects existing target", !copyConflict.ok);

  const trashDenied = await executeTool(call("trash_entries", { paths: [path.join(root, "copied.txt")] }), workspaces, { deleteApproved: false });
  check("trash needs approval", !trashDenied.ok && fs.existsSync(path.join(root, "copied.txt")));

  const trashAllowed = await executeTool(call("trash_entries", { paths: [path.join(root, "copied.txt")] }), workspaces, { deleteApproved: true });
  check("trash with approval", trashAllowed.ok && !fs.existsSync(path.join(root, "copied.txt")), trashAllowed.error);

  const planForDelete = await planApprovals([call("delete_entries", { paths: [path.join(root, "new-file.md")] })], workspaces);
  check("planApprovals delete", planForDelete !== null && planForDelete.actionLabel === "永久删除" && planForDelete.paths.length === 1, JSON.stringify(planForDelete));

  const planForTrash = await planApprovals([call("trash_entries", { paths: [path.join(root, "new-file.md")] })], workspaces);
  check("planApprovals trash", planForTrash !== null && planForTrash.actionLabel === "移入回收站");

  const planForOverwrite = await planApprovals([call("write_file", { path: editTarget, content: "x" })], workspaces);
  check("planApprovals overwrite", planForOverwrite !== null && planForOverwrite.actionLabel === "覆盖写入");

  const planNone = await planApprovals([call("write_file", { path: path.join(root, "brand-new.txt"), content: "x" })], workspaces);
  check("planApprovals skips new file", planNone === null, JSON.stringify(planNone));

  // 清理
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();