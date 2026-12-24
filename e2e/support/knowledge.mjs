// The fixtures of journeys that read Knowledge: a local Git host that the server trusts,
// and a repository on it that the first project is connected to.
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { test as base, expect, command } from './test.mjs';
import { startGitServer } from './git-server.mjs';

const scratch = fileURLToPath(new URL('../../target/e2e-instances/', import.meta.url));

export const test = base.extend({
  gitHost: [async ({}, use) => {
    await mkdir(scratch, { recursive: true });
    const directory = await mkdtemp(`${scratch}git-`);
    const host = await startGitServer(directory);
    try { await use(host); } finally { await host.close(); await rm(directory, { recursive: true, force: true }); }
  }, { scope: 'worker' }],
  // The server trusts the Git host's certificate as it would a private authority's.
  instanceEnvironment: async ({ gitHost }, use) => use({ GIT_SSL_CAINFO: gitHost.caFile }),
});

/** Connect the first project to a new repository with `files` through the API, and wait for the first sync. */
export async function connected(instance, gitHost, files) {
  const name = `handbook-${randomUUID().slice(0, 8)}`;
  const url = await gitHost.repository(name, files);
  const projectId = instance.projects[0].project.id;
  await command(instance.api, 'knowledge.connect', { projectId, url, branch: 'main', folder: 'docs' });
  await expect.poll(async () => (await (await instance.api.get(`/api/projects/${projectId}/knowledge`)).json()).state, { timeout: 30_000 }).toBe('ready');
  return { name, projectId };
}
