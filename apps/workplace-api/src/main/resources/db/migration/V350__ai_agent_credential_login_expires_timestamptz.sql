-- WP-2174 리뷰 후속: ai_agent_credential.login_expires_at 을 존 없는 TIMESTAMP 에서 timestamptz 로 바꾼다.
--   - 원래 값은 ZoneId.systemDefault() 로 LocalDateTime 으로 만든 것이라 JVM 시간대에 따라 실제 시각이 밀렸다
--     (V209 가 지적한 것과 같은 근거 — pgjdbc 는 세션 TimeZone 을 JVM 기본 시간대로 맞춘다).
--   - 기존 행도 같은 세션 시간대로 쓴 지역 시각이라, 그 시간대 기준 그 시각으로 해석해 실제 순간으로 되돌린다.
--     (USING 은 테이블 소유자 롤로 실행되는 Flyway 세션 기준 — pgjdbc 세션 TimeZone = JVM 기본 시간대.)
--   - WP-2175 가 이 칸을 읽기 전에 바꾼다.
-- DELETE 없음: 기존 행은 NULL 이거나 읽기·쓰기 왕복이 같은 값이라 그대로다.
ALTER TABLE ai_agent_credential
  ALTER COLUMN login_expires_at TYPE timestamptz
  USING login_expires_at AT TIME ZONE current_setting('TimeZone');

COMMENT ON COLUMN ai_agent_credential.login_expires_at IS
  '로그인 accessToken 만료 시각(비밀 아님, timestamptz) — 지난 뒤엔 다시 로그인을 권한다';
