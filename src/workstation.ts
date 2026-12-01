import * as T from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { keyboardRows } from "./input-props";

const keyFlashDuration = 0.24;
const clickFlashDuration = 0.26;

export function createWorkstation(scene: T.Scene) {
  const furniture = new T.Group();
  scene.add(furniture);
  function material(color: string, roughness = 0.65, metalness = 0) {
    return new T.MeshStandardMaterial({ color, roughness, metalness });
  }
  type Pos = [number, number, number];
  function mesh(
    geometry: T.BufferGeometry,
    material: T.Material,
    position: Pos,
    parent: T.Object3D = furniture,
  ) {
    const item = new T.Mesh(geometry, material);
    item.position.set(...position);
    item.castShadow = true;
    item.receiveShadow = true;
    parent.add(item);
    return item;
  }
  function box(
    size: Pos,
    at: Pos,
    mat: T.Material,
    rounding = 0.02,
    parent: T.Object3D = furniture,
  ) {
    return mesh(new RoundedBoxGeometry(...size, 3, rounding), mat, at, parent);
  }
  function oval(
    size: Pos,
    at: Pos,
    mat: T.Material,
    parent: T.Object3D = furniture,
  ) {
    const el = mesh(new T.SphereGeometry(1, 24, 16), mat, at, parent);
    el.scale.set(...size);
    return el;
  }
  function pole(
    a: Pos,
    b: Pos,
    r: number,
    mat: T.Material,
    parent: T.Object3D = furniture,
  ) {
    const start = new T.Vector3(...a),
      end = new T.Vector3(...b);
    const delta = end.clone().sub(start);
    const el = mesh(
      new T.CylinderGeometry(r, r, delta.length(), 14),
      mat,
      start.clone().lerp(end, 0.5).toArray(),
      parent,
    );
    el.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), delta.normalize());
    return el;
  }
  function texture(c: HTMLCanvasElement) {
    const tex = new T.CanvasTexture(c);
    tex.colorSpace = T.SRGBColorSpace;
    tex.anisotropy = 8;
    return tex;
  }
  function oakTexture() {
    const c = document.createElement("canvas");
    c.width = 960;
    c.height = 440;
    const ctx = c.getContext("2d")!;
    const color = ctx.createLinearGradient(0, 0, 0, 440);
    color.addColorStop(0, "#ae825f");
    color.addColorStop(0.52, "#9a6c4c");
    color.addColorStop(1, "#936449");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, c.width, c.height);
    let seed = 27;
    const rand = () =>
      (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
    for (let i = 0; i < 680; i++) {
      const y = rand() * 450,
        phase = rand() * 6,
        amp = rand() * 5,
        start = rand() * -200;
      ctx.beginPath();
      for (let x = start; x < 990; x += 13) {
        const wave =
          y +
          Math.sin(x * 0.008 + phase) * amp +
          Math.sin(x * 0.024 + phase) * 0.9;
        if (x === start) ctx.moveTo(x, wave);
        else ctx.lineTo(x, wave);
      }
      ctx.strokeStyle =
        i % 3
          ? `rgba(55,28,15,${rand() * 0.1})`
          : `rgba(255,212,156,${rand() * 0.14})`;
      ctx.lineWidth = 0.36 + rand() * 0.7;
      ctx.stroke();
    }
    return texture(c);
  }
  function shadow(strength: number) {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const ctx = c.getContext("2d")!;
    const g = ctx.createRadialGradient(128, 128, 5, 128, 128, 126);
    g.addColorStop(0, `rgba(37,27,26,${strength})`);
    g.addColorStop(0.53, `rgba(37,27,26,${strength * 0.49})`);
    g.addColorStop(1, "rgba(37,27,26,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
    return new T.MeshBasicMaterial({
      map: texture(c),
      transparent: true,
      depthWrite: false,
    });
  }
  function contact(
    x: number,
    y: number,
    z: number,
    w: number,
    d: number,
    opacity: number,
  ) {
    const patch = mesh(new T.PlaneGeometry(w, d), shadow(opacity), [x, y, z]);
    patch.rotation.x = -Math.PI / 2;
    patch.castShadow = false;
    patch.receiveShadow = false;
  }

  const frame = material("#383a35", 0.5, 0.23);
  const darker = material("#302c2b", 0.73);
  const upholstery = material("#596450", 0.95);
  const seam = material("#6d775d", 0.93);
  const vanilla = material("#e3d3b6", 0.57);
  const mat = material("#46554b", 0.94);
  const clay = material("#a7553b", 0.66);

  // Upholstered shell and floor-level base.
  function makeChair() {
    const chair = new T.Group();
    chair.position.set(-0.39, 0, 0.66);
    chair.rotation.y = Math.PI - 0.19;
    furniture.add(chair);
    const back = box(
      [1.26, 0.74, 0.22],
      [0, 1.1, -0.39],
      upholstery,
      0.19,
      chair,
    );
    back.rotation.x = -0.18;
    const cushion = box(
      [1.14, 0.66, 0.11],
      [0, 1.1, -0.267],
      seam,
      0.15,
      chair,
    );
    cushion.rotation.x = -0.18;
    box([1.3, 0.2, 0.92], [0, 0.58, -0.075], upholstery, 0.1, chair);
    box([1.24, 0.095, 0.85], [0, 0.69, -0.047], seam, 0.042, chair);
    for (const side of [-1, 1]) {
      pole(
        [side * 0.56, 0.7, 0.26],
        [side * 0.56, 0.98, 0.1],
        0.039,
        frame,
        chair,
      );
      box(
        [0.135, 0.073, 0.61],
        [side * 0.56, 0.995, -0.095],
        frame,
        0.032,
        chair,
      );
    }
    pole([0, 0.11, -0.09], [0, 0.54, -0.09], 0.064, frame, chair);
    for (let i = 0; i < 5; i++) {
      const angle = (i * Math.PI * 2) / 5 + 0.31;
      const x = Math.cos(angle) * 0.51,
        z = Math.sin(angle) * 0.51 - 0.09;
      pole([0, 0.19, -0.09], [x, 0.077, z], 0.024, frame, chair);
      oval([0.067, 0.045, 0.054], [x, 0.048, z], darker, chair);
    }

    return chair;
  }

  // Slim oak top and powder-coated runners.
  const wood = material("#ffffff", 0.67);
  wood.map = oakTexture();
  const edge = material("#75523c", 0.71);
  const topOutline = new T.Shape();
  topOutline.moveTo(-2.18, -1.95);
  topOutline.lineTo(2.29, -1.95);
  topOutline.lineTo(2.29, 1.7);
  topOutline.lineTo(1.15, 1.7);
  topOutline.lineTo(1.15, -0.13);
  topOutline.quadraticCurveTo(1.15, -0.23, 1.05, -0.23);
  topOutline.lineTo(-2.18, -0.23);
  topOutline.closePath();
  function deskSlab(
    y: number,
    thickness: number,
    bevel: number,
    mat: T.Material,
  ) {
    const geometry = new T.ExtrudeGeometry(topOutline, {
      depth: thickness,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 4,
      curveSegments: 8,
    });
    const pos = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    for (let i = 0; i < pos.count; i++)
      uv.setXY(i, (pos.getX(i) + 2.25) / 4.61, (pos.getY(i) + 2.1) / 3.4);
    const slab = mesh(geometry, mat, [0, y, 0]);
    slab.rotation.x = Math.PI / 2;
  }
  deskSlab(1.16, 0.085, 0.027, edge);
  deskSlab(1.202, 0.041, 0.018, wood);
  for (const x of [-1.95, 2.06]) {
    const front = x < 0 ? -0.41 : 1.51;
    const a: Pos = [x, 1.09, -1.75],
      b: Pos = [x, 1.09, front];
    const c: Pos = [x, 0.074, -1.71],
      d: Pos = [x, 0.074, front - 0.05];
    pole(a, c, 0.04, frame);
    pole(b, d, 0.04, frame);
    pole(c, d, 0.04, frame);
    pole(a, b, 0.035, frame);
    contact(x, 0.005, x < 0 ? -1.03 : -0.12, 0.61, x < 0 ? 1.9 : 3.93, 0.23);
  }
  pole([1.37, 1.1, 1.51], [1.37, 0.074, 1.46], 0.041, frame);
  pole([1.37, 0.074, 1.46], [2.06, 0.074, 1.46], 0.04, frame);
  contact(1.72, 0.006, 1.46, 1.3, 0.65, 0.18);
  contact(-0.06, 0.003, 0.14, 4.92, 2.73, 0.23);
  contact(0.1, 0.002, 0.21, 5.23, 2.91, 0.14);

  // Low-profile display on the left rear of the main desk.
  const monitor = new T.Group();
  monitor.position.set(0.29, 1.218, -1.56);
  monitor.rotation.y = 0.37;
  furniture.add(monitor);
  const monitorShell = material("#302f2d", 0.51);
  const glass = material("#202c30", 0.32);
  const screenLight = material("#7b9b91", 0.52);
  box([0.82, 0.051, 0.41], [0, 0.027, 0.015], monitorShell, 0.024, monitor);
  pole([0, 0.057, -0.04], [0, 0.51, -0.04], 0.044, monitorShell, monitor);
  const screen = new T.Group();
  screen.position.set(0, 0.77, 0.035);
  screen.rotation.x = -0.12;
  monitor.add(screen);
  box([1.86, 1.08, 0.105], [0, 0, 0], monitorShell, 0.053, screen);
  box([1.758, 0.958, 0.021], [0, 0.022, 0.054], glass, 0.01, screen);
  const screenArt = document.createElement("canvas");
  screenArt.width = 1024;
  screenArt.height = 576;
  const screenCtx = screenArt.getContext("2d")!;
  screenCtx.scale(2, 2);
  screenCtx.fillStyle = "#16232b";
  screenCtx.fillRect(0, 0, 512, 288);
  screenCtx.fillStyle = "#23353e";
  screenCtx.fillRect(0, 0, 512, 44);
  screenCtx.fillRect(0, 44, 33, 244);
  screenCtx.fillStyle = "#20413f";
  screenCtx.fillRect(72, 10, 135, 34);
  for (const [index, color] of ["#ec9380", "#f1c47e", "#9cd2a4"].entries()) {
    screenCtx.fillStyle = color;
    screenCtx.beginPath();
    screenCtx.arc(17 + index * 17, 22, 4, 0, Math.PI * 2);
    screenCtx.fill();
  }
  screenCtx.font = "bold 17px Menlo, monospace";
  screenCtx.fillStyle = "#bce7d3";
  screenCtx.fillText("deskpet.ts", 86, 32);
  screenCtx.font = "bold 24px Menlo, monospace";
  const types = "#8ec7ff";
  const keyword = "#d5aef4";
  const text = "#e5eee9";
  const string = "#bde694";
  const separator = "#ebbc82";
  const lines = [
    [["import ", keyword], ["{ Pet } ", types], ["from ", keyword], ["'./pet';", string]],
    [],
    [["const ", keyword], ["cat ", text], ["= ", separator], ["new ", keyword], ["Pet", types], ["();", text]],
    [["cat.", text], ["sit", types], ["(", text], ["'desk'", string], [");", text]],
    [["cat.", text], ["on", types], ["(", text], ["'key'", string], [", ", separator], ["type", types], [");", text]],
    [["cat.", text], ["on", types], ["(", text], ["'click'", string], [", ", separator], ["tap", types], [");", text]],
  ] as const;
  for (const [index, line] of lines.entries()) {
    const y = 78 + index * 34;
    screenCtx.fillStyle = "#80969e";
    screenCtx.fillText(String(index + 1), 47, y);
    let x = 82;
    for (const [token, color] of line) {
      screenCtx.fillStyle = color;
      screenCtx.fillText(token, x, y);
      x += screenCtx.measureText(token).width;
    }
  }
  const pixel = mesh(
    new T.PlaneGeometry(1.729, 0.93),
    new T.MeshBasicMaterial({ map: texture(screenArt), toneMapped: false }),
    [0, 0.022, 0.066],
    screen,
  );
  pixel.castShadow = false;
  pixel.receiveShadow = false;
  oval([0.015, 0.009, 0.008], [0.78, -0.49, 0.059], screenLight, screen);
  contact(0.29, 1.222, -1.56, 1.3, 0.68, 0.25);

  // Balanced accessories: an angled task lamp and a small stoneware cup.
  const lampColor = material("#944a34", 0.54, 0.2);
  const reflector = material("#ded0aa", 0.49, 0.1);
  const lampX = 1.97,
    lampZ = 0.18;
  mesh(new T.CylinderGeometry(0.258, 0.273, 0.052, 40), lampColor, [
    lampX,
    1.23,
    lampZ,
  ]);
  pole([lampX, 1.25, lampZ], [lampX - 0.11, 1.94, lampZ - 0.1], 0.029, frame);
  pole(
    [lampX - 0.11, 1.94, lampZ - 0.1],
    [lampX + 0.22, 2.25, lampZ - 0.045],
    0.028,
    frame,
  );
  const shade = new T.Group();
  shade.position.set(lampX + 0.29, 2.2, lampZ - 0.015);
  shade.rotation.z = -0.28;
  shade.rotation.x = 0.3;
  furniture.add(shade);
  const shadeMesh = mesh(
    new T.CylinderGeometry(0.109, 0.259, 0.229, 48, 1, true),
    lampColor,
    [0, 0.01, 0],
    shade,
  );
  shadeMesh.material.side = T.DoubleSide;
  mesh(
    new T.CylinderGeometry(0.108, 0.108, 0.015, 40),
    lampColor,
    [0, 0.125, 0],
    shade,
  );
  oval([0.254, 0.035, 0.254], [0, -0.096, 0], reflector, shade);
  const lampBulb = oval(
    [0.099, 0.039, 0.099],
    [0, -0.108, 0],
    new T.MeshStandardMaterial({
      color: "#fff0cd",
      emissive: "#ffd899",
      emissiveIntensity: 0.38,
    }),
    shade,
  );
  const lip = mesh(
    new T.TorusGeometry(0.254, 0.012, 8, 48),
    lampColor,
    [0, -0.102, 0],
    shade,
  );
  lip.rotation.x = Math.PI / 2;
  contact(lampX, 1.205, lampZ, 0.66, 0.66, 0.36);

  const coaster = material("#a98160", 0.88);
  const cup = material("#d6c6ab", 0.4);
  const tea = material("#543020", 0.33);
  const cx = 1.42,
    cz = 0.75;
  const cupRest = new T.Vector3(cx, 1.37, cz);
  const teaCup = new T.Group();
  teaCup.position.copy(cupRest);
  furniture.add(teaCup);
  mesh(new T.CylinderGeometry(0.219, 0.218, 0.028, 32), coaster, [
    cx,
    1.221,
    cz,
  ]);
  mesh(new T.CylinderGeometry(0.15, 0.114, 0.25, 40, 1, true), cup, [0, 0, 0], teaCup).material.side = T.DoubleSide;
  mesh(new T.CylinderGeometry(0.126, 0.12, 0.011, 40), tea, [0, 0.097, 0], teaCup);
  const cupLip = mesh(new T.TorusGeometry(0.146, 0.012, 10, 40), cup, [0, 0.125, 0], teaCup);
  cupLip.rotation.x = Math.PI / 2;
  mesh(new T.TorusGeometry(0.078, 0.018, 9, 28), cup, [-0.157, 0.016, 0], teaCup);
  contact(cx, 1.205, cz, 0.59, 0.59, 0.27);

  box([2.75, 0.024, 0.86], [0.34, 1.229, -0.72], mat, 0.012);
  const keyboard = new T.Group();
  keyboard.position.set(0.03, 1.274, -0.66);
  furniture.add(keyboard);

  const base = material("#4a443a", 0.57);
  const keyBase = material("#e2d2b9", 0.66);
  const keyModifier = material("#b9b69b", 0.72);
  const pressed = new T.MeshStandardMaterial({
    color: "#ffc471",
    emissive: "#df922f",
    emissiveIntensity: 0.36,
    roughness: 0.48,
  });
  box([1.72, 0.072, 0.64], [0, 0, 0], base, 0.033, keyboard);
  box([1.67, 0.031, 0.6], [0, 0.034, 0], vanilla, 0.014, keyboard);

  const legends = document.createElement("canvas");
  legends.width = 1024;
  legends.height = 380;
  const ink = legends.getContext("2d")!;
  ink.font = "600 20px -apple-system, sans-serif";
  ink.textAlign = "center";
  ink.textBaseline = "middle";
  ink.fillStyle = "#54453c";

  const caps = new Map<
    number,
    { mesh: T.Mesh; material: T.Material; label: string; until: number }
  >();
  for (const [rowIndex, row] of keyboardRows.entries()) {
    const step =
      1.59 / row.reduce((total, [, , width = 1]) => total + width, 0);
    const z = (rowIndex - 2.5) * 0.093;
    let x = -0.795;
    for (const [code, legend, units = 1, name] of row) {
      const width = step * units;
      const center = x + width / 2;
      const tone =
        code === 36
          ? clay
          : code === 49 || units > 1 || rowIndex === 0
            ? keyModifier
            : keyBase;
      const keycap = box(
        [width - 0.012, 0.039, 0.082],
        [center, 0.065, z],
        tone,
        0.01,
        keyboard,
      );
      keycap.userData.control = { type: "key", code };
      caps.set(code, {
        mesh: keycap,
        material: tone,
        label: name ?? legend,
        until: 0,
      });
      ink.fillText(
        legend,
        (center / 1.66 + 0.5) * legends.width,
        (z / 0.59 + 0.5) * legends.height,
      );
      x += width;
    }
  }
  const markings = mesh(
    new T.PlaneGeometry(1.66, 0.59),
    new T.MeshBasicMaterial({
      map: texture(legends),
      transparent: true,
      depthWrite: false,
    }),
    [0, 0.086, 0],
    keyboard,
  );
  markings.rotation.x = -Math.PI / 2;
  markings.castShadow = false;
  markings.receiveShadow = false;

  const mouse = new T.Group();
  mouse.position.set(1.28, 1.27, -0.67);
  mouse.rotation.y = -0.13;
  furniture.add(mouse);
  oval([0.195, 0.104, 0.302], [0, 0.061, 0], darker, mouse);
  oval([0.186, 0.094, 0.276], [0, 0.084, 0.023], vanilla, mouse);
  const mouseButtons = [-1, 1].map((side) => {
    const shell = box(
      [0.166, 0.07, 0.217],
      [side * 0.09, 0.139, -0.101],
      vanilla,
      0.032,
      mouse,
    );
    shell.rotation.x = 0.12;
    shell.userData.control = { type: "mouse", mask: side === -1 ? 1 : 2 };
    return shell;
  });
  const wheel = mesh(
    new T.CylinderGeometry(0.049, 0.049, 0.05, 20),
    frame,
    [0, 0.174, -0.085],
    mouse,
  );
  wheel.rotation.z = Math.PI / 2;
  wheel.userData.control = { type: "mouse", mask: 4 };
  const wheelTreads = new T.Group();
  wheel.add(wheelTreads);
  for (let index = 0; index < 8; index++) {
    const angle = (index * Math.PI) / 4;
    const tread = box(
      [0.011, 0.044, 0.006],
      [Math.cos(angle) * 0.048, 0, Math.sin(angle) * 0.048],
      keyModifier,
      0.002,
      wheelTreads,
    );
    tread.rotation.y = -angle;
  }
  contact(1.28, 1.248, -0.67, 0.61, 0.77, 0.3);

  const mainChair = makeChair();
  const secondChair = makeChair();
  secondChair.position.set(-1.59, 0, 0.53);
  secondChair.scale.setScalar(0.76);
  secondChair.visible = false;
  const clickUntil = [0, 0, 0];
  let scrollDirection = 0;
  let scrollUntil = 0;
  const raycaster = new T.Raycaster();
  furniture.updateMatrixWorld(true);

  type Control =
    | { type: "key"; code: number }
    | { type: "mouse"; mask: number };
  return {
    furniture,
    chairs: [mainChair, secondChair],
    teaCup,
    cupRest,
    keyboard(code: number, time?: number) {
      const cap = caps.get(code);
      if (!cap) return;
      if (time !== undefined) cap.until = time + keyFlashDuration;
      const target = cap.mesh.getWorldPosition(new T.Vector3());
      target.y += 0.045;
      return { target, label: cap.label };
    },
    pointer(buttons: number, scroll: number, time: number) {
      for (let index = 0; index < clickUntil.length; index++) {
        if (buttons & (1 << index))
          clickUntil[index] = time + clickFlashDuration;
      }
      if (scroll) {
        scrollDirection = Math.sign(scroll);
        scrollUntil = time + 0.23;
      }
    },
    mouseTarget(buttons: number) {
      const item =
        buttons & 4 || !(buttons & 3)
          ? wheel
          : mouseButtons[buttons & 2 ? 1 : 0];
      const point = item.getWorldPosition(new T.Vector3());
      point.y += 0.06;
      return point;
    },
    hit(x: number, y: number, camera: T.Camera) {
      raycaster.setFromCamera(new T.Vector2(x, y), camera);
      // Respect the visible surface so hidden keys cannot receive a click.
      const first = raycaster
        .intersectObjects(scene.children, true)
        .find(({ object }) => {
          if (!(object instanceof T.Mesh) || object.material.transparent)
            return false;
          for (
            let ancestor: T.Object3D | null = object;
            ancestor;
            ancestor = ancestor.parent
          ) {
            if (!ancestor.visible) return false;
          }
          return true;
        });
      if (!first) return;
      return (first.object.userData.control ??
        first.object.parent?.parent?.userData.control) as Control | undefined;
    },
    update(now: number, dt: number, busy: boolean, work: number) {
      secondChair.visible = busy;
      for (const key of caps.values()) {
        const active = key.until > now;
        key.mesh.material = active ? pressed : key.material;
        key.mesh.position.y = active ? 0.052 : 0.065;
      }
      for (const [index, shell] of mouseButtons.entries()) {
        const active = clickUntil[index] > now;
        shell.material = active ? pressed : vanilla;
        shell.position.y = active ? 0.126 : 0.139;
      }
      wheel.material = clickUntil[2] > now ? pressed : frame;
      wheel.position.y = clickUntil[2] > now ? 0.163 : 0.174;
      if (scrollUntil > now)
        wheelTreads.rotation.y += dt * 19 * scrollDirection;
      (lampBulb.material as T.MeshStandardMaterial).emissiveIntensity = 0.28 + work * 0.2;
    },
  };
}
