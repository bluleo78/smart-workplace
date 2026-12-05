-- WP-2367: 연동(GitLab 등)이 낸 상태 변경 알림의 행위자 라벨.
-- 행위자 사용자(actor_id)가 없는 연동 알림이 목록·푸시에서 「시스템」 대신 「GitLab 연동」처럼 보이게 한다.
-- nullable — 사람·AI 가 낸 기존 알림은 null 그대로(expand 호환).
ALTER TABLE notification ADD COLUMN actor_label VARCHAR(100);
