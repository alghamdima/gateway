package credits

import (
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
)

// Rerank (C8): held for the most searches and tokens its documents make, charged what is reported.

var rerankModel = [2]string{"cohere", "rerank-x"}

func rerankPlugin(ledger *fakeLedger, pricer *fakePricer) *Plugin {
	plugin := testPlugin(ledger, pricer)
	offered := newOfferedModels([][2]string{testModel, rerankModel})
	plugin.offers = staticOffers{offered}
	plugin.offered.Store(&offered)
	return plugin
}

func rerankRequest(documents int, params *schemas.RerankParameters) *schemas.BifrostRequest {
	docs := make([]schemas.RerankDocument, documents)
	for i := range docs {
		docs[i] = schemas.RerankDocument{Text: "a short document about something"}
	}
	return &schemas.BifrostRequest{RequestType: schemas.RerankRequest, RerankRequest: &schemas.BifrostRerankRequest{
		Provider: schemas.Cohere, Model: rerankModel[1], Query: "which document?", Documents: docs, Params: params,
	}}
}

func TestRerank_SearchesAndTokensAreBounded(t *testing.T) {
	// 250 short documents: 250 chunks, 3 searches
	b, err := testPlugin(&fakeLedger{}, testPricer()).rerankBoundOf(rerankRequest(250, nil))
	if err != nil || b.searches != 3 || b.documents != 250 || b.tokens <= 0 {
		t.Fatalf("bound %+v, %v", b, err)
	}
	// one document of 2,000 tokens is four chunks
	long := rerankRequest(1, nil)
	long.RerankRequest.Documents[0].Text = strings.Repeat("abcd", 2000)
	if b, _ := testPlugin(&fakeLedger{}, testPricer()).rerankBoundOf(long); b.searches != 1 || b.tokens < 2000 {
		t.Fatalf("long document: %+v", b)
	}
}

func TestRerank_ChargedWhatIsReportedOrCountedWhenNothingIs(t *testing.T) {
	pricer := testPricer() // tokens priced: 1e-6 in, 2e-6 out
	ledger := &fakeLedger{balance: 10 * usd}
	plugin := rerankPlugin(ledger, pricer)
	ctx := testContext(testOrg)
	if _, sc, _ := plugin.PreLLMHook(ctx, rerankRequest(3, nil)); sc != nil {
		t.Fatalf("refused: %+v", sc)
	}
	answer := &schemas.BifrostResponse{RerankResponse: &schemas.BifrostRerankResponse{
		ExtraFields: schemas.BifrostResponseExtraFields{RequestType: schemas.RerankRequest, Provider: schemas.Cohere, OriginalModelRequested: rerankModel[1]},
	}}
	if _, _, err := plugin.PostLLMHook(ctx, answer, nil); err != nil {
		t.Fatal(err)
	}
	st := ledger.settled[0]
	if st.Metadata["usage_counted_by_gateway"] != true || st.Metadata["usage_tokenizer"] == "" {
		t.Fatalf("settlement: %d %+v", st.Cost, st.Metadata)
	}
	if u := answer.RerankResponse.Usage; u == nil || u.PromptTokens <= 0 || u.SearchUnits == nil || *u.SearchUnits != 1 {
		t.Fatalf("usage put on the answer: %+v", u)
	}
}

func TestRerank_PriorityAndUnknownParametersAreRefused(t *testing.T) {
	for _, params := range []*schemas.RerankParameters{
		{Priority: schemas.Ptr(1)},
		{ExtraParams: map[string]any{"rank_fields": "x"}},
	} {
		_, sc, _ := rerankPlugin(&fakeLedger{balance: 10 * usd}, testPricer()).PreLLMHook(testContext(testOrg), rerankRequest(2, params))
		if status, kind := refusalOf(t, sc); status != 400 || kind != ErrorTypeUnsupportedRequest {
			t.Fatalf("%+v: %d %s", params, status, kind)
		}
	}
	if countsTextTokens(schemas.RerankRequest) {
		t.Error("a rerank counted as text tokens")
	}
}
