-- V416 (WP-3175): AI 비서 웹 검색 설정.
--  1) workspace_ai_setting — 워크스페이스(테넌트)당 1행의 AI 설정. 지금은 관리자가 정하는 「웹 검색 허용」 하나.
--     행이 없으면 허용(true)으로 본다 — 공용 비서 지정(workspace_assistant)과 따로 둬서 공용 비서를 해제해도 값이 남는다.
--  2) "user".ai_web_search_enabled — 구성원 개인 스위치(기본 꺼짐). 관리자가 막았다 다시 허용해도 켜 둔 값이 그대로 돌아온다.
--
-- expand-only: 새 표와 기본값 있는 새 열만 더한다(옛 파드는 모른다).
-- tenant_id·RLS 는 workspace_assistant(V65·V66)와 같은 형 — 기본값은 GUC, ENABLE+FORCE, USING+WITH CHECK.

CREATE TABLE workspace_ai_setting (
  tenant_id          BIGINT      PRIMARY KEY DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                                 REFERENCES tenant(id),
  web_search_allowed BOOLEAN     NOT NULL DEFAULT true,
  -- 마지막으로 바꾼 사용자 행이 지워져도(AGENT 계정 하드 삭제 등) 설정은 남도록 SET NULL.
  updated_by         BIGINT      REFERENCES "user"(id) ON DELETE SET NULL,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE  workspace_ai_setting IS '워크스페이스 AI 설정(테넌트당 1행) — 관리자가 정하는 AI 비서 웹 검색 허용(WP-3175)';
COMMENT ON COLUMN workspace_ai_setting.tenant_id IS '워크스페이스(RLS 기준·PK)';
COMMENT ON COLUMN workspace_ai_setting.web_search_allowed IS '구성원이 AI 비서 웹 검색을 켤 수 있는지 — 행이 없으면 허용으로 본다';
COMMENT ON COLUMN workspace_ai_setting.updated_by IS '마지막으로 바꾼 관리자';

ALTER TABLE workspace_ai_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_ai_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_ai_setting_tenant_isolation ON workspace_ai_setting
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON workspace_ai_setting TO app_tenant;

-- 개인 웹 검색 스위치 — 기본 꺼짐(켜기는 구성원이 직접 정한다).
ALTER TABLE "user" ADD COLUMN ai_web_search_enabled BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN "user".ai_web_search_enabled IS 'AI 비서 웹 검색 개인 스위치(기본 꺼짐) — 관리자 허용과 둘 다 켜져야 쓴다(WP-3175)';
