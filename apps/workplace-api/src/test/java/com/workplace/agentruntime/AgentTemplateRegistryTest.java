package com.workplace.agentruntime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.agentruntime.dto.AgentTemplate;
import com.workplace.agentruntime.exception.InvalidAgentConfigException;
import com.workplace.agentruntime.service.AgentTemplateRegistry;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;

/**
 * WP-1246 실행 템플릿 레지스트리 단위 테스트 — YAML 파싱·시작 시 검증({@code load})과 실행 설정 검증({@code validateConfig}).
 * 스프링 컨텍스트 없이 순수 함수만 부른다.
 */
class AgentTemplateRegistryTest {

  private static final List<String> ALLOWED =
      List.of("docker.io/iacloudops/genia-works-agent-", "docker:");

  private static String resource(String name) throws IOException {
    return new String(
        new ClassPathResource("agent-templates/" + name).getInputStream().readAllBytes(),
        StandardCharsets.UTF_8);
  }

  private static AgentTemplate claudeCode() throws IOException {
    return AgentTemplateRegistry.load(List.of(resource("claude-code.yaml")), ALLOWED, "dev").get(0);
  }

  /** 최소 SERVER 템플릿 YAML — 검증 실패 케이스를 한 줄씩 바꿔 만들 때 바탕으로 쓴다. */
  private static String yaml(String name, String kind, String extra) {
    return "name: "
        + name
        + "\nversion: \"1\"\nkind: "
        + kind
        + "\ncard: { title: T, description: D }\n"
        + extra;
  }

  /**
   * claude-code.yaml(WP-1542) — 추론 강도(effort) 선택 칸. model 과 queue 사이에 있고, 선택지는 low~max 공통 값, 기본
   * high 다. 선택지 밖 값은 막는다.
   */
  @Test
  void load_whenClaudeCodeTemplate_hasEffortField() throws IOException {
    AgentTemplate t = claudeCode();

    assertThat(t.config())
        .extracting(AgentTemplate.ConfigField::key)
        .containsExactly("model", "effort", "queue");
    AgentTemplate.ConfigField effort = t.config().get(1);
    assertThat(effort.label()).isEqualTo("추론 강도");
    assertThat(effort.type()).isEqualTo("select");
    assertThat(effort.required()).isTrue();
    assertThat(effort.options())
        .extracting(AgentTemplate.Option::value)
        .containsExactly("low", "medium", "high", "xhigh", "max");
    assertThat(effort.defaultValue()).isEqualTo("high");

    assertThat(AgentTemplateRegistry.validateConfig(t, Map.of())).containsEntry("effort", "high");
    assertThatThrownBy(() -> AgentTemplateRegistry.validateConfig(t, Map.of("effort", "ultra")))
        .isInstanceOf(InvalidAgentConfigException.class);
  }

  /** claude-code.yaml 의 모든 필드를 읽어 낸다. */
  @Test
  void load_whenValid_parsesAllFields() throws IOException {
    AgentTemplate t = claudeCode();

    assertThat(t.name()).isEqualTo("claude-code");
    assertThat(t.kind()).isEqualTo("WORKSPACE");
    assertThat(t.image()).isEqualTo("docker.io/iacloudops/genia-works-agent-claude-code:latest");
    assertThat(t.requires()).containsExactly("claude", "repo");
    assertThat(t.config()).hasSize(3);
    AgentTemplate.ConfigField model = t.config().get(0);
    assertThat(model.key()).isEqualTo("model");
    assertThat(model.type()).isEqualTo("select");
    assertThat(model.options())
        .extracting(AgentTemplate.Option::value)
        .containsExactly("opus", "sonnet");
    assertThat(model.defaultValue()).isEqualTo("opus");
    assertThat(model.required()).isTrue();
    AgentTemplate.ConfigField queue = t.config().get(2);
    assertThat(queue.key()).isEqualTo("queue");
    assertThat(queue.type()).isEqualTo("text");
    assertThat(queue.defaultValue()).isEqualTo("AI 개발팀");
    assertThat(queue.required()).isFalse();
    assertThat(t.resources())
        .isEqualTo(new AgentTemplate.Resources("2", "4Gi", "8", "16Gi", "50Gi"));
    assertThat(t.sidecars()).hasSize(1);
    assertThat(t.sidecars().get(0).name()).isEqualTo("dind");
    assertThat(t.sidecars().get(0).privileged()).isTrue();
    assertThat(t.plugins()).hasSize(6); // 언어 서버 플러그인 2개를 뺐다(WP-2648)
  }

  /**
   * claude-code-deploy.yaml(WP-2146) — 배포 담당 AI 용. 이미지·계정·모델 칸은 claude-code 와 같고, 특권 dind 사이드카가 없으며
   * 자원이 작고, 대기열 라벨 기본값이 없어 담당자 없는 개발 이슈를 가져가지 않는다. 배포가 겹치지 않게 동시 진행 기본은 1 이다.
   */
  @Test
  void load_whenClaudeCodeDeployTemplate_hasNoDindSmallResourcesAndNoQueueDefault()
      throws IOException {
    AgentTemplate t =
        AgentTemplateRegistry.load(List.of(resource("claude-code-deploy.yaml")), ALLOWED, "0.9.103")
            .get(0);

    assertThat(t.name()).isEqualTo("claude-code-deploy");
    assertThat(t.kind()).isEqualTo("WORKSPACE");
    assertThat(t.card().title()).isEqualTo("Claude Code (배포)");
    assertThat(t.image()).isEqualTo("docker.io/iacloudops/genia-works-agent-claude-code:0.9.103");
    assertThat(t.requires()).containsExactly("claude", "repo");
    assertThat(t.config())
        .extracting(AgentTemplate.ConfigField::key)
        .containsExactly("model", "effort", "queue");
    assertThat(t.config().get(2).defaultValue()).isNull();
    assertThat(t.sidecars()).isEmpty();
    assertThat(t.resources())
        .isEqualTo(new AgentTemplate.Resources("500m", "1Gi", "2", "4Gi", "10Gi"));
    assertThat(t.plugins()).extracting(AgentTemplate.Plugin::name).containsExactly("genia-works");
    assertThat(t.slotLimit()).isEqualTo(1);
  }

  /** 템플릿 slotLimit(WP-1754) — 1~20 안의 값과 생략(기본 5)은 읽히고, 0·음수·21 은 읽을 때 실패한다(WP-2239). */
  @Test
  void load_whenSlotLimit_acceptsOnlyAllowedValues() {
    assertThat(
            AgentTemplateRegistry.load(List.of(yaml("a", "SERVER", "")), ALLOWED, "dev")
                .get(0)
                .slotLimit())
        .isEqualTo(5);
    for (int ok : new int[] {1, 2, 3, 5, 7, 10, 20}) {
      AgentTemplate t =
          AgentTemplateRegistry.load(
                  List.of(yaml("a", "SERVER", "slotLimit: " + ok + "\n")), ALLOWED, "dev")
              .get(0);
      assertThat(t.slotLimit()).isEqualTo(ok);
    }
    for (int bad : new int[] {0, -1, 21}) {
      assertThatThrownBy(
              () ->
                  AgentTemplateRegistry.load(
                      List.of(yaml("a", "SERVER", "slotLimit: " + bad + "\n")), ALLOWED, "dev"))
          .isInstanceOf(IllegalStateException.class)
          .hasMessageContaining("slotLimit");
    }
  }

  /** 옛 요구 이름 github 는 repo 와 같은 뜻으로 읽고, 둘이 함께 있으면 하나로 합친다(WP-1268). */
  @Test
  void load_whenRequiresUsesLegacyGithub_normalizesToRepo() {
    AgentTemplate legacy =
        AgentTemplateRegistry.load(
                List.of(yaml("a", "SERVER", "requires: [claude, github]\n")), ALLOWED, "dev")
            .get(0);
    assertThat(legacy.requires()).containsExactly("claude", "repo");

    AgentTemplate both =
        AgentTemplateRegistry.load(
                List.of(yaml("b", "SERVER", "requires: [github, repo]\n")), ALLOWED, "dev")
            .get(0);
    assertThat(both.requires()).containsExactly("repo");
  }

  /** 이미지 태그 자리표시는 API 릴리스 버전으로 채운다 — 같은 릴리스로 빌드된 작업 공간 이미지를 가리키게. */
  @Test
  void load_whenAppVersionGiven_fillsImageTag() throws IOException {
    AgentTemplate t =
        AgentTemplateRegistry.load(List.of(resource("claude-code.yaml")), ALLOWED, "0.9.40").get(0);

    assertThat(t.image()).isEqualTo("docker.io/iacloudops/genia-works-agent-claude-code:0.9.40");
  }

  /**
   * 릴리스가 고정한 이미지(저장소@digest)가 있으면 API 버전 대신 그것을 쓴다 — API 이미지가 다시 빌드되지 않은 릴리스에서도 AI Pod 가 그 릴리스의 작업
   * 공간 이미지를 받게. 고정 이미지가 없는 저장소는 API 버전 태그 그대로다.
   */
  @Test
  void load_whenPinnedImageGiven_usesDigestOverAppVersion() throws IOException {
    String pinned = "docker.io/iacloudops/genia-works-agent-opencode@sha256:" + "a".repeat(64);

    List<AgentTemplate> all =
        AgentTemplateRegistry.load(
            List.of(resource("opencode.yaml"), resource("claude-code.yaml")),
            ALLOWED,
            "0.9.51",
            List.of(pinned, "@없는-값은-무시"));

    assertThat(all)
        .extracting(AgentTemplate::image)
        .containsExactlyInAnyOrder(
            pinned, "docker.io/iacloudops/genia-works-agent-claude-code:0.9.51");
  }

  /**
   * 고정 값이 @ 없는 태그 이미지이거나, 저장소 이름이 템플릿과 어긋나면(레지스트리 접두 없음 등) 바꾸지 않고 버전 태그를 그대로 둔다 — 엉뚱한 이미지 문자열을 만들지
   * 않는다.
   */
  @Test
  void load_whenPinnedImageMalformedOrMismatched_keepsVersionTag() throws IOException {
    AgentTemplate t =
        AgentTemplateRegistry.load(
                List.of(resource("opencode.yaml")),
                ALLOWED,
                "0.9.51",
                List.of(
                    "docker.io/iacloudops/genia-works-agent-opencode:0.9.53",
                    "iacloudops/genia-works-agent-opencode@sha256:" + "b".repeat(64)))
            .get(0);

    assertThat(t.image()).isEqualTo("docker.io/iacloudops/genia-works-agent-opencode:0.9.51");
  }

  /** 로컬·테스트(버전 dev·없음)는 latest 태그 — 존재하지 않는 dev 태그를 가리키지 않게. */
  @Test
  void load_whenDevOrBlankVersion_fallsBackToLatest() throws IOException {
    for (String v : new String[] {"dev", "", null}) {
      AgentTemplate t =
          AgentTemplateRegistry.load(List.of(resource("claude-code.yaml")), ALLOWED, v).get(0);
      assertThat(t.image()).endsWith(":latest");
    }
  }

  /** 번들된 템플릿(default·claude-code·claude-code-deploy·genia-code·codex·opencode)이 모두 검증을 통과한다. */
  @Test
  void load_whenBundledTemplates_allPass() throws IOException {
    List<AgentTemplate> all =
        AgentTemplateRegistry.load(
            List.of(
                resource("default.yaml"),
                resource("claude-code.yaml"),
                resource("claude-code-deploy.yaml"),
                resource("genia-code.yaml"),
                resource("codex.yaml"),
                resource("opencode.yaml")),
            ALLOWED,
            "dev");

    assertThat(all)
        .extracting(AgentTemplate::name)
        .containsExactly(
            "claude-code", "claude-code-deploy", "codex", "default", "genia-code", "opencode");
    assertThat(all.stream().filter(t -> t.name().equals("default")).findFirst().get().kind())
        .isEqualTo("SERVER");
  }

  /**
   * genia-code.yaml(WP-1296) — Gen:iA 로그인 계정(genia)·저장소 토큰을 요구하는 작업 공간 템플릿. 플러그인은 이미지에 굳힌 것을 쓰므로
   * 없고, 모델 기본값은 사용자가 정한 qwen3.8-27b-fp8 이다.
   */
  @Test
  void load_whenGeniaCodeTemplate_parsesGeniaAccountAndModels() throws IOException {
    AgentTemplate t =
        AgentTemplateRegistry.load(List.of(resource("genia-code.yaml")), ALLOWED, "0.9.40").get(0);

    assertThat(t.name()).isEqualTo("genia-code");
    assertThat(t.kind()).isEqualTo("WORKSPACE");
    assertThat(t.card().title()).isEqualTo("Gen:iA Code");
    assertThat(t.image()).isEqualTo("docker.io/iacloudops/genia-works-agent-genia-code:0.9.40");
    assertThat(t.requires()).containsExactly("genia", "repo");
    assertThat(t.account()).isEqualTo("genia");
    assertThat(t.plugins()).isEmpty();
    assertThat(t.sidecars()).extracting(AgentTemplate.Sidecar::name).containsExactly("dind");
    AgentTemplate.ConfigField model = t.config().get(0);
    assertThat(model.key()).isEqualTo("model");
    assertThat(model.options())
        .extracting(AgentTemplate.Option::value)
        .containsExactly("minimax-m2.7", "gpt-6-luna", "mimo-v2.6-flash", "qwen3.8-27b-fp8");
    assertThat(model.defaultValue()).isEqualTo("qwen3.8-27b-fp8");
  }

  /**
   * codex.yaml(WP-1297) — ChatGPT 로그인 계정(chatgpt)·저장소 토큰을 요구하는 작업 공간 템플릿. 모델은 Pod 가 보고한 계정 목록에서 고르고
   * (optionsFrom), 보고 전 기본 선택지는 gpt-6-luna·gpt-6-sol 이다. 추론 강도는 정적 선택지다.
   */
  @Test
  void load_whenCodexTemplate_parsesChatgptAccountModelsAndEffort() throws IOException {
    AgentTemplate t =
        AgentTemplateRegistry.load(List.of(resource("codex.yaml")), ALLOWED, "0.9.48").get(0);

    assertThat(t.name()).isEqualTo("codex");
    assertThat(t.kind()).isEqualTo("WORKSPACE");
    assertThat(t.card().title()).isEqualTo("Codex");
    assertThat(t.image()).isEqualTo("docker.io/iacloudops/genia-works-agent-codex:0.9.48");
    assertThat(t.requires()).containsExactly("chatgpt", "repo");
    assertThat(t.account()).isEqualTo("chatgpt");
    assertThat(t.plugins()).isEmpty();
    assertThat(t.sidecars()).extracting(AgentTemplate.Sidecar::name).containsExactly("dind");
    assertThat(t.config())
        .extracting(AgentTemplate.ConfigField::key)
        .containsExactly("model", "effort", "queue");
    AgentTemplate.ConfigField model = t.config().get(0);
    assertThat(model.optionsFrom()).isEqualTo("account-models");
    assertThat(model.options())
        .extracting(AgentTemplate.Option::value)
        .containsExactly("gpt-6-luna", "gpt-6-sol");
    assertThat(model.defaultValue()).isEqualTo("gpt-6-luna");
    AgentTemplate.ConfigField effort = t.config().get(1);
    assertThat(effort.options())
        .extracting(AgentTemplate.Option::value)
        .containsExactly("low", "medium", "high", "xhigh", "max");
    assertThat(effort.defaultValue()).isEqualTo("high");

    // 계정 모델 칸은 보고된 목록 밖 slug 도 꼴만 맞으면 받고, 추론 강도는 선택지 밖 값을 막는다.
    assertThat(AgentTemplateRegistry.validateConfig(t, Map.of("model", "gpt-6.1-sol")))
        .containsEntry("model", "gpt-6.1-sol")
        .containsEntry("effort", "high")
        .containsEntry("queue", "AI 개발팀");
    assertThatThrownBy(() -> AgentTemplateRegistry.validateConfig(t, Map.of("effort", "ultra")))
        .isInstanceOf(InvalidAgentConfigException.class);
  }

  /**
   * antigravity.yaml(WP-2902) — Gemini 로그인 계정(gemini)·저장소 토큰을 요구하는 작업 공간 템플릿. 추론 강도가 모델 이름에 붙어 있어
   * effort 칸이 없고, 모델은 Pod 가 보고한 목록에서 고른다(optionsFrom).
   */
  @Test
  void antigravityTemplate_requiresGeminiAccount() throws IOException {
    AgentTemplate t =
        AgentTemplateRegistry.load(List.of(resource("antigravity.yaml")), ALLOWED, "0.9.110")
            .get(0);

    assertThat(t.name()).isEqualTo("antigravity");
    assertThat(t.kind()).isEqualTo("WORKSPACE");
    assertThat(t.card().title()).isEqualTo("Antigravity");
    assertThat(t.image()).contains("genia-works-agent-antigravity:");
    assertThat(t.requires()).containsExactly("gemini", "repo");
    assertThat(t.account()).isEqualTo("gemini");
    assertThat(t.plugins()).isEmpty();
    assertThat(t.sidecars()).extracting(AgentTemplate.Sidecar::name).containsExactly("dind");
    assertThat(t.config())
        .extracting(AgentTemplate.ConfigField::key)
        .containsExactly("model", "queue");
    AgentTemplate.ConfigField model = t.config().get(0);
    assertThat(model.optionsFrom()).isEqualTo("account-models");
    assertThat(model.defaultValue()).isEqualTo("gemini-4-neon-high");
    // WP-3013 — 보고가 오기 전의 기본 선택지는 agy models 19개, 이 순서 그대로
    assertThat(model.options())
        .extracting(AgentTemplate.Option::value)
        .containsExactly(
            "gemini-4-neon-high",
            "gemini-4-neon-xhigh",
            "gemini-4-neon-medium",
            "gemini-4-neon-low",
            "gemini-4-carbon-medium",
            "gemini-4-carbon-high",
            "gemini-4-carbon-low",
            "gemini-4-hydrogen-high",
            "gemini-4-hydrogen-xhigh",
            "gemini-4-hydrogen-medium",
            "gemini-4-hydrogen-low",
            "gemini-pro-orchestrator-neon",
            "gemini-pro-orchestrator",
            "claude-opus-5-5-low",
            "claude-opus-5-5-medium",
            "claude-opus-5-5-high",
            "claude-sonnet-5-5-low",
            "claude-sonnet-5-5-medium",
            "claude-sonnet-5-5-high");
    assertThat(model.options().get(0).label()).isEqualTo("Gemini 4 Neon (High)");
    assertThat(model.options().get(12).label()).isEqualTo("Orchestrator (Carbon)");
  }

  /**
   * opencode.yaml(WP-1410) — OpenAI 호환 연결(opencode)·저장소 토큰을 요구하는 작업 공간 템플릿. 모델 칸 기본값은 「연결에 지정한
   * 모델」(auto)이고, 칸을 열면 서버의 실시간 모델 목록(optionsFrom)에서 providerId/modelId 로 고른다.
   */
  @Test
  void load_whenOpencodeTemplate_parsesOpencodeAccountAndAutoModel() throws IOException {
    AgentTemplate t =
        AgentTemplateRegistry.load(List.of(resource("opencode.yaml")), ALLOWED, "0.9.51").get(0);

    assertThat(t.name()).isEqualTo("opencode");
    assertThat(t.kind()).isEqualTo("WORKSPACE");
    assertThat(t.card().title()).isEqualTo("OpenCode");
    assertThat(t.image()).isEqualTo("docker.io/iacloudops/genia-works-agent-opencode:0.9.51");
    assertThat(t.requires()).containsExactly("opencode", "repo");
    assertThat(t.account()).isEqualTo("opencode");
    assertThat(t.plugins()).isEmpty();
    assertThat(t.sidecars()).extracting(AgentTemplate.Sidecar::name).containsExactly("dind");
    assertThat(t.config())
        .extracting(AgentTemplate.ConfigField::key)
        .containsExactly("model", "queue");
    AgentTemplate.ConfigField model = t.config().get(0);
    assertThat(model.optionsFrom()).isEqualTo("account-models");
    assertThat(model.options()).extracting(AgentTemplate.Option::value).containsExactly("auto");
    assertThat(model.defaultValue()).isEqualTo("auto");

    // auto 도, 실시간 목록에서 고른 providerId/modelId 도 꼴 검증을 통과한다.
    assertThat(AgentTemplateRegistry.validateConfig(t, Map.of()))
        .containsEntry("model", "auto")
        .containsEntry("queue", "AI 개발팀");
    assertThat(AgentTemplateRegistry.validateConfig(t, Map.of("model", "vllm/qwen3-32b")))
        .containsEntry("model", "vllm/qwen3-32b");
  }

  /** 허용 레지스트리 밖 이미지는 시작 실패. */
  @Test
  void load_whenImageNotAllowed_throws() {
    String y =
        yaml("x", "WORKSPACE", "image: docker.io/evil/x\nresources: { cpuRequest: \"1\" }\n");

    assertThatThrownBy(() -> AgentTemplateRegistry.load(List.of(y), ALLOWED, "dev"))
        .isInstanceOf(IllegalStateException.class);
  }

  /** 같은 이름의 템플릿이 둘이면 시작 실패. */
  @Test
  void load_whenDuplicateName_throws() {
    String a = yaml("dup", "SERVER", "");
    String b = yaml("dup", "SERVER", "");

    assertThatThrownBy(() -> AgentTemplateRegistry.load(List.of(a, b), ALLOWED, "dev"))
        .isInstanceOf(IllegalStateException.class);
  }

  /** 선택지 없는 select 칸은 시작 실패. */
  @Test
  void load_whenSelectWithoutOptions_throws() {
    String y = yaml("x", "SERVER", "config:\n  - { key: m, label: M, type: select }\n");

    assertThatThrownBy(() -> AgentTemplateRegistry.load(List.of(y), ALLOWED, "dev"))
        .isInstanceOf(IllegalStateException.class);
  }

  /** 작업 공간 템플릿에 이미지가 없으면 시작 실패. */
  @Test
  void load_whenWorkspaceKindWithoutImage_throws() {
    String y = yaml("x", "WORKSPACE", "resources: { cpuRequest: \"1\" }\n");

    assertThatThrownBy(() -> AgentTemplateRegistry.load(List.of(y), ALLOWED, "dev"))
        .isInstanceOf(IllegalStateException.class);
  }

  /** 키가 없으면 기본값으로 채워진다. */
  @Test
  void validateConfig_fillsDefaults() throws IOException {
    Map<String, String> out = AgentTemplateRegistry.validateConfig(claudeCode(), Map.of());

    assertThat(out)
        .containsEntry("model", "opus")
        .containsEntry("effort", "high")
        .containsEntry("queue", "AI 개발팀")
        .hasSize(3);
  }

  /** 선택 칸을 비워 보내면 기본값으로 되돌리지 않고 빈 값("")으로 남긴다(WP-1344). */
  @Test
  void validateConfig_whenOptionalBlank_staysEmpty() throws IOException {
    Map<String, String> out =
        AgentTemplateRegistry.validateConfig(claudeCode(), Map.of("model", "opus", "queue", ""));

    assertThat(out).containsEntry("model", "opus").containsEntry("queue", "");
  }

  /** 공백만 넣은 선택 칸도 다듬어 빈 값("")으로 남긴다. */
  @Test
  void validateConfig_whenOptionalWhitespace_staysEmpty() throws IOException {
    Map<String, String> out =
        AgentTemplateRegistry.validateConfig(claudeCode(), Map.of("queue", "  "));

    assertThat(out).containsEntry("queue", "");
  }

  /** 키 자체가 없는 선택 칸(정해 둔 적 없음)은 기본값으로 채운다. */
  @Test
  void validateConfig_whenOptionalMissing_usesDefault() throws IOException {
    Map<String, String> out =
        AgentTemplateRegistry.validateConfig(claudeCode(), Map.of("model", "opus"));

    assertThat(out).containsEntry("queue", "AI 개발팀");
  }

  /** 필수 칸(model)을 비우면 기존대로 기본값(opus)이 들어간다. */
  @Test
  void validateConfig_whenRequiredBlank_usesDefault() throws IOException {
    Map<String, String> out =
        AgentTemplateRegistry.validateConfig(claudeCode(), Map.of("model", ""));

    assertThat(out).containsEntry("model", "opus");
  }

  /** 선택(비필수) select 칸을 비워 보내면 예전대로 기본값(없으면 키를 뺀다) — 저장값은 늘 선택지 중 하나. */
  @Test
  void validateConfig_whenOptionalSelectBlank_usesDefault() {
    AgentTemplate t =
        AgentTemplateRegistry.load(
                List.of(
                    yaml(
                        "x",
                        "SERVER",
                        "config:\n"
                            + "  - { key: a, label: A, type: select, default: p, options: [{ value: p, label: P }, { value: q, label: Q }] }\n"
                            + "  - { key: b, label: B, type: select, options: [{ value: p, label: P }] }\n")),
                ALLOWED,
                "dev")
            .get(0);

    Map<String, String> out = AgentTemplateRegistry.validateConfig(t, Map.of("a", "", "b", " "));

    assertThat(out).containsEntry("a", "p").doesNotContainKey("b");
  }

  /** 기본값이 빈 문자열인 필수 칸을 비워 보내면 빈 값으로 저장되지 않고 거부된다. */
  @Test
  void validateConfig_whenRequiredBlankAndDefaultBlank_throws() {
    AgentTemplate t =
        AgentTemplateRegistry.load(
                List.of(
                    yaml(
                        "x",
                        "SERVER",
                        "config:\n  - { key: q, label: 라벨, type: text, required: true, default: \"\" }\n")),
                ALLOWED,
                "dev")
            .get(0);

    assertThatThrownBy(() -> AgentTemplateRegistry.validateConfig(t, Map.of("q", "")))
        .isInstanceOf(InvalidAgentConfigException.class);
  }

  /** 템플릿에 없는 키는 거부. */
  @Test
  void validateConfig_whenUnknownKey_throws() throws IOException {
    AgentTemplate t = claudeCode();

    assertThatThrownBy(() -> AgentTemplateRegistry.validateConfig(t, Map.of("nope", "x")))
        .isInstanceOf(InvalidAgentConfigException.class);
  }

  /**
   * optionsFrom 이 없는 select(Gen:iA Code 모양)는 지금처럼 선택지 밖 값을 거부한다(WP-1405 회귀) — 계정 모델 목록을 쓰는 칸만
   * 너그러워진다.
   */
  @Test
  void validateConfig_whenPlainSelect_stillRejectsOffList() throws IOException {
    AgentTemplate t =
        AgentTemplateRegistry.load(List.of(resource("genia-code.yaml")), ALLOWED, "dev").get(0);

    assertThatThrownBy(() -> AgentTemplateRegistry.validateConfig(t, Map.of("model", "gpt")))
        .isInstanceOf(InvalidAgentConfigException.class);
  }

  /** optionsFrom 에 모르는 값을 적으면 시작 실패(WP-1405) — 오타가 조용히 정적 선택지로 떨어지지 않게. */
  @Test
  void load_whenOptionsFromUnknown_throws() {
    String y =
        yaml(
            "x",
            "SERVER",
            "config:\n  - { key: m, label: M, type: select, optionsFrom: nope, options: [{ value: a, label: A }] }\n");

    assertThatThrownBy(() -> AgentTemplateRegistry.load(List.of(y), ALLOWED, "dev"))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("optionsFrom");
  }

  /** optionsFrom 은 select 칸에만 적을 수 있다 — text 칸에 적으면 시작 실패(WP-1405). */
  @Test
  void load_whenOptionsFromOnText_throws() {
    String y =
        yaml(
            "x",
            "SERVER",
            "config:\n  - { key: m, label: M, type: text, optionsFrom: account-models }\n");

    assertThatThrownBy(() -> AgentTemplateRegistry.load(List.of(y), ALLOWED, "dev"))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("optionsFrom");
  }

  /**
   * claude-code 의 모델 칸은 계정 모델 목록(account-models)에서 선택지를 채운다. 정적 선택지는 별칭(최신) 두 개 — 목록을 못 받을 때의 기본.
   */
  @Test
  void load_whenClaudeCode_modelUsesAccountModels() throws IOException {
    AgentTemplate.ConfigField model = claudeCode().config().get(0);

    assertThat(model.optionsFrom()).isEqualTo("account-models");
    assertThat(model.options())
        .extracting(AgentTemplate.Option::label)
        .containsExactly("Opus(최신)", "Sonnet(최신)");
  }

  /** 계정 모델 칸은 선택지 밖 전체 id(목록에서 고른 실제 모델)도 받는다(WP-1405). */
  @Test
  void validateConfig_whenOptionsFrom_acceptsOffListId() throws IOException {
    for (String id : new String[] {"claude-opus-5-5", "claude-opus-5-5[1m]", "provider/model"}) {
      Map<String, String> out =
          AgentTemplateRegistry.validateConfig(claudeCode(), Map.of("model", id));
      assertThat(out).containsEntry("model", id);
    }
  }

  /** 계정 모델 칸의 기존 별칭 저장값(opus·sonnet)은 그대로 통과한다. */
  @Test
  void validateConfig_whenOptionsFrom_acceptsAlias() throws IOException {
    for (String alias : new String[] {"opus", "sonnet"}) {
      assertThat(AgentTemplateRegistry.validateConfig(claudeCode(), Map.of("model", alias)))
          .containsEntry("model", alias);
    }
  }

  /** 계정 모델 칸을 비우거나 공백만 보내면 기본값(opus)으로 채운다. */
  @Test
  void validateConfig_whenOptionsFromBlank_usesDefault() throws IOException {
    for (String blank : new String[] {"", "   "}) {
      assertThat(AgentTemplateRegistry.validateConfig(claudeCode(), Map.of("model", blank)))
          .containsEntry("model", "opus");
    }
  }

  /** 기본값 없는 필수 계정 모델 칸이 비면 거부. */
  @Test
  void validateConfig_whenOptionsFromBlankAndNoDefault_throws() {
    AgentTemplate t =
        AgentTemplateRegistry.load(
                List.of(
                    yaml(
                        "x",
                        "SERVER",
                        "config:\n  - { key: m, label: 모델, type: select, optionsFrom: account-models, required: true, options: [{ value: a, label: A }] }\n")),
                ALLOWED,
                "dev")
            .get(0);

    assertThatThrownBy(() -> AgentTemplateRegistry.validateConfig(t, Map.of("m", " ")))
        .isInstanceOf(InvalidAgentConfigException.class);
  }

  /** 모델 id 꼴이 아닌 값(가운데 공백·129자·개행·허용 밖 문자)은 거부 — settings.json·defaultModel 에 이상한 값이 들어가지 않게. */
  @Test
  void validateConfig_whenOptionsFromMalformed_throws() throws IOException {
    AgentTemplate t = claudeCode();
    for (String bad :
        new String[] {"claude opus", "a".repeat(129), "opus\nsonnet", "opus;rm", "모델"}) {
      assertThatThrownBy(() -> AgentTemplateRegistry.validateConfig(t, Map.of("model", bad)))
          .isInstanceOf(InvalidAgentConfigException.class)
          .hasMessageContaining("올바르지 않습니다");
    }
    // 128자는 경계 안이라 통과한다.
    assertThat(AgentTemplateRegistry.validateConfig(t, Map.of("model", "a".repeat(128))))
        .containsEntry("model", "a".repeat(128));
  }

  /** 기본값 없는 필수 text 칸이 비면 거부. */
  @Test
  void validateConfig_whenRequiredTextBlank_throws() {
    AgentTemplate t =
        AgentTemplateRegistry.load(
                List.of(
                    yaml(
                        "x",
                        "SERVER",
                        "config:\n  - { key: q, label: 라벨, type: text, required: true }\n")),
                ALLOWED,
                "dev")
            .get(0);

    assertThatThrownBy(() -> AgentTemplateRegistry.validateConfig(t, Map.of("q", "  ")))
        .isInstanceOf(InvalidAgentConfigException.class);
  }

  /** select 값은 앞뒤 공백을 지운 뒤 선택지와 비교한다 — text 칸처럼 다듬은 값으로 저장된다. */
  @Test
  void validateConfig_whenSelectValueHasSurroundingSpaces_acceptsTrimmed() throws IOException {
    Map<String, String> out =
        AgentTemplateRegistry.validateConfig(claudeCode(), Map.of("model", " sonnet "));

    assertThat(out).containsEntry("model", "sonnet");
  }

  /** requires 에 모르는 값(오타 등)이 있으면 시작 실패(WP-1296·1297). */
  @Test
  void load_whenUnknownRequirement_fails() {
    assertThatThrownBy(
            () ->
                AgentTemplateRegistry.load(
                    List.of(yaml("a", "SERVER", "requires: [claude, docker]\n")), ALLOWED, "dev"))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("docker");
  }

  /** AI 계정을 둘 요구하면 시작 실패 — 한 AI 의 활성 연결은 하나다. */
  @Test
  void load_whenTwoAccounts_fails() {
    assertThatThrownBy(
            () ->
                AgentTemplateRegistry.load(
                    List.of(yaml("a", "SERVER", "requires: [claude, chatgpt]\n")), ALLOWED, "dev"))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("하나만");
  }

  /** account 는 requires 에서 정해진다 — YAML 에 적으면 시작 실패. */
  @Test
  void load_whenAccountKeyWritten_fails() {
    assertThatThrownBy(
            () ->
                AgentTemplateRegistry.load(
                    List.of(yaml("a", "SERVER", "requires: [genia]\naccount: chatgpt\n")),
                    ALLOWED,
                    "dev"))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("account");
  }

  /** account — claude→anthropic, genia→genia, chatgpt→chatgpt, 계정 요구 없음→null. */
  @Test
  void account_isDerivedFromRequires() throws IOException {
    List<AgentTemplate> ts =
        AgentTemplateRegistry.load(
            List.of(
                yaml("g", "SERVER", "requires: [genia, repo]\n"),
                yaml("c", "SERVER", "requires: [chatgpt]\n"),
                yaml("n", "SERVER", "requires: [repo]\n")),
            ALLOWED,
            "dev");

    assertThat(claudeCode().account()).isEqualTo("anthropic");
    assertThat(ts)
        .extracting(AgentTemplate::name, AgentTemplate::account)
        .containsExactly(
            org.assertj.core.groups.Tuple.tuple("c", "chatgpt"),
            org.assertj.core.groups.Tuple.tuple("g", "genia"),
            org.assertj.core.groups.Tuple.tuple("n", null));
  }
}
