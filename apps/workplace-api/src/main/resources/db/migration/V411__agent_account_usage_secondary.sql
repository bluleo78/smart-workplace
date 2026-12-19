-- WP-3042: Antigravity(Gemini) 계정은 한 창에 Gemini 계열 값 말고 Claude·GPT 계열 값도 함께 보고한다.
-- 판정(상태·한도 알림)에는 쓰지 않고 화면 표시용으로만 두는 보조 값이라 null 허용 열 두 개만 더한다.
-- 열 추가뿐이라 롤링 배포 중 옛 앱과도 호환된다.
ALTER TABLE agent_account_usage
    ADD COLUMN secondary_used_percent NUMERIC(5, 2) NULL,
    ADD COLUMN secondary_resets_at TIMESTAMPTZ NULL;

COMMENT ON COLUMN agent_account_usage.secondary_used_percent IS 'Claude·GPT 계열 사용률(0~100). Antigravity 계정만 채운다. 판정에 쓰지 않는다.';
COMMENT ON COLUMN agent_account_usage.secondary_resets_at IS 'Claude·GPT 계열 창 초기화 시각(모르면 null).';
