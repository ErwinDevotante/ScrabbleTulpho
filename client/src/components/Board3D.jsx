import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import {
  WebGLRenderer, Scene, PerspectiveCamera, Color, Group, Mesh, PlaneGeometry, BoxGeometry, Shape, ExtrudeGeometry, MeshStandardMaterial,
  MeshBasicMaterial, CanvasTexture, SRGBColorSpace, HemisphereLight, SpotLight, PCFShadowMap, Raycaster, Vector2, Vector3, Plane, MathUtils,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BOARD_SIZE, PREMIUM } from '@shared/boardConfig.js';
import { TILE_STEP_MS, TILE_LAND_MS, boundsOf, runMove, reducedMotion } from '../camera.js';

const N = BOARD_SIZE, HALF = N / 2, TILE_H = 0.26;
const LABEL = { TW: ['TRIPLE', 'WORD'], DW: ['DOUBLE', 'WORD'], TL: ['TRIPLE', 'LETTER'], DL: ['DOUBLE', 'LETTER'] };
const at = (r, c) => [c - HALF + 0.5, r - HALF + 0.5]; // world x, z of a square (1 unit = 1 square)
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const FONT = "'Gabarito Variable', sans-serif";

function canvasTexture(w, h, draw, aniso) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  draw(cv.getContext('2d'), w, h);
  const t = new CanvasTexture(cv);
  t.colorSpace = SRGBColorSpace; t.anisotropy = aniso;
  return t;
}

function drawBoard(g, S) {
  const u = S / N;
  g.fillStyle = css('--grid'); g.fillRect(0, 0, S, S);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
    const p = PREMIUM[r][c], x = c * u, y = r * u;
    g.fillStyle = css({ TW: '--tw', DW: '--dw', ST: '--st', TL: '--tl', DL: '--dl' }[p] || '--cell');
    g.beginPath(); g.roundRect(x + u * 0.025, y + u * 0.025, u * 0.95, u * 0.95, u * 0.05); g.fill();
    g.fillStyle = p === 'TW' || p === 'TL' ? '#fff' : p === 'DL' ? '#0e3553' : '#571a14';
    if (p === 'ST') { g.font = `700 ${u * 0.72}px sans-serif`; g.fillText('★', x + u / 2, y + u * 0.54); }
    else if (p) { g.font = `600 ${u * 0.215}px ${FONT}`; LABEL[p].forEach((w, i) => g.fillText(w, x + u / 2, y + u * (0.38 + i * 0.25))); }
  }
}

/** The whole 3D table, outside React. Renders only while something moves, so an idle board costs nothing. */
class Table {
  constructor(el) {
    this.el = el;
    this.renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.aniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    el.appendChild(this.renderer.domElement);
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(30, 1, 0.5, 200);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    Object.assign(this.controls, { enableDamping: false, minDistance: 6, maxDistance: 60, maxPolarAngle: 1.3, zoomSpeed: 0.8 });
    this.controls.addEventListener('start', () => { this.view = null; this.cancelMove(); this.onUser?.(); this.wake(); });
    this.controls.addEventListener('change', () => this.wake());

    this.scene.add(new HemisphereLight(0xffffff, 0x50645c, 1.5));
    const lamp = new SpotLight(0xfff4e6, 1350, 0, 0.62, 0.65, 2);
    lamp.position.set(-7, 21, -9);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(2048, 2048); lamp.shadow.bias = -0.0004; lamp.shadow.normalBias = 0.02; lamp.shadow.radius = 4;
    this.scene.add(lamp, lamp.target);

    this.table = new Mesh(new PlaneGeometry(160, 160), new MeshStandardMaterial({ roughness: 1 }));
    this.table.rotation.x = -Math.PI / 2; this.table.position.y = -0.7; this.table.receiveShadow = true;
    this.frame = new Mesh(new BoxGeometry(N + 1.2, 0.7, N + 1.2), new MeshStandardMaterial({ roughness: 0.55 }));
    this.frame.position.y = -0.36; this.frame.castShadow = this.frame.receiveShadow = true;
    this.top = new Mesh(new PlaneGeometry(N, N), new MeshStandardMaterial({ roughness: 1 }));
    this.top.rotation.x = -Math.PI / 2; this.top.receiveShadow = true;
    this.scene.add(this.table, this.frame, this.top);

    const s = 0.41, k = 0.1, sh = new Shape(); // rounded square
    sh.moveTo(-s + k, -s); sh.lineTo(s - k, -s); sh.quadraticCurveTo(s, -s, s, -s + k); sh.lineTo(s, s - k); sh.quadraticCurveTo(s, s, s - k, s);
    sh.lineTo(-s + k, s); sh.quadraticCurveTo(-s, s, -s, s - k); sh.lineTo(-s, -s + k); sh.quadraticCurveTo(-s, -s, -s + k, -s);
    this.bodyGeo = new ExtrudeGeometry(sh, { depth: TILE_H - 0.08, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.04, bevelSegments: 3, curveSegments: 5 });
    this.bodyGeo.rotateX(-Math.PI / 2); this.bodyGeo.translate(0, 0.04, 0);
    this.faceGeo = new PlaneGeometry(0.84, 0.84); this.faceGeo.rotateX(-Math.PI / 2);
    this.ringGeo = new PlaneGeometry(1.08, 1.08); this.ringGeo.rotateX(-Math.PI / 2);
    this.bodyMat = new MeshStandardMaterial({ roughness: 0.5 });
    this.ringMat = new MeshBasicMaterial({ transparent: true, depthWrite: false });
    this.glowMat = new MeshBasicMaterial({ transparent: true, depthWrite: false, opacity: 0.55 });
    this.faces = new Map();
    this.tiles = new Map(); // 'r,c' -> { group, sig, from }
    this.rings = new Group(); this.scene.add(this.rings);
    this.view = null; this.raf = 0; this.last = 0; this.cancelMove = () => {};
    this.theme();
    this.resize();
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(el);
    this.pick();
    // letters are drawn into textures, so redraw once the web font is in
    document.fonts?.load(`700 40px ${FONT}`).then(() => { if (!this.dead) this.theme(); }).catch(() => {});
  }

  theme() {
    const bg = new Color(css('--bg'));
    this.scene.background = bg;
    this.table.material.color.copy(bg).multiplyScalar(1.15);
    this.frame.material.color.set(css('--frame'));
    this.bodyMat.color.set(css('--tile'));
    this.top.material.map?.dispose();
    this.top.material.map = canvasTexture(2048, 2048, drawBoard, this.aniso);
    this.top.material.needsUpdate = true;
    for (const m of this.faces.values()) { m.map.dispose(); m.dispose(); }
    this.faces.clear();
    for (const t of this.tiles.values()) if (t.face) t.face.material = this.faceMat(t.tile);
    const ring = canvasTexture(128, 128, (g) => { g.strokeStyle = css('--accent'); g.lineWidth = 11; g.beginPath(); g.roundRect(9, 9, 110, 110, 20); g.stroke(); }, 1);
    this.ringMat.map?.dispose(); this.ringMat.map = this.glowMat.map = ring;
    this.ringMat.needsUpdate = this.glowMat.needsUpdate = true;
    this.wake();
  }

  faceMat(t) {
    const key = `${t.letter}${t.blank ? '?' : ''}`;
    if (!this.faces.has(key)) {
      const map = canvasTexture(160, 160, (g, S) => {
        g.fillStyle = css('--tile'); g.fillRect(0, 0, S, S);
        g.textAlign = 'center'; g.textBaseline = 'alphabetic';
        g.fillStyle = css(t.blank ? '--blank-ink' : '--tile-text');
        g.font = `700 ${S * 0.72}px ${FONT}`; g.fillText(t.letter, S * 0.48, S * 0.75);
        if (!t.blank) { g.textAlign = 'right'; g.font = `600 ${S * 0.25}px ${FONT}`; g.fillText(String(t.value), S * 0.965, S * 0.95); }
      }, this.aniso);
      this.faces.set(key, new MeshStandardMaterial({ map, roughness: 0.9 }));
    }
    return this.faces.get(key);
  }

  /** Bring the tiles in line with the state. `falling` lists the squares of the newest move, in order. */
  setTiles(board, drafts, falling) {
    const want = new Map();
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (board[r][c]) want.set(`${r},${c}`, { ...board[r][c], sig: `${board[r][c].letter}${board[r][c].n}` });
    for (const { r, c } of drafts) if (!board[r]?.[c]) want.set(`${r},${c}`, { sig: 'draft' });
    for (const [k, t] of this.tiles) if (want.get(k)?.sig !== t.sig) { this.scene.remove(t.group); this.tiles.delete(k); }
    const order = new Map(falling.map((c, i) => [`${c.r},${c.c}`, i]));
    const calm = reducedMotion() || !this.seen;
    for (const [k, tile] of want) {
      if (this.tiles.has(k)) continue;
      const [r, c] = k.split(',').map(Number), [x, z] = at(r, c), draft = tile.sig === 'draft';
      const group = new Group(), body = new Mesh(this.bodyGeo, this.bodyMat);
      body.castShadow = body.receiveShadow = true; group.add(body);
      let face = null;
      if (!draft) { face = new Mesh(this.faceGeo, this.faceMat(tile)); face.position.y = TILE_H + 0.002; face.receiveShadow = true; group.add(face); }
      group.position.set(x, 0, z);
      group.rotation.y = Math.sin(r * 12.9 + c * 78.2) * 0.022; // hand-placed, not machine-placed
      const i = order.get(k);
      const from = !calm && (draft || i !== undefined) ? performance.now() + (draft ? 0 : i * TILE_STEP_MS) : 0;
      if (from) group.visible = false;
      this.scene.add(group);
      this.tiles.set(k, { group, face, tile, sig: tile.sig, from, spin: group.rotation.y });
    }
    this.seen = true;
    this.wake();
  }

  setRings(last, selected) {
    this.rings.clear();
    const add = (cells, mat) => { for (const { r, c } of cells) { const m = new Mesh(this.ringGeo, mat), [x, z] = at(r, c); m.position.set(x, TILE_H + 0.012, z); m.userData.k = `${r},${c}`; this.rings.add(m); } };
    if (selected?.length) add(selected, this.ringMat); else add(last, this.glowMat);
    this.wake();
  }

  resize() {
    const w = this.el.clientWidth, h = this.el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.home(!this.placed); this.placed = true;
  }

  /** Nearest distance at which the whole board is in frame, seen from the seat at the head of the table. */
  homeView() {
    const v = { x: 0, z: 0.35, polar: 0.62, az: 0, dist: 20 };
    const cam = this.camera.clone(), p = new Vector3(), e = HALF + 0.75;
    for (v.dist = 20; v.dist < 58; v.dist += 0.5) {
      this.place(cam, v); cam.updateMatrixWorld();
      if ([[-e, -e], [e, -e], [-e, e], [e, e]].every(([x, z]) => { p.set(x, 0, z).project(cam); return Math.abs(p.x) < 0.985 && Math.abs(p.y) < 0.97; })) break;
    }
    return v;
  }
  place(cam, v) {
    const s = Math.sin(v.polar) * v.dist;
    cam.position.set(v.x + s * Math.sin(v.az), Math.cos(v.polar) * v.dist, v.z + s * Math.cos(v.az));
    cam.lookAt(v.x, 0, v.z);
  }
  home(snap = false) {
    this.go(this.homeView(), 3.2);
    if (snap || reducedMotion()) { this.place(this.camera, this.view); this.controls.target.set(this.view.x, 0, this.view.z); this.view = null; this.controls.update(); }
  }
  go(view, speed) { this.view = view; this.speed = speed; this.wake(); }
  frame_(cells, { close = 1, speed = 4, swing = 0 } = {}) {
    if (!cells?.length) return;
    const b = boundsOf(cells), [x, z] = at(b.r, b.c);
    // step back further in a tall, narrow frame so the ends of the word stay visible
    const dist = Math.min(this.homeView().dist, (7.5 + Math.max(0, b.span - 2) * 2.1) * close * Math.max(1, 1.25 / this.camera.aspect));
    this.go({ x: MathUtils.clamp(x, -6, 6), z: MathUtils.clamp(z, -6, 6), polar: 0.8, az: swing, dist }, speed);
  }
  playMove(cells, word) {
    this.cancelMove();
    const side = boundsOf(word).c > 7 ? 1 : -1;
    this.cancelMove = runMove(cells, {
      tile: (c, i) => this.frame_([c], { speed: i ? 5 : 7, swing: side * (0.34 - i * 0.05) }),
      word: () => this.frame_(word, { close: 1.1, speed: 3.6, swing: side * 0.06 }),
      done: () => this.home(),
    });
  }

  wake() { if (!this.raf && !this.dead) { this.last = performance.now(); this.raf = requestAnimationFrame((t) => this.tick(t)); } }
  tick(t) {
    this.raf = 0;
    const dt = Math.min(0.1, Math.max(0.001, (t - this.last) / 1000)); this.last = t;
    let busy = false;
    const now = performance.now(), hidden = new Set();
    for (const [k, o] of this.tiles) {
      if (!o.from) continue;
      const p = (now - o.from) / TILE_LAND_MS;
      busy = true;
      if (p < 0.6) hidden.add(k);
      if (p < 0) continue;
      o.group.visible = true;
      if (p < 1) { o.group.position.y = 5 * (1 - p * p); o.group.rotation.set((1 - p) * 0.7, o.spin + (1 - p) * 0.8, (1 - p) * -0.4); }
      else if (p < 1.6) { const q = (p - 1) / 0.6; o.group.rotation.set(0, o.spin, 0); o.group.position.y = 0.22 * 4 * q * (1 - q) * (1 - q); }
      else { o.group.position.y = 0; o.group.rotation.set(0, o.spin, 0); o.from = 0; }
    }
    for (const m of this.rings.children) m.visible = !hidden.has(m.userData.k);
    if (this.view) {
      const v = this.view, tg = this.controls.target, off = this.camera.position.clone().sub(tg);
      const cur = { x: tg.x, z: tg.z, dist: off.length(), polar: Math.acos(MathUtils.clamp(off.y / off.length(), -1, 1)), az: Math.atan2(off.x, off.z) };
      const f = 1 - Math.exp(-dt * this.speed);
      let left = 0;
      for (const key of ['x', 'z', 'dist', 'polar', 'az']) { left += Math.abs(v[key] - cur[key]); cur[key] += (v[key] - cur[key]) * f; }
      if (left < 0.004) this.view = null; else busy = true;
      this.place(this.camera, cur); tg.set(cur.x, 0, cur.z);
    }
    this.renderer.render(this.scene, this.camera);
    if (busy) this.raf = requestAnimationFrame((x) => this.tick(x));
  }

  pick() {
    const ray = new Raycaster(), m = new Vector2(), plane = new Plane(new Vector3(0, 1, 0), -TILE_H), hit = new Vector3();
    let down = null;
    const cv = this.renderer.domElement;
    cv.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
    cv.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
      const b = cv.getBoundingClientRect();
      m.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1);
      ray.setFromCamera(m, this.camera);
      if (!ray.ray.intersectPlane(plane, hit)) return;
      const c = Math.floor(hit.x + HALF), r = Math.floor(hit.z + HALF);
      if (r >= 0 && c >= 0 && r < N && c < N) this.onCell?.(r, c);
    });
    cv.addEventListener('dblclick', () => this.home());
  }

  dispose() {
    this.dead = true; this.cancelMove(); cancelAnimationFrame(this.raf); this.ro.disconnect(); this.controls.dispose();
    this.scene.traverse((o) => { o.geometry?.dispose(); if (o.material) { o.material.map?.dispose(); o.material.dispose(); } });
    for (const x of this.faces.values()) { x.map.dispose(); x.dispose(); }
    this.renderer.dispose(); this.renderer.domElement.remove();
  }
}

/** Drop-in 3D counterpart of InteractiveBoardViewport for the shared screen (same ref API where the host needs it). */
const Board3D = forwardRef(function Board3D({ board, lastMove, tentativeCells, aim, selectedWordCells, onTileClick, theme, onUnavailable }, ref) {
  const el = useRef(null), t = useRef(null);
  const cb = useRef({}); cb.current = { board, onTileClick };
  useEffect(() => {
    try { t.current = new Table(el.current); } catch { onUnavailable?.(); return undefined; }
    t.current.onCell = (r, c) => { if (cb.current.board[r][c]) cb.current.onTileClick?.(r, c); };
    const lost = (e) => { e.preventDefault(); onUnavailable?.(); };
    t.current.renderer.domElement.addEventListener('webglcontextlost', lost);
    return () => { t.current?.renderer.domElement.removeEventListener('webglcontextlost', lost); t.current?.dispose(); t.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const drafts = aim?.cells || [];
  const newest = tentativeCells?.length ? tentativeCells : lastMove?.cells || [];
  const sig = JSON.stringify([board.map((row) => row.map((x) => x && `${x.letter}${x.n}`)), drafts]);
  useEffect(() => { t.current?.setTiles(board, drafts, newest); }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { t.current?.setRings(newest, selectedWordCells); }, [JSON.stringify(newest), selectedWordCells]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { t.current?.theme(); }, [theme]);
  useImperativeHandle(ref, () => ({
    reset: () => { t.current?.cancelMove(); t.current?.home(); },
    focusCells: (cells) => { t.current?.cancelMove(); t.current?.frame_(cells, { close: 1.15 }); },
    followDraft: (cells) => { t.current?.cancelMove(); t.current?.frame_(cells, { close: 1.35, speed: 3.5, swing: 0.1 }); },
    playMove: (cells, word) => t.current?.playMove(cells, word),
  }), []);
  return <div ref={el} className="b3d" data-board3d role="img" aria-label="Board in 3D. Drag to turn it, scroll or pinch to zoom, double-click to reset." />;
});
export default Board3D;
