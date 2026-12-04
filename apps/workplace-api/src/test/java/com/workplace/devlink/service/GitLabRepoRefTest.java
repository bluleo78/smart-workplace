package com.workplace.devlink.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Optional;
import org.junit.jupiter.api.Test;

/** GitLab 저장소 주소 해석 순수 함수 테스트 — https·http·scp·ssh 형식과 읽을 수 없는 입력. */
class GitLabRepoRefTest {

  @Test
  void https_주소에서_하위그룹_경로와_git_접미사를_처리한다() {
    GitLabRepoRef ref = GitLabRepoRef.parse("https://gl.example.com/team/sub/repo.git").get();
    assertThat(ref.baseUrl()).isEqualTo("https://gl.example.com");
    assertThat(ref.projectPath()).isEqualTo("team/sub/repo");
    assertThat(ref.host()).isEqualTo("gl.example.com");
  }

  @Test
  void http_주소는_스킴과_포트를_유지한다() {
    GitLabRepoRef ref = GitLabRepoRef.parse("http://host:8080/a/b").get();
    assertThat(ref.baseUrl()).isEqualTo("http://host:8080");
    assertThat(ref.projectPath()).isEqualTo("a/b");
    assertThat(ref.host()).isEqualTo("host");
  }

  @Test
  void scp_형식은_https_기준_주소로_바꾼다() {
    GitLabRepoRef ref = GitLabRepoRef.parse("git@gl.example.com:team/repo.git").get();
    assertThat(ref.baseUrl()).isEqualTo("https://gl.example.com");
    assertThat(ref.projectPath()).isEqualTo("team/repo");
  }

  @Test
  void ssh_형식은_ssh_포트를_버리고_https_기준_주소로_바꾼다() {
    GitLabRepoRef ref = GitLabRepoRef.parse("ssh://git@gl.example.com:2222/team/repo.git").get();
    assertThat(ref.baseUrl()).isEqualTo("https://gl.example.com");
    assertThat(ref.projectPath()).isEqualTo("team/repo");
    assertThat(ref.host()).isEqualTo("gl.example.com");
  }

  @Test
  void userinfo_는_baseUrl_에_넣지_않는다() {
    GitLabRepoRef https = GitLabRepoRef.parse("https://user:pw@host/a/b").get();
    assertThat(https.baseUrl()).isEqualTo("https://host");
    assertThat(https.projectPath()).isEqualTo("a/b");
    assertThat(https.host()).isEqualTo("host");
    GitLabRepoRef http = GitLabRepoRef.parse("http://user:pw@host:8080/a/b").get();
    assertThat(http.baseUrl()).isEqualTo("http://host:8080");
    GitLabRepoRef userOnly = GitLabRepoRef.parse("https://user@host/a/b").get();
    assertThat(userOnly.baseUrl()).isEqualTo("https://host");
    GitLabRepoRef token =
        GitLabRepoRef.parse("https://oauth2:glpat-XXXX@gl.example.com/team/repo.git").get();
    assertThat(token.baseUrl()).isEqualTo("https://gl.example.com");
    for (GitLabRepoRef ref : new GitLabRepoRef[] {https, http, userOnly, token}) {
      assertThat(ref.baseUrl()).doesNotContain("pw").doesNotContain("glpat").doesNotContain("@");
    }
  }

  @Test
  void 포트가_숫자가_아니면_empty() {
    assertThat(GitLabRepoRef.parse("https://host:abc/a/b")).isEmpty();
    assertThat(GitLabRepoRef.parse("http://user:pw@host:x1/a/b")).isEmpty();
  }

  @Test
  void 읽을_수_없거나_경로가_없으면_empty() {
    assertThat(GitLabRepoRef.parse("not a url")).isEqualTo(Optional.empty());
    assertThat(GitLabRepoRef.parse("https://gl.example.com")).isEmpty();
    assertThat(GitLabRepoRef.parse("https://gl.example.com/")).isEmpty();
    assertThat(GitLabRepoRef.parse(null)).isEmpty();
  }
}
