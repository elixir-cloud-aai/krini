import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appOrigin, http, httpError, networkError, setUp } from "@/test/routes";

const base = "https://tes.example.org/ga4gh/tes/v1";

/** The TES form's create request: the preflight that decides for TES */
const tes = {
    path: "/tasks",
    method: "POST" as const,
    headers: ["authorization", "content-type"],
};

/** Headers of a preflight answer that lets Krini's origin send a token */
const allowing = {
    "access-control-allow-origin": appOrigin,
    "access-control-allow-headers": "Authorization, Content-Type",
    "access-control-allow-methods": "GET, POST",
};

type Reply =
    | { status?: number; headers?: Record<string, string> }
    | Error
    | ((url: string) => Promise<unknown>);

/**
 * Mock the preflights of services and load the module
 * @param replies Answer of each service by host name (default: allowing)
 */
async function load(replies: Record<string, Reply> = {}) {
    const options = vi.spyOn(await http(), "options");
    options.mockImplementation(async (url) => {
        const host = new URL(url).hostname;
        const reply = replies[host] ?? { headers: allowing };
        if (reply instanceof Error) throw reply;
        if (typeof reply === "function") return reply(url);
        return {
            status: reply.status ?? 204,
            headers: reply.headers ?? {},
            data: "",
        };
    });
    const module = await import("./browser-access");
    return { ...module, options };
}

const now = new Date("2026-12-08T12:00:00Z").getTime();

beforeEach(() => {
    setUp();
    vi.useFakeTimers({ now, toFake: ["Date"] });
});

afterEach(() => {
    vi.useRealTimers();
});

describe("browserAccessCheckEnabled", () => {
    it.each([
        [undefined, true],
        ["", true],
        ["true", true],
        ["yes", true],
        ["false", false],
        [" FALSE ", false],
    ])("SERVICE_CORS_CHECK=%j: %s", async (value, enabled) => {
        vi.stubEnv("SERVICE_CORS_CHECK", value);
        const { browserAccessCheckEnabled } = await load();
        expect(browserAccessCheckEnabled()).toBe(enabled);
    });
});

describe("allowsBrowser", () => {
    const origin = appOrigin;

    it("accepts an answer for the origin with the authorization header", async () => {
        const { allowsBrowser } = await load();
        expect(allowsBrowser(204, allowing, origin, tes.headers)).toBe(true);
        expect(allowsBrowser(200, allowing, origin, tes.headers)).toBe(true);
    });

    it("accepts any origin and header names in any case", async () => {
        const { allowsBrowser } = await load();
        expect(
            allowsBrowser(
                200,
                {
                    "Access-Control-Allow-Origin": " * ",
                    "Access-Control-Allow-Headers":
                        "content-type,AUTHORIZATION",
                },
                origin,
                tes.headers,
            ),
        ).toBe(true);
    });

    it("accepts a wildcard for headers other than authorization", async () => {
        const { allowsBrowser } = await load();
        expect(
            allowsBrowser(
                204,
                {
                    "access-control-allow-origin": origin,
                    "access-control-allow-headers": "authorization, *",
                },
                origin,
                tes.headers,
            ),
        ).toBe(true);
    });

    it.each([
        ["an error status", 403, allowing],
        ["a redirect", 302, allowing],
        [
            "no allowed origin",
            204,
            { ...allowing, "access-control-allow-origin": "" },
        ],
        [
            "another origin",
            204,
            {
                ...allowing,
                "access-control-allow-origin": "https://other.example.org",
            },
        ],
        [
            "several origins",
            204,
            {
                ...allowing,
                "access-control-allow-origin": `${origin}, https://other.example.org`,
            },
        ],
        ["no allowed headers", 204, { "access-control-allow-origin": origin }],
        [
            // creating a task sends a JSON body
            "no content type",
            204,
            {
                "access-control-allow-origin": origin,
                "access-control-allow-headers": "authorization",
            },
        ],
        [
            // a wildcard doesn't cover `Authorization` (Fetch standard)
            "only the wildcard header",
            204,
            {
                "access-control-allow-origin": origin,
                "access-control-allow-headers": "content-type, *",
            },
        ],
        [
            "a header with a similar name",
            204,
            {
                "access-control-allow-origin": origin,
                "access-control-allow-headers": "x-authorization, content-type",
            },
        ],
    ])("refuses %s", async (_, status, headers) => {
        const { allowsBrowser } = await load();
        expect(allowsBrowser(status, headers, origin, tes.headers)).toBe(false);
    });
});

describe("browserAccess", () => {
    it("decides for TES by creating a task, for WES by listing runs", async () => {
        const { TES_REQUEST, WES_REQUEST } = await load();
        expect(TES_REQUEST).toEqual(tes);
        expect(WES_REQUEST).toEqual({
            path: "/runs",
            method: "GET",
            headers: ["authorization"],
        });
    });

    it("sends the preflight of the request from Krini's origin", async () => {
        const { browserAccess, options } = await load();
        expect(await browserAccess(base, tes)).toBe("ok");
        expect(options).toHaveBeenCalledTimes(1);
        const [url, config] = options.mock.calls[0];
        expect(url).toBe(`${base}/tasks`);
        expect(config?.headers).toEqual({
            Origin: appOrigin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "authorization,content-type",
        });
        // a browser doesn't follow redirects of a preflight
        expect(config?.maxRedirects).toBe(0);
        // every status is an answer, not an error
        expect(config?.validateStatus?.(500)).toBe(true);
    });

    it("refuses services whose answer doesn't allow the browser", async () => {
        const { browserAccess } = await load({
            "tes.example.org": { status: 204, headers: {} },
        });
        expect(await browserAccess(base, tes)).toBe("refused");
    });

    it.each([
        ["a network error", networkError("ECONNREFUSED")],
        ["a timeout", networkError("ECONNABORTED")],
        ["an error axios throws", httpError(500)],
    ])("offers services that don't answer, with a warning: %s", async (_, error) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { browserAccess } = await load({ "tes.example.org": error });
        // unknown: Krini's server may not reach what browsers can
        expect(await browserAccess(base, tes)).toBe("ok");
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining("tes.example.org"),
        );
    });

    it.each([
        500, 502, 503, 408, 429,
    ])("takes status %i for currently unavailable, asked again after a minute", async (status) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { browserAccess, options } = await load({
            "tes.example.org": { status, headers: allowing },
        });
        expect(await browserAccess(base, tes)).toBe("unavailable");
        // operators learn which service fails, and how
        expect(warn).toHaveBeenCalledWith(
            expect.stringMatching(
                new RegExp(`tes\\.example\\.org answered ${status}`),
            ),
        );
        vi.setSystemTime(now + 60_000 - 1);
        expect(await browserAccess(base, tes)).toBe("unavailable");
        expect(options).toHaveBeenCalledTimes(1);
        vi.setSystemTime(now + 60_000);
        options.mockResolvedValue({ status: 204, headers: allowing, data: "" });
        expect(await browserAccess(base, tes)).toBe("ok");
        expect(options).toHaveBeenCalledTimes(2);
    });

    it.each([
        404, 405, 403, 401, 400,
    ])("takes status %i for an answer that refuses", async (status) => {
        const { browserAccess } = await load({
            "tes.example.org": { status, headers: allowing },
        });
        expect(await browserAccess(base, tes)).toBe("refused");
    });

    it("skips the check without a valid APP_ORIGIN", async () => {
        vi.stubEnv("APP_ORIGIN", "not a URL");
        const { browserAccess, options } = await load();
        expect(await browserAccess(base, tes)).toBe("ok");
        expect(options).not.toHaveBeenCalled();
    });

    it("keeps answers for ten minutes", async () => {
        const { browserAccess, options } = await load({
            "tes.example.org": { status: 204, headers: {} },
        });
        expect(await browserAccess(base, tes)).toBe("refused");
        vi.setSystemTime(now + 10 * 60_000 - 1);
        expect(await browserAccess(base, tes)).toBe("refused");
        expect(options).toHaveBeenCalledTimes(1);
        vi.setSystemTime(now + 10 * 60_000);
        options.mockResolvedValue({ status: 204, headers: allowing, data: "" });
        expect(await browserAccess(base, tes)).toBe("ok");
        expect(options).toHaveBeenCalledTimes(2);
    });

    it("asks services that didn't answer again after a minute", async () => {
        vi.spyOn(console, "warn").mockImplementation(() => {});
        const { browserAccess, options } = await load({
            "tes.example.org": networkError(),
        });
        expect(await browserAccess(base, tes)).toBe("ok");
        vi.setSystemTime(now + 60_000 - 1);
        expect(await browserAccess(base, tes)).toBe("ok");
        expect(options).toHaveBeenCalledTimes(1);
        vi.setSystemTime(now + 60_000);
        options.mockResolvedValue({ status: 204, headers: {}, data: "" });
        expect(await browserAccess(base, tes)).toBe("refused");
        expect(options).toHaveBeenCalledTimes(2);
    });

    it("keeps one answer per URL, request and origin", async () => {
        const { browserAccess, options, WES_REQUEST } = await load();
        await browserAccess(base, tes);
        await browserAccess(base, WES_REQUEST);
        await browserAccess("https://other.example.org", tes);
        vi.stubEnv("APP_ORIGIN", "https://new.example.org");
        await browserAccess(base, tes);
        await browserAccess(base, tes);
        expect(options).toHaveBeenCalledTimes(4);
    });

    it("shares one preflight between concurrent checks", async () => {
        let answer: (value: unknown) => void = () => {};
        const { browserAccess, options } = await load({
            "tes.example.org": () =>
                new Promise((resolve) => {
                    answer = resolve;
                }),
        });
        const first = browserAccess(base, tes);
        const second = browserAccess(base, tes);
        answer({ status: 204, headers: allowing, data: "" });
        expect(await Promise.all([first, second])).toEqual(["ok", "ok"]);
        expect(options).toHaveBeenCalledTimes(1);
    });
});

describe("withBrowserAccess", () => {
    const services = [
        { id: "a", url: "https://a.example.org/ga4gh/tes/v1" },
        { id: "b", url: "https://b.example.org/ga4gh/tes/v1" },
        { id: "c", url: "https://c.example.org/ga4gh/tes/v1" },
    ];

    it("marks each service: selectable first, then currently unavailable, then refused", async () => {
        const { withBrowserAccess, options } = await load({
            "a.example.org": { status: 204, headers: {} },
            "b.example.org": { status: 503, headers: {} },
        });
        expect(await withBrowserAccess(services, tes)).toEqual([
            { ...services[2], browserAccess: "ok" },
            { ...services[1], browserAccess: "unavailable" },
            { ...services[0], browserAccess: "refused" },
        ]);
        expect(options.mock.calls.map((call) => call[0]).sort()).toEqual([
            "https://a.example.org/ga4gh/tes/v1/tasks",
            "https://b.example.org/ga4gh/tes/v1/tasks",
            "https://c.example.org/ga4gh/tes/v1/tasks",
        ]);
    });

    it("doesn't check the services that the caller knows to be unavailable", async () => {
        const { withBrowserAccess, options } = await load({
            "a.example.org": { status: 204, headers: {} },
            "b.example.org": { status: 503, headers: {} },
        });
        const result = await withBrowserAccess(
            services,
            tes,
            (service) => service.id === "a",
        );
        expect(result.map((s) => [s.id, s.browserAccess])).toEqual([
            ["c", "ok"],
            ["a", "unavailable"],
            ["b", "unavailable"],
        ]);
        expect(options).toHaveBeenCalledTimes(2);
    });

    it("checks nothing when the operator turned the check off", async () => {
        vi.stubEnv("SERVICE_CORS_CHECK", "false");
        const { withBrowserAccess, options } = await load({
            "a.example.org": { status: 204, headers: {} },
        });
        expect(
            (await withBrowserAccess(services, tes)).every(
                (s) => s.browserAccess === "ok",
            ),
        ).toBe(true);
        expect(options).not.toHaveBeenCalled();
    });

    it("checks at most eight services at a time", async () => {
        let running = 0;
        let most = 0;
        const many = Array.from({ length: 20 }, (_, i) => ({
            id: `s${i}`,
            url: `https://s${i}.example.org/ga4gh/tes/v1`,
        }));
        const slow = async () => {
            running++;
            most = Math.max(most, running);
            await new Promise((resolve) => setTimeout(resolve, 1));
            running--;
            return { status: 204, headers: allowing, data: "" };
        };
        const { withBrowserAccess } = await load(
            Object.fromEntries(many.map((s) => [`${s.id}.example.org`, slow])),
        );
        const result = await withBrowserAccess(many, tes);
        expect(result.map((s) => s.id)).toEqual(many.map((s) => s.id));
        expect(most).toBe(8);
    });

    it("handles an empty list", async () => {
        const { withBrowserAccess } = await load();
        expect(await withBrowserAccess([], tes)).toEqual([]);
    });
});
