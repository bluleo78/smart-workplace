-- V368 (WP-2340): 이슈 개발 연결(issue_dev_link)과 프로젝트별 GitLab 동기화 상태(project_dev_sync).
--
-- GitLab 의 브랜치·커밋·MR 을 이슈 키(예: WP-123)로 찾아 이슈에 연결해 두는 테이블과, 프로젝트마다 마지막 동기화 시각·오류를 남기는
-- 테이블을 더한다. 새 테이블만 더한다(롤링 배포 호환 — 구 코드는 이 테이블을 모른다).
--
-- 테넌트 테이블 — V260(agent_repo_credential)의 RLS 패턴(tenant_id 기본값 GUC, FK, ENABLE+FORCE RLS, USING+WITH CHECK 정책).
--   issue_dev_link
--     - kind: BRANCH | COMMIT | MR. external_id: 브랜치 이름·커밋 sha·MR iid 문자열.
--     - state: MR 만 OPENED | MERGED | CLOSED(그 밖의 종류는 NULL).
--     - occurred_at: 커밋 일시·MR 갱신 일시·브랜치 마지막 커밋 일시.
--     - 같은 이슈에 같은 (kind, external_id) 는 한 행(UNIQUE) — 동기화가 upsert 한다.
--   project_dev_sync
--     - 프로젝트당 한 행(project_id PK). enabled 로 동기화를 끄고 켠다.
--     - last_synced_at: 마지막 성공 시각, last_attempt_at: 마지막 시도 시각, last_error: 마지막 실패 사유.
--     - synced_repository_url: 마지막 성공 때 읽은 저장소 주소. 프로젝트의 저장소 주소가 바뀌면(NULL 이 아닌데 다름) 옛 저장소의
--       연결·커서를 버리고 처음부터 다시 읽는 데 쓴다(NULL 이면 아직 모름 — 초기화 없이 현재 값만 채운다).

CREATE TABLE issue_dev_link (
  id              BIGSERIAL    PRIMARY KEY,
  tenant_id       BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint,
  project_id      BIGINT       NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  issue_id        BIGINT       NOT NULL REFERENCES issue(id) ON DELETE CASCADE,
  kind            VARCHAR(8)   NOT NULL CHECK (kind IN ('BRANCH', 'COMMIT', 'MR')),
  external_id     VARCHAR(255) NOT NULL,
  title           TEXT,
  author          VARCHAR(255),
  url             TEXT,
  state           VARCHAR(16),
  source_branch   VARCHAR(255),
  target_branch   VARCHAR(255),
  pipeline_status VARCHAR(32),
  occurred_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT fk_issue_dev_link_tenant FOREIGN KEY (tenant_id) REFERENCES tenant(id),
  CONSTRAINT uq_issue_dev_link UNIQUE (issue_id, kind, external_id)
);
CREATE INDEX idx_issue_dev_link_issue_kind ON issue_dev_link(issue_id, kind);
CREATE INDEX idx_issue_dev_link_project_kind ON issue_dev_link(project_id, kind);

ALTER TABLE issue_dev_link ENABLE ROW LEVEL SECURITY;
ALTER TABLE issue_dev_link FORCE ROW LEVEL SECURITY;
CREATE POLICY issue_dev_link_tenant_isolation ON issue_dev_link
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

CREATE TABLE project_dev_sync (
  project_id      BIGINT       PRIMARY KEY REFERENCES project(id) ON DELETE CASCADE,
  tenant_id       BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint,
  enabled         BOOLEAN      NOT NULL DEFAULT TRUE,
  last_synced_at  TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ,
  last_error      TEXT,
  synced_repository_url TEXT,
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
  CONSTRAINT fk_project_dev_sync_tenant FOREIGN KEY (tenant_id) REFERENCES tenant(id)
);

ALTER TABLE project_dev_sync ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_dev_sync FORCE ROW LEVEL SECURITY;
CREATE POLICY project_dev_sync_tenant_isolation ON project_dev_sync
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
