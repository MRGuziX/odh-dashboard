package repositories

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"math"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/opendatahub-io/autorag-library/bff/internal/integrations/vectordb"
	"golang.org/x/text/cases"
)

const uuidSegment = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"

var analyzerIndexKey = regexp.MustCompile("/(" + uuidSegment + ")/analyze-experiment(?:-[0-9]+)?/" + uuidSegment + "/component_status/source_passages\\.json$")

func validSourcePassagesKey(key, runID string) bool {
	if len(key) > 1024 || !fs.ValidPath(key) || strings.ContainsAny(key, "\\%") {
		return false
	}
	match := analyzerIndexKey.FindStringSubmatch(key)
	return match != nil && match[1] == runID
}

type sourcePassageIndex struct {
	Collection string                         `json:"collection"`
	Documents  map[string]map[string][]string `json:"documents"`
}

func readSourcePassages(r io.Reader, collection string) (*sourcePassageIndex, error) {
	const limit = 32 << 20
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if len(data) > limit {
		return nil, errors.New("promoted source index exceeds size limit")
	}
	var index sourcePassageIndex
	if err := json.Unmarshal(data, &index); err != nil {
		return nil, errors.New("invalid promoted source index")
	}
	if index.Collection != collection || len(index.Documents) == 0 {
		return nil, errors.New("source passage index does not match the requested collection")
	}
	for doc, entries := range index.Documents {
		if doc == "" || len(entries) == 0 {
			return nil, errors.New("missing source passage document")
		}
		for anchor, entry := range entries {
			if anchor == "" || len(entry) != 2 || strings.TrimSpace(entry[1]) == "" {
				return nil, errors.New("invalid source passage entry")
			}
		}
	}
	return &index, nil
}

var passageStopWords = strings.Fields("a an and are as at be by did do does for from how in into is it its of on or that the their them these this to was were what which who will with would about")
var passageBreak = regexp.MustCompile(`\n[\p{Z}\s]*\n`)
var markdownHeading = regexp.MustCompile(`(?m)^#{1,6}[^\S\n]+(.+)$`)

func passageTerms(text string) map[string]bool {
	terms := map[string]bool{}
	for _, term := range strings.FieldsFunc(cases.Fold().String(text), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r)
	}) {
		if !slices.Contains(passageStopWords, term) {
			terms[term] = true
		}
	}
	return terms
}

func passageWords(text string) string { return strings.Join(strings.Fields(text), " ") }

func trimPassage(text string, budget int) string {
	if len(text) <= budget {
		return text
	}
	for budget > 0 && !utf8.RuneStart(text[budget]) {
		budget--
	}
	prefix := text[:budget]
	prefix = strings.TrimRightFunc(prefix, func(r rune) bool { return !unicode.IsSpace(r) })
	return strings.TrimRightFunc(prefix, unicode.IsSpace)
}

// Match the adapter in the promoted starter kit: score the original hits first,
// complete one exact document/anchor match, then reuse the original UTF-8 budget.
func (index *sourcePassageIndex) complete(query string, hits []vectordb.SearchResult) []vectordb.SearchResult {
	if len(hits) == 0 {
		return hits
	}
	queryTerms := passageTerms(query)
	if len(queryTerms) == 0 {
		return hits
	}
	frequency := map[string]int{}
	count := 0
	for _, entries := range index.Documents {
		for anchor, entry := range entries {
			count++
			for term := range passageTerms(anchor + " " + entry[0]) {
				if queryTerms[term] {
					frequency[term]++
				}
			}
		}
	}
	terms := make([]string, 0, len(queryTerms))
	for term := range queryTerms {
		terms = append(terms, term)
	}
	slices.Sort(terms)
	weights := map[string]float64{}
	for _, term := range terms {
		weights[term] = math.Log1p(float64(count+1) / float64(frequency[term]+1))
	}

	bestRank, budget := 0, 0
	bestScore := 0.0
	var bestEntry []string
	var bestAnchor string
	for rank, hit := range hits {
		budget += len(hit.Text)
		parts := passageBreak.Split(strings.TrimSpace(hit.Text), -1)
		anchor := parts[len(parts)-1]
		entry := index.Documents[hit.DocumentID][passageWords(anchor)]
		body := anchor
		var heading string
		if entry != nil {
			heading = entry[0]
		} else {
			body = hit.Text
			headings := markdownHeading.FindAllStringSubmatch(hit.Text, -1)
			var titles []string
			for _, h := range headings {
				titles = append(titles, h[1])
			}
			heading = strings.Join(titles, " ")
		}
		titleTerms, bodyTerms := passageTerms(heading), passageTerms(body)
		score := 0.0
		for _, term := range terms {
			matches := 0
			if titleTerms[term] {
				matches++
			}
			if bodyTerms[term] {
				matches++
			}
			score += weights[term] * float64(matches)
		}
		if score > bestScore {
			bestScore, bestRank, bestAnchor, bestEntry = score, rank, anchor, entry
		}
	}
	if bestEntry == nil {
		return hits
	}
	following := passageWords(bestEntry[1])
	for _, hit := range hits {
		if strings.Contains(passageWords(hit.Text), following) {
			return hits
		}
	}
	expansion := bestAnchor + "\n\n" + bestEntry[1]
	if bestEntry[0] != "" {
		expansion = bestEntry[0] + "\n\n" + expansion
	}
	if len(expansion) > budget {
		return hits
	}
	best := hits[bestRank]
	best.Text = expansion
	result := []vectordb.SearchResult{best}
	budget -= len(expansion)
	for i, hit := range hits {
		if i != bestRank {
			hit.Text = trimPassage(hit.Text, budget)
			if hit.Text != "" {
				result = append(result, hit)
				budget -= len(hit.Text)
			}
		}
	}
	return result
}
