import * as THREE from "three";
import { createWorkstation, type DeskProp } from "./workstation";
import { petAsset, type PetModel } from "./pet-models";
import { createPetFollow } from "./pet-follow";

export type { PetModel } from "./pet-models";
export type PetMood = "idle" | "active" | "sleep" | "panic" | "celebrate";

type Point = [number, number, number];
type Material = THREE.MeshStandardMaterial;

const PAW_COLORS = {
  "black-cat": "#343447", shiba: "#dc9553", "lop-rabbit": "#e2c5aa",
  "red-panda": "#754a3a", capybara: "#c38b59", "sea-otter": "#a46e4b",
  penguin: "#606b83", fox: "#674034", "snow-leopard": "#d2c3bd", hedgehog: "#cf996b",
  "sugar-glider": "#b28879", alpaca: "#b6a290", seal: "#9aa4b5",
  platypus: "#a07880", elephant: "#9aaac9", chameleon: "#789148",
  "snowy-owl": "#e7d8c9",
  dormouse: "#c98962",
} satisfies Record<PetModel, string>;

const unitSphere = new THREE.SphereGeometry(1, 32, 24);
const materials = new Map<string, Material>();

function material(color: string, roughness = 0.57): Material {
  const key = color + roughness;
  if (!materials.has(key)) materials.set(key, new THREE.MeshStandardMaterial({ color, roughness }));
  return materials.get(key)!;
}

function oval(parent: THREE.Object3D, color: Material, position: Point, size: Point) {
  const mesh = new THREE.Mesh(unitSphere, color);
  mesh.position.set(...position);
  mesh.scale.set(...size);
  parent.add(mesh);
  return mesh;
}

type PetPose = {
  mood: PetMood;
  busy: boolean;
  facing: number;
  tracking?: { left: boolean; speed: number };
  followEnabled?: boolean;
  idleSeconds: number;
  canTakeBreak: boolean;
};

const manualTimings = {
  kettle: { start: 12.9, duration: 4.4 },
  cup: { start: 17.8, duration: 4.7 },
  snack: { start: 23.1, duration: 5.3 },
} satisfies Record<Exclude<DeskProp, "lamp">, { start: number; duration: number }>;

const rigHeading = Math.PI - 0.19;
const restPaws = [
  new THREE.Vector3(-0.27, 0.69, 1.03),
  new THREE.Vector3(0.28, 0.69, 1.05),
];
const up = new THREE.Vector3(0, 1, 0);

const seatTextures = new Map<PetModel, Promise<THREE.Texture>>();
const seatLoader = new THREE.TextureLoader();

function loadSeat(model: PetModel) {
  let texture = seatTextures.get(model);
  if (!texture) {
    texture = seatLoader.loadAsync(petAsset(model, "seat.png")).then((value) => {
      value.colorSpace = THREE.SRGBColorSpace;
      return value;
    });
    seatTextures.set(model, texture);
  }
  return texture;
}

function seatModel(model: PetModel, assistant: boolean) {
  const body = new THREE.Group();
  const head = new THREE.Group();
  head.position.y = model === "capybara" ? 1.29 : 1.37;
  body.add(head);
  const color = material(PAW_COLORS[model]);
  const paws = [-1, 1].map((side) => oval(body, color, [side * 0.27, 0.44, 0.35], [0.15, 0.17, 0.18]));
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
  // Let the chair hide the lower artwork while keeping heads in front of the desk.
  sprite.material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <logdepthbuf_fragment>", `
      #include <logdepthbuf_fragment>
      #ifdef USE_MAP
        gl_FragDepth = clamp(gl_FragCoord.z + (1.0 - smoothstep(0.32, 0.45, vMapUv.y)) * 0.020, 0.0, 1.0);
      #endif
    `);
  };
  const artworkSize = new THREE.Vector2(1, 1);
  sprite.position.set(0, 0.95, -0.05);
  sprite.visible = false;
  body.add(sprite);
  void loadSeat(model).then((texture) => {
    const height = model === "alpaca" ? 1.91 : 1.67;
    const image = texture.image as HTMLImageElement;
    const aspect = image.naturalWidth / image.naturalHeight;
    const width = Math.min(height * aspect, 1.90);
    artworkSize.set(width, width / aspect);
    sprite.material.map = texture;
    sprite.material.needsUpdate = true;
    sprite.visible = true;
  }).catch((error) => console.warn("DeskPet seated artwork unavailable", model, error));
  body.position.set(assistant ? -1.59 : -0.39, assistant ? 0.52 : 0.67, assistant ? 0.50 : 0.62);
  body.rotation.y = rigHeading;
  body.scale.setScalar(assistant ? 0.70 : 0.92);
  const sleeveSize: Point = model === "capybara" ? [0.079, 0.36, 0.089] : [0.11, 0.36, 0.12];
  const sleeves = paws.map((paw) => oval(body, paw.material, [0, 0, 0], sleeveSize));
  body.traverse((node) => {
    if (node instanceof THREE.Mesh) node.castShadow = true;
  });
  // Seated artwork already includes the forelimbs. The rig paws only exist to aim at keys.
  for (const paw of paws) paw.visible = false;
  for (const sleeve of sleeves) sleeve.visible = false;
  return { body, head, paws, model, sprite, artworkSize, sleeves };
}

export function createPetScene(width: number, height: number) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  const settledCanvas = document.createElement("canvas");
  const settledContext = settledCanvas.getContext("2d");
  settledCanvas.className = "pet-settled-frame";
  settledCanvas.hidden = true;
  const follow = createPetFollow(width, height);
  renderer.setSize(width, height);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.20;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene();
  const viewHeight = 5.06 * (height / width) * (1260 / 960);
  const viewWidth = viewHeight * width / height;
  const camera = new THREE.OrthographicCamera(-viewWidth / 2, viewWidth / 2, viewHeight / 2, -viewHeight / 2, 0.1, 50);
  camera.position.set(3.65, 7.84, 8.25);
  camera.lookAt(0.02, 0.91, -0.17);
  camera.updateMatrixWorld();
  scene.add(new THREE.HemisphereLight(0xfff2e1, 0x8b90a9, 1.68));
  const key = new THREE.DirectionalLight(0xffe0bf, 2.35);
  key.position.set(-3.75, 6.4, 4.6);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.bias = -0.00037;
  key.shadow.normalBias = 0.023;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xdce6f6, 1.30);
  rim.position.set(3, 3, -4);
  scene.add(rim);

  const desk = createWorkstation(scene);
  const noteArt = document.createElement("canvas");
  noteArt.width = noteArt.height = 96;
  const noteInk = noteArt.getContext("2d")!;
  noteInk.font = "bold 72px sans-serif";
  noteInk.textAlign = "center";
  noteInk.fillStyle = "#f0c47c";
  noteInk.fillText("♪", 48, 74);
  const noteMap = new THREE.CanvasTexture(noteArt);
  noteMap.colorSpace = THREE.SRGBColorSpace;
  const note = new THREE.Sprite(new THREE.SpriteMaterial({ map: noteMap, transparent: true, depthWrite: false, toneMapped: false }));
  note.scale.setScalar(0.34);
  note.visible = false;
  scene.add(note);
  const models = new Map<PetModel, ReturnType<typeof seatModel>[]>();
  const presses: Array<{ point: THREE.Vector3; time: number } | undefined> = [undefined, undefined];
  let mouseAction: { point: THREE.Vector3; time: number } | undefined;
  let current: ReturnType<typeof seatModel>[] = [];
  let selected: PetModel | undefined;
  let previousTime = 0;
  let busySince: number | undefined;
  let lastDeskInput = -Infinity;
  let stillSince: number | undefined;
  let settledPose: { model: PetModel; asleep: boolean } | undefined;
  let powered = true;
  let lampSwitched = false;
  let lampLevel = 0;
  let manualAction: { prop: Exclude<DeskProp, "lamp">; started: number } | undefined;
  let cupFill = 1;
  const target = new THREE.Vector3();
  const shoulder = new THREE.Vector3();
  const joint = new THREE.Vector3();
  const forearm = new THREE.Vector3();
  const sipPoint = new THREE.Vector3();
  const cupGrip = new THREE.Vector3();
  let cupLift = 0;
  const ease = (value: number) => value * value * (3 - 2 * value);
  const ramp = (value: number) => ease(THREE.MathUtils.clamp(value, 0, 1));

  function useLiveCanvas(opacity: number) {
    if (!settledCanvas.hidden) settledCanvas.hidden = true;
    const value = String(opacity);
    if (renderer.domElement.style.opacity !== value) renderer.domElement.style.opacity = value;
  }

  function captureSettledPose(model: PetModel, asleep: boolean) {
    if (!settledContext) return;
    const source = renderer.domElement;
    if (settledCanvas.width !== source.width || settledCanvas.height !== source.height) {
      settledCanvas.width = source.width;
      settledCanvas.height = source.height;
    }
    settledContext.clearRect(0, 0, source.width, source.height);
    settledContext.drawImage(source, 0, 0);
    settledPose = { model, asleep };
    settledCanvas.hidden = false;
    renderer.domElement.style.opacity = "0";
  }

  function reach(age: number, duration: number) {
    if (age <= 0 || age >= duration) return 0;
    return ease(Math.min(age / 0.085, (duration - age) / 0.17, 1));
  }

  function animate(rig: ReturnType<typeof seatModel>, index: number, now: number, dt: number, state: PetPose, fightAge: number) {
    const asleep = state.mood === "sleep";
    const capybara = rig.model === "capybara";
    const working = state.busy || state.mood === "active";
    const focused = state.busy || (working && !state.followEnabled && !state.canTakeBreak);
    const move = index === 0 && mouseAction ? reach(now - mouseAction.time, 0.51) : 0;
    const phase = now + index * 1.8;
    const smooth = 1 - Math.exp(-dt * 12);
    const idle = index === 0 && state.canTakeBreak && !state.followEnabled;
    const manual = index === 0 ? manualAction : undefined;
    const cycle = manual ? manualTimings[manual.prop].start + now - manual.started : idle ? state.idleSeconds - 3 : -1;
    const beat = (start: number, enter: number, duration: number, leave: number) => {
      const age = cycle - start;
      return ramp(age / enter) * ramp((duration - age) / leave);
    };
    const stretch = beat(1.2, 0.45, 2.6, 0.45);
    const reading = beat(4.2, 0.4, 2.5, 0.4);
    const switchLamp = beat(6.9, 0.4, 1.6, 0.45);
    const lamp = powered ? (lampSwitched ? 1 : beat(7.55, 0.35, 23, 1.15)) : 0;
    const boil = beat(8.3, 0.65, 9.2, 1.2);
    const pour = beat(12.9, 0.75, 4.4, 0.8);
    const teaAge = cycle - 17.8;
    const teaReach = beat(17.8, 0.75, 4.7, 0.65);
    const teaLift = ramp((teaAge - 0.85) / 0.95) * ramp((4.05 - teaAge) / 0.9);
    const sipping = ramp((teaAge - 1.7) / 0.38) * ramp((3.3 - teaAge) / 0.35);
    const snack = manual && manual.prop !== "snack" ? 0 : beat(23.1, 0.55, 5.3, 0.7);
    const bite = snack > 0 ? ramp((cycle - 24.1) / 1.65) * ramp((28.4 - cycle) / 0.42) : 0;
    const chin = beat(28.8, 0.35, 1.5, 0.35);
    const music = beat(30.6, 0.45, 3.2, 0.5);
    const lookAround = beat(34.5, 0.42, 2.3, 0.45);
    const glance = lookAround * Math.sin((cycle - 34.5) * 3.8);
    const approach = ramp(fightAge / 0.42) * ramp((0.78 - fightAge) / 0.26);
    const recoil = ramp((fightAge - 0.52) / 0.17) * ramp((1.40 - fightAge) / 0.60);
    const clash = (0.27 * approach - 0.20 * recoil) * (index === 0 ? -1 : 1);
    const reachDesk = Math.max(teaReach, snack * 0.65, pour * 0.54, switchLamp * 0.52, boil * 0.19);
    const celebration = state.mood === "celebrate" ? Math.sin(phase * 8) * 0.09 : 0;
    const shoulderTurn = (index === 1 ? -0.19 : move * 0.095 - reachDesk * 1.18 + reading * 0.16 + glance * 0.24) + clash * 1.8;
    const seatX = (index === 1 ? -1.59 : -0.39 + move * 0.67 + reachDesk * 0.64 + reading * 0.08 + glance * 0.10) + clash;
    const seatZ = index === 1 ? 0.50 : 0.62 - move * 0.20 - reading * 0.06;
    rig.body.position.x = THREE.MathUtils.lerp(rig.body.position.x, seatX, smooth);
    rig.body.position.z = THREE.MathUtils.lerp(rig.body.position.z, seatZ, smooth);
    rig.body.rotation.y = THREE.MathUtils.lerp(rig.body.rotation.y, rigHeading + shoulderTurn, smooth);
    rig.body.rotation.x = THREE.MathUtils.lerp(rig.body.rotation.x,
      asleep ? -0.10 : 0.055 + move * 0.07 + stretch * 0.16 + reading * 0.05 + (focused ? 0.07 : 0), smooth);
    rig.head.rotation.x = THREE.MathUtils.lerp(rig.head.rotation.x,
      asleep && !teaReach && !music ? 0.34 : 0.04 + (working ? 0.07 : 0) - sipping * 0.16
        - stretch * 0.22 + reading * 0.12 + chin * 0.18
        + music * Math.sin(phase * 8.8) * 0.10, smooth);
    rig.head.rotation.y = THREE.MathUtils.lerp(rig.head.rotation.y,
      (asleep ? 0.01 : state.facing * 0.09 + move * 0.10 + reading * Math.sin(phase * 0.7) * 0.18) + celebration, smooth);
    rig.head.rotation.z = THREE.MathUtils.lerp(rig.head.rotation.z,
      asleep && !music ? 0.10 : -0.03 + celebration + chin * 0.16 + clash * 1.15 - (focused ? 0.08 : 0)
        + Math.sin(phase * 1.55) * music * 0.085, smooth);
    // The seated artwork is a billboard. Animate it directly so these poses are visible.
    const sway = asleep ? 0.035 : reading * 0.10 + glance * 0.12 - stretch * 0.08;
    const lift = asleep ? -0.10 : stretch * 0.16 - reading * 0.06 - chin * 0.04 + music * Math.sin(phase * 8.8) * 0.035;
    const height = asleep ? 0.95 : 1 + stretch * 0.07 - reading * 0.025;
    rig.sprite.material.rotation = THREE.MathUtils.lerp(rig.sprite.material.rotation, rig.head.rotation.z + sway, smooth);
    rig.sprite.scale.set(rig.artworkSize.x, rig.artworkSize.y * height, 1);
    rig.sprite.position.set(glance * 0.13, 0.95 + lift, -0.05);
    const chair = desk.chairs[index];
    chair.position.x = rig.body.position.x;
    chair.position.z = rig.body.position.z + 0.04;
    chair.rotation.y = rig.body.rotation.y;
    rig.body.updateMatrixWorld(true);
    if (index === 0) {
      note.visible = music > 0;
      if (note.visible) {
        const rise = ((cycle - 30.6) * 0.85) % 1;
        note.position.set(rig.body.position.x + 0.45, 2.24 + rise * 0.33, rig.body.position.z);
        note.material.opacity = music * (1 - rise);
      }
      cupLift = THREE.MathUtils.lerp(cupLift, teaLift, 1 - Math.exp(-dt * 14));
      if (cupLift < 0.002) cupLift = 0;
      sipPoint.set(0, -0.30, 0.68);
      rig.head.localToWorld(sipPoint);
      const impact = ramp((fightAge - 0.40) / 0.13) * ramp((0.83 - fightAge) / 0.19);
      let fill = cupFill;
      if ((!manual || manual.prop === "kettle") && cycle >= 12.9 && cycle < 26) {
        fill = THREE.MathUtils.lerp(cupFill, 1, ramp((cycle - 13.65) / 2.55));
      }
      if ((!manual || manual.prop === "cup") && cycle >= 19.5 && cycle < 26) fill *= 1 - ramp((cycle - 19.5) / 1.6);
      lampLevel = THREE.MathUtils.lerp(lampLevel, lamp, smooth);
      desk.updateBreak(now, lampLevel, boil, pour, fill, bite, sipPoint, impact);
      desk.teaCup.position.copy(desk.cupRest).lerp(sipPoint, cupLift);
      desk.teaCup.position.y += Math.sin(Math.PI * cupLift) * 0.28;
      desk.teaCup.rotation.set(-sipping * 0.40, 0, -sipping * 0.12);
      desk.teaCup.updateMatrixWorld(true);
      cupGrip.set(-0.185, 0.016, 0);
      desk.teaCup.localToWorld(cupGrip);
      rig.body.worldToLocal(cupGrip);
    }

    for (const [hand, paw] of rig.paws.entries()) {
      target.copy(restPaws[hand]);
      if (asleep) target.z -= 0.55;
      if (index === 1) {
        target.z -= 0.17;
        if (state.busy) target.y += Math.sin(phase * 19 + hand * Math.PI) * 0.10;
      } else {
        const press = presses[hand];
        if (press && !asleep) {
          const age = now - press.time;
          const weight = reach(age, 0.33) * (hand === 0 ? 1 - move : 1);
          joint.copy(press.point);
          rig.body.worldToLocal(joint);
          joint.y += Math.sin(age * Math.PI / 0.33) * 0.045;
          target.lerp(joint, weight);
        }
        if (hand === 0 && mouseAction && move > 0 && !asleep) {
          joint.copy(mouseAction.point);
          rig.body.worldToLocal(joint);
          joint.y += (1 - move) * 0.22;
          target.lerp(joint, move);
        }
        if (hand === 1 && teaReach > 0) target.lerp(cupGrip, teaReach);
        if (stretch > 0) {
          joint.set(restPaws[hand].x * 0.72, 1.18, 0.18);
          target.lerp(joint, stretch);
        }
        if (hand === 1 && chin > 0) {
          joint.set(0.18, 1.05, 0.42);
          target.lerp(joint, chin);
        }
        if (hand === 0 && reading > 0) {
          joint.set(-0.12, 0.92, 0.72);
          target.lerp(joint, reading * 0.55);
        }
      }
      paw.position.lerp(target, smooth);
      paw.rotation.x = -0.67;
      if (capybara) paw.scale.set(0.101, 0.087, 0.123);
      else paw.scale.set(0.145, rig.model === "penguin" ? 0.17 : 0.13, 0.175);
      shoulder.set(restPaws[hand].x, 0.63, capybara ? 0.39 : 0.31);
      forearm.subVectors(paw.position, shoulder).clampLength(0, hand === 1 && teaReach > 0 ? 1.46 : 1.24);
      paw.position.copy(shoulder).add(forearm);
      const sleeve = rig.sleeves[hand];
      sleeve.position.copy(shoulder).lerp(paw.position, 0.50);
      sleeve.scale.y = forearm.length() * 0.56;
      sleeve.quaternion.setFromUnitVectors(up, forearm.normalize());
    }
  }

  return {
    canvas: renderer.domElement,
    followCanvas: follow.canvas,
    settledCanvas,
    prepareModel: follow.prepare,
    resetFollow() {
      follow.reset();
      settledPose = undefined;
      stillSince = undefined;
      useLiveCanvas(1);
    },
    runningKeyAnchor: () => follow.anchor,
    setResolution(scale: number) {
      const pixelRatio = Math.min(Math.ceil((window.devicePixelRatio || 1) * scale * 16) / 16, 6);
      follow.setResolution(pixelRatio);
      if (renderer.getPixelRatio() === pixelRatio) return false;
      renderer.setPixelRatio(pixelRatio);
      settledPose = undefined;
      return true;
    },
    keyboard(code: number, time: number) {
      if (!powered) return;
      const anchor = follow.anchor;
      const key = desk.keyboard(code, anchor ? undefined : time);
      if (!key) return;
      if (anchor) return { ...anchor, label: key.label, running: true };
      lastDeskInput = time;
      const hand = key.target.x >= 0.01 ? 0 : 1;
      presses[hand] = { point: key.target, time };
      const point = key.target.clone().project(camera);
      return { x: (point.x + 1) * width / 2, y: (1 - point.y) * height / 2, label: key.label, running: false };
    },
    pointer(buttons: number, scroll: number, time: number) {
      if (!powered) return;
      desk.pointer(buttons, scroll, time);
      if (buttons || scroll) {
        lastDeskInput = time;
        mouseAction = { point: desk.mouseTarget(buttons), time };
      }
    },
    hit(x: number, y: number) {
      if (follow.anchor) return;
      return desk.hit(x, y, camera);
    },
    interact(prop: DeskProp, now: number) {
      if (manualAction) return;
      if (prop === "lamp") {
        powered = !powered;
        lampSwitched = true;
        settledPose = undefined;
        stillSince = undefined;
        if (!powered) {
          follow.reset();
          mouseAction = undefined;
          presses.fill(undefined);
          cupLift = 0;
          lampLevel = 0;
        }
        return powered;
      }
      if (!powered || (prop === "cup" && cupFill === 0)) return;
      lastDeskInput = now;
      manualAction = { prop, started: now };
    },
    draw(model: PetModel, now: number, state: PetPose) {
      const deskOpacity = follow.draw(model, now, state.tracking);
      if (manualAction && now - manualAction.started >= manualTimings[manualAction.prop].duration) {
        if (manualAction.prop === "kettle") cupFill = 1;
        if (manualAction.prop === "cup") cupFill = 0;
        manualAction = undefined;
      }
      const asleep = state.mood === "sleep";
      const canSettle = (!powered || state.followEnabled) && deskOpacity === 1 && !state.busy && !manualAction
        && state.mood !== "panic" && state.mood !== "celebrate" && now - lastDeskInput >= 0.65;
      if (canSettle && settledPose?.model === model && settledPose.asleep === asleep) return true;
      if (!canSettle || settledPose) {
        settledPose = undefined;
        stillSince = undefined;
      }
      useLiveCanvas(deskOpacity);
      if (deskOpacity === 0) return true;
      if (renderer.getContext().isContextLost()) return deskOpacity < 1;
      const dt = previousTime ? Math.min(now - previousTime, 0.09) : 0.033;
      previousTime = now;
      if (selected !== model) {
        for (const rig of current) scene.remove(rig.body);
        if (!models.has(model)) models.set(model, [seatModel(model, false)]);
        current = models.get(model)!;
        for (const rig of current) scene.add(rig.body);
        selected = model;
      }
      if (state.busy && current.length === 1) {
        const assistant = seatModel(model, true);
        current.push(assistant);
        scene.add(assistant.body);
      }
      busySince = state.busy ? busySince ?? now : undefined;
      const fightAge = busySince === undefined ? -1 : (now - busySince) % 9 - 1.55;
      desk.update(now, dt, state.busy, powered);
      for (const [index, rig] of current.entries()) {
        rig.body.visible = index === 0 || state.busy;
        if (rig.body.visible) animate(rig, index, now, dt, state, fightAge);
      }
      renderer.render(scene, camera);
      if (canSettle && current[0]?.sprite.visible) {
        stillSince ??= now;
        if (now - stillSince >= 0.55) captureSettledPose(model, asleep);
      }
      return true;
    },
  };
}
