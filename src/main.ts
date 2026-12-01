import "./styles/base.css";

// 两个窗口共用同一个 index.html，用 hash 分流：
//   index.html#pet      → 悬浮宠物
//   index.html#settings → 配置面板
const route = (location.hash || "#settings").replace(/^#/, "");

if (route === "pet") {
  void import("./pet").then((m) => m.mount());
} else {
  void import("./settings").then((m) => m.mount());
}
