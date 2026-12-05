import "./rafshim";
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { installRemoteImages } from "./utils/markdown";
import { installGridRefs } from "./engine/gridRefs";

// a picture from elsewhere in rendered text loads only when a person presses "Load image" on it
installRemoteImages();
// formulas can read notes, cards' ports and sections by name (engine/gridRefs.ts)
installGridRefs();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
