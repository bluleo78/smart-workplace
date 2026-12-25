-- WP-3526: 보관된 DM 의 보관을 푼다(데이터 전용).
-- 왜 있나: 전에는 워크스페이스 관리자가 참여하지 않은 남의 DM 도 API 로 보관할 수 있었다. 화면에는 DM 을 보관하는 길이 없어 보관된 DM 은
--   이 결함으로만 생긴다. 이제 DM 에는 관리자 우회가 없어 아무도 보관을 풀 수 없고, 같은 사람끼리 다시 열어도 보관된 방이 돌아와
--   메시지를 보낼 수 없다.
-- 대상: kind='DM' 이고 archived_at 이 있는 행. 일반 채널(kind='CHANNEL')의 보관은 사용자가 정한 것이라 그대로 둔다.
-- 드라이브: 채널을 보관하면 연동 공간도 읽기 전용이 된다(ChannelDriveListener). DM 에 연결된 공간의 보관도 함께 푼다 — 파일 탭을 열면
--   맞춰지지만(WP-787), 드라이브에서 바로 여는 사람에게는 읽기 전용으로 남는다.
-- RLS: 두 표 모두 FORCE RLS 지만 Flyway 소유자(app)는 BYPASSRLS 라 전 테넌트에 적용된다.
-- 멱등: 보관이 풀린 행은 다시 대상이 되지 않는다. 스키마는 바꾸지 않아 롤링 배포 중 옛 서버도 그대로 동작한다.
-- 남는 틈: 관리자 우회를 막은 코드와 같은 배포에 나가면, 이 파일이 돈 뒤 배포가 끝나기 전에 옛 서버로 온 보관 요청은 다시 보관된
--   DM 을 남길 수 있다. 화면에 없는 API 를 그 몇 분에 부른 때뿐이라 따로 막지 않는다 — 생기면 같은 UPDATE 를 새 번호로 한 번 더 넣는다.
UPDATE channel
   SET archived_at = NULL
 WHERE kind = 'DM'
   AND archived_at IS NOT NULL;

UPDATE drive_space s
   SET archived_at = NULL
  FROM channel c
 WHERE c.id = s.linked_channel_id
   AND c.kind = 'DM'
   AND s.type = 'CHANNEL'
   AND s.archived_at IS NOT NULL;
