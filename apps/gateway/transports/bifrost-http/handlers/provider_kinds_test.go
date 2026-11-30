package handlers

import (
	"encoding/json"
	"reflect"
	"slices"
	"strings"
	"testing"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore"
	transports "github.com/maximhq/bifrost/transports/v2"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/valyala/fasthttp"
)

func kindOf(t *testing.T, name schemas.ModelProvider) providerKind {
	t.Helper()
	kinds, err := providerKinds()
	require.NoError(t, err)
	for _, kind := range kinds.Providers {
		if kind.Name == string(name) {
			return kind
		}
	}
	t.Fatalf("no kind for %s", name)
	return providerKind{}
}

func blockOf(t *testing.T, kind providerKind, block string) map[string]any {
	t.Helper()
	properties, _ := kind.KeySchema["properties"].(map[string]any)
	schema, _ := properties[block].(map[string]any)
	require.NotNil(t, schema, "%s has no %s block", kind.Name, block)
	return schema
}

func TestProviderKinds_ListProviderKinds(t *testing.T) {
	t.Parallel()

	ctx := &fasthttp.RequestCtx{}
	(&ProviderHandler{}).listProviderKinds(ctx)

	require.Equal(t, fasthttp.StatusOK, ctx.Response.StatusCode())
	var answer struct {
		Providers []struct {
			Name         string         `json:"name"`
			KeySchema    map[string]any `json:"key_schema"`
			SecretFields []string       `json:"secret_fields"`
		} `json:"providers"`
		CustomRequestTypes  []string `json:"custom_request_types"`
		MaxCustomNameLength int      `json:"max_custom_name_length"`
		ModelModes          []string `json:"model_modes"`
	}
	require.NoError(t, json.Unmarshal(ctx.Response.Body(), &answer))
	assert.Len(t, answer.Providers, len(schemas.StandardProviders))
	assert.Contains(t, answer.CustomRequestTypes, "chat_completion")
	assert.Contains(t, answer.CustomRequestTypes, "embedding")
	assert.Equal(t, 50, answer.MaxCustomNameLength)
	assert.Contains(t, answer.ModelModes, "chat")
	assert.Contains(t, answer.ModelModes, "embedding")
}

func TestProviderKinds_EveryStandardProviderHasAKind(t *testing.T) {
	t.Parallel()

	kinds, err := providerKinds()
	require.NoError(t, err)

	names := make([]string, 0, len(kinds.Providers))
	for _, kind := range kinds.Providers {
		names = append(names, kind.Name)
		assert.Equal(t, "object", kind.KeySchema["type"], kind.Name)
		assert.Contains(t, kind.SecretFields, "value", "%s: a key's value is always secret", kind.Name)
		assert.Equal(t, bifrost.IsSupportedBaseProvider(schemas.ModelProvider(kind.Name)), kind.IsCustomBase, kind.Name)
		assert.Equal(t, bifrost.CanProviderKeyValueBeEmpty(schemas.ModelProvider(kind.Name)), kind.IsKeyValueOptional, kind.Name)
	}
	expected := make([]string, 0, len(schemas.StandardProviders))
	for _, provider := range schemas.StandardProviders {
		expected = append(expected, string(provider))
	}
	assert.Equal(t, expected, names)
}

func TestProviderKinds_KeySchema(t *testing.T) {
	t.Parallel()

	t.Run("a provider with a plain key has no blocks", func(t *testing.T) {
		t.Parallel()
		kind := kindOf(t, schemas.Groq)
		assert.Empty(t, kind.KeySchema["properties"])
		assert.Equal(t, []string{"value"}, kind.SecretFields)
		assert.False(t, kind.IsKeyValueOptional)
	})

	t.Run("azure requires its block and its endpoint", func(t *testing.T) {
		t.Parallel()
		kind := kindOf(t, schemas.Azure)
		assert.Equal(t, []any{"azure_key_config"}, kind.KeySchema["required"])
		block := blockOf(t, kind, "azure_key_config")
		assert.Equal(t, []any{"endpoint"}, block["required"])
		assert.Equal(t, "endpoint", block[keySchemaOrderKeyword].([]string)[0], "fields keep the order of the schema file")
		assert.True(t, kind.IsKeyValueOptional)
	})

	t.Run("nested blocks, lists and choices are kept", func(t *testing.T) {
		t.Parallel()
		bedrock := blockOf(t, kindOf(t, schemas.Bedrock), "bedrock_key_config")
		endpoints, _ := bedrock["properties"].(map[string]any)["endpoints"].(map[string]any)
		assert.Equal(t, "object", endpoints["type"])
		assert.Contains(t, endpoints["properties"], "runtime")

		databricks := blockOf(t, kindOf(t, schemas.Databricks), "databricks_key_config")
		format, _ := databricks["properties"].(map[string]any)["api_format"].(map[string]any)
		assert.Equal(t, []any{"auto", "model_serving", "ai_gateway"}, format["enum"])
	})

	t.Run("cross-field rules are left to the key handlers", func(t *testing.T) {
		t.Parallel()
		vertex := blockOf(t, kindOf(t, schemas.Vertex), "vertex_key_config")
		assert.NotContains(t, vertex, "if")
		assert.NotContains(t, vertex, "then")
	})

	t.Run("the oauth and workload identity blocks only where the gateway honours them", func(t *testing.T) {
		t.Parallel()
		kinds, err := providerKinds()
		require.NoError(t, err)
		for _, kind := range kinds.Providers {
			provider := schemas.ModelProvider(kind.Name)
			properties, _ := kind.KeySchema["properties"].(map[string]any)
			_, hasOAuth := properties["oauth_key_config"]
			_, hasAnthropic := properties["anthropic_key_config"]
			assert.Equal(t, bifrost.ProviderSupportsOAuthKeyConfig(provider), hasOAuth, kind.Name)
			assert.Equal(t, bifrost.ProviderSupportsAnthropicWorkloadIdentity(provider), hasAnthropic, kind.Name)
		}
	})
}

// A form can only draw the keywords it knows. A new keyword in a key
// definition fails here, so someone decides whether it is shape or rule.
func TestProviderKinds_KeySchemaUsesOnlyKnownKeywords(t *testing.T) {
	t.Parallel()

	source, err := newKeySchemaSource(transports.ConfigSchema())
	require.NoError(t, err)
	for _, provider := range schemas.StandardProviders {
		_, err := source.keySchema(provider)
		assert.NoError(t, err, provider)
	}

	_, err = source.resolve(&orderedObject{keys: []string{"type", "patternProperties"}, values: map[string]any{"type": "object", "patternProperties": "x"}}, 0)
	assert.ErrorContains(t, err, `unsupported schema keyword "patternProperties"`)
}

func TestProviderKinds_SecretFieldsAreWhatTheGatewayMasks(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name      string
		provider  schemas.ModelProvider
		secret    []string
		notSecret []string
	}{
		{
			name:      "azure",
			provider:  schemas.Azure,
			secret:    []string{"value", "azure_key_config.client_secret", "azure_key_config.client_id", "azure_key_config.tenant_id"},
			notSecret: []string{"azure_key_config.endpoint", "azure_key_config.scopes"},
		},
		{
			name:      "bedrock",
			provider:  schemas.Bedrock,
			secret:    []string{"bedrock_key_config.access_key", "bedrock_key_config.secret_key", "bedrock_key_config.session_token"},
			notSecret: []string{"bedrock_key_config.region"},
		},
		{
			name:      "vertex",
			provider:  schemas.Vertex,
			secret:    []string{"vertex_key_config.auth_credentials"},
			notSecret: []string{"vertex_key_config.region"},
		},
		{
			name:      "databricks",
			provider:  schemas.Databricks,
			secret:    []string{"databricks_key_config.client_secret"},
			notSecret: []string{"databricks_key_config.workspace_url", "databricks_key_config.api_format"},
		},
		{
			name:     "openai oauth",
			provider: schemas.OpenAI,
			secret:   []string{"oauth_key_config.client_secret", "oauth_key_config.private_key"},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			kind := kindOf(t, tt.provider)
			for _, field := range tt.secret {
				assert.Contains(t, kind.SecretFields, field)
			}
			for _, field := range tt.notSecret {
				assert.NotContains(t, kind.SecretFields, field)
			}
			for _, field := range kind.SecretFields {
				block, _, _ := strings.Cut(field, ".")
				if field != "value" {
					assert.Contains(t, kind.KeySchema["properties"], block, "a secret field belongs to a block of this provider")
				}
			}
		})
	}
}

// keyConfigStructs are the Go types behind the key blocks of the schema.
var keyConfigStructs = map[string]reflect.Type{
	"azure_key_config":          reflect.TypeFor[schemas.AzureKeyConfig](),
	"vertex_key_config":         reflect.TypeFor[schemas.VertexKeyConfig](),
	"bedrock_key_config":        reflect.TypeFor[schemas.BedrockKeyConfig](),
	"bedrock_mantle_key_config": reflect.TypeFor[schemas.BedrockMantleKeyConfig](),
	"sagemaker_key_config":      reflect.TypeFor[schemas.SageMakerKeyConfig](),
	"replicate_key_config":      reflect.TypeFor[schemas.ReplicateKeyConfig](),
	"databricks_key_config":     reflect.TypeFor[schemas.DatabricksKeyConfig](),
	"cloudflare_key_config":     reflect.TypeFor[schemas.CloudflareKeyConfig](),
	"oauth_key_config":          reflect.TypeFor[schemas.OAuthKeyConfig](),
	"anthropic_key_config":      reflect.TypeFor[schemas.AnthropicKeyConfig](),
}

// The schema is what the form is drawn from, the Go structs are what the
// gateway reads: a field in one and not the other is a field staff can fill
// that does nothing, or one they need and cannot reach.
func TestProviderKinds_KeySchemaMatchesTheGoStructs(t *testing.T) {
	t.Parallel()

	kinds, err := providerKinds()
	require.NoError(t, err)
	checked := map[string]struct{}{}
	for _, kind := range kinds.Providers {
		properties, _ := kind.KeySchema["properties"].(map[string]any)
		for block, schema := range properties {
			blockSchema, _ := schema.(map[string]any)
			if blockSchema["type"] != "object" {
				// a switch on the key itself, such as use_anthropic_endpoints
				field, ok := reflect.TypeFor[schemas.Key]().FieldByNameFunc(func(name string) bool {
					structField, _ := reflect.TypeFor[schemas.Key]().FieldByName(name)
					return jsonName(structField) == block
				})
				assert.True(t, ok, "%s: schemas.Key has no field %q (%v)", kind.Name, block, field.Name)
				continue
			}
			structType, ok := keyConfigStructs[block]
			if !assert.True(t, ok, "%s: no Go type known for the block %q; add it to keyConfigStructs", kind.Name, block) {
				continue
			}
			if _, done := checked[block]; done {
				continue
			}
			checked[block] = struct{}{}
			assertSchemaMatchesStruct(t, block, blockSchema, structType, true)
		}
	}
	for block := range keyConfigStructs {
		assert.Contains(t, checked, block, "no provider's key schema carries %s", block)
	}
}

// assertSchemaMatchesStruct checks that every field of the schema is one the Go
// struct reads. With isWhole, the struct must have no field the schema lacks
// either. A nested struct may be shared between providers, each offering only
// the fields that apply to it (BedrockEndpoints), so nested levels are not whole.
func assertSchemaMatchesStruct(t *testing.T, path string, schema map[string]any, structType reflect.Type, isWhole bool) {
	t.Helper()
	for structType.Kind() == reflect.Pointer {
		structType = structType.Elem()
	}
	properties, _ := schema["properties"].(map[string]any)
	inSchema := make([]string, 0, len(properties))
	for name := range properties {
		inSchema = append(inSchema, name)
	}
	slices.Sort(inSchema)
	inStruct := jsonFieldNames(structType)
	slices.Sort(inStruct)
	if isWhole {
		assert.Equal(t, inStruct, inSchema, "%s: the fields of the schema and of %s differ", path, structType.Name())
	} else {
		assert.Subset(t, inStruct, inSchema, "%s: the schema has a field %s does not read", path, structType.Name())
	}

	for i := range structType.NumField() {
		field := structType.Field(i)
		fieldType := field.Type
		for fieldType.Kind() == reflect.Pointer {
			fieldType = fieldType.Elem()
		}
		nested, _ := properties[jsonName(field)].(map[string]any)
		_, hasProperties := nested["properties"]
		if fieldType.Kind() == reflect.Struct && fieldType != secretVarType && hasProperties {
			assertSchemaMatchesStruct(t, path+"."+jsonName(field), nested, fieldType, false)
		}
	}
}

func TestProviderKinds_MaskedKeyFieldsReadsTheWholeKey(t *testing.T) {
	t.Parallel()

	fields := maskedKeyFields()
	t.Logf("masked key fields: %s", strings.Join(fields, ", "))
	assert.Contains(t, fields, "value")
	assert.NotContains(t, fields, "name", "a key's name is shown")
	assert.NotContains(t, fields, "id")
	assert.True(t, slices.IsSorted(fields))
}

// plainKeyJSON is a key as a control plane sends it back: every text field a
// plain string, where the gateway's own answer writes {"value": ..., "type": ...}.
func plainKeyJSON(t *testing.T, key schemas.Key) []byte {
	t.Helper()
	raw, err := json.Marshal(key)
	require.NoError(t, err)
	var tree any
	require.NoError(t, json.Unmarshal(raw, &tree))

	var plain func(node any) any
	plain = func(node any) any {
		switch value := node.(type) {
		case []any:
			for i := range value {
				value[i] = plain(value[i])
			}
			return value
		case map[string]any:
			text, isText := value["value"].(string)
			isSecretVar := isText
			for field := range value {
				if field != "value" && field != "type" && field != "ref" {
					isSecretVar = false
				}
			}
			if isSecretVar {
				return text
			}
			for field := range value {
				value[field] = plain(value[field])
			}
			return value
		default:
			return node
		}
	}
	body, err := json.Marshal(plain(tree))
	require.NoError(t, err)
	return body
}

// An edit form shows a stored secret as its mask and sends the mask back when
// staff did not touch it. For every field the gateway masks, the update must
// then keep the stored secret: a field that did not would have its mask saved
// as the credential, and the key would stop working without a word.
func TestProviderKinds_AMaskSentBackKeepsEveryStoredSecret(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name   string
		marker string
	}{
		{name: "a long secret, masked in the middle", marker: keyProbeMarker},
		{name: "a short secret, masked whole", marker: "short12"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()

			stored := schemas.Key{}
			fillKeyProbeWith(reflect.ValueOf(&stored).Elem(), tt.marker, 0)
			shown := (&configstore.ProviderConfig{Keys: []schemas.Key{stored}}).Redacted().Keys[0]

			masked := []string{}
			collectMaskedFields(reflect.ValueOf(stored), reflect.ValueOf(shown), "", &masked)
			require.Contains(t, masked, "value", "the probe must come back masked for the test to mean anything")

			sentBack, err := decodeKeyUpdate(plainKeyJSON(t, shown), stored)
			require.NoError(t, err)
			// what came back is the masks, so the comparison below can see a lost secret
			unmerged := []string{}
			collectMaskedFields(reflect.ValueOf(stored), reflect.ValueOf(sentBack), "", &unmerged)
			require.ElementsMatch(t, masked, unmerged)

			merged, err := (&ProviderHandler{}).mergeUpdatedKey(stored, sentBack)
			require.NoError(t, err)

			lost := []string{}
			collectMaskedFields(reflect.ValueOf(stored), reflect.ValueOf(merged), "", &lost)
			assert.Empty(t, lost, "these fields did not keep their stored value when their mask was sent back")
		})
	}
}

// A name that is not a built-in provider must come with what it is built on:
// the name of a provider this gateway no longer has is no exception.
func TestAddProvider_RefusesAnUnknownNameWithoutCustomConfig(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"ollama", "vllm", "sgl", "no-such-provider"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := &ProviderHandler{
				inMemoryStore: &lib.Config{Providers: map[schemas.ModelProvider]configstore.ProviderConfig{}},
				modelsManager: &mockModelsManager{},
			}
			ctx := &fasthttp.RequestCtx{}
			ctx.Request.Header.SetMethod(fasthttp.MethodPost)
			ctx.Request.SetBody([]byte(`{"provider":"` + name + `"}`))

			h.addProvider(ctx)

			assert.Equal(t, fasthttp.StatusBadRequest, ctx.Response.StatusCode())
			assert.Contains(t, string(ctx.Response.Body()), "Unknown provider")
			assert.Empty(t, h.inMemoryStore.Providers)
		})
	}
}
