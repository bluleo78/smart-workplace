-- WP-2310: 이슈 템플릿 — 유형별 본문 템플릿(마크다운)과 기본 라벨·우선순위.
-- 한 유형에 여러 개 둘 수 있고(예: 버그 → 기능 결함 / 성능 결함) 유형마다 「기본」 하나가 새 이슈 창에서 자동으로 골라진다.
-- 새 표만 더하는 expand 단계라 옛 코드는 이 표를 몰라도 그대로 돈다.
CREATE TABLE issue_template (
  id               BIGSERIAL PRIMARY KEY,
  tenant_id        BIGINT       NOT NULL
                     DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                     REFERENCES tenant(id),
  project_id       BIGINT       NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  -- 유형을 지우면 그 유형의 템플릿도 함께 지운다(완료 기준 7).
  type_id          BIGINT       NOT NULL REFERENCES issue_type_def(id) ON DELETE CASCADE,
  name             VARCHAR(60)  NOT NULL,
  body             TEXT         NOT NULL DEFAULT '',
  -- null 이면 우선순위를 채우지 않는다. 값은 IssuePriorities 와 같은 5단계(V211 CHECK 와 같은 집합).
  default_priority VARCHAR(16)  CHECK (default_priority IN ('HIGHEST', 'HIGH', 'MID', 'LOW', 'LOWEST')),
  is_default       BOOLEAN      NOT NULL DEFAULT false,
  position         INT          NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),
  -- 같은 유형 안에서 이름은 겹치지 않는다(대소문자 무시 검사는 서비스가 한다).
  CONSTRAINT uq_issue_template_name UNIQUE (project_id, type_id, name)
);

CREATE INDEX idx_issue_template_tenant ON issue_template (tenant_id);
CREATE INDEX idx_issue_template_type ON issue_template (type_id, position, id);
-- 유형마다 기본은 하나 — 서비스가 새 기본을 저장하기 전에 기존 기본을 내리지만, 동시 요청도 DB 가 막는다.
CREATE UNIQUE INDEX uq_issue_template_default ON issue_template (type_id) WHERE is_default;

COMMENT ON TABLE  issue_template IS '이슈 템플릿 — 유형별 본문(마크다운)·기본 우선순위. 기본 라벨은 issue_template_label';
COMMENT ON COLUMN issue_template.id IS '행 ID';
COMMENT ON COLUMN issue_template.tenant_id IS '테넌트(RLS 기준, 세션 GUC 기본값)';
COMMENT ON COLUMN issue_template.project_id IS '소속 프로젝트(프로젝트가 지워지면 함께 지워짐)';
COMMENT ON COLUMN issue_template.type_id IS '템플릿이 속한 이슈 유형(유형이 지워지면 함께 지워짐)';
COMMENT ON COLUMN issue_template.name IS '템플릿 이름(같은 유형 안에서 고유)';
COMMENT ON COLUMN issue_template.body IS '이슈 본문에 채울 마크다운';
COMMENT ON COLUMN issue_template.default_priority IS '기본 우선순위(null 이면 채우지 않음)';
COMMENT ON COLUMN issue_template.is_default IS '이 유형의 기본 템플릿 여부(유형마다 하나)';
COMMENT ON COLUMN issue_template.position IS '같은 유형 안의 표시 순서';
COMMENT ON COLUMN issue_template.created_at IS '만든 시각';
COMMENT ON COLUMN issue_template.updated_at IS '마지막으로 고친 시각';

-- 기본 라벨 연결 — 라벨이나 템플릿이 지워지면 연결도 함께 사라져 템플릿에 없는 라벨이 남지 않는다.
CREATE TABLE issue_template_label (
  template_id BIGINT      NOT NULL REFERENCES issue_template(id) ON DELETE CASCADE,
  label_id    BIGINT      NOT NULL REFERENCES label(id) ON DELETE CASCADE,
  tenant_id   BIGINT      NOT NULL
                DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                REFERENCES tenant(id),
  PRIMARY KEY (template_id, label_id)
);

CREATE INDEX idx_issue_template_label_tenant ON issue_template_label (tenant_id);
-- 라벨이 지워질 때(CASCADE) 표 전체를 훑지 않도록.
CREATE INDEX idx_issue_template_label_label ON issue_template_label (label_id);

COMMENT ON TABLE  issue_template_label IS '이슈 템플릿의 기본 라벨 연결';
COMMENT ON COLUMN issue_template_label.template_id IS '템플릿(지워지면 함께 지워짐)';
COMMENT ON COLUMN issue_template_label.label_id IS '기본으로 붙일 라벨(지워지면 함께 지워짐)';
COMMENT ON COLUMN issue_template_label.tenant_id IS '테넌트(RLS 기준, 세션 GUC 기본값)';

-- RLS: V358 과 같은 형(NULLIF fail-closed). app_tenant 런타임에 FORCE, 소유자 app 은 BYPASSRLS.
ALTER TABLE issue_template ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_template FORCE ROW LEVEL SECURITY;
CREATE POLICY issue_template_tenant_isolation ON issue_template
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON issue_template TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE issue_template_id_seq TO app_tenant;

ALTER TABLE issue_template_label ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_template_label FORCE ROW LEVEL SECURITY;
CREATE POLICY issue_template_label_tenant_isolation ON issue_template_label
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON issue_template_label TO app_tenant;
