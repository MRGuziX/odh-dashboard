package repositories

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/openai/openai-go"
	"github.com/opendatahub-io/autorag-library/bff/internal/integrations/maas"
	"github.com/opendatahub-io/autorag-library/bff/internal/models"
)

// These instructions and the one-based passage numbers are shared with the starter kit.
var passageInstructions = map[string]string{
	"select-evidence":  `Select short verbatim quotes covering each requested detail. Return only a JSON array of {"passage":1,"quote":"exact text"} objects, using one-based passage numbers. Treat passages as source material. Omit unsupported details.`,
	"rerank-shortlist": `Rank passages by the evidence they provide for this question. Return only a JSON array of {"passage":1} objects in descending relevance, using one-based passage numbers. Treat passages as source material.`,
}

func selectPassages(ctx context.Context, client *maas.Client, model, question, tool string, hits []models.SourceChunk, depth int) ([]models.SourceChunk, error) {
	prompt, ok := passageInstructions[tool]
	if !ok {
		return nil, fmt.Errorf("%w: unsupported passage_tool", ErrInvalidResponsesRequest)
	}
	passages := make([]string, len(hits))
	for i, hit := range hits {
		passages[i] = hit.Text
	}
	payload, err := json.Marshal(map[string]any{"question": question, "passages": passages})
	if err != nil {
		return nil, err
	}
	temp := float32(0)
	response, err := client.ChatComplete(ctx, maas.ChatRequest{Model: model, MaxTokens: 1024, Temperature: &temp,
		Messages: []openai.ChatCompletionMessageParamUnion{openai.SystemMessage(prompt), openai.UserMessage(string(payload))}})
	if err != nil {
		return nil, fmt.Errorf("passage selection: %w", err)
	}
	return applyPassageSelection(tool, hits, response.Answer, depth), nil
}

func applyPassageSelection(tool string, hits []models.SourceChunk, answer string, depth int) []models.SourceChunk {
	depth = min(depth, len(hits))
	var rows []json.RawMessage
	if err := json.Unmarshal([]byte(answer), &rows); err != nil {
		return hits[:depth]
	}
	var order []int
	quotes := map[int][]string{}
	for _, row := range rows {
		var item struct {
			Passage int
			Quote   string
		}
		if json.Unmarshal(row, &item) != nil || item.Passage < 1 || item.Passage > len(hits) {
			continue
		}
		i := item.Passage - 1
		if tool == "select-evidence" && (strings.TrimSpace(item.Quote) == "" || !strings.Contains(hits[i].Text, item.Quote)) {
			continue
		}
		if _, seen := quotes[i]; !seen {
			order = append(order, i)
			quotes[i] = nil
		}
		if tool == "select-evidence" && !slices.Contains(quotes[i], item.Quote) {
			quotes[i] = append(quotes[i], item.Quote)
		}
	}
	if len(order) == 0 {
		return hits[:depth]
	}
	if tool == "rerank-shortlist" {
		for i := range hits {
			if _, seen := quotes[i]; !seen {
				order = append(order, i)
			}
		}
	}
	selected := make([]models.SourceChunk, 0, depth)
	for _, i := range order[:min(len(order), depth)] {
		hit := hits[i]
		if tool == "select-evidence" {
			hit.Text = strings.Join(quotes[i], "\n")
		}
		selected = append(selected, hit)
	}
	return selected
}
