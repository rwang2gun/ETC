import {
  AnimationMixer, CircleGeometry, Color, DirectionalLight, GLTFExporter, GLTFLoader, HemisphereLight, Mesh,
  NeutralToneMapping, OrbitControls, PerspectiveCamera, Scene, ShadowMaterial, Timer, WebGLRenderer,
} from './lib/three.bundle.js';
import { DEFAULT_COLORS, buildPrompt, compact, errorReport, exampleSpec, extractJson, normalize } from './spec.js';

const STORE = 'character-maker:spec';
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

let catalog;
let spec;
let model;

// ───────── 3D 화면 ─────────

const canvas = $('view');
const scene = new Scene();
scene.background = new Color('#dfe7ea');
const camera = new PerspectiveCamera(28, 1, 0.1, 50);
camera.position.set(1.5, 1.35, 5);
let renderer;
let controls;

function initView() {
  renderer = new WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  scene.add(new HemisphereLight('#ffffff', '#b9a99a', 2.1));
  const sun = new DirectionalLight('#fff4e6', 2.2);
  sun.position.set(2, 4, 3.5);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -1.5, right: 1.5, top: 2, bottom: -1.5, near: 1, far: 10 });
  sun.shadow.normalBias = 0.02;
  sun.shadow.radius = 5;
  scene.add(sun);
  const ground = new Mesh(new CircleGeometry(4, 48), new ShadowMaterial({ opacity: 0.18 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 0.88, 0);
  controls.enableDamping = true;
  controls.enablePan = false;
  controls.minDistance = 2;
  controls.maxDistance = 9;
  controls.maxPolarAngle = Math.PI * 0.55;
  new ResizeObserver(resize).observe(canvas);
  resize();
}

function resize() {
  const { clientWidth: w, clientHeight: h } = canvas;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // 세로로 좁은 화면에서도 좌우가 잘리지 않게 시야를 넓힌다.
  camera.fov = camera.aspect < 0.8 ? 28 * (0.8 / camera.aspect) : 28;
  camera.updateProjectionMatrix();
}

/** 부품 이름(예: hair__bun) → 노드와 재질. 재질은 부품끼리 색이 섞이지 않게 복제한다. */
async function loadModel() {
  const gltf = await new GLTFLoader().loadAsync('./assets/character.glb');
  const parts = {};
  for (const node of gltf.scene.getObjectByName('rig').children) {
    if (node.isBone) continue;
    const materials = {};
    const meshes = [];
    node.traverse((m) => {
      if (!m.isMesh) return;
      m.castShadow = m.receiveShadow = true;
      m.frustumCulled = false;
      m.material = m.material.clone();
      materials[m.material.name] = m.material;
      meshes.push(m);
    });
    parts[node.name] = { node, materials, meshes };
  }
  for (const id of ['blush', 'brows']) for (const m of parts[`face__${id}`].meshes) m.castShadow = false;
  scene.add(gltf.scene);
  const mixer = new AnimationMixer(gltf.scene);
  const actions = Object.fromEntries(gltf.animations.map((clip) => [clip.name, mixer.clipAction(clip)]));
  model = { root: gltf.scene, clips: gltf.animations, parts, mixer, actions, playing: null };
}

function render() {
  const { parts } = model;
  const paint = (name, colors) => {
    parts[name].node.visible = true;
    for (const [mat, value] of Object.entries(colors)) parts[name].materials[mat]?.color.set(value);
  };
  for (const { node } of Object.values(parts)) node.visible = false;

  paint('body', { skin: spec.skin });
  const { face } = spec;
  paint(`eyes__${face.eyes}`, { eye: face.eye_color });
  paint(`mouth__${face.mouth}`, {});
  paint('face__brows', { primary: new Color(spec.hair.color).lerp(new Color('#2B2326'), 0.35) });
  if (face.blush) paint('face__blush', { blush: new Color(spec.skin).lerp(new Color('#F0506E'), 0.32) });
  shapeEyes(0);

  const hat = catalog.slots.headwear.items[spec.headwear.asset];
  for (const slot of Object.keys(catalog.slots)) {
    const { asset, color, accent } = spec[slot];
    if (asset === 'none') continue;
    const colors = { primary: color, accent };
    paint(`${slot}__${asset}`, colors);
    if (parts[`${slot}__${asset}__top`] && !hat?.coversTop) paint(`${slot}__${asset}__top`, colors);
  }
  play(spec.animation);
  $('name').textContent = spec.name;
}

function play(name) {
  if (model.playing === name) return;
  const next = model.actions[name].reset().play();
  if (model.playing) next.crossFadeFrom(model.actions[model.playing], 0.25);
  model.playing = name;
}

function blink(time) {
  const phase = time % 3.7;
  const amount = phase < 0.16 && spec.face.eyes === 'round' ? Math.sin((phase / 0.16) * Math.PI) : 0;
  shapeEyes(amount);
}

/** 변형은 서로 더해지므로, 감는 만큼 크기 변형을 줄여야 어떤 크기에서도 눈이 똑같이 감긴다. */
function shapeEyes(blinkAmount) {
  const size = (spec.face.eye_size - 0.5) * 2 * (1 - blinkAmount);
  for (const m of model.parts[`eyes__${spec.face.eyes}`].meshes) {
    m.morphTargetInfluences[m.morphTargetDictionary.big] = Math.max(0, size);
    m.morphTargetInfluences[m.morphTargetDictionary.small] = Math.max(0, -size);
    m.morphTargetInfluences[m.morphTargetDictionary.blink] = blinkAmount;
  }
}

// ───────── 명세 적용 ─────────

/** dragging: 색상 창이나 슬라이더를 쓰는 중. 편집 화면을 다시 만들면 조작이 끊긴다. */
function setSpec(next, dragging = false) {
  spec = next;
  try {
    localStorage.setItem(STORE, JSON.stringify(spec));
  } catch { /* 저장소가 막힌 브라우저에서도 계속 쓸 수 있다 */ }
  render();
  syncAnimations();
  if (!dragging) buildEditor();
}

function applyJson() {
  const text = $('json').value;
  const box = $('result');
  box.replaceChildren();
  if (!text.trim()) {
    box.append(el('p', { className: 'bad', textContent: '채팅의 답을 먼저 붙여넣으세요.' }));
    return;
  }
  const parsed = extractJson(text, catalog);
  const { spec: next, errors, warnings } = parsed
    ? normalize(parsed, catalog)
    : { errors: ['완전한 JSON을 찾지 못했습니다. 답이 중간에 잘렸거나 형식이 깨졌는지 확인하세요.'], warnings: [] };
  const list = (title, items, cls) => box.append(
    el('h2', { className: cls, textContent: title }),
    el('ul', {}, ...items.map((t) => el('li', { textContent: t }))),
  );
  if (errors.length) {
    list('적용하지 못했습니다', errors, 'bad');
    box.append(
      el('button', { textContent: '고쳐 달라는 글 복사', onclick: () => copy(errorReport(errors), '복사했습니다. 채팅에 붙여넣으세요.') }),
    );
    return;
  }
  setSpec(next);
  box.append(el('p', { textContent: `‘${next.name}’ 캐릭터를 만들었습니다.` }));
  if (next.unsupported.length) list('아직 표현할 수 없는 요청', next.unsupported, 'warn');
  if (warnings.length) list('고쳐서 적용한 부분', warnings, 'warn');
  document.querySelector('input[name="mode"][value="edit"]').checked = true;
}

// ───────── 직접 고치기 ─────────

function buildEditor() {
  const pane = $('pane-edit');
  const focused = pane.contains(document.activeElement) ? document.activeElement.dataset.path : null;
  const update = (path, value, dragging) => {
    const next = structuredClone(spec);
    const keys = path.split('.');
    const last = keys.pop();
    const target = keys.reduce((o, k) => o[k], next);
    target[last] = value;
    if (last === 'asset') {
      // 고유 색이 있는 부품(예: 검)으로 바꾸면 그 색을 쓰고, 거기서 벗어나면 슬롯 기본색으로 되돌린다.
      const [slot] = keys;
      const { items } = catalog.slots[slot];
      const colors = items[value]?.colors ?? (items[spec[slot].asset]?.colors && DEFAULT_COLORS[slot]);
      if (colors) [target.color, target.accent] = colors;
    }
    setSpec(next, dragging);
  };
  const get = (path) => path.split('.').reduce((o, k) => o[k], spec);
  const field = (label, input, path) => {
    input.dataset.path = path;
    return el('label', { className: 'field' }, label, input);
  };
  const select = (label, path, items) => field(label, el('select', {
    onchange: (e) => update(path, e.target.value),
  }, ...Object.entries(items).map(([id, text]) => new Option(text, id, false, id === get(path)))), path);
  const color = (label, path) => field(label, el('input', {
    type: 'color', value: get(path).toLowerCase(), oninput: (e) => update(path, e.target.value.toUpperCase(), true),
  }), path);

  const groups = [el('fieldset', {}, el('legend', { textContent: '얼굴' }),
    color('피부색', 'skin'),
    select('눈 모양', 'face.eyes', catalog.face.eyes.items),
    field('눈 크기', el('input', {
      type: 'range', min: 0, max: 1, step: 0.05, value: spec.face.eye_size,
      oninput: (e) => update('face.eye_size', Number(e.target.value), true),
    }), 'face.eye_size'),
    ...(spec.face.eyes === 'smile' ? [] : [color('눈 색', 'face.eye_color')]),
    select('입 모양', 'face.mouth', catalog.face.mouth.items),
    field('볼터치', el('input', {
      type: 'checkbox', checked: spec.face.blush, onchange: (e) => update('face.blush', e.target.checked),
    }), 'face.blush'))];
  for (const [slot, def] of Object.entries(catalog.slots)) {
    const labels = Object.fromEntries(Object.entries(def.items).map(([id, item]) => [id, item.label]));
    const { asset } = spec[slot];
    groups.push(el('fieldset', {}, el('legend', { textContent: def.label }),
      select('종류', `${slot}.asset`, def.optional ? { none: '없음', ...labels } : labels),
      ...(asset === 'none' ? [] : [color('색', `${slot}.color`)]),
      ...(def.items[asset]?.accent ? [color('포인트 색', `${slot}.accent`)] : [])));
  }
  pane.replaceChildren(...groups);
  if (focused) pane.querySelector(`[data-path="${focused}"]`)?.focus({ preventScroll: true });
}

function syncAnimations() {
  for (const b of $('animations').children) b.setAttribute('aria-pressed', b.dataset.id === spec.animation);
}

// ───────── 복사와 저장 ─────────

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), 2600);
}

async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // 클립보드 권한이 없는 인앱 브라우저용
    const area = el('textarea', { value: text });
    area.style.cssText = 'position:fixed;top:0;opacity:0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) return toast('복사하지 못했습니다. 다른 브라우저에서 열어 주세요.');
  }
  return toast(done);
}

function download(blob, ext) {
  const name = spec.name.replace(/[\\/:*?"<>|]/g, '').trim() || 'character';
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: `${name}.${ext}` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function savePng() {
  renderer.render(scene, camera);
  canvas.toBlob((blob) => (blob ? download(blob, 'png') : toast('이미지를 만들지 못했습니다.')), 'image/png');
}

async function saveGlb() {
  // 동작 중의 자세나 깜박임이 기본 자세로 저장되지 않게 잠시 되돌린다.
  model.mixer.stopAllAction();
  shapeEyes(0);
  model.playing = null;
  try {
    const data = await new GLTFExporter().parseAsync(model.root, { binary: true, onlyVisible: true, animations: model.clips });
    download(new Blob([data], { type: 'model/gltf-binary' }), 'glb');
  } catch (e) {
    console.error(e);
    toast('3D 파일을 만들지 못했습니다.');
  } finally {
    play(spec.animation);
  }
}

// ───────── 시작 ─────────

function bindUi() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  const openTab = (tab) => {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', on);
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute('aria-controls')).hidden = !on;
    }
  };
  tabs.forEach((tab, i) => {
    tab.onclick = () => openTab(tab);
    tab.onkeydown = (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const next = tabs[(i + step + tabs.length) % tabs.length];
      openTab(next);
      next.focus();
    };
  });

  for (const [id, label] of Object.entries(catalog.animations.items)) {
    const b = el('button', { textContent: label, onclick: () => setSpec({ ...spec, animation: id }) });
    b.dataset.id = id;
    $('animations').append(b);
  }
  $('copy').onclick = () => {
    const request = $('request').value;
    if (!request.trim()) {
      $('request').focus();
      return toast('원하는 캐릭터를 먼저 적어 주세요.');
    }
    const editing = document.querySelector('input[name="mode"]:checked').value === 'edit';
    return copy(buildPrompt(catalog, request, editing ? spec : null), '복사했습니다. 채팅에 붙여넣으세요.');
  };
  $('paste').onclick = async () => {
    try {
      $('json').value = await navigator.clipboard.readText();
      applyJson();
    } catch {
      $('json').focus();
      toast('입력칸을 길게 눌러 붙여넣어 주세요.');
    }
  };
  $('apply').onclick = applyJson;
  $('save-png').onclick = savePng;
  $('save-glb').onclick = saveGlb;
  $('copy-json').onclick = () => copy(JSON.stringify(compact(spec, catalog), null, 2), 'JSON을 복사했습니다.');
}

function savedSpec() {
  try {
    const { spec: saved, errors } = normalize(JSON.parse(localStorage.getItem(STORE)), catalog);
    if (!errors.length) return saved;
  } catch { /* 저장된 것이 없거나 깨졌으면 예시로 시작 */ }
  return { ...exampleSpec(catalog), unsupported: [] };
}

async function start() {
  const res = await fetch('./catalog.json');
  if (!res.ok) throw new Error(`catalog.json ${res.status}`);
  catalog = await res.json();
  initView();
  await loadModel();
  bindUi();
  setSpec(savedSpec());
  $('loading').remove();
  const timer = new Timer();
  timer.connect(document);
  renderer.setAnimationLoop((now) => {
    timer.update(now);
    model.mixer.update(timer.getDelta());
    blink(timer.getElapsed());
    controls.update();
    renderer.render(scene, camera);
  });
}

start().catch((e) => {
  console.error(e);
  $('loading').textContent = catalog && !renderer
    ? '이 브라우저에서 3D 화면을 열 수 없습니다. 다른 브라우저에서 열어 주세요.'
    : '캐릭터를 불러오지 못했습니다. 인터넷 연결을 확인하고 새로고침해 주세요.';
});
