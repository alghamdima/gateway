package handlers

// Lemru addition (ADR 0021): GET /api/provider-kinds says what each provider
// this build supports needs from a key, so a control plane can draw the right
// form without keeping its own list of providers and their fields.
//
// Three sources, none of them written here:
//   - which providers exist and which rules apply to them: core's own lists
//     and predicates;
//   - what a key carries: config.schema.json, embedded;
//   - which fields are secret: the masking that serves GET /api/providers/{provider}/keys.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"reflect"
	"slices"
	"strings"
	"sync"

	bifrost "github.com/maximhq/bifrost/core"
	"github.com/maximhq/bifrost/core/schemas"
	"github.com/maximhq/bifrost/framework/configstore"
	"github.com/maximhq/bifrost/framework/modelcatalog/datasheet"
	transports "github.com/maximhq/bifrost/transports/v2"
	"github.com/maximhq/bifrost/transports/v2/bifrost-http/lib"
	"github.com/valyala/fasthttp"
)

// keySchemaOrderKeyword carries the order of an object's properties as the
// schema file wrote them, which a JSON object does not keep.
const keySchemaOrderKeyword = "x-order"

// keySchemaShapeKeywords are the schema keywords a key form is drawn from.
var keySchemaShapeKeywords = map[string]struct{}{
	"type": {}, "description": {}, "properties": {}, "required": {}, "enum": {}, "items": {},
	"default": {}, "minLength": {}, "minimum": {}, "maximum": {}, "pattern": {}, "additionalProperties": {},
}

// keySchemaRuleKeywords are the keywords that state a rule across fields. They
// are left out of the answer: the key handlers enforce the same rules and name
// the field in their error, so a form has nothing to draw from them.
var keySchemaRuleKeywords = map[string]struct{}{
	"allOf": {}, "anyOf": {}, "oneOf": {}, "if": {}, "then": {}, "else": {}, "not": {}, "const": {},
	"dependentRequired": {},
}

// providerKind is what one provider needs from a key.
type providerKind struct {
	Name string `json:"name"`
	// IsCustomBase reports whether a custom provider may be built on this one.
	IsCustomBase bool `json:"is_custom_base"`
	// IsKeyValueOptional reports whether a key may have no value, because the
	// provider's credentials are in its key blocks.
	IsKeyValueOptional bool `json:"is_key_value_optional"`
	// KeySchema is an object schema of the key blocks this provider accepts
	// beside the fields every key has (name, value, models, weight).
	KeySchema map[string]any `json:"key_schema"`
	// SecretFields are the dotted paths of the key fields the gateway never
	// shows again once saved, "value" among them.
	SecretFields []string `json:"secret_fields"`
}

// providerKindsResponse is the answer of GET /api/provider-kinds.
type providerKindsResponse struct {
	Providers []providerKind `json:"providers"`
	// CustomRequestTypes are the request types a custom provider may allow.
	CustomRequestTypes []string `json:"custom_request_types"`
	// MaxCustomNameLength is the longest name a custom provider may take.
	MaxCustomNameLength int `json:"max_custom_name_length"`
	// ModelModes are the modes a model is priced under: what a custom
	// datasheet row (PUT /api/models/datasheet/overrides) may state as its mode.
	ModelModes []string `json:"model_modes"`
}

// providerKinds is built once: every source is fixed at build time.
var providerKinds = sync.OnceValues(func() (*providerKindsResponse, error) {
	return buildProviderKinds(transports.ConfigSchema())
})

// listProviderKinds handles GET /api/provider-kinds.
func (h *ProviderHandler) listProviderKinds(ctx *fasthttp.RequestCtx) {
	kinds, err := providerKinds()
	if err != nil {
		SendError(ctx, fasthttp.StatusInternalServerError, fmt.Sprintf("Failed to read the provider kinds: %v", err))
		return
	}
	SendJSON(ctx, kinds)
}

func buildProviderKinds(rawSchema string) (*providerKindsResponse, error) {
	source, err := newKeySchemaSource(rawSchema)
	if err != nil {
		return nil, err
	}
	masked := maskedKeyFields()
	kinds := make([]providerKind, 0, len(schemas.StandardProviders))
	for _, provider := range schemas.StandardProviders {
		keySchema, err := source.keySchema(provider)
		if err != nil {
			return nil, fmt.Errorf("key schema of %s: %w", provider, err)
		}
		kinds = append(kinds, providerKind{
			Name:               string(provider),
			IsCustomBase:       bifrost.IsSupportedBaseProvider(provider),
			IsKeyValueOptional: bifrost.CanProviderKeyValueBeEmpty(provider),
			KeySchema:          keySchema,
			SecretFields:       secretFieldsOf(keySchema, masked),
		})
	}
	return &providerKindsResponse{
		Providers:           kinds,
		CustomRequestTypes:  jsonFieldNames(reflect.TypeFor[schemas.AllowedRequests]()),
		MaxCustomNameLength: lib.MaxCustomProviderNameLength,
		ModelModes:          datasheet.PricingLookupModes(),
	}, nil
}

// secretFieldsOf keeps the masked paths that belong to the blocks of one key
// schema; the key's own value is secret for every provider.
func secretFieldsOf(keySchema map[string]any, masked []string) []string {
	blocks, _ := keySchema["properties"].(map[string]any)
	fields := []string{}
	for _, path := range masked {
		block, _, _ := strings.Cut(path, ".")
		if _, ok := blocks[block]; ok || path == "value" {
			fields = append(fields, path)
		}
	}
	return fields
}

// jsonFieldNames returns the JSON names of a struct's fields, in order.
func jsonFieldNames(t reflect.Type) []string {
	names := make([]string, 0, t.NumField())
	for i := range t.NumField() {
		if name := jsonName(t.Field(i)); name != "" {
			names = append(names, name)
		}
	}
	return names
}

// jsonName returns the JSON name of a struct field, or "" when it has none.
func jsonName(field reflect.StructField) string {
	if !field.IsExported() {
		return ""
	}
	name, _, _ := strings.Cut(field.Tag.Get("json"), ",")
	if name == "-" {
		return ""
	}
	return name
}

// ---- the key schema ---------------------------------------------------------

// orderedObject is a JSON object that remembers the order of its keys.
type orderedObject struct {
	keys   []string
	values map[string]any
}

// decodeOrdered reads one JSON value, keeping objects as *orderedObject.
func decodeOrdered(decoder *json.Decoder) (any, error) {
	token, err := decoder.Token()
	if err != nil {
		return nil, err
	}
	delim, isDelim := token.(json.Delim)
	if !isDelim {
		return token, nil
	}
	switch delim {
	case '{':
		object := &orderedObject{values: map[string]any{}}
		for decoder.More() {
			keyToken, err := decoder.Token()
			if err != nil {
				return nil, err
			}
			key, _ := keyToken.(string)
			value, err := decodeOrdered(decoder)
			if err != nil {
				return nil, err
			}
			object.keys = append(object.keys, key)
			object.values[key] = value
		}
		_, err := decoder.Token()
		return object, err
	case '[':
		list := []any{}
		for decoder.More() {
			value, err := decodeOrdered(decoder)
			if err != nil {
				return nil, err
			}
			list = append(list, value)
		}
		_, err := decoder.Token()
		return list, err
	default:
		return nil, fmt.Errorf("unexpected %q", delim)
	}
}

// keySchemaSource reads the key definitions out of config.schema.json.
type keySchemaSource struct {
	defs      *orderedObject
	providers *orderedObject
}

func newKeySchemaSource(rawSchema string) (*keySchemaSource, error) {
	decoder := json.NewDecoder(bytes.NewReader([]byte(rawSchema)))
	decoder.UseNumber()
	root, err := decodeOrdered(decoder)
	if err != nil {
		return nil, fmt.Errorf("reading config.schema.json: %w", err)
	}
	rootObject, _ := root.(*orderedObject)
	defs := childObject(rootObject, "$defs")
	providers := childObject(childObject(childObject(rootObject, "properties"), "providers"), "properties")
	if defs == nil || providers == nil {
		return nil, fmt.Errorf("config.schema.json has no $defs or no properties.providers.properties")
	}
	return &keySchemaSource{defs: defs, providers: providers}, nil
}

func childObject(object *orderedObject, key string) *orderedObject {
	if object == nil {
		return nil
	}
	child, _ := object.values[key].(*orderedObject)
	return child
}

// definition follows a "#/$defs/name" reference.
func (s *keySchemaSource) definition(ref any) (*orderedObject, error) {
	name, ok := strings.CutPrefix(fmt.Sprint(ref), "#/$defs/")
	if !ok {
		return nil, fmt.Errorf("unsupported reference %v", ref)
	}
	definition := childObject(s.defs, name)
	if definition == nil {
		return nil, fmt.Errorf("no definition %q", name)
	}
	return definition, nil
}

// keyDefinitionParts returns the parts a provider's key is made of: the part
// every key shares (base_key) and, for some providers, a part of its own.
func (s *keySchemaSource) keyDefinitionParts(provider schemas.ModelProvider) (shared *orderedObject, own *orderedObject, err error) {
	shared, err = s.definition("#/$defs/base_key")
	if err != nil {
		return nil, nil, err
	}
	entry := childObject(s.providers, string(provider))
	if entry == nil {
		return nil, nil, fmt.Errorf("config.schema.json does not list the provider")
	}
	providerDefinition, err := s.definition(entry.values["$ref"])
	if err != nil {
		return nil, nil, err
	}
	items := childObject(childObject(childObject(providerDefinition, "properties"), "keys"), "items")
	if items == nil {
		return nil, nil, fmt.Errorf("the provider's definition has no keys.items")
	}
	keyDefinition, err := s.definition(items.values["$ref"])
	if err != nil {
		return nil, nil, err
	}
	if keyDefinition == shared {
		return shared, nil, nil
	}
	// a provider's own key is written as allOf [base_key, its own part]
	parts, _ := keyDefinition.values["allOf"].([]any)
	if len(parts) != 2 {
		return nil, nil, fmt.Errorf("a key definition must be allOf [base_key, its own part]")
	}
	own, _ = parts[1].(*orderedObject)
	if own == nil {
		return nil, nil, fmt.Errorf("a key definition's own part must be an object")
	}
	return shared, own, nil
}

// keySchema returns the object schema of the key blocks a provider accepts.
func (s *keySchemaSource) keySchema(provider schemas.ModelProvider) (map[string]any, error) {
	shared, own, err := s.keyDefinitionParts(provider)
	if err != nil {
		return nil, err
	}
	blocks := &orderedObject{values: map[string]any{}}
	required := []any{}
	if own != nil {
		if properties := childObject(own, "properties"); properties != nil {
			blocks = properties
		}
		required, _ = own.values["required"].([]any)
	}
	// the two blocks every key definition carries, on the providers that honour them
	sharedBlocks := childObject(shared, "properties")
	accepted := &orderedObject{values: map[string]any{}}
	for _, key := range blocks.keys {
		accepted.keys = append(accepted.keys, key)
		accepted.values[key] = blocks.values[key]
	}
	if bifrost.ProviderSupportsOAuthKeyConfig(provider) {
		accepted.keys = append(accepted.keys, "oauth_key_config")
		accepted.values["oauth_key_config"] = sharedBlocks.values["oauth_key_config"]
	}
	if bifrost.ProviderSupportsAnthropicWorkloadIdentity(provider) {
		accepted.keys = append(accepted.keys, "anthropic_key_config")
		accepted.values["anthropic_key_config"] = sharedBlocks.values["anthropic_key_config"]
	}
	schema := &orderedObject{
		keys:   []string{"type", "properties", "required"},
		values: map[string]any{"type": "object", "properties": accepted, "required": required},
	}
	resolved, err := s.resolve(schema, 0)
	if err != nil {
		return nil, err
	}
	return resolved.(map[string]any), nil
}

// maxKeySchemaDepth stops a definition that refers to itself.
const maxKeySchemaDepth = 16

// resolve turns a schema node into plain JSON: references are replaced by what
// they point to, the rule keywords are left out, and every object schema says
// the order of its properties.
func (s *keySchemaSource) resolve(node any, depth int) (any, error) {
	if depth > maxKeySchemaDepth {
		return nil, fmt.Errorf("the schema is nested deeper than %d levels", maxKeySchemaDepth)
	}
	switch value := node.(type) {
	case []any:
		list := make([]any, 0, len(value))
		for _, item := range value {
			resolved, err := s.resolve(item, depth+1)
			if err != nil {
				return nil, err
			}
			list = append(list, resolved)
		}
		return list, nil
	case *orderedObject:
		if ref, ok := value.values["$ref"]; ok {
			definition, err := s.definition(ref)
			if err != nil {
				return nil, err
			}
			return s.resolve(definition, depth+1)
		}
		schema := make(map[string]any, len(value.keys))
		for _, keyword := range value.keys {
			if _, isRule := keySchemaRuleKeywords[keyword]; isRule {
				continue
			}
			if _, isShape := keySchemaShapeKeywords[keyword]; !isShape {
				return nil, fmt.Errorf("unsupported schema keyword %q", keyword)
			}
			if keyword == "properties" {
				properties, order, err := s.resolveProperties(value.values[keyword], depth)
				if err != nil {
					return nil, err
				}
				schema["properties"] = properties
				schema[keySchemaOrderKeyword] = order
				continue
			}
			resolved, err := s.resolve(value.values[keyword], depth+1)
			if err != nil {
				return nil, err
			}
			schema[keyword] = resolved
		}
		return schema, nil
	default:
		return node, nil
	}
}

// resolveProperties resolves each property of an object schema. Property names
// are data, not keywords, so they are not checked against the keyword lists.
func (s *keySchemaSource) resolveProperties(node any, depth int) (map[string]any, []string, error) {
	properties, _ := node.(*orderedObject)
	if properties == nil {
		return nil, nil, fmt.Errorf("properties must be an object")
	}
	resolved := make(map[string]any, len(properties.keys))
	for _, name := range properties.keys {
		property, err := s.resolve(properties.values[name], depth+1)
		if err != nil {
			return nil, nil, fmt.Errorf("%s: %w", name, err)
		}
		resolved[name] = property
	}
	return resolved, slices.Clone(properties.keys), nil
}

// ---- the secret fields ------------------------------------------------------

// keyProbeMarker fills every text field of the probe key. It is long enough
// for the masking to shorten it, and no secret reference.
const keyProbeMarker = "provider-kinds-probe-marker"

// maxKeyProbeDepth stops a key type that contains itself.
const maxKeyProbeDepth = 12

var secretVarType = reflect.TypeFor[schemas.SecretVar]()

// maskedKeyFields returns the dotted JSON paths of the key fields that the
// gateway masks, or leaves out, when it answers with a key. It fills a key with
// a marker in every text field, runs the masking the key routes use, and
// reports the fields that did not come back as they went in.
var maskedKeyFields = sync.OnceValue(func() []string {
	probe := schemas.Key{}
	fillKeyProbeWith(reflect.ValueOf(&probe).Elem(), keyProbeMarker, 0)
	masked := (&configstore.ProviderConfig{Keys: []schemas.Key{probe}}).Redacted().Keys[0]

	fields := []string{}
	collectMaskedFields(reflect.ValueOf(probe), reflect.ValueOf(masked), "", &fields)
	slices.Sort(fields)
	return slices.Compact(fields)
})

// fillKeyProbeWith sets every text field reachable from v to the marker,
// creating the optional blocks on the way.
func fillKeyProbeWith(v reflect.Value, marker string, depth int) {
	if depth > maxKeyProbeDepth || !v.CanSet() {
		return
	}
	switch v.Kind() {
	case reflect.Pointer:
		if v.IsNil() {
			v.Set(reflect.New(v.Type().Elem()))
		}
		fillKeyProbeWith(v.Elem(), marker, depth+1)
	case reflect.Struct:
		if v.Type() == secretVarType {
			v.Set(reflect.ValueOf(*schemas.NewSecretVar(marker)))
			return
		}
		for i := range v.NumField() {
			fillKeyProbeWith(v.Field(i), marker, depth+1)
		}
	case reflect.String:
		v.SetString(marker)
	case reflect.Map:
		if v.Type().Key().Kind() != reflect.String {
			return
		}
		entry := reflect.New(v.Type().Elem()).Elem()
		fillKeyProbeWith(entry, marker, depth+1)
		filled := reflect.MakeMap(v.Type())
		filled.SetMapIndex(reflect.ValueOf("probe").Convert(v.Type().Key()), entry)
		v.Set(filled)
	case reflect.Slice:
		element := reflect.New(v.Type().Elem()).Elem()
		fillKeyProbeWith(element, marker, depth+1)
		v.Set(reflect.Append(reflect.MakeSlice(v.Type(), 0, 1), element))
	}
}

// collectMaskedFields walks the probe and its masked copy together and records
// the path of every text field whose text changed or is gone.
func collectMaskedFields(sent reflect.Value, masked reflect.Value, path string, fields *[]string) {
	switch sent.Kind() {
	case reflect.Pointer:
		if sent.IsNil() {
			return
		}
		if masked.IsNil() {
			*fields = append(*fields, path)
			return
		}
		collectMaskedFields(sent.Elem(), masked.Elem(), path, fields)
	case reflect.Struct:
		if sent.Type() == secretVarType {
			// compare the value the gateway would answer with, not the reference bookkeeping
			if sent.FieldByName("Val").String() != masked.FieldByName("Val").String() {
				*fields = append(*fields, path)
			}
			return
		}
		for i := range sent.NumField() {
			name := jsonName(sent.Type().Field(i))
			if name == "" {
				continue
			}
			collectMaskedFields(sent.Field(i), masked.Field(i), joinFieldPath(path, name), fields)
		}
	case reflect.String:
		if sent.String() != masked.String() {
			*fields = append(*fields, path)
		}
	case reflect.Map:
		for _, key := range sent.MapKeys() {
			entry := masked.MapIndex(key)
			if !entry.IsValid() {
				*fields = append(*fields, joinFieldPath(path, "*"))
				continue
			}
			collectMaskedFields(sent.MapIndex(key), entry, joinFieldPath(path, "*"), fields)
		}
	case reflect.Slice:
		if masked.Len() < sent.Len() {
			*fields = append(*fields, path)
			return
		}
		for i := range sent.Len() {
			collectMaskedFields(sent.Index(i), masked.Index(i), path, fields)
		}
	}
}

func joinFieldPath(path string, name string) string {
	if path == "" {
		return name
	}
	return path + "." + name
}
