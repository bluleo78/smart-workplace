// WP-2269 개인 설정 「화면」 — 백엔드 GET/PUT /users/me/display-preferences DTO.

/** 본문 글자 크기 단계 — 서버 enum 과 같다. */
export type BodyFontSize = 'SMALL' | 'MEDIUM' | 'LARGE' | 'XLARGE'

/** 본인 화면 설정. 값이 없던 사용자도 서버가 MEDIUM 으로 내려준다. */
export interface DisplayPreferences {
  bodyFontSize: BodyFontSize
}
