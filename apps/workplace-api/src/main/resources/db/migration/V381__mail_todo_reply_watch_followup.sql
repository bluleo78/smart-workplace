-- V381 (WP-2394 리뷰 후속): 회신 대기 답장 감시 보강 — mail_todo_suggestion 에 컬럼만 더한다(롤링 배포 호환: 옛 코드는 모르고, NULL 허용·기본값 있음).
--
-- answered_at: 답장이 ANSWERED 로 판정됐지만 이슈를 닫지 못한 시각(완료 상태 없음·경합). 값이 있으면 지연 판정을 하지 않는다 —
--              답을 받은 일에 「회신 대기 지연」 알림이 가지 않게. 그 뒤 새 중간 답(INTERIM)이 오면 다시 기다리는 일이라 비운다.
-- reply_check_failures: 지금 커서 바로 뒤 답장(다음 판정 대상)의 판정 실패 횟수. 상한을 넘으면 그 답장을 포기하고 커서를 넘긴다 —
--              계속 실패하는 답장 하나가 뒤 답장·지연 판정을 영영 막지 않게. 커서가 옮겨지면 0 으로 되돌린다.

ALTER TABLE mail_todo_suggestion ADD COLUMN answered_at TIMESTAMPTZ NULL;
ALTER TABLE mail_todo_suggestion ADD COLUMN reply_check_failures INT NOT NULL DEFAULT 0;
