-- 워크플로우 숨김 삭제(WP-2180).
-- workflow_run 이 workflow_version 을 ON DELETE 없이 참조하므로 정의를 물리 삭제할 수 없고,
-- 지난 실행 기록(이슈 이력)도 남겨야 한다. 그래서 deleted_at 으로 숨기기만 한다.
-- expand 변경만(컬럼 추가·인덱스 완화) — 롤링 배포 중 옛 버전 코드도 그대로 동작한다.
ALTER TABLE workflow ADD COLUMN deleted_at TIMESTAMPTZ NULL;

-- 지운 정의의 이름은 다시 쓸 수 있어야 하므로 이름 유일 색인을 지우지 않은 정의에만 건다.
DROP INDEX uq_workflow_name;
CREATE UNIQUE INDEX uq_workflow_name ON workflow (project_id, lower(name)) WHERE deleted_at IS NULL;

COMMENT ON COLUMN workflow.deleted_at IS '숨김 삭제한 시각(지우지 않았으면 NULL)';
