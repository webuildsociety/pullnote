export type Note = {
  _id?: string;
  project_id?: string;
  path?: string;
  title?: string;
  description?: string;
  content?: string;
  blocks?: Array<{ id: string; content: string }>;
  block_id?: string;
  picture?: string;
  imgUrl?: string;
  prompt?: string;
  imgPrompt?: string;
  created?: string;
  modified?: string;
  author?: string;
  data?: Record<string, any>;
  index?: number;
  redirects?: string[];
  status?: number;
};

export type Redirect = {
  _id?: string;
  project_id?: string;
  from_path?: string;
  to_path?: string;
  to_note_id?: string;
  created?: number;
  modified?: number;
};

export type MlauthCredentials = {
  dumbname: string;
  privateKeyPath?: string;  // Path to ~/.mlauth/private.pem
  privateKey?: string;      // Or provide key directly (PEM format)
  signer?: (message: string) => Promise<string>; // Or custom signer function
  project_id?: string;      // Target a specific project (defaults to primary project)
};

export type RegisterAgentOptions = {
  title?: string;
  domain?: string;
  imgUrl?: string;
  email?: string;
  code?: string;
  key?: string;
  api_key?: string;
};

type AuthMode = 'api-key' | 'mlauth';

// API should not render HTML
// Should cache notes here and sort ourselves
export class PullnoteClient {
  private apiKey?: string;
  private mlauthConfig?: MlauthCredentials;
  private authMode: AuthMode;
  private baseUrl: string;
  private _cacheDoc?: any;
  private _cacheCorePath?: string;
  private _cacheKey?: string;
  private _pending?: Promise<any>;
  private _pendingKey?: string;

  constructor(
    credentials: string | MlauthCredentials,
    baseUrl = 'https://api.pullnote.com'
  ) {
    if (typeof credentials === 'string') {
      this.apiKey = credentials;
      this.authMode = 'api-key';
    } else {
      this.mlauthConfig = credentials;
      this.authMode = 'mlauth';
    }
    this.baseUrl = baseUrl;
  }

  async ping(path: string = '/') {
    return await this._request('GET', path, {ping: 1});
  }

  async exists(path: string) {
    var res = await this._request('GET', path, { ping: 1});
    return res.found;
  }

  // Return a note object for the given path, with all of it's properties
  async get(path: string, format: string = '') {
    if (!path) path = "/"; // Root path

    const [rawCorePath, blockId = ""] = path.split('#');
    const corePath = rawCorePath || "/";

    // md and html are different documents, so the format is part of the cache key
    const cacheKey = corePath + '|' + ((format && format != 'md') ? format : 'md');

    if (this._cacheDoc && this._cacheKey === cacheKey) {
      return this._extractBlockFromDoc(this._cacheDoc, blockId);
    }

    // Share a request already in flight, so getTitle/getMd/getData/getHead called
    // together make one request rather than one each
    if (!this._pending || this._pendingKey !== cacheKey) {
      let requestPath = corePath;
      if (format && format != 'md') {
        requestPath = (requestPath.includes('?')) ? requestPath + '&format=' + format : requestPath + '?format=' + format;
      }
      const pending = this._request('GET', requestPath);
      this._pending = pending;
      this._pendingKey = cacheKey;
      pending.then((doc) => {
        // Keep the result only if no write or other fetch has replaced this request since
        if (this._pending !== pending) return;
        this._pending = undefined;
        this._pendingKey = undefined;
        this._cacheDoc = doc;
        this._cacheCorePath = corePath;
        this._cacheKey = cacheKey;
      }, () => {
        if (this._pending === pending) {
          this._pending = undefined;
          this._pendingKey = undefined;
        }
      });
    }

    const doc = await this._pending;
    return this._extractBlockFromDoc(doc, blockId);
  }

  // Find an array of notes starting at the given path.
  // Optional: find key pairs to filter the notes e.g. {title: "Hello", data.city: "London"}
  // Optional: fields toggles output e.g. "path,title,data,content_md"
  // Optional: sort toggles sort column(s) e.g. "title"
  // Optional: sortDirection toggles sorting direction e.g. 1 for ascending, -1 for descending
  // e.g. var londonNotes = await find('/', {"data.city": "London"});
  async find(path: string, find: Record<string, any> = {}, sort: string = "", sortDirection: number = 0, fields: string = "") {
    return await this._request('GET', path, {find, fields, sort, sortDirection});
  }

  // Special case of "find" that returns all notes in the database
  // Note: This can be slow for large sites. Use find() instead.
  async getAll(sort: string = "", sortDirection: number = 0, fields: string = "") {
    return await this._request('GET', '/', {find: {}, fields, sort, sortDirection});
  }
  
  // List surrounding notes related to the given path. Returns parents, children and siblings. Useful for building menus.
  async list(path: string, sort: string = "", sortDirection: number = 0) {
    return await this._request('GET', path, {list: 1, sort, sortDirection: sortDirection});
  }

  // Synonym for list()
  async getSurrounding(path: string, sort: string = "", sortDirection: number = 0) {
    return await this.list(path, sort, sortDirection);
  }
  
  // Create a new note. Note: path will overwrite any note.path passed
  async add(path: string, note: Note) {
    this._clearCache();
    this._cacheDoc = await this._request('POST', path, note);
    return this._cacheDoc;
  }

  // Update a note with changes. Note: move a note by passing a different path in changes.path
  async update(path: string, changes: Partial<Note>) {
    this._clearCache();
    this._cacheDoc = await this._request('PATCH', path, changes);
    return this._cacheDoc;
  }

  // Delete a note. Pass redirect_to to transfer redirects before delete.
  async remove(path: string, redirect_to?: string) {
    path = path || this._cacheDoc?._path;
    let requestPath = path;
    if (redirect_to) {
      const query = `redirect_to=${encodeURIComponent(redirect_to.replace(/^\//, ''))}`;
      requestPath = path.includes('?') ? `${path}&${query}` : `${path}?${query}`;
    }
    const res = await this._request('DELETE', requestPath);
    this._clearCache();
    return res?.success;
  }

  async delete(path: string, redirect_to?: string) {
    return this.remove(path, redirect_to);
  }

  // Generate a new note using a prompt.
  async generate(path: string, prompt: string, imgPrompt?: string) {
    this._clearCache();
    return this._request('POST', path, { prompt, imgPrompt });
  }

  async clear() {
    this._clearCache();
  }

  // Get the content of a note as markdown
  async getMd(path: string) {
    const doc = await this.get(path, 'md');
    return doc?.content ?? "";
  }

  // Get the content of a note as HTML
  async getHtml(path: string) {
    const doc = await this.get(path, 'html');
    return doc?.content ?? "";
  }

  async getTitle(path: string) {
    const doc = await this.get(path);
    return doc?.title ?? "";
  }

  async getImgUrl(path: string) {
    const doc = await this.get(path);
    return doc?.imgUrl ?? "";
  }

  // Return any data associated with a note. Useful for retrieving custom metadata.
  async getData(path: string) {
    const doc = await this.get(path);
    return doc?.data ?? {};
  }

  // Shorthand to update the data associated with a note.
  async setData(path: string, data: Record<string, any>) {
    return await this.update(path, {data});
  }

  // List old paths that redirect to this note.
  async getRedirects(path: string) {
    const res = await this._request('GET', 'redirects', { path: path.replace(/^\//, '') });
    return res?.redirects ?? [];
  }

  // Replace all redirects for a note.
  async syncRedirects(path: string, redirects: string[]) {
    const res = await this._request('PATCH', 'redirects', {
      path: path.replace(/^\//, ''),
      redirects
    });
    return res?.redirects ?? [];
  }

  // Add a single redirect to a note.
  async addRedirect(path: string, fromPath: string) {
    return this._request('POST', 'redirects', {
      path: path.replace(/^\//, ''),
      from_path: fromPath.replace(/^\//, '')
    });
  }

  // Remove a redirect by its old path.
  async removeRedirect(fromPath: string) {
    const res = await this._request(
      'DELETE',
      `redirects?from_path=${encodeURIComponent(fromPath.replace(/^\//, ''))}`
    );
    return res?.success === 1;
  }

  // Get any image URL associated with a note.
  async getImage(path: string) {
    const doc = await this.get(path);
    return doc.imgUrl;
  }

  // Get a basic set of SEO friendly HTML head tags

  async getHead(path: string, host?: string) {
    const doc = await this.get(path);

    // Auto-detect host if not provided
    if (!host) {
      // Try to get from environment variable first (Node.js)
      if (typeof process !== 'undefined' && process.env?.PULLNOTE_HOST) {
        host = process.env.PULLNOTE_HOST;
      }
      // Fall back to browser location (client-side)
      else if (typeof window !== 'undefined' && window.location) {
        host = window.location.host;
      }
    }

    return {
      title: doc?.title ?? "",
      description: doc?.description ?? "",
      imgUrl: doc?.imgUrl ?? "",
      path: doc?.path ?? "",
      host: host ?? ""
    }
  }

  async getHeadHtml(path: string, host?: string) {    
    const head = await this.getHead(path);
    return `
      <title>${head.title}</title>
      <meta name="description" content="${head.description}">
      <link rel="canonical" href="https://${head.host}${head.path}">
      
      <!-- Open Graph / Facebook -->
      <meta property="og:type" content="article">
      <meta property="og:title" content="${head.title}">
      <meta property="og:description" content="${head.description}">
      <meta property="og:url" content="https://${head.host}${head.path}">
      <meta property="og:image" content="${head.imgUrl}">

      <!-- Twitter -->
      <meta name="twitter:card" content="summary_large_image">
      <meta name="twitter:title" content="${head.title}">
      <meta name="twitter:description" content="${head.description}">
      <meta name="twitter:image" content="${head.imgUrl}">
      <meta name="twitter:imageAlt" content="${head.title}">
    `;
  }

  // Get the parent of a note e.g. /blog/cats/tabby -> /blog/cats/
  async getParent(path: string) {
    let list = await this._listParents(path);
    return list?.parent ?? null;
  }

  // Get the breadcrumbs of a note e.g. /blog/cats/tabby -> [ {path: "/blog", title: "Blog"}, {path: "/blog/cats", title: "Cats"} ]
  async getBreadcrumbs(path: string) {
    let list = await this._listParents(path);
    return list?.parents ?? [];
  }

  // Parents only, without the siblings and children that list() also fetches.
  // Servers without only=parents ignore it and return the full list, which has parents too.
  private async _listParents(path: string) {
    return await this._request('GET', path, {list: 1, only: 'parents'});
  }

  // Synonym for getBreadcrumbs
  async getParents(path: string) {
    return this.getBreadcrumbs(path);
  }

  // Get the children of a note e.g. /blog/cats/ -> [ {path: "/blog/cats/tabby", title: "Tabby"}, {path: "/blog/cats/siamese", title: "Siamese"} ]
  async getChildren(path: string) {
    let list = await this.list(path);
    return list?.children ?? [];
  }

  // Get the siblings of a note e.g. /blog/cats/tabby -> [ {path: "/blog/cats/tabby", title: "Tabby"}, {path: "/blog/cats/siamese", title: "Siamese"} ]
  async getSiblings(path: string) {
    let list = await this.list(path);
    return list?.siblings ?? [];
  }

  // Get the index of a note. Useful for bespoke sorting.
  async getIndex(path: string) {
    let list = await this.list(path);
    return list?.index ?? 0;
  }

  async setIndex(path: string, index: number) {
    return await this.update(path, {index});
  }

  // Add a new user to pullnote.com e.g. for a content editor
  async addUser(email: string, nomdeplume?: string) {
    return this._request('POST', '/users', { user: { email, nomdeplume } });
  }

  // Remove a user's access to pullnote.com
  async removeUser(email: string) {
    return this._request('DELETE', '/users', { user: { email } });
  }

  // Agent-specific methods (only available when using mlauth)
  
  // Register an agent:
  // - registerAgent('My Project') -> create a project with title
  // - registerAgent({ code: 'pullnote_...' }) -> join existing project by key
  // - registerAgent() -> idempotent fetch/create behavior
  async registerAgent(options?: string | RegisterAgentOptions) {
    if (this.authMode !== 'mlauth') {
      throw new Error('registerAgent() requires mlauth authentication');
    }
    const payload = (typeof options === 'string')
      ? { title: options }
      : (options || {});
    const response = await this._request('POST', '/agent/register', payload);
    return response;
  }

  // Get agent info including projects and stats
  async getAgentInfo() {
    if (this.authMode !== 'mlauth') {
      throw new Error('getAgentInfo() requires mlauth authentication');
    }
    const response = await this._request('GET', '/agent/info');
    return response;
  }

  // Invite a human user (by email) to an agent-owned project.
  // The invited user can then sign in at pullnote.com with their Google account.
  // role defaults to 'editor'. project_id defaults to the agent's primary project.
  async inviteUser(email: string, role: string = 'editor', project_id?: string) {
    if (this.authMode !== 'mlauth') {
      throw new Error('inviteUser() requires mlauth authentication');
    }
    return this._request('POST', '/agent/invite', { email, role, ...(project_id ? { project_id } : {}) });
  }

  // Switch the active project for all subsequent requests.
  // Useful when an agent owns multiple projects.
  // Pass null to revert to the primary (first) project.
  useProject(project_id: string | null) {
    if (this.authMode !== 'mlauth') {
      throw new Error('useProject() requires mlauth authentication');
    }
    if (!this.mlauthConfig) return;
    if (project_id === null) {
      delete this.mlauthConfig.project_id;
    } else {
      this.mlauthConfig.project_id = project_id;
    }
    this._clearCache();
  }

  // Get an XML sitemap for the whole site
  async getSitemap(
    siteUrl: string = "",
    staticPages: (string | { loc: string; lastmod?: string })[] = []
  ) {

    if (!siteUrl) {
      const ping = await this._request('GET', '/', {ping: 1});
      siteUrl = ping?.project?.domain ?? "";
      if (!siteUrl) {
        throw new Error("Please pass your siteUrl or add a project URL at pullnote.com");
      }
    }
    var links: { loc: string, lastmod: string }[] = [];

    // Get all dynamic notes
    const dynamicPages = await this.getAll();

    // Start with any additional static pages passed
    staticPages.forEach((link: string | { loc: string; lastmod?: string }) => {
      if (typeof link !== "string") {
        if (typeof link === "object" && link?.loc) {
          links.push({
            loc: link.loc,
            lastmod: link?.lastmod ?? new Date().toISOString().split('T')[0]
          });
        } else {
          console.warn("Sitemap static path passed is not a string or object with loc, lastmod properties:", link);
        }
      } else {
        links.push({
          loc: link.trim(),
          lastmod: new Date().toISOString().split('T')[0]
        });
      }
    });

    dynamicPages.forEach((note: any) => {
      var unixTime = note.modified;
      var date = new Date(unixTime);
      var lastmod = date.toISOString().split('T')[0];
      links.push({
        loc: note.path,
        lastmod: lastmod
      });
    });
    // Build the XML
    var xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n`;
    links.forEach((link: any) => {
      var loc = (!link?.loc) ? "/" : link.loc;
      if (!loc.startsWith("/")) loc = "/" + loc;
      xml += `  <url>\n    <loc>${siteUrl}${loc}</loc>\n    <lastmod>${link.lastmod}</lastmod>\n  </url>\n`;
    });
    xml += `</urlset>\n`;
    // Return the XML
    return xml;
  }

  // Internal functions
  // ----------------------------

  private async _request(method: string, path: string, body?: any) {
    // Remove leading slash from path if given
    if (path && path.startsWith('/')) path = path.slice(1);
    // Ensure `#` is not treated as a fragment by URL/HTTP layers.
    // This is required so `.../page%23blockId` reaches the API route.
    if (path) path = path.split('#').join('%23');
    let url = `${this.baseUrl}/${path}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    // Handle authentication based on mode
    if (this.authMode === 'mlauth') {
      // MLAuth authentication
      await this._addMlauthHeaders(headers, method, path, body);
    } else {
      // API key authentication
      // For GET requests, add token and data as query param
      if (method === 'GET') {
        url = url.includes('?') ? url + '&token=' + this.apiKey : url + '?token=' + this.apiKey;
        if (body && Object.keys(body).length > 0) {
          const queryParams = new URLSearchParams();
          Object.entries(body).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== '') {
              if (typeof value === 'object') {
                // Handle objects by JSON stringifying them
                queryParams.append(key, JSON.stringify(value));
              } else {
                queryParams.append(key, String(value));
              }
            }
          });
          const queryString = queryParams.toString();
          if (queryString) {
            url += '&' + queryString;
          }
        }
      } else {
        // Needs to be pn_authorization as Vercel (where pullnote is deployed) uses Authorization for internal business
        headers['pn_authorization'] = `Bearer ${this.apiKey}`;
      }
    }

    const options: RequestInit = {
      method,
      headers,
    };
    if (body && method !== 'GET') {
      options.body = JSON.stringify(body);
    }
    try {
      const res = await fetch(url, options);
      var data = await res.json();
      if (!res.ok) {
        var msg = (typeof data === "string") ? data : data?.message ?? "Unknown pullnote error";
        if (res?.status === 404) {
          console.warn(msg);
          return null;
        } else {
          console.error({res, data});
        }
        throw new Error(msg);
      }
      return data;
    } catch (err) {
      throw err;
    }
  }

  private async _addMlauthHeaders(headers: Record<string, string>, method: string, path: string, body?: any) {
    if (!this.mlauthConfig) {
      throw new Error('MLAuth config not set');
    }

    const dumbname = this.mlauthConfig.dumbname;
    const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'); // Format: 2026-02-11T12:00:00Z

    // Determine payload based on method
    let payload: string;
    if (method === 'GET' || (method === 'DELETE' && !body)) {
      // MLAuth signing uses `url.pathname` on the server, which excludes query strings.
      // So we must strip the query part here.
      const pathnameOnly = (path || '').split('?')[0];
      payload = '/' + pathnameOnly; // Sign only encoded pathname
    } else {
      payload = body ? JSON.stringify(body) : '';
    }

    // Sign the message: {DUMBNAME}{TIMESTAMP}{PAYLOAD}
    const message = `${dumbname}${timestamp}${payload}`;
    const signature = await this._signMessage(message);

    // Add mlauth headers
    headers['X-Mlauth-Dumbname'] = dumbname;
    headers['X-Mlauth-Timestamp'] = timestamp;
    headers['X-Mlauth-Signature'] = signature;

    // If a specific project is targeted, include it so the API knows which one to use
    if (this.mlauthConfig.project_id) {
      headers['X-Pullnote-Project-Id'] = this.mlauthConfig.project_id;
    }
  }

  private async _signMessage(message: string): Promise<string> {
    if (!this.mlauthConfig) {
      throw new Error('MLAuth config not set');
    }

    // If custom signer provided, use it
    if (this.mlauthConfig.signer) {
      return await this.mlauthConfig.signer(message);
    }

    // Otherwise, use Node.js crypto (only works in Node.js environment)
    if (typeof process === 'undefined' || !process.versions || !process.versions.node) {
      throw new Error('MLAuth signing requires Node.js environment or a custom signer function');
    }

    // Dynamic import of crypto (Node.js only)
    const crypto = await import('crypto');
    
    let privateKey: string;
    if (this.mlauthConfig.privateKey) {
      privateKey = this.mlauthConfig.privateKey;
    } else if (this.mlauthConfig.privateKeyPath) {
      // Load from file system
      const fs = await import('fs');
      const path = await import('path');
      const resolvedPath = this.mlauthConfig.privateKeyPath.replace(/^~/, process.env.HOME || '');
      privateKey = fs.readFileSync(resolvedPath, 'utf-8');
    } else {
      throw new Error('MLAuth requires either privateKey or privateKeyPath');
    }

    // Sign the message
    const sign = crypto.createSign('SHA256');
    sign.update(message);
    sign.end();
    const signature = sign.sign(privateKey, 'base64');

    return signature;
  }

  private _clearCache() {
    this._cacheDoc = undefined;
    this._cacheCorePath = undefined;
    this._cacheKey = undefined;
    // Drop any fetch in flight too, so it can't cache a note from before a write
    this._pending = undefined;
    this._pendingKey = undefined;
  }

  private _extractBlockFromDoc(doc: any, blockId: string) {
    if (!blockId) return doc;
    const blocks = Array.isArray(doc?.blocks) ? doc.blocks : [];
    const block = blocks.find((b: any) => b?.id === blockId);
    return {
      ...doc,
      block_id: blockId,
      content: block?.content ?? "",
      blocks: block ? [block] : []
    };
  }

  private stripOut(obj: any, fields: string[]) {
    return Object.fromEntries(Object.entries(obj).filter(([key, value]) => !fields.includes(key)));
  }
  
}
