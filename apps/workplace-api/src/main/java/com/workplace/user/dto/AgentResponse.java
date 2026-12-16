package com.workplace.user.dto;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.workplace.global.ai.AgentDifficulty;
import com.workplace.global.ai.DifficultySource;
import java.time.Instant;
import java.time.LocalDateTime;
import lombok.With;

/**
 * 에이전트 관리 목록 항목. UserResponse 에 유형(type)과 소유자(ownerName)를 더한다.
 *
 * <p>type: PERSONAL=개인 비서(소유자 있음) · WORKSPACE=공통 비서(테넌트 지정) · REGULAR=일반(관리자 생성 워크스페이스 에이전트).
 * ownerName 은 PERSONAL 일 때 소유자(사람) 이름, 그 외 null.
 *
 * <p>WP-371: runtime 은 실행 방식(INTERNAL|EXTERNAL), lastKeyUsedAt 은 폐기되지 않은 API 키의 last_used_at 최댓값(키가
 * 없거나 한 번도 안 쓰였으면 null) — 외부 에이전트가 실제로 접속 중인지 가늠하는 용도.
 *
 * <p>WP-455: description 은 설명(역할) — 다른 AI 가 일을 맡길 상대를 고를 때 읽는다. 비어 있으면 null.
 *
 * <p>WP-1077: instructions 는 지시 — 그 AI 자신이 이슈를 맡을 때마다 따르는 규칙(관리자 목록에만, 다른 AI 는 못 본다). 비어 있으면 null.
 *
 * <p>WP-1273: runMode 는 서버가 판정한 실제 실행 방식(SERVER|WORKSPACE|EXTERNAL). runtime(DB 값)만으로는 Works 가 작업
 * 공간을 띄우는 AI(EXTERNAL + 실행 설정)와 직접 띄운 도구가 접속하는 AI(EXTERNAL, 설정 없음)가 구분되지 않아, 화면이 다시 추론하지 않게 서버가 정해
 * 준다.
 *
 * <p>WP-1707: pluginVersion·pluginVersionAt 은 외부 AI 의 genia-works 플러그인이 AI 키 요청에 실어 보낸 버전과 그 버전이 처음
 * 보고된 시각 — 활성 키 중 가장 최근에 쓰인 키의 값(지금 돌고 있는 쪽)이다. 보고가 없으면 null. latestPluginVersion 은 이 릴리스의 플러그인
 * 버전(workplace.agent-runtime.plugin-version, 비면 null). 「업데이트 필요」 판정은 웹 한 곳(pluginUpdateInfo)에서만 한다.
 *
 * <p>WP-2245: maxDifficulty·maxDifficultySource 는 맡을 수 있는 난이도의 적용 값과 출처(SET|DEFAULT),
 * defaultMaxDifficulty 는 저장 값과 무관한 도구 기본값, difficultyTool 은 그 기본값의 근거 도구(managed 는 템플릿 이름, 아니면 마지막
 * 보고 도구 — 모르면 null, 화면이 「기본 — 중 (모름)」 으로 보인다). 저장소는 maxDifficulty 에 저장 값만 넣고, 서비스가 도구와 합쳐 네 칸을 정한다.
 *
 * <p>WP-2916: groupId 는 소속 에이전트 그룹 id(없으면 null = 그룹 없음). 개인 비서는 항상 null.
 */
public record AgentResponse(
    Long id,
    String username,
    String email,
    String name,
    boolean isActive,
    @JsonFormat(pattern = "yyyy-MM-dd'T'HH:mm:ss") LocalDateTime createdAt,
    String type,
    String ownerName,
    String runtime,
    String runMode,
    Instant lastKeyUsedAt,
    String description,
    String instructions,
    String pluginVersion,
    Instant pluginVersionAt,
    String latestPluginVersion,
    @With AgentDifficulty maxDifficulty,
    @With DifficultySource maxDifficultySource,
    @With AgentDifficulty defaultMaxDifficulty,
    @With String difficultyTool,
    Long groupId) {

  public static final String TYPE_PERSONAL = "PERSONAL";
  public static final String TYPE_WORKSPACE = "WORKSPACE";
  public static final String TYPE_REGULAR = "REGULAR";

  /** 실행 방식 — 「기본」: 서버 ai-agent 가 이슈·멘션에 바로 답한다. */
  public static final String RUN_MODE_SERVER = "SERVER";

  /** 실행 방식 — Works 가 실행 설정대로 작업 공간(Pod)을 띄워 실행한다. */
  public static final String RUN_MODE_WORKSPACE = "WORKSPACE";

  /** 실행 방식 — 직접 띄운 도구가 AI 키로 접속한다. */
  public static final String RUN_MODE_EXTERNAL = "EXTERNAL";

  /**
   * DB 의 실행 방식과 실행 설정 유무로 실제 실행 방식을 정한다 — INTERNAL 이면 설정이 남아 있어도 「기본」(서버가 답한다), EXTERNAL 이면 실행 설정이
   * 있을 때만 작업 공간.
   */
  public static String runModeOf(String runtime, boolean hasRuntimeSetting) {
    if (!AgentRuntime.EXTERNAL.equals(runtime)) return RUN_MODE_SERVER;
    return hasRuntimeSetting ? RUN_MODE_WORKSPACE : RUN_MODE_EXTERNAL;
  }
}
