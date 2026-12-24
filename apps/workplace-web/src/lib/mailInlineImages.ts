// 메일 본문 인라인 이미지(cid:) 해석 순수 함수.
// HTML 메일은 본문의 <img src="cid:xxx"> 로 MIME 파트(첨부)를 참조한다. 본문은 sandbox iframe(srcDoc)으로
// 렌더되고 첨부 다운로드 API 는 Bearer 인증이 필요하므로, 브라우저가 cid: 를 직접 불러올 수 없다.
// → 참조를 첨부와 매칭해 바이너리를 받아 data URI 로 치환한 HTML 을 렌더한다(WP-65).
import type { EmailAttachmentMeta } from '../types/mailMessage'

// src 속성의 cid: 참조(따옴표 "…" / '…' / 없음) — 캡처 2·3·4 중 하나에 cid 값이 들어간다.
// (?<![\w-]) 로 data-src 같은 다른 속성을 제외하고, 따옴표 없는 값은 self-closing `/` 를 포함하지 않는다.
const CID_SRC_RE = /((?<![\w-])src\s*=\s*)(?:"cid:([^"]*)"|'cid:([^']*)'|cid:([^\s>/]+))/gi

// 인라인 치환 대상 상한 — 파일명 매칭은 임의 첨부와 맞을 수 있어 이미지·크기로 한정(base64 로 메모리 1.33배)
const MAX_INLINE_BYTES = 5 * 1024 * 1024

// 발송 가능한 Content-ID — 백엔드 MailComposeService.CONTENT_ID 와 동일(출력 가능 ASCII, 공백·꺾쇠·따옴표 제외, 250자)
const SENDABLE_CONTENT_ID = /^[\x21\x23-\x3B\x3D\x3F-\x7E]{1,250}$/

/** cid 값 디코딩 — 꺾쇠 제거·URL 디코딩(대소문자 보존). 발송 Content-ID 는 이 값을 그대로 쓴다(WP-69). */
export function decodeCid(raw: string): string {
  const v = raw.trim().replace(/^<|>$/g, '')
  try {
    return decodeURIComponent(v)
  } catch {
    // 잘못된 % 시퀀스는 원문 유지
    return v
  }
}

/** cid 비교용 정규화 — decodeCid + 소문자화. 헤더(`<a@b>`)와 본문 참조(`a%40b`) 표기 차이를 흡수한다. */
export function normalizeCid(raw: string): string {
  return decodeCid(raw).toLowerCase()
}

/** 본문 HTML 에서 참조하는 cid 집합(정규화 값). */
export function extractCidRefs(html: string): Set<string> {
  const refs = new Set<string>()
  for (const m of html.matchAll(CID_SRC_RE)) {
    const raw = m[2] ?? m[3] ?? m[4]
    if (raw) refs.add(normalizeCid(raw))
  }
  return refs
}

// 첨부 이름에서 "_" 로 바뀌는 글자(경로 구분자·제어 문자·줄 구분자·양방향 제어 문자) — 서버 SafeFileNames.FORBIDDEN_CLASS 와 같다
const FORBIDDEN_NAME_CHARS = /[/\\\p{Cc}\u2028\u2029\u202A-\u202E\u2066-\u2069]/gu

// 서버 SafeFileNames 의 이름 길이 상한·살리는 확장자 최대 길이(점 포함)와 같다
const MAX_NAME_LENGTH = 255
const MAX_EXTENSION_LENGTH = 16

/**
 * 이름을 상한에 맞춰 줄인다 — 서버 SafeFileNames.fitLength 와 같은 규칙(확장자를 살리고 앞 이름을 줄임, 문자 수는 코드포인트).
 * API 의 첨부 이름은 이렇게 줄어 오므로 cid 도 똑같이 줄여야 맞는다(WP-3474).
 */
function fitNameLength(name: string): string {
  // 코드포인트 수는 UTF-16 길이를 넘지 않는다 — 대부분의 이름은 여기서 끝난다
  if (name.length <= MAX_NAME_LENGTH) return name
  const chars = [...name]
  if (chars.length <= MAX_NAME_LENGTH) return name
  const dot = chars.lastIndexOf('.')
  const ext = dot > 0 && chars.length - dot <= MAX_EXTENSION_LENGTH ? chars.slice(dot) : []
  return [...chars.slice(0, MAX_NAME_LENGTH - ext.length), ...ext].join('')
}

// Java strip 이 지우는 앞뒤 공백 — JS trim 과 달리 NBSP·U+2007·U+202F·U+FEFF 는 남긴다(줄이는 자리가 서버와 어긋나지 않게)
const EDGE_SPACES = /^[^\S\u00A0\u2007\u202F\uFEFF]+|[^\S\u00A0\u2007\u202F\uFEFF]+$/g

/**
 * cid 를 첨부 이름과 견줄 값으로(WP-3474) — API 의 첨부 이름은 서버가 정리해 주는데 본문의 cid 는 원본이라, 같은 규칙
 * (NFC → 금지 문자 "_" → 앞뒤 공백 제거 → 255자로 줄이기, 서버 SafeFileNames.sanitize)을 적용하고 소문자화한다.
 */
function cidNameKey(value: string): string {
  const cleaned = value.normalize('NFC').replace(FORBIDDEN_NAME_CHARS, '_').replace(EDGE_SPACES, '')
  return fitNameLength(cleaned).toLowerCase()
}

/**
 * 본문의 cid 들(정규화 값, 본문에 나온 순서)에 대응하는 첨부 찾기 — 맞는 첨부가 없는 cid 는 결과에 없다.
 * 1) MIME Content-ID 일치(IMAP 경로는 저장됨)
 * 2) 파일명 일치 — Graph 경로는 contentId 를 저장하지 않지만 발신 클라이언트가 cid 를 파일명으로 쓰는 경우가 많다
 *    (예: 하나비로 `7dc8….png`, Outlook `image001.png@01D….` → `@` 앞부분이 파일명)
 *    파일명 비교에서만 cid 를 정리한다(cidNameKey, WP-3474)
 *    정리하면 이름이 같아지는 첨부(`img/1.png`·`img_1.png`)가 여럿이면 다른 cid 가 이미 가져간 것을 건너뛴다 — 같은 그림이
 *    두 번 보이거나 답장에 틀린 그림이 실리지 않게. 다만 `image001.png@01D…` 와 `image001.png` 는 같은 그림의 두 표기로 보아
 *    한 첨부를 함께 가리키고(WP-1522), 남은 첨부가 없어도 앞의 것을 함께 가리킨다.
 *    그래서 cid 를 하나씩이 아니라 한 메일의 것을 모두 모아 맞춘다.
 * 이미지(image/*)이면서 MAX_INLINE_BYTES 이하인 첨부만 대상으로 한다. 서버 MailInlineImages.match 와 같은 규칙이다.
 */
export function matchCidAttachments(
  cids: Iterable<string>,
  attachments: EmailAttachmentMeta[],
): Map<string, EmailAttachmentMeta> {
  const inlinable = attachments.filter(
    (a) => a.contentType?.toLowerCase().startsWith('image/') && a.sizeBytes <= MAX_INLINE_BYTES,
  )
  const out = new Map<string, EmailAttachmentMeta>()
  if (inlinable.length === 0) return out
  const unique = [...new Set(cids)]
  // 다른 cid 가 이미 가져간 첨부 — Content-ID 일치는 확실하므로 본문 순서와 상관없이 먼저 가져간다
  const taken = new Set<EmailAttachmentMeta>()
  const take = (cid: string, att: EmailAttachmentMeta | undefined) => {
    if (!att) return
    out.set(cid, att)
    taken.add(att)
  }
  for (const cid of unique) {
    take(
      cid,
      inlinable.find((a) => a.contentId && normalizeCid(a.contentId) === cid),
    )
  }
  for (const cid of unique) {
    if (out.has(cid)) continue
    const local = cid.split('@')[0]
    const cidKey = cidNameKey(cid)
    const localKey = cidNameKey(local)
    // 첨부 이름은 이미 정리돼 온다. 정리하면 빈 값은 어떤 cid 와도 맞지 않는다
    const matches = inlinable.filter((a) => {
      const name = a.filename?.toLowerCase()
      return !!name && (name === cidKey || name === localKey)
    })
    // 같은 그림의 다른 표기 — 「@…」 가 붙은 cid 는 붙지 않은 cid 와, 붙지 않은 cid 는 붙은 첫 cid 와 짝이다
    const twin = cid === local ? unique.find((c) => out.has(c) && c.split('@')[0] === local) : local
    const shared = twin === undefined ? undefined : out.get(twin)
    take(cid, matches.find((a) => a === shared) ?? matches.find((a) => !taken.has(a)) ?? matches[0])
  }
  return out
}

/** cid 참조를 치환 맵(정규화 cid → URL)의 값으로 교체. 맵에 없는 참조는 그대로 둔다. */
export function replaceCidRefs(html: string, urls: Map<string, string>): string {
  return html.replace(CID_SRC_RE, (whole, prefix: string, dq?: string, sq?: string, bare?: string) => {
    const url = urls.get(normalizeCid(dq ?? sq ?? bare ?? ''))
    return url ? `${prefix}"${url}"` : whole
  })
}

/**
 * 본문의 cid 참조 중 첨부와 매칭된 것(정규화 cid → 첨부). 본문 렌더 치환(useInlineMailHtml)과 첨부 목록 숨김(WP-70)이 같은 매칭을
 * 공유한다.
 */
export function resolveCidTargets(
  html: string,
  attachments: EmailAttachmentMeta[],
): { cid: string; att: EmailAttachmentMeta }[] {
  const cids = extractCidRefs(html)
  const matched = matchCidAttachments(cids, attachments)
  // 본문에 나온 순서대로 돌려준다
  return [...cids].flatMap((cid) => {
    const att = matched.get(cid)
    return att ? [{ cid, att }] : []
  })
}

/** 답장·전달 인용문의 인라인 이미지 — 발송 시 서버가 원본 첨부를 같은 Content-ID 로 다시 붙인다(WP-69). */
export interface QuoteInlineImage {
  /** 발송 파트 Content-ID — 본문 cid: 값을 디코딩(대소문자 보존)한 값. 그대로 보낼 수 없는 값이면 새로 붙인 값 */
  contentId: string
  /** 원본 첨부 — 발송 요청 attachmentId 는 attachment.id, 미리보기 치환에도 사용 */
  attachment: EmailAttachmentMeta
}

/**
 * 인용문 DOM(root — 원문 html 을 읽은 것)의 cid 이미지를 정리한다(DOM 을 직접 수정).
 * - 첨부와 매칭되면 재첨부 대상으로 수집 — 첨부(id)마다 1회(WP-1522). 다른 cid 가 이미 모은 첨부를
 *   가리키면(예: `image001.png@01D…` 와 `image001.png` 가 같은 파일명 첨부로 매칭) 그 <img> 를 첫 참조의 원래 src 로 바꾼다 —
 *   같은 원본 이미지를 두 번 보내 용량을 두 배로 쓰지 않고, 그림은 그대로 보이게. 디코딩한 값이 아니라 원래 src 문자열을 쓰는 것은
 *   `%25` 같은 인코딩이 decodeCid 를 다시 거쳐도 같은 Content-ID 로 풀리게 하려는 것
 * - cid 가 그대로는 발송할 수 없는 값(250자 넘는 이름·한글 등, SENDABLE_CONTENT_ID)이면 Content-ID 와 src 를 새 값으로 함께
 *   바꾼다 — 화면에 보이던 그림이 답장에서 말없이 빠지지 않게(WP-3474)
 * - 매칭되지 않으면 <img> 를 제거 — 그대로 보내면 수신자에게 깨진 이미지로 보인다(보낸편지함 메일에 답장 등)
 */
export function collectQuoteInlineImages(
  root: Element,
  html: string,
  attachments: EmailAttachmentMeta[],
): QuoteInlineImage[] {
  const out = new Map<number, QuoteInlineImage>()
  // 첨부 id → 첫 참조의 원래 src(인코딩 그대로) — 뒤 참조를 이 값으로 바꾼다
  const firstSrc = new Map<number, string>()
  const refs = [...root.querySelectorAll('img')].flatMap((img) => {
    const src = (img.getAttribute('src') ?? '').trim()
    return /^cid:/i.test(src) ? [{ img, src, cid: normalizeCid(src.slice(4)) }] : []
  })
  // 화면(resolveCidTargets)과 같은 cid 목록으로 맞춘다 — 주석 등 <img> 가 아닌 참조가 있어도 화면에 보인 그림이 실리게.
  // 문자열에서는 못 읽고 DOM 에만 있는 값(`&amp;` 가 풀린 cid 등)은 그 뒤에 더한다
  const matched = matchCidAttachments([...extractCidRefs(html), ...refs.map((r) => r.cid)], attachments)
  refs.forEach(({ img, src, cid }) => {
    const contentId = decodeCid(src.slice(4))
    const att = matched.get(cid)
    if (!att) {
      img.remove()
      return
    }
    const first = out.get(att.id)
    if (!first && SENDABLE_CONTENT_ID.test(contentId)) {
      out.set(att.id, { contentId, attachment: att })
      firstSrc.set(att.id, src)
    } else if (!first) {
      // 첨부 id 로 만든다 — 다른 메일의 그림과 겹치지 않게(붙여 넣은 그림의 pastedContentId 와 같은 모양)
      const replaced = `quote-${att.id}@genia-works`
      out.set(att.id, { contentId: replaced, attachment: att })
      firstSrc.set(att.id, `cid:${replaced}`)
      img.setAttribute('src', `cid:${replaced}`)
    } else if (first.contentId !== contentId) {
      // 같은 첨부의 다른 cid — 첫 참조로 통일(발송 파트는 하나만 붙는다)
      img.setAttribute('src', firstSrc.get(att.id) ?? src)
    }
  })
  return [...out.values()]
}
