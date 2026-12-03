package credits

import (
	"regexp"
	"strings"
)

// The most one image inside a request can be billed, by model: the hold counts every image part at
// it, whatever the image's size, since an image given by URL shows none. A model whose provider
// documents no most has none here, and a request sending it an image is refused (measureInput).
// The model's name decides, not the provider's: a provider of our own on OpenAI's API serving
// gpt-4o is billed OpenAI's way.

// imageDetail is the most tokens of one image at each `detail` the request can ask for.
type imageDetail struct{ low, high, auto, original int }

// openAIImageTokens, from developers.openai.com/api/docs/guides/images-vision ("Model sizing
// behavior" and "Calculating costs", read 2026-12-03). Only the models that page sizes are here:
// it says other models and specialized variants can use different limits.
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

const (
	// claudeImageTokens: Anthropic downscales an image to its model's most visual tokens, 4,784 on
	// Claude 4.7 and later and 1,568 on all other models (platform.claude.com/docs/en/build-with-claude/vision,
	// "Resolution and token cost", read 2026-12-03). The larger is held for every Claude model.
	claudeImageTokens = 4784
	// geminiImageTokens: the most tokens of one image on Gemini 3 and Gemini 4 models, at the
	// highest media resolution a request can ask for, ultra_high (ai.google.dev/gemini-api/docs/media-resolution,
	// "Token counts", read 2026-12-03; the default is 1,120). Earlier Gemini models bill 258 tokens
	// for each 768 px tile with no most (ai.google.dev/gemini-api/docs/image-understanding), so
	// they have none here.
	geminiImageTokens = 2240
)

// snapshotDate is the date a provider ends a dated snapshot's name with (gpt-4o-2024-08-06).
var snapshotDate = regexp.MustCompile(`-\d{4}-\d{2}-\d{2}$`)

// imageTokens is the most one image costs on a model at the detail the request asks for ("" when
// it asks for none: the provider's default, auto); false when no most is documented.
func imageTokens(model, detail string) (int, bool) {
	switch {
	case strings.HasPrefix(model, "claude-"):
		return claudeImageTokens, true
	case strings.HasPrefix(model, "gemini-3") || strings.HasPrefix(model, "gemini-4"):
		return geminiImageTokens, true
	}
	most, ok := openAIImageTokens[snapshotDate.ReplaceAllString(model, "")]
	if !ok {
		return 0, false
	}
	switch detail {
	case "low":
		return most.low, true
	case "high":
		return most.high, true
	case "", "auto":
		return most.auto, true
	case "original":
		return most.original, true
	}
	return max(most.low, most.high, most.auto, most.original), true
}
