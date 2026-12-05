-- V375 (WP-2391): 받은 메일에서 뽑은 할 일 제안 — 새 테이블과 mail_user_setting 컬럼만 더한다(롤링 배포 호환: 옛 코드는 둘 다 모른다).
--
-- mail_todo_suggestion: 메일 개인 분석(④)이 뽑은 「내가 할 일(MY_TASK)」·「답을 기다리는 일(AWAITING_REPLY)」 제안.
--   - status: SUGGESTED(대기) · ACCEPTED(이슈로 담음) · DISMISSED(할 일 아님).
--   - thread_key: 같은 스레드의 같은 요청이 메일마다 다시 제안되지 않게 거르는 기준(email_message.thread_id).
--   - issue_id: 담은 이슈. 이슈를 하드 삭제하면 NULL(SET NULL).
-- V316(mail_user_setting)과 같은 RLS 정책 모양.

CREATE TABLE mail_todo_suggestion (
  id               BIGSERIAL     PRIMARY KEY,
  tenant_id        BIGINT        NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint,
  user_id          BIGINT        NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  email_message_id BIGINT        NOT NULL REFERENCES email_message(id) ON DELETE CASCADE,
  thread_key       VARCHAR(512)  NOT NULL,
  kind             VARCHAR(16)   NOT NULL,
  status           VARCHAR(16)   NOT NULL DEFAULT 'SUGGESTED',
  title            VARCHAR(200)  NOT NULL,
  due_date         DATE          NULL,
  evidence         TEXT          NULL,
  issue_id         BIGINT        NULL REFERENCES issue(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ   NOT NULL DEFAULT now(),
  decided_at       TIMESTAMPTZ   NULL,
  CONSTRAINT ck_mail_todo_suggestion_kind CHECK (kind IN ('MY_TASK', 'AWAITING_REPLY')),
  CONSTRAINT ck_mail_todo_suggestion_status CHECK (status IN ('SUGGESTED', 'ACCEPTED', 'DISMISSED')),
  CONSTRAINT fk_mail_todo_suggestion_tenant FOREIGN KEY (tenant_id) REFERENCES tenant(id)
);

CREATE INDEX idx_mail_todo_suggestion_user_status ON mail_todo_suggestion (user_id, status, created_at DESC);
CREATE INDEX idx_mail_todo_suggestion_user_thread ON mail_todo_suggestion (user_id, thread_key);
CREATE INDEX idx_mail_todo_suggestion_message ON mail_todo_suggestion (email_message_id);

ALTER TABLE mail_todo_suggestion ENABLE ROW LEVEL SECURITY;
ALTER TABLE mail_todo_suggestion FORCE ROW LEVEL SECURITY;
CREATE POLICY mail_todo_suggestion_tenant_isolation ON mail_todo_suggestion
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 마지막으로 할 일을 담은 프로젝트(다음에 기본값으로 보여 준다). 프로젝트가 지워지면 NULL.
ALTER TABLE mail_user_setting ADD COLUMN todo_project_id BIGINT NULL REFERENCES project(id) ON DELETE SET NULL;
