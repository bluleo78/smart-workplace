-- WP-3316: 파일을 다른 공간으로 옮겨도 이슈·메시지 연결이 처음 걸린 공간을 남긴다(더하기만 — 구 버전 코드와 호환).
ALTER TABLE drive_file_ref ADD COLUMN linked_space_id BIGINT;
COMMENT ON COLUMN drive_file_ref.linked_space_id IS
  '연결 당시 파일이 있던 공간. NULL = 이 링크를 건 뒤로 공간을 옮긴 적이 없다. 공간이 지워져도 남도록 FK 없음';
