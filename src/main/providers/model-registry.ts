/**
 * Model registry for API providers.
 *
 * Every list is fetched live with the user's API key; there is no fixed
 * model list in code (CLIs keep their own default model, so they have no
 * list here; local Ollama models come from `local/ollama-detector.ts`).
 * Fetch / auth / parse failures surface as specific Error subclasses
 * (ModelRegistryAuthError / ModelRegistryNetworkError /
 * ModelRegistryParseError) so callers can distinguish "wrong key" from
 * "service down" from "bad response".
 */
import { z } from 'zod';
import { MODEL_REGISTRY_FETCH_TIMEOUT_MS } from '../../shared/timeouts';
import { API_SERVICE_ENDPOINTS } from '../../shared/api-service-catalog';

/** Anthropic API version header. */
const ANTHROPIC_API_VERSION = '2023-06-01';

/**
 * Anthropic `GET /v1/models` page size: the documented maximum of `limit`
 * (1-1000, default 20). Further pages follow `has_more` / `last_id`.
 */
export const ANTHROPIC_MODELS_PAGE_LIMIT = 1000;

/** Google `models.list` page size. */
const GOOGLE_MODELS_PAGE_SIZE = 1000;

/**
 * Google model ids that list `generateContent` but are not chat models,
 * matched case-insensitively anywhere in the id. A rule set rather than an
 * allow list, so a new chat model needs no code change:
 * - `embedding`: vector embeddings, no text reply;
 * - `imagen`, `veo`, `-image`: image / video generation;
 * - `-tts`, `-live`, `native-audio`: speech and live audio sessions;
 * - `aqa`: attributed question answering over given passages only;
 * - `robotics`, `computer-use`: agent models that answer with actions.
 * Aliases such as `-latest` stay: they are real ids the user can pick.
 */
const GOOGLE_NON_CHAT_MODEL_PATTERNS: readonly RegExp[] = [
  /embedding/i,
  /imagen/i,
  /veo/i,
  /-tts/i,
  /-image/i,
  /-live/i,
  /native-audio/i,
  /aqa/i,
  /robotics/i,
  /computer-use/i,
];

/**
 * F4-Task8: canonical API endpoint URLs surfaced as named constants so
 * self-hosted / proxy deployments can spot the canonical URLs at a
 * glance. Self-hosters do *not* override these constants — they pass a
 * custom URL via `ApiProviderConfig.endpoint`.
 *
 * F1 (spec 2026-09-29-ai-setup-and-character.md §F1-2): the literal
 * URL values now live in `src/shared/api-service-catalog.ts` — the
 * renderer needs the same URLs to auto-fill the connect-address field
 * for a chosen service, and it cannot import from `main`. These three
 * exports are kept (re-exported from the shared module) so no other
 * file in this codebase needs to change its import path.
 */
export const OPENAI_API_ENDPOINT = API_SERVICE_ENDPOINTS.openai;
export const ANTHROPIC_API_ENDPOINT = API_SERVICE_ENDPOINTS.anthropic;
export const GOOGLE_GENAI_API_ENDPOINT = API_SERVICE_ENDPOINTS.google;

/**
 * Authentication failure (HTTP 401/403). Distinct from a network
 * outage — the caller should prompt the user to verify the API key.
 */
export class ModelRegistryAuthError extends Error {
  readonly endpoint: string;
  readonly status: number;

  constructor(endpoint: string, status: number) {
    super(
      `Model registry authentication failed for ${endpoint} (HTTP ${status}). ` +
      `Verify the API key is correct and has model:list permission.`,
    );
    this.name = 'ModelRegistryAuthError';
    this.endpoint = endpoint;
    this.status = status;
  }
}

/**
 * Network failure (DNS, connection, timeout, non-2xx response other
 * than auth). Distinct from a parse error — the caller should surface
 * "service unreachable" rather than "bad response".
 */
export class ModelRegistryNetworkError extends Error {
  readonly endpoint: string;
  readonly status?: number;

  constructor(endpoint: string, options: { status?: number; cause?: unknown }) {
    const reason = options.status !== undefined
      ? `HTTP ${options.status}`
      : options.cause instanceof Error
        ? options.cause.message
        : String(options.cause ?? 'unknown network failure');
    super(`Model registry network failure for ${endpoint}: ${reason}`);
    this.name = 'ModelRegistryNetworkError';
    this.endpoint = endpoint;
    this.status = options.status;
    if (options.cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = options.cause;
    }
  }
}

/**
 * Response parse failure (malformed JSON, missing expected shape).
 * Distinct from a network error — the caller should surface "bad
 * response from upstream" rather than retry.
 */
export class ModelRegistryParseError extends Error {
  readonly endpoint: string;

  constructor(endpoint: string, cause?: unknown) {
    const reason = cause instanceof Error
      ? cause.message
      : String(cause ?? 'invalid JSON');
    super(`Model registry parse failure for ${endpoint}: ${reason}`);
    this.name = 'ModelRegistryParseError';
    this.endpoint = endpoint;
    if (cause !== undefined) {
      (this as Error & { cause?: unknown }).cause = cause;
    }
  }
}

/** Detect endpoint type from URL. */
function isAnthropicEndpoint(endpoint: string): boolean {
  return endpoint.includes('anthropic.com');
}

function isGoogleEndpoint(endpoint: string): boolean {
  return endpoint.includes('generativelanguage.googleapis.com');
}

const GOOGLE_MODEL_SCHEMA = z.object({
  name: z.string(),
  supportedGenerationMethods: z.array(z.string()).optional(),
});

const GOOGLE_MODEL_PAGE_SCHEMA = z.object({
  models: z.array(GOOGLE_MODEL_SCHEMA).optional(),
  nextPageToken: z.string().optional(),
});

type GoogleModelInfo = z.infer<typeof GOOGLE_MODEL_SCHEMA>;

const ANTHROPIC_MODEL_PAGE_SCHEMA = z.object({
  data: z.array(z.object({ id: z.string() })),
  has_more: z.boolean(),
  last_id: z.string().nullable().optional(),
});

const OPENAI_MODEL_LIST_SCHEMA = z.object({
  data: z.array(z.object({ id: z.string() })),
});

function isGoogleChatModelId(modelId: string): boolean {
  return !GOOGLE_NON_CHAT_MODEL_PATTERNS.some((pattern) => pattern.test(modelId));
}

function isEmbeddingModelId(modelId: string): boolean {
  const id = modelId.toLowerCase();
  if (id.includes('embedding')) return true;
  if (id.includes('embed-') || id.includes('-embed')) return true;
  if (id.startsWith('text-embedding')) return true;
  return false;
}

function filterGoogleModelsByMethod(models: GoogleModelInfo[], method: string): string[] {
  return models
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes(method))
    .map((m) => m.name.replace(/^models\//, ''));
}

/**
 * Issue a fetch and convert auth / network / parse failures into the
 * specific Error subclasses. The caller receives a parsed JSON body
 * on success; any other outcome throws.
 */
async function fetchJson<T>(
  endpoint: string,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (cause) {
    throw new ModelRegistryNetworkError(endpoint, { cause });
  }

  if (res.status === 401 || res.status === 403) {
    throw new ModelRegistryAuthError(endpoint, res.status);
  }
  if (!res.ok) {
    throw new ModelRegistryNetworkError(endpoint, { status: res.status });
  }

  try {
    return (await res.json()) as T;
  } catch (cause) {
    throw new ModelRegistryParseError(endpoint, cause);
  }
}

/**
 * Fetch all Anthropic model pages within one shared timeout, following
 * `has_more` with `after_id=<last_id>`.
 *
 * @throws ModelRegistryParseError on a bad shape, a repeated `last_id`, or
 *         `has_more` without `last_id`.
 */
async function fetchAnthropicModels(endpoint: string, apiKey: string, signal: AbortSignal): Promise<string[]> {
  const ids: string[] = [];
  const seenLastIds = new Set<string>();
  let afterId: string | undefined;
  while (true) {
    const url = new URL(`${endpoint}/models`);
    url.searchParams.set('limit', String(ANTHROPIC_MODELS_PAGE_LIMIT));
    if (afterId) url.searchParams.set('after_id', afterId);
    const body = await fetchJson<unknown>(
      endpoint,
      url.toString(),
      { headers: { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_API_VERSION } },
      signal,
    );
    const parsed = ANTHROPIC_MODEL_PAGE_SCHEMA.safeParse(body);
    if (!parsed.success) throw new ModelRegistryParseError(endpoint, parsed.error);
    ids.push(...parsed.data.data.map((m) => m.id));
    if (!parsed.data.has_more) return ids;
    const lastId = parsed.data.last_id;
    if (!lastId) throw new ModelRegistryParseError(endpoint, 'Anthropic models page has more but no last_id');
    if (seenLastIds.has(lastId)) throw new ModelRegistryParseError(endpoint, 'Repeated Anthropic models last_id');
    seenLastIds.add(lastId);
    afterId = lastId;
  }
}

/**
 * Fetch models from an Anthropic or OpenAI-compatible models API.
 *
 * @throws ModelRegistryAuthError on HTTP 401/403
 * @throws ModelRegistryNetworkError on connection failure / non-2xx / abort
 * @throws ModelRegistryParseError on malformed JSON or shape
 */
async function fetchApiModels(endpoint: string, apiKey: string): Promise<string[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MODEL_REGISTRY_FETCH_TIMEOUT_MS);
  try {
    if (isAnthropicEndpoint(endpoint)) {
      return await fetchAnthropicModels(endpoint, apiKey, controller.signal);
    }
    const body = await fetchJson<unknown>(
      endpoint,
      `${endpoint}/models`,
      { headers: { 'Authorization': `Bearer ${apiKey}` } },
      controller.signal,
    );
    const parsed = OPENAI_MODEL_LIST_SCHEMA.safeParse(body);
    if (!parsed.success) throw new ModelRegistryParseError(endpoint, parsed.error);
    return parsed.data.data.map((m) => m.id);
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Fetch all Google model pages within one shared timeout, retaining
 * supportedGenerationMethods metadata for chat and embedding policies.
 *
 * @throws ModelRegistryAuthError on HTTP 401/403
 * @throws ModelRegistryNetworkError on connection failure / non-2xx / abort
 * @throws ModelRegistryParseError on malformed JSON
 */
async function fetchGoogleModelsDetailed(endpoint: string, apiKey: string): Promise<GoogleModelInfo[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MODEL_REGISTRY_FETCH_TIMEOUT_MS);
  try {
    const models: GoogleModelInfo[] = [];
    const seenPageTokens = new Set<string>();
    let pageToken: string | undefined;
    while (true) {
      const url = new URL(`${endpoint}/models`);
      url.searchParams.set('pageSize', String(GOOGLE_MODELS_PAGE_SIZE));
      if (pageToken) url.searchParams.set('pageToken', pageToken);
      const body = await fetchJson<unknown>(
        endpoint,
        url.toString(),
        { headers: { 'x-goog-api-key': apiKey } },
        controller.signal,
      );
      const parsed = GOOGLE_MODEL_PAGE_SCHEMA.safeParse(body);
      if (!parsed.success) throw new ModelRegistryParseError(endpoint, parsed.error);
      models.push(...(parsed.data.models ?? []));
      const nextPageToken = parsed.data.nextPageToken;
      if (!nextPageToken) return models;
      if (seenPageTokens.has(nextPageToken)) {
        throw new ModelRegistryParseError(endpoint, 'Repeated Google models page token');
      }
      seenPageTokens.add(nextPageToken);
      pageToken = nextPageToken;
    }
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Chat models of an API endpoint, fetched live with the user's key.
 *
 * @param endpoint - API endpoint URL.
 * @param apiKey   - Resolved API key (required: there is no keyless list).
 * @returns Array of model identifiers.
 *
 * @throws ModelRegistryAuthError / ModelRegistryNetworkError /
 *         ModelRegistryParseError when the live fetch fails.
 */
export async function getModelsForApi(endpoint: string, apiKey: string): Promise<string[]> {
  if (isGoogleEndpoint(endpoint)) {
    const detailed = await fetchGoogleModelsDetailed(endpoint, apiKey);
    return [...new Set(filterGoogleModelsByMethod(detailed, 'generateContent').filter(isGoogleChatModelId))];
  }
  const live = await fetchApiModels(endpoint, apiKey);
  return live.filter((m) => !isEmbeddingModelId(m));
}

/**
 * Embedding-capable models of an API endpoint. For Google, filters by
 * supportedGenerationMethods=embedContent.
 *
 * @throws ModelRegistry* errors on live fetch failure (same contract
 *         as getModelsForApi).
 */
export async function getEmbeddingModelsForApi(endpoint: string, apiKey: string): Promise<string[]> {
  if (isGoogleEndpoint(endpoint)) {
    const detailed = await fetchGoogleModelsDetailed(endpoint, apiKey);
    return filterGoogleModelsByMethod(detailed, 'embedContent');
  }
  const live = await fetchApiModels(endpoint, apiKey);
  return live.filter((m) => isEmbeddingModelId(m));
}

export { isEmbeddingModelId };
