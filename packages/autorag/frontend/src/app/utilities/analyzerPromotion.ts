import * as z from 'zod';
import type { AutoragPattern } from '~/app/types/autoragPattern';
import type { ComponentStageMap } from '~/app/hooks/useComponentStageMap';
import { getPatternCollectionName, getPatternStoreProvider } from '~/app/utilities/responses';
import { getObjectiveMetric } from '~/app/utilities/metricUtils';

const pairedScores = z
  .object({
    original: z.number(),
    upgraded: z.number(),
    questions: z.number().int().positive(),
  })
  .refine(({ original, upgraded }) => upgraded > original);

const promotionSchema = z.object({
  parent: z.string().min(1),
  trial: z.string().min(1),
  objective: z.string().min(1),
  development: pairedScores,
  validation: pairedScores,
  change: z.discriminatedUnion('field', [
    z.object({ field: z.literal('prompts.system_message'), value: z.string().min(1) }),
    z.object({
      field: z.literal('retrieval.number_of_chunks'),
      value: z.number().int().positive(),
    }),
    z.object({ field: z.literal('retrieval.complete_source_passages'), value: z.literal(true) }),
    z.object({ field: z.literal('retrieval.ranker_alpha'), value: z.number().min(0).lt(1) }),
    z.object({
      field: z.literal('retrieval.ranker_k'),
      value: z.number().int().positive().lt(16384),
    }),
    z.object({ field: z.literal('vector_store.collection_name'), value: z.string().min(1) }),
    z.object({
      field: z.literal('retrieval.passage_tool'),
      value: z.enum(['select-evidence', 'rerank-shortlist']),
    }),
    z.object({
      field: z.literal('vector_store.rebuilt_layout'),
      value: z
        .object({
          /* eslint-disable camelcase -- Keys come from the exported Milvus layout. */
          collection_name: z.string().regex(/^ai4rag_trial_[a-f0-9]{32}$/),
          method: z.literal('recursive'),
          chunk_size: z.number().int().positive(),
          chunk_overlap: z.number().int().nonnegative(),
          /* eslint-enable camelcase */
        })
        .refine((layout) => layout.chunk_overlap < layout.chunk_size),
    }),
  ]),
  starterKitKey: z.string().min(1),
  sourcePassagesKey: z.string().min(1).optional(),
});

export type AnalyzerPromotion = z.infer<typeof promotionSchema> & { pattern: AutoragPattern };

export function getResultPatterns(
  patterns: Record<string, AutoragPattern>,
  promotion?: AnalyzerPromotion,
): Record<string, AutoragPattern> {
  return promotion ? { ...patterns, [promotion.pattern.name]: promotion.pattern } : patterns;
}

export function resolveAnalyzerPromotion(
  map: ComponentStageMap | undefined,
  patterns: Record<string, AutoragPattern>,
): AnalyzerPromotion | undefined {
  const analyzer = map?.components.find(({ id }) => id === 'analyze_experiment');
  if (
    !analyzer?.stages.some(({ id, status }) => id === 'publish_results' && status === 'completed')
  ) {
    return undefined;
  }
  const parsed = promotionSchema.safeParse(analyzer.metadata?.promotion);
  if (!parsed.success) {
    return undefined;
  }
  const promotion = parsed.data;
  const parent = Object.values(patterns).find(({ name }) => name === promotion.parent);
  if (
    !parent ||
    (promotion.change.field === 'retrieval.complete_source_passages' &&
      !promotion.sourcePassagesKey)
  ) {
    return undefined;
  }
  const settings = { ...parent.settings };
  let { indexing } = parent;
  /* eslint-disable camelcase */
  switch (promotion.change.field) {
    case 'retrieval.passage_tool':
      settings.retrieval = { ...settings.retrieval, passage_tool: promotion.change.value };
      break;
    case 'vector_store.rebuilt_layout': {
      if (getPatternStoreProvider(parent) !== 'milvus') {
        return undefined;
      }
      const layout = promotion.change.value;
      settings.store_binding = { provider_type: 'milvus', collection_name: layout.collection_name };
      settings.chunking = {
        ...settings.chunking,
        method: layout.method,
        chunk_size: layout.chunk_size,
        chunk_overlap: layout.chunk_overlap,
      };
      if (indexing?.pipeline_spec) {
        const spec = indexing.pipeline_spec;
        indexing = {
          pipeline_spec: {
            ...spec,
            parameters: {
              ...spec.parameters,
              collection_name: layout.collection_name,
              chunking_method: layout.method,
              chunk_size: layout.chunk_size,
              chunk_overlap: layout.chunk_overlap,
            },
          },
        };
      }
      break;
    }
    case 'prompts.system_message':
      settings.generation = { ...settings.generation, system_message_text: promotion.change.value };
      break;
    case 'retrieval.number_of_chunks':
      settings.retrieval = { ...settings.retrieval, number_of_chunks: promotion.change.value };
      break;
    case 'retrieval.complete_source_passages':
      break;
    case 'retrieval.ranker_alpha':
    case 'retrieval.ranker_k': {
      const weighted = promotion.change.field === 'retrieval.ranker_alpha';
      if (
        getPatternStoreProvider(parent) !== 'milvus' ||
        settings.retrieval.search_mode !== 'hybrid' ||
        settings.retrieval.ranker_strategy !== (weighted ? 'weighted' : 'rrf')
      ) {
        return undefined;
      }
      settings.retrieval = {
        ...settings.retrieval,
        [weighted ? 'ranker_alpha' : 'ranker_k']: promotion.change.value,
      };
      break;
    }
    case 'vector_store.collection_name': {
      const collection = promotion.change.value;
      const donor = Object.values(patterns).find(
        (p) =>
          getPatternCollectionName(p) === collection && getPatternStoreProvider(p) === 'milvus',
      );
      if (!donor || getPatternStoreProvider(parent) !== 'milvus') {
        return undefined;
      }
      settings.store_binding = donor.settings.store_binding ?? donor.settings.vector_store_binding;
      settings.chunking = donor.settings.chunking;
      indexing = donor.indexing;
      break;
    }
  }
  /* eslint-enable camelcase */
  const name = `${parent.name} (upgraded)`;
  if (Object.hasOwn(patterns, name)) {
    return undefined;
  }
  const objective = getObjectiveMetric(parent, promotion.objective);
  return {
    ...promotion,
    sourcePassagesKey:
      promotion.change.field === 'retrieval.complete_source_passages'
        ? promotion.sourcePassagesKey
        : undefined,
    pattern: {
      ...parent,
      name,
      settings,
      indexing,
      inference: undefined,
      evaluation: {
        metrics: objective
          ? [
              {
                name: objective.name,
                evaluator: objective.evaluator,
                // eslint-disable-next-line camelcase
                optimization_metric: true,
                // eslint-disable-next-line camelcase
                scores: { mean: promotion.development.upgraded, ci_low: null, ci_high: null },
              },
            ]
          : [],
      },
    },
  };
}
