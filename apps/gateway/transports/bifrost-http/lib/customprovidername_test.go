package lib

import (
	"strings"
	"testing"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/stretchr/testify/assert"
)

func TestValidateNewCustomProviderName(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name        string
		provider    string
		expectedErr string
	}{
		{name: "a plain name", provider: "humain"},
		{name: "a name with a dash and digits", provider: "acme-2"},
		{name: "fifty characters", provider: strings.Repeat("a", 50)},
		{name: "longer than the pricing table holds", provider: strings.Repeat("a", 51), expectedErr: "at most 50 characters"},
		{name: "contains cohere", provider: "zz-cohere-x", expectedErr: `filed under "cohere"`},
		{name: "contains bedrock", provider: "my-bedrock", expectedErr: `filed under "bedrock"`},
		{name: "contains together", provider: "together-proxy", expectedErr: `filed under "together_ai"`},
		{name: "contains vertex_ai", provider: "vertex_ai_eu", expectedErr: `filed under "vertex"`},
		{name: "a removed provider", provider: "ollama", expectedErr: "no longer has"},
		{name: "another removed provider", provider: "vllm", expectedErr: "no longer has"},
		{name: "a removed gateway", provider: "openrouter", expectedErr: "no longer has"},
		{name: "a removed cloud runtime", provider: "sagemaker", expectedErr: "no longer has"},
		{name: "a name that only contains one", provider: "ollama-riyadh"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			err := ValidateNewCustomProviderName(schemas.ModelProvider(tt.provider))
			if tt.expectedErr == "" {
				assert.NoError(t, err)
				return
			}
			assert.ErrorContains(t, err, tt.expectedErr)
		})
	}
}
