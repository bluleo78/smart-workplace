-- WP-3207: 저장된 비서 모델을 별칭(sonnet·opus)으로 전환한다.
-- 별칭은 SDK 가 항상 최신 모델로 풀기 때문에, 다음 모델이 나와도 V135 같은 일괄 전환 마이그레이션이 더는 필요 없다.
-- 다른 provider(genia·chatgpt·gemini 로그인, opencode 등)의 모델은 그대로 둔다 — 그 연결의 에이전트가 우연히 'claude-sonnet-5-5'
-- 같은 id(예: Gen:iA 게이트웨이 모델)를 들고 있어도 별칭으로 바꾸면 안 된다. 그래서 살아 있는(revoked_at IS NULL) 연결(ai_agent_credential)
-- 이나 계정 묶음(agent_account_binding → agent_account)의 provider 가 anthropic 이 아니면 건너뛴다. 연결이 없는 행은 기본이 Claude 라 대상이다.
-- Flyway 소유자 롤은 RLS 를 우회한다(assistant_config 는 ENABLE 만, V66 / agent_account 는 FORCE 지만 BYPASSRLS — V392) — GUC 없이
-- 돌아도 모든 테넌트가 한 번에 처리된다.
-- 정규식은 「claude-<계열>-<버전>[-<날짜 8자리>]」 형태만 잡는다 — opencode 행('providerId/모델')·1M 컨텍스트
-- 변형('claude-opus-5-5[1m]')·생각 깊이 접미('-low')·haiku·fable·NULL 은 건드리지 않는다.
-- 한 문장으로 두 컬럼(비서 모델·채팅 제안용 모델 V168)을 함께 바꾼다 — 정규식의 첫 캡처(sonnet|opus)가 곧 별칭이라 계열별 분기가 없다.
-- 맞지 않는 컬럼은 COALESCE 로 원래 값을 그대로 둔다.
UPDATE assistant_config
   SET model = COALESCE((regexp_match(model, '^claude-(sonnet|opus)-[0-9]+(-[0-9]+)?(-[0-9]{8})?$'))[1], model),
       suggestion_model = COALESCE((regexp_match(suggestion_model, '^claude-(sonnet|opus)-[0-9]+(-[0-9]+)?(-[0-9]{8})?$'))[1], suggestion_model)
 WHERE (model ~ '^claude-(sonnet|opus)-[0-9]+(-[0-9]+)?(-[0-9]{8})?$' OR suggestion_model ~ '^claude-(sonnet|opus)-[0-9]+(-[0-9]+)?(-[0-9]{8})?$')
   AND NOT EXISTS (SELECT 1 FROM ai_agent_credential cr
                    WHERE cr.user_id = assistant_config.agent_user_id AND cr.revoked_at IS NULL
                      AND COALESCE(cr.provider, 'anthropic') <> 'anthropic'
                      -- 묶인 계정이 살아 있으면 그 계정이 옛 연결보다 우선한다(resolveAgentModels) — 옛 연결은 그때 보지 않는다.
                      AND NOT EXISTS (SELECT 1 FROM agent_account_binding b0 JOIN agent_account a0 ON a0.id = b0.account_id
                                       WHERE b0.agent_user_id = assistant_config.agent_user_id AND a0.revoked_at IS NULL))
   AND NOT EXISTS (SELECT 1 FROM agent_account_binding b JOIN agent_account a ON a.id = b.account_id
                    WHERE b.agent_user_id = assistant_config.agent_user_id AND a.revoked_at IS NULL
                      AND a.provider <> 'anthropic');
