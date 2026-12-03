-- V367 (WP-2308): 사이클 팀 가용량(분).
--
-- cycle.capacity_minutes — 이 사이클에 팀이 쓸 수 있는 시간(분). 사이클 화면이 「담은 양 / 팀 가용량」 막대로
-- 담은 이슈 예상 합과 견준다. NULL = 정하지 않음(막대 없이 담은 양만 보인다), 있으면 0 보다 크다.
-- 상한(9999시간)은 이슈 예상 시간과 같게 API 검증이 맡는다.
--
-- NULL 허용 칸만 더한다(롤링 배포 호환 — 기존 코드는 이 칸을 모른다).
ALTER TABLE cycle ADD COLUMN capacity_minutes INT
  CONSTRAINT ck_cycle_capacity_minutes CHECK (capacity_minutes IS NULL OR capacity_minutes > 0);
