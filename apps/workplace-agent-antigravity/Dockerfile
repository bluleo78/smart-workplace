# Antigravity 작업 공간 이미지(WP-2914) — Works 가 띄우는 AI Pod 의 agent 컨테이너. 엔트리포인트가 Antigravity CLI(agy)·플러그인·저장소·work-loop 칸을 띄운다.
# Pod 와의 계약(마운트·env·UID 1001·디스크 배치)은 docs/integrations/agent-pod-contract.md.
#
# agy(Gemini 구독으로 도는 Antigravity CLI)는 npm 패키지가 아니라 구글이 올리는 tarball 이라, 이미지에 고정 버전·sha512 로 넣는다(Gen:iA Code 처럼 Pod 가 받지 않는다).
# 로그인은 Gemini 구독 계정의 토큰 파일을 Pod 가 뜰 때 심는다(엔트리포인트 seed_login). 베이스가 DHI 규칙의 예외인 이유는 Claude Code 이미지와 같다(개발용 작업 공간).
# 컨텍스트는 저장소 루트(image-catalog.json) — Claude Code 이미지의 공용 함수(lib.sh)·작업 화면(agent-screen)·plugins.lock,
# Gen:iA Code 이미지의 code-simplifier 스킬, genia-works 플러그인을 함께 COPY 한다.
FROM mcr.microsoft.com/playwright:v1.60.0-noble

# GitLab CLI(WP-1276) — 플러그인 gw-repo 가 GitLab MR 을 다룰 때 쓴다. apt 에 없어 공식 릴리스 .deb 를 아키텍처별 해시로 확인해 받는다.
ARG GLAB_VERSION=1.140.0
ARG GLAB_SHA256_AMD64=ae615c2ab15169ab257f757732c52bf41ec884214d50281e03200bd70f2e0ede
ARG GLAB_SHA256_ARM64=4c9e0359204ad51558b5c4fc8540b5b6c85681c2eec1da54585f23e815f16a0a

# Claude Code — 실행하지 않고 빌드 때 플러그인을 받는 데만 쓴다(아래). Claude 이미지와 같은 버전으로 둔다.
ARG CLAUDE_CODE_VERSION=2.1.355
# npm 11 최신 — 베이스 npm 11.12 의 CVE(WP-1574). apt-get upgrade 도 같은 이유. Claude 이미지와 같은 버전(테스트가 확인).
ARG NPM_VERSION=11.21.2
# npm 이 번들로 품은 tar 는 npm 판을 올려도 7.5.22 그대로다(WP-2448). 같은 7.5 줄 수정판으로 그 자리만 바꾼다 — 5개 이미지가 같은 값을 쓰는지 claude-code 테스트가 본다.
# tar 8 이 있어야 고쳐지는 CVE 는 npm 이 tar 8 을 품을 때까지 남는다.
ARG NPM_TAR_VERSION=7.5.24
# playwright-cli(WP-1404) — 화면 탐색 스킬이 쓰는 브라우저 명령. 작업 공간 이미지들이 같은 버전을 쓴다.
ARG PLAYWRIGHT_CLI_VERSION=0.1.15

ENV DEBIAN_FRONTEND=noninteractive

# ---- Claude 이미지 Dockerfile 과 같은 도구 블록 — 바꾸면 함께(apps/workplace-agent-claude-code/Dockerfile) ----
# 도구 — gh·docker(CLI·compose v2)는 공식 apt 저장소. openjdk postinst 가 man 링크를 만들다 실패하지 않게 man 폴더를 먼저 만든다(PoC).
# tini 는 PID 1 로 SIGTERM 을 엔트리포인트에 넘기고 고아 프로세스(tmux 서버 등)를 거둔다.
# fonts-noto-cjk — 한글 폭이 달라져 배치를 재는 E2E 가 작업 공간에서만 깨지지 않게(WP-1285). fonts-wqy-zenhei 는 우선순위가 높아 지운다.
# 포트·프로세스 확인 도구(WP-1404) — Mac 에는 기본으로 있어 저장소·탐색 스크립트가 당연히 쓰는데 베이스에는 없다(일반 사용자라 Pod 에서 깔 수 없다).
# lsof·ss(iproute2)는 live-stack·explore-stack 의 듣는 포트 찾기와 빈 포트 판정, ip(iproute2)는 e2e-netns. 나머지는 Mac 기본 명령을 맞춘 것:
# nc(BSD 판 — Mac 과 같은 옵션)·netstat(net-tools)·fuser·killall(psmisc)·file·xxd·column(bsdextrautils)·bc·zip·dig·ping·rsync·uuidgen.
# 끝 줄은 빌드 때 존재 확인 — 빠지면 이미지가 빌드되지 않는다.
RUN set -eux; \
    mkdir -p /usr/share/man/man1 /etc/apt/keyrings; \
    apt-get update; \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg; \
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli.gpg; \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list; \
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc; \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu noble stable" > /etc/apt/sources.list.d/docker.list; \
    apt-get update; \
    apt-get upgrade -y --no-install-recommends; \
    apt-get install -y --no-install-recommends \
      tmux git jq tini procps less openssh-client unzip \
      openjdk-21-jdk-headless gh docker-ce-cli docker-compose-plugin docker-buildx-plugin \
      fonts-noto-cjk \
      lsof iproute2 netcat-openbsd net-tools psmisc file xxd bsdextrautils bc zip dnsutils iputils-ping rsync uuid-runtime; \
    apt-get purge -y fonts-wqy-zenhei; \
    rm -rf /var/lib/apt/lists/*; \
    lsof -v 2>&1 | grep -q revision; ss -V; ip -V; nc -h 2>&1 | grep -q OpenBSD

# glab — 공식 릴리스 패키지(gitlab.com/gitlab-org/cli). 아키텍처마다 checksums.txt 의 해시로 확인한다.
RUN set -eux; \
    arch=$(dpkg --print-architecture); \
    case "$arch" in amd64) sum="$GLAB_SHA256_AMD64" ;; arm64) sum="$GLAB_SHA256_ARM64" ;; *) echo "glab: 지원하지 않는 아키텍처 $arch" >&2; exit 1 ;; esac; \
    curl -fsSL -o /tmp/glab.deb "https://gitlab.com/gitlab-org/cli/-/releases/v${GLAB_VERSION}/downloads/glab_${GLAB_VERSION}_linux_${arch}.deb"; \
    echo "${sum}  /tmp/glab.deb" | sha256sum -c -; \
    dpkg -i /tmp/glab.deb; \
    rm /tmp/glab.deb; \
    glab --version

# pnpm(corepack — 저장소의 packageManager 버전을 쓴다). jdtls·TS 언어 서버는 이 이미지에 넣지 않는다.
# Claude Code 는 플러그인을 받는 데만 쓴다 — genia 가 Claude Code 에 설치된 플러그인의 스킬·명령을 그대로 읽으므로(genia 2611.3.0)
# Claude 이미지와 같은 plugins.lock 을 받아 superpowers 등 개발 절차를 한 벌로 맞춘다(WP-1336).
RUN set -eux; \
    npm install -g --no-fund --no-audit "npm@${NPM_VERSION}"; \
    npm_tar="$(npm root -g)/npm/node_modules/tar"; \
    npm pack --silent --pack-destination /tmp "tar@${NPM_TAR_VERSION}"; \
    rm -rf "$npm_tar"; mkdir "$npm_tar"; \
    tar -xzf "/tmp/tar-${NPM_TAR_VERSION}.tgz" -C "$npm_tar" --strip-components=1; \
    rm "/tmp/tar-${NPM_TAR_VERSION}.tgz"; \
    test "$(node -p "require(process.argv[1]).version" "$npm_tar/package.json")" = "${NPM_TAR_VERSION}"; \
    npm --version; \
    npm install -g --no-fund --no-audit "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"; \
    npm cache clean --force; \
    corepack enable

# playwright-cli(WP-1404) — 화면 탐색 스킬(ai-driven-explorer)이 브라우저를 이것으로만 다룬다. 고정 버전으로 넣고,
# 이 cli 가 품은 Playwright 의 chromium 을 베이스 브라우저 폴더(/ms-playwright)에 받아 둔다 — 엔트리포인트가 PVC 브라우저 폴더에 링크한다(seed_browsers).
# cli 의 install-browser 는 0.1.15 에서 --no-shell 을 「--shell」 옵션으로 잘못 읽어, 품은 playwright-core 의 install 을 직접 부른다.
# 기본 설정(아래 ~/.playwright)이 channel chromium(정식 chromium 의 headless)이라 headless shell 은 받지 않는다.
# 브라우저 지우기(GC)는 끈다 — 베이스가 받은 chromium 은 설치 기록(.links)이 없어 GC 가 「안 쓰는 것」으로 보고 지운다.
# 품은 playwright-core 폴더는 /opt/genia/playwright-cli-core 로 가리켜 둔다 — 엔트리포인트가 PVC 브라우저 폴더의 설치 기록(.links)에 올려, 저장소 Playwright 를 받을 때 GC 가 이 chromium 을 지우지 않게 한다.
RUN set -eux; \
    npm install -g --no-fund --no-audit "@playwright/cli@${PLAYWRIGHT_CLI_VERSION}"; \
    npm cache clean --force; \
    core=$(node -e 'console.log(require("path").dirname(require.resolve("playwright-core", { paths: [process.argv[1]] })))' "$(npm root -g)/@playwright/cli"); \
    PLAYWRIGHT_SKIP_BROWSER_GC=1 node "$core/cli.js" install --no-shell chromium; \
    mkdir -p /opt/genia; \
    ln -sfn "$core" /opt/genia/playwright-cli-core; \
    playwright-cli --version

# agent 사용자 UID/GID 1001 — 베이스의 pwuser 가 1001 이라 이름과 홈만 바꾼다(없으면 새로 만든다).
# /work 은 PVC·노드 폴더가 덮지만 그 없이 띄워도(확인용 docker run) 쓸 수 있게 1001 소유로 둔다. /run/genia 는 runner 가 파일만 꽂는 곳.
RUN set -eux; \
    if getent passwd 1001 >/dev/null; then \
      old=$(getent passwd 1001 | cut -d: -f1); oldg=$(getent group 1001 | cut -d: -f1); \
      groupmod -n agent "$oldg"; usermod -l agent -d /home/agent -m "$old"; \
    else \
      groupadd -g 1001 agent; useradd -u 1001 -g 1001 -m -d /home/agent -s /bin/bash agent; \
    fi; \
    mkdir -p /work/tmp /work/.cache /work/.gradle /work/.pnpm-store /work/agents /run/genia; \
    chown -R 1001:1001 /work
# ---- 같은 도구 블록 끝 ----

# Claude 이미지와 같은 플러그인 목록(WP-1336)을 Claude Code 로 홈(~/.claude/plugins)에 받은 뒤, 스킬이 있는 플러그인의 skills 폴더를
# 전역 지시(~/.gemini/AGENTS.md)가 가리키는 ~/.agents/skills/<플러그인 이름> 으로 링크한다(그 지시가 superpowers 의 using-superpowers 를 이 경로로 읽게 한다 — agy 자신의 스킬 경로는 작업 폴더 .agents/skills·~/.gemini/config/skills).
# 같은 플러그인은 아래에서 agy 에도 설치한다(agy plugin install). 버전이 lock 과 다르면 빌드 실패다.
# genia-works 는 아래에서 구동기와 함께 따로 굳히므로 받지 않는다. 네트워크로 오래 걸리므로 자주 바뀌는 것(agy 버전·COPY)보다 앞에 둔다(캐시) —
# 그래서 이 단계에 필요한 공용 함수(lib.sh)·lock 만 먼저 COPY 한다. (agy 는 Claude Code 와 같은 plugins.lock 의 플러그인을 받는다.)
# CVE-2026-114938(Java4Shell) 완화: x86 AVX-512 VBMI 노드에서 java.util.Base64 디코드 인트린직이 힙 밖으로 쓴다.
# 에이전트가 띄우는 모든 JVM(검증용 api, Gradle, 테스트)에 걸리도록 ENTRYPOINT 가 아니라 ENV 로 둔다.
# Ubuntu 수정판 openjdk-21(21.0.13.1+) 로 바뀐 뒤에도 남겨 둬도 된다 — Base64 처리만 조금 느려진다.
ENV JAVA_TOOL_OPTIONS=-XX:-UseBASE64Intrinsics

COPY --chmod=755 apps/workplace-agent-claude-code/bin/lib.sh /opt/genia/bin/lib.sh
COPY apps/workplace-agent-claude-code/plugins.lock /opt/genia/plugins.lock

USER 1001
# glab 의 사용 통계·업데이트 확인은 끈다 — 둘 다 gitlab.com 으로 나가고, 통계는 토큰 헤더까지 붙여 보낸다(1.123.0 에서 확인).
ENV HOME=/home/agent \
    PATH=/home/agent/.local/bin:$PATH \
    DISABLE_AUTOUPDATER=1 \
    GLAB_SEND_TELEMETRY=false \
    GLAB_CHECK_UPDATE=false
WORKDIR /home/agent
RUN set -eu; \
    bash -c '. /opt/genia/bin/lib.sh && install_plugins /opt/genia/plugins.lock "" genia-works@genia-works'; \
    mkdir -p /home/agent/.agents/skills; \
    claude plugin list --json | jq -r '.[] | "\(.id) \(.installPath)"' | while read -r id path; do \
      [ -d "$path/skills" ] || continue; \
      ln -sfn "$path/skills" "/home/agent/.agents/skills/${id%@*}"; \
    done; \
    test -f /home/agent/.agents/skills/superpowers/using-superpowers/SKILL.md
# playwright-cli 기본 설정(WP-1404) — Pod 에는 화면도 Google Chrome 도 없는데 cli 는 설정이 없으면 channel chrome 을 찾는다.
# 위에서 받은 chromium 을 headless 로 쓰게 전역 설정(~/.playwright/cli.config.json)을 둔다 — 가장 약한 설정이라 저장소의 .playwright/·--config 가 덮는다.
# 스킬이 --headed 로 띄우면 엔트리포인트가 띄운 가상 화면(Xvfb, start_display)에 그린다.
# 빌드 때 about:blank 를 실제로 열어 본다 — 브라우저·설정이 어긋나면 이미지가 빌드되지 않는다. 열어 본 흔적(세션·데몬 파일)은 지운다.
RUN set -eux; \
    mkdir -p /home/agent/.playwright; \
    printf '%s\n' '{"browser":{"browserName":"chromium","launchOptions":{"channel":"chromium","headless":true}}}' > /home/agent/.playwright/cli.config.json; \
    t=$(mktemp -d); \
    cd "$t"; \
    playwright-cli open about:blank; \
    playwright-cli close; \
    cd /; \
    rm -rf "$t" /home/agent/.cache/ms-playwright

# 에이전트 형식이라 스킬로는 보이지 않는 code-simplifier 는 Gen:iA Code 이미지가 스킬로 옮긴 것(같은 내용, Apache-2.0)을 ~/.agents/skills 에 그대로 둔다(WP-1336).
# 아래에서 플러그인으로도 agy 에 설치한다 — 스킬 쪽이 확실히 읽히는 형식이라 둘 다 둔다.
COPY --chown=1001:1001 apps/workplace-agent-genia-code/skills/ /home/agent/.agents/skills/

# Antigravity CLI(agy) — 고정 버전·sha512(구글 매니페스트 https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json 의 값).
# 버전을 올리면 AGY_VERSION·AGY_BUILD·AGY_SHA512 를 함께 바꾸고, 구동기(plugins/genia-works/antigravity)의 인자와 엔트리포인트의 `agy login --status`·`agy models`
# 출력 규칙이 그대로 먹는지 확인한다(apps/workplace-agent-antigravity/README.md).
# `agent-templates/antigravity.yaml` 의 모델 기본 선택지(model.options)도 새 버전의 `agy models` 로 다시 확인한다. 플러그인 받기 뒤에 두어 버전만 올릴 때 그 단계를 다시 하지 않는다.
# tarball 맨 위에 실행 파일 `antigravity` 하나가 있다 — /opt/antigravity 에 풀고 /usr/local/bin 에 antigravity·agy 로 건다. 받은 파일은 sha512 로 확인한다.
# 전역 설치라 root 로 하고, agy 가 agent 홈에 root 소유 파일을 남기지 않게 HOME 을 /root 로 둔다. 자동 업데이트는 끈다(고정 버전 — 아래 ENV).
USER root
ARG AGY_VERSION=1.5.32
ARG AGY_BUILD=6473668667244544
ARG AGY_SHA512=f6ad9a71eaedf44327e9923336b5997566d2c42a960871b7dc900b38fd6a8087b37f5d2a69d155ef885292c76de655cd70d0c4c29c9e0f5592bb7f6895125545
ENV AGY_CLI_DISABLE_AUTO_UPDATE=true
RUN set -eux; \
    export HOME=/root; \
    curl -fsSL -o /tmp/agy.tgz "https://storage.googleapis.com/antigravity-public/antigravity-cli/${AGY_VERSION}-${AGY_BUILD}/linux-x64/cli_linux_x64.tar.gz"; \
    echo "${AGY_SHA512}  /tmp/agy.tgz" | sha512sum -c -; \
    mkdir -p /opt/antigravity; \
    tar -xzf /tmp/agy.tgz -C /opt/antigravity; \
    rm /tmp/agy.tgz; \
    test -x /opt/antigravity/antigravity; \
    ln -sfn /opt/antigravity/antigravity /usr/local/bin/antigravity; \
    ln -sfn /opt/antigravity/antigravity /usr/local/bin/agy; \
    test "$(agy --version)" = "$AGY_VERSION"
USER 1001

# 위에서 Claude Code 로 받은 플러그인(genia-works 제외 — 아래에서 구동기와 함께 따로 굳힌다)을 agy 에도 설치한다: 디렉터리(installPath)를 대상으로 `agy plugin install`
# (설치 자리는 ~/.gemini/config/plugins/<이름>/). 설치 뒤 `agy plugin list` 에 개발 절차 플러그인 5개가 보이는지 확인한다 — 빠지면 이미지가 빌드되지 않는다.
# code-review 는 lock 의 id(code-review-anthropics)와 매니페스트 이름이 다를 수 있어 「code-review 로 시작하는 이름」이면 통과한다(앞쪽 경계만 본다).
# genia-works 는 목록에 없어야 한다(이 단계의 대상이 아니다).
# Claude Code 2.1.355 부터 목록에 내장 플러그인(…@builtin)도 나오는데 installPath 가 없다 — 「// empty」 로 뺀다(없으면 null 을 설치하려다 빌드가 실패한다, v0.9.165).
RUN set -eu; \
    claude plugin list --json | jq -r '.[] | select(.id | startswith("genia-works@") | not) | .installPath // empty' > /tmp/agy-plugin-paths; \
    test -s /tmp/agy-plugin-paths; \
    while read -r path; do \
      agy plugin install "$path" || { echo "agy plugin install 실패: $path" >&2; exit 1; }; \
    done < /tmp/agy-plugin-paths; \
    rm /tmp/agy-plugin-paths; \
    list=$(agy plugin list); \
    for name in superpowers frontend-design code-review feature-dev code-simplifier; do \
      printf '%s\n' "$list" | grep -Eq "(^|[^[:alnum:]_-])${name}" || { echo "agy plugin list 에 ${name} 이(가) 없습니다" >&2; exit 1; }; \
    done; \
    if printf '%s\n' "$list" | grep -q "genia-works"; then echo "agy plugin list 에 genia-works 가 있으면 안 됩니다" >&2; exit 1; fi

# genia-works 플러그인을 빌드 때 굳힌다 — Antigravity 칸은 agent-project 의 antigravity 분기가 띄우는 구동기(scripts/gw-antigravity-loop → antigravity/driver.mjs)로 돈다.
# 구동기가 쓰는 것만 고른다: antigravity/(구동기·키 보호 hook), genia/loop.js(반복 상태 기계 — 구동기가 import)와 그것이 import 하는 hooks/lib.js,
# plugin.json(버전 → User-Agent), scripts/(칸·키·알림 감시·gw-models), skills/(work-loop 스킬 파일을 구동기가 직접 가리킨다). tests 는 넣지 않는다.
# 파일 권한은 저장소 그대로(스크립트의 실행 비트), 엔트리포인트 쪽은 COPY --chmod 로 정한다(따로 chmod 레이어를 만들지 않는다).
COPY plugins/genia-works/package.json /opt/genia/plugin/genia-works/package.json
COPY plugins/genia-works/.claude-plugin/ /opt/genia/plugin/genia-works/.claude-plugin/
COPY plugins/genia-works/antigravity/ /opt/genia/plugin/genia-works/antigravity/
COPY plugins/genia-works/genia/ /opt/genia/plugin/genia-works/genia/
COPY plugins/genia-works/hooks/ /opt/genia/plugin/genia-works/hooks/
COPY plugins/genia-works/scripts/ /opt/genia/plugin/genia-works/scripts/
COPY plugins/genia-works/skills/ /opt/genia/plugin/genia-works/skills/
# 작업 화면(agent-screen, WP-1277 — runner 가 exec 한다)은 Claude Code 이미지의 것을 그대로 쓴다.
COPY --chmod=755 apps/workplace-agent-claude-code/bin/agent-screen apps/workplace-agent-antigravity/bin/ /opt/genia/bin/

# 디스크 배치(계약) — 다시 받기 비싼 것은 /work 로. 빌드 RUN 이 끝난 뒤에 둔다(/work/tmp 가 없으면 빌드 중 dpkg·npm 이 실패한다).
# 브라우저 폴더를 /work 로 옮기므로 베이스의 /ms-playwright 는 엔트리포인트가 링크해 둔다(같은 버전이면 받지 않는다).
ENV TMPDIR=/work/tmp \
    XDG_CACHE_HOME=/work/.cache \
    PLAYWRIGHT_BROWSERS_PATH=/work/.cache/ms-playwright \
    GRADLE_USER_HOME=/work/.gradle \
    npm_config_store_dir=/work/.pnpm-store \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0

WORKDIR /work
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/genia/bin/entrypoint"]

# 릴리스 버전·커밋(WP-436) — 레이어 캐시가 깨지지 않도록 스테이지 맨 끝에 둔다. ENV 로 두지 않는 이유는 Claude Code 이미지와 같다(WP-1279).
ARG APP_VERSION=dev
ARG GIT_SHA=dev
LABEL org.opencontainers.image.version=$APP_VERSION \
      org.opencontainers.image.revision=$GIT_SHA \
      org.opencontainers.image.source=https://gitlab.iacloud.kr/iacloud/smart-workplace
