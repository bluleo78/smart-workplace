-- V408 (WP-3014): Gemini(Antigravity) 로그인 계정의 「모델 목록 받기」 기록(agent_account_model_probe).
-- 계정을 넣거나 원문을 교체하면(secret_version 이 새로 나옴) runner 가 일회성 Pod 에서 `agy models` 를 돌려 그 계정의 실제 목록을 받아 온다.
-- 한 행 = 한 secret_version 의 받기 한 건 — 원문이 바뀌면 새 행이라 옛 결과는 자연히 가려진다.
--
-- expand-only: 새 표만 추가한다(옛 파드는 이 표를 모른다).
-- status: PENDING(받는 중)·READY(models 채움)·FAILED(fail_reason 짧은 사유). PENDING 이 requested_at 으로부터 5분을 넘으면 읽을 때 FAILED 로 본다.
-- location_id: 받기를 맡길 runner 위치(요청 때 정해 저장) — NULL 이면 위치를 못 골라 바로 FAILED(no_location).
-- tenant_id·RLS·GRANT: V399(agent_account_group)와 같은 형 — 기본값은 GUC, FK, ENABLE+FORCE, USING+WITH CHECK, DELETE 포함.

CREATE TABLE agent_account_model_probe (
  id             BIGSERIAL PRIMARY KEY,
  tenant_id      BIGINT       NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint
                              REFERENCES tenant(id),
  account_id     BIGINT       NOT NULL REFERENCES agent_account(id) ON DELETE CASCADE,
  secret_version BIGINT       NOT NULL,
  location_id    BIGINT       NULL,
  status         VARCHAR(16)  NOT NULL,
  models         JSONB        NULL,
  fail_reason    VARCHAR(64)  NULL,
  requested_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
  finished_at    TIMESTAMPTZ  NULL,
  CONSTRAINT uq_agent_account_model_probe_version UNIQUE (tenant_id, secret_version)
);

-- 계정을 지울 때(CASCADE)·계정의 현재 행을 찾을 때 표 전체를 훑지 않도록.
CREATE INDEX idx_agent_account_model_probe_account ON agent_account_model_probe (account_id);

-- runner 가 위치별로 아직 안 끝난(PENDING) 받기만 오래된 순으로 읽으므로(주기적 폴링) 끝난 행이 쌓여도 훑지 않도록 PENDING 만 담는 부분 인덱스.
CREATE INDEX idx_agent_account_model_probe_pending ON agent_account_model_probe (location_id, requested_at) WHERE status = 'PENDING';

COMMENT ON TABLE  agent_account_model_probe IS 'Gemini 계정 모델 목록 받기 — secret_version 한 건당 한 행(WP-3014)';
COMMENT ON COLUMN agent_account_model_probe.tenant_id IS '워크스페이스(RLS 기준)';
COMMENT ON COLUMN agent_account_model_probe.account_id IS '받기 대상 AI 계정';
COMMENT ON COLUMN agent_account_model_probe.secret_version IS '받기를 요청한 때의 계정 secret_version(원문이 바뀌면 새 행)';
COMMENT ON COLUMN agent_account_model_probe.location_id IS '받기를 맡길 runner 위치(NULL = 위치 없음으로 바로 실패)';
COMMENT ON COLUMN agent_account_model_probe.status IS 'PENDING·READY·FAILED';
COMMENT ON COLUMN agent_account_model_probe.models IS '받은 모델 목록(ModelOption JSON 배열) — READY 일 때만';
COMMENT ON COLUMN agent_account_model_probe.fail_reason IS '실패 사유(짧은 코드, 64자 이하) — FAILED 일 때만. 토큰·원문은 넣지 않는다';
COMMENT ON COLUMN agent_account_model_probe.requested_at IS '받기를 요청한 시각(PENDING 5분 시간 초과의 기준)';
COMMENT ON COLUMN agent_account_model_probe.finished_at IS '받기가 끝난 시각(READY·FAILED)';

ALTER TABLE agent_account_model_probe ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_account_model_probe FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_account_model_probe_tenant_isolation ON agent_account_model_probe
  USING      (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);
-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다.
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_account_model_probe TO app_tenant;
-- BIGSERIAL 시퀀스 사용 권한.
GRANT USAGE, SELECT ON SEQUENCE agent_account_model_probe_id_seq TO app_tenant;
