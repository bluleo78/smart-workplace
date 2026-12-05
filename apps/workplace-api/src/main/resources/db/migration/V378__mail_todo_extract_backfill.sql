-- V378 (WP-2393): 보낸 메일 할 일(회신 대기) 백필 — 컬럼·테이블만 더한다(롤링 배포 호환: 옛 코드는 둘 다 모른다).
--
-- email_message.todo_extracted_at: 이 메일에서 할 일 추출을 한 번 마친 시각. 받은 메일은 ④ 개인 분석이 뽑을 때,
--   보낸 메일은 백필이 뽑을 때 찍는다. NULL 인 메일만 백필 후보라 같은 메일을 두 번 LLM 에 보내지 않는다.
-- email_message.todo_extract_failures: 할 일 추출의 모델 실패 수. 3회에 닿으면 백필이 todo_extracted_at 을 찍어 후보에서 뺀다
--   (늘 실패하는 메일이 매 회차 호출·하루 상한을 깎지 않게). DEFAULT 0 이라 옛 코드의 INSERT 는 그대로 동작한다.
-- idx_email_message_todo_pending: 백필 후보(아직 추출 안 한 메일) 조회용 부분 인덱스.
-- mail_todo_backfill_usage: 사용자별 하루 백필 LLM 호출 수(KST 날짜) — 하루 상한(사용자당 100회) 판정용.
-- V375(mail_todo_suggestion)와 같은 RLS 정책 모양.

ALTER TABLE email_message ADD COLUMN todo_extracted_at TIMESTAMPTZ NULL;
ALTER TABLE email_message ADD COLUMN todo_extract_failures SMALLINT NOT NULL DEFAULT 0;

CREATE INDEX idx_email_message_todo_pending ON email_message (account_id, received_at DESC)
  WHERE todo_extracted_at IS NULL;

CREATE TABLE mail_todo_backfill_usage (
  tenant_id BIGINT NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint,
  user_id   BIGINT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  day       DATE   NOT NULL,
  calls     INT    NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day),
  CONSTRAINT fk_mail_todo_backfill_usage_tenant FOREIGN KEY (tenant_id) REFERENCES tenant(id)
);

ALTER TABLE mail_todo_backfill_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_todo_backfill_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY mail_todo_backfill_usage_tenant_isolation ON mail_todo_backfill_usage
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
