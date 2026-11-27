// 自研 ISO BMFF（MP4 / MOV / M4V）元数据解析：不依赖 ffprobe 等外部命令
// 仅解析出工作流关心的信息：时长、分辨率、帧率、编码、音频声道

export interface MediaTrackInfo {
  codec: string;
  codecName: string;
  width?: number;
  height?: number;
  fps?: number;
  channels?: number;
  sampleRate?: number;
}

export interface MediaMetadata {
  container: string;
  durationSeconds: number | null;
  timecode?: string;
  tracks: number;
  video: MediaTrackInfo | null;
  audio: MediaTrackInfo | null;
}

const CODEC_NAMES: Record<string, string> = {
  avc1: "H.264",
  avc3: "H.264",
  hvc1: "H.265",
  hev1: "H.265",
  apch: "ProRes 422 HQ",
  apcn: "ProRes 422",
  apcs: "ProRes 422 LT",
  apco: "ProRes 422 Proxy",
  ap4h: "ProRes 4444",
  ap4x: "ProRes 4444 XQ",
  mp4v: "MPEG-4",
  av01: "AV1",
  vp09: "VP9",
  dvc: "DV",
  dvh1: "DV",
  mp4a: "AAC",
  alac: "ALAC",
  lpcm: "PCM",
  sowt: "PCM",
  twos: "PCM",
  "ac-3": "AC-3",
  "ec-3": "E-AC-3",
  opus: "Opus",
};

interface BoxRange {
  type: string;
  dataStart: number;
  end: number;
}

function* walkBoxes(buffer: Buffer, start: number, end: number): Generator<BoxRange> {
  let cursor = start;
  while (cursor + 8 <= end) {
    let size = buffer.readUInt32BE(cursor);
    const type = buffer.toString("latin1", cursor + 4, cursor + 8);
    let headerSize = 8;
    if (size === 1) {
      if (cursor + 16 > end) return;
      size = Number(buffer.readBigUInt64BE(cursor + 8));
      headerSize = 16;
    } else if (size === 0) {
      size = end - cursor;
    }
    if (!Number.isFinite(size) || size < headerSize || cursor + size > end) return;
    yield { type, dataStart: cursor + headerSize, end: cursor + size };
    cursor += size;
  }
}

function findBox(buffer: Buffer, start: number, end: number, type: string): BoxRange | null {
  for (const box of walkBoxes(buffer, start, end)) {
    if (box.type === type) return box;
  }
  return null;
}

function readFullBoxTimes(buffer: Buffer, dataStart: number) {
  const version = buffer[dataStart];
  if (version === 1) {
    const creation = Number(buffer.readBigUInt64BE(dataStart + 4));
    const modification = Number(buffer.readBigUInt64BE(dataStart + 12));
    const timescale = buffer.readUInt32BE(dataStart + 20);
    const duration = Number(buffer.readBigUInt64BE(dataStart + 24));
    return { creation, modification, timescale, duration };
  }
  const creation = buffer.readUInt32BE(dataStart + 4);
  const modification = buffer.readUInt32BE(dataStart + 8);
  const timescale = buffer.readUInt32BE(dataStart + 12);
  const duration = buffer.readUInt32BE(dataStart + 16);
  return { creation, modification, timescale, duration };
}

function parseTrack(buffer: Buffer, trak: BoxRange) {
  const tkhd = findBox(buffer, trak.dataStart, trak.end, "tkhd");
  const mdia = findBox(buffer, trak.dataStart, trak.end, "mdia");
  if (!mdia) return null;

  const hdlr = findBox(buffer, mdia.dataStart, mdia.end, "hdlr");
  // hdlr: version/flags(4) + pre_defined(4) + handler_type(4)
  const handler = hdlr ? buffer.toString("latin1", hdlr.dataStart + 8, hdlr.dataStart + 12) : "";

  const mdhd = findBox(buffer, mdia.dataStart, mdia.end, "mdhd");
  const timing = mdhd ? readFullBoxTimes(buffer, mdhd.dataStart) : null;

  const minf = findBox(buffer, mdia.dataStart, mdia.end, "minf");
  const stbl = minf ? findBox(buffer, minf.dataStart, minf.end, "stbl") : null;
  const stsd = stbl ? findBox(buffer, stbl.dataStart, stbl.end, "stsd") : null;

  let codec = "";
  let channels: number | undefined;
  if (stsd) {
    // stsd: version/flags(4) + entry_count(4) + 首个 sample entry
    const entry = stsd.dataStart + 8;
    if (entry + 8 <= stsd.end) {
      codec = buffer.toString("latin1", entry + 4, entry + 8);
      if (handler === "soun" && entry + 26 <= stsd.end) channels = buffer.readUInt16BE(entry + 24);
    }
  }

  let width: number | undefined;
  let height: number | undefined;
  if (tkhd && handler === "vide") {
    // tkhd 末尾 8 字节是 16.16 定点的宽高
    const tail = tkhd.end;
    if (tail - 8 >= tkhd.dataStart) {
      width = Math.round(buffer.readUInt32BE(tail - 8) / 65536);
      height = Math.round(buffer.readUInt32BE(tail - 4) / 65536);
    }
  }

  let fps: number | undefined;
  if (handler === "vide" && stbl) {
    const stts = findBox(buffer, stbl.dataStart, stbl.end, "stts");
    if (stts) {
      const count = buffer.readUInt32BE(stts.dataStart + 4);
      let samples = 0;
      let ticks = 0;
      let cursor = stts.dataStart + 8;
      for (let index = 0; index < count && cursor + 8 <= stts.end; index += 1) {
        samples += buffer.readUInt32BE(cursor);
        ticks += buffer.readUInt32BE(cursor) * buffer.readUInt32BE(cursor + 4);
        cursor += 8;
      }
      if (ticks > 0 && timing && timing.timescale > 0) {
        const seconds = ticks / timing.timescale;
        if (seconds > 0) fps = Math.round((samples / seconds) * 1000) / 1000;
      }
    }
  }

  const info: MediaTrackInfo = {
    codec: codec || "unknown",
    codecName: CODEC_NAMES[codec] ?? (codec ? codec.toUpperCase() : "未知"),
    width,
    height,
    fps,
    channels,
  };
  if (handler === "vide") return { kind: "video" as const, info };
  if (handler === "soun") return { kind: "audio" as const, info };
  return null;
}

/** 在缓冲区里定位 moov（可能位于文件头或文件尾） */
function locateMoov(buffer: Buffer) {
  const direct = findBox(buffer, 0, buffer.length, "moov");
  if (direct) return direct;
  // 兜底：扫描 "moov" 标记并用前置 4 字节的 size 校验
  const marker = Buffer.from("moov", "latin1");
  let index = buffer.indexOf(marker, 0);
  while (index >= 4) {
    const size = buffer.readUInt32BE(index - 4);
    if (size >= 8 && index - 4 + size <= buffer.length) {
      return { type: "moov", dataStart: index + 4, end: index - 4 + size };
    }
    index = buffer.indexOf(marker, index + 4);
  }
  return null;
}

export function parseIsoBmff(buffer: Buffer, container: string): MediaMetadata | null {
  const moov = locateMoov(buffer);
  if (!moov) return null;

  const mvhd = findBox(buffer, moov.dataStart, moov.end, "mvhd");
  let durationSeconds: number | null = null;
  if (mvhd) {
    const timing = readFullBoxTimes(buffer, mvhd.dataStart);
    if (timing.timescale > 0 && timing.duration > 0) {
      durationSeconds = Math.round((timing.duration / timing.timescale) * 1000) / 1000;
    }
  }

  let video: MediaTrackInfo | null = null;
  let audio: MediaTrackInfo | null = null;
  let tracks = 0;
  for (const box of walkBoxes(buffer, moov.dataStart, moov.end)) {
    if (box.type !== "trak") continue;
    tracks += 1;
    const parsed = parseTrack(buffer, box);
    if (!parsed) continue;
    if (parsed.kind === "video" && !video) video = parsed.info;
    if (parsed.kind === "audio" && !audio) audio = parsed.info;
  }

  return {
    container,
    durationSeconds,
    tracks,
    video,
    audio,
  };
}