package credits

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/maximhq/bifrost/core/schemas"
)

// Only published models are served (docs/platform/plans/catalog-foundation.md).

// staticOffers always loads the same set.
type staticOffers struct{ offered offeredModels }

func (s staticOffers) LoadOffered(context.Context) (offeredModels, error) { return s.offered, nil }

// scriptedOffers serves a sequence of loads; the last one repeats.
type scriptedOffers struct {
	mu    sync.Mutex
	loads []func() (offeredModels, error)
	calls int
}

func (s *scriptedOffers) LoadOffered(context.Context) (offeredModels, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	load := s.loads[min(s.calls, len(s.loads)-1)]
	s.calls++
	return load()
}

func offering(pairs ...[2]string) func() (offeredModels, error) {
	return func() (offeredModels, error) { return newOfferedModels(pairs), nil }
}

func offersDown() (offeredModels, error) { return offeredModels{}, errors.New("connection refused") }

func TestPreLLMHook_RefusesAModelThatIsNotPublished(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	other := newOfferedModels([][2]string{{string(schemas.OpenAI), "gpt-4o"}})
	plugin.offered.Store(&other)

	_, sc, err := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if err != nil {
		t.Fatal(err)
	}
	status, errorType := refusalOf(t, sc)
	// 404, as OpenRouter's for a model that does not exist (docs/platform/plans/openrouter-alignment.md, A2)
	if status != 404 || errorType != ErrorTypeNotOffered {
		t.Fatalf("refused with %d %s, want 404 %s", status, errorType, ErrorTypeNotOffered)
	}
	errorObject, _ := metadataOf(t, sc)
	body, _ := json.Marshal(errorObject)
	if want := `{"code":404,"message":"This model is not offered.","metadata":{"limit_source":"credits","reason":"model_not_offered","remedy_hint":"Choose a model listed on /api/v1/models."},"type":"credits_model_not_offered"}`; string(body) != want {
		t.Fatalf("body\n got %s\nwant %s", body, want)
	}
	refusal := sc.Error.Error.Refusal
	if refusal == nil || refusal.LimitSource != schemas.LimitSourceCredits || refusal.Reason != ReasonModelNotOffered || refusal.RemedyHint == "" {
		t.Fatalf("refusal metadata %+v", refusal)
	}
	if ledger.reserveCall.Load() != 0 {
		t.Error("a model that is not offered must be refused before anything is held")
	}
}

func TestPreLLMHook_RefusesUntilThePublishedModelsAreLoaded(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	plugin.offered.Store(nil)

	_, sc, err := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil))
	if err != nil {
		t.Fatal(err)
	}
	if status, errorType := refusalOf(t, sc); status != 503 || errorType != ErrorTypeLedgerUnavailable {
		t.Fatalf("refused with %d %s, want 503 %s: a model must not be served before we know it is offered", status, errorType, ErrorTypeLedgerUnavailable)
	}
}

func TestPreLLMHook_MatchesThePublishedModelWithoutCase(t *testing.T) {
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := testPlugin(ledger, testPricer())
	upper := newOfferedModels([][2]string{{"OpenAI", "GPT-4o-Mini"}})
	plugin.offered.Store(&upper)

	if _, sc, err := plugin.PreLLMHook(testContext(testOrg), chatRequest(schemas.ChatCompletionRequest, nil)); err != nil || sc != nil {
		t.Fatalf("a published model named in another case was refused: %v %+v", err, sc)
	}
}

func TestRefreshLoop_PicksUpPublicationAndKeepsTheLastSetOnFailure(t *testing.T) {
	source := &scriptedOffers{loads: []func() (offeredModels, error){
		offersDown, offering(testModel), offersDown, offering(),
	}}
	plugin := testPlugin(&fakeLedger{}, testPricer())
	plugin.offered.Store(nil)
	plugin.offers = source
	plugin.rates = &fakeSource{loads: []func() (fxRate, error){loadsRate(atParity)}}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go plugin.refreshLoop(ctx, 20*time.Millisecond, time.Millisecond)

	waitFor(t, "the published models to load after a failure", func() bool { return plugin.offered.Load() != nil })
	if !plugin.offered.Load().offers(schemas.OpenAI, "gpt-4o-mini") {
		t.Fatal("the published model is not offered")
	}
	// the next load fails: the set must survive it, then the model is hidden
	waitFor(t, "the model to be hidden", func() bool {
		offered := plugin.offered.Load()
		return offered != nil && !offered.offers(schemas.OpenAI, "gpt-4o-mini")
	})
}

func TestLoadOffered_ReadsOnlyPublishedModelsAsTheLedgerRole(t *testing.T) {
	db := newTestDB(t)
	db.publish(t, "openai", "gpt-4o-mini")
	ctx := context.Background()
	if _, err := db.admin.Exec(ctx, `
WITH m AS (INSERT INTO catalog_model (id, name, status) VALUES ('openai/gpt-new', 'gpt-new', 'draft'), ('openai/gpt-old', 'gpt-old', 'hidden'))
INSERT INTO catalog_model_endpoint (model_id, provider, provider_model) VALUES ('openai/gpt-new', 'openai', 'gpt-new'), ('openai/gpt-old', 'openai', 'gpt-old')`); err != nil {
		t.Fatal(err)
	}

	offered, err := NewStore(db.ledger).LoadOffered(ctx)
	if err != nil {
		t.Fatalf("the ledger role cannot read the published models: %v", err)
	}
	if !offered.offers(schemas.OpenAI, "gpt-4o-mini") {
		t.Error("the published model is not offered")
	}
	for _, model := range []string{"gpt-new", "gpt-old", "gpt-unknown"} {
		if offered.offers(schemas.OpenAI, model) {
			t.Errorf("%s is offered: only published models are", model)
		}
	}
}
