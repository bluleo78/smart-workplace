-- V371 (WP-2361): AI 실행 환경(agent-runner) 노드 디스크 상태(agent_node_disk_state).
--
-- runner 가 관찰 보고(nodeDisks)로 노드마다 디스크 사용률·압박 신호를 보낸다. 관리자 알림을 되풀이하지 않으려면 위치·노드마다
-- 마지막 상태와 마지막으로 알린 시각을 기억해야 한다 — 넘음(OVER)은 24시간마다, 압박(PRESSURE)은 1시간마다 한 번만 알린다.
-- 새 테이블만 더한다(롤링 배포 호환).
--
-- 테넌트 테이블 — V248(agent_location)의 테넌트 패턴(tenant_id 기본값 GUC, FK, ENABLE+FORCE RLS, USING+WITH CHECK 정책).
--   - 위치를 지우면 그 위치의 노드 상태도 쓸모가 없어 함께 지운다(ON DELETE CASCADE).
--   - node_name: k8s 노드 이름(최대 253자) 또는 배치 전 Pod 의 「(배치 전)」.
--   - last_*: 마지막 측정(OK·OVER) 값. 압박 항목은 측정 칸을 건드리지 않는다.
--   - over_notified_at: 넘음 알림을 마지막으로 보낸 때. 사용률이 기준 −5%p 미만으로 내려오면(해소) 비워 다시 넘으면 바로 알린다.
--   - pressure_notified_at: 압박 알림을 마지막으로 보낸 때(넘음 칸과 따로 센다).

CREATE TABLE agent_node_disk_state (
  location_id          BIGINT      NOT NULL REFERENCES agent_location(id) ON DELETE CASCADE,
  node_name            TEXT        NOT NULL,
  tenant_id            BIGINT      NOT NULL DEFAULT NULLIF(current_setting('app.tenant_id', true), '')::bigint,
  last_state           TEXT,
  last_used_percent    INT,
  last_available_bytes BIGINT,
  last_reported_at     TIMESTAMPTZ,
  over_notified_at     TIMESTAMPTZ,
  pressure_notified_at TIMESTAMPTZ,
  PRIMARY KEY (location_id, node_name),
  CONSTRAINT fk_agent_node_disk_state_tenant FOREIGN KEY (tenant_id) REFERENCES tenant(id)
);

ALTER TABLE agent_node_disk_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_node_disk_state FORCE ROW LEVEL SECURITY;
CREATE POLICY agent_node_disk_state_tenant_isolation ON agent_node_disk_state
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::bigint);

COMMENT ON TABLE  agent_node_disk_state IS 'AI 실행 환경 노드 디스크 상태 — 위치·노드마다 마지막 측정과 관리자 알림 시각(되풀이 막기, WP-2361)';
COMMENT ON COLUMN agent_node_disk_state.node_name IS 'k8s 노드 이름 또는 (배치 전)';
COMMENT ON COLUMN agent_node_disk_state.last_state IS '마지막 측정 상태(OK | OVER). 압박 항목만 온 노드는 NULL';
COMMENT ON COLUMN agent_node_disk_state.last_used_percent IS '마지막 측정 사용률(%)';
COMMENT ON COLUMN agent_node_disk_state.last_available_bytes IS '마지막 측정 남은 바이트';
COMMENT ON COLUMN agent_node_disk_state.last_reported_at IS '마지막 측정을 받은 때';
COMMENT ON COLUMN agent_node_disk_state.over_notified_at IS '넘음 알림을 마지막으로 보낸 때 — 기준 −5%p 미만으로 내려오면 NULL(24시간마다 다시 알림)';
COMMENT ON COLUMN agent_node_disk_state.pressure_notified_at IS '압박 알림을 마지막으로 보낸 때(1시간마다 한 번)';
