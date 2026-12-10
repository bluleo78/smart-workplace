-- WP-2625 2회차: 보낸편지함 동기화 전용 작업 종류(SENT_SYNC)를 mail_account_job 에 더한다.
-- 보낸편지함 커서를 쓰는 동기화(정기·수동 동기화의 보낸편지함 단계, 보낸 메일 삭제의 사전 동기화)끼리만 계정별로 막고,
-- 받은편지함 동기화(SYNC)와는 서로 막지 않게 한다. kind 허용 값만 넓히므로(expand-only) 롤링 배포에 안전하다 — 옛 파드는 SENT_SYNC 를 쓰지 않는다.
ALTER TABLE mail_account_job DROP CONSTRAINT ck_mail_account_job_kind;
ALTER TABLE mail_account_job
  ADD CONSTRAINT ck_mail_account_job_kind CHECK (kind IN ('SYNC', 'TRASH_EMPTY', 'SENT_SYNC'));
