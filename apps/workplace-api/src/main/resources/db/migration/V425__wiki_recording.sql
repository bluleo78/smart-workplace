-- V424 (WP-3231): 노트 페이지 녹음 — 올린 녹음을 변환·전사해 전문과 회의록을 만드는 표와 워크스페이스 설정.
--
-- 1) wiki_recording — 녹음 한 건(올리기 → 변환 → 전사 → 준비됨). lease_until 로 여러 파드 중 하나만 처리한다.
-- 2) wiki_recording_segment — 녹음을 이루는 소리 조각(file 행).
-- 3) wiki_recording_utterance / wiki_recording_speaker — 전문(발화)과 화자 이름.
-- 4) wiki_minutes_job — 녹음으로 회의록을 만드는 작업. 노트마다 진행 중(RUNNING·GENERATED)은 하나.
-- 5) tenant 설정 — 기능 켬(기본 꺼짐)·소리 보관 기간(기본 90일, NULL = 계속 보관).
--
-- expand-only: 새 표와 기본값 있는 열만 추가한다(옛 파드는 모른다).
-- tenant_id·RLS·GRANT: V414(company_holiday)와 같은 형 — 기본값은 GUC, ENABLE+FORCE, USING+WITH CHECK, DELETE 포함.

-- 1)
CREATE TABLE wiki_recording (
  id                   BIGSERIAL PRIMARY KEY,
  tenant_id            BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                                    REFERENCES tenant(id),
  page_id              BIGINT       NOT NULL REFERENCES wiki_page(id) ON DELETE CASCADE,
  created_by           BIGINT       NOT NULL REFERENCES "user"(id),
  started_at           TIMESTAMPTZ  NOT NULL,
  started_at_confirmed BOOLEAN      NOT NULL DEFAULT false,
  duration_ms          BIGINT       NULL,
  status               VARCHAR(16)  NOT NULL
                                    CHECK (status IN ('UPLOADING','CONVERTING','TRANSCRIBING','READY','FAILED')),
  failed_stage         VARCHAR(16)  NULL,
  error_code           VARCHAR(40)  NULL,
  attempts             INT          NOT NULL DEFAULT 0,
  lease_until          TIMESTAMPTZ  NULL,
  engine               VARCHAR(40)  NULL,
  engine_job_id        VARCHAR(200) NULL,
  engine_submit_no     INT          NOT NULL DEFAULT 0,
  engine_waiting_since TIMESTAMPTZ  NULL,
  engine_submitted_at  TIMESTAMPTZ  NULL,
  diarized             BOOLEAN      NOT NULL DEFAULT false,
  file_name            TEXT         NOT NULL,
  total_bytes          BIGINT       NOT NULL,
  received_bytes       BIGINT       NOT NULL DEFAULT 0,
  source_file_id       BIGINT       NULL REFERENCES file(id) ON DELETE SET NULL,
  ready_at             TIMESTAMPTZ  NULL,
  audio_deleted_at     TIMESTAMPTZ  NULL,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX idx_wiki_recording_page ON wiki_recording (page_id, started_at, id);
-- file 행이 지워질 때(SET NULL)와 바인딩 조회가 표 전체를 훑지 않도록.
CREATE INDEX idx_wiki_recording_source_file ON wiki_recording (source_file_id);
-- 스케줄러가 주울 진행 중 녹음.
CREATE INDEX idx_wiki_recording_pending ON wiki_recording (updated_at)
  WHERE status IN ('CONVERTING','TRANSCRIBING');

COMMENT ON TABLE  wiki_recording IS '노트 페이지의 회의 녹음(WP-3231)';
COMMENT ON COLUMN wiki_recording.status IS 'UPLOADING → CONVERTING → TRANSCRIBING → READY, 실패는 FAILED';
COMMENT ON COLUMN wiki_recording.lease_until IS '처리 선점 만료 시각 — 지나면 다른 파드가 다시 잡는다';
COMMENT ON COLUMN wiki_recording.engine_submitted_at IS '지금 엔진 작업(engine_job_id)을 접수한 시각 — 끝나지 않는 작업을 끊는 기준';
COMMENT ON COLUMN wiki_recording.source_file_id IS '올린 원본 파일(m4a 변환 뒤 지운다)';

-- 2)
CREATE TABLE wiki_recording_segment (
  id           BIGSERIAL PRIMARY KEY,
  tenant_id    BIGINT NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                      REFERENCES tenant(id),
  recording_id BIGINT NOT NULL REFERENCES wiki_recording(id) ON DELETE CASCADE,
  seq          INT    NOT NULL,
  offset_ms    BIGINT NOT NULL,
  duration_ms  BIGINT NOT NULL,
  file_id      BIGINT NULL REFERENCES file(id) ON DELETE SET NULL,
  CONSTRAINT uq_wiki_recording_segment_seq UNIQUE (recording_id, seq)
);

CREATE INDEX idx_wiki_recording_segment_file ON wiki_recording_segment (file_id);

COMMENT ON TABLE wiki_recording_segment IS '녹음의 소리 조각(순번·시작 위치·길이·파일)';

-- 3)
CREATE TABLE wiki_recording_utterance (
  tenant_id    BIGINT NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                      REFERENCES tenant(id),
  recording_id BIGINT NOT NULL REFERENCES wiki_recording(id) ON DELETE CASCADE,
  seq          INT    NOT NULL,
  start_ms     BIGINT NOT NULL,
  end_ms       BIGINT NOT NULL,
  speaker_no   INT    NULL,
  text         TEXT   NOT NULL,
  PRIMARY KEY (recording_id, seq)
);

COMMENT ON TABLE wiki_recording_utterance IS '녹음 전문의 발화 한 줄';

CREATE TABLE wiki_recording_speaker (
  tenant_id    BIGINT      NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                           REFERENCES tenant(id),
  recording_id BIGINT      NOT NULL REFERENCES wiki_recording(id) ON DELETE CASCADE,
  speaker_no   INT         NOT NULL,
  name         VARCHAR(80) NOT NULL,
  user_id      BIGINT      NULL REFERENCES "user"(id) ON DELETE SET NULL,
  PRIMARY KEY (recording_id, speaker_no)
);

CREATE INDEX idx_wiki_recording_speaker_user ON wiki_recording_speaker (user_id);

COMMENT ON TABLE wiki_recording_speaker IS '녹음의 화자 번호에 붙인 이름';

-- 4)
CREATE TABLE wiki_minutes_job (
  id            BIGSERIAL PRIMARY KEY,
  tenant_id     BIGINT      NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                            REFERENCES tenant(id),
  page_id       BIGINT      NOT NULL REFERENCES wiki_page(id) ON DELETE CASCADE,
  requested_by  BIGINT      NOT NULL REFERENCES "user"(id),
  mode          VARCHAR(8)  NOT NULL CHECK (mode IN ('FILL','ADD','REPLACE')),
  status        VARCHAR(12) NOT NULL
                            CHECK (status IN ('RUNNING','GENERATED','APPLIED','UNDONE','FAILED')),
  recording_ids BIGINT[]    NOT NULL,
  items         JSONB       NULL,
  fact_lines    JSONB       NULL,
  base_body     TEXT        NULL,
  new_body      TEXT        NULL,
  error_code    VARCHAR(40) NULL,
  attempts      INT         NOT NULL DEFAULT 0,
  lease_until   TIMESTAMPTZ NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at   TIMESTAMPTZ NULL
);

CREATE INDEX idx_wiki_minutes_job_page ON wiki_minutes_job (page_id);
-- 한 노트에 진행 중 회의록 작업은 하나(동시 요청도 DB 가 막는다).
CREATE UNIQUE INDEX ux_wiki_minutes_job_active ON wiki_minutes_job (page_id)
  WHERE status IN ('RUNNING','GENERATED');

COMMENT ON TABLE wiki_minutes_job IS '녹음으로 회의록을 만드는 작업(WP-3231)';

-- RLS·GRANT. 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
ALTER TABLE wiki_recording ENABLE ROW LEVEL SECURITY;
ALTER TABLE wiki_recording FORCE ROW LEVEL SECURITY;
CREATE POLICY wiki_recording_tenant_isolation ON wiki_recording
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON wiki_recording TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE wiki_recording_id_seq TO app_tenant;

ALTER TABLE wiki_recording_segment ENABLE ROW LEVEL SECURITY;
ALTER TABLE wiki_recording_segment FORCE ROW LEVEL SECURITY;
CREATE POLICY wiki_recording_segment_tenant_isolation ON wiki_recording_segment
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON wiki_recording_segment TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE wiki_recording_segment_id_seq TO app_tenant;

ALTER TABLE wiki_recording_utterance ENABLE ROW LEVEL SECURITY;
ALTER TABLE wiki_recording_utterance FORCE ROW LEVEL SECURITY;
CREATE POLICY wiki_recording_utterance_tenant_isolation ON wiki_recording_utterance
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON wiki_recording_utterance TO app_tenant;

ALTER TABLE wiki_recording_speaker ENABLE ROW LEVEL SECURITY;
ALTER TABLE wiki_recording_speaker FORCE ROW LEVEL SECURITY;
CREATE POLICY wiki_recording_speaker_tenant_isolation ON wiki_recording_speaker
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON wiki_recording_speaker TO app_tenant;

ALTER TABLE wiki_minutes_job ENABLE ROW LEVEL SECURITY;
ALTER TABLE wiki_minutes_job FORCE ROW LEVEL SECURITY;
CREATE POLICY wiki_minutes_job_tenant_isolation ON wiki_minutes_job
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
GRANT SELECT, INSERT, UPDATE, DELETE ON wiki_minutes_job TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE wiki_minutes_job_id_seq TO app_tenant;

-- 5) 워크스페이스 설정(tenant 는 RLS 비대상 — 조회·갱신은 id 를 명시한다).
ALTER TABLE tenant
  ADD COLUMN wiki_recording_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN wiki_recording_retention_days INT NULL DEFAULT 90
    CHECK (wiki_recording_retention_days IN (30, 90, 365));

COMMENT ON COLUMN tenant.wiki_recording_enabled IS '노트 녹음 기능 켬(기본 꺼짐)';
COMMENT ON COLUMN tenant.wiki_recording_retention_days IS '녹음 소리 보관 일수(30·90·365, NULL = 계속 보관)';
