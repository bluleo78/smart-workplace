package com.workplace.mail.service.move;

import static java.util.stream.Collectors.toMap;

import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailMoveRequest;
import com.workplace.mail.dto.MailMoveRequest.Kind;
import com.workplace.mail.dto.MailMoveResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.exception.EmailAccountNotFoundException;
import com.workplace.mail.exception.EmailFolderNotFoundException;
import com.workplace.mail.exception.EmailMessageNotFoundException;
import com.workplace.mail.exception.MailSendException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.exception.MailValidationException;
import com.workplace.mail.outbound.MailChangeNotifier;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailAttachmentRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailFolderRepository.FolderTarget;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.repository.EmailMessageRepository.MoveSource;
import com.workplace.mail.service.ImapMailFetcher;
import com.workplace.mail.service.MailSyncService;
import com.workplace.mail.service.folder.FolderRole;
import com.workplace.mail.service.folder.MailFolderLabels;
import com.workplace.mail.service.move.MailMover.Destination;
import com.workplace.mail.service.move.MailMover.Item;
import com.workplace.mail.service.move.MailMover.Outcome;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 메일 옮기기(WP-962) — 앱에서 보관·메일함으로 옮기기·삭제(서버 휴지통으로 옮기기)한 것을 메일 서버(IMAP·Outlook)에 반영하고 로컬을 맞춘다.
 *
 * <p>흐름: ① 짧은 트랜잭션에서 소유·대상 확인과 옮길 곳 결정 ② 트랜잭션 밖에서 공급자별 {@link MailMover} 로 서버에서 옮기기(네트워크 I/O 동안 DB
 * 연결을 잡지 않는다) ③ 성공한 메일만 한 트랜잭션에서 로컬 반영 + 변경 알림.
 *
 * <p>로컬 반영은 행을 <b>그 자리에서 옮긴다</b>(folder_id·서버 위치만 바꾼다) — 지우고 새로 넣으면 메일 id 에 묶인 첨부 행(ON DELETE
 * CASCADE)·개인 AI 판정·이슈 연결이 사라진다. 새 서버 위치를 모르면(UIDPLUS 없는 서버·UIDVALIDITY 불일치) 또는 휴지통 행이 아직 없으면(목록 갱신
 * 전) 로컬 행을 지우고, 대상 메일함의 다음 동기화가 다시 넣는다.
 *
 * <p>WP-1681: 「삭제」도 휴지통 행(role TRASH)으로 같은 행을 옮기고 원래 메일함(original_folder_id)을 남긴다. 「되살리기」(RESTORE)는
 * 그 원래 메일함(없으면 받은편지함)으로 돌린다.
 *
 * <p>실행 취소는 웹이 맡는다 — 토스트가 떠 있는 동안 요청을 미루고 「실행 취소」면 보내지 않는다. 그래서 이 API 는 되돌리기용 정보를 주지 않는다.
 */
@Service
public class MailMoveService {

  /** 서버 보낸편지함을 확인하지 못해 앱 발송 기록을 지우지 않았을 때의 결과 메시지(WP-2625). */
  static final String SENT_UNCHECKED = "서버 보낸편지함을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요";

  /**
   * 서버 보낸편지함 동기화 창 밖에 보낸 앱 기록이라 사본 유무를 확인하지 못했을 때의 결과 메시지(WP-2625 3회차) — 이전 메일을 더 가져오면 창이 넓어져 사본을
   * 찾거나 없음을 확인할 수 있다.
   */
  public static final String SENT_OUT_OF_WINDOW =
      "오래전에 보낸 메일이라 메일 서버 보낸편지함의 사본을 확인하지 못했습니다. 보낸편지함 목록을 끝까지 내려 이전 메일을 더 가져온 뒤 다시 지워 주세요";

  /** 메일 서버가 막 보낸 메일의 보낸편지함 사본을 아직 못 보여 준 때의 결과 메시지(WP-2625 — 3회차부터 공급자 구분 없음). */
  public static final String SENT_COPY_PENDING = "보낸 직후라 메일 서버에 사본이 아직 없습니다. 잠시 뒤 다시 지워 주세요";

  /**
   * 보낸 직후에는 서버 보낸편지함 사본이 한동안 안 보일 수 있다(WP-2625 — Graph 의 saveToSentItems, Gmail·Exchange IMAP 의 서버
   * 자동 저장, 3회차 지적 4 로 공급자 구분 없이). 이 시간 안에 보낸 앱 기록은 사본이 없어도 지우지 않고 재시도하게 한다 — 지우면 곧 나타난 사본을 다음 동기화가
   * 보낸편지함에 되살린다.
   */
  public static final Duration SENT_COPY_GRACE = Duration.ofMinutes(10);

  private final EmailAccountRepository accountRepo;
  private final EmailFolderRepository folderRepo;
  private final EmailMessageRepository messageRepo;
  private final EmailAttachmentRepository attachmentRepo;
  private final Map<MailProvider, MailMover> movers;
  private final MailChangeNotifier notifier;

  /**
   * 메일 동기화(WP-2625). 사본을 못 찾은 앱 발송 기록을 지우기 전에 서버 보낸편지함을 한 번 동기화해, 아직 DB 에 받지 못한 서버 사본을 찾는다 — 계정당
   * 가드·단계 판단은 동기화 쪽이 맡는다.
   */
  private final MailSyncService syncService;

  /** 짧은-트랜잭션용 TransactionTemplate — TenantAwareTransactionManager 로 RLS GUC 가 주입된다. */
  private final TransactionTemplate txTemplate;

  public MailMoveService(
      EmailAccountRepository accountRepo,
      EmailFolderRepository folderRepo,
      EmailMessageRepository messageRepo,
      EmailAttachmentRepository attachmentRepo,
      List<MailMover> movers,
      MailChangeNotifier notifier,
      MailSyncService syncService,
      PlatformTransactionManager txManager) {
    this.accountRepo = accountRepo;
    this.folderRepo = folderRepo;
    this.messageRepo = messageRepo;
    this.attachmentRepo = attachmentRepo;
    this.movers = movers.stream().collect(toMap(MailMover::provider, Function.identity()));
    this.notifier = notifier;
    this.syncService = syncService;
    this.txTemplate = new TransactionTemplate(txManager);
  }

  /**
   * 트랜잭션 ① 의 결과(WP-2625) — 서버에서 옮길 계획들과, 보낸편지함 메일을 삭제할 때 딸린 앱 기록 처리.
   *
   * @param localByCopy 서버 보낸편지함 사본 id → 그 사본을 대신 옮기는 앱 발송 기록(로컬 SENT 행) id들. 앱 기록 하나에 사본이 여럿일 수 있고,
   *     그 사본이 모두 옮겨지면 같은 트랜잭션에서 지운다
   * @param orphans DB 에서 서버 사본을 찾지 못해 서버 일 없이 앱 기록만 지울 로컬 SENT 행들(보낸 시각 판정에 쓰려고 계획 때 읽은 행을 그대로 든다 —
   *     다시 조회하지 않는다)
   * @param account 요청 계정
   */
  private record Planned(
      List<Plan> plans,
      Map<Long, List<Long>> localByCopy,
      List<MoveSource> orphans,
      EmailAccountResponse account) {
    static Planned of(List<Plan> plans, EmailAccountResponse account) {
      return new Planned(plans, Map.of(), List.of(), account);
    }

    /** orphans 를 바꾼 계획 — Graph 최근 발송을 빼고 남긴 것만 지울 때(WP-2625). */
    Planned withOrphans(List<MoveSource> kept) {
      return new Planned(plans, localByCopy, kept, account);
    }

    /** orphans 의 메시지 id들(WP-2625) — 결과 기록·삭제는 id 로 한다. */
    List<Long> orphanIds() {
      return orphans.stream().map(MoveSource::messageId).toList();
    }

    /**
     * 보낸편지함 메일(앱 발송 기록·서버 보낸편지함 행)을 지우는 계획인지(WP-2625 3회차) — 그렇다면 옮기기 전에 서버 보낸편지함을 한 번 동기화한다. 보낸 메일이
     * 섞인 휴지통 이동만 sentTrashPlans 를 거치므로, 고아·사본 대응이 있거나 서버 보낸편지함 행을 옮기는 경우다.
     */
    boolean touchesSent() {
      return !orphans.isEmpty()
          || !localByCopy.isEmpty()
          || plans.stream().flatMap(p -> p.sources().stream()).anyMatch(MoveSource::serverSent);
    }

    /** orphans 만 뺀 계획 — 서버 보낸편지함을 확인하지 못해 앱 기록을 지우지 않을 때. */
    Planned withoutOrphans() {
      return new Planned(plans, localByCopy, List.of(), account);
    }
  }

  /**
   * 옮길 계획 — 확인을 마친 메일과 옮길 곳.
   *
   * @param destFolderId 옮길 곳의 로컬 메일함 id(휴지통 행이 아직 없으면 null — 행을 지킬 곳이 없어 지운다)
   * @param destUidValidity 옮길 곳 IMAP UIDVALIDITY(아직 가져오지 않았으면 null)
   */
  private record Plan(
      EmailAccountResponse account,
      List<MoveSource> sources,
      Destination dest,
      Long destFolderId,
      Long destUidValidity) {
    /**
     * 휴지통으로 옮기는지(WP-1681) — 목적지 종류에서 파생한다. 옮긴 행에 원래 메일함을 남기고, 가져오기 전 휴지통이면 COPYUID 의 UIDVALIDITY 를
     * 받아 적는다.
     */
    boolean toTrash() {
      return dest.kind() == Kind.TRASH;
    }
  }

  /**
   * 메일들을 옮긴다. 내 계정이 아니거나 계정에 없는 메일이 하나라도 있으면 404, 보낸편지함 메일(앱에서 보낸 기록·서버 보낸편지함)을 휴지통이 아닌 곳으로 옮기면
   * 400, 보관 메일함이 없는데 보관이면 400, 서버에 휴지통이 없으면 400, 휴지통에 있는 메일을 다시 휴지통으로 보내면 400, 휴지통 밖 메일을 되살리면 400.
   * 서버 접속 실패는 502(첫 계획에서 실패했으면 아무것도 옮기지 않았다). 메일별 서버 실패는 결과에 담고 그 메일은 로컬에서 그대로 둔다. 이미 그 메일함에 있는 메일은
   * 아무것도 하지 않고 성공으로 본다.
   *
   * <p>되살리기(RESTORE, WP-1681)는 메일마다 목적지가 달라 목적지별 계획 여러 개를 차례로 돈다. 앞 계획이 이미 반영된 뒤 뒤 계획이 서버 접속에 실패하면
   * 502 로 돌리지 않고 그 계획의 메일만 실패(ok=false)로 담는다 — 앞 계획은 이미 옮겼기 때문이다. 결과는 언제나 요청 순서다.
   */
  public MailMoveResponse move(long userId, long accountId, MailMoveRequest req) {
    List<Long> ids = List.copyOf(new LinkedHashSet<>(req.messageIds()));
    Planned planned = txTemplate.execute(status -> plans(userId, accountId, ids, req.target()));
    Objects.requireNonNull(planned);

    // WP-2625: DB 에서 서버 사본을 못 찾은 앱 발송 기록이 있으면, 지우기 전에 서버 보낸편지함을 한 번 동기화(트랜잭션 밖)하고 다시 계획한다 —
    // 보낸 직후라 서버에 APPEND 된 사본이 아직 DB 에 없을 수 있고, 그때 앱 기록만 지우면 다음 동기화가 사본을 보낸편지함에 되살린다. 서버
    // 보낸편지함 행이 DB 에 아직 없어도(첫 동기화 전·보낸편지함 단계가 실패해 온 계정) 늘 시도한다 — 서버에 보낸편지함이 정말 없으면 동기화기가
    // 조용히 끝나 기록만 지운다. 동기화에 실패했거나 다른 동기화가 돌고 있으면 그 기록은 지우지 않고 실패로 돌려준다(나머지 메일은 그대로 처리).
    // 3회차 지적 2: 사본을 찾은 앱 기록·서버 보낸편지함 행을 지울 때도 한 번 동기화한다 — 서버에서 사라진 보낸편지함은 이 삭제용(strict) 동기화만
    // 정리하므로(정기 동기화는 LIST 한 번 빠짐으로 정리하지 않는다), 정리 전 DB 의 죽은 사본을 옮기다 매번 실패하지 않게 먼저 맞춘다. 이때 동기화가
    // 실패해도 사본을 찾은 메일은 그대로 옮긴다(고아만 「확인 못 함」).
    Map<Long, Outcome> unchecked = new HashMap<>();
    List<Long> vanished = List.of();
    if (planned.touchesSent()) {
      // /code-review 5: 고아·앱 기록이 있을 때만 가드를 기다린다(사본 확인이 필요하다). 서버 보낸편지함 행만이면 한 번만 시도해, 다른 동기화가
      // 쥐고 있으면 기다리지 않고 동기화 없이 옮긴다 — 사라진 폴더 정리는 다음 삭제·앱 기록 삭제가 맡는다.
      boolean needsCheck = !planned.orphans().isEmpty() || !planned.localByCopy().isEmpty();
      if (syncService.syncServerSentOnce(userId, accountId, planned.account(), needsCheck)) {
        // WP-2625: 첫 계획이 유효했는데 동기화가 서버 보낸편지함 행을 지웠을 수 있다(다른 클라이언트가 먼저 지운 경우) — 사라진 id 는 이미 지워진 것으로
        // 보고(ok), 남은 id 만 다시 계획한다. 전체를 다시 계획하면 사라진 행 때문에 404 로 요청 전체가 거절된다. 그 사이 바뀐 메일의 검증 오류는
        // replan 이 그 메일만 실패로 돌린다(3회차 지적 5).
        Set<Long> present =
            Objects.requireNonNull(
                txTemplate.execute(
                    status ->
                        messageRepo.findMoveSources(accountId, ids).stream()
                            .map(MoveSource::messageId)
                            .collect(Collectors.toSet())));
        vanished = ids.stream().filter(id -> !present.contains(id)).toList();
        List<Long> remaining = ids.stream().filter(present::contains).toList();
        if (remaining.isEmpty()) {
          planned = Planned.of(List.of(), planned.account());
        } else {
          planned =
              replan(userId, accountId, remaining, req.target(), planned.account(), unchecked);
        }
        Objects.requireNonNull(planned);
        planned = holdBackUncertainOrphans(userId, accountId, planned, unchecked);
      } else {
        planned.orphanIds().forEach(id -> unchecked.put(id, Outcome.failed(id, SENT_UNCHECKED)));
        planned = planned.withoutOrphans();
      }
    }

    Map<Long, Outcome> outcomes = new HashMap<>();
    for (Plan plan : planned.plans()) {
      try {
        execute(userId, accountId, plan, planned.localByCopy(), outcomes);
      } catch (MailSyncException | MailSendException e) {
        if (outcomes.isEmpty()) {
          throw e; // 아직 아무 결과도 기록되지 않았다(앞 계획이 반영된 것이 없다) — 지금처럼 502
        }
        // WP-1681: 앞 계획은 이미 서버·로컬에 반영됐다 — 요청 전체를 502 로 돌리면 웹이 성공한 메일까지 실패로 안다. 이 계획의 메일만 실패로 담는다.
        for (MoveSource s : plan.sources()) {
          outcomes.putIfAbsent(s.messageId(), Outcome.failed(s.messageId(), e.getMessage()));
        }
      }
    }

    deleteOrphans(userId, accountId, planned.orphanIds(), outcomes);
    unchecked.forEach(outcomes::putIfAbsent);
    vanished.forEach(id -> outcomes.putIfAbsent(id, Outcome.ok(id)));
    // 앱 기록은 대신 옮긴 서버 사본들의 결과로 보고한다(결과는 요청한 id 기준) — 사본이 여럿이면 하나라도 실패하면 그 실패로(3회차 지적 1)
    Map<Long, Outcome> byLocal = new HashMap<>();
    planned
        .localByCopy()
        .forEach(
            (copyId, locals) -> {
              Outcome copy = outcomes.get(copyId);
              if (copy != null) {
                locals.forEach(
                    local -> byLocal.merge(local, copy, (prev, next) -> prev.ok() ? next : prev));
              }
            });
    byLocal.forEach(outcomes::putIfAbsent);

    List<MailMoveResponse.Result> results = new ArrayList<>();
    for (Long id : ids) {
      Outcome o = outcomes.get(id);
      results.add(
          o == null
              ? new MailMoveResponse.Result(id, false, "메일 서버에서 옮기지 못했습니다")
              : new MailMoveResponse.Result(id, o.ok(), o.ok() ? null : o.error()));
    }
    return new MailMoveResponse(results);
  }

  /**
   * 사전 동기화 뒤 남은 메일을 다시 계획한다(WP-2625). 그 사이 다른 곳에서 바뀐 메일(휴지통으로 옮겨짐·대상 메일함이 사라짐 등) 때문에 검증·404 가 나면 요청
   * 전체를 실패시키지 않고(3회차 지적 5) 메일마다 따로 계획해, 걸린 메일만 그 오류로 실패에 담고 나머지 계획을 하나로 합친다. 첫 계획이 이미 소유·대상을 확인했으므로
   * 여기서 나는 오류는 동기화 사이의 변화뿐이다.
   */
  private Planned replan(
      long userId,
      long accountId,
      List<Long> remaining,
      MailMoveRequest.Target target,
      EmailAccountResponse account,
      Map<Long, Outcome> unchecked) {
    try {
      return txTemplate.execute(status -> plans(userId, accountId, remaining, target));
    } catch (MailValidationException
        | EmailMessageNotFoundException
        | EmailFolderNotFoundException e) {
      List<Planned> each = new ArrayList<>();
      for (Long id : remaining) {
        try {
          each.add(txTemplate.execute(status -> plans(userId, accountId, List.of(id), target)));
        } catch (MailValidationException
            | EmailMessageNotFoundException
            | EmailFolderNotFoundException one) {
          unchecked.put(id, Outcome.failed(id, one.getMessage()));
        }
      }
      return merge(each, account);
    }
  }

  /**
   * 메일마다 따로 세운 휴지통 계획들을 하나로 합친다(WP-2625 3회차 — {@link #replan} 의 대체 경로). 고아가 생기는 요청은 휴지통 이동뿐이라 모든
   * 계획의 목적지가 같으므로, 옮길 메일을 id 로 중복 없이 모아 첫 계획의 목적지로 한 번에 옮긴다 — 앱 기록과 그 사본을 함께 고른 요청에서 사본을 두 번 옮기지
   * 않게.
   */
  private static Planned merge(List<Planned> each, EmailAccountResponse account) {
    Map<Long, MoveSource> sources = new LinkedHashMap<>();
    Map<Long, List<Long>> localByCopy = new LinkedHashMap<>();
    List<MoveSource> orphans = new ArrayList<>();
    Plan first = null;
    for (Planned p : each) {
      for (Plan plan : p.plans()) {
        first = first == null ? plan : first;
        // /code-review 7: 고아가 생기는 요청은 휴지통 이동뿐이라 목적지가 하나여야 한다 — 어긋나면 다른 목적지 메일을 첫 목적지로 옮기게 되니 멈춘다
        if (!plan.dest().equals(first.dest())
            || !Objects.equals(plan.destFolderId(), first.destFolderId())) {
          throw new IllegalStateException(
              "합칠 계획의 목적지가 서로 다르다: " + first.dest() + " / " + plan.dest());
        }
        plan.sources().forEach(s -> sources.putIfAbsent(s.messageId(), s));
      }
      p.localByCopy()
          .forEach(
              (copy, locals) ->
                  locals.forEach(
                      local -> {
                        List<Long> list = localByCopy.computeIfAbsent(copy, k -> new ArrayList<>());
                        if (!list.contains(local)) {
                          list.add(local);
                        }
                      }));
      orphans.addAll(p.orphans());
    }
    List<Plan> plans =
        first == null
            ? List.of()
            : List.of(
                new Plan(
                    account,
                    List.copyOf(sources.values()),
                    first.dest(),
                    first.destFolderId(),
                    first.destUidValidity()));
    return new Planned(plans, localByCopy, orphans, account);
  }

  /**
   * 사본을 못 찾은 앱 발송 기록(고아) 가운데 「사본이 정말 없다」고 단정할 수 없는 것은 지우지 않고 실패로 담아 빼낸다(WP-2625, 서버 보낸편지함을 동기화한 뒤
   * 부른다). 남은 고아만 지운다 — 사본이 있었는데 기록만 지우면 다음 동기화·이전 메일 더 가져오기가 사본을 보낸편지함에 되살린다.
   *
   * <ul>
   *   <li>보낸 직후 기록 — 서버가 사본을 늦게 저장할 수 있다({@link #SENT_COPY_PENDING}, 공급자 구분 없음. 서버에 보낸편지함이 없는 IMAP
   *       계정은 사본이 생길 곳이 없어 제외).
   *   <li>서버 보낸편지함 동기화 창(synced_since) 밖에 보낸 기록(3회차 지적 3) — 사본이 서버에 있어도 아직 받지 않은 범위라 DB 에서 못 찾는다.
   *       이때만 서버에서 Message-ID 로 한 번 찾아 사본이 있으면 막고({@link #SENT_OUT_OF_WINDOW}) 없으면 지운다({@link
   *       #checkOutOfWindow}). 서버 보낸편지함 행이 없으면(서버에 보낸편지함이 없음) 사본이 돌아올 곳이 없어 거르지 않는다.
   * </ul>
   */
  private Planned holdBackUncertainOrphans(
      long userId, long accountId, Planned planned, Map<Long, Outcome> unchecked) {
    if (planned.orphans().isEmpty()) {
      return planned;
    }
    List<MoveSource> kept = planned.orphans();
    Optional<OffsetDateTime> windowStart =
        Objects.requireNonNull(txTemplate.execute(status -> sentWindowStart(accountId)));
    // 3회차 지적 4: 보낸 직후 기록은 공급자와 상관없이 사본이 없어도 지우지 않고 재시도하게 한다 — Graph 뿐 아니라 Gmail·Exchange IMAP 도 사본을
    // 늦게 저장한다. 서버에 보낸편지함이 없는 IMAP 계정(행 없음)은 사본이 생길 곳이 없어 유예하지 않는다(매뉴얼 「바로 지워짐」). Graph 는 Sent Items
    // 가
    // 늘 있으므로 행이 아직 없어도 유예한다.
    if (windowStart.isPresent() || planned.account().provider() == MailProvider.M365_GRAPH) {
      OffsetDateTime threshold = OffsetDateTime.now().minus(SENT_COPY_GRACE);
      kept = holdBack(kept, s -> isRecentSent(s, threshold), SENT_COPY_PENDING, unchecked);
    }
    if (windowStart.isPresent()) {
      kept =
          checkOutOfWindow(
              userId, accountId, planned.account(), kept, windowStart.get(), unchecked);
    }
    return planned.withOrphans(kept);
  }

  /**
   * 보낸편지함 동기화 창 밖에 보낸 고아를 서버에서 Message-ID 로 한 번 찾아 가른다(WP-2625 3회차 /code-review 1). 창 밖은 DB 에 아직 받지
   * 않은 범위라 DB 만으로는 사본 유무를 모른다 — 늘 막으면 서버에 이전 메일이 더 없는 계정은 영영 못 지운다. 서버에 사본이 있으면 {@link
   * #SENT_OUT_OF_WINDOW}(이전 메일을 더 가져오면 사본을 찾아 옮길 수 있다), 찾지 못했으면 실패로 담지 않고 남겨 지운다. 서버 조회에 실패하면
   * {@link #SENT_UNCHECKED}. Message-ID 가 없는 기록은 사본과 맞출 수 없으니(사본이 있어도 따로 보인다) 그대로 지운다.
   *
   * @return 지워도 되는 고아
   */
  private List<MoveSource> checkOutOfWindow(
      long userId,
      long accountId,
      EmailAccountResponse account,
      List<MoveSource> orphans,
      OffsetDateTime windowStart,
      Map<Long, Outcome> unchecked) {
    List<MoveSource> outside =
        orphans.stream()
            .filter(s -> s.sentAt() == null || s.sentAt().isBefore(windowStart))
            .toList();
    if (outside.isEmpty()) {
      return orphans;
    }
    Map<Long, String> bareIds =
        Objects.requireNonNull(
            txTemplate.execute(
                status ->
                    messageRepo.findBareMessageIds(
                        accountId, outside.stream().map(MoveSource::messageId).toList())));
    Optional<Set<String>> onServer =
        bareIds.isEmpty()
            ? Optional.of(Set.of())
            : syncService.findServerSentMessageIds(
                userId, accountId, account, new LinkedHashSet<>(bareIds.values()));
    if (onServer.isEmpty()) {
      return holdBack(orphans, outside::contains, SENT_UNCHECKED, unchecked);
    }
    Set<String> present = onServer.get();
    // 4회차 지적 1: Message-ID 가 없는 기록은 bare 값이 null 이다 — 불변 집합의 contains(null) 은 NPE 라 먼저 거른다. 서버 사본과
    // 이을 수 없으니
    // 되살아날 사본도 없어 막지 않는다(지운다)
    return holdBack(
        orphans,
        s -> {
          String bare = bareIds.get(s.messageId());
          return bare != null && outside.contains(s) && present.contains(bare);
        },
        SENT_OUT_OF_WINDOW,
        unchecked);
  }

  /** 조건에 맞는 고아를 error 실패로 담고 나머지를 돌려준다(WP-2625). */
  private static List<MoveSource> holdBack(
      List<MoveSource> orphans,
      Predicate<MoveSource> hold,
      String error,
      Map<Long, Outcome> unchecked) {
    Map<Boolean, List<MoveSource>> split =
        orphans.stream().collect(Collectors.partitioningBy(hold));
    split
        .get(true)
        .forEach(s -> unchecked.put(s.messageId(), Outcome.failed(s.messageId(), error)));
    return split.get(false);
  }

  /**
   * 서버 보낸편지함 동기화 창의 시작(WP-2625 3회차 지적 3, 트랜잭션 안) — 저장된 경계 synced_since, 없으면(기록 전부터 동기화해 온 폴더) 폴더를
   * 만든 시각 − 첫 동기화 기간(이전 메일 더 가져오기의 경계와 같은 기준). 서버 보낸편지함 행이 없으면 empty.
   */
  private Optional<OffsetDateTime> sentWindowStart(long accountId) {
    return folderRepo
        .findMailboxTarget(accountId, EmailFolderRepository.LOCAL_SENT)
        .map(
            t ->
                t.syncedSince() != null
                    ? t.syncedSince()
                    : folderRepo
                        .createdAt(t.id())
                        .orElseGet(OffsetDateTime::now)
                        .minusDays(ImapMailFetcher.INITIAL_WINDOW_DAYS));
  }

  /**
   * 보낸 시각이 기준 시각({@link #SENT_COPY_GRACE} 전) 이후인 앱 발송 기록인지(WP-2625). 보낸 시각이 없는 기록은 행을 만든 시각으로
   * 판단한다(MoveSource.sentAt 이 대신 싣는다, /code-review 4). 계획 때 읽은 행으로 판정해 다시 조회하지 않는다.
   */
  private static boolean isRecentSent(MoveSource s, OffsetDateTime threshold) {
    return s.sentAt() != null && s.sentAt().isAfter(threshold);
  }

  /**
   * 서버 사본이 없는 앱 발송 기록을 서버 일 없이 바로 지우고 성공으로 담는다(WP-2625 — move() 가 서버 보낸편지함 동기화로 한 번 더 확인한 뒤에 부른다).
   */
  private void deleteOrphans(
      long userId, long accountId, List<Long> orphans, Map<Long, Outcome> outcomes) {
    if (orphans.isEmpty()) {
      return;
    }
    txTemplate.executeWithoutResult(
        status -> {
          messageRepo.deleteByIds(accountId, orphans);
          notifier.mailChanged(userId, accountId, null, userId);
        });
    orphans.forEach(id -> outcomes.put(id, Outcome.ok(id)));
  }

  /** 계획 하나를 실행한다 — ② 서버에서 옮기기(트랜잭션 밖) → ③ 성공한 메일만 로컬 반영. 메일별 결과를 outcomes 에 담는다. */
  private void execute(
      long userId,
      long accountId,
      Plan plan,
      Map<Long, List<Long>> localByCopy,
      Map<Long, Outcome> outcomes) {
    List<Item> toMove = new ArrayList<>();
    for (MoveSource s : plan.sources()) {
      if (plan.destFolderId() != null && s.folderId() == plan.destFolderId()) {
        outcomes.put(s.messageId(), Outcome.ok(s.messageId()));
      } else {
        toMove.add(
            new Item(
                s.messageId(),
                s.folderName(),
                s.imapUid(),
                s.providerMessageId(),
                s.seen(),
                s.seenPushPending(),
                s.flagged(),
                s.flaggedPushPending(),
                s.hasProviderAttachments(),
                s.folderUidValidity()));
      }
    }
    if (toMove.isEmpty()) {
      return;
    }
    MailMover mover = movers.get(plan.account().provider());
    if (mover == null) {
      throw new MailSyncException("지원하지 않는 메일 공급자: " + plan.account().provider());
    }
    // 서버 I/O — 트랜잭션 밖
    List<Outcome> moved = mover.move(userId, plan.account(), toMove, plan.dest());
    moved.forEach(o -> outcomes.put(o.messageId(), o));
    List<Outcome> succeeded = moved.stream().filter(Outcome::ok).toList();
    if (!succeeded.isEmpty()) {
      txTemplate.executeWithoutResult(
          status -> applyLocal(userId, accountId, plan, localByCopy, succeeded));
    }
  }

  /** ① 소유·대상 확인과 옮길 곳 결정(트랜잭션 안). 되살리기만 목적지별로 여러 계획이 나온다. */
  private Planned plans(
      long userId, long accountId, List<Long> ids, MailMoveRequest.Target target) {
    EmailAccountResponse account =
        accountRepo
            .findByIdAndUser(userId, accountId)
            .orElseThrow(() -> new EmailAccountNotFoundException(accountId));
    List<MoveSource> sources = messageRepo.findMoveSources(accountId, ids);
    if (sources.size() != ids.size()) {
      List<Long> found = sources.stream().map(MoveSource::messageId).toList();
      long missing = ids.stream().filter(id -> !found.contains(id)).findFirst().orElse(0L);
      throw new EmailMessageNotFoundException(missing);
    }
    if (target.kind() == Kind.RESTORE) {
      // WP-1681: 되살리기는 휴지통 메일만 — 다른 메일함 메일이 섞이면 아무것도 옮기지 않는다.
      if (sources.stream().anyMatch(s -> !isTrash(s))) {
        throw new MailValidationException("휴지통에 있는 메일만 되살릴 수 있습니다");
      }
      return Planned.of(restorePlans(account, accountId, sources), account);
    }
    // 고른 메일함(FOLDER)은 한 번만 찾아 보낸 메일 판정과 계획에 함께 쓴다(WP-2625)
    boolean folderTarget = target.kind() == Kind.FOLDER && target.folderId() != null;
    Optional<FolderTarget> folder =
        folderTarget ? folderRepo.findTarget(accountId, target.folderId()) : Optional.empty();
    // WP-2625: 없는 메일함이면 보낸 메일 판정(400)보다 먼저 404 — 보낸 메일이 섞여도 같은 응답이다
    if (folderTarget && folder.isEmpty()) {
      throw new EmailFolderNotFoundException();
    }
    // 서버 메일함(role 있음)과 받은편지함이 아닌 것 — 앱에서 보낸 기록(SENT)·서버 보낸편지함 행 등. 보통 메일함(보관·사용자·휴지통)은 role 이
    // 있어 여기 오지 않는다. 보낸편지함 메일(앱 기록·서버 보낸편지함 행)만 휴지통으로 옮길 수 있고(WP-2625), 그 밖의 role 없는 메일은 지금처럼
    // 어디로도 옮기지 않는다(400).
    if (sources.stream().anyMatch(MailMoveService::isRolelessNonInbox)) {
      boolean onlySent =
          sources.stream()
              .filter(MailMoveService::isRolelessNonInbox)
              .allMatch(s -> MailFolderLabels.isSent(s.folderName(), s.serverSent()));
      if (!onlySent || !isTrashTarget(target, folder)) {
        throw new MailValidationException("보낸 메일은 옮길 수 없습니다");
      }
      return sentTrashPlans(account, accountId, sources);
    }
    return Planned.of(List.of(plan(account, accountId, sources, target, folder)), account);
  }

  /** role 없고 받은편지함도 아닌 메일함의 메일인지 — 앱 발송 기록(SENT)·서버 보낸편지함 행 등(WP-2625). */
  private static boolean isRolelessNonInbox(MoveSource s) {
    return s.folderRole() == null && !"INBOX".equals(s.folderName());
  }

  /**
   * 옮길 곳이 휴지통인지(WP-2625) — kind TRASH, 또는 휴지통 행 id 를 고른 FOLDER(plan 의 FOLDER 분기와 같은 기준).
   *
   * @param folder plans() 가 미리 찾은 FOLDER 목적지(FOLDER 가 아니거나 못 찾았으면 empty — 그래서 kind 를 다시 보지 않는다)
   */
  private static boolean isTrashTarget(
      MailMoveRequest.Target target, Optional<FolderTarget> folder) {
    if (target.kind() == Kind.TRASH) {
      return true;
    }
    return folder.filter(f -> FolderRole.TRASH.matches(f.role())).isPresent();
  }

  /**
   * 보낸 메일이 섞인 휴지통 이동 계획(WP-2625). 서버 보낸편지함 행은 그대로 서버 휴지통으로 옮기고, 앱 발송 기록(로컬 SENT 행)은 서버에 없으니 같은
   * Message-ID 의 서버 사본을 대신 옮기며 기록은 성공 뒤 지운다. 사본이 없으면 기록만 지운다. 요청에 사본이 이미 있으면 한 번만 옮긴다.
   */
  private Planned sentTrashPlans(
      EmailAccountResponse account, long accountId, List<MoveSource> sources) {
    Map<Long, MoveSource> toMove = new LinkedHashMap<>();
    Map<Long, List<Long>> localByCopy = new LinkedHashMap<>();
    List<MoveSource> orphans = new ArrayList<>();
    for (MoveSource s : sources) {
      if (!isAppSent(s)) {
        // 서버 보낸편지함 행과 함께 고른 보통 메일(role 있음·받은편지함)은 그대로 서버 휴지통으로 — role 없는 다른 메일은 plans() 가 이미 400 으로
        // 막았다. 앞서 사본으로 넣은 같은 메일이 있으면 요청한 행으로 바꾼다(한 번만 옮긴다).
        toMove.put(s.messageId(), s);
        continue;
      }
      // 3회차 지적 1: 같은 Message-ID 사본이 여럿이면 모두 옮긴다 — 하나만 옮기면 앱 기록이 가리던 나머지가 보낸편지함에 나타난다
      List<MoveSource> copies = messageRepo.findServerSentCopies(accountId, s.messageId());
      if (copies.isEmpty()) {
        orphans.add(s);
        continue;
      }
      for (MoveSource copy : copies) {
        toMove.putIfAbsent(copy.messageId(), copy);
        localByCopy.computeIfAbsent(copy.messageId(), k -> new ArrayList<>()).add(s.messageId());
      }
    }
    List<Plan> plans =
        toMove.isEmpty()
            ? List.of()
            : List.of(trashPlan(account, accountId, List.copyOf(toMove.values())));
    return new Planned(plans, localByCopy, orphans, account);
  }

  /** 앱이 보낸 기록(로컬 SENT 행)인지 — 서버 보낸편지함 행은 아니다. */
  private static boolean isAppSent(MoveSource s) {
    return !s.serverSent() && EmailFolderRepository.LOCAL_SENT.equals(s.folderName());
  }

  /** 휴지통 행에 있는 메일인지(WP-1681). */
  private static boolean isTrash(MoveSource s) {
    return FolderRole.TRASH.matches(s.folderRole());
  }

  /**
   * 한 목적지로 옮기는 계획(INBOX·ARCHIVE·FOLDER·TRASH).
   *
   * @param folder plans() 가 미리 찾은 FOLDER 목적지 — 같은 메일함을 두 번 조회하지 않게(WP-2625)
   */
  private Plan plan(
      EmailAccountResponse account,
      long accountId,
      List<MoveSource> sources,
      MailMoveRequest.Target target,
      Optional<FolderTarget> folder) {
    return switch (target.kind()) {
      case INBOX -> inboxPlan(account, accountId, sources);
      case ARCHIVE -> {
        FolderTarget archive =
            folderRepo
                .findArchive(accountId)
                .orElseThrow(() -> new MailValidationException("보관 메일함이 없습니다"));
        yield folderPlan(account, sources, archive);
      }
      case FOLDER -> {
        if (target.folderId() == null) {
          throw new MailValidationException("옮길 메일함을 골라 주세요");
        }
        FolderTarget f = folder.orElseThrow(EmailFolderNotFoundException::new);
        if (f.role() == null || !f.selectable()) {
          throw new MailValidationException("이 메일함으로는 옮길 수 없습니다");
        }
        if (FolderRole.TRASH.matches(f.role())) {
          // WP-1681: 휴지통 행 id 로 옮겨도 「삭제」와 같다 — 원래 메일함 기록·이미 휴지통 400·COPYUID UIDVALIDITY 받기를 같은 경로로.
          yield trashPlan(account, accountId, sources);
        }
        yield folderPlan(account, sources, f);
      }
      case TRASH -> trashPlan(account, accountId, sources);
      case RESTORE -> throw new IllegalStateException("되살리기는 restorePlans 가 맡는다");
    };
  }

  /** 휴지통으로 옮기는 계획(WP-1681) — kind TRASH 와, 휴지통 행 id 를 고른 FOLDER 가 함께 쓴다. 이미 휴지통인 메일이 있으면 400. */
  private Plan trashPlan(EmailAccountResponse account, long accountId, List<MoveSource> sources) {
    if (sources.stream().anyMatch(MailMoveService::isTrash)) {
      throw new MailValidationException("이미 휴지통에 있는 메일입니다");
    }
    // WP-1681: 휴지통 행이 있으면 같은 행을 그리로 옮겨 첨부·AI 판정·이슈 연결을 지킨다. 아직 목록을 받지 못해 없으면 지금처럼 지운다.
    // 서버에서 옮길 곳은 지금처럼 공급자가 찾는다(IMAP 은 findTrash, Graph 는 well-known deleteditems) — 휴지통 행도 같은
    // 규칙으로 고른 것이다. 다만 휴지통 행은 지난 목록 갱신 때 고른 것이라, IMAP 은 행 이름을 기대 목적지로 넘겨 옮길 때 찾은 휴지통과
    // 다르면 COPYUID 를 버리게 한다(다른 메일함의 UID·UIDVALIDITY 를 휴지통 행에 적지 않게 — 그때는 행을 지우고 동기화에 맡긴다).
    Optional<FolderTarget> trash = folderRepo.findTrash(accountId);
    return new Plan(
        account,
        sources,
        new Destination(Kind.TRASH, trash.map(FolderTarget::name).orElse(null), "deleteditems"),
        trash.map(FolderTarget::id).orElse(null),
        trash.map(FolderTarget::uidValidity).orElse(null));
  }

  /** 받은편지함으로 옮기는 계획 — IMAP 은 INBOX, Graph 는 well-known inbox. */
  private Plan inboxPlan(EmailAccountResponse account, long accountId, List<MoveSource> sources) {
    EmailFolderRepository.FolderSyncState inbox = folderRepo.ensureFolder(accountId, "INBOX");
    return new Plan(
        account,
        sources,
        new Destination(Kind.INBOX, "INBOX", "inbox"),
        inbox.id(),
        inbox.uidValidity());
  }

  /**
   * 되살리기 계획(WP-1681) — 메일마다 원래 메일함이 받은편지함이거나 옮길 수 있는 보관·사용자 메일함이면 그곳, 아니면(다른 앱에서 지운 메일·원래 메일함이
   * 사라짐·옮길 수 없는 메일함) 받은편지함. 목적지별로 묶어 처음 나온 순서대로 계획을 만든다.
   */
  private List<Plan> restorePlans(
      EmailAccountResponse account, long accountId, List<MoveSource> sources) {
    // 원래 메일함 조회는 메일함 id 당 한 번 — 같은 메일함에서 지운 메일 N 통이 쿼리 N 번을 내지 않게(WP-1681)
    Map<Long, Optional<FolderTarget>> lookedUp = new HashMap<>();
    // 목적지(FolderTarget, null=받은편지함) → 메일. LinkedHashMap 이라 처음 나온 순서가 계획 순서이고, FolderTarget 은 record
    // 라 같은 메일함이면 같은 키다.
    Map<FolderTarget, List<MoveSource>> groups = new LinkedHashMap<>();
    for (MoveSource s : sources) {
      FolderTarget dest = null; // null = 받은편지함
      if (s.originalFolderId() != null) {
        Optional<FolderTarget> original =
            lookedUp.computeIfAbsent(
                s.originalFolderId(), fid -> folderRepo.findTarget(accountId, fid));
        if (original.isPresent() && restorable(original.get())) {
          dest = original.get();
        }
      }
      groups.computeIfAbsent(dest, k -> new ArrayList<>()).add(s);
    }
    List<Plan> plans = new ArrayList<>();
    for (Map.Entry<FolderTarget, List<MoveSource>> g : groups.entrySet()) {
      FolderTarget f = g.getKey();
      // 원래 메일함이 받은편지함 행이면 받은편지함 계획(Graph 는 well-known inbox 로 옮긴다)
      plans.add(
          f == null || (f.role() == null && !f.serverSent())
              ? inboxPlan(account, accountId, g.getValue())
              : folderPlan(account, g.getValue(), f));
    }
    return plans;
  }

  /**
   * 되살릴 수 있는 원래 메일함인지 — 받은편지함 행(role 없음·이름 INBOX)이거나 선택 가능한 보관·사용자 메일함, 선택 가능한 서버 보낸편지함(WP-2625 —
   * 지운 보낸 메일이 보낸편지함으로 돌아간다).
   */
  private static boolean restorable(FolderTarget f) {
    if (f.role() == null) {
      return "INBOX".equals(f.name()) || (f.serverSent() && f.selectable());
    }
    return (FolderRole.ARCHIVE.matches(f.role()) || FolderRole.USER.matches(f.role()))
        && f.selectable();
  }

  /** 저장된 서버 메일함(보관·사용자)으로 옮기는 계획 — IMAP 은 이름(전체 경로), Graph 는 폴더 id 로 연다. */
  private static Plan folderPlan(
      EmailAccountResponse account, List<MoveSource> sources, FolderTarget f) {
    return new Plan(
        account,
        sources,
        new Destination(Kind.FOLDER, f.name(), f.remoteId() != null ? f.remoteId() : f.name()),
        f.id(),
        f.uidValidity());
  }

  /**
   * ③ 서버에서 옮긴 메일의 로컬 반영(트랜잭션 안). 새 위치를 알면 행을 옮기고, 모르거나 휴지통 행이 없으면 지운다. 옮기기 전 위치 기준으로 서버 메일함 안 읽은 수를
   * 줄이고, 옮긴 뒤 위치 기준으로 늘린다(받은편지함은 adjustServerUnread 가 건드리지 않는다). 바뀐 것이 있으면 계정 단위 변경 알림.
   */
  private void applyLocal(
      long userId,
      long accountId,
      Plan plan,
      Map<Long, List<Long>> localByCopy,
      List<Outcome> moved) {
    Map<Long, MoveSource> byId = new HashMap<>();
    plan.sources().forEach(s -> byId.put(s.messageId(), s));
    List<Long> unseen =
        moved.stream().map(Outcome::messageId).filter(id -> !byId.get(id).seen()).toList();
    folderRepo.adjustServerUnread(unseen, -1);

    // 중복 없이 넣은 순서대로(WP-2625) — 같은 행이 여러 경로로 들어와도 한 번만 지운다
    Set<Long> toDelete = new LinkedHashSet<>();
    List<Long> relocatedUnseen = new ArrayList<>();
    Long destUidValidity = plan.destUidValidity();
    for (Outcome o : moved) {
      MoveSource s = byId.get(o.messageId());
      if (plan.toTrash()
          && plan.destFolderId() != null
          && destUidValidity == null
          && o.newImapUid() != null
          && o.newUidValidity() != null) {
        // WP-1681: 아직 가져오지 않은 휴지통 — 서버가 COPYUID 로 알려 준 UIDVALIDITY 를 휴지통 행에 적어 행을 지킨다(휴지통 대상일 때만).
        // 뒤의 첫 동기화는 같은 UID 를 유니크(account, folder, imap_uid)로 다시 넣지 않는다.
        destUidValidity = folderRepo.adoptUidValidity(plan.destFolderId(), o.newUidValidity());
      }
      if (!relocatable(plan.destFolderId(), destUidValidity, o)
          || messageRepo.existsAtDestination(
              accountId, plan.destFolderId(), o.newImapUid(), o.newProviderId())) {
        // 새 위치를 모르거나, 옮기는 사이 대상 메일함 동기화가 같은 메일을 먼저 넣었다 — 원래 행은 지운다.
        toDelete.add(o.messageId());
        continue;
      }
      boolean clearPending = !s.seenPushPending() || o.seenPushed();
      // WP-1741: 별표도 같다 — 옮기기 전에 반영했으면 대기를 풀고, 못 했으면 남겨 재시도 배치가 새 위치로 보낸다
      boolean clearFlaggedPending = !s.flaggedPushPending() || o.flaggedPushed();
      // WP-1681: 휴지통으로 가면 원래 메일함을 남기고(되살리기 목적지), 그 밖(휴지통에서 나가는 경우 포함)은 지운다.
      messageRepo.relocate(
          o.messageId(),
          plan.destFolderId(),
          o.newImapUid(),
          o.newProviderId(),
          clearPending,
          clearFlaggedPending,
          plan.toTrash() ? s.folderId() : null);
      if (o.newAttachmentIds() != null) {
        // Graph: 옮기면 첨부 id 도 바뀐다 — 저장된 옛 id 로는 다운로드가 404 가 된다.
        attachmentRepo.repointProviderAttachmentIds(o.messageId(), o.newAttachmentIds());
      }
      if (!s.seen()) {
        relocatedUnseen.add(o.messageId());
      }
    }
    // WP-2625: 서버 사본을 휴지통으로 옮겼으면 그 사본을 가리던 앱 발송 기록도 같은 트랜잭션에서 지운다(안 지우면 보낸편지함에 남는다).
    // 3회차 지적 1: 사본이 여럿이면 모두 옮겨졌을 때만 지운다 — 하나라도 남았는데 기록을 지우면 남은 사본이 보낸편지함에 나타난다(다시 지우면 남은 사본을
    // 찾는다). 한 앱 기록의 사본은 모두 같은 휴지통 계획에 들어 있어 이 계획의 성공 목록만 보면 된다.
    Set<Long> movedIds = moved.stream().map(Outcome::messageId).collect(Collectors.toSet());
    Map<Long, Set<Long>> copiesByLocal = new HashMap<>();
    localByCopy.forEach(
        (copyId, locals) ->
            locals.forEach(
                local -> copiesByLocal.computeIfAbsent(local, k -> new HashSet<>()).add(copyId)));
    copiesByLocal.forEach(
        (local, copies) -> {
          if (movedIds.containsAll(copies)) {
            toDelete.add(local);
          }
        });
    // 서버 보낸편지함 행만 골라 지웠을 때도 같은 Message-ID 의 앱 기록을 함께 지운다(요청에 앱 기록이 없어도 — 안 지우면 보낸편지함에 남는다).
    // /code-review 3: 위와 같은 규칙으로, 그 앱 기록의 사본이 모두 옮겨졌을 때만 지운다 — 남은 사본이 있는데 기록을 지우면 가려져 있던 사본이
    // 보낸편지함에 나타난다. 옮긴 사본은 위에서 휴지통 행으로 옮겨져 server_sent 사본으로 잡히지 않고, 지울 사본(toDelete)은 아직 남아 있어도
    // movedIds 에 들어 있다.
    if (plan.toTrash()) {
      List<Long> movedServerSent =
          moved.stream().map(Outcome::messageId).filter(id -> byId.get(id).serverSent()).toList();
      List<Long> locals = messageRepo.findAppSentByServerCopy(accountId, movedServerSent);
      // 앱 기록마다 다시 조회하지 않게 사본을 한 번에 묶어 읽는다(/simplify) — 옮긴 뒤 시점에 읽는 판정은 그대로다
      Map<Long, List<Long>> remainingCopies = messageRepo.findServerSentCopyIds(accountId, locals);
      for (Long local : locals) {
        if (movedIds.containsAll(remainingCopies.getOrDefault(local, List.of()))) {
          toDelete.add(local);
        }
      }
    }
    messageRepo.deleteByIds(accountId, List.copyOf(toDelete));
    folderRepo.adjustServerUnread(relocatedUnseen, 1);
    // 트랜잭션 밖 발행은 유실되므로 안에서 보낸다. 사용자 발화라 actor=본인.
    notifier.mailChanged(userId, accountId, null, userId);
  }

  /**
   * 옮긴 메일을 같은 행으로 새 메일함에 둘 수 있는지 — 저장된 메일함으로 옮겼고 새 서버 위치를 안다. IMAP 은 서버가 알려 준 UIDVALIDITY 가 그 메일함에
   * 기록된 값과 같아야 한다.
   */
  private static boolean relocatable(Long destFolderId, Long destUidValidity, Outcome o) {
    if (destFolderId == null) {
      return false; // 휴지통 행이 아직 없다
    }
    if (o.newProviderId() != null) {
      return true;
    }
    // 아직 가져오지 않은 메일함(UIDVALIDITY 미기록)은 행을 옮기지 않는다 — 그 메일함 행은 기록된 UIDVALIDITY 로만 서버와 맞춰 볼 수 있어
    // (옮기기 대조·동기화), 기록 없는 행은 다시 옮길 수 없다. 첫 동기화가 다시 넣는다. 휴지통만은 applyLocal 이 COPYUID 값을 먼저
    // 적는다(WP-1681).
    return o.newImapUid() != null
        && destUidValidity != null
        && destUidValidity.equals(o.newUidValidity());
  }
}
