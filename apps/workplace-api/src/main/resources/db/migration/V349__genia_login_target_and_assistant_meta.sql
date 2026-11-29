-- WP-2174: 개인 비서 Gen:iA 로그인 — 세션에 로그인 대상(save_target)·성공 토큰 보관 칸을 더하고,
-- 자격증명(ai_agent_credential)에는 복호화 없이 읽는 로그인 메타 3칸을 연다.
-- 1) genia_login_session: 같은 사람의 관리자(AGENT_ACCOUNT) 진행과 개인 비서(MY_ASSISTANT) 진행이
--    유일 제약으로 서로를 지우지 않도록 유일 범위를 (tenant_id, user_id) → (tenant_id, user_id, save_target) 로 넓힌다.
--    MY_ASSISTANT 성공 accessToken 은 웹이 등록을 마칠 때까지 result_token_enc 에 암호화해 두고, AGENT_ACCOUNT 는 NULL 이다.
-- 2) ai_agent_credential: 토큰(encrypted_token) 밖에 두는 비밀 아닌 메타(로그인 출처·계정 이메일·토큰 만료) — 기존 행은 전부 NULL.
-- DELETE 없음: 기존 세션 행은 save_target 기본값 AGENT_ACCOUNT 를 받아 그대로다(expand 호환 — 롤링 배포에도 영향 없음).

ALTER TABLE genia_login_session ADD COLUMN save_target TEXT NOT NULL DEFAULT 'AGENT_ACCOUNT';
ALTER TABLE genia_login_session ADD COLUMN result_token_enc TEXT;

-- 유일 범위를 대상까지 넓힌다 — 같은 대상의 두 번째 진행을 시작했을 때만 앞의 진행을 지우는 동작(서비스 deleteByUserAndTarget)은 그대로다.
-- DROP 만 기존 제약 이름(V327)으로 한다: 계획서의 genia_login_session_user_unique 와 실제 이름이 달라 실제 이름을 쓴다.
ALTER TABLE genia_login_session DROP CONSTRAINT uq_genia_login_session_tenant_user;
ALTER TABLE genia_login_session ADD CONSTRAINT genia_login_session_user_unique UNIQUE (tenant_id, user_id, save_target);

ALTER TABLE ai_agent_credential ADD COLUMN login_source VARCHAR(32);
ALTER TABLE ai_agent_credential ADD COLUMN login_email VARCHAR(320);
ALTER TABLE ai_agent_credential ADD COLUMN login_expires_at TIMESTAMP;

COMMENT ON COLUMN genia_login_session.save_target IS
  '로그인 대상 — AGENT_ACCOUNT(개인 Gen:iA 계정, 기본) · MY_ASSISTANT(개인 비서) — 같은 사람은 대상마다 진행 하나씩';
COMMENT ON COLUMN genia_login_session.result_token_enc IS
  'MY_ASSISTANT 성공 시 받은 accessToken 을 암호화한 값(EncryptionService) — AGENT_ACCOUNT 는 NULL, 응답에 내준 뒤 정리한다';
COMMENT ON COLUMN ai_agent_credential.login_source IS
  '자격증명을 얻은 로그인 출처 — genia(브라우저 로그인). 직접 붙인 키는 NULL';
COMMENT ON COLUMN ai_agent_credential.login_email IS
  '로그인으로 확인한 계정 이메일(비밀 아님) — 연결됨 화면·상태 조회에 복호화 없이 쓴다';
COMMENT ON COLUMN ai_agent_credential.login_expires_at IS
  '로그인 accessToken 만료 시각(비밀 아님) — 지난 뒤엔 다시 로그인을 권한다';

-- 유일 범위가 대상까지 넓어졌으므로 표 주석도 같은 기준으로 고친다.
COMMENT ON TABLE genia_login_session IS
  'Gen:iA 로그인(디바이스 코드 흐름) 세션 — 사용자·대상(save_target)당 한 건, 여러 파드 중 임대를 잡은 곳만 폴링';
