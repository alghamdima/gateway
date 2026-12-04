package credits

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// The end-to-end test runs the real gateway binary with the plugin loaded from its config,
// a mock provider behind it, and the real ledger in Postgres. It needs CREDITS_E2E_BINARY
// (the built gateway) on top of what newTestDB needs, and is skipped without it.

const (
	e2ePromptTokens     = 1000
	e2eCompletionTokens = 500
)

// mockProvider answers like the OpenAI API and counts the calls that would cost money.
type mockProvider struct {
	server         *httptest.Server
	chats          atomic.Int64
	images         atomic.Int64
	speech         atomic.Int64
	transcriptions atomic.Int64
	reranks        atomic.Int64
	edits          atomic.Int64
	others         atomic.Int64
	// an OpenAI batch (C8): the JSONL the gateway uploaded, and the files deleted
	batchMu      sync.Mutex
	batchInput   []byte
	deletedFiles []string
	// OpenAI's videos (C8): what each create asked for, by prompt
	videoAsked map[string]url.Values
	// Gemini Omni (C8): the interaction asked for, and what was deleted at Google
	omniAsked   map[string]any
	omniDeleted []string
}

// serveBatch is OpenAI's batch API: the JSONL upload, the batch, finished at once, and its output
// file, one answer with the mock's usage per request uploaded.
func (m *mockProvider) serveBatch(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	m.batchMu.Lock()
	defer m.batchMu.Unlock()
	lines := func() []map[string]any {
		var items []map[string]any
		for line := range strings.SplitSeq(strings.TrimSpace(string(m.batchInput)), "\n") {
			var item map[string]any
			if json.Unmarshal([]byte(line), &item) == nil {
				items = append(items, item)
			}
		}
		return items
	}
	// a batch whose requests all failed has only an error file (OpenAI's, measured live)
	allFail := strings.Contains(string(m.batchInput), "fail every request")
	batch := func(status string) string {
		n := len(lines())
		if allFail {
			return fmt.Sprintf(`{"id":"batch_mock_1","object":"batch","endpoint":"/v1/chat/completions","input_file_id":"file-in-1","error_file_id":"file-err-1","completion_window":"24h","status":%q,"created_at":1,"completed_at":2,"request_counts":{"total":%d,"completed":0,"failed":%d}}`, status, n, n)
		}
		return fmt.Sprintf(`{"id":"batch_mock_1","object":"batch","endpoint":"/v1/chat/completions","input_file_id":"file-in-1","output_file_id":"file-out-1","completion_window":"24h","status":%q,"created_at":1,"completed_at":2,"request_counts":{"total":%d,"completed":%d,"failed":0}}`, status, n, n)
	}
	switch {
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/v1/files"):
		_ = r.ParseMultipartForm(64 << 20)
		file, _, err := r.FormFile("file")
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			fmt.Fprint(w, `{"error":{"message":"no file"}}`)
			return
		}
		m.batchInput, _ = io.ReadAll(file)
		fmt.Fprintf(w, `{"id":"file-in-1","object":"file","bytes":%d,"created_at":1,"filename":"batch_requests.jsonl","purpose":"batch","status":"processed"}`, len(m.batchInput))
	case r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/v1/files/"):
		id := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
		m.deletedFiles = append(m.deletedFiles, id)
		fmt.Fprintf(w, `{"id":%q,"object":"file","deleted":true}`, id)
	case strings.HasSuffix(r.URL.Path, "/v1/files/file-err-1/content"):
		for _, item := range lines() {
			fmt.Fprintf(w, `{"id":"batch_req_%[1]s","custom_id":%[1]q,"response":{"status_code":400,"request_id":"r-%[1]s","body":{"error":{"message":"the model rejected this request","type":"invalid_request_error"}}},"error":null}`+"\n", item["custom_id"])
		}
	case strings.HasSuffix(r.URL.Path, "/v1/files/file-out-1/content"):
		for _, item := range lines() {
			fmt.Fprintf(w, `{"id":"batch_req_%[1]s","custom_id":%[1]q,"response":{"status_code":200,"request_id":"r-%[1]s","body":{"id":"chatcmpl-%[1]s","object":"chat.completion","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"message":{"role":"assistant","content":"done"},"finish_reason":"stop"}],"usage":{"prompt_tokens":%[2]d,"completion_tokens":%[3]d,"total_tokens":%[4]d}}},"error":null}`+"\n",
				item["custom_id"], e2ePromptTokens, e2eCompletionTokens, e2ePromptTokens+e2eCompletionTokens)
		}
	case strings.Contains(r.URL.Path, "/v1/files/"):
		fmt.Fprint(w, `{"id":"file-out-1","object":"file","bytes":1,"created_at":1,"filename":"out.jsonl","purpose":"batch_output","status":"processed"}`)
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/v1/batches"):
		fmt.Fprint(w, batch("validating"))
	default:
		fmt.Fprint(w, batch("completed"))
	}
}

// serveVideo is OpenAI's video API: a create (multipart), queued; its status, made at once, or
// failed when the prompt says "fail"; and its content.
func (m *mockProvider) serveVideo(w http.ResponseWriter, r *http.Request) {
	m.batchMu.Lock()
	defer m.batchMu.Unlock()
	if m.videoAsked == nil {
		m.videoAsked = map[string]url.Values{}
	}
	if strings.HasSuffix(r.URL.Path, "/content") {
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write([]byte("MP4-the-generated-video"))
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if r.Method == http.MethodPost {
		_ = r.ParseMultipartForm(32 << 20)
		prompt := r.FormValue("prompt")
		m.videoAsked[prompt] = r.MultipartForm.Value
		id := "video_mock_ok"
		if prompt == "fail" {
			id = "video_mock_fail"
		}
		fmt.Fprintf(w, `{"id":%q,"object":"video","model":"sora-2","status":"queued","seconds":%q,"size":%q,"created_at":1}`, id, r.FormValue("seconds"), r.FormValue("size"))
		return
	}
	id := r.URL.Path[strings.LastIndex(r.URL.Path, "/")+1:]
	if id == "video_mock_fail" {
		fmt.Fprint(w, `{"id":"video_mock_fail","object":"video","model":"sora-2","status":"failed","seconds":"4","size":"720x1280","created_at":1,"error":{"code":"internal_error","message":"the video could not be made"}}`)
		return
	}
	fmt.Fprintf(w, `{"id":%q,"object":"video","model":"sora-2","status":"completed","progress":100,"seconds":"8","size":"1280x720","created_at":1,"completed_at":2,"expires_at":3}`, id)
}

// serveOmni is Gemini Omni's video, as measured on a live key: the interaction, synchronous, with
// its usage and the video's file; the file, ACTIVE; its bytes; and deletes.
func (m *mockProvider) serveOmni(w http.ResponseWriter, r *http.Request) {
	m.batchMu.Lock()
	defer m.batchMu.Unlock()
	switch {
	case r.Method == http.MethodDelete:
		m.omniDeleted = append(m.omniDeleted, strings.TrimPrefix(r.URL.Path, "/v1beta/"))
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{}`)
	case r.Method == http.MethodPost:
		raw, _ := io.ReadAll(r.Body)
		m.omniAsked = map[string]any{}
		_ = json.Unmarshal(raw, &m.omniAsked)
		w.Header().Set("Content-Type", "application/json")
		// a prompt Google makes nothing of: the interaction, and no video in it
		if strings.Contains(string(raw), "make nothing") {
			fmt.Fprint(w, `{"id":"v1_omni_none","status":"failed","usage":{"total_input_tokens":3},"steps":[],"object":"interaction"}`)
			return
		}
		fmt.Fprint(w, `{"id":"v1_omni_1","status":"completed","usage":{"total_tokens":17957,"total_input_tokens":11,"total_output_tokens":17376,"total_thought_tokens":570},"steps":[{"type":"thought","signature":"x"},{"type":"model_output","content":[{"type":"video","mime_type":"video/mp4","uri":"https://generativelanguage.googleapis.com/v1beta/files/omnifile1:download?alt=media"}]}],"object":"interaction","model":"gemini-omni-1.2-flash"}`)
	case strings.HasSuffix(r.URL.Path, ":download"):
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write([]byte("MP4-the-omni-video"))
	default:
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"name":"files/omnifile1","mimeType":"video/mp4","createTime":"2026-12-01T20:03:18.262023Z","state":"ACTIVE","videoMetadata":{"videoDuration":"3s"},"source":"GENERATED"}`)
	}
}

func newMockProvider(t *testing.T) *mockProvider {
	m := &mockProvider{}
	m.server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Cohere, called with its own key: its model list and its rerank (C8)
		if strings.Contains(r.Header.Get("Authorization"), "sk-mock-cohere") {
			w.Header().Set("Content-Type", "application/json")
			if strings.HasSuffix(r.URL.Path, "/v2/rerank") {
				m.reranks.Add(1)
				raw, _ := io.ReadAll(r.Body)
				if strings.Contains(string(raw), e2eNoUsagePrompt) {
					fmt.Fprint(w, `{"id":"rr-1","results":[{"index":1,"relevance_score":0.9},{"index":0,"relevance_score":0.2}]}`)
					return
				}
				fmt.Fprint(w, `{"id":"rr-1","results":[{"index":1,"relevance_score":0.9},{"index":0,"relevance_score":0.2}],"meta":{"billed_units":{"search_units":1}}}`)
				return
			}
			fmt.Fprint(w, `{"models":[{"name":"rerank-english-v3.0","endpoints":["rerank"]}]}`)
			return
		}
		if strings.Contains(r.URL.Path, "/v1beta/interactions") || strings.Contains(r.URL.Path, "/v1beta/files") {
			m.serveOmni(w, r)
			return
		}
		if strings.Contains(r.URL.Path, "/v1/videos") {
			m.serveVideo(w, r)
			return
		}
		if strings.Contains(r.URL.Path, "/v1/files") || strings.Contains(r.URL.Path, "/v1/batches") {
			m.serveBatch(w, r)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/images/edits") {
			// OpenAI's edit answer: the edited image, its reference image counted in the usage
			m.edits.Add(1)
			_ = r.ParseMultipartForm(64 << 20)
			if r.MultipartForm == nil || len(r.MultipartForm.File["image[]"])+len(r.MultipartForm.File["image"]) == 0 {
				w.WriteHeader(http.StatusBadRequest)
				fmt.Fprint(w, `{"error":{"message":"no image","type":"invalid_request_error"}}`)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"created":1,"data":[{"b64_json":"ZWRpdGVk"}],"usage":{"input_tokens":1033,"input_tokens_details":{"image_tokens":1024,"text_tokens":9},"output_tokens":196,"output_tokens_details":{"image_tokens":196},"total_tokens":1229}}`)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/audio/transcriptions") {
			// OpenAI's transcription answer, with its duration as usage, unless the file asks for none
			m.transcriptions.Add(1)
			_ = r.ParseMultipartForm(32 << 20)
			w.Header().Set("Content-Type", "application/json")
			if r.FormValue("prompt") == e2eNoUsagePrompt {
				fmt.Fprint(w, `{"text":"the words that were heard"}`)
				return
			}
			fmt.Fprint(w, `{"text":"the words that were heard","usage":{"type":"duration","seconds":3}}`)
			return
		}
		if strings.HasSuffix(r.URL.Path, "/audio/speech") {
			// OpenAI's speech answer: the audio itself, and no usage
			m.speech.Add(1)
			w.Header().Set("Content-Type", "audio/mpeg")
			_, _ = w.Write([]byte("ID3-the-generated-audio"))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/images/generations") {
			// gpt-image's answer: inline images, and its usage in tokens unless asked for none (E2, C8)
			m.images.Add(1)
			var body struct {
				Prompt string `json:"prompt"`
				N      int    `json:"n"`
			}
			raw, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(raw, &body)
			images := max(body.N, 1)
			data := strings.TrimSuffix(strings.Repeat(`{"b64_json":"aGVsbG8="},`, images), ",")
			usage := fmt.Sprintf(`,"usage":{"input_tokens":%d,"output_tokens":%d,"total_tokens":%d,"input_tokens_details":{"text_tokens":%d,"image_tokens":0}}`,
				e2eImageInputTokens, images*e2eImageOutputTokens, e2eImageInputTokens+images*e2eImageOutputTokens, e2eImageInputTokens)
			if body.Prompt == e2eNoUsagePrompt {
				usage = ""
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"created":1,"data":[%s],"quality":"high","size":"1024x1024","output_format":"png"%s}`, data, usage)
			return
		}
		if !strings.HasSuffix(r.URL.Path, "/chat/completions") {
			if r.Method != http.MethodGet {
				m.others.Add(1)
			}
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"object":"list","data":[{"id":"gpt-4o-mini","object":"model","owned_by":"openai"},{"id":"gpt-image-1","object":"model","owned_by":"openai"},{"id":"gpt-image-2","object":"model","owned_by":"openai"},{"id":"gpt-image-2.5-flare","object":"model","owned_by":"openai"},{"id":"tts-1","object":"model","owned_by":"openai"},{"id":"gpt-4o-mini-tts","object":"model","owned_by":"openai"},{"id":"gpt-transcribe","object":"model","owned_by":"openai"},{"id":"whisper-1","object":"model","owned_by":"openai"},{"id":"sora-2","object":"model","owned_by":"openai"}]}`)
			return
		}
		m.chats.Add(1)
		var body struct {
			Stream   bool `json:"stream"`
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &body)
		usage := fmt.Sprintf(`{"prompt_tokens":%d,"completion_tokens":%d,"total_tokens":%d}`, e2ePromptTokens, e2eCompletionTokens, e2ePromptTokens+e2eCompletionTokens)
		noUsage := len(body.Messages) > 0 && body.Messages[0].Content == e2eNoUsagePrompt
		if !body.Stream && noUsage {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"id":"chatcmpl-1","object":"chat.completion","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"message":{"role":"assistant","content":"Here is an answer that the provider did not count for us."},"finish_reason":"stop"}]}`)
			return
		}
		if !body.Stream {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprintf(w, `{"id":"chatcmpl-1","object":"chat.completion","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"message":{"role":"assistant","content":"hello"},"finish_reason":"stop"}],"usage":%s}`, usage)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)
		send := func(payload string) {
			fmt.Fprintf(w, "data: %s\n\n", payload)
			if flusher != nil {
				flusher.Flush()
			}
		}
		if len(body.Messages) > 0 && body.Messages[0].Content == e2eSlowPrompt {
			// a long stream: a chunk a second, then the usage
			for range 6 {
				send(`{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":"tick "},"finish_reason":null}]}`)
				time.Sleep(time.Second)
			}
			send(fmt.Sprintf(`{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[],"usage":%s}`, usage))
			send("[DONE]")
			return
		}
		if len(body.Messages) > 0 && body.Messages[0].Content == e2eStallPrompt {
			// some text, then nothing until the caller gives up: usage never arrives
			for range 4 {
				send(fmt.Sprintf(`{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":%q},"finish_reason":null}]}`, strings.Repeat("a", 100)))
			}
			select {
			case <-r.Context().Done():
			case <-time.After(30 * time.Second):
			}
			return
		}
		if noUsage {
			// a whole answer, finished, and never a usage chunk
			for _, word := range []string{"Here is a streamed answer ", "that the provider did not count for us."} {
				send(fmt.Sprintf(`{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":%q},"finish_reason":null}]}`, word))
			}
			send(`{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`)
			send("[DONE]")
			return
		}
		for _, word := range []string{"hel", "lo"} {
			send(fmt.Sprintf(`{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{"content":%q},"finish_reason":null}]}`, word))
		}
		send(`{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`)
		send(fmt.Sprintf(`{"id":"chatcmpl-1","object":"chat.completion.chunk","created":1,"model":"gpt-4o-mini","choices":[],"usage":%s}`, usage))
		send("[DONE]")
	}))
	t.Cleanup(m.server.Close)
	return m
}

// e2eStallPrompt makes the mock provider stream a little and then stall;
// e2eSlowPrompt makes it stream for six seconds.
const (
	e2eStallPrompt = "stall"
	e2eSlowPrompt  = "slow"
	// what the mock's gpt-image answer reports for each image, and for the prompt
	e2eImageOutputTokens = 4160
	e2eImageInputTokens  = 12
	// the staff-set most tokens of one gpt-image-1 image in the test catalog
	e2eImageTokensMax = 6240
	// the staff-set most audio tokens 1,000 characters of input make, for gpt-4o-mini-tts
	e2eSpeechTokensPer1k = 2000
	// a provider that answers without saying what it used (E2)
	e2eNoUsagePrompt = "answer without usage"
)

const (
	e2eAdminUser     = "e2e-admin"
	e2eAdminPassword = "e2e-admin-password"
)

type e2eGateway struct {
	url string
	// logPath is the gateway's own log, for what it says at boot.
	logPath string
	// restart stops the gateway and starts it again on the same data, as a deploy or a crash does
	restart func(t *testing.T)
}

// shippedConfig is the config we deploy (apps/gateway/compose/config.json):
// content logging, retention, inference auth, the admin, the encryption key and
// the credits plugin are tested as shipped, not as each test would set them.
// The Postgres stores are left out: the gateway's default local stores (SQLite)
// serve the tests, which is why the binary is started with -allow-sqlite.
func shippedConfig(t *testing.T, migrations string) map[string]any {
	t.Helper()
	path := filepath.Join(filepath.Dir(filepath.Dir(filepath.Dir(migrations))), "apps", "gateway", "compose", "config.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	var shipped map[string]any
	if err := json.Unmarshal(raw, &shipped); err != nil || shipped["client"] == nil {
		t.Fatalf("%s has no client block: %v", path, err)
	}
	delete(shipped, "config_store")
	delete(shipped, "logs_store")
	return shipped
}

// shippedEnv is what the shipped config reads from the environment.
func shippedEnv(ledgerURL string) []string {
	return []string{
		"GATEWAY_ADMIN_USER=" + e2eAdminUser,
		"GATEWAY_ADMIN_PASSWORD=" + e2eAdminPassword,
		"GATEWAY_ENCRYPTION_KEY=e2e-encryption-key-0123456789abcdef",
		"GATEWAY_LEDGER_DATABASE_URL=" + ledgerURL,
	}
}

// startGateway boots the binary with the shipped config, charging the ledger at
// ledgerURL, and waits for /health.
func startGateway(t *testing.T, binary string, provider *mockProvider, ledgerURL string, organizations []string) *e2eGateway {
	t.Helper()
	return bootGateway(t, binary, provider, nil, shippedEnv(ledgerURL), organizations)
}

// startGatewayWithCredits replaces the shipped credits plugin config with creditsConfig.
func startGatewayWithCredits(t *testing.T, binary string, provider *mockProvider, creditsConfig map[string]any, organizations []string) *e2eGateway {
	t.Helper()
	return bootGateway(t, binary, provider, creditsConfig, shippedEnv(""), organizations)
}

// e2eKeyAccess is what the key of an organization may reach, where a test narrows it as the
// control plane does for a data policy or a guardrail; every other key reaches every model of
// every provider. The package's tests do not run in parallel.
var e2eKeyAccess = map[string][]map[string]any{}

func bootGateway(t *testing.T, binary string, provider *mockProvider, creditsConfig map[string]any, env []string, organizations []string) *e2eGateway {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()

	migrations, _ := migrationsDir()
	pricing := filepath.Join(filepath.Dir(filepath.Dir(filepath.Dir(migrations))), "apps", "gateway", "examples", "configs", "withlocalpricingfiles")

	// allowed_models and key_ids both default to deny-all: a key that lists neither can call nothing
	providerConfigs := []map[string]any{
		{"provider": "openai", "allowed_models": []string{"*"}, "key_ids": []string{"*"}},
		{"provider": "cohere", "allowed_models": []string{"*"}, "key_ids": []string{"*"}},
		{"provider": "gemini", "allowed_models": []string{"*"}, "key_ids": []string{"*"}},
	}
	customers := []map[string]any{}
	keys := []map[string]any{{
		"id": "vk-no-org", "name": "no organization", "value": "sk-bf-e2e-no-organization", "is_active": true,
		"provider_configs": providerConfigs,
	}}
	for _, org := range organizations {
		customers = append(customers, map[string]any{"id": org, "name": org})
		configs := providerConfigs
		if narrowed, ok := e2eKeyAccess[org]; ok {
			configs = narrowed
		}
		keys = append(keys, map[string]any{
			"id": "vk-" + org, "name": org, "value": "sk-bf-e2e-" + org, "is_active": true, "customer_id": org,
			"provider_configs": configs,
		})
	}
	config := shippedConfig(t, migrations)
	// what a deployment adds at run time: providers, customers and keys, and pricing
	config["providers"] = map[string]any{"openai": map[string]any{
		"keys":           []map[string]any{{"name": "mock", "value": "sk-mock-upstream", "models": []string{"*"}, "weight": 1, "use_for_batch_api": true}},
		"network_config": map[string]any{"base_url": provider.server.URL, "allow_private_network": true, "max_retries": 0},
	}, "cohere": map[string]any{
		"keys":           []map[string]any{{"name": "mock-cohere", "value": "sk-mock-cohere", "models": []string{"*"}, "weight": 1}},
		"network_config": map[string]any{"base_url": provider.server.URL, "allow_private_network": true, "max_retries": 0},
	}, "gemini": map[string]any{
		"keys":           []map[string]any{{"name": "mock-gemini", "value": "mock-gemini-key", "models": []string{"*"}, "weight": 1}},
		"network_config": map[string]any{"base_url": provider.server.URL + "/v1beta", "allow_private_network": true, "max_retries": 0},
	}}
	config["governance"] = map[string]any{"customers": customers, "virtual_keys": keys}
	config["framework"] = map[string]any{"pricing": map[string]any{
		"pricing_url":          "file://" + filepath.Join(pricing, "pricing.json"),
		"model_parameters_url": "file://" + filepath.Join(pricing, "model-parameters.json"),
	}}
	if creditsConfig != nil {
		config["plugins"] = []map[string]any{{"name": PluginName, "enabled": true, "config": creditsConfig}}
	}
	appDir := t.TempDir()
	raw, _ := json.MarshalIndent(config, "", "  ")
	if err := os.WriteFile(filepath.Join(appDir, "config.json"), raw, 0o600); err != nil {
		t.Fatal(err)
	}

	logPath := filepath.Join(appDir, "gateway.log")
	logFile, _ := os.Create(logPath)
	var cmd *exec.Cmd
	launch := func(t *testing.T) {
		t.Helper()
		cmd = exec.Command(binary, "-allow-sqlite", "-app-dir", appDir, "-port", fmt.Sprint(port), "-host", "127.0.0.1")
		cmd.Stdout, cmd.Stderr = logFile, logFile
		cmd.Env = append(os.Environ(), env...)
		if err := cmd.Start(); err != nil {
			t.Fatalf("start %s: %v", binary, err)
		}
	}
	launch(t)
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_, _ = cmd.Process.Wait()
		logFile.Close()
		if t.Failed() {
			if out, err := os.ReadFile(logPath); err == nil {
				lines := strings.Split(string(out), "\n")
				t.Logf("gateway log (last lines):\n%s", strings.Join(lines[max(0, len(lines)-40):], "\n"))
			}
		}
	})

	gw := &e2eGateway{url: fmt.Sprintf("http://127.0.0.1:%d", port), logPath: logPath}
	healthy := func(t *testing.T) {
		t.Helper()
		deadline := time.Now().Add(90 * time.Second)
		for time.Now().Before(deadline) {
			if resp, err := http.Get(gw.url + "/health"); err == nil {
				resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					return
				}
			}
			time.Sleep(250 * time.Millisecond)
		}
		t.Fatal("the gateway did not become healthy")
	}
	healthy(t)
	gw.restart = func(t *testing.T) {
		t.Helper()
		_ = cmd.Process.Kill()
		_, _ = cmd.Process.Wait()
		launch(t)
		healthy(t)
	}
	return gw
}

func (g *e2eGateway) post(t *testing.T, path, key string, body map[string]any) (int, string) {
	t.Helper()
	status, out, _ := g.postWithHeaders(t, path, key, body)
	return status, out
}

// postFile sends a multipart upload, as OpenAI's SDK sends audio to transcribe.
func (g *e2eGateway) postFile(t *testing.T, path, key string, fields map[string]string, file []byte) (int, string) {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for name, value := range fields {
		_ = writer.WriteField(name, value)
	}
	// OpenAI's edit route takes the image as "image", its transcription route the audio as "file"
	field, name := "file", "clip.mp3"
	if strings.HasSuffix(path, "/images/edits") {
		field, name = "image", "picture.png"
	}
	part, _ := writer.CreateFormFile(field, name)
	_, _ = part.Write(file)
	_ = writer.Close()
	req, _ := http.NewRequest(http.MethodPost, g.url+path, &body)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", path, err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(out)
}

func (g *e2eGateway) postWithHeaders(t *testing.T, path, key string, body map[string]any) (int, string, http.Header) {
	t.Helper()
	raw, _ := json.Marshal(body)
	req, _ := http.NewRequest(http.MethodPost, g.url+path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", path, err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(out), resp.Header
}

// e2eRefusal is a refusal as a client reads it (SPEC API-08, docs/platform/api-errors.md): the
// HTTP status as error.code, a message and type, and the metadata.
type e2eRefusal struct {
	Error struct {
		Code     int            `json:"code"`
		Message  string         `json:"message"`
		Type     string         `json:"type"`
		Metadata map[string]any `json:"metadata"`
	} `json:"error"`
}

// checkRefusal reads a refusal body and checks the contract every refusal keeps.
func checkRefusal(t *testing.T, status int, body string, wantSource, wantReason string) e2eRefusal {
	t.Helper()
	var refusal e2eRefusal
	if err := json.Unmarshal([]byte(body), &refusal); err != nil {
		t.Fatalf("not JSON: %s", body)
	}
	if refusal.Error.Code != status || refusal.Error.Message == "" || refusal.Error.Type == "" {
		t.Fatalf("error object %+v: want code %d, a message and a type", refusal.Error, status)
	}
	m := refusal.Error.Metadata
	if m["limit_source"] != wantSource || m["reason"] != wantReason || m["remedy_hint"] == "" || m["remedy_hint"] == nil {
		t.Fatalf("metadata %v: want %s %s with a remedy hint", m, wantSource, wantReason)
	}
	return refusal
}

// hasProviderKey asks the gateway whether it holds a provider key with this id.
func (g *e2eGateway) hasProviderKey(t *testing.T, keyID string) bool {
	t.Helper()
	req, _ := http.NewRequest(http.MethodGet, g.url+"/api/keys", nil)
	req.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var keys []struct {
		KeyID string `json:"key_id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&keys); err != nil {
		t.Fatalf("GET /api/keys: %v", err)
	}
	for _, key := range keys {
		if keyID != "" && key.KeyID == keyID {
			return true
		}
	}
	return false
}

func chatBody(stream bool) map[string]any {
	return map[string]any{
		"model": "openai/gpt-4o-mini", "max_tokens": 600, "stream": stream,
		"messages": []map[string]any{{"role": "user", "content": "say hello"}},
	}
}

// ledgerURL is the test database reached as the gateway_ledger role, the way production is.
func ledgerURL(t *testing.T, db *testDB) string {
	t.Helper()
	u, err := url.Parse(os.Getenv("CREDITS_TEST_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/" + db.admin.Config().ConnConfig.Database
	q := u.Query()
	q.Set("options", "-c role=gateway_ledger")
	u.RawQuery = q.Encode()
	return u.String()
}

// settled waits until the organization has no open hold: settlement happens after the response.
func settled(t *testing.T, db *testDB, org string) accountState {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for {
		s := db.state(t, org)
		if s.Held == 0 || time.Now().After(deadline) {
			return db.consistent(t, org)
		}
		time.Sleep(100 * time.Millisecond)
	}
}

func TestEndToEnd_TheGatewayChargesTheLedger(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	provider := newMockProvider(t)
	funded := db.organization(t, usd)
	broke := db.organization(t, 10)
	cutOff := db.organization(t, usd)
	counted := db.organization(t, usd)
	countedStream := db.organization(t, usd)
	imaged := db.organization(t, 10*usd)
	imagedNoUsage := db.organization(t, usd)
	imagedByTokens := db.organization(t, usd)
	spoken := db.organization(t, usd)
	spokenByTokens := db.organization(t, usd)
	heard := db.organization(t, usd)
	heardNoUsage := db.organization(t, usd)
	ranked := db.organization(t, usd)
	rankedNoUsage := db.organization(t, usd)
	edited := db.organization(t, usd)
	editedByRoute := db.organization(t, usd)
	db.publish(t, "cohere", "rerank-english-v3.0")
	db.publish(t, "openai", "gpt-transcribe")
	db.publish(t, "openai", "tts-1")
	db.publish(t, "openai", "gpt-4o-mini-tts")
	if _, err := db.admin.Exec(context.Background(), `UPDATE catalog_model_endpoint SET speech_output_tokens_per_1k_chars = $1 WHERE provider_model = 'gpt-4o-mini-tts'`, e2eSpeechTokensPer1k); err != nil {
		t.Fatal(err)
	}
	db.publish(t, "openai", "gpt-image-1")
	db.publish(t, "openai", "gpt-image-2")
	db.publish(t, "openai", "gpt-image-2.5-flare")
	if _, err := db.admin.Exec(context.Background(), `UPDATE catalog_model_endpoint SET image_output_tokens_max = $1, image_input_tokens_max = 2500 WHERE provider_model IN ('gpt-image-1', 'gpt-image-2.5-flare')`, e2eImageTokensMax); err != nil {
		t.Fatal(err)
	}
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{funded, broke, cutOff, counted, countedStream, imaged, imagedNoUsage, imagedByTokens, spoken, spokenByTokens, heard, heardNoUsage, ranked, rankedNoUsage, edited, editedByRoute})

	// gpt-4o-mini in the local pricing file: 0.15 USD per million input tokens, 0.60 per million output
	providerCost := e2ePromptTokens*0.15e-6 + e2eCompletionTokens*0.60e-6 // 0.00045 USD
	// in SAR at the rate the migration seeds (3.75, the peg), with no markup: 0.00045 x 3.75 =
	// 1,687.5 micro-SAR on paper, but the float sum is a hair under 0.00045, so the exact
	// conversion of the value actually held is 1,687.4999... and rounds to 1,687
	const charge = int64(1687)
	if got, err := toMicroSAR(providerCost, pegRate); err != nil || got != charge {
		t.Fatalf("expected charge: %d, %v", got, err)
	}

	for _, tc := range []struct {
		name         string
		stream       bool
		organization string
	}{{"whole", false, counted}, {"streamed", true, countedStream}} {
		t.Run("an answer without usage is charged for the tokens the gateway counts (E2), "+tc.name, func(t *testing.T) {
			body := chatBody(tc.stream)
			body["messages"] = []map[string]any{{"role": "user", "content": e2eNoUsagePrompt}}
			status, out := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+tc.organization, body)
			if status != 200 || !strings.Contains(out, "did not count") {
				t.Fatalf("status %d: %s", status, out)
			}
			var charged int64
			var byGateway bool
			var prompt, completion int
			deadline := time.Now().Add(10 * time.Second)
			for time.Now().Before(deadline) {
				err := db.admin.QueryRow(context.Background(), `SELECT -amount, coalesce((metadata->>'usage_counted_by_gateway')::bool, false),
				coalesce((metadata->>'prompt_tokens')::int, 0), coalesce((metadata->>'completion_tokens')::int, 0)
				FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, tc.organization).Scan(&charged, &byGateway, &prompt, &completion)
				if err == nil {
					break
				}
				time.Sleep(100 * time.Millisecond)
			}
			if charged <= 0 || !byGateway || prompt <= 0 || completion <= 0 {
				t.Fatalf("charged %d micro-SAR, counted by the gateway %v, tokens %d + %d", charged, byGateway, prompt, completion)
			}
			// the gateway's own log records the same cost, so the daily reconciliation agrees with the ledger
			loggedCostIsCharged(t, gw, db, tc.organization)
		})
	}

	t.Run("a chat completion is charged once at the provider's cost times the rate, in SAR", func(t *testing.T) {
		status, body := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+funded, chatBody(false))
		if status != 200 || !strings.Contains(body, "hello") {
			t.Fatalf("status %d: %s", status, body)
		}
		s := settled(t, db, funded)
		if s.UsageEntries != 1 || s.Balance != usd-charge || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		var cost float64
		var model, reference string
		// there is no markup to record: the charge is the provider's cost at the rate
		var hasMarkup bool
		err := db.admin.QueryRow(context.Background(), `SELECT (metadata->>'provider_cost_usd')::float8, metadata->>'model', reference, metadata ? 'markup_bps' FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, funded).Scan(&cost, &model, &reference, &hasMarkup)
		if err != nil || cost < providerCost-1e-9 || cost > providerCost+1e-9 || !strings.Contains(model, "gpt-4o-mini") || reference == "" || hasMarkup {
			t.Fatalf("entry: cost=%v model=%q reference=%q markup recorded=%v err=%v", cost, model, reference, hasMarkup, err)
		}
		// the provider key that served it is on the entry: the gateway's own id for it
		var providerKey string
		err = db.admin.QueryRow(context.Background(), `SELECT coalesce(metadata->>'provider_key_id', '') FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, funded).Scan(&providerKey)
		if err != nil || !gw.hasProviderKey(t, providerKey) {
			t.Fatalf("provider key on the entry: %q, %v", providerKey, err)
		}
		var prompt, completion int
		err = db.admin.QueryRow(context.Background(), `SELECT (metadata->>'prompt_tokens')::int, (metadata->>'completion_tokens')::int FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, funded).Scan(&prompt, &completion)
		if err != nil || prompt != e2ePromptTokens || completion != e2eCompletionTokens {
			t.Fatalf("token counts on the entry: %d %d %v", prompt, completion, err)
		}
		// the entry stores the provider's USD cost, the official rate, the spread (none is
		// seeded) and the effective rate it was converted at, as columns, and the hold it
		// settled was taken at the same rate
		var amount, costMicroUSD, rate, spread, effective, holdEffective int64
		err = db.admin.QueryRow(context.Background(), `
			SELECT -e.amount, e.cost_micro_usd, e.usd_to_sar_rate_e6, e.fx_spread_bps, e.effective_usd_to_sar_rate_e6, r.effective_usd_to_sar_rate_e6
			  FROM credit_ledger_entry e JOIN credit_reservation r ON e.idempotency_key = 'usage:' || r.id
			 WHERE e.organization_id = $1 AND e.kind = 'usage'`, funded).Scan(&amount, &costMicroUSD, &rate, &spread, &effective, &holdEffective)
		if err != nil || amount != charge || costMicroUSD != 450 || rate != pegRate || spread != 0 || effective != pegRate || holdEffective != pegRate {
			t.Fatalf("entry: %d micro-SAR for %d micro-USD at %d + %d bps = %d (hold at %d), err=%v; want %d for 450 at %d", amount, costMicroUSD, rate, spread, effective, holdEffective, err, charge, pegRate)
		}
	})

	t.Run("a streamed completion is charged once, after its final chunk", func(t *testing.T) {
		status, body := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+funded, chatBody(true))
		if status != 200 || !strings.Contains(body, "[DONE]") {
			t.Fatalf("status %d: %s", status, body)
		}
		s := settled(t, db, funded)
		if s.UsageEntries != 2 || s.Balance != usd-2*charge || s.Held != 0 {
			t.Fatalf("state %+v, want two usage entries of %d", s, charge)
		}
	})

	t.Run("a stream the caller abandons is charged its input and what was streamed", func(t *testing.T) {
		body := chatBody(true)
		body["messages"] = []map[string]any{{"role": "user", "content": e2eStallPrompt}}
		raw, _ := json.Marshal(body)
		req, _ := http.NewRequest(http.MethodPost, gw.url+"/v1/chat/completions", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+cutOff)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		// read until the streamed text has arrived, then hang up
		var seen strings.Builder
		buf := make([]byte, 4096)
		for strings.Count(seen.String(), "aaaa") < 4*25 {
			n, err := resp.Body.Read(buf)
			seen.Write(buf[:n])
			if err != nil {
				t.Fatalf("stream ended before the text arrived: %v: %s", err, seen.String())
			}
		}
		resp.Body.Close()

		s := settled(t, db, cutOff)
		if s.UsageEntries != 1 || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry and no open hold", s)
		}
		// the provider never reported usage; the gateway counts the prompt and the
		// text received (core/streamusage, fed by the logging plugin's record of the stream)
		var cost, held int64
		var prompt, completion int
		err = db.admin.QueryRow(context.Background(), `SELECT -amount, (metadata->>'held')::bigint, coalesce((metadata->>'prompt_tokens')::int, 0), coalesce((metadata->>'completion_tokens')::int, 0) FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, cutOff).Scan(&cost, &held, &prompt, &completion)
		if err != nil || cost <= 0 || cost > held || prompt == 0 || completion == 0 {
			t.Fatalf("entry: cost=%d held=%d prompt=%d completion=%d err=%v", cost, held, prompt, completion, err)
		}
	})

	t.Run("a request whose cost the hold cannot bound is refused and the provider is never called", func(t *testing.T) {
		before := provider.chats.Load()
		for name, extra := range map[string]map[string]any{
			"priority tier":     {"service_tier": "priority"},
			"server-side tools": {"tools": []map[string]any{{"type": "web_search"}}},
		} {
			body := chatBody(false)
			for k, v := range extra {
				body[k] = v
			}
			status, out := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+funded, body)
			if status != 400 || !strings.Contains(out, ErrorTypeUnsupportedRequest) {
				t.Errorf("%s: status %d: %s", name, status, out)
			}
			checkRefusal(t, status, out, "credits", ReasonCostCannotBeBounded)
		}
		if provider.chats.Load() != before {
			t.Fatal("the provider was called for a request that was refused")
		}
	})

	t.Run("a balance that cannot cover the request gets 402 and the provider is never called", func(t *testing.T) {
		before := provider.chats.Load()
		status, body, headers := gw.postWithHeaders(t, "/v1/chat/completions", "sk-bf-e2e-"+broke, chatBody(false))
		if status != 402 || !strings.Contains(body, ErrorTypeInsufficientCredits) {
			t.Fatalf("status %d: %s", status, body)
		}
		// 10 micro-SAR against a hold of thousands: retrying will not help, so no Retry-After
		refusal := checkRefusal(t, status, body, "credits", ReasonRequestExceedsBalance)
		if m := refusal.Error.Metadata; m["balance"] != 0.00001 || m["currency"] != "SAR" || m["required"] == nil {
			t.Fatalf("amounts %v", m)
		}
		if headers.Get("Retry-After") != "" {
			t.Fatal("Retry-After on a refusal retrying cannot fix")
		}
		if provider.chats.Load() != before {
			t.Fatal("the provider was called for a request that was refused")
		}
		if s := db.consistent(t, broke); s.Balance != 10 || s.Held != 0 || s.UsageEntries != 0 {
			t.Fatalf("state %+v", s)
		}
	})

	t.Run("a key with no organization gets 403 and the provider is never called", func(t *testing.T) {
		before := provider.chats.Load()
		status, body := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-no-organization", chatBody(false))
		if status != 403 || !strings.Contains(body, ErrorTypeNoOrganization) {
			t.Fatalf("status %d: %s", status, body)
		}
		checkRefusal(t, status, body, "key", ReasonKeyHasNoOrganization)
		if provider.chats.Load() != before {
			t.Fatal("the provider was called for a request that was refused")
		}
	})

	t.Run("a request type still switched off is refused and the provider is never called", func(t *testing.T) {
		// a model the key may use reaches the plugin, which refuses the switched-off type in the
		// error contract (SPEC API-08), with no Retry-After: switching it on is not a matter of time
		before := provider.others.Load()
		status, body, headers := gw.postWithHeaders(t, "/v1/decisions", "sk-bf-e2e-"+funded, map[string]any{"model": "openai/gpt-4o-mini", "input": "hello", "questions": []map[string]any{{"id": "q1", "type": "noun", "question": "what?"}}})
		if status != 403 || !strings.Contains(body, ErrorTypeUnsupportedRequest) {
			t.Fatalf("status %d: %s", status, body)
		}
		if refusal := checkRefusal(t, status, body, "request_type", ReasonRequestTypeNotEnabled); refusal.Error.Metadata["request_type"] != "decisions" {
			t.Fatalf("metadata %v", refusal.Error.Metadata)
		}
		if headers.Get("Retry-After") != "" {
			t.Fatal("Retry-After on a switched-off request type")
		}
		if provider.others.Load() != before {
			t.Fatal("the provider was called for a request that was refused")
		}
		if s := db.consistent(t, funded); s.UsageEntries != 2 || s.Held != 0 {
			t.Fatalf("state %+v", s)
		}
	})

	t.Run("images are charged once, at the model's price for their size and quality, in SAR (C8)", func(t *testing.T) {
		status, body := gw.post(t, "/v1/images/generations", "sk-bf-e2e-"+imaged, map[string]any{"model": "openai/gpt-image-1", "prompt": "a cat on a roof", "n": 2, "quality": "high"})
		if status != 200 || !strings.Contains(body, "b64_json") {
			t.Fatalf("status %d: %s", status, body)
		}
		// gpt-image-1 in the local pricing file: 5 USD per million input tokens, and 0.167 USD for a
		// high-quality 1024x1024 image, which the answer reports as output tokens alone
		charge, err := toMicroSAR(e2eImageInputTokens*5e-6+2*0.167, pegRate)
		if err != nil {
			t.Fatal(err)
		}
		if s := settled(t, db, imaged); s.UsageEntries != 1 || s.Balance != 10*usd-charge || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		var images int
		var quality string
		if err := db.admin.QueryRow(context.Background(), `SELECT (metadata->>'images')::int, metadata->>'image_quality' FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, imaged).Scan(&images, &quality); err != nil || images != 2 || quality != "high" {
			t.Fatalf("metadata: %d %q %v", images, quality, err)
		}
		loggedCostIsCharged(t, gw, db, imaged)
	})

	t.Run("an image answer without usage is never free (C8)", func(t *testing.T) {
		// a row with a per-image price: the images delivered at it, nothing counted by the gateway
		status, body := gw.post(t, "/v1/images/generations", "sk-bf-e2e-"+imagedNoUsage, map[string]any{"model": "openai/gpt-image-1", "prompt": e2eNoUsagePrompt})
		if status != 200 {
			t.Fatalf("status %d: %s", status, body)
		}
		perImage, _ := toMicroSAR(0.167, pegRate)
		if s := settled(t, db, imagedNoUsage); s.UsageEntries != 1 || usd-s.Balance != perImage || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, perImage)
		}
		loggedCostIsCharged(t, gw, db, imagedNoUsage)
		// a row priced only by tokens: the staff-set most tokens of each image, counted by the gateway
		status, body = gw.post(t, "/v1/images/generations", "sk-bf-e2e-"+imagedByTokens, map[string]any{"model": "openai/gpt-image-2.5-flare", "prompt": e2eNoUsagePrompt})
		if status != 200 {
			t.Fatalf("status %d: %s", status, body)
		}
		least, _ := toMicroSAR(e2eImageTokensMax*3e-5, pegRate)
		if s := settled(t, db, imagedByTokens); s.UsageEntries != 1 || usd-s.Balance < least || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of at least %d", s, least)
		}
		var byGateway bool
		if err := db.admin.QueryRow(context.Background(), `SELECT coalesce((metadata->>'usage_counted_by_gateway')::bool, false) FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, imagedByTokens).Scan(&byGateway); err != nil || !byGateway {
			t.Fatalf("counted by the gateway: %v %v", byGateway, err)
		}
		// the usage counted is put on the answer before the log is written, so the log agrees
		loggedCostIsCharged(t, gw, db, imagedByTokens)
	})

	t.Run("speech is charged by its characters, and audio comes back (C8)", func(t *testing.T) {
		input := "Hello, this is a test of the speech route."
		status, body := gw.post(t, "/v1/audio/speech", "sk-bf-e2e-"+spoken, map[string]any{"model": "openai/tts-1", "input": input, "voice": "alloy"})
		if status != 200 || body != "ID3-the-generated-audio" {
			t.Fatalf("status %d: %q", status, body)
		}
		// tts-1 in the local pricing file: 15 USD per million characters
		charge, err := toMicroSAR(float64(len(input))*1.5e-5, pegRate)
		if err != nil {
			t.Fatal(err)
		}
		if s := settled(t, db, spoken); s.UsageEntries != 1 || usd-s.Balance != charge || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		var characters int
		var byGateway bool
		if err := db.admin.QueryRow(context.Background(), `SELECT (metadata->>'input_characters')::int, coalesce((metadata->>'usage_counted_by_gateway')::bool, false) FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, spoken).Scan(&characters, &byGateway); err != nil || characters != len(input) || byGateway {
			t.Fatalf("metadata: %d characters, counted by the gateway %v, %v", characters, byGateway, err)
		}
		loggedCostIsCharged(t, gw, db, spoken)
	})

	t.Run("speech priced by its output audio, answered without usage, is charged the most its input can make (C8)", func(t *testing.T) {
		input := strings.Repeat("a", 500)
		status, _ := gw.post(t, "/v1/audio/speech", "sk-bf-e2e-"+spokenByTokens, map[string]any{"model": "openai/gpt-4o-mini-tts", "input": input, "voice": "alloy"})
		if status != 200 {
			t.Fatalf("status %d", status)
		}
		// 500 characters x 2,000 tokens per 1,000 = 1,000 audio tokens at 12 USD per million
		least, _ := toMicroSAR(1000*1.2e-5, pegRate)
		s := settled(t, db, spokenByTokens)
		if s.UsageEntries != 1 || usd-s.Balance < least || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of at least %d", s, least)
		}
		loggedCostIsCharged(t, gw, db, spokenByTokens)
		// a parameter the hold cannot price is refused by name, and the speech stream is not open:
		// both before the provider
		before := provider.speech.Load()
		if status, body := gw.post(t, "/v1/audio/speech", "sk-bf-e2e-"+spokenByTokens, map[string]any{"model": "openai/tts-1", "input": "x", "voice": "alloy", "stream_format": "sse"}); status != 403 || !strings.Contains(body, ErrorTypeUnsupportedRequest) {
			t.Fatalf("a streamed speech: status %d: %s", status, body)
		}
		status, body := gw.post(t, "/v1/audio/speech", "sk-bf-e2e-"+spokenByTokens, map[string]any{"model": "openai/tts-1", "input": "x", "voice": "alloy", "with_timestamps": true})
		if status != 400 || !strings.Contains(body, "with_timestamps") || provider.speech.Load() != before {
			t.Fatalf("with_timestamps: status %d: %s", status, body)
		}
	})

	t.Run("a transcription is held for the most its file can hold and charged the seconds heard (C8)", func(t *testing.T) {
		// 60,000 bytes of audio at the shipped fewest 750 bytes a second: at most 80 seconds held
		status, body := gw.postFile(t, "/v1/audio/transcriptions", "sk-bf-e2e-"+heard, map[string]string{"model": "openai/gpt-transcribe"}, make([]byte, 60_000))
		if status != 200 || !strings.Contains(body, "the words that were heard") {
			t.Fatalf("status %d: %s", status, body)
		}
		// gpt-transcribe in the local pricing file: 0.000075 USD a second, 3 seconds heard
		charge, err := toMicroSAR(3*7.5e-05, pegRate)
		if err != nil {
			t.Fatal(err)
		}
		if s := settled(t, db, heard); s.UsageEntries != 1 || usd-s.Balance != charge || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		loggedCostIsCharged(t, gw, db, heard)
		// a plain-text answer says nothing of what it used, and an unknown parameter is not passed on
		before := provider.transcriptions.Load()
		for _, fields := range []map[string]string{
			{"model": "openai/gpt-transcribe", "response_format": "srt"},
			{"model": "openai/gpt-transcribe", "diarize": "true"},
		} {
			if status, body := gw.postFile(t, "/v1/audio/transcriptions", "sk-bf-e2e-"+heard, fields, make([]byte, 6000)); status != 400 {
				t.Fatalf("%v: status %d: %s", fields, status, body)
			}
		}
		if status, body := gw.postFile(t, "/v1/audio/transcriptions", "sk-bf-e2e-"+heard, map[string]string{"model": "openai/gpt-transcribe", "stream": "true"}, make([]byte, 6000)); status != 403 {
			t.Fatalf("a streamed transcription: status %d: %s", status, body)
		}
		if provider.transcriptions.Load() != before {
			t.Fatal("the provider was called for a refused transcription")
		}
	})

	t.Run("a transcription answered without usage is charged the most its file can hold (C8)", func(t *testing.T) {
		status, _ := gw.postFile(t, "/v1/audio/transcriptions", "sk-bf-e2e-"+heardNoUsage, map[string]string{"model": "openai/gpt-transcribe", "prompt": e2eNoUsagePrompt}, make([]byte, 7500))
		if status != 200 {
			t.Fatalf("status %d", status)
		}
		// 7,500 bytes at 750 a second: 10 seconds
		charge, _ := toMicroSAR(10*7.5e-05, pegRate)
		// 0.00075 USD x 3.75 is 2,812.5 micro-SAR: the float product may round either way
		if s := settled(t, db, heardNoUsage); s.UsageEntries != 1 || usd-s.Balance < charge-1 || usd-s.Balance > charge || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		loggedCostIsCharged(t, gw, db, heardNoUsage)
	})

	t.Run("a rerank is charged the searches the provider reports (C8)", func(t *testing.T) {
		status, body := gw.post(t, "/v1/rerank", "sk-bf-e2e-"+ranked, map[string]any{"model": "cohere/rerank-english-v3.0", "query": "which is about cats?", "documents": []string{"dogs bark", "cats purr"}})
		if status != 200 || !strings.Contains(body, "relevance_score") {
			t.Fatalf("status %d: %s", status, body)
		}
		// rerank-english-v3.0 in the local pricing file: 0.002 USD a search, one search
		charge, _ := toMicroSAR(0.002, pegRate)
		if s := settled(t, db, ranked); s.UsageEntries != 1 || usd-s.Balance != charge || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		loggedCostIsCharged(t, gw, db, ranked)
		before := provider.reranks.Load()
		if status, body := gw.post(t, "/v1/rerank", "sk-bf-e2e-"+ranked, map[string]any{"model": "cohere/rerank-english-v3.0", "query": "x", "documents": []string{"a"}, "priority": 1}); status != 400 {
			t.Fatalf("priority: status %d: %s", status, body)
		}
		if provider.reranks.Load() != before {
			t.Fatal("the provider was called for a refused rerank")
		}
	})

	t.Run("a rerank answered without usage is charged the searches its documents make (C8)", func(t *testing.T) {
		status, _ := gw.post(t, "/v1/rerank", "sk-bf-e2e-"+rankedNoUsage, map[string]any{"model": "cohere/rerank-english-v3.0", "query": e2eNoUsagePrompt, "documents": []string{"dogs bark", "cats purr"}})
		if status != 200 {
			t.Fatalf("status %d", status)
		}
		charge, _ := toMicroSAR(0.002, pegRate)
		if s := settled(t, db, rankedNoUsage); s.UsageEntries != 1 || usd-s.Balance != charge || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		loggedCostIsCharged(t, gw, db, rankedNoUsage)
	})

	t.Run("an image edit, OpenRouter's way, is sent to the provider's edit route and charged its reference images too (C8)", func(t *testing.T) {
		const reference = "data:image/png;base64,aGVsbG8="
		status, body := gw.post(t, "/v1/images/generations", "sk-bf-e2e-"+edited, map[string]any{
			"model": "openai/gpt-image-2.5-flare", "prompt": "make it blue", "quality": "low",
			"input_references": []map[string]any{{"url": reference}},
		})
		if status != 200 || !strings.Contains(body, "ZWRpdGVk") {
			t.Fatalf("status %d: %s", status, body)
		}
		// gpt-image-2.5-flare in the local pricing file: 5 USD per million text tokens, 8 per million
		// input image tokens, 30 per million output image tokens
		charge, _ := toMicroSAR(9*5e-6+1024*8e-6+196*3e-5, pegRate)
		if s := settled(t, db, edited); s.UsageEntries != 1 || usd-s.Balance < charge-1 || usd-s.Balance > charge+1 || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		loggedCostIsCharged(t, gw, db, edited)
		// a URL the gateway would have to fetch is refused, before the provider
		before := provider.edits.Load()
		if status, body := gw.post(t, "/v1/images/generations", "sk-bf-e2e-"+edited, map[string]any{
			"model": "openai/gpt-image-2.5-flare", "prompt": "x", "input_references": []map[string]any{{"url": "https://example.com/a.png"}},
		}); status != 400 || !strings.Contains(body, "URLs are not accepted") {
			t.Fatalf("a URL reference: status %d: %s", status, body)
		}
		if provider.edits.Load() != before {
			t.Fatal("the provider was called for a refused edit")
		}
	})

	t.Run("an image edit through OpenAI's edit route is charged the same way (C8)", func(t *testing.T) {
		status, body := gw.postFile(t, "/v1/images/edits", "sk-bf-e2e-"+editedByRoute, map[string]string{"model": "openai/gpt-image-2.5-flare", "prompt": "make it blue", "quality": "low"}, []byte("a png"))
		if status != 200 || !strings.Contains(body, "ZWRpdGVk") {
			t.Fatalf("status %d: %s", status, body)
		}
		charge, _ := toMicroSAR(9*5e-6+1024*8e-6+196*3e-5, pegRate)
		if s := settled(t, db, editedByRoute); s.UsageEntries != 1 || usd-s.Balance < charge-1 || usd-s.Balance > charge+1 || s.Held != 0 {
			t.Fatalf("state %+v, want one usage entry of %d", s, charge)
		}
		loggedCostIsCharged(t, gw, db, editedByRoute)
	})

	t.Run("images of a model priced by tokens with no staff-set ceiling are refused and the provider is never called (C8)", func(t *testing.T) {
		before := provider.images.Load()
		status, body := gw.post(t, "/v1/images/generations", "sk-bf-e2e-"+imaged, map[string]any{"model": "openai/gpt-image-2", "prompt": "a cat"})
		if status != 400 {
			t.Fatalf("status %d: %s", status, body)
		}
		checkRefusal(t, status, body, "credits", ReasonCostCannotBeBounded)
		status, body = gw.post(t, "/v1/images/generations", "sk-bf-e2e-"+imaged, map[string]any{"model": "openai/gpt-image-1", "prompt": "a cat", "response_format": "url"})
		if status != 400 {
			t.Fatalf("a URL answer: status %d: %s", status, body)
		}
		// the image stream is not open: refused before the provider
		status, body = gw.post(t, "/v1/images/generations", "sk-bf-e2e-"+imaged, map[string]any{"model": "openai/gpt-image-1", "prompt": "a cat", "stream": true})
		if status != 403 || !strings.Contains(body, ErrorTypeUnsupportedRequest) {
			t.Fatalf("a streamed image: status %d: %s", status, body)
		}
		if provider.images.Load() != before {
			t.Fatal("the provider was called for a refused image request")
		}
	})

	t.Run("a rate and spread staff change apply to the next request only, and past entries keep theirs", func(t *testing.T) {
		if testing.Short() {
			t.Skip("waits for the plugin's 30 second refresh")
		}
		entries := func() map[string][2]int64 {
			rows, err := db.admin.Query(context.Background(), `SELECT id, -amount, effective_usd_to_sar_rate_e6 FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, funded)
			if err != nil {
				t.Fatal(err)
			}
			defer rows.Close()
			out := map[string][2]int64{}
			for rows.Next() {
				var id string
				var amount, rate int64
				if err := rows.Scan(&id, &amount, &rate); err != nil {
					t.Fatal(err)
				}
				out[id] = [2]int64{amount, rate}
			}
			return out
		}

		// one request at the peg
		if status, body := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+funded, chatBody(false)); status != 200 {
			t.Fatalf("status %d: %s", status, body)
		}
		settled(t, db, funded)
		past := entries()
		atPeg, _ := toMicroSAR(providerCost, pegRate)

		// staff set 4.00 and a 2 percent bank spread; the next request converts at 4.08
		db.setRate(t, 4_000_000)
		db.setSpread(t, 200)
		const newRate = int64(4_080_000)
		// a markup left over from the old schema, readable by the gateway, cannot reach the
		// charge: the plugin no longer reads one
		if _, err := db.admin.Exec(context.Background(), `
ALTER TABLE pricing_settings ADD COLUMN default_markup_bps integer NOT NULL DEFAULT 2000;
CREATE TABLE provider_markup (provider text PRIMARY KEY, markup_bps integer NOT NULL);
INSERT INTO provider_markup VALUES ('openai', 2000);
GRANT SELECT ON provider_markup TO gateway_ledger`); err != nil {
			t.Fatal(err)
		}
		time.Sleep(rateRefreshInterval + 2*time.Second)
		before := db.consistent(t, funded)
		if status, body := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+funded, chatBody(false)); status != 200 {
			t.Fatalf("status %d: %s", status, body)
		}
		// 0.00045 x 4.08 = 0.001836 SAR exactly: the provider's cost at the new rate, no markup
		const atNewRate = int64(1836)
		if got, _ := toMicroSAR(providerCost, newRate); got != atNewRate {
			t.Fatalf("expected charge at the new rate: %d", got)
		}
		var official, spread int64
		if s := settled(t, db, funded); s.Balance != before.Balance-atNewRate || atNewRate <= atPeg {
			t.Fatalf("charged %d, want %d at the new rate (it was %d at the peg)", before.Balance-s.Balance, atNewRate, atPeg)
		}
		if err := db.admin.QueryRow(context.Background(), `SELECT usd_to_sar_rate_e6, fx_spread_bps FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage' ORDER BY created_at DESC LIMIT 1`, funded).Scan(&official, &spread); err != nil || official != 4_000_000 || spread != 200 {
			t.Fatalf("the new entry stores %d + %d bps, want 4,000,000 + 200 (%v)", official, spread, err)
		}

		now := entries()
		if len(now) != len(past)+1 {
			t.Fatalf("%d entries, want %d", len(now), len(past)+1)
		}
		for id, entry := range now {
			if old, ok := past[id]; ok {
				if old != entry {
					t.Errorf("entry %s changed from %v to %v when the rate changed", id, old, entry)
				}
				continue
			}
			if entry != [2]int64{atNewRate, newRate} {
				t.Errorf("new entry %v, want %d at %d", entry, atNewRate, newRate)
			}
		}
		last := 0
		for _, entry := range past {
			if entry[1] == pegRate && entry[0] == atPeg {
				last++
			}
		}
		if last == 0 {
			t.Errorf("no past entry of %d at the peg: %v", atPeg, past)
		}
	})

	t.Run("no key at all is refused by the gateway itself", func(t *testing.T) {
		status, _ := gw.post(t, "/v1/chat/completions", "", chatBody(false))
		if status != 401 {
			t.Fatalf("status %d, want 401", status)
		}
	})

	t.Run("the management API needs the admin", func(t *testing.T) {
		for _, admin := range []bool{false, true} {
			req, _ := http.NewRequest(http.MethodGet, gw.url+"/api/providers", nil)
			if admin {
				req.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
			}
			resp, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
			if want := map[bool]int{false: 401, true: 200}[admin]; resp.StatusCode != want {
				t.Errorf("admin=%v: status %d, want %d", admin, resp.StatusCode, want)
			}
		}
	})

	// last: it hides the model every other subtest sends
	t.Run("a model staff hide is refused within one refresh and the provider is never called", func(t *testing.T) {
		if _, err := db.admin.Exec(context.Background(), `UPDATE catalog_model SET status = 'hidden' WHERE id = 'openai/gpt-4o-mini'`); err != nil {
			t.Fatal(err)
		}
		time.Sleep(rateRefreshInterval + 2*time.Second)
		before := provider.chats.Load()
		status, body := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+funded, chatBody(false))
		checkRefusal(t, status, body, "credits", ReasonModelNotOffered)
		if status != 404 {
			t.Fatalf("status %d, want 404: %s", status, body)
		}
		if provider.chats.Load() != before {
			t.Fatal("the provider was called for a hidden model")
		}
	})
}

func TestEndToEnd_AMisconfiguredPluginRefusesInsteadOfServingForFree(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	provider := newMockProvider(t)
	org := db.organization(t, usd)

	for name, c := range map[string]struct {
		config     map[string]any
		wantReason string
		retryAfter string // a database that is down comes back; a broken config does not
	}{
		"no database url":             {map[string]any{}, ReasonCreditsNotConfigured, ""},
		"a config of the wrong shape": {map[string]any{"database_url": 5}, ReasonCreditsNotConfigured, ""},
		"a database that is down":     {map[string]any{"database_url": "postgres://nobody:nothing@127.0.0.1:1/none"}, ReasonLedgerUnavailable, "5"},
	} {
		t.Run(name, func(t *testing.T) {
			gw := startGatewayWithCredits(t, binary, provider, c.config, []string{org})
			before := provider.chats.Load()
			status, body, headers := gw.postWithHeaders(t, "/v1/chat/completions", "sk-bf-e2e-"+org, chatBody(false))
			if status != 503 || !strings.Contains(body, ErrorTypeLedgerUnavailable) {
				t.Fatalf("status %d: %s", status, body)
			}
			checkRefusal(t, status, body, "service", c.wantReason)
			if got := headers.Get("Retry-After"); got != c.retryAfter {
				t.Fatalf("Retry-After %q, want %q", got, c.retryAfter)
			}
			if strings.Contains(body, "nothing@") {
				t.Fatal("the refusal leaks the database url")
			}
			if provider.chats.Load() != before {
				t.Fatal("the provider was called although the request could not be accounted for")
			}
		})
	}
	t.Run("the shipped config with no ledger url set", func(t *testing.T) {
		gw := startGateway(t, binary, provider, "", []string{org})
		before := provider.chats.Load()
		status, body := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+org, chatBody(false))
		if status != 503 || !strings.Contains(body, ErrorTypeLedgerUnavailable) {
			t.Fatalf("status %d: %s", status, body)
		}
		if provider.chats.Load() != before {
			t.Fatal("the provider was called although the request could not be accounted for")
		}
	})
	if s := db.consistent(t, org); s.Balance != usd || s.UsageEntries != 0 {
		t.Fatalf("state %+v", s)
	}
}

func TestEndToEnd_AStreamThatOutlivesItsHoldKeepsIt(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	provider := newMockProvider(t)
	org := db.organization(t, usd)
	// a hold lives 3 seconds; the stream takes 6
	gw := startGatewayWithCredits(t, binary, provider, map[string]any{"database_url": ledgerURL(t, db), "reservation_ttl_seconds": 3}, []string{org})

	done := make(chan int, 1)
	go func() {
		body := chatBody(true)
		body["messages"] = []map[string]any{{"role": "user", "content": e2eSlowPrompt}}
		status, _ := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+org, body)
		done <- status
	}()

	time.Sleep(4500 * time.Millisecond)
	var live, expired int
	err := db.admin.QueryRow(context.Background(), `SELECT count(*) FILTER (WHERE expires_at > now()), count(*) FILTER (WHERE expires_at <= now()) FROM credit_reservation WHERE organization_id = $1 AND settled_at IS NULL`, org).Scan(&live, &expired)
	if err != nil || live != 1 || expired != 0 {
		t.Fatalf("1.5 seconds past the hold's first lifetime: %d live, %d expired open holds (%v)", live, expired, err)
	}

	if status := <-done; status != 200 {
		t.Fatalf("status %d", status)
	}
	if s := settled(t, db, org); s.UsageEntries != 1 || s.Held != 0 {
		t.Fatalf("state %+v, want one usage entry and no open hold", s)
	}
}

// loggedCostIsCharged checks that the gateway's own log records the provider cost the ledger charged
// for the organization's one usage entry, so the daily reconciliation agrees with the ledger.
func loggedCostIsCharged(t *testing.T, gw *e2eGateway, db *testDB, organizationID string) {
	t.Helper()
	var reference string
	var providerCost float64
	if err := db.admin.QueryRow(context.Background(), `SELECT reference, (metadata->>'provider_cost_usd')::float8
		FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, organizationID).Scan(&reference, &providerCost); err != nil {
		t.Fatal(err)
	}
	var logged float64
	found := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !found; time.Sleep(200 * time.Millisecond) {
		req, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=50", nil)
		req.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(req)
		if err != nil {
			continue
		}
		var logs struct {
			Logs []struct {
				ID   string   `json:"id"`
				Cost *float64 `json:"cost"`
			} `json:"logs"`
		}
		_ = json.NewDecoder(r.Body).Decode(&logs)
		r.Body.Close()
		for _, entry := range logs.Logs {
			if entry.ID == reference && entry.Cost != nil {
				logged, found = *entry.Cost, true
			}
		}
	}
	if !found || logged <= 0 || math.Abs(logged-providerCost) > 1e-9 {
		t.Fatalf("logged cost %v (found %v), ledger's provider cost %v", logged, found, providerCost)
	}
}

// Every answer through the gateway with the shipped config is the public shape (Lemru, 2026-12-01,
// transports lib.PublicShaper): the OpenAI standard's keys and OpenRouter's additions only, the
// platform's generation id (the ledger's reference, X-Generation-Id), the model as the caller named
// it, and usage.cost exactly what the ledger charged, in SAR.
func TestEndToEnd_EveryAnswerIsThePublicShape(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	db.publish(t, "openai", "gpt-transcribe")
	db.publish(t, "cohere", "rerank-english-v3.0")
	provider := newMockProvider(t)
	whole, streamed, heard, ranked, refused := db.organization(t, usd), db.organization(t, usd), db.organization(t, usd), db.organization(t, usd), db.organization(t, usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{whole, streamed, heard, ranked, refused})

	// the one charge of an organization and the request it was made for
	chargeOf := func(t *testing.T, organization string) (string, string) {
		t.Helper()
		var amount int64
		var reference string
		deadline := time.Now().Add(10 * time.Second)
		for {
			err := db.admin.QueryRow(context.Background(), `SELECT -amount, reference FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, organization).Scan(&amount, &reference)
			if err == nil {
				return fmt.Sprintf("%d.%06d", amount/1_000_000, amount%1_000_000), reference
			}
			if time.Now().After(deadline) {
				t.Fatalf("no charge for %s: %v", organization, err)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	keysWithin := func(t *testing.T, what string, object map[string]json.RawMessage, allowed ...string) {
		t.Helper()
		for key := range object {
			if !slices.Contains(allowed, key) {
				t.Errorf("%s carries %q, outside the public shape", what, key)
			}
		}
	}
	decode := func(t *testing.T, raw string) map[string]json.RawMessage {
		t.Helper()
		var object map[string]json.RawMessage
		if err := json.Unmarshal([]byte(raw), &object); err != nil {
			t.Fatalf("not a JSON object: %s", raw)
		}
		return object
	}
	text := func(raw json.RawMessage) string {
		var value string
		_ = json.Unmarshal(raw, &value)
		return value
	}
	chatKeys := []string{"id", "object", "created", "model", "choices", "usage", "system_fingerprint", "service_tier"}
	usageKeys := []string{"prompt_tokens", "completion_tokens", "total_tokens", "prompt_tokens_details", "completion_tokens_details", "cost", "is_byok"}

	t.Run("a chat completion", func(t *testing.T) {
		status, out, headers := gw.postWithHeaders(t, "/v1/chat/completions", "sk-bf-e2e-"+whole, chatBody(false))
		if status != 200 {
			t.Fatalf("status %d: %s", status, out)
		}
		answer := decode(t, out)
		keysWithin(t, "the answer", answer, chatKeys...)
		usage := decode(t, string(answer["usage"]))
		keysWithin(t, "its usage", usage, usageKeys...)
		cost, reference := chargeOf(t, whole)
		if id := text(answer["id"]); id != "gen-"+reference || headers.Get("X-Generation-Id") != id {
			t.Errorf("id %q, header %q, ledger reference %q", id, headers.Get("X-Generation-Id"), reference)
		}
		if model := text(answer["model"]); model != "openai/gpt-4o-mini" {
			t.Errorf("model %q", model)
		}
		if string(usage["cost"]) != cost || string(usage["is_byok"]) != "false" {
			t.Errorf("cost %s (is_byok %s), the ledger charged %s", usage["cost"], usage["is_byok"], cost)
		}
	})

	t.Run("a streamed chat completion", func(t *testing.T) {
		status, out, headers := gw.postWithHeaders(t, "/v1/chat/completions", "sk-bf-e2e-"+streamed, chatBody(true))
		if status != 200 {
			t.Fatalf("status %d: %s", status, out)
		}
		cost, reference := chargeOf(t, streamed)
		if headers.Get("X-Generation-Id") != "gen-"+reference {
			t.Errorf("header %q, ledger reference %q", headers.Get("X-Generation-Id"), reference)
		}
		var costs []string
		for line := range strings.SplitSeq(out, "\n") {
			data, ok := strings.CutPrefix(line, "data: ")
			if !ok || data == "[DONE]" {
				continue
			}
			chunk := decode(t, data)
			keysWithin(t, "a chunk", chunk, chatKeys...)
			if id := text(chunk["id"]); id != "gen-"+reference {
				t.Errorf("a chunk's id %q, ledger reference %q", id, reference)
			}
			if raw, ok := chunk["usage"]; ok && string(raw) != "null" {
				usage := decode(t, string(raw))
				keysWithin(t, "a chunk's usage", usage, usageKeys...)
				costs = append(costs, string(usage["cost"]))
			}
		}
		if len(costs) == 0 || costs[len(costs)-1] != cost {
			t.Errorf("the usage chunk's cost %v, the ledger charged %s", costs, cost)
		}
	})

	t.Run("a transcription", func(t *testing.T) {
		status, out := gw.postFile(t, "/v1/audio/transcriptions", "sk-bf-e2e-"+heard, map[string]string{"model": "openai/gpt-transcribe"}, make([]byte, 6000))
		if status != 200 {
			t.Fatalf("status %d: %s", status, out)
		}
		answer := decode(t, out)
		keysWithin(t, "the answer", answer, "text", "usage", "language", "duration", "segments", "words", "task", "logprobs")
		usage := decode(t, string(answer["usage"]))
		keysWithin(t, "its usage", usage, "type", "seconds", "input_tokens", "input_token_details", "output_tokens", "total_tokens", "cost", "is_byok")
		if cost, _ := chargeOf(t, heard); string(usage["cost"]) != cost {
			t.Errorf("cost %s, the ledger charged %s", usage["cost"], cost)
		}
	})

	t.Run("a rerank", func(t *testing.T) {
		status, out, _ := gw.postWithHeaders(t, "/v1/rerank", "sk-bf-e2e-"+ranked, map[string]any{"model": "cohere/rerank-english-v3.0", "query": "which is about cats?", "documents": []string{"dogs bark", "cats purr"}})
		if status != 200 {
			t.Fatalf("status %d: %s", status, out)
		}
		answer := decode(t, out)
		keysWithin(t, "the answer", answer, "id", "model", "results", "usage")
		cost, reference := chargeOf(t, ranked)
		if id := text(answer["id"]); id != "gen-"+reference {
			t.Errorf("id %q, ledger reference %q", id, reference)
		}
		if usage := decode(t, string(answer["usage"])); string(usage["cost"]) != cost {
			t.Errorf("cost %s, the ledger charged %s", usage["cost"], cost)
		}
	})

	t.Run("an error is its error object alone, and nothing is kept at the provider", func(t *testing.T) {
		status, out := gw.post(t, "/v1/responses", "sk-bf-e2e-"+refused, map[string]any{"model": "openai/gpt-4o-mini", "input": "hi", "previous_response_id": "resp_123"})
		if status != 400 {
			t.Fatalf("status %d: %s", status, out)
		}
		answer := decode(t, out)
		keysWithin(t, "the error", answer, "error")
		if !strings.Contains(string(answer["error"]), "previous_response_id") {
			t.Errorf("error %s", answer["error"])
		}
		// an error written before the request is read is the same shape
		req, _ := http.NewRequest(http.MethodPost, gw.url+"/v1/chat/completions", strings.NewReader("{not json"))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+refused)
		resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != 400 {
			t.Fatalf("a body that is no JSON: status %d: %s", resp.StatusCode, raw)
		}
		keysWithin(t, "the error to a body that is no JSON", decode(t, string(raw)), "error")
	})
}

// A batch (C8, docs/platform/plans/batches.md) is held for the most its requests can cost at the
// batch rate, named after the request that created it; the hold survives a restart of the gateway;
// and once the provider has finished, what the engine's accounting prices its results at is charged
// at the hold's rate, once.
func TestEndToEnd_ABatchIsHeldThenChargedWhatItCost(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	provider := newMockProvider(t)
	batcher := db.organization(t, usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{batcher})
	key := "sk-bf-e2e-" + batcher

	item := func(id string) map[string]any {
		return map[string]any{"custom_id": id, "method": "POST", "url": "/v1/chat/completions", "body": map[string]any{
			"model": "openai/gpt-4o-mini", "max_tokens": 600, "messages": []map[string]any{{"role": "user", "content": "say hello"}},
		}}
	}
	status, out := gw.post(t, "/v1/batches", key, map[string]any{
		"model": "openai/gpt-4o-mini", "endpoint": "/v1/chat/completions", "completion_window": "24h",
		"requests": []map[string]any{item("a"), item("b")},
	})
	if status != 200 || !strings.Contains(out, "batch_mock_1") {
		t.Fatalf("create: status %d: %s", status, out)
	}
	var held, open int64
	var lifetime float64
	if err := db.admin.QueryRow(context.Background(), `SELECT amount, (settled_at IS NULL)::int, extract(epoch FROM expires_at - created_at) / 3600
		FROM credit_reservation WHERE organization_id = $1 AND batch_request_id IS NOT NULL`, batcher).Scan(&held, &open, &lifetime); err != nil {
		t.Fatalf("no batch hold: %v", err)
	}
	if held <= 0 || open != 1 || lifetime < 47 || lifetime > 49 {
		t.Fatalf("held %d, open %d, for %.1f hours", held, open, lifetime)
	}
	provider.batchMu.Lock()
	sent := string(provider.batchInput)
	provider.batchMu.Unlock()
	// each request as a chat sent alone is sent: max_tokens as max_completion_tokens
	if strings.Count(sent, `"max_completion_tokens":600`) != 2 || strings.Contains(sent, `"max_tokens"`) {
		t.Errorf("the provider was sent max_tokens: %s", sent)
	}
	if strings.Count(sent, `"model":"gpt-4o-mini"`) != 2 || strings.Contains(sent, "openai/") {
		t.Errorf("the provider was sent: %s", sent)
	}

	// a deploy, or a crash, between the batch's create and its settlement
	gw.restart(t)

	req, _ := http.NewRequest(http.MethodGet, gw.url+"/v1/batches/batch_mock_1/results?provider=openai", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(raw), "chatcmpl-a") {
		t.Fatalf("results: status %d: %s", resp.StatusCode, raw)
	}

	// two answers at gpt-4o-mini's batch rate: 7.5e-8 USD a prompt token, 3e-7 a completion token
	cost := 2 * (e2ePromptTokens*7.5e-8 + e2eCompletionTokens*3e-7)
	want, err := toMicroSAR(cost, pegRate)
	if err != nil {
		t.Fatal(err)
	}
	var charged int64
	var key2 string
	deadline := time.Now().Add(90 * time.Second)
	for {
		err := db.admin.QueryRow(context.Background(), `SELECT -amount, idempotency_key FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, batcher).Scan(&charged, &key2)
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the batch was not charged: %v", err)
		}
		time.Sleep(500 * time.Millisecond)
	}
	if charged != want || key2 != "batch:openai:batch_mock_1" {
		t.Errorf("charged %d under %q, want %d", charged, key2, want)
	}
	var stillOpen int64
	var accountHeld int64
	if err := db.admin.QueryRow(context.Background(), `SELECT (SELECT count(*) FROM credit_reservation WHERE organization_id = $1 AND settled_at IS NULL), held FROM credit_account WHERE organization_id = $1`, batcher).Scan(&stillOpen, &accountHeld); err != nil {
		t.Fatal(err)
	}
	if stillOpen != 0 || accountHeld != 0 {
		t.Errorf("after settling: %d holds open, %d held", stillOpen, accountHeld)
	}

	// read again, the batch is not charged twice
	req, _ = http.NewRequest(http.MethodGet, gw.url+"/v1/batches/batch_mock_1/results?provider=openai", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	if resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req); err == nil {
		resp.Body.Close()
	}
	time.Sleep(2 * time.Second)
	var entries int
	_ = db.admin.QueryRow(context.Background(), `SELECT count(*) FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, batcher).Scan(&entries)
	if entries != 1 {
		t.Errorf("%d usage entries, want 1", entries)
	}

	// deleting the batch deletes its prompts and results at the provider, with the key that made it
	del, _ := http.NewRequest(http.MethodDelete, gw.url+"/api/batch-jobs/openai/batch_mock_1", nil)
	del.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
	resp, err = http.DefaultClient.Do(del)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ = io.ReadAll(resp.Body)
	resp.Body.Close()
	provider.batchMu.Lock()
	deleted := slices.Clone(provider.deletedFiles)
	provider.batchMu.Unlock()
	if resp.StatusCode != 200 || !slices.Contains(deleted, "file-in-1") || !slices.Contains(deleted, "file-out-1") {
		t.Errorf("delete: status %d: %s; the provider deleted %v", resp.StatusCode, raw, deleted)
	}
	missing, _ := http.NewRequest(http.MethodDelete, gw.url+"/api/batch-jobs/openai/batch_nope", nil)
	missing.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
	if resp, err := http.DefaultClient.Do(missing); err != nil || resp.StatusCode != 404 {
		t.Errorf("an unknown batch: %v %v", err, resp)
	} else {
		resp.Body.Close()
	}
}

// A video (C8, docs/platform/plans/videos.md) is held for exactly what runs, the seconds and size
// asked for within the model's options, named after the request; charged what the engine prices the
// made video at when it is read finished, once; and a failed one is released uncharged.
func TestEndToEnd_AVideoIsHeldThenChargedWhatItCost(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "sora-2")
	if _, err := db.admin.Exec(context.Background(), `UPDATE catalog_model_endpoint SET video_durations = '{4,8}', video_sizes = '{720x1280,1280x720}' WHERE provider_model = 'sora-2'`); err != nil {
		t.Fatal(err)
	}
	provider := newMockProvider(t)
	maker, failer := db.organization(t, 10*usd), db.organization(t, 10*usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{maker, failer})

	get := func(key, path string) (int, string) {
		req, _ := http.NewRequest(http.MethodGet, gw.url+path, nil)
		req.Header.Set("Authorization", "Bearer "+key)
		resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(raw)
	}
	held := func(org string) (int64, bool) {
		var amount int64
		var open bool
		if err := db.admin.QueryRow(context.Background(), `SELECT amount, settled_at IS NULL FROM credit_reservation WHERE organization_id = $1 AND batch_request_id IS NOT NULL`, org).Scan(&amount, &open); err != nil {
			t.Fatalf("no video hold for %s: %v", org, err)
		}
		return amount, open
	}

	t.Run("a size outside the model's options is refused before the provider", func(t *testing.T) {
		status, out := gw.post(t, "/v1/videos", "sk-bf-e2e-"+maker, map[string]any{"model": "openai/sora-2", "prompt": "a cat", "size": "1792x1024"})
		if status != 400 || !strings.Contains(out, "size must be one of") {
			t.Fatalf("status %d: %s", status, out)
		}
	})

	t.Run("held for what is asked, charged what the made video costs", func(t *testing.T) {
		status, out := gw.post(t, "/v1/videos", "sk-bf-e2e-"+maker, map[string]any{"model": "openai/sora-2", "prompt": "a cat", "seconds": "8", "size": "1280x720"})
		if status != 200 || !strings.Contains(out, "video_mock_ok") {
			t.Fatalf("create: status %d: %s", status, out)
		}
		provider.batchMu.Lock()
		asked := provider.videoAsked["a cat"]
		provider.batchMu.Unlock()
		if asked.Get("seconds") != "8" || asked.Get("size") != "1280x720" {
			t.Errorf("the provider was asked %v", asked)
		}
		// 8 seconds at 0.10 USD, at the peg
		want, _ := toMicroSAR(0.8, pegRate)
		amount, open := held(maker)
		if !open || amount < want || amount > want+1 {
			t.Fatalf("held %d (open %v), want %d", amount, open, want)
		}
		if status, out := get("sk-bf-e2e-"+maker, "/v1/videos/video_mock_ok:openai"); status != 200 || !strings.Contains(out, "completed") {
			t.Fatalf("retrieve: status %d: %s", status, out)
		}
		var charged int64
		var key string
		deadline := time.Now().Add(60 * time.Second)
		for {
			err := db.admin.QueryRow(context.Background(), `SELECT -amount, idempotency_key FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, maker).Scan(&charged, &key)
			if err == nil {
				break
			}
			if time.Now().After(deadline) {
				t.Fatalf("the video was not charged: %v", err)
			}
			time.Sleep(500 * time.Millisecond)
		}
		if charged < want || charged > want+1 || key != "video:openai:video_mock_ok:openai" {
			t.Errorf("charged %d under %q, want %d", charged, key, want)
		}
		if _, open := held(maker); open {
			t.Error("the hold is still open")
		}
		if status, out := get("sk-bf-e2e-"+maker, "/v1/videos/video_mock_ok:openai/content"); status != 200 || out != "MP4-the-generated-video" {
			t.Errorf("content: status %d: %q", status, out)
		}
	})

	t.Run("a video the provider could not make is not charged", func(t *testing.T) {
		status, out := gw.post(t, "/v1/videos", "sk-bf-e2e-"+failer, map[string]any{"model": "openai/sora-2", "prompt": "fail"})
		if status != 200 {
			t.Fatalf("create: status %d: %s", status, out)
		}
		// the defaults were sent: the first duration and size staff listed
		provider.batchMu.Lock()
		asked := provider.videoAsked["fail"]
		provider.batchMu.Unlock()
		if asked.Get("seconds") != "4" || asked.Get("size") != "720x1280" {
			t.Errorf("the provider was asked %v", asked)
		}
		_, _ = get("sk-bf-e2e-"+failer, "/v1/videos/video_mock_fail:openai")
		deadline := time.Now().Add(60 * time.Second)
		for {
			if _, open := held(failer); !open {
				break
			}
			if time.Now().After(deadline) {
				t.Fatal("the failed video's hold was not released")
			}
			time.Sleep(500 * time.Millisecond)
		}
		var entries int
		_ = db.admin.QueryRow(context.Background(), `SELECT count(*) FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, failer).Scan(&entries)
		if entries != 0 {
			t.Errorf("%d usage entries for a failed video", entries)
		}
	})
}

// A Gemini Omni video (C8): asked for through the Interactions API with the seconds and size held,
// its interaction deleted at once so the prompt is not kept at Google, and charged exactly the
// tokens Google reports: the video's at the video token rate, the thinking at the text rate, the
// prompt at the input rate.
func TestEndToEnd_AnOmniVideoIsChargedTheTokensGoogleBills(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "gemini", "gemini-omni-1.2-flash")
	if _, err := db.admin.Exec(context.Background(), `UPDATE catalog_model_endpoint SET video_durations = '{3,8}', video_sizes = '{1280x720,720x1280}' WHERE provider_model = 'gemini-omni-1.2-flash'`); err != nil {
		t.Fatal(err)
	}
	provider := newMockProvider(t)
	org := db.organization(t, 10*usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})
	key := "sk-bf-e2e-" + org

	status, out := gw.post(t, "/v1/videos", key, map[string]any{"model": "gemini/gemini-omni-1.2-flash", "prompt": "a red ball"})
	if status != 200 || !strings.Contains(out, "omnifile1:gemini") || !strings.Contains(out, `"completed"`) {
		t.Fatalf("create: status %d: %s", status, out)
	}
	provider.batchMu.Lock()
	asked, deleted := provider.omniAsked, slices.Clone(provider.omniDeleted)
	provider.batchMu.Unlock()
	format, _ := asked["response_format"].(map[string]any)
	if format["duration"] != "3s" || format["resolution"] != "720p" || format["aspect_ratio"] != "16:9" || format["delivery"] != "uri" || asked["store"] != true {
		t.Errorf("Google was asked %v", asked)
	}
	if !slices.Contains(deleted, "interactions/v1_omni_1") {
		t.Errorf("the interaction was not deleted: %v", deleted)
	}
	// 17,376 video tokens at 12 USD a million, 570 thought at 9, 11 input at 1, at the peg
	want, _ := toMicroSAR(17376*12e-6+570*9e-6+11*1e-6, pegRate)
	req, _ := http.NewRequest(http.MethodGet, gw.url+"/v1/videos/omnifile1:gemini", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	if resp, err := http.DefaultClient.Do(req); err == nil {
		resp.Body.Close()
	}
	var charged int64
	deadline := time.Now().Add(90 * time.Second)
	for {
		err := db.admin.QueryRow(context.Background(), `SELECT -amount FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, org).Scan(&charged)
		if err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the video was not charged: %v", err)
		}
		time.Sleep(500 * time.Millisecond)
	}
	if charged < want-1 || charged > want+1 {
		t.Errorf("charged %d, want %d", charged, want)
	}
	var entries int
	time.Sleep(2 * time.Second)
	_ = db.admin.QueryRow(context.Background(), `SELECT count(*) FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage'`, org).Scan(&entries)
	if entries != 1 {
		t.Errorf("%d usage entries, want 1", entries)
	}
	req, _ = http.NewRequest(http.MethodGet, gw.url+"/v1/videos/omnifile1:gemini/content", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || string(raw) != "MP4-the-omni-video" {
		t.Errorf("content: %d %q", resp.StatusCode, raw)
	}

	// the gateway's log prices the video once, at settlement: the daily reconciliation reads it
	logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=50", nil)
	logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
	if r, err := http.DefaultClient.Do(logsReq); err == nil {
		var logs struct {
			Logs []struct {
				Object string   `json:"object"`
				Cost   *float64 `json:"cost"`
			} `json:"logs"`
		}
		_ = json.NewDecoder(r.Body).Decode(&logs)
		r.Body.Close()
		priced := 0
		for _, entry := range logs.Logs {
			if entry.Cost != nil && *entry.Cost > 0 {
				priced++
			}
		}
		if priced != 1 {
			t.Errorf("%d priced log rows for one video, want 1: %+v", priced, logs.Logs)
		}
	}

	// a reply with no video is an error: nothing held, nothing charged
	other := db.organization(t, 10*usd)
	_ = other
	if status, out := gw.post(t, "/v1/videos", key, map[string]any{"model": "gemini/gemini-omni-1.2-flash", "prompt": "make nothing"}); status < 400 {
		t.Errorf("a reply with no video: status %d: %s", status, out)
	}
	// the release is written off the request path (ADR 0009): wait for it, not for the answer
	waitFor(t, "the refused video's hold to be released", func() bool {
		var open int
		_ = db.admin.QueryRow(context.Background(), `SELECT count(*) FROM credit_reservation WHERE organization_id = $1 AND settled_at IS NULL`, org).Scan(&open)
		return open == 0
	})
}

// A batch whose requests all failed (OpenAI gives it an error file and no output file) answers its
// results with each request's error, and is charged nothing.
func TestEndToEnd_ABatchThatAllFailedSaysWhy(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	provider := newMockProvider(t)
	org := db.organization(t, usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})
	key := "sk-bf-e2e-" + org
	status, out := gw.post(t, "/v1/batches", key, map[string]any{
		"model": "openai/gpt-4o-mini", "endpoint": "/v1/chat/completions", "completion_window": "24h",
		"requests": []map[string]any{{"custom_id": "a", "method": "POST", "url": "/v1/chat/completions", "body": map[string]any{
			"max_tokens": 50, "messages": []map[string]any{{"role": "user", "content": "fail every request"}},
		}}},
	})
	if status != 200 {
		t.Fatalf("create: status %d: %s", status, out)
	}
	req, _ := http.NewRequest(http.MethodGet, gw.url+"/v1/batches/batch_mock_1/results?provider=openai", nil)
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := (&http.Client{Timeout: 60 * time.Second}).Do(req)
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != 200 || !strings.Contains(string(raw), "the model rejected this request") {
		t.Fatalf("results: status %d: %s", resp.StatusCode, raw)
	}
	time.Sleep(3 * time.Second)
	var entries int
	_ = db.admin.QueryRow(context.Background(), `SELECT count(*) FROM credit_ledger_entry WHERE organization_id = $1 AND kind = 'usage' AND amount <> 0`, org).Scan(&entries)
	if entries != 0 {
		t.Errorf("%d charges for a batch that made nothing", entries)
	}
}
