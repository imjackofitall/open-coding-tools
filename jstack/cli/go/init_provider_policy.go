package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
)

const (
	initProviderModels = "/v1/pi/models"
	initProviderStream = "/v1/pi/stream"
)

type initProviderFrame struct {
	ID     int             `json:"id"`
	Method string          `json:"method"`
	Path   string          `json:"path"`
	Body   json.RawMessage `json:"body,omitempty"`
}

type initProviderReply struct {
	ID     int             `json:"id"`
	Status int             `json:"status"`
	Body   json.RawMessage `json:"body"`
}

// A grant names a catalog entry, not a CLI role, pattern, fallback list or routing suffix.
var initProviderExactModel = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*(/[A-Za-z0-9][A-Za-z0-9._-]*)+$`)

func initProviderRequest(raw []byte, pinned string) (initProviderFrame, error) {
	var frame initProviderFrame
	if err := json.Unmarshal(raw, &frame); err != nil || frame.ID <= 0 {
		return initProviderFrame{}, errors.New("invalid provider request frame")
	}
	if !initProviderExactModel.MatchString(pinned) {
		return initProviderFrame{}, errors.New("invalid provider model grant")
	}
	if frame.Method == http.MethodGet && frame.Path == initProviderModels && len(frame.Body) == 0 {
		return frame, nil
	}
	if frame.Method != http.MethodPost || frame.Path != initProviderStream {
		return initProviderFrame{}, errors.New("provider route not allowed")
	}
	var input struct {
		ModelID json.RawMessage `json:"modelId"`
		Model   json.RawMessage `json:"model"`
		Context struct {
			SystemPrompt []*string          `json:"systemPrompt"`
			Messages     []json.RawMessage  `json:"messages"`
			Tools        []initProviderTool `json:"tools"`
		} `json:"context"`
		Options *initProviderOptions `json:"options"`
	}
	if err := json.Unmarshal(frame.Body, &input); err != nil || input.Context.Messages == nil {
		return initProviderFrame{}, errors.New("invalid provider request body")
	}
	if len(input.ModelID) == 0 && len(input.Model) == 0 {
		return initProviderFrame{}, errors.New("provider request has no model")
	}
	for _, rawModel := range []json.RawMessage{input.ModelID, input.Model} {
		var model string
		if len(rawModel) != 0 && (json.Unmarshal(rawModel, &model) != nil || model != pinned) {
			return initProviderFrame{}, errors.New("provider model not granted")
		}
	}
	for _, part := range input.Context.SystemPrompt {
		if part == nil {
			return initProviderFrame{}, errors.New("invalid provider system prompt")
		}
	}
	if input.Options != nil && !input.Options.valid() {
		return initProviderFrame{}, errors.New("invalid provider options")
	}
	for _, tool := range input.Context.Tools {
		if tool.Name == "" || !initProviderObject(tool.Parameters) || !initProviderLocalSchema(tool.Parameters) {
			return initProviderFrame{}, errors.New("invalid provider tool definition")
		}
		if tool.CustomFormat != nil && tool.CustomFormat.Syntax != "lark" && tool.CustomFormat.Syntax != "regex" {
			return initProviderFrame{}, errors.New("invalid provider tool format")
		}
	}
	// The stdio CLI populates the router's model table only for a string `model`.
	// The pi-native parser prefers `modelId`, so never send it alongside `model`.
	output := struct {
		Model   string               `json:"model"`
		Stream  bool                 `json:"stream"`
		Options *initProviderOptions `json:"options,omitempty"`
		Context struct {
			SystemPrompt []*string             `json:"systemPrompt,omitempty"`
			Messages     []initProviderMessage `json:"messages"`
			Tools        []initProviderTool    `json:"tools,omitempty"`
		} `json:"context"`
	}{Model: pinned, Stream: true, Options: input.Options}
	output.Context.SystemPrompt = input.Context.SystemPrompt
	output.Context.Tools = input.Context.Tools
	output.Context.Messages = make([]initProviderMessage, len(input.Context.Messages))
	for i, rawMessage := range input.Context.Messages {
		msg, err := initProviderReadMessage(rawMessage)
		if err != nil {
			return initProviderFrame{}, err
		}
		output.Context.Messages[i] = msg
	}
	body, err := json.Marshal(output)
	if err != nil {
		return initProviderFrame{}, errors.New("could not encode provider request")
	}
	frame.Body = body
	return frame, nil
}

type initProviderOptions struct {
	Reasoning           string   `json:"reasoning,omitempty"`
	MaxTokens           *int     `json:"maxTokens,omitempty"`
	Temperature         *float64 `json:"temperature,omitempty"`
	TopP                *float64 `json:"topP,omitempty"`
	DisableReasoning    *bool    `json:"disableReasoning,omitempty"`
	ForceReasoningOff   *bool    `json:"forceReasoningOff,omitempty"`
	HideThinkingSummary *bool    `json:"hideThinkingSummary,omitempty"`
}

func (opts initProviderOptions) valid() bool {
	switch opts.Reasoning {
	case "", "minimal", "low", "medium", "high", "xhigh", "max":
	default:
		return false
	}
	return opts.MaxTokens == nil || *opts.MaxTokens > 0
}

type initProviderTool struct {
	Name           string          `json:"name"`
	Description    string          `json:"description"`
	Parameters     json.RawMessage `json:"parameters"`
	Strict         *bool           `json:"strict,omitempty"`
	CustomWireName string          `json:"customWireName,omitempty"`
	CustomFormat   *struct {
		Syntax     string `json:"syntax"`
		Definition string `json:"definition"`
	} `json:"customFormat,omitempty"`
}

func initProviderObject(raw json.RawMessage) bool {
	return len(raw) != 0 && raw[0] == '{'
}

func initProviderLocalSchema(raw json.RawMessage) bool {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	var schema any
	return decoder.Decode(&schema) == nil && initProviderSchemaRefs(schema)
}

func initProviderSchemaRefs(node any) bool {
	switch node := node.(type) {
	case map[string]any:
		for key, value := range node {
			switch key {
			case "$id", "$ref", "$dynamicRef", "$recursiveRef":
				if ref, ok := value.(string); ok && !strings.HasPrefix(ref, "#") {
					return false
				}
			case "$schema":
				if dialect, ok := value.(string); ok {
					switch dialect {
					case "http://json-schema.org/draft-04/schema#", "http://json-schema.org/draft-06/schema#",
						"http://json-schema.org/draft-07/schema#", "https://json-schema.org/draft/2019-09/schema",
						"https://json-schema.org/draft/2020-12/schema":
					default:
						return false
					}
				}
			}
			if !initProviderSchemaRefs(value) {
				return false
			}
		}
	case []any:
		for _, item := range node {
			if !initProviderSchemaRefs(item) {
				return false
			}
		}
	}
	return true
}

// Wire metadata that can replay provider-native requests is deliberately absent.
// Tool arguments and schemas are data for function calls, not transport config.
type initProviderMessage struct {
	Role       string             `json:"role"`
	Content    any                `json:"content"`
	Timestamp  int64              `json:"timestamp"`
	API        string             `json:"api,omitempty"`
	Provider   string             `json:"provider,omitempty"`
	Model      string             `json:"model,omitempty"`
	Usage      *initProviderUsage `json:"usage,omitempty"`
	StopReason string             `json:"stopReason,omitempty"`
	ToolCallID string             `json:"toolCallId,omitempty"`
	ToolName   string             `json:"toolName,omitempty"`
	IsError    *bool              `json:"isError,omitempty"`
}

type initProviderBlock struct {
	Type              string          `json:"type"`
	Text              *string         `json:"text,omitempty"`
	TextSignature     string          `json:"textSignature,omitempty"`
	Thinking          *string         `json:"thinking,omitempty"`
	ThinkingSignature string          `json:"thinkingSignature,omitempty"`
	ItemID            string          `json:"itemId,omitempty"`
	Summary           *bool           `json:"summary,omitempty"`
	Narration         *bool           `json:"narration,omitempty"`
	Duration          *float64        `json:"duration,omitempty"`
	Data              *string         `json:"data,omitempty"`
	ID                string          `json:"id,omitempty"`
	Name              string          `json:"name,omitempty"`
	Arguments         json.RawMessage `json:"arguments,omitempty"`
	ThoughtSignature  string          `json:"thoughtSignature,omitempty"`
	CustomWireName    string          `json:"customWireName,omitempty"`
	Namespace         string          `json:"namespace,omitempty"`
}

func initProviderReadMessage(raw json.RawMessage) (initProviderMessage, error) {
	var input struct {
		initProviderMessage
		Content json.RawMessage `json:"content"`
	}
	bad := errors.New("invalid provider message")
	if json.Unmarshal(raw, &input) != nil || len(input.Content) == 0 {
		return initProviderMessage{}, bad
	}
	msg := input.initProviderMessage
	switch msg.Role {
	case "user", "developer":
		if input.Content[0] == '"' {
			var text string
			if json.Unmarshal(input.Content, &text) != nil {
				return initProviderMessage{}, bad
			}
			msg.Content = text
			return msg, nil
		}
	case "assistant":
	case "toolResult":
		if msg.ToolCallID == "" || msg.ToolName == "" || msg.IsError == nil {
			return initProviderMessage{}, bad
		}
	default:
		return initProviderMessage{}, bad
	}
	var blocks []initProviderBlock
	if json.Unmarshal(input.Content, &blocks) != nil || blocks == nil {
		return initProviderMessage{}, bad
	}
	for i, block := range blocks {
		clean, ok := block.project(msg.Role == "assistant")
		if !ok {
			return initProviderMessage{}, errors.New("provider content must be text, thinking or function tool calls")
		}
		blocks[i] = clean
	}
	msg.Content = blocks
	return msg, nil
}

func (b initProviderBlock) project(assistant bool) (initProviderBlock, bool) {
	clean := initProviderBlock{Type: b.Type}
	switch b.Type {
	case "text":
		clean.Text, clean.TextSignature = b.Text, b.TextSignature
		return clean, b.Text != nil
	case "thinking":
		clean.Thinking, clean.ThinkingSignature = b.Thinking, initProviderThinkingSignature(b.ThinkingSignature)
		clean.ItemID, clean.Summary, clean.Narration, clean.Duration = b.ItemID, b.Summary, b.Narration, b.Duration
		return clean, assistant && b.Thinking != nil
	case "redactedThinking":
		clean.Data = b.Data
		return clean, assistant && b.Data != nil
	case "toolCall":
		clean.ID, clean.Name, clean.Arguments = b.ID, b.Name, b.Arguments
		clean.ThoughtSignature, clean.CustomWireName, clean.Namespace = b.ThoughtSignature, b.CustomWireName, b.Namespace
		return clean, assistant && b.ID != "" && b.Name != "" && initProviderObject(b.Arguments)
	}
	return clean, false
}

// Responses reasoning signatures are JSON that the provider replays as wire
// items. Preserve only the reasoning fields rather than relaying arbitrary items.
func initProviderThinkingSignature(signature string) string {
	if !strings.HasPrefix(strings.TrimSpace(signature), "{") {
		return signature
	}
	type reasoningText struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	var item struct {
		Type             string          `json:"type"`
		ID               string          `json:"id"`
		Status           string          `json:"status,omitempty"`
		EncryptedContent string          `json:"encrypted_content,omitempty"`
		Summary          []reasoningText `json:"summary"`
		Content          []reasoningText `json:"content,omitempty"`
	}
	if json.Unmarshal([]byte(signature), &item) != nil || item.Type != "reasoning" || item.ID == "" {
		return ""
	}
	for _, part := range item.Summary {
		if part.Type != "summary_text" {
			return ""
		}
	}
	for _, part := range item.Content {
		if part.Type != "reasoning_text" {
			return ""
		}
	}
	body, _ := json.Marshal(item)
	return string(body)
}

type initProviderCost struct {
	Input      float64  `json:"input"`
	Output     float64  `json:"output"`
	CacheRead  float64  `json:"cacheRead"`
	CacheWrite float64  `json:"cacheWrite"`
	Total      *float64 `json:"total,omitempty"`
}

type initProviderUsage struct {
	Input           int64            `json:"input"`
	Output          int64            `json:"output"`
	CacheRead       int64            `json:"cacheRead"`
	CacheWrite      int64            `json:"cacheWrite"`
	TotalTokens     int64            `json:"totalTokens"`
	ContextTokens   *int64           `json:"contextTokens,omitempty"`
	ReasoningTokens *int64           `json:"reasoningTokens,omitempty"`
	Cost            initProviderCost `json:"cost"`
}

type initProviderModelSpec struct {
	ID                         string            `json:"id"`
	Provider                   string            `json:"provider"`
	Name                       string            `json:"name"`
	API                        string            `json:"api"`
	Kind                       string            `json:"kind,omitempty"`
	Input                      []string          `json:"input"`
	Reasoning                  bool              `json:"reasoning"`
	ContextWindow              int64             `json:"contextWindow"`
	MaxContextWindow           *int64            `json:"maxContextWindow,omitempty"`
	ContextWindowAuthoritative *bool             `json:"contextWindowAuthoritative,omitempty"`
	MaxTokens                  int64             `json:"maxTokens"`
	Cost                       *initProviderCost `json:"cost"`
	SupportsTools              *bool             `json:"supportsTools,omitempty"`
	Thinking                   *struct {
		Mode         string   `json:"mode"`
		Efforts      []string `json:"efforts"`
		DefaultLevel string   `json:"defaultLevel,omitempty"`
	} `json:"thinking,omitempty"`
}

func initProviderReplyFor(reply initProviderReply, req initProviderFrame, pinned string) (initProviderReply, error) {
	const failure = `{"error":{"type":"provider_error","message":"provider request failed"}}`
	if reply.ID != req.ID || req.ID <= 0 {
		return initProviderReply{}, errors.New("provider reply does not match request")
	}
	if !((req.Method == http.MethodGet && req.Path == initProviderModels) ||
		(req.Method == http.MethodPost && req.Path == initProviderStream)) {
		return initProviderReply{}, errors.New("provider route not allowed")
	}
	if reply.Status != http.StatusOK {
		if reply.Status < 400 || reply.Status >= 600 || (http.StatusText(reply.Status) == "" && reply.Status != 499) {
			return initProviderReply{}, errors.New("invalid provider reply status")
		}
		reply.Body = json.RawMessage(failure)
		return reply, nil
	}
	var body json.RawMessage
	var err error
	switch req.Path {
	case initProviderModels:
		body, err = initProviderCatalog(reply.Body, pinned)
	case initProviderStream:
		body, err = initProviderSSE(reply.Body, pinned)
	}
	if errors.Is(err, errInitProviderStreamFailed) {
		reply.Status = http.StatusBadGateway
		reply.Body = json.RawMessage(failure)
		return reply, nil
	}
	if err != nil {
		return initProviderReply{}, err
	}
	reply.Body = body
	return reply, nil
}

func initProviderCatalog(body json.RawMessage, pinned string) (json.RawMessage, error) {
	var catalog struct {
		Models []json.RawMessage `json:"models"`
	}
	if json.Unmarshal(body, &catalog) != nil || catalog.Models == nil {
		return nil, errors.New("invalid provider catalog")
	}
	provider, id, _ := strings.Cut(pinned, "/")
	for _, raw := range catalog.Models {
		var model initProviderModelSpec
		if json.Unmarshal(raw, &model) != nil || model.Provider != provider || model.ID != id ||
			model.Name == "" || model.API == "" || model.Cost == nil || (model.Kind != "" && model.Kind != "chat") {
			continue
		}
		for _, modality := range model.Input {
			if modality == "text" {
				model.Input = []string{"text"}
				return json.Marshal(struct {
					Models [1]initProviderModelSpec `json:"models"`
				}{Models: [1]initProviderModelSpec{model}})
			}
		}
	}
	return nil, errors.New("granted model is not in the provider catalog")
}

var errInitProviderStreamFailed = errors.New("provider stream failed")

type initProviderEvent struct {
	Type         string             `json:"type"`
	ContentIndex *int               `json:"contentIndex,omitempty"`
	Delta        *string            `json:"delta,omitempty"`
	Content      *string            `json:"content,omitempty"`
	ToolCall     *initProviderBlock `json:"toolCall,omitempty"`
	Reason       string             `json:"reason,omitempty"`
}

func initProviderSSE(body json.RawMessage, pinned string) (json.RawMessage, error) {
	var stream string
	invalid := errors.New("invalid provider event stream")
	if json.Unmarshal(body, &stream) != nil {
		return nil, invalid
	}
	provider, model, _ := strings.Cut(pinned, "/")
	var out strings.Builder
	terminal := false
	failed := false
	for stream != "" {
		frame, rest, ok := strings.Cut(stream, "\n\n")
		if !ok {
			return nil, invalid
		}
		stream = rest
		if strings.HasPrefix(frame, ":") && !strings.Contains(frame, "\n") {
			continue
		}
		data, ok := strings.CutPrefix(frame, "data: ")
		if !ok || strings.Contains(data, "\n") {
			return nil, invalid
		}
		if terminal {
			if data == "[DONE]" && stream == "" {
				if failed {
					return nil, errInitProviderStreamFailed
				}
				out.WriteString("data: [DONE]\n\n")
				return json.Marshal(out.String())
			}
			return nil, invalid
		}
		var input struct {
			initProviderEvent
			Partial json.RawMessage `json:"partial"`
			Message json.RawMessage `json:"message"`
		}
		if json.Unmarshal([]byte(data), &input) != nil {
			return nil, invalid
		}
		event := input.initProviderEvent
		rawMessage := input.Partial
		switch event.Type {
		case "error":
			if event.Reason != "error" && event.Reason != "aborted" {
				return nil, invalid
			}
			terminal, failed = true, true
			continue
		case "done":
			if event.Reason != "stop" && event.Reason != "length" && event.Reason != "toolUse" {
				return nil, invalid
			}
			terminal = true
			rawMessage = input.Message
		case "start":
		case "text_start", "text_delta", "text_end", "thinking_start", "thinking_delta", "thinking_end", "toolcall_start", "toolcall_delta", "toolcall_end":
			if event.ContentIndex == nil || *event.ContentIndex < 0 {
				return nil, invalid
			}
			switch event.Type {
			case "text_delta", "thinking_delta", "toolcall_delta":
				if event.Delta == nil {
					return nil, invalid
				}
			case "text_end", "thinking_end":
				if event.Content == nil {
					return nil, invalid
				}
			case "toolcall_end":
				if event.ToolCall == nil || event.ToolCall.Type != "toolCall" {
					return nil, invalid
				}
			}
		default:
			return nil, invalid
		}
		if event.ToolCall != nil {
			clean, ok := event.ToolCall.project(true)
			if !ok {
				return nil, invalid
			}
			event.ToolCall = &clean
		}
		msg, err := initProviderReadMessage(rawMessage)
		if err != nil || msg.Role != "assistant" || msg.Provider != provider || msg.Model != model ||
			msg.API == "" || msg.Usage == nil || msg.StopReason == "error" || msg.StopReason == "aborted" {
			return nil, invalid
		}
		output := struct {
			initProviderEvent
			Message *initProviderMessage `json:"message,omitempty"`
			Partial *initProviderMessage `json:"partial,omitempty"`
		}{initProviderEvent: event}
		if terminal {
			if msg.StopReason != event.Reason {
				return nil, invalid
			}
			output.Message = &msg
		} else {
			output.Partial = &msg
		}
		encoded, err := json.Marshal(output)
		if err != nil {
			return nil, invalid
		}
		out.WriteString("data: ")
		out.Write(encoded)
		out.WriteString("\n\n")
	}
	return nil, invalid
}
