/**
 * A vault kept in a GitHub repository (for example with the Obsidian Git
 * plugin on the computer).
 *
 * Files are read and written through the Git Data API, so one sync becomes
 * one commit however many files it touches, and deleted or overwritten notes
 * stay recoverable from the repository's history.
 */

import {base64ByteLength} from '../bytes';
import {encodeRelForUrl, joinRel, normaliseRel} from '../paths';
import {
  SyncError,
  type RemoteCapabilities,
  type RemoteCheck,
  type RemoteCommitResult,
  type RemoteFile,
  type RemoteListOptions,
  type RemoteStore,
} from '../sync/types';
import {realSleep, type HttpClient, type HttpResponse, type Sleep} from './http';

export interface GitHubConfig {
  owner: string;
  repo: string;
  /** Empty means the repository's default branch. */
  branch: string;
  /** Folder inside the repository that holds the vault; empty for the repository root. */
  subdir: string;
  /** Personal access token with read and write access to the repository's contents. */
  token: string;
  /** API address; empty for github.com. Set it for GitHub Enterprise Server. */
  apiBase: string;
}

interface TreeItem {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size?: number;
}

interface Staged {
  sha: string | null;
  mode: string;
}

const DEFAULT_API = 'https://api.github.com';
const FILE_MODE = '100644';
const SYMLINK_MODE = '120000';
const REQUEST_TIMEOUT_MS = 60000;
const TRANSFER_TIMEOUT_MS = 300000;
/** Longest pause the sync will sit through when GitHub asks it to slow down. */
const MAX_WAIT_MS = 60000;
const MAX_ATTEMPTS = 4;
const MAX_COMMIT_ATTEMPTS = 4;

function parseJson(text: string): any {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function clockTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}

export class GitHubRemote implements RemoteStore {
  readonly id: string;
  readonly label: string;
  readonly caps: RemoteCapabilities = {
    gitBlobRevs: true,
    batched: true,
    downloadConcurrency: 4,
    // GitHub asks clients to make content-creating requests one at a time.
    uploadConcurrency: 1,
  };

  private readonly api: string;
  private readonly repoPath: string;
  private readonly prefix: string;
  private branch: string;
  private headSha: string | null = null;
  private treeSha: string | null = null;
  /** No commits yet: the Git Data API cannot be used until one exists. */
  private empty = false;
  /** Blob id and mode of every file at `headSha`, keyed by repository path. */
  private listing = new Map<string, Staged>();
  private readonly staged = new Map<string, Staged>();

  constructor(
    private readonly http: HttpClient,
    private readonly config: GitHubConfig,
    private readonly sleep: Sleep = realSleep,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    const owner = config.owner.trim();
    const repo = config.repo.trim().replace(/\.git$/i, '');
    if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
      throw new SyncError('config', 'Enter the repository as owner and name, e.g. "me" and "vault"');
    }
    this.api = (config.apiBase.trim() || DEFAULT_API).replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(this.api)) {
      throw new SyncError('config', 'The GitHub API address must start with https://');
    }
    this.repoPath = '/repos/' + owner + '/' + repo;
    const subdir = normaliseRel(config.subdir);
    this.prefix = subdir.length > 0 ? subdir + '/' : '';
    this.branch = config.branch.trim();
    this.id = 'github:' + this.api + this.repoPath + '@' + this.branch + ':' + subdir;
    this.label = owner + '/' + repo + (this.branch ? ' (' + this.branch + ')' : '') + (subdir ? ' /' + subdir : '');
  }

  private async call(
    method: string,
    path: string,
    options: {body?: unknown; raw?: boolean; timeoutMs?: number; what?: string} = {},
  ): Promise<HttpResponse> {
    const headers: Record<string, string> = {
      Accept: options.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.config.token.length > 0) {
      headers.Authorization = 'Bearer ' + this.config.token;
    }
    let text: string | undefined;
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      text = JSON.stringify(options.body);
    }
    for (let attempt = 1; ; attempt++) {
      const response = await this.http.request({
        method,
        url: this.api + path,
        headers,
        text,
        responseType: options.raw ? 'base64' : 'text',
        timeoutMs: options.timeoutMs ?? REQUEST_TIMEOUT_MS,
      });
      const status = response.status;
      if (status === 401) {
        throw new SyncError('auth', 'GitHub rejected the access token', {status, fatal: true});
      }
      const limited =
        status === 429 ||
        (status === 403 &&
          (response.headers['retry-after'] !== undefined || response.headers['x-ratelimit-remaining'] === '0'));
      if (limited) {
        const wait = this.rateLimitWait(response);
        if (attempt >= MAX_ATTEMPTS || wait > MAX_WAIT_MS) {
          const until = this.nowMs() + wait;
          throw new SyncError('rate-limit', 'GitHub is limiting requests. Sync again after ' + clockTime(until) + '.', {
            status,
            fatal: true,
          });
        }
        await this.sleep(wait);
        continue;
      }
      if (status >= 500 && status <= 599 && attempt < MAX_ATTEMPTS) {
        await this.sleep(1000 * attempt);
        continue;
      }
      return response;
    }
  }

  private rateLimitWait(response: HttpResponse): number {
    const retryAfter = parseInt(response.headers['retry-after'] ?? '', 10);
    if (!isNaN(retryAfter)) {
      return Math.max(1, retryAfter) * 1000;
    }
    const reset = parseInt(response.headers['x-ratelimit-reset'] ?? '', 10);
    if (!isNaN(reset)) {
      return Math.max(1000, reset * 1000 - this.nowMs() + 1000);
    }
    return 5000;
  }

  private failure(response: HttpResponse, what: string): SyncError {
    const status = response.status;
    const body = parseJson(response.text);
    const detail = body && typeof body.message === 'string' ? ' (' + body.message + ')' : '';
    if (status === 404) {
      return new SyncError('not-found', what + ' was not found on GitHub' + detail, {status});
    }
    if (status === 403) {
      return new SyncError('permission', 'GitHub refused access to ' + what + detail, {
        status,
        fatal: true,
      });
    }
    return new SyncError('http', 'GitHub answered ' + status + ' for ' + what + detail, {status});
  }

  private async getJson(path: string, what: string): Promise<any> {
    const response = await this.call('GET', path);
    if (response.status !== 200) {
      throw this.failure(response, what);
    }
    const body = parseJson(response.text);
    if (body === null) {
      throw new SyncError('http', 'GitHub sent an unreadable answer for ' + what);
    }
    return body;
  }

  private async resolveBranch(): Promise<void> {
    if (this.branch.length > 0) {
      return;
    }
    const response = await this.call('GET', this.repoPath);
    if (response.status === 404) {
      throw new SyncError(
        'not-found',
        'Repository not found. Check the owner, the name and that the token may access it.',
        {status: 404, fatal: true},
      );
    }
    if (response.status !== 200) {
      throw this.failure(response, 'the repository');
    }
    const body = parseJson(response.text);
    this.branch = body && typeof body.default_branch === 'string' ? body.default_branch : 'main';
  }

  async check(): Promise<RemoteCheck> {
    try {
      const response = await this.call('GET', this.repoPath);
      if (response.status === 404) {
        return {
          ok: false,
          message: 'Repository not found, or the token has no access to it',
        };
      }
      if (response.status !== 200) {
        return {ok: false, message: this.failure(response, 'the repository').message};
      }
      const body = parseJson(response.text) ?? {};
      const canPush = !body.permissions || body.permissions.push === true;
      if (!canPush) {
        return {
          ok: true,
          message:
            'Connected, but the token is read-only: set sync to "Vault to device only" or give the token write access',
        };
      }
      return {ok: true, message: 'Connected to ' + this.label};
    } catch (error) {
      return {ok: false, message: error instanceof Error ? error.message : 'Connection failed'};
    }
  }

  /** Reads the branch head. Returns false when the repository has no commits yet. */
  private async readHead(): Promise<boolean> {
    await this.resolveBranch();
    const response = await this.call('GET', this.repoPath + '/git/ref/heads/' + encodeRelForUrl(this.branch));
    if (response.status === 409) {
      return false; // "Git Repository is empty."
    }
    if (response.status === 404) {
      // Either the repository is empty or the branch name is wrong.
      const repo = await this.call('GET', this.repoPath);
      if (repo.status === 404) {
        throw new SyncError(
          'not-found',
          'Repository not found. Check the owner, the name and that the token may access it.',
          {status: 404, fatal: true},
        );
      }
      const branches = await this.call('GET', this.repoPath + '/branches?per_page=1');
      const list = branches.status === 200 ? parseJson(branches.text) : null;
      if (Array.isArray(list) && list.length === 0) {
        return false;
      }
      throw new SyncError('config', 'Branch "' + this.branch + '" does not exist in the repository', {
        fatal: true,
      });
    }
    if (response.status !== 200) {
      throw this.failure(response, 'branch "' + this.branch + '"');
    }
    const body = parseJson(response.text);
    const sha = body && body.object && typeof body.object.sha === 'string' ? body.object.sha : null;
    if (!sha) {
      throw new SyncError('http', 'GitHub sent an unreadable answer for the branch');
    }
    this.headSha = sha;
    const commit = await this.getJson(this.repoPath + '/git/commits/' + sha, 'the latest commit');
    this.treeSha = commit.tree.sha;
    return true;
  }

  private currentTree(): string {
    if (!this.treeSha) {
      throw new SyncError('http', 'GitHub did not report the latest commit');
    }
    return this.treeSha;
  }

  /** Reads every file of a tree, keyed by repository path. */
  private async readTree(treeSha: string, mayContain?: (repoDir: string) => boolean): Promise<Map<string, TreeItem>> {
    const out = new Map<string, TreeItem>();
    const whole = await this.getJson(this.repoPath + '/git/trees/' + treeSha + '?recursive=1', 'the file list');
    if (whole.truncated !== true) {
      for (const item of whole.tree as TreeItem[]) {
        if (item.type === 'blob') {
          out.set(item.path, item);
        }
      }
      return out;
    }
    // Too large for one answer: walk the folders one by one.
    const queue: {sha: string; dir: string}[] = [{sha: treeSha, dir: ''}];
    while (queue.length > 0) {
      const next = queue.pop() as {sha: string; dir: string};
      const level = await this.getJson(this.repoPath + '/git/trees/' + next.sha, 'the file list');
      if (level.truncated === true) {
        throw new SyncError('http', 'A folder in the repository has too many entries to list', {
          fatal: true,
        });
      }
      for (const item of level.tree as TreeItem[]) {
        const full = joinRel(next.dir, item.path);
        if (item.type === 'tree') {
          if (!mayContain || mayContain(full)) {
            queue.push({sha: item.sha, dir: full});
          }
        } else if (item.type === 'blob') {
          out.set(full, {...item, path: full});
        }
      }
    }
    return out;
  }

  /** Whether a repository folder can hold vault files, given the vault's subfolder. */
  private repoDirFilter(mayContain?: (dir: string) => boolean): (repoDir: string) => boolean {
    const prefix = this.prefix;
    return repoDir => {
      const withSlash = repoDir + '/';
      if (prefix.length > 0) {
        if (prefix.startsWith(withSlash)) {
          return true; // on the way down to the vault folder
        }
        if (!withSlash.startsWith(prefix)) {
          return false;
        }
      }
      const rel = repoDir.slice(prefix.length);
      return rel.length === 0 || !mayContain || mayContain(rel);
    };
  }

  async list(options: RemoteListOptions = {}): Promise<RemoteFile[]> {
    this.staged.clear();
    this.listing = new Map();
    this.headSha = null;
    this.treeSha = null;
    this.empty = !(await this.readHead());
    if (this.empty) {
      return [];
    }
    const tree = await this.readTree(this.currentTree(), this.repoDirFilter(options.mayContain));
    const files: RemoteFile[] = [];
    tree.forEach((item, path) => {
      this.listing.set(path, {sha: item.sha, mode: item.mode});
      if (item.mode === SYMLINK_MODE) {
        return;
      }
      if (this.prefix.length > 0 && !path.startsWith(this.prefix)) {
        return;
      }
      files.push({
        path: path.slice(this.prefix.length),
        size: item.size ?? 0,
        rev: item.sha,
        mode: item.mode,
      });
    });
    return files;
  }

  async download(file: RemoteFile): Promise<string> {
    const response = await this.call('GET', this.repoPath + '/git/blobs/' + file.rev, {
      raw: true,
      timeoutMs: TRANSFER_TIMEOUT_MS,
    });
    if (response.status !== 200) {
      throw this.failure(response, file.path);
    }
    return response.base64;
  }

  async upload(path: string, base64: string, info: {mtimeMs?: number; previous?: RemoteFile}): Promise<RemoteFile> {
    const repoPath = this.prefix + path;
    const mode = info.previous?.mode ?? FILE_MODE;
    if (this.empty) {
      return this.bootstrap(path, repoPath, base64);
    }
    const response = await this.call('POST', this.repoPath + '/git/blobs', {
      body: {content: base64, encoding: 'base64'},
      timeoutMs: TRANSFER_TIMEOUT_MS,
    });
    if (response.status !== 201) {
      throw this.failure(response, path);
    }
    const body = parseJson(response.text);
    if (!body || typeof body.sha !== 'string') {
      throw new SyncError('http', 'GitHub sent an unreadable answer while uploading ' + path);
    }
    this.staged.set(repoPath, {sha: body.sha, mode});
    return {path, size: base64ByteLength(base64), rev: body.sha, mode};
  }

  /**
   * An empty repository has no branch to build on, and GitHub refuses Git
   * Data API calls for it. The first file is therefore written through the
   * Contents API, which creates the first commit.
   */
  private async bootstrap(path: string, repoPath: string, base64: string): Promise<RemoteFile> {
    const body: Record<string, unknown> = {
      message: 'Start vault sync',
      content: base64,
    };
    if (this.config.branch.trim().length > 0) {
      body.branch = this.config.branch.trim();
    }
    const response = await this.call('PUT', this.repoPath + '/contents/' + encodeRelForUrl(repoPath), {
      body,
      timeoutMs: TRANSFER_TIMEOUT_MS,
    });
    if (response.status !== 201 && response.status !== 200) {
      throw this.failure(response, path);
    }
    const result = parseJson(response.text);
    const sha = result && result.content && typeof result.content.sha === 'string' ? result.content.sha : null;
    if (!sha) {
      throw new SyncError('http', 'GitHub sent an unreadable answer while uploading ' + path);
    }
    this.branch = this.config.branch.trim();
    if (!(await this.readHead())) {
      throw new SyncError('http', 'GitHub did not create the first commit');
    }
    this.empty = false;
    this.listing.set(repoPath, {sha, mode: FILE_MODE});
    return {path, size: base64ByteLength(base64), rev: sha, mode: FILE_MODE};
  }

  async remove(file: RemoteFile): Promise<void> {
    this.staged.set(this.prefix + file.path, {sha: null, mode: file.mode ?? FILE_MODE});
  }

  async commit(message: string): Promise<RemoteCommitResult> {
    const dropped: string[] = [];
    if (this.staged.size === 0 || this.empty) {
      this.staged.clear();
      return {dropped};
    }
    for (let attempt = 1; attempt <= MAX_COMMIT_ATTEMPTS; attempt++) {
      const entries: Record<string, unknown>[] = [];
      this.staged.forEach((item, path) => {
        if (item.sha === null) {
          // Deleting a path that is not in the tree is an error on GitHub.
          if (this.listing.has(path)) {
            entries.push({path, mode: item.mode, type: 'blob', sha: null});
          }
        } else if (this.listing.get(path)?.sha !== item.sha) {
          entries.push({path, mode: item.mode, type: 'blob', sha: item.sha});
        }
      });
      if (entries.length === 0) {
        this.staged.clear();
        return {dropped};
      }

      const treeResponse = await this.call('POST', this.repoPath + '/git/trees', {
        body: {base_tree: this.treeSha, tree: entries},
      });
      if (treeResponse.status !== 201) {
        throw this.failure(treeResponse, 'the new file list');
      }
      const newTree = parseJson(treeResponse.text);
      const commitResponse = await this.call('POST', this.repoPath + '/git/commits', {
        body: {message, tree: newTree.sha, parents: [this.headSha]},
      });
      if (commitResponse.status !== 201) {
        throw this.failure(commitResponse, 'the commit');
      }
      const newCommit = parseJson(commitResponse.text);
      const refResponse = await this.call('PATCH', this.repoPath + '/git/refs/heads/' + encodeRelForUrl(this.branch), {
        body: {sha: newCommit.sha, force: false},
      });
      if (refResponse.status === 200) {
        this.staged.forEach((item, path) => {
          if (item.sha === null) {
            this.listing.delete(path);
          } else {
            this.listing.set(path, item);
          }
        });
        this.staged.clear();
        this.headSha = newCommit.sha;
        this.treeSha = newTree.sha;
        return {dropped};
      }
      if (refResponse.status !== 422 && refResponse.status !== 409) {
        throw this.failure(refResponse, 'branch "' + this.branch + '"');
      }

      // Someone else pushed in the meantime. Rebuild on the new head, and
      // leave out every file they touched: the next sync sees those as
      // conflicts instead of this one silently overwriting them.
      const before = this.listing;
      if (!(await this.readHead())) {
        throw new SyncError('stale', 'The repository changed while syncing; sync again');
      }
      const tree = await this.readTree(this.currentTree());
      const after = new Map<string, Staged>();
      tree.forEach((item, path) => after.set(path, {sha: item.sha, mode: item.mode}));
      Array.from(this.staged.keys()).forEach(path => {
        if (before.get(path)?.sha !== after.get(path)?.sha) {
          this.staged.delete(path);
          dropped.push(path.slice(this.prefix.length));
        }
      });
      this.listing = after;
    }
    throw new SyncError('stale', 'The repository kept changing while syncing; sync again');
  }
}
