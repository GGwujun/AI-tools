#!/bin/bash
# 解析链路健康探针（服务器 crontab 调用，建议每 10 分钟一次）
# 失败告警由服务端 /api/health/parse 内置逻辑负责（连续 N 次失败 POST 到 ALERT_WEBHOOK），
# 本脚本只负责定时触发并把结果写进 cron 日志。
#
# 安装（root）：
#   crontab -e
#   */10 * * * * bash /opt/jiu9/deploy/health_probe.sh >> /var/log/jiu9-probe.log 2>&1
#
# 只走本机 127.0.0.1 直连，不经过 nginx，因此不需要 PROBE_TOKEN。
# 若改成走公网域名，请在环境里给 PROBE_TOKEN 并加请求头。

set -uo pipefail

ENDPOINT="${PROBE_ENDPOINT:-http://127.0.0.1:8091/api/health/parse}"

STATUS=0
if [ -n "${PROBE_TOKEN:-}" ]; then
  RESP=$(curl -fsS --max-time 90 -H "X-Probe-Token: ${PROBE_TOKEN}" "$ENDPOINT") || STATUS=$?
else
  RESP=$(curl -fsS --max-time 90 "$ENDPOINT") || STATUS=$?
fi

if [ "$STATUS" -ne 0 ] || [ -z "$RESP" ]; then
  echo "[$(date '+%F %T')] [probe] request failed: $ENDPOINT"
  exit 1
fi

echo "[$(date '+%F %T')] [probe] $RESP"

case "$RESP" in
  *'"ok":true'*) exit 0 ;;
  *) echo "[$(date '+%F %T')] [probe] parse unhealthy"; exit 1 ;;
esac
