package com.workplace.agentaccount.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.DecimalMax;
import jakarta.validation.constraints.DecimalMin;
import jakarta.validation.constraints.NotNull;
import java.math.BigDecimal;
import java.time.Instant;

/**
 * Pod 사용량 보고 요청(WP-3042) — Antigravity(Gemini) AI 의 Pod 가 `agy usage --json` 에서 뽑은 5시간·주간 창의 사용률을
 * 알린다. 서버가 저장된 로그인으로 직접 조회하면 Pod 안 프로그램의 로그인이 풀릴 수 있어 Pod 가 자기 AI 키로 올린다.
 *
 * @param loginVersion runner 로그인 version(env `GENIA_LOGIN_VERSION`, desired 의 `login.version` 과 같은
 *     값 — 보통 묶인 계정의 `secret_version`, 이관 백필로 묶인 AI 는 옛 연결 id. `AgentAccountPodSource.versionId`) —
 *     지금 묶음의 로그인 version(versionId)과 다르면 옛 로그인의 보고라 저장하지 않는다
 * @param fiveHour 5시간 창(없을 수 있다)
 * @param weekly 주간 창(없을 수 있다) — 5시간 창과 둘 다 없으면 400
 */
public record AgentUsageReportRequest(
    @NotNull Long loginVersion, @Valid Window fiveHour, @Valid Window weekly) {

  /** 두 창 중 하나는 있어야 한다 — 둘 다 없으면 저장할 값이 없다. */
  @AssertTrue(message = "5시간 창과 주간 창 중 하나는 있어야 해요")
  public boolean isAnyWindowPresent() {
    return fiveHour != null || weekly != null;
  }

  /**
   * 한 창의 사용률.
   *
   * @param usedPercent Gemini 계열 사용률(0~100) — 이 값만 상태·한도 알림 판정에 쓰인다
   * @param resetsAt 창이 초기화되는 시각(`reset_time` 이 없으면 null)
   * @param secondaryUsedPercent Claude·GPT 계열 사용률(0~100, 없으면 null) — 표시용
   * @param secondaryResetsAt Claude·GPT 계열 창의 초기화 시각(없으면 null)
   */
  public record Window(
      @NotNull @DecimalMin("0") @DecimalMax("100") BigDecimal usedPercent,
      Instant resetsAt,
      @DecimalMin("0") @DecimalMax("100") BigDecimal secondaryUsedPercent,
      Instant secondaryResetsAt) {}
}
