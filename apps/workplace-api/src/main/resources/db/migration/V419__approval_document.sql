-- V419 (WP-3190): 결재 문서 — 문서(approval_document)·결재선 단계(approval_line_step)·이력(approval_history)·
-- 회사 접두 설정(approval_setting)·연도별 문서 순번(approval_doc_sequence).
-- 문서 한 행 + 단계 표 + 이력 표로 두어 「내 차례」·「결재 예정」·「내가 처리한 문서」 목록을 SQL 로 바로 거른다.
-- version 은 낙관적 잠금용 — 동시 처리 시 낡은 값이면 409.
--
-- expand-only: 새 표만 추가한다(옛 파드는 이 표를 모른다).
-- tenant_id·RLS·GRANT: V416(approval_form)과 같은 형 — 기본값은 GUC, FK, ENABLE+FORCE, USING+WITH CHECK, DELETE 포함.

-- ── 회사 접두 설정 — 테넌트당 한 행 ──
CREATE TABLE approval_setting (
  tenant_id  BIGINT       PRIMARY KEY DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                          REFERENCES tenant(id),
  doc_prefix VARCHAR(20)  NULL,
  updated_by BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ  NOT NULL DEFAULT now()
);

COMMENT ON TABLE  approval_setting IS '결재 회사 설정 — 문서 번호 접두(WP-3190)';
COMMENT ON COLUMN approval_setting.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN approval_setting.doc_prefix IS '문서 번호 접두(1~20자) — NULL 이면 기본 접두(회사 slug 대문자, 없으면 DOC)';
COMMENT ON COLUMN approval_setting.updated_by IS '마지막으로 고친 관리자(사용자가 지워지면 NULL)';
COMMENT ON COLUMN approval_setting.updated_at IS '마지막으로 고친 시각';

-- ── 연도별 문서 순번 ──
CREATE TABLE approval_doc_sequence (
  tenant_id   BIGINT  NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                      REFERENCES tenant(id),
  year        INT     NOT NULL,
  next_number INT     NOT NULL,
  PRIMARY KEY (tenant_id, year)
);

COMMENT ON TABLE  approval_doc_sequence IS '결재 문서 번호의 연도별 순번(WP-3190) — 상신 때 한 문장으로 원자적으로 올린다';
COMMENT ON COLUMN approval_doc_sequence.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN approval_doc_sequence.year IS '상신 시각의 회사 시간대 연도';
COMMENT ON COLUMN approval_doc_sequence.next_number IS '그 해에 마지막으로 내준 순번(새해 첫 상신 = 1)';

-- ── 결재 문서 ──
CREATE TABLE approval_document (
  id                 BIGSERIAL PRIMARY KEY,
  tenant_id          BIGINT        NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                                   REFERENCES tenant(id),
  form_id            BIGINT        NOT NULL REFERENCES approval_form(id),
  form_snapshot      JSONB         NULL,
  title              VARCHAR(200)  NOT NULL DEFAULT '',
  body               TEXT          NOT NULL DEFAULT '',
  field_values       JSONB         NOT NULL DEFAULT '{}'::jsonb,
  urgent             BOOLEAN       NOT NULL DEFAULT false,
  status             VARCHAR(16)   NOT NULL DEFAULT 'DRAFT',
  doc_number         VARCHAR(100)  NULL,
  drafter_id         BIGINT        NOT NULL REFERENCES "user"(id),
  draft_dept_id      BIGINT        NULL REFERENCES user_group(id) ON DELETE SET NULL,
  current_seq        INT           NULL,
  source_document_id BIGINT        NULL REFERENCES approval_document(id) ON DELETE SET NULL,
  version            INT           NOT NULL DEFAULT 0,
  submitted_at       TIMESTAMPTZ   NULL,
  completed_at       TIMESTAMPTZ   NULL,
  created_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT ck_approval_document_status
    CHECK (status IN ('DRAFT', 'IN_PROGRESS', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
  CONSTRAINT uq_approval_document_number UNIQUE (tenant_id, doc_number)
);

CREATE INDEX idx_approval_document_drafter_status ON approval_document (drafter_id, status);
CREATE INDEX idx_approval_document_status_dept ON approval_document (status, draft_dept_id);
CREATE INDEX idx_approval_document_source ON approval_document (source_document_id);

COMMENT ON TABLE  approval_document IS '결재 문서 — 임시 저장·상신·처리 상태를 한 행에 둔다(WP-3190)';
COMMENT ON COLUMN approval_document.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN approval_document.form_id IS '기안에 쓴 양식';
COMMENT ON COLUMN approval_document.form_snapshot IS '상신 때 복사한 양식 {formId, formVersion, name, builtInCode, fields} — 이후 양식을 고쳐도 문서는 그대로. 임시 저장은 NULL';
COMMENT ON COLUMN approval_document.title IS '제목(200자 이하) — 임시 저장은 빈 값 허용';
COMMENT ON COLUMN approval_document.body IS '본문';
COMMENT ON COLUMN approval_document.field_values IS '양식 칸 값 {칸 key: 값}';
COMMENT ON COLUMN approval_document.urgent IS '긴급 여부';
COMMENT ON COLUMN approval_document.status IS '상태 DRAFT·IN_PROGRESS·APPROVED·REJECTED·WITHDRAWN';
COMMENT ON COLUMN approval_document.doc_number IS '문서 번호 <접두>-<연도>-<순번> — 상신 때만 붙는다(DRAFT 는 NULL)';
COMMENT ON COLUMN approval_document.drafter_id IS '기안자';
COMMENT ON COLUMN approval_document.draft_dept_id IS '기안 부서(조직도 부서) — 부서가 지워지면 NULL';
COMMENT ON COLUMN approval_document.current_seq IS '지금 차례인 결재선 단계 순서(진행 중이 아니면 NULL)';
COMMENT ON COLUMN approval_document.source_document_id IS '재기안의 원문서 — 원문서가 지워지면 NULL';
COMMENT ON COLUMN approval_document.version IS '낙관적 잠금 버전';
COMMENT ON COLUMN approval_document.submitted_at IS '상신 시각';
COMMENT ON COLUMN approval_document.completed_at IS '승인·반려·회수로 끝난 시각';

ALTER TABLE approval_document ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_document FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_document_tenant_isolation ON approval_document
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- ── 결재선 단계 ──
CREATE TABLE approval_line_step (
  id          BIGSERIAL PRIMARY KEY,
  tenant_id   BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                           REFERENCES tenant(id),
  document_id BIGINT       NOT NULL REFERENCES approval_document(id) ON DELETE CASCADE,
  seq         INT          NOT NULL,
  kind        VARCHAR(16)  NOT NULL,
  user_id     BIGINT       NOT NULL REFERENCES "user"(id),
  state       VARCHAR(16)  NOT NULL DEFAULT 'WAITING',
  held        BOOLEAN      NOT NULL DEFAULT false,
  comment     TEXT         NULL,
  acted_at    TIMESTAMPTZ  NULL,
  CONSTRAINT uq_approval_line_step_seq UNIQUE (document_id, seq),
  CONSTRAINT ck_approval_line_step_kind CHECK (kind IN ('APPROVAL', 'AGREEMENT', 'REFERENCE')),
  CONSTRAINT ck_approval_line_step_state
    CHECK (state IN ('WAITING', 'CURRENT', 'APPROVED', 'AGREED', 'REJECTED', 'DISAGREED', 'REFERENCE'))
);

CREATE INDEX idx_approval_line_step_user_state ON approval_line_step (user_id, state);

COMMENT ON TABLE  approval_line_step IS '결재선 단계 — 임시 저장 때부터 같은 표에 둔다(WP-3190)';
COMMENT ON COLUMN approval_line_step.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN approval_line_step.document_id IS '문서(문서가 지워지면 함께 지운다)';
COMMENT ON COLUMN approval_line_step.seq IS '단계 순서(0부터)';
COMMENT ON COLUMN approval_line_step.kind IS '종류 APPROVAL(결재)·AGREEMENT(합의)·REFERENCE(참조)';
COMMENT ON COLUMN approval_line_step.user_id IS '단계 담당자';
COMMENT ON COLUMN approval_line_step.state IS '상태 WAITING·CURRENT·APPROVED·AGREED·REJECTED·DISAGREED·REFERENCE';
COMMENT ON COLUMN approval_line_step.held IS '보류 표시 — 같은 사람이 다시 승인·반려하면 false 로 돌아온다';
COMMENT ON COLUMN approval_line_step.comment IS '처리 의견';
COMMENT ON COLUMN approval_line_step.acted_at IS '처리 시각';

ALTER TABLE approval_line_step ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_line_step FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_line_step_tenant_isolation ON approval_line_step
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- ── 처리 이력 ──
CREATE TABLE approval_history (
  id          BIGSERIAL PRIMARY KEY,
  tenant_id   BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                           REFERENCES tenant(id),
  document_id BIGINT       NOT NULL REFERENCES approval_document(id) ON DELETE CASCADE,
  actor_id    BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  action      VARCHAR(16)  NOT NULL,
  step_seq    INT          NULL,
  comment     TEXT         NULL,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT ck_approval_history_action
    CHECK (action IN ('SUBMIT', 'APPROVE', 'AGREE', 'DISAGREE', 'REJECT', 'HOLD', 'WITHDRAW', 'REDRAFT'))
);

CREATE INDEX idx_approval_history_document ON approval_history (document_id, id);

COMMENT ON TABLE  approval_history IS '결재 문서 처리 이력(WP-3190)';
COMMENT ON COLUMN approval_history.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN approval_history.document_id IS '문서(문서가 지워지면 함께 지운다)';
COMMENT ON COLUMN approval_history.actor_id IS '처리한 사람(사용자가 지워지면 NULL)';
COMMENT ON COLUMN approval_history.action IS '동작 SUBMIT·APPROVE·AGREE·DISAGREE·REJECT·HOLD·WITHDRAW·REDRAFT';
COMMENT ON COLUMN approval_history.step_seq IS '처리한 결재선 단계 순서(해당 없으면 NULL)';
COMMENT ON COLUMN approval_history.comment IS '의견';
COMMENT ON COLUMN approval_history.created_at IS '처리 시각';

ALTER TABLE approval_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_history FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_history_tenant_isolation ON approval_history
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

ALTER TABLE approval_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_setting_tenant_isolation ON approval_setting
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

ALTER TABLE approval_doc_sequence ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_doc_sequence FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_doc_sequence_tenant_isolation ON approval_doc_sequence
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON approval_setting, approval_doc_sequence, approval_document,
  approval_line_step, approval_history TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE approval_document_id_seq, approval_line_step_id_seq,
  approval_history_id_seq TO app_tenant;
