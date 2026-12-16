-- V395: 에이전트 목록 순서(WP-2915) — 관리자가 에이전트 「목록」 탭의 순서를 정한다. 순서는 워크스페이스(테넌트)마다 하나다.
--
-- 1) agent_list_position — (워크스페이스, 에이전트) 마다 한 행. 한 에이전트가 여러 워크스페이스에 속해도 순서는 워크스페이스별로
--    따로 저장한다(PK 가 (tenant_id, agent_user_id)). 에이전트가 완전히 삭제되면 행도 CASCADE 로 사라져 다음 순서 저장이 어긋나지 않는다.
--    행이 없는 에이전트(새로 만든 에이전트·롤링 배포 중 구 파드가 만든 에이전트)는 목록에서 NULLS LAST 로 맨 끝에 id 순으로 놓인다.
-- 2) 기존 에이전트 백필 — 워크스페이스마다 지금 목록 순서(이름순, id 순) 그대로 0 부터 매긴다. 개인 비서(username 접두어
--    __assistant_u)는 순서 저장 대상이 아니라 뺀다. GUC 없이 도는 테넌트 무관 단일 INSERT 다(Flyway 소유자 롤은 BYPASSRLS, V392 와 같은 전제).
-- 3) RLS — V332 와 같은 형(NULLIF fail-closed).

-- 1)
CREATE TABLE agent_list_position (
  tenant_id     BIGINT NOT NULL REFERENCES tenant(id),
  agent_user_id BIGINT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  sort_order    BIGINT NOT NULL,
  PRIMARY KEY (tenant_id, agent_user_id)
);

-- 에이전트가 지워질 때(CASCADE) 표 전체를 훑지 않도록.
CREATE INDEX idx_agent_list_position_agent ON agent_list_position (agent_user_id);

COMMENT ON TABLE  agent_list_position IS '에이전트 목록 표시 순서 — 워크스페이스·에이전트마다 한 행';
COMMENT ON COLUMN agent_list_position.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN agent_list_position.agent_user_id IS '에이전트(AGENT 유저, 삭제되면 함께 지워짐)';
COMMENT ON COLUMN agent_list_position.sort_order IS '표시 순서(0 부터, 작을수록 위)';

-- 2)
INSERT INTO agent_list_position (tenant_id, agent_user_id, sort_order)
SELECT m.tenant_id,
       u.id,
       row_number() OVER (PARTITION BY m.tenant_id ORDER BY u.name, u.id) - 1
  FROM membership m
  JOIN "user" u ON u.id = m.user_id
 WHERE u.kind = 'AGENT'
   AND u.username NOT LIKE '\_\_assistant\_u%';

-- 3)
ALTER TABLE agent_list_position ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_list_position FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_list_position_tenant_isolation ON agent_list_position
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_list_position TO app_tenant;
