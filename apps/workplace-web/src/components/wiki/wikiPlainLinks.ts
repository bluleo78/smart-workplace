import { Extension } from '@tiptap/core'
import type { Node as PmNode } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

import { type LinkRules, splitLinks } from '@/lib/textLinks'

import { appLinkChipsKey } from './wikiAppLinkChips'
import { isCodeText } from './wikiBlockExit'
import { openableHref } from './wikiLinkUrl'

/**
 * 노트 본문 맨 주소 화면 데코레이션(WP-3121) — 저장 문서(Yjs·마크다운)에는 마크를 넣지 않고
 * 화면에만 `<a href target="_blank" rel="noopener noreferrer">` 인라인 데코레이션으로 그린다.
 *
 * WikiLink 는 마크다운 왕복·AI 병합 안정성을 위해 autolink 를 꺼 두었으므로, 편집기·판 미리보기·공개 공유가
 * 함께 쓰는 wikiRenderExtensions 에 이 확장을 얹어 세 화면 모두에서 맨 주소를 눌러 열 수 있게 한다.
 * WikiAppLinkChips 가 카드를 받아 칩을 그리는 자리는 칩을 우선해 겹쳐 그리지 않는다.
 */

/**
 * 노트 맨 주소 규칙 — http://·https:// 만 허용한다(www. 시작과 javascript: 등 위험 스킴은 제외).
 * 끝 문장 부호와 짝 없는 닫는 괄호는 떼고, 위키 주소의 짝 맞는 괄호는 살린다.
 */
export const WIKI_PLAIN_LINK_RULES: LinkRules = {
  re: /(?<![A-Za-z0-9_])https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]*/gi,
  trailing: `.,!?;:'"*~`,
  brackets: { ')': '(', ']': '[' },
  unwrapAngle: false,
}

/** 본문 안 맨 주소 한 자리 — [from, to) 가 화면에 링크로 그릴 주소 범위. */
export interface PlainLinkRange {
  from: number
  to: number
  href: string
}

interface PlainLinksState {
  ranges: PlainLinkRange[]
  composing: boolean
  decos: DecorationSet
}

export const plainLinksKey = new PluginKey<PlainLinksState>('wikiPlainLinks')

/** 문단 하나의 맨 주소 자리 — 기존 link 마크·인라인 code 마크 안은 건너뛴다. */
function rangesInTextblock(block: PmNode, start: number, out: PlainLinkRange[]) {
  block.forEach((child, offset) => {
    if (!child.isText || !child.text) return
    if (child.marks.some((m) => m.type.name === 'link' || m.type.name === 'code')) return
    const pos = start + offset
    let at = 0
    for (const seg of splitLinks(child.text, WIKI_PLAIN_LINK_RULES)) {
      if (seg.type === 'link') {
        const href = openableHref(seg.href)
        if (href) out.push({ from: pos + at, to: pos + at + seg.text.length, href })
      }
      at += seg.text.length
    }
  })
}

/** 본문 전체의 맨 주소 자리 — 문서 순서. 코드 블록·HTML 소스 블록(isCodeText) 안은 건너뛴다. */
export function collectPlainLinkRanges(doc: PmNode): PlainLinkRange[] {
  const out: PlainLinkRange[] = []
  doc.descendants((node, pos) => {
    if (isCodeText(node)) return false
    if (!node.isTextblock) return true
    rangesInTextblock(node, pos + 1, out)
    return false
  })
  return out
}

/** WikiAppLinkChips 가 이 자리에 지금 칩을 그리고 있는지 — 칩이 그려진 동안에는 맨 주소 링크를 겹쳐 그리지 않는다. */
function isChipRendered(state: EditorState, r: PlainLinkRange, editable: boolean): boolean {
  const chips = appLinkChipsKey.getState(state)
  if (!chips) return false
  return chips.ranges.some(
    (c) => c.from < r.to && c.to > r.from && chips.cards.has(c.link.to) && !(editable && state.selection.from <= c.to && state.selection.to >= c.from),
  )
}

/** 맨 주소 데코레이션 집합을 만든다 — 칩이 우선하는 자리는 뺀다. */
function buildDecorations(state: EditorState, ranges: PlainLinkRange[], editable: boolean): DecorationSet {
  const decos: Decoration[] = []
  for (const r of ranges) {
    if (isChipRendered(state, r, editable)) continue
    decos.push(
      Decoration.inline(r.from, r.to, {
        nodeName: 'a',
        href: r.href,
        target: '_blank',
        rel: 'noopener noreferrer',
        'data-plain-link': '',
      }),
    )
  }
  return decos.length ? DecorationSet.create(state.doc, decos) : DecorationSet.empty
}

/** 칩 우선순위 판정용 캐시 키 — 칩이 가리는 범위 목록이 바뀌지 않았으면 데코레이션을 다시 만들지 않는다. */
function hiddenKey(state: EditorState, ranges: PlainLinkRange[], editable: boolean): string {
  if (!appLinkChipsKey.getState(state)) return ''
  return ranges.flatMap((r, i) => (isChipRendered(state, r, editable) ? [i] : [])).join(',')
}

/** 조합 끝 등 거래 없이 데코레이션을 다시 고르게 한다 — 실행 취소에 남지 않게 addToHistory 를 끈다. */
function refreshPlainLinks(view: EditorView) {
  view.dispatch(view.state.tr.setMeta(plainLinksKey, true).setMeta('addToHistory', false))
}

/**
 * 에디터 확장 — 본문의 `http://`·`https://` 맨 주소를 `<a href target="_blank" rel="noopener noreferrer">` 인라인 데코레이션으로 그린다.
 */
export const WikiPlainLinks = Extension.create({
  name: 'wikiPlainLinks',
  addProseMirrorPlugins() {
    let view: EditorView | null = null
    // WikiPlainLinks 가 WikiAppLinkChips 보다 먼저 등록되므로, 모든 플러그인 apply 가 끝난 뒤 props.decorations 에서 칩 상태를 읽는다.
    let cachedRanges: PlainLinkRange[] | null = null
    let cachedHidden = ''
    let cachedEditable = false
    let cachedDecos = DecorationSet.empty

    return [
      new Plugin<PlainLinksState>({
        key: plainLinksKey,
        state: {
          init: (_config, state) => ({
            ranges: collectPlainLinkRanges(state.doc),
            composing: false,
            decos: DecorationSet.empty,
          }),
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(plainLinksKey)
            const chipsMeta = tr.getMeta(appLinkChipsKey)
            const editable = view?.editable ?? false
            const hasChips = !!appLinkChipsKey.getState(newState)
            if (!tr.docChanged && !meta && !chipsMeta && !(tr.selectionSet && editable && hasChips)) {
              return prev
            }
            const ranges = tr.docChanged ? collectPlainLinkRanges(newState.doc) : prev.ranges
            // 한글 조합 중에는 데코레이션을 다시 만들지 않고 자리만 옮겨 조합이 깨지지 않게 한다.
            if (view?.composing) {
              const base = prev.composing ? prev.decos : cachedDecos
              return { ranges, composing: true, decos: base.map(tr.mapping, tr.doc) }
            }
            return { ranges, composing: false, decos: DecorationSet.empty }
          },
        },
        view(v) {
          view = v
          let editable = v.editable
          return {
            update() {
              if (v.editable === editable) return
              editable = v.editable
              queueMicrotask(() => {
                if (view === v) refreshPlainLinks(v)
              })
            },
            destroy() {
              view = null
            },
          }
        },
        props: {
          decorations: (state) => {
            const pluginState = plainLinksKey.getState(state)
            if (!pluginState) return DecorationSet.empty
            if (pluginState.composing) return pluginState.decos
            const editable = view?.editable ?? false
            const hidden = hiddenKey(state, pluginState.ranges, editable)
            if (cachedRanges === pluginState.ranges && cachedHidden === hidden && cachedEditable === editable) {
              return cachedDecos
            }
            cachedRanges = pluginState.ranges
            cachedHidden = hidden
            cachedEditable = editable
            cachedDecos = buildDecorations(state, pluginState.ranges, editable)
            return cachedDecos
          },
          handleDOMEvents: {
            // 조합 중에는 데코레이션을 건너뛰었으니 조합이 끝난 뒤 한 번 다시 고른다.
            compositionend: (v) => {
              queueMicrotask(() => {
                if (view === v && !v.composing) refreshPlainLinks(v)
              })
              return false
            },
          },
        },
      }),
    ]
  },
})
