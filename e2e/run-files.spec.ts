/**
 * @description Logs and previews of a run's files through the inline mode
 * of the WES service's run-files route (krini#158): the browser reads them
 * from the route with the user's token, as the storage behind it allows
 * no cross-origin reads; logs only their end, whole logs and outputs
 * without an I/O Schema as downloads (krini#163); HTML only in the
 * sandboxed frame of the Cloud Components, which Krini's Content Security
 * Policy allows
 */
import {
    accessToken,
    addWesRun,
    expect,
    forgiveProblems,
    login,
    test,
    wesRequests,
} from "./fixtures";
import { mockHttpsPort, remoteOrigin } from "./settings";

const trsUrl = `https://127.0.0.1:${mockHttpsPort}/ga4gh/trs/v2`;
const wesUrl = `https://127.0.0.1:${mockHttpsPort}/ga4gh/wes/v1`;
const tags = {
    "io_schema.source": "trs",
    "io_schema.trs_url": trsUrl,
    "io_schema.tool_id": "io-schema-word-count",
    "io_schema.version_id": "1.0.0",
    "io_schema.descriptor_type": "CWL",
};
const request = {
    workflow_url: `${trsUrl}/tools/io-schema-word-count/versions/1.0.0/PLAIN_CWL/descriptor/wc.cwl`,
    workflow_type: "CWL",
    workflow_type_version: "v1.2",
    tags,
};

test.describe("members", () => {
    test.beforeEach(async ({ page }) => {
        await login(page);
    });

    test("read a run's logs, a long one by its end, and download it whole", async ({
        page,
    }) => {
        const token = await accessToken(page);
        await addWesRun({
            run_id: "run-logs",
            state: "COMPLETE",
            request,
            run_log: {
                stdout: `${wesUrl}/runs/run-logs/files/logs/run.log`,
                stderr: `${wesUrl}/runs/run-logs/files/logs/long.log`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-logs&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Run Log/ }).click();
        await expect(page.locator("[data-stdout]")).toHaveAttribute(
            "value",
            "stored run-logs/logs/run.log\n",
        );
        const stderr = page.locator("[data-stderr]");
        // from the first full line of the end on, with a note under it
        await expect(stderr).toHaveAttribute("value", /^line \d+\n/);
        await expect(stderr).toHaveAttribute("value", /line 20000\n$/);
        // the whole end of 64 KiB, not only its last lines
        expect(
            ((await stderr.getAttribute("value")) ?? "").length,
        ).toBeGreaterThan(60 * 1024);
        await expect(
            page.locator('[data-log-truncated][data-log-stream="stderr"]'),
        ).toHaveText(/^\s*Showing the last 64 KiB of 204 KiB\.\s*$/);
        await expect(
            page.locator('[data-log-truncated][data-log-stream="stdout"]'),
        ).toHaveCount(0);
        // the route's inline mode, with the user's token, for the end
        expect(await wesRequests()).toContainEqual(
            expect.objectContaining({
                method: "GET",
                path: "/runs/run-logs/files/logs/long.log",
                query: "?inline=1",
                range: "bytes=-65537",
                authorization: `Bearer ${token}`,
            }),
        );
        // the whole log, through a link from the route
        const download = page.waitForEvent("download");
        await page
            .locator('[data-log-download][data-log-stream="stderr"]')
            .click();
        expect(new URL((await download).url()).pathname).toBe(
            "/storage/run-logs/logs/long.log",
        );
    });

    test("see a log once the run has ended, by Refresh", async ({ page }) => {
        const run = {
            run_id: "run-pending",
            request,
            run_log: {
                stdout: `${wesUrl}/runs/run-pending/files/logs/run.log`,
            },
        };
        await addWesRun({ ...run, state: "RUNNING" });
        await page.goto(
            "/dashboard/workflows/details?id=run-pending&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Run Log/ }).click();
        await expect(
            page.locator('[data-log-note="pending"][data-log-stream="stdout"]'),
        ).toHaveText(/^\s*Log not available yet\.\s*$/);
        // nothing to download before the log is there
        await expect(page.locator("[data-log-download]")).toHaveCount(0);
        await addWesRun({ ...run, state: "COMPLETE" });
        await page.getByRole("button", { name: "Refresh" }).click();
        await expect(page.locator("[data-stdout]")).toHaveAttribute(
            "value",
            "stored run-pending/logs/run.log\n",
        );
        // a stream that the run doesn't name, once it has ended
        await expect(
            page.locator('[data-log-note="missing"][data-log-stream="stderr"]'),
        ).toHaveText(/^\s*No standard error\.\s*$/);
        // nothing changes any more
        await expect(page.getByRole("button", { name: "Refresh" })).toHaveCount(
            0,
        );
    });

    test("load a run again by Refresh after it failed to load", async ({
        page,
    }) => {
        const id = "run-refresh-late";
        const missing = page.waitForResponse(
            (response) => response.url() === `${wesUrl}/runs/${id}`,
        );
        await page.goto(
            `/dashboard/workflows/details?id=${id}&service=mock-wes`,
        );
        expect((await missing).status()).toBe(404);
        // the state isn't known, so the button stays
        const refresh = page.getByRole("button", { name: "Refresh" });
        await expect(refresh).toBeVisible();
        await addWesRun({ run_id: id, state: "COMPLETE", request });
        await refresh.click();
        await expect(page.getByRole("tab", { name: /Run Log/ })).toBeVisible();
        await expect(refresh).toHaveCount(0);
    });

    for (const { states, shown } of [
        {
            states: [
                "UNKNOWN",
                "QUEUED",
                "INITIALIZING",
                "RUNNING",
                "PAUSED",
                "CANCELING",
            ],
            shown: true,
        },
        {
            states: [
                "COMPLETE",
                "EXECUTOR_ERROR",
                "SYSTEM_ERROR",
                "CANCELED",
                "PREEMPTED",
            ],
            shown: false,
        },
    ]) {
        for (const state of states) {
            test(`${shown ? "see" : "don't see"} Refresh for a run in state ${state}`, async ({
                page,
            }) => {
                const id = `run-refresh-${state.toLowerCase()}`;
                await addWesRun({
                    run_id: id,
                    state,
                    request,
                    run_log: { name: `log of ${id}` },
                });
                await page.goto(
                    `/dashboard/workflows/details?id=${id}&service=mock-wes`,
                );
                // the run is loaded, so its state is known
                await expect(
                    page.getByRole("tab", { name: /Run Log/ }),
                ).toBeVisible();
                await expect(
                    page.getByRole("button", { name: "Refresh" }),
                ).toHaveCount(shown ? 1 : 0);
            });
        }
    }

    test("see notes for an empty log and a task that didn't run", async ({
        page,
    }) => {
        await addWesRun({
            run_id: "run-notes",
            state: "SYSTEM_ERROR",
            request,
            run_log: {
                stdout: `${wesUrl}/runs/run-notes/files/logs/empty.log`,
            },
            task_logs: [{ id: "t1", name: "count" }],
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-notes&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Run Log/ }).click();
        await expect(
            page.locator('[data-log-note="empty"][data-log-stream="stdout"]'),
        ).toHaveText(/^\s*The log is empty\.\s*$/);
        await page.getByRole("tab", { name: /Task Logs/ }).click();
        await page.getByText("Click to expand").click();
        await expect(
            page.locator('[data-log-note="not-run"][data-log-stream="stdout"]'),
        ).toHaveText(/^\s*No output: the task didn't run\.\s*$/);
    });

    test("view and download a file that a task's system logs name", async ({
        page,
    }) => {
        const token = await accessToken(page);
        const key = "outputs/provenance/t1.json";
        await addWesRun({
            run_id: "run-prov",
            state: "COMPLETE",
            request,
            task_logs: [
                {
                    id: "t1",
                    name: "count",
                    system_logs: [
                        `provenance: ${wesUrl}/runs/run-prov/files/${key}`,
                        // another run's file isn't offered
                        `other: ${wesUrl}/runs/run-other/files/outputs/x.json`,
                    ],
                },
            ],
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-prov&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Task Logs/ }).click();
        await page.getByText("Click to expand").click();
        const files = page.locator("[data-run-file]");
        await expect(files).toHaveCount(1);
        await files.getByRole("button", { name: "View" }).click();
        await expect(page.locator("[data-run-file-content]")).toHaveAttribute(
            "value",
            /"run": "run-prov"/,
        );
        expect(await wesRequests()).toContainEqual(
            expect.objectContaining({
                path: `/runs/run-prov/files/${key}`,
                query: "?inline=1",
                authorization: `Bearer ${token}`,
            }),
        );
        const download = page.waitForEvent("download");
        await files.getByRole("button", { name: "Download" }).click();
        expect(new URL((await download).url()).pathname).toBe(
            `/storage/run-prov/${key}`,
        );
    });

    test("list the output files of a run without an I/O Schema", async ({
        page,
    }) => {
        await addWesRun({
            run_id: "run-plain",
            state: "COMPLETE",
            request: { ...request, tags: {} },
            outputs: {
                count: `${wesUrl}/runs/run-plain/files/outputs/count.txt`,
                lines: 2,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-plain&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        const download = page.waitForEvent("download");
        await page.getByRole("button", { name: "Download count.txt" }).click();
        expect(new URL((await download).url()).pathname).toBe(
            "/storage/run-plain/outputs/count.txt",
        );
        await page.locator("[data-show-json]").click();
        await expect(page.locator("[data-raw-outputs]")).toHaveAttribute(
            "value",
            /"lines": 2/,
        );
    });

    test("copy a download link of an output and see how long it works", async ({
        page,
        context,
        browserName,
    }) => {
        if (browserName === "chromium")
            await context.grantPermissions([
                "clipboard-read",
                "clipboard-write",
            ]);
        await addWesRun({
            run_id: "run-copy",
            state: "COMPLETE",
            request: { ...request, tags: {} },
            outputs: {
                count: `${wesUrl}/runs/run-copy/files/outputs/count.txt`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-copy&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        await page
            .getByRole("button", {
                name: "Copy the URI or a download link of count.txt",
            })
            .click();
        await page.getByRole("button", { name: "Copy download link" }).click();
        // the mock's links expire after 5 minutes; the time left is
        // rounded down
        await expect(page.locator("[data-copy-link-status]")).toHaveText(
            /^Copied, valid for [34] minutes, until /,
        );
        // the clipboard holds the link to the storage, not the route's URI;
        // only Chromium lets a test read the clipboard
        if (browserName === "chromium") {
            const copied = await page.evaluate(() =>
                navigator.clipboard.readText(),
            );
            expect(new URL(copied).pathname).toBe(
                "/storage/run-copy/outputs/count.txt",
            );
        }
    });

    test("preview a table among the outputs of a run that failed", async ({
        page,
    }) => {
        await addWesRun({
            run_id: "run-failed",
            state: "EXECUTOR_ERROR",
            request: { ...request, tags: {} },
            outputs: {
                counts: `${wesUrl}/runs/run-failed/files/outputs/counts.csv`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-failed&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        await expect(page.locator('[data-notice="partial"]')).toBeVisible();
        await expect(
            page.getByRole("cell", {
                name: "stored run-failed/outputs/counts.csv",
            }),
        ).toBeVisible();
    });

    test("see another run's files among the outputs only as JSON", async ({
        page,
    }) => {
        await addWesRun({
            run_id: "run-foreign",
            state: "COMPLETE",
            request: { ...request, tags: {} },
            outputs: {
                count: `${wesUrl}/runs/run-other/files/outputs/count.txt`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-foreign&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        await expect(page.locator("[data-raw-outputs]")).toHaveAttribute(
            "value",
            /run-other\/files\/outputs\/count\.txt/,
        );
        await expect(page.locator("[data-show-json]")).toHaveCount(0);
        await expect(
            page.getByRole("button", { name: /^Download / }),
        ).toHaveCount(0);
    });

    test("preview an HTML report in the sandboxed frame", async ({ page }) => {
        const blocked: string[] = [];
        page.on("console", (message) => {
            if (/Content Security Policy/i.test(message.text()))
                blocked.push(message.text());
        });
        const token = await accessToken(page);
        await addWesRun({
            run_id: "run-report",
            state: "COMPLETE",
            request,
            outputs: {
                count: `${wesUrl}/runs/run-report/files/outputs/count.txt`,
                report: `${wesUrl}/runs/run-report/files/outputs/report.html`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-report&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        const frame = page.locator('iframe[title="Report"]');
        await expect(frame).toHaveAttribute("sandbox", "");
        await expect(
            frame.contentFrame().getByRole("heading", {
                name: "Report of run-report",
            }),
        ).toBeVisible();
        expect(await wesRequests()).toContainEqual(
            expect.objectContaining({
                method: "GET",
                path: "/runs/run-report/files/outputs/report.html",
                query: "?inline=1",
                authorization: `Bearer ${token}`,
            }),
        );
        expect(blocked).toEqual([]);
    });

    test("preview a report without loading its remote resources", async ({
        page,
        problems,
    }) => {
        // every request to the remote origin, from any frame; none leaves
        // the browser
        const remote: string[] = [];
        await page.context().route(`${remoteOrigin}/**`, (route) => {
            remote.push(route.request().url());
            return route.abort();
        });
        // what the browser says, e.g. that a policy refused a resource.
        // The frame's policy refuses the remote resources on purpose; where
        // the frame runs the fixture's script (Firefox), the fixture
        // reports each refusal from the same console message, by a
        // listener added before this one, so this one forgives it at once
        // (refusals can come after the test's last step)
        const consoleMessages: string[] = [];
        page.on("console", (message) => {
            consoleMessages.push(message.text());
            forgiveProblems(problems, (problem) =>
                problem.includes(remoteOrigin),
            );
        });
        await addWesRun({
            run_id: "run-remote",
            state: "COMPLETE",
            request,
            outputs: {
                count: `${wesUrl}/runs/run-remote/files/outputs/count.txt`,
                report: `${wesUrl}/runs/run-remote/files/outputs/remote.html`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-remote&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        const preview = page.locator('iframe[title="Report"]').contentFrame();
        const heading = preview.getByRole("heading", {
            name: "Remote report of run-remote",
        });
        await expect(heading).toBeVisible();
        // inline styles and `data:` images still render
        await expect(heading).toHaveCSS("color", "rgb(1, 2, 3)");
        await expect
            .poll(() =>
                preview
                    .getByRole("img", { name: "inline" })
                    .evaluate((img: HTMLImageElement) =>
                        img.complete ? img.naturalWidth : -1,
                    ),
            )
            .toBe(1);
        // the Cloud Components remove every `<link>` (style sheets,
        // preloads, prefetches, and preconnects and DNS prefetches, which
        // no policy covers) before they show a report
        await expect(preview.locator("link")).toHaveCount(0);
        await expect(preview.locator("iframe")).toHaveCount(0);
        // wait until the browser has decided on each other remote
        // resource: the frame's policy refused it (the browser says so on
        // the console), or it was requested. The nested frame is removed
        // with the links (cloud-components#635)
        for (const name of [
            "image.png",
            "srcset.png",
            "source.png",
            "input.png",
            "poster.png",
            "background.png",
            "font.woff2",
        ])
            await expect
                .poll(
                    () =>
                        [...consoleMessages, ...remote].some((entry) =>
                            entry.includes(`${remoteOrigin}/${name}`),
                        ),
                    { message: `a verdict on ${name}` },
                )
                .toBe(true);
        expect(remote).toEqual([]);
    });

    test("see that a report above the service's limit is too large to preview", async ({
        page,
    }) => {
        await addWesRun({
            run_id: "run-huge",
            state: "COMPLETE",
            request,
            outputs: {
                count: `${wesUrl}/runs/run-huge/files/outputs/count.txt`,
                report: `${wesUrl}/runs/run-huge/files/outputs/huge.html`,
            },
        });
        await page.goto(
            "/dashboard/workflows/details?id=run-huge&service=mock-wes",
        );
        await page.getByRole("tab", { name: /Outputs/ }).click();
        await expect(
            page.getByText(
                "Can't show the file: the file is too large to preview. Download it instead.",
            ),
        ).toBeVisible();
        await expect(page.locator('iframe[title="Report"]')).toHaveCount(0);
    });
});
