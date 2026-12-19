package com.workplace.agentruntime.service;

import com.workplace.agentruntime.dto.RunnerModelProbeResultRequest;
import com.workplace.agentruntime.dto.RunnerModelProbeSecretResponse;
import com.workplace.agentruntime.dto.RunnerPrincipal;
import com.workplace.agentruntime.exception.RunnerSecretNotFoundException;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;

/**
 * runner 의 모델 목록 받기 원문 받기·결과 보고(WP-3014). 일부러 트랜잭션을 열지 않는다 — 시간이 지난 받기를 FAILED 로 쓴 뒤 404 를 던지므로,
 * 여기서 트랜잭션을 열면 그 예외가 만료 쓰기까지 되돌린다. 읽기·쓰기는 {@link RunnerModelProbeSource} 구현이 각자 트랜잭션으로 한다. 위치는 항상
 * runner 토큰의 위치로 좁힌다.
 */
@Service
@RequiredArgsConstructor
public class RunnerModelProbeService {

  private final RunnerModelProbeSource source;

  /** 받기용 로그인 정보 원문 — 이 위치의 유효 PENDING 이 아니면(다른 위치·끝남·만료·없음) RUNNER_SECRET_NOT_FOUND 404. */
  public RunnerModelProbeSecretResponse secret(RunnerPrincipal principal, long probeId) {
    return source
        .secretFor(principal.locationId(), probeId)
        .orElseThrow(() -> new RunnerSecretNotFoundException("받을 모델 목록 요청이 없습니다"));
  }

  /** 결과 보고 — 이 위치의 받기가 아니면 RUNNER_SECRET_NOT_FOUND 404, 그 밖에는 조용히 받는다(늦은 결과는 무시). */
  public void result(RunnerPrincipal principal, long probeId, RunnerModelProbeResultRequest req) {
    boolean found =
        source.complete(
            principal.locationId(), probeId, req.ok(), req.models(), req.reason(), req.usage());
    if (!found) throw new RunnerSecretNotFoundException("받을 모델 목록 요청이 없습니다");
  }
}
