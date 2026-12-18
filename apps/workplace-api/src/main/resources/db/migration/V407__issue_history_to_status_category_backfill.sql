-- V407 (WP-3017): 옛 STATUS_CHANGED 이력의 to_status_category 를 채운다(백필).
--
-- V406 이 컬럼만 더하고, 채움은 이 파일로 나눴다 — Flyway 는 마이그레이션 하나를 한 트랜잭션으로 돌리므로,
-- 같은 파일에 두면 ALTER TABLE 이 잡은 ACCESS EXCLUSIVE 잠금을 issue_history 전체 UPDATE 가 끝날 때까지 쥐어
-- 롤링 배포 중인 옛 파드의 이력 읽기·쓰기가 모두 기다린다(코딩 컨벤션 「대량 UPDATE 백필은 별도 마이그레이션」).
-- 이 UPDATE 는 행 잠금만 잡는다. to_status_id 가 가리키는 상태가 아직 있는 행만 그 상태의 범주로 채우고,
-- 이미 지워진 상태를 가리키는 행·to_status_id 가 NULL 인 행은 NULL 로 남는다(판정이 기존 폴백으로 처리).
-- 마이그레이션 소유자(app)는 BYPASSRLS 라 전 테넌트 행을 한 번에 본다(V405 와 같다).

-- @wp3017-backfill-begin
UPDATE issue_history h
SET to_status_category = ps.category
FROM project_status ps
WHERE ps.id = h.to_status_id
  AND h.event_type = 'STATUS_CHANGED'
  AND h.to_status_category IS NULL;
-- @wp3017-backfill-end
