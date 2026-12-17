-- WP-2973 메일 할 일 제안에 「이미 완료·완료로 담기」 상태(COMPLETED)를 더한다.
-- 「할 일 아님」(DISMISSED)과 「이미 끝낸 일」(COMPLETED)을 DB 에서 나눠, 완료 탭·집계·재제안 방지를 상태로 가른다.
-- decided_at·issue_id 는 그대로 쓰고, 되돌림 시각 reopened_at 만 더한다.
ALTER TABLE mail_todo_suggestion DROP CONSTRAINT ck_mail_todo_suggestion_status;
ALTER TABLE mail_todo_suggestion
  ADD CONSTRAINT ck_mail_todo_suggestion_status
  CHECK (status IN ('SUGGESTED', 'ACCEPTED', 'DISMISSED', 'COMPLETED'));

-- 「완료로 담기」를 되돌려 담은 할 일로 돌아온 시각 — 이슈가 닫혀 있어도 담은 할 일 탭에 보이게 한다.
ALTER TABLE mail_todo_suggestion ADD COLUMN reopened_at TIMESTAMPTZ NULL;
