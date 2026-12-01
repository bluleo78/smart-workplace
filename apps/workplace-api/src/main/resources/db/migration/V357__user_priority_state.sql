-- WP-2234: 홈 우선순위 분류의 사용자별 마지막 성공 입력 지문.
-- 15분마다 사용자마다 AI 분류를 불렀는데, 운영에서 하루 호출의 92% 가 직전 회차와 입력이 같았다. 이번 회차 입력의 지문이
-- 마지막으로 성공한 분류의 지문과 같고 6시간 안이면 AI 를 부르지 않는다. 재시작·파드 교체에도 유지되도록 DB 에 둔다.
-- 새 표 추가라 롤링 배포 중 옛 코드는 이 표를 모를 뿐 깨지지 않는다(expand).
CREATE TABLE user_priority_state (
    id            BIGSERIAL   PRIMARY KEY,
    -- tenant_id: 런타임 INSERT 시 GUC 가 자동으로 채움(V116 user_priority_item 과 같은 패턴). 애플리케이션은 명시 안 함.
    tenant_id     BIGINT      NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint,
    user_id       BIGINT      NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
    input_hash    VARCHAR(64) NOT NULL,
    classified_at TIMESTAMPTZ NOT NULL,
    CONSTRAINT fk_user_priority_state_tenant FOREIGN KEY (tenant_id) REFERENCES tenant(id),
    CONSTRAINT uq_user_priority_state UNIQUE (tenant_id, user_id)
);

COMMENT ON TABLE  user_priority_state IS '홈 우선순위 분류의 사용자별 마지막 성공 입력 지문 — 입력이 같으면 AI 재호출을 건너뛴다(WP-2234)';
COMMENT ON COLUMN user_priority_state.id IS '행 ID';
COMMENT ON COLUMN user_priority_state.tenant_id IS '테넌트(RLS 기준, 세션 GUC 기본값)';
COMMENT ON COLUMN user_priority_state.user_id IS '분류 대상 사용자(사용자가 지워지면 함께 지워짐)';
COMMENT ON COLUMN user_priority_state.input_hash IS '마지막으로 저장까지 성공한 분류 입력(후보·모델·비서)의 SHA-256 hex';
COMMENT ON COLUMN user_priority_state.classified_at IS '그 분류를 저장한 시각 — 6시간이 지나면 입력이 같아도 다시 분류한다';

-- RLS: V59 표준 fail-closed + FORCE (V116 user_priority_item 과 같은 정책).
ALTER TABLE user_priority_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_priority_state FORCE  ROW LEVEL SECURITY;
CREATE POLICY user_priority_state_tenant_isolation ON user_priority_state
  USING       (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK  (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

-- 테넌트 영구 삭제(TenantPurgePlan)가 DELETE 를 요구하므로 DELETE 도 준다(V44 기본 권한과 같지만 명시해 둔다).
GRANT SELECT, INSERT, UPDATE, DELETE ON user_priority_state TO app_tenant;
GRANT USAGE, SELECT ON SEQUENCE user_priority_state_id_seq TO app_tenant;
