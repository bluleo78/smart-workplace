-- WP-2352: AI 하트비트 — 일하는 AI 가 「살아 있다」고 알리는 시각. 상태 보고(updated_at)와 따로 둬서 하트비트가 이력·화면 갱신을 일으키지 않는다.
-- 기본값 없음(NULL = 하트비트를 보낸 적 없는 구 클라이언트) — 롤링 배포 중 구 코드와도 호환된다.
ALTER TABLE agent_work ADD COLUMN heartbeat_at timestamptz;
