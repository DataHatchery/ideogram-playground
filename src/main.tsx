import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { prepareStarterFlow } from "./composer/starter-flow";
import "@xyflow/react/dist/style.css";
import "./styles.css";

const root = ReactDOM.createRoot(document.getElementById("root")!);
void prepareStarterFlow().then((starter) => {
  root.render(<React.StrictMode><App starter={starter} /></React.StrictMode>);
});
