-- WP-3289: 썸네일도 재시도 표시도 없는 옛 드라이브 이미지에 재시도 표시를 채워 ThumbnailRetryScheduler 가 만들게 한다(데이터 전용).
-- 6초 간격: 스케줄러는 때가 된 행을 1분마다 테넌트당 50건, 표시 시각 순으로 집는다. 한꺼번에 now() 로 찍으면 그동안 새로 올린 이미지의
--   재시도가 옛 것 뒤로 밀린다. 테넌트마다 1분에 10건씩만 때가 되게 나눠 여유를 남기고, 최근 파일(id 큰 순)부터 만든다.
-- RLS: Flyway 는 소유자(app)로 돌아 RLS 를 거치지 않으므로 전 테넌트에 적용된다. 순번은 테넌트마다 따로 매긴다.
-- 멱등: 표시·썸네일이 있거나 이미 시도한 행은 대상에서 빠진다. 대상을 구한 뒤 스케줄러가 먼저 손댄 행을 덮지 않게 UPDATE 에도 상태 조건을
--   다시 건다.
-- 롤아웃 중 옛 파드가 만든 복사본은 이 뒤에 생겨 빠질 수 있다. 같은 SQL 을 다시 돌리면 채워진다.
WITH ranked AS (
  SELECT f.id,
         row_number() OVER (PARTITION BY f.tenant_id ORDER BY f.id DESC) AS rn
    FROM file f
   WHERE f.category = 'IMAGE'
     AND f.size_bytes <= 10485760
     AND f.thumbnail_path IS NULL
     AND f.thumbnail_retry_at IS NULL
     AND f.thumbnail_attempts = 0
     -- 드라이브 항목이 지금 가리키는 행만(휴지통 포함). 지난 버전·첨부 행은 빠지고, 여러 항목이 가리켜도 한 번만 센다.
     AND EXISTS (SELECT 1 FROM drive_file d WHERE d.file_id = f.id)
)
UPDATE file f
   SET thumbnail_retry_at = now() + (ranked.rn - 1) * interval '6 seconds'
  FROM ranked
 WHERE f.id = ranked.id
   AND f.thumbnail_path IS NULL
   AND f.thumbnail_retry_at IS NULL
   AND f.thumbnail_attempts = 0;
