package com.workplace.auth.service;

import com.workplace.auth.dto.ModelOption;
import java.util.List;
import java.util.Optional;

/**
 * AI 가 묶인 Gemini 계정의 모델 목록 받기(WP-3014)를 읽고 다시 걸고 Pod 보고를 반영하는 창구 — 받기 행은 agentaccount 모듈이 가지므로 auth
 * 는 이 인터페이스만 보고, 구현은 agentaccount 가 둔다({@link PodAccountSource} 와 같은 꼴 — auth 가 agentaccount 를
 * import 하지 않게).
 *
 * <p>받기 행은 계정의 <b>현재</b> secret_version 별로 하나라 같은 계정을 쓰는 AI 들이 한 목록을 나눈다.
 */
public interface AccountModelProbeSource {

  /**
   * 계정(묶인 gemini 계정)의 현재 secret_version 의 받기 행 — 목록과 받기 상태. 행이 없으면 empty. 호출자가 AI 의 묶음에서 이미 읽은 계정
   * id 를 넘긴다(묶음·계정을 다시 읽지 않게).
   */
  Optional<ProbeView> forAccount(long accountId);

  /**
   * 목록을 다시 받는다 — 행을 PENDING·요청 시각 지금·목록·사유·끝난 시각 비움으로 되돌리고 위치를 다시 고른다(위치가 없으면 바로 FAILED). 묶인 gemini
   * 계정이 없으면 400(MODEL_PROBE_NOT_SUPPORTED), 유효한 PENDING 이면 409(MODEL_PROBE_IN_PROGRESS).
   *
   * @return 쓴 뒤의 받기 상태 — PENDING 또는 FAILED
   */
  String refresh(long agentUserId);

  /**
   * Pod 가 보고한 목록을 받기 결과로 반영한다 — 호출자(보고 서비스)가 이미 묶인 gemini 계정을 확인했고 보고의 loginVersion 이 그 계정의 runner
   * 버전과 같음을 본 뒤에 부른다. 그 계정의 현재 secret_version 의 행을 READY·그 목록으로 만든다(받기보다 실제 값에 가까워 가장 최근 것이 이긴다).
   *
   * @param modelsJson 정리된 저장 형식 JSON({@link ModelOptionJson#serialize}) — 비어 있는 보고는 호출자가 걸러 부르지 않는다
   */
  void onPodReport(long accountId, long secretVersion, String modelsJson);

  /**
   * 받기 상태 한 건 — {@code models} 는 READY 일 때의 목록(아니면 빈 목록), {@code probe} 는 응답 계약의 받기 상태: READY 면
   * null, 아니면 PENDING·FAILED(5분을 넘은 PENDING 은 FAILED).
   */
  record ProbeView(List<ModelOption> models, String probe) {}
}
