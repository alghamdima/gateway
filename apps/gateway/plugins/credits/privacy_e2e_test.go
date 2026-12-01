package credits

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

// Prompts and completions are not stored, whatever the request asks, and logs are kept
// for the retention the deployment ships with (docs/platform/PLAN.md, step 9.0). The
// gateway runs with the "client" block of apps/gateway/compose/config.json.
func TestEndToEnd_PromptsAndCompletionsAreNotStored(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	provider := newMockProvider(t)
	org := db.organization(t, usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	// a request that asks for its content to be kept: the shipped config must ignore it
	const secret = "the-customer-prompt-must-not-be-stored"
	body, _ := json.Marshal(map[string]any{
		"model":    "openai/gpt-4o-mini",
		"messages": []map[string]any{{"role": "user", "content": secret}},
	})
	req, _ := http.NewRequest(http.MethodPost, gw.url+"/v1/chat/completions", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+org)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-bf-disable-content-logging", "false")
	req.Header.Set("x-bf-store-raw-request-response", "true")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	answer, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("chat: %d %s", resp.StatusCode, answer)
	}
	settled(t, db, org)

	// the log is written after the response; wait for it
	var entry map[string]any
	var page string
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && entry == nil; time.Sleep(200 * time.Millisecond) {
		logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=10", nil)
		logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(logsReq)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		page = string(raw)
		var logs struct {
			Logs []map[string]any `json:"logs"`
		}
		if json.Unmarshal(raw, &logs) == nil && len(logs.Logs) > 0 {
			entry = logs.Logs[0]
		}
	}
	if entry == nil {
		t.Fatalf("no log entry appeared: %s", page)
	}

	if strings.Contains(page, secret) || strings.Contains(page, "hello") {
		t.Fatalf("the log API returned the prompt or the completion: %s", page)
	}
	for _, field := range []string{"input_history", "output_message", "content_summary", "raw_request", "raw_response"} {
		if value, ok := entry[field]; ok && value != nil && value != "" {
			t.Errorf("log field %s was stored: %v", field, value)
		}
	}
	// what usage reports need is still there
	for _, field := range []string{"model", "provider", "status"} {
		if entry[field] == nil || entry[field] == "" {
			t.Errorf("log field %s is missing: %v", field, entry)
		}
	}
	if tokens, _ := entry["total_tokens"].(float64); tokens == 0 {
		if usage, _ := entry["token_usage"].(map[string]any); usage == nil || usage["total_tokens"] == nil {
			t.Errorf("token counts are missing from the log: %v", entry)
		}
	}

	// the retention it shipped with is the one in force
	boot, _ := os.ReadFile(gw.logPath)
	if !strings.Contains(string(boot), "log retention days: 90") {
		t.Errorf("the gateway did not start with 90 days of log retention")
	}
}

// An image request's prompt and the images made are not stored either (C8), and the caller gets
// none of the platform's account with the provider in the headers.
func TestEndToEnd_ImagePromptsAndImagesAreNotStored(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-image-1")
	if _, err := db.admin.Exec(t.Context(), `UPDATE catalog_model_endpoint SET image_output_tokens_max = $1 WHERE provider_model = 'gpt-image-1'`, e2eImageTokensMax); err != nil {
		t.Fatal(err)
	}
	provider := newMockProvider(t)
	org := db.organization(t, 10*usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	const secret = "the-customer-image-prompt-must-not-be-stored"
	body, _ := json.Marshal(map[string]any{"model": "openai/gpt-image-1", "prompt": secret})
	req, _ := http.NewRequest(http.MethodPost, gw.url+"/v1/images/generations", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+org)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-bf-disable-content-logging", "false")
	req.Header.Set("x-bf-store-raw-request-response", "true")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	answer, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(answer), "b64_json") {
		t.Fatalf("image: %d %s", resp.StatusCode, answer)
	}
	for name := range resp.Header {
		if lower := strings.ToLower(name); strings.HasPrefix(lower, "openai-") || strings.HasPrefix(lower, "x-ratelimit") {
			t.Errorf("the provider's account header %s reached the caller", name)
		}
	}
	settled(t, db, org)

	var page string
	found := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !found; time.Sleep(200 * time.Millisecond) {
		logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=10", nil)
		logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(logsReq)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		page = string(raw)
		var logs struct {
			Logs []map[string]any `json:"logs"`
		}
		found = json.Unmarshal(raw, &logs) == nil && len(logs.Logs) > 0
	}
	if !found {
		t.Fatalf("no log entry appeared: %s", page)
	}
	// the mock's image is "aGVsbG8="
	for _, stored := range []string{secret, "aGVsbG8=", "image_generation_input", "image_generation_output", `"raw_request":"{`, `"raw_response":"{`} {
		if strings.Contains(page, stored) {
			t.Errorf("the log API returned %q: %s", stored, page)
		}
	}
}

// A speech request's text and the audio made are not stored either (C8), and the caller gets none
// of the platform's account with the provider in the headers.
func TestEndToEnd_SpeechTextAndAudioAreNotStored(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "tts-1")
	provider := newMockProvider(t)
	org := db.organization(t, 10*usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	const secret = "the-customer-speech-text-must-not-be-stored"
	body, _ := json.Marshal(map[string]any{"model": "openai/tts-1", "input": secret, "voice": "alloy"})
	req, _ := http.NewRequest(http.MethodPost, gw.url+"/v1/audio/speech", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+org)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-bf-disable-content-logging", "false")
	req.Header.Set("x-bf-store-raw-request-response", "true")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	answer, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || string(answer) != "ID3-the-generated-audio" {
		t.Fatalf("speech: %d %s", resp.StatusCode, answer)
	}
	for name := range resp.Header {
		if lower := strings.ToLower(name); strings.HasPrefix(lower, "openai-") || strings.HasPrefix(lower, "x-ratelimit") {
			t.Errorf("the provider's account header %s reached the caller", name)
		}
	}
	settled(t, db, org)

	var page string
	found := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !found; time.Sleep(200 * time.Millisecond) {
		logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=10", nil)
		logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(logsReq)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		page = string(raw)
		var logs struct {
			Logs []map[string]any `json:"logs"`
		}
		found = json.Unmarshal(raw, &logs) == nil && len(logs.Logs) > 0
	}
	if !found {
		t.Fatalf("no log entry appeared: %s", page)
	}
	// the mock's audio is "ID3-the-generated-audio", and the same in base64
	for _, stored := range []string{secret, "ID3-the-generated-audio", "SUQzLXRoZS1nZW5lcmF0ZWQtYXVkaW8", "speech_input", "speech_output", `"raw_request":"{`, `"raw_response":"{`} {
		if strings.Contains(page, stored) {
			t.Errorf("the log API returned %q: %s", stored, page)
		}
	}
}

// A transcription's audio and the words heard are not stored either (C8).
func TestEndToEnd_TranscriptionAudioAndTextAreNotStored(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-transcribe")
	provider := newMockProvider(t)
	org := db.organization(t, usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	const secret = "the-customer-audio-must-not-be-stored"
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	_ = writer.WriteField("model", "openai/gpt-transcribe")
	part, _ := writer.CreateFormFile("file", "clip.mp3")
	_, _ = part.Write([]byte(secret))
	_ = writer.Close()
	req, _ := http.NewRequest(http.MethodPost, gw.url+"/v1/audio/transcriptions", &body)
	req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+org)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("x-bf-disable-content-logging", "false")
	req.Header.Set("x-bf-store-raw-request-response", "true")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	answer, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(answer), "the words that were heard") {
		t.Fatalf("transcription: %d %s", resp.StatusCode, answer)
	}
	settled(t, db, org)

	var page string
	found := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !found; time.Sleep(200 * time.Millisecond) {
		logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=10", nil)
		logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(logsReq)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		page = string(raw)
		var logs struct {
			Logs []map[string]any `json:"logs"`
		}
		found = json.Unmarshal(raw, &logs) == nil && len(logs.Logs) > 0
	}
	if !found {
		t.Fatalf("no log entry appeared: %s", page)
	}
	// the audio, in the clear or in base64, and the words heard
	for _, stored := range []string{secret, "dGhlLWN1c3RvbWVyLWF1ZGlv", "the words that were heard", "transcription_input", "transcription_output", `"raw_request":"{`, `"raw_response":"{`} {
		if strings.Contains(page, stored) {
			t.Errorf("the log API returned %q: %s", stored, page)
		}
	}
}

// A rerank's query and documents are not stored either (C8).
func TestEndToEnd_RerankQueryAndDocumentsAreNotStored(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "cohere", "rerank-english-v3.0")
	provider := newMockProvider(t)
	org := db.organization(t, usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	const query, document = "the-customer-query-must-not-be-stored", "the-customer-document-must-not-be-stored"
	body, _ := json.Marshal(map[string]any{"model": "cohere/rerank-english-v3.0", "query": query, "documents": []string{document, "another"}})
	req, _ := http.NewRequest(http.MethodPost, gw.url+"/v1/rerank", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+org)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-bf-disable-content-logging", "false")
	req.Header.Set("x-bf-store-raw-request-response", "true")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	answer, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(answer), "relevance_score") {
		t.Fatalf("rerank: %d %s", resp.StatusCode, answer)
	}
	settled(t, db, org)

	var page string
	found := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !found; time.Sleep(200 * time.Millisecond) {
		logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=10", nil)
		logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(logsReq)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		page = string(raw)
		var logs struct {
			Logs []map[string]any `json:"logs"`
		}
		found = json.Unmarshal(raw, &logs) == nil && len(logs.Logs) > 0
	}
	if !found {
		t.Fatalf("no log entry appeared: %s", page)
	}
	for _, stored := range []string{query, document, "rerank_input", "rerank_output", `"raw_request":"{`, `"raw_response":"{`} {
		if strings.Contains(page, stored) {
			t.Errorf("the log API returned %q: %s", stored, page)
		}
	}
}

// An edit's prompt, reference image and the image made are not stored either (C8).
func TestEndToEnd_ImageEditsAreNotStored(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-image-2.5-flare")
	if _, err := db.admin.Exec(t.Context(), `UPDATE catalog_model_endpoint SET image_output_tokens_max = 6240, image_input_tokens_max = 2500 WHERE provider_model = 'gpt-image-2.5-flare'`); err != nil {
		t.Fatal(err)
	}
	provider := newMockProvider(t)
	org := db.organization(t, 10*usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	const secret = "the-customer-edit-prompt-must-not-be-stored"
	// "the-customer-reference" in base64
	const reference = "dGhlLWN1c3RvbWVyLXJlZmVyZW5jZQ=="
	body, _ := json.Marshal(map[string]any{"model": "openai/gpt-image-2.5-flare", "prompt": secret,
		"input_references": []map[string]any{{"url": "data:image/png;base64," + reference}}})
	req, _ := http.NewRequest(http.MethodPost, gw.url+"/v1/images/generations", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+org)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-bf-disable-content-logging", "false")
	req.Header.Set("x-bf-store-raw-request-response", "true")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	answer, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(answer), "ZWRpdGVk") {
		t.Fatalf("edit: %d %s", resp.StatusCode, answer)
	}
	settled(t, db, org)

	var page string
	found := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !found; time.Sleep(200 * time.Millisecond) {
		logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=10", nil)
		logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(logsReq)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		page = string(raw)
		var logs struct {
			Logs []map[string]any `json:"logs"`
		}
		found = json.Unmarshal(raw, &logs) == nil && len(logs.Logs) > 0
	}
	if !found {
		t.Fatalf("no log entry appeared: %s", page)
	}
	for _, stored := range []string{secret, reference, "the-customer-reference", "ZWRpdGVk", "image_edit_input", "image_generation_output", `"raw_request":"{`, `"raw_response":"{`} {
		if strings.Contains(page, stored) {
			t.Errorf("the log API returned %q: %s", stored, page)
		}
	}
}

// A batch's prompts and its answers are not stored either (C8): they stay at the provider, never in
// the gateway's log, whose entries for the batch's create and its results are read back here.
func TestEndToEnd_BatchPromptsAndAnswersAreNotStored(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	provider := newMockProvider(t)
	org := db.organization(t, usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	const secret = "the-customer-batch-prompt-must-not-be-stored"
	body, _ := json.Marshal(map[string]any{
		"model": "openai/gpt-4o-mini", "endpoint": "/v1/chat/completions", "completion_window": "24h",
		"requests": []map[string]any{{"custom_id": "a", "method": "POST", "url": "/v1/chat/completions", "body": map[string]any{
			"max_tokens": 50, "messages": []map[string]any{{"role": "user", "content": secret}},
		}}},
	})
	send := func(method, path string, payload []byte) string {
		req, _ := http.NewRequest(method, gw.url+path, bytes.NewReader(payload))
		req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+org)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("x-bf-disable-content-logging", "false")
		req.Header.Set("x-bf-store-raw-request-response", "true")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		answer, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s %s: %d %s", method, path, resp.StatusCode, answer)
		}
		return string(answer)
	}
	send(http.MethodPost, "/v1/batches", body)
	if results := send(http.MethodGet, "/v1/batches/batch_mock_1/results?provider=openai", nil); !strings.Contains(results, "chatcmpl-a") {
		t.Fatalf("results: %s", results)
	}
	settled(t, db, org)

	var page string
	found := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !found; time.Sleep(200 * time.Millisecond) {
		logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=20", nil)
		logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(logsReq)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		page = string(raw)
		var logs struct {
			Logs []map[string]any `json:"logs"`
		}
		found = json.Unmarshal(raw, &logs) == nil && len(logs.Logs) > 0
	}
	if !found {
		t.Fatalf("no log entry appeared: %s", page)
	}
	for _, stored := range []string{secret, "chatcmpl-a", `"raw_request":"{`, `"raw_response":"{`} {
		if strings.Contains(page, stored) {
			t.Errorf("the log API returned %q: %s", stored, page)
		}
	}
}

// A video's prompt and the video made are not stored either (C8).
func TestEndToEnd_VideoPromptsAreNotStored(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "sora-2")
	if _, err := db.admin.Exec(context.Background(), `UPDATE catalog_model_endpoint SET video_durations = '{4}', video_sizes = '{720x1280}' WHERE provider_model = 'sora-2'`); err != nil {
		t.Fatal(err)
	}
	provider := newMockProvider(t)
	org := db.organization(t, 10*usd)
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{org})

	const secret = "the-customer-video-prompt-must-not-be-stored"
	send := func(method, path string, payload []byte) string {
		req, _ := http.NewRequest(method, gw.url+path, bytes.NewReader(payload))
		req.Header.Set("Authorization", "Bearer sk-bf-e2e-"+org)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("x-bf-disable-content-logging", "false")
		req.Header.Set("x-bf-store-raw-request-response", "true")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		answer, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s %s: %d %s", method, path, resp.StatusCode, answer)
		}
		return string(answer)
	}
	body, _ := json.Marshal(map[string]any{"model": "openai/sora-2", "prompt": secret})
	send(http.MethodPost, "/v1/videos", body)
	send(http.MethodGet, "/v1/videos/video_mock_ok:openai", nil)
	settled(t, db, org)

	var page string
	found := false
	for deadline := time.Now().Add(20 * time.Second); time.Now().Before(deadline) && !found; time.Sleep(200 * time.Millisecond) {
		logsReq, _ := http.NewRequest(http.MethodGet, gw.url+"/api/logs?limit=20", nil)
		logsReq.SetBasicAuth(e2eAdminUser, e2eAdminPassword)
		r, err := http.DefaultClient.Do(logsReq)
		if err != nil {
			continue
		}
		raw, _ := io.ReadAll(r.Body)
		r.Body.Close()
		page = string(raw)
		var logs struct {
			Logs []map[string]any `json:"logs"`
		}
		found = json.Unmarshal(raw, &logs) == nil && len(logs.Logs) > 0
	}
	if !found {
		t.Fatalf("no log entry appeared: %s", page)
	}
	for _, stored := range []string{secret, "MP4-the-generated-video", `"raw_request":"{`, `"raw_response":"{`} {
		if strings.Contains(page, stored) {
			t.Errorf("the log API returned %q: %s", stored, page)
		}
	}
}
