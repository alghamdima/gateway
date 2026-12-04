package credits

import (
	"encoding/json"
	"fmt"
	"os"
	"testing"
)

// A model that is not offered answers the one 404, whatever its form and whichever check sees it
// first, and a model that is offered but that the key may not use keeps its 403 with the true
// source (live on staging 2026-12-04: "openai/not-a-model" was answered 403 data_policy
// model_not_allowed to a key whose data policy forbids nothing). Through the real plugin chain:
// governance, then credits.
func TestEndToEnd_AModelThatIsNotOfferedIsNeverAPolicyRefusal(t *testing.T) {
	binary := os.Getenv("CREDITS_E2E_BINARY")
	if binary == "" {
		t.Skip("CREDITS_E2E_BINARY is not set")
	}
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	db.publish(t, "cohere", "rerank-english-v3.0")
	provider := newMockProvider(t)
	open := db.organization(t, usd)
	underDataPolicy := db.organization(t, usd)
	underGuardrail := db.organization(t, usd)
	// as the control plane writes them (packages/gateway-client): a data policy that allows no
	// endpoint of a provider takes the provider off the key; a guardrail lists the provider's models
	e2eKeyAccess[underDataPolicy] = []map[string]any{{"provider": "cohere", "allowed_models": []string{"*"}, "key_ids": []string{"*"}}}
	e2eKeyAccess[underGuardrail] = []map[string]any{{"provider": "openai", "allowed_models": []string{"gpt-4o"}, "key_ids": []string{"*"}}}
	t.Cleanup(func() { delete(e2eKeyAccess, underDataPolicy); delete(e2eKeyAccess, underGuardrail) })
	gw := startGateway(t, binary, provider, ledgerURL(t, db), []string{open, underDataPolicy, underGuardrail})

	notOffered := [4]any{404, "credits", "model_not_offered", "model_not_offered"}
	cases := []struct {
		name, org, model string
		want             [4]any // status, limit_source, reason, type
	}{
		{"unknown at a real provider", open, "openai/not-a-model", notOffered},
		{"unknown, with no provider", open, "not-a-model-at-all", notOffered},
		{"real at the provider, not published", open, "openai/gpt-4o", notOffered},
		{"published, the data policy does not allow its provider", underDataPolicy, "openai/gpt-4o-mini", [4]any{403, "data_policy", "provider_not_allowed", "provider_blocked"}},
		{"published, a guardrail does not list it", underGuardrail, "openai/gpt-4o-mini", [4]any{403, "guardrail", "model_not_allowed", "model_blocked"}},
		// under a list, what is not on it is the guardrail's refusal whether it exists or not, and
		// what is on it and not offered is not offered: neither answer says what exists at a provider
		{"unknown, under a guardrail", underGuardrail, "openai/not-a-model", [4]any{403, "guardrail", "model_not_allowed", "model_blocked"}},
		{"listed by a guardrail, not published", underGuardrail, "openai/gpt-4o", notOffered},
		{"published and allowed", open, "openai/gpt-4o-mini", [4]any{200, nil, nil, nil}},
	}
	for _, c := range cases {
		for _, stream := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s, stream=%v", c.name, stream), func(t *testing.T) {
				before := provider.chats.Load()
				body := chatBody(stream)
				body["model"] = c.model
				status, out := gw.post(t, "/v1/chat/completions", "sk-bf-e2e-"+c.org, body)
				if status == 200 {
					if c.want[0] != 200 {
						t.Fatalf("served, want %v", c.want)
					}
					return
				}
				var refusal e2eRefusal
				if err := json.Unmarshal([]byte(out), &refusal); err != nil {
					t.Fatalf("status %d, not JSON: %s", status, out)
				}
				got := [4]any{status, refusal.Error.Metadata["limit_source"], refusal.Error.Metadata["reason"], refusal.Error.Type}
				if got != c.want || refusal.Error.Code != status {
					t.Fatalf("got %v, want %v: %s", got, c.want, out)
				}
				if c.want == notOffered && refusal.Error.Message != "This model is not offered." {
					t.Fatalf("message %q", refusal.Error.Message)
				}
				if provider.chats.Load() != before {
					t.Fatal("the provider was called")
				}
			})
		}
	}
}
