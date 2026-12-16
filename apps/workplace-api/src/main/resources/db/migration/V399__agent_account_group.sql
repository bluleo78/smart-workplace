-- V399: AI 계정 그룹(WP-2905) — 관리자가 에이전트 「계정」 탭에서 AI 계정을 이름 있는 그룹으로 묶는다. 그룹은 워크스페이스(테넌트)마다 따로 두며,
-- 에이전트 그룹(agent_group, V397)과는 별개의 목록이다.
--
-- 1) agent_account_group — 그룹 한 행. 이름은 워크스페이스 안에서 대소문자 무시로 유일(동시 요청도 DB 가 막는다), 그룹 순서는 sort_order(0 부터).
-- 2) agent_account.group_id — 계정이 속한 그룹(NULL = 그룹 없음). 그룹이 지워져도 계정 행은 남도록 ON DELETE SET NULL.
--    expand-only: NULL 허용 컬럼 추가라 옛 파드(group_id 를 모름)와 함께 돌아도 안전하다. 기존 계정은 모두 NULL(그룹 없음)·순서 그대로.
-- 3) RLS·grant — V397 agent_group 과 같은 형(NULLIF fail-closed, DELETE 포함).

-- 1)
CREATE TABLE agent_account_group (
  id         BIGSERIAL PRIMARY KEY,
  tenant_id  BIGINT       NOT NULL REFERENCES tenant(id),
  name       VARCHAR(40)  NOT NULL,
  sort_order BIGINT       NOT NULL,
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX ux_agent_account_group_name ON agent_account_group (tenant_id, lower(name));

COMMENT ON TABLE  agent_account_group IS 'AI 계정 그룹 — 계정 목록을 묶는 이름 있는 묶음(워크스페이스별)';
COMMENT ON COLUMN agent_account_group.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN agent_account_group.name IS '그룹 이름(1~40자, 대소문자 무시 유일)';
COMMENT ON COLUMN agent_account_group.sort_order IS '그룹 표시 순서(0 부터, 작을수록 위)';

-- 2)
ALTER TABLE agent_account
  ADD COLUMN group_id BIGINT NULL REFERENCES agent_account_group(id) ON DELETE SET NULL;

-- 그룹이 지워질 때(SET NULL) 표 전체를 훑지 않도록.
CREATE INDEX idx_agent_account_group ON agent_account (group_id);

COMMENT ON COLUMN agent_account.group_id IS '소속 그룹(NULL = 그룹 없음, 그룹이 지워지면 NULL 로)';

-- 3)
ALTER TABLE agent_account_group ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_account_group FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_account_group_tenant_isolation ON agent_account_group
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_account_group TO app_tenant;
-- BIGSERIAL 시퀀스 사용 권한.
GRANT USAGE, SELECT ON SEQUENCE agent_account_group_id_seq TO app_tenant;
