import { type Failure, signInAt } from "../auth/session";

/**
 * What an action said when it failed. When the session has ended it offers the
 * way back in, in another tab: this page holds what was written.
 */
export function ActionError({ of }: { of?: Partial<Failure> | null }) {
  if (!of?.error) {
    return null;
  }
  return (
    <div className="alert">
      {of.error}
      {of.signIn && (
        <>
          {" "}
          <a href={signInAt("/")} target="_blank" rel="noopener">
            Sign in again
          </a>
        </>
      )}
    </div>
  );
}
