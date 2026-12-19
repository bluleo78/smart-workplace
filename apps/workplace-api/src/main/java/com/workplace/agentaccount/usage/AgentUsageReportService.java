package com.workplace.agentaccount.usage;

import com.workplace.agentaccount.dto.AgentUsageReportRequest;
import com.workplace.auth.service.AgentProviders;
import com.workplace.auth.service.PodAccountSource;
import com.workplace.global.tenant.TenantContext;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * Pod 사용량 보고 서비스(WP-3042). Antigravity AI 의 Pod 가 올린 5시간·주간 사용률을, AI 가 묶인 Gemini 계정의 사용량으로 저장한다 —
 * 서버가 저장된 로그인으로 직접 조회하지 못하는(Pod 의 로그인이 풀릴 수 있는) 종류라 Pod 가 보고한다.
 *
 * <p>저장 조건은 모델 목록 보고({@code AgentReportedModelService})와 같은 결이다 — AI 가 묶인 계정이 폐기되지 않은 Gemini 이고 보고의
 * loginVersion 이 지금 묶음의 runner 로그인 version({@code AgentAccountPodSource.versionId} — 보통 계정의 {@code
 * secret_version}, 이관 백필 AI 는 옛 연결 id)일 때만 저장한다. 아니면(묶음 없음·Claude 같은 다른 종류·계정을 바꾸는 중의 옛 Pod·테넌트 미정)
 * 조용히 무시한다 — Pod 가 어긋남으로 실패 신호를 받지 않게. 평문 로그인 정보는 다루지 않고 로그에도 아무것도 싣지 않는다.
 */
@Service
@RequiredArgsConstructor
public class AgentUsageReportService {

  private final PodAccountSource podAccountSource;
  private final AgentAccountUsageCollector collector;

  /**
   * 보고를 저장한다(저장 조건은 클래스 설명 — 창이 하나도 없는 보고는 수집기가 버린다). 사용률은 소수 둘째 자리로 반올림(HALF_UP)하고 한도 도달 여부는
   * provider 가 알리지 않으므로 false — 한도 판정은 사용률(100% 이상)로 한다. 한도에 새로 닿으면 수집기의 저장 경로가 활성 관리자에게 알린다.
   */
  public void report(long agentUserId, AgentUsageReportRequest req) {
    Long tenantId = TenantContext.get();
    if (tenantId == null) return;
    PodAccountSource.BoundRef bound =
        podAccountSource.findBoundRefs(List.of(agentUserId)).get(agentUserId);
    if (bound == null
        || !AgentProviders.GEMINI.equals(AgentProviders.normalize(bound.ref().provider()))
        || bound.ref().id() != req.loginVersion()) {
      return;
    }
    Instant now = Instant.now();
    List<UsageSnapshot> windows = new ArrayList<>();
    if (req.fiveHour() != null) windows.add(snapshot(UsageWindow.FIVE_HOUR, req.fiveHour(), now));
    if (req.weekly() != null) windows.add(snapshot(UsageWindow.WEEKLY, req.weekly(), now));
    collector.saveReported(
        tenantId, bound.accountId(), bound.secretVersion(), new UsageReading(windows, false));
  }

  /** 보고된 창 하나를 저장용 스냅샷으로 — 사용률은 소수 둘째 자리로 맞춘다. */
  private static UsageSnapshot snapshot(
      UsageWindow window, AgentUsageReportRequest.Window w, Instant now) {
    return new UsageSnapshot(
        window,
        scale(w.usedPercent()),
        w.resetsAt(),
        null,
        now,
        scale(w.secondaryUsedPercent()),
        w.secondaryResetsAt());
  }

  private static BigDecimal scale(BigDecimal v) {
    return v == null ? null : v.setScale(2, RoundingMode.HALF_UP);
  }
}
