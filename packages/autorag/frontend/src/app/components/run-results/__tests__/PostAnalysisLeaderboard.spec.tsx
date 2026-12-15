/* eslint-disable camelcase */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { mockAutoragPatterns } from '~/app/mocks/mockAutoRAGPatterns';
import type { ComponentStageMap } from '~/app/hooks/useComponentStageMap';
import { resolveAnalyzerPromotion } from '~/app/utilities/analyzerPromotion';
import PostAnalysisLeaderboard from '~/app/components/run-results/PostAnalysisLeaderboard';
import { buildResponsesTemplate } from '~/app/pages/AutoragResultsPage';

const parent = { ...mockAutoragPatterns[0], name: 'PatternD' };
const patterns = { PatternD: parent };
const promoted = {
  parent: parent.name,
  trial: 'source-passages',
  objective: 'answer_correctness',
  change: { field: 'retrieval.complete_source_passages', value: true },
  development: { original: 0.7682, upgraded: 0.7918, questions: 10 },
  validation: { original: 0.6217, upgraded: 0.6404, questions: 30 },
  starterKitKey: 'pipeline/run/analyze-experiment/task/starter_kit/starter_kit.zip',
  sourcePassagesKey: 'pipeline/run/analyze-experiment/task/component_status/source_passages.json',
};

const mapWith = (promotion: unknown, status = 'completed'): ComponentStageMap => ({
  pipeline_id: 'pipeline',
  kfp_run_id: 'run',
  description: '',
  published_at: '',
  components: [
    {
      id: 'analyze_experiment',
      description: '',
      metadata: { promotion },
      stages: [{ id: 'publish_results', description: '', status }],
    },
  ],
});

it('restores the promoted passage tool or the trial-owned collection', () => {
  const result = (field: string, value: unknown) =>
    resolveAnalyzerPromotion(mapWith({ ...promoted, change: { field, value } }), patterns)?.pattern;
  for (const tool of ['select-evidence', 'rerank-shortlist']) {
    expect(result('retrieval.passage_tool', tool)?.settings.retrieval.passage_tool).toBe(tool);
  }
  const layout = {
    method: 'recursive',
    chunk_size: 128,
    chunk_overlap: 32,
    collection_name: 'ai4rag_trial_0123456789abcdef0123456789abcdef',
  };
  const rebuilt = result('vector_store.rebuilt_layout', layout);
  expect(rebuilt && buildResponsesTemplate(rebuilt, 'run').tools[0].vector_store_ids).toEqual([
    layout.collection_name,
  ]);
  expect(rebuilt?.settings.chunking.chunk_size).toBe(128);
});

it('shows paired scores for the promoted winner and tries its distinct playground configuration', () => {
  const upgrade = resolveAnalyzerPromotion(mapWith(promoted), patterns);
  if (!upgrade) {
    throw new Error('Missing validated upgrade');
  }
  const onTry = jest.fn();
  render(<PostAnalysisLeaderboard promotion={upgrade} onTryPattern={onTry} />);
  expect(screen.getByText('0.6217')).toBeVisible();
  expect(screen.getByText('0.6404')).toBeVisible();
  expect(screen.getByText('Validation (30 questions)')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Try this pattern' }));
  expect(onTry).toHaveBeenCalledWith('PatternD (upgraded)');
  expect(upgrade.sourcePassagesKey).toBe(promoted.sourcePassagesKey);
  expect(Object.keys(patterns)).toEqual(['PatternD']);
});

it.each([
  [undefined],
  [{ ...promoted, validation: undefined }],
  [{ ...promoted, validation: { original: 0.8, upgraded: 0.79, questions: 30 } }],
  [{ ...promoted, sourcePassagesKey: undefined }],
])('keeps the original board for incomplete or unqualified results', (promotion) => {
  expect(resolveAnalyzerPromotion(mapWith(promotion), patterns)).toBeUndefined();
});

it('uses the evaluated prompt and depth, ignoring the saved parent template', () => {
  const updated = (field: string, value: string | number) =>
    resolveAnalyzerPromotion(
      mapWith({ ...promoted, sourcePassagesKey: undefined, change: { field, value } }),
      patterns,
    )?.pattern;
  expect(
    updated('prompts.system_message', 'Revised prompt')?.settings.generation.system_message_text,
  ).toBe('Revised prompt');
  expect(updated('retrieval.number_of_chunks', 12)?.settings.retrieval.number_of_chunks).toBe(12);
  expect(updated('retrieval.number_of_chunks', 12)?.inference?.responses_template).toBeUndefined();
  expect(resolveAnalyzerPromotion(mapWith(promoted, 'failed'), patterns)).toBeUndefined();
});

it.each([
  ['weighted', 'retrieval.ranker_alpha', 0.25, { ranker: 'weighted', alpha: 0.25 }],
  ['rrf', 'retrieval.ranker_k', 20, { ranker: 'rrf', ranker_k: 20 }],
] as const)(
  'uses the validated %s settings in the playground request',
  (strategy, field, value, expected) => {
    const settings = {
      ...parent.settings,
      store_binding: { provider_type: 'milvus' as const, collection_name: 'parent' },
      retrieval: { ...parent.settings.retrieval, search_mode: 'hybrid', ranker_strategy: strategy },
    };
    const result = resolveAnalyzerPromotion(mapWith({ ...promoted, change: { field, value } }), {
      PatternD: { ...parent, settings },
    });
    expect(
      result && buildResponsesTemplate(result.pattern, 'run').tools[0].ranking_options,
    ).toEqual(expected);
  },
);

it('uses the donor collection and indexing recipe with the parent reader and retrieval depth', () => {
  const donor = {
    ...parent,
    name: 'PatternB',
    indexing: {
      pipeline_spec: {
        pipeline_name: 'documents-indexing-pipeline',
        parameters: { chunk_size: 256, collection_name: 'donor_collection' },
        overrides_allowed: [],
      },
    },
    settings: {
      ...parent.settings,
      store_binding: { provider_type: 'milvus' as const, collection_name: 'donor_collection' },
      chunking: { ...parent.settings.chunking, chunk_size: 256 },
      retrieval: { ...parent.settings.retrieval, number_of_chunks: 2 },
    },
  };
  const map = mapWith({
    ...promoted,
    change: { field: 'vector_store.collection_name', value: 'donor_collection' },
  });
  expect(resolveAnalyzerPromotion(map, patterns)).toBeUndefined();
  const result = resolveAnalyzerPromotion(map, { ...patterns, PatternB: donor });
  expect(result?.pattern.settings.chunking).toEqual(donor.settings.chunking);
  expect(result?.pattern.indexing).toEqual(donor.indexing);
  const tool = result && buildResponsesTemplate(result.pattern, 'run').tools[0];
  expect(tool?.vector_store_ids).toEqual(['donor_collection']);
  expect(tool?.max_num_results).toBe(parent.settings.retrieval.number_of_chunks);
});
