package com.workplace.drive.service;

import static com.workplace.jooq.Tables.DRIVE_TRANSFER_LINK;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.Mockito.clearInvocations;

import com.workplace.drive.dto.BulkMoveRequest.ExpectedSource;
import com.workplace.drive.dto.CreateUploadLinkRequest;
import com.workplace.drive.dto.DriveMoveResult;
import com.workplace.drive.dto.LinkCount;
import com.workplace.drive.dto.StartUploadSessionRequest;
import com.workplace.drive.exception.DriveDuplicateNameException;
import com.workplace.drive.exception.DriveFileNotFoundException;
import com.workplace.drive.exception.DriveFolderNotFoundException;
import com.workplace.drive.exception.DriveForbiddenException;
import com.workplace.drive.exception.DriveInvalidTargetException;
import com.workplace.drive.exception.DriveMoveSourceChangedException;
import com.workplace.drive.exception.DriveSpaceNotFoundException;
import com.workplace.drive.repository.DriveSpaceRepository;
import com.workplace.global.realtime.SseRegistry;
import com.workplace.support.ResourceChangedCapture;
import java.nio.charset.StandardCharsets;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.LongStream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/** 공간을 넘는 이동(WP-3316) — 단건·일괄, 권한, 링크·연결·휴지통 규칙. */
class DriveSpaceTransferMoveTest extends DriveSpaceTransferTestSupport {

  @Autowired DriveBulkService bulkService;
  @Autowired DriveSpaceRepository spaceRepository;
  @Autowired SseRegistry registry;
  @Autowired DriveTransferLinkService transferLinkService;
  @Autowired DriveUploadSessionService uploadSessionService;

  private DriveMoveResult bulk(List<Long> files, List<Long> folders, Long targetFolder) {
    return transfers
        .bulkMove(owner, source, files, folders, target, targetFolder, null)
        .orElseThrow();
  }

  @Test
  void movesFileAndFolderPersonalToTeamAndBack() throws Exception {
    long personal = personalSpace();
    long dest = folder(target, null, "받는곳");
    long f = file(personal, null, "a.txt");
    long d = folder(personal, null, "자료");
    long inner = file(personal, d, "b.txt");

    assertThat(transfers.moveFile(owner, f, target, dest)).contains(new DriveMoveResult(0, 0));
    assertThat(transfers.moveFolder(owner, d, target, dest)).contains(new DriveMoveResult(0, 0));
    assertThat(filePlace(f)).isEqualTo(new Place(target, dest));
    assertThat(folderPlace(d)).isEqualTo(new Place(target, dest));
    assertThat(filePlace(inner)).isEqualTo(new Place(target, d));

    transfers.moveFile(owner, f, personal, null);
    transfers.moveFolder(owner, d, personal, null);
    assertThat(filePlace(f)).isEqualTo(new Place(personal, null));
    assertThat(folderPlace(d)).isEqualTo(new Place(personal, null));
    assertThat(filePlace(inner)).isEqualTo(new Place(personal, d));
  }

  @Test
  void movesRootItemToOtherRoot() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    bulk(List.of(f), List.of(d), null);
    assertThat(filePlace(f)).isEqualTo(new Place(target, null));
    assertThat(folderPlace(d)).isEqualTo(new Place(target, null));
  }

  /** 이름 유일 인덱스는 (공간, 부모, 이름) 이라, 부모와 공간을 바꾸는 중간 상태가 원본·대상 루트의 동명 폴더와 부딪치면 안 된다. */
  @Test
  void moveBetweenRootAndFolderIgnoresSameNameInUnrelatedRoot() {
    long rootSame = folder(source, null, "same");
    folder(target, null, "same");
    long dest = folder(target, null, "dest");
    transfers.moveFolder(owner, rootSame, target, dest);
    assertThat(folderPlace(rootSame)).isEqualTo(new Place(target, dest));

    long parent = folder(source, null, "parent");
    long child = folder(source, parent, "other");
    folder(source, null, "other");
    transfers.moveFolder(owner, child, target, null);
    assertThat(folderPlace(child)).isEqualTo(new Place(target, null));
  }

  @Test
  void folderMoveKeepsSubtreeAndVersions() throws Exception {
    long d = folder(source, null, "D");
    long sub = folder(source, d, "sub");
    long f = file(source, sub, "a.txt", "one");
    assertThat(file(source, sub, "a.txt", "two")).isEqualTo(f);

    transfers.moveFolder(owner, d, target, null);

    assertThat(folderPlace(sub)).isEqualTo(new Place(target, d));
    assertThat(filePlace(f)).isEqualTo(new Place(target, sub));
    assertThat(fileService.listVersions(owner, f)).hasSize(2);
    try (var in = fileService.downloadVersion(owner, f, 1).resource().getInputStream()) {
      assertThat(new String(in.readAllBytes(), StandardCharsets.UTF_8)).isEqualTo("one");
    }
  }

  /** 마지막에 옮기는 폴더의 이름이 부딪치면 앞서 옮긴 파일·폴더·링크·연결까지 모두 되돌아간다. */
  @Test
  void bulkNameClashMovesNothingAndKeepsLinksAndRefs() throws Exception {
    long f = file(source, null, "a.txt");
    long outer = folder(source, null, "outer");
    long inner = folder(source, outer, "inner");
    long innerFile = file(source, inner, "b.txt");
    shareFile(f, "EXTERNAL");
    shareFolder(inner, "INTERNAL");
    link(f, 1);
    folder(target, null, "outer");

    // 깊은 것(inner)이 먼저 옮겨진 뒤 outer 가 부딪친다.
    assertThatThrownBy(() -> bulk(List.of(f), List.of(outer, inner), null))
        .isInstanceOf(DriveDuplicateNameException.class);

    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
    assertThat(folderPlace(outer)).isEqualTo(new Place(source, null));
    assertThat(folderPlace(inner)).isEqualTo(new Place(source, outer));
    assertThat(filePlace(innerFile)).isEqualTo(new Place(source, inner));
    assertThat(shareLinkCount(source, false)).isEqualTo(2);
    assertThat(shareLinkCount(target, true)).isZero();
    assertThat(linkedSpaces(f)).containsOnlyNulls().hasSize(1);
  }

  @Test
  void fileNameClashRejected() throws Exception {
    long f = file(source, null, "a.txt");
    file(target, null, "a.txt");
    assertThatThrownBy(() -> transfers.moveFile(owner, f, target, null))
        .isInstanceOf(DriveDuplicateNameException.class);
    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
  }

  @Test
  void bulkWithFolderAndItsFileFlattens() throws Exception {
    long outer = folder(source, null, "outer");
    long inner = folder(source, outer, "inner");
    long picked = file(source, outer, "picked.txt");
    long rest = file(source, outer, "rest.txt");
    long deep = file(source, inner, "deep.txt");
    long dest = folder(target, null, "dest");

    // 바깥 폴더를 먼저 골라도 결과가 같다. 같은 id 를 두 번 보내도 한 번만 옮긴다.
    bulk(List.of(picked, picked), List.of(outer, inner), dest);

    assertThat(filePlace(picked)).isEqualTo(new Place(target, dest));
    assertThat(folderPlace(outer)).isEqualTo(new Place(target, dest));
    assertThat(folderPlace(inner)).isEqualTo(new Place(target, dest));
    assertThat(filePlace(rest)).isEqualTo(new Place(target, outer));
    assertThat(filePlace(deep)).isEqualTo(new Place(target, inner));
  }

  @Test
  void viewerAndArchivedTargetForbidden() throws Exception {
    long mover = user();
    spaceService.addMember(owner, source, mover, "EDITOR");
    spaceService.addMember(owner, target, mover, "VIEWER");
    long f = file(source, null, "a.txt");
    assertThatThrownBy(() -> transfers.moveFile(mover, f, target, null))
        .isInstanceOf(DriveForbiddenException.class);

    runInTenant(() -> spaceRepository.setArchived(target, true));
    assertThatThrownBy(() -> transfers.moveFile(owner, f, target, null))
        .isInstanceOf(DriveForbiddenException.class);
    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
  }

  /** 원본에서 보기 권한뿐이면 403, 구성원이 아니면 없는 항목과 같은 404. */
  @Test
  void sourcePermissionIsRequiredAndHidden() throws Exception {
    long mover = user();
    spaceService.addMember(owner, target, mover, "EDITOR");
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");

    Throwable hiddenFile = catchThrowable(() -> transfers.moveFile(mover, f, target, null));
    assertThat(hiddenFile)
        .isInstanceOf(DriveFileNotFoundException.class)
        .hasMessage(new DriveFileNotFoundException(f).getMessage());
    Throwable hiddenFolder = catchThrowable(() -> transfers.moveFolder(mover, d, target, null));
    assertThat(hiddenFolder)
        .isInstanceOf(DriveFolderNotFoundException.class)
        .hasMessage(new DriveFolderNotFoundException(d).getMessage());
    assertThatThrownBy(
            () -> transfers.bulkMove(mover, source, List.of(f), List.of(), target, null, null))
        .isInstanceOf(DriveSpaceNotFoundException.class);

    spaceService.addMember(owner, source, mover, "VIEWER");
    assertThatThrownBy(() -> transfers.moveFile(mover, f, target, null))
        .isInstanceOf(DriveForbiddenException.class);
    assertThatThrownBy(() -> transfers.moveFolder(mover, d, target, null))
        .isInstanceOf(DriveForbiddenException.class);
  }

  @Test
  void targetFolderInOtherSpaceIs404() throws Exception {
    long f = file(source, null, "a.txt");
    long third = teamSpace();
    long foreign = folder(third, null, "foreign");
    long own = folder(source, null, "own");
    for (long bad : new long[] {foreign, own, 999_999_999L}) {
      assertThatThrownBy(() -> transfers.moveFile(owner, f, target, bad))
          .isInstanceOf(DriveFolderNotFoundException.class);
    }
    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
  }

  /** 경로 공간에 없는 항목이 섞이면 없는 항목과 같은 404 이고 아무것도 옮기지 않는다. */
  @Test
  void bulkItemOutsideSourceIs404() throws Exception {
    long third = teamSpace();
    long mine = file(source, null, "a.txt");
    long foreignFile = file(third, null, "b.txt");
    long foreignFolder = folder(third, null, "F");
    assertThatThrownBy(() -> bulk(List.of(mine, foreignFile), List.of(), null))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThatThrownBy(() -> bulk(List.of(mine), List.of(foreignFolder), null))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThat(filePlace(mine)).isEqualTo(new Place(source, null));
    assertThatThrownBy(() -> transfers.linkCount(owner, source, List.of(foreignFile), List.of()))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThatThrownBy(() -> transfers.linkCount(owner, source, List.of(), List.of(foreignFolder)))
        .isInstanceOf(DriveFolderNotFoundException.class);
  }

  @Test
  void bulkSelectionLimitApplies() {
    List<Long> tooMany =
        LongStream.rangeClosed(1, DriveBulkSelection.MAX_ITEMS + 1).boxed().toList();
    assertThatThrownBy(() -> bulk(tooMany, List.of(), null))
        .isInstanceOf(DriveInvalidTargetException.class);
    assertThat(bulk(List.of(), null, null)).isEqualTo(new DriveMoveResult(0, 0));
  }

  @Test
  void revokesExternalAndInternalIncludingSubtreeAndCountMatches() throws Exception {
    long d = folder(source, null, "D");
    long sub = folder(source, d, "sub");
    long deep = file(source, sub, "deep.txt");
    long single = file(source, null, "single.txt");
    long trashed = file(source, d, "trashed.txt");
    shareFolder(d, "EXTERNAL");
    shareFolder(sub, "INTERNAL");
    shareFile(deep, "EXTERNAL");
    shareFile(single, "INTERNAL");
    shareFile(trashed, "EXTERNAL");
    fileService.delete(owner, trashed);
    long stay = file(source, null, "stay.txt");
    shareFile(stay, "EXTERNAL");

    // 폴더 안 파일을 함께 골라도 두 번 세지 않는다. 휴지통 파일은 옮기지 않으므로 세지 않는다.
    assertThat(transfers.linkCount(owner, source, List.of(single, deep), List.of(d, sub)))
        .isEqualTo(new LinkCount(2, 2));
    assertThat(bulk(List.of(single, deep), List.of(d, sub), null))
        .isEqualTo(new DriveMoveResult(2, 2));

    assertThat(shareLinkCount(target, true)).isEqualTo(4);
    assertThat(shareLinkCount(target, false)).isZero();
    assertThat(shareLinkCount(source, false)).isEqualTo(2);
    assertThat(transfers.linkCount(owner, target, List.of(single), List.of(d)))
        .isEqualTo(new LinkCount(0, 0));
  }

  @Test
  void sameSpaceMoveKeepsLinksAndRefsEmpty() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    shareFile(f, "EXTERNAL");
    link(f, 1);

    assertThat(transfers.moveFile(owner, f, source, d)).isEmpty();
    assertThat(transfers.moveFile(owner, f, null, d)).isEmpty();
    assertThat(transfers.moveFolder(owner, d, source, null)).isEmpty();
    assertThat(transfers.moveFolder(owner, d, null, null)).isEmpty();
    assertThat(transfers.bulkMove(owner, source, List.of(f), List.of(), source, d, null)).isEmpty();
    assertThat(transfers.bulkMove(owner, source, List.of(f), List.of(), null, d, null)).isEmpty();
    fileService.move(owner, f, d);

    assertThat(shareLinkCount(source, false)).isEqualTo(1);
    assertThat(linkedSpaces(f)).containsOnlyNulls().hasSize(1);
  }

  @Test
  void refsGetSourceSpaceAndKeepFirstValue() throws Exception {
    long d = folder(source, null, "D");
    long inner = file(source, d, "in.txt");
    long f = file(source, null, "a.txt");
    link(inner, 1);
    link(f, 1);
    bulk(List.of(f), List.of(d), null);
    assertThat(linkedSpaces(inner)).containsExactly(source);
    assertThat(linkedSpaces(f)).containsExactly(source);

    link(inner, 2);
    long third = teamSpace();
    transfers.bulkMove(owner, target, List.of(f), List.of(d), third, null, null);
    assertThat(linkedSpaces(inner)).containsExactly(source, target);
    assertThat(linkedSpaces(f)).containsExactly(source);
  }

  @Test
  void trashedItemsStayAndRestoreToSourceRoot() throws Exception {
    long d = folder(source, null, "D");
    long goneFolder = folder(source, d, "gone");
    long goneInner = file(source, goneFolder, "inner.txt");
    long goneFile = file(source, d, "gone.txt");
    folderService.delete(owner, goneFolder);
    fileService.delete(owner, goneFile);

    transfers.moveFolder(owner, d, target, null);
    trashService.restoreFolder(owner, goneFolder);
    trashService.restoreFile(owner, goneFile);

    assertThat(folderPlace(goneFolder)).isEqualTo(new Place(source, null));
    assertThat(filePlace(goneInner)).isEqualTo(new Place(source, goneFolder));
    assertThat(filePlace(goneFile)).isEqualTo(new Place(source, null));
  }

  @Test
  void undoRejectedWhenMovedElsewhere() throws Exception {
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    long dest = folder(target, null, "dest");
    long other = folder(target, null, "other");
    bulk(List.of(f), List.of(d), dest);
    ExpectedSource expected = new ExpectedSource(dest);

    // 같은 공간의 다른 폴더로 옮겨졌으면 409
    fileService.move(owner, f, other);
    assertThatThrownBy(() -> undo(List.of(f), List.of(d), expected))
        .isInstanceOf(DriveMoveSourceChangedException.class);
    fileService.move(owner, f, dest);
    folderService.move(owner, d, other);
    assertThatThrownBy(() -> undo(List.of(f), List.of(d), expected))
        .isInstanceOf(DriveMoveSourceChangedException.class);
    folderService.move(owner, d, dest);
    // 다른 공간으로 옮겨졌으면 404
    long third = teamSpace();
    transfers.moveFile(owner, f, third, null);
    assertThatThrownBy(() -> undo(List.of(f), List.of(d), expected))
        .isInstanceOf(DriveFileNotFoundException.class);
    assertThat(folderPlace(d)).isEqualTo(new Place(target, dest));
    // 그대로 있으면 되돌아간다
    transfers.moveFile(owner, f, target, dest);
    undo(List.of(f), List.of(d), expected);
    assertThat(filePlace(f)).isEqualTo(new Place(source, null));
    assertThat(folderPlace(d)).isEqualTo(new Place(source, null));
  }

  /** target → source 루트로 되돌린다. */
  private void undo(List<Long> files, List<Long> folders, ExpectedSource expected) {
    transfers.bulkMove(owner, target, files, folders, source, null, expected);
  }

  @Test
  void notifiesBothSpaces() throws Exception {
    long sourceMember = user();
    spaceService.addMember(owner, source, sourceMember, "VIEWER");
    long f = file(source, null, "a.txt");
    long d = folder(source, null, "D");
    clearInvocations(registry);

    bulk(List.of(f), List.of(d), null);

    for (long space : new long[] {source, target}) {
      var captured =
          ResourceChangedCapture.capture(registry, p -> isDriveUpdate(p, space), "공간 " + space);
      assertThat((Collection<?>) captured.payload().get("ids")).hasSize(2);
      assertThat(captured.recipients().contains(sourceMember)).isEqualTo(space == source);
      assertThat(ResourceChangedCapture.all(registry, p -> isDriveUpdate(p, space))).hasSize(1);
    }
  }

  /** 옮긴 뒤 살아 있는 전송 링크·업로드 세션이 대상 공간을 가리킨다(하위 폴더 포함). */
  @Test
  void transferLinksAndUploadSessionsFollowToTargetSpace() {
    long d = folder(source, null, "D");
    long sub = folder(source, d, "sub");
    transferLinkService.issueUploadLink(owner, source, new CreateUploadLinkRequest(sub, "u.txt"));
    var session =
        uploadSessionService.start(
            owner, source, new StartUploadSessionRequest(sub, "s.txt", "text/plain", 1L));

    transfers.moveFolder(owner, d, target, null);

    assertThat(
            callInTenant(
                1L,
                () ->
                    baseDsl
                        .select(DRIVE_TRANSFER_LINK.SPACE_ID)
                        .from(DRIVE_TRANSFER_LINK)
                        .where(DRIVE_TRANSFER_LINK.FOLDER_ID.eq(sub))
                        .fetchOne(DRIVE_TRANSFER_LINK.SPACE_ID)))
        .isEqualTo(target);
    assertThat(
            callInTenant(
                1L,
                () ->
                    baseDsl
                        .fetchOne(
                            "select space_id from drive_upload_session where id = cast(? as uuid)",
                            session.id())
                        .get(0, Long.class)))
        .isEqualTo(target);
    runInTenant(() -> uploadSessionService.cancel(owner, UUID.fromString(session.id())));
  }

  private static boolean isDriveUpdate(Map<String, Object> p, long spaceId) {
    return "drive".equals(p.get("resource"))
        && "updated".equalsIgnoreCase(String.valueOf(p.get("op")))
        && String.valueOf(spaceId).equals(String.valueOf(p.get("spaceId")));
  }

  /** 옛 호출(기대 출발 폴더 없음)은 여러 공간의 폴더를 각자의 공간 루트로 옮길 수 있다 — 잠금을 먼저 잡아도 결과는 같다. */
  @Test
  void legacyBulkMoveAcrossSpacesStillWorks() {
    long a = folder(source, folder(source, null, "pa"), "a");
    long b = folder(target, folder(target, null, "pb"), "b");
    bulkService.bulkMove(owner, source, List.of(), List.of(b, a), null);
    assertThat(folderPlace(a)).isEqualTo(new Place(source, null));
    assertThat(folderPlace(b)).isEqualTo(new Place(target, null));

    // 볼 수 없는 공간의 폴더가 섞이면 없는 폴더와 같은 오류 — 폴더가 있는 공간이 드러나지 않는다
    long mover = user();
    spaceService.addMember(owner, source, mover, "EDITOR");
    assertThatThrownBy(() -> bulkService.bulkMove(mover, source, List.of(), List.of(a, b), null))
        .isInstanceOf(DriveFolderNotFoundException.class);
    assertThatThrownBy(
            () -> bulkService.bulkMove(mover, source, List.of(), List.of(a, 999_999_999L), null))
        .isInstanceOf(DriveFolderNotFoundException.class);
  }

  private void runInTenant(Runnable r) {
    callInTenant(
        1L,
        () -> {
          r.run();
          return null;
        });
  }
}
