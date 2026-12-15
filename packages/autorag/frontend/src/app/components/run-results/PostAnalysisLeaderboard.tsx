import React from 'react';
import { Button, Card, CardBody, CardTitle, Title } from '@patternfly/react-core';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';
import type { AnalyzerPromotion } from '~/app/utilities/analyzerPromotion';
import { formatPatternName, humanize } from '~/app/utilities/utils';

type Props = {
  promotion: AnalyzerPromotion;
  onTryPattern?: (name: string) => void;
};

const changes = {
  'prompts.system_message': 'Updated system prompt',
  'retrieval.number_of_chunks': 'Updated retrieval depth',
  'retrieval.complete_source_passages': 'Source passage completion',
  'retrieval.ranker_alpha': 'Hybrid search weight',
  'retrieval.ranker_k': 'Reciprocal-rank fusion constant',
  'vector_store.collection_name': 'Alternative indexed chunk layout',
  'vector_store.rebuilt_layout': 'Rebuilt Milvus collection',
  'retrieval.passage_tool': 'Passage selection',
};

const PostAnalysisLeaderboard: React.FC<Props> = ({ promotion, onTryPattern }) => (
  <Card component="section" aria-labelledby="post-analysis-leaderboard">
    <CardTitle>
      <Title headingLevel="h2" id="post-analysis-leaderboard" tabIndex={-1}>
        Post-analysis leaderboard
      </Title>
    </CardTitle>
    <CardBody>
      <Table aria-label="Post-analysis leaderboard" variant="compact">
        <caption>{humanize(promotion.objective)} on the same questions for both patterns</caption>
        <Thead>
          <Tr>
            <Th>Pattern</Th>
            <Th>Change</Th>
            <Th>Development ({promotion.development.questions} questions)</Th>
            <Th>Validation ({promotion.validation.questions} questions)</Th>
            <Th screenReaderText="Actions" />
          </Tr>
        </Thead>
        <Tbody>
          <Tr>
            <Td dataLabel="Pattern">{formatPatternName(promotion.pattern.name)}</Td>
            <Td dataLabel="Change">
              {promotion.change.field === 'retrieval.passage_tool'
                ? humanize(promotion.change.value.replaceAll('-', '_'))
                : changes[promotion.change.field]}
            </Td>
            <Td dataLabel="Development">{promotion.development.upgraded.toFixed(4)}</Td>
            <Td dataLabel="Validation">{promotion.validation.upgraded.toFixed(4)}</Td>
            <Td>
              <Button
                variant="link"
                isInline
                isDisabled={!onTryPattern}
                onClick={() => onTryPattern?.(promotion.pattern.name)}
              >
                Try this pattern
              </Button>
            </Td>
          </Tr>
          <Tr>
            <Td dataLabel="Pattern">{formatPatternName(promotion.parent)}</Td>
            <Td dataLabel="Change">Original winner</Td>
            <Td dataLabel="Development">{promotion.development.original.toFixed(4)}</Td>
            <Td dataLabel="Validation">{promotion.validation.original.toFixed(4)}</Td>
            <Td />
          </Tr>
        </Tbody>
      </Table>
    </CardBody>
  </Card>
);
export default PostAnalysisLeaderboard;
