import "./pet.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { physicalKeyCode } from "./input-props";
import { isPetModel } from "./pet-models";
import type { createPetScene, PetModel, PetMood } from "./pet-scene";

type Mood = PetMood;
type FollowMotion = { left: boolean; speed: number };
type PointerFeedback = { dx: number; dy: number; speed: number; buttons: number; scroll: number };
type PetSettings = {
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
  let followPointer = false;
  let powered = true;
  let dimOnHover = false;
  let hovered = false;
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
        updateHoverAppearance();
        break;
      case "preview":
        if (pinching) preview = update;
        break;
      case "end":
        pinching = false;
        updateHoverAppearance();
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
      updateHoverAppearance();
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
      sceneHost.replaceChildren(renderer.canvas, renderer.settledCanvas, renderer.followCanvas);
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

  function frame(now: number) {
    if (preview) {
      setStage(preview.scale, preview.x, preview.y);
      preview = undefined;
    }

    const inactive = now - lastInteraction > 45_000;
    const busy = now < busyUntil;
    const mood = !powered ? "sleep" : transient && now < transient.until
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
          followEnabled: followPointer,
          idleSeconds: (now - lastInteraction) / 1000,
          canTakeBreak: powered && !inactive && !busy && now >= livelyUntil && !(transient && now < transient.until),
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

    requestAnimationFrame(frame);
  }

  function applyMood(mood: Mood, duration?: number) {
    if (!powered) return;
    if (duration) {
      transient = { mood, until: performance.now() + duration };
    } else {
      baseMood = mood;
    }
  }

  function showBubble(text: string) {
    if (!powered || !text) return;
    bubbleEl.textContent = text;
    bubbleEl.classList.add("show");
    clearTimeout(bubbleTimer);
    bubbleTimer = window.setTimeout(() => bubbleEl.classList.remove("show"), 2800);
  }

  function updatePower(next: boolean, now: number) {
    powered = next;
    stage.classList.toggle("powered-off", !powered);
    lastInteraction = now;
    livelyUntil = busyUntil = 0;
    baseMood = "idle";
    transient = undefined;
    following = undefined;
    recentKeys.length = 0;
    keyBubbles.replaceChildren();
    keyPopups.clear();
    runningKeyBubble = undefined;
    clearTimeout(bubbleTimer);
    bubbleEl.classList.remove("show");
    bubbleEl.textContent = "";
    updateHoverAppearance();
    lastDraw = -Infinity;
    void invoke("set_pet_power", { powered }).catch((error) => console.warn("DeskPet power update failed", error));
  }

  // ---------- 交互 ----------
  function tapKey(code: number, now: number) {
    if (!powered) return;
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
    if (!powered) return;
    const renderer = activeScene();
    if (renderer) renderer.pointer(buttons, scroll, now / 1000);
  }

  function controlAt(e: MouseEvent) {
    const rect = sceneHost.getBoundingClientRect();
    const control = activeScene()?.hit(
      (e.clientX - rect.x) / rect.width * 2 - 1,
      1 - (e.clientY - rect.y) / rect.height * 2,
    );
    return powered || (control?.type === "prop" && control.prop === "lamp") ? control : undefined;
  }

  function isPetEdge(event: MouseEvent) {
    const { innerWidth: width, innerHeight: height } = window;
    const { clientX: x, clientY: y } = event;
    // Match petBody in the native pinch handler.
    const edge = Math.min(width, height) * 0.12;
    return x < edge || x >= width - edge || y < edge || y >= height - edge;
  }

  app.addEventListener("pointermove", (event) => {
    const edge = !pinching && isPetEdge(event);
    app.classList.toggle("pet-edge-hovered", edge);
    app.classList.toggle("pet-prop-hovered", !pinching && !edge && controlAt(event)?.type === "prop");
    updateHoverAppearance();
  });
  app.addEventListener("pointerleave", () => {
    app.classList.remove("pet-edge-hovered", "pet-prop-hovered");
    updateHoverAppearance();
  });

  app.addEventListener("pointerdown", async (e) => {
    if (pinching || !(e.target instanceof Node)) return;
    const edge = isPetEdge(e);
    const now = performance.now();
    const control = !edge && actor.contains(e.target) ? controlAt(e) : undefined;
    if (control) {
      if (control.type === "prop" && e.button !== 0) return;
      e.preventDefault();
      lastLocalClick = lastInteraction = now;
      if (control.type === "key") tapKey(control.code, now);
      else if (control.type === "mouse") tapMouse(control.mask, 0, now);
      else {
        const next = activeScene()?.interact(control.prop, now / 1000);
        if (typeof next === "boolean") updatePower(next, now);
      }
      return;
    }
    if (e.button !== 0 || !(edge || petEl.contains(e.target))) return;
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
    if (!powered) return;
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
    if (!powered) return;
    const now = performance.now();
    if (payload.buttons || payload.scroll || Math.hypot(payload.dx, payload.dy) >= 3) lastInteraction = now;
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
    if (typeof cfg.dim_on_hover === "boolean") {
      dimOnHover = cfg.dim_on_hover;
      updateHoverAppearance();
    }
    if (typeof cfg.follow_pointer === "boolean") {
      const changed = followPointer !== cfg.follow_pointer;
      followPointer = cfg.follow_pointer;
      stage.classList.toggle("follow-enabled", followPointer);
      if (!followPointer) following = undefined;
      updateHoverAppearance();
      if (changed && configReady && shown) showBubble(followPointer ? "鼠标跟随已开启" : "鼠标跟随已关闭");
    }
    if (isPetModel(cfg.model) && cfg.model !== model) setModel(cfg.model);
  }

  function updateHoverAppearance() {
    stage.classList.toggle("hover-dimmed", powered && shown && dimOnHover && hovered && !pinching && !followPointer
      && !app.classList.contains("pet-prop-hovered"));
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
    following = powered && shown && followPointer ? (payload ?? undefined) : undefined;
    if (following) {
      for (const bubble of keyPopups.values()) bubble.remove();
      keyPopups.clear();
    }
    updateHoverAppearance();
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

  requestAnimationFrame(frame);
}
