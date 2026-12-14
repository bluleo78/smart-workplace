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
/**
 * 글 바로 뒤에 붙어도 낱말 경계로 보는 꼬리 — 높임 「님」 다음에 뜻을 바꾸지 않는 조사(자리·때·딸림·보냄: 에·에서·에게·한테·께·으로·로·부터·까지·의)
 * 하나와 보조사(은·는·도·만) 하나까지, 그 뒤가 끝이거나 낱말 밖 글자일 때만(「…에 읽음」·「…님에게는」).
 * 아무 한글이나 꼬리로 보면 「상태: 완료되지 않음」 이 「완료」 를 담은 것으로 잘못 보아 설명을 끈다(WP-2841 리뷰 후속).
 * 이·가·은·는·을·를·와·과·도·만 이 바로 붙는 것은 뒤에 뜻을 바꾸는 말(「완료가 아님」)이 올 수 있어 경계로 보지 않는다 — 그때는 설명을 남긴다(겹쳐 읽는 쪽이 정보를 잃는 쪽보다 낫다).
 */
const TRAILING_PARTICLE = /^님?(?:(?:에서|에게|한테|께서|께|으로|부터|까지|에|의|로)(?:은|는|도|만)?)?(?![\p{L}\p{N}])/u

/**
 * 이름(name)이 글(text)을 낱말 단위로 되풀이하는지 — 이름에 글이 들어 있고, 그 앞이 처음·낱말 밖 글자이며
 * 그 뒤가 끝·낱말 밖 글자·알려진 조사(뒤가 다시 경계)일 때. 그냥 포함(includes)이면 「상태: 미완료」 가 「완료」, 「10명」 이 「1」 을
 * 담은 것으로 잘못 보아 다른 뜻의 설명까지 꺼 버린다(WP-2841 리뷰).
 */
export function nameRepeatsText(name: string, text: string): boolean {
  if (!text) return false
  let from = 0
  for (;;) {
    const at = name.indexOf(text, from)
    if (at < 0) return false
    const before = at === 0 ? '' : name[at - 1]
    const rest = name.slice(at + text.length)
    // 뒤 경계: 끝·낱말 밖 글자, 또는 알려진 조사 하나 뒤 경계.
    const afterOk = rest === '' || !WORD_CHAR.test(rest[0]) || TRAILING_PARTICLE.test(rest)
    if (!WORD_CHAR.test(before) && afterOk) return true
    from = at + 1
  }
}
