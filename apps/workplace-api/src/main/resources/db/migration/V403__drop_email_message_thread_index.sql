-- WP-2984: V32 의 idx_email_message_thread(account_id, thread_id)를 지운다.
-- V402 의 idx_email_message_thread_received(account_id, thread_id, received_at DESC NULLS LAST, id DESC)가 같은 앞 열을 가져
-- (account_id, thread_id) 로 찾는 쿼리를 모두 받치므로 옛 인덱스는 쓰기 비용·저장 공간만 든다.
-- 인덱스 삭제는 쿼리 결과를 바꾸지 않아 롤링 배포 호환이다(구 코드도 새 인덱스로 같은 조회를 한다).
DROP INDEX IF EXISTS idx_email_message_thread;
