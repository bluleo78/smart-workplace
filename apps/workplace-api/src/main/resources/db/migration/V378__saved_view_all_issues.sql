-- WP-2318: 「모든 이슈」(/issues) 저장 뷰 — project_id 가 NULL 이면 프로젝트에 속하지 않는 모든 이슈 뷰.

-- 1) 프로젝트 없는 뷰를 허용한다. 기존 행은 모두 project_id 가 있어 그대로다.
ALTER TABLE saved_view ALTER COLUMN project_id DROP NOT NULL;

-- 2) 이름 유일 — NULL 도 같은 값으로 봐서(PG15+ NULLS NOT DISTINCT) 모든 이슈 뷰끼리도 소유자 안에서 대소문자 무시 유일하게 한다.
--    프로젝트 뷰의 (project_id, owner_id, lower(name)) 범위는 그대로.
DROP INDEX IF EXISTS uq_saved_view_owner_lower_name;
CREATE UNIQUE INDEX uq_saved_view_owner_lower_name
  ON saved_view (project_id, owner_id, lower(name)) NULLS NOT DISTINCT;

COMMENT ON COLUMN saved_view.project_id IS '소속 프로젝트. NULL 이면 프로젝트에 속하지 않는 「모든 이슈」 뷰(WP-2318)';
