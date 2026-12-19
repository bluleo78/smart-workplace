// 에이전트 상세의 「기본 정보」·「역할 할당」·「맡은 일과 지시」·「코드 저장소」·「위험 구역」 섹션(WP-1281).
// 예전 시트의 AgentAvatarSection·AgentIdentitySection·AgentAccessSections(역할)·맡는 프로젝트·삭제 단추를 설정 섹션(SettingsSection) 모양으로 옮겼다.
// 개인 비서(PERSONAL)는 주인 전용이라(WP-1163) 기본 정보·맡은 일은 보기만, 역할·위험 구역은 그리지 않는다(부모가 판정).

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import { settingsFieldClass, SettingsSection } from '@/components/layout/SettingsSection';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { AvatarEditor } from '@/components/users/AvatarEditor';
import { AvatarPicture } from '@/components/users/AvatarPicture';
import { useAvatarUrl } from '@/hooks/avatar-map-context';
import { useAgentGroups, useRefetchGroupsIfUnknown, useSetAgentGroup } from '@/hooks/queries/useAgentGroups';
import { useAfterAvatarChange } from '@/hooks/queries/useAvatars';
import {
  type AgentDifficulty,
  defaultDifficultyLabel,
  DIFFICULTY_HINT,
  DIFFICULTY_LABEL,
  DIFFICULTY_OPTIONS,
} from '@/lib/agentDifficulty';

import { deleteAgentAvatar, uploadAgentAvatar } from '../../../../api/agents';
import { rolesApi } from '../../../../api/roles';
import { usersApi } from '../../../../api/users';
import { useAgentRuntimeProjects } from '../../../../hooks/queries/useAgentRuntime';
import { agentKeys, useDeleteAgent, useRenameAgent } from '../../../../hooks/queries/useAgents';
import { cn, objectParticle } from '../../../../lib/utils';
import { trimInvisible } from '../../../../lib/visibleText';
import type { AgentResponse } from '../../../../types/agent';
import { UserRolesSection } from '../UserAccessSections';

// 설명(맡은 일)·지시 최대 길이 — 서버 RenameAgentRequest 의 @Size 와 같다.
const AGENT_DESCRIPTION_MAX = 500;
const AGENT_INSTRUCTIONS_MAX = 4000;
// 그룹 Select 의 「그룹 없음」 값 — Select 값은 문자열이라 null 대신 쓴다(실제 그룹 id 는 숫자 문자열이라 겹치지 않는다).
const GROUP_NONE = 'none';

/**
 * 그룹 Select 의 고른 값 — 그룹 없음이면 GROUP_NONE, 목록에 있는 그룹이면 그 id 문자열(WP-2916).
 * 저장된 그룹이 목록에 없으면 빈 문자열(고른 값 없음, 자리 표시 글자가 보인다)이라 「그룹 없음」을 고르면 바뀐 값으로 저장된다.
 */
function groupSelectValue(groupId: number | null | undefined, groups: { id: number }[] | undefined): string {
  if (groupId == null) return GROUP_NONE;
  return groups?.some((g) => g.id === groupId) ? String(groupId) : '';
}

/**
 * 아이디 앞뒤에서 뗄 공백 — 서버 `String.strip()` 범위(`Character.isWhitespace`: U+001C–U+001F 구분자 포함)와 JS `trim()` 범위(`\s`: U+00A0·U+FEFF 포함)를 합친 것.
 * strip() 범위만 떼면 예전처럼 붙여 넣은 U+00A0 이 서버 형식 검사에 걸리고, trim() 만 떼면 서버가 떼는 U+001C 가 남는다(WP-2377 리뷰 후속).
 */
// 서버 strip() 이 떼는 U+001C–U+001F 구분자를 같은 범위로 떼려고 제어 문자를 일부러 넣는다.
// eslint-disable-next-line no-control-regex
const USERNAME_EDGE_START = /^[\s\x1C-\x1F]+/;
// eslint-disable-next-line no-control-regex
const USERNAME_EDGE_END = /[\s\x1C-\x1F]+$/;

/**
 * 서버가 저장할 아이디 — 서버 UserService.normalizeAgentUsername(앞뒤 `strip()`)이 저장할 값과 같게 다듬는다(WP-2377 리뷰 후속).
 * 저장 성공 뒤 이 값을 상세 캐시에 먼저 쓰므로, `trim()` 만으로 다듬으면 다시 받기가 실패했을 때 서버에 없는 아이디가 머리글·입력에 남는다.
 * 서버 형식 검사(글자·숫자와 . _ @ + -)에 걸리는 값은 저장이 실패해 캐시에 쓰지 않으니 검사까지 옮길 필요는 없다.
 */
function normalizeAgentUsername(raw: string): string {
  return raw.replace(USERNAME_EDGE_START, '').replace(USERNAME_EDGE_END, '');
}

/** 개인 비서 안내 — 관리자는 보기만 한다. */
const OWNER_MANAGED = '이 AI는 주인이 관리합니다.';

/**
 * 기본 정보 — 아바타·이름·아이디. 목록과 담당자 고르기에 보이는 모습이다.
 * 저장은 이름·아이디만 보내고 맡은 일·지시는 싣지 않는다 — 빼면 서버가 그대로 두므로, 화면을 연 뒤 다른 곳에서 바뀐 맡은 일을 되돌리지 않는다(WP-2279).
 */
export function AgentBasicInfoSection({ agent }: { agent: AgentResponse }) {
  const rename = useRenameAgent();
  const setGroup = useSetAgentGroup();
  const groups = useAgentGroups();
  const qc = useQueryClient();
  // 저장된 그룹이 캐시 목록에 없으면(다른 관리자가 만든 그룹) 그룹 목록을 다시 받는다(목록 탭과 같은 공용 훅).
  useRefetchGroupsIfUnknown([agent.groupId], groups.data);
  // 그룹 칸 자리 표시 글자 — 고른 값이 없을 때(목록에 없는 그룹·받는 중·실패) 보인다.
  const groupPlaceholder = groups.data ? '목록에 없는 그룹' : groups.isError ? '그룹을 불러오지 못했습니다' : '그룹 불러오는 중…';
  const avatarUrl = useAvatarUrl(agent.id);
  const refreshAvatars = useAfterAvatarChange();
  // 이름·아이디는 고친 값만 따로 든다(WP-2377) — 처음 연 값을 상태로 붙들면 화면을 연 뒤 다른 관리자가 바꾼 이름·아이디가
  // 입력에 보이지 않아, 저장하면 옛 값으로 되돌린다. 손대지 않은 칸은 다시 받은 상세(agent) 값을 따른다(「맡은 일과 지시」와 같은 초안 훅).
  const name = useTextDraft(agent.name, trimInvisible);
  const username = useTextDraft(agent.username, normalizeAgentUsername);
  const personal = agent.type === 'PERSONAL';
  const dirty = name.changed || username.changed;
  // 보낼 모양으로 다듬어 비지 않았는지 본다 — 제로폭 공백뿐인 이름처럼 trim() 으로는 남지만 서버가 비우는 값을 막는다.
  const valid = trimInvisible(name.value) !== '' && normalizeAgentUsername(username.value) !== '';

  return (
    <SettingsSection
      data-help="agent.profile"
      title="기본 정보"
      description={personal ? OWNER_MANAGED : undefined}
      data-testid="agent-basic-section"
    >
      {personal ? (
        // 개인 비서 — 보기만(이름·아이디 편집과 아바타 바꾸기는 주인 전용).
        <div className="flex items-center gap-3">
          <span className="relative flex size-11 shrink-0 items-center justify-center rounded-lg bg-ai-accent-subtle text-sm font-semibold text-ai-accent">
            <AvatarPicture userId={agent.id} name={agent.name} px={44} className="rounded-lg">
              {agent.name.slice(0, 1)}
            </AvatarPicture>
          </span>
          <div className="min-w-0 text-sm">
            <p className="font-medium">{agent.name}</p>
            <p className="text-muted-foreground">{agent.username}</p>
          </div>
        </div>
      ) : (
        <>
          <AvatarEditor
            testId="agent-avatar"
            // 목록과 같은 AI 모양(둥근 네모·AI 색·이름 첫 글자, WP-2762)
            variant="ai"
            userId={agent.id}
            name={agent.name}
            avatarUrl={avatarUrl}
            upload={async (file, crop) => {
              await uploadAgentAvatar(agent.id, file, crop);
              await refreshAvatars();
            }}
            reset={async () => {
              await deleteAgentAvatar(agent.id);
              await refreshAvatars();
            }}
          />
          <div className={cn('space-y-1.5', settingsFieldClass)}>
            <Label htmlFor="agent-name-input">이름</Label>
            <Input id="agent-name-input" data-testid="agent-name-input" value={name.value} maxLength={50} onChange={(e) => name.set(e.target.value)} />
          </div>
          <div className={cn('space-y-1.5', settingsFieldClass)}>
            <Label htmlFor="agent-username-input">아이디</Label>
            <Input
              id="agent-username-input"
              data-testid="agent-username-input"
              value={username.value}
              maxLength={50}
              aria-describedby={username.changed ? 'agent-username-help' : undefined}
              onChange={(e) => username.set(e.target.value)}
            />
            {/* 칸 바로 옆에서 알아야 하는 주의라 매뉴얼 도움말로 옮기지 않는다. 아이디를 바꿨을 때만 보인다(WP-2823). */}
            {username.changed && (
              <p id="agent-username-help" className="text-xs text-warning-text">
                예전 아이디 멘션은 끊김
              </p>
            )}
          </div>
          {/* 그룹(WP-2916) — 이름·아이디와 달리 고르면 바로 저장한다(목록의 「그룹 옮기기」와 같은 동작). 그룹을 받는 동안은 잠근다.
              저장된 그룹이 캐시 목록에 없으면(다른 관리자가 만든 그룹) 고른 값 없이 「목록에 없는 그룹」으로 보여 「그룹 없음」을 골라 뺄 수 있게 한다 — 「그룹 없음」을 고른 값으로 두면 다시 골라도 바뀐 것이 없어 저장되지 않는다(리뷰 후속). */}
          <div className={cn('space-y-1.5', settingsFieldClass)}>
            <Label htmlFor="agent-group-select">그룹</Label>
            <Select
              value={groupSelectValue(agent.groupId, groups.data)}
              // 그룹 목록이 없으면(받는 중·실패) 잠근다 — 있는 그룹을 「목록에 없는 그룹」으로 잘못 보여 빼게 하지 않게.
              disabled={setGroup.isPending || !groups.data}
              onValueChange={(v) => setGroup.mutate({ userId: agent.id, groupId: v === GROUP_NONE ? null : Number(v) })}
            >
              <SelectTrigger id="agent-group-select" data-testid="agent-group-select">
                <SelectValue placeholder={groupPlaceholder} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={GROUP_NONE}>그룹 없음</SelectItem>
                {(groups.data ?? []).map((g) => (
                  <SelectItem key={g.id} value={String(g.id)}>
                    {g.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            disabled={!dirty || !valid || rename.isPending}
            data-testid="agent-identity-save"
            onClick={() => {
              // 보낸 칸의 draft 만 기억한다 — 저장 뒤에는 이 칸만 놓고, 보내지 않은 칸·저장 중에 더 고친 칸은 남긴다(WP-2377).
              const sentUsername = username.sent;
              const sentName = name.sent;
              // WP-2381: 바뀐 칸(아이디·이름)만 보낸다 — 맡은 일은 이 절의 몫이 아니라 싣지 않는다(옛 값으로 덮어쓰지 않게).
              // 보내고 캐시에 쓸 값은 서버가 저장할 모양으로 다듬는다(WP-2377 리뷰 후속) — 아이디는 서버 strip() 과 같게,
              // 이름은 서버 PersonNames.normalize(NFC·앞뒤 보이지 않는 글자 지움)와 같은 trimInvisible 로.
              const savedPatch: Pick<Partial<AgentResponse>, 'username' | 'name'> = {
                ...(sentUsername ? { username: normalizeAgentUsername(sentUsername.text) } : {}),
                ...(sentName ? { name: trimInvisible(sentName.text) } : {}),
              };
              rename.mutate(
                { userId: agent.id, ...savedPatch },
                {
                  // 저장한 값을 상세 캐시에 먼저 써 둔 뒤 보낸 칸만 놓는다(「맡은 일과 지시」와 같은 방식, WP-2279) — 다시 받기를 기다리지 않아도,
                  // 다시 받기가 실패해도 칸이 옛 값으로 돌아가 저장한 것을 잃은 것처럼 보이지 않는다(WP-2377). 실패 때는 위 안내 줄이 낡았을 수 있다고 알리고,
                  // 다시 받으면 서버 값(다듬은 값 포함)이 이 값을 바꿔 쓴다. 저장이 실패하면 아무것도 놓지 않아 다시 누를 수 있다.
                  onSuccess: () => {
                    qc.setQueryData<AgentResponse>(agentKeys.detail(agent.id), (old) => (old ? { ...old, ...savedPatch } : old));
                    username.release(sentUsername);
                    name.release(sentName);
                  },
                },
              );
            }}
          >
            저장
          </Button>
        </>
      )}
    </SettingsSection>
  );
}

// 역할 목록은 역할 화면이 react-query 를 쓰지 않아 무효화할 길이 없으니 상세를 열 때마다 다시 읽는다(staleTime 0).
const roleKeys = {
  user: (id: number) => [...agentKeys.all, 'access', id] as const,
  roles: ['agent-access', 'roles'] as const,
};

/** 역할 할당 — 구성원 상세와 같은 섹션(UserRolesSection)을 쓴다. 에이전트 응답에 역할이 없어 계정 상세(/users/:id)를 따로 읽는다. */
export function AgentRolesSection({ agent }: { agent: AgentResponse }) {
  const qc = useQueryClient();
  const user = useQuery({ queryKey: roleKeys.user(agent.id), queryFn: () => usersApi.getUserById(agent.id).then((r) => r.data) });
  const roles = useQuery({ queryKey: roleKeys.roles, queryFn: () => rolesApi.getRoles().then((r) => r.data), staleTime: 0 });
  if (user.isError || roles.isError) {
    return (
      <SettingsSection data-help="agent.roles" title="역할 할당">
        <p className="text-sm text-destructive" data-testid="agent-access-error">
          역할을 불러오지 못했습니다.
        </p>
      </SettingsSection>
    );
  }
  if (!user.data || !roles.data) {
    return (
      <SettingsSection data-help="agent.roles" title="역할 할당">
        <Skeleton className="h-24 w-full" />
      </SettingsSection>
    );
  }
  return (
    <UserRolesSection
      key={agent.id}
      data-help="agent.roles"
      user={user.data}
      allRoles={roles.data}
      onSaved={async (updated) => {
        // 진행 중인 재조회를 먼저 취소한다 — 저장 전에 시작해 늦게 끝난 응답이 캐시를 덮으면 역할 칸이 그것을 서버 역할로 받아(WP-3072)
        // 방금 한 체크를 되돌린다(WP-3086). onSaved 뒤에 시작된 재조회는 그대로 받는다.
        await qc.cancelQueries({ queryKey: roleKeys.user(agent.id) });
        qc.setQueryData(roleKeys.user(agent.id), updated);
      }}
    />
  );
}

/** 난이도 고르기 값 — DEFAULT=도구 기본값(저장 값 없음). */
type DifficultyChoice = 'DEFAULT' | AgentDifficulty;

type ChoiceDraft<T extends string> = { value: T; base: T };

/** 저장된 난이도의 고르기 값 — 출처가 SET 일 때만 등급, 아니면 DEFAULT(도구 기본). */
function difficultyChoiceOf(agent: AgentResponse): DifficultyChoice {
  return agent.maxDifficultySource === 'SET' && agent.maxDifficulty ? agent.maxDifficulty : 'DEFAULT';
}

/** 고른 값을 base(고를 때의 저장 값)로 되돌렸는데 그사이 저장 값이 바뀌었으면 손대지 않은 것과 같아 저장 값을 따른다. */
function isLiveDraft<T extends string>(draft: ChoiceDraft<T> | null, saved: T): draft is ChoiceDraft<T> {
  return draft !== null && (draft.value !== draft.base || draft.base === saved);
}

/**
 * 저장된 값 위에 고른 값만 따로 드는 고르기 초안(WP-2411) — useTextDraft 의 고르기 판이다.
 * 저장 값과 같은 값을 골라도 초안을 지우지 않고 base 와 함께 든다 — 지우면 저장 중에 저장 전 값으로 되돌려 고른 선택이
 * 저장이 끝나 저장 값이 바뀌는 순간 말없이 사라졌다. release 는 저장 성공 뒤 보낸 초안은 놓고, 저장 중에 고른 초안은 base 를 보낸 값으로 옮긴다.
 * release 의 savedNow 는 부르는 쪽이 저장 성공 순간 캐시에서 읽은 지금 저장 값이다(WP-2411 리뷰 후속) — 렌더 뒤 effect 로 갱신하는 ref 는
 * 저장 중 다시 받은 값이 아직 그려지기 전이면 옛 값이라, 다시 받은 값에 가려진 초안을 살려 남의 변경을 덮어쓸 틈이 있었다.
 */
function useChoiceDraft<T extends string>(saved: T) {
  const [draft, setDraft] = useState<ChoiceDraft<T> | null>(null);
  const live = isLiveDraft(draft, saved);
  const changed = live && draft.value !== saved;
  return {
    value: live ? draft.value : saved,
    changed,
    /** 저장할 때 보낼 초안 — 바뀌지 않았으면 null(놓지도 않는다). */
    sent: changed ? draft : null,
    set: (value: T) => setDraft({ value, base: saved }),
    release: (sent: ChoiceDraft<T> | null, savedNow: T) => {
      if (!sent) return;
      setDraft((cur) => {
        if (cur === null || cur === sent) return null;
        // 다시 받은 저장 값에 이미 가려진 초안은 놓는다 — 살리면 사라진 선택이 되살아나 남의 변경을 덮어쓴다.
        // 다만 지금 저장 값이 보낸 값이면 그건 이 저장의 결과를 먼저 다시 받은 것이라 남의 변경이 아니다 — 저장 중 고른 값을 버리지 않는다(리뷰 후속).
        if (savedNow !== sent.value && !isLiveDraft(cur, savedNow)) return null;
        // 남은 초안은 저장 중에 고른 것이다 — 보낸 값이 새 저장 값이 되므로 base 를 옮겨 그 선택을 남긴다.
        return { value: cur.value, base: sent.value };
      });
    },
  };
}

/**
 * 저장된 값 위에 고친 값만 따로 드는 글 칸(WP-2279) — draft null 은 손대지 않음이라 보이는 값은 다시 받은 저장 값을 따른다.
 * draft 는 고친 글과 고칠 때의 저장 값(base)을 함께 든다. 고친 글이 base 와 (앞뒤 공백을 걷어) 같으면 실제로 고친 게 없는 칸이라,
 * 그사이 다시 받은 저장 값이 바뀌었으면 그 값을 따른다(리뷰: 고쳤다 되돌린 칸이 옛 글을 붙들어 남의 수정을 덮어쓰지 않게).
 * base 가 그대로면 고친 글을 그대로 보인다 — 치는 중인 앞뒤 공백을 지우지 않는다.
 * changed 는 실제로 고쳤고 앞뒤 공백을 걷어도 지금 저장 값과 다를 때만 참이다.
 * 「기본 정보」의 이름·아이디도 같은 훅을 쓴다(WP-2377).
 * normalize 는 서버가 저장할 모양으로 다듬는 함수다(기본 trim) — 저장 때 보내고 캐시에 쓰는 값과 같은 함수를 줘야 base·저장 값 비교가 어긋나지 않는다(WP-2377 리뷰 후속).
 */
type TextDraft = { text: string; base: string };

/** useTextDraft 의 기본 다듬기 — 맡은 일·지시. */
const trimText = (text: string) => text.trim();

function useTextDraft(saved: string, normalize: (text: string) => string = trimText) {
  const [draft, setDraft] = useState<TextDraft | null>(null);
  // 고친 뒤 다시 받은 저장 값이 고친 글과 (앞뒤 공백을 걷어) 같아졌으면 놓는다(WP-2377) — 다른 관리자가 같은 값으로 저장했거나
  // 서버가 다듬어 같아진 것이라 더 들 까닭이 없고, 붙들면 그 뒤 또 바뀐 저장 값을 옛 고친 글로 덮어쓴다.
  // 저장 값이 바뀐 렌더에서만 본다 — 치는 중인 끝 띄어쓰기를 지우지 않고, 저장 뒤 base 를 보낸 값으로 옮긴 draft 를 캐시가 바뀌기 전 렌더에서
  // 놓아 버리지 않게(release 와 캐시 쓰기는 따로 그려질 수 있다). 렌더 중 상태 맞추기(이전 렌더 정보로 상태 조정 — React 권장 방식).
  const [seenSaved, setSeenSaved] = useState(saved);
  if (saved !== seenSaved) {
    setSeenSaved(saved);
    // base 가 이미 새 저장 값이면(저장 성공 뒤 release 가 base 를 보낸 값으로 옮긴 draft) 저장이 도는 동안 더 친 글이라 놓지 않는다 —
    // 놓으면 그 사이 친 끝 띄어쓰기가 사라진다(WP-2377 자체 리뷰).
    if (draft !== null && normalize(draft.text) === saved && draft.base !== saved) setDraft(null);
  }
  // 렌더마다 다듬기는 한 번만 한다.
  const normalized = draft === null ? null : normalize(draft.text);
  const live = draft !== null && (normalized !== draft.base || draft.base === saved);
  const changed = live && normalized !== saved;
  return {
    value: live ? draft.text : saved,
    changed,
    /** 저장할 때 보낼 draft — 바뀌지 않은 칸은 null(보내지도 놓지도 않는다). */
    sent: changed ? draft : null,
    set: (text: string) => setDraft({ text, base: saved }),
    /**
     * 저장 성공 뒤 — 보낸 그 draft 만 놓는다. 저장이 도는 동안 더 친 글자는 남긴다.
     * 저장이 도는 동안 고친 draft 는 저장 전 값을 base 로 들었으니 보낸 값으로 base 를 옮긴다(WP-2377 리뷰 후속) — 그대로 두면
     * 저장 중에 옛 값으로 되돌려 친 칸이 「손대지 않은 칸」으로 읽혀, 캐시에 쓴 보낸 값이 되돌린 값을 말없이 대신한다.
     */
    release: (sent: TextDraft | null) => {
      if (!sent) return;
      const sentText = normalize(sent.text);
      setDraft((cur) => {
        if (cur === sent) return null;
        if (cur !== null && cur.base === sent.base) return { text: cur.text, base: sentText };
        return cur;
      });
    },
  };
}

/**
 * 맡은 일과 지시 — 맡은 일(설명, WP-455)은 다른 AI 가 일을 맡길 상대를 고를 때 읽고, 지시(WP-1077)는 이 AI 가 이슈를 맡을 때마다 따른다.
 * 지시는 실행 방식(기본·외부·작업 공간)과 상관없이 따르므로 칸을 늘 열어 둔다(WP-1368 — 예전엔 기본 방식에서 막았다). 개인 비서만 주인이 정해 막는다.
 */
export function AgentDutySection({ agent }: { agent: AgentResponse }) {
  const rename = useRenameAgent();
  const qc = useQueryClient();
  const savedDescription = agent.description ?? '';
  const savedInstructions = agent.instructions ?? '';
  // 맡은 일·지시는 고친 값만 따로 든다(WP-2279) — 처음 연 값을 붙들면 다른 칸만 고쳐 저장해도 화면을 연 뒤
  // 다른 곳에서 바뀐 값을 옛 값으로 덮어쓴다. 손대지 않은 칸은 다시 받은 저장 값을 따른다.
  const description = useTextDraft(savedDescription);
  const instructions = useTextDraft(savedInstructions);
  // 맡을 수 있는 난이도(WP-2245) — 고르기 값은 DEFAULT(도구 기본)|HIGH|MID|LOW. 저장된 값은 출처가 SET 일 때만 등급, 아니면 DEFAULT.
  const savedDifficulty = difficultyChoiceOf(agent);
  // 고르고 아직 저장하지 않은 등급만 초안으로 들고, 없으면 저장된 값을 보인다(WP-2245 리뷰 후속·WP-2411).
  // 처음 연 값을 상태로 붙들면 다른 관리자가 바꾼 뒤 맡은 일만 고쳐 저장할 때 옛 등급이 새 등급을 덮어쓴다.
  const difficultyDraft = useChoiceDraft<DifficultyChoice>(savedDifficulty);
  const difficulty = difficultyDraft.value;
  const personal = agent.type === 'PERSONAL';
  // 맡은 일이나 지시·난이도 중 하나라도 저장된 값과 다르면 저장할 수 있다(지시는 실행 방식과 상관없이 따른다, WP-1368).
  const difficultyChanged = difficultyDraft.changed;
  const dirty = description.changed || instructions.changed || difficultyChanged;

  return (
    <SettingsSection
      data-help="agent.work"
      title="맡은 일과 지시"
      description={personal ? OWNER_MANAGED : undefined}
      data-testid="agent-duty-section"
    >
      <div className="space-y-1.5">
        <Label htmlFor="agent-description-input">맡은 일</Label>
        <Textarea
          id="agent-description-input"
          data-testid="agent-description-input"
          value={description.value}
          maxLength={AGENT_DESCRIPTION_MAX}
          rows={3}
          disabled={personal}
          placeholder={personal ? undefined : '예: 코드 리뷰'}
          onChange={(e) => description.set(e.target.value)}
        />
        {/* 칸 설명은 매뉴얼 도움말(맡은 일과 지시를 적는다)로 옮겼다(WP-1281·WP-1507) — 글자 수만 남긴다. */}
        <div className="flex justify-end">
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {description.value.length} / {AGENT_DESCRIPTION_MAX}
          </span>
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="agent-instructions-input">지시</Label>
        <Textarea
          id="agent-instructions-input"
          data-testid="agent-instructions-input"
          value={instructions.value}
          maxLength={AGENT_INSTRUCTIONS_MAX}
          rows={6}
          disabled={personal}
          placeholder={personal ? undefined : '예: 화면이 바뀌면 시안을 함께 올린다'}
          onChange={(e) => instructions.set(e.target.value)}
        />
        {/* 지시가 무엇인지는 매뉴얼 도움말에 있다 — 맡은 일 칸처럼 글자 수만 남긴다. */}
        <div className="flex justify-end">
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {instructions.value.length} / {AGENT_INSTRUCTIONS_MAX}
          </span>
        </div>
      </div>
      {/* 옛 서버 응답에는 난이도 칸이 없어 있을 때만 그린다. */}
      {agent.defaultMaxDifficulty && (
        <div className="space-y-1.5">
          <Label htmlFor="agent-difficulty-select">맡을 수 있는 난이도</Label>
          <Select value={difficulty} disabled={personal} onValueChange={(v) => difficultyDraft.set(v as DifficultyChoice)}>
            <SelectTrigger id="agent-difficulty-select" data-testid="agent-difficulty-select" className={settingsFieldClass}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="DEFAULT">{defaultDifficultyLabel(agent.defaultMaxDifficulty, agent.difficultyTool)}</SelectItem>
              {DIFFICULTY_OPTIONS.map((level) => (
                <SelectItem key={level} value={level}>
                  {DIFFICULTY_LABEL[level]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{DIFFICULTY_HINT}</p>
        </div>
      )}
      {!personal && (
        <Button
          disabled={!dirty || rename.isPending}
          data-testid="agent-duty-save"
          onClick={() => {
            // 보낸 칸의 draft 만 기억한다 — 보내지 않은 칸(앞뒤 공백만 더함 등)은 저장 뒤에도 놓지 않는다(리뷰 후속).
            const sentDescription = description.sent;
            const sentInstructions = instructions.sent;
            const sentDifficulty = difficultyDraft.sent;
            // 저장에 성공하면 상세 캐시에 바로 쓸 값 — 서버가 저장한 것과 같다.
            const savedPatch: Partial<AgentResponse> = {
              ...(sentDescription ? { description: sentDescription.text.trim() } : {}),
              ...(sentInstructions ? { instructions: sentInstructions.text.trim() } : {}),
              ...(difficultyChanged
                ? difficulty === 'DEFAULT'
                  ? { maxDifficultySource: 'DEFAULT' as const, maxDifficulty: agent.defaultMaxDifficulty }
                  : { maxDifficultySource: 'SET' as const, maxDifficulty: difficulty }
                : {}),
            };
            rename.mutate({
              userId: agent.id,
              // WP-2381: 아이디·이름은 「기본 정보」 절의 몫이라 싣지 않는다 — 빼면 서버가 그대로 둔다.
              // 맡은 일도 바뀌었을 때만 보낸다 — 빈 문자열이면 서버가 지우고, 빼면 서버가 저장된 값을 그대로 둔다.
              // WP-2279: 지시·난이도만 고쳤는데 화면을 연 뒤 다른 곳에서 바뀐 맡은 일을 옛 값으로 덮어쓰지 않게 한다.
              ...(description.changed ? { description: description.value.trim() } : {}),
              // 지시는 저장된 값과 달라졌을 때만 보낸다 — 빈 문자열이면 서버가 지우고, 빼면 서버가 저장된 값을 그대로 둔다.
              // WP-1368: 맡은 일만 고쳤는데 화면을 연 뒤 다른 곳(다른 관리자·주인)에서 바뀐 지시를 옛 값으로 덮어쓰지 않게 한다.
              ...(instructions.changed ? { instructions: instructions.value.trim() } : {}),
              // 난이도도 바뀌었을 때만 보낸다 — 「기본」은 빈 문자열(서버가 지워 도구 기본으로), 빼면 서버가 그대로 둔다.
              ...(difficultyChanged ? { maxDifficulty: difficulty === 'DEFAULT' ? '' : difficulty } : {}),
            }, {
              // 저장했으면 보낸 고친 값을 놓고 다시 받은 저장 값을 따른다 — 붙들고 있으면 나중에 바뀐 값을 또 덮어쓴다.
              // 저장한 값을 상세 캐시에 먼저 써 둔 뒤 놓는다 — 다시 받기를 기다리지 않아도, 다시 받기가 실패해도
              // 칸이 옛 글로 돌아가 저장한 것을 잃은 것처럼 보이지 않는다(리뷰 후속). 다시 받으면 서버 값이 이 값을 바꿔 쓴다.
              onSuccess: () => {
                // 저장 중 다시 받은 값까지 담긴 캐시의 지금 저장 값 — 보낸 값을 쓰기 전에 읽는다(WP-2411 리뷰 후속).
                const cached = qc.getQueryData<AgentResponse>(agentKeys.detail(agent.id));
                // 캐시가 없으면(저장 중 지워짐) 견줄 다시 받은 값도 없으니 보낸 값을 지금 저장 값으로 본다 — 클릭 때의 옛 값으로 판단하지 않는다.
                const difficultyNow = cached ? difficultyChoiceOf(cached) : (sentDifficulty?.value ?? savedDifficulty);
                qc.setQueryData<AgentResponse>(agentKeys.detail(agent.id), (old) => (old ? { ...old, ...savedPatch } : old));
                difficultyDraft.release(sentDifficulty, difficultyNow);
                description.release(sentDescription);
                instructions.release(sentInstructions);
              },
            });
          }}
        >
          저장
        </Button>
      )}
    </SettingsSection>
  );
}

/** 저장소 주소 → 「github.com/owner/name」(앞 프로토콜·끝 .git 을 뗀다). */
function repoLabel(url: string | null): string {
  if (!url) return '';
  return url.replace(/^[a-z]+:\/\//, '').replace(/^git@([^:]+):/, '$1/').replace(/\.git$/, '');
}

/**
 * 코드 저장소 — 이 AI 가 맡는 프로젝트(멤버이고 저장소가 연결된 곳, 고르지 않는다). Works 가 실행하는 AI·외부 AI 만.
 * 외부 AI 는 Works 가 코드를 받아 주지 않아, 도구를 띄운 컴퓨터의 GitHub 로그인이 필요하다는 것을 함께 알린다.
 */
export function AgentRepoSection({ agent }: { agent: AgentResponse }) {
  const projects = useAgentRuntimeProjects(agent.id);
  return (
    <SettingsSection data-help="agent.repos" title="코드 저장소" data-testid="agent-repo-section">
      {projects.isLoading ? (
        <Skeleton className="h-10 w-full max-w-2xl" />
      ) : projects.data && projects.data.length > 0 ? (
        <ul className="max-w-2xl space-y-1.5" data-testid="agent-runtime-projects">
          {projects.data.map((p) => (
            <li key={p.projectKey} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-md bg-muted/50 px-3 py-2 text-sm">
              <span className="rounded bg-background px-1.5 py-0.5 font-mono text-xs">{p.projectKey}</span>
              <span className="truncate">{p.name}</span>
              <span className="ml-auto truncate text-xs text-muted-foreground">
                {repoLabel(p.repositoryUrl)}
                {p.repositoryBranch ? ` (${p.repositoryBranch})` : ''}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">맡는 프로젝트 없음</p>
      )}
      {/* 무엇이 나오는지·외부 AI 의 GitHub 로그인 안내는 매뉴얼 도움말(맡는 프로젝트를 확인한다)로 옮겼다(WP-1281·WP-1507). */}
      <Link to="/projects" className="inline-block text-xs text-primary hover:underline">
        프로젝트 목록 열기
      </Link>
    </SettingsSection>
  );
}

/** 위험 구역 — 에이전트 삭제(확인 창 ④). 남은 기록이 있으면 서버가 삭제 대신 사용을 중지한다(WP-705). 지우면 목록으로 돌아간다. */
export function AgentDangerSection({ agent }: { agent: AgentResponse }) {
  const navigate = useNavigate();
  const remove = useDeleteAgent();
  const [open, setOpen] = useState(false);
  return (
    <SettingsSection data-help="agent.danger" tone="danger" title="위험 구역" data-testid="agent-danger-section">
      <Button
        variant="outline"
        className="text-destructive hover:text-destructive"
        disabled={remove.isPending}
        onClick={() => setOpen(true)}
        data-testid={`agent-delete-${agent.id}`}
      >
        에이전트 삭제
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent size="sm" data-testid="agent-confirm-dialog" data-help="agent.danger">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {agent.name}
              {objectParticle(agent.name)} 삭제할까요?
            </AlertDialogTitle>
            <AlertDialogDescription>
              실행을 멈추고 접속 키를 모두 폐기한 뒤 지웁니다. 이 AI가 남긴 기록이 있으면 지우지 않고 사용 중지로 바꿉니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="agent-confirm-cancel">취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-testid="agent-confirm-confirm"
              onClick={() =>
                remove.mutate(agent.id, {
                  // 기록이 남아 사용 중지로 바뀐 경우엔 이 상세에 그대로 머문다(다시 사용으로 바꿀 수 있게).
                  onSuccess: (result) => {
                    if (result === 'DELETED') navigate('/settings/agents');
                  },
                })
              }
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  );
}
