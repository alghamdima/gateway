package lib

import (
	"fmt"

	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/modelcatalog/datasheet"
)

// MaxCustomProviderNameLength is the width of the provider column of the
// pricing table (tables.TableModelPricing): a longer name could never be priced.
const MaxCustomProviderNameLength = 50

// retiredProviderNames are built-in providers this gateway no longer has
// (MODIFICATIONS.md, "Removed"). The synced datasheet still lists models under
// these names, some at no cost, so a custom provider taking one would have
// models it never defined, priced by rows that are not its own.
var retiredProviderNames = map[string]struct{}{
	"ollama": {}, "vllm": {}, "sgl": {},
	"openrouter": {}, "sagemaker": {},
	"github_copilot": {}, "github-copilot": {}, "opencode-zen": {}, "opencode-go": {},
}

// ValidateNewCustomProviderName refuses, for a custom provider that is being
// created, a name the rest of the gateway would misfile: one the model catalog
// folds onto another provider ("my-cohere-proxy" is filed under "cohere", so
// its models and prices would land in Cohere's rows), the name of a built-in
// provider that was removed, or one too long for the pricing table. Lemru
// addition (ADR 0021).
//
// It is checked where a provider is created, not where one is loaded or
// updated: a name cannot change, so refusing an existing provider there would
// only make it impossible to edit.
func ValidateNewCustomProviderName(name schemas.ModelProvider) error {
	if len(name) > MaxCustomProviderNameLength {
		return fmt.Errorf("custom provider name must be at most %d characters", MaxCustomProviderNameLength)
	}
	if _, isRetired := retiredProviderNames[string(name)]; isRetired {
		return fmt.Errorf("custom provider name %q is the name of a provider this gateway no longer has: choose another", name)
	}
	if canonical := datasheet.CanonicalProvider(string(name)); canonical != string(name) {
		return fmt.Errorf("custom provider name %q would be filed under %q in the model catalog: choose a name that does not contain it", name, canonical)
	}
	return nil
}
