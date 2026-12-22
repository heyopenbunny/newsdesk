// Multilingual sentence embeddings (Hindi + English in one space), on CPU, no API.
// multilingual-e5-small wants "passage: " for documents and "query: " for queries.
import { pipeline, env } from '@huggingface/transformers';
import { dataPath } from './paths.mjs';

env.cacheDir = dataPath('models') + '/';
const MODEL = 'Xenova/multilingual-e5-small';
export const DIM = 384;

let extractor;
async function load() {
  extractor ??= await pipeline('feature-extraction', MODEL, { dtype: 'q8' });
  return extractor;
}

export async function embed(texts, kind = 'passage') {
  const ex = await load();
  const out = await ex(texts.map((t) => `${kind}: ${t}`), { pooling: 'mean', normalize: true });
  return out.tolist();
}
