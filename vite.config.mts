import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    // Agent 的编辑工具走「临时文件 + rename」原子写，Windows 上原生 watcher 偶发 EBUSY 漏事件，
    // 导致模块缓存停在旧版本（改了代码界面不变）。轮询模式可稳定捕获变更。
    watch: {
      usePolling: true,
      interval: 120,
      // 运行期会被应用写入的目录必须排除，否则「写配置 → 触发整页 reload → 再次写配置」形成死循环
      ignored: [
        "**/node_modules/**",
        "**/dist/**",
        "**/dist-electron/**",
        "**/config/**",
        "**/.jallfinder/**",
        "**/.shots/**",
        "**/.heroui-docs/**",
        "**/test/**",
      ],
    },
  },
  // Electron 通过 file:// 加载构建产物，资源必须用相对路径
  base: "./",
  build: {
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        settings: fileURLToPath(new URL("./settings.html", import.meta.url)),
      },
    },
  },
});
