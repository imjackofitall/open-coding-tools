package main

// The request of jstack plans cutover: one step, copy, fence or live, and the old source's revision it is pinned to.
type cutoverRequest struct {
	Step           string `json:"step"`
	SourceRevision string `json:"source_revision"`
}
