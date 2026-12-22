import { type ClassValue,clsx } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

/**
 * 클래스 병합기 — tailwind-merge 기본 설정은 `break-words` 를 word-break 묶음(break-keep 등)에 넣어 `break-words break-keep` 에서
 * `break-words` 를 지운다. Tailwind 4 의 `break-words` 는 overflow-wrap 이라 wrap-* 묶음으로 옮긴다 — 지워지면 띄어쓰기 없는 긴 제목이 넘쳤다(WP-1073).
 */
const twMerge = extendTailwindMerge({
  override: { classGroups: { break: [{ break: ["normal", "all", "keep"] }] } },
  extend: { classGroups: { wrap: ["break-words"] } },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** 글자를 HTML 안에 그대로 보이게 특수 문자(& < > ")를 풀어 쓴다 — 메일 인용(mailQuote)·붙인 글자(htmlTextEditSource)가 함께 쓴다. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 마지막 음절 받침 유무에 따라 "을"/"를" 반환 */
export function eulReul(word: string) {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code % 28 > 0 ? '을' : '를';
}

/** 마지막 음절 받침 유무에 따라 "이"/"가" 반환 */
export function iGa(word: string) {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code % 28 > 0 ? '이' : '가';
}

/**
 * 사용자가 정한 이름·검색어 뒤 조사 — 한글 음절로 끝나면 받침에 따라 withJong/noJong 중 하나, 아니면(영문·숫자 등)
 * 받침을 알 수 없어 「이(가)」처럼 둘 다 적는다(WP-647·679).
 */
function nameParticle(name: string, withJong: string, noJong: string, unknown: string) {
  const code = name.charCodeAt(name.length - 1);
  if (code < 0xac00 || code > 0xd7a3) return unknown;
  return (code - 0xac00) % 28 > 0 ? withJong : noJong;
}

/** 이름 뒤 주격 조사 — 이/가, 한글이 아니면 「이(가)」. */
export function subjectParticle(name: string) {
  return nameParticle(name, '이', '가', '이(가)');
}

/** 이름 뒤 목적격 조사 — 을/를, 한글이 아니면 「을(를)」. */
export function objectParticle(name: string) {
  return nameParticle(name, '을', '를', '을(를)');
}

/** 이름 뒤 주제 조사 — 은/는, 한글이 아니면 「은(는)」. */
export function topicParticle(name: string) {
  return nameParticle(name, '은', '는', '은(는)');
}

/** 이름·검색어 뒤 접속 조사 — 과/와, 한글이 아니면 「와(과)」. */
export function andParticle(name: string) {
  return nameParticle(name, '과', '와', '와(과)');
}

/**
 * 이름·제목 뒤 방향 조사 — 받침 없음·ㄹ받침은 「로」, 그 밖의 받침은 「으로」, 한글이 아니면 「(으)로」(WP-862).
 * 고정 문구용 euroRo 와 달리 사용자가 정한 이름은 영문·숫자로 끝날 수 있어 받침을 모르면 둘 다 적는다.
 */
export function directionParticle(name: string) {
  const code = name.charCodeAt(name.length - 1);
  if (code < 0xac00 || code > 0xd7a3) return '(으)로';
  const jong = (code - 0xac00) % 28;
  return jong === 0 || jong === 8 ? '로' : '으로';
}

/** 마지막 음절 받침 유무에 따라 "은"/"는" 반환 */
export function eunNeun(word: string) {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return code >= 0 && code % 28 > 0 ? '은' : '는';
}

/** 마지막 음절 받침에 따라 "으로"/"로" 반환 — 받침 없음·ㄹ받침은 "로"(예: 목록으로, 체크리스트로, 파일로) */
export function euroRo(word: string) {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  const jong = code >= 0 ? code % 28 : 0;
  return jong === 0 || jong === 8 ? '로' : '으로';
}

/** 숫자 끝자리를 한국어로 읽을 때의 받침 — 'none'(받침 없음: 이·사·오·구), 'rieul'(ㄹ받침: 일·칠·팔), 'other'(영·삼·육). */
function digitJong(n: number): 'none' | 'rieul' | 'other' {
  const d = Math.abs(n) % 10;
  if ([0, 3, 6].includes(d)) return 'other';
  return [1, 7, 8].includes(d) ? 'rieul' : 'none';
}

/** 숫자 뒤 방향 조사 — 받침 없음·ㄹ받침(1·7·8)은 「로」, 그 밖의 받침(0·3·6)은 「으로」. 숫자를 붙여 돌려준다(예: 3 → 3으로). */
export function withRo(n: number): string {
  return digitJong(n) === 'other' ? `${n}으로` : `${n}로`;
}

/** 숫자 뒤 목적격 조사 — 받침 있음(0·1·3·6·7·8)이면 「을」, 받침 없는 2·4·5·9 는 「를」. 숫자를 붙여 돌려준다(예: 3 → 3을). */
export function withEul(n: number): string {
  return digitJong(n) === 'none' ? `${n}를` : `${n}을`;
}

/** 이름 앞의 법인 표기 — (주)·(유)·(재)·(사) 괄호형과 ㈜·㈲ 합자. 이니셜 계산에서만 건너뛴다. */
const LEGAL_ENTITY_PREFIX = /^(?:\([주유재사]\)|[㈜㈲])\s*/u

/**
 * 이름의 첫 글자 — 아바타 이니셜(공백만이거나 비었으면 가운뎃점). 사용자·워크스페이스 아바타가 공유.
 * 조직명은 "(주)아이에이…"처럼 법인 표기·기호로 시작하는 경우가 많아 '(' 가 이니셜이 되던 문제(WP-198)로
 * 앞의 법인 표기를 건너뛰고 첫 문자·숫자를 쓴다. 문자·숫자가 아예 없으면 원래 첫 글자.
 */
export function initialOf(name?: string | null): string {
  const trimmed = name?.trim() ?? ''
  const letter = trimmed.replace(LEGAL_ENTITY_PREFIX, '').match(/[\p{L}\p{N}]/u)?.[0]
  return letter ?? (trimmed.charAt(0) || '·')
}

/**
 * 사용자 표시 이름 — 이름 → 아이디 → '사용자' 순의 대체값(모바일 계정 UI·노트 멘션 피커 공용).
 * 공백뿐인 이름은 없는 것으로 본다 — 서버 MentionResponse.displayName 과 같은 규칙(WP-1897).
 */
export function displayNameOf(user?: { name?: string | null; username?: string | null } | null): string {
  return (user?.name?.trim() ? user.name : '') || user?.username || '사용자'
}

/**
 * 사용자 아이디 표시 — 일반 아이디(jay)는 「@jay」, 이메일형 아이디(admin@host)는 이미 @ 가 있으니 그대로 둔다.
 * @ 가 이미 들어 있으면(이메일형·@ 접두) 그대로 — 「@admin@host」 이중 @ 를 막는 공용 규칙(WP-1880). 빈 아이디는 빈 문자열.
 */
export function usernameHandle(username: string): string {
  if (!username) return ''
  if (username.includes('@')) return username
  return `@${username}`
}

/** 두 사용자 아이디가 같은지 — 서버(ProjectMembers)가 역할 구성원 username 을 대소문자 구분 없이 맞추므로 화면도 같은 규칙으로 비교한다. */
export function sameUsername(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}
