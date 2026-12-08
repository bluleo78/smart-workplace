// #750: 노트 본문 이미지 노드뷰. /api/v1 경로는 blob objectURL 로 치환해 표시하고,
// 외부 URL 은 브라우저에 그대로 맡긴다. 마크다운 본문에는 항상 원본 src 가 남는다
// (objectURL 을 본문에 쓰면 새로고침 시 깨진다).
// WP-2524: 사진마다 본문 대비 % 폭(attrs.width)을 갖는다. 선택된 사진에는 손잡이가 떠서 끌어 폭을 바꾼다 — 손잡이는 오른쪽, 오른쪽 정렬 문단이면 고정점 반대편인 왼쪽이며 정렬을 따라간다.
import { parseTextAlign, sanitizeImageWidth } from '@smart-workplace/wiki-editor-schema'
import { NodeViewWrapper, type ReactNodeViewProps, useEditorState } from '@tiptap/react'
import { type PointerEvent, useEffect, useRef, useState } from 'react'

import { shareHeaders } from '../../api/wiki'
import { useApiBlobUrl } from '../../hooks/queries/useApiBlobUrl'
import { useIsCoarsePointer } from '../../hooks/useIsCoarsePointer'
import { DRAG_THRESHOLD } from '../../hooks/useResizeHandle'
import { useEditorEditable } from './useEditorEditable'
import { type DragFactor, dragFactorForAlign, setImageWidth, widthPercentFromDrag } from './wikiImageResize'
import { useWikiShareToken } from './WikiShareTokenContext'

/** src 가 이 API 의 인증 필요 경로인지 — 그렇지 않으면 blob 변환 없이 그대로 렌더한다. */
function isApiPath(src: string): boolean {
  return src.startsWith('/api/v1/')
}

/** 끌기 진행 상태 — 시작 좌표·폭과 기준 컨테이너 폭을 시작 시점에 한 번 재서 들고 있는다. */
interface DragState {
  startX: number
  startWidthPx: number
  containerWidthPx: number
  /** 흔들림 기준(DRAG_THRESHOLD)을 넘기 전에는 null — 누르기만 했거나 살짝 흔들린 클릭은 문서를 바꾸지 않는다. 넘은 뒤엔 계속 따라간다. */
  percent: number | null
}

/**
 * % 폭의 기준이 되는 컨테이너 안쪽(content box) 폭(px) — 감싸개의 조상 중 처음으로 인라인이 아닌 요소(문단·표 칸)의 폭.
 * 컨테이너를 못 찾으면 0(계산 불가 → 꽉 찬 100 으로 처리). 컨테이너의 computed style 은 여기서 한 번만 읽는다.
 */
function containerContentWidth(wrapper: HTMLElement): number {
  let el = wrapper.parentElement
  while (el) {
    const style = getComputedStyle(el)
    if (style.display !== 'inline' && style.display !== 'contents') {
      return el.clientWidth - parseFloat(style.paddingLeft || '0') - parseFloat(style.paddingRight || '0')
    }
    el = el.parentElement
  }
  return 0
}

/** 사진을 담은 문단의 정규화된 textAlign — 위치를 못 구하거나 attr 가 없으면 null. Yjs 로 들어온 값은 파싱을 지나지 않아 parseTextAlign 으로 정규화한다. */
function parentAlign(editor: ReactNodeViewProps['editor'], getPos: ReactNodeViewProps['getPos']): ReturnType<typeof parseTextAlign> {
  const pos = getPos()
  const doc = editor.state.doc
  // 동료가 사진을 지우면 getPos 가 낡은 위치를 줄 수 있다 — 범위를 벗어나거나 resolve 가 던지면 null(기본 오른쪽 손잡이)로 둔다.
  if (typeof pos !== 'number' || pos < 0 || pos > doc.content.size) return null
  try {
    return parseTextAlign(doc.resolve(pos).parent.attrs.textAlign)
  } catch {
    return null
  }
}

/**
 * 선택된 사진의 끌기 손잡이(왼쪽 정렬·가운데는 오른쪽, 오른쪽 정렬은 왼쪽)와 끄는 중 「N%」 라벨(WP-2524).
 * 선택된 편집 가능한 사진에만 마운트된다 — 선택 안 된 사진은 끌기 상태·포인터 핸들러를 갖지 않는다.
 * 끄는 폭은 부모에 onPreview 로 알려 사진 폭을 미리 보여 주고, 놓을 때 한 번만 문서에 반영한다(실행 취소 한 걸음).
 * 끄는 중 선택이 풀려 언마운트되면(동료 편집·읽기 전용 전환) cleanup 이 미리보기를 비운다(저장하지 않음).
 */
function WikiImageHandles({
  editor,
  getPos,
  onPreview,
}: {
  editor: ReactNodeViewProps['editor']
  getPos: ReactNodeViewProps['getPos']
  onPreview: (percent: number | null) => void
}) {
  const drag = useRef<DragState | null>(null)
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const coarse = useIsCoarsePointer()
  // 손잡이 쪽과 끌기 배율은 부모 문단의 textAlign 하나로 정한다. 사진이 선택된 채 정렬만 바뀌면 노드뷰는 다시 그려지지 않으므로
  // 편집기 상태를 직접 구독해 손잡이 쪽(edge)과 pointerdown 의 배율(factor)이 같은 값에서 함께 바뀌게 한다(WP-2562).
  const align = useEditorState({ editor, selector: ({ editor: ed }) => (ed ? parentAlign(ed, getPos) : null) })
  // 끄는 중에는 시작 때의 배율을 고정한다 — 정렬이 바뀌어도 손잡이가 점프하지 않고 끌기 배율과 같은 쪽에 남는다(WP-2562).
  const [dragFactor, setDragFactor] = useState<DragFactor | null>(null)
  const factor = dragFactor ?? dragFactorForAlign(align)
  // 오른쪽 정렬(factor -1)이면 손잡이는 왼쪽(고정점 반대편), 그 밖(없음·left·center)은 오른쪽.
  const edge = factor === -1 ? 'left' : 'right'
  // Tailwind 4 는 소스에 통째로 적힌 클래스만 만든다 — `${edge}-1` 처럼 조립하지 않고 리터럴로 쓴다.
  const edgeClass = edge === 'left' ? 'left-1' : 'right-1'

  // 언마운트 때 부모의 끌기 미리보기를 되돌린다.
  useEffect(() => () => onPreview(null), [onPreview])

  const onHandleDown = (e: PointerEvent<HTMLElement>) => {
    e.preventDefault()
    e.stopPropagation()
    const wrapper = e.currentTarget.parentElement
    if (!wrapper) return
    e.currentTarget.setPointerCapture(e.pointerId)
    // 기준 컨테이너는 CSS % 폭의 기준인 가장 가까운 블록 조상(문단·표 칸) — 감싸개의 바로 윗 요소는 노드뷰 렌더러 span 이라
    // 감싸개 폭을 그대로 따라가 기준이 되지 못한다.
    const containerWidthPx = containerContentWidth(wrapper)
    // 배율은 지금 보이는 손잡이 쪽과 같은 구독값(factor)을 쓴다 — 손잡이가 포인터를 따라가게.
    const startWidthPx = wrapper.getBoundingClientRect().width
    drag.current = { startX: e.clientX, startWidthPx, containerWidthPx, percent: null }
    setDragFactor(factor)
  }
  const onHandleMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d) return
    const deltaPx = e.clientX - d.startX
    if (d.percent === null && Math.abs(deltaPx) < DRAG_THRESHOLD) return
    d.percent = widthPercentFromDrag({
      startWidthPx: d.startWidthPx,
      deltaPx,
      containerWidthPx: d.containerWidthPx,
      factor,
    })
    setDragWidth(d.percent)
    onPreview(d.percent)
  }
  /**
   * 끌기를 끝낸다. commit 이면 끌던 폭을 문서에 반영(놓기), 아니면 버린다(취소·터치 가로채기·포인터 캡처 상실).
   * 움직이지 않았거나 같은 값이면 문서를 건드리지 않는다(같은 값 거름은 setImageWidth 도 한다).
   */
  const endDrag = (e: PointerEvent<HTMLElement>, commit: boolean) => {
    const d = drag.current
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    setDragWidth(null)
    setDragFactor(null)
    onPreview(null)
    if (!commit || !d || d.percent === null) return
    // 위치는 놓는 순간에 읽는다 — 끄는 사이 동료 편집으로 옮겨졌을 수 있다.
    // 읽기 전용으로 바뀌었으면 setImageWidth 가 막는다.
    const pos = getPos()
    if (pos !== undefined) setImageWidth(editor, pos, d.percent)
  }

  // 손잡이는 마우스류 포인터일 때만(손가락은 막대 단계 버튼으로 바꾼다).
  if (coarse) return null

  return (
    <>
      {/* 손잡이는 고정점 반대편 하나만 둔다 — 같은 쪽 손잡이는 끌수록 포인터에서 멀어진다. */}
      <span
        role="separator"
        aria-label="사진 폭 조절"
        data-testid={`wiki-image-handle-${edge}`}
        onPointerDown={onHandleDown}
        onPointerMove={onHandleMove}
        onPointerUp={(e) => endDrag(e, true)}
        onPointerCancel={(e) => endDrag(e, false)}
        onLostPointerCapture={(e) => endDrag(e, false)}
        className={`absolute ${edgeClass} top-1/2 h-10 w-2 -translate-y-1/2 cursor-ew-resize touch-none rounded-full border border-background bg-ring`}
      />
      {dragWidth !== null && (
        <span
          data-testid="wiki-image-width-label"
          className={`pointer-events-none absolute bottom-1 ${edgeClass} rounded bg-foreground/80 px-1.5 py-0.5 text-xs text-background`}
        >
          {dragWidth}%
        </span>
      )}
    </>
  )
}

export function WikiImageNodeView({ node, selected, editor, getPos }: ReactNodeViewProps) {
  const src = String(node.attrs.src ?? '')
  const alt = node.attrs.alt ? String(node.attrs.alt) : ''
  const title = node.attrs.title ? String(node.attrs.title) : undefined
  const needsBlob = isApiPath(src)
  // 공유 화면(WP-579)이면 공유 토큰 헤더를 실어 받는다 — 스페이스 멤버가 아니어도 그 페이지 첨부는 열린다.
  const shareToken = useWikiShareToken()
  const { url, isError } = useApiBlobUrl(needsBlob ? src : null, shareHeaders(shareToken))

  // 저장된 폭 — 옛 값·Yjs 에서 온 값이 어긋나도 sanitize 로 10~100 정수 또는 null 만 쓴다.
  const savedWidth = sanitizeImageWidth(node.attrs.width)
  // 끄는 동안의 폭(%) 미리보기 — WikiImageHandles 가 알려 주고, 놓거나 언마운트되면 null 로 돌아온다.
  const [liveWidth, setLiveWidth] = useState<number | null>(null)
  // 손잡이는 편집 가능 + 선택됨일 때만 마운트한다(마우스류 포인터 판정은 손잡이 쪽).
  // isEditable 은 setEditable 때 useEditorState 를 깨우지 않아 전용 훅으로 구독해 읽기 전용 전환에 손잡이가 사라지게 한다.
  const editable = useEditorEditable(editor)
  const showHandles = selected && editable
  const shownWidth = liveWidth ?? savedWidth
  // 폭이 있으면 사진·자리표시(로딩·오류)가 감싸개 폭을 꽉 채워 다 받은 뒤 레이아웃이 튀지 않게 한다. 없으면 원래 크기.
  const fill = shownWidth !== null

  // 인라인 노드라 wrapper 도 span 이어야 한다(기본 div 는 문단 안에서 레이아웃이 깨진다). 손잡이 기준이라 relative.
  const wrapperClass = selected ? 'relative inline-block ring-2 ring-ring rounded-sm' : 'relative inline-block'
  const wrapperStyle = fill ? { width: `${shownWidth}%` } : undefined
  const imgClass = fill ? 'block w-full rounded-sm' : 'max-w-full rounded-sm'
  const placeholderFill = fill ? 'block w-full' : ''

  // 끌기 손잡이와 끄는 중 「N%」 라벨. 사진 바로 안쪽에 얹어 감싸개 폭을 따라간다.
  const overlay = showHandles ? <WikiImageHandles editor={editor} getPos={getPos} onPreview={setLiveWidth} /> : null

  if (!needsBlob) {
    return (
      <NodeViewWrapper as="span" className={wrapperClass} style={wrapperStyle}>
        <img data-testid="wiki-image" src={src} alt={alt} title={title} className={imgClass} />
        {overlay}
      </NodeViewWrapper>
    )
  }

  // 깨진 이미지 아이콘 대신 사유가 읽히는 플레이스홀더 — 권한 없음/삭제됨을 구분 못 하므로
  // 문구는 중립적으로 두고, retry:false 캐시가 재요청을 막는다.
  if (isError) {
    return (
      <NodeViewWrapper as="span" className={wrapperClass} style={wrapperStyle}>
        <span
          data-testid="wiki-image-error"
          className={`inline-block rounded-sm border border-dashed border-border px-3 py-2 align-middle text-sm text-muted-foreground ${placeholderFill}`}
        >
          이미지를 불러올 수 없습니다{alt ? ` (${alt})` : ''}
        </span>
      </NodeViewWrapper>
    )
  }

  // isError 가 아니면서 url 이 아직 없는 상태 — 쿼리는 resolve 됐지만 objectURL 생성
  // effect 가 아직 안 돌았거나(한 프레임), 쿼리가 여전히 pending 인 경우. isPending 만으로
  // 분기하면 그 사이 프레임에 url 이 null 이라 에러 플레이스홀더가 잠깐 번쩍인다.
  if (!url) {
    return (
      <NodeViewWrapper as="span" className={wrapperClass} style={wrapperStyle}>
        <span
          data-testid="wiki-image-loading"
          className={`inline-block h-24 animate-pulse rounded-sm bg-muted align-middle ${fill ? placeholderFill : 'w-40'}`}
        />
      </NodeViewWrapper>
    )
  }

  return (
    <NodeViewWrapper as="span" className={wrapperClass} style={wrapperStyle}>
      <img data-testid="wiki-image" src={url} alt={alt} title={title} className={imgClass} />
      {overlay}
    </NodeViewWrapper>
  )
}
