-- V400 (WP-2981): 메일 「목록 보기」 개인 설정 — mail_user_setting 에 컬럼만 더한다(롤링 배포 호환: 옛 코드는 이 컬럼을 모르고, 기본값이 있어 INSERT 가 깨지지 않는다).
--   MESSAGE      : 메일마다 한 줄(지금까지의 목록).
--   CONVERSATION : 같은 대화(thread)의 메일을 한 줄로 묶어 보여 준다.
ALTER TABLE mail_user_setting
  ADD COLUMN list_view VARCHAR(16) NOT NULL DEFAULT 'MESSAGE'
  CONSTRAINT ck_mail_user_setting_list_view CHECK (list_view IN ('MESSAGE', 'CONVERSATION'));
