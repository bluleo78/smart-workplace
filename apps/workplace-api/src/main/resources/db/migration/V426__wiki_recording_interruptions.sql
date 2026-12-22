-- V426 (WP-3231): 소리 변환이 도중에 끊긴 횟수.
--
-- 변환기 재시작으로 끊긴 것은 실패(attempts)로 세지 않는다. 다만 변환기를 죽이는 원본이 하루 내내 되풀이되며 한 자리뿐인
-- 변환기를 붙잡지 않게 횟수를 따로 센다.
--
-- expand-only: 기본값 있는 열만 추가한다(옛 파드는 모른다). RLS·GRANT 는 표 단위라 그대로 적용된다.
ALTER TABLE wiki_recording
  ADD COLUMN interruptions INT NOT NULL DEFAULT 0;

COMMENT ON COLUMN wiki_recording.interruptions IS '소리 변환 중 변환기 연결이 끊긴 횟수 — 단계가 넘어가거나 다시 시도하면 0';
