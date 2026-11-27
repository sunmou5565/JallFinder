// 影视元数据解析 + 新工具回归测试：node test/mediaTools.test.cjs
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

// 桩掉 electron（aiTools 需要 shell / app）
const Module = require("node:module");
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === "electron") return "electron-stub-media";
  return originalResolve.call(this, request, parent, ...rest);
};
require.cache["electron-stub-media"] = {
  id: "electron-stub-media",
  filename: "electron-stub-media",
  loaded: true,
  exports: {
    app: { getAppPath: () => os.tmpdir(), getPath: () => os.tmpdir() },
    ipcMain: { handle: () => {} },
    shell: { trashItem: async () => {} },
  },
};

const { parseIsoBmff } = require("../dist-electron/ai/mediaProbe.js");
const { executeTool } = require("../dist-electron/ai/tools.js");

let passed = 0;
let failed = 0;
function check(name, condition, detail) {
  if (condition) passed += 1;
  else {
    failed += 1;
    console.error(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/** 构造最小可解析的 MP4：ftyp + moov(mvhd + trak(video) + trak(audio)) + mdat */
function buildMp4({ duration = 10, timescale = 600, width = 1920, height = 1080, fps = 25 }) {
  const box = (type, ...payload) => {
    const body = Buffer.concat(payload);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length + 8, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const u32 = (value) => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(value, 0);
    return buffer;
  };
  const mvhd = box("mvhd", Buffer.concat([
    Buffer.from([0, 0, 0, 0]), // version 0 + flags
    u32(0), u32(0), // creation / modification
    u32(timescale), u32(duration),
    Buffer.alloc(80),
  ]));
  const tkhd = box("tkhd", Buffer.concat([
    Buffer.from([0, 0, 0, 0]),
    u32(0), u32(0), u32(0), u32(0),
    Buffer.alloc(48),
    u32(width * 65536), u32(height * 65536), // 16.16 定点宽高
  ]));
  const hdlrVideo = box("hdlr", Buffer.concat([Buffer.from([0, 0, 0, 0]), u32(0), Buffer.from("vide", "latin1"), Buffer.alloc(12)]));
  const mdhd = box("mdhd", Buffer.concat([Buffer.from([0, 0, 0, 0]), u32(0), u32(0), u32(timescale), u32(duration), Buffer.alloc(4)]));
  // stsd: version/flags + entry_count + 一个 avc1 entry
  const sampleEntry = Buffer.concat([
    Buffer.alloc(4), Buffer.from("avc1", "latin1"), Buffer.alloc(16),
  ]);
  const stsd = box("stsd", Buffer.concat([Buffer.from([0, 0, 0, 0]), u32(1), sampleEntry]));
  // stts: 每帧 delta = timescale / fps，共 fps*duration 帧
  const sampleCount = Math.round(fps * (duration / timescale) * timescale / timescale * (duration / duration) * fps) || 0;
  const frames = Math.round(fps * (duration / timescale));
  const delta = Math.max(1, Math.round(timescale / fps));
  const stts = box("stts", Buffer.concat([Buffer.from([0, 0, 0, 0]), u32(1), u32(frames), u32(delta)]));
  const stbl = box("stbl", stsd, stts);
  const minf = box("minf", stbl);
  const mdiaVideo = box("mdia", hdlrVideo, mdhd, minf);
  const trakVideo = box("trak", tkhd, mdiaVideo);

  const hdlrAudio = box("hdlr", Buffer.concat([Buffer.from([0, 0, 0, 0]), u32(0), Buffer.from("soun", "latin1"), Buffer.alloc(12)]));
  const audioEntry = Buffer.concat([Buffer.alloc(4), Buffer.from("mp4a", "latin1"), Buffer.alloc(12), Buffer.from([0, 2]), Buffer.alloc(8)]);
  const audioStsd = box("stsd", Buffer.concat([Buffer.from([0, 0, 0, 0]), u32(1), audioEntry]));
  const audioStbl = box("stbl", audioStsd);
  const mdiaAudio = box("mdia", hdlrAudio, mdhd, box("minf", audioStbl));
  const trakAudio = box("trak", mdiaAudio);

  const moov = box("moov", mvhd, trakVideo, trakAudio);
  const ftyp = box("ftyp", Buffer.from("isom", "latin1"), u32(512), Buffer.from("isom", "latin1"));
  const mdat = box("mdat", Buffer.from("fake media payload", "latin1"));
  return Buffer.concat([ftyp, moov, mdat]);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "jallfinder-media-"));
const workspaces = [{ name: "tmp", path: root }];
const call = (name, args) => ({ id: "t", name, arguments: args });

(async () => {
  // 解析器
  const mp4Buffer = buildMp4({ duration: 600, timescale: 600, width: 1920, height: 1080, fps: 25 });
  const meta = parseIsoBmff(mp4Buffer, "mp4");
  check("parse duration", meta && meta.durationSeconds === 1, meta && String(meta.durationSeconds));
  check("parse resolution", meta && meta.video && meta.video.width === 1920 && meta.video.height === 1080, JSON.stringify(meta?.video));
  check("parse codec", meta && meta.video && meta.video.codecName === "H.264", JSON.stringify(meta?.video));
  check("parse fps", meta && meta.video && Math.abs(meta.video.fps - 25) < 0.01, meta && String(meta.video.fps));
  check("parse audio codec", meta && meta.audio && meta.audio.codecName === "AAC", JSON.stringify(meta?.audio));
  check("parse tracks", meta && meta.tracks === 2, meta && String(meta.tracks));

  // media_info 工具
  const videoPath = path.join(root, "clip.mp4");
  fs.writeFileSync(videoPath, mp4Buffer);
  const mediaInfo = await executeTool(call("media_info", { path: videoPath }), workspaces, { deleteApproved: false });
  check("media_info parses file", mediaInfo.ok && mediaInfo.data.video.width === 1920, mediaInfo.error || JSON.stringify(mediaInfo.data));

  const txtPath = path.join(root, "note.txt");
  fs.writeFileSync(txtPath, "hi");
  const unsupported = await executeTool(call("media_info", { path: txtPath }), workspaces, { deleteApproved: false });
  check("media_info marks unsupported", unsupported.ok && unsupported.data.supported === false);

  // checksum
  fs.writeFileSync(path.join(root, "a.bin"), "abc");
  const md5 = await executeTool(call("checksum", { paths: [path.join(root, "a.bin")] }), workspaces, { deleteApproved: false });
  check("checksum md5", md5.ok && md5.data.files[0].hash === "900150983cd24fb0d6963f7d28e17f72", JSON.stringify(md5.data));
  const sha256 = await executeTool(call("checksum", { paths: [path.join(root, "a.bin")], algorithm: "sha256" }), workspaces, { deleteApproved: false });
  check("checksum sha256", sha256.ok && sha256.data.files[0].hash.startsWith("ba7816bf"), JSON.stringify(sha256.data));

  // find_sequences
  const seqDir = path.join(root, "seq");
  fs.mkdirSync(seqDir, { recursive: true });
  for (const frame of [1, 2, 3, 5]) {
    fs.writeFileSync(path.join(seqDir, `shot_${String(frame).padStart(4, "0")}.exr`), "x");
  }
  const sequences = await executeTool(call("find_sequences", { root }), workspaces, { deleteApproved: false });
  const shot = sequences.ok && sequences.data.sequences.find((s) => s.pattern.includes("shot"));
  check("find_sequences groups", Boolean(shot) && shot.frames === 4 && shot.first === 1 && shot.last === 5, JSON.stringify(sequences.data));
  check("find_sequences missing frames", Boolean(shot) && shot.missing === 1, shot && String(shot.missing));

  // disk_usage
  fs.mkdirSync(path.join(root, "big"), { recursive: true });
  fs.writeFileSync(path.join(root, "big", "f1.bin"), Buffer.alloc(1000));
  const usage = await executeTool(call("disk_usage", { root }), workspaces, { deleteApproved: false });
  const big = usage.ok && usage.data.items.find((item) => item.name === "big");
  check("disk_usage sums directory", Boolean(big) && big.bytes === 1000, JSON.stringify(usage.data));
  check("disk_usage totals", usage.ok && usage.data.totalBytes > 0, usage.error);

  // 工作区外访问被拒
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "jallfinder-media-out-"));
  const blocked = await executeTool(call("disk_usage", { root: outside }), workspaces, { deleteApproved: false });
  check("disk_usage blocked outside workspace", !blocked.ok);
  fs.rmSync(outside, { recursive: true, force: true });

  fs.rmSync(root, { recursive: true, force: true });
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();