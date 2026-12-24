/**
 * An in-process stand-in for the parts of GitHub's REST API the plugin uses
 * (repository, refs, commits, trees, blobs and the Contents API), with real
 * Git blob ids and the status codes GitHub answers.
 */

import {createHash} from 'crypto';
import type {HttpClient, HttpRequest, HttpResponse} from '../../src/core/remote/http';

interface Entry {
  sha: string;
  mode: string;
  type: 'blob' | 'commit';
}

type Snapshot = Map<string, Entry>;

interface Commit {
  tree: string;
  parents: string[];
  message: string;
}

function sha1(data: string | Buffer): string {
  return createHash('sha1').update(data).digest('hex');
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return {
    status,
    headers: {'content-type': 'application/json; charset=utf-8', ...headers},
    text: JSON.stringify(body),
    base64: '',
  };
}

export class FakeGitHub implements HttpClient {
  readonly owner = 'me';
  readonly repo = 'vault';
  token = 'good-token';
  defaultBranch = 'main';
  canPush = true;
  /** Pretend the token cannot see the repository at all. */
  hidden = false;
  /** Status GitHub answers for Git Data calls on a repository without commits. */
  emptyStatus: 409 | 404 = 409;
  /** Recursive listings with more entries than this come back truncated. */
  truncateAbove = Infinity;
  /** Listings of a single folder with more entries than this come back truncated. */
  truncateFolderAbove = Infinity;
  /** Every request, as "METHOD /path". */
  readonly requests: string[] = [];
  /** Return a response to answer a request without handling it. */
  intercept: ((method: string, path: string, request: HttpRequest) => HttpResponse | null) | null = null;
  /** Runs once, just before the next branch update is handled. */
  beforeRefUpdate: (() => void) | null = null;

  private readonly blobs = new Map<string, Buffer>();
  private readonly trees = new Map<string, Snapshot>();
  private readonly commits = new Map<string, Commit>();
  private readonly refs = new Map<string, string>();
  private counter = 0;

  // ---- helpers for tests -------------------------------------------------

  private putBlob(content: Buffer): string {
    const sha = sha1(Buffer.concat([Buffer.from('blob ' + content.length + '\0'), content]));
    this.blobs.set(sha, content);
    return sha;
  }

  private putTree(snapshot: Snapshot): string {
    const lines = Array.from(snapshot.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([path, e]) => e.mode + ' ' + e.type + ' ' + e.sha + '\t' + path);
    const sha = sha1('tree\n' + lines.join('\n'));
    this.trees.set(sha, new Map(snapshot));
    return sha;
  }

  private putCommit(tree: string, parents: string[], message: string): string {
    const sha = sha1('commit ' + tree + ' ' + parents.join(',') + ' ' + message + ' ' + ++this.counter);
    this.commits.set(sha, {tree, parents, message});
    return sha;
  }

  private snapshotAt(branch: string): Snapshot {
    const head = this.refs.get(branch);
    if (!head) {
      return new Map();
    }
    return new Map(this.trees.get((this.commits.get(head) as Commit).tree) as Snapshot);
  }

  /** Commits a change straight to a branch, as a push from a computer would. */
  push(
    change: (files: {
      set(path: string, content: string | Buffer, mode?: string): void;
      delete(path: string): void;
      symlink(path: string, target: string): void;
      submodule(path: string, commitSha: string): void;
    }) => void,
    message = 'Edit on the computer',
    branch = this.defaultBranch,
  ): string {
    const snapshot = this.snapshotAt(branch);
    change({
      set: (path, content, mode = '100644') => {
        const buffer = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
        snapshot.set(path, {sha: this.putBlob(buffer), mode, type: 'blob'});
      },
      delete: path => {
        snapshot.delete(path);
      },
      symlink: (path, target) => {
        snapshot.set(path, {sha: this.putBlob(Buffer.from(target)), mode: '120000', type: 'blob'});
      },
      submodule: (path, commitSha) => {
        snapshot.set(path, {sha: commitSha, mode: '160000', type: 'commit'});
      },
    });
    const head = this.refs.get(branch);
    const commit = this.putCommit(this.putTree(snapshot), head ? [head] : [], message);
    this.refs.set(branch, commit);
    return commit;
  }

  seed(files: Record<string, string>, message = 'Initial vault', branch = this.defaultBranch): string {
    return this.push(
      f => {
        for (const [path, content] of Object.entries(files)) {
          f.set(path, content);
        }
      },
      message,
      branch,
    );
  }

  /** Text of every regular file at the head of a branch. */
  files(branch = this.defaultBranch): Record<string, string> {
    const out: Record<string, string> = {};
    this.snapshotAt(branch).forEach((entry, path) => {
      if (entry.type === 'blob' && entry.mode !== '120000') {
        out[path] = (this.blobs.get(entry.sha) as Buffer).toString('utf8');
      }
    });
    return out;
  }

  entry(path: string, branch = this.defaultBranch): Entry | undefined {
    return this.snapshotAt(branch).get(path);
  }

  bytes(path: string, branch = this.defaultBranch): Buffer | undefined {
    const entry = this.entry(path, branch);
    return entry ? this.blobs.get(entry.sha) : undefined;
  }

  /** Commit messages, newest first. */
  log(branch = this.defaultBranch): string[] {
    const out: string[] = [];
    let sha = this.refs.get(branch);
    while (sha) {
      const commit = this.commits.get(sha) as Commit;
      out.push(commit.message);
      sha = commit.parents[0];
    }
    return out;
  }

  head(branch = this.defaultBranch): string | undefined {
    return this.refs.get(branch);
  }

  writes(): string[] {
    return this.requests.filter(r => !r.startsWith('GET '));
  }

  // ---- the API -----------------------------------------------------------

  async request(request: HttpRequest): Promise<HttpResponse> {
    const url = new URL(request.url);
    const path = url.pathname + url.search;
    this.requests.push(request.method + ' ' + path);
    const forced = this.intercept ? this.intercept(request.method, path, request) : null;
    if (forced) {
      return forced;
    }
    const response = this.route(request, url);
    if (request.responseType === 'base64' && response.base64 === '' && response.text !== '') {
      return {...response, base64: Buffer.from(response.text, 'utf8').toString('base64'), text: ''};
    }
    return response;
  }

  private isEmpty(): boolean {
    return this.refs.size === 0;
  }

  private emptyAnswer(): HttpResponse {
    return this.emptyStatus === 409
      ? json(409, {message: 'Git Repository is empty.'})
      : json(404, {message: 'Not Found'});
  }

  private isAncestor(ancestor: string, descendant: string): boolean {
    const seen = new Set<string>();
    const stack = [descendant];
    while (stack.length > 0) {
      const sha = stack.pop() as string;
      if (sha === ancestor) {
        return true;
      }
      if (seen.has(sha)) {
        continue;
      }
      seen.add(sha);
      const commit = this.commits.get(sha);
      if (commit) {
        stack.push(...commit.parents);
      }
    }
    return false;
  }

  /** Entries of a tree in the shape GitHub lists them. */
  private listTree(snapshot: Snapshot, recursive: boolean): any[] {
    const items: any[] = [];
    const dirs = new Set<string>();
    const paths = Array.from(snapshot.keys()).sort();
    for (const path of paths) {
      const entry = snapshot.get(path) as Entry;
      const parts = path.split('/');
      const limit = recursive ? parts.length - 1 : Math.min(1, parts.length - 1);
      for (let depth = 1; depth <= limit; depth++) {
        const dir = parts.slice(0, depth).join('/');
        if (!dirs.has(dir)) {
          dirs.add(dir);
          const sub: Snapshot = new Map();
          snapshot.forEach((e, p) => {
            if (p.startsWith(dir + '/')) {
              sub.set(p.slice(dir.length + 1), e);
            }
          });
          items.push({path: dir, mode: '040000', type: 'tree', sha: this.putTree(sub)});
        }
      }
      if (recursive || parts.length === 1) {
        const item: any = {path, mode: entry.mode, type: entry.type, sha: entry.sha};
        if (entry.type === 'blob') {
          item.size = (this.blobs.get(entry.sha) as Buffer).length;
        }
        items.push(item);
      }
    }
    return items;
  }

  private route(request: HttpRequest, url: URL): HttpResponse {
    const method = request.method;
    const headers = request.headers ?? {};
    const auth = headers.Authorization;
    if (auth !== undefined && auth !== 'Bearer ' + this.token) {
      return json(401, {message: 'Bad credentials'});
    }
    const base = '/repos/' + this.owner + '/' + this.repo;
    const pathname = decodeURI(url.pathname);
    if (this.hidden || auth === undefined || (pathname !== base && !pathname.startsWith(base + '/'))) {
      return json(404, {message: 'Not Found'});
    }
    const rest = pathname.slice(base.length);
    const body = request.text !== undefined ? JSON.parse(request.text) : undefined;

    if (rest === '' && method === 'GET') {
      return json(200, {
        name: this.repo,
        full_name: this.owner + '/' + this.repo,
        private: true,
        default_branch: this.defaultBranch,
        permissions: {admin: false, push: this.canPush, pull: true},
      });
    }

    if (rest === '/branches' && method === 'GET') {
      const list = Array.from(this.refs.entries()).map(([name, sha]) => ({name, commit: {sha}}));
      return json(200, list.slice(0, Number(url.searchParams.get('per_page') ?? 30)));
    }

    if (rest.startsWith('/git/ref/heads/') && method === 'GET') {
      if (this.isEmpty()) {
        return this.emptyAnswer();
      }
      const branch = rest.slice('/git/ref/heads/'.length);
      const sha = this.refs.get(branch);
      if (!sha) {
        return json(404, {message: 'Not Found'});
      }
      return json(200, {ref: 'refs/heads/' + branch, object: {type: 'commit', sha}});
    }

    if (rest.startsWith('/git/commits/') && method === 'GET') {
      const sha = rest.slice('/git/commits/'.length);
      const commit = this.commits.get(sha);
      if (!commit) {
        return json(404, {message: 'Not Found'});
      }
      return json(200, {
        sha,
        message: commit.message,
        tree: {sha: commit.tree},
        parents: commit.parents.map(p => ({sha: p})),
      });
    }

    if (rest.startsWith('/git/trees/') && method === 'GET') {
      const sha = rest.slice('/git/trees/'.length);
      const snapshot = this.trees.get(sha);
      if (!snapshot) {
        return json(404, {message: 'Not Found'});
      }
      const recursive = url.searchParams.has('recursive');
      const items = this.listTree(snapshot, recursive);
      const limit = recursive ? this.truncateAbove : this.truncateFolderAbove;
      if (items.length > limit) {
        return json(200, {sha, tree: items.slice(0, limit), truncated: true});
      }
      return json(200, {sha, tree: items, truncated: false});
    }

    if (rest.startsWith('/git/blobs/') && method === 'GET') {
      const sha = rest.slice('/git/blobs/'.length);
      const blob = this.blobs.get(sha);
      if (!blob) {
        return json(404, {message: 'Not Found'});
      }
      if ((headers.Accept ?? '').indexOf('raw') !== -1) {
        return {
          status: 200,
          headers: {'content-type': 'application/vnd.github.raw+json'},
          text: request.responseType === 'base64' ? '' : blob.toString('utf8'),
          base64: request.responseType === 'base64' ? blob.toString('base64') : '',
        };
      }
      return json(200, {sha, size: blob.length, encoding: 'base64', content: blob.toString('base64')});
    }

    if (!this.canPush && method !== 'GET') {
      return json(403, {message: 'Resource not accessible by personal access token'});
    }

    if (rest === '/git/blobs' && method === 'POST') {
      if (this.isEmpty()) {
        return json(409, {message: 'Git Repository is empty.'});
      }
      if (body.encoding !== 'base64') {
        return json(422, {message: 'Only base64 is expected in these tests'});
      }
      return json(201, {sha: this.putBlob(Buffer.from(body.content, 'base64'))});
    }

    if (rest === '/git/trees' && method === 'POST') {
      if (this.isEmpty()) {
        return json(409, {message: 'Git Repository is empty.'});
      }
      let snapshot: Snapshot = new Map();
      if (body.base_tree) {
        const baseTree = this.trees.get(body.base_tree);
        if (!baseTree) {
          return json(422, {message: 'base_tree is not a valid tree oid'});
        }
        snapshot = new Map(baseTree);
      }
      for (const item of body.tree as any[]) {
        if (item.sha === null) {
          if (!snapshot.has(item.path)) {
            return json(422, {message: 'GitRPC::BadObjectState'});
          }
          snapshot.delete(item.path);
        } else {
          if (!this.blobs.has(item.sha)) {
            return json(422, {message: 'tree.sha ' + item.sha + ' is not a valid blob'});
          }
          snapshot.set(item.path, {sha: item.sha, mode: item.mode, type: 'blob'});
        }
      }
      const sha = this.putTree(snapshot);
      return json(201, {sha, tree: this.listTree(snapshot, false), truncated: false});
    }

    if (rest === '/git/commits' && method === 'POST') {
      if (!this.trees.has(body.tree)) {
        return json(422, {message: 'Tree SHA does not exist'});
      }
      for (const parent of body.parents as string[]) {
        if (!this.commits.has(parent)) {
          return json(422, {message: 'Parent SHA does not exist or is not a commit object'});
        }
      }
      const sha = this.putCommit(body.tree, body.parents, body.message);
      return json(201, {sha, message: body.message, tree: {sha: body.tree}});
    }

    if (rest.startsWith('/git/refs/heads/') && method === 'PATCH') {
      if (this.beforeRefUpdate) {
        const hook = this.beforeRefUpdate;
        this.beforeRefUpdate = null;
        hook();
      }
      const branch = rest.slice('/git/refs/heads/'.length);
      const current = this.refs.get(branch);
      if (!current) {
        return json(422, {message: 'Reference does not exist'});
      }
      if (!this.commits.has(body.sha)) {
        return json(422, {message: 'Object does not exist'});
      }
      if (!body.force && !this.isAncestor(current, body.sha)) {
        return json(422, {message: 'Update is not a fast forward'});
      }
      this.refs.set(branch, body.sha);
      return json(200, {ref: 'refs/heads/' + branch, object: {type: 'commit', sha: body.sha}});
    }

    if (rest.startsWith('/contents/') && method === 'PUT') {
      const path = rest.slice('/contents/'.length);
      const branch = body.branch ?? this.defaultBranch;
      const snapshot = this.snapshotAt(branch);
      const existing = snapshot.get(path);
      if (existing && body.sha !== existing.sha) {
        return json(422, {message: 'Invalid request.\n\n"sha" wasn\'t supplied.'});
      }
      const content = Buffer.from(body.content, 'base64');
      const blobSha = this.putBlob(content);
      snapshot.set(path, {sha: blobSha, mode: '100644', type: 'blob'});
      const head = this.refs.get(branch);
      const commit = this.putCommit(this.putTree(snapshot), head ? [head] : [], body.message);
      this.refs.set(branch, commit);
      return json(existing ? 200 : 201, {
        content: {name: path.split('/').pop(), path, sha: blobSha, size: content.length},
        commit: {sha: commit},
      });
    }

    return json(404, {message: 'Not Found'});
  }
}
