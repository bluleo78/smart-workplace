// 프로필 "개인 비서" 섹션 — 본인 자격증명(Claude 구독 OAuth 또는 opencode 외부 프로바이더) 등록/교체,
// 모델·생각의 깊이 변경, 해제.
// 미설정 상태의 등록 폼은 admin ProviderCredentialDialog(Task 12)와 동일한 2모드 UX를 따른다.
// - anthropic: 토큰을 직접 입력한다(자동 채움 금지). 평문 토큰은 등록 시점에만 전송하고 즉시 비운다.
// - opencode: 프리셋 선택 → baseURL/apiKey 입력 → 모델 프로브(실패 시 수동 입력 폴백) → 등록.
// - genia: 브라우저 Microsoft 로그인으로 토큰을 받는다(WP-2174) — 토큰·주소 칸 없이 로그인 칸만,
//   완료되면 「로그인됨 — <이메일>」 + 자동 프로브 모델 → 등록(토큰·이메일·만료 메타를 함께 보낸다).
// 별도 다이얼로그가 아닌 섹션 내 인라인 폼으로 둔다 — 소비처가 1곳뿐이라 다이얼로그 추출은 과설계(YAGNI).

import { useRef, useState } from 'react';
import { toast } from 'sonner';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/overlay/select';
import { useAnthropicWorkspaceId } from '@/lib/anthropicWorkspaceId';
import { limitWaitBadgeText } from '@/lib/assistantLimit';
import { loginExpiryBadge } from '@/lib/assistantLoginExpiry';
import { PROBE_MODELS_EMPTY } from '@/lib/probeModelsError';
import { AnthropicWorkspaceIdField } from '@/pages/admin/components/credential-fields/AnthropicWorkspaceIdField';
import { CLAUDE_TOKEN_MIN } from '@/pages/admin/components/credential-fields/ClaudeTokenField';
import { GeniaBrowserLogin } from '@/pages/admin/components/credential-fields/GeniaBrowserLogin';

import { MY_GENIA_LOGIN_BASE } from '../../api/assistant';
import { probeMyAssistantModels } from '../../api/models';
import { SuggestionModelField } from '../../components/ai/SuggestionModelField';
import { VisionInputSelect } from '../../components/ai/VisionInputSelect';
import { settingsFieldClass, SettingsSection } from '../../components/layout/SettingsSection';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { PasswordInput } from '../../components/ui/password-input';
import { RadioGroup, RadioGroupItem } from '../../components/ui/radio-group';
import { Skeleton } from '../../components/ui/skeleton';
import {
  useDisableMyAssistant,
  useMyAssistant,
  useMyAssistantModels,
  useRegisterMyAssistantCredential,
  useUpdateMyAssistantName,
  useUpdateMyAssistantSettings,
} from '../../hooks/queries/useAssistant';
import { useAssistantVisionSetting } from '../../hooks/useAssistantVisionSetting';
import { useAuth } from '../../hooks/useAuth';
import { useModelProbe } from '../../hooks/useModelProbe';
import { useModelVisionChoice } from '../../hooks/useModelVisionChoice';
import { providerIdOf, withProviderPrefix } from '../../lib/ai/suggestionModel';
import { visionConfigFor } from '../../lib/ai/visionConfig';
import { handleApiError } from '../../lib/api-error';
import { formatDateOnly, formatDateOnlyKst } from '../../lib/formatters';
import { OPENCODE_PRESETS, type OpencodePresetKey, presetLabelFor } from '../../lib/opencode-presets';
import { cn } from '../../lib/utils';
import type { GeniaLoginSucceeded } from '../../types/agentAccount';
import type { AssistantStatus, ThinkingDepth } from '../../types/assistant';
import type {
  CredentialProvider,
  ProviderConfig,
  ProviderCredentialRegisterRequest,
} from '../../types/providerCredential';

/**
 * Gen:iA 브라우저 로그인 완료 결과(WP-2174) — 토큰·API 주소는 서버가 성공 응답에 한 번만 실어 주므로,
 * 받는 즉시 등록(PUT)과 모델 프로브에 그대로 쓴다. 이메일은 서버가 못 읽었을 수 있어 null 허용.
 */
type GeniaLogin = { email: string | null; accessToken: string; baseURL: string; expiresAt: string };

/** 성공 응답 → 등록에 쓸 결과. 토큰·주소가 없으면 등록할 수 없으니 null — 화면이 토스트로 알린다. */
function toGeniaLogin(email: string | null, result: GeniaLoginSucceeded): GeniaLogin | null {
  if (!result.accessToken || !result.baseURL) return null;
  return { email, accessToken: result.accessToken, baseURL: result.baseURL, expiresAt: result.expiresAt };
}

/**
 * 연결 방식 뱃지 글자 — Gen:iA 로그인 연결(loginSource)이면 "Gen:iA", anthropic 은 "Claude 구독",
 * 그 밖은 프리셋 역매핑(미매칭 시 "OpenAI 호환"). 연결이 없으면 배지 없음(null).
 */
function connectionBadgeFor(status: AssistantStatus | null | undefined): string | null {
  if (status?.provider == null) return null;
  if (status.loginSource === 'genia') return 'Gen:iA';
  if (status.provider === 'anthropic') return 'Claude 구독';
  return presetLabelFor(status.baseUrl) ?? 'OpenAI 호환';
}

/**
 * Gen:iA 등록(PUT) 본문 — 로그인 완료 결과(토큰·API 주소)와 고른 모델로 완성한다(WP-2174).
 * vision 은 다시 로그인(재등록)만 승계한다 — 재등록은 revoke+insert 로 새 자격증명 행을 세우므로
 * 지정을 실어 보내지 않으면 providerConfig.vision 이 사라져 셀렉트가 「자동 감지」로 돌아간다.
 * 지금 모델 키의 boolean 맵으로 서버(ProviderConfig.vision · findModelVision)와 같은 꼴로 보낸다.
 * 자동 감지(null·없음)면 키 자체를 보내지 않는다.
 */
function geniaRegisterRequest(
  login: GeniaLogin,
  model: string,
  vision?: ProviderConfig['vision'],
): ProviderCredentialRegisterRequest {
  return {
    provider: 'opencode',
    providerConfig: {
      providerId: 'genia',
      options: { baseURL: login.baseURL, apiKey: login.accessToken },
      ...(vision ? { vision } : {}),
    },
    model,
    geniaLogin: { email: login.email, expiresAt: login.expiresAt },
  };
}

export function PersonalAssistantSection() {
  // 훅은 컴포넌트 최상위에서만 호출 — 핸들러 안에서 호출 금지.
  // 비서 가용성(aiAvailable) 변경 시 AuthContext user 캐시를 즉시 갱신해 페이지 새로고침 없이 반영.
  const { refreshUser } = useAuth();
  const { data: status } = useMyAssistant();
  const register = useRegisterMyAssistantCredential();
  const updateSettings = useUpdateMyAssistantSettings();
  const updateName = useUpdateMyAssistantName();
  const disable = useDisableMyAssistant();
  // 설정된 비서의 모델 목록 — 저장된 자격증명 기준 서버 조회(미설정이면 비활성화).
  const { data: modelsData, isLoading: modelsLoading } = useMyAssistantModels(
    status?.configured === true,
  );
  const modelOptions = modelsData?.models ?? [];

  // 연결 방식 뱃지 — 연결이 없으면 배지 없음(아래 connectionBadgeFor 참고).
  const connectionBadge = connectionBadgeFor(status);

  // 사용 한도 대기 배지 글자(WP-2108) — 대기 중이 아니거나 지났으면 null.
  const limitWaitText = limitWaitBadgeText(status?.limitWaitUntil);

  // Gen:iA 로그인 만료 배지(WP-2175) — 만료 시각을 기준 시각과 비교해 세 갈래(7일 안/만료/그 밖)로 가른다.
  // 기준 시각은 마운트 때 한 번만 구한다 — 렌더 중 `Date.now()` 직접 호출은 react-hooks/purity 오류이고(WP-2174),
  // 한 번만 두어야 테스트가 시계를 고정할 수 있다. 7일 경계는 서버 알림(noticeDue)과 같은 기준이다.
  const [nowMs] = useState(() => Date.now());
  const loginExpiresAt = status?.loginExpiresAt;
  const loginExpiry = loginExpiryBadge(loginExpiresAt, nowMs);
  // 「다시 로그인」 강조 — 만료 7일 안(경고 배지)·만료(파괴적 배지)에서만 primary 로 바꾼다(시안 12280),
  // 그 밖(7일 넘음·값 없음)은 평소 outline 그대로다.
  const reloginEmphasized = loginExpiry.kind !== 'none';

  // 등록 폼 — 연결 방식.
  const [connectionType, setConnectionType] = useState<CredentialProvider>('anthropic');

  // anthropic 입력.
  const [token, setToken] = useState('');
  // WP-1496: Anthropic 워크스페이스 ID(선택) — 형식 오류·서버 거절 안내는 칸 아래에 보이고, 서버 거절이면 이 칸으로 초점을 옮긴다.
  const workspace = useAnthropicWorkspaceId();

  // opencode 입력.
  const [presetKey, setPresetKey] = useState<OpencodePresetKey>('amazon-bedrock-openai');
  const [baseUrl, setBaseUrl] = useState<string>(OPENCODE_PRESETS[0].baseUrl);
  const [apiKey, setApiKey] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [manualModel, setManualModel] = useState('');

  // Gen:iA 로그인 완료 결과(WP-2174) — 등록 payload 를 완성하는 값. 「로그인 완료 → 그 자리에서 프로브」를
  // 핸들러에서 곧바로 부르므로 프로브 콜백이 방금 넣은 값을 봐야 한다 — 상태 갱신은 다음 렌더에서 반영되므로
  // 같은 값을 ref 로 함께 들고 saveGeniaLogin 하나로만 바꾼다(두 값이 어긋나지 않게).
  const [geniaLogin, setGeniaLogin] = useState<GeniaLogin | null>(null);
  const geniaLoginRef = useRef<GeniaLogin | null>(null);
  const saveGeniaLogin = (next: GeniaLogin | null) => {
    geniaLoginRef.current = next;
    setGeniaLogin(next);
  };

  // 모델 id 접두(providerId/) — Gen:iA 는 프리셋이 없고 providerId 'genia' 가 고정, 그 밖은 고른 프리셋.
  const manualPrefix = connectionType === 'genia' ? 'genia' : presetKey;
  // 수동 입력 모델 id 에 providerId/ 접두어가 없으면 자동으로 붙인다 — 실측 함정(접두 없이 저장 →
  // splitOpencodeModel 실행 시점 실패) 방지. presetKey 는 제출과 함께 전송되는
  // providerConfig.providerId 와 항상 동일하므로 추측이 아니라 정확한 값이다(Gen:iA 도 'genia' 고정).
  const normalizedManualModel = withProviderPrefix(manualModel, manualPrefix);
  const resolvedModel = selectedModel || normalizedManualModel;
  // 이미지 입력 수동 지정 — 'auto' 면 providerConfig.vision 을 보내지 않는다. 선택은 그때의 모델 id 에만 적용되어,
  // 모델을 바꾸면(직접 입력 중 다른 id 가 되면) 자동 감지로 보인다. 키를 칠 때마다 지우지 않으므로 같은 id 로 정리되는 입력엔 유지된다.
  const { vision, setVision, resetVision } = useModelVisionChoice(resolvedModel);

  // 설정 완료된 비서의 모델 변경 폴백 입력 — 프로브(useMyAssistantModels)가 실패하면(예: 프로바이더가
  // /models 목록 조회를 지원하지 않는 경우) Select 가 비어 선택 불가능해지므로 직접 입력을 허용한다.
  const [modelChangeInput, setModelChangeInput] = useState('');

  // 이름 편집 draft — null 이면 서버값을 그대로 표시(미편집), 입력 시작 시 draft 로 전환.
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const nameValue = nameDraft ?? status?.name ?? '';

  // 「모델 불러오기」 — 요청 끊기·늦은 응답 버리기·진행 표시는 공용 훅이 맡는다(WP-1900). 연결이 바뀌면 clear 를 부른다.
  // Gen:iA 는 로그인 완료 결과(토큰·API 주소)로 프로브한다 — 완료 핸들러가 상태를 넣자마자 곧바로 load 를
  // 부르므로 ref 에 실린 값을 써야 한다(상태는 아직 이 렌더의 값이다).
  const probe = useModelProbe((signal) => {
    const genia = geniaLoginRef.current;
    return probeMyAssistantModels(
      {
        providerConfig: genia
          ? { providerId: 'genia', options: { baseURL: genia.baseURL, apiKey: genia.accessToken } }
          : { providerId: presetKey, options: { baseURL: baseUrl.trim(), apiKey } },
      },
      signal,
    );
  });
  // 직접 입력 칸의 안내 — 있으면 칸을 보인다. 프로브 실패, 또는 성공했지만 목록이 빈 경우(빈 Select 로는 고를 수 없다, WP-1895) —
  // 두 조건 모두 공용 훅의 결과(probe.models·probe.error) 기준이다(WP-1900).
  const manualNotice = probe.error ?? (probe.models?.length === 0 ? PROBE_MODELS_EMPTY : null);
  // 불러온 모델 목록·오류를 비우고 앞 요청을 끊는다(훅) + 고른 모델·직접 입력·이미지 입력 선택을 비운다.
  // Gen:iA 로그인 결과도 함께 비운다 — 연결 방식을 바꾸면 남은 토큰으로 프로브·등록이 이어지지 않게(WP-2174).
  const clearLoadedModels = () => {
    probe.clear();
    setSelectedModel('');
    setManualModel('');
    resetVision();
    saveGeniaLogin(null);
  };

  const resetForm = () => {
    setConnectionType('anthropic');
    setToken('');
    workspace.reset();
    setPresetKey('amazon-bedrock-openai');
    setBaseUrl(OPENCODE_PRESETS[0].baseUrl);
    setApiKey('');
    clearLoadedModels();
  };

  // 프리셋 변경 시 baseURL 템플릿 자동 채움 + 이전 프로브 결과 초기화.
  const onPresetChange = (key: OpencodePresetKey) => {
    setPresetKey(key);
    const preset = OPENCODE_PRESETS.find((p) => p.key === key);
    setBaseUrl(preset?.baseUrl ?? '');
    clearLoadedModels();
  };

  // 모델 목록 프로브 — 성공·목록 있음 → Select 노출, 실패 또는 빈 목록 → 수동 입력 폴백 노출(WP-1895).
  const onProbeModels = async () => {
    setSelectedModel('');
    resetVision();
    // 목록이 있어(빈 목록이 아닐 때) Select 가 직접 입력 칸을 대체하므로 그때만 비운다 — 칸이 사라지는데 값이 남아
    // resolvedModel 이 숨은 id 로 정해져 등록되지 않게(WP-1893·WP-1895, 관리자 WP-1622 와 같은 뜻).
    // 끊기거나 실패·빈 목록이면 입력을 그대로 둔다.
    const loadedModels = await probe.load();
    if (loadedModels && loadedModels.length > 0) setManualModel('');
  };

  const visionConfig = visionConfigFor(vision, resolvedModel);

  // 연결됨 화면의 「다시 로그인」 — 열면 그 안에 로그인 칸을 펼친다(접으면 칸이 사라져 진행도 취소된다).
  const [reloginOpen, setReloginOpen] = useState(false);

  /**
   * Gen:iA 로그인 완료(미설정 등록 폼) — 결과를 남기고 그 자리에서 모델을 자동으로 불러온다(WP-2174).
   * 완료 칸은 그대로 「로그인됨」을 보여주고, 사용자는 프로브된 목록에서 모델을 골라 등록한다.
   */
  const handleGeniaSucceeded = async (email: string | null, result: GeniaLoginSucceeded) => {
    const login = toGeniaLogin(email, result);
    if (!login) {
      toast.error('Gen:iA 로그인 토큰을 받지 못했어요. 다시 시도해 주세요.');
      return;
    }
    saveGeniaLogin(login);
    await onProbeModels();
  };

  /**
   * Gen:iA 다시 로그인(연결됨 화면) — 받은 새 토큰으로 같은 모델만 재등록한다(WP-2174 완료 기준 6).
   * 생각의 깊이·이름은 payload 에 싣지 않으므로 서버 값이 그대로 남고, 설정 PUT 도 따로 없다.
   * 이미지 입력 지정(vision)은 자격증명 행이 새로 세워지는 재등록이라 payload 로 함께 승계한다 — 실어 보내지 않으면
   * 지정이 사라져 셀렉트가 「자동 감지」로 돌아간다(WP-2174 리뷰 Important).
   * 완료 칸은 사용자가 「접기」로 닫는다 — 등록이 끝나자마자 닫으면 완료 표시를 읽을 시간이 없다.
   */
  const handleGeniaRelogin = async (email: string | null, result: GeniaLoginSucceeded) => {
    const login = toGeniaLogin(email, result);
    if (!login) {
      toast.error('Gen:iA 로그인 토큰을 받지 못했어요. 다시 시도해 주세요.');
      return;
    }
    if (!status?.model) {
      toast.error('모델이 설정되어 있지 않아요.');
      return;
    }
    try {
      await register.mutateAsync(
        geniaRegisterRequest(
          login,
          status.model,
          status.vision != null ? { [status.model]: status.vision } : undefined,
        ),
      );
      toast.success('개인 비서를 등록했습니다.');
      void refreshUser();
    } catch (e) {
      handleApiError(e, '등록에 실패했습니다.');
    }
  };

  // 자격증명 등록 — anthropic(토큰 최소 32자)/opencode·Gen:iA(모델 필수) 공통 진입점.
  const submitCredential = async () => {
    if (connectionType === 'anthropic') {
      const trimmed = token.trim();
      // 백엔드 검증과 정합 (@Size(min = 32), 에이전트 연결 창과 같은 상수) — 기존 문구 유지(회귀 방지).
      if (trimmed.length < CLAUDE_TOKEN_MIN) {
        toast.error('토큰 형식이 올바르지 않습니다.');
        return;
      }
      // 워크스페이스 ID 형식(공백·제어 문자 없음, 128자 이하) — 틀리면 칸 아래에 알리고 보내지 않는다.
      if (!workspace.validate()) return;
      try {
        await register.mutateAsync({ provider: 'anthropic', token: trimmed, ...workspace.part() });
        resetForm();
        toast.success('개인 비서 토큰을 저장했습니다.');
        void refreshUser();
      } catch (e) {
        // 서버가 「이 키는 워크스페이스 ID 가 필요하다」고 거절하면 입력한 토큰은 두고 ID 칸에서 바로 고치게 한다.
        if (workspace.absorbApiError(e)) return;
        handleApiError(e, '토큰 등록에 실패했습니다.');
      }
      return;
    }

    // Gen:iA — 브라우저 로그인 완료 결과(토큰·API 주소)와 로그인 메타를 함께 등록한다(WP-2174).
    // vision 을 싣지 않는다 — Gen:iA 는 이미지 입력 지정 칸이 없고 서버가 자동 감지한다.
    if (connectionType === 'genia') {
      const login = geniaLogin;
      if (!login) {
        toast.error('Gen:iA 로그인을 먼저 완료하세요.');
        return;
      }
      if (!resolvedModel) {
        toast.error('모델을 선택하거나 직접 입력하세요.');
        return;
      }
      try {
        await register.mutateAsync(geniaRegisterRequest(login, resolvedModel));
        resetForm();
        toast.success('개인 비서를 등록했습니다.');
        void refreshUser();
      } catch (e) {
        handleApiError(e, '등록에 실패했습니다.');
      }
      return;
    }

    // opencode — model 미선택 시 제출 차단.
    if (!resolvedModel) {
      toast.error('모델을 선택하거나 직접 입력하세요.');
      return;
    }
    try {
      await register.mutateAsync({
        provider: 'opencode',
        providerConfig: {
          providerId: presetKey,
          options: { baseURL: baseUrl.trim(), apiKey },
          // 수동 지정일 때만 { [최종 모델 id]: true|false } — 자동이면 키 생략.
          ...(visionConfig ? { vision: visionConfig } : {}),
        },
        model: resolvedModel,
      });
      resetForm();
      toast.success('개인 비서를 등록했습니다.');
      void refreshUser();
    } catch (e) {
      handleApiError(e, '등록에 실패했습니다.');
    }
  };

  // 「모델 불러오기」 중에는 모델이 곧 바뀌므로(목록 도착·오류) 그동안은 등록하지 않는다 — 다시 불러오는 사이
  // 숨은 직접 입력 값이 등록되지 않게(WP-1893·WP-1895, 관리자 WP-1622 와 같은 조건). Gen:iA 도 모델 필수다.
  const submitDisabled =
    register.isPending ||
    ((connectionType === 'opencode' || connectionType === 'genia') &&
      (probe.isLoading || !resolvedModel));

  // 이름 변경 — 명시적 저장(키 입력마다 PUT 금지). 빈값 거부, 성공 시 서버값으로 재동기화.
  const handleNameSave = async () => {
    const trimmed = nameValue.trim();
    if (trimmed.length === 0) {
      toast.error('이름을 입력해주세요.');
      return;
    }
    try {
      await updateName.mutateAsync(trimmed);
      setNameDraft(null);
      toast.success('개인 비서 이름을 변경했습니다.');
    } catch (e) {
      handleApiError(e, '이름 변경에 실패했습니다.');
    }
  };

  // WP-250: 등록 후 이미지 입력 지정(OpenAI 호환 연결만)과 모델 변경 — 자동 감지가 안 되는 커스텀 모델을 재등록 없이 지정할 수 있게 한다.
  // 모델 변경·이미지 입력 저장 규칙(모델을 바꾸면 자동 감지로)은 공통 비서 화면과 같은 훅이 정한다.
  // WP-1322: 생각의 깊이(선택지·보정·모델 변경 시 보정 저장)도 같은 훅이 정한다.
  const {
    isOpencode,
    currentVision,
    changeModel: handleModelChange,
    changeVision: handleVisionChange,
    depthView,
    changeDepth: handleDepthChange,
  } = useAssistantVisionSetting({
    provider: status?.provider,
    vision: status?.vision,
    model: status?.model,
    thinkingDepth: status?.thinkingDepth,
    models: modelOptions,
    modelsLoading,
    save: updateSettings.mutateAsync,
    messages: { success: '비서 설정을 변경했습니다.', error: '비서 설정 변경에 실패했습니다.' },
  });

  // 수동 모델 변경 — 등록 폼과 동일하게 providerId/ 접두 없으면 자동 부여(현재 저장된 model 의
  // providerId 를 재사용). 접두 누락으로 인한 splitOpencodeModel 실행 시점 실패를 여기서도 방지.
  const currentProviderId = providerIdOf(status?.model);
  const handleModelChangeManual = async () => {
    const raw = modelChangeInput.trim();
    if (!raw) return;
    const resolved = withProviderPrefix(raw, currentProviderId);
    await handleModelChange(resolved);
    setModelChangeInput('');
  };

  // WP-139: 추천 질문 모델 — 이 필드만 보낸다(서버가 보낸 필드만 바꾼다). null = 자동.
  const handleSuggestionModelChange = async (suggestionModel: string | null) => {
    try {
      await updateSettings.mutateAsync({ suggestionModel });
      toast.success('비서 설정을 변경했습니다.');
    } catch (e) {
      handleApiError(e, '비서 설정 변경에 실패했습니다.');
    }
  };

  // 개인 비서 해제 — 성공 시 user 갱신(aiAvailable false 로 즉시 반영).
  const handleDisable = async () => {
    try {
      await disable.mutateAsync();
      toast.success('개인 비서를 해제했습니다.');
      void refreshUser();
    } catch (e) {
      handleApiError(e, '개인 비서 해제에 실패했습니다.');
    }
  };

  // 목록이 있어야 Select 로 고를 수 있다 — 빈 목록이면 아래 직접 입력 폴백으로(WP-1895).
  // OpenAI 호환·Gen:iA 두 연결이 같은 칸을 쓴다 — Gen:iA 는 목록을 자동으로 불러온 뒤에야 보인다(WP-2174).
  const modelPicker =
    probe.models != null && probe.models.length > 0 ? (
      <div className="space-y-1.5">
        <Label htmlFor="credential-model-select">모델</Label>
        <Select value={selectedModel} onValueChange={setSelectedModel}>
          <SelectTrigger id="credential-model-select" data-testid="credential-model-select">
            <SelectValue placeholder="선택…" />
          </SelectTrigger>
          <SelectContent>
            {probe.models.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    ) : null;

  // 직접 입력 폴백 — 프로브 실패·빈 목록일 때만 보인다. 접두어는 연결마다 다른다(Gen:iA 는 'genia').
  const modelManual = manualNotice ? (
    <div className="space-y-1.5">
      <p role="alert" className="text-sm text-destructive">
        {manualNotice}
      </p>
      <Label htmlFor="credential-model-manual">모델 id (직접 입력)</Label>
      <Input
        id="credential-model-manual"
        data-testid="credential-model-manual"
        value={manualModel}
        onChange={(e) => setManualModel(e.target.value)}
        placeholder={`${manualPrefix}/model-id`}
        autoComplete="off"
      />
      <p className="text-xs text-muted-foreground">
        실제 모델 id 만 입력해도 됩니다 — 접두어(<code>{manualPrefix}/</code>)는 자동으로 붙습니다.
      </p>
    </div>
  ) : null;

  return (
    <SettingsSection data-help="assistant.personal" title="개인 비서" description="개인 비서를 설정하면 홈을 공통 비서 대신 내 비서가 담당합니다.">

        {status?.configured ? (
          <div className="space-y-4">
            {/* 이름 — 비서를 식별하는 정보라 맨 앞에 둔다. 값 길이에 맞춘 폭 상한(settingsFieldClass). */}
            <div className={cn('space-y-2', settingsFieldClass)}>
              <label className="text-sm font-medium" htmlFor="assistant-name">
                이름
              </label>
              {/* 명시적 저장 — 입력 후 저장 버튼을 눌러야 반영(키 입력마다 PUT 방지). */}
              <div className="flex gap-2">
                <Input
                  id="assistant-name"
                  data-testid="assistant-name-input"
                  value={nameValue}
                  maxLength={50}
                  onChange={(e) => setNameDraft(e.target.value)}
                />
                <Button
                  onClick={handleNameSave}
                  disabled={
                    updateName.isPending ||
                    nameValue.trim().length === 0 ||
                    nameValue.trim() === (status.name ?? '')
                  }
                  data-testid="assistant-name-save"
                >
                  저장
                </Button>
              </div>
            </div>

            <hr className="border-border" />

            {/* 연결·모델·생각의 깊이·연결 해제 — 한 덩어리(관리자 에이전트 상세 "AI 연결 및 모델"
                카드와 동일한 그룹핑·용어). 라벨은 "상태"가 아니라 관리자 카드와 동일하게 "연결" —
                실제로 보여주는 건 연결 방식 배지 + 토큰 라벨이지 범용 상태값이 아니다. */}
            <div className="space-y-2">
              <label className="text-sm font-medium">연결</label>
              {/* 다른 필드(이름/모델/생각의 깊이)와 동일한 h-9/border/rounded 박스로 감싸 —
                  일반 텍스트만 있으면 인풋/셀렉트 사이에서 시각적으로 붕 뜨는 문제 방지.
                  testid 는 컨테이너에 둔다 — tokenLabel 이 없으면 내부 span 이 비어 크기 0이 되어
                  Playwright 의 visibility 판정이 hidden 으로 나오는 것을 방지. */}
              <div
                data-testid="assistant-configured"
                className="flex h-9 w-full items-center gap-2 rounded-md border border-input bg-transparent px-3 text-sm shadow-xs"
              >
                {connectionBadge ? (
                  <Badge variant="secondary" data-testid="assistant-connection-badge">
                    {connectionBadge}
                  </Badge>
                ) : null}
                {limitWaitText ? (
                  <Badge variant="warning" data-testid="assistant-limit-wait-badge">
                    {limitWaitText}
                  </Badge>
                ) : null}
                {status.tokenLabel ? (
                  <span className="text-muted-foreground">{status.tokenLabel}</span>
                ) : null}
              </div>
            </div>

            {/* Gen:iA 로그인 연결(WP-2174) — 로그인 계정 이메일·토큰 만료 예정과 「다시 로그인」.
                토큰 원문은 여기서 다시 보여주지 않는다(서버도 두 번째 상태 응답부터 회수한다). */}
            {status.loginSource === 'genia' ? (
              <div data-testid="assistant-genia-connected" className="space-y-3 rounded-md border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <p className="text-sm font-medium">Gen:iA 로그인</p>
                    {status.loginEmail ? (
                      <p className="break-all text-xs text-muted-foreground">{status.loginEmail}</p>
                    ) : null}
                    {/* 만료 표시(WP-2175) — 7일 안이면 경고 배지(만료 n일 전), 만료면 파괴적 배지(로그인 만료),
                        그 밖(7일 넘음·파싱 실패)은 기존 예정 문구를 그대로 — 배지가 없어도 만료 날짜는 보인다.
                        리뷰 후속 ④: 배지 자리에는 배지 옆에 만료 날짜를 함께 둔다(배지만으로는 언제 만료됐는지 알 수 없다). */}
                    {status.loginExpiresAt ? (
                      loginExpiry.kind === 'none' ? (
                        <p className="text-xs text-muted-foreground">
                          로그인 만료 예정 {formatDateOnly(status.loginExpiresAt)}
                        </p>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant={loginExpiry.kind === 'expired' ? 'destructive' : 'warning'}
                            data-testid="assistant-login-expiry-badge"
                          >
                            {loginExpiry.label}
                          </Badge>
                          <span
                            className="text-xs text-muted-foreground"
                            data-testid="assistant-login-expiry-date"
                          >
                            만료 {formatDateOnlyKst(status.loginExpiresAt)}
                          </span>
                        </div>
                      )
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    variant={reloginEmphasized ? 'default' : 'outline'}
                    size="sm"
                    aria-expanded={reloginOpen}
                    onClick={() => setReloginOpen((v) => !v)}
                    data-testid="assistant-genia-relogin"
                  >
                    {reloginOpen ? '접기' : '다시 로그인'}
                  </Button>
                </div>
                {/* 열면 로그인 칸을 펼친다 — 칸이 사라지면(접기) 진행 중이던 로그인은 취소된다. */}
                {reloginOpen ? (
                  <GeniaBrowserLogin
                    apiBase={MY_GENIA_LOGIN_BASE}
                    idleHint="지금 로그인한 내 Gen:iA 계정을 다시 연결합니다. 완료되면 같은 모델로 바로 갱신됩니다."
                    onSucceeded={(email, result) => void handleGeniaRelogin(email, result)}
                  />
                ) : null}
              </div>
            ) : null}

            {/* 모델·이미지 입력·생각의 깊이·추천 질문 모델 select 묶음 — 넓은 입력 열에서 늘어나지 않게 폭 상한. */}
            <div className={cn('space-y-4', settingsFieldClass)}>
              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="assistant-model">
                  모델
                </label>
                {/* 프로바이더가 모델 목록 조회(GET /models)를 지원하지 않으면(예: 일부 opencode
                    베이스URL) modelOptions 가 항상 비어 있다 — 이는 오류가 아니라 그 프로바이더의
                    정상적인 특성이므로, Select 대신 현재 값 표시 + 직접 입력으로 대체한다. */}
                {modelsLoading ? (
                  <Skeleton className="h-9 w-full" data-testid="assistant-model-loading" />
                ) : modelOptions.length > 0 ? (
                  <Select value={status.model ?? ''} onValueChange={handleModelChange}>
                    <SelectTrigger id="assistant-model" data-testid="assistant-model">
                      <SelectValue placeholder="선택…" />
                    </SelectTrigger>
                    <SelectContent>
                      {modelOptions.map((m) => (
                        <SelectItem key={m.id} value={m.id}>
                          {m.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <>
                    <p className="text-sm" data-testid="assistant-model-current">
                      현재: {status.model ?? '(설정 안 됨)'}
                    </p>
                    <p
                      data-testid="assistant-model-empty"
                      className="text-xs text-muted-foreground"
                    >
                      이 연결은 모델 목록 조회를 지원하지 않습니다 — 정상입니다. 아래에서 모델
                      id를 직접 입력해 변경하세요.
                    </p>
                    <div className="flex gap-2">
                      <Input
                        id="assistant-model"
                        data-testid="assistant-model-manual-input"
                        placeholder={currentProviderId ? `${currentProviderId}/model-id` : 'providerId/model-id'}
                        value={modelChangeInput}
                        onChange={(e) => setModelChangeInput(e.target.value)}
                      />
                      <Button
                        data-testid="assistant-model-manual-apply"
                        onClick={handleModelChangeManual}
                        disabled={!modelChangeInput.trim() || updateSettings.isPending}
                      >
                        변경
                      </Button>
                    </div>
                  </>
                )}
              </div>

              {/* WP-250: 모델 바로 아래 — 지금 모델의 이미지 입력 지정. 고르면 바로 저장되고, 모델을 바꾸면 자동 감지로 돌아간다(OpenAI 호환 연결만). */}
              {isOpencode ? (
                <VisionInputSelect
                  id="assistant-vision"
                  settingsSpacing="space-y-2"
                  testId="assistant-vision"
                  value={currentVision}
                  onChange={(v) => void handleVisionChange(v)}
                  disabled={updateSettings.isPending}
                />
              ) : null}

              <div className="space-y-2">
                <label className="text-sm font-medium" htmlFor="assistant-depth">
                  생각의 깊이
                </label>
                {/* 앱 디자인 시스템 일관성 — shadcn Select 사용 (native <select> 금지) */}
                {/* WP-1322: 「설정 안 함」 + 고른 모델이 받는 단계만. */}
                <Select
                  value={depthView.value}
                  onValueChange={(v) => handleDepthChange(v as ThinkingDepth)}
                  disabled={modelsLoading}
                >
                  <SelectTrigger id="assistant-depth" data-testid="assistant-depth">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {depthView.options.map((d) => (
                      <SelectItem key={d.value} value={d.value}>
                        {d.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* WP-139: 추천 질문 모델 — 생각의 깊이 아래, 연결 해제 위. */}
              <SuggestionModelField
                id="assistant-suggestion-model"
                autoModel={status.suggestionModelAuto}
                value={status.suggestionModel}
                options={modelOptions}
                loading={modelsLoading}
                saving={updateSettings.isPending}
                providerId={currentProviderId}
                onChange={(v) => void handleSuggestionModelChange(v)}
              />
            </div>

            <Button variant="destructive" onClick={handleDisable}>
              연결 해제
            </Button>
          </div>
        ) : (
          <div className="space-y-4">
            {/* 미설정 — 연결 방식 선택 후 등록 */}
            <div className="space-y-1.5">
              <Label>연결 방식</Label>
              <RadioGroup
                value={connectionType}
                onValueChange={(v) => {
                  setConnectionType(v as CredentialProvider);
                  // 연결 종류를 바꾸면 앞 요청과 함께 고른 모델·직접 입력·이미지 입력 선택도 비운다 — 요청만 끊으면
                  // 남은 selectedModel 이 화면에 없는 모델로 「등록」이 켜진다(WP-1900 리뷰 반려 ①).
                  clearLoadedModels();
                }}
                className="grid grid-cols-1 gap-2 sm:grid-cols-3"
              >
                <Label
                  htmlFor="credential-provider-anthropic"
                  className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm font-normal has-[[data-state=checked]]:border-primary"
                >
                  <RadioGroupItem
                    id="credential-provider-anthropic"
                    value="anthropic"
                    data-testid="credential-provider-anthropic"
                  />
                  Claude 구독
                </Label>
                <Label
                  htmlFor="credential-provider-opencode"
                  className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm font-normal has-[[data-state=checked]]:border-primary"
                >
                  <RadioGroupItem
                    id="credential-provider-opencode"
                    value="opencode"
                    data-testid="credential-provider-opencode"
                  />
                  OpenAI 호환
                </Label>
                {/* Gen:iA — 토큰 칸 없이 브라우저 로그인만(WP-2174). */}
                <Label
                  htmlFor="credential-provider-genia"
                  className="flex cursor-pointer items-center gap-2 rounded-md border p-3 text-sm font-normal has-[[data-state=checked]]:border-primary"
                >
                  <RadioGroupItem
                    id="credential-provider-genia"
                    value="genia"
                    data-testid="credential-provider-genia"
                  />
                  Gen:iA
                </Label>
              </RadioGroup>
            </div>

            {/* 토큰·Base URL·API Key 입력 묶음은 폭 상한(라디오 카드·버튼은 제한 없음). */}
            {connectionType === 'anthropic' ? (
              <div className={cn('space-y-4', settingsFieldClass)}>
                <div className="space-y-2">
                  <label className="text-sm font-medium" htmlFor="assistant-token-input">
                    토큰
                  </label>
                  <Input
                    id="assistant-token-input"
                    data-testid="assistant-token-input"
                    type="password"
                    placeholder="sk-ant-oat-..."
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                  />
                </div>
                {/* WP-1496: 워크스페이스를 지정하지 않고 만든 API 키용 — 늘 보이는 선택 칸. */}
                <AnthropicWorkspaceIdField {...workspace.fieldProps} />
              </div>
            ) : connectionType === 'opencode' ? (
              <div className={cn('space-y-3', settingsFieldClass)}>
                <div className="space-y-1.5">
                  <Label htmlFor="credential-preset">프리셋</Label>
                  <Select
                    value={presetKey}
                    onValueChange={(v) => onPresetChange(v as OpencodePresetKey)}
                  >
                    <SelectTrigger id="credential-preset" data-testid="credential-preset">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {OPENCODE_PRESETS.map((p) => (
                        <SelectItem key={p.key} value={p.key}>
                          {p.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="credential-base-url">Base URL</Label>
                  <Input
                    id="credential-base-url"
                    data-testid="credential-base-url"
                    value={baseUrl}
                    onChange={(e) => {
                      setBaseUrl(e.target.value);
                      // 주소가 바뀌면 앞 연결로 불러온 목록·오류를 비운다(WP-1893).
                      clearLoadedModels();
                    }}
                    placeholder="https://api.example.com/v1"
                    autoComplete="off"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="credential-api-key">API Key</Label>
                  <PasswordInput
                    id="credential-api-key"
                    fieldLabel="API Key"
                    data-testid="credential-api-key"
                    value={apiKey}
                    onChange={(e) => {
                      setApiKey(e.target.value);
                      // 키가 바뀌면 앞 연결로 불러온 목록·오류를 비운다(WP-1893).
                      clearLoadedModels();
                    }}
                    autoComplete="off"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void onProbeModels()}
                  disabled={probe.isLoading || !baseUrl.trim() || !apiKey}
                  data-testid="credential-probe-models"
                >
                  {probe.isLoading ? '불러오는 중…' : '모델 불러오기'}
                </Button>

                {modelPicker}

                {modelManual}

                {/* 모델이 정해질 수 있는 상태(목록 노출 또는 프로브 실패·빈 목록 → 수동 입력)에서만 노출. */}
                {probe.models != null || probe.error ? (
                  <VisionInputSelect
                    id="credential-vision"
                    testId="credential-vision"
                    value={vision}
                    onChange={setVision}
                  />
                ) : null}
              </div>
            ) : (
              <div className={cn('space-y-3', settingsFieldClass)}>
                {/* Gen:iA — 토큰·주소 칸 없이 브라우저 로그인 칸만. 완료되면 자동으로 모델을 불러온 뒤 등록한다(WP-2174). */}
                <GeniaBrowserLogin
                  apiBase={MY_GENIA_LOGIN_BASE}
                  idleHint="지금 로그인한 내 Gen:iA 계정을 Microsoft 로그인으로 연결합니다. 토큰을 직접 넣지 않아도 됩니다."
                  onSucceeded={(email, result) => void handleGeniaSucceeded(email, result)}
                />

                {modelPicker}

                {modelManual}
              </div>
            )}

            <Button onClick={() => void submitCredential()} disabled={submitDisabled}>
              {register.isPending ? '저장 중…' : '등록'}
            </Button>
          </div>
        )}
    </SettingsSection>
  );
}
