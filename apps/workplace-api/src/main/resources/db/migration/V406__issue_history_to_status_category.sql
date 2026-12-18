-- V406 (WP-3017): 상태 변경 이력에 이후 상태의 범주(to_status_category)를 함께 남긴다.
--
-- 메일 할 일 「완료된 듯」 낡음 판정(WP-2985)은 이력의 to_status_id 로 상태를 찾아 그 범주가 DONE·CANCELED 인지 본다.
-- 그런데 그 상태가 나중에 지워지면 id 가 가리킬 곳이 없어 옛 닫힘 이력을 알아보지 못한다.
-- 이력 행에 범주를 그때의 값으로 같이 남기면 상태가 지워져도 닫힘 여부를 알 수 있다. 판정은 범주 컬럼을 우선 쓴다.
-- NULL 이면 옛 행이거나 상태를 알 수 없던 행 — 기존대로 to_status_id·이름 기반 판정으로 폴백한다.
-- 쓰는 쪽(IssueHistoryRepository.insertRow)이 INSERT 때 같은 문장에서 채우고, 이미 쌓인 옛 행은 V407 이 채운다
-- (ADD COLUMN 의 ACCESS EXCLUSIVE 잠금을 대량 UPDATE 동안 쥐지 않게 파일을 나눴다).

ALTER TABLE issue_history ADD COLUMN to_status_category TEXT;
COMMENT ON COLUMN issue_history.to_status_category IS 'STATUS_CHANGED 이력의 이후 상태 범주(WP-3017) — 상태가 지워져도 닫힘 판정에 쓴다. NULL 이면 id → 이름 폴백';
