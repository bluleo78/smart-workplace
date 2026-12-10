-- WP-2634: 관리자 처리 이력에 남은 메일 제목·메일 내용이 섞일 수 있는 오류 상세를 지운다.
-- ai_run 은 FORCE RLS 지만 Flyway 는 소유자(BYPASSRLS)로 돌아 전 테넌트 행이 갱신된다.
-- 메일 처리 = 대상이 메일이거나 kind 가 MAIL_ 로 시작. 값은 AiRunRecord 상수(MAIL_DETAIL_OMITTED 등)를 이 시점 값으로 굳혀 쓴다.
UPDATE ai_run
   SET target_label = CASE WHEN target_type = 'MAIL_MESSAGE' THEN NULL ELSE target_label END,
       error_detail = CASE WHEN error_detail IS NULL THEN NULL
                           ELSE '메일 대상 처리라 오류 상세는 남기지 않습니다(사유 코드만 남깁니다)' END
 WHERE (target_type = 'MAIL_MESSAGE' OR kind LIKE 'MAIL\_%')
   AND (target_label IS NOT NULL OR error_detail IS NOT NULL);
