package credits

import (
	"regexp"
	"strings"

	"github.com/maximhq/bifrost/core/schemas"
)

// What one image inside a request is held for, by model: the hold counts every image part at it,
// whatever the image's size, since an image given by URL shows none. It is the most the model's
// provider documents for one image; where the provider documents none for the model, its family's
// largest documented figure; for any other model, a fixed count. An image is never refused for
// lack of a figure (owner, 2026-12-03, as OpenRouter: the hold is an estimate, the charge is the
// actual cost, and a charge above its hold is reported to staff). The model's name decides, not
// the provider's: a provider of our own on OpenAI's API serving gpt-4o is billed OpenAI's way.

// imageDetail is the most tokens of one image at each `detail` the request can ask for.
type imageDetail struct{ low, high, auto, original int }

// openAIImageTokens, from developers.openai.com/api/docs/guides/images-vision ("Model sizing
// behavior" and "Calculating costs", read 2026-12-03). Only the models that page sizes are here:
// it says other models and specialized variants can use different limits, so any other OpenAI
// model takes openAIFamilyImageTokens.
//
// Patch-based models bill ceil(patches x multiplier): `low` fits 512 x 512 px (256 patches of
// 32 px) or the model's patch budget, `high` a budget of 2,500 patches, `original` 10,000, or no
// budget up to the 30,000 patches above which the API rejects the image; `auto` is as the page
// says for each model. One token is added: "rounding in billing can make the final count differ
// from the estimate by one token".
//
// Tile-based models bill base tokens at `low`, and at `high` and `auto` base tokens and tile tokens
// for each 512 px square of an image fitted in 2048 x 2048 with its short side at most 768: 8
// squares at most.
var openAIImageTokens = map[string]imageDetail{
	// multiplier 1.2: 256 patches 308, 2,500 3,000, 6,144 7,373, 10,000 12,000, 30,000 36,000
	"gpt-6-astra":   {low: 309, high: 3001, auto: 36001, original: 36001},
	"gpt-5.6-sol":   {low: 309, high: 3001, auto: 36001, original: 36001},
	"gpt-5.6-terra": {low: 309, high: 3001, auto: 36001, original: 36001},
	"gpt-5.6-luna":  {low: 309, high: 3001, auto: 36001, original: 36001},
	"gpt-5.5":       {low: 309, high: 3001, auto: 12001, original: 12001},
	"gpt-5.4":       {low: 7374, high: 3001, auto: 3001, original: 12001},
	"gpt-5.4-mini":  {low: 7374, high: 3001, auto: 3001, original: 12001},
	"gpt-5.4-nano":  {low: 7374, high: 3001, auto: 3001, original: 12001},
	// one budget of 6,144 patches at every level; `original` is not supported
	"gpt-5.2": {low: 7374, high: 7374, auto: 7374, original: 7374},
	// multiplier 1.62
	"gpt-4.1-mini": {low: 9955, high: 9955, auto: 9955, original: 9955},
	// base and tile tokens: 70 and 140, 85 and 170, 2,833 and 5,667
	"gpt-5.1":     {low: 70, high: 1190, auto: 1190, original: 1190},
	"gpt-4.1":     {low: 85, high: 1445, auto: 1445, original: 1445},
	"gpt-4o":      {low: 85, high: 1445, auto: 1445, original: 1445},
	"gpt-4o-mini": {low: 2833, high: 48169, auto: 48169, original: 48169},
}

// openAIFamilyImageTokens is held for an OpenAI model the page does not size (gpt-6.1 and gpt-6.2,
// the pro and codex variants, gpt-5, the o-series): the largest figures the page documents for
// OpenAI's current, patch-based scheme, those of gpt-6-astra and gpt-5.6. It is the family's
// largest documented figure, not the model's own.
//
// Measured on staging 2026-12-03 with solid-colour PNGs (prompt_tokens, three words of text
// included): gpt-6.2-astra, gpt-6.2-sol and gpt-6-luna 317 at 512 px, 4,925 at 2048 px, 19,670 at
// 4096 px, 3,010 at 4096 px with detail high, 317 with detail low, and 6000 px refused by OpenAI
// for its 30,000-patch limit; gpt-6.1-terra the same but 8,925 at 2048 px. All within this row.
var openAIFamilyImageTokens = openAIImageTokens["gpt-6-astra"]

// openAIFamily names OpenAI's models wherever they are served: gpt-..., chatgpt-..., and o1, o3,
// o4-mini and their like. claudeFamily names Anthropic's, after a vendor prefix or none
// (anthropic.claude-sonnet-5-5).
var (
	openAIFamily = regexp.MustCompile(`^(gpt-|chatgpt-|o\d)`)
	claudeFamily = regexp.MustCompile(`(^|[./])claude-`)
)

const (
	// otherImageTokens is held for a model of any other family, whose provider's figure is not
	// known here: what every image was held for before the documented figures (2026-12-03). It is
	// also what an image counts in the measured input of every model (measureInput), which an
	// answer without usage is charged for and a free request's input is capped by: the rest of a
	// model's figure is held and never charged.
	otherImageTokens = 2000
	// claudeImageTokens: Anthropic downscales an image to its model's most visual tokens, 4,784 on
	// Claude 4.7 and later and 1,568 on all other models (platform.claude.com/docs/en/build-with-claude/vision,
	// "Resolution and token cost", read 2026-12-03). The larger is held for every Claude model.
	// Measured on staging 2026-12-03: claude-sonnet-5-5 376 at 512 px, 4,776 at 2048 px and above.
	claudeImageTokens = 4784
	// geminiImageTokens: the most tokens of one image on Gemini 3 and Gemini 4 models, at the
	// highest media resolution a request can ask for, ultra_high (ai.google.dev/gemini-api/docs/media-resolution,
	// "Token counts", read 2026-12-03; the default is 1,120). Earlier Gemini models bill 258 tokens
	// for each 768 px tile with no most (ai.google.dev/gemini-api/docs/image-understanding), and
	// the -latest aliases name no generation: they take this figure too, the family's largest
	// documented one, not their own. Measured on staging 2026-12-03: gemini-4-neon 1,128 at every
	// size and detail.
	geminiImageTokens = 2240
)

// snapshotDate is the date a provider ends a dated snapshot's name with (gpt-4o-2024-08-06).
var snapshotDate = regexp.MustCompile(`-\d{4}-\d{2}-\d{2}$`)

// imageTokens is what one image is held for on a model at the detail the request asks for ("" when
// it asks for none: the provider's default, auto). The name is read without its case, and a
// fine-tuned model's (ft:gpt-4o-2024-08-06:org::id) as its base model's. A model the pages do not
// size takes its family's figure, by its name or by the provider serving it.
func imageTokens(provider schemas.ModelProvider, model, detail string) int {
	model = strings.ToLower(model)
	if base, tuned := strings.CutPrefix(model, "ft:"); tuned {
		model, _, _ = strings.Cut(base, ":")
	}
	switch {
	case claudeFamily.MatchString(model) || provider == schemas.Anthropic:
		return claudeImageTokens
	case strings.HasPrefix(model, "gemini-") || provider == schemas.Gemini:
		return geminiImageTokens
	}
	most, ok := openAIImageTokens[snapshotDate.ReplaceAllString(model, "")]
	if !ok {
		if !openAIFamily.MatchString(model) && provider != schemas.OpenAI {
			return otherImageTokens
		}
		most = openAIFamilyImageTokens
	}
	switch detail {
	case "low":
		return most.low
	case "high":
		return most.high
	case "", "auto":
		return most.auto
	case "original":
		return most.original
	}
	return max(most.low, most.high, most.auto, most.original)
}
