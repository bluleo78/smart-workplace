-- WP-3459: 버전 행이 하나도 없는 드라이브 파일에 지금 저장 파일을 v1 로 채운다(데이터 전용).
-- 왜 비어 있었나: V81 뒤에도 첨부를 드라이브로 가져오기가 drive_file 만 만들고 버전 행을 남기지 않았다. 그런 파일에 새 버전을 올리면
--   원래 내용이 이력에서 사라졌다.
-- 복구하지 못하는 것: 이미 새 버전을 올려 끊긴 파일은 버전 행이 있어 대상이 아니다. drive_file.file_id 가 새 내용으로 옮겨 갔고 원래 저장
--   파일이 어느 것이었는지 남긴 곳이 없어, 여기서 되살릴 수 없다.
-- 값: DriveFileVersionRepository.ensureInitialVersion 과 같다(업로더는 저장 파일을 올린 사람, 시각은 드라이브 파일이 생긴 때, comment NULL).
--   휴지통 파일도 채운다(복원 뒤에도 이력이 같아야 한다). version_count 는 이미 1 이라 고치지 않는다.
-- RLS: drive_file_version 은 FORCE RLS 지만 Flyway 소유자(app)는 BYPASSRLS 라 전 테넌트에 적용된다. GUC 가 없으므로 tenant_id 는
--   drive_file 에서 가져와 명시한다.
-- 멱등: 버전 행이 있는 파일은 대상에서 빠진다. ON CONFLICT 는 도는 사이 새 버전이 먼저 올라온 파일 때문에 실패하지 않게 한다.
-- 잠금: FOR KEY SHARE OF df 는 도는 사이 영구 삭제된 파일 때문에 외래 키 위반으로 배포가 멈추지 않게 한다. 파일을 여럿 잠그는
--   드라이브 쓰기(여러 파일 옮기기·지우기)와 교착하지 않게 같은 id 순서로 잠근다.
-- 롤링 배포 중 옛 서버가 버전 행 없이 만든 행은, 새 서버에서 새 버전을 올릴 때 코드(ensureInitialVersion)가 채운다.
-- 되돌리는 법: 채운 행은 새 코드가 가져올 때 만드는 행과 같아 남겨 둬도 되고, 옛 서버도 그대로 읽는다. 꼭 지워야 하면 배포 전 백업에서
--   버전 행이 없던 drive_file 을 뽑아, 그중 version_count = 1 인 파일의 version_no 1 행만 지운다.
INSERT INTO drive_file_version (drive_file_id, version_no, file_id, size_bytes, uploaded_by, created_at, tenant_id)
SELECT df.id, 1, df.file_id, f.size_bytes, f.uploaded_by, df.created_at, df.tenant_id
  FROM drive_file df
  JOIN file f ON f.id = df.file_id
 WHERE NOT EXISTS (SELECT 1 FROM drive_file_version v WHERE v.drive_file_id = df.id)
 ORDER BY df.id
   FOR KEY SHARE OF df
ON CONFLICT (drive_file_id, version_no) DO NOTHING;
