import { z } from 'zod';

export const updateProfileSchema = z.object({
  // 이름은 1자 이상 50자 이하 — DB 컬럼(user.name VARCHAR(50))·서버 검증과 일치(#26, WP-569: 100자로 어긋나 51~100자가 영어 오류로 샜다)
  name: z.string().min(1, '이름을 입력하세요').max(50, '이름은 50자까지 쓸 수 있습니다'),
  email: z.string().email('유효한 이메일을 입력하세요').optional().or(z.literal('')),
});

// bcrypt 가 받는 비밀번호 최대 길이(UTF-8 바이트) — 서버 BcryptLimitPasswordEncoder 와 같다(WP-497).
// 글자 수가 아니라 바이트라 한글(3바이트)은 24자까지다.
export const PASSWORD_MAX_BYTES = 72;
export const PASSWORD_BYTES_MESSAGE = '비밀번호는 72바이트를 넘을 수 없습니다(영문 72자, 한글 24자까지)';

/** 비밀번호가 bcrypt 한도(72바이트) 안인지 — 공유 링크 비밀번호처럼 zod 폼이 아닌 입력도 같은 판정을 쓴다. */
export function isPasswordWithinBytes(value: string): boolean {
  return new TextEncoder().encode(value).length <= PASSWORD_MAX_BYTES;
}

/** 비밀번호 입력 칸에 미리 보여 주는 규칙 안내. */
export const PASSWORD_HINT = '8자 이상이고 영문 대문자·소문자·숫자를 각각 1자 이상 넣으세요.';

// 비밀번호가 어긋난 규칙을 모두 담은 한 문구, 다 지키면 null.
// 폼은 필드마다 첫 오류만 보여 주므로, 나눠 내면 사용자가 규칙을 하나씩 알게 된다(WP-3248).
export function passwordProblem(value: string): string | null {
  const problems: string[] = [];

  // 길이 문장은 하나만 — 128자를 넘으면 72바이트 안내는 겹치는 말이다.
  if (value.length < 8) problems.push('비밀번호는 8자 이상이어야 합니다');
  else if (value.length > 128) problems.push('비밀번호는 128자 이하여야 합니다');
  else if (!isPasswordWithinBytes(value)) problems.push(PASSWORD_BYTES_MESSAGE);

  const missing: string[] = [];
  if (!/[A-Z]/.test(value)) missing.push('대문자');
  if (!/[a-z]/.test(value)) missing.push('소문자');
  if (!/[0-9]/.test(value)) missing.push('숫자');
  if (missing.length === 1) problems.push(`${missing[0]}를 1자 이상 포함해야 합니다`);
  else if (missing.length > 1) problems.push(`${missing.join('·')}를 각각 1자 이상 포함해야 합니다`);

  return problems.length > 0 ? problems.join('. ') : null;
}

// 공용 비밀번호 규칙 — 서버(@Pattern: 8~128자, 대/소문자·숫자 각 1자 이상 + bcrypt 72바이트)와 일치.
// 어긋나면 issue 를 하나만 낸다. 비밀번호 설정(SetPasswordCard)·비밀번호 변경이 쓰고, 구성원 추가는 passwordProblem 을 바로 쓴다(#794, WP-48).
export const passwordRule = z.string().superRefine((value, ctx) => {
  const message = passwordProblem(value);
  if (message) ctx.addIssue({ code: 'custom', message });
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '현재 비밀번호를 입력하세요'),
  // 대/소문자·숫자 복잡도 검증 — 공용 passwordRule 사용.
  // 서버(@Pattern)와 검증 규칙을 일치시켜 클라이언트에서 먼저 차단, 서버의 영문 오류 메시지 노출을 방지 (#794)
  newPassword: passwordRule,
  confirmPassword: z.string().min(1, '비밀번호 확인을 입력하세요'),
}).refine(data => data.newPassword === data.confirmPassword, {
  message: '비밀번호가 일치하지 않습니다',
  path: ['confirmPassword'],
});

export type UpdateProfileFormData = z.infer<typeof updateProfileSchema>;
export type ChangePasswordFormData = z.infer<typeof changePasswordSchema>;
