// 외부 연락처 폼 검증. optional 필드는 빈 문자열 허용(백엔드가 null 정규화).
import { z } from 'zod'

import type { UpdateExternalContactRequest } from '@/types/contact'

/** 외부 연락처 메모 상한 — 서버 ExternalContactRequest.notes @Size 와 같다(WP-546). */
export const CONTACT_NOTES_MAX = 2000

/**
 * 외부 연락처 이메일 형식 — 서버 AccountIdentifierRules.EMAIL_FORMAT 과 같은 규칙(WP-2832·WP-2837).
 * 로컬 파트는 64자 이내, 점으로 이은 비어 있지 않은 덩어리(연속 점·앞뒤 점 거절)이며 덩어리는
 * 영문·숫자와 RFC 5322 atext 기호만 쓴다. 겹침 없는 구조라 점이 많은 긴 입력도 역추적이 폭주하지 않는다.
 * 도메인은 점으로 이은 영문·숫자·하이픈 라벨(각 63자 이내)이고 최상위 라벨은 영문으로 시작해야 한다. 폼이 더 느슨하면
 * 서버가 400 으로 거절해 칸 옆 안내 대신 오류 응답을 보게 되므로 같은 판정을 미리 한다.
 * 이 식 자체는 빈 값·255자 초과·보이는 ASCII 밖 글자를 거절한다 — 그런 값은 isValidContactEmail 이 이 식 전에 넘겨 길이·ASCII 문구가 맡는다
 * (서버 ExternalContactEmailValidator 도 길이 → ASCII → 형식 순서, WP-779·WP-2865·WP-2869).
 */
const EMAIL_FORMAT =
  /^(?=.{3,255}$)(?=[^@]{1,64}@)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/

/**
 * 외부 연락처 이메일 상한 글자 수(WP-2869) — 서버 ExternalContactEmailValidator 의 상한과 같고, 둘 다 UTF-16 단위(length)로 센다.
 * 이 길이를 넘는 값은 형식·ASCII 판정이 건너뛰고 길이 문구 하나만 낸다 — 서버도 길이 → ASCII → 형식 순서로 처음 어긋난 문구 하나만 낸다.
 */
export const CONTACT_EMAIL_MAX = 255

/**
 * 이메일 칸에서 "보이는 ASCII(\x21-\x7E)" 밖의 글자 — 공백·탭·줄바꿈·제어 문자·DEL·ASCII 밖 글자(키릴 문자·너비 0 글자 등)(WP-2865).
 * 서버 ExternalContactEmailValidator 가 형식보다 먼저 보는 ASCII 판정(AccountIdentifierRules.ASCII_ONLY)과 경계가 같아,
 * 이런 글자가 하나라도 있으면 형식 판정은 건너뛰고 ASCII 문구 하나로만 안내한다(WP-2865·WP-2869).
 * trim 뒤에도 남는 안쪽 공백까지 잡는다.
 */
const NON_PRINTABLE = /[^\x21-\x7E]/

/**
 * 보이는 ASCII 밖 글자가 섞였을 때 안내 문구 — 서버 AccountIdentifierRules.EMAIL_ASCII_ONLY_MESSAGE 와 글자까지 같다(WP-2865).
 * 형식 문구 대신 이 문구를 보여야 해서 형식 판정은 이 경우 통과시키고, 별도 refine 이 낸다.
 */
export const CONTACT_EMAIL_ASCII_MESSAGE =
  '이메일은 영문·숫자·기호로만 쓸 수 있습니다(보이지 않는 글자나 다른 문자 체계의 글자는 쓸 수 없습니다)'

/**
 * 이메일 칸 판정 — 빈 값(선택 입력)과 보이는 ASCII 밖 글자가 섞인 값은 형식 판정을 통과시키고
 * (그 경우의 안내는 ASCII 문구가 맡는다), 나머지는 서버와 같은 형식만 본다(WP-2865).
 */
export function isValidContactEmail(value: string): boolean {
  // WP-2869: 255자를 넘는 값은 길이 문구(max)가 맡으므로 형식 판정은 통과시킨다(한 값에 안내 하나만).
  return value === '' || value.length > CONTACT_EMAIL_MAX || NON_PRINTABLE.test(value) || EMAIL_FORMAT.test(value)
}

/**
 * 다듬은 폼 이메일이 저장된 이메일 그대로인가 — 스키마 판정 건너뛰기와 PATCH 에서 빼기가 같은 기준을 쓰게 한 곳에 둔다.
 * 폼 값은 zod trim 뒤라 저장된 값도 다듬어 비교한다(옛 데이터에 앞뒤 공백이 남아 있어도 「그대로」).
 */
function isUnchangedEmail(value: string, storedEmail: string | null | undefined): boolean {
  return value === (storedEmail ?? '').trim()
}

/**
 * 외부 연락처 폼 스키마를 만든다. storedEmail 은 수정 때 이미 저장된 이메일이다(만들기는 생략).
 * 이메일이 저장된 값 그대로면 형식 판정을 건너뛴다(WP-2837 리뷰 후속) — 규칙을 좁히기 전에 저장된 따옴표 로컬 파트(`"a"@x.com`) 같은
 * 값은 새 규칙에 맞지 않아, 전화·메모만 고쳐도 이메일을 바꿔야 저장되던 것을 막는다. 그대로인 이메일은 PATCH 에서도 빠지므로
 * ({@link toUpdateContactBody}) 서버 판정에도 걸리지 않는다. 이메일 길이 상한은 저장된 값도 넘지 않으므로 그대로 둔다.
 * storedNotes 는 수정 때 이미 저장된 메모다(WP-3660). 상한이 생기기 전에 저장된 2,000자 넘는 메모를 고치지 않았으면 길이를
 * 보지 않아, 다른 칸만 고쳐도 메모를 줄여야 저장되던 것을 막는다. 그대로인 메모는 PATCH 에서도 빠진다.
 */
export function buildExternalContactSchema(storedEmail?: string | null, storedNotes?: string | null) {
  return z.object({
    name: z.string().trim().min(1, '이름을 입력하세요').max(120, '120자 이내'),
    email: z
      .string()
      .trim()
      .max(CONTACT_EMAIL_MAX, `${CONTACT_EMAIL_MAX}자 이내`)
      // WP-2865: 보이는 ASCII 밖 글자는 형식 문구 전에 ASCII 문구로 거절해 한 값에 안내가 하나만 나게 한다.
      // 저장된 값 그대로인 이메일은 형식 판정처럼 건너뛴다(WP-2837 리뷰 후속 — PATCH 에서 빠지므로 서버도 다시 보지 않는다).
      // WP-2869: 255자를 넘는 값은 길이 문구가 맡으므로 이 판정도 건너뛴다.
      .refine(
        (value) =>
          (value !== '' && isUnchangedEmail(value, storedEmail)) ||
          value.length > CONTACT_EMAIL_MAX ||
          !NON_PRINTABLE.test(value),
        CONTACT_EMAIL_ASCII_MESSAGE,
      )
      .refine(
        (value) => (value !== '' && isUnchangedEmail(value, storedEmail)) || isValidContactEmail(value),
        '유효한 이메일을 입력하세요',
      ),
    phone: z.string().trim().max(40, '40자 이내'),
    organization: z.string().trim().max(120, '120자 이내'),
    title: z.string().trim().max(100, '100자 이내'),
    // WP-3660: 고쳤는지는 다듬기 전 칸의 값으로 가려야 해서(앞뒤 빈 줄만 지운 것도 고친 것) refine 을 trim 앞에 두고 길이는 다듬어 잰다.
    notes: z
      .string()
      .refine(
        (value) =>
          value.trim().length <= CONTACT_NOTES_MAX ||
          (storedNotes != null && isUnchangedText('notes', value, storedNotes)),
        `메모는 ${CONTACT_NOTES_MAX}자 이하여야 합니다`,
      )
      .trim(),
    visibility: z.enum(['SHARED', 'PERSONAL']),
  })
}

/** 만들기 폼 스키마 — 저장된 이메일이 없어 모든 이메일을 형식 판정한다. */
export const externalContactSchema = buildExternalContactSchema()

export type ExternalContactFormData = z.infer<typeof externalContactSchema>

/**
 * 두 칸 값이 같은가 — 줄바꿈 표기(CRLF·CR → LF)와 앞뒤 공백 차이는 같은 값으로 본다(WP-3637).
 * 브라우저 칸은 blur 때 값을 다듬어 돌려줘(textarea 는 줄바꿈, type=email 은 앞뒤 공백), 글자 그대로 견주면 지나가기만 한 칸이 고친 칸이 된다.
 */
export function isSameFieldValue(a: string, b: string): boolean {
  return normalizeNewlines(a).trim() === normalizeNewlines(b).trim()
}

/** 줄바꿈을 모두 지운다. */
function removeNewlines(value: string): string {
  return value.replace(/[\r\n]/g, '')
}

/** 줄바꿈 표기(CRLF·CR)를 LF 로 맞춘다. */
function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, '\n')
}

/**
 * 글자 칸을 고치지 않았는가 — PATCH 에서 빼기와 메모 길이 판정 건너뛰기가 같은 기준을 쓰게 한 곳에 둔다(WP-3660).
 * typed 는 다듬기 전 칸의 값이다. 다듬지 않고 가린다 — {@link isSameFieldValue} 처럼 다듬어 견주면 앞뒤 빈 줄만 지운 수정이
 * 빠지는데도 성공 알림이 뜬다. 다만 다듬은 값이 저장값과 같으면(공백만 덧붙인 칸) 그대로로 본다 — 보내면 옛 값이 나간다.
 */
function isUnchangedText(
  key: 'name' | 'phone' | 'organization' | 'title' | 'notes',
  typed: string,
  stored: string,
): boolean {
  // 한 줄 칸은 브라우저가 줄바꿈을 지워 돌려주므로 빼고 견준다. 메모만 줄바꿈 표기를 맞춘다.
  const normalize = key === 'notes' ? normalizeNewlines : removeNewlines
  const base = normalize(stored)
  return normalize(typed) === base || normalize(typed.trim()) === base
}

/**
 * 수정 폼 값을 PATCH 바디로 바꾼다 — base(창에 마지막으로 채운 값)와 다른 칸만 담는다(WP-3637, 서버는 생략한 필드를 현재 값으로 둔다, #839).
 * 손대지 않은 칸을 보내면 그사이 다른 곳에서 고친 값을 옛 값으로 덮는다. data 는 다듬은 제출 값, typed 는 다듬기 전 칸의 값이다.
 * 글자 칸을 고쳤는지는 {@link isUnchangedText} 가 가린다.
 * 이메일이 그대로면 빠지므로, 옛 규칙으로 저장된 이메일을 서버의 새 형식 규칙(WP-2837)이 400 으로 거절하지도 않는다.
 */
export function toUpdateContactBody(
  data: ExternalContactFormData,
  base: ExternalContactFormData,
  typed: ExternalContactFormData,
): UpdateExternalContactRequest {
  const body: UpdateExternalContactRequest = {}
  if (!isUnchangedEmail(data.email, base.email)) body.email = data.email
  for (const key of ['name', 'phone', 'organization', 'title', 'notes'] as const) {
    if (!isUnchangedText(key, typed[key], base[key])) body[key] = data[key]
  }
  if (data.visibility !== base.visibility) body.visibility = data.visibility
  return body
}
