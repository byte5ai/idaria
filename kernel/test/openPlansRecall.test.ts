/**
 * Open plans in cross-session recall on the in-memory graph; the contract is
 * in `openPlansRecallContract.ts`, its Neon leg in `openPlansRecall.pg.test.ts`.
 */
import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';

import { runContract } from './openPlansRecallContract.js';

runContract('InMemoryKnowledgeGraph', async () => new InMemoryKnowledgeGraph());
