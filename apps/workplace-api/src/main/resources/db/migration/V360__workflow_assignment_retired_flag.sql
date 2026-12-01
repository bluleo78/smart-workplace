-- WP-2230 리뷰 후속: keepOld 이름 바꾸기가 남긴 옛 키 지정 행을 표시한다.
-- 게시 때 이 표시가 있는 행만 정리하고, YAML 에서 키를 그냥 지운 매핑은 남겨 UNUSED 로 조회되게 한다. 기본값이 있는 컬럼 추가라 옛 코드와 공존한다(expand).
ALTER TABLE workflow_assignment ADD COLUMN retired_by_rename BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN workflow_assignment.retired_by_rename IS 'keepOld 이름 바꾸기로 남은 옛 키 행(게시 뒤 정리 대상)';
