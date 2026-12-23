// 「주소 그대로인 링크」 판정(WP-3174) — 글자를 따로 붙인 링크는 쓴 사람의 말이라 칩으로 바꾸지 않는다.
import { type AppHosts, parseAppLink } from './appLinks'
import { CALENDAR_LINK_RULES, type LinkRules, splitLinks, type TextSegment } from './textLinks'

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
const CJK_OPENERS = new Set(Object.values(CJK_BRACKETS))

/** 한글 값 뒤에서 다시 끊는 자리 — 여는 괄호(1글자) 또는 새 주소. */
const AFTER_VALUE_CUT = new RegExp(`[${[...OPENERS].map((c) => `\\${c}`).join('')}]|https?://`, 'gi')

/** 이 자리의 주소가 앞 주소의 값인지 — 구분 기호 바로 뒤(「?next=https://…」). */
function isEmbeddedUrl(text: string, at: number): boolean {
  return at > 0 && QUERY_JOINERS.includes(text[at - 1])
}

/** 바깥 주소로 시작하는 글에서 이어 붙인 앱 주소가 시작하는 자리 — 없으면 끝. */
export function nextAppLinkStart(text: string, appHosts: AppHosts): number {
  for (const { index } of text.matchAll(/https?:\/\//gi)) {
    if (index > 0 && !isEmbeddedUrl(text, index) && parseAppLink(cutBareUrl(text.slice(index)), appHosts)) return index
  }
  return text.length
}

/** 주소에 붙여 쓴 글일 수 있는 글자(한글·낫표류)가 있는지. */
export function hasSuffixMark(text: string): boolean {
  return HANGUL.test(text) || Object.entries(CJK_BRACKETS).some(([close, open]) => text.includes(close) || text.includes(open))
}

/**
 * 주소로 시작하는 붙여 쓴 글에서 주소 부분만 — 뒤에 띄어 쓰지 않고 붙인 조사·괄호·낫표를 뗀다(「…/1에서」·「…/1(확인)」).
 * 1) 짝 없는 닫는 괄호와, 경로와 `?`·`#` 바로 뒤의 여는 낫표 앞에서 끊는다. 2) 한글 앞에서 끊는다 — 다만 쿼리(`이름=` 뒤)·조각에서
 * 구분 기호 바로 뒤의 한글(「?q=한글」·「#회의」)은 주소의 일부이고, 그때는 그 뒤의 여는 괄호·새 주소 앞에서 끊는다.
 * 3) 끝에 남은 문장부호·여는 괄호를 뗀다.
 */
export function cutBareUrl(text: string): string {
  const query = text.search(/[?#]/)
  let end = text.length
  const open: Record<string, number> = {}
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (CJK_OPENERS.has(ch) && (query < 0 || i <= query + 1)) {
      end = i
      break
    }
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
  if (hangul >= 0) end = isUrlValue(text, hangul) ? cutAfterValue(text, hangul, end) : hangul
  while (end > 0 && (OPENERS.has(text[end - 1]) || CALENDAR_LINK_RULES.trailing.includes(text[end - 1]))) end -= 1
  return text.slice(0, end)
}

/** 이 자리의 한글이 쿼리·조각의 값인지 — 쿼리는 지금 매개변수에 `=` 가 있어야 한다(「?확인해주세요」는 붙여 쓴 말). */
function isUrlValue(text: string, at: number): boolean {
  if (!QUERY_JOINERS.includes(text[at - 1])) return false
  const before = text.slice(0, at)
  if (before.includes('#')) return true
  const query = before.indexOf('?')
  if (query < 0) return false
  return before.slice(Math.max(query, before.lastIndexOf('&'))).includes('=')
}

/** 한글 값 뒤에서 주소가 끝나는 자리 — 여는 괄호나, 구분 기호 없이 이어 붙인 새 주소 앞. 둘 다 없으면 limit. */
function cutAfterValue(text: string, from: number, limit: number): number {
  for (const match of text.slice(0, limit).matchAll(AFTER_VALUE_CUT)) {
    if (match.index > from && (match[0].length === 1 || !isEmbeddedUrl(text, match.index))) return match.index
  }
  return limit
}

/**
 * 평문 나누기에 앱 링크의 끊기 규칙을 더한다(칩을 켠 곳만) — 규칙의 정규식은 한글에서 끊어 「?q=한글」을 잃고 낫표는 주소로 삼으므로,
 * 앱 링크는 공백·꺾쇠·따옴표까지 다시 읽어 cutBareUrl 로 정한다. 나머지 글은 규칙대로 나눈다.
 */
export function splitAppLinks(text: string, rules: LinkRules, appHosts: AppHosts): TextSegment[] {
  const out: TextSegment[] = []
  let last = 0
  // 토큰째가 아니라 주소 시작마다 본다 — 띄어 쓰지 않고 이어 붙인 둘째 주소도 판정한다.
  for (const match of text.matchAll(/https?:\/\//gi)) {
    const start = match.index
    if (start < last || isEmbeddedUrl(text, start)) continue
    const raw = /^[^\s<>"']*/.exec(text.slice(start))![0]
    // `<주소>` 는 꺾쇠가 경계를 정한다 — 자르지 않고 꺾쇠만 뺀다(splitLinks 와 같게).
    const wrapped = rules.unwrapAngle && text[start - 1] === '<' && text[start + raw.length] === '>'
    const url = wrapped ? raw : cutBareUrl(raw)
    if (!parseAppLink(url, appHosts)) continue
    out.push(...splitLinks(text.slice(last, wrapped ? start - 1 : start), rules), { type: 'link', text: url, href: url })
    last = start + url.length + (wrapped ? 1 : 0)
  }
  out.push(...splitLinks(text.slice(last), rules))
  return out
}
