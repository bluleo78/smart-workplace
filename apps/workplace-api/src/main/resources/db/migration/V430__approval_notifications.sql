-- WP-3196 결재 알림: 알림이 결재 문서를 가리키는 칸, 처리 불가 알림을 단계마다 한 번만 보내기 위한 표시.
-- expand 만 — NULL 허용 칸과 부분 인덱스라 옛 코드와 함께 돌아도 안전하다.
ALTER TABLE notification ADD COLUMN approval_document_id BIGINT NULL REFERENCES approval_document(id) ON DELETE CASCADE;
CREATE INDEX idx_notification_approval_document ON notification(approval_document_id) WHERE approval_document_id IS NOT NULL;
ALTER TABLE approval_document ADD COLUMN unavailable_notified_seq INT NULL;
