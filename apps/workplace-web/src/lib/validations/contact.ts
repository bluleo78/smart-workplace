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
 * 보이는 ASCII 밖 글자는 서버가 ASCII 문구로 따로 안내하므로(WP-779·WP-2865) 이 형식 판정에서는 넘긴다.
 */
const EMAIL_FORMAT =
  /^(?=.{3,255}$)(?=[^@]{1,64}@)[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/

/**
 * 외부 연락처 이메일 상한 글자 수(WP-2869) — 서버 EMAIL_FORMAT 의 255 상한과 같다. 이 길이를 넘는 값은
 * 형식·ASCII 판정이 건너뛰고 길이 문구 하나만 낸다(같은 값에 안내가 둘 나오지 않게 하려는 경계 나누기).
 */
export const CONTACT_EMAIL_MAX = 255

/**
 * 이메일 칸에서 "보이는 ASCII(\x21-\x7E)" 밖의 글자 — 공백·탭·줄바꿈·제어 문자·DEL·ASCII 밖 글자(키릴 문자·너비 0 글자 등)(WP-2865).
 * 서버 외부 연락처 이메일의 AccountIdentifierRules.EMAIL_ASCII_ONLY(255자 이하에서 ^[\x21-\x7E]*$, 넘으면 길이 규칙에 맡김)와
 * EMAIL_FORMAT 우회 경계가 같아, 이런 글자가 하나라도 있으면 형식 판정은 건너뛰고 ASCII 문구 하나로만 안내한다(WP-2865·WP-2869).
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

export const externalContactSchema = z.object({
  name: z.string().trim().min(1, '이름을 입력하세요').max(120, '120자 이내'),
  email: z
    .string()
    .trim()
    .max(CONTACT_EMAIL_MAX, `${CONTACT_EMAIL_MAX}자 이내`)
    // WP-2865: 보이는 ASCII 밖 글자는 형식 문구 전에 ASCII 문구로 거절해 한 값에 안내가 하나만 나게 한다.
    // WP-2869: 255자를 넘는 값은 길이 문구가 맡으므로 이 판정도 건너뛴다.
    .refine((value) => value.length > CONTACT_EMAIL_MAX || !NON_PRINTABLE.test(value), CONTACT_EMAIL_ASCII_MESSAGE)
    .refine(isValidContactEmail, '유효한 이메일을 입력하세요'),
  phone: z.string().trim().max(40, '40자 이내'),
  organization: z.string().trim().max(120, '120자 이내'),
  title: z.string().trim().max(100, '100자 이내'),
  notes: z.string().trim().max(CONTACT_NOTES_MAX, `메모는 ${CONTACT_NOTES_MAX}자 이하여야 합니다`),
  visibility: z.enum(['SHARED', 'PERSONAL']),
})

export type ExternalContactFormData = z.infer<typeof externalContactSchema>
