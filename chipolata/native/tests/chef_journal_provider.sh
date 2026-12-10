#!/bin/sh
# Offline Codex app-server for the executive chef journal test.
case "$1" in
    --version) printf 'codex-cli 0.172.0\n'; exit 0 ;;
    app-server) ;;
    *) exit 1 ;;
esac

reply() { printf '{"id":%s,"result":%s}\n' "$id" "$1"; }
turn() { printf '{"id":"journal-turn","status":"%s","items":[],"itemsView":"notLoaded","rootTurnId":null,"error":null,"startedAt":null,"completedAt":null,"durationMs":null}' "$1"; }
call() {
    printf '{"id":"%s","method":"item/tool/call","params":{"threadId":"journal-thread","turnId":"journal-turn","callId":"%s","namespace":null,"tool":"%s","arguments":%s}}\n' "$1" "$1" "$2" "$3"
}

while IFS= read -r line; do
    id=${line#*'"id":'}; id=${id%%,*}
    case "$line" in
        *'"method":"initialize"'*) reply '{"userAgent":"journal fixture","codexHome":"fixture","platformFamily":"unix","platformOs":"macos"}' ;;
        *'"method":"initialized"'*) : ;;
        *'"method":"account/read"'*) reply '{"requiresOpenaiAuth":true,"userId":null,"workspaceRouting":null,"account":{"type":"chatgpt","email":null,"planType":"plus","workspaceName":null}}' ;;
        *'"method":"config/read"'*) reply '{"config":{"mcp_servers":{}},"origins":{},"layers":null}' ;;
        *'"method":"thread/start"'*) reply "{\"thread\":{\"id\":\"journal-thread\",\"ephemeral\":true,\"environments\":[]},\"cwd\":\"$PWD\",\"approvalPolicy\":\"never\",\"sandbox\":{\"type\":\"readOnly\",\"networkAccess\":false},\"modelProvider\":\"openai\",\"model\":\"gpt-6.2-sol\",\"runtimeWorkspaceRoots\":[],\"instructionSources\":[],\"serviceTier\":null,\"reasoningEffort\":null}" ;;
        *'"method":"turn/start"'*)
            reply "{\"turn\":$(turn inProgress)}"
            call read read_file '{"path":"notes/handbook.md","first":1,"last":1}' ;;
        '{"id":"read","result":'*'"success":true'*)
            call search search_files '{"query":"Refusal","path":"notes"}' ;;
        '{"id":"search","result":'*'"success":true'*)
            printf '%s\n' '{"method":"item/agentMessage/delta","params":{"threadId":"journal-thread","turnId":"journal-turn","itemId":"answer","delta":"Journal fixture finished."}}'
            printf '{"method":"turn/completed","params":{"threadId":"journal-thread","turn":%s}}\n' "$(turn completed)" ;;
        *) exit 1 ;;
    esac
done
