package com.workplace.drive.service;

import static com.workplace.global.realtime.ResourceChangedEvent.OP_CREATED;

import com.workplace.drive.api.AttachmentSourceProvider;
import com.workplace.drive.api.DriveLinkSourceResolver;
import com.workplace.drive.dto.BacklinkResponse;
import com.workplace.drive.dto.DriveFileResponse;
import com.workplace.drive.dto.DriveLinkResponse;
import com.workplace.drive.dto.VirtualAttachmentPage;
import com.workplace.drive.dto.VirtualAttachmentResponse;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.outbound.DriveChangeNotifier;
import com.workplace.drive.repository.DriveFileRefRepository;
import com.workplace.drive.repository.DriveFileRefRepository.LinkedFile;
import com.workplace.drive.repository.DriveFileRefRepository.RefRow;
import com.workplace.drive.repository.DriveFileRepository;
import com.workplace.drive.repository.DriveFileRepository.LinkMeta;
import com.workplace.drive.repository.DriveFileVersionRepository;
import com.workplace.drive.repository.DriveFolderRepository;
import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.file.service.FileUploadService;
import com.workplace.global.util.SafeFileNames;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 드라이브 교차링크 오케스트레이션. 컨텍스트(이슈/채널) 멤버십은 호출 도메인이 검사하고, 여기서는 파일 측 권한(≥VIEWER)·ref 영속·콘텐츠 서빙만 책임진다. Task
 * 10: backlinks, virtualAttachments, importAttachment 추가.
 */
@Service
@Transactional
public class DriveLinkService {

  private final DriveFileRefRepository refRepo;
  private final DriveFileRepository fileRepo;

  /** 가져온 파일의 v1 버전 행 적재(WP-3459). */
  private final DriveFileVersionRepository versionRepo;

  private final DriveFolderRepository folderRepo;
  private final DriveSpaceRepository spaceRepo;
  private final DrivePermissions perms;
  private final FileUploadService fileUpload;

  /** 드라이브 변경 resource.changed 발행(WP-63). */
  private final DriveChangeNotifier notifier;

  /** sourceType → resolver 인덱스 (백링크 해석용). */
  private final Map<String, DriveLinkSourceResolver> resolvers;

  /** sourceType → provider 인덱스 (가상 첨부·import 인가용). */
  private final Map<String, AttachmentSourceProvider> providers;

  public DriveLinkService(
      DriveFileRefRepository refRepo,
      DriveFileRepository fileRepo,
      DriveFileVersionRepository versionRepo,
      DriveFolderRepository folderRepo,
      DriveSpaceRepository spaceRepo,
      DrivePermissions perms,
      FileUploadService fileUpload,
      DriveChangeNotifier notifier,
      List<DriveLinkSourceResolver> resolverList,
      List<AttachmentSourceProvider> providerList) {
    this.refRepo = refRepo;
    this.fileRepo = fileRepo;
    this.versionRepo = versionRepo;
    this.folderRepo = folderRepo;
    this.spaceRepo = spaceRepo;
    this.perms = perms;
    this.fileUpload = fileUpload;
    this.notifier = notifier;
    this.resolvers =
        resolverList.stream()
            .collect(Collectors.toMap(DriveLinkSourceResolver::sourceType, Function.identity()));
    this.providers =
        providerList.stream()
            .collect(Collectors.toMap(AttachmentSourceProvider::sourceType, Function.identity()));
  }

  /**
   * 여러 파일을 {@link #createLink} 로 걸기 전에 한 번 불러 파일 행을 id 오름차순으로 먼저 잠근다(WP-3316) — 요청한 순서대로 하나씩 잠그면 일괄
   * 이동과 순서가 엇갈려 교착한다. 없는 파일은 여기서 거절하지 않는다(createLink 가 기존 순서대로 404). 호출자의 트랜잭션 안에서 불러야 잠금이 유지된다.
   */
  public void lockFilesForLink(Collection<Long> driveFileIds) {
    fileRepo.lockShareRows(driveFileIds);
  }

  /**
   * 링크 생성: 요청자가 파일에 ≥VIEWER 여야 함. 중복은 무시(멱등). 휴지통 파일은 드라이브 화면에서처럼 없는 파일로 본다(404, WP-685).
   *
   * <p>볼 수 없는 파일(비멤버 — 「공간 없음」)도 없는 파일과 같은 {@link DriveFileNotFoundException} 으로 돌려준다 — 문구가 달라
   * 메시지·이슈의 driveFileIds 로 파일 id 존재 여부를 알아낼 수 있었다(WP-1421, {@link
   * DrivePermissions#requireFileViewer}).
   *
   * <p>권한을 보기 전에 파일 행을 공유 잠금한다(WP-3316) — 공간을 넘는 이동과 겹치면 이동이 끝난 뒤의 공간으로 판정하거나, 이동이 이 연결까지 보고 원래 공간을
   * 적는다. 잠그지 않으면 원래 공간이 비어 「옮긴 적 없음」으로 보이는 연결이 남는다.
   */
  public void createLink(long callerId, long driveFileId, String sourceType, long sourceId) {
    var row =
        fileRepo
            .lockShareRow(driveFileId)
            .orElseThrow(() -> new DriveFileNotFoundException(driveFileId));
    perms.requireFileViewer(row.spaceId(), callerId, driveFileId);
    if (!refRepo.insertIgnore(driveFileId, sourceType, sourceId, callerId)) {
      // 이미 있는 연결 — 건 뒤에 파일이 옮겨진 것이면 지금 공간에서 다시 건 것으로 바꿔 잠금을 푼다(WP-3317).
      refRepo.relinkIfMoved(driveFileId, sourceType, sourceId, row.spaceId(), callerId);
    }
  }

  /** 링크 제거: 생성자 본인이거나 컨텍스트 관리권(callerCanManageContext)일 때만. */
  public void removeLink(
      long callerId,
      long driveFileId,
      String sourceType,
      long sourceId,
      boolean callerCanManageContext) {
    var creator = refRepo.findCreatedBy(driveFileId, sourceType, sourceId);
    if (creator.isEmpty()) {
      return; // 이미 없음 — 멱등
    }
    ensureRemovable(callerId, creator.get(), callerCanManageContext);
    refRepo.delete(driveFileId, sourceType, sourceId);
  }

  /**
   * 연결 id 로 링크 제거 — 잠긴 링크는 파일 id 를 알 수 없다(WP-3317). 이 소스의 연결이 아니면 아무것도 하지 않는다. 권한은 {@link
   * #removeLink} 와 같다.
   */
  public void removeLinkById(
      long callerId,
      long linkId,
      String sourceType,
      long sourceId,
      boolean callerCanManageContext) {
    var ref = refRepo.findById(linkId, sourceType, sourceId);
    if (ref.isEmpty()) {
      return; // 이미 없음 — 멱등
    }
    ensureRemovable(callerId, ref.get().createdBy(), callerCanManageContext);
    refRepo.delete(ref.get().driveFileId(), sourceType, sourceId);
  }

  /** 링크를 지울 수 있는 사람(만든 사람 또는 컨텍스트 관리자)이 아니면 403. */
  private static void ensureRemovable(
      long callerId, long creatorId, boolean callerCanManageContext) {
    if (creatorId != callerId && !callerCanManageContext) {
      throw new DriveForbiddenException("링크를 제거할 권한이 없습니다");
    }
  }

  /**
   * 소스(이슈/메시지)에 드라이브 링크가 하나라도 있는가(WP-1679). 휴지통 파일 링크도 남은 링크로 센다 — {@link #listLinks} 가 TRASHED 로
   * 함께 내주는 것과 같다(드라이브 파일이 영구 삭제되면 ref 가 CASCADE 로 지워진다).
   */
  @Transactional(readOnly = true)
  public boolean hasLinks(String sourceType, long sourceId) {
    return refRepo.existsForSource(sourceType, sourceId);
  }

  /** 소스(이슈/메시지)에 걸린 링크 목록 + 가용성(ACTIVE|TRASHED). 호출자가 볼 수 없게 옮겨진 링크는 잠긴 모양이다. */
  @Transactional(readOnly = true)
  public List<DriveLinkResponse> listLinks(long callerId, String sourceType, long sourceId) {
    var links = refRepo.findBySource(sourceType, sourceId);
    return toResponses(links, viewableMovedSpaces(callerId, links));
  }

  /**
   * 여러 소스에 연결된 드라이브 링크를 배치 조회(N+1 방지). sourceId → DriveLinkResponse 목록 맵 반환. 연결과 파일 메타는 한 쿼리로, 옮겨진
   * 링크의 공간 역할도 한 번에 읽는다.
   */
  @Transactional(readOnly = true)
  public Map<Long, List<DriveLinkResponse>> listLinksBatch(
      long callerId, String sourceType, List<Long> sourceIds) {
    if (sourceIds.isEmpty()) return Map.of();
    var linksBySource = refRepo.findBySourceIds(sourceType, sourceIds);
    var all = linksBySource.values().stream().flatMap(List::stream).toList();
    var viewable = viewableMovedSpaces(callerId, all);
    Map<Long, List<DriveLinkResponse>> result = new HashMap<>();
    linksBySource.forEach((sid, links) -> result.put(sid, toResponses(links, viewable)));
    return result;
  }

  /**
   * 실시간 방송에 싣는 링크 목록 — 받는 사람이 여럿이라 호출자 권한으로 가를 수 없어, 옮겨진 링크는 모두 잠근다(WP-3317). 받는 쪽은 목록을 다시 읽으면 자기
   * 권한대로 본다.
   */
  @Transactional(readOnly = true)
  public List<DriveLinkResponse> listLinksForBroadcast(String sourceType, long sourceId) {
    return toResponses(refRepo.findBySource(sourceType, sourceId), Set.of());
  }

  /**
   * 방송에 실을 링크 — 저장 응답(current)은 작성자 권한으로 채운 것이라 {@link #listLinksForBroadcast} 모양으로 바꾼다. 링크가 없으면
   * 조회하지 않는다.
   */
  @Transactional(readOnly = true)
  public List<DriveLinkResponse> maskForBroadcast(
      String sourceType, long sourceId, List<DriveLinkResponse> current) {
    if (current == null || current.isEmpty()) return current;
    return listLinksForBroadcast(sourceType, sourceId);
  }

  /** 잠긴 링크인가 — 옮겨졌고 지금 공간이 viewable 에 없다. 목록과 열기가 같은 판정을 쓴다. */
  private static boolean isLocked(LinkedFile link, Set<Long> viewable) {
    return movedSinceLinked(link) && !viewable.contains(link.meta().spaceId());
  }

  /** 건 뒤에 파일이 다른 공간으로 옮겨졌는가 — 원래 공간으로 돌아오면 다시 거짓이다. */
  private static boolean movedSinceLinked(LinkedFile link) {
    Long linked = link.ref().linkedSpaceId();
    return linked != null && linked != link.meta().spaceId();
  }

  /** 옮겨진 링크들의 지금 공간 중 호출자가 볼 수 있는 것 — 옮겨진 링크가 없으면 조회하지 않는다. */
  private Set<Long> viewableMovedSpaces(long callerId, List<LinkedFile> links) {
    Set<Long> spaceIds = new HashSet<>();
    for (var link : links) {
      if (movedSinceLinked(link)) spaceIds.add(link.meta().spaceId());
    }
    return spaceIds.isEmpty() ? Set.of() : perms.viewableSpaceIds(callerId, spaceIds);
  }

  /** 링크 순서를 유지해 응답으로 바꾼다. 옮겨졌고 지금 공간이 viewable 에 없으면 잠근다 — 휴지통 여부보다 먼저 판정해 이름이 새지 않게 한다. */
  private static List<DriveLinkResponse> toResponses(List<LinkedFile> links, Set<Long> viewable) {
    List<DriveLinkResponse> out = new ArrayList<>();
    for (var link : links) {
      RefRow ref = link.ref();
      var m = link.meta();
      var createdAt = ref.createdAt().toInstant();
      if (isLocked(link, viewable)) {
        out.add(DriveLinkResponse.locked(ref.id(), ref.createdBy(), createdAt));
        continue;
      }
      out.add(
          new DriveLinkResponse(
              ref.id(),
              false,
              m.driveFileId(),
              m.fileId(),
              m.name(),
              m.mimeType(),
              m.sizeBytes(),
              m.hasThumbnail(),
              m.spaceId(),
              m.spaceName(),
              m.trashed() ? "TRASHED" : "ACTIVE",
              ref.createdBy(),
              createdAt));
    }
    return out;
  }

  /**
   * 링크된 파일 바이트. ref 존재(=이 소스에 실제 링크됨)를 검증해 임의 파일 접근 차단. 휴지통 파일은 링크가 남아 있어도 내려주지 않는다 — 드라이브 화면·공유
   * 링크와 같은 404(WP-685). 복원하면 다시 내려받을 수 있다. 호출자에게 잠긴 링크도 같은 404 다(WP-3317).
   */
  @Transactional(readOnly = true)
  public FileUploadService.FileContentResult getLinkContent(
      long callerId, String sourceType, long sourceId, long driveFileId)
      throws java.io.IOException {
    var meta = openableLink(callerId, sourceType, sourceId, driveFileId);
    // 이름을 바꾼 파일도 바뀐 이름으로 내려받게 드라이브 이름을 쓴다(WP-335).
    return fileUpload.getFileContentTrusted(meta.fileId()).withName(meta.name());
  }

  /**
   * 링크된 파일의 현재 core file id(WP-1262 보안 점검 키). {@link #getLinkContent} 와 같은 가드 — 이 소스에 링크되지 않았거나 휴지통
   * 파일이거나 잠겼으면 404. 바이트를 읽지 않는다.
   */
  @Transactional(readOnly = true)
  public long resolveLinkFileId(long callerId, String sourceType, long sourceId, long driveFileId) {
    return openableLink(callerId, sourceType, sourceId, driveFileId).fileId();
  }

  /** 호출자가 열 수 있는 링크의 파일 메타. 연결 없음·휴지통·잠김은 모두 같은 {@link DriveFileNotFoundException}. */
  private LinkMeta openableLink(long callerId, String sourceType, long sourceId, long driveFileId) {
    var link =
        refRepo
            .findLink(driveFileId, sourceType, sourceId)
            .filter(l -> !l.meta().trashed())
            .orElseThrow(() -> new DriveFileNotFoundException(driveFileId));
    if (isLocked(link, viewableMovedSpaces(callerId, List.of(link)))) {
      throw new DriveFileNotFoundException(driveFileId);
    }
    return link.meta();
  }

  /** 소스 삭제 시 모든 ref 정리. */
  public void purgeSource(String sourceType, long sourceId) {
    refRepo.deleteAllForSource(sourceType, sourceId);
  }

  /** 여러 소스 삭제 시 ref 배치 정리 (N+1 방지). 빈 리스트 입력 시 no-op. */
  public void purgeSources(String sourceType, List<Long> sourceIds) {
    refRepo.deleteAllForSources(sourceType, sourceIds);
  }

  /** 백링크 조회: 파일에 연결된 소스(이슈/메시지)를 해석하여 접근 가능한 것만 반환. VIEWER+ (비멤버는 없는 파일과 같은 404, WP-1422). */
  @Transactional(readOnly = true)
  public List<BacklinkResponse> backlinks(long callerId, long driveFileId) {
    var meta =
        fileRepo
            .findLinkMeta(driveFileId)
            .orElseThrow(() -> new DriveFileNotFoundException(driveFileId));
    perms.requireFileViewer(meta.spaceId(), callerId, driveFileId);

    // sourceType 별로 묶어 resolver 에 배치 조회
    Map<String, List<Long>> byType = new HashMap<>();
    for (var ref : refRepo.findByFile(driveFileId)) {
      byType.computeIfAbsent(ref.sourceType(), k -> new ArrayList<>()).add(ref.sourceId());
    }
    List<BacklinkResponse> out = new ArrayList<>();
    for (var entry : byType.entrySet()) {
      DriveLinkSourceResolver resolver = resolvers.get(entry.getKey());
      if (resolver == null) continue;
      var resolved = resolver.resolve(callerId, entry.getValue());
      for (var e : resolved.entrySet()) {
        if (!e.getValue().accessible()) continue; // 접근 불가 소스 숨김
        out.add(
            new BacklinkResponse(
                entry.getKey(), e.getKey(), e.getValue().label(), e.getValue().deepLink()));
      }
    }
    return out;
  }

  /**
   * 가상 첨부 뷰: caller 가 접근 가능한 이슈(본문 이미지 포함)·이슈챗·메시지·노트의 첨부와 caller 의 메일 첨부를 (attachedAt desc,
   * sourceType desc, sortId desc) 로 병합해 커서 페이지네이션 반환. 같은 시각의 첨부도 순서가 고정돼 페이지 경계에서 빠지거나 겹치지
   * 않는다(WP-1392).
   *
   * <p>어느 출처가 다 훑지 못하고 멈췄으면({@link AttachmentSourceProvider.Slice#resumeAt}) 가장 앞선 멈춘 자리보다 뒤의 행은 이
   * 페이지에 싣지 않는다 — 그 사이의 첨부를 아직 못 봤다. 뺀 행은 다음 페이지에 나온다. 이때 페이지는 limit 보다 적거나 비어 있어도 nextCursor 가 있다.
   *
   * @param source "ALL"|"ISSUE"|"CHAT_MESSAGE"|"MESSAGE"|"WIKI"|"MAIL" (CHAT_MESSAGE = 이슈챗, WIKI =
   *     노트)
   * @param cursor 앞 페이지의 nextCursor(형식은 {@link AttachmentSourceProvider.Cursor}, 예전 ISO-8601
   *     Instant 도 받음). null=최신부터
   */
  @Transactional(readOnly = true)
  public VirtualAttachmentPage virtualAttachments(
      long callerId, String source, String q, String cursor, int limit) {
    // limit 방어: 0 이하는 1 로, 100 초과는 100 으로 클램프
    int safeLimit = Math.max(1, Math.min(limit, 100));
    AttachmentSourceProvider.Cursor after = AttachmentSourceProvider.Cursor.parse(cursor);

    // 선택된 provider 목록
    List<AttachmentSourceProvider> selected;
    if ("ALL".equalsIgnoreCase(source)) {
      selected = new ArrayList<>(providers.values());
    } else {
      AttachmentSourceProvider p = providers.get(source.toUpperCase());
      selected = p != null ? List.of(p) : List.of();
    }

    // 각 provider 에서 limit+1 개까지 수집 — 다음 커서를 만들려고 출처·sortId 를 행과 함께 들고 있는다
    List<Sourced> merged = new ArrayList<>();
    // 다 훑지 못한 출처들이 멈춘 자리
    List<AttachmentSourceProvider.Cursor> stops = new ArrayList<>();
    for (var provider : selected) {
      var slice = provider.slice(callerId, q, after, safeLimit);
      for (var entry : slice.entries()) {
        merged.add(new Sourced(provider.sourceType(), entry));
      }
      if (slice.resumeAt() != null) stops.add(slice.resumeAt());
    }

    // 가장 앞선 멈춘 자리(없으면 null)보다 뒤의 행은 뺀다 — 그 사이에 아직 못 본 첨부가 있을 수 있다
    AttachmentSourceProvider.Cursor resumeAt =
        stops.stream().min(AttachmentSourceProvider.Cursor.TOTAL_ORDER).orElse(null);
    if (resumeAt != null) {
      merged.removeIf(
          x -> AttachmentSourceProvider.Cursor.TOTAL_ORDER.compare(x.position(), resumeAt) > 0);
    }
    merged.sort(MERGE_ORDER);

    // 다음 페이지 커서 계산: merged > limit 이면 이 페이지 마지막 행의 위치, 아니면 멈춘 자리(없으면 끝)
    AttachmentSourceProvider.Cursor next =
        merged.size() > safeLimit ? merged.get(safeLimit - 1).position() : resumeAt;
    String nextCursor = next == null ? null : next.encode();
    List<VirtualAttachmentResponse> items =
        merged.stream().limit(safeLimit).map(DriveLinkService::toResponse).toList();
    return new VirtualAttachmentPage(items, nextCursor);
  }

  /** 병합 중인 한 행 — 어느 출처의 것인지 함께 든다(정렬 보조 키·응답의 sourceType). */
  private record Sourced(String sourceType, AttachmentSourceProvider.Entry entry) {

    /** 「첨부 모아보기」 전체 순서에서 이 행의 위치 — 이 행 다음부터 이어 보는 커서이기도 하다. */
    AttachmentSourceProvider.Cursor position() {
      return new AttachmentSourceProvider.Cursor(entry.attachedAt(), sourceType, entry.sortId());
    }
  }

  /**
   * 병합 순서 — {@link AttachmentSourceProvider.Cursor#TOTAL_ORDER}. 커서 조건({@link
   * AttachmentSourceProvider.Cursor#after(AttachmentSourceProvider.Cursor, String, org.jooq.Field,
   * org.jooq.Field)})이 이 순서를 전제하고, 각 출처의 SQL 정렬(Cursor.order)은 이 순서의 출처 안 부분이다.
   */
  private static final Comparator<Sourced> MERGE_ORDER =
      Comparator.comparing(Sourced::position, AttachmentSourceProvider.Cursor.TOTAL_ORDER);

  private static VirtualAttachmentResponse toResponse(Sourced s) {
    var entry = s.entry();
    return new VirtualAttachmentResponse(
        entry.fileId(),
        entry.name(),
        entry.mimeType(),
        entry.sizeBytes(),
        entry.hasThumbnail(),
        s.sourceType(),
        entry.sourceLabel(),
        entry.deepLink(),
        entry.downloadUrl(),
        entry.attachedAt(),
        entry.kind(),
        entry.mailAttachmentId());
  }

  /** 첨부 import: 스페이스 EDITOR + 원본 첨부 접근 권한 확인 후, 동일 file.id 를 가리키는 drive_file 생성 + 영구화. */
  public DriveFileResponse importAttachment(
      long callerId, long spaceId, Long folderId, long fileId) {
    perms.requireRole(spaceId, callerId, "EDITOR");
    // provider 중 하나라도 fileId 에 접근 가능해야 함 — file 행이 없는 MAIL 출처는 항상 false 라 메일 첨부 id 로는 인가되지 않는다
    boolean accessible =
        providers.values().stream().anyMatch(p -> p.canAccessFile(callerId, fileId));
    if (!accessible) {
      throw new DriveForbiddenException("첨부에 접근할 수 없습니다");
    }
    // 동일 file.id 로 drive_file 생성(바이트 공유, 복사 없음).
    // ★ 버전 모델(#79): 원본 첨부의 blob 이 버전 1 이다(WP-3459) — 새 버전을 올려도 원래 내용이 이력에 남는다.
    //   - 사용량: file 행 기준이라 공유 file 은 v1 행이 있어도 한 번만 센다(WP-1391).
    //   - 영구화(promoteFile): 원본 첨부의 file.expires_at 을 NULL 로 만들어 만료를 방지한다.
    //     휴지통 비우기는 이 blob 도 만료 대상으로 넘기지만(WP-3402), DriveFileRepository.expireFiles 가
    //     아직 보이는 첨부에 묶인 file 을 걸러(notVisiblyBound) 원본 이슈/메시지의 첨부가 보호된다.
    // 첨부 저장소는 원본 파일명을 그대로 저장하므로, 드라이브 이름이 될 때 경로·제어·양방향 문자를 "_" 로 바꾼다(WP-339).
    String name = SafeFileNames.sanitize(fileRepo.findFileOriginalName(fileId), "file");
    // 공간 행을 폴더 행보다 먼저 잠근다(WP-3316) — 폴더를 쥔 채 공간을 기다리면, 공간을 쥐고 폴더를 지우는 영구 삭제와 교착한다.
    if (!spaceRepo.lockForShare(spaceId)) {
      throw new DriveSpaceNotFoundException(spaceId);
    }
    // 대상 폴더는 같은 스페이스여야 하고(다른 스페이스 폴더에 넣으면 행이 어긋난다), 같은 폴더에 같은 이름의 활성 파일이 있으면
    // DB 부분 유니크 인덱스(uq_drive_file_active_name) 위반이 500 으로 번지기 전에 409 로 알린다(WP-354).
    if (folderId != null) {
      long folderSpace =
          folderRepo
              // 공유 잠금 — 동시 폴더 삭제·공간 이동과 차례를 정한다(WP-3316).
              .lockLiveSpaceId(folderId)
              .orElseThrow(() -> new DriveFolderNotFoundException(folderId));
      if (folderSpace != spaceId) {
        // WP-2644: 다른 공간의 실재 폴더도 없는 id 와 같은 404 로 거절한다.
        throw new DriveFolderNotFoundException(folderId);
      }
    }
    if (fileRepo.findActiveByName(spaceId, folderId, name).isPresent()) {
      throw new DriveDuplicateNameException(name);
    }
    long driveFileId = fileRepo.insert(spaceId, folderId, fileId, name);
    versionRepo.ensureInitialVersion(driveFileId); // 원래 내용 = v1
    fileRepo.promoteFile(fileId); // expires_at = NULL(영구화)
    // 공간·폴더·file 행을 기다렸을 수 있어 마지막 쓰기 뒤에 권한을 다시 본다 — 거절되면 만료 해제까지 롤백(WP-3405).
    perms.requireRole(spaceId, callerId, "EDITOR");
    notifier.itemsChanged(OP_CREATED, spaceId, List.of(driveFileId), callerId);
    return fileRepo
        .findResponse(driveFileId)
        .orElseThrow(() -> new DriveFileNotFoundException(driveFileId));
  }
}
