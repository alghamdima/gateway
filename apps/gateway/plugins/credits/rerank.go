package credits

import (
	"encoding/json"
	"fmt"
	"math"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/core/streamusage"
	"github.com/maximhq/bifrost/framework/modelcatalog"
)

// Rerank (C8, ADR 0009): the hold is the most the request can cost, priced by the engine with the
// rates the answer is charged at (CalculateCostForUsage), for any provider. A row prices a rerank
// per search (Cohere's search units: up to 100 documents a search, a long document counting once
// for each chunk) or by tokens (each document read with the query); the hold covers both:
//   - searches: every document split into chunks of rerankChunkTokens, the smallest any provider
//     documents, a search for each 100 chunks;
//   - tokens: the query once with each document, and the documents, as the estimate measures them.
// An answer that reports nothing is charged the searches its documents make and the tokens the
// engine's tokenizer counts.

const (
	// rerankChunkTokens is the shortest piece a provider splits a long document into and bills as
	// a document of its own (Cohere's v2 models: 500 tokens)
	rerankChunkTokens = 500
	// rerankDocumentsPerSearch is the documents one search unit covers (Cohere)
	rerankDocumentsPerSearch = 100
)

// rerankBound is what one rerank request can use.
type rerankBound struct {
	documents, searches, tokens int
}

// rerankBoundOf measures a rerank request.
func (p *Plugin) rerankBoundOf(req *schemas.BifrostRequest) (rerankBound, error) {
	r := req.RerankRequest
	if r == nil || r.Query == "" || len(r.Documents) == 0 {
		return rerankBound{}, fmt.Errorf("rerank request carries no query or no documents")
	}
	if r.Params != nil && r.Params.Priority != nil {
		return rerankBound{}, unboundableError{reason: "priority is not available."}
	}
	tokensOf := func(value any) (int, error) {
		encoded, err := json.Marshal(value)
		if err != nil {
			return 0, fmt.Errorf("measure rerank request: %w", err)
		}
		return (len(encoded) + p.inputBytesPerToken - 1) / p.inputBytesPerToken, nil
	}
	query, err := tokensOf(r.Query)
	if err != nil {
		return rerankBound{}, err
	}
	b := rerankBound{documents: len(r.Documents)}
	chunks := 0
	for _, document := range r.Documents {
		n, err := tokensOf(document)
		if err != nil {
			return rerankBound{}, err
		}
		b.tokens += query + n
		chunks += max(1, int(math.Ceil(float64(n)/rerankChunkTokens)))
	}
	b.searches = int(math.Ceil(float64(chunks) / rerankDocumentsPerSearch))
	return b, nil
}

// estimateRerank is the most a rerank can cost, in micro-SAR at rateE6, rounded up.
func (p *Plugin) estimateRerank(ctx *schemas.BifrostContext, req *schemas.BifrostRequest, rateE6 int64, b rerankBound) (int64, error) {
	provider, model, _ := req.GetRequestFields()
	if p.pricer.GetPricingEntryForModel(model, provider) == nil {
		return 0, fmt.Errorf("no price for %s/%s", provider, model)
	}
	scopes := modelcatalog.PricingLookupScopesFromContext(ctx, string(provider))
	// the searches and the tokens together, every token priced as input and as output: a rerank
	// reports scores, not text, but a row may price output tokens
	worst := p.pricer.CalculateCostForUsage(&schemas.BifrostLLMUsage{
		PromptTokens: b.tokens, CompletionTokens: b.tokens, TotalTokens: 2 * b.tokens, SearchUnits: schemas.Ptr(b.searches),
	}, provider, model, schemas.RerankRequest, scopes)
	if worst <= 0 {
		return 0, fmt.Errorf("no rerank price for %s/%s", provider, model)
	}
	return ceilMicroSAR(worst, rateE6)
}

// rerankUsageUnreported reports whether a rerank answer said nothing of what it used.
func rerankUsageUnreported(resp *schemas.BifrostResponse) bool {
	if resp == nil || resp.RerankResponse == nil {
		return false
	}
	u := resp.RerankResponse.Usage
	return u == nil || u.TotalTokens <= 0 && u.PromptTokens <= 0 && (u.SearchUnits == nil || *u.SearchUnits <= 0)
}

// countRerankUsage puts on a rerank answer without usage what it is charged by: the searches its
// documents make (100 a search), and the query with each document and the documents, counted with
// the engine's tokenizer for the model. It returns the tokenizer's name.
func countRerankUsage(resp *schemas.BifrostResponse, held *hold, model string) string {
	r := held.request.RerankRequest
	query, tokenizer, err := streamusage.CountText(model, r.Query)
	if err != nil {
		query, tokenizer = (len(r.Query)+3)/4, "bytes"
	}
	tokens := 0
	for _, document := range r.Documents {
		n, _, err := streamusage.CountText(model, document.Text)
		if err != nil {
			n = (len(document.Text) + 3) / 4
		}
		tokens += query + n
	}
	searches := int(math.Ceil(float64(len(r.Documents)) / rerankDocumentsPerSearch))
	resp.RerankResponse.Usage = &schemas.BifrostLLMUsage{PromptTokens: tokens, TotalTokens: tokens, SearchUnits: schemas.Ptr(searches)}
	return tokenizer
}
