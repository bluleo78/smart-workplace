-- WP-2408 리뷰 후속: 서버 AI 실행이 어느 워크플로우 실행의 노드 깨우기로 시작됐는지 남긴다.
-- 진행 중 실행 취소가 그 워크플로우 실행 몫의 서버 실행만 끝남으로 표시하고(댓글·챗으로 깨운 실행은 그대로),
-- 취소된 워크플로우 실행의 늦은 STARTED·FINISHED 만 버리게 한다(그 밖의 반복 FINISHED 는 예전처럼 받는다).
ALTER TABLE agent_server_run ADD COLUMN workflow_run_id BIGINT NULL;

COMMENT ON COLUMN agent_server_run.workflow_run_id IS '이 서버 실행을 깨운 워크플로우 실행 id(노드 깨우기 표지) — 댓글·챗·일반 담당 지정으로 깨운 실행과 옛 ai-agent 의 보고는 null. 진행 중 실행 취소가 이 값으로 그 실행 몫만 끝낸다';
