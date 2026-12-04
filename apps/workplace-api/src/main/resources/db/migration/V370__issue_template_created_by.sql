-- V370 (WP-2355) 이슈 템플릿을 만든 사람. 구성원도 템플릿을 추가할 수 있게 되면서, 수정·삭제는 OWNER·ADMIN 또는 만든 사람에게 허용한다.
-- 기존 템플릿은 만든 사람 기록이 없어 NULL — 지금처럼 OWNER·ADMIN 만 수정·삭제한다.
-- expand 단계: nullable 추가만 하므로 구 버전 코드(컬럼을 모름)와 공존 가능. 사용자 삭제 시 기록만 지운다(템플릿은 남김).
ALTER TABLE issue_template ADD COLUMN created_by BIGINT REFERENCES "user"(id) ON DELETE SET NULL;
COMMENT ON COLUMN issue_template.created_by IS '만든 사람(user.id). NULL = 이전 데이터이거나 탈퇴한 사용자 — OWNER·ADMIN 만 수정·삭제';
