package com.workplace.agentruntime.service;

import com.workplace.agentruntime.dto.RunnerModelProbeSecretResponse;
import com.workplace.auth.dto.ModelOption;
import java.util.List;
import java.util.Optional;
import tools.jackson.databind.JsonNode;

/**
 * runner 가 모델 목록 받기(WP-3014)를 읽고 쓰는 창구 — 받기 행은 agentaccount 모듈이 가지므로 agentruntime 은 이 인터페이스만 보고,
 * 구현은 agentaccount 가 둔다({@link com.workplace.auth.service.PodAccountSource} 와 같은 꼴 — agentruntime 이
 * agentaccount 를 import 하지 않게). 모든 메서드는 runner 토큰의 위치({@code locationId})로 좁힌다.
 */
public interface RunnerModelProbeSource {

  /** 이 위치에서 runner 가 지금 돌려야 할 받기의 id — 만료 전 PENDING 만(읽기 전용 — 만료는 거르기만 한다). */
  List<Long> pendingIdsAt(long locationId);

  /**
   * 받기용 로그인 정보 원문 — 그 위치의 유효 PENDING 이고 계정이 아직 그 원문 버전(폐기·교체 전)일 때만. 아니면 empty(요청이 만료됐으면 이때 FAILED
   * 로 쓴다). 원문은 로그·예외에 싣지 않는다.
   */
  Optional<RunnerModelProbeSecretResponse> secretFor(long locationId, long probeId);

  /**
   * runner 의 결과를 반영한다. 그 위치의 받기 행이 아니거나 없으면 false(404), 그 밖에는 true — 이미 끝났거나 만료된 행이면 아무것도 쓰지 않고
   * true(늦게 온 결과는 조용히 받는다). {@code usage}(WP-3043)는 이 결과를 받아들였고 ok 일 때만 그 계정의 사용량으로 저장한다 — 없거나 잘못돼도
   * 모델 결과는 그대로다.
   */
  boolean complete(
      long locationId,
      long probeId,
      boolean ok,
      List<ModelOption> models,
      String reason,
      JsonNode usage);
}
