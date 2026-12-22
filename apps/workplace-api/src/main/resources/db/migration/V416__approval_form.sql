-- V416 (WP-3189): 결재 양식(approval_form) — 관리자가 만들고 구성원이 고르는 결재 문서 틀.
-- 칸(fields)·기본 결재선 규칙(default_line)은 JSONB 로 한 행에 담는다. built_in_code 가 있으면 기본 양식 5개(기안서·휴가·지출·구매·출장).
-- version 은 낙관적 잠금용 — 동시 수정 시 낡은 값으로 저장하면 409.
--
-- expand-only: 새 표와 새 권한만 추가한다(옛 파드는 이 표를 모른다).
-- tenant_id·RLS·GRANT: V414(company_holiday)와 같은 형 — 기본값은 GUC, FK, ENABLE+FORCE, USING+WITH CHECK, DELETE 포함.

CREATE TABLE approval_form (
  id            BIGSERIAL PRIMARY KEY,
  tenant_id     BIGINT        NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  built_in_code VARCHAR(40)   NULL,
  name          VARCHAR(100)  NOT NULL,
  description   VARCHAR(500)  NULL,
  body_template TEXT          NOT NULL DEFAULT '',
  fields        JSONB         NOT NULL DEFAULT '[]'::jsonb,
  default_line  JSONB         NOT NULL DEFAULT '{"orgApprovers":true,"steps":[]}'::jsonb,
  enabled       BOOLEAN       NOT NULL DEFAULT true,
  sort_order    INT           NOT NULL DEFAULT 0,
  version       INT           NOT NULL DEFAULT 0,
  created_by    BIGINT        NULL REFERENCES "user"(id) ON DELETE SET NULL,
  updated_by    BIGINT        NULL REFERENCES "user"(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT uq_approval_form_built_in UNIQUE (tenant_id, built_in_code)
);

COMMENT ON TABLE  approval_form IS '결재 양식 — 관리자가 칸·기본 결재선을 정의, 구성원이 기안할 때 고른다(WP-3189)';
COMMENT ON COLUMN approval_form.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN approval_form.built_in_code IS '기본 양식 코드(DRAFT·LEAVE·EXPENSE·PURCHASE·TRIP) — 직접 만든 양식은 NULL';
COMMENT ON COLUMN approval_form.name IS '양식 이름(100자 이하)';
COMMENT ON COLUMN approval_form.description IS '양식 설명(500자 이하)';
COMMENT ON COLUMN approval_form.body_template IS '본문 기본 글';
COMMENT ON COLUMN approval_form.fields IS '칸 정의 배열 [{key,label,type,required,options,help}]';
COMMENT ON COLUMN approval_form.default_line IS '기본 결재선 규칙 {orgApprovers, steps[]}';
COMMENT ON COLUMN approval_form.enabled IS '사용 여부 — false 면 구성원 목록·단건에서 빠진다';
COMMENT ON COLUMN approval_form.sort_order IS '목록 정렬값';
COMMENT ON COLUMN approval_form.version IS '낙관적 잠금 버전';
COMMENT ON COLUMN approval_form.created_by IS '만든 관리자(사용자가 지워지면 NULL)';
COMMENT ON COLUMN approval_form.updated_by IS '마지막으로 고친 관리자(사용자가 지워지면 NULL)';

ALTER TABLE approval_form ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_form FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_form_tenant_isolation ON approval_form
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON approval_form TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE approval_form_id_seq TO app_tenant;

-- ── 기본 양식 5개 — 모든 테넌트에(Flyway 롤은 BYPASSRLS 라 tenant_id 를 명시). 값은 ApprovalFormBuiltIns 와 같아야 한다. ──
INSERT INTO approval_form (tenant_id, built_in_code, name, description, body_template, fields, sort_order)
SELECT t.id, v.code, v.name, v.description, v.body_template, v.fields, v.sort_order
FROM tenant t
CROSS JOIN (VALUES
  ('DRAFT', '기안서', '일반 업무 기안', E'1. 목적\n\n2. 내용\n\n3. 기타\n', $json$[]$json$::jsonb, 1),
  ('LEAVE', '휴가 신청서', '휴가·반차·경조사 신청', '', $json$[{"key":"leave_type","label":"휴가 종류","type":"SELECT","required":true,"options":["연차","반차(오전)","반차(오후)","병가","경조사","기타"]},{"key":"period","label":"기간","type":"DATE_RANGE","required":true},{"key":"reason","label":"사유","type":"TEXTAREA","required":true},{"key":"contact","label":"비상 연락처","type":"TEXT","required":false}]$json$::jsonb, 2),
  ('EXPENSE', '지출 결의서', '업무 지출 결의', '', $json$[{"key":"spent_on","label":"지출일","type":"DATE","required":true},{"key":"amount","label":"금액","type":"MONEY","required":true},{"key":"category","label":"항목","type":"SELECT","required":true,"options":["식대","교통비","소모품","접대비","교육비","기타"]},{"key":"purpose","label":"용도","type":"TEXTAREA","required":true}]$json$::jsonb, 3),
  ('PURCHASE', '구매 요청서', '물품·서비스 구매 요청', '', $json$[{"key":"item","label":"품목","type":"TEXT","required":true},{"key":"quantity","label":"수량","type":"NUMBER","required":true},{"key":"amount","label":"금액","type":"MONEY","required":true},{"key":"needed_by","label":"필요한 날","type":"DATE","required":false},{"key":"reason","label":"사유","type":"TEXTAREA","required":true}]$json$::jsonb, 4),
  ('TRIP', '출장 신청서', '출장 신청', '', $json$[{"key":"destination","label":"출장지","type":"TEXT","required":true},{"key":"period","label":"기간","type":"DATE_RANGE","required":true},{"key":"purpose","label":"목적","type":"TEXTAREA","required":true},{"key":"companions","label":"동행자","type":"USER","required":false},{"key":"budget","label":"예상 경비","type":"MONEY","required":false}]$json$::jsonb, 5)
) AS v(code, name, description, body_template, fields, sort_order)
ON CONFLICT (tenant_id, built_in_code) DO NOTHING;

-- ── 권한 approval:use(ADMIN·USER·AGENT)·approval_form:manage(ADMIN) — 모든 테넌트의 시스템 역할에 부여(V414 패턴) ──
INSERT INTO permission (code, description, category) VALUES
  ('approval:use', '전자결재 사용(기안·결재·조회)', 'approval'),
  ('approval_form:manage', '결재 양식 관리', 'approval')
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permission (role_id, permission_id, tenant_id)
SELECT r.id, p.id, r.tenant_id
FROM role r
JOIN permission p ON p.code IN ('approval:use', 'approval_form:manage')
WHERE r.name = 'ADMIN'
  AND r.is_system = true
  AND NOT EXISTS (
    SELECT 1 FROM role_permission rp WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );

INSERT INTO role_permission (role_id, permission_id, tenant_id)
SELECT r.id, p.id, r.tenant_id
FROM role r
JOIN permission p ON p.code = 'approval:use'
WHERE r.name IN ('USER', 'AGENT')
  AND r.is_system = true
  AND NOT EXISTS (
    SELECT 1 FROM role_permission rp WHERE rp.role_id = r.id AND rp.permission_id = p.id
  );
