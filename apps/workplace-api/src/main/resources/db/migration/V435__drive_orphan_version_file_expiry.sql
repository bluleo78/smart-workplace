-- WP-3402: 어디에도 묶이지 않은 저장 파일 행에 30일 뒤 만료를 찍는다(데이터 전용). 실제 삭제는 만료 뒤 FileCleanupService 가 한다.
-- 왜 남았나: 드라이브 휴지통 비우기가 지금 버전의 blob 만 만료시켜, 지난 버전의 file 행이 expires_at NULL 로 남고 저장 한도를 계속 차지했다.
-- 왜 30일인가: 바로 지우면 되돌릴 수 없다. 판정이 잘못된 행이 있으면 그동안 만료를 걷어 살릴 수 있게 유예를 둔다.
-- 되돌리는 법: 한 번 돌릴 때 찍힌 행은 expires_at 이 모두 같은 값(이 마이그레이션을 돌린 트랜잭션의 시작 시각 + 30일)이다.
--   storage_path 가 tenant-<n>/files/ 이고 expires_at 이 그 값인 행만 골라 expires_at 을 NULL 로 되돌린다.
-- 파생 데이터(file_extraction·file_preview·file_security_check)는 참조로 치지 않는다 — 파일에서 만들어 낸 결과라, 이를 쓰는 곳이 아니며
--   file 행이 지워지면 함께 지워진다.
-- 건드리지 않는 것: 옛 절대 경로 행과 files 밖 도메인(chat 등)의 행, 만든 지 하루가 안 된 행(저장 중일 수 있다), 이미 만료가 있는 행.
-- RLS: Flyway 는 소유자(app)로 돌아 RLS 를 거치지 않으므로 전 테넌트에 적용된다.
-- 멱등: 만료가 찍힌 행은 대상에서 빠져, 다시 돌려도 첫 만료 시각이 유지된다.
-- 롤링 배포 중 옛 파드가 휴지통을 비우면 행이 더 남을 수 있다. 같은 SQL 을 다시 돌리면 채워진다(그 전에 file 을 가리키는 새 표가 생겼는지 본다).
-- 범위를 나누지 않고 한 문장으로 돌린다: 잠그는 행은 어느 표도 가리키지 않는 남은 행뿐이라 서비스 요청과 겹치지 않는다.
-- NOT IN 대신 NOT EXISTS: 참조 열에 NULL 이 있으면 NOT IN 은 한 건도 고르지 못한다.
UPDATE file f
   SET expires_at = now() + interval '30 days'
 WHERE f.expires_at IS NULL
   AND f.storage_path ~ '^tenant-[0-9]+/files/'
   AND f.created_at < now() - interval '1 day'
   AND NOT EXISTS (SELECT 1 FROM approval_document_attachment r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM board_post_attachment r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM board_post_image r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM chat_message_attachment r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM content_attachment r WHERE r.extract_file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM drive_file r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM drive_file_version r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM home_message_attachment r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM issue_attachment r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM issue_body_image r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM mail_draft_attachment r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM message_attachment r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM wiki_page_attachment r WHERE r.file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM wiki_recording r WHERE r.source_file_id = f.id)
   AND NOT EXISTS (SELECT 1 FROM wiki_recording_segment r WHERE r.file_id = f.id);
