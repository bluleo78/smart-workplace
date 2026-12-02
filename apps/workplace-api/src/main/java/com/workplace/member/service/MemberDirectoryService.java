package com.workplace.member.service;

import com.workplace.global.ai.AgentSlotCounter;
import com.workplace.global.ai.AgentToolLookup;
import com.workplace.global.ai.ResolvedDifficulty;
import com.workplace.global.dto.PageResponse;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.UnicodeNames;
import com.workplace.member.dto.MemberSummary;
import com.workplace.member.repository.MemberDirectoryRepository;
import com.workplace.user.dto.UserKind;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 구성원 디렉터리 서비스 (#833).
 *
 * <p>테넌트 경계를 이 레이어에서 확정한다 — user/membership 은 RLS 비대상 전역 테이블이라 컨텍스트를 읽어 명시적으로 넘기지 않으면 경계가 사라진다. 인증된
 * 요청이므로 active 테넌트가 반드시 있어야 한다.
 */
@Service
@RequiredArgsConstructor
public class MemberDirectoryService {

  private final MemberDirectoryRepository repository;
  private final AgentSlotCounter agentSlotCounter;
  private final AgentToolLookup agentToolLookup;

  /**
   * 보는 사람 없이 부르는 목록 — 개인 비서는 모두 뺀다(WP-638, {@link #list(Long, String, String, boolean, int, int)}).
   */
  @Transactional(readOnly = true)
  public PageResponse<MemberSummary> list(
      String search, String kind, boolean includeInactive, int page, int size) {
    return list(null, search, kind, includeInactive, page, size);
  }

  /**
   * 구성원 목록. viewerId(보는 사람)의 개인 비서만 남기고 남의 개인 비서는 뺀다(WP-638) — 주인 전용 AGENT 가 멘션 후보에 섞여 남이 주인 키로 부르던
   * 문제.
   */
  @Transactional(readOnly = true)
  public PageResponse<MemberSummary> list(
      Long viewerId, String search, String kind, boolean includeInactive, int page, int size) {
    long tenantId = TenantContext.require();
    // 검색어 NFC 정규화(WP-554) — 맥 붙여넣기 등 NFD(자모 분리) 한글이 완성형 저장값과 맞지 않던 것을 맞춘다(UnicodeNames 참조).
    // 앞뒤 공백은 떼고 공백뿐이면 조건 없음(WP-930) — 「 bob」처럼 공백이 붙으면 있는 사람도 결과가 없었다. 이슈 목록 검색과 같게 맞춘다.
    String nfc = search == null || search.isBlank() ? null : UnicodeNames.toNfc(search.strip());
    // offset 은 long 으로 — page×size 가 int 를 넘으면 음수 offset 이 되어 「음수」 400 이 났다(WP-552). 끝을 넘는 page 는 빈
    // 목록.
    List<MemberSummary> content =
        withDifficulties(
            repository.findPage(
                tenantId, viewerId, nfc, kind, includeInactive, (long) page * size, size));
    // 카운트도 같은 검색·필터 조건으로 — 조건이 갈라지면 검색 중 totalPages 가 부풀어 빈 페이지가 생긴다.
    int total = repository.count(tenantId, viewerId, nfc, kind, includeInactive);
    return new PageResponse<>(content, page, size, total, (int) Math.ceil((double) total / size));
  }

  /**
   * 구성원 단건. 보는 사람(viewerId)이 바로 그 AI 면 지시(WP-1077)를 함께 싣는다 — 외부 AI 의 work-loop 가 MCP
   * get_member("me") 로 자기 지시를 읽는다. 남의 조회에는 싣지 않는다(지시는 그 AI 만 본다). 동시 진행 자리({@link
   * AgentSlotCounter})도 AI 본인 조회에만 싣는다.
   */
  @Transactional(readOnly = true)
  public Optional<MemberSummary> get(Long viewerId, long userId) {
    boolean self = viewerId != null && viewerId == userId;
    return repository
        .findOne(TenantContext.require(), userId, self)
        .map(m -> withDifficulties(List.of(m)).getFirst())
        .map(
            m ->
                self && UserKind.isAgent(m.kind())
                    ? m.withSlots(agentSlotCounter.count(userId))
                    : m);
  }

  /**
   * AI 행에 맡을 수 있는 난이도(WP-2245)를 붙인다 — 저장 값이 있으면 그것(SET), 없으면 도구 기본값(DEFAULT). 도구는 페이지의 AI 들을 모아 한
   * 번에 읽는다(행마다 읽지 않게). 사람 행은 그대로 두어 두 칸이 JSON 에 나오지 않는다.
   */
  private List<MemberSummary> withDifficulties(List<MemberSummary> rows) {
    List<Long> agentIds =
        rows.stream().filter(m -> UserKind.isAgent(m.kind())).map(MemberSummary::userId).toList();
    if (agentIds.isEmpty()) return rows;
    Map<Long, String> tools = agentToolLookup.toolsOf(agentIds);
    return rows.stream()
        .map(
            m ->
                UserKind.isAgent(m.kind())
                    ? withResolved(
                        m, ResolvedDifficulty.resolve(m.maxDifficulty(), tools.get(m.userId())))
                    : m)
        .toList();
  }

  /** 저장 값을 담은 행에 적용 난이도(값·출처)를 채운다. */
  private static MemberSummary withResolved(MemberSummary m, ResolvedDifficulty d) {
    return m.withMaxDifficulty(d.value()).withMaxDifficultySource(d.source());
  }
}
