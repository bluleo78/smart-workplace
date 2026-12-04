package com.workplace.agentruntime.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

/**
 * runner 의 관찰 상태 보고(WP-1249) — 이 위치에서 본 AI 별 Pod 상태. 한 번에 200명까지.
 *
 * @param metricsAvailable 이 위치에서 CPU·메모리 사용량을 잴 수 있는지(WP-1280) — false 는 클러스터에 사용량
 *     API(metrics-server)가 없음. null 은 이번엔 모름(일시 오류·옛 runner)이라 저장된 값을 그대로 둔다.
 * @param quota 네임스페이스 쿼터 수용량(WP-1819) — null 은 이번엔 모름이라 저장된 값을 그대로 둔다. capacity 가 null 이면 쿼터 없음으로
 *     저장값을 지운다.
 * @param nodeDisks 노드 디스크 상태(WP-2361) — 측정 회차·압박 신호가 있을 때만 실린다. null(옛 runner·보낼 것 없음)이면 아무것도 저장하지
 *     않는다.
 */
public record RunnerObservedRequest(
    @NotNull @Size(max = 200) List<@Valid RunnerObservedAgent> agents,
    Boolean metricsAvailable,
    @Valid RunnerQuota quota,
    @Valid @Size(max = 100) List<RunnerNodeDisk> nodeDisks) {

  /** 사용량 가능 여부 없이 AI 상태만 보내는 보고(옛 runner 와 같은 모양). */
  public RunnerObservedRequest(List<RunnerObservedAgent> agents) {
    this(agents, null, null, null);
  }
}
