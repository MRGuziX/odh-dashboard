package repositories

import (
	"github.com/opendatahub-io/autorag-library/bff/internal/models"
	"testing"
)

func TestPromotedPassageSelection(t *testing.T) {
	hits := []models.SourceChunk{{FileID: "1", Text: "one two"}, {FileID: "2", Text: "three four"}, {FileID: "3", Text: "five"}}
	selected := applyPassageSelection("select-evidence", hits, `[{"passage":2,"quote":"four"},{"passage":1,"quote":"invented"}]`, 2)
	if len(selected) != 1 || selected[0].FileID != "2" || selected[0].Text != "four" {
		t.Fatal(selected)
	}
	ranked := applyPassageSelection("rerank-shortlist", hits, `[{"passage":3},{"passage":3}]`, 2)
	if len(ranked) != 2 || ranked[0] != hits[2] || ranked[1] != hits[0] {
		t.Fatal(ranked)
	}
	fallback := applyPassageSelection("select-evidence", hits, "bad", 2)
	if len(fallback) != 2 || fallback[0] != hits[0] {
		t.Fatal(fallback)
	}
}
