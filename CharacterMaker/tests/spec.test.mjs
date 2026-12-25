// 실행: node --test CharacterMaker/tests/spec.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildPrompt, compact, defaultSpec, errorReport, exampleSpec, extractJson, normalize } from '../spec.js';

const root = new URL('..', import.meta.url);
const catalog = JSON.parse(readFileSync(new URL('catalog.json', root)));

function glb() {
  const data = readFileSync(new URL('assets/character.glb', root));
  return JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString());
}

test('카탈로그의 모든 부품, 얼굴, 동작이 GLB에 있다', () => {
  const { nodes, animations } = glb();
  const names = new Set(nodes.map((n) => n.name));
  for (const [slot, def] of Object.entries(catalog.slots)) {
    assert.ok(def.default === 'none' ? def.optional : def.items[def.default]);
    for (const id of Object.keys(def.items)) assert.ok(names.has(`${slot}__${id}`), `${slot}__${id}`);
  }
  for (const kind of ['eyes', 'mouth']) {
    for (const id of Object.keys(catalog.face[kind].items)) assert.ok(names.has(`${kind}__${id}`), `${kind}__${id}`);
  }
  assert.deepEqual(animations.map((a) => a.name).sort(), Object.keys(catalog.animations.items).sort());
});

test('채팅 답변에서 JSON을 꺼낸다', () => {
  const want = { name: '마법사 {1호}', hair: { asset: 'bun' } };
  const json = JSON.stringify(want, null, 2);
  assert.deepEqual(extractJson(json, catalog), want);
  assert.deepEqual(extractJson(`물론이죠! {요청}대로 만들었어요.\n\`\`\`json\n${json}\n\`\`\`\n더 필요하면 말씀하세요 :}`, catalog), want);
  assert.deepEqual(extractJson('{ “name”: “마법사”, }', catalog), { name: '마법사' });
  assert.equal(extractJson('{ "name": "잘린 답', catalog), null);
  assert.equal(extractJson('안녕하세요', catalog), null);
});

test('잘리거나 깨진 답의 안쪽 조각을 캐릭터로 받아들이지 않는다', () => {
  const full = JSON.stringify(compact(exampleSpec(catalog), catalog), null, 2);
  assert.equal(extractJson(full.slice(0, full.indexOf('"bottom"')), catalog), null);
  assert.equal(extractJson(full.replace('"skin"', '// 피부\n"skin"'), catalog), null);
  assert.equal(extractJson(full.replace('",\n  "skin"', '"\n  "skin"'), catalog), null);
  assert.deepEqual(extractJson(`{"character": ${full}}`, catalog), JSON.parse(full));
  assert.deepEqual(extractJson(`{"version": 1, "character": ${full}}`, catalog), JSON.parse(full));
});

test('빠진 값은 기본값으로 채운다', () => {
  const { spec, errors, warnings } = normalize({}, catalog);
  assert.deepEqual({ errors, warnings }, { errors: [], warnings: [] });
  assert.deepEqual(spec, defaultSpec(catalog));
});

test('간단히 쓴 부품과 색상을 받아들인다', () => {
  const { spec, errors } = normalize({ hair: 'bun', headwear: null, skin: '#abc', top: { color: '#ff0000' } }, catalog);
  assert.deepEqual(errors, []);
  assert.equal(spec.hair.asset, 'bun');
  assert.equal(spec.headwear.asset, 'none');
  assert.equal(spec.skin, '#AABBCC');
  assert.equal(spec.top.color, '#FF0000');
});

test('없는 부품은 사용 가능한 목록과 함께 알린다', () => {
  const { errors } = normalize({ hair: { asset: 'mohawk' }, top: { asset: 'none' }, headwear: 'toString' }, catalog);
  assert.equal(errors.length, 3);
  assert.match(errors[0], /hair\.asset: "mohawk".*short_bob, long_straight/);
  assert.match(errorReport(errors), /mohawk/);
});

test('잘못된 형식은 오류, 범위 초과와 모르는 항목은 경고다', () => {
  const bad = normalize({ name: { ko: '마법사' }, skin: 'red', face: { eye_size: '크게', blush: 'yes' }, hair: 3 }, catalog);
  assert.equal(bad.errors.length, 5);
  const fixed = normalize({ height: 2, face: { eye_size: 7 } }, catalog);
  assert.deepEqual(fixed.errors, []);
  assert.equal(fixed.spec.face.eye_size, 1);
  assert.equal(fixed.warnings.length, 2);
  for (const v of [null, [], '글', 1]) assert.equal(normalize(v, catalog).errors.length, 1);
});

test('고유 기본색이 있는 부품은 색을 안 적으면 그 색을 쓴다', () => {
  assert.equal(normalize({ prop: 'sword' }, catalog).spec.prop.color, '#C9D3DA');
  assert.equal(normalize({ prop: { asset: 'sword', color: '#112233' } }, catalog).spec.prop.color, '#112233');
});

test('간추린 JSON을 다시 읽어도 같은 캐릭터다', () => {
  const small = compact(exampleSpec(catalog), catalog);
  assert.deepEqual(small.accessory, { asset: 'none' });
  const again = normalize(small, catalog);
  assert.deepEqual([again.errors, again.warnings], [[], []]);
  assert.deepEqual(compact(again.spec, catalog), small);
});

test('지침에 모든 부품이 있고 예시 JSON은 그대로 쓸 수 있다', () => {
  const prompt = buildPrompt(catalog, '졸린 고양이');
  for (const def of Object.values(catalog.slots)) for (const id of Object.keys(def.items)) assert.ok(prompt.includes(`- ${id}:`));
  assert.ok(prompt.endsWith('# 요청\n졸린 고양이'));
  assert.deepEqual(normalize(extractJson(prompt.split('```json')[1], catalog), catalog).errors, []);
  const edit = buildPrompt(catalog, '모자 빼줘', exampleSpec(catalog));
  assert.ok(edit.includes('# 지금 캐릭터') && edit.endsWith('# 수정 요청\n모자 빼줘'));
});
