-- V392: AI 계정 표시 순서(WP-2822) — 관리자가 AI 계정 목록의 순서를 정한다. 순서는 테넌트(워크스페이스) 전체에서 하나다.
--
-- 1) agent_account.sort_order — 활성 계정의 표시 순서(1 부터). nullable·기본값 없음이라 롤링 배포 중 컬럼을 모르는 구 파드의
--    INSERT 도 깨지지 않는다(구 파드가 만든 계정은 NULL → 목록에서 NULLS LAST, id 순으로 맨 끝에 놓인다).
-- 2) 기존 활성 계정 백필 — 테넌트마다 id 순으로 1.. 을 매긴다(지금 목록 순서 그대로). 폐기된 계정은 NULL 로 둔다.
--    GUC 없이 도는 테넌트 무관 단일 UPDATE 다. agent_account 는 FORCE RLS 지만 Flyway 소유자 롤은 BYPASSRLS 라
--    통과한다(V223 과 같은 전제).

-- 1)
ALTER TABLE agent_account ADD COLUMN sort_order BIGINT;

-- 2)
WITH ranked AS (
  SELECT id,
         row_number() OVER (PARTITION BY tenant_id ORDER BY id) AS rn
    FROM agent_account
   WHERE revoked_at IS NULL
)
UPDATE agent_account
   SET sort_order = ranked.rn
  FROM ranked
 WHERE agent_account.id = ranked.id;
