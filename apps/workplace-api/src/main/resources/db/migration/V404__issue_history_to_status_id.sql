-- V404 (WP-2985): 이슈 이력의 닫힘 판정을 상태 id 로 하게 한다.
--
-- 완료·취소 상태의 이름을 나중에 바꾸면 옛 닫힘 이력(to_value = 그때의 이름)이 더는 닫힘으로 잡히지 않는다.
-- 이력에 상태 id 를 함께 남기고, 판정은 그 id 의 범주로 한다. 컬럼이 없는 옛 행은 NULL 로 남아 이름 기반 판정으로 폴백한다.
-- 이미 쌓인 옛 STATUS_CHANGED 행은 V405 가 채운다(ADD COLUMN 의 ACCESS EXCLUSIVE 잠금을 대량 UPDATE 동안 쥐지 않게 파일을 나눴다) — 순서는 이름 → 범주 코드. 이름이 지금 상태 이름과 맞으면(프로젝트 안 유일 규칙 lower(btrim(name))) 그 상태로,
-- 범주 코드(TODO·IN_PROGRESS·DONE·CANCELED) 값이면 그 범주 첫 상태로. 범주 코드 값 행은 이름 일치에서 빼고 범주로만 채운다 —
-- 이름이 코드와 같은 열린 상태(예: 「Done」 이름의 진행 중 범주)로 잘못 잇지 않게. 이미 이름이 바뀌어 맞는 상태가 없는 행은 NULL 로 남는다.
-- 채움은 오늘의 상태 이름과 맞추므로, 옛 이름을 나중에 다른 상태가 쓰게 됐다면 그 상태로 이어진다(이전 이름 판정과 같은 동작 — 퇴보 아님).
-- 알려진 한계: (a) 롤링 배포 중 구 파드가 쓴 행은 to_status_id 가 NULL 로 남아 이름 폴백으로 판정한다.
-- (b) 채움은 이슈의 현재 프로젝트를 기준으로 하므로, 프로젝트를 옮기기 전 행은 새 프로젝트의 같은 이름 상태로 이어질 수 있다(이름 판정과 같은 한계).

ALTER TABLE issue_history ADD COLUMN to_status_id BIGINT;
COMMENT ON COLUMN issue_history.to_status_id IS 'STATUS_CHANGED 이력의 이후 상태 id(WP-2985). NULL 이면 옛 행 — 이름 기반 판정으로 폴백';
