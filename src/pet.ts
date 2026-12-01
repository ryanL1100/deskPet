import "./pet.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { currentMonitor, getCurrentWindow, PhysicalPosition } from "@tauri-apps/api/window";
import { physicalKeyCode } from "./input-props";
import { isPetModel } from "./pet-models";
import type { createPetScene, PetModel, PetMood } from "./pet-scene";

type Mood = PetMood;
type FollowMotion = { left: boolean; speed: number };
type PointerFeedback = { dx: number; dy: number; speed: number; buttons: number; scroll: number };
type PetSettings = {
  wander_speed?: number;
  wander_enabled?: boolean;
  follow_pointer?: boolean;
  dim_on_hover?: boolean;
  model?: PetModel;
  scale?: number;
};
type Pinch = CustomEvent<
  { phase: "start" } |
  { phase: "preview"; scale: number; x: number; y: number } |
  { phase: "end"; scale: number }
>;

const PET_MARKUP = `
  <div class="pet-stage">
    <div class="bubble" id="bubble"></div>
    <div class="pet-actor" id="pet-actor">
      <div class="pet-3d" aria-hidden="true"></div>
      <div class="key-bubbles" aria-hidden="true"></div>
      <div class="pet" id="pet" data-mood="idle">
        <div class="zzz" aria-hidden="true"><span>z</span><span>z</span><span>z</span></div>
      </div>
    </div>
  </div>
`;

export function mount() {
  const app = document.getElementById("app")!;
  app.classList.add("pet-window");
  app.innerHTML = PET_MARKUP;

  const win = getCurrentWindow();
  const stage = app.querySelector<HTMLElement>(".pet-stage")!;
  const petEl = document.getElementById("pet") as HTMLDivElement;
  const actor = document.getElementById("pet-actor")!;
  const bubbleEl = document.getElementById("bubble") as HTMLDivElement;
  const sceneHost = actor.querySelector<HTMLElement>(".pet-3d")!;
  const keyBubbles = actor.querySelector<HTMLElement>(".key-bubbles")!;

  let model: PetModel = "black-cat";
  let scene: ReturnType<typeof createPetScene> | undefined;
  let sceneLoading = false;
  let configReady = false;
  let shown = false;
  let lastDraw = -Infinity;
  let lastLocalClick = -1000;
  let lastWheel = -1000;
  const lastKey = new Map<number, { time: number; local: boolean }>();
  const keyPopups = new Map<number, HTMLSpanElement>();
  let runningKeyBubble: HTMLSpanElement | undefined;
  let posX = 10;
  let posY = 31;
  let tgtX = posX;
  let tgtY = posY;
  let speed = 42;
  let wander = true;
  let followPointer = false;
  let dimOnHover = false;
  let hovered = false;
  let pauseUntil = 0;
  let baseMood: Mood = "idle";
  let transient: { mood: Mood; until: number } | undefined;
  let bubbleTimer: number | undefined;
  let lastInteraction = performance.now();
  let livelyUntil = 0;
  let busyUntil = 0;
  const recentKeys: number[] = [];
  let stageScale = 1;
  let pinching = false;
  let following: FollowMotion | undefined;
  let preview: { scale: number; x: number; y: number } | undefined;

  function setStage(scale: number, x = 0, y = 0) {
    stageScale = scale;
    stage.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
  }

  function fitStage() {
    if (pinching) return;
    const ratio = Math.min(window.innerWidth / 280, window.innerHeight / 252);
    if (ratio <= 0) return;
    if (ratio !== stageScale) setStage(ratio);
    if (scene?.setResolution(stageScale)) lastDraw = -Infinity;
  }

  window.addEventListener("resize", fitStage);
  window.addEventListener("deskpet-pinch", (event) => {
    const update = (event as Pinch).detail;
    lastInteraction = performance.now();
    switch (update.phase) {
      case "start":
        pinching = true;
        updateFollowAppearance();
        break;
      case "preview":
        if (pinching) preview = update;
        break;
      case "end":
        pinching = false;
        updateFollowAppearance();
        preview = undefined;
        setStage(update.scale);
        scene?.setResolution(stageScale);
        lastDraw = -Infinity;
        void invoke("save_pet_scale", { scale: update.scale })
          .catch((error) => console.warn("DeskPet could not save zoom", error));
        break;
    }
  });
  window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    .addEventListener("change", function updateDisplayDensity() {
      fitStage();
      window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
        .addEventListener("change", updateDisplayDensity, { once: true });
    }, { once: true });
  fitStage();

  function setModel(next: PetModel) {
    model = next;
    scene?.prepareModel(next);
  }

  function setVisibility(visible: boolean) {
    shown = visible;
    updateHoverAppearance();
    if (!shown) {
      following = undefined;
      scene?.resetFollow();
      updateFollowAppearance();
    }
    if (!visible) return;
    lastDraw = -Infinity;
    if (scene || sceneLoading) return;
    sceneLoading = true;
    void import("./pet-scene").then(({ createPetScene }) => {
      const renderer = createPetScene(sceneHost.clientWidth, sceneHost.clientHeight);
      renderer.setResolution(stageScale);
      renderer.canvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault();
        actor.classList.remove("rendering-3d");
      });
      renderer.canvas.addEventListener("webglcontextrestored", () => {
        lastDraw = -Infinity;
      });
      renderer.prepareModel(model);
      sceneHost.replaceChildren(renderer.canvas, renderer.followCanvas);
      scene = renderer;
      lastDraw = -Infinity;
    }).catch((error) => console.warn("DeskPet 3D setup failed", error))
      .finally(() => { sceneLoading = false; });
  }

  function activeScene() {
    return actor.classList.contains("rendering-3d") ? scene : undefined;
  }

  let visibilityRevision = 0;
  void listen<boolean>("pet://visibility", ({ payload }) => {
    visibilityRevision++;
    setVisibility(payload);
  }).then(async () => {
    const revision = visibilityRevision;
    const visible = await win.isVisible();
    if (revision === visibilityRevision) setVisibility(visible);
  }).catch((error) => console.warn("DeskPet visibility unavailable", error));

  function bounds() {
    const w = stage.offsetWidth;
    const h = stage.offsetHeight;
    const pad = 6;
    return {
      minX: pad,
      maxX: Math.max(pad, w - actor.offsetWidth - pad),
      minY: pad + 14,
      maxY: Math.max(pad + 14, h - actor.offsetHeight - pad),
    };
  }

  function pickTarget() {
    const b = bounds();
    tgtX = b.minX + Math.random() * (b.maxX - b.minX);
    tgtY = b.minY + Math.random() * (b.maxY - b.minY);
  }

  let last = performance.now();
  function frame(now: number) {
    const dt = Math.min(0.06, (now - last) / 1000);
    last = now;
    if (preview) {
      setStage(preview.scale, preview.x, preview.y);
      preview = undefined;
    }

    const inactive = now - lastInteraction > 45_000;
    const busy = now < busyUntil;
    const mood = transient && now < transient.until
      ? transient.mood
      : inactive ? "sleep"
        : busy || now < livelyUntil ? "active"
          : now - lastInteraction < 3000 ? "idle" : baseMood;
    if (petEl.dataset.mood !== mood) petEl.dataset.mood = mood;
    const double = busy && mood === "active";
    if (scene && shown && configReady && (!pinching || lastDraw === -Infinity) && now - lastDraw >= 30) {
      lastDraw = now;
      try {
        if (scene.draw(model, now / 1000, {
          mood,
          busy: double,
          facing: actor.dataset.facing === "left" ? -0.75 : 0.60,
          tracking: following,
          idleSeconds: (now - lastInteraction) / 1000,
          canTakeBreak: !inactive && !busy && now >= livelyUntil && !(transient && now < transient.until),
        })) {
          actor.classList.add("rendering-3d");
          if (runningKeyBubble) {
            const anchor = scene.runningKeyAnchor();
            if (anchor) {
              runningKeyBubble.style.left = `${anchor.x}px`;
              runningKeyBubble.style.top = `${anchor.y}px`;
            }
          }
        }
      } catch (error) {
        console.warn("DeskPet 3D frame failed", error);
        actor.classList.remove("rendering-3d");
        scene = undefined;
        sceneHost.replaceChildren();
      }
    }

    if (shown && wander && !followPointer && !pinching && !inactive && now > pauseUntil) {
      const dx = tgtX - posX;
      const dy = tgtY - posY;
      const dist = Math.hypot(dx, dy);
      if (dist < 2.5) {
        pickTarget();
      } else {
        const step = Math.min(speed * dt, dist);
        posX += (dx / dist) * step;
        posY += (dy / dist) * step;
      }
    }

    actor.style.transform = `translate3d(${posX.toFixed(1)}px, ${posY.toFixed(1)}px, 0)`;
    requestAnimationFrame(frame);
  }

  function applyMood(mood: Mood, duration?: number) {
    if (duration) {
      transient = { mood, until: performance.now() + duration };
    } else {
      baseMood = mood;
    }
  }

  function showBubble(text: string) {
    if (!text) return;
    bubbleEl.textContent = text;
    bubbleEl.classList.add("show");
    clearTimeout(bubbleTimer);
    bubbleTimer = window.setTimeout(() => bubbleEl.classList.remove("show"), 2800);
  }

  // ---------- 窗口在整个屏幕范围内"漫游" ----------
  async function relocate() {
    try {
      const mon = await currentMonitor();
      if (!mon) return;
      const scale = mon.scaleFactor;
      const inner = await win.innerSize();
      const ww = inner.width;
      const wh = inner.height;
      const pad = 28 * scale;
      const minX = mon.position.x + pad;
      const minY = mon.position.y + pad;
      const maxX = mon.position.x + mon.size.width - ww - pad;
      const maxY = mon.position.y + mon.size.height - wh - pad;
      if (maxX <= minX || maxY <= minY) return;
      const x = minX + Math.random() * (maxX - minX);
      const y = minY + Math.random() * (maxY - minY);
      await win.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
    } catch {
      /* 无显示器信息时保持原位 */
    }
  }

  // ---------- 交互 ----------
  function tapKey(code: number, now: number) {
    const renderer = activeScene();
    if (!renderer) return;
    const key = renderer.keyboard(code, now / 1000);
    if (!key) return;
    keyPopups.get(code)?.remove();
    if (key.running && runningKeyBubble) runningKeyBubble.remove();
    const bubble = document.createElement("span");
    bubble.className = "key-float";
    bubble.textContent = key.label;
    bubble.style.left = `${key.x}px`;
    bubble.style.top = `${key.y}px`;
    bubble.addEventListener("animationend", () => {
      bubble.remove();
      if (key.running) {
        if (runningKeyBubble === bubble) runningKeyBubble = undefined;
      } else if (keyPopups.get(code) === bubble) {
        keyPopups.delete(code);
      }
    }, { once: true });
    if (key.running) runningKeyBubble = bubble;
    else keyPopups.set(code, bubble);
    keyBubbles.append(bubble);
  }

  function tapMouse(buttons: number, scroll: number, now: number) {
    const renderer = activeScene();
    if (renderer) renderer.pointer(buttons, scroll, now / 1000);
  }

  function controlAt(e: MouseEvent) {
    const rect = sceneHost.getBoundingClientRect();
    return activeScene()?.hit(
      (e.clientX - rect.x) / rect.width * 2 - 1,
      1 - (e.clientY - rect.y) / rect.height * 2,
    );
  }

  function isPetEdge(event: MouseEvent) {
    const { innerWidth: width, innerHeight: height } = window;
    const { clientX: x, clientY: y } = event;
    // Match petBody in the native pinch and evasion handlers.
    const edge = Math.min(width, height) * 0.12;
    return x < edge || x >= width - edge || y < edge || y >= height - edge;
  }

  app.addEventListener("pointermove", (event) => {
    app.classList.toggle("pet-edge-hovered", !pinching && isPetEdge(event));
  });
  app.addEventListener("pointerleave", () => app.classList.remove("pet-edge-hovered"));

  app.addEventListener("pointerdown", async (e) => {
    if (pinching || !(e.target instanceof Node)) return;
    const edge = isPetEdge(e);
    const now = performance.now();
    const control = !edge && actor.contains(e.target) ? controlAt(e) : undefined;
    if (control) {
      e.preventDefault();
      lastLocalClick = lastInteraction = now;
      if (control.type === "key") tapKey(control.code, now);
      else tapMouse(control.mask, 0, now);
      return;
    }
    if (e.button !== 0 || !(edge || petEl.contains(e.target))) return;
    pauseUntil = now + 1400;
    try {
      await win.startDragging();
    } catch {
      /* 忽略 */
    }
  });

  petEl.addEventListener("dblclick", () => {
    invoke("open_settings").catch(() => {});
  });

  actor.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (!controlAt(e) && e.target instanceof Node && petEl.contains(e.target)) {
      invoke("open_settings").catch(() => {});
    }
  });

  // ---------- 后端事件 ----------
  function handleKey(code: number, local: boolean) {
    const now = performance.now();
    const previous = lastKey.get(code);
    if (previous && previous.local !== local && now - previous.time < 50) return;
    lastKey.set(code, { time: now, local });
    if (shown) tapKey(code, now);
    lastInteraction = now;
    livelyUntil = 0;
    recentKeys.push(now);
    while (recentKeys[0] < now - 1000) recentKeys.shift();
    if (recentKeys.length >= 7) busyUntil = now + 1150;
  }

  window.addEventListener("keydown", (event) => {
    const code = physicalKeyCode(event.code);
    if (!event.repeat && code !== undefined) handleKey(code, true);
  });
  sceneHost.addEventListener("wheel", (event) => {
    if (event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    const now = performance.now();
    if (now - lastWheel > 40) tapMouse(0, -Math.sign(event.deltaY), now);
    lastInteraction = now;
  }, { passive: false });
  listen<number>("pet://key", ({ payload: code }) => handleKey(code, false)).catch(() => {});

  listen<PointerFeedback>("pet://pointer", ({ payload }) => {
    const now = performance.now();
    lastInteraction = now;
    if (Math.abs(payload.dx) >= 1.5) actor.dataset.facing = payload.dx < 0 ? "left" : "right";
    if (payload.speed > 730) livelyUntil = now + 780;
    if (!shown) return;
    if (payload.scroll) {
      lastWheel = now;
      tapMouse(0, payload.scroll, now);
    }
    if (payload.buttons) window.setTimeout(() => {
      if (shown && Math.abs(now - lastLocalClick) > 100) {
        tapMouse(payload.buttons, 0, performance.now());
      }
    }, 46);
  }).catch(() => {});

  function updateConfig(cfg: PetSettings) {
    if (typeof cfg.wander_speed === "number") speed = cfg.wander_speed;
    if (typeof cfg.wander_enabled === "boolean") wander = cfg.wander_enabled;
    if (typeof cfg.dim_on_hover === "boolean") {
      dimOnHover = cfg.dim_on_hover;
      updateHoverAppearance();
    }
    if (typeof cfg.follow_pointer === "boolean") {
      followPointer = cfg.follow_pointer;
      if (!followPointer) following = undefined;
      updateFollowAppearance();
    }
    if (isPetModel(cfg.model) && cfg.model !== model) setModel(cfg.model);
  }

  function updateFollowAppearance() {
    actor.classList.toggle("following-pointer", Boolean(following) && !pinching);
    updateHoverAppearance();
  }

  function updateHoverAppearance() {
    stage.classList.toggle("hover-dimmed", shown && dimOnHover && hovered && !pinching && !following);
  }

  let hoverRevision = 0;
  void listen<boolean>("pet://hover", ({ payload }) => {
    hoverRevision++;
    hovered = payload;
    updateHoverAppearance();
  }).then(async () => {
    const revision = hoverRevision;
    const current = await invoke<boolean>("pet_hovered");
    if (revision === hoverRevision) {
      hovered = current;
      updateHoverAppearance();
    }
  }).catch((error) => console.warn("DeskPet hover state unavailable", error));

  listen<FollowMotion | null>("pet://following", ({ payload }) => {
    following = shown && followPointer ? (payload ?? undefined) : undefined;
    if (following) {
      for (const bubble of keyPopups.values()) bubble.remove();
      keyPopups.clear();
    }
    updateFollowAppearance();
  }).catch((error) => console.warn("DeskPet follow state unavailable", error));

  listen<PetSettings>("pet://config", ({ payload }) => updateConfig(payload)).catch(() => {});

  listen<{ mood: Mood; reason: string }>("pet://mood", (e) => {
    const { mood } = e.payload;
    const duration = mood === "celebrate" ? 2000 : mood === "panic" ? 5200 : undefined;
    applyMood(mood, duration);
  }).catch(() => {});

  listen<{ text: string }>("pet://bubble", (e) => {
    showBubble(e.payload.text);
  }).catch(() => {});

  listen<{ connected: boolean; wearing: boolean; backend: string }>(
    "airpods://state",
    (e) => {
      const { connected, wearing, backend } = e.payload;
      if (!connected || backend === "system") {
        applyMood("idle");
        return;
      }
      applyMood(wearing ? "active" : "sleep");
    },
  ).catch(() => {});

  // ---------- 启动 ----------
  invoke<{ wearing: boolean; connected: boolean }>("get_airpods_state")
    .then((st) => {
      baseMood = st.wearing ? "active" : st.connected ? "idle" : "idle";
      petEl.dataset.mood = baseMood;
    })
    .catch(() => {});

  invoke<{ pet: PetSettings }>("get_config")
    .then(({ pet }) => {
      updateConfig(pet);
      if (!pinching && typeof pet.scale === "number") {
        return invoke("resize_pet", { scale: pet.scale }).then(fitStage);
      }
    })
    .catch((error) => console.warn("DeskPet initial configuration unavailable", error))
    .finally(() => { configReady = true; });

  pickTarget();
  requestAnimationFrame(frame);

  // 每 11 秒有 55% 概率换一个屏幕位置，营造"在桌面上到处跑"
  window.setInterval(() => {
    if (shown && wander && !followPointer && !pinching && performance.now() > pauseUntil
      && performance.now() - lastInteraction < 45_000 && Math.random() < 0.55) void relocate();
  }, 11000);
}
