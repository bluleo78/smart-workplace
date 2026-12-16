-- WP-2928: 일정의 「표시 형식」(바쁨·자리 비움 등) — Graph showAs 와 같은 다섯 값(free·workingElsewhere·tentative·busy·oof).
-- NULL 은 busy 로 읽는다: 이 열을 모르는 옛 서버(롤링 배포 중)가 쓴 행과 이미 있는 행이 그대로 busy 가 되므로 백필하지 않는다.
ALTER TABLE calendar_event ADD COLUMN show_as VARCHAR(20) NULL;
COMMENT ON COLUMN calendar_event.show_as IS '표시 형식 free|workingElsewhere|tentative|busy|oof — NULL 은 busy 로 읽는다(WP-2928)';
