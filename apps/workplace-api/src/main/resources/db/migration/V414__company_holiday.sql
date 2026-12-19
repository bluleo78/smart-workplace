-- V414 (WP-3037): 회사 휴무일(company_holiday) — 관리자가 등록하는 워크스페이스별 휴무일.
-- 건너뛰기를 켠 실행 일정(WP-3036)이 공휴일 표(public_holiday)에 더해 이 표의 날도 건너뛴다.
-- yearly=true 면 holiday_date 의 월·일이 매년 반복되는 휴무일(창립기념일 등), false 면 그 날짜 하루뿐이다.
--
-- expand-only: 새 표와 새 권한만 추가한다(옛 파드는 이 표를 모른다).
-- tenant_id·RLS·GRANT: V408(agent_account_model_probe)과 같은 형 — 기본값은 GUC, FK, ENABLE+FORCE, USING+WITH CHECK, DELETE 포함.

CREATE TABLE company_holiday (
  id           BIGSERIAL PRIMARY KEY,
  tenant_id    BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                            REFERENCES tenant(id),
  holiday_date DATE         NOT NULL,
  name         VARCHAR(50)  NOT NULL,
  yearly       BOOLEAN      NOT NULL DEFAULT false,
  created_by   BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT uq_company_holiday_date UNIQUE (tenant_id, holiday_date)
);

COMMENT ON TABLE  company_holiday IS '회사 휴무일 — 관리자가 등록, 실행 일정의 건너뛰기가 공휴일과 함께 건너뛴다(WP-3037)';
COMMENT ON COLUMN company_holiday.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN company_holiday.holiday_date IS '휴무일 날짜 — yearly 면 월·일만 뜻이 있다(등록한 해의 날짜를 그대로 보관)';
COMMENT ON COLUMN company_holiday.name IS '휴무일 이름(50자 이하) — 건너뜀 글에 「회사 휴무일 건너뜀(이름)」으로 보인다';
COMMENT ON COLUMN company_holiday.yearly IS '매년 같은 월·일에 반복';
COMMENT ON COLUMN company_holiday.created_by IS '등록한 관리자(사용자가 지워지면 NULL)';
COMMENT ON COLUMN company_holiday.created_at IS '등록 시각';

ALTER TABLE company_holiday ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_holiday FORCE ROW LEVEL SECURITY;
CREATE POLICY company_holiday_tenant_isolation ON company_holiday
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON company_holiday TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE company_holiday_id_seq TO app_tenant;

-- ── 권한 holiday:manage — 모든 테넌트의 시스템 ADMIN 역할에 부여(V214 패턴) ──
INSERT INTO permission (code, description, category)
VALUES ('holiday:manage', '회사 휴무일 관리', 'calendar')
ON CONFLICT (code) DO NOTHING;

-- role/role_permission 은 RLS ENABLE(미-FORCE) — Flyway 소유자 롤은 BYPASSRLS. tenant_id 는 role 에서 가져와 명시.
INSERT INTO role_permission (role_id, permission_id, tenant_id)
SELECT r.id, p.id, r.tenant_id
FROM role r
JOIN permission p ON p.code = 'holiday:manage'
WHERE r.name = 'ADMIN'
  AND r.is_system = true
  AND NOT EXISTS (
    SELECT 1 FROM role_permission rp WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );
