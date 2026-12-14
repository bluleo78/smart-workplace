// 외부 연락처 폼 검증. optional 필드는 빈 문자열 허용(백엔드가 null 정규화).
import { z } from 'zod'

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

export const externalContactSchema = z.object({
  name: z.string().trim().min(1, '이름을 입력하세요').max(120, '120자 이내'),
  email: z
    .string()
    .trim()
    .max(255, '255자 이내')
    .refine(isValidContactEmail, '유효한 이메일을 입력하세요'),
  phone: z.string().trim().max(40, '40자 이내'),
  organization: z.string().trim().max(120, '120자 이내'),
  title: z.string().trim().max(100, '100자 이내'),
  notes: z.string().trim().max(CONTACT_NOTES_MAX, `메모는 ${CONTACT_NOTES_MAX}자 이하여야 합니다`),
  visibility: z.enum(['SHARED', 'PERSONAL']),
})

export type ExternalContactFormData = z.infer<typeof externalContactSchema>
