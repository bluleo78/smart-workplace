// IconHint 트리거(span)의 「내용 이름」 어림 — 보조기기가 트리거 내용에서 읽을 이름을 DOM 에서 흉내 낸다(WP-2841).
// 이 값이 툴팁 글을 낱말 단위로 담고 있거나(nameRepeatsText) 비어 있으면 툴팁 설명이 같은 글을 되읽지 않게 IconHint 가 설명을 끈다.

/**
 * el 의 내용 이름을 구한다.
 * 규칙: 자손을 문서 순서로 돌며 aria-hidden="true" 요소(와 하위)는 건너뛰고,
 * hidden 속성이 있는 요소도 건너뛴다(브라우저가 이름에서 뺀다). aria-label 이 있는 요소는 그 값, alt 가 있는 img 는 alt 를 쓰고
 * 하위는 보지 않으며, 그 밖의 글자 노드는 내용을 쓴다.
 * 요소 경계마다 공백을 넣고 이어 붙인 뒤 공백을 하나로 접어 trim 한다. 없으면 ''.
 * 어림의 한계: aria-labelledby·svg title·CSS display:none 은 보지 않는다(CSS 로만 숨긴 글도 이름에 들 수 있다).
 */
export function iconHintTriggerName(el: Element): string {
  const parts: string[] = []

  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.textContent ?? '')
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const child = node as Element
    if (child.getAttribute('aria-hidden') === 'true' || child.hasAttribute('hidden')) return
    const aria = child.getAttribute('aria-label') || (child.tagName === 'IMG' ? child.getAttribute('alt') : null)
    if (aria) {
      parts.push(` ${aria} `)
      return
    }
    // 요소 경계 공백 — 붙어 있는 글자가 한 낱말로 합쳐지지 않게 한다.
    parts.push(' ')
    child.childNodes.forEach(walk)
    parts.push(' ')
  }

  el.childNodes.forEach(walk)
  return parts.join('').replace(/\s+/g, ' ').trim()
}

/** 글자·숫자(낱말 안쪽) — 이 글자가 맞닿으면 낱말 경계가 아니다. */
const WORD_CHAR = /[\p{L}\p{N}]/u
/** 뒤 경계에서 낱말 안쪽으로 보는 글자 — 라틴 글자·숫자만. 한글이 바로 붙는 것은 조사(「…에 읽음」)라 경계로 본다. */
const TRAILING_WORD_CHAR = /[A-Za-z0-9]/

/**
 * 이름(name)이 글(text)을 낱말 단위로 되풀이하는지 — 이름에 글이 들어 있고, 그 앞이 처음·낱말 밖 글자이며
 * 그 뒤가 끝·라틴 글자/숫자가 아닌 글자일 때. 그냥 포함(includes)이면 「상태: 미완료」 가 「완료」, 「10명」 이 「1」 을
 * 담은 것으로 잘못 보아 다른 뜻의 설명까지 꺼 버린다(WP-2841 리뷰).
 */
export function nameRepeatsText(name: string, text: string): boolean {
  if (!text) return false
  let from = 0
  for (;;) {
    const at = name.indexOf(text, from)
    if (at < 0) return false
    const before = at === 0 ? '' : name[at - 1]
    const after = name[at + text.length] ?? ''
    if (!WORD_CHAR.test(before) && !TRAILING_WORD_CHAR.test(after)) return true
    from = at + 1
  }
}
