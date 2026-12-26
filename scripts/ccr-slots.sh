#!/usr/bin/env bash
# 仅由受控发布脚本加载。比较索引摘要，不能拿平台子清单或本地历史 RepoDigests 代替。
ccr_digest() {
  docker buildx imagetools inspect "$1" --format '{{json .Manifest}}' |
    node -e 'const d=JSON.parse(require("fs").readFileSync(0,"utf8")).digest; if(!/^sha256:[a-f0-9]{64}$/.test(d))process.exit(1); console.log(d)'
}

ccr_verified_ref() {
  local repo=$1 expected actual
  expected=$(docker image inspect "$repo:$RELEASE_TAG" --format '{{.Descriptor.Digest}}') || return 1
  actual=$(ccr_digest "$repo:prod") || return 1
  [[ "$expected" == "$actual" ]] || { printf '%s:prod 与本次构建摘要不符。\n' "$repo" >&2; return 1; }
  printf '%s@%s\n' "$repo" "$actual"
}

ccr_publish_pair() {
  local baseline i repo ref health revision base= digest failed=0
  local -a repos=("$IMAGE_REPOSITORY" "$COMPUTE_REPOSITORY") running targets lines pids
  # prod 可能来自上次只成功推送了一半的发布，回滚基线只认线上容器。
  baseline=$(ssh -o BatchMode=yes "${SSH_HOST:-yuohira}" \
    'sudo -n test ! -e /opt/daohua/maintenance.flag && sudo -n docker inspect --format "{{.Config.Image}} {{.State.Running}}:{{.State.Health.Status}} {{index .Config.Labels \"org.opencontainers.image.revision\"}}" daohua-app daohua-compute') || return 1
  mapfile -t lines <<< "${baseline//$'\r'/}"
  [[ ${#lines[@]} == 2 ]] || return 1
  for i in 0 1; do
    repo=${repos[i]}
    read -r ref health revision <<< "${lines[i]}"
    base=${base:-${CCR_BASE_REVISION:-$revision}}
    digest=${ref#*@}
    [[ $revision =~ ^[a-f0-9]{40}$ && $revision == "$base" && $health == true:healthy && $digest =~ ^sha256:[a-f0-9]{64}$ && $ref == "$repo@$digest" ]] || {
      printf '运行基线不是 %s 的健康摘要，拒绝轮换。\n' "$repo" >&2; return 1;
    }
    running[i]=$digest
    targets[i]=$(docker image inspect "$repo:prod" --format '{{.Descriptor.Digest}}') || return 1
    [[ ${targets[i]} =~ ^sha256:[a-f0-9]{64}$ ]] || return 1
  done
  if [[ ${running[0]} != "${targets[0]}" && ${running[1]} != "${targets[1]}" ]]; then
    for i in 0 1; do
      repo=${repos[i]}
      docker buildx imagetools create --prefer-index=false --tag "$repo:rollback" "$repo@${running[i]}" || return 1
      digest=$(ccr_digest "$repo:rollback") || return 1
      [[ $digest == "${running[i]}" ]] || { printf '%s:rollback 摘要不符。\n' "$repo" >&2; return 1; }
    done
  elif [[ ${running[0]} != "${targets[0]}" || ${running[1]} != "${targets[1]}" ]]; then
    printf '仅一侧已是目标镜像，停止轮换。\n' >&2; return 1
  fi
  for repo in "${repos[@]}"; do
    docker push "$repo:prod" &
    pids+=("$!")
  done
  for i in "${pids[@]}"; do wait "$i" || failed=1; done
  ((failed == 0)) || return 1
  for repo in "${repos[@]}"; do ccr_verified_ref "$repo" || return 1; done
}
