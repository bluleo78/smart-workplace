// WP-2524 — 사진 폭 끌기 계산. 끄는 동안의 픽셀 이동량을 컨테이너(문단·표 칸) 폭 대비 % 정수로 바꾼다.
import { IMAGE_WIDTH_MAX, IMAGE_WIDTH_MIN, sanitizeImageWidth } from '@smart-workplace/wiki-editor-schema'
import type { Editor } from '@tiptap/core'

import { dispatchAsUndoStep } from './wikiCollabPosition'

/** 포인터 이동 대비 폭 변화 배율 — 왼쪽 정렬 1, 가운데 2, 오른쪽 정렬 -1. */
export type DragFactor = 1 | 2 | -1

/**
 * 끌기 결과 폭(%)을 구한다.
 * factor 는 포인터 이동 대비 폭 변화 배율이다 — 문단 정렬에 따라 고정점이 달라 손잡이가 포인터를 따라가게 정한다:
 * 왼쪽 정렬(왼쪽 끝 고정, 오른쪽 손잡이) 1, 가운데(가운데 고정) 2, 오른쪽 정렬(오른쪽 끝 고정, 왼쪽 손잡이) -1.
 * 컨테이너 폭을 모르면(0 이하) 계산할 수 없어 꽉 찬 100 을 돌려준다.
 */
export function widthPercentFromDrag(args: {
  startWidthPx: number
  deltaPx: number
  containerWidthPx: number
  factor: DragFactor
}): number {
  const { startWidthPx, deltaPx, containerWidthPx, factor } = args
  if (!(containerWidthPx > 0)) return IMAGE_WIDTH_MAX
  const widthPx = startWidthPx + deltaPx * factor
  const percent = Math.round((widthPx / containerWidthPx) * 100)
  return Math.min(IMAGE_WIDTH_MAX, Math.max(IMAGE_WIDTH_MIN, percent))
}

/**
 * 사진 폭을 바꾼다 — 끌기 놓기·막대 단추가 같이 쓴다.
 * 거래 하나를 dispatchAsUndoStep 으로 보내 실행 취소 한 걸음이 되게 한다(Yjs 는 0.5초 안 편집을 묶어 글자 입력과 함께 취소되던 문제).
 * setNodeAttribute 는 노드를 그대로 두고 속성만 바꿔 통째 선택(손잡이·막대)이 유지된다(updateAttributes 는 setNodeMarkup 이라 선택이 풀렸다).
 * 지금 값과 같으면 보내지 않는다(같은 폭 재클릭이 빈 실행 취소 걸음을 만들지 않게).
 * 읽기 전용이면 문서를 바꾸지 않는다 — 끄는 중·막대 클릭 직전에 읽기 전용으로 바뀐 경우의 마지막 방어선이다.
 */
export function setImageWidth(editor: Editor, pos: number, width: number | null): void {
  if (!editor.isEditable) return
  const node = editor.state.doc.nodeAt(pos)
  if (!node || node.type.name !== 'image') return
  if (sanitizeImageWidth(node.attrs.width) === width) return
  dispatchAsUndoStep(editor, editor.state.tr.setNodeAttribute(pos, 'width', width))
}

/** 문단 정렬(parseTextAlign 결과)을 끌기 배율로 — center 2, right -1, 그 밖(왼쪽·없음)은 1. */
export function dragFactorForAlign(align: 'center' | 'right' | null): DragFactor {
  if (align === 'center') return 2
  if (align === 'right') return -1
  return 1
}
