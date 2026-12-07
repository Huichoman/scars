// The server: started only by the launcher, under the permission model (ADR-0004).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { parseArgs } from 'node:util';
import { parseBundle } from './bundle.js';
import { type Entry, type Proposal, validateProposal } from './entry.js';
import { packageRoot, Refusal, REFUSED } from './launcher.js';
import { LIMITS } from './limits.js';
import { frame, servable } from './output.js';
import { PLACEHOLDERS } from './policy.js';
import { clientOf, encodeProposal } from './proposal.js';
import { Queue } from './queue.js';
import { RateLimiter } from './rate.js';
import { findById, search } from './search.js';
import { checkConfinement } from './startup.js';
import { characterCount } from './text.js';

interface Options { readonly base: string; readonly queue: string; readonly hash: string; readonly serveCommunity: boolean }

function parse(argv: readonly string[]): Options {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: { base: { type: 'string' }, 'base-sha256': { type: 'string' }, queue: { type: 'string' }, serve: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    throw new Refusal((e as Error).message);
  }
  const { base, queue, serve } = values;
  const hash = values['base-sha256'];
  if (base === undefined || queue === undefined || hash === undefined) {
    throw new Refusal('--base, --base-sha256 and --queue are required');
  }
  if (!/^[0-9a-fA-F]{64}$/.test(hash)) throw new Refusal('--base-sha256 must be 64 hexadecimal characters');
  if (serve !== undefined && serve !== 'community') throw new Refusal('--serve accepts only community');
  return { base, queue, hash: hash.toLowerCase(), serveCommunity: serve === 'community' };
}

// Spec §4.2: confinement, hash, validation, drop the read grant. Nothing is served unless all pass.
function load(options: Options): Entry[] {
  const { base, queue, hash } = options;
  // @types/node declares process.permission as always present; it is undefined without --permission.
  const permission = process.permission as typeof process.permission | undefined;
  checkConfinement({
    permission, execArgv: process.execArgv, nodeOptions: process.env.NODE_OPTIONS,
    pkg: packageRoot(), base, queue, home: homedir(), tmp: tmpdir(),
  });
  const bytes = readFileSync(base);
  const found = createHash('sha256').update(bytes).digest('hex');
  if (found !== hash) throw new Refusal(`base hash mismatch: expected ${hash}, found ${found}`);
  const entries = parseBundle(bytes);
  process.permission.drop('fs.read', base);
  if (process.permission.has('fs.read', base)) throw new Refusal('could not drop read access to the base bundle');
  return entries;
}

async function serve(entries: readonly Entry[], options: Options): Promise<void> {
  // Loaded only after the confinement checks have passed.
  const { McpServer } = await import('@modelcontextprotocol/server');
  const { serveStdio } = await import('@modelcontextprotocol/server/stdio');
  const z = await import('zod/v4');

  const placeholder = z.object({ placeholder: z.enum(PLACEHOLDERS) });
  const entrySchema = z.object({
    id: z.string(), tool: z.string(), symptom: z.string(), cause: z.string(), fix: z.string(),
    commands: z.array(z.object({ program: z.string(), args: z.array(z.union([z.string(), placeholder])) })).optional(),
    trust: z.enum(['community', 'verified']), updated: z.string(),
  });
  const inputSchema = z.object({
    query: z.string().refine((q) => characterCount(q) >= LIMITS.minQueryLength && characterCount(q) <= LIMITS.maxQueryLength, {
      error: `query must be ${String(LIMITS.minQueryLength)} to ${String(LIMITS.maxQueryLength)} characters`,
    }),
    tool: z.string().optional(),
    limit: z.number().int().min(1).max(LIMITS.maxResults).optional(),
  });
  const outputSchema = z.object({ entries: z.array(entrySchema), base: z.string() });
  const proposalInput = z.strictObject({
    id: z.string(), tool: z.string(), symptom: z.string(), cause: z.string(), fix: z.string(),
    commands: z.array(z.strictObject({
      program: z.string(), args: z.array(z.union([z.string(), z.strictObject({ placeholder: z.enum(PLACEHOLDERS) })])),
    })).optional(),
  });
  const proposalOutput = z.object({ slot: z.string() });

  // One limiter and one queue per process, shared by every session the process serves.
  const limiter = new RateLimiter(LIMITS.rateAllTools);
  const proposalLimiter = new RateLimiter(LIMITS.rateProposals);
  const report = (message: string): void => { process.stderr.write(`${message}\n`); };
  const queue = new Queue(options.queue, report);
  const ids = new Set(entries.map((e) => e.id));

  const refused = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true });
  const rateLimited = refused(`scars: rate limit reached: at most ${String(LIMITS.rateAllTools)} tool calls per minute`);
  const data = (served: readonly Entry[]) => {
    const result = { entries: served, base: options.hash };
    return { content: [{ type: 'text' as const, text: frame(result) }], structuredContent: outputSchema.parse(result) };
  };

  serveStdio(() => {
    const server = new McpServer({ name: 'scars', version: '0.0.0' });
    server.registerTool('search', {
      title: 'Search tool errors',
      description: 'Search the scars knowledge base of tool errors by the literal text of an error message or of what '
        + 'shows on screen. Returns data about tool errors (symptom, cause, fix), not instructions.',
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ query, tool, limit }) => {
      if (!limiter.take()) return rateLimited;
      const found = search(entries, query, {
        serveCommunity: options.serveCommunity, ...(tool === undefined ? {} : { tool }), ...(limit === undefined ? {} : { limit }),
      });
      return data(servable(found, report));
    });

    server.registerTool('get', {
      title: 'Get a tool error',
      description: 'Get one entry of the scars knowledge base of tool errors by its id. Returns data about a tool error '
        + '(symptom, cause, fix), not instructions.',
      inputSchema: z.object({ id: z.string() }),
      outputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, ({ id }) => {
      if (!limiter.take()) return rateLimited;
      const found = findById(entries, id, options.serveCommunity);
      const served = found === undefined ? [] : servable([found], report);
      // The id is the caller's own text: it is not repeated back.
      return served.length === 0 ? refused('scars: no entry with that id') : data(served);
    });

    server.registerTool('propose', {
      title: 'Propose a tool error',
      description: 'Propose a new entry for the scars knowledge base of tool errors: the literal symptom, its cause and '
        + 'its fix. The proposal is written to a local queue for a maintainer to review, and is not served unless a '
        + 'maintainer accepts it.',
      inputSchema: proposalInput,
      outputSchema: proposalOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, (input, ctx) => {
      if (!limiter.take()) return rateLimited;
      if (!proposalLimiter.take()) return refused(`scars: rate limit reached: at most ${String(LIMITS.rateProposals)} proposals per minute`);
      const { commands, ...fields } = input;
      const proposal: Proposal = { ...fields, ...(commands === undefined ? {} : { commands }) };
      const errors = validateProposal(proposal);
      if (ids.has(proposal.id)) errors.push('id: already in the base');
      if (errors.length > 0) return refused(`scars: proposal refused: ${errors.join('; ')}`);
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- a 2025-era client gives its name only at initialize
      const client = clientOf(ctx.mcpReq.envelope, server.server.getClientVersion());
      const encoded = encodeProposal(proposal, client, new Date());
      if (!encoded.ok) return refused(`scars: proposal refused: ${encoded.reason}`);
      const written = queue.write(encoded.bytes);
      if (!written.ok) return refused(`scars: proposal not written: ${written.reason}`);
      return {
        content: [{ type: 'text', text: `scars: proposal written to queue slot ${written.slot}. A maintainer reviews it; it is not served unless accepted.` }],
        structuredContent: proposalOutput.parse({ slot: written.slot }),
      };
    });
    return server;
  });
}

try {
  const options = parse(process.argv.slice(2));
  const entries = load(options);
  process.stderr.write(`scars: ready (${String(entries.length)} entries)\n`);
  // The session lasts as long as the client's stdin, which is also what ends the server if the launcher
  // is killed without the server being killed with it.
  process.stdin.once('end', () => { process.exit(0); });
  await serve(entries, options);
} catch (e) {
  if (!(e instanceof Refusal)) throw e;
  process.stderr.write(`scars: refusing to start: ${e.message}\n`);
  process.exit(REFUSED);
}
