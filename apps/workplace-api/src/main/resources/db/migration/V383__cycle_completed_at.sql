-- V383 (WP-2503): 사이클 완료 처리 시각 — cycle 에 컬럼만 더한다(expand-only, 롤링 배포 호환: 옛 코드는 모르고 NULL 허용).
--
-- completed_at: 사이클이 COMPLETED 가 된 시각. COMPLETED 가 아니면 NULL.
-- 이미 완료된 옛 사이클은 채우지 않는다(정확한 완료 시각을 알 수 없어 NULL 유지).

ALTER TABLE cycle ADD COLUMN completed_at TIMESTAMPTZ NULL;
