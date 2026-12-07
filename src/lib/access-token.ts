/**
 * The user's access token, for the requests that the browser sends to the
 * TES and WES services
 *
 * Each request gets the token from the same-origin route `/auth/api/token`
 * (krini#44), so that it is always the current one.
 */

/** Source of the access token: an empty string if there is none */
export type TokenSource = () => Promise<string>;

/**
 * Get the access token of the session
 * @returns The token, or an empty string without a session or on errors
 */
export async function getAccessToken(): Promise<string> {
    try {
        const response = await fetch("/auth/api/token", {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
        });

        if (!response.ok) {
            return "";
        }

        const data: { access_token?: string } = await response.json();
        return data.access_token || "";
    } catch {
        return "";
    }
}
