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
 * ASCII 밖 글자는 서버가 따로 안내하므로(WP-779) 여기서는 막지 않고 넘긴다.
 */
const EMAIL_FORMAT =
  /^(?=.{3,255}$)(?=[^@]{1,64}@)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/

/** 이메일 칸 판정 — 빈 값(선택 입력)·ASCII 밖 글자가 섞인 값은 통과, 나머지는 서버와 같은 형식만. */
export function isValidContactEmail(value: string): boolean {
  return value === '' || /\P{ASCII}/u.test(value) || EMAIL_FORMAT.test(value)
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
 * 값은 새 규칙에 맞지 않아, 전화·메모만 고쳐도 이메일을 바꿔야 저장되던 것을 막는다. 그대로인 이메일은 PATCH 에서도 빼므로
 * ({@link toUpdateContactBody}) 서버 판정에도 걸리지 않는다. 길이 상한은 저장된 값도 넘지 않으므로 그대로 둔다.
 */
export function buildExternalContactSchema(storedEmail?: string | null) {
  return z.object({
    name: z.string().trim().min(1, '이름을 입력하세요').max(120, '120자 이내'),
    email: z
      .string()
      .trim()
      .max(255, '255자 이내')
      .refine(
        (value) => (value !== '' && isUnchangedEmail(value, storedEmail)) || isValidContactEmail(value),
        '유효한 이메일을 입력하세요',
      ),
    phone: z.string().trim().max(40, '40자 이내'),
    organization: z.string().trim().max(120, '120자 이내'),
    title: z.string().trim().max(100, '100자 이내'),
    notes: z.string().trim().max(CONTACT_NOTES_MAX, `메모는 ${CONTACT_NOTES_MAX}자 이하여야 합니다`),
    visibility: z.enum(['SHARED', 'PERSONAL']),
  })
}

/** 만들기 폼 스키마 — 저장된 이메일이 없어 모든 이메일을 형식 판정한다. */
export const externalContactSchema = buildExternalContactSchema()

export type ExternalContactFormData = z.infer<typeof externalContactSchema>

/**
 * 수정 폼 값을 PATCH 바디로 바꾼다 — 이메일이 저장된 값 그대로면 뺀다(서버는 생략한 필드를 현재 값으로 둔다, #839).
 * 그대로 보내면 서버의 새 형식 규칙(WP-2837)이 옛 규칙으로 저장된 이메일을 400 으로 거절해 다른 칸을 고칠 수 없다.
 */
export function toUpdateContactBody(
  data: ExternalContactFormData,
  storedEmail: string | null | undefined,
): UpdateExternalContactRequest {
  if (!isUnchangedEmail(data.email, storedEmail)) return data
  const body: UpdateExternalContactRequest = { ...data }
  delete body.email
  return body
}
