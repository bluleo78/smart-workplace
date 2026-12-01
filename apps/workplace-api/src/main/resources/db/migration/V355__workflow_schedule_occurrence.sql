-- WP-2185: 워크플로우 일정 트리거의 회차(occurrence) 기록과 시스템 생성 이슈.
--
-- 1) 시스템 주체 — 일정이 만든 이슈는 사람으로 가장하지 않는다(사람 결정 2026-11-30). 보고자·이력 행위자·담당 지정자를 비워(NULL) 시스템을 뜻한다.
--    NOT NULL 을 푸는 것은 제약 완화라 롤링 배포에서 옛 코드가 새 스키마로 돌아도 깨지지 않는다(expand). 옛 코드는 NULL 행을 만들지 않는다.
ALTER TABLE issue ALTER COLUMN reporter_id DROP NOT NULL;
ALTER TABLE issue_history ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE issue_assignee ALTER COLUMN assigned_by DROP NOT NULL;

COMMENT ON COLUMN issue.reporter_id IS '보고자(이슈를 만든 사용자). NULL 이면 시스템(워크플로우 일정 등)이 만든 이슈';
COMMENT ON COLUMN issue_history.actor_id IS '변경한 사용자. NULL 이면 시스템(워크플로우 일정 시작 등)';
COMMENT ON COLUMN issue_assignee.assigned_by IS '담당을 지정한 사용자. NULL 이면 시스템(워크플로우 일정 시작 등)';

-- 2) 일정 회차 — (정의, KST 날짜, KST 시각) 하나에 행 하나. 유일 색인이 여러 서버·재시작의 중복 처리를 막는 선점이고,
--    이슈를 만든 회차는 이슈 → 워크플로우 출처(정의 id·이름 사본)와 제목 번호(#번호) 범위를 함께 남긴다.
CREATE TABLE workflow_schedule_occurrence (
  id              BIGSERIAL PRIMARY KEY,
  tenant_id       BIGINT       NOT NULL
                    DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                    REFERENCES tenant(id),
  project_id      BIGINT       NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  workflow_id     BIGINT       REFERENCES workflow(id) ON DELETE SET NULL,
  workflow_name   TEXT         NOT NULL,
  version_id      BIGINT       REFERENCES workflow_version(id) ON DELETE SET NULL,
  local_date      DATE         NOT NULL,
  local_time      TIME         NOT NULL,
  outcome         TEXT         NOT NULL CHECK (outcome IN ('CLAIMED', 'CREATED', 'SKIPPED')),
  issue_id        BIGINT       REFERENCES issue(id) ON DELETE SET NULL,
  title_template  TEXT         NOT NULL,
  parent_issue_id BIGINT,
  seq_no          INT,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- 회차 선점 — 같은 정의·KST 날짜·시각은 한 번만(정의가 지워져 workflow_id 가 NULL 이 된 행은 서로 겹치지 않는다).
CREATE UNIQUE INDEX uq_workflow_schedule_occurrence_slot
  ON workflow_schedule_occurrence (workflow_id, local_date, local_time);
-- 이슈 → 출처는 하나.
CREATE UNIQUE INDEX uq_workflow_schedule_occurrence_issue
  ON workflow_schedule_occurrence (issue_id) WHERE issue_id IS NOT NULL;
-- 제목 번호 범위(프로젝트·상위·확장 전 제목 틀)의 마지막 번호.
CREATE INDEX idx_workflow_schedule_occurrence_seq
  ON workflow_schedule_occurrence (project_id, title_template, parent_issue_id, seq_no)
  WHERE seq_no IS NOT NULL;
CREATE INDEX idx_workflow_schedule_occurrence_tenant ON workflow_schedule_occurrence (tenant_id);
CREATE INDEX idx_workflow_schedule_occurrence_version
  ON workflow_schedule_occurrence (version_id) WHERE version_id IS NOT NULL;

COMMENT ON TABLE  workflow_schedule_occurrence IS '워크플로우 일정 회차 — 정의·KST 날짜·시각마다 한 번만 처리하는 선점 기록이자 일정이 만든 이슈의 출처';
COMMENT ON COLUMN workflow_schedule_occurrence.id IS '행 ID';
COMMENT ON COLUMN workflow_schedule_occurrence.tenant_id IS '테넌트(RLS 기준, 세션 GUC 기본값)';
COMMENT ON COLUMN workflow_schedule_occurrence.project_id IS '정의의 프로젝트(프로젝트가 지워지면 함께 지워짐)';
COMMENT ON COLUMN workflow_schedule_occurrence.workflow_id IS '회차를 낸 워크플로우 정의(정의가 지워지면 NULL)';
COMMENT ON COLUMN workflow_schedule_occurrence.workflow_name IS '처리 당시 정의 이름 사본 — 정의를 지우거나 이름을 바꿔도 출처를 보인다';
COMMENT ON COLUMN workflow_schedule_occurrence.version_id IS '처리에 쓴 게시 버전(버전이 지워지면 NULL)';
COMMENT ON COLUMN workflow_schedule_occurrence.local_date IS '회차의 KST 날짜';
COMMENT ON COLUMN workflow_schedule_occurrence.local_time IS '회차의 KST 시각(분 단위)';
COMMENT ON COLUMN workflow_schedule_occurrence.outcome IS '처리 결과(CLAIMED 선점만 — 같은 트랜잭션에서 CREATED·SKIPPED 로 바뀜, CREATED 이슈 생성, SKIPPED 시작하지 않음)';
COMMENT ON COLUMN workflow_schedule_occurrence.issue_id IS '만든 이슈(만들지 않았거나 이슈가 지워지면 NULL)';
COMMENT ON COLUMN workflow_schedule_occurrence.title_template IS '치환 전 제목 틀 — #번호 범위 열쇠';
COMMENT ON COLUMN workflow_schedule_occurrence.parent_issue_id IS '만든 이슈의 상위 이슈 id(없으면 NULL) — #번호 범위 열쇠';
COMMENT ON COLUMN workflow_schedule_occurrence.seq_no IS '이 회차가 쓴 #번호(이슈를 만들지 않았으면 NULL)';
COMMENT ON COLUMN workflow_schedule_occurrence.created_at IS '선점한 시각';

-- RLS: V334 와 같은 형(NULLIF fail-closed). app_tenant 런타임에 FORCE, 소유자 app 은 BYPASSRLS.
ALTER TABLE workflow_schedule_occurrence ENABLE ROW LEVEL SECURITY;
ALTER TABLE workflow_schedule_occurrence FORCE ROW LEVEL SECURITY;
CREATE POLICY workflow_schedule_occurrence_tenant_isolation ON workflow_schedule_occurrence
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON workflow_schedule_occurrence TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE workflow_schedule_occurrence_id_seq TO app_tenant;
