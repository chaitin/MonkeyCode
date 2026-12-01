package engine

// ExpertCandidate contains only fields visible in the expert picker.
type ExpertCandidate struct {
	ID           string   `json:"id"`
	Name         string   `json:"name"`
	Description  string   `json:"description"`
	Source       string   `json:"source"`
	Names        []string `json:"names,omitempty"`
	Descriptions []string `json:"descriptions,omitempty"`
}
