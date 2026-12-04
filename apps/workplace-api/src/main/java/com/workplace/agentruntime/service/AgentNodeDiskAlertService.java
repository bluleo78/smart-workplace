package com.workplace.agentruntime.service;

import com.workplace.agentruntime.dto.RunnerNodeDisk;
import com.workplace.agentruntime.dto.RunnerNodeDiskAgent;
import com.workplace.agentruntime.outbound.AgentNodeDiskNoticeEvent;
import com.workplace.agentruntime.repository.AgentNodeDiskStateRepository;
import com.workplace.agentruntime.repository.AgentNodeDiskStateRepository.State;
import com.workplace.user.repository.UserRepository;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * runner 관찰 보고의 노드 디스크(nodeDisks, WP-2361)로 위치·노드 상태를 저장하고 관리자 알림을 낼지 정한다. 알림 자체는 notify 모듈이 커밋 뒤
 * {@link AgentNodeDiskNoticeEvent} 를 받아 만든다 — agentruntime 은 notify 를 직접 부르지 않는다.
 *
 * <p>되풀이 막기: 넘음(OVER)은 한 번 알리면 24시간 동안 다시 알리지 않는다. 사용률이 기준 −5%p 아래로 내려온 OK 가 와야 해소로 보고 알림 시각을 비운다 —
 * 기준 바로 밑에서 오르내리는 노드가 알림을 쏟지 않게. 압박(PRESSURE)은 신호가 있는 동안 매 보고에 실려 오므로 1시간에 한 번만 알리고, 넘음 쪽 칸과 따로 센다.
 */
@Service
@Transactional
@RequiredArgsConstructor
public class AgentNodeDiskAlertService {

  /** 넘음 알림을 다시 보내기까지의 간격. */
  static final Duration OVER_REPEAT = Duration.ofHours(24);

  /** 압박 알림을 묶는 간격. */
  static final Duration PRESSURE_REPEAT = Duration.ofHours(1);

  /** 해소로 보는 여유 — 기준보다 이만큼(%p) 넘게 내려와야 넘음 알림 시각을 비운다. */
  static final int RESET_MARGIN_PERCENT = 5;

  /** runner 가 기준을 싣지 않았을 때 쓰는 기본 기준(runner 기본값과 같다). */
  static final int DEFAULT_THRESHOLD_PERCENT = 75;

  private static final long GIB = 1024L * 1024 * 1024;

  private final AgentNodeDiskStateRepository states;
  private final UserRepository userRepository;
  private final ApplicationEventPublisher publisher;
  private final AgentNodeDiskClock clock;

  /**
   * 한 위치의 노드 디스크 보고를 반영한다. null·빈 목록(옛 runner·보낼 것 없는 회차)이면 아무것도 하지 않는다. 받는 사람(활성 사람 관리자)과 AI 이름은
   * 알릴 항목이 있을 때만 한 번씩 읽는다.
   *
   * <p>NESTED(세이브포인트)로 돈다 — 관찰 보고 트랜잭션 안에서 불리는데, 기본값 REQUIRED 로 바깥에 참여하면 여기서 난 예외를 바깥이 잡아도 참여 트랜잭션
   * 전체가 rollback-only 가 되어 AI 관찰 상태 저장까지 되돌려진다. 세이브포인트는 실패를 이 범위에 가두고 새 커넥션도 잡지 않는다 ({@code
   * AgentAccountUsageTouchImpl} 과 같은 까닭). 부르는 쪽은 예외를 잡아 로그만 남긴다.
   *
   * @param locationName 알림 본문 앞머리에 쓰는 실행 위치 이름
   */
  @Transactional(propagation = Propagation.NESTED)
  public void apply(
      long tenantId, long locationId, String locationName, List<RunnerNodeDisk> disks) {
    if (disks == null || disks.isEmpty()) return;
    OffsetDateTime now = clock.now().atOffset(ZoneOffset.UTC);
    // 겹친 보고가 같은 노드를 두 번 알리지 않게 판정 전에 노드 행을 잠근다(읽고-쓰기 경합 막기). 여러 노드를 늘 같은 순서(이름순)로 잠가
    // 두 요청이 서로의 잠금을 기다리는 교착을 피한다. 한 보고에 같은 노드가 두 번(측정·압박) 오면 앞 판정 결과를 이어 받는다.
    Map<String, State> current = new HashMap<>();
    for (String node : new TreeSet<>(disks.stream().map(RunnerNodeDisk::node).toList())) {
      current.put(node, states.lockOrCreate(tenantId, locationId, node));
    }
    List<RunnerNodeDisk> toNotify = new ArrayList<>();
    for (RunnerNodeDisk d : disks) {
      Decision decision = decide(current.get(d.node()), d, now);
      states.save(decision.after());
      current.put(d.node(), decision.after());
      if (decision.alert()) toNotify.add(d);
    }
    if (toNotify.isEmpty()) return;
    // 받는 사람이 없으면(사람 관리자 0명) 이벤트 없이 시각만 기록한 채 끝낸다 — 관리자가 생겨도 지난 신호를 몰아서 보내지 않는다.
    List<Long> recipients = userRepository.findWorkspaceActiveHumanAdminIds(tenantId);
    if (recipients.isEmpty()) return;
    Map<Long, String> names = agentNames(toNotify);
    for (RunnerNodeDisk d : toNotify) {
      publisher.publishEvent(
          new AgentNodeDiskNoticeEvent(
              tenantId, recipients, message(locationName, d, names), pushKey(locationId, d)));
    }
  }

  /** 한 항목 반영 결과 — 저장할 상태와 알릴지 여부. */
  private record Decision(State after, boolean alert) {}

  /**
   * 기기 알림을 묶는 키 — 실행 위치·노드·종류(OVER·PRESSURE). 같은 노드의 되풀이 알림은 기기에서 앞 알림을 덮어 쌓이지 않고, 한 보고의 다른 노드·종류
   * 알림은 서로 덮지 않는다(본문 해시로 묶으면 사용률 숫자가 바뀔 때마다 새 알림이 쌓인다).
   */
  static String pushKey(long locationId, RunnerNodeDisk d) {
    return locationId + "-" + d.node() + "-" + d.state().toLowerCase(Locale.ROOT);
  }

  /** 상태 머신 — 항목 종류(OK·OVER·PRESSURE)별로 저장할 칸과 알림 여부를 정한다. */
  private static Decision decide(State s, RunnerNodeDisk d, OffsetDateTime now) {
    return switch (d.state()) {
      case "OVER" -> {
        boolean notify = due(s.overNotifiedAt(), OVER_REPEAT, now);
        yield new Decision(measured(s, d, now, notify ? now : s.overNotifiedAt()), notify);
      }
      case "OK" -> {
        // 기준 −5%p 미만이어야 해소 — 그 사이(예: 기준 75 에 72%)는 알림 시각을 남겨 24시간 안의 재넘음을 조용히 둔다.
        boolean resolved =
            d.usedPercent() != null && d.usedPercent() < threshold(d) - RESET_MARGIN_PERCENT;
        yield new Decision(measured(s, d, now, resolved ? null : s.overNotifiedAt()), false);
      }
      default -> {
        // PRESSURE — 측정 칸·넘음 알림 시각은 건드리지 않는다(같은 노드의 측정 항목이 따로 온다).
        boolean notify = due(s.pressureNotifiedAt(), PRESSURE_REPEAT, now);
        yield new Decision(s.withPressureNotifiedAt(notify ? now : s.pressureNotifiedAt()), notify);
      }
    };
  }

  /** 측정 항목(OK·OVER)으로 마지막 측정 칸을 바꾼 상태 — 압박 알림 시각은 그대로 둔다. */
  private static State measured(
      State s, RunnerNodeDisk d, OffsetDateTime now, OffsetDateTime overNotifiedAt) {
    return s.withMeasurement(d.state(), d.usedPercent(), d.availableBytes(), now, overNotifiedAt);
  }

  /** 마지막으로 알린 때가 없거나 간격 이상 지났으면 다시 알릴 때다. */
  private static boolean due(OffsetDateTime lastNotifiedAt, Duration repeat, OffsetDateTime now) {
    return lastNotifiedAt == null || !now.isBefore(lastNotifiedAt.plus(repeat));
  }

  private static int threshold(RunnerNodeDisk d) {
    return d.thresholdPercent() != null ? d.thresholdPercent() : DEFAULT_THRESHOLD_PERCENT;
  }

  /** 알릴 항목에 나오는 AI 의 표시 이름(id → 이름) — 한 번에 읽는다. */
  private Map<Long, String> agentNames(List<RunnerNodeDisk> disks) {
    Set<Long> ids = new LinkedHashSet<>();
    for (RunnerNodeDisk d : disks) {
      agentsOf(d).forEach(a -> ids.add(a.agentUserId()));
    }
    return userRepository.findNamesByIds(ids);
  }

  /** 본문에 쓰는 AI 목록 — 넘음은 많이 쓰는 AI, 압박은 신호를 낸 AI. */
  private static List<RunnerNodeDiskAgent> agentsOf(RunnerNodeDisk d) {
    List<RunnerNodeDiskAgent> list =
        "PRESSURE".equals(d.state()) ? d.pressureAgents() : d.topAgents();
    return list == null ? List.of() : list;
  }

  /**
   * 알림 본문 — 넘음: 「위치 · 노드 디스크 85% (남은 42GB) — 기준 75% 넘음. 많이 쓰는 AI: 개발자 A 61GB · …」, 압박: 사유에 Evicted
   * 가 하나라도 있거나 AI 목록이 비면 「위치 · 노드 디스크 부족으로 Pod 가 쫓겨났습니다 — 개발자 A (Evicted)」, 모두
   * disk-pressure(Pending — 아직 쫓겨나지 않음)면 「… 디스크 부족으로 Pod 가 뜨지 못합니다 — 개발자 A (disk-pressure)」. 사유가 비면
   * 괄호를 뺀다. 모르는 값(사용률·남은 양·AI 목록)은 그 조각만 뺀다.
   */
  static String message(String locationName, RunnerNodeDisk d, Map<Long, String> names) {
    StringBuilder sb =
        new StringBuilder(locationName).append(" · ").append(d.node()).append(" 디스크");
    List<RunnerNodeDiskAgent> agents = agentsOf(d);
    if ("PRESSURE".equals(d.state())) {
      pressureMessage(sb, agents, names);
    } else {
      overMessage(sb, d, agents, names);
    }
    return sb.toString();
  }

  /** 압박 본문 뒷부분 — 「 부족으로 Pod 가 …」와 「 — AI (사유) · …」. */
  private static void pressureMessage(
      StringBuilder sb, List<RunnerNodeDiskAgent> agents, Map<Long, String> names) {
    // 쫓겨난 AI 가 없고 모두 못 뜨는 중(disk-pressure)이면 「쫓겨났습니다」는 사실과 달라 「뜨지 못합니다」로 쓴다.
    boolean evicted =
        agents.isEmpty() || agents.stream().anyMatch(a -> "Evicted".equals(a.reason()));
    sb.append(evicted ? " 부족으로 Pod 가 쫓겨났습니다" : " 부족으로 Pod 가 뜨지 못합니다");
    if (!agents.isEmpty()) {
      sb.append(" — ")
          .append(
              joinAgents(
                  agents,
                  a ->
                      nameOf(a.agentUserId(), names)
                          + (a.reason() == null || a.reason().isBlank()
                              ? ""
                              : " (" + a.reason() + ")")));
    }
  }

  /** 넘음 본문 뒷부분 — 사용률·남은 양·기준 넘음과 「. 많이 쓰는 AI: …」. */
  private static void overMessage(
      StringBuilder sb,
      RunnerNodeDisk d,
      List<RunnerNodeDiskAgent> agents,
      Map<Long, String> names) {
    if (d.usedPercent() != null) sb.append(' ').append(d.usedPercent()).append('%');
    if (d.availableBytes() != null) sb.append(" (남은 ").append(gb(d.availableBytes())).append(')');
    sb.append(" — 기준 ").append(threshold(d)).append("% 넘음");
    if (!agents.isEmpty()) {
      sb.append(". 많이 쓰는 AI: ")
          .append(
              joinAgents(
                  agents,
                  a ->
                      nameOf(a.agentUserId(), names)
                          + (a.bytes() != null ? " " + gb(a.bytes()) : "")));
    }
  }

  /** AI 목록을 항목별 표기로 바꿔 「 · 」로 잇는다. */
  private static String joinAgents(
      List<RunnerNodeDiskAgent> agents, Function<RunnerNodeDiskAgent, String> label) {
    return agents.stream().map(label).collect(Collectors.joining(" · "));
  }

  /** 바이트 → 「42GB」(1024^3 기준 반올림 정수). */
  private static String gb(long bytes) {
    return Math.round((double) bytes / GIB) + "GB";
  }

  /** AI 표시 이름 — 지워졌거나 모르면 「#id」. */
  private static String nameOf(long agentUserId, Map<Long, String> names) {
    String name = names.get(agentUserId);
    return name != null && !name.isBlank() ? name : "#" + agentUserId;
  }
}
