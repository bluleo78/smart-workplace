-- V405 (WP-2985): 옛 STATUS_CHANGED 이력의 to_status_id 를 채운다(백필).
--
-- V404 가 컬럼만 더하고, 채움은 이 파일로 나눴다 — Flyway 는 마이그레이션 하나를 한 트랜잭션으로 돌리므로,
-- 같은 파일에 두면 ALTER TABLE 이 잡은 ACCESS EXCLUSIVE 잠금을 issue_history 전체 UPDATE 가 끝날 때까지 쥐어
-- 롤링 배포 중인 옛 파드의 이력 읽기·쓰기가 모두 기다린다(코딩 컨벤션 「대량 UPDATE 백필은 별도 마이그레이션」).
-- 이 UPDATE 는 행 잠금만 잡는다. 채우는 규칙·알려진 한계는 V404 머리 주석과 같다.
-- 마이그레이션 소유자(app)는 BYPASSRLS 라 전 테넌트 행을 한 번에 본다(V190 과 같다).

-- @wp2985-backfill-begin
-- 1) 이름 일치 — 이력이 가리키는 이슈의 프로젝트 상태 중 이름이 같은(대소문자·앞뒤 공백 무시) 것의 id.
--    옛 코드가 범주 코드를 to_value 에 썼으므로 코드 값 행은 여기서 뺀다(2 단계가 범주로 채운다).
UPDATE issue_history h
SET to_status_id = ps.id
FROM issue i
JOIN project_status ps ON ps.project_id = i.project_id
WHERE i.id = h.issue_id
  AND h.event_type = 'STATUS_CHANGED'
  AND h.to_status_id IS NULL
  AND h.to_value IS NOT NULL
  AND h.to_value NOT IN ('TODO', 'IN_PROGRESS', 'DONE', 'CANCELED')
  AND lower(btrim(ps.name)) = lower(btrim(h.to_value));

-- 2) 범주 코드 — NULL 로 남은 행 중 to_value 가 범주 코드인 것(1 단계가 건드리지 않은 행 전부)은 그 프로젝트 그 범주의 첫 상태(position, id 순).
UPDATE issue_history h
SET to_status_id = f.id
FROM issue i,
     (SELECT DISTINCT ON (ps.project_id, ps.category) ps.project_id, ps.category, ps.id
      FROM project_status ps
      ORDER BY ps.project_id, ps.category, ps.position, ps.id) f
WHERE i.id = h.issue_id
  AND f.project_id = i.project_id
  AND f.category = h.to_value
  AND h.event_type = 'STATUS_CHANGED'
  AND h.to_status_id IS NULL
  AND h.to_value IN ('TODO', 'IN_PROGRESS', 'DONE', 'CANCELED');
-- @wp2985-backfill-end
