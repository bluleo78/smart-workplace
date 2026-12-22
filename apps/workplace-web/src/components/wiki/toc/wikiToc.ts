import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

/** WP-3209: 목차 한 항목. pos 는 문서 안 제목 노드 위치(key·이동에 쓴다). */
export type TocItem = { pos: number; level: 1 | 2 | 3; text: string }

/**
 * 편집기 문서에서 H1~H3 제목을 문서 순서로 뽑는다.
 * 공백뿐인 제목은 목차에 쓸모가 없어 제외한다.
 * resolveText 는 제목 위치(pos)의 화면에 그려진 글자를 돌려준다(없으면 null → 문서 글자로 대신).
 * 멘션 칩은 문서에 mtype·id 뿐이고 이름은 화면에서 조회해 그리므로, 렌더된 DOM 글자로 칩 이름을 살린다.
 */
export function extractTocItems(doc: ProseMirrorNode, resolveText?: (pos: number) => string | null): TocItem[] {
  const items: TocItem[] = []
  doc.descendants((node, pos) => {
    // 텍스트 블록(문단·제목)은 안쪽이 인라인뿐이라 더 들어가지 않는다 — 판정 뒤 false.
    if (node.type.name !== 'heading') return !node.isTextblock
    const level = node.attrs.level as number
    if (level >= 1 && level <= 3) {
      // 글자 없는 인라인(줄바꿈·칩)도 빠뜨리지 않는다 — 칩은 label·name 속성이 있으면 그 글자로(WP-3209).
      const text = (resolveText?.(pos) ?? headingText(node)).replace(/\s+/g, ' ').trim()
      if (text) items.push({ pos, level: level as 1 | 2 | 3, text })
    }
    return false
  })
  return items
}

/**
 * 제목 노드의 글자 — textContent 는 글자 없는 인라인(줄바꿈·멘션 칩 등)을 빠뜨리므로 textBetween 으로 칩 글자를 살린다.
 * 멘션(wikiMention)은 문서에 라벨을 저장하지 않아(mtype·id 뿐) 칩 글자가 없으면 빈 글자로 둔다. 줄바꿈은 공백.
 */
function headingText(node: ProseMirrorNode): string {
  return node.textBetween(0, node.content.size, ' ', (leaf) => {
    if (leaf.type.name === 'hardBreak') return ' '
    const attrs = leaf.attrs as { label?: unknown; name?: unknown }
    const label = attrs.label ?? attrs.name
    return typeof label === 'string' ? label : ''
  })
}

/** 두 목차 항목 배열이 pos·level·text 모두 같은가 — 같으면 이전 참조를 유지해 불필요한 렌더를 막는다. */
export function sameTocItems(a: TocItem[], b: TocItem[]): boolean {
  return a.length === b.length && a.every((x, i) => x.pos === b[i].pos && x.level === b[i].level && x.text === b[i].text)
}

/**
 * 지금 읽는 제목을 고른다. tops 는 스크롤 영역 기준 각 제목의 top(문서 순서라 단조 증가),
 * threshold 이하인 마지막 index 를 돌려주고 하나도 없으면 -1.
 * bottomLimit 은 스크롤이 바닥에 닿았을 때만 준다(보이는 영역 높이) — 문서 끝 제목들은 더 올라갈 수 없어
 * threshold 에 못 닿으므로, 화면 안(top < bottomLimit)에 보이는 마지막 제목을 지금 항목으로 한다.
 */
export function pickActiveIndex(tops: number[], threshold: number, bottomLimit?: number): number {
  let active = -1
  for (let i = 0; i < tops.length; i++) {
    if (tops[i] > threshold) break
    active = i
  }
  if (bottomLimit !== undefined) {
    for (let i = tops.length - 1; i > active; i--) {
      if (tops[i] < bottomLimit) return i
    }
  }
  return active
}
