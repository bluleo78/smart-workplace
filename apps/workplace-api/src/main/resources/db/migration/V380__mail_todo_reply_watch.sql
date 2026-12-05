-- V380 (WP-2394): 회신 대기 제안의 답장 감시 — mail_todo_suggestion 에 컬럼과 부분 인덱스만 더한다(롤링 배포 호환: 옛 코드는 모두 모르고, 전부 NULL 허용).
--
-- reply_checked_message_id: 마지막으로 판정한 받은 메일 id(같은 메일 재판정 방지). 메일 삭제와 무관한 커서라 FK 를 걸지 않는다.
-- wait_since: 지연 계산 기준 시각(NULL 이면 원본 메일 시각, 중간 답이 오면 그 시각).
-- delayed_at: 지연 표시·알림을 낸 시각(알림은 한 번만).
-- auto_completed_at: 자동 완료 시각(= 이슈 이력 시각). 목록의 「완료」 = ACCEPTED 이면서 이 값이 NOT NULL.
-- auto_complete_message_id: 자동 완료의 근거 답장 메일(메일이 지워지면 NULL).
-- auto_complete_excerpt: 근거 인용(AI 판정 evidence).
-- auto_close_prev_status_id / auto_close_done_status_id: 닫기 전·닫을 때 이슈 상태 id(되돌리기 때 복원·변경 여부 판정).
-- idx_mail_todo_suggestion_watch: 감시 후보(자동 완료 안 된 제안) 조회용 부분 인덱스.

ALTER TABLE mail_todo_suggestion ADD COLUMN reply_checked_message_id BIGINT NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN wait_since TIMESTAMPTZ NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN delayed_at TIMESTAMPTZ NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN auto_completed_at TIMESTAMPTZ NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN auto_complete_message_id BIGINT NULL REFERENCES email_message(id) ON DELETE SET NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN auto_complete_excerpt TEXT NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN auto_close_prev_status_id BIGINT NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN auto_close_done_status_id BIGINT NULL;

CREATE INDEX idx_mail_todo_suggestion_watch ON mail_todo_suggestion (status, kind) WHERE auto_completed_at IS NULL;

-- 배포 전부터 담겨 있던 회신 대기(ACCEPTED)는 지연 기준을 배포 시각으로 둔다. 그대로 두면 기준이 원본 메일 시각이라
-- 배포 뒤 첫 회차가 오래된 할 일 전부에 「회신 대기 지연」 알림을 한꺼번에 보낸다. 감시는 배포 시점부터 시작한 것으로 본다.
UPDATE mail_todo_suggestion
   SET wait_since = now()
 WHERE kind = 'AWAITING_REPLY'
   AND status = 'ACCEPTED'
   AND wait_since IS NULL;
