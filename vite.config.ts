import { defineConfig } from "vite";

// Tauri 需要固定端口，且不能清屏（否则 Rust 构建日志被吃掉）
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    target: "safari15",
    minify: false,
  },
});
