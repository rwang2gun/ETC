# 캐릭터 메이커

말로 요청한 3D 캐릭터를 휴대폰이나 PC 브라우저에서 만드는 웹앱입니다. 마네킹, 뼈대, 동작은 고정이고 헤어, 얼굴, 의상, 소품을 바꿉니다.

웹앱은 LLM API를 호출하지 않습니다. 쓰고 있는 채팅(ChatGPT, Claude 등)에 요청문을 붙여넣고, 받은 JSON을 웹앱에 다시 붙여넣습니다.

## 사용 방법

1. 원하는 캐릭터를 적고 **요청문 복사**를 누릅니다.
2. 채팅에 붙여넣고, 받은 답을 전부 복사합니다. 앞뒤에 설명이 섞여 있어도 됩니다.
3. 웹앱에 붙여넣고 **캐릭터 만들기**를 누릅니다.
4. 고칠 때는 **지금 캐릭터 수정**을 고르고 1번부터 반복하거나, **직접 고치기**에서 바로 바꿉니다.
5. **저장**에서 PNG나 GLB(뼈대와 동작 포함)로 내려받습니다.

## 파일

| 파일 | 내용 |
|---|---|
| `catalog.json` | 부품, 얼굴, 동작 목록. 웹앱, 채팅용 요청문, Blender 스크립트가 함께 씁니다 |
| `spec.js` | JSON 해석, 검증, 요청문 생성 |
| `app.js`, `index.html`, `style.css` | 화면 |
| `assets/character.glb` | Blender로 만든 결과물. 직접 고치지 않습니다 |
| `tools/build_assets.py` | 마네킹, 부품, 동작을 만드는 Blender 스크립트 |
| `lib/three.bundle.js` | three.js 0.188.0 묶음 (MIT) |

## 로컬에서 실행

파일을 바로 열면 브라우저가 모듈을 막으므로 서버로 엽니다.

```sh
python3 -m http.server 8000 -d CharacterMaker   # http://localhost:8000
node --test CharacterMaker/tests/spec.test.mjs
```

## 부품 추가

1. `tools/build_assets.py`에 메시를 만드는 함수를 쓰고 `PARTS`에 `슬롯__이름`으로 등록합니다.
2. `catalog.json`의 같은 슬롯에 이름과 설명을 넣습니다. 이 설명을 채팅이 읽고 부품을 고릅니다.
   - `accent`: 포인트 색이 있음
   - `colors`: 색을 안 적었을 때 쓸 부품 고유의 색
   - `coversTop`: 정수리를 덮는 모자. 이름이 `__top`으로 끝나는 머리 메시를 숨깁니다
3. 다시 만듭니다. 목록과 메시가 어긋나면 오류로 알려 줍니다. Blender 5.2에서 확인했습니다.

```sh
blender -b --factory-startup -P CharacterMaker/tools/build_assets.py
# Blender 설치 없이: pip install bpy==5.2.6 (Python 3.13) 후 python CharacterMaker/tools/build_assets.py
# 편집용 .blend 도 저장: 위 명령 뒤에 -- --blend character.blend (python 이면 -- 없이)
```

동작은 같은 파일의 `ANIMS`와 `catalog.json`의 `animations`에 추가합니다.

## three.js 갱신

```sh
npm i three esbuild
npx esbuild CharacterMaker/tools/three-entry.js --bundle --minify --format=esm --outfile=CharacterMaker/lib/three.bundle.js
```

## 아직 안 되는 것

- 체형과 키 변경, 치마와 망토, 표정 변화 동작
- 목록에 없는 요소는 채팅이 `unsupported`에 적고, 웹앱이 그 내용을 보여 줍니다.
