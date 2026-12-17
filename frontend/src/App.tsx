import {
  createBrowserRouter,
  Link,
  Outlet,
  redirect,
  useLoaderData,
  useLocation,
  useNavigate,
  useNavigation,
  useRouteError,
} from "react-router-dom";
import { errorMessage } from "./api/client";
import type { AuthMode, CurrentUser } from "./api/types";
import {
  brandLogo,
  redirectIfSignedIn,
  requireUser,
  sessionEnded,
  signInAt,
  signOut,
} from "./auth/session";

function Layout() {
  const user = useLoaderData<CurrentUser>();
  const { state } = useNavigation();
  const navigate = useNavigate();
  const logo = brandLogo();
  return (
    <>
      <header className="navbar fixed-top">
        <div className="container">
          <Link to="/" className="brand">
            {logo ? <img src={logo} alt="Castle" /> : "🏰 Castle"}
          </Link>
          <nav className="navbar-nav">
            {user.role === "manager" && <Link to="/people">People</Link>}
            <span className="whoami">
              {user.name}
              <span className={`badge role-${user.role}`}>{user.role}</span>
            </span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => signOut(user, navigate)}
            >
              Sign out
            </button>
          </nav>
        </div>
      </header>
      <main className="container page" aria-busy={state === "loading"}>
        <Outlet />
      </main>
    </>
  );
}

function RouteError() {
  const error = useRouteError();
  const { pathname, search } = useLocation();
  // A page that was asked for after the session ended holds nothing yet, so
  // the way back in leads straight to it.
  if (sessionEnded(error)) {
    return (
      <div className="alert">
        Your session has ended.{" "}
        <a href={signInAt(pathname + search)}>Sign in again</a>
      </div>
    );
  }
  return <div className="alert">{errorMessage(error)}</div>;
}

/**
 * A page whose code could not be fetched: the session has ended, or the portal
 * was upgraded since this tab was opened. Asking for the address anew gets
 * what is there now, by way of the sign-in when that is needed.
 */
function NotLoaded() {
  const { pathname, search } = useLocation();
  return (
    <div className="alert">
      This page could not be loaded.{" "}
      <a href={pathname + search}>Load it again</a>
    </div>
  );
}

/** A page's code, or `NotLoaded` in its place when it cannot be fetched. */
function page<Module>(load: () => Promise<Module>) {
  return () => load().catch(() => ({ Component: NotLoaded }));
}

/**
 * The pages are `lazy` so the markdown editor and mermaid land in chunks that are
 * only fetched when a page that uses them is opened.
 *
 * In proxy mode Keycloak owns signing in, so the built-in forms are not routed at
 * all — the root loader hands unauthenticated visitors to oauth2-proxy instead.
 */
export function createRouter(mode: AuthMode) {
  return createBrowserRouter([
    {
      id: "root",
      path: "/",
      loader: requireUser,
      element: <Layout />,
      errorElement: <RouteError />,
      hydrateFallbackElement: (
        <main className="container page">
          <p className="muted">Loading…</p>
        </main>
      ),
      children: [
        {
          index: true,
          lazy: page(() => import("./pages/ProjectsPage")),
          errorElement: <RouteError />,
        },
        {
          path: "projects/:id",
          lazy: page(() => import("./pages/ProjectDetailPage")),
          errorElement: <RouteError />,
        },
        {
          path: "findings/:id",
          lazy: page(() => import("./pages/FindingDetailPage")),
          errorElement: <RouteError />,
        },
        {
          path: "people",
          lazy: page(() => import("./pages/PeoplePage")),
          errorElement: <RouteError />,
        },
      ],
    },
    ...(mode === "jwt"
      ? [
          {
            path: "/login",
            loader: redirectIfSignedIn,
            lazy: () => import("./pages/LoginPage"),
          },
          {
            path: "/register",
            loader: redirectIfSignedIn,
            lazy: () => import("./pages/RegisterPage"),
          },
        ]
      : []),
    { path: "*", loader: () => redirect("/") },
  ]);
}
