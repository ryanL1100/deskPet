import { followArt } from "./pet-follow-art";
import { petAsset, type PetModel } from "./pet-models";

type Art = typeof followArt[PetModel];
type Anchor = { x: number; y: number };
type Atlas = { image: HTMLImageElement; art: Art; ready: boolean };
type Motion = { left: boolean; speed: number };

const RUN_SCALE = 0.68;

const tricks = [
  { kind: "roll", seconds: 0.66 },
  { kind: "blink", seconds: 0.50 },
  { kind: "dash", seconds: 0.70 },
  { kind: "slide", seconds: 0.85 },
  { kind: "fly", seconds: 1.30 },
] as const;

function ease(t: number) {
  const bounded = Math.max(0, Math.min(1, t));
  return bounded * bounded * (3 - 2 * bounded);
}

export function createPetFollow(width: number, height: number) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) throw new Error("DeskPet follow canvas unavailable");
  const ctx = context;
  canvas.className = "pet-follow-frames";
  canvas.style.opacity = "0";
  const atlases = new Map<PetModel, Atlas>();
  let current: Atlas | undefined;
  let requested: PetModel | undefined;
  let anchor: Anchor | undefined;
  let phase = 0;
  let left = false;
  let turnSince: number | undefined;
  let previousTime = 0;
  let stoppedAt: number | undefined;
  let nextTrickAt = Infinity;
  let trick: (typeof tricks)[number] | undefined;
  let trickStarted = 0;
  let trickQueue = [...tricks];
  let lastTrick: typeof trick;

  function prepare(model: PetModel) {
    if (requested === model) return;
    requested = model;
    if (!atlases.has(model)) {
      const art = followArt[model];
      const image = new Image();
      const atlas = { art, image, ready: false };
      image.onload = () => {
        atlas.ready = image.naturalWidth === art.width * art.columns
          && image.naturalHeight >= art.height * Math.ceil(art.head.length / art.columns);
        if (!atlas.ready) console.warn("DeskPet follow frame dimensions do not match", model);
      };
      image.onerror = () => console.warn("DeskPet could not load follow frames", model);
      image.src = petAsset(model, "follow/frames.png");
      atlases.set(model, atlas);
    }
    // Keep the active and requested sprites decoded during a character switch.
    for (const [id, atlas] of atlases) {
      if (id !== model && atlas !== current) atlases.delete(id);
    }
  }

  function setResolution(ratio: number) {
    const w = Math.ceil(width * ratio);
    const h = Math.ceil(height * ratio);
    if (canvas.width === w && canvas.height === h) return;
    canvas.width = w;
    canvas.height = h;
    ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
    ctx.imageSmoothingQuality = "high";
  }

  function paint(atlas: Atlas, frame: number, visible: number, now: number, squash = 1) {
    const { art, image } = atlas;
    const fit = Math.min(174 / art.width, 145 / art.height) * RUN_SCALE;
    const direction = left ? -1 : 1;
    const progress = trick ? Math.min(1, (now - trickStarted) / trick.seconds) : 0;
    const peak = Math.sin(Math.PI * progress);
    let x = width / 2;
    let y = height - 37 * RUN_SCALE + (art.height / 2 - art.floor) * fit;
    let angle = 0;
    let stretch = 1;
    let alpha = 1;
    switch (trick?.kind) {
      case "roll":
        angle = direction * 2 * Math.PI * ease(progress);
        y -= 17 * peak;
        x += direction * 11 * peak;
        break;
      case "blink":
        alpha = 1 - .56 * peak ** 6;
        x += direction * 17 * ease(progress) * peak;
        break;
      case "dash":
        stretch += .12 * peak;
        squash -= .06 * peak;
        x += direction * 17 * peak;
        break;
      case "slide":
        angle = direction * -.22 * peak;
        squash -= .16 * peak;
        y += 5 * peak;
        x += direction * 13 * peak;
        break;
      case "fly":
        frame = Math.min(art.count - 1, Math.round(frame * (1 - peak) + art.air * peak));
        y -= 18 * peak;
        angle = direction * -.15 * peak;
        break;
    }
    const scaleX = fit * direction * stretch;
    const scaleY = fit * squash;
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.scale(scaleX, scaleY);
    ctx.globalAlpha = alpha;
    ctx.drawImage(
      image, (frame % art.columns) * art.width, Math.floor(frame / art.columns) * art.height,
      art.width, art.height, -art.width / 2, -art.height / 2, art.width, art.height,
    );
    ctx.restore();
    canvas.style.opacity = String(visible);

    const [headX, headY] = art.head[frame];
    const dx = (headX - art.width / 2) * scaleX;
    const dy = (headY - art.height / 2) * scaleY;
    anchor = {
      x: x + dx * Math.cos(angle) - dy * Math.sin(angle),
      y: Math.max(31, y + dx * Math.sin(angle) + dy * Math.cos(angle) - 5),
    };
  }

  return {
    canvas,
    prepare,
    setResolution,
    get anchor() { return anchor; },
    draw(model: PetModel, now: number, motion?: Motion) {
      const dt = previousTime ? Math.min(now - previousTime, .09) : 0;
      previousTime = now;
      if (motion) {
        prepare(model);
        const wanted = atlases.get(model);
        if (wanted?.ready && (wanted !== current || stoppedAt !== undefined)) {
          if (wanted !== current) {
            current = wanted;
            phase = 0;
            left = motion.left;
            turnSince = undefined;
          }
          stoppedAt = undefined;
          trick = undefined;
          nextTrickAt = now + 2.0 + Math.random() * 1.5;
        }
        if (!current) return 1;
        if (motion.left !== left) {
          turnSince ??= now;
          if (now - turnSince >= .035) left = motion.left;
        } else {
          turnSince = undefined;
        }
        if (trick && now - trickStarted >= trick.seconds) {
          trick = undefined;
          nextTrickAt = now + 4.5 + Math.random() * 4.0;
        }
        if (!trick && now >= nextTrickAt && motion.speed >= 85) {
          if (trickQueue.length === 0) trickQueue = tricks.filter((item) => item !== lastTrick);
          const choice = Math.floor(Math.random() * trickQueue.length);
          [trick] = trickQueue.splice(choice, 1);
          lastTrick = trick;
          trickStarted = now;
        }
        const playback = .82 + Math.min(1, motion.speed / 760) * .43;
        phase = (phase + dt * playback / current.art.seconds) % 1;
        paint(current, Math.floor(phase * current.art.count), 1, now);
        return 0;
      }

      if (!current) return 1;
      stoppedAt ??= now;
      trick = undefined;
      const age = now - stoppedAt;
      if (age >= 1) {
        canvas.style.opacity = "0";
        current = undefined;
        anchor = undefined;
        return 1;
      }
      const landing = ease(age / .34);
      const walkOut = phase + (1 - phase) * landing;
      const deskOpacity = ease((age - .34) / .66);
      const frame = landing >= 1 ? current.art.rest : Math.min(current.art.count - 1, Math.floor(walkOut * current.art.count));
      const squash = 1 - current.art.squash * Math.sin(landing * Math.PI);
      paint(current, frame, 1 - deskOpacity, now, squash);
      return deskOpacity;
    },
    reset() {
      current = undefined;
      anchor = undefined;
      stoppedAt = undefined;
      previousTime = 0;
      canvas.style.opacity = "0";
    },
  };
}
