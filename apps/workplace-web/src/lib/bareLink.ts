// 「주소 그대로인 링크」 판정(WP-3174) — 글자를 따로 붙인 링크는 쓴 사람의 말이라 칩으로 바꾸지 않는다.
import { CALENDAR_LINK_RULES } from './textLinks'

/** 비교용 모양 — 퍼센트 인코딩을 풀고(잘못된 % 는 원문 그대로) 끝 빗금 하나를 뗀다. */
function normalize(value: string): string {
  let decoded = value
  try {
    decoded = decodeURI(value)
  } catch {
    // 잘못된 % 표기는 풀 수 없다 — 원문으로 비교한다.
  }
  return decoded.replace(/\/$/, '')
}

/** 링크의 글자가 주소 그대로인지. */
export function isBareLink(href: string, text: string): boolean {
  return normalize(href) === normalize(text)
}

/** 주소 뒤에 붙여 쓰는 낫표류 — 닫는 것 → 여는 것. */
const CJK_BRACKETS: Record<string, string> = {
  '」': '「', '』': '『', '】': '【', '〉': '〈', '》': '《', '）': '（', '”': '“', '’': '‘',
}
/** 닫는 괄호 → 여는 괄호. */
const BRACKETS: Record<string, string> = { ...CALENDAR_LINK_RULES.brackets, ...CJK_BRACKETS }
const OPENERS = new Set(Object.values(BRACKETS))
/** 쿼리·조각에서 이 글자 바로 뒤의 한글은 값의 일부다. */
const QUERY_JOINERS = '=#?&/-_+%'
const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힯]/

/** 주소에 붙여 쓴 글일 수 있는 글자(한글·낫표류)가 있는지. */
export function hasSuffixMark(text: string): boolean {
  return HANGUL.test(text) || Object.entries(CJK_BRACKETS).some(([close, open]) => text.includes(close) || text.includes(open))
}

/**
 * 주소로 시작하는 붙여 쓴 글에서 주소 부분만 — 뒤에 띄어 쓰지 않고 붙인 조사·괄호·낫표를 뗀다(「…/1에서」·「…/1(확인)」).
 * 1) 짝 없는 닫는 괄호 앞에서 끊는다. 2) 한글 앞에서 끊는다 — 다만 쿼리·조각에서 구분 기호 바로 뒤의 한글(「?q=한글」·「#회의」)은 주소의 일부다.
 * 3) 끝에 남은 문장부호·여는 괄호를 뗀다.
 */
export function cutBareUrl(text: string): string {
  let end = text.length
  const open: Record<string, number> = {}
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (OPENERS.has(ch)) open[ch] = (open[ch] ?? 0) + 1
    else if (BRACKETS[ch]) {
      if (!open[BRACKETS[ch]]) {
        end = i
        break
      }
      open[BRACKETS[ch]] -= 1
    }
  }
  const hangul = text.slice(0, end).search(HANGUL)
  const query = text.search(/[?#]/)
  const isValue = query >= 0 && hangul > query && QUERY_JOINERS.includes(text[hangul - 1])
  if (hangul >= 0 && !isValue) end = hangul
  while (end > 0 && (OPENERS.has(text[end - 1]) || CALENDAR_LINK_RULES.trailing.includes(text[end - 1]))) end -= 1
  return text.slice(0, end)
}
