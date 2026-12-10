/**
 * @description mock services for the end-to-end tests, in one process:
 *
 * - an OpenID Connect provider (`/.well-known/openid-configuration`,
 *   `/oidc/authorize`, `/oidc/token`, `/oidc/userinfo`, `/oidc/jwks`,
 *   `/oidc/logout`, `/oidc/revoke`) that logs in the test user without a
 *   form; the app uses PKCE and validates the signed ID token against the
 *   JWKS, so the provider signs real RS256 JWTs. Revoked refresh tokens
 *   get 400 `invalid_grant`, as at a real provider;
 * - a service registry (`/ga4gh/registry/v1/services`);
 * - a WES service (`/ga4gh/wes/v1/...`), a TES service
 *   (`/ga4gh/tes/v1/...`) and a tool registry (`/ga4gh/trs/v2/...`, read
 *   by the app's server: one CWL tool version with an I/O Schema, the
 *   word count example of the GA4GH I/O Schema, `word-count.schema.json`)
 *   over `https` with a self-signed certificate,
 *   which the browser calls directly, as with real services, and which
 *   allow the app's origin (CORS); a WES and a TES service below
 *   `/no-cors/` that allow no browser (no CORS headers), as services
 *   behind a gateway, which the app hides; a WES and a TES service below
 *   `/failing/` whose preflights fail (`503`, `500`), which the app shows
 *   greyed out; a WES service below `/down/` whose service info fails
 *   (`503`), which the app shows greyed out, too; and a WES and a TES
 *   service below `/no-answer/` that close the connection of preflights,
 *   which the app offers;
 * - `/mock/requests`, `/mock/tes-requests` and `/mock/reset` to inspect and
 *   clear the requests that the WES and TES services received;
 * - `/mock/refresh` to set how the provider answers refresh token grants
 *   (`RefreshMode` in `e2e/settings.ts`): an error status and `error`,
 *   a delay, and the rotation of refresh tokens; `/mock/reset` restores
 *   normal answers.
 *
 * The registry and the login provider listen on `MOCK_HTTP_PORT`, the WES
 * and TES services on `MOCK_HTTPS_PORT`. The certificate goes to `MOCK_CERT_DIR`;
 * the app trusts it through `NODE_EXTRA_CA_CERTS`. Run with `bun`.
 */
import { execFileSync } from "node:child_process";
import {
    createHash,
    generateKeyPairSync,
    randomUUID,
    sign,
    X509Certificate,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import {
    createServer,
    type IncomingMessage,
    type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { join } from "node:path";
import {
    appURL,
    client,
    mockHttpPort,
    mockHttpsPort,
    type RefreshMode,
    remoteOrigin,
    type TesRequest,
    type WesRequest,
} from "../settings";

const httpPort = Number(process.env.MOCK_HTTP_PORT ?? mockHttpPort);
const httpsPort = Number(process.env.MOCK_HTTPS_PORT ?? mockHttpsPort);
const appOrigin = process.env.MOCK_APP_ORIGIN ?? appURL;
const certDir = process.env.MOCK_CERT_DIR ?? "e2e/.certs";

const clientId = client.id;
const clientSecret = client.secret;

const issuer = `http://127.0.0.1:${httpPort}`;

/** Signing key of the mock provider's ID tokens */
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
});

function b64url(input: Buffer | string) {
    return Buffer.from(input).toString("base64url");
}

/** A signed ID token (RS256) with the claims the app validates */
function idToken(claims: Record<string, unknown>) {
    const header = b64url(
        JSON.stringify({ alg: "RS256", kid: "mock", typ: "JWT" }),
    );
    const payload = b64url(JSON.stringify(claims));
    const signature = sign(
        "RSA-SHA256",
        Buffer.from(`${header}.${payload}`),
        privateKey,
    );
    return `${header}.${payload}.${b64url(signature)}`;
}

/** The test user, whose claims the user info returns; the `groups` claim
 * puts the user in the compute tier of the app */
const user = {
    sub: "alice@lifescience-ri.eu",
    name: "Alice Example",
    email: "alice@example.org",
    groups: ["compute"],
};

const wesUrl = `https://127.0.0.1:${httpsPort}/ga4gh/wes/v1`;
/** Path of the mock storage of run files */
const storagePrefix = "/storage/";
const tesUrl = `https://127.0.0.1:${httpsPort}/ga4gh/tes/v1`;
const trsUrl = `https://127.0.0.1:${httpsPort}/ga4gh/trs/v2`;
/** Prefix of the services that allow no browser (no CORS) */
const noCorsPrefix = "/no-cors";
/** Prefix of the services whose preflights fail for now */
const failingPrefix = "/failing";
/** Prefix of the services that don't answer preflights */
const noAnswerPrefix = "/no-answer";
/** Prefix of a WES service whose service info fails */
const downPrefix = "/down";
const wordCountSchema: unknown = JSON.parse(
    readFileSync(join(import.meta.dirname, "word-count.schema.json"), "utf8"),
);

/** Entries of the registry: the WES service, and entries the app drops */
const services = [
    {
        id: "mock-wes",
        name: "Mock WES",
        type: { group: "org.ga4gh", artifact: "wes", version: "1.1.0" },
        organization: { name: "Mock organization", url: "https://example.org" },
        url: wesUrl,
        version: "1.0.0",
        environment: "test",
        description: "WES service of the end-to-end tests",
        contactUrl: "mailto:test@example.org",
        documentationUrl: "https://example.org",
        createdAt: "2026-11-01T00:00:00Z",
        updatedAt: "2026-11-01T00:00:00Z",
    },
    {
        id: "plain-wes",
        name: "Plain WES",
        type: { group: "org.ga4gh", artifact: "wes", version: "1.1.0" },
        url: `http://127.0.0.1:${httpPort}/ga4gh/wes/v1`,
    },
    {
        id: "mock-tes",
        name: "Mock TES",
        type: { group: "org.ga4gh", artifact: "tes", version: "1.1.0" },
        organization: { name: "Mock organization", url: "https://example.org" },
        url: tesUrl,
    },
    {
        id: "mock-trs",
        name: "Mock TRS",
        type: { group: "org.ga4gh", artifact: "trs", version: "2.0.1" },
        url: trsUrl,
    },
    {
        id: "no-cors-wes",
        name: "Internal WES",
        type: { group: "org.ga4gh", artifact: "wes", version: "1.1.0" },
        url: `https://127.0.0.1:${httpsPort}${noCorsPrefix}/ga4gh/wes/v1`,
    },
    {
        id: "no-cors-tes",
        name: "Internal TES",
        type: { group: "org.ga4gh", artifact: "tes", version: "1.1.0" },
        url: `https://127.0.0.1:${httpsPort}${noCorsPrefix}/ga4gh/tes/v1`,
    },
    {
        id: "failing-wes",
        name: "Failing WES",
        type: { group: "org.ga4gh", artifact: "wes", version: "1.1.0" },
        url: `https://127.0.0.1:${httpsPort}${failingPrefix}/ga4gh/wes/v1`,
    },
    {
        id: "failing-tes",
        name: "Failing TES",
        type: { group: "org.ga4gh", artifact: "tes", version: "1.1.0" },
        url: `https://127.0.0.1:${httpsPort}${failingPrefix}/ga4gh/tes/v1`,
    },
    {
        id: "down-wes",
        name: "Down WES",
        type: { group: "org.ga4gh", artifact: "wes", version: "1.1.0" },
        url: `https://127.0.0.1:${httpsPort}${downPrefix}/ga4gh/wes/v1`,
    },
    {
        id: "no-answer-wes",
        name: "Silent WES",
        type: { group: "org.ga4gh", artifact: "wes", version: "1.1.0" },
        url: `https://127.0.0.1:${httpsPort}${noAnswerPrefix}/ga4gh/wes/v1`,
    },
    {
        id: "no-answer-tes",
        name: "Silent TES",
        type: { group: "org.ga4gh", artifact: "tes", version: "1.1.0" },
        url: `https://127.0.0.1:${httpsPort}${noAnswerPrefix}/ga4gh/tes/v1`,
    },
    {
        id: "plain-tes",
        name: "Plain TES",
        type: { group: "org.ga4gh", artifact: "tes", version: "1.1.0" },
        url: `http://127.0.0.1:${httpPort}/ga4gh/tes/v1`,
    },
];

const serviceInfo = {
    id: "mock-wes",
    name: "Mock WES",
    type: { group: "org.ga4gh", artifact: "wes", version: "1.1.0" },
    organization: { name: "Mock organization", url: "https://example.org" },
    version: "1.0.0",
    // CWL, and NVFLARE as the NVFlare hub's WES offers it
    workflow_type_versions: {
        CWL: { workflow_type_version: ["v1.2"] },
        NVFLARE: { workflow_type_version: ["2.9"] },
    },
    supported_wes_versions: ["1.1.0"],
    supported_filesystem_protocols: ["https"],
    workflow_engine_versions: { cwltool: "3.1" },
    default_workflow_engine_parameters: [],
    system_state_counts: {},
    auth_instructions_url: "https://example.org/auth",
    tags: {},
};

/** Logins that the app hasn't exchanged yet: code → redirect URI, nonce
 * and PKCE challenge, which the token request must match */
const codes = new Map<
    string,
    { redirect: string; nonce: string | null; challenge: string | null }
>();
/** Access tokens that the provider issued */
const accessTokens = new Set<string>();
/** Refresh tokens that the app revoked at logout, or that a refresh used
 * while refresh tokens rotate */
const revokedRefreshTokens = new Set<string>();
/** How the provider answers refresh token grants (`/mock/refresh`) */
let refreshMode: RefreshMode = {};
/** Runs that the WES service accepted */
/** Runs of the mock WES service: what `GET /runs/{id}` answers */
type MockRun = {
    run_id: string;
    state: string;
    request?: Record<string, unknown>;
    outputs?: unknown;
    run_log?: Record<string, unknown>;
    task_logs?: Record<string, unknown>[];
};
const runs: MockRun[] = [];
/** States in which a run has ended: before, its logs aren't there yet */
const finalStates = [
    "COMPLETE",
    "EXECUTOR_ERROR",
    "SYSTEM_ERROR",
    "CANCELED",
    "PREEMPTED",
];

/** Size limit of the inline mode of the run-files route */
const inlineMaxBytes = 2 * 1024 * 1024;

/** A pixel, as a `data:` URL */
const pixel =
    "data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==";

/**
 * An HTML report that names remote resources in all the ways that load
 * without scripts (images, a responsive image, a background, a style
 * sheet, a font, a preload, a frame), loosens the policy by a `<meta>` of
 * its own, and has an inline style and a `data:` image, which previews
 * still show
 * @param runId ID of the run
 * @returns The report
 */
function remoteReport(runId: string): string {
    const remote = (name: string) => `${remoteOrigin}/${name}`;
    return [
        "<!doctype html><html><head>",
        `<meta http-equiv="Content-Security-Policy" content="default-src *; img-src *">`,
        `<link rel="stylesheet" href="${remote("style.css")}">`,
        `<link rel="preload" as="image" href="${remote("preload.png")}">`,
        `<link rel="prefetch" href="${remote("prefetch.png")}">`,
        `<style>@font-face{font-family:r;src:url(${remote("font.woff2")})}`,
        `h1{font-family:r;color:rgb(1, 2, 3)}`,
        `.bg{background:url(${remote("background.png")});height:8px}</style>`,
        "</head><body>",
        `<h1>Remote report of ${runId}</h1>`,
        `<img alt="remote" src="${remote("image.png")}">`,
        `<img alt="srcset" srcset="${remote("srcset.png")} 1x">`,
        `<picture><source srcset="${remote("source.png")}"><img alt="picture"></picture>`,
        `<div class="bg"></div>`,
        `<input type="image" alt="input" src="${remote("input.png")}">`,
        `<video poster="${remote("poster.png")}"></video>`,
        `<iframe title="nested" src="${remote("frame.html")}"></iframe>`,
        `<img alt="inline" width="1" height="1" src="${pixel}">`,
        "</body></html>\n",
    ].join("");
}

/**
 * The content of a file of a run, for the run-files route
 *
 * In this order: a file above the inline mode's limit for keys with
 * `huge` (e.g. `outputs/huge.html`); JSON for `.json` keys; a report with
 * remote resources (`remoteReport`) for keys that end in `remote.html`;
 * HTML for other `.html` keys; numbered lines (about 200 KiB) for
 * `logs/long.log`; nothing for `logs/empty.log`; else a line that names
 * the file.
 * @param runId ID of the run
 * @param key Key of the file
 * @returns The content
 */
function runFile(runId: string, key: string): Buffer {
    if (key.includes("huge")) return Buffer.alloc(inlineMaxBytes + 1, "x");
    if (key.endsWith(".json"))
        return Buffer.from(`{"run": "${runId}", "key": "${key}"}\n`);
    if (key.endsWith("remote.html")) return Buffer.from(remoteReport(runId));
    if (key.endsWith(".html"))
        return Buffer.from(
            `<!doctype html><html><body><h1>Report of ${runId}</h1></body></html>\n`,
        );
    if (key === "logs/empty.log") return Buffer.alloc(0);
    if (key === "logs/long.log")
        return Buffer.from(
            Array.from({ length: 20_000 }, (_, i) => `line ${i + 1}\n`).join(
                "",
            ),
        );
    return Buffer.from(`stored ${runId}/${key}\n`);
}

/**
 * Answer the inline mode of the run-files route (Conquest's): the file,
 * or one range of it, as a download, up to a size limit
 * @param req The request
 * @param res The response
 * @param content The file
 * @param cors Headers of CORS
 */
function sendInline(
    req: IncomingMessage,
    res: ServerResponse,
    content: Buffer,
    cors: Record<string, string>,
) {
    const headers = {
        ...cors,
        "Content-Type": "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox; default-src 'none'",
        "Content-Disposition": "attachment",
        "Cache-Control": "no-store",
        "Accept-Ranges": "bytes",
    };
    const size = content.length;
    let start = 0;
    let end = size - 1;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range && (range[1] || range[2])) {
        if (range[1]) {
            start = Number(range[1]);
            end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
        } else {
            start = Math.max(0, size - Number(range[2]));
        }
        if (start >= size || (!range[1] && Number(range[2]) === 0)) {
            res.writeHead(416, {
                ...headers,
                "Content-Range": `bytes */${size}`,
            });
            return res.end();
        }
    }
    const body = content.subarray(start, end + 1);
    if (body.length > inlineMaxBytes) {
        res.writeHead(413, cors);
        return res.end();
    }
    res.writeHead(range ? 206 : 200, {
        ...headers,
        ...(range && { "Content-Range": `bytes ${start}-${end}/${size}` }),
    });
    return res.end(body);
}
/** Requests that the WES service received, for the tests */
const requests: WesRequest[] = [];
/** Tasks that the TES service accepted */
const tasks: { id: string; state: string; name?: string }[] = [];
/** Requests that the TES service received, for the tests */
const tesRequests: TesRequest[] = [];

function send(
    res: ServerResponse,
    status: number,
    body?: unknown,
    headers: Record<string, string> = {},
) {
    res.writeHead(status, {
        ...(body !== undefined && { "Content-Type": "application/json" }),
        ...headers,
    });
    res.end(body === undefined ? undefined : JSON.stringify(body));
}

async function bodyOf(req: IncomingMessage) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString();
}

function issueTokens(nonce?: string | null) {
    const access = `access-${randomUUID()}`;
    accessTokens.add(access);
    return {
        access_token: access,
        id_token: idToken({
            iss: issuer,
            aud: clientId,
            exp: Math.floor(Date.now() / 1000) + 3600,
            sub: user.sub,
            ...(nonce ? { nonce } : {}),
        }),
        refresh_token: `refresh-${randomUUID()}`,
        token_type: "Bearer",
        expires_in: 3600,
    };
}

function bearerOf(req: IncomingMessage) {
    return /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
}

/** Login provider, registry and test endpoints */
async function handleHttp(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${httpPort}`);

    if (
        req.method === "GET" &&
        url.pathname === "/.well-known/openid-configuration"
    )
        return send(res, 200, {
            issuer,
            authorization_endpoint: `${issuer}/oidc/authorize`,
            token_endpoint: `${issuer}/oidc/token`,
            userinfo_endpoint: `${issuer}/oidc/userinfo`,
            jwks_uri: `${issuer}/oidc/jwks`,
            end_session_endpoint: `${issuer}/oidc/logout`,
            revocation_endpoint: `${issuer}/oidc/revoke`,
        });

    if (req.method === "GET" && url.pathname === "/oidc/jwks")
        return send(res, 200, {
            keys: [
                {
                    ...publicKey.export({ format: "jwk" }),
                    kid: "mock",
                    alg: "RS256",
                    use: "sig",
                },
            ],
        });

    if (req.method === "GET" && url.pathname === "/oidc/authorize") {
        const redirect = url.searchParams.get("redirect_uri");
        // only the app's callback, as registered at a real provider
        if (
            url.searchParams.get("client_id") !== clientId ||
            url.searchParams.get("response_type") !== "code" ||
            !url.searchParams.get("state") ||
            redirect !== `${appOrigin}/auth/api/callback`
        )
            return send(res, 400, { error: "invalid_request" });
        const code = randomUUID();
        codes.set(code, {
            redirect: redirect as string,
            nonce: url.searchParams.get("nonce"),
            challenge: url.searchParams.get("code_challenge"),
        });
        const target = new URL(redirect as string);
        target.searchParams.set("code", code);
        target.searchParams.set("state", url.searchParams.get("state") ?? "");
        return send(res, 302, undefined, { Location: target.toString() });
    }

    if (req.method === "POST" && url.pathname === "/oidc/token") {
        const form = new URLSearchParams(await bodyOf(req));
        if (
            form.get("client_id") !== clientId ||
            form.get("client_secret") !== clientSecret
        )
            return send(res, 401, { error: "invalid_client" });
        const grant = form.get("grant_type");
        if (grant === "authorization_code") {
            const code = form.get("code") ?? "";
            const login = codes.get(code);
            codes.delete(code);
            if (!login || form.get("redirect_uri") !== login.redirect)
                return send(res, 400, { error: "invalid_grant" });
            // PKCE: the verifier's S256 challenge must match the authorize
            // request's code_challenge
            if (login.challenge) {
                const verifier = form.get("code_verifier") ?? "";
                const challenge = createHash("sha256")
                    .update(verifier)
                    .digest("base64url");
                if (challenge !== login.challenge)
                    return send(res, 400, { error: "invalid_grant" });
            }
            return send(res, 200, issueTokens(login.nonce));
        }
        if (grant === "refresh_token") {
            const { delayMs, status, error, rotate } = refreshMode;
            if (delayMs)
                await new Promise((resolve) => setTimeout(resolve, delayMs));
            if (status) return send(res, status, { error });
            const used = form.get("refresh_token") ?? "";
            if (revokedRefreshTokens.has(used))
                return send(res, 400, { error: "invalid_grant" });
            if (rotate) revokedRefreshTokens.add(used);
            return send(res, 200, issueTokens());
        }
        return send(res, 400, { error: "unsupported_grant_type" });
    }

    // token revocation (RFC 7009): unknown tokens are no error
    if (req.method === "POST" && url.pathname === "/oidc/revoke") {
        const form = new URLSearchParams(await bodyOf(req));
        if (
            form.get("client_id") !== clientId ||
            form.get("client_secret") !== clientSecret
        )
            return send(res, 401, { error: "invalid_client" });
        revokedRefreshTokens.add(form.get("token") ?? "");
        return send(res, 200);
    }

    if (req.method === "POST" && url.pathname === "/mock/refresh") {
        refreshMode = JSON.parse((await bodyOf(req)) || "{}");
        return send(res, 204);
    }

    if (req.method === "GET" && url.pathname === "/oidc/logout") {
        const target = url.searchParams.get("post_logout_redirect_uri");
        if (target?.startsWith(appOrigin))
            return send(res, 302, undefined, { Location: target });
        return send(res, 400, { error: "invalid_request" });
    }

    if (req.method === "GET" && url.pathname === "/oidc/userinfo") {
        const token = bearerOf(req);
        if (!token || !accessTokens.has(token))
            return send(res, 401, { error: "invalid_token" });
        return send(res, 200, user);
    }

    // a WES service over http, which only the app's https rule drops
    if (req.method === "GET" && url.pathname === "/ga4gh/wes/v1/service-info")
        return send(res, 200, serviceInfo);

    // the TES service over http (registry entry `plain-tes`): requests are
    // recorded like those over https, so tests can check that none arrive
    const tesPrefix = new URL(tesUrl).pathname;
    if (url.pathname.startsWith(tesPrefix))
        return handleTes(req, res, url.pathname.slice(tesPrefix.length), {});

    if (req.method === "GET" && url.pathname === "/ga4gh/registry/v1/services")
        return send(res, 200, services);

    if (req.method === "GET" && url.pathname === "/mock/requests")
        return send(res, 200, requests);

    if (req.method === "GET" && url.pathname === "/mock/tes-requests")
        return send(res, 200, tesRequests);

    // a run as the WES service would report it, e.g. a finished one; a
    // run with the ID of another replaces it (e.g. once it has ended)
    if (req.method === "POST" && url.pathname === "/mock/runs") {
        const run = JSON.parse(await bodyOf(req)) as MockRun;
        const index = runs.findIndex((val) => val.run_id === run.run_id);
        if (index < 0) runs.push(run);
        else runs[index] = run;
        return send(res, 201, run);
    }

    if (req.method === "POST" && url.pathname === "/mock/reset") {
        requests.length = 0;
        runs.length = 0;
        tesRequests.length = 0;
        tasks.length = 0;
        refreshMode = {};
        return send(res, 204);
    }

    if (req.method === "GET" && url.pathname === "/mock/health")
        return send(res, 200, { status: "ok" });

    return send(res, 404, { error: "not found" });
}

/** TES service; `path` is relative to its base URL */
async function handleTes(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    cors: Record<string, string>,
) {
    const entry: TesRequest = {
        method: req.method ?? "",
        path,
        authorization: req.headers.authorization ?? null,
    };
    tesRequests.push(entry);

    if (req.method === "GET" && path === "/service-info")
        return send(
            res,
            200,
            {
                id: "mock-tes",
                name: "Mock TES",
                type: { group: "org.ga4gh", artifact: "tes", version: "1.1.0" },
                organization: {
                    name: "Mock organization",
                    url: "https://example.org",
                },
                version: "1.0.0",
            },
            cors,
        );

    const token = bearerOf(req);
    if (!token || !accessTokens.has(token))
        return send(res, 401, { msg: "unauthorized", status_code: 401 }, cors);

    if (req.method === "GET" && path === "/tasks")
        return send(res, 200, { tasks, next_page_token: "" }, cors);

    if (req.method === "POST" && path === "/tasks") {
        const body = JSON.parse((await bodyOf(req)) || "null");
        entry.body = body;
        if (!Array.isArray(body?.executors) || !body.executors.length)
            return send(
                res,
                400,
                { msg: "invalid task", status_code: 400 },
                cors,
            );
        const task = {
            id: `task-${tasks.length + 1}`,
            state: "QUEUED",
            name: body.name,
        };
        tasks.push(task);
        return send(res, 200, { id: task.id }, cors);
    }

    const task = tasks.find(
        (val) =>
            path === `/tasks/${val.id}` || path === `/tasks/${val.id}:cancel`,
    );
    if (req.method === "GET" && task && !path.endsWith(":cancel"))
        return send(res, 200, { ...task, executors: [], logs: [] }, cors);
    if (req.method === "POST" && task && path.endsWith(":cancel")) {
        task.state = "CANCELED";
        return send(res, 200, {}, cors);
    }

    return send(res, 404, { msg: "not found", status_code: 404 }, cors);
}

/** The tool versions of the tool registry: the word count example of the
 * GA4GH I/O Schema, with its schema as a file of type `OTHER`; version
 * 2.0.0 also names WDL, so the user must choose a workflow type */
const trsVersions: Record<string, string[]> = {
    "/tools/io-schema-word-count/versions/1.0.0": ["CWL"],
    "/tools/io-schema-word-count/versions/2.0.0": ["CWL", "WDL"],
};

/** The tool registry: read by the app's server, without a token */
function handleTrs(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    cors: Record<string, string>,
) {
    if (req.method !== "GET")
        return send(res, 405, { msg: "not allowed" }, cors);
    const trsVersion = Object.keys(trsVersions).find(
        (val) => path === val || path.startsWith(`${val}/`),
    );
    if (trsVersion === undefined)
        return send(res, 404, { title: "Not found", status: 404 }, cors);
    if (path === trsVersion)
        return send(
            res,
            200,
            {
                id: trsVersion.split("/").at(-1),
                url: `${trsUrl}${trsVersion}`,
                descriptor_type: trsVersions[trsVersion],
                descriptor_type_version: { CWL: ["v1.2"], WDL: ["1.1"] },
            },
            cors,
        );
    if (path === `${trsVersion}/CWL/files`)
        return send(
            res,
            200,
            [
                { file_type: "PRIMARY_DESCRIPTOR", path: "wc.cwl" },
                { file_type: "OTHER", path: "ga4gh-io.schema.json" },
            ],
            cors,
        );
    if (path === `${trsVersion}/CWL/descriptor`)
        return send(res, 200, { content: "cwlVersion: v1.2" }, cors);
    if (path === `${trsVersion}/CWL/descriptor/ga4gh-io.schema.json`)
        return send(
            res,
            200,
            { content: JSON.stringify(wordCountSchema) },
            cors,
        );
    return send(res, 404, { title: "Not found", status: 404 }, cors);
}

/** WES and TES services */
async function handleHttps(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", wesUrl);
    const cors = {
        "Access-Control-Allow-Origin": appOrigin,
        "Access-Control-Allow-Headers": "Authorization, Content-Type, Range",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Expose-Headers": "Content-Disposition, Content-Range",
        Vary: "Origin",
    };

    // services that allow no browser: preflights succeed without CORS
    // headers; the app's server reads the WES service's service info
    if (url.pathname.startsWith(`${noCorsPrefix}/`)) {
        if (req.method === "OPTIONS") return send(res, 204, undefined, {});
        if (
            req.method === "GET" &&
            url.pathname === `${noCorsPrefix}/ga4gh/wes/v1/service-info`
        )
            return send(res, 200, serviceInfo, {});
        return send(res, 404, { msg: "not found" }, {});
    }

    // a WES service whose service info fails
    if (url.pathname.startsWith(`${downPrefix}/`))
        return send(res, 503, { msg: "unavailable" }, {});

    // services that fail for now (preflights answer `503` or `500`), and
    // services that don't answer preflights (the connection is closed);
    // the app's server reads the WES services' service info
    for (const prefix of [failingPrefix, noAnswerPrefix]) {
        if (!url.pathname.startsWith(`${prefix}/`)) continue;
        if (req.method === "OPTIONS") {
            if (prefix === noAnswerPrefix) return req.socket.destroy();
            const status = url.pathname.includes("/wes/") ? 503 : 500;
            return send(res, status, { msg: "server error" }, {});
        }
        if (
            req.method === "GET" &&
            url.pathname === `${prefix}/ga4gh/wes/v1/service-info`
        )
            return send(res, 200, serviceInfo, {});
        return send(res, 404, { msg: "not found" }, {});
    }

    if (req.method === "OPTIONS") return send(res, 204, undefined, cors);

    // the login provider's logo (`logo` in `playwright.config.ts`)
    if (req.method === "GET" && url.pathname === "/logo.gif") {
        res.writeHead(200, { "Content-Type": "image/gif" });
        return res.end(Buffer.from(pixel.split(",")[1], "base64"));
    }

    const trsPrefix = new URL(trsUrl).pathname;
    if (url.pathname.startsWith(trsPrefix))
        return handleTrs(req, res, url.pathname.slice(trsPrefix.length), cors);

    const tesPrefix = new URL(tesUrl).pathname;
    if (url.pathname.startsWith(tesPrefix))
        return handleTes(req, res, url.pathname.slice(tesPrefix.length), cors);

    const prefix = "/ga4gh/wes/v1";
    const path = url.pathname.startsWith(prefix)
        ? url.pathname.slice(prefix.length)
        : null;
    // the run's storage: presigned links of the run-files route, without
    // CORS (a download navigates to them)
    if (req.method === "GET" && url.pathname.startsWith(storagePrefix)) {
        requests.push({
            method: "GET",
            path: url.pathname,
            authorization: req.headers.authorization ?? null,
        });
        res.writeHead(200, {
            "Content-Type": "text/plain",
            "Content-Disposition": "attachment",
            "X-Content-Type-Options": "nosniff",
        });
        return res.end(`stored ${url.pathname.slice(storagePrefix.length)}\n`);
    }
    if (path === null) return send(res, 404, { msg: "not found" }, cors);

    // the app reads the service info on the server, without a token
    if (req.method === "GET" && path === "/service-info")
        return send(res, 200, serviceInfo, cors);

    const request: WesRequest = {
        method: req.method ?? "",
        path,
        authorization: req.headers.authorization ?? null,
    };
    requests.push(request);
    const token = bearerOf(req);
    if (!token || !accessTokens.has(token))
        return send(res, 401, { msg: "unauthorized", status_code: 401 }, cors);

    if (req.method === "GET" && path === "/runs")
        return send(res, 200, { runs, next_page_token: "" }, cors);

    if (req.method === "POST" && path === "/runs") {
        // a run request of WES 1.x: multipart form data
        const form = await new Response(await bodyOf(req), {
            headers: { "Content-Type": req.headers["content-type"] ?? "" },
        })
            .formData()
            .catch(() => null);
        const fields: Record<string, string> = Object.fromEntries(
            [
                "workflow_url",
                "workflow_type",
                "workflow_type_version",
                "workflow_params",
            ].map((name) => [name, String(form?.get(name) ?? "")]),
        );
        // tags only when the request has them, as other tests compare
        // the fields exactly
        const sentTags = form?.get("tags");
        if (sentTags !== null && sentTags !== undefined)
            fields.tags = String(sentTags);
        requests[requests.length - 1].fields = fields;
        const versions =
            serviceInfo.workflow_type_versions[
                fields.workflow_type as keyof typeof serviceInfo.workflow_type_versions
            ]?.workflow_type_version ?? [];
        // NVFLARE takes the name of a job, as the NVFlare hub does; the
        // other types a URL
        const workflowUrlOk =
            fields.workflow_type === "NVFLARE"
                ? /^[\w.-]+$/.test(fields.workflow_url)
                : URL.canParse(fields.workflow_url);
        if (!workflowUrlOk || !versions.includes(fields.workflow_type_version))
            return send(
                res,
                400,
                { msg: "invalid run request", status_code: 400 },
                cors,
            );
        let tags: unknown = {};
        try {
            tags = fields.tags ? JSON.parse(fields.tags) : {};
        } catch {
            return send(
                res,
                400,
                { msg: "invalid run request", status_code: 400 },
                cors,
            );
        }
        const run: MockRun = {
            run_id: `run-${runs.length + 1}`,
            state: "QUEUED",
            request: {
                workflow_url: fields.workflow_url,
                workflow_type: fields.workflow_type,
                workflow_type_version: fields.workflow_type_version,
                tags,
            },
        };
        runs.push(run);
        return send(res, 200, { run_id: run.run_id }, cors);
    }

    // the run-files route (Conquest's): the file itself with
    // `?inline=1`; a link to the file in the storage, as JSON with
    // `Accept: application/json`; else a redirect
    const file = /^\/runs\/([^/]+)\/files\/(.+)$/.exec(path);
    if (
        req.method === "GET" &&
        file &&
        runs.some((val) => val.run_id === file[1])
    ) {
        request.query = url.search;
        request.range = req.headers.range ?? null;
        const state = runs.find((val) => val.run_id === file[1])?.state;
        // the logs of a run that hasn't ended aren't there yet
        if (file[2].startsWith("logs/") && !finalStates.includes(state ?? ""))
            return send(res, 404, { msg: "not found", status_code: 404 }, cors);
        if (url.searchParams.get("inline") === "1")
            return sendInline(req, res, runFile(file[1], file[2]), cors);
        const link = `https://127.0.0.1:${httpsPort}${storagePrefix}${file[1]}/${file[2]}?X-Amz-Signature=mock`;
        if (!(req.headers.accept ?? "").includes("application/json")) {
            res.writeHead(302, { Location: link, ...cors });
            return res.end();
        }
        return send(
            res,
            200,
            {
                url: link,
                expires_at: new Date(Date.now() + 300_000).toISOString(),
            },
            cors,
        );
    }

    const run = runs.find((val) => path === `/runs/${val.run_id}`);
    if (req.method === "GET" && run)
        return send(
            res,
            200,
            {
                run_id: run.run_id,
                state: run.state,
                request: run.request ?? {},
                ...(run.outputs === undefined ? {} : { outputs: run.outputs }),
                ...(run.run_log === undefined ? {} : { run_log: run.run_log }),
                ...(run.task_logs === undefined
                    ? {}
                    : { task_logs: run.task_logs }),
            },
            cors,
        );

    return send(res, 404, { msg: "not found", status_code: 404 }, cors);
}

/** Create the certificate of `localhost` for the WES service */
function certificate() {
    mkdirSync(certDir, { recursive: true });
    const key = join(certDir, "key.pem");
    const cert = join(certDir, "cert.pem");
    // Reuse a still-valid pair: openssl is not available everywhere.
    if (existsSync(key) && existsSync(cert)) {
        try {
            const existing = new X509Certificate(readFileSync(cert));
            if (new Date(existing.validTo).getTime() > Date.now()) {
                return {
                    key: readFileSync(key),
                    cert: readFileSync(cert),
                };
            }
        } catch {
            // unreadable certificate: regenerate below
        }
    }
    execFileSync(
        "openssl",
        [
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-days",
            "1",
            "-subj",
            "/CN=localhost",
            "-addext",
            "subjectAltName=DNS:localhost,IP:127.0.0.1",
            "-keyout",
            key,
            "-out",
            cert,
        ],
        { stdio: "ignore" },
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
}

const tls = certificate();
createHttpsServer(tls, (req, res) => {
    void handleHttps(req, res);
}).listen(httpsPort, "127.0.0.1");
createServer((req, res) => {
    void handleHttp(req, res);
}).listen(httpPort, "127.0.0.1");
console.log(
    `mock services: http://127.0.0.1:${httpPort}, https://127.0.0.1:${httpsPort}`,
);
