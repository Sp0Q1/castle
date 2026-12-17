import {
  data,
  type LoaderFunctionArgs,
  type NavigateFunction,
  redirect,
  redirectDocument,
  useRouteLoaderData,
} from "react-router-dom";
import { ApiError, api, errorMessage, setAuthToken } from "../api/client";
import type { AuthMode, CurrentUser } from "../api/types";

// jwt (dev) mode only — production runs proxy mode, where the session is an
// httpOnly oauth2-proxy cookie and no token is ever exposed to JavaScript.
// sessionStorage (per-tab, cleared on close) rather than localStorage narrows the
// window if script ever runs in this origin; the real defences are the markdown/
// upload sanitization and the CSP.
const TOKEN_KEY = "castle.token";

// Resolved once at startup and fixed for the life of the page. Loaders and
// actions run outside React, so this cannot live in component state.
let mode: AuthMode = "jwt";
let logo: string | null = null;

/** The deployment's own logo, when it has one; otherwise the built-in brand is shown. */
export const brandLogo = (): string | null => logo;

/**
 * Resolves the server's auth mode and restores a jwt session. Call once, before
 * routing. `null` when the server did not say: the mode decides which pages
 * exist, the sign-in form among them, so it is not guessed.
 */
export async function initAuth(): Promise<AuthMode | null> {
  const about = await api.about().catch(() => null);
  if (!about) {
    return null;
  }
  mode = about.mode;
  logo = about.logo ?? null;
  if (mode === "jwt") {
    setAuthToken(sessionStorage.getItem(TOKEN_KEY));
  }
  return mode;
}

/** Whether a failure is the proxy saying that the session has ended. */
export function sessionEnded(err: unknown): boolean {
  return mode === "proxy" && err instanceof ApiError && err.status === 401;
}

/** Where the proxy signs a person in, to arrive at `path` afterwards. */
export function signInAt(path: string): string {
  return `/oauth2/sign_in?rd=${encodeURIComponent(path)}`;
}

/** What an action that failed hands to its page. */
export interface Failure {
  error: string;
  /** The session has ended: the page offers the way back in. */
  signIn: boolean;
}

/**
 * The answer of an action that failed. Its status keeps the router from
 * loading the page again, so what was typed stays where it is.
 */
export function failed(err: unknown, fallback: string) {
  const signIn = sessionEnded(err);
  return data<Failure>(
    {
      error: signIn
        ? "Your session has ended. What you wrote is still here: sign in again, then send it once more."
        : errorMessage(err, fallback),
      signIn,
    },
    { status: err instanceof ApiError && err.status >= 400 ? err.status : 500 },
  );
}

function storeToken(token: string | null): void {
  if (token) {
    sessionStorage.setItem(TOKEN_KEY, token);
  } else {
    sessionStorage.removeItem(TOKEN_KEY);
  }
  setAuthToken(token);
}

export async function login(email: string, password: string): Promise<void> {
  storeToken((await api.login(email, password)).token);
}

export function signOut(user: CurrentUser, navigate: NavigateFunction): void {
  if (mode === "jwt") {
    storeToken(null);
    navigate("/login");
    return;
  }
  // Sign out where this deployment says (logout_url), which is oauth2-proxy's
  // sign-out unless set otherwise. The proxy ends the session at the IdP too.
  window.location.href = user.logout_url || "/oauth2/sign_out?rd=/";
}

/**
 * Root loader: the signed-in user, or a redirect to wherever this deployment
 * signs people in. `/api/auth/current` answers for both modes — in jwt mode from
 * the bearer token, in proxy mode from the headers the proxy sets on every request.
 */
export async function requireUser({
  request,
}: LoaderFunctionArgs): Promise<CurrentUser> {
  try {
    return await api.currentUser();
  } catch (err) {
    // Only "not signed in" leads to signing in. Signed in but refused (a
    // disabled account), or a server that fails: signing in again would only
    // land back here, for as long as that lasts, so the route's error element
    // says what it is instead.
    if (!(err instanceof ApiError) || err.status !== 401) {
      throw err;
    }
    if (mode === "proxy") {
      const { pathname, search } = new URL(request.url);
      throw redirectDocument(signInAt(pathname + search));
    }
    storeToken(null); // whatever was there is stale
    throw redirect("/login");
  }
}

/** Guards the jwt-only login and register pages. */
export function redirectIfSignedIn(): Promise<Response | null> {
  return api.currentUser().then(
    () => redirect("/"),
    () => null,
  );
}

/** Every page below the root route has a user — its loader guarantees one. */
export const useUser = (): CurrentUser =>
  useRouteLoaderData("root") as CurrentUser;
