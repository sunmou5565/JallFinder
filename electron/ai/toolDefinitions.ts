// AI 工具的 function-calling 定义（OpenAI 兼容格式）
import { DELETE_TOOL_NAME, MAX_HASH_BYTES, MAX_HASH_FILES, PALETTE_HELP, TRASH_TOOL_NAME, WRITE_TOOL_NAME } from "./constants";

export const AI_TOOL_DEFINITIONS = [
  {
    type: "function" as const,
    function: {
      name: "list_directory",
      description: "列出目录内容（类似 ls -la），返回名称、类型、大小、修改时间。路径必须在已添加的工作区内。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "目录的绝对路径" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "read_file",
      description:
        "读取文件的正文：文本文件返回原文；文档自动提取文字——PDF（默认前 40 页）、Word（.docx/.doc）、Excel（.xlsx/.xls）、PowerPoint（.pptx/.ppt）、OpenDocument（.odt/.ods/.odp）、EPUB、RTF、HTML，以及 gzip 压缩的工程文件（.prproj）。单次约 3 万字符。图片请用 view_image，压缩包请用 list_archive。路径必须在已添加的工作区内。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "文件的绝对路径" },
          pages: { type: "string", description: "仅 PDF 有效：读哪几页，例如 \"3\" 或 \"5-12\"；不填则从头读" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_archive",
      description:
        "列出 ZIP 压缩包里的文件（名称、原始大小、压缩后大小），用于确认交付包里有什么。RAR / 7z 暂不支持。路径必须在已添加的工作区内。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "压缩包绝对路径" },
          limit: { type: "number", description: "最多列出多少个文件，默认 300" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "view_image",
      description:
        "查看图片内容（PNG / JPEG / WebP / GIF / BMP，单张不超过 8 MB）。图片会直接以图像形式提供给你，用来判断画面、海报、截图、分镜、字幕样张等。单轮对话最多回传 12 张图片，超出后只按文件名判断；需要看很多张时优先挑关键的那几张。路径必须在已添加的工作区内。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "图片文件的绝对路径" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_entry",
      description: "新建文件或目录；新建文件时可同时写入内容。路径必须在已添加的工作区内，且不能已存在。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "要创建的绝对路径" },
          kind: { type: "string", enum: ["file", "directory"], description: "file=文件，directory=目录" },
          content: { type: "string", description: "仅 kind=file 时使用，写入的文本内容" },
        },
        required: ["path", "kind"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "move_entry",
      description: "移动或重命名文件/目录。destination 可以是已存在目录（移动到该目录内），也可以是新的完整路径。",
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", description: "源路径（绝对路径）" },
          destination: { type: "string", description: "目标目录或目标的完整路径" },
        },
        required: ["source", "destination"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "directory_tree",
      description: "以树形结构查看目录，用于了解项目结构。默认深度 3，最多 6 层。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "根目录绝对路径" },
          depth: { type: "number", description: "展开层数，默认 3" },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "search_files",
      description:
        "在工作区内搜索文件（比 list_directory 精准高效）。可组合三种条件：高级过滤表达式 filter、文件名包含 query、文件内容包含 content。三项至少给一项。filter 语法：字段 name/type/path/tag/size/modified/dir；name、type、path、tag 的值必须用单引号或双引号括起来（例如 type=='png'、tag=='重要'）；size 可写 1MB；modified 可写 7d；组合用 && || ! 和括号。",
      parameters: {
        type: "object",
        properties: {
          root: { type: "string", description: "搜索根目录绝对路径，默认使用当前打开目录" },
          filter: { type: "string", description: "高级过滤表达式，例如 type=='md' || type=='txt'；又例如 size>1MB && modified>7d；按标签找文件用 tag=='重要'" },
          query: { type: "string", description: "文件名包含的子串（不区分大小写）" },
          content: { type: "string", description: "文件内容包含的文本；会跳过二进制与超过 200 KB 的文件" },
          contentRegex: { type: "boolean", description: "content 是否按正则表达式解释" },
          depth: { type: "number", description: "递归层数，默认 12，最大 20" },
          maxResults: { type: "number", description: "最多返回多少条，默认 100，最大 500" },
          includeDirectories: { type: "boolean", description: "是否把目录也纳入结果，默认 false" },
          skipCommonDirs: { type: "boolean", description: "是否跳过 .git / node_modules / dist 等常见目录，默认 true" },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "media_info",
      description:
        "读取视频/音频文件的技术信息（自研解析，无需 ffprobe）：时长、分辨率、帧率、编码、音频声道。支持 MP4 / MOV / M4V / M4A。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "媒体文件绝对路径" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "checksum",
      description: `计算文件校验值（素材交接与备份校验常用）。算法支持 md5 / sha1 / sha256，默认 md5。单次最多 ${MAX_HASH_FILES} 个文件、总量 ${Math.round(MAX_HASH_BYTES / 1024 / 1024 / 1024)} GB。`,
      parameters: {
        type: "object",
        properties: {
          paths: { type: "array", items: { type: "string" }, description: "文件绝对路径列表" },
          algorithm: { type: "string", enum: ["md5", "sha1", "sha256"], description: "哈希算法，默认 md5" },
        },
        required: ["paths"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "find_sequences",
      description: "查找图片/视频序列帧（如 shot_0010.exr … shot_0250.exr），返回每组的帧数、起止帧与缺帧数量。",
      parameters: {
        type: "object",
        properties: {
          root: { type: "string", description: "搜索根目录，默认当前打开目录" },
          depth: { type: "number", description: "递归层数，默认 6，最大 12" },
          maxResults: { type: "number", description: "最多返回多少组，默认 100" },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "disk_usage",
      description: "统计目录体积：总大小 + 各直接子项的占用（素材卡交接、找大文件时用）。",
      parameters: {
        type: "object",
        properties: {
          root: { type: "string", description: "目录绝对路径，默认当前打开目录" },
          top: { type: "number", description: "返回占用最大的前几项，默认 15" },
        },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "file_info",
      description: "查看单个文件或目录的详细信息：类型、大小、修改时间、标签；目录还会返回直接子项数量。",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "文件或目录的绝对路径" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "edit_file",
      description:
        "精确替换文件中的文本（修改现有文件的首选方式）。默认要求 oldText 在文件中只出现一次，否则报错；设置 replaceAll=true 可替换全部。oldText 必须与文件内容逐字符一致（含缩进）。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "文件绝对路径" },
          oldText: { type: "string", description: "要被替换的原文（需唯一匹配）" },
          newText: { type: "string", description: "替换后的文本，可为空字符串表示删除" },
          replaceAll: { type: "boolean", description: "是否替换所有出现，默认 false" },
        },
        required: ["path", "oldText", "newText"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: WRITE_TOOL_NAME,
      description:
        "写入文件内容：不存在则新建，已存在则整体覆盖（覆盖需要用户确认）。只改局部内容时请用 edit_file，避免误删其它内容。",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "文件绝对路径" },
          content: { type: "string", description: "完整文件内容" },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "copy_entry",
      description: "复制文件或目录。destination 可以是已存在目录（复制到该目录内），也可以是新路径；目标已存在同名项目时报错。",
      parameters: {
        type: "object",
        properties: {
          source: { type: "string", description: "源路径（绝对路径）" },
          destination: { type: "string", description: "目标目录或目标的完整路径" },
        },
        required: ["source", "destination"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "list_tags",
      description: "列出该工作区已有的标签（名称、颜色、被多少文件使用）。给文件打标签前先调用它了解现有标签。",
      parameters: {
        type: "object",
        properties: { workspace: { type: "string", description: "工作区路径（可选，默认当前打开的目录所属工作区）" } },
        required: [],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_tag",
      description: `新建一个标签。颜色可用名称或 #rrggbb，${PALETTE_HELP}。`,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "标签名称（不超过 24 字）" },
          color: { type: "string", description: `颜色：${PALETTE_HELP}` },
          workspace: { type: "string", description: "工作区路径（可选）" },
        },
        required: ["name"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "update_tag",
      description: `修改标签的名称或颜色（只改传入的项）。颜色：${PALETTE_HELP}。`,
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "要修改的标签当前名称" },
          newName: { type: "string", description: "新名称（可选）" },
          color: { type: "string", description: `新颜色（可选）：${PALETTE_HELP}` },
          workspace: { type: "string", description: "工作区路径（可选）" },
        },
        required: ["name"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "delete_tag",
      description: "删除一个标签定义，并从所有文件上移除它。",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "要删除的标签名称" },
          workspace: { type: "string", description: "工作区路径（可选）" },
        },
        required: ["name"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "tag_files",
      description: "给一个或多个文件/目录添加或移除标签（标签需先用 create_tag 创建）。",
      parameters: {
        type: "object",
        properties: {
          paths: { type: "array", items: { type: "string" }, description: "文件或目录的绝对路径列表" },
          tags: { type: "array", items: { type: "string" }, description: "标签名称列表" },
          mode: { type: "string", enum: ["add", "remove"], description: "add=打标签（默认），remove=取消标签" },
        },
        required: ["paths", "tags"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: TRASH_TOOL_NAME,
      description:
        "把文件或目录移入系统回收站（可从回收站恢复）。删除文件时优先用它，除非用户明确要求永久删除。需要用户确认。",
      parameters: {
        type: "object",
        properties: {
          paths: { type: "array", items: { type: "string" }, description: "要移入回收站的绝对路径列表" },
        },
        required: ["paths"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: DELETE_TOOL_NAME,
      description: "永久删除文件或目录（目录会递归删除），不进回收站。只有用户明确要求永久删除时才使用。需要用户确认。",
      parameters: {
        type: "object",
        properties: {
          paths: { type: "array", items: { type: "string" }, description: "要删除的绝对路径列表" },
        },
        required: ["paths"],
      },
    },
  },
];