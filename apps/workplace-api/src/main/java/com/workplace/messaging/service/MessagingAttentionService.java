package com.workplace.messaging.service;

import com.workplace.airun.AiCall;
import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.context.AiRunContext;
import com.workplace.airun.context.AiRunKinds;
import com.workplace.auth.service.AssistantLimitGuard;
import com.workplace.auth.service.AssistantResolution;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.messaging.outbound.AiAgentMessagingClient;
import com.workplace.messaging.outbound.MessagingDomainEvents.AttentionChangedEvent;
import com.workplace.messaging.outbound.dto.MessagingClassifyRequest;
import com.workplace.messaging.repository.ChannelMemberRepository;
import com.workplace.messaging.repository.ChannelRepository;
import com.workplace.messaging.repository.ConversationAttentionRepository;
import com.workplace.messaging.repository.MessageRepository;
import com.workplace.messaging.repository.MessagingClassifyWatermarkRepository;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 메시징 어텐션 — 일반 채널 메시지 도착 시 "암묵적 관련성"을 AI 로 발굴해 conversation_attention 에 기록.
 *
 * <p>비용 깔때기: ① 도메인 게이트(DM 제외) → ② 이름 프리필터(무료, 멤버 이름 토큰 없으면 AI 미호출) → ③ watermark 게이트(버스트 코얼레싱: 마지막
 * 분류 이후 새 메시지 없으면 AI 0) → ④ 배치 조회 → ⑤ AI(haiku) 1회 호출 → ⑥ 결과로 fan-out.
 *
 * <p>directed(DM/멘션/스레드) 경로는 호출 안 함 — 요약 라이브 쿼리가 처리.
 */
@Service
@Slf4j
@RequiredArgsConstructor
public class MessagingAttentionService {

  private final MessageRepository messageRepo;
  private final ChannelRepository channelRepo;
  private final ChannelMemberRepository memberRepo;
  private final ConversationAttentionRepository attnRepo;
  private final MessagingClassifyWatermarkRepository wmRepo;
  private final AiAgentMessagingClient aiClient;
  private final AssistantResolver assistantResolver;
  private final AssistantLimitGuard limitGuard;
  private final ApplicationEventPublisher publisher;

  /** 한 배치에서 가져올 최대 메시지 수. */
  private static final int BATCH_LIMIT = 30;

  /** 분류에 사용할 haiku 모델 — 비용 깔때기 설계상 비서 설정 모델이 아닌 고정값. */
  private static final String CLASSIFY_MODEL = "claude-haiku-4-5-20251001";

  /** 분류 1회 호출 예산 — 비서 설정(대화형 compose 기준)과 무관한 분류 전용 값. */
  private static final int CLASSIFY_MAX_TURNS = 4;

  /** AI 호출 실행 상한 표 — 분류는 MESSAGING_CLASSIFY 값을 싣는다(WP-2111). */
  private final AiCallTimeouts timeouts;

  /**
   * 비동기 진입점 — @Async 스레드에서 새 트랜잭션을 열어 tenant GUC 를 주입한다. (작성자 스레드 컨텍스트에 의존하지 않음 — fail-safe RLS).
   *
   * <p>분류는 LLM 호출(최대 60초)을 품으므로 공유 이벤트 발사 풀(aiAgentEventExecutor)이 아닌 전용 풀에서 돌려 그 풀의 고갈을
   * 막는다(WP-1818).
   */
  @Async("messagingAttentionExecutor")
  @Transactional
  public void onChannelMessage(long channelId) {
    onChannelMessageSync(channelId);
  }

  /**
   * 테스트·동기 호출용 본체. 비용 깔때기 ①~⑥. 트리거 메시지 id 는 받지 않는다 — watermark 비교는 본체에서 maxMessageId(channelId)로
   * 재조회한다.
   *
   * @param channelId 메시지가 속한 채널
   */
  @Transactional
  public void onChannelMessageSync(long channelId) {
    // ① 도메인 게이트: DM 은 이 경로를 타지 않음 (1:1/그룹 DM → 요약 라이브 쿼리 경로).
    if ("DM".equals(channelRepo.findKind(channelId))) return;

    // ③ watermark 게이트(핵심 비용 레버 + 버스트 코얼레싱):
    //    마지막 분류 이후 새 메시지가 없으면 AI 0 — "변함없는 대화는 재분류 없음".
    long wm = wmRepo.get(channelId);
    long maxId = messageRepo.maxMessageId(channelId);
    if (maxId <= wm) return;

    // 멤버 목록 (userId + name) — 이름 토큰 생성 + AI 멤버 목록 전달용.
    // 멤버가 없는 채널은 배치 조회 없이 watermark 전진 후 종료 (불필요한 DB 쿼리 차단).
    var members = memberRepo.listMembers(channelId);
    if (members.isEmpty()) {
      wmRepo.advance(channelId, maxId);
      return;
    }

    // 배치 조회: watermark 이후 메시지만 (과거 재독 없음, 비용 상한 BATCH_LIMIT).
    var batch = messageRepo.listRecentUnreadForChannel(channelId, wm, BATCH_LIMIT);
    if (batch.isEmpty()) {
      wmRepo.advance(channelId, maxId);
      return;
    }

    // ② 이름 프리필터(무료): 멤버당 { 풀네임, 이름파트 } 2개 토큰만 사용.
    //    이름파트 = 한국어 호명 관습상 성을 뗀 부분 (예: "양동희" → "동희", 3자 미만이면 풀네임=이름파트).
    //    "양동" 같은 2자 슬라이딩 토큰은 일반 어휘와 겹쳐 과매칭(AI 비용 낭비) 위험이 있어 제거.
    //    예) "양동희" → {"양동희", "동희"} → "동희가 배포했나?" 에서 "동희" 일치.
    List<String> nameTokens = new ArrayList<>();
    for (var m : members) {
      String name = m.name();
      if (name == null || name.length() < 2) continue;
      // 공백 제거 후 풀네임 + 이름파트 토큰 추가
      String compact = name.replaceAll("\\s+", "");
      nameTokens.add(compact); // 풀네임
      // 이름파트: 3자 이상이면 첫 자(성) 제거, 미만이면 풀네임과 동일
      String givenName = compact.length() >= 3 ? compact.substring(1) : compact;
      if (!givenName.equals(compact)) {
        nameTokens.add(givenName);
      }
    }

    long newWatermark = batch.get(batch.size() - 1).id();

    // 배치 본문에 이름 토큰이 하나라도 등장하지 않으면 AI 미호출 + watermark 전진(재분류 방지).
    boolean anyName =
        batch.stream()
            .anyMatch(
                msg ->
                    msg.body() != null
                        && nameTokens.stream().anyMatch(tok -> msg.body().contains(tok)));
    if (!anyName) {
      wmRepo.advance(channelId, newWatermark);
      return;
    }

    // 채널 단위 작업이라 공용 비서(토큰 보유)로 호출한다. 예전엔 id 2 하드코딩이라 운영에서 HUMAN 을 가리켰다(WP-110).
    // 비서가 없으면 이름필터 skip 과 같이 watermark 만 전진 — 설정 후 과거 배치를 몰아 재분류하지 않는다.
    AssistantResolution resolution = assistantResolver.workspaceResolution();
    // WP-2108: 한도 대기면 건너뛰고 기록.
    AssistantSpec spec =
        limitGuard
            .specOrSkip(
                resolution,
                AiRunKinds.MESSAGING_CLASSIFY,
                AiRunContext.auto("CHANNEL", String.valueOf(channelId)))
            .orElse(null);
    // 한도 대기는 watermark 를 올리지 않는다 — 올리면 그동안의 메시지가 영영 분류되지 않는다. 풀린 뒤 다음 메시지가 한 배치로 이어 분류한다.
    if (spec == null && resolution.isWaiting()) return;
    if (spec == null) {
      wmRepo.advance(channelId, newWatermark);
      return;
    }

    // ⑤ AI 호출 1회 — 배치 메시지 + 멤버 목록을 haiku 에 전달.
    var req =
        new MessagingClassifyRequest(
            batch.stream()
                .map(b -> new MessagingClassifyRequest.Msg(b.authorName(), b.body()))
                .toList(),
            members.stream()
                .map(m -> new MessagingClassifyRequest.Member(m.userId(), m.name()))
                .toList(),
            spec.agentUserId(),
            CLASSIFY_MODEL,
            CLASSIFY_MAX_TURNS,
            timeouts.timeoutMs(AiCall.MESSAGING_CLASSIFY));
    log.info("messaging-classify 호출 channel={} batch={}", channelId, batch.size());
    var res = limitGuard.call(spec, () -> aiClient.classify(req)); // 한도 실패면 그 자격을 대기로 건다(WP-2108)

    // 결과 유무와 무관하게 watermark 전진 — relevant=[] 여도 영구 재분류 차단.
    wmRepo.advance(channelId, newWatermark);

    // ⑥ 양성 결과만 fan-out write. upsert 는 멱등(읽은 뒤 새 관련 메시지 도착 시 reason/watermark 갱신).
    for (var rel : res.relevant()) {
      attnRepo.upsert(channelId, rel.userId(), rel.reason(), newWatermark);
    }

    // 열려 있는 화면이 바로 다시 받도록 표시가 붙은 채널 멤버에게 알린다(WP-3658). 판정이 멤버가 아닌 id 를 돌려줘도 보내지 않는다.
    var memberIds = members.stream().map(m -> m.userId()).collect(Collectors.toSet());
    List<Long> flagged =
        res.relevant().stream()
            .map(rel -> rel.userId())
            .filter(memberIds::contains)
            .distinct()
            .toList();
    if (!flagged.isEmpty()) {
      publisher.publishEvent(new AttentionChangedEvent(channelId, flagged));
    }
  }
}
