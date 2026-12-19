package com.workplace.agentruntime.dto;

import java.time.Instant;
import java.util.List;
import java.util.Map;

/**
 * desired 응답의 AI 한 명(WP-1249) — runner 가 Pod 하나를 만들 때 필요한 모든 것. 비밀값 원문은 싣지 않고 {@link
 * RunnerSecretRef} 로 이름·출처·버전만 알린다.
 *
 * @param tenantId 이 AI 가 일할 워크스페이스 — runner 가 Pod 환경 {@code GENIA_WORKS_TENANT} 로 넣는다(여러 워크스페이스에 속한
 *     AI 의 테넌트를 정하려고)
 * @param generation 원하는 상태 세대 — runner 는 Pod 에 붙인 세대와 다를 때만 다시 만든다
 * @param applyNow 지금 바꿔도 되는지(Works 가 계산) — false 면 지금 Pod 를 그대로 둔다
 * @param templateVersion 레지스트리의 현재 템플릿 버전(이미지·자원은 이 버전 값)
 * @param config 관리자가 고른 실행 설정(예: model)
 * @param loginRevision 묶인 로그인 계정의 내용 변경 번호(WP-1450 — 서버 갱신·되가져오기 때 오른다. secret_version 은 그대로라
 *     generation·loginVersion 이 안 바뀌어 Pod 는 갈리지 않고, runner 가 이 번호가 달라진 것만 보고 새 로그인을 받아 간다). 묶인 로그인
 *     계정이 아니면 null
 * @param lastSeenAt AI 의 마지막 활동 시각(WP-3034) — 이벤트 연결(agent_connection)·하트비트(작업 행 heartbeat_at) 중 늦은
 *     것. 둘 다 없으면 null. runner 가 Pod 가 떠 있어도 일하지 못하는 AI 를 알아보는 접속 감시에 쓴다(이벤트 연결만 끊기고 MCP 로 일하는 AI 는
 *     살아 있다고 본다)
 */
public record RunnerDesiredAgent(
    long agentUserId,
    String username,
    long tenantId,
    long generation,
    boolean applyNow,
    String templateName,
    String templateVersion,
    String image,
    Map<String, Object> resources,
    List<Map<String, Object>> sidecars,
    List<Map<String, Object>> plugins,
    Map<String, String> config,
    List<RunnerSecretRef> secrets,
    Long loginRevision,
    Instant lastSeenAt) {}
