-- WP-3034 runner 접속 감시 결과(다시 띄우는 중·접속 실패)와 그 시작 시각. runner 가 보고할 때마다 덮어쓴다(null 이면 정상).
ALTER TABLE agent_runtime_setting
  ADD COLUMN observed_connection VARCHAR(16)
    CONSTRAINT agent_runtime_setting_observed_connection_check
    CHECK (observed_connection IN ('RESTARTING', 'CONNECT_FAILED')),
  ADD COLUMN observed_connection_since TIMESTAMPTZ;
