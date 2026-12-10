import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
export const embeddingModel = 'Xenova/bge-small-en-v1.5';

const dimensions = 384;
const batchSize = 8;
const modelRevision = 'ea104dacec62c0de699686887e3f920caeb4f3e3';
const weightsPath = 'onnx/model_quantized.onnx';
const weightsSha256 = '6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4';

async function cacheModelWeights(cacheDir: string) {
  const destination = resolve(cacheDir, embeddingModel, modelRevision, weightsPath);
  try {
    await access(destination);
    return;
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
  }

  const url = `https://huggingface.co/${embeddingModel}/resolve/${modelRevision}/${weightsPath}?download=true`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error('Model download failed');
  const weights = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(weights).digest('hex') !== weightsSha256) {
    throw new Error('Model weights did not match the pinned revision');
  }

  await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, weights);
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function createEmbedder() {
  const { env, pipeline } = await import('@huggingface/transformers');
  env.cacheDir = resolve(process.env.EMBEDDINGS_CACHE_DIR || '.cache/embeddings');
  env.allowRemoteModels = process.env.EMBEDDINGS_OFFLINE !== '1';
  if (env.allowRemoteModels) await cacheModelWeights(env.cacheDir);

  const extractor = await pipeline('feature-extraction', embeddingModel, {
    dtype: 'q8',
    device: 'cpu',
    revision: modelRevision,
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  });

  async function embed(passages: string[]) {
    const embeddings: number[][] = [];
    for (let start = 0; start < passages.length; start += batchSize) {
      const batch = passages.slice(start, start + batchSize);
      const tensor = await extractor(batch, { pooling: 'mean', normalize: true });
      const vectors = tensor.tolist() as number[][];
      if (tensor.dims.length !== 2 || tensor.dims[0] !== batch.length || tensor.dims[1] !== dimensions
        || vectors.some((vector) => vector.length !== dimensions || vector.some((value) => !Number.isFinite(value)))) {
        throw new Error('Invalid embedding dimensions or values');
      }
      embeddings.push(...vectors);
    }
    return embeddings;
  }

  return { embed, dispose: () => extractor.dispose() };
}

export async function embedPassages(passages: string[]) {
  const embedder = await createEmbedder();
  try {
    return await embedder.embed(passages);
  } finally {
    await embedder.dispose();
  }
}
