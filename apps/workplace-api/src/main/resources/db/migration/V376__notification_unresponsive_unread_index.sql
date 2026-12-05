-- WP-2351 리뷰 후속: 반응 없음 멈춤이 담당 AI 보고·이동으로 풀릴 때, 재개 트랜잭션 안에서 그 이슈의 안 읽은 「조치 필요」
-- (WORKFLOW_UNRESPONSIVE) 알림 id 를 잡는다(NotificationRepository.findUnreadIdsByIssueAndType). 알림 표에는 issue_id 인덱스가 없어
-- 재개마다 표 전체를 훑으며 이슈 행 잠금을 쥐게 되므로, 그 종류의 안 읽은 행만 담는 작은 부분 인덱스를 둔다.
-- 커밋 뒤 정리(markReadByIds)는 id(PK)로 바꾼다. 추가만 하므로 롤링 배포 호환. CONCURRENTLY 는 쓰지 않는다(V313 등과 같이 일반 CREATE INDEX).
CREATE INDEX idx_notification_unresponsive_unread
  ON notification (issue_id)
  WHERE type = 'WORKFLOW_UNRESPONSIVE' AND read_at IS NULL;
