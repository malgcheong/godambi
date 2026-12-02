# 담비 모델과 세 가지 표정

현재 앱 설정 `DAMBI`는 로고 참고로 생성한 Tripo N1의 파생 모델
`dambi-rig9.glb`를 사용한다. rig8(표정까지 만든 모델)에서 팔을 몸에서 떼어 낸 것이다.

- 평소·작업·졸기 모두 원본의 입체적인 웃는 입을 유지한다. 작은 미소 덮개와 입 닫기 변형은 사용하지 않는다.
- 완료·반가움: 진행 중 상태에서 idle로 바뀌거나 캐릭터를 누르면 반가움 타이머와 짧은 몸동작을 시작한다.
  대화·놀이 자세에서는 활짝 웃는다. 초기 접속·같은 상태 재수신·실패 해제는 완료로 세지 않는다.
- 졸기: 원본 웃음과 감은 눈. 눈 깜빡임과 눈 감기는 유지한다.

## 구현

몸은 약 1만 6천 삼각형으로 줄이고 원본 색을 다시 구웠다.
Tripo 자동 뼈대는 머리와 골반 위치가 뒤바뀌어 있어 실측 위치의 뼈 15개로 교체했다.
꼬리는 몸통을 따르며 별도 꼬리 흔들기 뼈는 없다.

아래 입 닫기 자산은 비교용으로 남아 있지만 현재 앱에서는 세기를 0으로 고정한다.

`MouthClosed` 변형으로 입 안쪽과 가장자리를 볼 곡면에 맞춘다.
`SmileCover`는 같은 곡면에 붙은 작은 미소 표면이며 원본 입과 부드럽게 교대한다.
작은 화면에서도 읽히도록 미소 선을 넓고 진하게 하고 입꼬리를 올렸다.
몸의 입 가림 그림과 미소 표면은 같은 곡선·굵기·색을 쓴다.
`EyesClosed`와 `dambi-eyes.png`는 기존 눈을 털색과 감은 눈 선으로 바꾼다.
`dambi-mouth.png`는 입을 닫을 때 원래 입 색이 비치는 것을 막는다.
표정 세기·재질·변형 값은 구성원마다 독립적이다.

얼굴의 비대칭과 큰 둥근 꼬리는 채택한 N1 원형을 유지한다.
아주 가까이 확대하면 코 아래 작은 경계가 보일 수 있다.
수모는 새 머리 곡면에 맞춘 `dambi-cap4.glb`를 쓴다.

## 팔 (rig9)

Tripo 원형은 만세 자세라 볼 아래쪽이 위팔과 한 그물로 붙어 있었다. 팔을 내리면 볼 털이 따라 늘어나서,
rig8 까지는 `armRest` 를 0 으로 두고 거의 모든 동작에서 손을 든 채였다.
`free-arms.py` 가 rig8 을 읽어 다음을 하고 rig9 로 쓴다.

- 볼과 닿지 않는 손 쪽만 남기고 안쪽 팔을 지운 뒤, 곧은 위팔 원통과 어깨 공(관절)을 새로 만든다.
  팔은 몸과 이어지지 않은 닫힌 덩어리이고 팔뼈에만 묶여 있어, 어떻게 돌려도 몸이 따라 늘어나지 않는다.
- 팔을 옆으로 곧게 뻗은 자세로 돌려 놓고 좌우 어깨 높이·팔 길이를 같게 맞춘다. 팔뼈도 새 팔에 맞춘다.
  그래서 `DAMBI.armRest` 는 다른 동물처럼 내리는 각도를 쓴다.
  손바닥은 뻗은 자세에서 앞을 본다. 그대로 내리면 발바닥이 정면에 보여서 `armRest.twist` 로 팔을 제 축으로 틀어 옆구리를 보게 한다.
- 몸에 남은 구멍 두 곳을 메우고, 볼에 구워져 있던 손 그늘을 흰 털 색으로 칠한다.
- 볼·꼬리 일부가 팔뼈에 묶여 있던 것을 걷어 내고, 꼬리는 골반뼈만 따르게 한다
  (머리·등뼈에 묶인 곳이 있어 몸을 틀면 꼬리가 접혔다).

새 면은 그림(텍스처)을 새로 굽지 않고 면마다 기존 그림의 한 점 색을 쓴다. 팔은 발바닥과 그 둘레만 원래 그림이다.
팔 축·남기는 길이·손 그늘 자리는 rig8 에서 잰 값을 스크립트 위쪽에 적어 두었다. 원형이 바뀌면 다시 재야 한다.

## 다시 만들기

Blender 5.3 내장 NumPy 사용. `web/world`에서 실행한다.
원본은 저장소 밖 `sudal/dev/dambi-tripo-20261128/dambiN1-rig.glb`에 보관했다.
Tripo 3D 작업 ID: `0e903b77-9799-42c4-a48f-336fc27dd666`.

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b -t 4 -P tools/dambi/prepare.py -- /원본/dambiN1-rig.glb /작업/expressions-baked.blend 6
/Applications/Blender.app/Contents/MacOS/Blender -b /작업/expressions-baked.blend -t 4 -P tools/dambi/expressions.py -- public/dambi-rig8.glb
/Applications/Blender.app/Contents/MacOS/Blender -b -t 4 -P tools/dambi/fit-cap.py -- public/dambi-rig8.glb /원본/capA.glb public/dambi-cap4.glb /tmp/dambi-cap4 88 10 0.007 0.6 28 105 24 0.1,0.08,0.68
/Applications/Blender.app/Contents/MacOS/Blender -b -P tools/dambi/free-arms.py -- public/dambi-rig8.glb public/dambi-rig9.glb
```

수모 원본은 `nam-holdings-assets/cap/capA.glb`이다.
모델(rig9)·수모·표정 PNG 둘을 함께 배포해야 한다. rig8 은 rig9 를 다시 만드는 재료로 남긴다. 이 수정에는 추가 Tripo 호출이 없다.

## 확인

```sh
npm run build
npm run dev -- --port 5197
node tools/dambi/check.mjs /tmp/dambi-expressions-check http://127.0.0.1:5197
node tools/dambi/expression-check.mjs /tmp/dambi-expression-final http://127.0.0.1:5197
```

- `check.mjs`: 자세·방향·장비 11개와 방 4곳, 총 15개. 모델 로딩,
  뼈 행렬 유효성, 새 모델 URL, 페이지 오류와 캡처를 확인한다.
- `expression-check.mjs`: 표정 전환·자동 복귀·구성원별 독립·졸음 우선·
  클릭·눈과 입의 독립·실제 완료 이벤트와 중복 이벤트를 검사한다.
  셰이더 오류·모델/그림 요청 오류도 실패로 처리한다.
- 개발용 `node_modules`가 작업 폴더 밖 심볼릭 링크인 환경에서 글꼴만
  Vite의 파일 접근 제한에 걸려, 표정 점검은 해당 글꼴을 같은 로컬 파일로 공급한다.
- `tools/dambi/expressions.html`: 세 표정을 나란히 보여 주는 개발용 화면.
  `angle=.6`으로 비스듬히 볼 수 있다. 실제 졸기 자세는 `preview.html?animation=sleep`에서 본다.
- 자동 점검은 렌더링·상태 전환 검사다. 생김새와 장비 접합은 캡처로 별도 확인한다.

## 이전 모델

rig6·rig7과 `polish.py`는 수정 전 비교·재생성을 위해 남겼다.
`preview.html` 왼쪽은 rig7, 오른쪽은 현재 DAMBI 모델이다.
`angle=0.6`, `gear=cap`, `animation=run`, `still=1` 쿼리를 지원한다.

```sh
/Applications/Blender.app/Contents/MacOS/Blender -b -t 2 -P tools/dambi/polish.py -- public/dambi-rig6.glb public/dambi-rig7.glb
```
