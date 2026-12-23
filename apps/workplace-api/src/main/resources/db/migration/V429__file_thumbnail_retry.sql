-- WP-3262: 썸네일 재생성 표시 — 일시적인 이유(디코드 예산 부족·메모리·쓰기 실패)나 트랜잭션 안 저장이라 빠진 썸네일을 나중에 다시 만든다.
-- expand-only: nullable 컬럼과 기본값 있는 컬럼 추가라 구 버전 코드와 공존한다.
ALTER TABLE file ADD COLUMN thumbnail_retry_at TIMESTAMPTZ;
ALTER TABLE file ADD COLUMN thumbnail_attempts INT NOT NULL DEFAULT 0;

-- 스케줄러는 표시된 행만 테넌트별로 집는다 — 표시는 드물어 부분 인덱스로 충분하다.
CREATE INDEX idx_file_thumbnail_retry ON file (tenant_id, thumbnail_retry_at)
  WHERE thumbnail_retry_at IS NOT NULL;

COMMENT ON COLUMN file.thumbnail_retry_at IS '썸네일을 다시 만들 시각(WP-3262). NULL 이면 다시 만들지 않는다';
COMMENT ON COLUMN file.thumbnail_attempts IS '썸네일 재생성을 시도한 횟수(WP-3262)';
