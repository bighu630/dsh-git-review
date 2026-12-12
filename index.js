import { GitReviewReader } from './git-reader.js';

export const inject = ['webServer', 'agents', 'tools', 'fs', 'subprocess', 'sandbox', 'sandboxPolicy', 'workingDirectory'];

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
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/api/local-git-review/v2/read', auth: 'required',
    resource: async (request, peer) => {
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      if (peer?.principal.kind !== 'owner') {
        return new Response(JSON.stringify({ error: 'Git review requires owner access' }), { status: 403, headers });
      }
      try {
        const url = new URL(request.url);
        const agent = ctx.agents.get(url.searchParams.get('session'));
        if (!agent) return new Response(JSON.stringify({ error: 'The session is not open' }), { status: 409, headers });
        const input = url.searchParams.get('request');
        if (!input || input.length > 8192) throw new Error('Invalid Git review request');
        const signal = AbortSignal.any([request.signal, peer.signal]);
        const value = await reader.read(agent, JSON.parse(input), signal);
        return new Response(JSON.stringify(value), { headers });
      } catch (error) {
        return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), { status: 400, headers });
      }
    },
  }));
}
