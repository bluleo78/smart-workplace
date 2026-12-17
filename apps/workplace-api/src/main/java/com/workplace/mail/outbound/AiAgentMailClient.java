package com.workplace.mail.outbound;

import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.exception.MailAiUnavailableException;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentResult;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalResult;
import com.workplace.mail.outbound.MailAiMessages.ClassifyBatchRequest;
import com.workplace.mail.outbound.MailAiMessages.ClassifyBatchResult;
import com.workplace.mail.outbound.MailAiMessages.ComposeDraftRequest;
import com.workplace.mail.outbound.MailAiMessages.ComposeDraftResult;
import com.workplace.mail.outbound.MailAiMessages.DraftCoachingRequest;
import com.workplace.mail.outbound.MailAiMessages.DraftCoachingResult;
import com.workplace.mail.outbound.MailAiMessages.IssueDraftRequest;
import com.workplace.mail.outbound.MailAiMessages.IssueDraftResult;
import com.workplace.mail.outbound.MailAiMessages.LearnCategoryRequest;
import com.workplace.mail.outbound.MailAiMessages.LearnCategoryResult;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckRequest;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckResult;
import com.workplace.mail.outbound.MailAiMessages.ReplyDraftRequest;
import com.workplace.mail.outbound.MailAiMessages.ReplyDraftResult;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckRequest;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckResult;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.MediaType;
import org.springframework.web.client.HttpStatusCodeException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * ai-agent 의 POST
 * /mail/{analyze-content,analyze-personal,reply-draft,draft-coaching,compose-draft,issue-draft} 동기
 * 호출(7d · WP-149). 무재시도(CLI cold-start 동기). 503 → MailAiUnavailableException(친화 메시지), 그 외 실패 →
 * MailAiException(502). AiAgentComposeClient 미러.
 */
@Slf4j
public class AiAgentMailClient {

  /** ai-agent 호출이 실패(HTTP 오류·연결 실패)했을 때 사용자에게 보이는 문구 — 두 실패 경로가 같은 글자를 쓰도록 한 곳에 둔다(WP-2957). */
  private static final String AI_REQUEST_FAILED = "AI 요청에 실패했습니다. 잠시 후 다시 시도해주세요.";

  private final RestClient restClient;
  private final String internalToken;

  public AiAgentMailClient(RestClient.Builder builder, String internalToken) {
    this.restClient = builder.build();
    this.internalToken = internalToken;
  }

  /** 답장 초안 요청 → 초안 본문. */
  public ReplyDraftResult replyDraft(ReplyDraftRequest req) {
    return post("/mail/reply-draft", req, ReplyDraftResult.class);
  }

  /** 초안 코칭 요청 → 코칭 노트 + 개선본. */
  public DraftCoachingResult coachDraft(DraftCoachingRequest req) {
    return post("/mail/draft-coaching", req, DraftCoachingResult.class);
  }

  /** WP-576 새 메일 초안 요청 → 본문(+제목). */
  public ComposeDraftResult composeDraft(ComposeDraftRequest req) {
    return post("/mail/compose-draft", req, ComposeDraftResult.class);
  }

  /** #520 이슈 초안 요청 → 제목·본문·우선순위·추천 프로젝트. */
  public IssueDraftResult issueDraft(IssueDraftRequest req) {
    return post("/mail/issue-draft", req, IssueDraftResult.class);
  }

  /**
   * ai-agent 에 POST 요청을 전송한다.
   *
   * <p>503 은 MailAiUnavailableException(사용자 친화 메시지), 그 외 HTTP 오류·IO 오류는 MailAiException 으로 변환.
   */
  private <T> T post(String uri, Object body, Class<T> type) {
    try {
      return restClient
          .post()
          .uri(uri)
          .header("Authorization", "Internal " + internalToken)
          .contentType(MediaType.APPLICATION_JSON)
          .body(body)
          .retrieve()
          .body(type);
    } catch (HttpStatusCodeException e) {
      String b = e.getResponseBodyAsString();
      if (e.getStatusCode().value() == 503) {
        log.warn("ai-agent mail 미설정/불가: {}", b); // 재기동 중에도 난다 — 배치가 연속 횟수로 판단(WP-166)
        // 원인에 503 응답 예외를 싣는다 — 한도 도우미(WP-2108)가 본문의 PROVIDER_LIMIT 을 읽는다.
        throw new MailAiUnavailableException("AI 비서를 사용할 수 없습니다. 잠시 후 다시 시도해주세요.", e);
      }
      log.error("ai-agent mail 실패: status={} body={}", e.getStatusCode(), b);
      throw new MailAiException(AI_REQUEST_FAILED, e);
    } catch (RestClientException e) {
      // 연결·읽기 실패는 ai-agent 재기동 중에도 난다 — 배치 호출부가 연속 횟수로 판단하므로 WARN(WP-166)
      log.warn("ai-agent mail 실패: {}", e.getMessage());
      throw new MailAiException(AI_REQUEST_FAILED, e);
    }
  }

  /** WP-149 ③ 원본 분석 → 분류·객관 요약(요청한 항목만). */
  public AnalyzeContentResult analyzeContent(AnalyzeContentRequest req) {
    return post("/mail/analyze-content", req, AnalyzeContentResult.class);
  }

  /** WP-185 분류 일괄 — 여러 메일을 LLM 1회로 분류. 실패 시 기존 post 와 같은 예외(503 → MailAiUnavailableException). */
  public ClassifyBatchResult classifyBatch(ClassifyBatchRequest req) {
    return post("/mail/classify-batch", req, ClassifyBatchResult.class);
  }

  /** WP-149 ④ 개인 분석 → 회신필요 원판정·개인 요약·보조 분류(요청한 항목만). */
  public AnalyzePersonalResult analyzePersonal(AnalyzePersonalRequest req) {
    return post("/mail/analyze-personal", req, AnalyzePersonalResult.class);
  }

  /**
   * WP-1341 분류 교정 학습 → 메일 기억 한 줄(CREATE·UPDATE) 또는 NONE. 구 ai-agent 는 404, 모델 출력 오류는 502 로
   * 실패한다(호출자가 NONE 으로 처리).
   */
  public LearnCategoryResult learnCategory(LearnCategoryRequest req) {
    return post("/mail/learn-category", req, LearnCategoryResult.class);
  }

  /**
   * WP-2394 회신 대기 답장 판정 → ANSWERED·INTERIM·UNRELATED + 근거 인용. 실패는 다른 호출과 같은 예외(503 →
   * MailAiUnavailableException, 그 외 MailAiException) — 호출자가 커서를 옮기지 않고 다음 회차에 재시도한다.
   */
  public ReplyCheckResult replyCheck(ReplyCheckRequest req) {
    return post("/mail/reply-check", req, ReplyCheckResult.class);
  }

  /**
   * WP-2395 내가 할 일 스레드 판정 → CANCELED·DONE_BY_OTHER·NONE + 근거 인용. 실패는 다른 호출과 같은 예외(503 →
   * MailAiUnavailableException, 그 외 MailAiException).
   */
  public TaskCheckResult taskCheck(TaskCheckRequest req) {
    return post("/mail/task-check", req, TaskCheckResult.class);
  }
}
