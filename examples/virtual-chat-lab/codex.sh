set -eu
test "$(pwd -P)" = "$1"
exec env -i HOME="$1" CODEX_HOME="$1/.codex" PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=en_US.UTF-8 TERM=xterm-256color COLORTERM=truecolor TMPDIR="$1" /usr/bin/sandbox-exec -D CLI="$4" -D ROOT="$1" -f "$2" "$4" --no-daemon -C "$1" --sandbox read-only --ask-for-approval never -c 'check_for_update_on_startup=false' -c 'analytics.enabled=false' -c 'model_provider="fixture"' -c "model_providers.fixture={name=\"Loopback\",base_url=\"http://127.0.0.1:$3/v1\",wire_api=\"responses\",requires_openai_auth=false}"
