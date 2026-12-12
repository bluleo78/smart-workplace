-- WP-2753: 「시작 안 함」(PICKUP) 기준 시각을 AI 가 살아 있지 않게 된 시각부터 재기 위한 칸.
-- NULL 허용 컬럼 추가(expand) — 옛 API 인스턴스는 이 칸을 모르고 둔다.
ALTER TABLE agent_runtime_setting ADD COLUMN not_running_since TIMESTAMPTZ;

COMMENT ON COLUMN agent_runtime_setting.not_running_since IS
  '살아 있음(desired RUN · phase RUNNING · 칸 안 막힘)이 아니게 된 것을 감시가 처음 본 시각(WP-2753). 살아 있으면 NULL — 감시 회차 시작에 기록·비운다';
