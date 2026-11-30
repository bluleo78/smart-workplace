-- WP-2185: 일정 회차를 건너뛴 까닭을 남긴다.
-- 설정 오류(하위 태스크인데 상위 없음, 닫힌 에픽 상위, 사라진 담당자 등)나 시작 조건 불일치로 회차가 이슈를 만들지 않으면
-- 지금까지는 SKIPPED 만 남거나 트랜잭션째 되돌아가 서버 로그로만 알 수 있었다. 까닭을 회차 행에 남겨 운영·후속 화면이 읽게 한다.
-- 빈 값을 허용하는 열 추가라 롤링 배포 중 옛 코드가 새 스키마로 돌아도 깨지지 않는다(expand).
ALTER TABLE workflow_schedule_occurrence ADD COLUMN skip_reason TEXT;

COMMENT ON COLUMN workflow_schedule_occurrence.skip_reason IS '건너뛴 까닭(SKIPPED 일 때만, 사람이 읽는 문구) — 시작 조건 불일치·참조 없음·이슈 생성 규칙 위반 등';
