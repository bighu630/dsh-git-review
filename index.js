import { GitReviewReader } from './git-reader.js';

export const inject = ['agents', 'tools', 'fs', 'subprocess', 'sandbox', 'sandboxPolicy', 'workingDirectory'];

const ROUTE_PATH = '/api/local-git-review/v2/read';
const HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

export function apply(ctx) {
  const reader = new GitReviewReader(ctx);
  ctx.tools.register({
    name: 'git_review_read',
    description: 'Discover nested Git repositories, list branches and recent commits, or read a working, branch merge-base, or arbitrary commit comparison without changing the session directory.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['repositories', 'history', 'diff'] },
        repository: { type: 'string', description: 'Repository path relative to the session directory, such as . or packages/project.' },
        branch: { type: 'string', description: 'Branch reference whose commits to list in history.' },
        comparison: { type: 'string', enum: ['working', 'branch', 'commits', 'commit', 'branch-tip'] },
        base: { type: 'string', description: 'Base reference for branch or commits comparison.' },
        head: { type: 'string', description: 'Head reference for commits comparison.' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'object' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async (args, exec) => {
      if (!exec.agent) throw new Error('Git review requires a receiving session');
      return JSON.parse(JSON.stringify(await reader.read(exec.agent, args, exec.signal)));
    },
  });

  const handleRead = async (request, signal) => {
    try {
      const url = new URL(request.url);
      const agent = ctx.agents.get(url.searchParams.get('session'));
      if (!agent) return jsonResponse({ error: 'The session is not open' }, 409);
      const input = url.searchParams.get('request');
      if (!input || input.length > 8192) throw new Error('Invalid Git review request');
      const value = await reader.read(agent, JSON.parse(input), signal);
      return jsonResponse(value);
    } catch (error) {
      return jsonResponse({ error: error instanceof Error ? error.message : String(error) }, 400);
    }
  };

  let usingConnectionFetch = false;
  let disposeWebRoute = null;

  ctx.inject(['connection'], (scope) => {
    if (typeof scope.connection.fetch?.register !== 'function') return;
    usingConnectionFetch = true;
    disposeWebRoute?.();
    disposeWebRoute = null;
    scope.effect(() => {
      const dispose = scope.connection.fetch.register({
        path: ROUTE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        fetch: request => handleRead(request, request.signal),
      });
      return async () => {
        usingConnectionFetch = false;
        await dispose();
      };
    });
  });

  ctx.inject(['webServer'], (scope) => {
    if (usingConnectionFetch || typeof ctx.get?.('connection')?.fetch?.register === 'function') return;
    scope.effect(() => {
      const dispose = scope.webServer.register({
        kind: 'exact', path: ROUTE_PATH, auth: 'required',
        resource: async (request, peer) => {
          if (peer?.principal.kind !== 'owner') {
            return jsonResponse({ error: 'Git review requires owner access' }, 403);
          }
          const signal = peer.signal ? AbortSignal.any([request.signal, peer.signal]) : request.signal;
          return handleRead(request, signal);
        },
      });
      disposeWebRoute = dispose;
      return () => {
        if (disposeWebRoute === dispose) disposeWebRoute = null;
        dispose();
      };
    });
  });
}
