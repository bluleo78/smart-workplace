package com.workplace.global.ai;

import java.util.Collection;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * AI 의 실행 도구 조회 포트(WP-2245) — 맡을 수 있는 난이도의 도구 기본값을 구성원·관리자 조회가 계산하도록, 그 모듈들이 작업 보고(issue)·실행
 * 설정(agentruntime)을 직접 import 하지 않게 뒤집은 의존이다({@link AgentRuntimeSummaries} 와 같은 방식). 구현은 issue 모듈이
 * 한다.
 */
public interface AgentToolLookup {

  /**
   * AI 들의 실행 도구 — 한 번에 묶어 읽는다(행마다 부르지 않게). 도구를 모르는 AI 는 결과에 키가 없다.
   *
   * @param agentIds AI 사용자 id 들
   */
  Map<Long, String> toolsOf(Collection<Long> agentIds);

  /**
   * 도구를 정하는 한 규칙 — Works 가 띄우는(실행 설정 행이 있는) AI 는 템플릿 이름, 아니면 가장 최근 작업 보고의 도구. 가용성 조회처럼 이미 두 값을 읽은
   * 곳도 이 규칙을 그대로 쓴다.
   *
   * @param setting 실행 설정 요약(없으면 null)
   * @param latestReportedTool 가장 최근 보고 도구(없으면 null)
   */
  static @Nullable String toolOf(
      @Nullable AgentRuntimeSummary setting, @Nullable String latestReportedTool) {
    return setting != null ? setting.templateName() : latestReportedTool;
  }
}
