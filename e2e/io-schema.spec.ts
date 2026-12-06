/**
 * @description Workflows from I/O Schemas (krini#47): a member loads a tool
 * version with its GA4GH I/O Schema from a tool registry of the service
 * registry, fills in the form generated from the schema, and Krini submits
 * the run request that the Cloud Components build from the values and the
 * TRS tool version. The mock tool registry serves the word count example
 * of the GA4GH I/O Schema (`e2e/mock/word-count.schema.json`)
 */
import { resolve } from "node:path";
import { accessToken, expect, login, test, wesRequests } from "./fixtures";
import { mockHttpsPort } from "./settings";

const trsUrl = `https://127.0.0.1:${mockHttpsPort}/ga4gh/trs/v2`;
const text = "https://example.org/notes.txt";

test.describe("members", () => {
    test.beforeEach(async ({ page }) => {
        await login(page);
        await page.goto("/dashboard/workflows/create");
        await page.getByRole("combobox").click();
        await page.getByRole("option", { name: /Mock WES/ }).click();
        await expect(
            page.getByRole("heading", {
                name: "Workflow from a tool registry",
            }),
        ).toBeVisible();
        // the tool registries of the service registry
        await expect(
            page.getByRole("combobox", { name: "Tool registry" }),
        ).toHaveValue(trsUrl);
    });

    test("submit a workflow from its I/O Schema", async ({ page }) => {
        const token = await accessToken(page);
        await page
            .getByRole("textbox", { name: "Tool ID" })
            .fill("io-schema-word-count");
        await page.getByRole("textbox", { name: "Version ID" }).fill("1.0.0");
        await page.getByRole("button", { name: "Load workflow" }).click();

        // the form of the schema, instead of the raw fields
        const file = page.getByRole("textbox", { name: /Text file/ });
        await expect(file).toBeVisible();
        await expect(
            page.getByRole("textbox", {
                name: "https://example.com/workflow.cwl",
            }),
        ).toHaveCount(0);
        await file.fill(text);
        await page.getByRole("button", { name: "Submit Run" }).click();

        const submissions = async () =>
            (await wesRequests()).filter(
                (val) => val.method === "POST" && val.path === "/runs",
            );
        await expect.poll(submissions).toHaveLength(1);
        const [submission] = await submissions();
        expect(submission).toMatchObject({
            authorization: `Bearer ${token}`,
            fields: {
                workflow_url: `${trsUrl}/tools/io-schema-word-count/versions/1.0.0/PLAIN_CWL/descriptor/wc.cwl`,
                workflow_type: "CWL",
                workflow_type_version: "v1.2",
            },
        });
        expect(JSON.parse(submission.fields?.workflow_params ?? "")).toEqual({
            text: { class: "File", location: text },
            unit: "words",
        });
        // where the schema came from, for the run view (#132)
        expect(JSON.parse(submission.fields?.tags ?? "")).toEqual({
            "io_schema.source": "trs",
            "io_schema.trs_url": trsUrl,
            "io_schema.tool_id": "io-schema-word-count",
            "io_schema.version_id": "1.0.0",
            "io_schema.descriptor_type": "CWL",
        });

        // back to the plain form
        await page.getByRole("button", { name: "Use the plain form" }).click();
        await expect(
            page.getByRole("textbox", {
                name: "https://example.com/workflow.cwl",
            }),
        ).toBeVisible();
    });

    test("load an uploaded schema, with the tool and version it names", async ({
        page,
    }) => {
        // the deployment has examples of its own (`e2e/settings.ts`): no demo
        await expect(
            page.getByRole("button", { name: "Use the demo workflow" }),
        ).toHaveCount(0);
        await page.getByRole("radio", { name: "Upload" }).check();
        await page
            .getByLabel("Schema file")
            .setInputFiles(resolve(__dirname, "mock/word-count.schema.json"));
        await page.getByRole("button", { name: "Load workflow" }).click();
        await expect(
            page.getByRole("textbox", { name: /Text file/ }),
        ).toBeVisible();
    });

    test("see why a schema file can't be used", async ({ page }) => {
        await page.getByRole("radio", { name: "Upload" }).check();
        await page.getByLabel("Schema file").setInputFiles({
            name: "schema.json",
            mimeType: "application/json",
            buffer: Buffer.from("{"),
        });
        await page.getByRole("button", { name: "Load workflow" }).click();
        await expect(
            page.getByRole("alert").filter({ hasText: /schema/ }),
        ).toHaveText("The schema isn't JSON.");
    });

    test("see that a schema file is too large", async ({ page }) => {
        await page.getByRole("radio", { name: "Upload" }).check();
        await page.getByLabel("Schema file").setInputFiles({
            name: "schema.json",
            mimeType: "application/json",
            buffer: Buffer.alloc(1024 * 1024 + 1, " "),
        });
        await page.getByRole("button", { name: "Load workflow" }).click();
        await expect(
            page.getByRole("alert").filter({ hasText: /schema/ }),
        ).toHaveText("The schema is larger than 1 MiB.");
    });

    test("choose the workflow type of a tool version with several", async ({
        page,
    }) => {
        await page
            .getByRole("textbox", { name: "Tool ID" })
            .fill("io-schema-word-count");
        await page.getByRole("textbox", { name: "Version ID" }).fill("2.0.0");
        await page.getByRole("button", { name: "Load workflow" }).click();
        await expect(
            page.getByRole("alert").filter({ hasText: /type/ }),
        ).toHaveText(
            "The tool version has several workflow types: choose one.",
        );

        await page
            .getByRole("combobox", { name: "Workflow type" })
            .selectOption("CWL");
        await page.getByRole("button", { name: "Load workflow" }).click();
        await expect(
            page.getByRole("textbox", { name: /Text file/ }),
        ).toBeVisible();
    });

    test("editing the selection drops the loaded form", async ({ page }) => {
        await page
            .getByRole("textbox", { name: "Tool ID" })
            .fill("io-schema-word-count");
        await page.getByRole("textbox", { name: "Version ID" }).fill("1.0.0");
        await page.getByRole("button", { name: "Load workflow" }).click();
        await expect(
            page.getByRole("textbox", { name: /Text file/ }),
        ).toBeVisible();

        // the form of the old tool version must not run for the new one
        await page.getByRole("textbox", { name: "Version ID" }).fill("2.0.0");
        await expect(
            page.getByRole("textbox", { name: /Text file/ }),
        ).toHaveCount(0);
        await expect(
            page.getByRole("textbox", {
                name: "https://example.com/workflow.cwl",
            }),
        ).toBeVisible();
    });

    test("see why a tool version can't be loaded", async ({ page }) => {
        await page.getByRole("textbox", { name: "Tool ID" }).fill("missing");
        await page.getByRole("textbox", { name: "Version ID" }).fill("1.0.0");
        await page.getByRole("button", { name: "Load workflow" }).click();
        await expect(
            page.getByRole("alert").filter({ hasText: /tool/ }),
        ).toHaveText("The tool version isn't in the tool registry.");
        // the plain form stays
        await expect(
            page.getByRole("textbox", {
                name: "https://example.com/workflow.cwl",
            }),
        ).toBeVisible();
    });
});
