-- 결재 문서 첨부(WP-3193) — 파일 본문·메타는 file 테이블, 여기는 어느 문서에 몇 번째로 붙었는지만 둔다.
-- 파일 수명은 file.expires_at 으로 다룬다: 뺀 파일은 만료를 걸고 행을 지운다.
CREATE TABLE approval_document_attachment (
  file_id        BIGINT       PRIMARY KEY REFERENCES file(id) ON DELETE CASCADE,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  document_id    BIGINT       NOT NULL REFERENCES approval_document(id) ON DELETE CASCADE,
  position       INTEGER      NOT NULL,
  attached_by    BIGINT       NULL REFERENCES "user"(id) ON DELETE SET NULL,
  attached_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
COMMENT ON TABLE approval_document_attachment IS '결재 문서 첨부 파일 (WP-3193)';
CREATE INDEX idx_approval_document_attachment_tenant ON approval_document_attachment (tenant_id);
CREATE INDEX idx_approval_document_attachment_document ON approval_document_attachment (document_id);
CREATE INDEX idx_approval_document_attachment_attached_by ON approval_document_attachment (attached_by);
ALTER TABLE approval_document_attachment ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_document_attachment FORCE ROW LEVEL SECURITY;
CREATE POLICY approval_document_attachment_tenant_isolation ON approval_document_attachment
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON approval_document_attachment TO app_tenant;
