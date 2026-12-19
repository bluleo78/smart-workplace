-- WP-3036: 실행 일정의 「공휴일·회사 휴무일 건너뛰기」 저장값.
-- 켜면 건너뛸 날의 회차를 모두 건너뛰고 이슈 챗에 건너뜀 글을 남긴다. 넓히기만 하는 변경(기본 false)이라 롤링 배포 중 옛 코드와도 호환된다.
ALTER TABLE issue_recurrence ADD COLUMN skip_holidays BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN issue_recurrence.skip_holidays IS '공휴일·회사 휴무일 건너뛰기 — 참이면 그날 회차를 모두 건너뛰고 다음 날 이후 회차로 넘긴다. 한 번만·직접 실행은 늘 false';
