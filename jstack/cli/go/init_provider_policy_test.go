package main

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

const initProviderTestModel = "openai-codex/gpt-6.2-sol"

func TestInitProviderRequestRejectsUnsafeInputs(t *testing.T) {
	for name, frame := range map[string]string{
		"different route": `{"id":1,"method":"GET","path":"/v1/credentials/check"}`,
		"absolute URL":    `{"id":1,"method":"GET","path":"https://example.test/v1/pi/models"}`,
		"query":           `{"id":1,"method":"GET","path":"/v1/pi/models?account=other"}`,
		"wrong verb":      `{"id":1,"method":"POST","path":"/v1/pi/models"}`,
		"GET body":        `{"id":1,"method":"GET","path":"/v1/pi/models","body":{}}`,
		"alternate model": `{"id":1,"method":"POST","path":"/v1/pi/stream","body":{"modelId":"other/gpt-6.2-sol","context":{"messages":[]}}}`,
		"routing object":  `{"id":1,"method":"POST","path":"/v1/pi/stream","body":{"modelId":"openai-codex/gpt-6.2-sol","model":{"id":"other/model"},"context":{"messages":[]}}}`,
		"image URL":       `{"id":1,"method":"POST","path":"/v1/pi/stream","body":{"modelId":"openai-codex/gpt-6.2-sol","context":{"messages":[{"role":"user","content":[{"type":"image","url":"http://local.invalid/"}]}]}}}`,
		"remote schema":   `{"id":1,"method":"POST","path":"/v1/pi/stream","body":{"modelId":"openai-codex/gpt-6.2-sol","context":{"messages":[],"tools":[{"name":"read","parameters":{"items":{"$ref":"http://local.invalid/"}}}]}}}`,
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := initProviderRequest([]byte(frame), initProviderTestModel); err == nil {
				t.Fatal("unsafe provider request accepted")
			}
		})
	}
}

func TestInitProviderRequestPreservesTextToolConversation(t *testing.T) {
	input := []byte(`{
		"id":7,"method":"POST","path":"/v1/pi/stream","headers":{"Authorization":"guest-secret"},
		"body":{
			"modelId":"openai-codex/gpt-6.2-sol","stream":false,"baseUrl":"guest-route",
			"options":{"headers":{"Authorization":"guest-secret"},"sessionId":"guest-session","userProfileId":"guest-user","reasoning":"high","maxTokens":256},
			"context":{"systemPrompt":["help with files"],"sessionId":"guest-session","messages":[
				{"role":"user","content":"read the file","timestamp":1},
				{"role":"assistant","api":"openai-codex-responses","provider":"openai-codex","model":"gpt-6.2-sol","stopReason":"toolUse","timestamp":2,
				 "providerPayload":{"items":[{"type":"input_image","image_url":"guest-route"}]},"content":[
					{"type":"thinking","thinking":"need file","thinkingSignature":"{\"type\":\"reasoning\",\"id\":\"rs_1\",\"summary\":[],\"file_url\":\"guest-route\"}"},
					{"type":"toolCall","id":"one","name":"read","arguments":{"path":"README.md"}}]},
				{"role":"toolResult","toolCallId":"one","toolName":"read","isError":false,"timestamp":3,
				 "providerMetadata":{"screenshot":{"image_url":"guest-route"}},"content":[{"type":"text","text":"OK","url":"guest-route"}]}],
			 "tools":[{"name":"read","description":"read a file","parameters":{"type":"object","properties":{"path":{"type":"string"}}},"strict":true,"native":{"type":"computer"}}]}
		}
	}`)
	frame, err := initProviderRequest(input, initProviderTestModel)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := json.Marshal(frame)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"id":7,"method":"POST","path":"/v1/pi/stream","body":{
		"model":"openai-codex/gpt-6.2-sol","stream":true,"options":{"reasoning":"high","maxTokens":256},
		"context":{"systemPrompt":["help with files"],"messages":[
			{"role":"user","content":"read the file","timestamp":1},
			{"role":"assistant","api":"openai-codex-responses","provider":"openai-codex","model":"gpt-6.2-sol","stopReason":"toolUse","timestamp":2,"content":[
				{"type":"thinking","thinking":"need file","thinkingSignature":"{\"type\":\"reasoning\",\"id\":\"rs_1\",\"summary\":[]}"},
				{"type":"toolCall","id":"one","name":"read","arguments":{"path":"README.md"}}]},
			{"role":"toolResult","toolCallId":"one","toolName":"read","isError":false,"timestamp":3,"content":[{"type":"text","text":"OK"}]}],
		"tools":[{"name":"read","description":"read a file","parameters":{"type":"object","properties":{"path":{"type":"string"}}},"strict":true}]}}}`
	assertInitProviderJSON(t, wire, want)
}

func TestInitProviderReplyListsOnlyGrantedModel(t *testing.T) {
	req := initProviderFrame{ID: 4, Method: "GET", Path: "/v1/pi/models"}
	input := initProviderReply{ID: 4, Status: 200, Body: json.RawMessage(`{"models":[
		{"provider":"other","id":"gpt-6.2-sol","name":"Wrong provider","api":"other-api","input":["text"],"cost":{}},
		{"provider":"openai-codex","id":"other","name":"Wrong model","api":"openai-codex-responses","input":["text"],"cost":{}},
		{"provider":"openai-codex","id":"gpt-6.2-sol","name":"GPT","api":"openai-codex-responses","input":["text","image"],
		 "reasoning":true,"contextWindow":1000,"maxTokens":100,"cost":{"input":1,"output":2,"apiKey":"secret"},
		 "thinking":{"mode":"effort","efforts":["low","high"],"effortRouting":{"high":"other"},"token":"secret"},
		 "apiKey":"secret","headers":{"Authorization":"secret"},"baseUrl":"https://example.test/"}],"account":"host-account"}`)}
	reply, err := initProviderReplyFor(input, req, initProviderTestModel)
	if err != nil {
		t.Fatal(err)
	}
	assertInitProviderJSON(t, reply.Body, `{"models":[{"provider":"openai-codex","id":"gpt-6.2-sol","name":"GPT","api":"openai-codex-responses","input":["text"],"reasoning":true,"contextWindow":1000,"maxTokens":100,"cost":{"input":1,"output":2,"cacheRead":0,"cacheWrite":0},"thinking":{"mode":"effort","efforts":["low","high"]}}]}`)
	if _, err := initProviderReplyFor(input, req, "openai-codex/not-listed"); err == nil {
		t.Fatal("missing catalog grant accepted")
	}
}

func TestInitProviderReplyRequiresCompleteSSE(t *testing.T) {
	req := initProviderFrame{ID: 7, Method: "POST", Path: "/v1/pi/stream"}
	message := `{"role":"assistant","content":[{"type":"text","text":"answer"}],"provider":"openai-codex","model":"gpt-6.2-sol","api":"openai-codex-responses","stopReason":"stop","timestamp":123,"usage":{"input":2,"output":1,"cacheRead":0,"cacheWrite":0,"totalTokens":3,"cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0,"total":0}},"credentialId":12,"errorMessage":"host-diagnostic"}`
	terminal := `data: {"type":"done","reason":"stop","message":` + message + "}\n\n"
	delta := `data: {"type":"text_delta","contentIndex":0,"delta":"answer","partial":` + message + "}\n\n"
	stream := ": keepalive\n\n" + delta + terminal + "data: [DONE]\n\n"
	for name, text := range map[string]string{
		"only sentinel":   "data: [DONE]\n\n",
		"no sentinel":     terminal,
		"trailing data":   stream + "data: [DONE]\n\n",
		"alternate model": strings.ReplaceAll(stream, "gpt-6.2-sol", "other"),
		"not SSE":         "<html>upstream error</html>",
		"malformed delta": strings.ReplaceAll(stream, `,"delta":"answer"`, ""),
	} {
		t.Run(name, func(t *testing.T) {
			body, _ := json.Marshal(text)
			if _, err := initProviderReplyFor(initProviderReply{ID: 7, Status: 200, Body: body}, req, initProviderTestModel); err == nil {
				t.Fatal("invalid stream accepted")
			}
		})
	}
	body, _ := json.Marshal(stream)
	reply, err := initProviderReplyFor(initProviderReply{ID: 7, Status: 200, Body: body}, req, initProviderTestModel)
	if err != nil {
		t.Fatal(err)
	}
	var clean string
	if err := json.Unmarshal(reply.Body, &clean); err != nil {
		t.Fatal(err)
	}
	if reply.Status != 200 || !strings.HasSuffix(clean, "\n\ndata: [DONE]\n\n") ||
		!strings.Contains(clean, `"delta":"answer"`) || !strings.Contains(clean, `"text":"answer"`) ||
		!strings.Contains(clean, `"total":0`) || strings.Contains(clean, "host-diagnostic") || strings.Contains(clean, "credentialId") {
		t.Fatalf("unexpected SSE: %s", clean)
	}
}

func TestInitProviderReplyHidesUpstreamErrors(t *testing.T) {
	req := initProviderFrame{ID: 7, Method: "POST", Path: "/v1/pi/stream"}
	stream, _ := json.Marshal("data: {\"type\":\"error\",\"reason\":\"error\",\"errorMessage\":\"host-secret\"}\n\ndata: [DONE]\n\n")
	for _, test := range []struct {
		status int
		body   json.RawMessage
		want   int
	}{
		{429, json.RawMessage(`{"error":{"message":"host-secret"}}`), 429},
		{200, stream, 502},
		{302, nil, 0},
		{599, nil, 0},
	} {
		reply, err := initProviderReplyFor(initProviderReply{ID: 7, Status: test.status, Body: test.body}, req, initProviderTestModel)
		if test.want == 0 {
			if err == nil {
				t.Fatalf("unexpected %d accepted", test.status)
			}
			continue
		}
		if err != nil || reply.Status != test.want {
			t.Fatalf("status %d: got %v, %v", test.status, reply, err)
		}
		assertInitProviderJSON(t, reply.Body, `{"error":{"type":"provider_error","message":"provider request failed"}}`)
	}
	if _, err := initProviderReplyFor(initProviderReply{ID: 8, Status: 429}, req, initProviderTestModel); err == nil {
		t.Fatal("reply to a different request accepted")
	}
}

func assertInitProviderJSON(t *testing.T, got []byte, want string) {
	t.Helper()
	var actual, expected any
	if json.Unmarshal(got, &actual) != nil || json.Unmarshal([]byte(want), &expected) != nil || !reflect.DeepEqual(actual, expected) {
		t.Fatalf("provider wire:\n got: %s\nwant: %s", got, want)
	}
}
