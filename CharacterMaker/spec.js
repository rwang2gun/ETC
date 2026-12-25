// 캐릭터 명세(JSON)의 해석, 검증, 채팅용 지침 생성. 화면과 무관해서 node 로도 테스트한다.

const HEX = /^#[0-9a-f]{6}$/i;
const FACE_KEYS = ['eyes', 'eye_size', 'eye_color', 'mouth', 'blush'];

export const DEFAULT_COLORS = {
  skin: '#F6CFB2',
  eye: '#3B6FB5',
  hair: ['#5A3825', '#E8604C'],
  top: ['#4F86C6', '#F4F1EA'],
  bottom: ['#3A4256', '#3A4256'],
  shoes: ['#E8604C', '#F4F1EA'],
  headwear: ['#3B3470', '#E9B44C'],
  accessory: ['#C8443C', '#F4F1EA'],
  prop: ['#8A5A3B', '#5FC9E8'],
};

export function defaultSpec(catalog) {
  const spec = {
    version: catalog.version,
    name: '새 캐릭터',
    skin: DEFAULT_COLORS.skin,
    face: {
      eyes: catalog.face.eyes.default,
      eye_size: 0.5,
      eye_color: DEFAULT_COLORS.eye,
      mouth: catalog.face.mouth.default,
      blush: true,
    },
  };
  for (const [slot, def] of Object.entries(catalog.slots)) spec[slot] = defaultPart(slot, def.default);
  spec.animation = catalog.animations.default;
  spec.unsupported = [];
  return spec;
}

function defaultPart(slot, asset) {
  const [color, accent] = DEFAULT_COLORS[slot];
  return { asset, color, accent };
}

/**
 * 채팅 답변에서 JSON 부분만 꺼낸다. 설명 문장이나 코드 블록 표시가 섞여 있어도 된다.
 * 답이 잘리거나 깨졌을 때 안쪽 조각({ "asset": ... })을 캐릭터로 받아들이지 않도록, 캐릭터 항목이 있는 객체만 고른다.
 */
export function extractJson(text, catalog) {
  const keys = ['name', 'skin', 'face', 'animation', ...Object.keys(catalog.slots)];
  // 휴대폰 자판이나 메신저가 바꿔 놓은 둥근 따옴표를 되돌린 것도 시도한다.
  for (const src of [text, text.replace(/[“”]/g, '"')]) {
    for (let from = src.indexOf('{'); from !== -1; from = src.indexOf('{', from + 1)) {
      const end = matchingBrace(src, from);
      if (end === -1) continue;
      const body = src.slice(from, end + 1);
      for (const candidate of [body, body.replace(/,(\s*[}\]])/g, '$1')]) {
        try {
          const value = JSON.parse(candidate);
          if (keys.some((k) => Object.hasOwn(value, k))) return value;
          break;
        } catch { /* 다음 후보 */ }
      }
    }
  }
  return null;
}

function matchingBrace(src, from) {
  let depth = 0;
  let inString = false;
  for (let i = from; i < src.length; i++) {
    const c = src[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const show = (v) => (typeof v === 'string' ? `"${v}"` : JSON.stringify(v));

/**
 * 입력을 완전한 명세로 만든다. 빠진 값은 기본값으로 채운다.
 * errors 가 있으면 적용하면 안 되고, warnings 는 고쳐서 적용한 내용이다.
 */
export function normalize(input, catalog) {
  const errors = [];
  const warnings = [];
  const spec = defaultSpec(catalog);
  if (!isObject(input)) return { spec, errors: ['JSON 객체({ ... })가 아닙니다.'], warnings };

  const known = ['version', 'name', 'skin', 'face', 'animation', 'unsupported', ...Object.keys(catalog.slots)];
  const unknown = (obj, keys, path) => {
    for (const k of Object.keys(obj)) if (!keys.includes(k)) warnings.push(`${path}${k}: 모르는 항목이라 무시했습니다.`);
  };
  const choose = (value, items, path) => {
    if (typeof value === 'string' && Object.hasOwn(items, value)) return value;
    errors.push(`${path}: ${show(value)}은(는) 없습니다. 사용 가능: ${Object.keys(items).join(', ')}`);
    return undefined;
  };
  const color = (value, path) => {
    if (typeof value === 'string') {
      const v = value.trim();
      if (HEX.test(v)) return v.toUpperCase();
      if (/^#[0-9a-f]{3}$/i.test(v)) return `#${[...v.slice(1)].map((c) => c + c).join('')}`.toUpperCase();
    }
    errors.push(`${path}: ${show(value)}은(는) 색상이 아닙니다. "#RRGGBB" 형식이어야 합니다.`);
    return undefined;
  };
  const set = (obj, key, value) => {
    if (value !== undefined) obj[key] = value;
  };
  const given = (v) => v !== undefined && v !== null;

  unknown(input, known, '');
  if (given(input.name)) {
    if (typeof input.name === 'string') spec.name = input.name.trim().slice(0, 40) || spec.name;
    else errors.push(`name: ${show(input.name)}은(는) 글자가 아닙니다.`);
  }
  if (given(input.skin)) set(spec, 'skin', color(input.skin, 'skin'));

  if (given(input.face)) {
    const face = input.face;
    if (!isObject(face)) errors.push('face: { ... } 형태여야 합니다.');
    else {
      unknown(face, FACE_KEYS, 'face.');
      if (given(face.eyes)) set(spec.face, 'eyes', choose(face.eyes, catalog.face.eyes.items, 'face.eyes'));
      if (given(face.mouth)) set(spec.face, 'mouth', choose(face.mouth, catalog.face.mouth.items, 'face.mouth'));
      if (given(face.eye_color)) set(spec.face, 'eye_color', color(face.eye_color, 'face.eye_color'));
      if (given(face.eye_size)) {
        if (typeof face.eye_size !== 'number') errors.push(`face.eye_size: ${show(face.eye_size)}은(는) 0~1 사이의 숫자가 아닙니다.`);
        else {
          spec.face.eye_size = Math.min(1, Math.max(0, face.eye_size));
          if (spec.face.eye_size !== face.eye_size) warnings.push(`face.eye_size: ${face.eye_size} → ${spec.face.eye_size} (0~1 범위)`);
        }
      }
      if (given(face.blush)) {
        if (typeof face.blush === 'boolean') spec.face.blush = face.blush;
        else errors.push(`face.blush: ${show(face.blush)}은(는) true 또는 false가 아닙니다.`);
      }
    }
  }

  for (const [slot, def] of Object.entries(catalog.slots)) {
    let part = input[slot];
    if (part === undefined) continue;
    if (part === null) part = 'none';
    if (typeof part === 'string') part = { asset: part };
    if (!isObject(part)) {
      errors.push(`${slot}: { "asset": ..., "color": ... } 형태여야 합니다.`);
      continue;
    }
    unknown(part, ['asset', 'color', 'accent'], `${slot}.`);
    const items = def.optional ? { none: null, ...def.items } : def.items;
    if (given(part.asset)) set(spec[slot], 'asset', choose(part.asset, items, `${slot}.asset`));
    const own = items[spec[slot].asset]?.colors; // 부품 고유의 기본색 (예: 검은 은색)
    if (own) [spec[slot].color, spec[slot].accent] = own;
    if (given(part.color)) set(spec[slot], 'color', color(part.color, `${slot}.color`));
    if (given(part.accent)) set(spec[slot], 'accent', color(part.accent, `${slot}.accent`));
  }

  if (given(input.animation)) set(spec, 'animation', choose(input.animation, catalog.animations.items, 'animation'));
  if (Array.isArray(input.unsupported)) spec.unsupported = input.unsupported.map(String).filter(Boolean).slice(0, 20);
  else if (typeof input.unsupported === 'string' && input.unsupported) spec.unsupported = [input.unsupported];
  return { spec, errors, warnings };
}

/** 쓰지 않는 값을 뺀 명세. 화면에 보여주거나 채팅에 넘길 때 쓴다. */
export function compact(spec, catalog) {
  const out = { ...spec };
  for (const [slot, def] of Object.entries(catalog.slots)) {
    const { asset, color, accent } = spec[slot];
    out[slot] = { asset };
    if (asset === 'none') continue;
    out[slot].color = color;
    if (def.items[asset].accent) out[slot].accent = accent;
  }
  return out;
}

/** 채팅(ChatGPT, Claude 등)에 붙여넣을 지침. current 를 주면 그 캐릭터를 고치는 요청이 된다. */
export function buildPrompt(catalog, request, current) {
  const lines = [
    '너는 3D 캐릭터 명세 작성기야. 아래 규칙에 따라 요청에 맞는 JSON 하나만 코드 블록으로 출력해. 설명은 쓰지 마.',
    '',
    '# 규칙',
    '- 아래 목록에 있는 부품 이름만 써. 새 이름을 만들지 마.',
    '- 색상은 모두 "#RRGGBB" 형식이야. 요청에 색이 없으면 캐릭터에 어울리게 정해.',
    '- accent는 목록에 accent 설명이 있는 부품에만 써.',
    '- 요청 중 목록으로 표현할 수 없는 것은 가장 가까운 부품으로 대신하고, unsupported에 한국어로 짧게 적어. 체형과 키는 바꿀 수 없어.',
    '',
    '# 부품 목록',
  ];
  for (const [slot, def] of Object.entries(catalog.slots)) {
    lines.push(`## ${slot} (${def.label}${def.optional ? ', 없으면 "none"' : ', 필수'})`);
    for (const [id, item] of Object.entries(def.items)) lines.push(`- ${id}: ${item.desc}`);
  }
  const options = (group) => Object.entries(group.items).map(([id, label]) => `${id}(${label})`).join(', ');
  lines.push(
    '',
    '# 얼굴과 동작',
    `- face.eyes: ${options(catalog.face.eyes)}`,
    '- face.eye_size: 0(작음)~1(큼), 보통 0.5',
    `- face.mouth: ${options(catalog.face.mouth)}`,
    '- face.blush: 볼터치, true 또는 false',
    `- animation: ${options(catalog.animations)}`,
    '',
    '# 출력 형식 예시',
    '```json',
    JSON.stringify(compact(exampleSpec(catalog), catalog), null, 2),
    '```',
    '',
  );
  if (current) {
    lines.push(
      '# 지금 캐릭터',
      '이 JSON에서 요청한 부분만 바꾸고 나머지는 그대로 둬. 전체 JSON을 출력해.',
      '```json',
      JSON.stringify(compact(current, catalog), null, 2),
      '```',
      '',
      '# 수정 요청',
    );
  } else lines.push('# 요청');
  lines.push(request.trim() || '(여기에 원하는 캐릭터를 적으세요)');
  return lines.join('\n');
}

export function exampleSpec(catalog) {
  return normalize({
    name: '꼬마 마법사',
    skin: '#F6CFB2',
    face: { eyes: 'round', eye_size: 0.7, eye_color: '#4C8C6B', mouth: 'smile', blush: true },
    hair: { asset: 'short_bob', color: '#6B3F2A' },
    top: { asset: 'hoodie', color: '#3B3470', accent: '#E9B44C' },
    bottom: { asset: 'pants', color: '#2A2740' },
    shoes: { asset: 'boots', color: '#5B3A29', accent: '#2E211B' },
    headwear: { asset: 'wizard_hat', color: '#3B3470', accent: '#E9B44C' },
    accessory: { asset: 'none' },
    prop: { asset: 'staff', color: '#8A5A3B', accent: '#5FC9E8' },
    animation: 'idle',
    unsupported: ['빨간 망토'],
  }, catalog).spec;
}

/** 채팅에 그대로 붙여넣어 고쳐 달라고 할 수 있는 오류 문장. */
export function errorReport(errors) {
  return `방금 준 JSON에 문제가 있어. 아래를 고쳐서 전체 JSON만 다시 출력해.\n${errors.map((e) => `- ${e}`).join('\n')}`;
}
