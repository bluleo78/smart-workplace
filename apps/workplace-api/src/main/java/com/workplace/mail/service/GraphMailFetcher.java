package com.workplace.mail.service;

import com.workplace.mail.dto.EmailAccountResponse;
import com.workplace.mail.dto.MailProvider;
import com.workplace.mail.dto.MailSyncResult;
import com.workplace.mail.dto.ParsedMessage;
import com.workplace.mail.exception.GraphHttpException;
import com.workplace.mail.exception.MailSyncException;
import com.workplace.mail.outbound.GraphApiClient;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailFolderRepository.FolderTarget;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.service.graph.GraphDeltaPage;
import com.workplace.mail.service.graph.GraphMessage;
import com.workplace.mail.service.graph.GraphMessageMapper;
import com.workplace.mail.util.MessageIds;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Microsoft Graph API 공급자용 {@link MailFetcher} 구현(#499).
 *
 * <p>Graph messages/delta API 로 INBOX 증분 동기화를 수행한다. 신규 메시지를 {@code email_message} 테이블에 적재하고, {@code
 * @removed} 마커 항목은 행을 삭제한다. 증분 커서({@code @odata.deltaLink})는 {@code email_folder.graph_delta_link}
 * (WP-1741 — 옛 delta_link 대체)에 보관해 다음 동기화 시 재사용한다.
 *
 * <p>{@link MailSyncService} 가 {@code account.provider() == M365_GRAPH} 일 때 이 구현을 자동 디스패치한다.
 *
 * <p><b>슬라이스1 알려진 한계</b>: 첫 동기화는 INBOX 전체를 페이징한다(Graph delta 는 초기 범위를 receivedDateTime 필터로 제한할 수
 * 없음). 대용량 메일함 초기 적재 제한은 후속 과제로 남긴다.
 *
 * <p>WP-950: 받은편지함 뒤에 서버 보낸편지함(Sent Items)도 같은 delta 흐름으로 가져와 외부 클라이언트(Outlook 등)에서 보낸 메일도 앱
 * 보낸편지함에 보이게 한다 — 첫 동기화는 최근 {@value #SENT_INITIAL_WINDOW_DAYS}일 필터.
 *
 * <p>WP-960: 서버 메일함(보관·사용자 폴더)도 같은 delta 흐름으로 가져온다 — 초기 URL 만 폴더 id 와 {@code receivedDateTime ge}
 * 필터(최근 {@value MailFetcher#FOLDER_INITIAL_WINDOW_DAYS}일)로 좁힌다. 「이전 메일 더 가져오기」는 delta 대신 messages 목록을 기간
 * 필터로 페이징한다(delta 의 $filter 는 receivedDateTime ge|gt 만 지원).
 */
@Slf4j
@Service
public class GraphMailFetcher implements MailFetcher {

  /**
   * WP-2030: 확장 속성 PidTagSensitivity 를 함께 받아 기밀 판정하는 {@code $expand} 쿼리 조각. 공백은 URI.create 가 거부하므로
   * %20 로 미리 인코딩한다. 본문 적재({@link GraphBodyLoader})도 같은 조각을 쓴다.
   */
  static final String SENSITIVITY_EXPAND =
      "$expand=singleValueExtendedProperties($filter=id%20eq%20'"
          + MailSensitivity.GRAPH_PROP_ID.replace(" ", "%20")
          + "')";

  /**
   * Graph INBOX delta 초기 URL — 첫 동기화 시 사용. $select 로 필요한 필드만 요청해 응답 크기를 최소화한다.
   *
   * <p>절대 URL 이 아니라 상대 경로 → {@link GraphApiClient#get} 이 GRAPH_BASE_URL 을 자동 접두한다.
   */
  static final String SELECT =
      "$select=subject,from,toRecipients,ccRecipients,"
          + "receivedDateTime,sentDateTime,isRead,hasAttachments,"
          + "internetMessageId,conversationId,flag"
          // WP-1741: flag — 별표(flagStatus) 동기화
          + "&"
          + SENSITIVITY_EXPAND;

  /** Graph INBOX delta 초기 URL. */
  static final String INITIAL_DELTA_URL = "/me/mailFolders/inbox/messages/delta?" + SELECT;

  /** 서버 보낸편지함을 동기화하는 로컬 폴더 이름이자 Graph well-known 폴더 이름(WP-950). 본문·읽음은 폴더와 무관하게 메시지 id 로 다룬다. */
  static final String SENT_FOLDER = "sentitems";

  /** 보낸편지함 첫 동기화 범위(일, WP-950) — IMAP 첫 동기화와 같다. 몇 년 치 보낸 메일을 한 번에 페이징·본문 백필하지 않는다. */
  static final int SENT_INITIAL_WINDOW_DAYS = ImapMailFetcher.INITIAL_WINDOW_DAYS;

  /** 이전 메일 더 가져오기의 한 페이지 크기(WP-960). */
  static final int OLDER_PAGE_SIZE = 100;

  private final EmailFolderRepository folderRepo;
  private final EmailMessageRepository messageRepo;
  private final GraphTokenService tokenService;
  private final GraphApiClient graphApiClient;

  /**
   * 짧은-트랜잭션용 TransactionTemplate — @Primary {@code TenantAwareTransactionManager} 로 구성해 트랜잭션 진입 시
   * RLS GUC(app.tenant_id) 가 주입된다(#444/#492 패턴).
   */
  private final TransactionTemplate txTemplate;

  /** 보낸편지함 동기화 전용 계정별 가드(WP-2625 2회차) — 정기 동기화의 보낸편지함 단계가 삭제의 사전 동기화와 겹치지 않게 한다. */
  private final MailSentSyncGuard sentSyncGuard;

  public GraphMailFetcher(
      EmailFolderRepository folderRepo,
      EmailMessageRepository messageRepo,
      GraphTokenService tokenService,
      GraphApiClient graphApiClient,
      PlatformTransactionManager txManager,
      MailSentSyncGuard sentSyncGuard) {
    this.sentSyncGuard = sentSyncGuard;
    this.folderRepo = folderRepo;
    this.messageRepo = messageRepo;
    this.tokenService = tokenService;
    this.graphApiClient = graphApiClient;
    this.txTemplate = new TransactionTemplate(txManager);
  }

  @Override
  public MailProvider provider() {
    return MailProvider.M365_GRAPH;
  }

  /**
   * Graph delta API 로 INBOX 증분 동기화를 수행하고, 이어서 서버 보낸편지함(Sent Items)도 동기화한다(WP-950, best-effort).
   *
   * <p>흐름: 토큰 획득 → INBOX 폴더 보장 → deltaLink 있으면 해당 URL, 없으면 INITIAL_DELTA_URL → {@link #runDelta} →
   * {@link #syncSent}. 보낸편지함 단계의 실패는 경고 로그만 남기고 받은편지함 결과를 돌려준다.
   *
   * @param userId 계정 소유자
   * @param accountId 메일 계정 id
   * @param account 계정 응답 DTO(provider=M365_GRAPH)
   * @return 받은편지함 동기화 결과(fetched=처리 항목 수, saved=신규 삽입 수, seenChanged=기존 메일 읽음 상태 변경 수, removed=삭제
   *     수) + 보낸편지함 신규 적재 수(sentSaved)
   * @throws MailSyncException 토큰 오류 · Graph API 오류 · 네트워크 오류 시
   */
  @Override
  public MailSyncResult fetchNewMessages(
      long userId, long accountId, EmailAccountResponse account) {
    // 1. 유효한 access_token 획득(만료 임박 시 자동 갱신 — GraphTokenService@Transactional)
    String token = tokenService.getAccessToken(userId, accountId);

    // 2. INBOX 폴더 보장 — 없으면 생성, 있으면 현재 상태 조회
    EmailFolderRepository.FolderSyncState folder =
        txTemplate.execute(s -> folderRepo.ensureFolder(accountId, "INBOX"));

    // 3. 시작 URL 결정: 저장된 deltaLink 있으면 재사용, 없으면 초기 delta URL
    String url =
        txTemplate.execute(s -> folderRepo.getDeltaLink(folder.id())).orElse(INITIAL_DELTA_URL);
    MailSyncResult result = runDelta(accountId, folder.id(), token, url);
    MailSyncResult sent = syncSent(accountId, token);
    return sent == null ? result : result.withSent(sent);
  }

  /**
   * 서버 보낸편지함(Sent Items) delta 동기화(WP-950, best-effort). 저장된 deltaLink 가 없으면 기간 필터를 건 초기 delta 로
   * 시작한다 — 경계 (synced_since)가 있으면 그 경계부터(WP-965 — 이어 받은 옛 보낸 메일의 읽음·삭제도 delta 로 받게, 메일함과 같다), 없으면
   * 최근 {@value #SENT_INITIAL_WINDOW_DAYS}일로 시작하고 그 시작을 경계로 기록한다(이전 메일 더 가져오기가 그 앞부터 잇는다). 실패는 경고 로그
   * 후 null — 만료된 deltaLink(410 등)로 매번 같은 실패를 되풀이하지 않게 커서를 지워 다음 동기화가 첫 범위부터 다시 시작한다(이미 있는 메일은
   * UPSERT 라 중복되지 않는다). 네트워크 오류(멈춤 포함)·중단·일시 오류 응답이면 커서를 둔다(WP-3441) — 지우면 그사이 서버에서 지운 메일이 앱에 남는다.
   */
  private MailSyncResult syncSent(long accountId, String token) {
    // WP-2625 2회차: 보낸편지함 커서를 쓰는 다른 동기화(보낸 메일 삭제의 사전 동기화)가 있으면 기다리지 않고 이번 단계는 건너뛴다(다음 동기화가 이어 받는다)
    return sentSyncGuard.runIfFree(
        accountId,
        "M365 보낸편지함 동기화",
        () -> {
          Long sentFolderId = null;
          try {
            long folderId = ensureSentFolderId(accountId);
            sentFolderId = folderId;
            return syncSentOrThrow(accountId, folderId, token);
          } catch (Exception e) {
            log.warn("M365 보낸편지함 동기화 실패(받은편지함은 완료): accountId={} {}", accountId, e.toString());
            // 정기 동기화만 실패한 커서를 지운다 — 만료된 deltaLink 로 같은 실패를 되풀이하지 않게. 다시 하면 풀릴 실패는 커서 탓이 아니라 둔다
            boolean keepCursor = e instanceof MailSyncException sync && sync.isTransient();
            if (sentFolderId != null && !keepCursor) {
              long folderId = sentFolderId;
              txTemplate.executeWithoutResult(s -> folderRepo.setDeltaLink(folderId, null));
            }
            return null;
          }
        });
  }

  /**
   * 서버 보낸편지함 한 번 동기화(WP-2625) — 실패를 {@link MailSyncException} 으로 던진다. 보낸 메일 삭제가 앱 기록의 서버 사본을 찾기 전에
   * 부른다(동기화 전 사본을 놓쳐 앱 기록만 지우면 다음 동기화가 사본을 보낸편지함에 되살리기 때문이다). 정기 동기화가 아니므로 실패해도 커서(deltaLink)를 지우지
   * 않는다 — 일시 오류마다 지우면 다음 정기 동기화가 첫 범위부터 다시 받는다. 단 만료된 커서(410·syncStateNotFound)는 비우고 경계부터 한 번 다시
   * 받는다(5회차 지적 2, {@link #syncSentOrThrow}).
   */
  @Override
  public void syncServerSent(long userId, long accountId, EmailAccountResponse account) {
    String token = tokenService.getAccessToken(userId, accountId);
    try {
      syncSentOrThrow(accountId, ensureSentFolderId(accountId), token);
    } catch (MailSyncException e) {
      throw e;
    } catch (RuntimeException e) {
      throw new MailSyncException("보낸편지함 동기화에 실패했습니다", e);
    }
  }

  /**
   * Sent Items 에서 internetMessageId 로 찾는다(WP-2625 3·4회차). Message-ID 를 {@value
   * #MESSAGE_ID_FILTER_CHUNK}건씩 {@code internetMessageId eq '…' or …} 필터 하나로 묶어
   * 조회하고 @odata.nextLink 를 끝까지 따라간다. 돌려받은 internetMessageId 는 {@link MessageIds#normalized} 로 요청 값과
   * 다시 맞춰, 찾은 것은 요청한 값 그대로 돌려준다. 메일은 받지 않는다. Graph 는 Sent Items 가 늘 있으므로 빈 집합은 「사본 없음」이고, 응답
   * 쪽·value 가 비어 오면 empty(확인 못 함). 오류는 {@link MailSyncException}.
   */
  @Override
  public Optional<Set<String>> findServerSentMessageIds(
      long userId,
      long accountId,
      EmailAccountResponse account,
      Collection<String> bareMessageIds) {
    if (bareMessageIds.isEmpty()) {
      return Optional.of(Set.of());
    }
    try {
      String token = tokenService.getAccessToken(userId, accountId);
      Set<String> found = new HashSet<>();
      // 4회차 지적 3: Message-ID 마다 GET 하지 않고 or 로 묶은 필터 하나로 MESSAGE_ID_FILTER_CHUNK(15건)씩 찾는다 — 대량 삭제
      // 때 요청 수·429
      // 위험을 줄인다.
      // /code-review 1: 서버 값과 요청 값을 같은 정규화(공백·꺾쇠 떼고 소문자)로 맞추고, 찾은 것은 요청한 값 그대로 돌려준다
      Map<String, List<String>> requested = MessageIds.byNormalized(bareMessageIds);
      List<String> ids = List.copyOf(bareMessageIds);
      for (int from = 0; from < ids.size(); from += MESSAGE_ID_FILTER_CHUNK) {
        List<String> chunk =
            ids.subList(from, Math.min(from + MESSAGE_ID_FILTER_CHUNK, ids.size()));
        // /code-review 2: @odata.nextLink 를 끝까지 따라가고, 쪽이나 value 가 비어 오면(null) 「없음」이 아니라 「확인 못 함」이다
        String url = sentByMessageIdsUrl(chunk);
        while (url != null) {
          GraphDeltaPage page = graphApiClient.get(token, url, GraphDeltaPage.class);
          if (page == null || page.value() == null) {
            log.warn("Graph 보낸편지함 Message-ID 찾기 응답이 비어 확인 못 함: accountId={}", accountId);
            return Optional.empty();
          }
          for (GraphMessage m : page.value()) {
            found.addAll(MessageIds.matching(requested, m.internetMessageId()));
          }
          url = page.nextLink();
        }
      }
      return Optional.of(found);
    } catch (MailSyncException e) {
      throw e;
    } catch (RuntimeException e) {
      throw new MailSyncException("서버 보낸편지함에서 메일을 찾지 못했습니다", e);
    }
  }

  /**
   * Graph Message-ID 찾기에서 필터 하나에 {@code or} 로 묶는 Message-ID 수(WP-2625 4회차 지적 3) — Graph 필터 식 길이·절 수
   * 한도 안에 들도록 작게 둔다.
   */
  static final int MESSAGE_ID_FILTER_CHUNK = 15;

  /** Graph Message-ID 찾기 한 쪽 크기 — 넘치는 사본은 nextLink 로 받으므로 굳이 크게 잡지 않는다(WP-2625). */
  static final int MESSAGE_ID_PAGE_SIZE = 50;

  /**
   * Sent Items 에서 internetMessageId 가 묶음 가운데 하나인 메일을 찾는 URL(WP-2625 4회차) — {@code internetMessageId
   * eq '…' or …}, internetMessageId 만 받는다. 한 쪽 크기는 {@link #MESSAGE_ID_PAGE_SIZE} — 같은 Message-ID
   * 사본이 여럿이라 넘치면 호출자가 nextLink 를 따른다. OData 문자열의 작은따옴표는 두 번 쓰고, URL 은 {@link GraphApiClient#get} 이
   * 그대로 쓰므로 미리 인코딩한다.
   */
  static String sentByMessageIdsUrl(List<String> bareMessageIds) {
    String filter =
        bareMessageIds.stream()
            .map(
                id ->
                    "internetMessageId%20eq%20'"
                        + URLEncoder.encode(
                                ("<" + id + ">").replace("'", "''"), StandardCharsets.UTF_8)
                            .replace("+", "%20")
                        + "'")
            .collect(Collectors.joining("%20or%20"));
    return "/me/mailFolders/"
        + SENT_FOLDER
        + "/messages?$select=internetMessageId&$top="
        + MESSAGE_ID_PAGE_SIZE
        + "&$filter="
        + filter;
  }

  /** 서버 보낸편지함(Sent Items) 폴더 행을 보장하고 그 id 를 돌려준다(WP-950). */
  private long ensureSentFolderId(long accountId) {
    return txTemplate
        .execute(s -> folderRepo.ensureServerSentFolder(accountId, SENT_FOLDER))
        .orElseThrow()
        .id();
  }

  /** 보낸편지함 delta 동기화 본체(WP-950) — 실패하면 예외를 그대로 던진다(커서 정리는 호출자 몫, WP-2625). */
  private MailSyncResult syncSentOrThrow(long accountId, long folderId, String token) {
    String deltaLink = txTemplate.execute(s -> folderRepo.getDeltaLink(folderId)).orElse(null);
    if (deltaLink != null) {
      try {
        return runDelta(accountId, folderId, token, deltaLink);
      } catch (GraphHttpException e) {
        if (!e.isExpiredCursor()) {
          throw e;
        }
        // WP-2625 5회차 지적 2: 만료된 커서는 다시 써도 같은 실패라, 삭제의 사전 동기화(strict)도 커서를 비우고 아래에서 경계부터 한 번 다시
        // 받는다 — 아니면 커서가 낡은 계정은 앱 발송 기록 삭제가 계속 「확인 못 함」이다. 다시 받기도 실패하면 예외(확인 못 함)
        log.info("M365 보낸편지함 커서 만료 — 경계부터 다시 받음: accountId={} status={}", accountId, e.status());
        txTemplate.executeWithoutResult(s -> folderRepo.setDeltaLink(folderId, null));
      }
    }
    OffsetDateTime stored =
        txTemplate
            .execute(s -> folderRepo.findMailboxTarget(accountId, EmailFolderRepository.LOCAL_SENT))
            .map(FolderTarget::syncedSince)
            .orElse(null);
    Instant start =
        stored != null
            ? stored.toInstant().truncatedTo(ChronoUnit.SECONDS)
            : Instant.now()
                .minus(SENT_INITIAL_WINDOW_DAYS, ChronoUnit.DAYS)
                .truncatedTo(ChronoUnit.SECONDS);
    MailSyncResult result =
        runDelta(accountId, folderId, token, folderDeltaUrl(SENT_FOLDER, start));
    if (stored == null) {
      OffsetDateTime boundary = start.atOffset(ZoneOffset.UTC);
      txTemplate.executeWithoutResult(
          s -> folderRepo.markFolderSynced(folderId, boundary, OffsetDateTime.now()));
    }
    return result;
  }

  /**
   * 서버 메일함 한 개 동기화(WP-960). 저장된 deltaLink 가 있으면 증분, 없으면 최근 90일(휴지통은 30일, WP-1681) 필터를 건 초기 delta 로
   * 시작하고 그 시작 시각을 synced_since 로 기록한다. older=true 이고 이미 가져온 폴더면 {@link #fetchOlder} 로 경계 앞 기간만 더
   * 받는다.
   */
  @Override
  public MailSyncResult syncFolder(
      long userId,
      long accountId,
      EmailAccountResponse account,
      FolderTarget folder,
      boolean older) {
    String token = tokenService.getAccessToken(userId, accountId);
    if (older && folder.syncedSince() != null) {
      return fetchOlder(accountId, folder, folder.remoteId(), token, true).result();
    }
    String deltaLink = txTemplate.execute(s -> folderRepo.getDeltaLink(folder.id())).orElse(null);
    Instant since = null; // 이번에 처음 정하는 경계(첫 동기화일 때만)
    String url = deltaLink;
    if (url == null) {
      // 초기 delta 는 항상 현재 경계부터 — 이전 메일 더 가져오기 뒤에는 넓어진 경계로 다시 시작해 옛 메일도 delta 로 갱신받는다.
      Instant start;
      if (folder.syncedSince() != null) {
        start = folder.syncedSince().toInstant().truncatedTo(ChronoUnit.SECONDS);
      } else {
        // WP-1681: 휴지통은 최근 30일만 — 개수 상한은 두지 않는다(delta 페이지를 끊으면 deltaLink 를 잃는다).
        start =
            Instant.now()
                .minus(MailFetcher.firstSyncWindowDays(folder), ChronoUnit.DAYS)
                .truncatedTo(ChronoUnit.SECONDS);
        since = start;
      }
      url = folderDeltaUrl(folder.remoteId(), start);
    }
    MailSyncResult result = runDelta(accountId, folder.id(), token, url);
    OffsetDateTime newSince = since == null ? null : since.atOffset(ZoneOffset.UTC);
    txTemplate.executeWithoutResult(
        s -> folderRepo.markFolderSynced(folder.id(), newSince, OffsetDateTime.now()));
    return result;
  }

  /**
   * 서버 메일함 초기 delta URL(WP-960). 공백은 {@code %20} 으로 넣는다 — {@link GraphApiClient#get} 이 URL 을 {@code
   * URI.create} 로 그대로 쓰므로(공백이 있으면 예외) 미리 인코딩한 형태여야 한다. 시각은 초 단위 UTC ISO-8601(따옴표 없음 —
   * DateTimeOffset 리터럴).
   */
  static String folderDeltaUrl(String folderRemoteId, Instant since) {
    return "/me/mailFolders/"
        + folderRemoteId
        + "/messages/delta?"
        + SELECT
        + "&$filter=receivedDateTime%20ge%20"
        + since;
  }

  /** 이전 메일 더 가져오기 URL(WP-960) — [from, to) 수신분, 페이지 {@value #OLDER_PAGE_SIZE}건. */
  static String folderOlderUrl(String folderRemoteId, Instant from, Instant to) {
    return "/me/mailFolders/"
        + folderRemoteId
        + "/messages?"
        + SELECT
        + "&$filter=receivedDateTime%20ge%20"
        + from
        + "%20and%20receivedDateTime%20lt%20"
        + to
        + "&$top="
        + OLDER_PAGE_SIZE;
  }

  /** 새 경계 앞에 메일이 더 있는지 보는 URL(WP-965) — id 하나만. */
  static String folderHasOlderUrl(String folderRemoteId, Instant before) {
    return "/me/mailFolders/"
        + folderRemoteId
        + "/messages?$select=id&$top=1&$filter=receivedDateTime%20lt%20"
        + before;
  }

  /**
   * 받은편지함·서버 보낸편지함의 이전 메일 더 가져오기(WP-965). 메일함의 이전 메일 더 가져오기와 같은 목록 페이징을 쓰되 받은편지함 delta 커서는 지우지
   * 않고(기간 필터가 없어 지우면 받은편지함 전체를 다시 받는다), 끝나면 새 경계 앞에 메일이 더 있는지 한 건만 물어본다. remoteId 가 없으면 폴더 이름으로 연다
   * — 받은편지함(INBOX)은 well-known {@code inbox}, 서버 보낸편지함은 이름이 곧 well-known {@code sentitems}. 더 있는지
   * 확인만 실패하면 받은 결과는 그대로 두고 hasMore=true 로 본다.
   */
  @Override
  public OlderFetch fetchOlderBefore(
      long userId, long accountId, EmailAccountResponse account, FolderTarget folder) {
    if (folder.syncedSince() == null) {
      return OlderFetch.notReady();
    }
    boolean inbox = "INBOX".equals(folder.name());
    String remote = Objects.requireNonNullElse(folder.remoteId(), inbox ? "inbox" : folder.name());
    String token = tokenService.getAccessToken(userId, accountId);
    // 받은편지함 delta 는 기간 필터가 없어 그대로, 보낸편지함 delta 는 지워 새 경계부터 다시 시작(MailFetcher#fetchOlderBefore)
    OlderFetch fetched = fetchOlder(accountId, folder, remote, token, !inbox);
    GraphDeltaPage probe;
    try {
      probe =
          graphApiClient.get(
              token, folderHasOlderUrl(remote, fetched.syncedSince()), GraphDeltaPage.class);
    } catch (Exception e) {
      // 받기·경계 이동은 끝났다 — 오류로 돌려 화면이 「다시 시도」를 보이게 한다. 더 있다고 짐작하면 확인이 계속 실패할 때 화면이 끝없이 거슬러 받는다.
      throw new MailSyncException("M365 이전 메일이 더 있는지 확인하지 못했습니다", e);
    }
    boolean hasMore = probe != null && probe.value() != null && !probe.value().isEmpty();
    return new OlderFetch(fetched.result(), fetched.syncedSince(), hasMore, true);
  }

  @Override
  public boolean firstSyncTakesWholeInbox() {
    return true; // 받은편지함 첫 delta 는 기간 필터 없이 전체를 받는다(클래스 주석 「슬라이스1 알려진 한계」)
  }

  /**
   * 이전 메일 더 가져오기(WP-960) — [synced_since − 90일, synced_since) 수신분을 messages 목록으로 받아 upsert
   * 한다(nextLink 페이징). 끝나면 synced_since 를 범위 시작으로 옮긴다. resetDelta 면 deltaLink 도 지운다 — 다음 폴더 동기화가 새
   * 경계로 delta 를 처음부터 다시 시작해 옛 메일의 변화(읽음·삭제·이동)도 받는다(메일함). hasMore 는 확인하지 않는다(false).
   */
  private OlderFetch fetchOlder(
      long accountId, FolderTarget folder, String remoteId, String token, boolean resetDelta) {
    Instant to = folder.syncedSince().toInstant().truncatedTo(ChronoUnit.SECONDS);
    Instant from = to.minus(FOLDER_INITIAL_WINDOW_DAYS, ChronoUnit.DAYS);
    int fetched = 0;
    int saved = 0;
    int seenChanged = 0;
    try {
      String url = folderOlderUrl(remoteId, from, to);
      while (url != null) {
        GraphDeltaPage page = getDeltaPage(token, url);
        if (page == null || page.value() == null) {
          throw new MailSyncException("M365 메일 목록 응답이 비었습니다");
        }
        for (GraphMessage m : page.value()) {
          fetched++;
          EmailMessageRepository.UpsertOutcome outcome = upsert(accountId, folder.id(), m);
          if (outcome == EmailMessageRepository.UpsertOutcome.INSERTED) {
            saved++;
          } else if (outcome == EmailMessageRepository.UpsertOutcome.SEEN_CHANGED) {
            seenChanged++;
          }
        }
        url = page.nextLink();
      }
    } catch (MailSyncException e) {
      throw e;
    } catch (Exception e) {
      throw new MailSyncException("M365 메일함 이전 메일을 가져오지 못했습니다", e);
    }
    OffsetDateTime newSince = from.atOffset(ZoneOffset.UTC);
    txTemplate.executeWithoutResult(
        s -> {
          folderRepo.markFolderSynced(folder.id(), newSince, OffsetDateTime.now());
          // delta 는 옛 경계로 필터가 걸려 있어 방금 받은 옛 메일의 읽음·삭제·이동을 알려 주지 않는다. 커서를 지워 다음 동기화가 새 경계로
          // delta 를 처음부터 다시 시작하게 한다(upsert 가 멱등이라 중복 없음, 필터 delta 는 문서상 최대 5000건).
          if (resetDelta) {
            folderRepo.setDeltaLink(folder.id(), null);
          }
        });
    return new OlderFetch(new MailSyncResult(fetched, saved, seenChanged, 0), from, false, true);
  }

  /**
   * 메시지 한 건 UPSERT — 기존 메시지는 seen 을 서버 isRead 로(WP-148), flagged 를 서버 flag.flagStatus 로(WP-1741)
   * 갱신한다. 응답에 isRead·flag 가 없으면 그 상태를 건드리지 않는다.
   */
  private EmailMessageRepository.UpsertOutcome upsert(
      long accountId, long folderId, GraphMessage m) {
    ParsedMessage parsed = GraphMessageMapper.toParsed(m);
    final String msgId = m.id();
    final boolean syncSeen = m.isRead() != null;
    final boolean syncFlagged = m.flag() != null && m.flag().flagStatus() != null;
    return txTemplate.execute(
        s ->
            messageRepo.upsertByProviderId(
                accountId, folderId, parsed, msgId, syncSeen, syncFlagged));
  }

  /**
   * delta 페이징 루프 — nextLink 가 없어질 때까지 반복하고 마지막 deltaLink 를 폴더에 보관한다. 각 메시지는 provider_message_id 로
   * UPSERT, {@code @removed} 항목은 이 폴더 행만 삭제(WP-960 — 다른 폴더 행을 지우지 않게). Graph HTTP I/O 는 트랜잭션 밖, DB
   * 쓰기는 메시지 단위 짧은 트랜잭션(RLS GUC 주입 보장 #232 패턴).
   */
  private MailSyncResult runDelta(long accountId, long folderId, String token, String startUrl) {
    String url = startUrl;
    int fetched = 0;
    int saved = 0;
    int seenChanged = 0; // WP-148: 서버 isRead 를 따라 seen 이 바뀐 기존 메일 수(새 메일 아님)
    int removed = 0; // WP-959: 서버에서 옮겨졌거나 지워져(@removed) 로컬에서 지운 메일 수
    String deltaLink = null;

    try {
      while (url != null) {
        GraphDeltaPage page = getDeltaPage(token, url);

        for (GraphMessage m : page.value()) {
          fetched++;

          if (m.removed() != null) {
            // @removed 마커 → 이 폴더의 해당 메시지 행 삭제
            final String msgId = m.id();
            Integer deleted =
                txTemplate.execute(s -> messageRepo.deleteByProviderId(accountId, folderId, msgId));
            removed += deleted == null ? 0 : deleted;
            continue;
          }

          EmailMessageRepository.UpsertOutcome outcome = upsert(accountId, folderId, m);
          if (outcome == EmailMessageRepository.UpsertOutcome.INSERTED) {
            saved++;
          } else if (outcome == EmailMessageRepository.UpsertOutcome.SEEN_CHANGED) {
            seenChanged++;
          }
        }

        // 페이지 전환: nextLink 있으면 계속, 없으면 deltaLink 기록 후 종료
        if (page.nextLink() != null) {
          url = page.nextLink();
        } else {
          deltaLink = page.deltaLink();
          url = null;
        }
      }

      // 마지막 deltaLink 를 폴더에 보관(다음 동기화 시작점)
      final String dl = deltaLink;
      if (dl != null) {
        txTemplate.executeWithoutResult(s -> folderRepo.setDeltaLink(folderId, dl));
      }

      log.debug(
          "M365 Graph 동기화 완료: accountId={} folderId={} fetched={} saved={} seenChanged={}",
          accountId,
          folderId,
          fetched,
          saved,
          seenChanged);
      return new MailSyncResult(fetched, saved, seenChanged, removed);

    } catch (MailSyncException e) {
      throw e; // 이미 래핑된 오류는 그대로 전파
    } catch (Exception e) {
      throw new MailSyncException("M365 메일 동기화에 실패했습니다", e);
    }
  }

  /** delta·목록 페이지를 가져온다 — 기밀 확장 속성 {@code $expand} 를 400 으로 거절하면 빼고 한 번 다시 시도한다(WP-2030). */
  private GraphDeltaPage getDeltaPage(String token, String url) {
    return getWithExpandFallback(graphApiClient, token, url, GraphDeltaPage.class);
  }

  /**
   * Graph GET — 실제 M365 가 기밀 확장 속성 {@code $expand} 를 HTTP 400 으로 거절하면 동기화·본문 적재 전체가 실패하므로(WP-2030),
   * 그 요청 URL 에 그 {@code $expand}(서버가 준 nextLink 의 {@code %24expand} 꼴 포함)가 들어 있을 때만 그 부분을 뺀 URL 로 한
   * 번 다시 시도한다. 이 경우 기밀 판정은 본문의 Sensitivity 헤더만 본다. 400 이 아니거나 $expand 가 없으면 예외를 그대로 던진다. 본문
   * 적재({@link GraphBodyLoader})도 같은 규칙을 쓴다.
   */
  static <T> T getWithExpandFallback(
      GraphApiClient client, String token, String url, Class<T> type) {
    return getWithExpandFallback(client, token, url, type, () -> {});
  }

  /**
   * {@link #getWithExpandFallback(GraphApiClient, String, String, Class)} 와 같고, 뺀 URL 로 다시 시도해 성공했을
   * 때 {@code onStrippedRetrySucceeded} 를 부른다 — 본문 적재가 계정별로 거절을 기억하는 데 쓴다(리뷰 후속). 다른 까닭의 400 으로 기억하지
   * 않게 다시 시도가 통했을 때만 부른다.
   */
  static <T> T getWithExpandFallback(
      GraphApiClient client,
      String token,
      String url,
      Class<T> type,
      Runnable onStrippedRetrySucceeded) {
    try {
      return client.get(token, url, type);
    } catch (GraphHttpException e) {
      String stripped = stripSensitivityExpand(url);
      if (e.status() != 400 || stripped.equals(url)) {
        throw e;
      }
      log.warn("Graph 가 $expand 를 거절해(400) 확장 속성 없이 한 번 다시 시도합니다 — 기밀 판정은 본문 헤더만 봅니다");
      T result = client.get(token, stripped, type);
      onStrippedRetrySucceeded.run();
      return result;
    }
  }

  /** 기밀 확장 속성 {@code $expand} 쿼리 조각 — {@code $} 가 {@code %24} 로 인코딩된 nextLink 도 잡는다(대소문자 무시). */
  private static final String EXPAND_PATTERN =
      "(?:\\$|%24)expand=singleValueExtendedProperties\\([^)]*\\)";

  /** 뒤쪽 파라미터(앞의 &), 첫 파라미터(뒤에 & 가 이어짐), 유일한 파라미터 — 세 위치를 미리 컴파일해 둔다. */
  private static final Pattern EXPAND_AFTER_AMP =
      Pattern.compile("&" + EXPAND_PATTERN, Pattern.CASE_INSENSITIVE);

  private static final Pattern EXPAND_FIRST =
      Pattern.compile("\\?" + EXPAND_PATTERN + "&", Pattern.CASE_INSENSITIVE);

  private static final Pattern EXPAND_ONLY =
      Pattern.compile("\\?" + EXPAND_PATTERN, Pattern.CASE_INSENSITIVE);

  /** URL 에서 기밀 확장 속성 {@code $expand} 쿼리 조각을 뺀다(앞의 {@code &}, 또는 첫 파라미터면 뒤의 {@code &} 와 함께). */
  public static String stripSensitivityExpand(String url) {
    String r = EXPAND_AFTER_AMP.matcher(url).replaceAll("");
    r = EXPAND_FIRST.matcher(r).replaceAll("?");
    return EXPAND_ONLY.matcher(r).replaceAll("");
  }
}
