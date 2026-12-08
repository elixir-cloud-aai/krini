/**
 * Providers of the Cloud Components that send the user's access token
 *
 * The components call the TES and WES services from the browser. Each
 * request gets the token from the same-origin route `/auth/api/token`
 * (krini#44), so that it is always the current one; without a session, the
 * request goes out without a token.
 */
import { RestTesProvider } from "@elixir-cloud/tes/providers";
import { type LogText, RestWesProvider } from "@elixir-cloud/wes/providers";
import { getAccessToken, type TokenSource } from "@/lib/access-token";
import { RunFilesOutputProvider } from "@/lib/run-files";

/**
 * Add the bearer token to the options of a request
 * @param init Options of the request
 * @param getToken Source of the token
 * @returns The options, with an `Authorization` header if there is a token
 */
async function withToken(
    init: RequestInit | undefined,
    getToken: TokenSource,
): Promise<RequestInit> {
    const headers = new Headers(init?.headers);
    const token = await getToken();

    if (token) {
        headers.set("Authorization", `Bearer ${token}`);
    }

    return { ...init, headers };
}

/** TES provider that sends the user's access token with each request */
class TokenTesProvider extends RestTesProvider {
    private getToken: TokenSource;

    /**
     * @param baseUrl Base URL of the TES API
     * @param getToken Source of the token
     */
    constructor(baseUrl: string, getToken: TokenSource = getAccessToken) {
        super(baseUrl);
        this.getToken = getToken;
    }

    protected async fetch(input: RequestInfo | URL, init?: RequestInit) {
        return super.fetch(input, await withToken(init, this.getToken));
    }
}

/**
 * WES provider that sends the user's access token with each request
 *
 * Logs that the service names by its run-files route
 * (`runs/{run_id}/files/{key}`) are read through the route's inline mode
 * (`RunFilesOutputProvider.readLog`), as the storage behind the route may
 * allow no cross-origin reads; other logs as the Cloud Components read
 * them.
 */
class TokenWesProvider extends RestWesProvider {
    private getToken: TokenSource;
    private readonly runFiles: RunFilesOutputProvider;

    /**
     * @param baseUrl Base URL of the WES API
     * @param getToken Source of the token
     */
    constructor(baseUrl: string, getToken: TokenSource = getAccessToken) {
        super(baseUrl);
        this.getToken = getToken;
        this.runFiles = new RunFilesOutputProvider(baseUrl, getToken);
    }

    protected async fetch(input: RequestInfo | URL, init?: RequestInit) {
        return super.fetch(input, await withToken(init, this.getToken));
    }

    /**
     * Fetch the text of a log
     * @param url URL of the log
     * @returns The log; for a long log on the run-files route, its end,
     *   as a `LogText` with `truncated` (and the log's `size` if known)
     * @throws Error With a message for the user; `RunFilesHttpError`,
     *   with a numeric `status`, for HTTP errors of the run-files route
     * @remarks `RestWesProvider` types its `getLog()` as returning a
     *   string, as it returns whole logs; `WesProvider`, through which the
     *   Cloud Components call it, allows a `LogText`
     *   (cloud-components#633), which this override returns for the end
     *   of a long log. Remove the `@ts-expect-error` once
     *   `RestWesProvider`'s type allows a `LogText`.
     */
    // @ts-expect-error -- the base class's narrower return type, see remarks
    async getLog(url: string): Promise<string | LogText> {
        if (this.runFiles.isRunFile(url)) return this.runFiles.readLog(url);
        return super.getLog(url);
    }
}

export { getAccessToken, TokenTesProvider, TokenWesProvider };
