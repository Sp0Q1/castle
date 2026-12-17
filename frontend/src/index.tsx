import React from "react";
import ReactDOM from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import { createRouter } from "./App";
import { NO_ANSWER } from "./api/client";
import { initAuth } from "./auth/session";

import "@uiw/react-md-editor/markdown-editor.css";
import "./index.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("No root element found");
}

const app = ReactDOM.createRoot(root);

// The auth mode decides which routes exist, so it has to be known before the
// router is built. When the server does not say, there are no pages to show:
// a line says so, with the way to ask again.
initAuth().then((mode) => {
  app.render(
    <React.StrictMode>
      {mode ? (
        <RouterProvider router={createRouter(mode)} />
      ) : (
        <main className="container page">
          <div className="alert">
            {NO_ANSWER}{" "}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => window.location.reload()}
            >
              Try again
            </button>
          </div>
        </main>
      )}
    </React.StrictMode>,
  );
});
