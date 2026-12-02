-- WP-2269: 개인 설정 「화면」 본문 글자 크기. NULL = 보통(MEDIUM) — 설정한 적 없는 사용자는 기본 크기.
-- nullable 추가 열이라 롤링 배포 중 구 코드도 그대로 동작한다(expand).
ALTER TABLE "user" ADD COLUMN body_font_size VARCHAR(10);
ALTER TABLE "user" ADD CONSTRAINT user_body_font_size_check
  CHECK (body_font_size IS NULL OR body_font_size IN ('SMALL', 'MEDIUM', 'LARGE', 'XLARGE'));
