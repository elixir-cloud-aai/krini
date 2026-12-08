/**
 * @description ports and URLs of the end-to-end tests, in one place for the
 * Playwright config, the fixtures and the mock services
 */

/** Port of the app under test */
const appPort = 3210;
/** Port of the mock login provider and registry */
const mockHttpPort = 8291;
/** Port of the mock WES and TES services */
const mockHttpsPort = 8444;

const appURL = `http://localhost:${appPort}`;
const mockURL = `http://127.0.0.1:${mockHttpPort}`;

/** Origin of the remote resources of the mock WES service's report
 * (`remoteReport` in `mock/server.ts`): the tests route it, so nothing
 * goes to the network */
const remoteOrigin = "https://images.example.org";

/** Client of the app at the mock login provider */
const client = { id: "krini-e2e", secret: "e2e-secret" };

/** Settings of the privacy notice */
const privacy = {
    controller: "Example Institute, Example Street 1, Example City",
    contact: "privacy@example.org",
    noticeUrl: "https://example.org/privacy",
    loginNoticeUrl: "https://login.example.org/privacy",
};

/** Examples of the workflow form (`WORKFLOW_EXAMPLES`): one of a type of
 * the mock WES service, one of a type that it doesn't run, and a copy of
 * the built-in federated learning run, whose workflow URL is the name of
 * a job (the unit tests check the built-in one); the task form has the
 * built-in examples */
const workflowExamples = [
    {
        name: "CWL hello",
        description: "Says hello",
        run: {
            workflow_url: "https://example.org/workflows/hello.cwl",
            workflow_type: "CWL",
            workflow_type_version: "v1.2",
            workflow_params: { message: "hello" },
        },
    },
    {
        name: "Nextflow hello",
        run: {
            workflow_url: "https://example.org/workflows/hello-nf",
            workflow_type: "NFL",
            workflow_type_version: "DSL2",
        },
    },
    {
        name: "Federated learning",
        run: {
            workflow_url: "logreg-fedavg-4",
            workflow_type: "NVFLARE",
            workflow_type_version: "2.9",
            workflow_params: {
                sites: ["tesk-fi", "tesk-cz", "poiesis-fi", "poiesis-cz"],
            },
        },
    },
];

/** A request that the mock WES service received */
type WesRequest = {
    method: string;
    path: string;
    authorization: string | null;
    /** Fields of a run request */
    fields?: Record<string, string>;
    /** Query of a request of the run-files route, e.g. `?inline=1` */
    query?: string;
    /** `Range` of a request of the run-files route */
    range?: string | null;
};

/** How the mock provider answers refresh token grants; empty: normally */
type RefreshMode = {
    /** Error status to answer with, e.g. 400 */
    status?: number;
    /** `error` of the error answer, e.g. `invalid_grant` */
    error?: string;
    /** Wait before answering, in ms */
    delayMs?: number;
    /** Revoke each refresh token once a refresh used it, as providers
     * that rotate refresh tokens do */
    rotate?: boolean;
};

/** A request that the mock TES service received */
type TesRequest = {
    method: string;
    path: string;
    authorization: string | null;
    /** Body of a task request */
    body?: unknown;
};

export {
    appPort,
    appURL,
    client,
    mockHttpPort,
    mockHttpsPort,
    mockURL,
    privacy,
    type RefreshMode,
    remoteOrigin,
    type TesRequest,
    type WesRequest,
    workflowExamples,
};
