package datasheet

// CanonicalProvider returns the provider name the datasheet files name under.
// It differs from name when the datasheet folds name onto another provider:
// "my-cohere-proxy" is filed under "cohere". Lemru addition (ADR 0021): a
// custom provider must not take such a name, or its models and prices land in
// the other provider's rows.
func CanonicalProvider(name string) string {
	return normalizeProvider(name)
}
