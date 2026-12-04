package com.workplace.devlink.service;

import com.workplace.agentruntime.repository.AgentRepoCredentialRepository;
import com.workplace.agentruntime.service.AgentRepoCredentialService;
import com.workplace.devlink.client.GitLabApiClient;
import com.workplace.devlink.client.GitLabApiException;
import com.workplace.devlink.client.GitLabPage;
import com.workplace.devlink.dto.GitLabBranch;
import com.workplace.devlink.dto.GitLabCommit;
import com.workplace.devlink.dto.GitLabMergeRequest;
import com.workplace.devlink.repository.DevLinkRepository;
import com.workplace.devlink.repository.DevLinkRepository.Link;
import com.workplace.devlink.repository.DevLinkRepository.SyncState;
import com.workplace.devlink.service.DevLinkTokenResolver.Token;
import com.workplace.issue.dto.IssueHistoryEventType;
import com.workplace.issue.dto.IssueStatuses;
import com.workplace.issue.repository.IssueHistoryRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.repository.ProjectStatusRepository;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.ObjectMapper;

/**
 * 프로젝트에 연결된 GitLab 저장소를 읽기 전용으로 조회해 이슈 키가 든 브랜치·커밋·MR 을 이슈에 연결·저장한다(WP-2340).
 *
 * <p>한 번의 동기화는 세 단계다 — ① 짧은 트랜잭션들로 대상·커서·토큰을 읽고 ② 트랜잭션 밖에서 GitLab 을 조회하고(느린 HTTP 가 DB 연결·잠금을 붙들지
 * 않게) ③ 결과를 한 트랜잭션({@link TransactionTemplate})으로 반영한다. 실패하면 커서(last_synced_at)와 기존 연결은 그대로 두고 오류만
 * 남긴다 — 다음 회차가 같은 구간을 다시 읽는다.
 *
 * <p>테넌트 컨텍스트는 호출자(조회기)가 세운다. 클래스에 {@code @Transactional} 을 두지 않는다 — HTTP 가 트랜잭션 안으로 들어가지 않게 하기
 * 위해서다. 토큰 원문은 로그·예외 문구·last_error 에 싣지 않는다.
 */
@Slf4j
@Service
public class DevLinkSyncService {

  /** 동기화 결과 — SKIPPED 는 조회 대상이 아님(저장소 없음·GitLab 아님·꺼짐). */
  public enum SyncOutcome {
    SYNCED,
    SKIPPED,
    FAILED
  }

  /** 파이프라인 상태를 얻으려 단건 조회하는 MR 의 상한 — 한 회차가 GitLab 을 오래 붙들지 않게. */
  static final int MAX_MR_DETAILS = 50;

  /** 커서 겹침 — 경계 시각에 갱신된 항목을 놓치지 않게 마지막 성공 시각보다 조금 앞에서 다시 읽는다(멱등이라 겹쳐도 안전). */
  static final Duration CURSOR_OVERLAP = Duration.ofMinutes(1);

  /** 처음 동기화할 때 거슬러 읽는 기간. */
  static final Duration FIRST_WINDOW = Duration.ofDays(30);

  /**
   * 첫 회차 이후 커밋을 거슬러 읽는 최소 기간. GitLab commits 의 {@code since} 는 푸시 시각이 아니라 커밋 자체 일시 기준이라, 10시에 커밋하고
   * 10시 30분에 푸시한 커밋은 커서(last_synced_at) 기준 창에서는 영영 못 본다 — 그래서 커밋 창은 커서와 분리해 늘 이만큼 뒤에서 읽는다. 단 커서가
   * 이보다 오래됐으면(토큰 폐기·GitLab 장애로 오래 실패한 뒤) 커서 쪽까지 더 거슬러 읽는다(상한 {@link #FIRST_WINDOW}). upsert 가 멱등이라
   * 겹쳐 읽어도 안전하다(한 회차 쪽 상한 10쪽이 읽는 양을 막는다).
   */
  static final Duration COMMIT_LOOKBACK = Duration.ofDays(7);

  /** 커밋 목록이 쪽 상한에서 잘렸을 때 last_error 에 남기는 경고 — 동기화는 성공으로 치되 오래된 커밋이 빠졌을 수 있음을 알린다. */
  static final String COMMITS_TRUNCATED_WARNING =
      "커밋이 너무 많아 최근 일부만 읽었습니다 — 오래된 커밋은 연결되지 않았을 수 있습니다";

  /** GitLab 예외가 아닌 실패의 고정 문구 — 원인 메시지에 토큰이 섞여 있을 수 있어 싣지 않는다. */
  static final String UNEXPECTED_ERROR = "조회 중 오류가 발생했습니다";

  private static final String GITHUB_HOST = "github.com";
  private static final String OPENED = "OPENED";
  private static final String MERGED = "MERGED";
  private static final String CLOSED = "CLOSED";

  /** 상태 자동 변경 이력의 행위자 표시 이름 — 사람이 아니라 연동이 바꿨음을 이력에서 알아보게 한다(actor_id 는 null). */
  static final String AUTO_STATUS_ACTOR = "GitLab 연동";

  /** 동기화 대상 한 개 — 프로젝트 키(이슈 키 접두)·해석한 저장소·커서. */
  private record Target(
      long projectId,
      String key,
      GitLabRepoRef ref,
      String repositoryUrl,
      Instant lastSyncedAt,
      boolean repositoryChanged,
      boolean autoStatus) {

    /**
     * 이번이 이 저장소의 첫 조회인가 — 커서가 없거나(연결 직후·계속 실패) 저장소 주소가 바뀌었다(옛 연결을 모두 버리고 처음부터 읽는다). 이때는 이미 열려 있던 MR
     * 이 모두 「처음 본 MR」로 잡히므로 상태 자동 변경을 하지 않는다(WP-2343).
     */
    boolean firstSync() {
      return repositoryChanged || lastSyncedAt == null;
    }
  }

  /** 트랜잭션 밖에서 받아 온 GitLab 조회 결과 — warning 은 성공했지만 일부만 읽었을 때의 안내(없으면 null). */
  private record Fetched(
      List<GitLabMergeRequest> mergeRequests,
      GitLabPage<GitLabBranch> branches,
      List<GitLabCommit> commits,
      Instant cursor,
      String warning) {}

  private final DevLinkRepository repo;
  private final DevLinkTokenResolver tokenResolver;
  private final AgentRepoCredentialService credentialService;
  private final AgentRepoCredentialRepository credentialRepository;
  private final GitLabApiClient client;
  private final IssueHistoryRepository historyRepository;
  private final IssueRepository issueRepository;
  private final ProjectStatusRepository statusRepository;
  private final ObjectMapper objectMapper;
  private final TransactionTemplate tx;

  public DevLinkSyncService(
      DevLinkRepository repo,
      DevLinkTokenResolver tokenResolver,
      AgentRepoCredentialService credentialService,
      AgentRepoCredentialRepository credentialRepository,
      GitLabApiClient client,
      IssueHistoryRepository historyRepository,
      IssueRepository issueRepository,
      ProjectStatusRepository statusRepository,
      ObjectMapper objectMapper,
      PlatformTransactionManager txManager) {
    this.repo = repo;
    this.tokenResolver = tokenResolver;
    this.credentialService = credentialService;
    this.credentialRepository = credentialRepository;
    this.client = client;
    this.historyRepository = historyRepository;
    this.issueRepository = issueRepository;
    this.statusRepository = statusRepository;
    this.objectMapper = objectMapper;
    // @Primary TenantAwareTransactionManager — 트랜잭션 진입 때 RLS GUC(app.tenant_id)를 넣는다.
    this.tx = new TransactionTemplate(txManager);
  }

  /**
   * 프로젝트 하나를 동기화한다.
   *
   * @param projectId 프로젝트 id
   * @param now 조회 시작 시각 — 성공하면 커서(last_synced_at)가 이 값이 된다(MR 목록이 잘렸으면 마지막으로 처리한 MR 의 갱신 시각)
   * @return SYNCED(반영함)·SKIPPED(조회 대상 아님)·FAILED(토큰 없음·GitLab 실패 — last_error 에 사유)
   */
  public SyncOutcome syncProject(long projectId, Instant now) {
    Target target = tx.execute(s -> loadTarget(projectId, false));
    if (target == null) return SyncOutcome.SKIPPED;
    // 저장소 주소가 바뀌었으면 옛 커서는 새 저장소와 무관하다 — 커서가 없는 것처럼 처음(30일 창)부터 읽는다.
    Instant cursor = target.repositoryChanged() ? null : target.lastSyncedAt();
    Instant firstSince = now.minus(FIRST_WINDOW);
    // MR 은 갱신 시각 커서로 이어 읽는다.
    Instant mrSince = cursor == null ? firstSince : cursor.minus(CURSOR_OVERLAP);
    // 커밋은 커서와 별개로 최소 7일 룩백(COMMIT_LOOKBACK 주석) — 커서가 그보다 오래됐으면 커서까지, 단 30일보다 더 앞은 읽지 않는다.
    Instant commitSince = firstSince;
    if (cursor != null) {
      Instant lookback = now.minus(COMMIT_LOOKBACK);
      Instant fromCursor = cursor.minus(CURSOR_OVERLAP);
      Instant earliest = fromCursor.isBefore(lookback) ? fromCursor : lookback;
      commitSince = earliest.isBefore(firstSince) ? firstSince : earliest;
    }

    Optional<Token> token = tokenResolver.resolve(projectId, target.ref().host());
    if (token.isEmpty()) {
      return fail(
          projectId,
          now,
          "이 저장소 호스트(" + target.ref().host() + ")에 쓸 수 있는 GitLab 토큰이 프로젝트 멤버 AI 에게 없습니다");
    }

    // HTTP 조회 — 트랜잭션 밖. 원문 토큰은 이 블록 안에서만 쓴다.
    Fetched fetched;
    try {
      String secret = credentialService.tokenForSync(token.get().credentialId());
      fetched = fetch(target, secret, mrSince, commitSince, now);
    } catch (GitLabApiException e) {
      return fail(projectId, now, e.getMessage());
    } catch (RuntimeException e) {
      log.warn("GitLab 개발 연결 조회 오류: projectId={} type={}", projectId, e.getClass().getName());
      return fail(projectId, now, UNEXPECTED_ERROR);
    }

    // 반영 — 한 트랜잭션. 실패하면 연결·커서가 함께 롤백되고 오류만 따로 남긴다.
    try {
      tx.executeWithoutResult(
          s -> {
            // 같은 프로젝트의 동시 반영을 직렬화한다 — MR 전이 이력 중복 방지(lockProject 주석).
            repo.lockProject(projectId);
            // 저장소 주소가 바뀌었으면 옛 저장소의 연결(BRANCH·COMMIT·MR)을 모두 버린다 — 이력(MR_*)은 그대로 둔다.
            if (target.repositoryChanged()) repo.deleteAllLinks(projectId);
            apply(target, fetched, now);
            // 성공이면 오류는 비우되, 일부만 읽었으면(커밋 잘림) 경고를 남긴다 — 다음 완전한 회차가 지운다.
            repo.upsertSync(
                projectId, fetched.cursor(), now, fetched.warning(), target.repositoryUrl());
          });
    } catch (RuntimeException e) {
      log.warn("GitLab 개발 연결 반영 오류: projectId={} type={}", projectId, e.getClass().getName());
      return fail(projectId, now, UNEXPECTED_ERROR);
    }
    return SyncOutcome.SYNCED;
  }

  /** 조회 대상 프로젝트 id(오름차순) — 저장소 주소가 있고, 그 호스트가 GitLab 으로 판별되며, 동기화가 꺼져 있지 않은(행 없음 = 켬) 프로젝트. */
  public List<Long> eligibleProjectIds() {
    return tx.execute(
        s -> {
          Map<String, Boolean> hostCache = new HashMap<>();
          List<Long> out = new ArrayList<>();
          for (DevLinkRepository.Candidate c : repo.findCandidates()) {
            if (!c.enabled()) continue;
            boolean gitlab =
                GitLabRepoRef.parse(c.repositoryUrl())
                    .map(ref -> hostCache.computeIfAbsent(ref.host(), this::isGitLabHost))
                    .orElse(false);
            if (gitlab) out.add(c.id());
          }
          return out;
        });
  }

  /** 그 프로젝트가 조회 대상인가 — {@link #eligibleProjectIds} 와 같은 판정(개발 정보 API 가 재사용한다). */
  public boolean isConnected(long projectId) {
    return Boolean.TRUE.equals(tx.execute(s -> loadTarget(projectId, true) != null));
  }

  /**
   * 그 프로젝트의 저장소 주소가 GitLab 으로 읽히는가(WP-2343) — {@link #isConnected} 와 같은 판정에서 「동기화 켬」 검사만 뺀 것. 자동
   * 연결을 꺼 둔 프로젝트도 설정 영역이 보여야 다시 켤 수 있어서, 설정 API 의 connected 는 이쪽을 쓴다.
   */
  public boolean isGitLabRepository(long projectId) {
    return Boolean.TRUE.equals(
        tx.execute(
            s -> {
              var project = repo.findProject(projectId).orElse(null);
              if (project == null || project.repositoryUrl() == null) return false;
              GitLabRepoRef ref = GitLabRepoRef.parse(project.repositoryUrl()).orElse(null);
              return ref != null && isGitLabHost(ref.host());
            }));
  }

  /**
   * 대상·커서를 읽는다(트랜잭션 안). 저장소 주소가 없거나 읽을 수 없거나, 동기화가 꺼졌거나, github.com 이면 null.
   *
   * @param requireGitLabHost true 면 GitLab 호스트 판별({@link #isGitLabHost})까지 통과해야 대상이다(조회 대상 판정). 동기화
   *     자체는 false 로 부른다. 다만 스케줄러는 {@link #eligibleProjectIds} 로 먼저 걸러 — 토큰이 없는 비-gitlab 호스트(판별 불가)는
   *     아예 오지 않으므로 그 경우의 「토큰 없음」 오류는 스케줄러로는 남지 않는다. 이 오류가 남는 경우는 호스트명에 gitlab 이 든 저장소에 토큰만 없을 때, 대상
   *     판정 뒤 토큰이 폐기됐을 때, 그리고 직접 호출(테스트 등)이다.
   */
  private Target loadTarget(long projectId, boolean requireGitLabHost) {
    var project = repo.findProject(projectId).orElse(null);
    if (project == null || project.repositoryUrl() == null) return null;
    GitLabRepoRef ref = GitLabRepoRef.parse(project.repositoryUrl()).orElse(null);
    if (ref == null || GITHUB_HOST.equals(ref.host())) return null;
    SyncState sync = repo.findSync(projectId).orElse(null);
    if (sync != null && !sync.enabled()) return null;
    if (requireGitLabHost && !isGitLabHost(ref.host())) return null;
    String url = project.repositoryUrl().trim();
    // 저장된 주소가 있고(null 이면 이전 버전 행 — 초기화 없이 현재 값만 채운다) 지금과 다르면 저장소가 바뀐 것.
    boolean changed =
        sync != null
            && sync.syncedRepositoryUrl() != null
            && !sync.syncedRepositoryUrl().equals(url);
    return new Target(
        projectId,
        project.key(),
        ref,
        url,
        sync == null ? null : sync.lastSyncedAt(),
        changed,
        sync != null && sync.autoStatus());
  }

  /**
   * 호스트가 GitLab 인가 — github.com 은 아니고, 그 호스트에 kind=GITLAB 활성 토큰이 테넌트에 있거나 호스트명에 {@code gitlab} 이 들어
   * 있으면 GitLab 으로 본다(self-hosted GitLab 은 이름만으로 알 수 없어 토큰 종류로 판별한다).
   */
  private boolean isGitLabHost(String host) {
    if (GITHUB_HOST.equals(host)) return false;
    if (host.contains("gitlab")) return true;
    return !credentialRepository
        .findActiveByKindAndHost(AgentRepoCredentialService.KIND_GITLAB, host)
        .isEmpty();
  }

  /** 실패를 남긴다 — 커서·연결은 그대로, last_attempt_at·last_error 만. */
  private SyncOutcome fail(long projectId, Instant now, String message) {
    log.warn("GitLab 개발 연결 동기화 실패: projectId={} — {}", projectId, message);
    tx.executeWithoutResult(s -> repo.upsertSync(projectId, null, now, message, null));
    return SyncOutcome.FAILED;
  }

  /**
   * GitLab 조회(트랜잭션 밖). MR 은 이슈 키가 든 것 중 최근 갱신된 {@value #MAX_MR_DETAILS}건까지 단건으로 다시 받아 파이프라인 상태를
   * 채운다(목록 응답에는 없다). 나머지는 목록 값 그대로(파이프라인 null — 저장된 값을 지킨다).
   */
  private Fetched fetch(
      Target target, String token, Instant mrSince, Instant commitSince, Instant now) {
    GitLabRepoRef ref = target.ref();
    GitLabPage<GitLabMergeRequest> mrPage = client.mergeRequests(ref, token, mrSince);
    List<GitLabMergeRequest> mrs = new ArrayList<>(mrPage.items());
    // 목록이 잘렸으면(쪽 상한) 커서를 now 로 옮기면 못 받은 MR 이 영영 빠진다 — 마지막으로 받은 MR 의 갱신 시각까지만 옮겨(오름차순
    // 정렬이라) 다음 회차가 거기서 이어 받게 한다. 시각을 모르면 옮기지 않고 now 로 둔다.
    Instant cursor = now;
    if (mrPage.truncated() && !mrs.isEmpty() && mrs.get(mrs.size() - 1).updatedAt() != null) {
      cursor = truncatedCursor(mrs.get(mrs.size() - 1).updatedAt(), mrSince, now);
    }
    // 목록은 갱신 오름차순 — 뒤(최근)에서부터 단건 조회 예산을 쓴다.
    int budget = MAX_MR_DETAILS;
    for (int i = mrs.size() - 1; i >= 0 && budget > 0; i--) {
      GitLabMergeRequest mr = mrs.get(i);
      if (IssueKeyMatcher.numbersIn(target.key(), mr.title(), mr.sourceBranch()).isEmpty())
        continue;
      mrs.set(i, client.mergeRequest(ref, token, mr.iid()));
      budget--;
    }
    GitLabPage<GitLabBranch> branches = branchesWithKey(ref, token, target.key());
    GitLabPage<GitLabCommit> commitPage = client.commits(ref, token, commitSince);
    String warning = null;
    if (commitPage.truncated()) {
      log.warn("GitLab 커밋 목록이 쪽 상한에서 잘림: projectId={}", target.projectId());
      warning = COMMITS_TRUNCATED_WARNING;
    }
    return new Fetched(mrs, branches, commitPage.items(), cursor, warning);
  }

  /**
   * 이름에 프로젝트 키가 든 브랜치만 받는다 — 전체를 이름순 상한까지만 읽다 뒤쪽 브랜치를 놓치지 않게 GitLab {@code search} 로 좁힌다. GitLab
   * search 가 대소문자를 무시하는지 문서가 밝히지 않는다. 그래서 첫 결과에 키가 입력 그대로의 대소문자로는 들어 있지 않은 이름이 있으면(= 서버가 대소문자를 무시함)
   * 그것으로 끝내고, 아니면 소문자 키(브랜치는 {@code feat/wp-12} 처럼 소문자가 흔하다)로 한 번 더 조회해 이름으로 합친다 — 좁힌 결과가 빠뜨린 브랜치를
   * 「사라졌다」고 지우지 않게.
   */
  private GitLabPage<GitLabBranch> branchesWithKey(GitLabRepoRef ref, String token, String key) {
    GitLabPage<GitLabBranch> first = client.branches(ref, token, key);
    String lower = key.toLowerCase(Locale.ROOT);
    if (lower.equals(key) || first.items().stream().anyMatch(b -> !b.name().contains(key))) {
      return first;
    }
    GitLabPage<GitLabBranch> second = client.branches(ref, token, lower);
    Map<String, GitLabBranch> byName = new LinkedHashMap<>();
    first.items().forEach(b -> byName.putIfAbsent(b.name(), b));
    second.items().forEach(b -> byName.putIfAbsent(b.name(), b));
    return new GitLabPage<>(
        new ArrayList<>(byName.values()), first.truncated() || second.truncated());
  }

  /**
   * MR 목록이 잘렸을 때 옮길 커서. 기본은 마지막으로 받은 MR 의 갱신 시각 {@code last} 지만, 다음 회차는 겹침({@link
   * #CURSOR_OVERLAP})만큼 앞에서 읽으므로 {@code last - 겹침} 이 이번 조회 시작({@code mrSince}) 이하이면 — 한 분 안에 쪽
   * 상한(1000건) 넘게 갱신돼 받은 MR 이 모두 겹침 구간 안일 때 — 다음 회차가 같은 구간을 되풀이해 영영 나아가지 못한다. 그럴 때는 겹침을 더해 다음 조회 시작이
   * {@code last} 가 되게 한다(경계 시각과 정확히 같은 갱신 시각의 MR 이 쪽 상한을 넘겨 있을 때만 놓칠 수 있다). 결과는 {@code now} 를 넘지
   * 않는다.
   */
  static Instant truncatedCursor(Instant last, Instant mrSince, Instant now) {
    Instant cursor = last;
    if (!last.minus(CURSOR_OVERLAP).isAfter(mrSince)) cursor = last.plus(CURSOR_OVERLAP);
    return cursor.isAfter(now) ? now : cursor;
  }

  /** 조회 결과를 반영한다(트랜잭션 안) — 존재하는 이슈 번호만 이슈마다 행으로, MR 은 상태 전이 이력도 남긴다. */
  private void apply(Target target, Fetched fetched, Instant now) {
    String key = target.key();
    long projectId = target.projectId();
    Map<Object, Set<Integer>> numbers = new LinkedHashMap<>();
    for (GitLabMergeRequest mr : fetched.mergeRequests()) {
      numbers.put(mr, IssueKeyMatcher.numbersIn(key, mr.title(), mr.sourceBranch()));
    }
    for (GitLabCommit c : fetched.commits()) {
      numbers.put(c, IssueKeyMatcher.numbersIn(key, c.message() != null ? c.message() : c.title()));
    }
    for (GitLabBranch b : fetched.branches().items()) {
      numbers.put(b, IssueKeyMatcher.numbersIn(key, b.name()));
    }
    Set<Integer> all = new TreeSet<>();
    numbers.values().forEach(all::addAll);
    Map<Integer, Long> issueIds = repo.issueIdsByNumber(projectId, all);

    Set<String> keepBranches = new HashSet<>();
    numbers.forEach(
        (item, nums) -> {
          if (item instanceof GitLabBranch b && !nums.isEmpty()) keepBranches.add(b.name());
          for (Integer n : nums) {
            Long issueId = issueIds.get(n);
            if (issueId == null) continue; // 없는 이슈 번호는 무시
            switch (item) {
              case GitLabMergeRequest mr ->
                  applyMr(projectId, issueId, mr, now, target.autoStatus() && !target.firstSync());
              case GitLabCommit c ->
                  repo.upsertLink(
                      projectId,
                      new Link(
                          issueId,
                          DevLinkRepository.COMMIT,
                          c.sha(),
                          c.title(),
                          c.authorName(),
                          c.webUrl(),
                          null,
                          null,
                          null,
                          null,
                          c.committedAt()));
              case GitLabBranch b ->
                  repo.upsertLink(
                      projectId,
                      new Link(
                          issueId,
                          DevLinkRepository.BRANCH,
                          b.name(),
                          null,
                          null,
                          b.webUrl(),
                          null,
                          null,
                          null,
                          null,
                          b.committedAt()));
              default -> throw new IllegalStateException("알 수 없는 항목");
            }
          }
        });
    // 받은 MR 마다 지금 맞은 이슈 밖의 같은 iid 행을 지운다 — 제목·소스 브랜치에서 이슈 키가 빠지거나 다른 이슈로 바뀐 MR 이 옛 이슈에 남지 않게.
    // (이력(MR_*)은 그대로 둔다. 브랜치처럼 목록 전체가 아니라 받은 MR 만 보므로 잘린 목록에서도 안전하다.)
    // 저장된 행은 한 번에 읽고, 어긋난 것만 지운다(MR 마다 DELETE 를 날리지 않는다 — 첫 회차는 MR 이 1000건까지 올 수 있다).
    Map<Long, Set<Long>> stored =
        repo.findMrIssueIds(
            projectId, fetched.mergeRequests().stream().map(GitLabMergeRequest::iid).toList());
    for (GitLabMergeRequest mr : fetched.mergeRequests()) {
      Set<Long> storedIssues = stored.get(mr.iid());
      if (storedIssues == null) continue;
      Set<Long> matched = existingIssueIds(numbers.getOrDefault(mr, Set.of()), issueIds);
      for (Long issueId : storedIssues) {
        if (!matched.contains(issueId)) repo.deleteMrLink(issueId, mr.iid());
      }
    }
    // 잘린 목록에는 없는 브랜치가 실제로는 남아 있을 수 있다 — 완전한 목록일 때만 사라진 브랜치 행을 지운다.
    if (!fetched.branches().truncated()) repo.deleteBranchesNotIn(projectId, keepBranches);
  }

  /** 이슈 번호들 중 존재하는 이슈의 id 만(없는 번호는 무시) — 연결 저장과 같은 규칙으로 옛 행 정리 대상을 가린다. */
  private static Set<Long> existingIssueIds(Set<Integer> nums, Map<Integer, Long> issueIds) {
    Set<Long> out = new HashSet<>();
    for (Integer n : nums) {
      Long issueId = issueIds.get(n);
      if (issueId != null) out.add(issueId);
    }
    return out;
  }

  /**
   * MR 한 건을 그 이슈에 저장하고, 이전 상태와 다르면 전이 이력을 남기며, 「열림」으로 바뀌었고 자동 변경이 켜져 있으면 할 일 이슈를 진행 중으로
   * 옮긴다(WP-2343).
   *
   * <p>호출자는 첫 조회(연결 직후·저장소 주소 변경 뒤 — {@link Target#firstSync})에는 {@code autoStatus} 를 false 로 넘긴다 —
   * 그때는 이미 열려 있던 MR 이 모두 「처음 본 MR」이라 걸린 할 일 이슈가 한꺼번에 진행 중으로 바뀌기 때문이다. 연결만 저장하고, 다음 회차부터 새로 열린 MR 로
   * 시작한다.
   *
   * <p>자동 변경은 멱등 가드(같은 상태면 반환) 뒤에서만 부른다 — 그래서 상태가 바뀐 회차에만, 즉 「이 이슈에서 처음 본 MR 이 열림」이거나 「닫힘·머지 →
   * 열림(다시 열림)」일 때만 한 번 일어난다. 사람이 진행 중→할 일로 되돌린 뒤 같은 MR 을 다시 조회해도 상태가 그대로라 다시 옮기지 않는다.
   */
  private void applyMr(
      long projectId, long issueId, GitLabMergeRequest mr, Instant now, boolean autoStatus) {
    String state = stateOf(mr.state());
    String prev = repo.findMr(issueId, mr.iid()).orElse(null);
    repo.upsertLink(
        projectId,
        new Link(
            issueId,
            DevLinkRepository.MR,
            String.valueOf(mr.iid()),
            mr.title(),
            mr.authorName(),
            mr.webUrl(),
            state,
            mr.sourceBranch(),
            mr.targetBranch(),
            mr.pipelineStatus(),
            mr.updatedAt()));
    if (state.equals(prev)) return; // 같은 상태 — 기록 없음(멱등)
    recordTransition(issueId, mr, state, prev, now);
    if (autoStatus && OPENED.equals(state)) startIssue(projectId, issueId, now);
  }

  /** MR 상태 전이 이력을 남긴다 — 처음 본 MR 은 열림을 먼저 남기고, 이미 머지·닫힘이면 그 전이도 잇는다. */
  private void recordTransition(
      long issueId, GitLabMergeRequest mr, String state, String prev, Instant now) {
    String summary = summary(mr);
    if (prev == null) {
      // 이 이슈에서 처음 본 MR — 열림을 먼저 남기고, 이미 머지·닫힘이면 그 전이도 잇는다.
      history(
          issueId,
          IssueHistoryEventType.MR_OPENED,
          summary,
          first(mr.createdAt(), mr.updatedAt(), now));
      if (OPENED.equals(state)) return;
    }
    switch (state) {
      case MERGED ->
          history(
              issueId,
              IssueHistoryEventType.MR_MERGED,
              summary,
              first(mr.mergedAt(), mr.updatedAt(), now));
      case CLOSED ->
          history(
              issueId,
              IssueHistoryEventType.MR_CLOSED,
              summary,
              first(mr.closedAt(), mr.updatedAt(), now));
      default ->
          history(
              issueId,
              IssueHistoryEventType.MR_OPENED,
              summary,
              first(mr.updatedAt(), now)); // 다시 열림
    }
  }

  /**
   * 할 일 이슈를 진행 중으로 옮기고 행위자 「GitLab 연동」의 STATUS_CHANGED 이력을 남긴다(WP-2343). 이슈가 이미 할 일이 아니면 아무것도 하지
   * 않는다. UPDATE 가 {@code status='TODO'} 조건부라 읽은 뒤 사람이 먼저 바꾼 이슈를 덮어쓰지 않고, 그때는 이력도 남기지 않는다. 프로젝트에 진행
   * 중 범주 상태가 없으면 경고만 남기고 건너뛴다 — 연결 저장·동기화 전체를 실패시키지 않는다. 이력의 값은 프로젝트 상태 이름이다.
   *
   * <p>이슈 변경 알림(IssueChangeNotifier)은 내지 않는다 — 부르려면 devlink 가 프로젝트 행·알림 클래스까지 새로 import 해야 해서 모듈
   * 경계를 넓히게 된다.
   */
  private void startIssue(long projectId, long issueId, Instant now) {
    var issue = issueRepository.findById(issueId).orElse(null);
    if (issue == null || !IssueStatuses.TODO.equals(issue.status())) return;
    var inProgress =
        statusRepository.findDefault(projectId, IssueStatuses.IN_PROGRESS).orElse(null);
    if (inProgress == null) {
      log.warn("상태 자동 변경 건너뜀 — 진행 중 범주 상태가 없음: projectId={}", projectId);
      return;
    }
    if (!issueRepository.startIfTodo(issueId, inProgress.id())) return; // 그 사이 사람이 바꿈
    historyRepository.insert(
        issueId,
        null,
        AUTO_STATUS_ACTOR,
        IssueHistoryEventType.STATUS_CHANGED.name(),
        issue.statusName(),
        inProgress.name(),
        OffsetDateTime.ofInstant(now, ZoneOffset.UTC));
  }

  /**
   * GitLab MR 상태 → 저장 상태. locked 는 머지 진행 중인 일시 상태라 열림으로 본다(닫힘으로 기록하면 곧 merged 가 될 MR 에 거짓 MR_CLOSED
   * 가 남는다). 모르는 값도 열림으로 둔다.
   */
  private static String stateOf(String gitlabState) {
    if (gitlabState == null) return OPENED;
    return switch (gitlabState) {
      case "merged" -> MERGED;
      case "closed" -> CLOSED;
      default -> OPENED;
    };
  }

  /** 시스템 이력(actor 없음) 한 건 — 시각은 GitLab 이 준 전이 시각. */
  private void history(long issueId, IssueHistoryEventType eventType, String toValue, Instant at) {
    historyRepository.insert(
        issueId,
        null,
        eventType.name(),
        null,
        toValue,
        OffsetDateTime.ofInstant(at, ZoneOffset.UTC));
  }

  /** 이력 값 — MR 요약 JSON {@code {"iid","title","url","source","target"}}. */
  private String summary(GitLabMergeRequest mr) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("iid", mr.iid());
    m.put("title", mr.title());
    m.put("url", mr.webUrl());
    m.put("source", mr.sourceBranch());
    m.put("target", mr.targetBranch());
    return objectMapper.writeValueAsString(m);
  }

  /** 앞에서부터 처음으로 null 이 아닌 시각. */
  private static Instant first(Instant... candidates) {
    for (Instant i : candidates) if (i != null) return i;
    return null;
  }
}
