import { Extension } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { Play } from 'lucide-react'

import { formatPlaybackTime } from '@/lib/recordingTime'
import { parseRecordingLink, type RecordingLink } from '@/lib/wikiRecordingLinks'

import { lucideSvg } from './lucideSvg'
import { chipDecorationPair, chipViewTracker, diffAwareDecorations, diffClassOf, eachTextblock, linkRunsInTextblock, touchedKey, touches, wireChipButton } from './wikiLinkChips'

/**
 * 회의록의 근거 링크 칩(WP-3234) — 본문의 링크 「[▶ 18:42](/wiki/recordings/7?t=1122)」 를 그 자리의 작은 재생 칩으로 보인다.
 *
 * 본문(Yjs 문서·마크다운)에는 일반 링크만 남고 칩은 내 화면에만 그리는 데코레이션이다(파일 첨부 칩 WP-1545 와 같은 방식).
 * 누를 수 있는지는 화면이 setPlayableRecordings 로 알린다 — 지워진 녹음·녹음을 들을 수 없는 화면에서는 누를 수 없는 글자로 보인다.
 * 칩은 data-wiki-recording 을 달고, 화면의 본문 클릭 위임이 읽어 녹음 칸을 연다.
 * 편집 중 커서가 그 링크에 닿으면 원래 글자를 드러내 고치거나 지울 수 있게 한다.
 */

/**
 * 칩을 누를 수 있는 범위. 'none' = 전부 글자(기본값 — 공유·판 미리보기), 'unknown' = 목록 모름(전부 누를 수 있음),
 * 집합 = 그 녹음 id 만.
 */
export type PlayableRecordings = 'none' | 'unknown' | ReadonlySet<number>

/** 본문 안 근거 링크 한 자리 — [from, to) 가 링크 글자 범위. */
interface RecordingLinkRange {
  from: number
  to: number
  href: string
  text: string
  link: RecordingLink
}

interface ChipsState {
  ranges: RecordingLinkRange[]
  playable: PlayableRecordings
  decos: DecorationSet
}

export const recordingChipsKey = new PluginKey<ChipsState>('wikiRecordingChips')

/** 본문 전체의 근거 링크 자리 — 문서 순서. 코드 블록·인라인 코드 안은 건너뛴다(예시로 적은 링크). */
function collectRecordingLinkRanges(doc: PmNode): RecordingLinkRange[] {
  const out: RecordingLinkRange[] = []
  const code = doc.type.schema.marks.code
  eachTextblock(doc, (block, start) =>
    linkRunsInTextblock(block, start, ({ from, to, href, text }) => {
      const link = parseRecordingLink(href)
      if (link && !doc.rangeHasMark(from, to, code)) out.push({ from, to, href, text, link })
    }),
  )
  return out
}

const CHIP_CLASS =
  'wiki-recording-chip inline-flex max-w-full cursor-pointer items-center gap-1 rounded bg-primary/10 px-1 align-baseline text-xs font-medium tabular-nums text-primary no-underline hover:bg-primary/20'

/** 누를 수 있는 칩 DOM — 버튼 역할이라 키보드(Enter·Space)로도 누른다(클릭 이벤트를 다시 내 본문 클릭 위임이 같은 길로 받는다). */
function recordingChipElement({ text, href, link }: RecordingLinkRange, diffClass: string | null): HTMLElement {
  // 링크 글자의 ▶ 는 아이콘이 대신한다. 남는 글자가 없거나 주소를 그대로 붙여 넣은 링크면 시각을 보인다.
  const rest = text.replace(/^(?:▶|\uFE0F|\s)+/u, '').trim()
  const label = !rest || rest === href ? formatPlaybackTime(link.atMs) : rest
  const el = document.createElement('span')
  el.className = diffClass ? `${CHIP_CLASS} ${diffClass}` : CHIP_CLASS
  el.contentEditable = 'false'
  el.setAttribute('role', 'button')
  el.tabIndex = 0
  el.dataset.wikiRecording = ''
  el.dataset.recordingId = String(link.recordingId)
  el.dataset.atMs = String(link.atMs)
  el.dataset.testid = 'wiki-recording-chip'
  el.setAttribute('aria-label', `녹음 ${label} 열기`)
  el.appendChild(lucideSvg(Play, 'h-3 w-3 shrink-0'))
  const span = document.createElement('span')
  span.className = 'truncate'
  span.textContent = label
  el.appendChild(span)
  wireChipButton(el)
  return el
}

/** 누를 수 없는 자리 — 같은 글자를 흐리게 보인다(링크로 두면 열 수 없는 주소로 간다). */
function recordingTextElement({ text }: RecordingLinkRange, diffClass: string | null): HTMLElement {
  const el = document.createElement('span')
  el.className = diffClass ? `text-muted-foreground ${diffClass}` : 'text-muted-foreground'
  el.contentEditable = 'false'
  el.dataset.testid = 'wiki-recording-text'
  // 터치 편집에서 누르면 화면이 원래 링크의 링크 시트를 연다(고치기·지우기).
  el.dataset.wikiRecordingText = ''
  el.textContent = text
  return el
}

function canPlay(playable: PlayableRecordings, recordingId: number): boolean {
  if (playable === 'none') return false
  return playable === 'unknown' || playable.has(recordingId)
}

/** 칩 데코레이션 — 자리마다 원래 글자를 숨기고 그 앞에 칩(또는 글자)을 둔다. 편집 중 커서가 닿은 자리는 원래 글자로 둔다. */
function recordingChipDecorations(
  state: EditorState,
  ranges: RecordingLinkRange[],
  playable: PlayableRecordings,
  editable: boolean,
  diff?: DecorationSet,
): DecorationSet {
  const decos: Decoration[] = []
  for (const r of ranges) {
    if (editable && touches(state, r)) continue
    const can = canPlay(playable, r.link.recordingId)
    const diffClass = diffClassOf(diff, r)
    // key 에 보이는 칸을 넣는다 — 원격 입력마다 같은 DOM 을 다시 쓰고, 주소·글자·누름 가능 여부·차이 표시가 바뀌면 새로 그린다.
    const key = `wiki-recording:${r.href}:${r.text}:${can}:${diffClass ?? ''}`
    const render = () => (can ? recordingChipElement(r, diffClass) : recordingTextElement(r, diffClass))
    decos.push(...chipDecorationPair(r, render, key, { 'data-wiki-recording-src': '' }))
  }
  return decos.length ? DecorationSet.create(state.doc, decos) : DecorationSet.empty
}

/**
 * 화면이 아는 녹음 목록(누를 수 있는 범위)을 칩에 알린다. 값이 없으면 범위는 둔 채 칩만 다시 고른다.
 * 단계 없는 거래라 Yjs·실행 취소에 남지 않는다.
 */
export function setPlayableRecordings(view: EditorView, playable?: PlayableRecordings): void {
  view.dispatch(view.state.tr.setMeta(recordingChipsKey, { playable }).setMeta('addToHistory', false))
}

/** 에디터 확장 — 본문 근거 링크 자리를 모으고(문서가 바뀔 때만) 칩을 그린다. 편집기·판 미리보기·공개 공유가 같이 쓴다. */
export const WikiRecordingChips = Extension.create({
  name: 'wikiRecordingChips',
  addProseMirrorPlugins() {
    // 편집 가능 여부는 뷰가 붙은 뒤에야 알 수 있어 첫 마운트에도 다시 고른다.
    const tracker = chipViewTracker((v) => setPlayableRecordings(v), { initial: true })
    // 판 미리보기면 차이 표시를 칩에 옮긴다.
    const decorationsOf = diffAwareDecorations<ChipsState>((state, chips, diff) =>
      recordingChipDecorations(state, chips.ranges, chips.playable, tracker.current()?.editable ?? false, diff),
    )
    return [
      new Plugin<ChipsState>({
        key: recordingChipsKey,
        state: {
          init: (_config, state) => {
            const ranges = collectRecordingLinkRanges(state.doc)
            return { ranges, playable: 'none', decos: recordingChipDecorations(state, ranges, 'none', false) }
          },
          apply: (tr, prev, oldState, newState) => {
            const meta = tr.getMeta(recordingChipsKey) as { playable?: PlayableRecordings } | undefined
            if (!tr.docChanged && !tr.selectionSet && !meta) return prev
            const editable = tracker.current()?.editable ?? false
            if (!tr.docChanged && !meta && touchedKey(oldState, prev.ranges, editable) === touchedKey(newState, prev.ranges, editable)) return prev
            const ranges = tr.docChanged ? collectRecordingLinkRanges(newState.doc) : prev.ranges
            const playable = meta?.playable ?? prev.playable
            // 한글 조합 중에는 칩을 다시 고르지 않고 자리만 옮긴다 — 조합 중인 글자 옆 DOM 이 바뀌면 조합이 깨진다.
            if (tracker.current()?.composing) return { ranges, playable, decos: prev.decos.map(tr.mapping, tr.doc) }
            return { ranges, playable, decos: recordingChipDecorations(newState, ranges, playable, editable) }
          },
        },
        view: tracker.view,
        props: {
          decorations: (state) => decorationsOf(state, recordingChipsKey.getState(state)),
          handleDOMEvents: { compositionend: tracker.compositionend },
        },
      }),
    ]
  },
})
