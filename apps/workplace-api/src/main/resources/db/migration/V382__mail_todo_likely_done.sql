-- V382 (WP-2395): 담은 「내가 할 일」의 「완료된 듯」 표시 — mail_todo_suggestion 에 컬럼만 더한다(롤링 배포 호환: 옛 코드는 모르고, 전부 NULL 허용).
--
-- likely_done_kind: 완료된 듯한 이유(DONE=내가 한 듯, CANCELED=취소된 듯, DONE_BY_OTHER=다른 사람이 한 듯). NULL 이면 표시 없음.
-- likely_done_at: 표시를 기록한 시각. 목록의 「완료된 듯」 = 이 값이 NOT NULL 이고 이슈가 아직 열려 있는 담은 제안.
-- likely_done_message_id: 근거 메일(메일이 지워지면 NULL).
-- likely_done_excerpt: 근거 인용(AI 판정 evidence).

ALTER TABLE mail_todo_suggestion ADD COLUMN likely_done_kind VARCHAR(16) NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN likely_done_at TIMESTAMPTZ NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN likely_done_message_id BIGINT NULL REFERENCES email_message(id) ON DELETE SET NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN likely_done_excerpt TEXT NULL;

-- mine_checked_message_id: 내 회신 커서 — 남의 메일 커서(reply_checked_message_id)와 따로 둬 내 회신 표시가 앞선 남의 메일을 건너뛰지 않게 한다(FK 없음 — 커서 값일 뿐).
ALTER TABLE mail_todo_suggestion ADD COLUMN mine_checked_message_id BIGINT NULL;

ALTER TABLE mail_todo_suggestion ADD CONSTRAINT ck_mail_todo_suggestion_likely_done_kind
  CHECK (likely_done_kind IS NULL OR likely_done_kind IN ('DONE', 'CANCELED', 'DONE_BY_OTHER'));

-- 감시 후보(담은 「내가 할 일」 중 아직 표시 안 한 것)와 표시 정리(표시가 있는 것)를 읽는 부분 인덱스 — 전체 테이블 스캔을 피한다.
CREATE INDEX idx_mail_todo_suggestion_task_watch ON mail_todo_suggestion (id)
  WHERE kind = 'MY_TASK' AND status = 'ACCEPTED' AND likely_done_at IS NULL;
CREATE INDEX idx_mail_todo_suggestion_likely_done ON mail_todo_suggestion (id)
  WHERE likely_done_at IS NOT NULL;
