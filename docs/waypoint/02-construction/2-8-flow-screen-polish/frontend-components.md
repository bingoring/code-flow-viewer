# Frontend Components: 2-8 Flow Screen Polish

> [인덱스](index.md), [규칙](business-rules.md). 색과 글꼴은 2-6의 토큰만 쓴다. 모양은 [목업 사진](mockup/3-full-before-after.png)과 `mockup/polish.css`를 옮기되, 이미 있는 선택자와 하나뿐인 `@container (width >= 960px)` 블록에 합친다.

## §1. 나무

```
LoadedFlow
└ .flow-grid(.is-full) --panel
  ├ FlowHeader
  ├ SkipButton inert=full
  ├ FlowCanvas covered=full held=(끄는 중 | full)
  ├ DetailPanel → aside.panel
  │  ├ PanelHandle (full이면 없음)
  │  ├ .panel-head: h2, 사실 줄 / 버튼 둘   ┐ PanelFrame,
  │  └ .panel-body                          ┘ key=선택
  │     ├ .panel-code: 에러, 원인과 수정, 코드
  │     └ .panel-more: 다음 단계, 앞 단계, 입력·출력, 세션이 본 순서
  └ Timeline covered=full
```

## §2. 새 props와 상태

| 부품 | 더하는 것 |
|---|---|
| `ScreenState` | `full: boolean`, 동작 `{kind: "full", full}` |
| `PanelProps` | `full`, `onFull(full)` |
| `DetailPanelProps` | `onHold(held)`(끄는 동안) |
| `FlowCanvasProps` | `covered`(inert), `held`(카메라 멈춤) |
| `TimelineProps`, `SkipButton` | `covered` |
| `CodeSource` | `marks: CodeMark[]`(원인, 근거, 다음 단계의 합), `whole?: boolean`, `onNext?(stepId)`. `tone`은 없앤다 |
| `DiffView`, `StepEdits` | `DiffView`는 `marks: DiffMarks`(수정 전 줄의 원인, 수정 뒤 줄의 다음 단계), `StepEdits`는 `next: NextStep[]`. 둘 다 `onNext(stepId)`, `wide: boolean` |
| `CodeBlockView` | `read.side`, `onRead(side)`. 앞과 뒤의 버튼과 상태 글이 따로 있다 |

## §3. 화면 글

| 자리 | 글 |
|---|---|
| 손잡이 | 이름 「세부 너비」, 값 「{n}픽셀」 |
| 버튼 | 「크게 보기」, 「작게 보기」, 「세부 닫기」 |
| 다음 단계 버튼 | 화면 읽기용 「다음 단계 」 + 이름 |
| 확인 안 된 다음 단계 | 「확인 안 됨: {이유}」 |
| 한 줄에 넷 이상 | 「나머지 {n}개는 「다음 단계」 목록에 있음」 |
| 좌우 비교 | 「수정 전」, 「수정 뒤」, 화면 읽기용 「지운 줄 」, 「더한 줄 」 |
| 접힌 코드 | 「이 단계의 코드 보기」, 「파일 전체 보기」 |
| 더 읽기 | 「앞 줄 더 보기」, 「다음 줄 더 보기」 |

## §4. 상태마다의 모양

| 상태 | 옆 패널 | 크게 보기 |
|---|---|---|
| 세션 기록을 아직 못 읽음 | 원인(있으면), 코드 펼침 | 같음, 파일 전체 |
| 세션 기록 실패 | 「세션 기록을 불러오지 못했습니다.」와 다시 시도, 코드 펼침 | 같음 |
| 단계의 파일에 수정 조각이 있음 | 비교, 코드 접힘(원인 줄이 있으면 펼침) | 720px 이상이면 좌우 비교, 파일 전체 접힘 |
| 수정은 있으나 조각이 없음(diff 없음, 되돌림, 줄인 줄) | 안내 글, 코드 펼침 | 같음, 파일 전체 |
| 코드를 물을 자리가 없음 | 이유 글 | 같음 |
| 강제 색(forced-colors) | 다음 단계 줄과 손잡이도 테두리로 구별한다 | 같음 |
