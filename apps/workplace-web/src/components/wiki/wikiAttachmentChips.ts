import { Extension } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

import { formatFileSize } from '@/lib/formatters'
import { attachmentMime } from '@/lib/mimeFromFilename'
import { parseWikiAttachmentUrl, type WikiAttachmentLink, wikiAttachmentMeta } from '@/lib/wikiAttachments'

import { fileTypeIconOf } from '../drive/fileTypeIconOf'
import { lucideSvg } from './lucideSvg'
import { chipDecorationPair, chipViewTracker, diffAwareDecorations, diffClassOf, eachTextblock, linkRunsInTextblock, touchedKey, touches, wireChipButton } from './wikiLinkChips'

/**
 * 노트 본문 파일 첨부 칩(WP-1545) — 본문의 링크 `[파일이름](/api/v1/wiki/pages/{p}/attachments/{f}/content)` 을 그 자리의
 * 파일 칩(형식 아이콘 + 이름 + 아는 경우 크기)으로 보인다.
 *
 * 본문(Yjs 문서·마크다운)에는 일반 링크만 남고 칩은 내 화면에만 그리는 데코레이션이다 — 스키마 노드를 새로 두지 않아 마크다운
 * 왕복·동기화 서버 스키마가 그대로이고, 예전 앱·내보내기·AI 는 그냥 링크로 읽는다(앱 링크 칩 WP-1147 과 같은 방식).
 * 편집 중 커서가 그 링크에 닿으면 원래 글자를 드러내 이름을 고치거나 지울 수 있게 한다.
 * 칩을 누르면 화면이 첨부 뷰어를 연다 — 칩은 data-wiki-attachment 를 달고, 각 화면의 본문 클릭 위임이 읽는다(useWikiAttachmentViewer).
 * 칩은 `<a href>` 가 아니다 — 주소가 로그인(Bearer) 경로라 새 탭으로 열면 401 이다.
 */

/** 본문 안 첨부 링크 한 자리 — [from, to) 가 링크 글자(파일 이름) 범위. */
export interface AttachmentLinkRange {
  from: number
  to: number
  link: WikiAttachmentLink
  /** 링크 글자 — 칩에 보일 파일 이름. */
  name: string
}

export const attachmentChipsKey = new PluginKey<ChipsState>('wikiAttachmentChips')

interface ChipsState {
  ranges: AttachmentLinkRange[]
  decos: DecorationSet
}

/** 본문 전체의 첨부 링크 자리 — 문서 순서. 코드 블록 안은 건너뛴다. */
export function collectAttachmentLinkRanges(doc: PmNode): AttachmentLinkRange[] {
  const out: AttachmentLinkRange[] = []
  eachTextblock(doc, (block, start) =>
    linkRunsInTextblock(block, start, ({ from, to, href, text }) => {
      const link = parseWikiAttachmentUrl(href)
      // 글자가 빈 링크는 칩으로 보일 이름이 없어 그대로 둔다(빈 링크는 화면에 보이지도 않는다).
      if (link && text.trim()) out.push({ from, to, link, name: text })
    }),
  )
  return out
}

// 이슈 첨부 칩(IssueAttachmentStrip)과 같은 결 — 테두리 있는 작은 칩. 문단 줄 안에 들어가도록 인라인으로 둔다.
const CHIP_CLASS =
  'wiki-attachment-chip inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-input bg-background px-1.5 align-baseline text-sm font-medium text-foreground no-underline hover:bg-accent'

/**
 * 칩 DOM — 뷰어가 쓸 주소·이름을 data 속성으로 단다. 크기는 이 화면에서 올린 파일만 안다(업로드 응답 기억) — 모르면 뺀다.
 * 버튼 역할이라 키보드(Enter·Space)로도 연다 — 클릭 이벤트를 다시 내 본문 클릭 위임이 같은 길로 받게 한다.
 */
export function attachmentChipElement(r: AttachmentLinkRange, diffClass?: string | null): HTMLElement {
  const meta = wikiAttachmentMeta(r.link.url)
  const mimeType = meta?.mimeType ?? attachmentMime(null, r.name)
  const el = document.createElement('span')
  el.className = diffClass ? `${CHIP_CLASS} ${diffClass}` : CHIP_CLASS
  el.contentEditable = 'false'
  el.setAttribute('role', 'button')
  el.tabIndex = 0
  el.dataset.wikiAttachment = ''
  el.dataset.url = r.link.url
  el.dataset.name = r.name
  el.dataset.mimeType = mimeType
  if (meta) el.dataset.sizeBytes = String(meta.sizeBytes)
  el.dataset.testid = 'wiki-attachment-chip'
  const size = meta ? formatFileSize(meta.sizeBytes) : null
  const label = `파일 ${r.name}${size ? ` · ${size}` : ''}`
  el.title = label
  el.setAttribute('aria-label', label)
  el.appendChild(lucideSvg(fileTypeIconOf(mimeType), 'h-3.5 w-3.5 shrink-0 text-muted-foreground'))
  const name = document.createElement('span')
  name.className = 'truncate'
  name.textContent = r.name
  el.appendChild(name)
  if (size) {
    const s = document.createElement('span')
    s.className = 'shrink-0 text-xs font-normal text-muted-foreground'
    s.textContent = size
    el.appendChild(s)
  }
  wireChipButton(el)
  return el
}

/** 칩 데코레이션 — 자리마다 원래 글자를 숨기고 그 앞에 칩을 둔다. 편집 중 커서가 닿은 자리는 원래 글자로 둔다. */
export function attachmentChipDecorations(
  state: EditorState,
  ranges: AttachmentLinkRange[],
  editable: boolean,
  diff?: DecorationSet,
): DecorationSet {
  const decos: Decoration[] = []
  for (const r of ranges) {
    if (editable && touches(state, r)) continue
    const meta = wikiAttachmentMeta(r.link.url)
    const diffClass = diffClassOf(diff, r)
    // key 에 보이는 칸을 넣는다 — 원격 입력마다 같은 칩 DOM 을 다시 쓰고, 이름·크기·차이 표시가 바뀌면 새로 그린다.
    const key = `wiki-attachment:${r.link.url}:${r.name}:${meta?.sizeBytes ?? ''}:${diffClass ?? ''}`
    decos.push(...chipDecorationPair(r, () => attachmentChipElement(r, diffClass), key, { 'data-wiki-attachment-src': '' }))
  }
  return decos.length ? DecorationSet.create(state.doc, decos) : DecorationSet.empty
}

/** 칩을 다시 고르게 한다(편집 가능 여부가 바뀌었을 때) — 단계 없는 거래라 Yjs·실행 취소에 남지 않는다. */
function refreshAttachmentChips(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(attachmentChipsKey, true).setMeta('addToHistory', false))
}

/** 에디터 확장 — 본문 첨부 링크 자리를 모으고(문서가 바뀔 때만) 칩을 그린다. 편집기·판 미리보기·공개 공유가 같이 쓴다. */
export const WikiAttachmentChips = Extension.create({
  name: 'wikiAttachmentChips',
  addProseMirrorPlugins() {
    // 편집 가능 여부는 뷰가 붙은 뒤에야 알 수 있어 첫 마운트에도 다시 고른다.
    const tracker = chipViewTracker(refreshAttachmentChips, { initial: true })
    // 판 미리보기면 차이 표시를 칩에 옮긴다.
    const decorationsOf = diffAwareDecorations<ChipsState>((state, chips, diff) =>
      attachmentChipDecorations(state, chips.ranges, tracker.current()?.editable ?? false, diff),
    )
    return [
      new Plugin<ChipsState>({
        key: attachmentChipsKey,
        state: {
          init: (_config, state) => {
            const ranges = collectAttachmentLinkRanges(state.doc)
            // 보기 전용 화면은 처음부터 칩이다(편집 여부는 뷰가 붙은 뒤 view.update 가 다시 고른다).
            return { ranges, decos: attachmentChipDecorations(state, ranges, false) }
          },
          apply: (tr, prev, oldState, newState) => {
            const forced = tr.getMeta(attachmentChipsKey) === true
            if (!tr.docChanged && !tr.selectionSet && !forced) return prev
            const editable = tracker.current()?.editable ?? false
            if (!tr.docChanged && !forced && touchedKey(oldState, prev.ranges, editable) === touchedKey(newState, prev.ranges, editable)) return prev
            const ranges = tr.docChanged ? collectAttachmentLinkRanges(newState.doc) : prev.ranges
            // 한글 조합 중에는 칩을 다시 고르지 않고 자리만 옮긴다 — 조합 중인 글자 옆 DOM 이 바뀌면 조합이 깨진다(앱 링크 칩과 같은 결).
            if (tracker.current()?.composing) return { ranges, decos: prev.decos.map(tr.mapping, tr.doc) }
            return { ranges, decos: attachmentChipDecorations(newState, ranges, editable) }
          },
        },
        view: tracker.view,
        props: {
          decorations: (state) => decorationsOf(state, attachmentChipsKey.getState(state)),
          handleDOMEvents: { compositionend: tracker.compositionend },
        },
      }),
    ]
  },
})
