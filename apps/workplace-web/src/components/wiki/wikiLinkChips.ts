import type { Node as PmNode } from '@tiptap/pm/model'
import type { EditorState, PluginView } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

import { isCodeText } from './wikiBlockExit'
import { wikiRevisionDiffKey } from './wikiRevisionDiffKey'

/**
 * 노트 링크 칩의 공통 골격(WP-3234) — 본문 링크를 칩 데코레이션으로 바꾸는 칩들(앱 링크 WP-1147·파일 첨부 WP-1545·근거 링크 WP-3234)이 같이 쓴다.
 * 링크 덩어리 모으기, 커서가 닿으면 원래 글자 드러내기, 판 미리보기의 지움 표시 옮기기, 편집 여부 바뀜·한글 조합 끝에 다시 고르기를 여기 모은다.
 * 무엇이 칩이 되는지와 칩 모양·플러그인 상태는 칩마다 다르므로 각 파일에 남긴다.
 */

/** 본문 안 한 자리 — [from, to). */
export interface ChipRange {
  from: number
  to: number
}

/** 같은 href 로 이어진 링크 글자 한 덩어리 */
export interface LinkRun extends ChipRange {
  href: string
  text: string
}

/**
 * 문단 하나의 링크 덩어리 — 같은 href 로 이어진 글자는 굵게 등으로 갈려도 한 덩어리로 본다. 문서 순서로 onRun 을 부른다.
 * onPlainText 를 주면 링크가 아닌 글자 조각마다 부른다(앱 링크의 맨 주소 찾기) — 앞 덩어리를 먼저 넘긴 뒤라 순서가 유지된다.
 */
export function linkRunsInTextblock(
  block: PmNode,
  start: number,
  onRun: (run: LinkRun) => void,
  onPlainText?: (child: PmNode, pos: number) => void,
): void {
  let run: LinkRun | null = null
  const flush = () => {
    if (run) onRun(run)
    run = null
  }
  block.forEach((child, offset) => {
    const pos = start + offset
    if (!child.isText || !child.text) {
      flush()
      return
    }
    const href = child.marks.find((m) => m.type.name === 'link')?.attrs.href as string | undefined
    if (!href) {
      flush()
      onPlainText?.(child, pos)
      return
    }
    if (run && run.href === href && run.to === pos) {
      run.to = pos + child.nodeSize
      run.text += child.text
    } else {
      flush()
      run = { from: pos, to: pos + child.nodeSize, href, text: child.text }
    }
  })
  flush()
}

/** 코드 블록을 건너뛰며 문단마다 부른다 — start 는 문단 안 첫 글자 자리. */
export function eachTextblock(doc: PmNode, fn: (block: PmNode, start: number) => void): void {
  doc.descendants((node, pos) => {
    if (isCodeText(node)) return false
    if (!node.isTextblock) return true
    fn(node, pos + 1)
    return false
  })
}

/** 편집 중 선택이 그 자리에 닿았는가 — 닿으면 원래 글자를 드러내 고칠 수 있게 한다. */
export function touches(state: EditorState, r: ChipRange): boolean {
  const { from, to } = state.selection
  return from <= r.to && to >= r.from
}

/**
 * 편집 중 선택이 닿은 자리 — 칩 대신 원래 글자를 드러낼 자리의 목록(문자열 키). 보기 전용이면 늘 비어 있다.
 * 선택만 바뀐 거래는 이 값이 같으면 칩을 다시 만들지 않는다 — 커서가 글자 사이를 움직일 때마다 문서 전체 칩을 다시 만들지 않게(WP-1185).
 */
export function touchedKey(state: EditorState, ranges: readonly ChipRange[], editable: boolean): string {
  if (!editable) return ''
  return ranges.flatMap((r) => (touches(state, r) ? [`${r.from}-${r.to}`] : [])).join(',')
}

/**
 * 판 미리보기(WP-298)의 차이 표시가 이 자리 글자에 걸렸으면 그 클래스 — 원래 글자는 숨겨지므로 칩이 대신 표시를 단다.
 * 문단 통째 표시(노드 데코)는 칩을 감싼 블록에 붙어 이미 보이므로 글자 범위(inline) 데코만 본다.
 */
export function diffClassOf(diff: DecorationSet | undefined, r: ChipRange): string | null {
  if (!diff) return null
  for (const d of diff.find(r.from, r.to)) {
    if (d.from >= r.to || d.to <= r.from) continue // 경계에만 닿은 데코(위젯·이웃 글자)는 이 자리 표시가 아니다.
    // 글자 범위 차이는 「지운 글자」뿐이다(추가 글자는 문서 밖 위젯이라 링크 자리에 걸리지 않는다) — spec.kind 로 알아본다.
    if ((d.spec as { kind?: string }).kind === 'removed-text') return 'wiki-diff-removed'
  }
  return null
}

/**
 * 플러그인 props.decorations 의 몸통 — 판 미리보기(WP-298)면 차이 표시를 옮겨 다시 그린 칩을, 아니면 칩 상태의 데코를 그대로 준다.
 * 칩 상태·차이 데코가 같으면 다시 쓴다(decorations 는 그릴 때마다 불리고, 차이 데코는 같은 거래로 들어올 때만 바뀐다).
 * 캐시를 가지므로 플러그인 하나에 하나씩 만든다.
 */
export function diffAwareDecorations<S extends { decos: DecorationSet }>(
  redraw: (state: EditorState, chips: S, diff: DecorationSet) => DecorationSet,
) {
  let cache: { chips: S; diff: DecorationSet; decos: DecorationSet } | null = null
  return (state: EditorState, chips: S | undefined): DecorationSet => {
    if (!chips) return DecorationSet.empty
    const diff = wikiRevisionDiffKey.getState(state)
    if (!diff || diff === DecorationSet.empty) return chips.decos
    if (cache?.chips !== chips || cache.diff !== diff) cache = { chips, diff, decos: redraw(state, chips, diff) }
    return cache.decos
  }
}

/** 버튼 역할 칩의 누름 동작 — 마우스 누름은 편집기에 넘기지 않고, 키보드(Enter·Space)는 click 으로 바꾼다. */
export function wireChipButton(el: HTMLElement): void {
  // 누름이 편집기 선택을 옮기지 않게 — 옮기면 커서가 링크에 닿아 칩이 원래 글자로 바뀐 뒤에 클릭이 떨어진다.
  el.addEventListener('mousedown', (e) => e.preventDefault())
  // 클릭 이벤트를 다시 내 본문 클릭 위임이 같은 길로 받게 한다.
  el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    e.preventDefault()
    el.click()
  })
}

/**
 * 원래 글자를 숨기고 앞에 칩을 두는 데코 두 개.
 * key 에 보이는 칸을 넣으면 원격 입력마다 같은 칩 DOM 을 다시 쓰고, 그 칸이 바뀌면 새로 그린다. hiddenAttrs 는 숨긴 원래 글자의 표식.
 */
export function chipDecorationPair(
  r: ChipRange,
  render: () => HTMLElement,
  key: string,
  hiddenAttrs: Record<string, string>,
): Decoration[] {
  return [
    Decoration.widget(r.from, render, { key, side: -1, stopEvent: () => true }),
    Decoration.inline(r.from, r.to, { class: 'hidden', ...hiddenAttrs }),
  ]
}

/**
 * 편집 가능 여부·한글 조합 여부는 뷰에만 있어 뷰를 잡아 두고, 그 둘이 바뀔 때 칩을 다시 고르게 한다. 플러그인 하나에 하나씩 만든다.
 * - view: 플러그인 spec.view 에 넘긴다. 편집 가능 여부는 거래 없이(setEditable) 바뀌므로 바뀔 때마다 refresh 를 부른다
 *   (initial=true 면 첫 마운트에도).
 * - compositionend: handleDOMEvents 에 넘긴다. 조합 중에는 칩을 다시 고르지 않으므로 조합이 끝나면 한 번 다시 고른다
 *   — 조합 뒤 문서가 더 바뀌지 않으면 주소가 칩이 되지 않거나 지운 주소의 칩이 남는다(WP-1185).
 * refresh 는 뷰 갱신·조합 해제가 끝난 뒤 돌도록 마이크로태스크로 미룬다.
 */
export function chipViewTracker(refresh: (view: EditorView) => void, opts: { initial?: boolean } = {}) {
  let view: EditorView | null = null
  const later = (v: EditorView, skip?: () => boolean) => {
    queueMicrotask(() => {
      if (view === v && !v.isDestroyed && !skip?.()) refresh(v)
    })
  }
  return {
    current: (): EditorView | null => view,
    view: (v: EditorView): PluginView => {
      view = v
      let editable = v.editable
      if (opts.initial) later(v)
      return {
        update() {
          if (v.editable === editable) return
          editable = v.editable
          later(v)
        },
        destroy() {
          view = null
        },
      }
    },
    compositionend: (v: EditorView): boolean => {
      later(v, () => v.composing)
      return false
    },
  }
}
