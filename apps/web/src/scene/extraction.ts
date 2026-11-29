/**
 * The Extraction Moment: source documents float as an exploded stack, a scan plane of light sweeps through
 * them, and extracted fields lift out as tags and fly along curved leader lines into a structured record
 * frame. Conflicts get a red-pencil ring. Everything shown is passed in (document names, field values);
 * the scene invents nothing. Two drivers: "scrub" (scroll position sets the whole timeline) and "live"
 * (fields fly when the caller adds them, i.e. when a real pipeline event arrives).
 */
import * as THREE from "three";

export interface SceneDoc { id: string; name: string; kind: string }
export interface SceneField { id: string; docId: string; label: string; value: string; conflict?: boolean; missing?: boolean }

const INK = "#F1F7FF";
const EVIDENCE = "#CFEAFF";
const PENCIL = "#FF4D3D";
const AMBER = "#F2B441";
const SLOTS = 8;
const ROW = 0.46;
const DOC_W = 2.3;
const DOC_H = 3.0;
const REC_W = 3.3;

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const ease = (t: number) => t * t * (3 - 2 * t);
function rnd(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

function docTexture(d: SceneDoc): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 368;
  c.height = 480;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgba(9,38,70,0.9)";
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = "rgba(241,247,255,0.9)";
  g.lineWidth = 2;
  g.strokeRect(1, 1, c.width - 2, c.height - 2);
  g.lineWidth = 1;
  g.strokeStyle = "rgba(241,247,255,0.55)";
  g.fillStyle = "rgba(241,247,255,0.5)";
  const kind = d.kind.toLowerCase();
  const line = (x: number, y: number, w: number) => g.fillRect(x, y, w, 3);
  if (kind.includes("html") || kind === "web") {
    g.strokeRect(14, 14, c.width - 28, 30);
    for (let i = 0; i < 3; i++) { g.beginPath(); g.arc(30 + i * 16, 29, 4, 0, 7); g.stroke(); }
    g.strokeRect(90, 21, c.width - 120, 16);
    for (let s = 0; s < 3; s++) {
      const y = 70 + s * 118;
      g.fillStyle = "rgba(241,247,255,0.85)"; line(20, y, 150);
      g.fillStyle = "rgba(241,247,255,0.4)";
      for (let i = 0; i < 4; i++) { line(20, y + 20 + i * 18, 70); line(110, y + 20 + i * 18, 120 + rnd(d.id + s + i) * 100); }
    }
  } else if (kind.includes("csv") || kind.includes("xls") || kind === "table") {
    const cols = 6, rows = 13, x0 = 16, y0 = 20, cw = (c.width - 32) / cols, rh = 30;
    for (let r = 0; r <= rows; r++) { g.beginPath(); g.moveTo(x0, y0 + r * rh); g.lineTo(c.width - 16, y0 + r * rh); g.stroke(); }
    for (let k = 0; k <= cols; k++) { g.beginPath(); g.moveTo(x0 + k * cw, y0); g.lineTo(x0 + k * cw, y0 + rows * rh); g.stroke(); }
    for (let r = 0; r < 4; r++) for (let k = 0; k < cols; k++) {
      g.fillStyle = r === 0 ? "rgba(241,247,255,0.85)" : "rgba(241,247,255,0.4)";
      if (rnd(d.id + r + "-" + k) > 0.12) line(x0 + k * cw + 6, y0 + r * rh + 13, cw - 14 - rnd(d.id + k + r) * 14);
    }
  } else if (kind.includes("png") || kind.includes("jp") || kind === "image") {
    g.strokeRect(24, 24, c.width - 48, 300);
    g.beginPath(); g.moveTo(24, 24); g.lineTo(c.width - 24, 324); g.moveTo(c.width - 24, 24); g.lineTo(24, 324); g.stroke();
    g.beginPath(); g.arc(c.width / 2, 174, 62, 0, 7); g.stroke();
    line(24, 350, 200); line(24, 372, 130);
  } else {
    // pdf / docx: a title block, paragraphs and a small table
    g.fillStyle = "rgba(241,247,255,0.85)"; line(22, 30, 190);
    g.fillStyle = "rgba(241,247,255,0.4)"; line(22, 48, 110);
    g.beginPath(); g.moveTo(22, 66); g.lineTo(c.width - 22, 66); g.stroke();
    for (let i = 0; i < 6; i++) line(22, 88 + i * 18, 200 + rnd(d.id + i) * 120);
    g.strokeRect(22, 214, c.width - 44, 150);
    for (let r = 1; r < 5; r++) { g.beginPath(); g.moveTo(22, 214 + r * 30); g.lineTo(c.width - 22, 214 + r * 30); g.stroke(); }
    g.beginPath(); g.moveTo(140, 214); g.lineTo(140, 364); g.stroke();
    for (let r = 0; r < 5; r++) { line(30, 227 + r * 30, 80); line(150, 227 + r * 30, 90 + rnd(d.id + "t" + r) * 90); }
  }
  g.fillStyle = "rgba(7,30,56,0.92)";
  g.fillRect(2, c.height - 44, c.width - 4, 42);
  g.strokeStyle = "rgba(241,247,255,0.7)";
  g.beginPath(); g.moveTo(2, c.height - 44); g.lineTo(c.width - 2, c.height - 44); g.stroke();
  g.fillStyle = INK;
  g.font = "500 17px 'IBM Plex Mono', ui-monospace, monospace";
  const name = d.name.length > 31 ? d.name.slice(0, 30) + "…" : d.name;
  g.fillText(name, 12, c.height - 17);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function tagTexture(f: SceneField): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 640;
  c.height = 88;
  const g = c.getContext("2d")!;
  const col = f.conflict ? PENCIL : f.missing ? AMBER : EVIDENCE;
  g.fillStyle = "rgba(7,30,56,0.93)";
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = col;
  g.lineWidth = 3;
  g.strokeRect(1.5, 1.5, c.width - 3, c.height - 3);
  g.fillStyle = col;
  g.font = "500 24px 'IBM Plex Mono', ui-monospace, monospace";
  const label = f.label.length > 20 ? f.label.slice(0, 19) + "…" : f.label;
  g.fillText(label.toUpperCase(), 16, 54);
  const lw = Math.min(300, g.measureText(label.toUpperCase()).width);
  g.fillStyle = INK;
  g.font = "600 30px 'Space Grotesk', system-ui, sans-serif";
  let v = f.value;
  while (v.length > 4 && g.measureText(v).width > c.width - lw - 56) v = v.slice(0, -2);
  if (v !== f.value) v += "…";
  g.fillText(v, lw + 36, 56);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function textTexture(text: string, w = 512, h = 48, size = 22): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = "rgba(241,247,255,0.8)";
  g.font = `500 ${size}px 'IBM Plex Mono', ui-monospace, monospace`;
  g.fillText(text, 2, h * 0.68);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

interface DocObj { doc: SceneDoc; mesh: THREE.Mesh; lit: number }
interface FieldObj {
  f: SceneField; sprite: THREE.Sprite; trail: THREE.Line; ring: THREE.Line | null;
  curve: THREE.QuadraticBezierCurve3; slot: number; p: number; fade: number; order: number;
}

export function webglAvailable(): boolean {
  try {
    if (new URLSearchParams(location.search).get("webgl") === "0") return false;
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

export function createExtractionScene(host: HTMLElement, opts: { mode: "scrub" | "live"; reduced?: boolean }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  let pr = Math.min(window.devicePixelRatio || 1, 2);
  renderer.setPixelRatio(pr);
  renderer.setClearColor(0x000000, 0);
  host.appendChild(renderer.domElement);
  renderer.domElement.style.cssText = "display:block;width:100%;height:100%";
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
  const root = new THREE.Group();
  scene.add(root);

  // record frame (the drawing the fields slot into)
  const recTop = (SLOTS * ROW) / 2;
  // two layouts: side by side in a wide frame, stacked (sources above, record below) in a tall one
  const stackC = new THREE.Vector3(-3.5, 0, 0);
  const recC = new THREE.Vector3(3.4, 0, 0);
  let portrait = false;
  const frame = new THREE.Group();
  frame.position.copy(recC);
  const pts: number[] = [];
  const seg = (x1: number, y1: number, x2: number, y2: number) => pts.push(x1, y1, 0, x2, y2, 0);
  const L = -REC_W / 2, R = REC_W / 2, T = recTop + 0.5, B = -recTop - 0.12;
  seg(L, T, R, T); seg(R, T, R, B); seg(R, B, L, B); seg(L, B, L, T);
  seg(L, recTop, R, recTop);
  for (let i = 1; i < SLOTS; i++) seg(L + 0.08, recTop - i * ROW, R - 0.08, recTop - i * ROW);
  // corner ticks
  for (const [x, y, sx, sy] of [[L, T, -1, 1], [R, T, 1, 1], [L, B, -1, -1], [R, B, 1, -1]] as const) {
    seg(x + sx * 0.08, y, x + sx * 0.3, y); seg(x, y + sy * 0.08, x, y + sy * 0.3);
  }
  const frameGeo = new THREE.BufferGeometry();
  frameGeo.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  frame.add(new THREE.LineSegments(frameGeo, new THREE.LineBasicMaterial({ color: INK, transparent: true, opacity: 0.75 })));
  const head = new THREE.Mesh(new THREE.PlaneGeometry(REC_W - 0.2, (REC_W - 0.2) * (48 / 512)), new THREE.MeshBasicMaterial({ map: textTexture("STRUCTURED RECORD · SECTION A—A"), transparent: true }));
  head.position.set(0, recTop + 0.25, 0.01);
  frame.add(head);
  root.add(frame);

  // scan plane of light
  const scan = new THREE.Group();
  const bar = new THREE.Mesh(new THREE.PlaneGeometry(DOC_W + 0.5, 0.035), new THREE.MeshBasicMaterial({ color: EVIDENCE, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthTest: false }));
  const glowC = document.createElement("canvas");
  glowC.width = 4; glowC.height = 64;
  const gg = glowC.getContext("2d")!;
  const grad = gg.createLinearGradient(0, 0, 0, 64);
  grad.addColorStop(0, "rgba(207,234,255,0.55)"); grad.addColorStop(1, "rgba(207,234,255,0)");
  gg.fillStyle = grad; gg.fillRect(0, 0, 4, 64);
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(DOC_W + 0.3, 0.7), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(glowC), transparent: true, blending: THREE.AdditiveBlending, depthTest: false }));
  glow.position.y = 0.35;
  scan.add(bar, glow);
  scan.visible = false;
  scan.renderOrder = 5;
  root.add(scan);

  let docs: DocObj[] = [];
  let fields: FieldObj[] = [];
  let explode = opts.mode === "scrub" ? 0 : 0;
  let explodeTarget = 0;
  let progress = 0;
  let scanDoc: string | null = null;
  let yaw = 0, pitch = 0, yawV = 0;
  let orderSeq = 0;
  let lowQuality = false;

  const docPose = (i: number, n: number, e: number) => {
    const k = i - (n - 1) / 2;
    const pos = new THREE.Vector3(stackC.x + k * 0.62 * e, stackC.y - k * 0.16 * e + k * 0.012, -k * 1.05 * e - i * 0.03);
    return { pos, ry: 0.12 + 0.42 * e, rx: -0.04 - 0.1 * e };
  };
  const slotPos = (slot: number) => new THREE.Vector3(recC.x, recC.y + recTop - (slot + 0.5) * ROW, 0.03);

  function setDocs(next: SceneDoc[]) {
    const keep = new Map(docs.map((d) => [d.doc.id, d]));
    const out: DocObj[] = [];
    for (const d of next.slice(0, 9)) {
      const ex = keep.get(d.id);
      if (ex && ex.doc.name === d.name) { out.push(ex); keep.delete(d.id); continue; }
      const mat = new THREE.MeshBasicMaterial({ map: docTexture(d), transparent: true, side: THREE.DoubleSide, opacity: 0 });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(DOC_W, DOC_H), mat);
      root.add(mesh);
      out.push({ doc: d, mesh, lit: 0 });
    }
    keep.forEach((d) => { root.remove(d.mesh); (d.mesh.material as THREE.MeshBasicMaterial).map?.dispose(); (d.mesh.material as THREE.Material).dispose(); d.mesh.geometry.dispose(); });
    docs = out;
  }

  function dropField(o: FieldObj) {
    root.remove(o.sprite, o.trail);
    o.sprite.material.map?.dispose(); o.sprite.material.dispose();
    o.trail.geometry.dispose(); (o.trail.material as THREE.Material).dispose();
    if (o.ring) { root.remove(o.ring); o.ring.geometry.dispose(); (o.ring.material as THREE.Material).dispose(); }
  }

  function setFields(next: SceneField[]) {
    const have = new Map(fields.map((f) => [f.f.id, f]));
    for (const f of next) {
      const ex = have.get(f.id);
      if (ex) {
        if (!!ex.f.conflict !== !!f.conflict || ex.f.value !== f.value) { // a later real event changed it (e.g. resolve found a conflict)
          ex.f = f;
          ex.sprite.material.map?.dispose();
          ex.sprite.material.map = tagTexture(f);
          ex.sprite.material.needsUpdate = true;
          if (f.conflict && !ex.ring) ex.ring = makeRing(ex.slot, f.id);
        }
        continue;
      }
      const order = orderSeq++;
      const slot = order % SLOTS;
      const di = Math.max(0, docs.findIndex((d) => d.doc.id === f.docId));
      const n = Math.max(1, docs.length);
      const from = docPose(di, n, 1).pos.clone().add(new THREE.Vector3(0.2, (rnd(f.id) - 0.5) * DOC_H * 0.6, 0.15));
      const to = slotPos(slot);
      const mid = from.clone().lerp(to, 0.5).add(portrait ? new THREE.Vector3(2.2 - rnd(f.id + "m") * 4.4, 0.4, 2.2) : new THREE.Vector3(0, 1.5 + rnd(f.id + "m") * 1.2, 1.6));
      const curve = new THREE.QuadraticBezierCurve3(from, mid, to);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tagTexture(f), transparent: true, opacity: 0, depthTest: false }));
      sprite.scale.set(REC_W - 0.22, (REC_W - 0.22) * (88 / 640), 1);
      sprite.renderOrder = 10;
      const tg = new THREE.BufferGeometry().setFromPoints(curve.getPoints(28));
      const trail = new THREE.Line(tg, new THREE.LineBasicMaterial({ color: f.conflict ? PENCIL : EVIDENCE, transparent: true, opacity: 0.4 }));
      trail.geometry.setDrawRange(0, 0);
      root.add(trail, sprite);
      const o: FieldObj = { f, sprite, trail, ring: f.conflict ? makeRing(slot, f.id) : null, curve, slot, p: opts.reduced ? 1.35 : 0, fade: 1, order };
      fields.push(o);
    }
    // in live mode the record is a ledger: a slot's older occupant gives way to the newest field
    const live = new Set(next.map((f) => f.id));
    fields = fields.filter((o) => { if (live.has(o.f.id)) return true; dropField(o); return false; });
  }

  function makeRing(slot: number, id: string): THREE.Line {
    const p = slotPos(slot);
    const rpts: THREE.Vector3[] = [];
    const rx = REC_W / 2 + 0.06, ry = ROW * 0.62;
    for (let i = 0; i <= 72; i++) {
      const a = -2.3 + (i / 72) * Math.PI * 2.12; // overshoots like a hand-drawn circle
      const w = 1 + (rnd(id + i) - 0.5) * 0.05 + (i / 72) * 0.04;
      rpts.push(new THREE.Vector3(p.x + Math.cos(a) * rx * w, p.y + Math.sin(a) * ry * w, 0.08));
    }
    const ring = new THREE.Line(new THREE.BufferGeometry().setFromPoints(rpts), new THREE.LineBasicMaterial({ color: PENCIL, depthTest: false, transparent: true }));
    ring.geometry.setDrawRange(0, 0);
    ring.renderOrder = 12;
    root.add(ring);
    return ring;
  }

  // ---- interaction: drag to orbit a little ----
  let dragX: number | null = null;
  const el = renderer.domElement;
  const down = (e: PointerEvent) => { dragX = e.clientX; };
  const move = (e: PointerEvent) => { if (dragX == null) return; yawV = (e.clientX - dragX) * 0.004; yaw += yawV; dragX = e.clientX; };
  const up = () => { dragX = null; };
  el.addEventListener("pointerdown", down);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);

  let w = 0, h = 0;
  const resize = () => {
    w = host.clientWidth || 1; h = host.clientHeight || 1;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const tall = camera.aspect < 1.15;
    if (tall !== portrait) {
      portrait = tall;
      if (portrait) { stackC.set(-0.2, 2.45, 0); recC.set(0, -2.55, 0); } else { stackC.set(-3.5, 0, 0); recC.set(3.4, 0, 0); }
      frame.position.copy(recC);
      const keep = fields.map((o) => ({ f: o.f, p: o.p }));
      fields.forEach(dropField);
      fields = [];
      orderSeq = 0;
      setFields(keep.map((k) => k.f));
      fields.forEach((o, i) => { o.p = keep[i].p; });
    }
    if (portrait) {
      camera.position.set(0, 0.2, 16.4 * Math.max(1, 0.62 / camera.aspect));
      camera.lookAt(0, -0.05, 0);
    } else {
      camera.position.set(-0.5, 0.5, Math.max(10.6, 19.6 / camera.aspect));
      camera.lookAt(-0.5, -0.1, 0);
    }
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(host);
  resize();

  let visible = true;
  const io = new IntersectionObserver((es) => { visible = es[0]?.isIntersecting ?? true; });
  io.observe(host);

  let raf = 0, last = performance.now(), frames = 0, fpsT = last, fps = 60, slowFor = 0, stopped = false;
  const tmp = new THREE.Vector3();
  const tick = (now: number) => {
    if (stopped) return;
    raf = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!visible || document.hidden) return;
    frames++;
    if (now - fpsT >= 1000) {
      fps = (frames * 1000) / (now - fpsT); frames = 0; fpsT = now;
      slowFor = fps < 30 && fps > 6 ? slowFor + 1 : 0; // below ~6 fps the tab is being throttled in the background, not struggling
      if (slowFor >= 3 && !lowQuality) { lowQuality = true; pr = 1; renderer.setPixelRatio(1); resize(); } // auto-degrade
    }
    const time = now / 1000;

    if (opts.mode === "scrub") explode = ease(clamp(progress / 0.2));
    else explode += (explodeTarget - explode) * Math.min(1, dt * 3);

    let scanning: string | null = scanDoc, scanLocal = (time * 0.55) % 1;
    if (opts.mode === "scrub") {
      scanning = null;
      const s = clamp((progress - 0.14) / 0.68);
      if (s > 0 && s < 1 && docs.length) {
        const usedDocs = docs.filter((d) => fields.some((f) => f.f.docId === d.doc.id));
        const list = usedDocs.length ? usedDocs : docs;
        const x = s * list.length;
        scanning = list[Math.min(list.length - 1, Math.floor(x))].doc.id;
        scanLocal = x % 1;
      }
    }

    docs.forEach((d, i) => {
      const pose = docPose(i, docs.length, explode);
      d.mesh.position.lerp(pose.pos, opts.reduced ? 1 : Math.min(1, dt * 8));
      d.mesh.position.y += Math.sin(time * 0.7 + i * 1.3) * 0.0012 * explode;
      d.mesh.rotation.set(pose.rx, pose.ry, 0);
      const on = scanning === d.doc.id ? 1 : 0;
      d.lit += (on - d.lit) * Math.min(1, dt * 6);
      const m = d.mesh.material as THREE.MeshBasicMaterial;
      m.opacity += ((0.72 + 0.28 * d.lit + (1 - explode) * 0.2) - m.opacity) * Math.min(1, dt * 5);
      m.color.setScalar(0.72 + 0.28 * d.lit);
      if (on) {
        scan.visible = true;
        scan.position.copy(d.mesh.position);
        scan.rotation.copy(d.mesh.rotation);
        scan.translateY(DOC_H / 2 - scanLocal * DOC_H);
        scan.translateZ(0.03);
      }
    });
    if (!scanning) scan.visible = false;

    const newest = new Map<number, number>();
    fields.forEach((o) => { if (o.p > 0.75) newest.set(o.slot, Math.max(newest.get(o.slot) ?? -1, o.order)); });
    fields.forEach((o) => {
      if (opts.mode === "scrub") {
        const usedDocs = docs.filter((d) => fields.some((f) => f.f.docId === d.doc.id));
        const di = Math.max(0, usedDocs.findIndex((d) => d.doc.id === o.f.docId));
        const per = fields.filter((f) => f.f.docId === o.f.docId);
        const k = per.indexOf(o);
        const seg0 = 0.14 + 0.68 * ((di + (k + 0.6) / (per.length + 0.6)) / Math.max(1, usedDocs.length));
        o.p = opts.reduced ? 1.35 : clamp((progress - seg0) / 0.13, 0, 1.35);
      } else if (o.p < 1.35) o.p = Math.min(1.35, o.p + dt / 0.95);
      const fp = ease(clamp(o.p));
      o.curve.getPoint(fp, tmp);
      o.sprite.position.copy(tmp);
      const gone = (newest.get(o.slot) ?? -1) > o.order;
      o.fade += ((gone ? 0 : 1) - o.fade) * Math.min(1, dt * 6);
      o.sprite.material.opacity = clamp(o.p / 0.12) * o.fade;
      const sc = 0.55 + 0.45 * fp + Math.sin(clamp((o.p - 0.92) / 0.2) * Math.PI) * 0.05; // settle bounce
      o.sprite.scale.set((REC_W - 0.22) * sc, (REC_W - 0.22) * (88 / 640) * sc, 1);
      o.trail.visible = !lowQuality;
      o.trail.geometry.setDrawRange(0, Math.round(fp * 29));
      (o.trail.material as THREE.LineBasicMaterial).opacity = 0.42 * o.fade * (1 - clamp((o.p - 1) / 0.35) * 0.6);
      if (o.ring) {
        o.ring.geometry.setDrawRange(0, Math.round(clamp((o.p - 1) / 0.33) * 73));
        (o.ring.material as THREE.LineBasicMaterial).opacity = o.fade;
      }
    });

    if (dragX == null) { yawV *= 0.92; yaw += yawV; yaw *= 0.985; }
    const drift = opts.mode === "scrub" ? (progress - 0.5) * 0.22 : Math.sin(time * 0.25) * 0.04;
    root.rotation.y = clamp(yaw, -0.9, 0.9) + drift;
    root.rotation.x = clamp(pitch, -0.4, 0.4);
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(tick);

  return {
    setDocs,
    setFields,
    setProgress(t: number) { progress = clamp(t); },
    setLive(s: { explode: boolean; scanDoc: string | null }) { explodeTarget = s.explode ? 1 : 0; scanDoc = s.scanDoc; },
    orbit(dyaw: number, dpitch: number) { yaw += dyaw; pitch = clamp(pitch + dpitch, -0.4, 0.4); },
    stats: () => ({ fps: Math.round(fps), lowQuality, pixelRatio: pr, docs: docs.length, fields: fields.length }),
    dispose() {
      stopped = true;
      cancelAnimationFrame(raf);
      ro.disconnect(); io.disconnect();
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      fields.forEach(dropField);
      setDocs([]);
      renderer.dispose();
      el.remove();
    },
  };
}

export type ExtractionScene = ReturnType<typeof createExtractionScene>;
