/**
 * HTML 태그 안 인라인 이벤트 속성(on…=) 스캐너(WP-3510). 정규식은 `/`·따옴표 값 바로 뒤에 붙인 속성, 따옴표 값 안의 `>` 뒤 속성을 놓치는데,
 * 놓친 문서는 점검 없이 스크립트가 켜진 채 열린다. 그래서 브라우저 토크나이저가 태그 안에서 하는 일을 상태로 옮긴다.
 * 제목·주석 속 가짜 태그가 진짜 태그를 가리지 못하게 모든 `<`+영문자를 태그 시작으로 보고, 가능한 상태의 집합을 비트로 들고 함께 따라간다.
 * 글자마다 상태 수(13)만큼만 일하므로 수 MB 입력에서도 선형이다. 서버 HtmlScriptRules 와 같은 규칙이다.
 */

const NAME = 1 // 태그 이름
const BEFORE = 1 << 1 // 속성 이름 앞
const O = 1 << 2 // 속성 이름 o
const ON = 1 << 3 // 속성 이름 on
const ONX = 1 << 4 // 속성 이름 on+영문자
const ATTR = 1 << 5 // 다른 속성 이름
const AFTER_ONX = 1 << 6 // on+영문자 이름 뒤 공백
const AFTER = 1 << 7 // 다른 속성 이름 뒤 공백
const VALUE = 1 << 8 // 값 앞
const DQ = 1 << 9 // 큰따옴표 값
const SQ = 1 << 10 // 작은따옴표 값
const UNQ = 1 << 11 // 따옴표 없는 값
const TAG_OPEN = 1 << 12 // `<` 바로 뒤 — 영문자가 와야 태그다

/** 태그 끝 — 이 갈래는 사라진다. */
const END = 0
/** 이벤트 속성 발견. */
const FOUND = -1

const LT = 60
const GT = 62
const SLASH = 47
const EQUALS = 61
const DOUBLE_QUOTE = 34
const SINGLE_QUOTE = 39
const LOWER_O = 111
const LOWER_N = 110

/** 속성을 나누는 공백 — 탭·LF·FF·CR·스페이스 다섯뿐(`\v`·NBSP 아님). */
export function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 12 || c === 13
}

/** ASCII 영문자 — 대소문자는 ASCII 만 접는다. */
function isLetter(c: number): boolean {
  const lower = c | 32
  return lower >= 97 && lower <= 122
}

/** 상태 하나를 글자 하나만큼 옮긴다 — 새 상태 비트, END 또는 FOUND. */
function step(state: number, c: number): number {
  if (state === TAG_OPEN) return isLetter(c) ? NAME : END
  // 따옴표 값은 닫는 따옴표만 본다.
  if (state === DQ) return c === DOUBLE_QUOTE ? BEFORE : DQ
  if (state === SQ) return c === SINGLE_QUOTE ? BEFORE : SQ
  if (c === GT) return END
  if (state === UNQ) return isSpace(c) ? BEFORE : UNQ
  if (state === VALUE) {
    if (isSpace(c)) return VALUE
    if (c === DOUBLE_QUOTE) return DQ
    return c === SINGLE_QUOTE ? SQ : UNQ
  }
  if (c === SLASH) return BEFORE
  if (isSpace(c)) {
    if (state === NAME || state === BEFORE) return BEFORE
    return state === ONX || state === AFTER_ONX ? AFTER_ONX : AFTER
  }
  if (state === NAME) return NAME
  // 여기부터는 속성 이름을 읽거나 기다리는 상태다.
  if (c === EQUALS) {
    if (state === ONX || state === AFTER_ONX) return FOUND
    return state === BEFORE ? ATTR : VALUE
  }
  if (state === BEFORE || state === AFTER || state === AFTER_ONX) return (c | 32) === LOWER_O ? O : ATTR
  if (state === O) return (c | 32) === LOWER_N ? ON : ATTR
  if (state === ON || state === ONX) return isLetter(c) ? ONX : ATTR
  return ATTR
}

/** 상태 집합 전체를 글자 하나만큼 옮긴다 — 한 갈래라도 발견하면 FOUND. */
function stepAll(states: number, c: number): number {
  let next = 0
  for (let rest = states; rest !== 0; rest &= rest - 1) {
    const moved = step(rest & -rest, c)
    if (moved === FOUND) return FOUND
    next |= moved
  }
  return next
}

/** 태그 안에 on…= 속성이 있으면 참. 태그 시작이 여럿이면 모두 함께 따라간다. */
export function hasEventAttr(html: string): boolean {
  let states = 0
  for (let i = 0; i < html.length; i++) {
    // 따라갈 갈래가 없으면 다음 `<` 로 바로 건너뛴다.
    if (states === 0) {
      i = html.indexOf('<', i)
      if (i < 0) return false
    }
    const c = html.charCodeAt(i)
    states = stepAll(states, c)
    if (states === FOUND) return true
    // 있던 갈래는 그대로 두고 새 태그 시작을 더한다.
    if (c === LT) states |= TAG_OPEN
  }
  return false
}
