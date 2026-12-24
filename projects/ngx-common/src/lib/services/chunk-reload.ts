import { NavigationError } from '@angular/router';

const RELOADED_AT = 'chunk-reload-at';

/** Chrome, Firefox and Safari wordings for a failed dynamic `import()`. */
const CHUNK_ERROR = /dynamically imported module|Importing a module script failed/i;

/**
 * For `withNavigationErrorHandler`: after a redeploy, an open tab asks for lazy chunks that no
 * longer exist. Loads the target URL afresh to pick up the new build — at most once in 10 seconds,
 * so a chunk that's really broken can't loop.
 */
export function reloadOnStaleChunk(error: NavigationError): void {
    if (!CHUNK_ERROR.test(String(error.error))) return;
    if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT)) < 10_000) return;
    sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    location.assign(error.url);
}
