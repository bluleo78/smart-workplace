-- 드라이브 휴지통 연쇄 삭제·복원(WP-2204)이 하위 폴더·파일을 부모 기준으로 반복 조회한다.
-- parent_id / folder_id 에 인덱스가 없어 행 수만큼 순차 스캔이 되던 것을 막는다.
-- 인덱스 추가만 하므로 구 버전 코드와 공존해도 안전하다(expand).
CREATE INDEX IF NOT EXISTS idx_drive_folder_parent ON drive_folder (parent_id);
CREATE INDEX IF NOT EXISTS idx_drive_file_folder_id ON drive_file (folder_id);
