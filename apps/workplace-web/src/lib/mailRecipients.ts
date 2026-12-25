// 메일 상세 수신자 표시(WP-400) — 저장된 받는사람·참조 문자열을 사람 단위로 나누고, 상세의 한 줄 요약을 만든다.

/** 수신자 한 명 — 표시 이름이 없으면 name 은 null. name 은 저장된 원문이라 인코딩돼 있을 수 있다(보일 때는 recipientDisplayName). */
export interface MailRecipient {
  name: string | null
  address: string
}

/**
 * 주소 목록 글자에서 사람 사이 구분자(쉼표·세미콜론) 위치들. 따옴표·꺾쇠 안의 구분자는 건너뛴다 — 이름에 쉼표가 든 수신자가 둘로 갈라지지
 * 않게. 끝까지 닫히지 않은 따옴표·꺾쇠(`Kim <kim@x.com, lee@y.com` 처럼 > 를 빠뜨림)는 감싼 것으로 보지 않는다 — 그 뒤 구분자를 놓치면
 * 여러 주소가 한 수신인으로 묶여 잘못 보내진다(WP-945).
 */
export function addressSeparatorIndexes(raw: string, honorQuote = true, honorAngle = true): number[] {
  const out: number[] = []
  let inQuote = false
  let inAngle = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (ch === '"' && honorQuote) inQuote = !inQuote
    else if (ch === '<' && honorAngle && !inQuote) inAngle = true
    else if (ch === '>' && honorAngle && !inQuote) inAngle = false
    else if ((ch === ',' || ch === ';') && !inQuote && !inAngle) out.push(i)
  }
  if (inQuote) return addressSeparatorIndexes(raw, false, honorAngle)
  if (inAngle) return addressSeparatorIndexes(raw, honorQuote, false)
  return out
}

/** RFC 2047 조각 하나 `=?문자셋?B|Q?내용?=` (문자셋 뒤 `*언어` 는 버린다)와, 잇닿은 조각들(사이 공백은 버린다). */
const ENCODED_WORD = /=\?([^?*\s]+)(?:\*[^?\s]*)?\?([bq])\?([^?\s]*)\?=/gi
const ENCODED_RUN = new RegExp(`${ENCODED_WORD.source}(?:\\s*${ENCODED_WORD.source})*`, 'gi')

/** 브라우저(TextDecoder)가 모르는 문자셋 이름 → 아는 이름. 웹 표준의 euc-kr 은 CP949 확장까지 푼다. */
const CHARSET_ALIAS: Record<string, string> = { cp949: 'euc-kr', ms949: 'euc-kr', 'x-windows-949': 'euc-kr' }

/** 인코딩된 조각의 내용 → 바이트. B 는 base64, Q 는 `_`=공백·`=XX`=16진. */
function encodedWordBytes(encoding: string, text: string): number[] {
  const raw =
    encoding.toUpperCase() === 'B'
      ? atob(text)
      : text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
  return Array.from(raw, (ch) => ch.charCodeAt(0))
}

/**
 * 같은 문자셋 조각들을 푼다 — 바이트를 합쳐 풀고(글자나 문자 모드가 두 조각에 걸친 메일이 있다), 안 되면 조각마다 풀어 잇는다.
 * ISO-2022-JP 는 조각마다 문자 모드를 켜고 끄면 합친 바이트가 오류가 된다. 조각부터 풀지 않는 까닭: 모드가 걸친 조각은 오류 없이 영문자로 잘못 풀린다.
 */
function decodeParts(charset: string, parts: number[][]): string {
  const decode = (bytes: number[]) => new TextDecoder(charset, { fatal: true }).decode(new Uint8Array(bytes))
  try {
    return decode(parts.flat())
  } catch {
    return parts.map(decode).join('')
  }
}

/**
 * 표시 이름의 RFC 2047 인코딩(`=?UTF-8?B?…?=`)을 푼다 — IMAP 메일은 헤더 원문을 저장해, 풀지 않으면 한글 이름이 깨진 글자로 보인다(WP-3537).
 * 잇닿은 같은 문자셋 조각은 함께 푼다(decodeParts). 풀지 못하면(모르는 문자셋·잘린 바이트) 원문을 둔다.
 */
function decodeEncodedName(name: string): string {
  return name.replace(ENCODED_RUN, (run) => {
    try {
      const groups: { charset: string; parts: number[][] }[] = []
      for (const [, rawCharset, encoding, text] of run.matchAll(ENCODED_WORD)) {
        const lower = rawCharset.toLowerCase()
        const charset = CHARSET_ALIAS[lower] ?? lower
        const bytes = encodedWordBytes(encoding, text)
        const prev = groups.at(-1)
        if (prev && prev.charset === charset) prev.parts.push(bytes)
        else groups.push({ charset, parts: [bytes] })
      }
      return groups.map((g) => decodeParts(g.charset, g.parts)).join('')
    } catch {
      return run
    }
  })
}

/** 사람 한 명 표기(`이름 <주소>`·`"성, 이름" <주소>`·주소) → 수신자. 빈 글자면 null. */
function parseOne(token: string): MailRecipient | null {
  // 긴 헤더는 이름 중간에서도 줄이 접혀 저장된다 — 공백 하나로 펴야 `이름 <주소>` 로 읽힌다.
  const t = token.replace(/[\r\n]+[ \t]*/g, ' ').trim()
  if (!t) return null
  const m = t.match(/^(.*?)\s*<([^>]+)>\s*$/)
  if (!m) return { name: null, address: t }
  const name = m[1].trim().replace(/^"(.*)"$/, '$1').trim()
  return { name: name || null, address: m[2].trim() }
}

/** 주소 없는 그룹 표기 — `undisclosed-recipients:;` 처럼 세미콜론으로 닫히고 콜론 뒤가 빈 것(RFC 5322). 이름은 따옴표로 감쌀 수 있다. */
const EMPTY_GROUP = /^(?:"[^"]*"|[^<>@"]*)\s*:\s*;$/

/**
 * `이름 <a@b>, "성, 이름" <c@d>, e@f` 형태의 주소 목록을 사람 단위로 나눈다(구분 규칙은 addressSeparatorIndexes).
 * 주소 없는 그룹 표기는 받는 사람이 아니라 뺀다.
 */
export function parseAddressList(raw: string | null | undefined): MailRecipient[] {
  if (!raw) return []
  const out: MailRecipient[] = []
  let start = 0
  for (const cut of [...addressSeparatorIndexes(raw), raw.length]) {
    const r = EMPTY_GROUP.test(raw.slice(start, cut + 1).trim()) ? null : parseOne(raw.slice(start, cut))
    if (r) out.push(r)
    start = cut + 1
  }
  return out
}

/**
 * 보이는 이름 — 인코딩된 이름을 푼다(풀어서 비면 null). 화면이 쓴다(인용 머리는 decodeAddressHeader). 작성창·발송의 받는 주소는 풀지 않고
 * 저장된 표기를 그대로 넘긴다(WP-3537) — 서버는 ASCII 뿐인 이름을 손대지 않아 인코딩된 이름이 그대로 나가고 받는 쪽에서 풀린다.
 */
export function recipientDisplayName(r: MailRecipient): string | null {
  return (r.name && decodeEncodedName(r.name).trim()) || null
}

/** 요약에 쓰는 짧은 이름 — 표시 이름, 없으면 주소의 @ 앞(로컬파트). */
export function recipientShortName(r: MailRecipient): string {
  return recipientDisplayName(r) ?? r.address.split('@')[0]
}

/** `이름 <주소>` 또는 주소만 — 받은 이름을 그대로 쓴다(풀지 않는다). 저장된 원문을 화면에 보일 때는 recipientDisplayFull. */
export function recipientFullLabel(r: MailRecipient): string {
  return r.name ? `${r.name} <${r.address}>` : r.address
}

/** 화면에 보이는 전체 표기 — 푼 이름과 주소. */
export function recipientDisplayFull(r: MailRecipient): string {
  return recipientFullLabel({ ...r, name: recipientDisplayName(r) })
}

/**
 * 작성창·발송에 쓰는 주소 표기 — 표시 이름에 주소 문법 글자(쉼표·세미콜론·따옴표·꺾쇠·괄호·콜론 등)가 있으면 따옴표로 감싼다(`"김, 철수" <kim@x>`).
 * 그래야 작성창 입력으로 다시 나눠도(parseAddressList) 한 사람으로 남고, 서버의 주소 검사도 통과한다.
 * 이름 안의 따옴표·역슬래시는 뺀다(나누기가 이스케이프를 모른다).
 */
export function recipientAddressLabel(r: MailRecipient): string {
  return r.name ? `${quoteName(r.name)} <${r.address}>` : r.address
}

/** 주소 문법 글자가 든 이름만 따옴표로 감싼다. */
function quoteName(name: string): string {
  return /[,;<>"():\\@[\]]/.test(name) ? `"${unquotable(name)}"` : name
}

/** 따옴표 안에 그대로 둘 수 없는 따옴표·역슬래시를 뺀다. */
function unquotable(name: string): string {
  return name.replace(/["\\]/g, '')
}

/**
 * 저장된 받는 사람·참조 원문에서 인코딩된 이름만 제자리에서 푼다 — 답장·전달 인용 머리용(WP-3580). 사람 단위로 나눠 다시 잇지 않는 까닭:
 * 그룹 표기·이스케이프된 따옴표처럼 parseAddressList 가 다 살리지 못하는 원문도 그대로 남아야 한다.
 * 푼 이름에 쉼표 등이 있으면 따옴표로 감싸 한 사람으로 읽히게 한다(이미 따옴표 안이면 감싸지 않는다).
 */
export function decodeAddressHeader(raw: string): string {
  return raw.replace(HEADER_PART, (part) => {
    if (part.startsWith('\\')) return part
    return part.startsWith('"') ? decodeRuns(part, unquotable) : decodeRuns(part, quoteName)
  })
}

/**
 * 주소 헤더에서 따로 읽을 토막 — 이스케이프된 따옴표·역슬래시, 따옴표로 감싼 이름, 인코딩된 이름. 앞에서부터 한 번만 훑어 받는 사람이 수천 명이어도
 * 느려지지 않는다. 다음 따옴표가 구분자 바로 뒤에서 새 이름을 열면(`"Lee <lee@x>, "Park"`) 앞의 것은 닫히지 않은 따옴표다 — 뒷사람의 이름까지
 * 감싼 것으로 보지 않는다. 구분자 뒤라도 주소나 다음 구분자가 이어지면 닫는 따옴표다(`"Kim, " <kim@x>`).
 */
const CLOSING_QUOTE = String.raw`(?:"(?=\s*(?:[<,;:]|$))|(?<![,;:]\s*)")`
const HEADER_PART = new RegExp(String.raw`\\["\\]|"(?:\\[^]|[^"\\])*${CLOSING_QUOTE}|${ENCODED_RUN.source}`, 'gi')

/** 글자 속 인코딩된 이름을 풀고, 푼 이름만 `wrap` 으로 다듬는다(풀지 못한 것은 원문 그대로). */
function decodeRuns(text: string, wrap: (name: string) => string): string {
  return text.replace(ENCODED_RUN, (run) => {
    const name = decodeEncodedName(run)
    return name === run ? run : wrap(name)
  })
}

/**
 * 작성창 받는사람·참조·숨은참조 입력 → 발송 주소 목록. 쉼표·세미콜론으로 나누되 따옴표·꺾쇠 안의 구분자는 지킨다
 * — 전체답장으로 채운 `"김, 철수" <kim@x>` 가 둘로 갈라져 잘못된 주소로 보내지지 않게.
 */
export function parseRecipientInput(raw: string): string[] {
  return parseAddressList(raw).map(recipientAddressLabel)
}

/**
 * 메일 상세(데스크톱·모바일)의 수신자 한 줄 요약 — 「받는사람 홍길동 외 2명 · 참조 7명 · 숨은참조 1명」.
 * 받는사람은 첫 사람 이름을 보여 주고, 참조·숨은참조는 인원수만 센다. 아무도 없으면 빈 문자열.
 */
export function summarizeRecipients(to: MailRecipient[], cc: MailRecipient[], bcc: MailRecipient[]): string {
  const parts: string[] = []
  if (to.length > 0) {
    const first = recipientShortName(to[0])
    parts.push(to.length === 1 ? `받는사람 ${first}` : `받는사람 ${first} 외 ${to.length - 1}명`)
  }
  if (cc.length > 0) parts.push(`참조 ${cc.length}명`)
  if (bcc.length > 0) parts.push(`숨은참조 ${bcc.length}명`)
  return parts.join(' · ')
}

/**
 * 전체답장 참조 목록 — 원본의 받는사람·참조에서 나(exclude)와 보낸 사람을 빼고, 같은 주소는 한 번만 남긴다(대소문자 무시).
 * 표기는 작성창 입력과 같은 규칙(recipientAddressLabel)이라 이름에 쉼표가 있어도 한 사람으로 남는다.
 */
export function replyAllCc(toRaw: string | null, ccRaw: string | null, ...exclude: (string | null | undefined)[]): string[] {
  const seen = new Set(exclude.filter((a): a is string => !!a).map((a) => a.toLowerCase()))
  const out: string[] = []
  for (const r of [...parseAddressList(toRaw), ...parseAddressList(ccRaw)]) {
    const key = r.address.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(recipientAddressLabel(r))
  }
  return out
}
