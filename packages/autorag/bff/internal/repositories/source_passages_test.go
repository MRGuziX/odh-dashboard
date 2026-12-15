package repositories

import (
	"strings"
	"testing"

	"github.com/opendatahub-io/autorag-library/bff/internal/integrations/vectordb"
	"github.com/stretchr/testify/require"
)

func TestSourcePassageCompletion(t *testing.T) {
	const artifact = `{"collection":"summit","documents":{"guide":{"Install:":["Setup","Run setup first."]}}}`
	index, err := readSourcePassages(strings.NewReader(artifact), "summit")
	require.NoError(t, err)
	hits := []vectordb.SearchResult{
		{ID: "background", DocumentID: "other", Text: strings.Repeat("other words ", 6)},
		{ID: "answer", DocumentID: "guide", Text: "Intro\n\nInstall:"},
	}
	got := index.complete("How do I install?", hits)
	require.Len(t, got, 2)
	require.Equal(t, "answer", got[0].ID)
	require.Equal(t, "Setup\n\nInstall:\n\nRun setup first.", got[0].Text)
	require.LessOrEqual(t, len(got[0].Text)+len(got[1].Text), len(hits[0].Text)+len(hits[1].Text))
	hits[1].DocumentID = "other"
	require.Equal(t, hits, index.complete("Install?", hits))
	_, err = readSourcePassages(strings.NewReader(artifact), "different")
	require.Error(t, err)
}

func TestSourcePassageKeyIsRunScoped(t *testing.T) {
	const runID = "e117fe4e-8efe-47ee-925d-c54a309ec8ba"
	const key = "pipelines/" + runID + "/analyze-experiment/00f7b116-3f48-49b9-8366-43bcd2cc781a/component_status/source_passages.json"
	require.True(t, validSourcePassagesKey(key, runID))
	require.False(t, validSourcePassagesKey(key, "different"))
	require.False(t, validSourcePassagesKey("../"+key, runID))
}
