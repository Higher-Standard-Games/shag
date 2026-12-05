/**
 * Runs before every test file. In the single test fork a file's jsdom page
 * and web storage are still there for the next file, so a file that leaves a
 * canvas in the body or a saved cvar changes what a later file sees. Each
 * file starts with an empty body and empty storage. Node-environment files
 * have neither and are left alone.
 */
if (typeof localStorage !== "undefined") localStorage.clear();
if (typeof sessionStorage !== "undefined") sessionStorage.clear();
if (typeof document !== "undefined") document.body?.replaceChildren();
