-- V373 (WP-2372): 인박스에 안 읽은 채 쌓인 같은 일정 응답 알림(CALENDAR_RSVP_CHANGED) 중복을 정리한다.
--
-- 같은 참석자가 같은 일정의 응답을 여러 번 바꾸면 알림이 그때마다 새 행으로 쌓여, 받는 사람 인박스에
-- 같은 내용이 안 읽은 채 수십 건 보였다. 코드는 이제 같은 (받는 사람, 행위자, 일정) 의 안 읽은 알림을 한 건으로 합친다(WP-2372).
-- 이 마이그레이션은 그 전에 이미 쌓인 중복을 한 번 걷어낸다.
--   - 대상: type='CALENDAR_RSVP_CHANGED' 이면서 안 읽음(read_at IS NULL)·미보관(archived_at IS NULL) 인 행만.
--   - (recipient_id, actor_id, event_id) 별로 가장 최신(id 가 가장 큰) 한 건만 남기고 나머지를 지운다.
--   - 읽은 알림·보관한 알림은 사용자가 이미 처리한 기록이므로 건드리지 않는다.
-- 행만 지우고 스키마는 바꾸지 않는다(롤링 배포 호환 — 구 코드는 그대로 동작하고, 구 코드가 새로 쌓는 중복은 다음 배포의 합치기 로직이 정리한다).

-- 윈도 함수로 한 번만 훑는다(행마다 상관 서브쿼리를 돌리지 않는다). 그룹 안에서 id 가 큰 순으로 번호를 매겨 2번째부터 지운다.
-- IS NOT DISTINCT FROM 대신 PARTITION BY — NULL 도 같은 값끼리 한 그룹으로 묶인다.
DELETE FROM notification
WHERE id IN (
  SELECT id
  FROM (
    SELECT id,
           ROW_NUMBER() OVER (PARTITION BY recipient_id, actor_id, event_id ORDER BY id DESC) AS rn
    FROM notification
    WHERE type = 'CALENDAR_RSVP_CHANGED'
      AND read_at IS NULL
      AND archived_at IS NULL
  ) ranked
  WHERE rn > 1
);
