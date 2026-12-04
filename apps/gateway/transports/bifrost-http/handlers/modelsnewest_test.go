package handlers

import (
	"encoding/json"
	"fmt"
	"reflect"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore"
	"github.com/maximhq/bifrost/framework/modelcatalog"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/valyala/fasthttp"
)

// newestTestHandler serves two providers whose list-models responses were
// cached with creation times, plus one model without a time.
func newestTestHandler() *ProviderHandler {
	catalog := modelcatalog.NewTestCatalog(nil)
	catalog.UpsertLiveFromResponse(schemas.OpenAI, "key-a", false, &schemas.BifrostListModelsResponse{Data: []schemas.Model{
		{ID: "openai/synthetic-old", Created: schemas.Ptr(int64(100))},
		{ID: "openai/synthetic-new", Created: schemas.Ptr(int64(300))},
		{ID: "openai/synthetic-mid", Created: schemas.Ptr(int64(200))},
		{ID: "openai/synthetic-untimed"},
	}})
	catalog.UpsertLiveFromResponse(schemas.Mistral, "key-m", false, &schemas.BifrostListModelsResponse{Data: []schemas.Model{
		{ID: "mistral/synthetic-a", Created: schemas.Ptr(int64(9999))},
	}})
	return &ProviderHandler{
		inMemoryStore: &lib.Config{
			ClientConfig: &configstore.ClientConfig{},
			ModelCatalog: catalog,
			Providers: map[schemas.ModelProvider]configstore.ProviderConfig{
				schemas.OpenAI:  {Keys: []schemas.Key{{ID: "key-a"}}},
				schemas.Mistral: {Keys: []schemas.Key{{ID: "key-m"}}},
			},
		},
		modelsManager: &mockModelsManager{filtered: map[schemas.ModelProvider][]string{
			schemas.OpenAI:  {"synthetic-old", "synthetic-new", "synthetic-mid", "synthetic-untimed"},
			schemas.Mistral: {"synthetic-a"},
		}},
	}
}

// callNewestModels sends GET /api/models/newest with query and decodes the answer.
func callNewestModels(t *testing.T, h *ProviderHandler, query string) (int, []NewestModel) {
	t.Helper()
	ctx := &fasthttp.RequestCtx{}
	ctx.Request.SetRequestURI("/api/models/newest?" + query)
	h.listNewestModels(ctx)
	var body ListNewestModelsResponse
	if ctx.Response.StatusCode() == fasthttp.StatusOK {
		if err := json.Unmarshal(ctx.Response.Body(), &body); err != nil {
			t.Fatal(err)
		}
	}
	return ctx.Response.StatusCode(), body.Models
}

// TestListNewestModels returns each requested provider's newest models, in
// the requested provider order, comparing times only within a provider.
func TestListNewestModels(t *testing.T) {
	h := newestTestHandler()
	status, models := callNewestModels(t, h, "providers=openai,mistral&limit=2")
	if status != fasthttp.StatusOK {
		t.Fatalf("status = %d", status)
	}
	want := []NewestModel{
		{Name: "synthetic-new", Provider: "openai", Created: 300},
		{Name: "synthetic-mid", Provider: "openai", Created: 200},
		{Name: "synthetic-a", Provider: "mistral", Created: 9999},
	}
	if len(models) != len(want) {
		t.Fatalf("models = %+v, want %+v", models, want)
	}
	for i := range want {
		if models[i] != want[i] {
			t.Fatalf("models = %+v, want %+v", models, want)
		}
	}

	// A model the provider reported no time for lists last with created 0.
	_, models = callNewestModels(t, h, "providers=openai&limit=4")
	untimed := NewestModel{Name: "synthetic-untimed", Provider: "openai", Created: 0}
	if len(models) != 4 || models[3] != untimed {
		t.Fatalf("models = %+v, want %+v last", models, untimed)
	}
}

// TestListNewestModelsUnfilteredReadsUnfilteredTimes orders an unfiltered
// listing by the unfiltered entries' times, so a model the key's rules hide
// from the filtered entry still ranks by the time the provider reported.
func TestListNewestModelsUnfilteredReadsUnfilteredTimes(t *testing.T) {
	h := newestTestHandler()
	h.inMemoryStore.ModelCatalog.UpsertLiveFromResponse(schemas.OpenAI, "key-a", true, &schemas.BifrostListModelsResponse{Data: []schemas.Model{
		{ID: "openai/synthetic-new", Created: schemas.Ptr(int64(300))},
		{ID: "openai/synthetic-hidden", Created: schemas.Ptr(int64(500))},
	}})
	h.modelsManager.(*mockModelsManager).unfiltered = map[schemas.ModelProvider][]string{
		schemas.OpenAI: {"synthetic-new", "synthetic-hidden"},
	}
	status, models := callNewestModels(t, h, "providers=openai&unfiltered=true&limit=1")
	if status != fasthttp.StatusOK {
		t.Fatalf("status = %d", status)
	}
	want := NewestModel{Name: "synthetic-hidden", Provider: "openai", Created: 500}
	if len(models) != 1 || models[0] != want {
		t.Fatalf("models = %+v, want [%+v]", models, want)
	}
}

// BenchmarkListNewestModels measures one request over three providers that
// each cache 300 timed models, about the size of a real list-models response.
func BenchmarkListNewestModels(b *testing.B) {
	providers := []schemas.ModelProvider{schemas.OpenAI, schemas.Anthropic, schemas.Mistral}
	catalog := modelcatalog.NewTestCatalog(nil)
	filtered := make(map[schemas.ModelProvider][]string, len(providers))
	configs := make(map[schemas.ModelProvider]configstore.ProviderConfig, len(providers))
	for _, provider := range providers {
		data := make([]schemas.Model, 0, 300)
		for i := range 300 {
			name := fmt.Sprintf("synthetic-%d", i)
			data = append(data, schemas.Model{ID: string(provider) + "/" + name, Created: schemas.Ptr(int64(i))})
			filtered[provider] = append(filtered[provider], name)
		}
		catalog.UpsertLiveFromResponse(provider, "key", false, &schemas.BifrostListModelsResponse{Data: data})
		configs[provider] = configstore.ProviderConfig{Keys: []schemas.Key{{ID: "key"}}}
	}
	h := &ProviderHandler{
		inMemoryStore: &lib.Config{ClientConfig: &configstore.ClientConfig{}, ModelCatalog: catalog, Providers: configs},
		modelsManager: &mockModelsManager{filtered: filtered},
	}
	ctx := &fasthttp.RequestCtx{}
	b.ReportAllocs()
	for b.Loop() {
		ctx.Request.SetRequestURI("/api/models/newest?providers=openai,anthropic,mistral")
		ctx.Response.Reset()
		h.listNewestModels(ctx)
	}
	if ctx.Response.StatusCode() != fasthttp.StatusOK {
		b.Fatalf("status = %d: %s", ctx.Response.StatusCode(), ctx.Response.Body())
	}
}

// TestListNewestModelsRejectsBadInput refuses a missing provider list and a
// limit outside 1..50 instead of guessing.
func TestListNewestModelsRejectsBadInput(t *testing.T) {
	h := newestTestHandler()
	for _, query := range []string{"", "providers=openai&limit=0", "providers=openai&limit=51", "providers=openai&limit=x"} {
		if status, _ := callNewestModels(t, h, query); status != fasthttp.StatusBadRequest {
			t.Fatalf("%q: status = %d, want 400", query, status)
		}
	}
}

// TestListModelDetails_IncludesCreated gives each model the creation time its
// provider last reported, from the cached catalog, and none when there is none.
func TestListModelDetails_IncludesCreated(t *testing.T) {
	h := newestTestHandler()
	ctx := &fasthttp.RequestCtx{}
	ctx.Request.SetRequestURI("/api/models/details?limit=50")
	h.listModelDetails(ctx)
	if ctx.Response.StatusCode() != fasthttp.StatusOK {
		t.Fatalf("status = %d: %s", ctx.Response.StatusCode(), ctx.Response.Body())
	}
	var body ListModelDetailsResponse
	if err := json.Unmarshal(ctx.Response.Body(), &body); err != nil {
		t.Fatal(err)
	}
	got := map[string]int64{}
	for _, model := range body.Models {
		if model.Created != nil {
			got[model.Provider+"/"+model.Name] = *model.Created
		} else {
			got[model.Provider+"/"+model.Name] = -1
		}
	}
	want := map[string]int64{
		"openai/synthetic-old":     100,
		"openai/synthetic-new":     300,
		"openai/synthetic-mid":     200,
		"openai/synthetic-untimed": -1,
		"mistral/synthetic-a":      9999,
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("created = %v, want %v", got, want)
	}
}

// TestListModelDetails_IncludesProviderFacts gives each model the display
// name, description and shutdown date its provider last said in list-models,
// and leaves out of the JSON what it did not say.
func TestListModelDetails_IncludesProviderFacts(t *testing.T) {
	catalog := modelcatalog.NewTestCatalog(nil)
	catalog.UpsertLiveFromResponse(schemas.Gemini, "key-g", false, &schemas.BifrostListModelsResponse{Data: []schemas.Model{{
		ID: "gemini/synthetic-full", Name: schemas.Ptr("Synthetic Full 1"), Description: schemas.Ptr("Says everything."),
		ShutdownDate: schemas.Ptr("2027-03-01"), Created: schemas.Ptr(int64(100)),
	}}})
	catalog.UpsertLiveFromResponse(schemas.OpenAI, "key-a", false, &schemas.BifrostListModelsResponse{Data: []schemas.Model{
		{ID: "openai/synthetic-silent"},
	}})
	catalog.UpsertLiveFromResponse(schemas.Mistral, "key-m", false, &schemas.BifrostListModelsResponse{Data: []schemas.Model{
		{ID: "mistral/synthetic-echo", Name: schemas.Ptr("synthetic-echo"), Description: schemas.Ptr("Echoes its ID.")},
	}})
	h := &ProviderHandler{
		inMemoryStore: &lib.Config{
			ClientConfig: &configstore.ClientConfig{},
			ModelCatalog: catalog,
			Providers: map[schemas.ModelProvider]configstore.ProviderConfig{
				schemas.Gemini:  {Keys: []schemas.Key{{ID: "key-g"}}},
				schemas.OpenAI:  {Keys: []schemas.Key{{ID: "key-a"}}},
				schemas.Mistral: {Keys: []schemas.Key{{ID: "key-m"}}},
			},
		},
		modelsManager: &mockModelsManager{filtered: map[schemas.ModelProvider][]string{
			schemas.Gemini:  {"synthetic-full"},
			schemas.OpenAI:  {"synthetic-silent"},
			schemas.Mistral: {"synthetic-echo"},
		}},
	}
	ctx := &fasthttp.RequestCtx{}
	ctx.Request.SetRequestURI("/api/models/details?limit=50")
	h.listModelDetails(ctx)
	if ctx.Response.StatusCode() != fasthttp.StatusOK {
		t.Fatalf("status = %d: %s", ctx.Response.StatusCode(), ctx.Response.Body())
	}
	var body struct {
		Models []map[string]any `json:"models"`
	}
	if err := json.Unmarshal(ctx.Response.Body(), &body); err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		model string
		want  map[string]any
	}{
		{"synthetic-full", map[string]any{"name": "synthetic-full", "provider": "gemini", "created": float64(100), "display_name": "Synthetic Full 1", "description": "Says everything.", "shutdown_date": "2027-03-01"}},
		{"synthetic-silent", map[string]any{"name": "synthetic-silent", "provider": "openai"}},
		{"synthetic-echo", map[string]any{"name": "synthetic-echo", "provider": "mistral", "description": "Echoes its ID."}},
	}
	if len(body.Models) != len(tests) {
		t.Fatalf("models = %v, want %d of them", body.Models, len(tests))
	}
	for _, tt := range tests {
		t.Run(tt.model, func(t *testing.T) {
			for _, got := range body.Models {
				if got["name"] != tt.model {
					continue
				}
				if !reflect.DeepEqual(got, tt.want) {
					t.Errorf("model = %v, want %v", got, tt.want)
				}
				return
			}
			t.Errorf("model missing from %v", body.Models)
		})
	}
}
