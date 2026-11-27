import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DataContext, createDataSource } from "./data";
import "./styles.css";

const source = createDataSource();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DataContext.Provider value={source}>
      <App />
    </DataContext.Provider>
  </StrictMode>,
);
