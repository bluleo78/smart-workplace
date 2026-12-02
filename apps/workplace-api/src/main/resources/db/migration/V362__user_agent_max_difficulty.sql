-- WP-2245: AI 가 맡을 수 있는 난이도(HIGH/MID/LOW). NULL = 설정 없음(도구별 기본값 적용).
-- NULL 허용 컬럼 추가라 롤링 배포 중 옛 코드도 그대로 동작한다.
ALTER TABLE "user" ADD COLUMN agent_max_difficulty VARCHAR(8) CHECK (agent_max_difficulty IN ('HIGH','MID','LOW'));
