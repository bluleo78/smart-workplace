-- V384__initiative_issue_type.sql (WP-2510)
-- INITIATIVE 시스템 유형 추가 — 여러 프로젝트의 에픽을 묶는, 에픽 위 단계의 이슈.
-- 왜: 시스템 유형 이름은 사용자 유형과 겹칠 수 없는데(UNIQUE(project_id, name) + 서비스 검사),
--     이미 「이니셔티브」「initiative」라는 사용자 유형을 만든 프로젝트가 있을 수 있다.
--     그런 행은 지우지 않고 이름만 바꿔(이슈 연결 유지) 새 시스템 유형이 들어갈 자리를 비운다.
-- TEAM/OPEN(공유) 프로젝트에만 소급 시드, PERSONAL 프로젝트는 제외(V118 EPIC 과 같다).
-- tenant_id 는 GUC(app.tenant_id) 기반 DEFAULT 라 Flyway(GUC 미설정) 실행 시 NULL 이 되므로 명시적으로 설정.

-- (서비스가 이름을 대소문자 무시로 비교하므로 충돌 검사도 lower 로 맞춘다.)
-- ① 겹치는 사용자 유형 이름 바꾸기: 「<이름> (사용자)」, 이미 있으면 「<이름> (사용자 n)」(n=2부터 빈 번호).
DO $$
DECLARE
  r RECORD;
  candidate TEXT;
  n INT;
BEGIN
  FOR r IN
    SELECT d.id, d.project_id, d.name
    FROM issue_type_def d
    JOIN project p ON p.id = d.project_id
    WHERE p.type IN ('TEAM', 'OPEN')
      AND d.is_system = false
      AND lower(d.name) IN ('이니셔티브', 'initiative')
    ORDER BY d.id
  LOOP
    candidate := r.name || ' (사용자)';
    n := 2;
    WHILE EXISTS (
      SELECT 1 FROM issue_type_def x
      WHERE x.project_id = r.project_id AND lower(x.name) = lower(candidate)
    ) LOOP
      candidate := r.name || ' (사용자 ' || n || ')';
      n := n + 1;
    END LOOP;
    UPDATE issue_type_def SET name = candidate, updated_at = now() WHERE id = r.id;
  END LOOP;
END
$$;

-- ② 시스템 유형 INITIATIVE 시드 — 이미 있으면 건너뛴다(멱등).
INSERT INTO issue_type_def (project_id, tenant_id, name, color_token, icon, is_system, position)
SELECT p.id, p.tenant_id, 'INITIATIVE', 'INDIGO', 'Layers', true, 6
FROM project p
WHERE p.type IN ('TEAM', 'OPEN')
  AND NOT EXISTS (
    SELECT 1 FROM issue_type_def x WHERE x.project_id = p.id AND x.name = 'INITIATIVE'
  );
