-- WP-2984: 대화 묶음 목록(EmailMessageRepository.listConversations)이 메일함 전체를 DISTINCT ON 으로 훑지 않고
-- 받은 시각 순으로 한 페이지만 걷게 받치는 인덱스들.
-- 정렬은 목록과 같은 (received_at DESC NULLS LAST, id DESC) — PostgreSQL 의 DESC 기본은 NULLS FIRST 라 NULLS LAST 를 명시한다.
-- 추가만 하므로 롤링 배포 호환. CONCURRENTLY 는 쓰지 않는다 — 이 저장소의 인덱스 마이그레이션(V313 등)과 같이 일반 CREATE INDEX.

-- 바깥 걷기: 메일함(폴더 id)마다 최신순으로 후보 메일을 읽어 커서 다음부터 limit 만큼에서 멈춘다.
CREATE INDEX idx_email_message_folder_received
  ON email_message (folder_id, received_at DESC NULLS LAST, id DESC);

-- 대화 탐침: 후보 메일마다 같은 계정·같은 대화·같은 폴더의 최신 메일(대표) 한 통을 고르는 상관 하위 쿼리(LIMIT 1).
-- folder_id 를 thread_id 다음에 두어 같은 대화의 다른 메일함(보관함 등) 메일을 건너뛴다 — 없으면 다른 메일함에 더 최신 메일이
-- 수천 통인 대화에서 후보마다 그만큼 훑는다. 앞 열 (account_id, thread_id) 는 V32 의 idx_email_message_thread 를 대신한다(V403 에서 삭제).
CREATE INDEX idx_email_message_thread_received
  ON email_message (account_id, thread_id, folder_id, received_at DESC NULLS LAST, id DESC);

-- 안 읽음 보기의 대화 탐침: 같은 열의 안 읽은 메일 부분 인덱스 — 같은 대화에 더 최신의 읽은 메일이 많아도 건너뛰고 안 읽은 최신 한 통을 바로 짚는다.
CREATE INDEX idx_email_message_thread_unread
  ON email_message (account_id, thread_id, folder_id, received_at DESC NULLS LAST, id DESC)
  WHERE seen = false;
