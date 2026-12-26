/**
 * HTML 파일 바이트 → 글자(WP-3734). 파일이 밝힌 인코딩으로 읽고, 읽을 수 없으면 null.
 * 왜: 늘 UTF-8 로 읽으면 EUC-KR 등의 한글이 대체 문자(U+FFFD)로 저장돼 되돌릴 수 없다.
 */
import { CHARSET_ALIAS } from './charsetAlias'
import { countReplacement, decodeTextBuffer } from './previewContent'

/** 선언을 찾는 범위(파일 앞 64KB). */
const HEAD_LENGTH = 64 * 1024

/**
 * 주석 | 글자만 담는 요소(script·style·title·textarea) | `<meta …`·`<?xml …` 의 속성 부분.
 * 왜: 앞의 둘을 통째로 잡아 그 안의 「<meta charset=…>」 글자를 선언으로 보지 않는다. 닫히지 않으면 끝까지 — 64KB 밖에서 닫혀도 안쪽은 선언이 아니다.
 * 속성 부분은 따옴표를 짝지어 읽는다 — 설명 글에 든 `>` 에서 태그를 끊지 않게. 닫히지 않은 따옴표를 만나면 멈춘다.
 * 길이에 상한을 두는 까닭: 닫히지 않은 `<meta` 가 많은 파일에서 태그마다 끝까지 훑어 화면이 멈추지 않게.
 */
const TAG_PATTERN = /<!--(?:-?>|[\s\S]*?(?:-->|$))|<(script|style|title|textarea)\b[\s\S]*?(?:<\/\1|$)|<(meta|\?xml)(?=[\s/])((?:"[^"]{0,4096}"|'[^']{0,4096}'|[^"'<>]){0,1024})/gi

/** 속성 하나 — 이름과 값(따옴표 있음·없음). */
const ATTRIBUTE_PATTERN = /([^\s"'/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g

/** 선언된 인코딩 이름과 글자 안 자리. */
interface CharsetDeclaration {
  label: string
  start: number
}

/** 속성 목록에서 인코딩 이름을 찾는다 — `<meta charset>`, http-equiv=Content-Type 의 content, `<?xml encoding>`. 자리는 속성 글자 기준이다. */
function charsetInAttributes(source: string, isXml: boolean): CharsetDeclaration | null {
  const attributes = new Map<string, CharsetDeclaration>()
  for (const match of source.matchAll(ATTRIBUTE_PATTERN)) {
    const name = match[1].toLowerCase()
    const value = match[2] ?? match[3] ?? match[4]
    // 같은 속성이 겹치면 브라우저처럼 첫 번째만 쓴다. 값은 늘 일치의 끝(닫는 따옴표 앞)에 있다.
    if (!attributes.has(name)) attributes.set(name, { label: value, start: match.index + match[0].lastIndexOf(value) })
  }
  const direct = attributes.get(isXml ? 'encoding' : 'charset')
  const content = attributes.get('http-equiv')?.label.trim().toLowerCase() === 'content-type' ? attributes.get('content') : undefined
  const holder = direct ?? (isXml ? undefined : content)
  const label = holder && (direct ? /^\s*([\w.:-]+)/ : /charset\s*=\s*["']?\s*([\w.:-]+)/i).exec(holder.label)
  return label ? { label: label[1], start: holder.start + label.index + label[0].length - label[1].length } : null
}

/** 앞 64KB 의 인코딩 선언을 나온 순서대로 모은다. `<?xml` 은 맨 앞에 있을 때만 선언이다. */
function findDeclarations(text: string): CharsetDeclaration[] {
  const found: CharsetDeclaration[] = []
  for (const match of text.slice(0, HEAD_LENGTH).matchAll(TAG_PATTERN)) {
    const [all, , tag, attributes] = match
    if (!tag) continue
    const isXml = tag.startsWith('?')
    if (isXml && match.index !== 0) continue
    const declaration = charsetInAttributes(attributes, isXml)
    if (!declaration) continue
    const start = match.index + all.length - attributes.length + declaration.start
    // 이름이 64KB·길이 상한에서 잘렸으면(바로 뒤에 이름 글자가 이어지면) 쓰지 않는다 — `utf` 만 바꿔 `utf-8-8` 이 되지 않게.
    if (/[\w.:-]/.test(text.charAt(start + declaration.label.length))) continue
    found.push({ label: declaration.label, start })
  }
  return found
}

/** 선언 이름의 디코더. 모르는 이름이면 null. */
function decoderFor(label: string): TextDecoder | null {
  try {
    return new TextDecoder(CHARSET_ALIAS[label.toLowerCase()] ?? label)
  } catch {
    return null
  }
}

/** 앞 두 바이트의 BOM(또는 BOM 없는 UTF-16 의 `<`)이 알려주는 UTF-16 인코딩. */
function sniffUtf16(b: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0x3c && b[1] === 0x00)) return 'utf-16le'
  if ((b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0x00 && b[1] === 0x3c)) return 'utf-16be'
  return null
}

/** UTF-8 로 읽은 글자와, 그것이 확실한지. */
interface Utf8Reading {
  text: string
  sure: boolean
}

/**
 * UTF-8 로 읽어 거의 깨지지 않으면 그 결과, 아니면 null.
 * 제대로 읽힌 글자가 깨진 글자의 20배를 넘으면 확실하다 — 다른 인코딩의 바이트가 우연히 UTF-8 글자로 이어지는 일은 드물다.
 * 짧은 글(한 글자만 손상돼 U+FFFD 가 한 곳에 하나나 둘, 제대로 읽힌 글자 셋 이상)은 확실하지 않다 — EUC-KR 「이야기를」 도 그렇게 읽힌다.
 */
function readAsUtf8(buffer: ArrayBuffer): Utf8Reading | null {
  const text = new TextDecoder('utf-8').decode(buffer)
  // 원래 적혀 있던 U+FFFD 를 깨진 것으로 세지 않게, 올바른 UTF-8 은 먼저 가른다.
  if (isStrictUtf8(buffer)) return { text, sure: true }
  const bad = countReplacement(text)
  const good = countNonAscii(text) - bad
  if (good >= bad * 20) return { text, sure: true }
  return /^[^\uFFFD]*\uFFFD{1,2}[^\uFFFD]*$/.test(text) && good >= 3 ? { text, sure: false } : null
}

/** 잘못된 바이트가 하나도 없는 UTF-8 인가. */
function isStrictUtf8(buffer: ArrayBuffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return true
  } catch {
    return false
  }
}

/** ASCII 밖 글자 수(U+FFFD 포함). */
function countNonAscii(text: string): number {
  let count = 0
  for (const ch of text) if (ch.charCodeAt(0) > 0x7f) count++
  return count
}

/** 읽을 만한가 — 대체 문자가 하나뿐이거나 ASCII 밖 글자의 5% 이하. 문서에 어쩌다 섞인 잘못된 바이트는 허용한다. */
function isReadable(text: string): boolean {
  return countReplacement(text) <= Math.max(1, countNonAscii(text) / 20)
}

/**
 * 옛 선언 이름을 utf-8 로 바꾼다(이미 UTF-8 선언이면 그대로).
 * 왜: 소스를 그대로 보관했다가 UTF-8 파일로 내려주므로, 옛 선언이 남으면 받은 파일이 브라우저에서 깨진다.
 */
function withUtf8Declaration(text: string): string {
  // XHTML 은 `<?xml encoding>` 과 meta 둘 다 적으므로 모두 바꾼다. 선언마다 전체를 다시 잇지 않게 조각을 모아 한 번에 잇는다.
  const pieces: string[] = []
  let end = 0
  for (const { label, start } of findDeclarations(text)) {
    if (decoderFor(label)?.encoding === 'utf-8') continue
    pieces.push(text.slice(end, start), 'utf-8')
    end = start + label.length
  }
  return pieces.join('') + text.slice(end)
}

/**
 * 서유럽 1바이트 글자로 보이는가 — ASCII 밖 바이트가 대개 홀로 있다(`don’t`·`café`).
 * 왜: EUC-KR 로 읽으면 홀로 있는 바이트가 뒤 ASCII 글자까지 묶어 `don뭪` 처럼 멀쩡해 보이는 엉뚱한 한글이 된다.
 * 한글(EUC-KR·UTF-8)은 두 바이트 이상이 이어진다.
 */
function looksSingleByte(buffer: ArrayBuffer): boolean {
  const b = new Uint8Array(buffer)
  let high = 0
  let alone = 0
  for (let i = 0; i < b.length; i++) {
    if (b[i] < 0x80) continue
    high++
    if (!(b[i - 1] >= 0x80) && !(b[i + 1] >= 0x80)) alone++
  }
  return alone * 2 > high
}

/**
 * 두 바이트 이상을 묶어 읽는 인코딩(웹 표준 이름). 맞지 않는 바이트는 깨져 보여 선언이 맞는지 가릴 수 있다.
 * 나머지(1바이트 인코딩)는 무엇이든 거의 깨짐 없이 읽혀 선언만으로는 맞는지 알 수 없다.
 */
const MULTIBYTE = new Set(['euc-kr', 'shift_jis', 'euc-jp', 'iso-2022-jp', 'gbk', 'gb18030', 'big5'])

/**
 * 한글 파일에 틀리게 붙어 있곤 하는 서유럽·중부 유럽 선언(편집기 기본값). iso-8859-1 은 웹 표준에서 windows-1252 다.
 * 왜 이것만: 키릴·태국·아랍 문자는 짧으면 EUC-KR 한글처럼 이어져, 바르게 선언한 파일이 엉뚱한 한글이 된다.
 */
const WESTERN = new Set(['windows-1252', 'windows-1250', 'iso-8859-2', 'iso-8859-15'])

/** ASCII 영문자인가. */
const isAsciiLetter = (byte: number | undefined) => byte !== undefined && /[a-z]/i.test(String.fromCharCode(byte))

/**
 * EUC-KR 한글이 분명한가 — ASCII 밖 바이트를 둘씩 묶었을 때 자주 쓰는 한글(B0~C8 + A1~FE)이 나머지의 두 배를 넘는다.
 * 왜: 서유럽으로 틀리게 선언한 한글 파일을 살리되, 서유럽 파일을 엉뚱한 한글로 바꾸지 않는다.
 * 기호(A1~AF 줄)·한자(CA~FD 줄)와 같은 바이트의 반복(»»·°°)은 어느 쪽에나 나와 세지 않는다.
 * 영문자에 붙은 짧은 이음(`główna`·`INFORMAÇÃO`)도 유럽어 낱말이라 한글로 세지 않는다.
 */
function looksKorean(buffer: ArrayBuffer): boolean {
  const b = new Uint8Array(buffer)
  let hangul = 0
  let other = 0
  for (let start = 0; start < b.length; start++) {
    if (b[start] < 0x80) continue
    let end = start
    while (b[end] >= 0x80) end++
    const inWord = end - start < 4 && (isAsciiLetter(b[start - 1]) || isAsciiLetter(b[end]))
    for (let i = start; i < end; i++) {
      const paired = b[i] >= 0xa1 && b[i + 1] >= 0xa1
      if (!paired) other++
      else if (!inWord && b[i] >= 0xb0 && b[i] <= 0xc8 && b[i] !== b[i + 1]) hangul++
      if (paired) i++
    }
    start = end
  }
  return hangul > other * 2
}

/** UTF-8 BOM 을 뗀 바이트. 왜: BOM 만 붙고 내용은 EUC-KR 인 파일을 다시 읽을 때 BOM 이 글자 짝을 밀지 않게. */
function withoutUtf8Bom(buffer: ArrayBuffer): ArrayBuffer {
  const b = new Uint8Array(buffer)
  return b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? buffer.slice(3) : buffer
}

/** HTML 파일 바이트를 글자로 읽는다. 선언은 utf-8 로 맞춘다. 읽을 수 없으면 null. */
export function decodeHtmlBytes(source: ArrayBuffer): string | null {
  const text = decodeText(source)
  return text === null ? null : withUtf8Declaration(text)
}

/** 순서: UTF-16 → 확실한 UTF-8 → 선언 → 서유럽 1바이트 → UTF-8·EUC-KR 중 덜 깨진 쪽 → 실패(null). */
function decodeText(source: ArrayBuffer): string | null {
  const utf16 = sniffUtf16(new Uint8Array(source))
  if (utf16) {
    // TextDecoder 가 BOM 은 알아서 뗀다.
    const text = new TextDecoder(utf16).decode(source)
    return isReadable(text) ? text : null
  }
  const buffer = withoutUtf8Bom(source)

  // 선언은 ASCII 호환 1바이트 디코더로 찾는다. 경계에 걸린 이름을 알아보게 조금 더 읽는다.
  const head = new TextDecoder('windows-1252').decode(buffer.slice(0, HEAD_LENGTH + 64))
  const label = findDeclarations(head)[0]?.label
  const declared = label ? decoderFor(label) : null

  // 선언보다 UTF-8 판정이 먼저다 — UTF-8 로 다시 저장하고 선언만 옛것으로 남은 파일을 깨지 않는다.
  // 예외: iso-2022-jp 는 바이트가 모두 ASCII 라 늘 올바른 UTF-8 로 보인다.
  const utf8 = readAsUtf8(buffer)
  // 짧아서 확실하지 않아도 선언까지 utf-8 이면 그대로 믿는다.
  if (utf8 && (utf8.sure ? declared?.encoding !== 'iso-2022-jp' : declared?.encoding === 'utf-8')) return utf8.text

  // utf-8·utf-16 선언은 위에서 이미 아니라고 가렸다(UTF-16 이면 선언이 ASCII 로 보일 수 없다).
  if (declared && !declared.encoding.startsWith('utf-')) {
    const korean = WESTERN.has(declared.encoding) && looksKorean(buffer) ? new TextDecoder('euc-kr').decode(buffer) : null
    const text = declared.decode(buffer)
    // 깨짐 없이 읽히면 짧은 UTF-8 일 가능성보다 먼저다. 1바이트 인코딩은 늘 깨짐 없이 읽혀 근거가 되지 못한다.
    if (korean !== null && !countReplacement(korean)) return korean
    if (MULTIBYTE.has(declared.encoding) && !countReplacement(text)) return text
    if (utf8) return utf8.text
    if (korean !== null && isReadable(korean)) return korean
    if (isReadable(text)) return text
  }

  const fallback = looksSingleByte(buffer) ? new TextDecoder('windows-1252').decode(buffer) : decodeTextBuffer(buffer)
  return isReadable(fallback) ? fallback : null
}
