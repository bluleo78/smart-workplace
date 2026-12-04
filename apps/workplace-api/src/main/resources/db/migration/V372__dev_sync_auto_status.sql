-- V372 (WP-2343): 프로젝트 개발 연동 설정 — 상태 자동 변경 켬 여부와 이슈 이력의 행위자 라벨.
--
-- 프로젝트 설정 화면에서 GitLab 조회(enabled, V368)와 함께 「MR 상태로 이슈 상태를 자동 변경」을 켜고 끌 수 있게 한다.
-- 기존 컬럼·행은 그대로 두고 널 허용/기본값이 있는 컬럼만 더한다(롤링 배포 호환 — 구 코드는 이 컬럼을 모른 채 동작한다).
--   project_dev_sync.auto_status
--     - MR 상태(열림·병합·닫힘)에 따라 연결된 이슈의 상태를 자동으로 바꿀지. 기본 FALSE(끔) — 켠 프로젝트만 자동 변경한다.
--   issue_history.actor_label
--     - 행위자(actor_id)가 없는 이력에 붙이는 표시 이름(예: 「GitLab 연동」). NULL 이면 기존처럼 「시스템」으로 보인다.

ALTER TABLE project_dev_sync ADD COLUMN auto_status BOOLEAN NOT NULL DEFAULT FALSE;
COMMENT ON COLUMN project_dev_sync.auto_status IS 'MR 상태에 따라 이슈 상태를 자동 변경할지(WP-2343). 기본 FALSE';

ALTER TABLE issue_history ADD COLUMN actor_label TEXT;
COMMENT ON COLUMN issue_history.actor_label IS '행위자(actor_id)가 없는 이력의 표시 이름(예: GitLab 연동, WP-2343). NULL 이면 시스템';
