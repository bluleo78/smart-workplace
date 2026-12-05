package com.workplace.issue.workflow;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.workflow.domain.ParseResult;
import com.workplace.issue.workflow.domain.ProjectMembers;
import com.workplace.issue.workflow.domain.WorkflowModel;
import com.workplace.issue.workflow.domain.WorkflowValidator;
import com.workplace.issue.workflow.domain.WorkflowYamlParser;
import com.workplace.issue.workflow.dto.WorkflowProblem;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * 저장소의 「AI 개발 흐름」 워크플로우 정의(docs/workflows/ai-dev-flow.yaml)가 서버 파서·검증기를 문제 없이 통과하고 흐름의 핵심 약속(질문
 * 경로·리뷰 횟수 상한·관문 산출물·노드 지시의 필수 문구)을 지키는지 확인한다(WP-1992).
 *
 * <p>왜: 정의는 사람이 손으로 쓴 큰 YAML 이라 고치다 그래프·지시가 깨지기 쉽다. DB 없이 파일만 읽어 빠르게 지킨다. 저장소 정의는 운영 게시본(v5) 구조 —
 * 공통 글 common·repo·code·evidence 와 개발자 할당(assign) 노드 — 를 따른다(WP-2245).
 */
class AiDevFlowDefinitionTest {

  /** 정의 파일 바이트(크기 검사용). 한 번만 읽는다. */
  private static byte[] bytes;

  /** 파서 결과. 한 번만 파싱한다. */
  private static ParseResult parsed;

  /** 파싱된 모델(파서 문제가 있으면 @BeforeAll 에서 실패한다). */
  private static WorkflowModel model;

  /** 정의 파일의 저장소 상대 경로. */
  private static final String DEFINITION = "docs/workflows/ai-dev-flow.yaml";

  /** 운영 v17 의 시작 규칙·트리거가 보는 대기열 라벨(WP-2375). */
  private static final String AI_TEAM_LABEL = "AI 개발팀";

  /** 이슈 난이도 선택 항목 — 등급은 대문자 셋뿐이다(WP-2245). */
  private static final List<String> DIFFICULTY_OPTIONS = List.of("HIGH", "MID", "LOW");

  /** 노드 키 → 그 노드의 펼친 지시(use 한 공통 글 포함)에 꼭 있어야 하는 문구. 공통 글 자체의 문구는 {@link #COMMON_MARKERS} 가 맡는다. */
  private static final Map<String, List<String>> NODE_MARKERS =
      Map.ofEntries(
          Map.entry(
              "develop",
              List.of(
                  // 공통 규칙(셸 한 줄 금지·시작점)
                  "한 줄 셸 함수",
                  "origin/green",
                  // 1단계 이해·설계: 질문 판단, 두 스킬, 계획 파일
                  "「판단 기준」대로 물을지 정한다",
                  "brainstorming",
                  "writing-plans",
                  // 2단계 구현: SDD 와 하위 에이전트, 원장을 notes 로, 「전」 캡처
                  "subagent-driven-development",
                  "원장:",
                  "run_in_background",
                  "-before",
                  // 3단계 자체 리뷰: 리뷰·정리 스킬
                  "/code-review medium",
                  "/simplify",
                  // 4단계 커밋 합치기: 합치기 방법과 결과 rebase 로 들어왔을 때의 rebase
                  "git reset --soft",
                  "git rebase origin/main",
                  // 5단계 라이브 검증: 격리 스택과 반영 근거
                  "LIVE_STACK_NAME=work-loop",
                  "반영 근거",
                  "검증한 HEAD SHA",
                  // 6단계 PR 올리기: 절차 검사·push·PR 본문 첫 줄
                  "procedure-check",
                  "--no-verify",
                  "개발: ",
                  "절차:",
                  // 리뷰 후속·풀테스트 실패 고치기
                  "[리뷰 후속]",
                  "풀테스트 실패 고치기",
                  "cherry-pick -m 1",
                  // 단계 진행 보고와 다시 들어옴 갈래
                  "stepsDone",
                  "`changes`",
                  "`redo_procedure`",
                  "`rebase`",
                  "`followup`",
                  "rework",
                  // 답을 받아 돌아올 때 이어 할 단계를 정하는 notes 칸
                  "현재 단계",
                  // 되돌림을 이슈에 남기고 같은 종류 3번째면 사람에게 넘긴다
                  "단계 되돌리기")),
          Map.entry(
              "report",
              // 되돌린 글은 이 이슈의 머지 커밋(짧은 SHA 포함)으로 센다 — 다른 PR 의 되돌림을 세지 않게
              List.of("사용 가이드", "어디서 보나", "[검토 대기]", "앞부분이 같은 짧은 SHA")),
          Map.entry(
              "review",
              List.of(
                  "절차 확인",
                  "완료 기준 대조표",
                  "손 머지",
                  "머지 멈춤",
                  "풀테스트",
                  "green",
                  "--admin",
                  "check-migration-versions",
                  // 호스트에서 머지된 PR 이 review 에 남지 않게
                  "리뷰 없이 결과 `merged`",
                  // 풀테스트 실패 되돌림이 develop 으로 들어가는 길(결과 followup)
                  "결과 `followup`, `assignees` 인자에 PR 본문 `개발:`",
                  // 머지 멈춤 중 사람이 머지한 PR 의 판정·prUrl 출처
                  "`머지 대기:` 줄을 지우고",
                  "`prUrl` 출력(가장 최근 값)")),
          Map.entry(
              "triage",
              List.of(
                  "[분류]",
                  "[분류 질문 run <runId>]",
                  "바로 개발",
                  // 이슈 난이도를 출력으로 남긴다(WP-2245)
                  "difficulty",
                  "한 영역 기능")),
          Map.entry(
              "assign",
              List.of(
                  // 가용성 조회로 후보를 거른다(WP-2248)
                  "get_agent_availability",
                  "assignable",
                  "activeWorkCount",
                  "notFound",
                  "접속 기록 없음",
                  // 맡을 수 있는 난이도로 거른다(WP-2245)
                  "maxDifficulty",
                  "LOW < MID < HIGH",
                  // 난이도 출력이 없으면(옛 실행 등) MID 로 본다
                  "`MID` 로 보고(출처 `기본`)",
                  // 등급 미달로 모두 빠졌을 때 묻는 방안
                  "한 단계 낮은",
                  // INTERNAL AI 는 넘겨도 시작하지 않는다
                  "INTERNAL")),
          Map.entry("plan", List.of("비슷한 서비스", "AI 의견", "기획안")),
          Map.entry("plan_review", List.of("[기획 검토] 승인")),
          Map.entry("plan_ok", List.of("확정")),
          Map.entry(
              "handoff",
              List.of(
                  "하위 이슈",
                  // 하위에 AI 를 넣으면 다른 AI 가 따로 가져가 같은 파일을 동시에 고친다
                  "다른 AI 가 따로 가져가",
                  "difficulty")));

  /**
   * 공통 shared 글마다 있어야 하는 문구. 노드마다가 아니라 그 shared 글에서 한 번 본다 — 문구가 다른 shared 로 옮겨 가면 잡히게 shared 이름별로
   * 나눈다.
   */
  private static final Map<String, List<String>> COMMON_MARKERS =
      Map.of(
          "common",
          List.of(
              // 넘기기·질문은 이동으로만 한다
              "넘기기·질문은 이동이 한다",
              // 질문은 이슈 챗 질문으로 남고 답도 챗으로 온다(WP-2093)
              "이슈 챗 질문",
              "사람이 이슈 챗에 쓴 글이 답이다",
              "`SCHEDULED`",
              // 차단·인증 필요는 WORKING 보고로 풀리지 않는다
              "사람이 다시 시도를 걸어야 풀린다",
              "같은 질문은 두 번 하지 않는다"),
          "repo",
          List.of("gw-repo", "한 줄 셸 함수", "LIVE_STACK_NAME=work-loop"),
          "code",
          List.of("procedure-check", "bg-job", "run_in_background", "origin/green", "현재 단계:"),
          "evidence",
          List.of("사용 가이드", "전 캡처", "검증한 HEAD SHA"));

  /** 모든 agent_task 가 use 해야 하는 공통 shared 이름. */
  private static final List<String> COMMON_SHARED = List.of("common");

  /** 개발·리뷰 노드(오래 걸리는 작업·하위 에이전트 기다리기 — code 글 — 를 쓰는 노드). */
  private static final List<String> DEV_NODES = List.of("develop", "review");

  /** 개발·리뷰 노드의 펼친 지시에 있어야 하는 문구. */
  private static final List<String> DEV_MARKERS =
      List.of(
          "bg-job", // 오래 걸리는 작업
          "run_in_background"); // 하위 에이전트 기다리기

  /** 노드 지시에 남으면 안 되는 실행기 몫·스킬 폴더 경로 문구. */
  private static final List<String> FORBIDDEN =
      List.of("스킬 폴더", "wake", "「살아 있는 양보」", "GW-NEXT-CHECK");

  /**
   * 워크플로우 노드에서 서버가 409(WORKFLOW_USE_MOVE)로 거절하는 상태 보고 문구. 왜: 질문·검토·끝내기는 결과 이동으로만 하므로 지시가 이 보고를 시키면
   * 첫 보고에서 막힌다(WP-1992 최종 리뷰 C1).
   */
  private static final List<String> MOVE_ONLY_STATES =
      List.of("INPUT_REQUIRED", "REVIEW", "COMPLETED", "CANCELED", "REJECTED");

  /** 검증기가 use 로 펼친 지시의 문서 합계 상한(자). */
  private static final int EXPANDED_LIMIT = 1_048_576;

  /** 정의 파일을 한 번 읽고 파싱한다. 왜: 테스트마다 큰 YAML 을 다시 파싱할 필요가 없고, 파서 문제는 여기서 한 번 드러난다. */
  @BeforeAll
  static void loadDefinition() throws IOException {
    bytes = Files.readAllBytes(RepoFiles.findUp(DEFINITION));
    parsed = WorkflowYamlParser.parse(new String(bytes, StandardCharsets.UTF_8));
    assertThat(parsed.model()).as("파서 문제: %s", parsed.problems()).isNotNull();
    model = parsed.model();
  }

  /**
   * 검증에 넘길 프로젝트 구성원 — 비어 있다. 역할의 담당은 YAML 이 아니라 워크플로우별 담당 지정에서 정하므로(WP-2230) 정의 파일에는 구성원이 없고, 담당 지정
   * 검사(assignment)는 넘기지 않아(null) 문법·그래프 검사만 한다. 담당 지정 쪽 검증은 담당 지정 테스트가 맡는다.
   */
  private static ProjectMembers members() {
    return ProjectMembers.of(List.of());
  }

  private static List<WorkflowModel.Node> agentTasks() {
    return model.nodes().values().stream().filter(n -> "agent_task".equals(n.type())).toList();
  }

  /** 키로 노드를 꺼낸다(없으면 실패). */
  private static WorkflowModel.Node node(String key) {
    WorkflowModel.Node n = model.nodes().get(key);
    assertThat(n).as("%s 노드", key).isNotNull();
    return n;
  }

  /** text 에 markers 가 모두 들어 있는지 본다(label 은 실패 메시지용). */
  private static void assertContainsAll(String label, String text, List<String> markers) {
    for (String marker : markers) {
      assertThat(text).as("%s 의 '%s'", label, marker).contains(marker);
    }
  }

  /** shared 글과 노드 지시를 (이름, 글) 쌍으로 모두 낸다 — 글 전체에 같은 검사를 걸 때 쓴다. */
  private static Stream<Map.Entry<String, String>> allTexts() {
    return Stream.concat(
        model.shared().entrySet().stream()
            .map(e -> Map.entry("shared " + e.getKey(), e.getValue())),
        model.nodes().values().stream()
            .filter(n -> n.instructions() != null)
            .map(n -> Map.entry("node " + n.key(), n.instructions())));
  }

  @Test
  @DisplayName("owner 가 answered 로 옮긴다는 옛 안내가 정의에 남지 않는다(챗 답이 공식 경로, WP-2093)")
  void noStaleOwnerMovesAnsweredGuidance() {
    String text = new String(bytes, StandardCharsets.UTF_8);

    assertThat(text).doesNotContain("`answered` 이동은 owner").doesNotContain("답은 owner 가 한다");
    assertThat(text).doesNotContain("(`answered`)은 owner 역할 구성원이 한다");
  }

  @Test
  @DisplayName("정의 파일이 파서·검증기 문제 없이 통과한다(ERROR·WARNING 모두 0 — members 도 적지 않는다)")
  void noProblemsAtAll() {
    assertThat(parsed.problems()).isEmpty();

    List<WorkflowProblem> problems = WorkflowValidator.validate(model, members(), parsed.source());

    assertThat(problems).isEmpty();
  }

  /**
   * report 는 예외다 — 그 노드의 결과 ask 는 묻기가 아니라 「사람 검토」(confirm)로 넘기는 길이라 확인자에게 바로 간다(운영 v5). 나머지
   * agent_task 는 사람에게 묻는 길(<키>_ask)을 가진다.
   */
  @Test
  @DisplayName("agent_task 는 사람에게 묻는 길(<키>_ask, returnTo 가 자기)을 가지고, report 의 ask 는 사람 검토로 간다")
  void everyAgentTaskHasAskPath() {
    for (WorkflowModel.Node n : agentTasks()) {
      WorkflowModel.Outcome ask = n.outcomes().get("ask");
      assertThat(ask).as("%s 의 ask 결과", n.key()).isNotNull();
      if ("report".equals(n.key())) {
        assertThat(ask.to()).isEqualTo("confirm");
        assertThat(ask.assignTo()).isEqualTo("owner");
        continue;
      }
      assertThat(ask.to()).isEqualTo(n.key() + "_ask");
      WorkflowModel.Node askNode = node(ask.to());
      assertThat(askNode.type()).isEqualTo("human_task");
      assertThat(askNode.returnTo()).isEqualTo(n.key());
    }
  }

  /**
   * review 는 하위 작업마다 PR 을 받아 결과 next 로 개발에 돌려보내므로 한 실행에서 여러 번 들어온다 — 방문 상한은 30 이다(운영 v17 의 10 에서
   * WP-2385 가 올렸다, WP-2375).
   */
  @Test
  @DisplayName("review 는 폭주 안전망으로 maxVisits 30 을 둔다(반려 상한 3회가 먼저 끊는다, WP-2385)")
  void reviewMaxVisitsIsThirty() {
    assertThat(node("review").maxVisits()).isEqualTo(30);
  }

  @Test
  @DisplayName("develop 은 rework 하위를 notes 로 고정하고 review 는 같은 PR 반려를 3번으로 끊는다(WP-2385)")
  void reworkSubtaskPinAndRejectLimit() {
    String dev = node("develop").instructions();
    assertThat(dev).contains("이번 하위: ").contains("(rework)").contains("줄을 지우는 것은 `next` 로 들어올 때다");
    // 이 줄을 모든 재진입이 먼저 쓴다는 문단에 재진입 이름이 모두 들어 있어야 한다
    String para =
        java.util.Arrays.stream(dev.split("\n\n"))
            .filter(p -> p.contains("모든 재진입"))
            .findFirst()
            .orElse("");
    for (String name : List.of("changes", "rebase", "redo_procedure", "answered", "followup")) {
      assertThat(para).as("모든 재진입 문단의 %s", name).contains(name);
    }
    String review = node("review").instructions();
    assertThat(review).contains("반려: ").contains("반려: <PR> 3");
    // 되돌리면 실패해야 하는 핵심 문구들(WP-2385 검토 지적)
    assertThat(dev).contains("줄이 있으면 그 키를 쓰고 아래 고르기는 하지 않는다");
    assertThat(dev).contains("`followup` 은 머지 뒤 들어와도 이 줄을 쓴다");
    assertThat(dev).contains("기존 `이번 하위:` 줄을 먼저 지운 뒤");
    assertThat(review).contains("`승인한 HEAD:`·`반려:` 를 지우고");
    assertThat(review).contains("같은 PR 의 반려가 세 번째(`반려: <PR> 3`)");
    assertThat(review).contains("n 이 3 이면 요청을 올리지 말고 결과 `ask`");
  }

  @Test
  @DisplayName("review 만 되돌릴 수 없는 노드다(머지는 되돌릴 수 없다, WP-2246)")
  void reviewNode_isIrreversible() {
    assertThat(node("review").irreversible()).isTrue();
    for (WorkflowModel.Node n : model.nodes().values()) {
      if (!"review".equals(n.key())) {
        assertThat(n.irreversible()).as("%s.irreversible", n.key()).isFalse();
      }
    }
  }

  @Test
  @DisplayName("관문 노드는 산출물(검증한 HEAD·PR 주소·기획 문서)을 꼭 내놓아야 한다")
  void gateOutputsRequired() {
    assertOutput("develop", "verifiedHead", "string");
    assertOutput("develop", "prUrl", "url");
    assertOutput("plan", "planDoc", "url");
  }

  private static void assertOutput(String node, String name, String type) {
    assertOutput(node, name, type, true);
  }

  /** 출력 하나의 형식과 꼭 냄 여부를 본다 — 선택 출력(subtaskKey 등)도 같은 검사로 본다(WP-2375). */
  private static void assertOutput(String node, String name, String type, boolean required) {
    WorkflowModel.OutputSpec spec = node(node).outputs().get(name);
    assertThat(spec).as("%s.%s", node, name).isNotNull();
    assertThat(spec.type()).isEqualTo(type);
    assertThat(spec.required()).isEqualTo(required);
  }

  /**
   * 분류·넘기기는 이슈 난이도를 선택 출력으로 남긴다. 왜 required false: 출력은 노드 단위라 꼭 냄으로 두면 진행 안 함(drop)에도 강요된다 —
   * ready·need_plan 에서 내라는 약속은 지시 문구가 맡는다(WP-2245).
   */
  @Test
  @DisplayName("triage·handoff 는 선택 출력 difficulty(HIGH·MID·LOW, 꼭 냄 아님)를 가진다")
  void difficultyOutputs() {
    for (String key : List.of("triage", "handoff")) {
      WorkflowModel.OutputSpec spec = node(key).outputs().get("difficulty");
      assertThat(spec).as("%s.difficulty", key).isNotNull();
      assertThat(spec.type()).isEqualTo("choice");
      assertThat(spec.name()).isEqualTo("난이도");
      assertThat(spec.options()).containsExactlyElementsOf(DIFFICULTY_OPTIONS);
      assertThat(spec.required()).isFalse();
    }
  }

  @Test
  @DisplayName("분류·기획 넘기기는 개발자 할당으로, 개발자 할당은 개발로 간다")
  void developRoutes() {
    WorkflowModel.Node n = node("develop");

    assertThat(n.outcomes().keySet()).containsExactlyInAnyOrder("submitted", "ask");
    assertThat(n.outcomes().get("submitted").to()).isEqualTo("review");
    assertThat(n.outcomes().get("submitted").assignTo()).isEqualTo("lead");
    // 하위 작업·재작업마다 다시 들어오므로 폭주 안전망을 40 으로 둔다(WP-2385)
    assertThat(n.maxVisits()).isEqualTo(40);
    for (String outcome : List.of("changes", "redo_procedure", "rebase", "followup", "next")) {
      assertThat(node("review").outcomes().get(outcome).to())
          .as("review.%s", outcome)
          .isEqualTo("develop");
    }
    // 누가 개발할지는 개발자 할당 노드(팀장)가 정한다
    assertThat(node("triage").outcomes().get("ready").to()).isEqualTo("assign");
    assertThat(node("triage").outcomes().get("ready").assignTo()).isEqualTo("lead");
    assertThat(node("handoff").outcomes().get("done").to()).isEqualTo("assign");
    assertThat(node("handoff").outcomes().get("done").assignTo()).isEqualTo("lead");
    WorkflowModel.Node assign = node("assign");
    assertThat(assign.outcomes().keySet()).containsExactlyInAnyOrder("assigned", "ask");
    assertThat(assign.outcomes().get("assigned").to()).isEqualTo("develop");
    assertThat(assign.outcomes().get("assigned").assignTo()).isEqualTo("developer");
    assertThat(node("confirm").outcomes().get("rework").to()).isEqualTo("develop");
  }

  /** 검토 대기 보고는 사람이 이슈 챗에서 끝내자·돌려보내자고 답하면 accept·rework 로 넘길 수 있다(WP-2280). */
  @Test
  @DisplayName("report 는 ask·accept·rework 결과를 가지고 accept 는 done, rework 는 develop 으로 간다")
  void reportAcceptsAndReworksFromChatAnswer() {
    WorkflowModel.Node n = node("report");

    assertThat(n.outcomes().keySet()).containsExactlyInAnyOrder("ask", "accept", "rework");
    assertThat(n.outcomes().get("accept").to()).isEqualTo("done");
    assertThat(n.outcomes().get("rework").to()).isEqualTo("develop");
    assertThat(n.outcomes().get("rework").assignTo()).isEqualTo("keep");
    // 챗 답으로 끝내거나 돌려보낼 때도 사람이 읽을 이동 의견은 꼭 남긴다
    assertThat(n.outcomes().get("accept").requireComment()).isTrue();
    assertThat(n.outcomes().get("rework").requireComment()).isTrue();
  }

  /**
   * 검토 대기 보고가 챗 답을 처리하는 빈틈을 막는다(WP-2378). 왜: 「확인했어요」 같은 읽었다는 말을 끝내라는 뜻으로 받아 완료로 넘기거나, 머지가 되돌려진 뒤의 챗
   * 답을 되돌림 확인 없이 처리하거나, 담당 불일치로 rework 가 거절되거나, AI 가 이슈 완료 처리를 시도하는 일을 정의 문구로 막는다.
   */
  @Test
  @DisplayName("report·confirm 지시는 챗 답의 애매한 완료·되돌림·담당·완료 처리 빈틈을 막는다(WP-2378)")
  void reportChatAnswerGuards() {
    WorkflowModel.Node reportNode = node("report");
    String report = reportNode.instructions();
    String confirm = node("confirm").instructions();
    // 챗 답(answered)으로 돌아온 재진입 표 줄 — 아래 단언이 함께 쓴다
    List<String> answeredRows =
        report.lines().filter(l -> l.contains("결과 `answered` 로 돌아왔고")).toList();

    assertThat(report)
        .contains("끝낼까요")
        .contains("[풀테스트 실패] 돌려보냄")
        .contains("직접 완료로 바꿔")
        .contains("assigneeRequired");
    assertThat(report).doesNotContain("선택지");
    // accept 예 줄에는 읽었다·괜찮다 뜻뿐인 말이 들어가면 안 된다
    String acceptRow = answeredRows.stream().filter(l -> l.contains("끝내")).findFirst().orElse("");
    assertThat(acceptRow).isNotEmpty().doesNotContain("좋아요").doesNotContain("확인했어요");
    // 챗 답으로 되돌아온 모든 줄은 되돌림 확인을 먼저 한다
    assertThat(answeredRows).isNotEmpty().allMatch(l -> l.contains("되돌림 확인"));
    // keep 기준과 다른 담당을 보내면 거절되므로 rework 는 keep 그대로
    assertThat(reportNode.outcomes().get("rework").assignTo()).isEqualTo("keep");
    assertThat(confirm).contains("끝낼지 다시 묻고,");
    // 단추는 report 로 돌아오지 않으므로 재진입은 챗 글뿐이고, 첫 줄은 answered 로 돌아온 경우를 비켜 간다
    assertThat(report).contains("단추를 누르면 실행이 report 로 돌아오지 않는다");
    assertThat(report).contains("결과 `answered` 로 돌아온 것이 아니고");
    // 「확인했어요」는 accept 가 아니라 ask(끝낼지 묻기)로 가고, 「끝낼까요?」 꼬리는 그 경우에만 붙는다
    assertThat(
            report
                .lines()
                .filter(l -> l.contains("「확인했어요」") && l.contains("ask`(끝낼지 묻기)"))
                .toList())
        .isNotEmpty();
    assertThat(report)
        .contains("꼬리는 이 경우에만 붙인다")
        .contains("ask`(무엇을 고칠지 묻기)")
        .contains("ask`(돌려보낼지 묻기)");
    // 그 밖의 글 줄: 고침이 애매하면 늘 돌려보낼지 묻기(물음의 답은 함께), 의견뿐인 글도 갈 결과(ask 답한 뒤)가 있다
    assertThat(
            answeredRows.stream()
                .filter(
                    l ->
                        l.contains("그 밖의 글")
                            && l.contains("늘 `ask`(돌려보낼지 묻기)")
                            && l.contains("의견·감상뿐"))
                .toList())
        .hasSize(1);
    assertThat(report.lines().filter(l -> l.contains("끝낼까요?")).toList()).hasSize(1);
  }

  /**
   * 개발은 하위 작업의 PR 을 올릴 때 그 하위 키를 선택 출력 subtaskKey 로 남긴다 — 리뷰가 이번 PR 의 완료 기준을 그 하위에서 읽는다. 하위 작업이 아닌
   * 이슈는 내지 않으므로 꼭 냄이 아니다(WP-2375, 운영 v17).
   */
  @Test
  @DisplayName("develop 는 선택 출력 subtaskKey(string, 꼭 냄 아님)를 가진다(WP-2375)")
  void developSubtaskKeyOutput() {
    assertOutput("develop", "subtaskKey", "string", false);
  }

  /**
   * 하위 작업의 PR 을 머지했는데 남은 하위가 있으면 review 는 결과 next 로 같은 개발자에게 다음 하위를 돌려보낸다. 왜 developer·의견 필수: 처음
   * 방문처럼 keep 이 비지 않게 하고, 남은 하위 목록을 이동 의견으로 남긴다(WP-2375, 운영 v17).
   */
  @Test
  @DisplayName("review 의 next 결과는 develop 으로 developer 에게, 의견 필수로 간다(WP-2375)")
  void reviewNextGoesBackToDeveloper() {
    WorkflowModel.Outcome next = node("review").outcomes().get("next");

    assertThat(next).as("review.next").isNotNull();
    assertThat(next.to()).isEqualTo("develop");
    assertThat(next.assignTo()).isEqualTo("developer");
    assertThat(next.requireComment()).isTrue();
  }

  /** 「AI 개발팀」 라벨로 시작한 이슈는 바로 개발이 아니라 분류부터 간다 — 누가·무엇을 할지 분류가 정한다(WP-2375, 운영 v17). */
  @Test
  @DisplayName("시작 규칙의 「AI 개발팀」 라벨 조건은 triage 로 간다(WP-2375)")
  void startLabelGoesToTriage() {
    WorkflowModel.Condition label =
        model.start().stream()
            .filter(c -> AI_TEAM_LABEL.equals(c.issueLabel()))
            .findFirst()
            .orElse(null);

    assertThat(label).as("start 의 issueLabel AI 개발팀").isNotNull();
    assertThat(label.to()).isEqualTo("triage");
  }

  /** 「AI 개발팀」 라벨을 달거나 그 라벨로 이슈를 만들면 실행이 시작된다 — 운영 v17 의 트리거를 저장소 정의도 가진다(WP-2375). */
  @Test
  @DisplayName("트리거에 「AI 개발팀」 라벨의 labelAdded·issueCreated 가 있다(WP-2375)")
  void triggersIncludeAiTeamLabel() {
    assertThat(model.triggers()).as("triggers").isNotNull();
    for (WorkflowModel.TriggerKind kind :
        List.of(WorkflowModel.TriggerKind.LABEL_ADDED, WorkflowModel.TriggerKind.ISSUE_CREATED)) {
      assertThat(model.triggers())
          .as("%s 트리거(라벨 AI 개발팀)", kind)
          .anyMatch(t -> t.kind() == kind && AI_TEAM_LABEL.equals(t.label()));
    }
  }

  /** 합쳐서 없어진 개발자 노드 키. 지시·공통 글이 이 키를 가리키면 펼친 지시가 끊긴 참조가 된다. */
  private static final List<String> REMOVED_NODES =
      List.of(
          "understand",
          "implement",
          "self_review",
          "squash",
          "live_verify",
          "open_pr",
          "followup_fix");

  @Test
  @DisplayName("지시·공통 글이 없어진 노드 이름을 가리키지 않는다")
  void noRemovedNodeReferences() {
    allTexts()
        .forEach(
            e -> {
              for (String k : REMOVED_NODES) {
                // 단어 경계로 키 전체만 잡는다(followup·review 같은 결과 이름은 걸리지 않는다)
                assertThat(e.getValue())
                    .as("%s 의 옛 노드 이름 %s", e.getKey(), k)
                    .doesNotContainPattern("\\b" + k + "\\b");
              }
            });
  }

  @Test
  @DisplayName("사용자 노드는 열세 개다(개발자 할당 노드가 분류·넘기기와 개발 사이에 있다)")
  void nodeSetIsThirteen() {
    Set<String> keys = new HashSet<>(model.nodes().keySet());
    keys.removeIf(k -> k.endsWith("_ask"));

    assertThat(keys)
        .containsExactlyInAnyOrder(
            "start",
            "triage",
            "assign",
            "plan",
            "plan_review",
            "plan_gate",
            "plan_ok",
            "handoff",
            "develop",
            "review",
            "report",
            "confirm",
            "done");
  }

  @Test
  @DisplayName("로컬 저장소를 만지는 노드는 local-repo 능력을 요구한다")
  void localRepoNodes() {
    for (String key : List.of("develop", "report", "review", "plan", "plan_review", "handoff")) {
      assertThat(node(key).requires()).as("%s 의 requires", key).contains("local-repo");
    }
  }

  @Test
  @DisplayName("파일 크기가 읽기 상한(256 KiB)보다 작다")
  void fitsSizeLimit() {
    assertThat(bytes.length).isLessThan(256 * 1024);
  }

  @Test
  @DisplayName("펼친 지시 합계가 검증기 상한(1,048,576자)보다 작고 실행기 몫 문구가 없다")
  void expandedInstructionsFitLimit() {
    int total = 0;
    for (WorkflowModel.Node n : model.nodes().values()) {
      String text = n.instructions() == null ? "" : n.instructions();
      total += text.length();
      for (String word : FORBIDDEN) {
        assertThat(text).as("%s 지시의 '%s'", n.key(), word).doesNotContain(word);
      }
    }
    assertThat(total).isLessThan(EXPANDED_LIMIT);
  }

  @Test
  @DisplayName("develop 지시에 6단계와 리뷰 후속·풀테스트 실패 고치기 절이 이 순서로 있다")
  void developStepsInOrder() {
    String text = node("develop").instructions();
    int last = -1;
    for (String heading :
        List.of(
            "1. **이해·설계**",
            "2. **구현**",
            "3. **자체 리뷰**",
            "4. **커밋 합치기**",
            "5. **라이브 검증**",
            "6. **PR 올리기**",
            "#### 리뷰 후속 고치기",
            "#### 풀테스트 실패 고치기")) {
      int at = text.indexOf(heading);
      assertThat(at).as("develop 지시의 '%s' 위치", heading).isGreaterThan(last);
      last = at;
    }
  }

  @Test
  @DisplayName("공통 문구는 shared 글에 있고, 모든 agent_task 는 common 을 use 한다")
  void commonSharedUsedByEveryAgentTask() {
    // 펼친 지시에 shared 글이 들어가는 것은 파서가 보장하므로 글은 한 번, 노드는 use 만 본다
    COMMON_MARKERS.forEach(
        (name, markers) -> assertContainsAll("shared " + name, model.shared().get(name), markers));
    // 목록 항목이 앞 문장에 붙지 않았다(줄바꿈이 빠진 편집을 잡는다). shared 와 노드 지시 모두 본다
    allTexts()
        .forEach(
            e ->
                assertThat(e.getValue())
                    .as("%s 의 목록 줄바꿈", e.getKey())
                    .doesNotContainPattern("\\S {2,}- \\S"));
    for (WorkflowModel.Node n : agentTasks()) {
      assertThat(n.use()).as("%s 의 use", n.key()).containsAll(COMMON_SHARED);
    }
    // 개발·리뷰는 개발 규칙(code)을 함께 받는다
    for (String key : DEV_NODES) {
      assertThat(node(key).use()).as("%s 의 use", key).contains("code");
    }
  }

  @Test
  @DisplayName("펼친 노드 지시에 필수 문구가 남아 있다(공용 지시가 빠지거나 요약되지 않았다)")
  void nodeInstructions_keepMarkers() {
    for (String key : DEV_NODES) {
      assertContainsAll(key + " 지시", node(key).instructions(), DEV_MARKERS);
    }
    NODE_MARKERS.forEach(
        (key, markers) -> assertContainsAll(key + " 지시", node(key).instructions(), markers));
  }

  @Test
  @DisplayName("노드 지시가 서버가 거절하는 상태 보고(INPUT_REQUIRED·REVIEW·COMPLETED·CANCELED·REJECTED)를 시키지 않는다")
  void noMoveOnlyStateReports() {
    for (WorkflowModel.Node n : agentTasks()) {
      for (String state : MOVE_ONLY_STATES) {
        // 따옴표 종류·띄어쓰기에 상관없이 state: 'X' 형태의 보고 시킴을 잡는다
        assertThat(n.instructions())
            .as("%s 지시의 state %s", n.key(), state)
            .doesNotContainPattern("state\\s*:\\s*[\"'`]?" + state);
      }
    }
  }

  /**
   * review 에서 처음 들어가는 노드로 가는 결과는 keep 이 아니다 — merged 는 report, followup 은 develop 이지만 둘 다 developer
   * 로 넘긴다. 왜: keep 의 기준은 「멈추는 노드의 가장 최근 담당」이라 처음 방문이면 비어 ASSIGNEE_REQUIRED 로 거절된다(최종 리뷰 C2).
   */
  @Test
  @DisplayName("review 의 merged·followup 결과는 keep 이 아니라 developer 로 넘긴다")
  void reviewFirstVisitOutcomesAreNotKeep() {
    WorkflowModel.Node review = node("review");

    for (String outcome : List.of("merged", "followup")) {
      assertThat(review.outcomes().get(outcome).assignTo())
          .as("review.%s", outcome)
          .isEqualTo("developer");
    }
  }

  /**
   * 머지 없이 닫힌 PR 을 owner 가 「그만」으로 답하면 review 에서 끝낼 길이 있다. 왜: 없으면 ask → answered 로 review 에 돌아와 같은 닫힌
   * PR 을 다시 묻는 고리가 된다(code-review 가 잡은 빈틈). 지시 문구가 아니라 그래프의 결과로 단언한다.
   */
  @Test
  @DisplayName("review 는 닫힌 PR 을 끝낼 결과 drop(의견 필수)을 가진다")
  void reviewHasDropOutcome() {
    WorkflowModel.Outcome drop = node("review").outcomes().get("drop");

    assertThat(drop).as("review.drop").isNotNull();
    assertThat(drop.to()).isEqualTo("done");
    assertThat(drop.requireComment()).isTrue();
  }

  @Test
  @DisplayName("triage 는 「진행 안 함」 갈래로 끝낼 결과 drop(의견 필수)을 가진다")
  void triageHasDropOutcome() {
    WorkflowModel.Outcome drop = node("triage").outcomes().get("drop");

    assertThat(drop).as("triage.drop").isNotNull();
    assertThat(drop.to()).isEqualTo("done");
    assertThat(drop.requireComment()).isTrue();
  }

  /**
   * 개발자 할당은 가용성 조회(assignable·activeWorkCount)와 맡을 수 있는 난이도(maxDifficulty)로 고른다 — 열린 이슈 수를
   * list_issues 로 세거나 에이전트 종류 표(Claude/그 외)로 가르지 않는다(WP-2248·WP-2245).
   */
  @Test
  @DisplayName("개발자 할당은 가용성·난이도로 고르고 열린 이슈 수나 에이전트 종류 표를 쓰지 않는다(WP-2248·WP-2245)")
  void developerPick_usesAvailabilityNotOpenIssueCount() {
    String text = node("assign").instructions();

    assertThat(text).contains("get_agent_availability").contains("maxDifficulty");
    // 옛 방식: assignee 별 list_issues 로 맡은 이슈를 세던 문구
    assertThat(text).doesNotContain("list_issues");
    // 옛 표: Claude 에이전트·그 외 에이전트로 맡길 이슈를 가르던 문구
    assertThat(text).doesNotContain("Claude 에이전트").doesNotContain("그 외 에이전트");
    // 옛 규칙: get_member 의 자리(slots)로 고르고 끝나지 않은 이슈 수로 비교하던 문구
    assertThat(text).doesNotContain("`get_member` 가 자리");
    assertThat(text).doesNotContain("끝나지 않은 이슈가 가장 적은");
  }

  /**
   * 이슈 난이도는 분류·넘기기 중 가장 최근에 쓴 값이다 — context 는 노드마다 지난 출력을 남겨, 넘기기 값을 늘 먼저 읽으면 넘기기 뒤 다시 분류한 새 값을 옛
   * 넘기기 값이 이긴다. 값이 없어 MID 로 볼 때는 이동 의견에 적어 조용히 넘기지 않는다(WP-2245 리뷰 후속).
   */
  @Test
  @DisplayName("개발자 할당은 가장 최근에 쓴 난이도를 쓰고, 없으면 MID 로 본다고 이동 의견에 적는다(WP-2245 리뷰 후속)")
  void developerPick_usesLatestDifficultyAndNotesMissing() {
    String text = node("assign").instructions();

    assertThat(text).contains("가장 최근에 쓴 `difficulty`").contains("마지막으로 지나간 노드");
    assertThat(text).contains("분류 난이도 없음 — MID 로 봄");
    // 분류 값도 그 분류가 실제로 냈을 때만 쓴다 — context 에 남은 앞 회차 값을 쓰지 않는다.
    assertThat(text).contains("가장 최근 `[분류]` 댓글에 `난이도 <값>` 이 있을 때만");
    // 「한 단계 낮은 AI 에게 맡김」 답은 낮춘 값으로 다시 고른다 — 난이도를 다시 정하면 같은 질문으로 돌아간다.
    assertThat(text).contains("출처 `낮춤`").contains("이슈 난이도 1~3으로 다시 정하지 않는다");
    // 옛 규칙: 넘기기 값을 늘 먼저 읽던 문구
    assertThat(text).doesNotContain("`difficulty` 출력(가장 최근 값), 없으면 분류");
  }

  /** 펼친 지시에는 shared 이름이 붙지 않으므로 글마다 제목을 달아 노드 지시의 「…」 참조가 가리킬 곳을 둔다(최종 리뷰 I2). */
  @Test
  @DisplayName("모든 shared 글은 「## 」 제목으로 시작한다")
  void sharedTextsStartWithHeading() {
    model
        .shared()
        .forEach((name, text) -> assertThat(text).as("shared %s", name).startsWith("## "));
  }

  /**
   * 차단 풀기는 「머지 뒤 이동」 한 곳에서 하고(승인 머지·호스트 머지 모두), 푼 쌍을 이동 의견에 남겨 풀테스트 되돌림 때 다시 건다(WP-2385 요청 1·8).
   */
  @Test
  @DisplayName("review 의 차단 풀기는 「머지 뒤 이동」 한 곳이고 되돌릴 때 복원한다(WP-2385)")
  void reviewUnblockInPostMergeMove() {
    String text = node("review").instructions();

    assertThat(text.split("### 머지 뒤 이동", -1)).as("머지 뒤 이동 소제목").hasSize(2);
    String section = text.substring(text.indexOf("### 머지 뒤 이동"));
    assertContainsAll(
        "머지 뒤 이동",
        section,
        List.of("같은 상위", "같은 에픽", "linked: false", "차단 풀기: <막던 키> → <풀린 키 목록>"));
    assertThat(text.split("linked: false", -1)).as("차단 풀기 지시는 한 곳").hasSize(2);
    assertThat(text)
        .contains("PR `MERGED` 이고 `승인한 HEAD:` 가 그 PR 의 `headRefOid`")
        .contains("PR `MERGED` 인데 내가 승인하지 않음");
    for (String row : List.of("PR `MERGED` 이고 `승인한 HEAD:`", "PR `MERGED` 인데 내가 승인하지 않음")) {
      String line = lineWith(text, row);
      assertThat(line).as(row).contains("「머지 뒤 이동」");
    }
    String rollback = text.substring(text.indexOf("#### 풀테스트 실패로 되돌린 이슈"));
    assertContainsAll(
        "풀테스트 되돌림",
        rollback,
        List.of("linked: true", "차단 풀기: ", "되돌린 PR", "줄만", "실행 이슈(부모)", "되살리지 않는다"));
    assertContainsAll(
        "notes 먼저",
        section,
        List.of("풀 쌍으로 정한다", "지우기 전에 notes", "먼저 적는다", "덮어쓰지 말고", "notes 줄도 없을 때만"));
  }

  /**
   * pr-list --search 결과는 제목 접두 또는 브랜치 이름이 정확히 같은 것만 쓴다 — WP-12 검색의 WP-123 을 거른다(WP-2385 요청 2·6).
   */
  @Test
  @DisplayName("pr-list 검색 결과는 정확히 같은 규칙으로만 쓴다(WP-2385)")
  void prListUsesExactMatchRule() {
    String rule = "브랜치(`headRefName`)가 `<타입>/<소문자 키>`·`<타입>/<소문자 키>-<n>` 와 정확히 같은";
    int seen = 0;
    for (var entry : (Iterable<Map.Entry<String, String>>) allTexts()::iterator) {
      for (String line : entry.getValue().split("\n")) {
        if (line.contains("gw-repo pr-list")) {
          seen++;
          assertThat(line).as("%s: %s", entry.getKey(), line).contains(rule);
        }
      }
    }
    assertThat(seen).as("pr-list 줄 수").isGreaterThanOrEqualTo(5);
    assertThat(node("review").instructions()).contains("정확히 같음");
  }

  /** handoff 의 먼저: 차단은 link_issues 로 걸고, 이미 걸린 쌍은 blockedBy 로 건너뛴다(WP-2385 요청 7). */
  @Test
  @DisplayName("handoff 는 먼저: 차단을 link_issues 로 걸고 이미 걸린 쌍은 건너뛴다(WP-2385)")
  void handoffBlocksWithLinkIssues() {
    String text = node("handoff").instructions();

    assertContainsAll(
        "handoff 차단",
        text,
        List.of(
            "link_issues",
            "issueKey: <먼저 끝날 하위>",
            "otherIssueKey: <이 하위>",
            "direction: blocks",
            "linked: true",
            "blockedBy"));
    assertThat(text).as("옛 차단 도구").doesNotContain("add_issue_relation");
  }

  /** 하위 키를 검색한 곳은 제목 검사도 그 키로 한다 — 하위 PR 이 제목으로 잡히게(WP-2385). */
  @Test
  @DisplayName("하위 키로 검색한 PR 은 제목도 하위 키로 검사한다(WP-2385)")
  void subtaskPrTitleUsesSearchedKey() {
    String develop = node("develop").instructions();
    assertThat(lineWith(develop, "**끝난 하위**"))
        .contains("제목이 `<하위 키> ` 로 시작")
        .doesNotContain("<이슈 키> ` 로 시작");
    String report = node("report").instructions();
    assertThat(lineWith(report, "하위 키마다 `gw-repo pr-list"))
        .contains("제목이 `<하위 키> ` 로 시작")
        .doesNotContain("<이슈 키> ` 로 시작");
    assertThat(lineWith(report, "이 이슈와 하위 작업의 머지된 PR("))
        .contains("제목이 `<키> ` 로 시작")
        .doesNotContain("<이슈 키> ` 로 시작");
  }

  /** text 에서 needle 이 든 첫 줄을 낸다. */
  private static String lineWith(String text, String needle) {
    return text.lines().filter(l -> l.contains(needle)).findFirst().orElseThrow();
  }
}
