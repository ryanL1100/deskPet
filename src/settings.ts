import "./settings.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isPetModel, petModels } from "./pet-models";
import type { PetModel } from "./pet-scene";

type ActionSpec = { kind: string; arg?: string | null };
type Binding = { trigger: string; action: ActionSpec; enabled: boolean };
type Profile = { id: string; name: string; bindings: Binding[] };
type AppConfig = {
  active_profile: string;
  profiles: Profile[];
  pet: {
    model: PetModel;
    always_on_top: boolean;
    scale: number;
    wander_speed: number;
    wander_enabled: boolean;
    follow_pointer: boolean;
    dim_on_hover: boolean;
  };
  airpods: {
    device_address?: string | null;
    head_tracking_feature: number;
    head_gestures_enabled: boolean;
    low_battery_threshold: number;
    backend: string;
  };
  launch_at_login: boolean;
};
type Meta = {
  triggers: { id: string; group: string; label: string }[];
  actions: { kind: string; label: string; needs_arg: boolean; arg_hint: string }[];
};
type AirPodsView = {
  connected: boolean;
  backend: string;
  device: string;
  model: string;
  firmware: string;
  battery_left?: number | null;
  battery_right?: number | null;
  battery_case?: number | null;
  charging_left: boolean;
  charging_right: boolean;
  charging_case: boolean;
  wearing: boolean;
  noise_mode: string;
};
type LogEntry = { ts: string; level: string; source: string; message: string };

let cfg: AppConfig;
let meta: Meta;
let view: AirPodsView;
let activeTab: "appearance" | "gestures" | "device" | "logs" = "appearance";
let keyboardAllowed = false;

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );

function activeProfile(): Profile {
  return cfg.profiles.find((p) => p.id === cfg.active_profile) ?? cfg.profiles[0];
}

function bindingOf(profile: Profile, trigger: string): Binding | undefined {
  return profile.bindings.find((b) => b.trigger === trigger);
}

function toast(msg: string) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  window.setTimeout(() => el.classList.remove("show"), 1900);
}

function setByPath(root: any, path: string, value: any) {
  const parts = path.split(".");
  let cur = root;
  for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
  cur[parts[parts.length - 1]] = value;
}

// ---------------------------------------------------------------- 视图

function appearanceTab(): string {
  return `
    <section class="card appearance-card">
      <div class="appearance-header">
        <h2>桌面宠物</h2>
        <button data-act="show-desktop-pet">在桌面预览</button>
      </div>
      <div class="pet-gallery">
        ${petModels.map(({ id, name, preview }) => `
          <button class="pet-choice" data-act="pet-model" data-v="${id}" aria-pressed="${cfg.pet.model === id}">
            <span class="pet-portrait" data-model="${id}"><img src="${preview}" alt="" loading="lazy" decoding="async"></span>
            <span class="pet-choice-label">${name}<span class="pet-check" aria-hidden="true">✓</span></span>
          </button>`).join("")}
      </div>
    </section>`;
}

function pill(): string {
  const backend = view.backend || "off";
  const label =
    backend === "bridge"
      ? view.connected
        ? `已连接 · ${view.device || "AirPods"}`
        : "桥接未连上"
      : backend === "system"
        ? view.connected
          ? `系统蓝牙已连接 · ${view.device || "AirPods"}`
          : "等待系统连接"
        : backend === "simulator"
          ? "模拟器模式"
          : "未启动";
  const cls = view.connected ? "on" : backend === "simulator" ? "sim" : "";
  return `<div class="status-pill ${cls}" id="pill"><span class="dot"></span>${esc(label)}</div>`;
}

function batteryBar(level: number | null | undefined, charging: boolean): string {
  if (typeof level !== "number") return '<div class="batt-bar"></div>';
  const v = level;
  const cls = v <= 20 ? "low" : v <= 45 ? "mid" : "";
  return `<div class="batt-bar"><i class="${cls}" style="width:${Math.max(4, Math.min(100, v))}%"></i></div>`;
}

function deviceTab(): string {
  const b = view;
  const systemMode = b.backend === "system";
  const bridgeOnlyDisabled = systemMode ? "disabled" : "";
  const batt = `
    <div class="batt">
      <div class="batt-item">L ${typeof b.battery_left === "number" ? b.battery_left + "%" : "--"}${b.charging_left ? " ⚡" : ""}${batteryBar(b.battery_left, b.charging_left)}</div>
      <div class="batt-item">R ${typeof b.battery_right === "number" ? b.battery_right + "%" : "--"}${b.charging_right ? " ⚡" : ""}${batteryBar(b.battery_right, b.charging_right)}</div>
      <div class="batt-item">仓 ${typeof b.battery_case === "number" ? b.battery_case + "%" : "--"}${b.charging_case ? " ⚡" : ""}${batteryBar(b.battery_case, b.charging_case)}</div>
    </div>`;

  return `
  <div class="card">
    <h2>连接状态</h2>
    <p class="hint">${systemMode
      ? "AAP 通道未打开，当前从 macOS 读取设备和电量。耳机柄、佩戴检测、降噪控制和头部追踪需要 AAP。"
      : "auto 优先连接 AAP，通道不可用时读取 macOS 设备和电量。simulator 用于模拟演示。"} </p>
    <div class="row"><div class="label">后端</div><div class="grow chips" id="backend-chips">
      ${["auto", "bridge", "simulator"]
        .map(
          (k) =>
            `<button class="chip ${cfg.airpods.backend === k ? "active" : ""}" data-act="backend" data-v="${k}">${k}</button>`,
        )
        .join("")}
    </div>
    <button data-act="bt-start" class="primary">启动</button>
    <button data-act="bt-stop">停止</button></div>
    <div class="row"><div class="label">设备 / 固件</div><div class="grow">${esc(b.device || "—")} ${b.model ? "· " + esc(b.model) : ""} ${b.firmware ? "· 固件 " + esc(b.firmware) : ""}</div></div>
    <div class="row"><div class="label">电量</div><div class="grow">${batt}</div></div>
    <div class="row"><div class="label">佩戴 / 降噪</div><div class="grow">${systemMode ? "—" : `${b.wearing ? "已佩戴" : "未佩戴"} · ${esc(b.noise_mode || "未知")}`}</div></div>
    <div class="row"><div class="label">降噪切换</div><div class="grow chips">
      <button data-act="noise" data-v="anc" class="chip" ${bridgeOnlyDisabled}>降噪</button>
      <button data-act="noise" data-v="transparency" class="chip" ${bridgeOnlyDisabled}>通透</button>
      <button data-act="noise" data-v="off" class="chip" ${bridgeOnlyDisabled}>关闭</button>
    </div></div>
  </div>

  <div class="card">
    <h2>协议参数</h2>
    <p class="hint">头部追踪的传感器特性号随固件不同：AirPods Pro 2 用 14，Pro 3 固件会拒绝 14 而接受 16。改完点保存。</p>
    <div class="row"><div class="label">耳机地址</div><div class="grow">
      <input type="text" data-field="airpods.device_address" value="${esc(cfg.airpods.device_address ?? "")}" placeholder="留空 = 自动选已连接的 AirPods（AA:BB:CC:DD:EE:FF）" style="width:100%" />
    </div></div>
    <div class="row"><div class="label">头姿特性号</div><div class="grow">
      <input type="number" data-field="airpods.head_tracking_feature" value="${cfg.airpods.head_tracking_feature}" min="0" max="255" style="width:90px" />
      <label class="switch" style="margin-left:12px">
        <input type="checkbox" data-field="airpods.head_gestures_enabled" ${cfg.airpods.head_gestures_enabled ? "checked" : ""} />
        <span></span>
      </label>
      <span style="margin-left:8px;color:var(--muted)">启用点头 / 摇头识别</span>
    </div></div>
    <div class="row"><div class="label">头部追踪</div><div class="grow">
      <button data-act="head-on" ${bridgeOnlyDisabled}>开始</button>
      <button data-act="head-off" ${bridgeOnlyDisabled}>停止</button>
      <span style="margin-left:8px;color:var(--muted)">需真实桥接后端</span>
    </div></div>
    <div class="row"><div class="label">低电量阈值</div><div class="grow">
      <input type="number" data-field="airpods.low_battery_threshold" value="${cfg.airpods.low_battery_threshold}" min="0" max="100" style="width:90px" />
      <span style="margin-left:8px;color:var(--muted)">低于该值宠物进入慌张状态</span>
    </div></div>
  </div>

  <div class="card">
    <h2>宠物与系统</h2>
    <div class="row"><div class="label">键盘输入</div><div class="grow">
      <button data-act="keyboard-access" ${keyboardAllowed ? "hidden" : ""}>开启输入监控</button>
      <span id="keyboard-status">${keyboardStatus()}</span>
    </div></div>
    <div class="row"><div class="label">避让与缩放</div><div class="grow">
      鼠标进入主体时工位会立即移开。将指针放在窗口外圈，可双指捏合缩放或按住拖动
    </div></div>
    <div class="row"><div class="label">悬停变淡</div><div class="grow">
      <label class="switch"><input type="checkbox" data-field="pet.dim_on_hover" ${cfg.pet.dim_on_hover ? "checked" : ""} /><span></span></label>
      <span style="margin-left:10px;color:var(--muted)">指针悬停时变淡，移开后恢复</span>
    </div></div>
    <div class="row"><div class="label">惰性跟随</div><div class="grow">
      <label class="switch"><input type="checkbox" data-field="pet.follow_pointer" ${cfg.pet.follow_pointer ? "checked" : ""} /><span></span></label>
      <span style="margin-left:10px;color:var(--muted)">F10 切换。鼠标移远并停稳后，宠物才会跑过去坐下</span>
    </div></div>
    <div class="row"><div class="label">自由游走</div><div class="grow">
      <label class="switch"><input type="checkbox" data-field="pet.wander_enabled" ${cfg.pet.wander_enabled ? "checked" : ""} /><span></span></label>
      <span style="margin-left:10px;color:var(--muted)">在闲暇时自动换位置</span>
    </div></div>
    <div class="row"><div class="label">游走速度</div><div class="grow">
      <input type="number" data-field="pet.wander_speed" value="${cfg.pet.wander_speed}" min="5" max="200" step="1" style="width:90px" />
      <span style="margin-left:8px;color:var(--muted)">像素 / 秒</span>
    </div></div>
    <div class="row"><div class="label">开机自启</div><div class="grow">
      <label class="switch"><input type="checkbox" data-field="launch_at_login" ${cfg.launch_at_login ? "checked" : ""} /><span></span></label>
      <span style="margin-left:10px;color:var(--muted)">写入 LaunchAgent，登录后常驻菜单栏</span>
    </div></div>
  </div>`;
}

function gesturesTab(): string {
  const profile = activeProfile();
  const chips = cfg.profiles
    .map(
      (p) =>
        `<button class="chip ${p.id === cfg.active_profile ? "active" : ""}" data-act="use-profile" data-v="${esc(p.id)}">${esc(p.name)}</button>`,
    )
    .join("");

  const groups = new Map<string, { id: string; label: string }[]>();
  for (const t of meta.triggers) {
    if (!groups.has(t.group)) groups.set(t.group, []);
    groups.get(t.group)!.push({ id: t.id, label: t.label });
  }

  let rows = "";
  for (const [group, items] of groups) {
    rows += `<div class="bind-group-title">${esc(group)}</div>`;
    for (const item of items) {
      const b = bindingOf(profile, item.id);
      const kind = b?.action.kind ?? "none";
      const arg = b?.action.arg ?? "";
      const enabled = b?.enabled ?? false;
      const actionMeta = meta.actions.find((a) => a.kind === kind);
      rows += `
        <div class="bind-row" data-trigger="${esc(item.id)}">
          <div class="t-label">${esc(item.label)}${enabled && kind !== "none" ? '<span class="tag-on">已绑定</span>' : ""}</div>
          <select data-bind="kind">
            ${meta.actions
              .map(
                (a) =>
                  `<option value="${esc(a.kind)}" ${a.kind === kind ? "selected" : ""}>${esc(a.label)}</option>`,
              )
              .join("")}
          </select>
          <input type="text" data-bind="arg" value="${esc(String(arg))}" placeholder="${esc(actionMeta?.needs_arg ? actionMeta.arg_hint : "—")}" ${actionMeta?.needs_arg ? "" : "disabled"} />
          <label class="switch"><input type="checkbox" data-bind="enabled" ${enabled ? "checked" : ""} /><span></span></label>
        </div>`;
    }
  }

  return `
  <div class="card">
    <h2>配置档案</h2>
    <p class="hint">每套档案是一组"手势 → Mac 操作"的映射。切换档案立即生效，绑定改动点右下角保存。</p>
    <div class="row"><div class="label">切换</div><div class="grow chips">${chips}
      <button class="chip" data-act="new-profile">＋ 新建</button>
      <button class="chip" data-act="del-profile" style="color:var(--danger)">删除当前</button>
    </div></div>
    <div class="row"><div class="label">档案名称</div><div class="grow">
      <input type="text" data-act="profile-name" value="${esc(profile.name)}" style="width:220px" />
      <span style="margin-left:10px;color:var(--muted)">id: ${esc(profile.id)}</span>
    </div></div>
  </div>

  <div class="card">
    <h2>手势绑定</h2>
    <p class="hint">左列为触发器，中间选 Mac 动作，右侧填写参数（App 名称 / 音量 / 脚本），最右是启用开关。</p>
    ${rows}
  </div>

  <div class="card">
    <h2>保存 / 调试</h2>
    <div class="row"><div class="label">写入配置</div><div class="grow">
      <button class="primary" data-act="save">保存配置</button>
      <button data-act="sim" data-v="stem_single">模拟单击</button>
      <button data-act="sim" data-v="stem_double">模拟双击</button>
      <button data-act="sim" data-v="wear">模拟戴上</button>
      <button data-act="sim" data-v="unwear">模拟摘下</button>
      <button data-act="sim" data-v="low_battery">模拟低电量</button>
    </div></div>
  </div>`;
}

function logsTab(): string {
  return `
  <div class="card" style="padding-bottom:12px">
    <h2>运行日志</h2>
    <p class="hint">记录连接、协议帧、手势与动作执行结果，用于协议调试。</p>
    <div class="log-toolbar">
      <button data-act="clear-logs">清空</button>
      <button data-act="sim" data-v="battery">模拟电量</button>
      <button data-act="sim" data-v="noise_anc">模拟切降噪</button>
      <button data-act="sim" data-v="noise_transparency">模拟切通透</button>
      <span style="color:var(--muted)">最近 800 条滚动保留</span>
    </div>
    <div class="log-list" id="log-list"></div>
  </div>`;
}

function render() {
  const shell = document.getElementById("app")!;
  const tabs: [string, string][] = [
    ["appearance", "外观"],
    ["gestures", "手势方案"],
    ["device", "连接与协议"],
    ["logs", "日志"],
  ];

  const views = { appearance: appearanceTab, gestures: gesturesTab, device: deviceTab, logs: logsTab };
  const body = views[activeTab]();

  shell.innerHTML = `
    <div class="shell">
      <div class="topbar">
        <h1>DeskPet</h1>
        <div class="spacer"></div>
        ${pill()}
      </div>
      <div class="tabs">
        ${tabs
          .map(
            ([k, label]) =>
              `<button class="tab ${activeTab === k ? "active" : ""}" data-tab="${k}">${label}</button>`,
          )
          .join("")}
      </div>
      <div class="content" id="content">${body}</div>
    </div>
    <div class="toast" id="toast"></div>`;

  if (activeTab === "logs") {
    void loadLogs();
  }
}

function appendLog(entry: LogEntry) {
  const list = document.getElementById("log-list");
  if (!list) return;
  const line = document.createElement("div");
  line.className = `log-line ${entry.level}`;
  line.innerHTML = `<span class="t">${esc(entry.ts)}</span><span class="s">[${esc(entry.source)}]</span><span class="m">${esc(entry.message)}</span>`;
  list.appendChild(line);
  while (list.childElementCount > 800) list.removeChild(list.firstChild!);
  list.scrollTop = list.scrollHeight;
}

async function loadLogs() {
  const list = document.getElementById("log-list");
  if (!list) return;
  const entries = await invoke<LogEntry[]>("get_logs");
  list.innerHTML = "";
  for (const e of entries) appendLog(e);
}

// ---------------------------------------------------------------- 事件

async function handleAction(act: string, v: string | undefined, el: HTMLElement) {
  switch (act) {
    case "pet-model": {
      if (!isPetModel(v) || cfg.pet.model === v) break;
      try {
        await invoke("set_pet_model", { model: v });
        cfg.pet.model = v;
        if (activeTab === "appearance") render();
      } catch (error) {
        toast(String(error));
      }
      break;
    }
    case "show-desktop-pet":
      try {
        await invoke("set_pet_visible", { visible: true });
      } catch (error) {
        toast(`无法打开桌面宠物：${String(error)}`);
      }
      break;
    case "keyboard-access": {
      try {
        keyboardAllowed = await invoke<boolean>("request_keyboard_input");
        refreshKeyboardStatus();
      } catch (error) {
        toast(String(error));
      }
      break;
    }
    case "backend": {
      cfg.airpods.backend = v || "auto";
      await persist();
      render();
      break;
    }
    case "bt-start":
      await invoke("bt_start", { backend: cfg.airpods.backend });
      toast("已请求启动后端");
      break;
    case "bt-stop":
      await invoke("bt_stop");
      toast("后端已停止");
      break;
    case "noise":
      await invoke("bt_set_noise_mode", { mode: v });
      toast(`切换降噪：${v}`);
      break;
    case "head-on":
      await invoke("bt_head_tracking", { enable: true });
      toast("已请求开始头部追踪");
      break;
    case "head-off":
      await invoke("bt_head_tracking", { enable: false });
      toast("已请求停止头部追踪");
      break;
    case "use-profile":
      cfg.active_profile = v!;
      await invoke("set_active_profile", { id: v });
      render();
      toast("已切换档案");
      break;
    case "new-profile": {
      const id = `p${Date.now().toString(36)}`;
      cfg.profiles.push({
        id,
        name: `新方案 ${cfg.profiles.length + 1}`,
        bindings: meta.triggers.map((t) => ({
          trigger: t.id,
          action: { kind: "none", arg: null },
          enabled: false,
        })),
      });
      await invoke("upsert_profile", { profile: cfg.profiles[cfg.profiles.length - 1] });
      cfg.active_profile = id;
      await invoke("set_active_profile", { id });
      render();
      toast("已新建档案");
      break;
    }
    case "del-profile": {
      const profile = activeProfile();
      if (cfg.profiles.length <= 1) {
        toast("至少保留一套档案");
        return;
      }
      try {
        await invoke("delete_profile", { id: profile.id });
        cfg.profiles = cfg.profiles.filter((p) => p.id !== profile.id);
        cfg.active_profile = cfg.profiles[0].id;
        render();
        toast("已删除");
      } catch (e) {
        toast(String(e));
      }
      break;
    }
    case "save":
      await persist();
      toast("配置已保存");
      break;
    case "clear-logs":
      await invoke("clear_logs");
      render();
      break;
    case "sim":
      await invoke("simulate_event", { kind: v });
      toast(`已注入事件：${v}`);
      break;
    default:
      break;
  }
  void el;
}

async function persist() {
  await invoke("save_config", { cfg });
}

function refreshKeyboardStatus() {
  const message = document.getElementById("keyboard-status");
  const button = document.querySelector<HTMLButtonElement>('[data-act="keyboard-access"]');
  if (!message || !button) return;
  button.hidden = keyboardAllowed;
  message.textContent = keyboardStatus();
}

function keyboardStatus() {
  return keyboardAllowed
    ? "macOS 已允许输入监控"
    : "跨应用键盘和滚轮联动需要允许 DeskPet 使用 macOS「输入监控」";
}

function bindEvents() {
  window.addEventListener("focus", () => {
    void invoke<boolean>("keyboard_input_allowed").then((allowed) => {
      keyboardAllowed = allowed;
      refreshKeyboardStatus();
    }).catch(() => {});
  });
  document.addEventListener("click", (ev) => {
    const target = ev.target as HTMLElement;
    const tab = target.closest<HTMLElement>("[data-tab]");
    if (tab) {
      activeTab = tab.dataset.tab as typeof activeTab;
      render();
      return;
    }
    const actEl = target.closest<HTMLElement>("[data-act]");
    if (actEl && actEl.dataset.act) {
      void handleAction(actEl.dataset.act, actEl.dataset.v, actEl);
    }
  });

  document.addEventListener("change", (ev) => {
    const el = ev.target as HTMLInputElement | HTMLSelectElement;

    // 绑定行
    const row = el.closest<HTMLElement>(".bind-row");
    if (row && el.dataset.bind) {
      const profile = activeProfile();
      const trigger = row.dataset.trigger!;
      let b = bindingOf(profile, trigger);
      if (!b) {
        b = { trigger, action: { kind: "none" }, enabled: false };
        profile.bindings.push(b);
      }
      const field = el.dataset.bind;
      if (field === "kind") {
        b.action.kind = el.value;
        if (el.value !== "none") b.enabled = true;
        render();
        return;
      }
      if (field === "arg") {
        b.action.arg = el.value || null;
        return;
      }
      if (field === "enabled") {
        b.enabled = (el as HTMLInputElement).checked;
        render();
        return;
      }
    }

    // 档案名
    if (el.dataset.act === "profile-name") {
      activeProfile().name = el.value;
      return;
    }

    // 通用字段
    const field = el.dataset.field;
    if (field) {
      let value: any = el.value;
      if (el.type === "checkbox") value = (el as HTMLInputElement).checked;
      else if (el.type === "number") value = Number(el.value);
      if (field === "airpods.device_address" && value === "") value = null;
      setByPath(cfg, field, value);
      void persist().catch(async (error) => {
        const saved = await invoke<AppConfig>("get_config").catch(() => undefined);
        if (saved) {
          cfg = saved;
          render();
        }
        toast(`保存设置失败：${error}`);
      });
    }
  });

  listen<LogEntry>("app://log", (e) => appendLog(e.payload)).catch(() => {});
  listen<AppConfig["pet"]>("pet://config", ({ payload }) => {
    cfg.pet.scale = payload.scale;
    for (const field of ["follow_pointer", "dim_on_hover"] as const) {
      cfg.pet[field] = payload[field];
      const control = document.querySelector<HTMLInputElement>(`[data-field="pet.${field}"]`);
      if (control) control.checked = payload[field];
    }
    if (isPetModel(payload.model) && cfg.pet.model !== payload.model) {
      cfg.pet.model = payload.model;
      if (activeTab === "appearance") render();
    }
  }).catch(() => {});
  listen<AirPodsView>("airpods://state", (e) => {
    view = e.payload;
    const old = document.getElementById("pill");
    if (old) old.outerHTML = pill();
    if (activeTab === "device") render();
  }).catch(() => {});
}

export async function mount() {
  [cfg, meta, view, keyboardAllowed] = await Promise.all([
    invoke<AppConfig>("get_config"),
    invoke<Meta>("get_meta"),
    invoke<AirPodsView>("get_airpods_state"),
    invoke<boolean>("keyboard_input_allowed").catch(() => false),
  ]);
  render();
  bindEvents();

  // 保证每套档案都覆盖全部触发器，方便渲染
  for (const p of cfg.profiles) {
    for (const t of meta.triggers) {
      if (!p.bindings.find((b) => b.trigger === t.id)) {
        p.bindings.push({ trigger: t.id, action: { kind: "none", arg: null }, enabled: false });
      }
    }
  }
}
