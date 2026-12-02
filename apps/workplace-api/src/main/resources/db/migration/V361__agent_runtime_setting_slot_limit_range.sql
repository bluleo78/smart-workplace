-- WP-2239: AI 동시 진행 상한 허용 범위를 {1,2,3,5} 에서 1~20 으로 넓힌다.
-- 제약을 넓히는 변경이라 롤링 배포 중 옛 코드(더 좁게 검증)도 그대로 동작한다.
ALTER TABLE agent_runtime_setting DROP CONSTRAINT agent_runtime_setting_slot_limit_check;
ALTER TABLE agent_runtime_setting
  ADD CONSTRAINT agent_runtime_setting_slot_limit_check CHECK (slot_limit BETWEEN 1 AND 20);
