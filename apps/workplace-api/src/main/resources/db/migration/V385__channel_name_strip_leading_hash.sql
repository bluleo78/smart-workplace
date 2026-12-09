-- WP-2583: 기존 채널 이름의 앞쪽 「#」(뒤따르는 공백 포함)을 뗀다. 「#」으로 시작하는 이름만 대상이다.
-- 왜: 화면이 채널 이름 앞에 「#」을 붙여 보여 주므로 이름에 「#」이 들어 있으면 「##팀」처럼 겹쳐 보인다.
--     새 코드(ChannelService.normalizeName)는 저장 전에 앞쪽 「#」·공백을 떼므로, 이미 저장된 이름도 같은 규칙으로 맞춘다.
-- 건너뛰는 행(이름을 그대로 둔다 — 유일 인덱스 uq_channel_active_public_name 을 깨지 않기 위함):
--   1) 뗀 이름이 빈 문자열인 행(예: 「#」)
--   2) 같은 테넌트의 다른 채널(보관·비공개 포함)이 이미 뗀 이름과 (앞뒤 공백을 다듬고 대소문자 무시로, 앱 중복 검사와 같게) 같은 이름인 행
--   3) 같은 테넌트의 후보끼리 뗀 이름이 같아지는 행(모두 건너뜀 — 어느 쪽이 이길지 정할 수 없다)
-- 연결된 채널 드라이브 공간(type='CHANNEL')의 이름도 같은 값으로 바꾼다(이름만, updated_at 은 건드리지 않음).
-- 롤링 배포 호환: 데이터만 바꾸고 스키마는 그대로라 구 버전 코드도 그대로 동작한다.
--   (알려진 틈: 이전이 돈 뒤 아직 남은 구 버전 파드가 「#」 붙은 이름을 새로 저장하면 그 행은 남는다 — 이름 바꾸기로 고칠 수 있다.)
-- 아래 마커 사이의 문장은 ChannelNameStripHashMigrationTest 가 시드 위에 다시 돌린다.
-- @wp2583-strip-begin
WITH candidate AS (
  SELECT c.id,
         c.tenant_id,
         -- 앞쪽 #·공백과 뒤쪽 공백을 뗀다(normalizeName 의 strip 과 같게). NBSP(U+00A0)·전각 공백(U+3000)은
         -- DB 로캘에 따라 [:space:] 에 들지 않을 수 있어 따로 적는다(Java \s + UNICODE_CHARACTER_CLASS 와 맞춤).
         regexp_replace(c.name, E'^[#[:space:]\\u00A0\\u3000]+|[[:space:]\\u00A0\\u3000]+$', '', 'g') AS new_name
    FROM channel c
   WHERE c.kind = 'CHANNEL'
     AND c.name ~ '^#'
),
target AS (
  SELECT cand.id, cand.new_name
    FROM candidate cand
   WHERE cand.new_name <> ''
     AND NOT EXISTS (
           SELECT 1
             FROM channel o
            WHERE o.tenant_id = cand.tenant_id
              AND o.kind = 'CHANNEL'
              AND o.id <> cand.id
              AND lower(btrim(o.name)) = lower(cand.new_name))
     AND (SELECT count(*)
            FROM candidate d
           WHERE d.tenant_id = cand.tenant_id
             AND lower(d.new_name) = lower(cand.new_name)) = 1
),
renamed_channel AS (
  UPDATE channel c
     SET name = t.new_name
    FROM target t
   WHERE c.id = t.id
  RETURNING c.id
)
UPDATE drive_space ds
   SET name = t.new_name
  FROM target t
 WHERE ds.type = 'CHANNEL'
   AND ds.linked_channel_id = t.id
-- @wp2583-strip-end
;
